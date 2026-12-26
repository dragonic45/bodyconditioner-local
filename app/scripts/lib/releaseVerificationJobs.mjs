import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { directoryId } from "../../src/domain/headquartersDirectory.js";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { validateReleaseRegistrationPrincipal, validateReleaseVerificationChallenge, assertReleaseRegistrationSize,
  releaseRegistrationExact as exact, releaseRegistrationHashValid as hash, releaseRegistrationError as fail } from "../../src/domain/headquartersReleaseRegistration.js";
import { assertReleaseChallengeTrust, verifyReleaseVerificationProof, releaseRegistrationDigest as digest } from "../../server/headquarters/releaseVerificationProof.js";
import { createReleaseVerificationProducer } from "./releaseVerificationProducer.mjs";
import { openReleaseVerificationJobConfiguration, openReleaseVerificationJobStore } from "./releaseVerificationJobCustody.mjs";

const SCHEMA = "BC-HQ-RELEASE-VERIFICATION-JOB-1";
export const RELEASE_VERIFICATION_WORKER_SCHEMA = "BC-HQ-RELEASE-VERIFICATION-WORKER-1";
const children = new Map();
const worker = fileURLToPath(new URL("../run-release-verification-job.mjs", import.meta.url));
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const fields = ["schema", "jobId", "challengeHash", "requestHash", "configurationHash", "candidateId", "challenge", "binding", "createdAt",
  "launcherPid", "launchToken", "state", "workerPid", "proof", "proofHash", "code"];
const invalid = () => fail("HQ_RELEASE_JOB_RECORD_INVALID");
const pidValid = value => Number.isSafeInteger(value) && value > 0;
const binding = p => ({ organizationId: p.organizationId, storeId: p.storeId, accountId: p.actor.accountId,
  localStaffId: p.actor.localStaffId, pcId: p.pc.id, pcFingerprint256: p.pc.fingerprint256 });
const challengeBinding = c => Object.fromEntries(["organizationId", "storeId", "accountId", "localStaffId", "pcId", "pcFingerprint256"].map(key => [key, c[key]]));
const idFor = c => digest([c.organizationId, c.audienceId, c.operationId]);
const requestHash = row => digest({ configurationHash: row.configurationHash, candidateId: row.candidateId, challenge: row.challenge, binding: row.binding });
const trusted = config => [{ ...config.producer, privateKeyPem: undefined, profiles: config.producer.profiles.map(item => item.profile) }]
  .map(({ privateKeyPem, ...publicProducer }) => publicProducer);
const safeError = error => /^HQ_RELEASE_[A-Z_]+$/u.test(error?.code ?? "") ? error.code : "HQ_RELEASE_JOB_EXECUTION_FAILED";

function validateJob(row, configuration) {
  if (!exact(row, fields) || row.schema !== SCHEMA || !hash(row.jobId) || !hash(row.configurationHash)
    || !directoryId(row.candidateId) || !pidValid(row.launcherPid) || row.workerPid !== null && !pidValid(row.workerPid)
    || !Number.isSafeInteger(row.createdAt) || row.createdAt <= 0 || !/^[a-f0-9]{64}$/u.test(row.launchToken)
    || !["prepared", "running", "completed", "failed"].includes(row.state)) invalid();
  validateReleaseVerificationChallenge(row.challenge);
  if (row.jobId !== idFor(row.challenge) || row.challengeHash !== digest(row.challenge) || row.requestHash !== requestHash(row)
    || !equal(row.binding, challengeBinding(row.challenge))) invalid();
  if (row.state === "completed") {
    if (!row.proof || row.proofHash !== digest(row.proof) || row.code !== null || row.workerPid === null) invalid();
    // Historical verification allows exact result recovery after expiry. It
    // never renews the challenge or claims the server accepted this result.
    verifyReleaseVerificationProof(row.proof, { challenge: row.challenge, trustedProducers: trusted(configuration),
      audienceId: configuration.producer.audienceId, now: row.proof.payload.issuedAt });
  } else if (row.proof !== null || row.proofHash !== null || (row.state === "failed" ? !/^HQ_[A-Z_]+$/u.test(row.code ?? "") : row.code !== null)) invalid();
  if (row.state === "running" && row.workerPid === null || row.state === "prepared" && row.workerPid !== null) invalid();
  return row;
}

function inspectProcess(pid) {
  try { process.kill(pid, 0); return "alive"; }
  catch (error) { return error.code === "ESRCH" ? "dead" : "unknown"; }
}
function publicStatus(row) {
  let state = row.state, code = row.code;
  if (["prepared", "running"].includes(state)) {
    const child = children.get(row.jobId);
    if (child && child.configurationHash === row.configurationHash) {
      if (child.process.exitCode !== null || child.process.signalCode !== null) { state = "interrupted"; code = "HQ_RELEASE_JOB_INTERRUPTED"; }
      // A live, parent-owned process handle confirms the current attempt.
    } else {
      // A launcher can exit after spawning a worker that has not yet recorded
      // its PID (for example while opening DPAPI configuration). Its death is
      // not evidence that the child stopped. Only an identified worker counts.
      const processState = row.workerPid === null ? "unknown" : inspectProcess(row.workerPid);
      state = processState === "dead" ? "interrupted" : "unknown";
      code = state === "interrupted" ? "HQ_RELEASE_JOB_INTERRUPTED" : "HQ_RELEASE_JOB_STATE_UNKNOWN";
      // An extant PID after restart may have been reused. Time or a marker file
      // is never evidence that its former worker died, and never starts retry.
    }
  }
  return { jobId: row.jobId, challengeHash: row.challengeHash, state, code };
}

async function authority(context, narrow = false) {
  if (!exact(context, ["principal", "audienceId", "assertCurrent"]) || !directoryId(context.audienceId) || typeof context.assertCurrent !== "function") fail("HQ_FORBIDDEN");
  const principal = structuredClone(context.principal);
  if (narrow && exact(principal?.pc, ["role", "fingerprint256"])) {
    validateReleaseRegistrationPrincipal({ ...principal, pc: { ...principal.pc, id: "candidate-list-current-pc" } });
  } else validateReleaseRegistrationPrincipal(principal);
  const assertCurrent = async () => {
    const current = await context.assertCurrent();
    if (!equal(current, principal)) fail("HQ_AUTHORITY_REVIEW_CHANGED");
  };
  await assertCurrent(); return { principal, assertCurrent, audienceId: context.audienceId };
}

// This API is called by the authenticated native gateway, not by a renderer.
// The gateway re-reads the exact prepared challenge from the central service.
// Only a managed configuration path can select candidates, profiles and keys.
export function createReleaseVerificationJobs({ configurationPath = null } = {}) {
  let opening, loaded, store, closed = false;
  const open = async auth => {
    if (closed) fail("HQ_RELEASE_JOB_CLOSED");
    if (!configurationPath) fail("HQ_RELEASE_JOB_CONFIGURATION_REQUIRED");
    opening ??= openReleaseVerificationJobConfiguration(configurationPath).then(value => {
      if (closed) { value.close(); fail("HQ_RELEASE_JOB_CLOSED"); }
      loaded = value;
      try { store = openReleaseVerificationJobStore(value.configuration.jobsDirectory); }
      catch (error) { loaded.close(); loaded = null; throw error; }
      return value;
    });
    const value = await opening; value.assertCurrent();
    if (value.configuration.producer.organizationId !== auth.principal.organizationId || value.configuration.producer.audienceId !== auth.audienceId) fail("HQ_FORBIDDEN");
    await auth.assertCurrent(); return value;
  };
  const read = (id, auth) => {
    if (!hash(id)) fail("HQ_RELEASE_JOB_INVALID");
    loaded.assertCurrent(); const row = store.read(id);
    if (!row) fail("HQ_RELEASE_JOB_NOT_FOUND");
    if (row.configurationHash !== loaded.hash) fail("HQ_RELEASE_JOB_CONFIGURATION_CHANGED");
    validateJob(row, loaded.configuration);
    if (!equal(row.binding, binding(auth.principal)) || row.challenge.audienceId !== auth.audienceId) fail("HQ_FORBIDDEN");
    return row;
  };
  const failPrepared = (row, code) => {
    try { store.change(row.jobId, current => current?.state === "prepared" && current.launchToken === row.launchToken ? { ...current, state: "failed", code } : null); }
    catch { /* Unknown storage outcome stays unrecoverable until read; no proof is exposed. */ }
  };
  return Object.freeze({
    async candidates(context) {
      const auth = await authority(context, true), { configuration } = await open(auth);
      const items = configuration.candidates.map(candidate => ({ candidateId: candidate.candidateId, name: candidate.name,
        producerId: configuration.producer.producerId, profileId: candidate.profileId,
        product: structuredClone(configuration.producer.profiles.find(item => item.profile.profileId === candidate.profileId).profile.product) }));
      loaded.assertCurrent(); await auth.assertCurrent(); return { items };
    },
    async start(input, context) {
      if (!exact(input, ["candidateId", "challenge"]) || !directoryId(input.candidateId)) fail("HQ_RELEASE_JOB_INVALID");
      const auth = await authority(context), selected = await open(auth), configuration = selected.configuration;
      const challenge = structuredClone(validateReleaseVerificationChallenge(input.challenge));
      if (!equal(challengeBinding(challenge), binding(auth.principal)) || challenge.audienceId !== auth.audienceId) fail("HQ_FORBIDDEN");
      assertReleaseChallengeTrust(challenge, { trustedProducers: trusted(configuration), audienceId: auth.audienceId });
      const candidate = configuration.candidates.find(item => item.candidateId === input.candidateId);
      if (!candidate || candidate.profileId !== challenge.profile.profileId) fail("HQ_RELEASE_JOB_CANDIDATE_INVALID");
      const next = { schema: SCHEMA, jobId: idFor(challenge), challengeHash: digest(challenge), requestHash: "", configurationHash: selected.hash,
        candidateId: input.candidateId, challenge, binding: binding(auth.principal), createdAt: Date.now(), launcherPid: process.pid,
        launchToken: randomBytes(32).toString("hex"), state: "prepared", workerPid: null, proof: null, proofHash: null, code: null };
      next.requestHash = requestHash(next);
      let created = false;
      const row = store.change(next.jobId, previous => {
        if (previous) {
          validateJob(previous, configuration);
          if (previous.requestHash !== next.requestHash) fail("HQ_ID_REUSED");
          return null;
        }
        if (Date.now() < challenge.issuedAt || Date.now() >= challenge.expiresAt) fail("HQ_RELEASE_CHALLENGE_EXPIRED");
        created = true; return next;
      });
      try { selected.assertCurrent(); await auth.assertCurrent(); }
      catch (error) { if (created) failPrepared(row, "HQ_AUTHORITY_REVIEW_CHANGED"); throw error; }
      if (created) {
        try {
          const env = { ...process.env }; delete env.NODE_OPTIONS; delete env.NODE_PATH;
          const child = fork(worker, [], { env, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
          children.set(row.jobId, { process: child, configurationHash: loaded.hash });
          child.once("error", () => failPrepared(row, "HQ_RELEASE_JOB_WORKER_UNAVAILABLE"));
          child.send({ schema: RELEASE_VERIFICATION_WORKER_SCHEMA, configurationPath, configurationHash: loaded.hash,
            jobId: row.jobId, launchToken: row.launchToken }, error => { if (error) failPrepared(row, "HQ_RELEASE_JOB_WORKER_UNAVAILABLE"); });
          child.unref(); child.channel?.unref();
        } catch { failPrepared(row, "HQ_RELEASE_JOB_WORKER_UNAVAILABLE"); }
      }
      return publicStatus(read(row.jobId, auth));
    },
    async status(input, context) {
      if (!exact(input, ["jobId"])) fail("HQ_RELEASE_JOB_INVALID");
      const auth = await authority(context); await open(auth);
      const row = read(input.jobId, auth); await auth.assertCurrent(); return publicStatus(row);
    },
    async result(input, context) {
      if (!exact(input, ["jobId"])) fail("HQ_RELEASE_JOB_INVALID");
      const auth = await authority(context); await open(auth);
      const row = read(input.jobId, auth);
      if (row.state !== "completed") fail(publicStatus(row).code ?? "HQ_RELEASE_JOB_NOT_COMPLETED");
      const value = { jobId: row.jobId, challengeHash: row.challengeHash, proof: structuredClone(row.proof), proofHash: row.proofHash };
      assertReleaseRegistrationSize(value); loaded.assertCurrent(); await auth.assertCurrent(); return value;
    },
    close() { if (!closed) { closed = true; store?.close(); loaded?.close(); } },
  });
}

// Internal fixed worker entry, never accepts evidence or a verifier callback.
// It may finish after its UI/parent disconnects, but only a currently authorized
// native request can recover the durable result; central acceptance is separate.
export async function runReleaseVerificationJob(task) {
  if (!exact(task, ["schema", "configurationPath", "configurationHash", "jobId", "launchToken"])
    || task.schema !== RELEASE_VERIFICATION_WORKER_SCHEMA || !hash(task.configurationHash) || !hash(task.jobId) || !hash(task.launchToken)) fail("HQ_RELEASE_JOB_INVALID");
  let loaded, store, row;
  try {
    loaded = await openReleaseVerificationJobConfiguration(task.configurationPath);
    if (loaded.hash !== task.configurationHash) fail("HQ_RELEASE_JOB_CONFIGURATION_CHANGED");
    store = openReleaseVerificationJobStore(loaded.configuration.jobsDirectory);
    row = store.change(task.jobId, previous => {
      validateJob(previous, loaded.configuration);
      if (previous.configurationHash !== loaded.hash || previous.launchToken !== task.launchToken) fail("HQ_RELEASE_JOB_INVALID");
      if (previous.state !== "prepared") fail("HQ_RELEASE_JOB_ALREADY_STARTED");
      return { ...previous, state: "running", workerPid: process.pid };
    });
    const candidate = loaded.configuration.candidates.find(item => item.candidateId === row.candidateId);
    if (!candidate || candidate.profileId !== row.challenge.profile.profileId) fail("HQ_RELEASE_JOB_CANDIDATE_INVALID");
    const producer = createReleaseVerificationProducer(loaded.configuration.producer);
    const proof = await producer({ challenge: row.challenge, packageRoot: candidate.packageRoot, installerFile: candidate.installerFile });
    loaded.assertCurrent();
    const completed = { ...row, state: "completed", proof, proofHash: digest(proof) };
    validateJob(completed, loaded.configuration);
    store.change(row.jobId, previous => {
      if (!equal(previous, row)) fail("HQ_RELEASE_JOB_RECORD_CHANGED");
      return completed;
    });
    // Proof is disclosed only by result(), after this committed record exists.
    return { jobId: row.jobId, state: "completed" };
  } catch (error) {
    if (store && row) {
      try { store.change(row.jobId, previous => equal(previous, row) ? { ...row, state: "failed", code: safeError(error) } : null); }
      catch { /* A failed COMMIT never yields a proof or a false completion. */ }
    }
    throw error;
  } finally { store?.close(); loaded?.close(); }
}
