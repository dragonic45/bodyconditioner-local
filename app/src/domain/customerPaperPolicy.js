import { validateCustomerPaperPolicy } from "./headquartersOperatingSettings.js";
import { canonicalizeJson } from "./deviceSync.js";

export const PAPER_POLICY_REQUEST_SCHEMA = "BC-CUSTOMER-PAPER-PULL-1";
export const PAPER_POLICY_STATUS_SCHEMA = "BC-CUSTOMER-PAPER-STATUS-1";
export const PAPER_POLICY_VIEW_SCHEMA = "BC-CUSTOMER-PAPER-VIEW-1";
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const id = v => typeof v === "string" && v.length > 0 && v.length <= 256 && v === v.trim() && !/[\u0000-\u001f\u007f]/.test(v);
const stamp = v => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
export const paperPolicyError = (code = "HQ_PAPER_POLICY_INVALID") => { throw Object.assign(new Error(code), { code }); };
export function validatePaperPolicyPull(v) {
  if (!exact(v, ["schema", "organizationId", "storeId", "deviceId"]) || v.schema !== PAPER_POLICY_REQUEST_SCHEMA
    || ![v.organizationId, v.storeId, v.deviceId].every(id)) paperPolicyError();
  return v;
}
export function validatePaperPolicyStatus(v) {
  if (!exact(v, ["schema", "organizationId", "storeId", "source", "revision", "policy", "checkedAt"])
    || v.schema !== PAPER_POLICY_STATUS_SCHEMA || !id(v.organizationId) || !id(v.storeId) || !stamp(v.checkedAt)
    || !Number.isSafeInteger(v.revision) || v.revision < 0
    || !exact(v.source, ["realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"])
    || ![v.source.realmId, v.source.authorityInstanceId, v.source.localStoreId, v.source.deviceId].every(id)
    || !Number.isSafeInteger(v.source.grantEpoch) || v.source.grantEpoch < 1 || !/^sha256:[A-Za-z0-9_-]{43}$/.test(v.source.keyFingerprint)) paperPolicyError();
  if (v.revision === 0 ? v.policy !== null : !v.policy) paperPolicyError();
  if (v.policy) validateCustomerPaperPolicy(v.policy);
  return v;
}
export function validatePaperPolicyView(v) {
  if (!exact(v, ["schema", "freshness", "status", "code"]) || v.schema !== PAPER_POLICY_VIEW_SCHEMA
    || !["current", "last_confirmed", "default"].includes(v.freshness)
    || v.code !== null && (typeof v.code !== "string" || !/^[A-Z][A-Z0-9_]{0,99}$/.test(v.code))
    || (v.freshness === "default" ? v.status !== null : !v.status)
    || v.freshness === "current" && v.code !== null) paperPolicyError();
  if (v.status) validatePaperPolicyStatus(v.status);
  return v;
}
export function retainPaperPolicy(previous, next) {
  validatePaperPolicyStatus(next);
  if (previous) {
    validatePaperPolicyStatus(previous);
    if (previous.organizationId !== next.organizationId || previous.storeId !== next.storeId
      || canonicalizeJson(previous.source) !== canonicalizeJson(next.source)) paperPolicyError("HQ_PAPER_POLICY_SCOPE_CHANGED");
    if (next.revision < previous.revision || next.revision === previous.revision && canonicalizeJson(next.policy) !== canonicalizeJson(previous.policy)) paperPolicyError("HQ_PAPER_POLICY_STALE");
  }
  return structuredClone(next);
}
