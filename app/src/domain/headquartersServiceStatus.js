import { directoryId } from "./headquartersDirectory.js";

export const HEADQUARTERS_SERVICE_OBSERVATION_SCHEMA = "BC-HQ-SERVICE-OBSERVATION-1";
const fail = () => { throw Object.assign(new Error("HQ_SERVICE_STATUS_INVALID"), { code: "HQ_SERVICE_STATUS_INVALID" }); };
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => plain(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const utc = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const nullableUtc = value => value === null || utc(value);
const serviceKeys = ["schema", "databaseSchema", "startedAt", "backupConfigured", "backupState", "lastAttemptAt", "lastSuccessAt",
  "lastCode", "offDeviceBackupVerified", "restoreVerified"];
const employeeKeys = ["state", "checkedAt", "listingVerified", "complete", "code", "phase"];
const backupCodes = new Set(["HQ_BACKUP_FAILED", "HQ_BACKUP_SPACE_LOW", "HQ_PRIVATE_LOCAL_PATH_REQUIRED",
  "HQ_EMPLOYEE_BACKUP_SNAPSHOT_UNCONFIRMED", "HQ_EMPLOYEE_BACKUP_WORKER_START_FAILED", "HQ_EMPLOYEE_BACKUP_WORKER_UNCONFIRMED",
  "HQ_EMPLOYEE_BACKUP_WORKER_INTERRUPTED", "HQ_EMPLOYEE_BACKUP_WORKER_CHANNEL_FAILED"]);
const safeCode = value => value === null ? null : backupCodes.has(value) ? value : "HQ_BACKUP_FAILED";

function validateService(value) {
  if (value === null) return null;
  const keys = Object.hasOwn(value ?? {}, "employeeBackup") ? [...serviceKeys, "employeeBackup"] : serviceKeys;
  if (!exact(value, keys) || value.schema !== "BC-HQ-STATUS-1" || value.databaseSchema !== 1 || !utc(value.startedAt)
    || typeof value.backupConfigured !== "boolean" || !["not_run", "running", "saved", "failed"].includes(value.backupState)
    || !nullableUtc(value.lastAttemptAt) || !nullableUtc(value.lastSuccessAt)
    || value.lastCode !== null && !backupCodes.has(value.lastCode)
    || value.offDeviceBackupVerified !== false || value.restoreVerified !== false) fail();
  if (Object.hasOwn(value, "employeeBackup")) {
    const backup = value.employeeBackup;
    if (!exact(backup, employeeKeys) || !["closed", "processing", "checked", "unverified"].includes(backup.state)
      || !nullableUtc(backup.checkedAt) || typeof backup.listingVerified !== "boolean" || typeof backup.complete !== "boolean"
      || backup.code !== null && !backupCodes.has(backup.code)
      || ![null, "checking", "building", "retiring_original"].includes(backup.phase)) fail();
  }
  return structuredClone(value);
}

// The local maintenance source is broader than the public contract. Only these
// known status fields leave the server; raw exceptions and arbitrary codes do not.
function projectMaintenance(source) {
  if (!plain(source)) return null;
  try {
    const service = Object.fromEntries(serviceKeys.map(key => [key, source[key]]));
    service.lastCode = safeCode(service.lastCode);
    if (Object.hasOwn(source, "employeeBackup")) {
      if (!plain(source.employeeBackup)) return null;
      service.employeeBackup = Object.fromEntries(employeeKeys.map(key => [key, source.employeeBackup[key]]));
      service.employeeBackup.code = safeCode(service.employeeBackup.code);
    }
    return validateService(service);
  } catch { return null; }
}

export function createHeadquartersServiceStatusResponse({ provider, storeId, checkedAt, service = null } = {}) {
  if (!["node", "supabase"].includes(provider) || !directoryId(storeId) || !utc(checkedAt)) fail();
  const projected = provider === "node" ? projectMaintenance(service) : null;
  const maintenance = provider === "supabase" ? "unsupported" : projected ? "available" : "unavailable";
  return { service: projected, observation: { schema: HEADQUARTERS_SERVICE_OBSERVATION_SCHEMA, provider, storeId, checkedAt,
    maintenance, code: maintenance === "available" ? null : maintenance === "unsupported"
      ? "HQ_SERVICE_MAINTENANCE_UNSUPPORTED" : "HQ_SERVICE_MAINTENANCE_UNAVAILABLE" } };
}

// The authenticated business-session boundary checks and removes scope before
// this body validator. A legacy result never gains a fabricated observation.
export function validateHeadquartersServiceStatusResponse(request, result, { allowLegacy = false } = {}) {
  if (!exact(request, ["action", "storeId"]) || request.action !== "system.status" || !directoryId(request.storeId)
    || typeof allowLegacy !== "boolean") fail();
  if (allowLegacy && exact(result, ["service"])) return { service: validateService(result.service) };
  if (!exact(result, ["service", "observation"])) fail();
  const service = validateService(result.service), observation = result.observation;
  if (!exact(observation, ["schema", "provider", "storeId", "checkedAt", "maintenance", "code"])
    || observation.schema !== HEADQUARTERS_SERVICE_OBSERVATION_SCHEMA || observation.storeId !== request.storeId
    || !utc(observation.checkedAt) || !["node", "supabase"].includes(observation.provider)) fail();
  if (observation.provider === "supabase") {
    if (service !== null || observation.maintenance !== "unsupported" || observation.code !== "HQ_SERVICE_MAINTENANCE_UNSUPPORTED") fail();
  } else if (service !== null) {
    if (observation.maintenance !== "available" || observation.code !== null) fail();
  } else if (observation.maintenance !== "unavailable" || observation.code !== "HQ_SERVICE_MAINTENANCE_UNAVAILABLE") fail();
  return { service, observation: structuredClone(observation) };
}
