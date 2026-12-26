import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants, openSync, closeSync, fstatSync, lstatSync, writeFileSync, fsyncSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { directoryId } from "../../src/domain/headquartersDirectory.js";
import { validateReleaseTransferRequest, validateReleaseTransferResponse, releaseTransferSame as same } from "../../src/domain/headquartersReleaseTransfer.js";
import { RECEIVED_FILE_VERIFICATION_SEMANTICS, ANDROID_RECEIVED_FILE_VERIFICATION_SEMANTICS, validateReceivedFileVerification } from "../../src/domain/headquartersReceivedFileVerification.js";
import { releaseRegistrationDigest as digest, verifyReleaseVerificationProof } from "../../server/headquarters/releaseVerificationProof.js";
import { inspectEmployeeBackupPrivatePaths, createEmployeeBackupPrivateDirectory, openEmployeeBackupExactFile } from "../../server/headquarters/employeeBackupPrivateStorage.js";
import { WINDOWS_INSTALL_RESULT_SCHEMA, WINDOWS_INSTALL_STATUS_SCHEMA, validateWindowsInstallationResult } from "../../src/domain/windowsInstallationResult.js";
import { openReleaseVerificationJobConfiguration, openReleaseVerificationJobStore } from "./releaseVerificationJobCustody.mjs";
import { releaseTransferFail as fail, releaseTransferExact as exact, releaseTransferHash as hash, validateReleaseTransferFile,
  openReleaseTransferSource, openReleaseTransferDestination, openReceivedReleaseFile } from "./releaseTransferFiles.mjs";
import { createReleaseTransferHttp, validateReleaseTransferOrigin } from "./releaseTransferHttp.mjs";
import { createReceivedAndroidPackageSource } from "./receivedAndroidPackageSource.mjs";

export const RELEASE_TRANSFER_JOB_SCHEMA = "BC-HQ-RELEASE-TRANSFER-JOB-1";
export const RELEASE_TRANSFER_WORKER_SCHEMA = "BC-HQ-RELEASE-TRANSFER-WORKER-1";
export const RELEASE_INSTALL_PREPARATION_SCHEMA = "BC-HQ-WINDOWS-INSTALL-PREPARATION-1";
export const RELEASE_INSTALL_PREPARATION_SEMANTICS = Object.freeze({ installationApproval: "not_recorded", currentWindowsSignature: "not_checked", installation: "not_started" });
export const RELEASE_FILE_CHECK_WORKER_SCHEMA = "BC-HQ-RECEIVED-FILE-CHECK-WORKER-1";
const FILE_CHECK_SCHEMA = "BC-HQ-RECEIVED-FILE-CHECK-1";
export const RELEASE_FILE_CHECK_SEMANTICS = RECEIVED_FILE_VERIFICATION_SEMANTICS;
const workerPath = fileURLToPath(new URL("../run-release-transfer-job.mjs", import.meta.url));
const safeError = error => /^(?:HQ_[A-Z_]+|BENEFIT_SESSION_CHANGED)$/u.test(error?.code ?? "") ? error.code : "HQ_RELEASE_TRANSFER_FAILED";
const fileCheckError = error => /^HQ_RELEASE_TRANSFER_[A-Z_]{1,80}$/u.test(error?.code ?? "")
  || ["HQ_FORBIDDEN", "HQ_DIRECTORY_SESSION_CHANGED", "BENEFIT_SESSION_CHANGED"].includes(error?.code) ? error.code : "HQ_RELEASE_TRANSFER_FAILED";
const noSecrets = value => JSON.parse(JSON.stringify(value));
const ownerKeys = ["organizationId", "accountId", "role", "destinationId", "pcFingerprint256", "realmId", "localStoreId", "deviceId", "localActorId"];
function validateOwner(owner) {
  if (!exact(owner, ownerKeys) || !["hq", "director"].includes(owner.role)
    || ownerKeys.filter(key => !["role", "pcFingerprint256"].includes(key)).some(key => typeof owner[key] !== "string" || !owner[key] || owner[key].length > 2048)
    || !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/u.test(owner.pcFingerprint256)) fail("HQ_RELEASE_TRANSFER_OWNER_INVALID");
  return owner;
}
export function releaseTransferJobId(input, owner) { validateOwner(owner); return digest({ owner, input }); }
export function validateReleaseTransferJobInput(direction, input) {
  if (!exact(input, direction === "upload" ? ["request", "verificationJobId", "candidateId"] : ["request"])
    || direction === "upload" && (!hash(input.verificationJobId) || !directoryId(input.candidateId))) fail("HQ_RELEASE_TRANSFER_JOB_INVALID");
  const request = input.request;
  if (Object.hasOwn(request ?? {}, "action") || Object.hasOwn(request ?? {}, "jobId")) fail("HQ_RELEASE_TRANSFER_JOB_INVALID");
  validateReleaseTransferRequest({ ...request, action: `release.transfer.prepare${direction === "upload" ? "Upload" : "Download"}`, jobId: "validation-job" });
  return noSecrets(input);
}
function validateRow(row) {
  if (!row || row.schema !== RELEASE_TRANSFER_JOB_SCHEMA || !hash(row.jobId) || !["upload", "download"].includes(row.direction)
    || !["prepared", "running", "paused", "verified", "completed", "cancelled"].includes(row.state)
    || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !hash(row.runId) || !Number.isSafeInteger(row.at)
    || row.workerPid !== null && (!Number.isSafeInteger(row.workerPid) || row.workerPid < 1)) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED");
  validateOwner(row.owner); validateReleaseTransferJobInput(row.direction, row.input);
  if (row.jobId !== releaseTransferJobId(row.input, row.owner) || row.requestHash !== digest(row.prepareRequest)
    || !same(row.prepareRequest, { ...row.input.request, action: `release.transfer.prepare${row.direction === "upload" ? "Upload" : "Download"}`, jobId: row.jobId })) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED");
  if (row.prepared) {
    validateReleaseTransferResponse(row.prepareRequest, row.prepared, { capability: false });
    if (row.bytes > row.prepared.receipt.file.bytes) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED");
  }
  if (row.verification) {
    if (!row.prepared || !same(row.verification, { method: "native_whole_file_sha256", bytes: row.prepared.receipt.file.bytes, sha256: row.prepared.receipt.file.sha256 })) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED");
    const expected = completeRequest(row);
    if (!same(expected, row.completion)) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED");
  } else if (row.completion || row.receipt || ["verified", "completed"].includes(row.state)) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED");
  if (row.receipt) validateReleaseTransferResponse(row.completion, row.receipt);
  if ((row.state === "completed") !== !!row.receipt) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED");
  return row;
}
function completeRequest(row) {
  const r = row.prepareRequest;
  return { action: `release.transfer.complete${row.direction === "upload" ? "Upload" : "Download"}`,
    storeId: r.storeId, requestId: r.requestId, transferId: r.transferId, ...(row.direction === "download" ? { receiveId: r.receiveId } : {}),
    operationId: digest(["release-transfer-completion", row.requestHash]), jobId: row.jobId, file: row.prepared.receipt.file, verification: row.verification };
}
const checkIdFor = (input, owner) => digest({ purpose: FILE_CHECK_SCHEMA, owner, input });
export function validateReceivedFileCheckInput(input) {
  if (!exact(input, ["jobId", "operationId"]) || !hash(input.jobId) || !directoryId(input.operationId)) fail("HQ_RELEASE_TRANSFER_REQUEST_INVALID");
  return noSecrets(input);
}
function completedWindowsReceipt(job) {
  return completedReceipt(job, "windows_installer");
}
function completedAndroidReceipt(job) {
  return completedReceipt(job, "android_apk");
}
function completedReceivedReceipt(job) {
  return (job?.receipt?.receipt ?? job?.prepared?.receipt)?.file?.kind === "android_apk"
    ? completedAndroidReceipt(job) : completedWindowsReceipt(job);
}
function completedReceipt(job, kind) {
  validateRow(job);
  if (job.direction !== "download" || job.state !== "completed" || job.receipt?.receipt.file.kind !== kind)
    fail(kind === "android_apk" ? "HQ_RELEASE_TRANSFER_ANDROID_RECEIPT_REQUIRED" : "HQ_RELEASE_TRANSFER_WINDOWS_RECEIPT_REQUIRED");
  const prepared = job.prepared.receipt, receipt = job.receipt.receipt;
  assertReceiptOwner(prepared, job.owner); assertReceiptOwner(receipt, job.owner);
  if (prepared.requestHash !== digest(job.prepareRequest) || receipt.requestHash !== digest(job.completion)
    || !["organizationId", "storeId", "requestId", "transferId", "receiveId", "jobId", "release", "file", "object", "pc", "actor"]
      .every(key => same(prepared[key], receipt[key]))) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
  return validateReleaseTransferFile(receipt.file);
}
const installationPreparationId = (input, owner) => digest({ purpose: RELEASE_INSTALL_PREPARATION_SCHEMA, owner, input });
const evidenceRequest = (evidence, method = "installEvidence") => ({ action: `release.transfer.${method}`, ...Object.fromEntries(
  ["storeId", "requestId", "transferId", "receiveId", "jobId"].map(key => [key, evidence[key]])) });
const evidenceIdentity = ({ observedAt: _observedAt, ...value }) => value;
function validateInstallationPreparation(row) {
  if (!exact(row, ["schema", "preparationId", "jobId", "operationId", "owner", "originalHash", "preparedAt", "evidence"])
    || row.schema !== RELEASE_INSTALL_PREPARATION_SCHEMA || !hash(row.preparationId) || !hash(row.originalHash)
    || !Number.isFinite(Date.parse(row.preparedAt)) || new Date(row.preparedAt).toISOString() !== row.preparedAt)
    fail("HQ_RELEASE_INSTALL_PREPARATION_CHANGED");
  validateReceivedFileCheckInput({ jobId: row.jobId, operationId: row.operationId }); validateOwner(row.owner);
  if (row.preparationId !== installationPreparationId({ jobId: row.jobId, operationId: row.operationId }, row.owner)
    || row.evidence?.jobId !== row.jobId || row.evidence?.organizationId !== row.owner.organizationId)
    fail("HQ_RELEASE_INSTALL_PREPARATION_CHANGED");
  validateReleaseTransferResponse(evidenceRequest(row.evidence), row.evidence);
  return row;
}
function readInstallationResult(directory, row) {
  const filename = join(directory, `installation-${row.preparationId}`, "installation-result.json");
  let file;
  try {
    lstatSync(filename);
    file = openEmployeeBackupExactFile(filename, { maxBytes: 16384 });
    const result = validateWindowsInstallationResult(JSON.parse(file.read().toString("utf8")), {
      preparationId: row.preparationId, jobId: row.jobId, operationId: row.operationId,
      evidenceHash: digest(evidenceIdentity(row.evidence)), version: row.evidence.product.version,
    });
    file.assertCurrent(); return result;
  } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  finally { file?.close(); }
}
function validateFileCheck(row) {
  if (!exact(row, ["schema", "checkId", "jobId", "operationId", "owner", "originalHash", "file", "state", "startedAt", "checkedAt", "workerPid", "runId", "code"])
    || row.schema !== FILE_CHECK_SCHEMA || !hash(row.checkId) || !hash(row.originalHash) || !hash(row.runId)
    || !["prepared", "running", "passed", "failed"].includes(row.state)
    || !Number.isFinite(Date.parse(row.startedAt)) || new Date(row.startedAt).toISOString() !== row.startedAt
    || row.workerPid !== null && (!Number.isSafeInteger(row.workerPid) || row.workerPid < 1)) fail("HQ_RELEASE_TRANSFER_CHECK_CHANGED");
  validateReceivedFileCheckInput({ jobId: row.jobId, operationId: row.operationId }); validateOwner(row.owner);
  if (row.checkId !== checkIdFor({ jobId: row.jobId, operationId: row.operationId }, row.owner)) fail("HQ_RELEASE_TRANSFER_CHECK_CHANGED");
  validateReleaseTransferFile(row.file);
  const finished = ["passed", "failed"].includes(row.state);
  if (finished ? !Number.isFinite(Date.parse(row.checkedAt)) || new Date(row.checkedAt).toISOString() !== row.checkedAt || row.checkedAt < row.startedAt : row.checkedAt !== null)
    fail("HQ_RELEASE_TRANSFER_CHECK_CHANGED");
  if (row.state === "failed" ? !/^(?:HQ_[A-Z_]+|BENEFIT_SESSION_CHANGED)$/u.test(row.code ?? "") : row.code !== null)
    fail("HQ_RELEASE_TRANSFER_CHECK_CHANGED");
  return row;
}
export function openReleaseTransferStore(directory) {
  const filename = join(directory, "release-transfer-jobs.sqlite"), [root, target] = inspectEmployeeBackupPrivatePaths([
    { path: directory, directory: true }, { path: filename, allowMissing: true }, { path: `${filename}-journal`, allowMissing: true }]);
  if (!target.info) { const file = openSync(filename, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600); closeSync(file); }
  const fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)), identity = fstatSync(fd, { bigint: true });
  let db, closed = false;
  const check = () => {
    if (closed) fail("HQ_RELEASE_TRANSFER_CLOSED"); root.assertCurrent();
    const current = lstatSync(filename, { bigint: true });
    if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1n || current.dev !== identity.dev || current.ino !== identity.ino) fail("HQ_RELEASE_TRANSFER_STORAGE_CHANGED");
    try { const journal = lstatSync(`${filename}-journal`); if (!journal.isFile() || journal.isSymbolicLink() || journal.nlink !== 1) fail("HQ_RELEASE_TRANSFER_STORAGE_CHANGED"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  };
  try {
    check(); db = new DatabaseSync(filename, { allowExtension: false });
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS release_transfer_jobs (job_id TEXT PRIMARY KEY, value TEXT NOT NULL, hash TEXT NOT NULL); CREATE TABLE IF NOT EXISTS release_transfer_file_checks (check_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, value TEXT NOT NULL, hash TEXT NOT NULL)");
    db.exec("CREATE TABLE IF NOT EXISTS release_install_preparations (preparation_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, value TEXT NOT NULL, hash TEXT NOT NULL)");
    const read = id => {
      check(); const saved = db.prepare("SELECT value,hash FROM release_transfer_jobs WHERE job_id=?").get(id); check();
      if (!saved) return null; const value = JSON.parse(saved.value);
      if (digest(value) !== saved.hash || value.jobId !== id) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED"); return validateRow(value);
    };
    const readFileCheck = id => {
      check(); const saved = db.prepare("SELECT job_id,value,hash FROM release_transfer_file_checks WHERE check_id=?").get(id); check();
      if (!saved) return null; const value = JSON.parse(saved.value);
      if (digest(value) !== saved.hash || value.checkId !== id || value.jobId !== saved.job_id) fail("HQ_RELEASE_TRANSFER_CHECK_CHANGED");
      return validateFileCheck(value);
    };
    const readInstallationPreparation = id => {
      check(); const saved = db.prepare("SELECT job_id,value,hash FROM release_install_preparations WHERE preparation_id=?").get(id); check();
      if (!saved) return null; const value = JSON.parse(saved.value);
      if (digest(value) !== saved.hash || value.preparationId !== id || value.jobId !== saved.job_id) fail("HQ_RELEASE_INSTALL_PREPARATION_CHANGED");
      return validateInstallationPreparation(value);
    };
    return { read, readFileCheck, readInstallationPreparation,
      latestInstallationPreparation(jobId) {
        check(); const row = db.prepare("SELECT preparation_id FROM release_install_preparations WHERE job_id=? ORDER BY rowid DESC LIMIT 1").get(jobId); check();
        return row ? readInstallationPreparation(row.preparation_id) : null;
      },
      prepareInstallation(row) {
        validateInstallationPreparation(row); check(); db.exec("BEGIN IMMEDIATE");
        try {
          const original = read(row.jobId); completedWindowsReceipt(original);
          if (digest(original) !== row.originalHash || !same(original.owner, row.owner)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
          const previous = readInstallationPreparation(row.preparationId);
          if (previous) {
            if (!["jobId", "operationId", "owner", "originalHash"].every(key => same(previous[key], row[key]))
              || !same(evidenceIdentity(previous.evidence), evidenceIdentity(row.evidence))) fail("HQ_RELEASE_INSTALL_PREPARATION_CHANGED");
          } else {
            // Serialise new attempts against every job's latest immutable
            // preparation in this PC's private ledger, even after account changes.
            const latest = db.prepare("SELECT preparation_id FROM release_install_preparations WHERE rowid IN (SELECT MAX(rowid) FROM release_install_preparations GROUP BY job_id)").all();
            check();
            for (const entry of latest) {
              const attempt = readInstallationPreparation(entry.preparation_id);
              const priorJob = read(attempt.jobId); completedWindowsReceipt(priorJob);
              if (digest(priorJob) !== attempt.originalHash || !same(priorJob.owner, attempt.owner)) fail("HQ_RELEASE_INSTALL_PREPARATION_CHANGED");
              let result;
              try { result = readInstallationResult(directory, attempt); }
              catch { fail("HQ_RELEASE_INSTALL_ATTEMPT_PENDING"); }
              const allowed = attempt.jobId === row.jobId ? ["not_started"] : ["not_started", "restart_requested", "installed_verified", "startup_verified"];
              if (!result || !allowed.includes(result.state)) fail("HQ_RELEASE_INSTALL_ATTEMPT_PENDING");
            }
            db.prepare("INSERT INTO release_install_preparations(preparation_id,job_id,value,hash) VALUES(?,?,?,?)")
              .run(row.preparationId, row.jobId, JSON.stringify(row), digest(row));
          }
          check(); db.exec("COMMIT"); return { row: previous ?? row, created: !previous };
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
      },
      changeFileCheck(id, update) {
        check(); db.exec("BEGIN IMMEDIATE");
        try {
          const previous = readFileCheck(id), next = update(previous);
          if (next?.then) fail("HQ_TRANSACTION_MUST_BE_SYNCHRONOUS");
          if (next !== null) {
            validateFileCheck(next);
            if (next.checkId !== id || previous && (["passed", "failed"].includes(previous.state)
              || !["checkId", "jobId", "operationId", "owner", "originalHash", "file", "startedAt", "runId"].every(key => same(previous[key], next[key])))) fail("HQ_RELEASE_TRANSFER_CHECK_CHANGED");
            const original = read(next.jobId); completedReceivedReceipt(original);
            if (digest(original) !== next.originalHash || !same(original.owner, next.owner) || !same(original.receipt.receipt.file, next.file)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
            db.prepare("INSERT INTO release_transfer_file_checks(check_id,job_id,value,hash) VALUES(?,?,?,?) ON CONFLICT(check_id) DO UPDATE SET value=excluded.value,hash=excluded.hash")
              .run(id, next.jobId, JSON.stringify(next), digest(next));
          }
          check(); db.exec("COMMIT"); return readFileCheck(id);
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
      },
      change(id, update) {
        check(); db.exec("BEGIN IMMEDIATE");
        try {
          const previous = read(id), next = update(previous);
          if (next?.then) fail("HQ_TRANSACTION_MUST_BE_SYNCHRONOUS");
          if (next !== null) {
            validateRow(next); if (next.jobId !== id) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED");
            db.prepare("INSERT INTO release_transfer_jobs(job_id,value,hash) VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET value=excluded.value,hash=excluded.hash")
              .run(id, JSON.stringify(next), digest(next));
          }
          check(); db.exec("COMMIT"); return read(id);
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
      },
      close() { if (!closed) { try { db.close(); } finally { closed = true; closeSync(fd); } } },
    };
  } catch (error) { try { db?.close(); } finally { closeSync(fd); } throw error; }
}
function publicStatus(row, handle) {
  let state = row.state;
  if (["running", "prepared"].includes(state) && !handle && row.workerPid === null) state = "paused";
  if (["running", "prepared"].includes(state) && !handle && row.workerPid !== null) {
    try { process.kill(row.workerPid, 0); state = "unknown"; } catch (error) { state = error.code === "ESRCH" ? "paused" : "unknown"; }
  }
  const receipt = row.receipt ? { acknowledged: true, operationId: row.receipt.operationId,
    receipt: Object.fromEntries(["storeId", "requestId", "transferId", "jobId", "type", "revision", "at", "file", "verification", "semantics"]
      .map(key => [key, noSecrets(row.receipt.receipt[key])])) } : null;
  return { jobId: row.jobId, direction: row.direction, state, code: state === "unknown" ? "HQ_RELEASE_TRANSFER_STATE_UNKNOWN" : row.code,
    bytes: row.bytes, totalBytes: row.prepared?.receipt.file.bytes ?? null, receipt };
}
function publicFileCheck(row, handle) {
  const unknown = ["prepared", "running"].includes(row.state) && !handle;
  return validateReceivedFileVerification({ jobId: row.jobId, operationId: row.operationId, checkId: row.checkId, state: unknown ? "unknown" : row.state,
    startedAt: row.startedAt, checkedAt: row.checkedAt, code: unknown ? "HQ_RELEASE_TRANSFER_STATE_UNKNOWN" : row.code,
    file: noSecrets(row.file), semantics: { ...(row.file.kind === "android_apk"
      ? ANDROID_RECEIVED_FILE_VERIFICATION_SEMANTICS : RELEASE_FILE_CHECK_SEMANTICS) } }, { jobId: row.jobId, operationId: row.operationId });
}
const assertReceiptOwner = (receipt, owner) => {
  if (receipt.organizationId !== owner.organizationId || receipt.actor.accountId !== owner.accountId
    || receipt.actor.localStaffId !== (owner.role === "hq" ? owner.accountId : owner.localActorId) || receipt.actor.role !== owner.role
    || receipt.pc.fingerprint256 !== owner.pcFingerprint256) fail("HQ_RELEASE_TRANSFER_OWNER_CHANGED");
};
async function authContext(context) {
  if (!context || typeof context.assertCurrent !== "function" || typeof context.exchange !== "function") fail("HQ_FORBIDDEN");
  const owner = noSecrets(validateOwner(context.owner)); await context.assertCurrent();
  return { ...context, owner };
}

// The native gateway supplies callbacks bound to a CURRENT authenticated
// connection. A worker gets only short-lived object grants, never that client,
// account credentials, signing key, or a renderer-selected file/URL.
export function createReleaseTransferJobs({ directory = null, verificationConfigurationPath = null, allowedStorageOrigins = [] } = {}) {
  let store, ready, closed = false; const children = new Map(), androidSources = new Set();
  const open = () => { if (closed) fail("HQ_RELEASE_TRANSFER_CLOSED"); if (!directory) fail("HQ_RELEASE_TRANSFER_CONFIGURATION_REQUIRED"); return store ??= openReleaseTransferStore(directory); };
  const ensureDirectory = () => ready ??= (async () => {
    if (!directory || closed) fail("HQ_RELEASE_TRANSFER_CONFIGURATION_REQUIRED");
    try { lstatSync(directory); } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await createEmployeeBackupPrivateDirectory(directory);
    }
    open();
  })().catch(error => { ready = null; throw error; });
  const read = (jobId, auth) => {
    if (!hash(jobId)) fail("HQ_RELEASE_TRANSFER_JOB_INVALID"); const row = open().read(jobId);
    if (!row) fail("HQ_RELEASE_TRANSFER_NOT_FOUND"); if (!same(row.owner, auth.owner)) fail("HQ_FORBIDDEN"); return row;
  };
  const selectOrigins = auth => {
    const native = auth.storageOrigins ?? [], configured = allowedStorageOrigins;
    if (!Array.isArray(native) || !Array.isArray(configured)) fail("HQ_RELEASE_TRANSFER_CONFIGURATION_REQUIRED");
    const selected = native.length ? configured.length ? native.filter(value => configured.includes(value)) : native : configured;
    if (!selected.length) fail("HQ_RELEASE_TRANSFER_CONFIGURATION_REQUIRED");
    return [...new Set(selected.map(origin => validateReleaseTransferOrigin(origin)))].sort();
  };
  const launch = (row, auth, origins) => {
    const env = { ...process.env }; delete env.NODE_OPTIONS; delete env.NODE_PATH;
    const child = fork(workerPath, [], { env, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const handle = { child, runId: row.runId }; children.set(row.jobId, handle);
    const respond = (id, response) => { if (child.connected) child.send({ type: "response", id, ...response }, () => {}); };
    child.on("message", async message => {
      if (!exact(message, ["type", "id", "phase"]) || message.type !== "request" || !Number.isSafeInteger(message.id)
        || !["current", "prepare", "complete"].includes(message.phase)) return;
      try {
        if (closed) fail("HQ_RELEASE_TRANSFER_CLOSED"); const current = read(row.jobId, auth);
        if (current.runId !== row.runId || current.cancelRequested) fail("HQ_RELEASE_TRANSFER_CANCELLED");
        await auth.assertCurrent(current.prepareRequest.storeId);
        let result = null;
        if (message.phase !== "current") {
          const request = message.phase === "prepare" ? current.prepareRequest : current.completion;
          if (!request) fail("HQ_RELEASE_TRANSFER_JOB_CHANGED"); result = await auth.exchange(request);
          validateReleaseTransferResponse(request, result); assertReceiptOwner(result.receipt, auth.owner);
          if (current.prepared && (!same(result.receipt.file, current.prepared.receipt.file) || !same(result.receipt.object, current.prepared.receipt.object)
            || !same(result.receipt.release, current.prepared.receipt.release) || !same(result.receipt.pc, current.prepared.receipt.pc))) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
          if (message.phase === "prepare" && current.prepared && !same({ acknowledged: result.acknowledged, operationId: result.operationId, receipt: result.receipt }, current.prepared)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
        }
        await auth.assertCurrent(current.prepareRequest.storeId); respond(message.id, { ok: true, result });
      } catch (error) { respond(message.id, { ok: false, code: safeError(error) }); }
    });
    const ended = code => {
      if (children.get(row.jobId) === handle) children.delete(row.jobId);
      if (!closed) try { open().change(row.jobId, previous => previous?.runId === row.runId && ["running", "prepared"].includes(previous.state)
        ? { ...previous, state: previous.verification ? "verified" : previous.cancelRequested ? "cancelled" : "paused", code } : null); } catch { /* recovery reads the durable record */ }
    };
    child.once("error", () => ended("HQ_RELEASE_TRANSFER_WORKER_UNAVAILABLE"));
    child.once("exit", () => ended("HQ_RELEASE_TRANSFER_INTERRUPTED"));
    child.send({ schema: RELEASE_TRANSFER_WORKER_SCHEMA, directory, verificationConfigurationPath, jobId: row.jobId,
      runId: row.runId, origins }, error => { if (error) ended("HQ_RELEASE_TRANSFER_WORKER_UNAVAILABLE"); });
    child.unref(); child.channel?.unref();
  };
  const start = async (direction, input, context) => {
    input = validateReleaseTransferJobInput(direction, input); const auth = await authContext(context), origins = selectOrigins(auth);
    if (direction === "upload" && (auth.owner.role !== "hq" || !verificationConfigurationPath)) fail("HQ_RELEASE_TRANSFER_CONFIGURATION_REQUIRED");
    const jobId = releaseTransferJobId(input, auth.owner), prepareRequest = { ...input.request, action: `release.transfer.prepare${direction === "upload" ? "Upload" : "Download"}`, jobId };
    await auth.assertCurrent(prepareRequest.storeId); await ensureDirectory(); let created = false;
    const row = open().change(jobId, previous => {
      if (previous) { if (!same(previous.owner, auth.owner) || !same(previous.input, input)) fail("HQ_ID_REUSED"); return null; }
      created = true; return { schema: RELEASE_TRANSFER_JOB_SCHEMA, jobId, direction, input, owner: auth.owner, prepareRequest,
        requestHash: digest(prepareRequest), at: Date.now(), state: "prepared", runId: randomBytes(32).toString("hex"), workerPid: null,
        bytes: 0, prepared: null, uploadUrl: null, checkpoint: null, verification: null, completion: null, receipt: null, code: null, cancelRequested: false };
    });
    await auth.assertCurrent(prepareRequest.storeId);
    if (created) try { launch(row, auth, origins); }
    catch { open().change(jobId, previous => previous?.runId === row.runId ? { ...previous, state: "paused", code: "HQ_RELEASE_TRANSFER_WORKER_UNAVAILABLE" } : null); }
    return publicStatus(read(jobId, auth), children.get(jobId));
  };
  const status = async (input, context) => {
    if (!exact(input, ["jobId"])) fail("HQ_RELEASE_TRANSFER_JOB_INVALID"); const auth = await authContext(context); await ensureDirectory(); const row = read(input.jobId, auth);
    await auth.assertCurrent(row.prepareRequest.storeId); return publicStatus(read(input.jobId, auth), children.get(input.jobId));
  };
  const checkKey = id => `file-check:${id}`;
  const readCheck = (input, auth) => {
    const job = read(input.jobId, auth); completedReceivedReceipt(job);
    const row = open().readFileCheck(checkIdFor(input, auth.owner));
    if (!row) fail("HQ_RELEASE_TRANSFER_NOT_FOUND");
    if (row.originalHash !== digest(job) || !same(row.owner, auth.owner) || !same(row.file, job.receipt.receipt.file)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
    return { row, job };
  };
  const launchCheck = (row, auth) => {
    const env = { ...process.env }; delete env.NODE_OPTIONS; delete env.NODE_PATH;
    const child = fork(workerPath, [], { env, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const key = checkKey(row.checkId), handle = { child, runId: row.runId }; children.set(key, handle);
    child.on("message", async message => {
      if (!exact(message, ["type", "id", "phase"]) || message.type !== "request" || !Number.isSafeInteger(message.id) || message.phase !== "current") return;
      let response;
      try {
        if (closed) fail("HQ_RELEASE_TRANSFER_CLOSED");
        const current = readCheck({ jobId: row.jobId, operationId: row.operationId }, auth);
        if (current.row.runId !== row.runId) fail("HQ_RELEASE_TRANSFER_CHECK_CHANGED");
        await auth.assertCurrent(current.job.prepareRequest.storeId);
        readCheck({ jobId: row.jobId, operationId: row.operationId }, auth);
        response = { ok: true, result: null };
      } catch (error) { response = { ok: false, code: safeError(error) }; }
      if (child.connected) child.send({ type: "response", id: message.id, ...response }, () => {});
    });
    const ended = code => {
      if (children.get(key) === handle) children.delete(key);
      if (!closed) try { open().changeFileCheck(row.checkId, previous => previous?.runId === row.runId && ["prepared", "running"].includes(previous.state)
        ? { ...previous, state: "failed", checkedAt: new Date().toISOString(), code } : null); } catch { /* preserved pending outcome remains unknown */ }
    };
    child.once("error", () => ended("HQ_RELEASE_TRANSFER_WORKER_UNAVAILABLE"));
    child.once("exit", () => ended("HQ_RELEASE_TRANSFER_INTERRUPTED"));
    child.send({ schema: RELEASE_FILE_CHECK_WORKER_SCHEMA, directory, jobId: row.jobId, checkId: row.checkId, runId: row.runId },
      error => { if (error) ended("HQ_RELEASE_TRANSFER_WORKER_UNAVAILABLE"); });
    child.unref(); child.channel?.unref();
  };
  const fileVerificationStatus = async (input, context) => {
    input = validateReceivedFileCheckInput(input); const auth = await authContext(context); await ensureDirectory();
    const { job } = readCheck(input, auth); await auth.assertCurrent(job.prepareRequest.storeId);
    const { row } = readCheck(input, auth); return publicFileCheck(row, children.get(checkKey(row.checkId)));
  };
  const currentInstallationEvidence = async (jobId, auth, android = false) => {
    const completed = android ? completedAndroidReceipt : completedWindowsReceipt;
    const original = read(jobId, auth); completed(original);
    const receipt = original.receipt.receipt, request = evidenceRequest(receipt, android ? "androidInstallEvidence" : "installEvidence");
    await auth.assertCurrent(receipt.storeId);
    const result = await auth.exchange(request);
    await auth.assertCurrent(receipt.storeId);
    const current = read(jobId, auth); completed(current);
    if (!same(current, original)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
    validateReleaseTransferResponse(request, result);
    if (result.organizationId !== auth.owner.organizationId || !same(result.registration, receipt.release)
      || !same(android ? result.apkFile : result.installerFile, { path: receipt.file.name, bytes: receipt.file.bytes, sha256: receipt.file.sha256 })
      || result.observedAt < receipt.at) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
    return { original, evidence: noSecrets(result) };
  };
  return Object.freeze({
    upload: (input, context) => start("upload", input, context), receive: (input, context) => start("download", input, context), status, result: status,
    fileVerificationStatus, fileVerificationResult: fileVerificationStatus,
    async installEvidence(input, context) {
      if (!exact(input, ["jobId"])) fail("HQ_RELEASE_TRANSFER_JOB_INVALID");
      const auth = await authContext(context); await ensureDirectory();
      const { evidence } = await currentInstallationEvidence(input.jobId, auth);
      // This is a fresh central observation for the exact completed receipt.
      // It neither persists an installation approval nor checks/opens/runs the
      // local file. The installer must recheck that file and its Windows trust.
      return evidence;
    },
    async androidInstallEvidence(input, context) {
      if (!exact(input, ["jobId"])) fail("HQ_RELEASE_TRANSFER_JOB_INVALID");
      const auth = await authContext(context); await ensureDirectory();
      const { evidence } = await currentInstallationEvidence(input.jobId, auth, true);
      // Exact registered facts only; this does not publish an APK to phones,
      // inspect an installed device, create an install attempt, or run a file.
      return evidence;
    },
    // Private host source. No native/renderer route or device offer is opened.
    async openAndroidSource(input, context, options = {}) {
      if (!exact(input, ["jobId"]) || !exact(options, Object.hasOwn(options ?? {}, "signal") ? ["signal"] : [])
        || options.signal !== undefined && !(options.signal instanceof AbortSignal)) fail("HQ_RELEASE_TRANSFER_JOB_INVALID");
      const { jobId } = noSecrets(input), { signal } = options;
      const auth = await authContext(context); await ensureDirectory();
      const { original, evidence } = await currentInstallationEvidence(jobId, auth, true);
      const assertCurrent = async () => {
        if (closed) fail("HQ_RELEASE_TRANSFER_CLOSED"); if (signal?.aborted) fail("HQ_RELEASE_TRANSFER_CANCELLED");
        if (!same(context.owner, auth.owner)) fail("HQ_FORBIDDEN");
        const current = read(jobId, auth); completedAndroidReceipt(current);
        if (!same(current, original)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
        await auth.assertCurrent(original.receipt.receipt.storeId);
        if (closed) fail("HQ_RELEASE_TRANSFER_CLOSED"); if (signal?.aborted) fail("HQ_RELEASE_TRANSFER_CANCELLED");
        if (!same(context.owner, auth.owner)) fail("HQ_FORBIDDEN");
        const after = read(jobId, auth); completedAndroidReceipt(after);
        if (!same(after, original)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
      };
      let file, source, opening, releaseOpening;
      try {
        await assertCurrent();
        file = await openReceivedReleaseFile({ directory, jobId, file: completedAndroidReceipt(original), signal });
        // Own the FD during the asynchronous authorization check as well as
        // after handoff. Parent close/abort must not wait for that callback.
        let closing;
        const aborted = () => opening.close().catch(() => {});
        releaseOpening = () => { signal?.removeEventListener("abort", aborted); androidSources.delete(opening); };
        opening = { close() { if (!closing) { releaseOpening(); closing = file.close(); } return closing; } };
        androidSources.add(opening); signal?.addEventListener("abort", aborted, { once: true });
        if (closed || signal?.aborted) await opening.close();
        await assertCurrent(); await file.assertCurrent(); await assertCurrent();
        source = createReceivedAndroidPackageSource({ source: file, evidence, assertCurrent, signal,
          onClose: () => androidSources.delete(source) });
        releaseOpening(); androidSources.add(source);
        await source.status(); return source;
      } catch (error) { await (source ? source.close() : opening ? opening.close() : file?.close()); throw error; }
    },
    // Private desktop-host API. This path is not a renderer business method.
    // Persist the receipt/evidence before the host attempts quiescence. Reuse
    // never authorizes execution: every call obtains a fresh central reading.
    async prepareInstallation(input, context) {
      input = validateReceivedFileCheckInput(input); const auth = await authContext(context); await ensureDirectory();
      const { original, evidence } = await currentInstallationEvidence(input.jobId, auth);
      if (evidence.installationProtocol?.protocol !== "BC-WINDOWS-CONTROLLED-UPDATE-1"
        || evidence.installationProtocol?.option !== "/BC-CONTROLLED-UPDATE-v1"
        || evidence.installationProtocol?.installerSha256 !== evidence.installerFile.sha256) fail("HQ_RELEASE_INSTALL_PROTOCOL_REQUIRED");
      if (!evidence.formatDeclarations || !evidence.clientFormats) fail("HQ_RELEASE_INSTALL_FORMATS_REQUIRED");
      const preparationId = installationPreparationId(input, auth.owner);
      const workDirectory = join(directory, `installation-${preparationId}`);
      try { lstatSync(workDirectory); }
      catch (error) {
        if (error.code !== "ENOENT") throw error;
        try { await createEmployeeBackupPrivateDirectory(workDirectory); }
        catch (error) { if (!["PATH_EXISTS", "EEXIST", "HQ_BACKUP_PRIVATE_PATH_EXISTS"].includes(error.code)) throw error; }
      }
      const [work] = inspectEmployeeBackupPrivatePaths([{ path: workDirectory, directory: true }]); work.assertCurrent();
      await auth.assertCurrent(original.prepareRequest.storeId);
      const { row, created } = open().prepareInstallation({ schema: RELEASE_INSTALL_PREPARATION_SCHEMA, ...input,
        preparationId, owner: auth.owner, originalHash: digest(original), preparedAt: new Date().toISOString(), evidence });
      const abortBeforeDelivery = () => {
        if (!created) return;
        // This capability records only this call's new, undelivered attempt;
        // it grants no authority and does not overwrite a helper observation.
        if (!same(open().readInstallationPreparation(row.preparationId), row)
          || !same(open().read(row.jobId), original)) fail("HQ_RELEASE_INSTALL_PREPARATION_CHANGED");
        work.assertCurrent();
        const filename = join(workDirectory, "installation-result.json");
        const [target] = inspectEmployeeBackupPrivatePaths([{ path: filename, allowMissing: true }]);
        if (target.info) return;
        let fd;
        try {
          fd = openSync(filename, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
          writeFileSync(fd, JSON.stringify({ schema: WINDOWS_INSTALL_RESULT_SCHEMA, preparationId: row.preparationId,
            jobId: row.jobId, operationId: row.operationId, evidenceHash: digest(evidenceIdentity(row.evidence)),
            version: row.evidence.product.version, state: "not_started", code: "INSTALL_PRECOMMIT_FAILED", updatedAt: new Date().toISOString() }));
          fsyncSync(fd); work.assertCurrent();
        } catch (error) { if (error.code !== "EEXIST") throw error; }
        finally { if (fd !== undefined) closeSync(fd); }
      };
      try {
        if (created) context.onInstallationPreparationCreated?.(abortBeforeDelivery);
        await auth.assertCurrent(original.prepareRequest.storeId);
        if (!same(read(input.jobId, auth), original)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
        // File name is derived from the owned job. Rust must still acquire and
        // retain the exact file/parent handles and verify current Windows trust.
        return { schema: row.schema, preparationId: row.preparationId, ...input, preparedAt: row.preparedAt,
          installerPath: join(directory, `${input.jobId}.exe`), workDirectory, evidenceHash: digest(evidenceIdentity(row.evidence)), evidence,
          semantics: { ...RELEASE_INSTALL_PREPARATION_SEMANTICS } };
      } catch (error) { try { abortBeforeDelivery(); } catch {} throw error; }
    },
    async installationStatus(input, context) {
      if (!exact(input, ["jobId"])) fail("HQ_RELEASE_TRANSFER_REQUEST_INVALID");
      const auth = await authContext(context); await ensureDirectory();
      const original = read(input.jobId, auth); completedWindowsReceipt(original);
      const row = open().latestInstallationPreparation(input.jobId);
      let latest = null;
      if (row) {
        if (!same(row.owner, auth.owner) || row.originalHash !== digest(original)) fail("HQ_RELEASE_INSTALL_PREPARATION_CHANGED");
        // A missing/interrupted result remains unconfirmed. Never infer success
        // from an exit code, a new version number or the absence of a worker.
        const result = readInstallationResult(directory, row);
        latest = { preparationId: row.preparationId, operationId: row.operationId, preparedAt: row.preparedAt,
          version: row.evidence.product.version, result };
      }
      await auth.assertCurrent(original.prepareRequest.storeId);
      if (!same(read(input.jobId, auth), original)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
      return { schema: WINDOWS_INSTALL_STATUS_SCHEMA, jobId: input.jobId, latest };
    },
    async verifyReceived(input, context) {
      input = validateReceivedFileCheckInput(input); const auth = await authContext(context); await ensureDirectory();
      const job = read(input.jobId, auth), file = completedReceivedReceipt(job); await auth.assertCurrent(job.prepareRequest.storeId);
      const checkId = checkIdFor(input, auth.owner); let created = false;
      const row = open().changeFileCheck(checkId, previous => {
        if (previous) return null;
        created = true;
        return { schema: FILE_CHECK_SCHEMA, ...input, checkId, owner: auth.owner, originalHash: digest(job), file,
          state: "prepared", startedAt: new Date().toISOString(), checkedAt: null, workerPid: null, runId: randomBytes(32).toString("hex"), code: null };
      });
      await auth.assertCurrent(job.prepareRequest.storeId); readCheck(input, auth);
      if (created) try { launchCheck(row, auth); }
      catch { open().changeFileCheck(checkId, previous => previous?.state === "prepared"
        ? { ...previous, state: "failed", checkedAt: new Date().toISOString(), code: "HQ_RELEASE_TRANSFER_WORKER_UNAVAILABLE" } : null); }
      const current = readCheck(input, auth).row; return publicFileCheck(current, children.get(checkKey(checkId)));
    },
    async resume(input, context) {
      if (!exact(input, ["jobId"])) fail("HQ_RELEASE_TRANSFER_JOB_INVALID"); const auth = await authContext(context); await ensureDirectory(); const row = read(input.jobId, auth);
      await auth.assertCurrent(row.prepareRequest.storeId);
      if (row.state === "completed" || children.has(row.jobId) && !["paused", "cancelled"].includes(row.state)) return publicStatus(row, children.get(row.jobId));
      if (publicStatus(row, null).state === "unknown") fail("HQ_RELEASE_TRANSFER_STATE_UNKNOWN");
      // Recovering the original completion performs no Storage HTTP or new
      // grant issuance. Missing Storage configuration cannot hide that ACK.
      const origins = row.verification ? [] : selectOrigins(auth);
      const next = open().change(row.jobId, previous => {
        if (!same(previous, row)) fail("HQ_RELEASE_TRANSFER_CHANGED");
        return { ...row, state: row.verification ? "verified" : "prepared", runId: randomBytes(32).toString("hex"), workerPid: null, cancelRequested: false, code: null };
      });
      await auth.assertCurrent(row.prepareRequest.storeId); launch(next, auth, origins);
      return publicStatus(read(row.jobId, auth), children.get(row.jobId));
    },
    async cancel(input, context) {
      if (!exact(input, ["jobId"])) fail("HQ_RELEASE_TRANSFER_JOB_INVALID"); const auth = await authContext(context); await ensureDirectory(); const row = read(input.jobId, auth);
      await auth.assertCurrent(row.prepareRequest.storeId);
      if (row.state !== "completed") open().change(row.jobId, previous => ({ ...previous, cancelRequested: true,
        ...(!children.has(row.jobId) && !["running", "prepared"].includes(previous.state) ? { state: "cancelled", code: "HQ_RELEASE_TRANSFER_CANCELLED" } : {}) }));
      const child = children.get(row.jobId)?.child; if (child?.connected) child.send({ type: "cancel" }, () => {});
      return publicStatus(read(row.jobId, auth), children.get(row.jobId));
    },
    async close() {
      if (closed) return; closed = true;
      await Promise.all([...androidSources].map(source => source.close()));
      const endings = [...children.values()].map(({ child }) => new Promise(resolveEnd => {
        const timer = setTimeout(() => { child.kill(); resolveEnd(); }, 2000);
        child.once("exit", () => { clearTimeout(timer); resolveEnd(); });
        if (child.connected) child.send({ type: "cancel" }, () => {}); else { clearTimeout(timer); resolveEnd(); }
      }));
      await Promise.all(endings); children.clear(); store?.close();
    },
  });
}

export async function runReceivedFileCheck(task, { call, signal }) {
  if (!exact(task, ["schema", "directory", "jobId", "checkId", "runId"]) || task.schema !== RELEASE_FILE_CHECK_WORKER_SCHEMA
    || !hash(task.jobId) || !hash(task.checkId) || !hash(task.runId) || typeof call !== "function") fail("HQ_RELEASE_TRANSFER_REQUEST_INVALID");
  const store = openReleaseTransferStore(task.directory); let source;
  const read = () => {
    if (signal.aborted) fail("HQ_RELEASE_TRANSFER_CANCELLED");
    const row = store.readFileCheck(task.checkId), job = store.read(task.jobId);
    completedReceivedReceipt(job);
    if (!row || row.jobId !== task.jobId || row.runId !== task.runId || row.originalHash !== digest(job)
      || !same(row.owner, job.owner) || !same(row.file, job.receipt.receipt.file)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
    return row;
  };
  const current = async () => { read(); await call("current"); read(); };
  try {
    store.changeFileCheck(task.checkId, previous => {
      read(); if (previous.state !== "prepared" || previous.workerPid !== null) fail("HQ_RELEASE_TRANSFER_ALREADY_RUNNING");
      return { ...previous, state: "running", workerPid: process.pid };
    });
    await current(); const row = read();
    source = await openReceivedReleaseFile({ directory: task.directory, jobId: task.jobId, file: row.file, signal });
    await current(); await source.assertCurrent(); read();
    store.changeFileCheck(task.checkId, previous => ({ ...previous, state: "passed", checkedAt: new Date().toISOString(), code: null }));
  } catch (error) {
    try { store.changeFileCheck(task.checkId, previous => previous?.runId === task.runId && ["prepared", "running"].includes(previous.state)
      ? { ...previous, state: "failed", checkedAt: new Date().toISOString(), code: fileCheckError(error) } : null); } catch { /* never fabricate a current file result */ }
    throw error;
  } finally { await source?.close(); store.close(); }
}

async function managedSource(row, configurationPath) {
  if (!configurationPath) fail("HQ_RELEASE_TRANSFER_CONFIGURATION_REQUIRED");
  const loaded = await openReleaseVerificationJobConfiguration(configurationPath); let store;
  try {
    store = openReleaseVerificationJobStore(loaded.configuration.jobsDirectory);
    const job = store.read(row.input.verificationJobId), config = loaded.configuration, ref = row.prepared.receipt.release;
    const candidate = config.candidates.find(item => item.candidateId === row.input.candidateId);
    if (!job || job.state !== "completed" || job.jobId !== row.input.verificationJobId || job.candidateId !== row.input.candidateId
      || job.configurationHash !== loaded.hash || job.proofHash !== ref.proofHash || job.proofHash !== digest(job.proof)
      || !same(job.challenge, job.proof?.payload.challenge) || !candidate?.installerFile || candidate.profileId !== job.challenge.profile.profileId
      || job.challenge.releaseId !== ref.releaseId || job.challenge.storeId !== ref.storeId || job.challenge.organizationId !== row.owner.organizationId
      || job.challenge.accountId !== row.owner.accountId || job.challenge.pcFingerprint256 !== row.owner.pcFingerprint256) fail("HQ_RELEASE_TRANSFER_VERIFICATION_JOB_CHANGED");
    const producer = config.producer, trustedProducers = [{ producerId: producer.producerId, keyId: producer.keyId,
      organizationId: producer.organizationId, audienceId: producer.audienceId, publicKeyPem: producer.publicKeyPem, profiles: producer.profiles.map(item => item.profile) }];
    verifyReleaseVerificationProof(job.proof, { challenge: job.challenge, trustedProducers, audienceId: producer.audienceId, now: job.proof.payload.issuedAt });
    const evidence = job.proof.payload.evidence, file = evidence.product.platform === "android" ? evidence.artifact.files[0] : evidence.installerFile;
    if (evidence.product.edition !== "store" || !file || !same({ kind: evidence.product.platform === "android" ? "android_apk" : "windows_installer",
      name: file.path, bytes: file.bytes, sha256: file.sha256 }, row.prepared.receipt.file)) fail("HQ_RELEASE_TRANSFER_VERIFICATION_JOB_CHANGED");
    loaded.assertCurrent();
    return { filename: candidate.installerFile, assertCurrent() { loaded.assertCurrent(); if (!same(store.read(job.jobId), job)) fail("HQ_RELEASE_TRANSFER_VERIFICATION_JOB_CHANGED"); },
      close() { store.close(); loaded.close(); } };
  } catch (error) { store?.close(); loaded.close(); throw error; }
}

export async function runReleaseTransferJob(task, { call, signal }) {
  if (!exact(task, ["schema", "directory", "verificationConfigurationPath", "jobId", "runId", "origins"])
    || task.schema !== RELEASE_TRANSFER_WORKER_SCHEMA || !hash(task.jobId) || !hash(task.runId) || typeof call !== "function") fail("HQ_RELEASE_TRANSFER_JOB_INVALID");
  const store = openReleaseTransferStore(task.directory); let source, destination, managed, row;
  const read = () => {
    const current = store.read(task.jobId);
    if (!current || current.runId !== task.runId || current.cancelRequested || signal.aborted) fail("HQ_RELEASE_TRANSFER_CANCELLED"); return current;
  };
  const change = update => { row = store.change(task.jobId, previous => { read(); return update(previous); }); return row; };
  const current = async () => { read(); managed?.assertCurrent(); await call("current"); read(); };
  try {
    row = read();
    if (!["prepared", "verified"].includes(row.state) || row.workerPid !== null) fail("HQ_RELEASE_TRANSFER_ALREADY_RUNNING");
    change(previous => ({ ...previous, state: "running", workerPid: process.pid })); await current();
    if (!row.verification) {
      const response = await call("prepare"); validateReleaseTransferResponse(row.prepareRequest, response); assertReceiptOwner(response.receipt, row.owner);
      const { capability: grant, ...prepared } = response;
      if (row.prepared && !same(row.prepared, prepared)) fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
      change(previous => ({ ...previous, prepared }));
      const file = validateReleaseTransferFile(prepared.receipt.file), object = prepared.receipt.object;
      const http = createReleaseTransferHttp({ allowedOrigins: task.origins });
      let verification;
      if (row.direction === "upload") {
        managed = await managedSource(row, task.verificationConfigurationPath);
        source = await openReleaseTransferSource(managed.filename, file, { signal }); await current();
        verification = await http.upload({ source, file, object, capability: grant, uploadUrl: row.uploadUrl, signal, assertCurrent: current,
          checkpoint: async point => { change(previous => ({ ...previous, uploadUrl: point.uploadUrl, bytes: point.bytes })); } });
      } else {
        destination = await openReleaseTransferDestination({ directory: task.directory, jobId: row.jobId, file, checkpoint: row.checkpoint, signal }); await current();
        verification = await http.download({ destination, file, object, capability: grant, signal, assertCurrent: current,
          checkpoint: async point => { change(previous => ({ ...previous, checkpoint: point, bytes: point.bytes })); } });
      }
      await current();
      change(previous => { const next = { ...previous, state: "verified", bytes: file.bytes, verification }; return { ...next, completion: completeRequest(next) }; });
    } else if (row.direction === "download") {
      // Before recovering a lost central ACK, re-open the managed completed
      // file. A deleted/replaced installer is never called ready to install.
      destination = await openReleaseTransferDestination({ directory: task.directory, jobId: row.jobId, file: row.prepared.receipt.file, checkpoint: row.checkpoint, signal });
      if (!destination.completed) fail("HQ_RELEASE_TRANSFER_FILE_CHANGED"); await destination.verify();
    }
    await current(); const receipt = await call("complete"); validateReleaseTransferResponse(row.completion, receipt);
    assertReceiptOwner(receipt.receipt, row.owner); await current();
    change(previous => ({ ...previous, state: "completed", receipt, code: null }));
  } catch (error) {
    // Close active file handles before publishing a resumable terminal state.
    // Another process must not resume the same destination while we own it.
    await source?.close(); source = null; await destination?.close(); destination = null;
    managed?.close(); managed = null;
    // The preserved verification/completion request can recover a server ACK
    // even if the earlier response or this local commit was lost.
    try { store.change(task.jobId, previous => previous?.runId === task.runId && previous.state !== "completed"
      ? { ...previous, state: previous.verification ? "verified" : previous.cancelRequested || signal.aborted ? "cancelled" : "paused", code: safeError(error) } : null); } catch { /* no fabricated completion */ }
    throw error;
  } finally { await source?.close(); await destination?.close(); managed?.close(); store.close(); }
}
