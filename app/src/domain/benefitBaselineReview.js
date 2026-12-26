import { canonicalizeJson } from "./deviceSync.js";
import { BENEFIT_ACTIONS, BENEFIT_TYPES, ClinicDataError, DATA_ERROR_CODES, normalizeActor } from "./returnCyclesBenefits.js";
import { calculateBenefitUsage } from "./benefitUsage.js";

// A comparison/preparation contract, NOT a migration, wire envelope or PC ACK.
// Originals are retained whole; no invented opening event or replacement author.
export const BENEFIT_BASELINE_VERSION = 1;
const mutableFields = new Set(["currentValue", "revision", "updatedAt", "deviceId", "lastIntentId", "lastActorId", "lastActorRole", "actorAuthenticated", "authorizationSource"]);
const terms = account => Object.fromEntries(Object.entries(account).filter(([key]) => !mutableFields.has(key)));
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const finite = n => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER;
const id = value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 2048;
const time = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const snapshotFields = ["sourceId", "label", "kind", "deviceId", "realmId", "storeId", "customerId", "accounts", "entries", "transactions", "purchases"];

function fail(message, code = DATA_ERROR_CODES.INVALID_INPUT) { throw new ClinicDataError(code, message); }
function requireValue(condition, message = "혜택 비교 원본을 확인할 수 없습니다.") { if (!condition) fail(message); }
function unique(rows) { return rows.every(row => row && typeof row === "object" && !Array.isArray(row) && id(row.id)) && new Set(rows.map(row => row.id)).size === rows.length; }

export function validateBenefitBaselineSources(input) {
  let json;
  try { json = canonicalizeJson(input); } catch { fail("혜택 원본 형식이 올바르지 않습니다."); }
  requireValue(new TextEncoder().encode(json).length <= 4 * 1024 * 1024, "한 번에 비교할 혜택 자료가 너무 큽니다.");
  const copied = JSON.parse(json);
  requireValue(copied && [copied.realmId, copied.storeId, copied.customerId].every(id));
  requireValue(Object.keys(copied).sort().join() === ["realmId", "storeId", "customerId", "sources"].sort().join());
  requireValue(Array.isArray(copied.sources) && copied.sources.length > 0 && copied.sources.length <= 8);
  requireValue(copied.sources.every(source => source && typeof source === "object" && !Array.isArray(source)));
  requireValue(new Set(copied.sources.map(s => s.sourceId)).size === copied.sources.length
    && new Set(copied.sources.map(s => s.deviceId)).size === copied.sources.length, "같은 기기의 비교 자료가 중복되었습니다.");
  for (const source of copied.sources) {
    requireValue(source && Object.keys(source).sort().join() === [...snapshotFields].sort().join());
    requireValue([source.sourceId, source.deviceId].every(id) && ["pc", "mobile"].includes(source.kind)
      && typeof source.label === "string" && source.label.length > 0 && source.label.length <= 100);
    requireValue(source.realmId === copied.realmId && source.storeId === copied.storeId && source.customerId === copied.customerId,
      "다른 PC·매장·고객의 혜택 자료는 함께 맞출 수 없습니다.");
    for (const [key, limit] of [["accounts", 200], ["entries", 10000], ["transactions", 2000], ["purchases", 200]]) {
      requireValue(Array.isArray(source[key]) && source[key].length <= limit && unique(source[key]));
      for (const row of source[key]) requireValue(row.customerId === copied.customerId && row.storeId === copied.storeId,
        "원본에 다른 매장이나 고객의 기록이 포함되어 있습니다.");
    }
    const accounts = new Set(source.accounts.map(row => row.id));
    requireValue(source.entries.every(row => accounts.has(row.accountId)), "계정이 없는 사용 이력이 있습니다. 자료를 다시 확인해주세요.");
    requireValue(source.transactions.every(tx => Array.isArray(tx.mutations) && tx.mutations.length > 0
      && tx.mutations.every(m => m && accounts.has(m.accountId))), "거래 묶음에 필요한 혜택 계정이 빠져 있습니다.");
    requireValue(source.purchases.every(purchase => Array.isArray(purchase.lines)
      && purchase.lines.every(line => line && id(line.benefitAccountId))), "결합상품 약정 원본 형식을 확인해주세요.");
  }
  // Array transport order is not semantic; internal event order stays intact.
  copied.sources.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "pc" ? -1 : 1) || a.sourceId.localeCompare(b.sourceId));
  for (const source of copied.sources) for (const key of ["accounts", "entries", "transactions", "purchases"]) source[key].sort((a, b) => a.id.localeCompare(b.id));
  return copied;
}

// Legacy entries have no reliable monotonic sequence. Do not sort by a device
// clock and fabricate a history. Check the complete balance graph instead.
function balanceGraphComplete(entries, opening, closing) {
  const incoming = new Map(), outgoing = new Map(), neighbors = new Map();
  const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  for (const entry of entries) {
    bump(outgoing, entry.balanceBefore); bump(incoming, entry.balanceAfter);
    for (const [a, b] of [[entry.balanceBefore, entry.balanceAfter], [entry.balanceAfter, entry.balanceBefore]]) {
      if (!neighbors.has(a)) neighbors.set(a, new Set()); neighbors.get(a).add(b);
    }
  }
  const visited = new Set([opening]), queue = [opening];
  for (let index = 0; index < queue.length; index++) for (const neighbor of neighbors.get(queue[index]) ?? []) {
    if (!visited.has(neighbor)) { visited.add(neighbor); queue.push(neighbor); }
  }
  const values = new Set([...incoming.keys(), ...outgoing.keys(), opening, closing]);
  return [...values].every(value => visited.has(value)
    && (outgoing.get(value) ?? 0) - (incoming.get(value) ?? 0) === (value === opening ? 1 : 0) - (value === closing ? 1 : 0));
}

function inspectAccount(account, source) {
  const entries = source.entries.filter(e => e.accountId === account.id), byId = new Map(entries.map(e => [e.id, e]));
  const issues = new Set();
  const add = code => issues.add(code);
  const unit = { balance: "amount", pass: "session", membership: "session", mileage: "point" }[account.type];
  if (!BENEFIT_TYPES.includes(account.type) || account.unit !== unit || !finite(account.currentValue) || !finite(account.initialValue)
    || account.initialValue < 0 || !Number.isSafeInteger(account.revision) || account.revision < 1
    || account.deletedAt || !Array.isArray(account.programIds)) add("ACCOUNT_INVALID");
  const registrations = entries.filter(e => e.action === "register");
  if (registrations.length !== 1) add("REGISTRATION_MISSING_OR_DUPLICATED");
  const registration = registrations[0];
  if (registration && (registration.balanceBefore !== 0 || registration.delta !== account.initialValue || registration.usageDelta !== 0)) add("OPENING_MISMATCH");
  const reversals = new Set();
  for (const entry of entries) {
    if (!BENEFIT_ACTIONS.includes(entry.action) || entry.immutable !== true || entry.deletedAt
      || entry.benefitType !== account.type || entry.unit !== account.unit
      || ![entry.delta, entry.usageDelta, entry.balanceBefore, entry.balanceAfter].every(finite)
      || entry.balanceBefore + entry.delta !== entry.balanceAfter || !time(entry.occurredAt)
      || !id(entry.actorId) || !id(entry.intentId) || !id(entry.groupId)) add("ENTRY_INVALID");
    if (entry.action === "consume" && (entry.delta >= 0 || entry.usageDelta !== -entry.delta)) add("ENTRY_INVALID");
    if (entry.action === "grant" && (entry.delta <= 0 || entry.usageDelta !== 0)) add("ENTRY_INVALID");
    if (entry.action === "adjust" && (entry.delta === 0 || entry.usageDelta !== 0)) add("ENTRY_INVALID");
    if (["cancel", "restore", "correct"].includes(entry.action)) {
      const original = byId.get(entry.originalEntryId);
      if (!original || original.id === entry.id) add("REFERENCE_MISSING");
      else if (["cancel", "restore"].includes(entry.action)) {
        if (entry.delta !== -original.delta || entry.usageDelta !== -original.usageDelta
          || (entry.action === "restore" && original.action !== "consume")) add("REVERSAL_MISMATCH");
        if (reversals.has(original.id)) add("DUPLICATE_REVERSAL");
        reversals.add(original.id);
      } else {
        const reversal = entries.find(e => e.action === "cancel" && e.intentId === entry.intentId
          && e.groupId === entry.groupId && e.originalEntryId === entry.originalEntryId);
        if (!reversal) add("CORRECTION_INCOMPLETE");
      }
    }
  }
  // Check reference cycles even for zero-usage adjustments, which otherwise do
  // not participate in monthly usage calculations.
  const completed = new Set();
  for (const entry of entries) {
    const path = new Set(); let current = entry;
    while (current?.originalEntryId && !completed.has(current.id)) {
      if (path.has(current.id)) { add("REFERENCE_MISSING"); break; }
      path.add(current.id); current = byId.get(current.originalEntryId);
    }
    for (const entryId of path) completed.add(entryId);
  }
  if (registration && entries.every(e => [e.balanceBefore, e.balanceAfter].every(finite))
    && !balanceGraphComplete(entries.filter(e => e !== registration), registration.balanceAfter, account.currentValue)) add("BALANCE_CHAIN_INCOMPLETE");
  try {
    const usage = calculateBenefitUsage(entries, account.id, "2000-01-01");
    if (usage.period < 0) add("USAGE_INVALID");
  } catch { add("REFERENCE_MISSING"); }
  for (const tx of source.transactions.filter(t => t.mutations.some(m => m.accountId === account.id))) {
    if (tx.immutable !== true || !Array.isArray(tx.entries) || !tx.entries.length
      || tx.entries.some(e => !source.entries.some(original => original.id === e.id && same(original, e)))) add("JOURNAL_INCOMPLETE");
  }
  if (account.bundlePurchaseId) {
    const purchase = source.purchases.find(p => p.id === account.bundlePurchaseId);
    if (!purchase || purchase.immutable !== true || !Array.isArray(purchase.lines)
      || !purchase.lines.some(line => line.benefitAccountId === account.id)
      || purchase.lines.some(line => !source.accounts.some(a => a.id === line.benefitAccountId))) add("PURCHASE_INCOMPLETE");
  }
  return { sourceId: source.sourceId, account, entries, issues: [...issues], complete: issues.size === 0 };
}

export function buildBenefitBaselineReview(input) {
  const originals = validateBenefitBaselineSources(input);
  const collisions = new Map();
  for (const [collection, code, accountsOf] of [
    ["transactions", "JOURNAL_ID_COLLISION", row => row.mutations.map(m => m.accountId)],
    ["purchases", "PURCHASE_ID_COLLISION", row => (row.lines ?? []).map(line => line.benefitAccountId)],
  ]) {
    const documents = new Map();
    for (const source of originals.sources) for (const row of source[collection]) {
      const previous = documents.get(row.id);
      if (previous && !same(previous, row)) for (const accountId of [...accountsOf(previous), ...accountsOf(row)]) {
        if (!collisions.has(accountId)) collisions.set(accountId, new Set()); collisions.get(accountId).add(code);
      }
      documents.set(row.id, row);
    }
  }
  const groups = [...new Set(originals.sources.flatMap(s => s.accounts.map(a => a.id)))].sort().map(accountId => {
    const variants = originals.sources.map(source => {
      const account = source.accounts.find(a => a.id === accountId);
      return account ? inspectAccount(account, source) : { sourceId: source.sourceId, account: null, entries: [], issues: [], complete: false };
    });
    const present = variants.filter(v => v.account), entryVersions = new Map();
    const issues = new Set([...present.flatMap(v => v.issues), ...(collisions.get(accountId) ?? [])]);
    for (const v of present) for (const e of v.entries) {
      if (entryVersions.has(e.id) && !same(entryVersions.get(e.id), e)) issues.add("ENTRY_ID_COLLISION");
      entryVersions.set(e.id, e);
    }
    if (present.some(v => !same(terms(v.account), terms(present[0].account)))) issues.add("TERMS_DIFFERENT");
    const candidates = issues.size ? [] : present.filter(candidate => present.every(other =>
      other.entries.every(e => candidate.entries.some(known => known.id === e.id && same(known, e))))).map(v => v.sourceId);
    if (!issues.size && !candidates.length) issues.add("DIVERGENT_HISTORY");
    const status = issues.size ? "review" : present.length === 1 ? "single-source"
      : candidates.length === present.length ? "identical" : "extended";
    const sharedIds = present.length < 2 ? [] : present[0].entries.filter(e => present.every(v => v.entries.some(other => same(other, e)))).map(e => e.id);
    return { accountId, name: present[0].account.name || "이름 없는 혜택", status, issues: [...issues], candidateSourceIds: candidates,
      sharedEntryIds: sharedIds, variants: variants.map(v => ({ ...v, uniqueEntries: v.entries.filter(e => !sharedIds.includes(e.id)) })) };
  });
  // Compare the entire exact source, including journals/purchases and previously
  // missing accounts, not just revision counters or visible balance cells.
  return { version: BENEFIT_BASELINE_VERSION, originals, signature: canonicalizeJson(originals), groups,
    counts: { accounts: groups.length, ready: groups.filter(g => g.status !== "review").length, review: groups.filter(g => g.status === "review").length } };
}

export function prepareBenefitBaselineReview(input, decision, { actor, deviceId, now = new Date() } = {}) {
  const manager = normalizeActor(actor, { managerOnly: true });
  if (!manager.authenticated || !id(actor?.authGrantId) || !id(deviceId)) fail("로그인한 실장·원장 또는 본사가 확인해주세요.", DATA_ERROR_CODES.FORBIDDEN);
  const review = buildBenefitBaselineReview(input);
  if (manager.storeId !== review.originals.storeId) fail("구매한 매장의 직원만 기준을 확인할 수 있습니다.", DATA_ERROR_CODES.FORBIDDEN);
  if (decision?.signature !== review.signature) fail("비교하는 동안 기록이 바뀌었습니다. 최신 내용을 다시 확인해주세요.", DATA_ERROR_CODES.STALE_REVISION);
  requireValue(id(decision.intentId) && decision.originalsConfirmed === true
    && typeof decision.reason === "string" && decision.reason.trim().length > 0 && decision.reason.trim().length <= 1000,
    "선택 사유와 원본 보관 확인이 필요합니다.");
  requireValue(decision.choices && typeof decision.choices === "object" && !Array.isArray(decision.choices));
  const groups = new Map(review.groups.map(g => [g.accountId, g]));
  requireValue(Object.keys(decision.choices).length === groups.size && Object.keys(decision.choices).every(key => groups.has(key)), "각 혜택의 확인 여부를 선택해주세요.");
  const selections = review.groups.map(group => {
    const selectedSourceId = decision.choices[group.accountId];
    requireValue(selectedSourceId === "later" || group.candidateSourceIds.includes(selectedSourceId), "빠지거나 다른 사용 이력을 잔액 선택만으로 없앨 수 없습니다.");
    return { accountId: group.accountId, sourceId: selectedSourceId === "later" ? null : selectedSourceId,
      status: selectedSourceId === "later" ? "deferred" : "prepared" };
  });
  const linked = new Map();
  for (const source of review.originals.sources) {
    for (const entry of source.entries) {
      if (!linked.has(entry.groupId)) linked.set(entry.groupId, new Set());
      linked.get(entry.groupId).add(entry.accountId);
    }
    for (const purchase of source.purchases) {
      requireValue(Array.isArray(purchase.lines), "결합상품 약정 원본이 필요합니다.");
      linked.set(`purchase:${purchase.id}`, new Set(purchase.lines.map(line => line.benefitAccountId)));
    }
  }
  for (const accountIds of linked.values()) {
    const chosen = selections.filter(s => accountIds.has(s.accountId));
    if (chosen.some(s => s.status === "prepared")) requireValue(chosen.length === accountIds.size && chosen.every(s => s.status === "prepared"),
      "함께 사용하거나 지급한 혜택은 같은 검토에 포함하거나 함께 나중에 확인해주세요.");
  }
  const createdAt = typeof now === "string" ? now : now.toISOString();
  requireValue(time(createdAt));
  return structuredClone({ id: `BENEFIT-BASELINE-REVIEW-${JSON.stringify([review.originals.storeId, decision.intentId])}`,
    version: BENEFIT_BASELINE_VERSION, kind: "benefit-baseline-review", immutable: true, status: "prepared-local",
    automaticTransmissionAllowed: false, realmId: review.originals.realmId, storeId: manager.storeId,
    customerId: review.originals.customerId, deviceId, createdAt, reason: decision.reason.trim(),
    reviewer: { id: manager.id, role: manager.role, authorizationSource: manager.authorizationSource, authorizationId: actor.authGrantId },
    originals: review.originals, selections });
}
