import { directoryId, directoryLogin, directoryName, directoryError as fail } from "./headquartersDirectory.js";
import { centralTokenValid } from "./headquartersAuthentication.js";
import { centralSessionHoursValid } from "./centralSessionPolicy.js";

export const HEADQUARTERS_MASTER_SESSION_SCHEMA = "BC-HQ-MASTER-SESSION-1";
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...fields].sort().join();
export const masterPinValid = value => typeof value === "string" && /^[0-9]{6}$/.test(value);

export function validateHeadquartersMasterSessionRequest(value) {
  const fields = {
    "master.status": ["sessionToken"],
    "master.setup": ["sessionToken", "loginName", "pin", "confirmed"],
    "master.accounts": ["sessionToken"],
    "master.create": ["sessionToken", "operationId", "loginName", "displayName", "pin", "confirmed"],
    "master.disable": ["sessionToken", "operationId", "accountId", "expectedRevision", "confirmed"],
    "master.login": ["storeId", "loginName", "pin"],
    "master.validate": ["sessionToken"],
    "master.logout": ["sessionToken"],
  }[value?.action];
  const durationFields = value?.action === "master.login" && Object.hasOwn(value, "sessionHours") ? ["sessionHours"] : [];
  const storeFields = value?.action === "master.validate" && Object.hasOwn(value, "includeStores") ? ["includeStores"] : [];
  if (!fields || !exact(value, ["schema", "action", "organizationId", ...fields, ...durationFields, ...storeFields])
    || value.schema !== HEADQUARTERS_MASTER_SESSION_SCHEMA || !directoryId(value.organizationId)) fail("HQ_MASTER_REQUEST_INVALID");
  if (durationFields.length && !centralSessionHoursValid(value.sessionHours)) fail("HQ_MASTER_REQUEST_INVALID");
  if (storeFields.length && value.includeStores !== true) fail("HQ_MASTER_REQUEST_INVALID");
  if (["master.status", "master.accounts", "master.validate", "master.logout"].includes(value.action)) {
    if (!centralTokenValid(value.sessionToken)) fail("HQ_MASTER_LOGIN_REQUIRED");
  } else if (["master.setup", "master.create"].includes(value.action)) {
    if (!centralTokenValid(value.sessionToken) || !directoryLogin(value.loginName) || !masterPinValid(value.pin) || value.confirmed !== true)
      fail("HQ_MASTER_REQUEST_INVALID");
    if (value.action === "master.create" && (!directoryName(value.displayName) || !directoryId(value.operationId))) fail("HQ_MASTER_REQUEST_INVALID");
  } else if (value.action === "master.disable") {
    if (!centralTokenValid(value.sessionToken) || !directoryId(value.operationId) || !directoryId(value.accountId)
      || !Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 1 || value.confirmed !== true) fail("HQ_MASTER_REQUEST_INVALID");
  } else if (!(value.storeId === null || directoryId(value.storeId)) || !directoryLogin(value.loginName) || !masterPinValid(value.pin)) fail("HQ_MASTER_REQUEST_INVALID");
  return value;
}
