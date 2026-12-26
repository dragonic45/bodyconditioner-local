import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { createHeadquartersFirstConnectionSecrets, readHeadquartersFirstConnectionSecrets } from "../../scripts/lib/headquartersFirstConnectionSecrets.mjs";
import { createEmployeeBackupPrivateDirectory, inspectEmployeeBackupPrivatePath, openEmployeeBackupExactFile } from "../headquarters/employeeBackupPrivateStorage.js";
import { prepareAdministratorCredentialDirectory } from "./administratorCredentialStorage.js";

const SCHEMA = "BC-ADMINISTRATOR-CREDENTIAL-CANDIDATE-1";
const fail = code => { throw Object.assign(new Error(code), { code }); };
const hash = value => createHash("sha256").update(typeof value === "string" ? value : canonicalizeJson(value)).digest("hex");
const id = value => typeof value === "string" && /^[A-Za-z0-9_:.-]{1,200}$/.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...fields].sort().join();
const exists = path => { try { lstatSync(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } };

function checkedBinding(value) {
  if (!exact(value, ["organizationId", "accountId", "localStaffId", "realmId", "deviceId", "localStoreId", "requestId", "operationHash", "expectedCredentialVersion"])
    || ![value.organizationId, value.accountId, value.localStaffId, value.realmId, value.deviceId, value.localStoreId, value.requestId].every(id)
    || !digest(value.operationHash) || !Number.isSafeInteger(value.expectedCredentialVersion) || value.expectedCredentialVersion < 0) fail("HQ_ADMIN_CREDENTIAL_BINDING_INVALID");
  return structuredClone(value);
}

// Each operation creates an immutable, CurrentUser-protected candidate before
// a central credential changes. Existing owner and active credential files are
// never overwritten here. The security journal alone promotes the candidate
// to the account's active pointer after checking the confirmed server result.
export function createAdministratorCredentialCustody({ directory,
  createVault = createHeadquartersFirstConnectionSecrets, readVault = readHeadquartersFirstConnectionSecrets,
  createPrivateDirectory = createEmployeeBackupPrivateDirectory, inspectDirectory = inspectEmployeeBackupPrivatePath,
  openFile = openEmployeeBackupExactFile, prepareDirectory = prepareAdministratorCredentialDirectory } = {}) {
  if (typeof directory !== "string" || !directory) throw new TypeError("HQ_ADMIN_CREDENTIAL_DIRECTORY_REQUIRED");
  let rootPromise;
  const rootDirectory = async () => {
    rootPromise ??= prepareDirectory(resolve(directory));
    try { return await rootPromise; } catch (error) { rootPromise = undefined; throw error; }
  };
  const location = async binding => {
    const checked = checkedBinding(binding), candidateId = hash({ schema: SCHEMA, binding: checked });
    const root = await rootDirectory();
    return { root, binding: checked, candidateId, scope: `administrator-credential/${candidateId}`, path: join(root, `${candidateId}.json`) };
  };
  async function readSelected(binding, assertCurrent) {
    const selected = await location(binding);
    assertCurrent(); inspectDirectory(selected.root, { directory: true });
    const secrets = await readVault(selected.path, { scope: selected.scope, secretNames: ["initialPassword"] });
    try {
      assertCurrent();
      if (typeof secrets.initialPassword !== "string" || !secrets.initialPassword || !secrets.windowsUser?.sid) fail("HQ_ADMIN_CREDENTIAL_CANDIDATE_INVALID");
      return { selected, secret: secrets.initialPassword, windowsUserHash: hash(secrets.windowsUser.sid) };
    } finally { for (const field of ["initialPassword", "headquartersPassword", "storagePassword", "protectionPassword"]) if (Object.hasOwn(secrets, field)) secrets[field] = ""; }
  }
  async function prepare(binding, { assertCurrent = () => {} } = {}) {
    assertCurrent();
    const selected = await location(binding), root = selected.root;
    assertCurrent();
    if (!exists(root)) await createPrivateDirectory(root);
    inspectDirectory(root, { directory: true }); assertCurrent();
    if (!exists(selected.path)) {
      try { await createVault(selected.path, { scope: selected.scope }); }
      catch (error) { if (error.code !== "HQ_FIRST_CONNECTION_VAULT_EXISTS") throw error; }
    }
    const read = await readSelected(binding, assertCurrent);
    try { return { schema: SCHEMA, candidateId: read.selected.candidateId, credentialHash: hash(read.secret), windowsUserHash: read.windowsUserHash,
      binding: read.selected.binding }; }
    finally { read.secret = ""; }
  }
  async function withSecret(candidate, use, { assertCurrent = () => {} } = {}) {
    if (!exact(candidate, ["schema", "candidateId", "credentialHash", "windowsUserHash", "binding"])
      || candidate.schema !== SCHEMA || ![candidate.candidateId, candidate.credentialHash, candidate.windowsUserHash].every(digest)
      || typeof use !== "function") fail("HQ_ADMIN_CREDENTIAL_CANDIDATE_INVALID");
    assertCurrent();
    const selected = await location(candidate.binding);
    if (selected.candidateId !== candidate.candidateId) fail("HQ_ADMIN_CREDENTIAL_BINDING_CHANGED");
    const file = openFile(selected.path, { maxBytes: 64 * 1024 });
    let read;
    try {
      read = await readSelected(candidate.binding, assertCurrent); file.assertCurrent();
      if (hash(read.secret) !== candidate.credentialHash || read.windowsUserHash !== candidate.windowsUserHash) fail("HQ_ADMIN_CREDENTIAL_BINDING_CHANGED");
      assertCurrent(); const result = await use(read.secret); file.assertCurrent(); assertCurrent(); return result;
    } finally { if (read) read.secret = ""; file.close(); }
  }
  return Object.freeze({ prepare, withSecret });
}
