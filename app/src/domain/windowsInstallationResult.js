import { directoryId } from "./headquartersDirectory.js";
import { releaseRegistrationExact as exact, releaseRegistrationHashValid as hash } from "./headquartersReleaseRegistration.js";

export const WINDOWS_INSTALL_RESULT_SCHEMA = "BC-WINDOWS-INSTALL-RESULT-1";
export const WINDOWS_INSTALL_STATUS_SCHEMA = "BC-HQ-WINDOWS-INSTALL-STATUS-1";
const states = new Set(["preparing", "not_started", "parent_wait", "installing", "installed_verified", "restart_requested", "startup_verified", "failed", "unknown"]);
const observations = new Set(["INSTALL_PRECOMMIT", "INSTALL_PRECOMMIT_FAILED", "COMMITTED", "INSTALLER_STARTING", "INSTALLED_FILES_VERIFIED", "RESTART_REQUESTED"]);
const fail = () => { throw Object.assign(new Error("HQ_RELEASE_INSTALL_RESULT_INVALID"), { code: "HQ_RELEASE_INSTALL_RESULT_INVALID" }); };

// The helper's result is a local execution observation. In particular, a new
// process launch does not establish that its database and UI started correctly.
export function validateWindowsInstallationResult(value, expected) {
  if (!exact(value, ["schema", "preparationId", "jobId", "operationId", "evidenceHash", "version", "state", "code", "updatedAt"])
    || value.schema !== WINDOWS_INSTALL_RESULT_SCHEMA || !hash(value.preparationId) || !hash(value.jobId) || !hash(value.evidenceHash)
    || !directoryId(value.operationId) || !states.has(value.state)
    || typeof value.version !== "string" || !value.version || value.version.length > 160
    || typeof value.updatedAt !== "string" || !Number.isFinite(Date.parse(value.updatedAt))
    || value.code !== null && !observations.has(value.code) && !/^(?:INSTALL_[A-Z_0-9]+|INSTALLER_[A-Z_0-9]+|WINDOWS_INSTALL_[A-Z_0-9]+|WINDOWS_INSTALLER_[A-Z_0-9]+)$/u.test(value.code ?? "")
    || ["failed", "unknown"].includes(value.state) && value.code === null
    || value.state === "preparing" && value.code !== "INSTALL_PRECOMMIT"
    || value.state === "not_started" && value.code !== "INSTALL_PRECOMMIT_FAILED"
    || (value.state === "startup_verified") !== (value.code === "INSTALL_STARTUP_VERIFIED")
    || Object.entries(expected).some(([key, item]) => value[key] !== item)) fail();
  return value;
}

export function validateWindowsInstallationStatus(value, jobId) {
  if (!exact(value, ["schema", "jobId", "latest"]) || value.schema !== WINDOWS_INSTALL_STATUS_SCHEMA || value.jobId !== jobId || !hash(jobId)) fail();
  const row = value.latest;
  if (row === null) return value;
  if (!exact(row, ["preparationId", "operationId", "preparedAt", "version", "result"])
    || !hash(row.preparationId) || !directoryId(row.operationId) || !Number.isFinite(Date.parse(row.preparedAt))
    || typeof row.version !== "string" || !row.version || row.version.length > 160) fail();
  if (row.result !== null) validateWindowsInstallationResult(row.result, { jobId, preparationId: row.preparationId, operationId: row.operationId, version: row.version });
  return value;
}
