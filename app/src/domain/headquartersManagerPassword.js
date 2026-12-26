import { directoryId, directoryLogin, directoryError as fail } from "./headquartersDirectory.js";
import { centralPasswordValid } from "./headquartersAuthentication.js";

export const MANAGER_PASSWORD_SCHEMA = "BC-MANAGER-PASSWORD-1";
const exact = (v, fields) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...fields].sort().join();
// A password exists only on the direct TLS completion call, never on a queued
// directory mutation. The native bridge supplies organization/requester scope.
export function validateManagerPasswordInput(v) {
  const fields = { request: ["purpose", "previousRequestId"], status: [], cancel: ["requestId"], complete: ["requestId", "newPassword"] }[v?.action];
  if (!fields || !exact(v, ["action", "storeId", "loginName", ...fields]) || !(v.storeId === null || directoryId(v.storeId))
    || !directoryLogin(v.loginName) || v.action === "request" && (!["initial", "reset"].includes(v.purpose)
      || !(v.previousRequestId === null || directoryId(v.previousRequestId)))
    || Object.hasOwn(v, "requestId") && !directoryId(v.requestId)
    || v.action === "complete" && !centralPasswordValid(v.newPassword)) fail("HQ_MANAGER_PASSWORD_INVALID");
  return v;
}
export function validateManagerPasswordRequest(v) {
  if (!v || !exact(v, ["schema", "organizationId", "requesterId", "input"]) || v.schema !== MANAGER_PASSWORD_SCHEMA
    || !directoryId(v.organizationId) || !/^[a-f0-9]{64}$/.test(v.requesterId)) fail("HQ_MANAGER_PASSWORD_INVALID");
  validateManagerPasswordInput(v.input); return v;
}
