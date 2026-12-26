// Dedicated benefit envelopes. Do not raise chart/audio/ordinary RPC limits.
export const BENEFIT_SYNC_VERSION = 1;
export const BENEFIT_SYNC_REQUEST_MAX_BYTES = 6 * 1024 * 1024;
export const BENEFIT_SYNC_RESPONSE_MAX_BYTES = 10 * 1024 * 1024;
export const BENEFIT_SYNC_PAGE_BYTES = 9 * 1024 * 1024;
export const BENEFIT_SYNC_PATHS = Object.freeze(Object.fromEntries(
  ["snapshot", "sources", "adopt", "push", "pull", "resolve"].map(action => [action, `/benefit/v1/${action}`]),
));

const fields = Object.freeze({
  snapshot: ["customerId", "source"], sources: ["customerId", "after", "limit"],
  adopt: ["customerId", "review"], push: ["customerId", "transaction"], pull: ["customerId", "after", "limit"],
  resolve: ["customerId", "transaction", "resolution"],
});
const id = v => typeof v === "string" && v.length > 0 && v.length <= 2048 && v.trim() === v;
const exactKeys = (v, keys) => v && typeof v === "object" && !Array.isArray(v)
  && Object.keys(v).sort().join() === [...keys].sort().join();

export function isBenefitSyncBody(action, body) {
  if (!Object.hasOwn(fields, action) || !exactKeys(body, ["contractVersion", "realmId", "storeId", "deviceId", "requestActorId",
    "requestAuthGrantId", "syntheticDataOnly", "realCustomerDataAllowed", "request"])) return false;
  if (body.contractVersion !== BENEFIT_SYNC_VERSION || body.syntheticDataOnly !== true || body.realCustomerDataAllowed !== false
    || ![body.realmId, body.storeId, body.deviceId, body.requestActorId, body.requestAuthGrantId].every(id)
    || !exactKeys(body.request, fields[action]) || !id(body.request.customerId)) return false;
  if (["sources", "pull"].includes(action)) return Number.isSafeInteger(body.request.after) && body.request.after >= 0
    && Number.isInteger(body.request.limit) && body.request.limit >= 1 && body.request.limit <= 50;
  return true;
}
