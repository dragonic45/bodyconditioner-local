import { execFile } from "node:child_process";
import { constants, openSync, closeSync, writeSync, fsyncSync, lstatSync, fstatSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { inspectEmployeeBackupPrivatePaths, openEmployeeBackupExactFile, flushEmployeeBackupDirectory } from "../../server/headquarters/employeeBackupPrivateStorage.js";
import { directoryId } from "../../src/domain/headquartersDirectory.js";
import { releaseRegistrationExact as exact, releaseRegistrationError as fail } from "../../src/domain/headquartersReleaseRegistration.js";
import { createReleaseVerificationProducer } from "./releaseVerificationProducer.mjs";
import { releaseRegistrationDigest as digest } from "../../server/headquarters/releaseVerificationProof.js";

export const RELEASE_JOB_CONFIGURATION_SCHEMA = "BC-HQ-RELEASE-JOB-CONFIGURATION-1";
const VAULT = "BC-HQ-RELEASE-JOB-DPAPI-1";
const code = "HQ_RELEASE_JOB_CONFIGURATION_INVALID";
const absolute = value => typeof value === "string" && isAbsolute(value) && value === resolve(value);
const safeName = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(value);
const configScope = filename => `${VAULT}:${createHash("sha256").update(resolve(filename).toLowerCase()).digest("hex")}`;
const ps = String.raw`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$p=ConvertFrom-Json ([Console]::In.ReadToEnd())
$bytes=[Convert]::FromBase64String([string]$p.data)
$scope=[Text.Encoding]::UTF8.GetBytes([string]$p.scope)
if($p.action -eq 'protect') { $r=[Security.Cryptography.ProtectedData]::Protect($bytes,$scope,[Security.Cryptography.DataProtectionScope]::CurrentUser) }
elseif($p.action -eq 'unprotect') { $r=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$scope,[Security.Cryptography.DataProtectionScope]::CurrentUser) }
else { throw 'action' }
[Console]::Out.Write([Convert]::ToBase64String($r))`;

async function dpapi(action, data, scope) {
  if (process.platform !== "win32") fail("HQ_RELEASE_JOB_WINDOWS_REQUIRED");
  return new Promise((resolveResult, reject) => {
    const child = execFile(join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, timeout: 15000, maxBuffer: 512 * 1024, encoding: "utf8" },
      (error, stdout) => error ? reject(Object.assign(new Error(code), { code })) : resolveResult(stdout.trim()));
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ action, data, scope }));
  });
}

export function validateReleaseVerificationJobConfiguration(value) {
  if (!exact(value, ["schema", "producer", "jobsDirectory", "candidates"]) || value.schema !== RELEASE_JOB_CONFIGURATION_SCHEMA
    || !absolute(value.jobsDirectory) || !Array.isArray(value.candidates) || !value.candidates.length || value.candidates.length > 100) fail(code);
  createReleaseVerificationProducer(value.producer); // Same fixed profile/key checks; never runs a candidate.
  const ids = new Set();
  for (const candidate of value.candidates) {
    if (!exact(candidate, ["candidateId", "name", "profileId", "packageRoot", "installerFile"])
      || !directoryId(candidate.candidateId) || !safeName(candidate.name) || ids.has(candidate.candidateId)
      || !value.producer.profiles.some(item => item.profile.profileId === candidate.profileId)
      || !absolute(candidate.packageRoot) || candidate.installerFile !== null && !absolute(candidate.installerFile)) fail(code);
    ids.add(candidate.candidateId);
  }
  return value;
}

// Management/setup API only, never a renderer action. Generates no keys and
// never changes an existing file/directory or ACL. The whole fixed selection,
// including its purpose key, is DPAPI protected for the managed Windows user.
export async function writeReleaseVerificationJobConfiguration(filename, configuration) {
  if (!absolute(filename)) fail(code);
  const value = structuredClone(validateReleaseVerificationJobConfiguration(configuration));
  const [parent, target, jobs] = inspectEmployeeBackupPrivatePaths([
    { path: dirname(filename), directory: true }, { path: filename, allowMissing: true },
    { path: value.jobsDirectory, directory: true },
  ]);
  if (target.info) fail("HQ_RELEASE_JOB_CONFIGURATION_EXISTS");
  const plain = Buffer.from(JSON.stringify(value));
  if (plain.length > 128 * 1024) fail(code);
  let encrypted;
  try { encrypted = await dpapi("protect", plain.toString("base64"), configScope(filename)); }
  finally { plain.fill(0); value.producer.privateKeyPem = ""; }
  parent.assertCurrent(); jobs.assertCurrent();
  const fd = openSync(filename, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const bytes = Buffer.from(JSON.stringify({ schema: VAULT, protectedConfiguration: encrypted }));
    for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at, bytes.length - at);
    fsyncSync(fd); parent.assertCurrent();
  } finally { closeSync(fd); }
  flushEmployeeBackupDirectory(parent.path);
}

export async function openReleaseVerificationJobConfiguration(filename) {
  if (!absolute(filename)) fail("HQ_RELEASE_JOB_CONFIGURATION_REQUIRED");
  let file;
  try {
    file = openEmployeeBackupExactFile(filename, { maxBytes: 256 * 1024 });
    const envelope = JSON.parse(file.read());
    if (!exact(envelope, ["schema", "protectedConfiguration"]) || envelope.schema !== VAULT
      || typeof envelope.protectedConfiguration !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/u.test(envelope.protectedConfiguration)) fail(code);
    const bytes = Buffer.from(await dpapi("unprotect", envelope.protectedConfiguration, configScope(filename)), "base64");
    let configuration;
    try { configuration = validateReleaseVerificationJobConfiguration(JSON.parse(bytes)); } finally { bytes.fill(0); }
    file.assertCurrent();
    return { configuration, hash: digest(configuration), assertCurrent: () => file.assertCurrent(),
      close() { configuration.producer.privateKeyPem = ""; file.close(); } };
  } catch (error) { file?.close(); if (error.code === "ENOENT") fail("HQ_RELEASE_JOB_CONFIGURATION_REQUIRED"); throw error; }
}

export function openReleaseVerificationJobStore(directory) {
  const filename = join(directory, "release-verification-jobs.sqlite");
  const [root, initial] = inspectEmployeeBackupPrivatePaths([
    { path: directory, directory: true }, { path: filename, allowMissing: true },
    { path: filename + "-journal", allowMissing: true },
  ]);
  if (!initial.info) { const fd = openSync(filename, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600); closeSync(fd); }
  const fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)), identity = fstatSync(fd, { bigint: true });
  let db, closed = false;
  const assertCurrent = () => {
    root.assertCurrent(); const current = lstatSync(filename, { bigint: true });
    if (closed || !current.isFile() || current.isSymbolicLink() || current.nlink !== 1n || current.dev !== identity.dev || current.ino !== identity.ino) fail("HQ_RELEASE_JOB_STORAGE_CHANGED");
    try { const journal = lstatSync(filename + "-journal"); if (!journal.isFile() || journal.isSymbolicLink() || journal.nlink !== 1) fail("HQ_RELEASE_JOB_STORAGE_CHANGED"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  };
  try {
    assertCurrent(); db = new DatabaseSync(filename, { allowExtension: false });
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS release_verification_jobs (job_id TEXT PRIMARY KEY, value TEXT NOT NULL);");
    const read = id => { assertCurrent(); const row = db.prepare("SELECT value FROM release_verification_jobs WHERE job_id=?").get(id); assertCurrent(); return row ? JSON.parse(row.value) : null; };
    return { read,
      change(id, operation) {
        assertCurrent(); db.exec("BEGIN IMMEDIATE");
        try {
          const before = read(id), next = operation(before);
          if (next?.then) fail("HQ_TRANSACTION_MUST_BE_SYNCHRONOUS");
          if (next !== null) {
            if (before) db.prepare("UPDATE release_verification_jobs SET value=? WHERE job_id=?").run(JSON.stringify(next), id);
            else db.prepare("INSERT INTO release_verification_jobs(job_id,value) VALUES (?,?)").run(id, JSON.stringify(next));
          }
          assertCurrent(); db.exec("COMMIT"); return read(id);
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
      },
      close() { if (!closed) { try { db.close(); } finally { closed = true; closeSync(fd); } } },
    };
  } catch (error) { try { db?.close(); } finally { closeSync(fd); } throw error; }
}
