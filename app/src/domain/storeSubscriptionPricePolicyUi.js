import { DEFAULT_STORE_SUBSCRIPTION_PRICE_RETRY_SETTING, STORE_SUBSCRIPTION_PRICE_POLICY_PLAN_IDS, validateStoreSubscriptionPricePolicyInput } from "./storeSubscriptionPricePolicy.js";
import { getStorePlan } from "./storePlans.js";
import { formatWonWithHint, parseWonInput } from "../money.js";

export const DEFAULT_SUBSCRIPTION_RENEWAL_GRACE_DAYS = 7;
export const SUBSCRIPTION_PRICE_POLICY_CURRENCY = "KRW";
export const DEFAULT_SUBSCRIPTION_RETRY_INTERVALS_TEXT = DEFAULT_STORE_SUBSCRIPTION_PRICE_RETRY_SETTING.intervalsDays.join(", ");

const autoVersion = revision => `auto-r${revision}`;
const valueChanged = (before, after) => JSON.stringify(before) !== JSON.stringify(after);
export const subscriptionPlanName = planId => getStorePlan(planId)?.name ?? planId;
export const subscriptionPlanLead = planId => getStorePlan(planId)?.lead ?? "유료 상품";
export const subscriptionMoneyText = value => value === null ? "미설정" : formatWonWithHint(value, "미설정");

export function subscriptionPriceDraft(record) {
  const policy = record?.policy;
  const prices = STORE_SUBSCRIPTION_PRICE_POLICY_PLAN_IDS.map(planId => {
    const saved = policy?.prices?.find(row => row.planId === planId)?.amount ?? null;
    return { planId, amount: saved === null ? "" : String(saved) };
  });
  const retry = policy?.chargeRetry ?? DEFAULT_STORE_SUBSCRIPTION_PRICE_RETRY_SETTING;
  return { prices, renewalGraceDays: String(policy?.renewalGraceDays ?? DEFAULT_SUBSCRIPTION_RENEWAL_GRACE_DAYS),
    retryMaxAttempts: String(retry.maxAttempts), retryIntervalsDays: retry.intervalsDays.join(", "), noticeText: policy?.notice?.text ?? "" };
}

export function parseSubscriptionPriceMoney(text) {
  try { return parseWonInput(text); }
  catch { throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID"), { code: "HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID" }); }
}

export function subscriptionMoneyReading(text) {
  try {
    const amount = parseSubscriptionPriceMoney(text);
    return amount === null ? "공란은 미설정입니다. 0원 입력과 다릅니다." : subscriptionMoneyText(amount);
  } catch {
    return "숫자와 쉼표만 입력할 수 있습니다.";
  }
}

function parseDaysNumber(text, { min = 0, max = 60 } = {}) {
  const value = String(text ?? "").trim();
  if (!/^[0-9]+$/.test(value)) throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID"), { code: "HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID" });
  const days = Number(value);
  if (!Number.isSafeInteger(days) || days < min || days > max) throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID"), { code: "HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID" });
  return days;
}
function parseGrace(text) { return parseDaysNumber(text); }
function parseRetryMaxAttempts(text) { return parseDaysNumber(text, { min: 1, max: 10 }); }
function parseRetryIntervals(text, maxAttempts) {
  const parts = String(text ?? "").split(/[,\s]+/).map(item => item.trim()).filter(Boolean);
  if (parts.length !== maxAttempts) throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID"), { code: "HQ_STORE_SUBSCRIPTION_PRICE_POLICY_INVALID" });
  return parts.map(part => parseDaysNumber(part, { min: 1, max: 60 }));
}

export function subscriptionPriceInput(values, before = null) {
  const noticeChanged = !before || before.policy.notice.text !== values.noticeText;
  const noticeVersion = noticeChanged ? autoVersion((before?.revision ?? 0) + 1) : before.policy.notice.version;
  const retryMaxAttempts = parseRetryMaxAttempts(values.retryMaxAttempts ?? String(DEFAULT_STORE_SUBSCRIPTION_PRICE_RETRY_SETTING.maxAttempts));
  const input = { currency: before?.policy?.currency ?? SUBSCRIPTION_PRICE_POLICY_CURRENCY,
    renewalGraceDays: parseGrace(values.renewalGraceDays),
    prices: STORE_SUBSCRIPTION_PRICE_POLICY_PLAN_IDS.map((planId, index) => ({ planId, amount: parseSubscriptionPriceMoney(values.prices[index]?.amount) })),
    chargeRetry: { schema: DEFAULT_STORE_SUBSCRIPTION_PRICE_RETRY_SETTING.schema, maxAttempts: retryMaxAttempts,
      intervalsDays: parseRetryIntervals(values.retryIntervalsDays ?? DEFAULT_SUBSCRIPTION_RETRY_INTERVALS_TEXT, retryMaxAttempts) },
    notice: { version: noticeVersion, text: values.noticeText } };
  return validateStoreSubscriptionPricePolicyInput(input);
}

export function subscriptionPriceChanged(before, values) {
  try { return valueChanged(before?.policy ?? null, subscriptionPriceInput(values, before)); }
  catch { return true; }
}

export function subscriptionPriceSummaryFromInput(before, input) {
  const next = validateStoreSubscriptionPricePolicyInput(input), previous = before?.policy ?? null;
  const priceRows = next.prices.map(row => ({ ...row, before: previous?.prices?.find(item => item.planId === row.planId)?.amount ?? null,
    changed: (previous?.prices?.find(item => item.planId === row.planId)?.amount ?? null) !== row.amount }));
  const previousRetry = previous?.chargeRetry ?? null;
  return { input: next, priceRows, graceChanged: (previous?.renewalGraceDays ?? null) !== next.renewalGraceDays,
    retryChanged: JSON.stringify(previousRetry) !== JSON.stringify(next.chargeRetry),
    noticeChanged: (previous?.notice?.text ?? "") !== next.notice.text };
}

export function subscriptionPriceSummary(before, values) {
  return subscriptionPriceSummaryFromInput(before, subscriptionPriceInput(values, before));
}
