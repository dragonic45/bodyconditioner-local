import { DEFAULT_STORE_ID } from "./storeIdentity.js";
import { ClinicDataError, DATA_ERROR_CODES, normalizeActor } from "./returnCyclesBenefits.js";
import { validateBenefitWriteBases } from "./benefitWriteBasis.js";
import { BENEFIT_USAGE_WARNING_POLICY, isBenefitUsageTransaction } from "./benefitUsagePolicy.js";

// A local, immutable journal, NOT a wire envelope or permission to transmit.
export const BENEFIT_TRANSACTION_VERSION = 1;

function fail(message) {
  throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, message);
}

export function assertBenefitStore(record, actor) {
  if (!record || (record.storeId ?? DEFAULT_STORE_ID) !== actor.storeId) {
    throw new ClinicDataError(DATA_ERROR_CODES.FORBIDDEN, "이용혜택은 구매한 매장의 직원만 처리할 수 있습니다.");
  }
}

export function makeBenefitTransactionId(storeId, intentId) {
  if (!storeId || !intentId) fail("혜택 거래의 매장과 저장 식별자가 필요합니다.");
  // Tuple encoding avoids collisions between arbitrary legacy ID delimiters.
  return `BENEFIT-TX-${JSON.stringify([storeId, intentId])}`;
}

function finite(value) {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
}

function sameValue(left, right) {
  return finite(left) && finite(right) && left === right;
}

function authorReference(raw, managerOnly = false) {
  const actor = normalizeActor(raw, { managerOnly });
  return { id: actor.id, role: actor.role, authenticated: actor.authenticated, authorizationSource: actor.authorizationSource,
    authorizationId: actor.authenticated && typeof raw.authGrantId === "string" ? raw.authGrantId : null };
}

export function makeBenefitTransaction({
  customer, intentId, beforeAccounts = [], accounts, entries, references = [], purchase = null, writeBases, usagePolicy,
}, { actor, deviceId, now = new Date(), negativeApproval = null }) {
  const author = normalizeActor(actor);
  assertBenefitStore(customer, author);
  if (!deviceId || !intentId || !customer.id || !Array.isArray(accounts) || !accounts.length || !Array.isArray(entries) || !entries.length) {
    fail("혜택 거래에 필요한 원본이 부족합니다.");
  }
  const before = new Map(beforeAccounts.map(account => [account.id, account]));
  const after = new Map(accounts.map(account => [account.id, account]));
  if (before.size !== beforeAccounts.length || after.size !== accounts.length
    || new Set(entries.map(entry => entry.id)).size !== entries.length
    || [...before.keys()].some(id => !after.has(id))) fail("혜택 거래의 계정 또는 이력이 중복되었습니다.");
  const referenceMap = new Map(references.map(entry => [entry.id, entry]));
  if (referenceMap.size !== references.length) fail("혜택 거래의 참조 원본이 중복되었습니다.");
  const groupId = entries[0].groupId;
  const requestFingerprint = entries[0].requestFingerprint;
  if (!groupId || !requestFingerprint) fail("혜택 거래의 묶음 식별자가 필요합니다.");
  const actions = entries.map(entry => entry.action);
  const exchange = purchase?.exchange;
  const type = exchange && actions.includes("adjust") && actions.includes("register") && actions.every(a => ["adjust", "register"].includes(a)) ? "exchange"
    : actions.every(action => action === "register") ? "register"
    : actions.every(action => action === "consume") ? "consume"
      : entries.length === 2 && actions[0] === "cancel" && actions[1] === "correct"
        && entries[0].accountId === entries[1].accountId && entries[0].originalEntryId === entries[1].originalEntryId ? "correct"
        : entries.length === 1 && ["grant", "adjust", "cancel", "restore"].includes(actions[0]) ? actions[0] : null;
  if (!type || (type === "register" && entries.length > 1 && !purchase)) fail("하나의 혜택 거래를 나눠 저장할 수 없습니다.");
  if (usagePolicy !== undefined && (usagePolicy !== BENEFIT_USAGE_WARNING_POLICY
    || !isBenefitUsageTransaction({ type, entries, references }))) fail("이용 경고 정책은 실제 사용과 그 원본 정정에만 적용할 수 있습니다.");
  for (const entry of entries) {
    assertBenefitStore(entry, author);
    const account = after.get(entry.accountId);
    if (!entry.id || !account || entry.customerId !== customer.id || entry.intentId !== intentId
      || entry.groupId !== groupId || entry.requestFingerprint !== requestFingerprint
      || entry.actorId !== author.id || entry.actorRole !== author.role
      || entry.actorAuthenticated !== author.authenticated || entry.authorizationSource !== author.authorizationSource
      || entry.deviceId !== deviceId || entry.immutable !== true || entry.deletedAt
      || entry.benefitType !== account.type || entry.unit !== account.unit
      || ![entry.delta, entry.usageDelta, entry.balanceBefore, entry.balanceAfter].every(finite)
      || !sameValue(entry.balanceBefore + entry.delta, entry.balanceAfter)) {
      fail("혜택 거래의 담당자·계정·이력 내용이 일치하지 않습니다.");
    }
    if (entry.originalEntryId) {
      const original = referenceMap.get(entry.originalEntryId);
      assertBenefitStore(original, author);
      if (original.customerId !== customer.id || original.accountId !== account.id || original.immutable !== true || original.deletedAt) {
        fail("취소·정정할 혜택 원본이 일치하지 않습니다.");
      }
      if (["cancel", "restore"].includes(entry.action) && (!sameValue(entry.delta, -original.delta)
        || !sameValue(entry.usageDelta, -original.usageDelta) || (entry.action === "restore" && original.action !== "consume"))) {
        fail("취소·복원량은 원래 이용내역과 일치해야 합니다.");
      }
    } else if (["cancel", "restore", "correct"].includes(entry.action)) {
      fail("취소·정정 원본이 필요합니다.");
    }
  }
  for (const original of references) {
    if (!entries.some(entry => entry.originalEntryId === original.id)) fail("사용하지 않는 혜택 참조 원본입니다.");
  }
  const mutations = accounts.map(account => {
    assertBenefitStore(account, author);
    const previous = before.get(account.id) ?? null;
    if (previous) assertBenefitStore(previous, author);
    const accountEntries = entries.filter(entry => entry.accountId === account.id);
    if (account.customerId !== customer.id || (previous && (previous.customerId !== customer.id || previous.type !== account.type || previous.unit !== account.unit))
      || !accountEntries.length || !Number.isInteger(account.revision) || account.revision !== (previous?.revision ?? 0) + 1) {
      fail("혜택 거래의 저장 전후 버전이 일치하지 않습니다.");
    }
    let balance = previous?.currentValue ?? 0;
    for (const entry of accountEntries) {
      if (!sameValue(balance, entry.balanceBefore)) fail("혜택 거래의 잔여량 연결이 끊겼습니다.");
      balance = entry.balanceAfter;
    }
    if (!sameValue(balance, account.currentValue)
      || (!previous && (accountEntries.length !== 1 || accountEntries[0].action !== "register" || !sameValue(account.initialValue, balance)))
      || (previous && accountEntries.some(entry => entry.action === "register"))) {
      fail("혜택 거래의 지급·사용 결과가 일치하지 않습니다.");
    }
    return { accountId: account.id, before: previous, after: account };
  });
  if (purchase && (purchase.storeId !== author.storeId || purchase.customerId !== customer.id
    || purchase.intentId !== intentId || purchase.immutable !== true || purchase.id !== groupId
    || purchase.lines?.length !== (type === "exchange" ? accounts.length - beforeAccounts.length : accounts.length)
    || purchase.lines.some(line => !after.has(line.benefitAccountId) || (type === "exchange" && before.has(line.benefitAccountId))))) {
    fail("결합상품 약정과 혜택 지급 묶음이 일치하지 않습니다.");
  }
  if (type === "exchange") {
    if (!["director", "hq"].includes(author.role) || !exchange.previousPurchaseId || !exchange.reason?.trim()
      || !Number.isSafeInteger(exchange.priceDifference) || exchange.retiredAccounts?.length !== beforeAccounts.length
      || beforeAccounts.some(a => a.bundlePurchaseId !== exchange.previousPurchaseId || a.currentValue <= 0 || after.get(a.id).currentValue !== 0
        || !exchange.retiredAccounts.some(r => r.accountId === a.id && r.revision === a.revision && r.remaining === a.currentValue))) {
      fail("교환 전 잔여 구성·차액·담당자 확인이 필요합니다.");
    }
  } else if (exchange) fail("결합상품 교환은 잔여 정리와 새 구성을 함께 저장해야 합니다.");
  const createdAt = typeof now === "string" ? now : now.toISOString();
  if (!Number.isFinite(Date.parse(createdAt))) fail("혜택 거래의 저장 시각이 올바르지 않습니다.");
  let negativeApprovalAuthor = null;
  for (const entry of entries.filter(row => row.approval)) {
    const approver = normalizeActor(negativeApproval?.approver, { managerOnly: true });
    assertBenefitStore({ storeId: approver.storeId }, author);
    if (entry.approval.approverId !== approver.id || entry.approval.approverRole !== approver.role
      || entry.approval.approverAuthenticated !== approver.authenticated || entry.approval.authorizationSource !== approver.authorizationSource) {
      fail("음수 예외 승인자와 이력의 승인이 일치하지 않습니다.");
    }
    negativeApprovalAuthor = authorReference(negativeApproval.approver, true);
  }
  return structuredClone({
    id: makeBenefitTransactionId(author.storeId, intentId), version: usagePolicy === undefined ? (writeBases === undefined ? BENEFIT_TRANSACTION_VERSION : 2) : 3,
    kind: "benefit-transaction", type, immutable: true, automaticTransmissionAllowed: false,
    storeId: author.storeId, customerId: customer.id, intentId, groupId, deviceId, createdAt,
    // Identity references only; never PIN, bearer token, or a later staff grant.
    author: authorReference(actor), negativeApprovalAuthor,
    requestFingerprint, mutations, entries, references, purchase,
    ...(writeBases === undefined ? {} : { writeBases: validateBenefitWriteBases(writeBases, mutations) }),
    ...(usagePolicy === undefined ? {} : { usagePolicy }),
  });
}
