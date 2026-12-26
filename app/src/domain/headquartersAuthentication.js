import { directoryId, directoryLogin, directoryError as fail } from "./headquartersDirectory.js";
import { centralSessionHoursValid } from "./centralSessionPolicy.js";

export const DIRECTORY_AUTH_SCHEMA = "BC-HQ-AUTH-1";
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...fields].sort().join();
export const centralPasswordValid = value => typeof value === "string" && [...value].length >= 8
  && [...value].length <= 128 && !/[\u0000-\u001f\u007f]/.test(value);
export const centralTokenValid = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
export const centralLoginEmail = value => typeof value === "string" && value.length <= 254 && value === value.trim()
  && /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(value)
  && value.split('@')[0].length <= 64;

// Secrets are permitted ONLY on this transient authentication channel. Never
// put these requests in a directory operation, audit, IndexedDB or sync queue.
export function validateDirectoryAuthRequest(value) {
  const fields = { "auth.login": ["storeId", "loginName", "password"], "auth.logout": ["sessionToken"], "auth.resume": ["sessionToken"],
    "auth.password.change": ["sessionToken", "currentPassword", "newPassword"],
    "auth.account.prepare": ["sessionToken"],
    "auth.account.close": ["sessionToken", "operationId", "expectedAccountRevision", "confirmed", "lastDirectorAcknowledged"],
    "auth.account.status": ["sessionToken", "operationId"] }[value?.action];
  const durationFields = value?.action === "auth.login" && Object.hasOwn(value, "sessionHours") ? ["sessionHours"] : [];
  if (!fields || !exact(value, ["schema", "action", "organizationId", ...fields, ...durationFields])
    || value.schema !== DIRECTORY_AUTH_SCHEMA || !directoryId(value.organizationId)) fail("HQ_AUTH_REQUEST_INVALID");
  if (durationFields.length && !centralSessionHoursValid(value.sessionHours)) fail("HQ_AUTH_REQUEST_INVALID");
  if (value.action === "auth.login") {
    if (!(value.storeId === null || directoryId(value.storeId)) || !(directoryLogin(value.loginName) || centralLoginEmail(value.loginName))
      || typeof value.password !== "string" || value.password.length === 0 || [...value.password].length > 128) fail("HQ_AUTH_INVALID_CREDENTIALS");
  } else if (!centralTokenValid(value.sessionToken)) fail("HQ_AUTH_LOGIN_REQUIRED");
  if (value.action === "auth.password.change" && (!centralPasswordValid(value.newPassword)
    || typeof value.currentPassword !== "string" || !value.currentPassword.length || [...value.currentPassword].length > 128)) fail("HQ_AUTH_PASSWORD_POLICY");
  if (["auth.account.close", "auth.account.status"].includes(value.action) && !directoryId(value.operationId)) fail("HQ_ACCOUNT_CLOSURE_INPUT_INVALID");
  if (value.action === "auth.account.close" && (!Number.isSafeInteger(value.expectedAccountRevision) || value.expectedAccountRevision < 1
    || value.confirmed !== true || typeof value.lastDirectorAcknowledged !== "boolean")) fail("HQ_ACCOUNT_CLOSURE_INPUT_INVALID");
  return value;
}
