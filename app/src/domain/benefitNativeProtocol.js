import { canonicalizeJson } from "./deviceSync.js";
import { BENEFIT_SYNC_PATHS, BENEFIT_SYNC_REQUEST_MAX_BYTES, BENEFIT_SYNC_RESPONSE_MAX_BYTES } from "./benefitSyncProtocol.js";

export const BENEFIT_BINDING_KEYS = Object.freeze(["realmId", "storeId", "deviceId", "actorId", "authorizationId", "generation"]);
const requestKeys = { snapshot: ["customerId", "source"], sources: ["customerId", "after", "limit"],
  adopt: ["customerId", "review"], push: ["customerId", "transaction"], pull: ["customerId", "after", "limit"], resolve: ["customerId", "transaction", "resolution"] };
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const exact = (v, keys) => object(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const id = v => typeof v === "string" && v.length >= 1 && v.length <= 2048 && v.trim() === v;
export const failBenefitNative = (code = "INVALID_BENEFIT_REQUEST") => { throw Object.assign(new Error(code), { code }); };

export function validBenefitBinding(value) {
  return exact(value, BENEFIT_BINDING_KEYS) && BENEFIT_BINDING_KEYS.filter(k => k !== "generation").every(k => id(value[k]))
    && Number.isSafeInteger(value.generation) && value.generation >= 0;
}

// expected is a stale-session guard, not credentials or authority. Native code
// still resolves the real current grant and checks the exact peer/profile.
export function validateBenefitNativeInput(input) {
  if (!exact(input, ["action", "request", "expected"]) || typeof input.action !== "string" || !Object.hasOwn(BENEFIT_SYNC_PATHS, input.action)
    || !validBenefitBinding(input.expected) || !exact(input.request, requestKeys[input.action]) || !id(input.request.customerId)) failBenefitNative();
  const { action, request } = input;
  if (["pull", "sources"].includes(action)) {
    if (!Number.isSafeInteger(request.after) || request.after < 0 || !Number.isInteger(request.limit) || request.limit < 1 || request.limit > 50) failBenefitNative();
  } else if (action === "resolve") {
    if (!object(request.transaction) || !object(request.resolution)) failBenefitNative();
  } else if (!object(request[{ push: "transaction", adopt: "review", snapshot: "source" }[action]])) failBenefitNative();
  const serialized = canonicalizeJson(input);
  if (new TextEncoder().encode(serialized).length > BENEFIT_SYNC_REQUEST_MAX_BYTES) failBenefitNative("BENEFIT_REQUEST_TOO_LARGE");
  return JSON.parse(serialized);
}

export function requireBenefitBinding(expected, current) {
  if (!validBenefitBinding(expected) || !validBenefitBinding(current)
    || BENEFIT_BINDING_KEYS.some(key => expected[key] !== current[key])) failBenefitNative("BENEFIT_SESSION_CHANGED");
}

export function validateBenefitNativeResponse(input, response) {
  const keys = ["ok", "contractVersion", "realmId", "storeId", "customerId", "syntheticDataOnly", "realCustomerDataAllowed", "data"];
  if (Object.hasOwn(response ?? {}, "cleanupReceipts")) {
    keys.push("cleanupReceipts");
    if (!Array.isArray(response.cleanupReceipts) || !response.cleanupReceipts.length
      || response.cleanupReceipts.some(receipt => !object(receipt) || receipt.storeId !== input.expected.storeId
        || receipt.customerId !== input.request.customerId || receipt.proof?.realmId !== input.expected.realmId)) failBenefitNative("BENEFIT_RESPONSE_INVALID");
  }
  if (!exact(response, keys)
    || response.ok !== true || response.contractVersion !== 1 || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false
    || response.realmId !== input.expected.realmId || response.storeId !== input.expected.storeId || response.customerId !== input.request.customerId
    || !object(response.data)) failBenefitNative("BENEFIT_RESPONSE_INVALID");
  const serialized = canonicalizeJson(response);
  if (new TextEncoder().encode(serialized).length > BENEFIT_SYNC_RESPONSE_MAX_BYTES) failBenefitNative("BENEFIT_RESPONSE_TOO_LARGE");
  return JSON.parse(serialized);
}
