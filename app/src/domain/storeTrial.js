import { directoryId } from "./headquartersDirectory.js";

export const STORE_TRIAL_SCHEMA = "BC-STORE-TRIAL-1";
export const STORE_TRIAL_PATH = "/store-trial/v1/exchange";
export const STORE_TRIAL_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
export const storeTrialError = code => { throw Object.assign(new Error(code), { code }); };
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const stamp = v => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const positive = v => Number.isSafeInteger(v) && v > 0;
const opaque = v => typeof v === "string" && v.length > 0 && v.length <= 256 && !/[\u0000-\u001f\u007f]/.test(v);
export function validateStoreTrialRequest(v) {
  if (!exact(v, v?.action === "start" ? ["action", "confirmed"] : ["action"])
    || !["status", "start"].includes(v.action) || v.action === "start" && v.confirmed !== true) storeTrialError("HQ_STORE_TRIAL_INVALID");
  return v;
}
export function validateStoreTrialEnvelope(v) {
  if (!exact(v, ["schema", "organizationId", "storeId", "proof"]) || v.schema !== STORE_TRIAL_SCHEMA
    || !directoryId(v.organizationId) || !directoryId(v.storeId) || !exact(v.proof, ["payload", "signature"])
    || typeof v.proof.signature !== "string" || !/^[A-Za-z0-9+/]{80,200}={0,2}$/.test(v.proof.signature)) storeTrialError("HQ_STORE_TRIAL_INVALID");
  const p = v.proof.payload, masterAuthor = Object.hasOwn(p?.author ?? {}, "masterSessionId");
  if (!exact(p, ["schema", "audienceId", "organizationId", "storeId", "destinationId", "source", "author", "linkRevision", "issuedAt", "input"])
    || p.schema !== STORE_TRIAL_SCHEMA || p.organizationId !== v.organizationId || p.storeId !== v.storeId
    || !directoryId(p.audienceId) || !/^[a-f0-9]{64}$/.test(p.destinationId) || !positive(p.linkRevision) || !stamp(p.issuedAt)
    || !exact(p.source, ["realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"])
    || ![p.source.realmId, p.source.authorityInstanceId, p.source.localStoreId, p.source.deviceId].every(opaque)
    || !positive(p.source.grantEpoch) || !/^sha256:[A-Za-z0-9_-]{43}$/.test(p.source.keyFingerprint)
    || !exact(p.author, ["staffId", "accountId", "authorizationVersion", ...(masterAuthor ? ["masterSessionId"] : [])]) || !opaque(p.author.staffId)
    || masterAuthor && (p.author.staffId !== p.author.accountId || typeof p.author.masterSessionId !== "string" || !/^[a-f0-9]{64}$/.test(p.author.masterSessionId))
    || !directoryId(p.author.accountId) || !positive(p.author.authorizationVersion)) storeTrialError("HQ_STORE_TRIAL_INVALID");
  validateStoreTrialRequest(p.input); return v;
}
export function storeTrialPhase(trial, checkedAt) {
  if (!trial) return "not_started";
  const at = Date.parse(checkedAt);
  return at < Date.parse(trial.startedAt) ? "clock_uncertain" : at >= Date.parse(trial.endsAt) ? "ended" : "active";
}
export function validateStoreTrialStatus(v) {
  const hasOperation = Object.hasOwn(v ?? {}, "operation");
  const internal = hasOperation && v.operation?.mode === "internal_operation";
  if (!exact(v, ["schema", "organizationId", "storeId", "storeName", "checkedAt", "trial", "phase", ...(hasOperation ? ["operation"] : [])]) || v.schema !== STORE_TRIAL_SCHEMA
    || !directoryId(v.organizationId) || !directoryId(v.storeId) || typeof v.storeName !== "string" || !v.storeName.trim() || v.storeName.length > 120
    || !stamp(v.checkedAt) || (v.trial !== null && (!exact(v.trial, ["startedAt", "endsAt"]) || !stamp(v.trial.startedAt) || !stamp(v.trial.endsAt)
      || Date.parse(v.trial.endsAt) - Date.parse(v.trial.startedAt) !== STORE_TRIAL_DURATION_MS))
    || hasOperation && (!exact(v.operation, ["mode", "revision"]) || !["standard", "internal_operation"].includes(v.operation.mode) || !positive(v.operation.revision))
    || v.phase !== (internal ? "internal_operation" : storeTrialPhase(v.trial, v.checkedAt))) storeTrialError("HQ_STORE_TRIAL_INVALID_RESPONSE");
  return v;
}
// No offline entitlement is inferred from this display cache. A server rollback
// must not turn an already observed first trial into an offer to start again.
export function retainStoreTrialStatus(previous, incoming) {
  validateStoreTrialStatus(incoming);
  if (previous) {
    validateStoreTrialStatus(previous);
    if (previous.organizationId !== incoming.organizationId || previous.storeId !== incoming.storeId
      || Date.parse(incoming.checkedAt) < Date.parse(previous.checkedAt)
      || previous.operation && (!incoming.operation || incoming.operation.revision < previous.operation.revision
        || incoming.operation.revision === previous.operation.revision && incoming.operation.mode !== previous.operation.mode)
      || previous.trial && (previous.trial.startedAt !== incoming.trial?.startedAt || previous.trial.endsAt !== incoming.trial?.endsAt)) storeTrialError("HQ_STORE_TRIAL_STALE");
  }
  return incoming;
}
export function validateStoreTrialView(v) {
  if (!exact(v, ["freshness", "status"]) || !["current", "last_confirmed", "unavailable"].includes(v.freshness)
    || (v.freshness === "unavailable") !== (v.status === null)) storeTrialError("HQ_STORE_TRIAL_INVALID_RESPONSE");
  if (v.status !== null) validateStoreTrialStatus(v.status);
  return v;
}
export const formatStoreTrialTime = value => new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
}).format(new Date(value));
