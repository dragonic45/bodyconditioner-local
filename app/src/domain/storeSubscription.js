import { directoryId } from "./headquartersDirectory.js";
import { isBillingProvider, isStorePaymentMethodRegistration } from "./storeBillingProvider.js";

export const STORE_SUBSCRIPTION_SCHEMA = "BC-STORE-SUBSCRIPTION-1";
export const STORE_SUBSCRIPTION_PATH = "/store-subscription/v1/exchange";

export const storeSubscriptionError = code => { throw Object.assign(new Error(code), { code }); };
const fail = storeSubscriptionError;
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const stamp = v => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const positive = v => Number.isSafeInteger(v) && v > 0;
const nonNegativeMoney = v => Number.isSafeInteger(v) && v >= 0;
const nonNegative = v => Number.isSafeInteger(v) && v >= 0;
const opaque = (v, max = 256) => typeof v === "string" && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const noticeText = v => typeof v === "string" && v.trim().length > 0 && v.length <= 20000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);
const uuid = v => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);

// Toss issuer codes: https://docs.tosspayments.com/codes/org-codes (2026-10-09).
const CARD_ISSUERS = Object.freeze({
  "3K": "기업 BC", "46": "광주은행", "71": "롯데카드", "30": "한국산업은행", "31": "BC카드",
  "51": "삼성카드", "38": "새마을금고", "41": "신한카드", "62": "신협", "36": "씨티카드",
  "33": "우리BC카드", "W1": "우리카드", "37": "우체국예금보험", "39": "저축은행중앙회",
  "35": "전북은행", "42": "제주은행", "15": "카카오뱅크", "3A": "케이뱅크", "24": "토스뱅크",
  "21": "하나카드", "61": "현대카드", "11": "KB국민카드", "91": "NH농협카드", "34": "Sh수협은행",
  "6D": "다이너스 클럽", "4M": "마스터카드", "3C": "유니온페이", "7A": "아메리칸 익스프레스", "4J": "JCB", "4V": "VISA",
});

export function isStorePaymentCardSummary(v) {
  if (v?.provider === "portone-billing") return exact(v, ["provider", "issuerCode", "maskedNumber"])
    && typeof v.issuerCode === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v.issuerCode)
    && typeof v.maskedNumber === "string" && /^[0-9* -]{12,25}$/.test(v.maskedNumber)
    && (v.maskedNumber.match(/\*/g)?.length ?? 0) >= 4 && (v.maskedNumber.match(/[0-9]/g)?.length ?? 0) <= 10;
  return exact(v, ["issuerCode", "maskedNumber"]) && typeof v.issuerCode === "string" && /^[A-Z0-9]{2}$/.test(v.issuerCode)
    && typeof v.maskedNumber === "string" && v.maskedNumber.length >= 12 && v.maskedNumber.length <= 20
    && /^[0-9]{0,8}\*{4,}[0-9*]{0,4}$/.test(v.maskedNumber);
}

export function formatStorePaymentCardSummary(method) {
  if (method?.state !== "registered") return "등록된 카드 확인 필요";
  if (!isStorePaymentCardSummary(method.cardSummary)) return "카드사·카드번호 정보가 제공되지 않았습니다.";
  if (method.cardSummary.provider === "portone-billing") return `카드사 코드 ${method.cardSummary.issuerCode} · ${method.cardSummary.maskedNumber}`;
  return `${CARD_ISSUERS[method.cardSummary.issuerCode] ?? "카드사 확인 필요"} · ${method.cardSummary.maskedNumber}`;
}

export function validateStoreSubscriptionRequest(v) {
  const hasAccumulatedBillingConsent = Object.hasOwn(v ?? {}, "accumulatedBillingConsent");
  const keys = v?.action === "cancelRenewal" || v?.action === "resumeRenewal" ? ["action", "requestId", "subscriptionId", "confirmed"]
    : v?.action === "previewRefund" ? ["action", "requestId", "subscriptionId", "confirmed", ...(Object.hasOwn(v ?? {}, "orderId") ? ["orderId"] : [])]
    : v?.action === "confirmRefund" ? ["action", "requestId", "previewRequestId", "previewHash", "subscriptionId", "orderId", "refundAmount", "confirmed"]
    : v?.action === "reconcileRefund" ? ["action", "requestId", "refundRequestId", "confirmed"]
    : v?.action === "preparePaymentMethodRegistration" ? ["action", "requestId", "confirmed"]
    : v?.action === "confirmPaymentMethodRegistration" ? ["action", "requestId", ...(v.provider === "portone-billing" ? ["provider", "billingKey"] : ["authKey"]), "customerKey", "confirmed"]
    : v?.action === "preparePaidSubscriptionApplicationCondition" ? ["action", "requestId", "planId", "confirmed"]
    : v?.action === "preparePaidSubscriptionApplication" ? ["action", "requestId", "planId", "confirmed"]
    : v?.action === "confirmPaidSubscriptionApplication" ? ["action", "requestId", "quoteRequestId", "quoteHash", "noticeVersion", "noticeHash", "automaticBillingConsent", ...(hasAccumulatedBillingConsent ? ["accumulatedBillingConsent"] : []), "confirmed"]
    : ["action"];
  if (!exact(v, keys) || !["status", "cancelRenewal", "resumeRenewal", "previewRefund", "confirmRefund", "reconcileRefund", "preparePaymentMethodRegistration", "confirmPaymentMethodRegistration", "preparePaidSubscriptionApplicationCondition", "preparePaidSubscriptionApplication", "confirmPaidSubscriptionApplication"].includes(v.action)
    || ["cancelRenewal", "resumeRenewal"].includes(v.action) && (!uuid(v.requestId) || !opaque(v.subscriptionId) || v.confirmed !== true)
    || v.action === "previewRefund" && (!uuid(v.requestId) || !opaque(v.subscriptionId) || v.orderId !== undefined && !opaque(v.orderId) || v.confirmed !== true)
    || v.action === "confirmRefund" && (!uuid(v.requestId) || !uuid(v.previewRequestId) || !/^[a-f0-9]{64}$/.test(v.previewHash) || !opaque(v.subscriptionId) || !opaque(v.orderId) || !positive(v.refundAmount) || v.confirmed !== true)
    || v.action === "reconcileRefund" && (!uuid(v.requestId) || !uuid(v.refundRequestId) || v.confirmed !== true)
    || v.action === "preparePaymentMethodRegistration" && (!uuid(v.requestId) || v.confirmed !== true)
    || v.action === "confirmPaymentMethodRegistration" && (!uuid(v.requestId) || !(v.provider === "portone-billing" ? opaque(v.billingKey, 200) : opaque(v.authKey, 300)) || !uuid(v.customerKey) || v.confirmed !== true)
    || v.action === "preparePaidSubscriptionApplicationCondition" && (!uuid(v.requestId) || !["light", "middle1", "middle2", "middle3", "hard"].includes(v.planId) || v.confirmed !== true)
    || v.action === "preparePaidSubscriptionApplication" && (!uuid(v.requestId) || !["light", "middle1", "middle2", "middle3", "hard"].includes(v.planId) || v.confirmed !== true)
    || v.action === "confirmPaidSubscriptionApplication" && (!uuid(v.requestId) || !uuid(v.quoteRequestId) || !/^[a-f0-9]{64}$/.test(v.quoteHash) || !opaque(v.noticeVersion, 120) || !/^[a-f0-9]{64}$/.test(v.noticeHash) || v.automaticBillingConsent !== true || hasAccumulatedBillingConsent && v.accumulatedBillingConsent !== true || v.confirmed !== true)) {
    fail("HQ_STORE_SUBSCRIPTION_INVALID");
  }
  return v;
}

export function validateStoreSubscriptionEnvelope(v) {
  if (!exact(v, ["schema", "organizationId", "storeId", "proof"]) || v.schema !== STORE_SUBSCRIPTION_SCHEMA
    || !directoryId(v.organizationId) || !directoryId(v.storeId) || !exact(v.proof, ["payload", "signature"])
    || typeof v.proof.signature !== "string" || !/^[A-Za-z0-9+/]{80,200}={0,2}$/.test(v.proof.signature)) fail("HQ_STORE_SUBSCRIPTION_INVALID");
  const p = v.proof.payload, masterAuthor = Object.hasOwn(p?.author ?? {}, "masterSessionId");
  if (!exact(p, ["schema", "audienceId", "organizationId", "storeId", "destinationId", "source", "author", "linkRevision", "issuedAt", "input"])
    || p.schema !== STORE_SUBSCRIPTION_SCHEMA || p.organizationId !== v.organizationId || p.storeId !== v.storeId
    || !directoryId(p.audienceId) || !/^[a-f0-9]{64}$/.test(p.destinationId) || !positive(p.linkRevision) || !stamp(p.issuedAt)
    || !exact(p.source, ["realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"])
    || ![p.source.realmId, p.source.authorityInstanceId, p.source.localStoreId, p.source.deviceId].every(value => opaque(value))
    || !positive(p.source.grantEpoch) || !/^sha256:[A-Za-z0-9_-]{43}$/.test(p.source.keyFingerprint)
    || !exact(p.author, ["staffId", "accountId", "authorizationVersion", ...(masterAuthor ? ["masterSessionId"] : [])]) || !opaque(p.author.staffId)
    || masterAuthor && (p.author.staffId !== p.author.accountId || typeof p.author.masterSessionId !== "string" || !/^[a-f0-9]{64}$/.test(p.author.masterSessionId))
    || !directoryId(p.author.accountId) || !positive(p.author.authorizationVersion)) fail("HQ_STORE_SUBSCRIPTION_INVALID");
  validateStoreSubscriptionRequest(p.input); return v;
}

function periodSummary(v) {
  if (v === null) return null;
  if (!exact(v, ["state", "reason", "startsAt", "endsAt", "graceUntil"])
    || !["paid", "grace", "ended", "pending_confirmation", "none"].includes(v.state)
    || !opaque(v.reason, 80)
    || v.startsAt !== null && !stamp(v.startsAt) || v.endsAt !== null && !stamp(v.endsAt)
    || v.graceUntil !== null && !stamp(v.graceUntil)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}
function nextCharge(v) {
  if (v === null) return null;
  if (!exact(v, ["orderId", "scheduledAt", "status"])
    || !opaque(v.orderId) || !stamp(v.scheduledAt)
    || !["pending", "verification_pending", "pending_unknown", "canceled", "failed", "paid", "provider_canceled", "provider_partially_canceled"].includes(v.status)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}
function providerCancellation(v) {
  if (!exact(v, ["orderId", "status", "amount", "currency", "canceledAmount", "balanceAmount", "canceledAt", "observedAt"])
    || !opaque(v.orderId) || !["provider_canceled", "provider_partially_canceled"].includes(v.status) || v.currency !== "KRW"
    || !positive(v.amount) || !positive(v.canceledAmount) || !nonNegative(v.balanceAmount) || v.canceledAmount !== v.amount - v.balanceAmount
    || v.status === "provider_canceled" && v.balanceAmount !== 0 || v.status === "provider_partially_canceled" && v.balanceAmount === 0
    || !stamp(v.canceledAt) || !stamp(v.observedAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}
function refundPolicy(v) {
  if (!exact(v, ["schema", "version", "cutoffHours", "calculation", "penaltyAmount", "processingFeeAmount", "cutoffAt"])
    || v.schema !== "BC-STORE-SUBSCRIPTION-REFUND-POLICY-1" || v.version !== "general-change-48h-prorated-v1"
    || v.cutoffHours !== 48 || v.calculation !== "paid_amount_remaining_time_proration"
    || v.penaltyAmount !== 0 || v.processingFeeAmount !== 0 || v.cutoffAt !== null && !stamp(v.cutoffAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
}
export function validateStoreSubscriptionRefund(v) {
  if (v === null) return null;
  const preview = v?.state === "preview", confirmed = v?.state === "confirmed", unknown = v?.state === "unknown";
  const base = ["schema", "state", "requestId", "subscriptionId", "orderId", "refundAmount", "currency", "reason", "policy", "checkedAt", "paidAt", "periodStartsAt", "periodEndsAt"];
  const keys = [...base, ...(preview ? ["previewHash"] : []), ...(confirmed ? ["accessEndsAt", "renewalStopped", "confirmedAt", "transactionId"] : []),
    ...(unknown ? ["observedAt"] : [])];
  if (!exact(v, keys) || v.schema !== "BC-STORE-SUBSCRIPTION-REFUND-RESULT-1"
    || !["preview", "confirmed", "unknown", "renewal_cancellation_only", "manual_review_required"].includes(v.state)
    || v.requestId !== null && !uuid(v.requestId) || !opaque(v.subscriptionId) || v.orderId !== null && !opaque(v.orderId)
    || v.refundAmount !== null && !positive(v.refundAmount) || v.currency !== null && !/^[A-Z]{3}$/.test(v.currency)
    || v.reason !== null && !opaque(v.reason, 120)
    || !stamp(v.checkedAt) || v.paidAt !== null && !stamp(v.paidAt) || v.periodStartsAt !== null && !stamp(v.periodStartsAt)
    || v.periodEndsAt !== null && !stamp(v.periodEndsAt)
    || preview && !/^[a-f0-9]{64}$/.test(v.previewHash)
    || confirmed && (!stamp(v.accessEndsAt) || v.renewalStopped !== true || !stamp(v.confirmedAt) || !opaque(v.transactionId, 64))
    || unknown && !stamp(v.observedAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  if (v.policy !== null) refundPolicy(v.policy);
  if ((preview || confirmed || unknown) && (!uuid(v.requestId) || !opaque(v.orderId) || !positive(v.refundAmount)
    || v.currency !== "KRW" || !v.policy || !stamp(v.policy.cutoffAt) || !stamp(v.paidAt)
    || !stamp(v.periodStartsAt) || !stamp(v.periodEndsAt) || Date.parse(v.periodEndsAt) <= Date.parse(v.periodStartsAt))) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}
const refundResult = validateStoreSubscriptionRefund;
function subscription(v) {
  if (v === null) return null;
  const hasNextPeriodChange = Object.hasOwn(v ?? {}, "pendingNextPeriodChange");
  const hasProviderCancellation = Object.hasOwn(v ?? {}, "providerCancellation");
  const hasRefund = Object.hasOwn(v ?? {}, "refund");
  if (!exact(v, ["subscriptionId", "planId", "state", "current", "nextCharge", "canceledAt", ...(hasNextPeriodChange ? ["pendingNextPeriodChange"] : []), ...(hasProviderCancellation ? ["providerCancellation"] : []), ...(hasRefund ? ["refund"] : [])])
    || !opaque(v.subscriptionId) || !["light", "middle1", "middle2", "middle3", "hard"].includes(v.planId)
    || !["active", "canceled"].includes(v.state)
    || v.canceledAt !== null && !stamp(v.canceledAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  periodSummary(v.current); nextCharge(v.nextCharge);
  if (hasNextPeriodChange) nextPeriodChange(v.pendingNextPeriodChange);
  if (hasProviderCancellation) providerCancellation(v.providerCancellation);
  if (hasRefund) {
    refundResult(v.refund);
    if (v.refund && v.refund.subscriptionId !== v.subscriptionId) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  }
  if (["provider_canceled", "provider_partially_canceled"].includes(v.nextCharge?.status)
    && (!hasProviderCancellation || v.providerCancellation.orderId !== v.nextCharge.orderId || v.providerCancellation.status !== v.nextCharge.status)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}
function paymentMethod(v) {
  const hasCardSummary = Object.hasOwn(v ?? {}, "cardSummary");
  if (!exact(v, ["state", "provider", "method", "registeredAt", "authenticatedAt", "lastRequestId", "checkedAt", ...(hasCardSummary ? ["cardSummary"] : [])])
    || !["configuration_required", "not_registered", "registration_pending", "registration_reauthentication_required", "registration_failed", "registered"].includes(v.state)
    || v.provider !== null && !isBillingProvider(v.provider) || v.method !== null && v.method !== "card"
    || v.registeredAt !== null && !stamp(v.registeredAt) || v.authenticatedAt !== null && !stamp(v.authenticatedAt)
    || v.lastRequestId !== null && !uuid(v.lastRequestId) || !stamp(v.checkedAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  if (v.state === "registered" && (!isBillingProvider(v.provider) || v.method !== "card" || !v.registeredAt || !v.authenticatedAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  if (hasCardSummary && (v.state !== "registered" || !isStorePaymentCardSummary(v.cardSummary))) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}
function registration(v) {
  if (v === null) return null;
  if (!isStorePaymentMethodRegistration(v)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}

function applicationNotice(v) {
  if (!exact(v, ["version", "text", "hash"]) || !opaque(v.version, 120) || !noticeText(v.text) || !/^[a-f0-9]{64}$/.test(v.hash)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}
function upgradeProration(v) {
  if (!exact(v, ["schema", "subscriptionId", "fromPlanId", "toPlanId", "currentPeriodId", "periodStartsAt", "periodEndsAt", "calculatedAt", "fromAmount", "toAmount", "remainingMillis", "periodMillis", "proratedAmount", "carryAmount", "nextOrderId"])
    || v.schema !== "BC-STORE-SUBSCRIPTION-UPGRADE-PRORATION-1"
    || ![v.subscriptionId, v.fromPlanId, v.toPlanId, v.currentPeriodId, v.nextOrderId].every(value => opaque(value))
    || ![v.fromPlanId, v.toPlanId].every(planId => ["light", "middle1", "middle2", "middle3", "hard"].includes(planId))
    || ![v.periodStartsAt, v.periodEndsAt, v.calculatedAt].every(stamp)
    || ![v.fromAmount, v.toAmount, v.remainingMillis, v.periodMillis, v.proratedAmount, v.carryAmount].every(nonNegative)
    || v.fromAmount <= 0 || v.toAmount <= 0 || v.toAmount <= v.fromAmount
    || v.remainingMillis <= 0 || v.periodMillis <= 0 || v.remainingMillis > v.periodMillis
    || Date.parse(v.periodEndsAt) <= Date.parse(v.periodStartsAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}
function nextPeriodChange(v) {
  if (!exact(v, ["schema", "subscriptionId", "fromPlanId", "toPlanId", "currentPeriodId", "periodStartsAt", "periodEndsAt", "calculatedAt", "fromAmount", "toAmount", "currency", "effectiveAt", "nextOrderId", "retainedCarryAmount"])
    || v.schema !== "BC-STORE-SUBSCRIPTION-NEXT-PERIOD-CHANGE-1"
    || ![v.subscriptionId, v.fromPlanId, v.toPlanId, v.currentPeriodId, v.nextOrderId].every(value => opaque(value))
    || ![v.fromPlanId, v.toPlanId].every(planId => ["light", "middle1", "middle2", "middle3", "hard"].includes(planId))
    || ![v.periodStartsAt, v.periodEndsAt, v.calculatedAt, v.effectiveAt].every(stamp)
    || v.effectiveAt !== v.periodEndsAt || !/^[A-Z]{3}$/.test(v.currency)
    || ![v.fromAmount, v.toAmount, v.retainedCarryAmount].every(nonNegative)
    || v.fromAmount <= 0 || v.toAmount <= 0
    || Date.parse(v.periodEndsAt) <= Date.parse(v.periodStartsAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  return v;
}
function applicationQuote(v) {
  if (v === null) return null;
  const condition = v?.state === "condition", quoted = v?.state === "quoted", applied = v?.state === "applied";
  if (condition) {
    const hasUpgradeProration = Object.hasOwn(v, "upgradeProration"), hasNextPeriodChange = Object.hasOwn(v, "nextPeriodChange");
    if (!exact(v, ["state", "requestId", "planId", "amount", "currency", "renewalGraceDays", "trialEndsAt", "firstChargeAt", "pricePolicyRevision", "pricePolicyUpdatedAt", "notice", "checkedAt", ...(hasUpgradeProration ? ["upgradeProration"] : []), ...(hasNextPeriodChange ? ["nextPeriodChange"] : [])])
      || !uuid(v.requestId) || !["light", "middle1", "middle2", "middle3", "hard"].includes(v.planId)
      || !nonNegativeMoney(v.amount) || !/^[A-Z]{3}$/.test(v.currency) || !Number.isSafeInteger(v.renewalGraceDays) || v.renewalGraceDays < 0 || v.renewalGraceDays > 60
      || v.trialEndsAt !== null && !stamp(v.trialEndsAt) || !stamp(v.firstChargeAt)
      || !positive(v.pricePolicyRevision) || !stamp(v.pricePolicyUpdatedAt) || !stamp(v.checkedAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
    applicationNotice(v.notice); if (hasUpgradeProration) upgradeProration(v.upgradeProration); if (hasNextPeriodChange) nextPeriodChange(v.nextPeriodChange); return v;
  }
  if (quoted) {
    const hasUpgradeProration = Object.hasOwn(v, "upgradeProration"), hasNextPeriodChange = Object.hasOwn(v, "nextPeriodChange");
    if (!exact(v, ["state", "requestId", "quoteHash", "planId", "amount", "currency", "renewalGraceDays", "trialEndsAt", "firstChargeAt", "pricePolicyRevision", "pricePolicyUpdatedAt", "notice", "paymentMethod", "checkedAt", ...(hasUpgradeProration ? ["upgradeProration"] : []), ...(hasNextPeriodChange ? ["nextPeriodChange"] : [])])
      || !uuid(v.requestId) || !/^[a-f0-9]{64}$/.test(v.quoteHash) || !["light", "middle1", "middle2", "middle3", "hard"].includes(v.planId)
      || !nonNegativeMoney(v.amount) || !/^[A-Z]{3}$/.test(v.currency) || !Number.isSafeInteger(v.renewalGraceDays) || v.renewalGraceDays < 0 || v.renewalGraceDays > 60
      || v.trialEndsAt !== null && !stamp(v.trialEndsAt) || !stamp(v.firstChargeAt)
      || !positive(v.pricePolicyRevision) || !stamp(v.pricePolicyUpdatedAt) || !stamp(v.checkedAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
    applicationNotice(v.notice); paymentMethod(v.paymentMethod); if (hasUpgradeProration) upgradeProration(v.upgradeProration); if (hasNextPeriodChange) nextPeriodChange(v.nextPeriodChange); return v;
  }
  if (applied) {
    const hasUpgradeProration = Object.hasOwn(v, "upgradeProration"), hasNextPeriodChange = Object.hasOwn(v, "nextPeriodChange");
    if (!exact(v, ["state", "requestId", "quoteRequestId", "quoteHash", "subscriptionId", "planId", "firstChargeAt", "checkedAt", ...(hasUpgradeProration ? ["upgradeProration"] : []), ...(hasNextPeriodChange ? ["nextPeriodChange"] : [])])
      || !uuid(v.requestId) || !uuid(v.quoteRequestId) || !/^[a-f0-9]{64}$/.test(v.quoteHash) || !opaque(v.subscriptionId)
      || !["light", "middle1", "middle2", "middle3", "hard"].includes(v.planId) || !stamp(v.firstChargeAt) || !stamp(v.checkedAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
    if (hasUpgradeProration) upgradeProration(v.upgradeProration);
    if (hasNextPeriodChange) nextPeriodChange(v.nextPeriodChange);
    return v;
  }
  fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
}

export function validateStoreSubscriptionStatus(v) {
  if (!exact(v, ["schema", "organizationId", "storeId", "storeName", "checkedAt", "subscription", "paymentMethod"])
    || v.schema !== STORE_SUBSCRIPTION_SCHEMA || !directoryId(v.organizationId) || !directoryId(v.storeId)
    || typeof v.storeName !== "string" || !v.storeName.trim() || v.storeName.length > 120 || !stamp(v.checkedAt)) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  subscription(v.subscription); paymentMethod(v.paymentMethod); return v;
}

export function validateStoreSubscriptionResult(v) {
  const hasApplication = Object.hasOwn(v ?? {}, "application");
  const hasRefund = Object.hasOwn(v ?? {}, "refund");
  if (!exact(v, ["status", "registration", ...(hasApplication ? ["application"] : []), ...(hasRefund ? ["refund"] : [])])) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  validateStoreSubscriptionStatus(v.status); registration(v.registration); if (hasApplication) applicationQuote(v.application);
  if (hasRefund) { refundResult(v.refund); if (v.refund && v.refund.subscriptionId !== v.status.subscription?.subscriptionId) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE"); } return v;
}

export function validateStoreSubscriptionView(v) {
  const hasApplication = Object.hasOwn(v ?? {}, "application");
  const hasRefund = Object.hasOwn(v ?? {}, "refund");
  if (!exact(v, ["freshness", "status", "registration", ...(hasApplication ? ["application"] : []), ...(hasRefund ? ["refund"] : [])]) || v.freshness !== "current") fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
  validateStoreSubscriptionStatus(v.status); registration(v.registration); if (hasApplication) applicationQuote(v.application);
  if (hasRefund) { refundResult(v.refund); if (v.refund && v.refund.subscriptionId !== v.status.subscription?.subscriptionId) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE"); } return v;
}
