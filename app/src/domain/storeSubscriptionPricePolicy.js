import { directoryId } from "./headquartersDirectory.js";
import { STORE_PLANS } from "./storePlans.js";

export const STORE_SUBSCRIPTION_PRICE_POLICY_SCHEMA = "BC-STORE-SUBSCRIPTION-PRICE-POLICY-1";
export const STORE_SUBSCRIPTION_PRICE_POLICY_ID = "store-subscription-price-policy";
export const STORE_SUBSCRIPTION_PRICE_POLICY_PLAN_IDS = Object.freeze(STORE_PLANS.filter(plan => plan.id !== "free").map(plan => plan.id));

export const STORE_SUBSCRIPTION_PRICE_RETRY_SETTING_SCHEMA = "BC-STORE-SUBSCRIPTION-PRICE-RETRY-SETTING-1";
export const DEFAULT_STORE_SUBSCRIPTION_PRICE_RETRY_SETTING = Object.freeze({ schema: STORE_SUBSCRIPTION_PRICE_RETRY_SETTING_SCHEMA, maxAttempts: 3, intervalsDays: Object.freeze([1, 3, 5]) });

const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Object.keys(value).sort().join() === [...fields].sort().join();
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const opaque = (value, max = 4096) => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const noticeText = value => typeof value === "string" && value.trim().length > 0 && value.length <= 20000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const money = value => value === null || Number.isSafeInteger(value) && value >= 0;
const fail = code => { throw Object.assign(new Error(code), { code }); };

function validateChargeRetrySetting(value) {
  if (!exact(value, ["schema", "maxAttempts", "intervalsDays"]) || value.schema !== STORE_SUBSCRIPTION_PRICE_RETRY_SETTING_SCHEMA
    || !Number.isSafeInteger(value.maxAttempts) || value.maxAttempts < 1 || value.maxAttempts > 10
    || !Array.isArray(value.intervalsDays) || value.intervalsDays.length !== value.maxAttempts
    || !value.intervalsDays.every((days, index, list) => Number.isSafeInteger(days) && days > 0 && days <= 60 && (index === 0 || days >= list[index - 1]))) {
    fail("HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID");
  }
  return { schema: value.schema, maxAttempts: value.maxAttempts, intervalsDays: [...value.intervalsDays] };
}

export function validateStoreSubscriptionPricePolicyInput(value) {
  const hasChargeRetry = Object.hasOwn(value ?? {}, "chargeRetry");
  if (!exact(value, ["currency", "prices", "renewalGraceDays", "notice", ...(hasChargeRetry ? ["chargeRetry"] : [])]) || !/^[A-Z]{3}$/.test(value.currency ?? "")
    || !Number.isSafeInteger(value.renewalGraceDays) || value.renewalGraceDays < 0 || value.renewalGraceDays > 60
    || !Array.isArray(value.prices) || value.prices.length !== STORE_SUBSCRIPTION_PRICE_POLICY_PLAN_IDS.length
    || !exact(value.notice, ["version", "text"]) || !opaque(value.notice.version, 120) || !noticeText(value.notice.text)) {
    fail("HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID");
  }
  for (const [index, price] of value.prices.entries()) {
    if (!exact(price, ["planId", "amount"]) || price.planId !== STORE_SUBSCRIPTION_PRICE_POLICY_PLAN_IDS[index] || !money(price.amount)) {
      fail("HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID");
    }
  }
  return { ...value, prices: value.prices.map(price => ({ ...price })), notice: { ...value.notice },
    chargeRetry: validateChargeRetrySetting(hasChargeRetry ? value.chargeRetry : DEFAULT_STORE_SUBSCRIPTION_PRICE_RETRY_SETTING) };
}

export function validateStoreSubscriptionPricePolicyRecord(value, organizationId) {
  if (!exact(value, ["schema", "id", "organizationId", "revision", "policy", "updatedAt", "updatedBy"])
    || value.schema !== STORE_SUBSCRIPTION_PRICE_POLICY_SCHEMA || value.id !== STORE_SUBSCRIPTION_PRICE_POLICY_ID
    || !directoryId(organizationId) || value.organizationId !== organizationId || !directoryId(value.updatedBy)
    || !Number.isSafeInteger(value.revision) || value.revision < 1 || !stamp(value.updatedAt)) {
    fail("HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID");
  }
  return { ...value, policy: validateStoreSubscriptionPricePolicyInput(value.policy) };
}

export function validateStoreSubscriptionPricePolicyResult(value, organizationId) {
  if (!exact(value, ["policy", "directoryRevision"]) || !Number.isSafeInteger(value.directoryRevision) || value.directoryRevision < 1) {
    fail("HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID");
  }
  if (value.policy !== null) validateStoreSubscriptionPricePolicyRecord(value.policy, organizationId);
  return value;
}
