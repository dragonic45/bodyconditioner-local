import { canonicalizeJson } from "./deviceSync.js";
import { directoryId } from "./headquartersDirectory.js";
import { STORE_TRIAL_SCHEMA, validateStoreTrialEnvelope } from "./storeTrial.js";

export const STORE_PLAN_SCHEMA = "BC-STORE-PLAN-1";
export const STORE_PLAN_PROOF_SCHEMA = "BC-STORE-PLAN-PROOF-1";
export const STORE_PLAN_EXCHANGE_SCHEMA = "BC-STORE-PLAN-EXCHANGE-1";
export const STORE_PLAN_PATH = "/store-plan/v1/exchange";
export const storePlanError = code => { throw Object.assign(new Error(code), { code }); };
const fail = storePlanError;
const exact = (v, fields) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...fields].sort().join();
const stamp = v => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const positive = v => Number.isSafeInteger(v) && v > 0;
const uuid = v => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);

export function validateStorePlanRequest(v) {
  if (!exact(v, v?.action === "issue" ? ["action", "requestId", "planId", "confirmed"] : ["action", "requestId"])
    || !["status", "issue"].includes(v.action) || !uuid(v.requestId)
    || v.action === "issue" && (v.planId !== "free" || v.confirmed !== true)) fail("HQ_STORE_PLAN_INVALID");
  return v;
}
export function validateStorePlanEnvelope(v) {
  if (v?.schema !== STORE_PLAN_EXCHANGE_SCHEMA || v.proof?.payload?.schema !== STORE_PLAN_EXCHANGE_SCHEMA) fail("HQ_STORE_PLAN_INVALID");
  validateStorePlanRequest(v.proof.payload.input);
  // Reuse the already strict PC source/author proof shape, without accepting
  // a trial request/signature as a plan request (its signed domain differs).
  validateStoreTrialEnvelope({ ...v, schema: STORE_TRIAL_SCHEMA, proof: { ...v.proof,
    payload: { ...v.proof.payload, schema: STORE_TRIAL_SCHEMA, input: { action: "status" } } } });
  return v;
}
export function validateStorePlan(v, organizationId, storeId) {
  if (!exact(v, ["schema", "organizationId", "storeId", "id", "planId", "revision", "grantedAt", "endsAt"])
    || v.schema !== STORE_PLAN_SCHEMA || !directoryId(organizationId) || !directoryId(storeId)
    || v.organizationId !== organizationId || v.storeId !== storeId || !uuid(v.id)
    || v.planId !== "free" || !positive(v.revision) || !stamp(v.grantedAt) || v.endsAt !== null) fail("HQ_STORE_PLAN_INVALID_RESPONSE");
  return v;
}
export function validateStorePlanProof(v) {
  if (!exact(v, ["payload", "signature", "certificatePem"]) || typeof v.certificatePem !== "string" || v.certificatePem.length > 16384
    || typeof v.signature !== "string" || !/^[A-Za-z0-9+/]{80,1400}={0,2}$/.test(v.signature)) fail("HQ_STORE_PLAN_INVALID_RESPONSE");
  const p = v.payload;
  if (!exact(p, ["schema", "audienceId", "organizationId", "storeId", "destinationId", "source", "linkRevision", "sequence", "grant", "request", "issuedAt", "expiresAt"])
    || p.schema !== STORE_PLAN_PROOF_SCHEMA || !directoryId(p.audienceId) || !directoryId(p.organizationId) || !directoryId(p.storeId)
    || !/^[a-f0-9]{64}$/.test(p.destinationId) || !positive(p.linkRevision) || !positive(p.sequence)
    || !stamp(p.issuedAt) || !stamp(p.expiresAt) || Date.parse(p.expiresAt) <= Date.parse(p.issuedAt)
    || Date.parse(p.expiresAt) - Date.parse(p.issuedAt) > 15 * 60_000
    || !exact(p.source, ["realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"])
    || ![p.source.realmId, p.source.authorityInstanceId, p.source.localStoreId, p.source.deviceId].every(x => typeof x === "string" && x.length > 0 && x.length <= 256 && !/[\u0000-\u001f\u007f]/.test(x))
    || !positive(p.source.grantEpoch) || !/^sha256:[A-Za-z0-9_-]{43}$/.test(p.source.keyFingerprint)) fail("HQ_STORE_PLAN_INVALID_RESPONSE");
  validateStorePlanRequest(p.request);
  if (p.grant !== null) validateStorePlan(p.grant, p.organizationId, p.storeId);
  if (p.grant !== null && Date.parse(p.grant.grantedAt) > Date.parse(p.issuedAt)) fail("HQ_STORE_PLAN_INVALID_RESPONSE");
  if (p.request.action === "issue" && p.grant === null) fail("HQ_STORE_PLAN_INVALID_RESPONSE");
  return v;
}
// This is receipt freshness, never a free-product end date or a work lock.
export function storePlanEvidenceState(proof, at) {
  validateStorePlanProof(proof);
  const time = Number(at);
  if (!Number.isSafeInteger(time) || time < Date.parse(proof.payload.issuedAt)) return "clock_uncertain";
  return time >= Date.parse(proof.payload.expiresAt) ? "recheck_due" : "current";
}
export function retainStorePlanProof(previous, next) {
  validateStorePlanProof(next);
  if (previous) {
    validateStorePlanProof(previous);
    const a = previous.payload, b = next.payload;
    if (a.organizationId !== b.organizationId || a.storeId !== b.storeId || b.sequence < a.sequence
      || Date.parse(b.issuedAt) < Date.parse(a.issuedAt)
      || b.sequence === a.sequence && canonicalizeJson(previous) !== canonicalizeJson(next)
      || a.grant && canonicalizeJson(a.grant) !== canonicalizeJson(b.grant)) fail("HQ_STORE_PLAN_STALE");
  }
  return next;
}
export function validateStorePlanView(v) {
  if (!exact(v, ["freshness", "evidenceState", "proof"]) || !["current", "last_confirmed", "unavailable"].includes(v.freshness)
    || !["current", "recheck_due", "clock_uncertain", "unavailable"].includes(v.evidenceState)
    || (v.freshness === "unavailable") !== (v.proof === null) || (v.proof === null) !== (v.evidenceState === "unavailable")) fail("HQ_STORE_PLAN_INVALID_RESPONSE");
  if (v.proof !== null) validateStorePlanProof(v.proof);
  return v;
}
