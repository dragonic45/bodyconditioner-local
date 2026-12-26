import { STORE_NAMES as S } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { businessMonth } from "../domain/businessOperations.js";
import { shopDateKey } from "../shopDate.js";
import { assertSettlementActor, normalizeSettlementRules, normalizeSettlementTerms, prepareSettlementSnapshot, settlementId, settlementFail as fail } from "../domain/staffSettlement.js";
import { settlementCleanupKey } from "../domain/employeeRetention.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { calculateStaffBonusFromPayments } from "../domain/staffBonusCalculation.js";
import { buildStaffBonusSettlementReceipt, validateStaffBonusSettlementReceipt } from "../domain/staffBonusSettlement.js";
import { assertBusinessWorkEntitlement } from "./businessWorkEntitlementGate.js";
import { collectStaffBonusPaymentSources } from "./staffBonusPaymentSourcesDb.js";
import { staffInsuranceSettlementProof, assertStaffInsuranceSettlementSources, bindStaffInsuranceSettlementProof } from "./staffInsuranceSettlementDb.js";
import { prepareStaffBonusNetSettlement, assertStaffBonusNetSettlementProof, assertStaffBonusNetSettlementSources } from "./staffBonusNetSettlementDb.js";
import { staffMonthlyNetSettlementProof, assertStaffMonthlyNetSettlementSources, bindStaffMonthlyNetSettlementProof } from "./staffMonthlyNetTargetDb.js";

const stores = [S.businessOperations, S.salesLedgerEntries, S.visits, S.careRecords, S.staffMembers];
const key = (...parts) => parts.map(encodeURIComponent).join(":");
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const rulesKey = actor => key("staff-settlement-rule", actor.storeId);
const draftKey = (actor, month, staffId) => key("staff-settlement-draft", actor.storeId, month, staffId);
const bonusPreparations = new WeakMap();
const actorIdentity = actor => ({ id: actor.id, storeId: actor.storeId, role: actor.role });
function assertBonusNotPaid(rows, actor, staffId, items) {
  const ids = new Set(items.filter(row => row.processing?.state !== "processed").map(row => row.paymentId));
  if (rows.some(row => row.kind === "staff-payment-record" && row.storeId === actor.storeId && row.staffId === staffId
    && row.status === "recorded" && ids.has(row.paymentId)))
    fail("BONUS_SETTLEMENT_ALREADY_PAID", "이미 실제 지급한 건을 이번 새 상여 지급으로 다시 준비하지 않습니다.");
}

function assertBonusSources(sources, actor, receipt, proof) {
  if (!proof || !equal(proof.actor, actorIdentity(actor)) || !equal(receipt, proof.receipt))
    fail("BONUS_SETTLEMENT_PREPARED_INVALID", "현재 상여 정산의 준비 근거를 다시 확인해주세요.");
  const current = collectStaffBonusPaymentSources(sources.rows, sources.staff, actor, receipt.calculation.inputs.sourceQuery);
  // This synchronous comparison is inside the same transaction as the write.
  // No asynchronous digest/readonly DB call can release that transaction.
  if (!equal(current, proof.sourceEvidence)) fail("BONUS_SETTLEMENT_STALE", "지급 원본·정정·추가 또는 정리 상태가 바뀌었습니다. 다시 준비해주세요.");
  assertBonusNotPaid(sources.rows, actor, receipt.staffId, receipt.calculation.inputs.sameMonthBonuses.items);
  if (receipt.netTarget) assertStaffBonusNetSettlementSources(sources, actor, receipt.netTarget, proof.netTarget);
}

export async function prepareStaffBonusSettlement(db, input, context) {
  if (input?.terms?.bonusSettlement?.netTarget) {
    const result = await prepareStaffBonusNetSettlement(db, { ...input,
      netTargetInput: input.terms.bonusSettlement.netTarget.request }, context);
    return result.prepared ?? { status: result.status, snapshot: null, missing: result.missing, reviewReasons: result.reviewReasons };
  }
  const requested = structuredClone(input ?? {}), actor = actorIdentity(assertSettlementActor(context));
  const insuranceProof = await staffInsuranceSettlementProof(db, requested, context);
  const state = await run(db, "readonly", context, async (tx, currentActor) => {
    const sources = await read(tx, currentActor, context), current = heads(sources, currentActor, requested);
    checkVersions(requested, current);
    if (requested.terms?.insurance) assertStaffInsuranceSettlementSources(sources, currentActor, requested.terms, insuranceProof);
    const base = prepareSettlementSnapshot({ ...requested, terms: { ...requested.terms, withholding: null, bonusSettlement: null, insurance: null } }, sources, currentActor);
    if (requested.calculationInput?.sourceQuery?.staffId !== requested.staffId)
      fail("BONUS_SETTLEMENT_SCOPE_INVALID", "지급 원자료와 이번 정산표의 대상 직원이 다릅니다.");
    assertBonusNotPaid(sources.rows, currentActor, requested.staffId, requested.calculationInput?.sameMonthBonuses?.items ?? []);
    const sourceEvidence = collectStaffBonusPaymentSources(sources.rows, sources.staff, currentActor, requested.calculationInput?.sourceQuery);
    return { base, sources, sourceEvidence };
  });
  // Digests complete outside IndexedDB's transaction lifetime. Whole histories
  // and referenced sheets are kept only in this runtime proof.
  const sourceHash = await documentHash(state.sourceEvidence);
  context.assertCurrent?.();
  if (!equal(actor, actorIdentity(assertSettlementActor(context)))) fail("BONUS_SETTLEMENT_SESSION_CHANGED", "현재 직원 연결로 다시 준비해주세요.");
  const sources = { ...state.sourceEvidence.body, sourceHash }, result = calculateStaffBonusFromPayments(sources, requested.calculationInput);
  if (result.status !== "ready") return { status: result.status, snapshot: null, calculation: result,
    missing: result.missing, reviewReasons: result.reviewReasons, expectedRevision: requested.expectedRevision, expectedDraftRevision: requested.expectedDraftRevision };
  const receipt = buildStaffBonusSettlementReceipt(state.base, requested.composition, result, sources);
  const snapshot = prepareSettlementSnapshot({ ...requested, terms: { ...state.base.terms, bonusSettlement: receipt,
    ...(requested.terms?.insurance ? { insurance: requested.terms.insurance } : {}) } }, state.sources, actor);
  bindStaffInsuranceSettlementProof(snapshot.terms.insurance, insuranceProof);
  bonusPreparations.set(snapshot.terms.bonusSettlement, { db, actor, receipt: structuredClone(snapshot.terms.bonusSettlement), sourceEvidence: state.sourceEvidence });
  return { status: "ready", snapshot, expectedRevision: requested.expectedRevision, expectedDraftRevision: requested.expectedDraftRevision };
}

// Internal wrapper attachment: only an issued bonus proof AND an issued net
// proof can bind this optional extension. Caller-supplied approval objects fail.
export function bindStaffBonusSettlementNetTarget(prepared, receipt, netProof) {
  const bonus = prepared?.snapshot?.terms?.bonusSettlement, proof = bonus && bonusPreparations.get(bonus);
  if (!proof || !equal(proof.receipt, bonus)) fail("BONUS_SETTLEMENT_PREPARED_INVALID", "현재 정산 준비 결과를 다시 확인해주세요.");
  assertStaffBonusNetSettlementProof(proof.db, proof.actor, receipt, netProof);
  const extended = { ...bonus, netTarget: structuredClone(receipt) };
  validateStaffBonusSettlementReceipt(extended, prepared.snapshot.terms, prepared.snapshot.calculation);
  bonus.netTarget = extended.netTarget;
  bonusPreparations.set(bonus, { ...proof, receipt: structuredClone(bonus), netTarget: netProof });
}

async function bonusProof(db, input, context) {
  const receipt = input.terms?.bonusSettlement;
  if (!receipt) return null;
  const actor = actorIdentity(assertSettlementActor(context)), issued = bonusPreparations.get(receipt);
  if (issued) {
    if (issued.db !== db || !equal(issued.actor, actor) || !equal(receipt, issued.receipt))
      fail("BONUS_SETTLEMENT_PREPARED_INVALID", "상여 정산의 준비 내용이나 직원 연결이 바뀌었습니다. 다시 준비해주세요.");
    return issued;
  }
  // Restored/cloned drafts automatically re-prepare. A saved hash alone never
  // authorizes a write, and different current facts are not silently substituted.
  const fresh = await prepareStaffBonusSettlement(db, { ...input, calculationInput: receipt.calculation?.inputs,
    composition: receipt.composition }, context);
  if (!fresh.snapshot || !equal(fresh.snapshot.terms.bonusSettlement, receipt))
    fail("BONUS_SETTLEMENT_STALE", "복원한 상여 정산과 현재 원자료가 다릅니다. 입력을 유지하고 다시 준비해주세요.");
  return bonusPreparations.get(fresh.snapshot.terms.bonusSettlement);
}

async function proofForWrite(db, target, context, intentId, kind) {
  if (!target.terms?.bonusSettlement && !target.terms?.insurance && !target.terms?.monthlyNetTarget) return { bonus: null, insurance: null, monthly: null };
  const alreadySaved = await run(db, "readonly", context, async (tx, actor) => {
    const id = kind === "draft" ? draftKey(actor, target.month, target.staffId) : key("staff-settlement", actor.storeId, intentId);
    const row = await requestToPromise(tx.objectStore(S.businessOperations).get(id));
    return kind === "draft" ? row?.intentId === intentId : !!row;
  });
  // An exact successful retry is compared in the write transaction before any
  // new source preparation. It keeps the original result after later changes.
  return alreadySaved ? { bonus: null, insurance: null, monthly: null }
    : { bonus: await bonusProof(db, target, context), insurance: await staffInsuranceSettlementProof(db, target, context),
      monthly: await staffMonthlyNetSettlementProof(db, target, context) };
}

async function run(db, mode, context, work) {
  const actor = assertSettlementActor(context);
  const current = () => {
    context.assertCurrent?.();
    if (!equal(actorIdentity(assertSettlementActor(context)), actorIdentity(actor)))
      fail("SETTLEMENT_SESSION_CHANGED", "현재 직원·매장·권한이 바뀌었습니다. 현재 연결로 다시 준비해주세요.");
  };
  current();
  if (!db) fail("SETTLEMENT_STORAGE_WAIT", "PC 저장소가 준비된 뒤 다시 시도해주세요.");
  const tx = db.transaction(stores, mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx, actor); current(); await done; current(); return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
async function read(tx, actor, context) {
  const [operations, sales, visits, careRecords, localStaff] = await Promise.all(stores.map(name => requestToPromise(tx.objectStore(name).getAll())));
  const rows = operations.filter(row => row.storeId === actor.storeId);
  // Native roster is authenticated and captured by the caller's session guard.
  const staff = (context.staffMembers ?? localStaff).filter(row => row.storeId === actor.storeId);
  return { rows, sales, visits, careRecords, staff, storeRules: rows.find(row => row.id === rulesKey(actor) && row.kind === "staff-settlement-rule") ?? null };
}
function heads(sources, actor, input) {
  if ((input.terms?.insurance || input.terms?.monthlyNetTarget) && !sources.staff.some(row => row.id === input.staffId && row.storeId === actor.storeId && !row.deletedAt))
    fail("SETTLEMENT_STAFF_MISSING", "현재 매장의 보험 정산 대상 직원 연결을 확인해주세요.");
  if (sources.rows.some(row => row.id === settlementCleanupKey(actor.storeId, input.staffId, input.month) && row.kind === "employee-settlement-cleaned"))
    fail("SETTLEMENT_CLEANED", "정리한 직원·월의 정산자료입니다. 이전 입력창이나 저장 요청으로 다시 만들지 않습니다. 정리 기록을 확인해주세요.");
  const history = sources.rows.filter(row => row.kind === "staff-settlement" && row.month === input.month && row.staffId === input.staffId).sort((a, b) => a.revision - b.revision);
  return { history, latest: history.at(-1) ?? null, draft: sources.rows.find(row => row.id === draftKey(actor, input.month, input.staffId) && row.kind === "staff-settlement-draft") ?? null };
}
function checkVersions(input, current) {
  if (input.expectedRevision !== (current.latest?.revision ?? 0) || input.expectedDraftRevision !== (current.draft?.revision ?? 0))
    fail("SETTLEMENT_STALE", "다른 창에서 정산표를 저장·확정했습니다. 입력은 유지되므로 최신 내용을 확인한 뒤 다시 작성해주세요.");
}
export function loadStaffSettlements(db, month, context) {
  businessMonth(month);
  return run(db, "readonly", context, async (tx, actor) => {
    const sources = await read(tx, actor, context);
    const staffRules = {};
    for (const row of sources.rows.filter(row => ["staff-settlement", "staff-settlement-draft"].includes(row.kind))
      .sort((a, b) => (a.confirmedAt ?? a.updatedAt).localeCompare(b.confirmedAt ?? b.updatedAt))) {
      const terms = row.snapshot?.terms ?? row.terms;
      staffRules[row.staffId] = { useStoreRules: terms.useStoreRules, rules: terms.rules };
    }
    return { month, storeRules: sources.storeRules, staffRules,
      staff: sources.staff.map(row => ({ id: row.id, name: row.displayName || row.name || "이름 미등록", employmentState: row.employmentState ?? row.status })),
      sheets: sources.rows.filter(row => row.kind === "staff-settlement" && row.month === month),
      drafts: sources.rows.filter(row => row.kind === "staff-settlement-draft" && row.month === month) };
  });
}
export function saveStaffSettlementRules(db, input, context, { now = new Date().toISOString() } = {}) {
  return run(db, "readwrite", context, async (tx, actor) => {
    const rules = normalizeSettlementRules(input.rules), rows = tx.objectStore(S.businessOperations), id = rulesKey(actor);
    settlementId(input.intentId);
    const auditId = key("staff-settlement-rule-change", actor.storeId, input.intentId), previousAttempt = await requestToPromise(rows.get(auditId));
    if (previousAttempt) {
      if (previousAttempt.actorId !== actor.id || previousAttempt.after.revision !== input.expectedRevision + 1 || !equal(previousAttempt.after.rules, rules)) fail("SETTLEMENT_INTENT_REUSED", "같은 저장 요청의 내용이 다릅니다. 새로 확인해주세요.");
      return previousAttempt.after;
    }
    const previous = await requestToPromise(rows.get(id));
    if ((previous?.revision ?? 0) !== input.expectedRevision) fail("SETTLEMENT_STALE", "매장 기본 기준이 바뀌었습니다. 새 내용을 확인해주세요.");
    const row = { id, kind: "staff-settlement-rule", storeId: actor.storeId, rules, revision: input.expectedRevision + 1, actorId: actor.id, updatedAt: now };
    context.assertCurrent?.(); rows.put(row); rows.add({ id: auditId, kind: "staff-settlement-rule-change", storeId: actor.storeId, actorId: actor.id, at: now, before: previous ?? null, after: row });
    return row;
  });
}
export async function prepareStaffSettlement(db, input, context) {
  const proof = await bonusProof(db, input, context), insuranceProof = await staffInsuranceSettlementProof(db, input, context),
    monthlyProof = await staffMonthlyNetSettlementProof(db, input, context);
  return run(db, "readonly", context, async (tx, actor) => {
    const sources = await read(tx, actor, context), current = heads(sources, actor, input);
    checkVersions(input, current);
    if (input.terms?.bonusSettlement) assertBonusSources(sources, actor, input.terms.bonusSettlement, proof);
    if (input.terms?.insurance) assertStaffInsuranceSettlementSources(sources, actor, input.terms, insuranceProof);
    if (input.terms?.monthlyNetTarget) assertStaffMonthlyNetSettlementSources(sources, actor, input.terms, monthlyProof);
    const snapshot = prepareSettlementSnapshot(input, sources, actor);
    bindStaffInsuranceSettlementProof(snapshot.terms.insurance, insuranceProof);
    bindStaffMonthlyNetSettlementProof(snapshot.terms.monthlyNetTarget, monthlyProof);
    return { snapshot, expectedRevision: input.expectedRevision, expectedDraftRevision: input.expectedDraftRevision };
  });
}
export async function saveStaffSettlementDraft(db, input, context, { now = new Date().toISOString() } = {}) {
  const proof = await proofForWrite(db, input, context, input.intentId, "draft");
  return run(db, "readwrite", context, async (tx, actor) => {
    settlementId(input.intentId);
    const sources = await read(tx, actor, context), current = heads(sources, actor, input), rows = tx.objectStore(S.businessOperations);
    if ((input.terms?.bonusSettlement || input.terms?.insurance || input.terms?.monthlyNetTarget) && current.draft?.intentId === input.intentId) {
      if (current.draft.actorId !== actor.id || current.draft.revision !== input.expectedDraftRevision + 1
        || !equal(current.draft.terms, normalizeSettlementTerms(input.terms))) fail("SETTLEMENT_INTENT_REUSED", "같은 초안 요청의 내용이 다릅니다.");
      return current.draft;
    }
    const snapshot = prepareSettlementSnapshot(input, sources, actor), id = draftKey(actor, input.month, input.staffId);
    if (current.draft?.intentId === input.intentId) {
      if (current.draft.actorId !== actor.id || current.draft.revision !== input.expectedDraftRevision + 1 || !equal(current.draft.terms, snapshot.terms)) fail("SETTLEMENT_INTENT_REUSED", "같은 초안 요청의 내용이 다릅니다.");
      return current.draft;
    }
    checkVersions(input, current);
    if (input.terms?.bonusSettlement) assertBonusSources(sources, actor, input.terms.bonusSettlement, proof.bonus);
    if (input.terms?.insurance) assertStaffInsuranceSettlementSources(sources, actor, input.terms, proof.insurance);
    if (input.terms?.monthlyNetTarget) assertStaffMonthlyNetSettlementSources(sources, actor, input.terms, proof.monthly);
    const row = { id, kind: "staff-settlement-draft", storeId: actor.storeId, month: input.month, staffId: input.staffId,
      terms: snapshot.terms, revision: input.expectedDraftRevision + 1, baseRevision: input.expectedRevision,
      intentId: input.intentId, actorId: actor.id, updatedAt: now };
    context.assertCurrent?.(); rows.put(row); return row;
  });
}
export async function confirmStaffSettlement(db, input, context, { now = new Date().toISOString() } = {}) {
  const submitted = input.prepared?.snapshot;
  const proof = submitted ? await proofForWrite(db, { ...input.prepared, month: submitted.month, staffId: submitted.staff?.id,
    terms: submitted.terms }, context, input.intentId, "confirmed") : null;
  return run(db, "readwrite", context, async (tx, actor) => {
    settlementId(input.intentId);
    if (input.confirmed !== true || !input.prepared?.snapshot) fail("SETTLEMENT_CONFIRMATION_REQUIRED", "계산 결과와 공제액을 검토한 뒤 확정해주세요.");
    const expected = input.prepared, snapshot = expected.snapshot;
    businessMonth(snapshot.month);
    if (snapshot.month > shopDateKey(now).slice(0, 7) || snapshot.storeId !== actor.storeId) fail("SETTLEMENT_SCOPE_INVALID", "현재 매장과 정산 월을 확인해주세요. 미래 월은 확정하지 않습니다.");
    const sources = await read(tx, actor, context), target = { month: snapshot.month, staffId: snapshot.staff.id, terms: snapshot.terms, ...expected },
      current = heads(sources, actor, target), rows = tx.objectStore(S.businessOperations), id = key("staff-settlement", actor.storeId, input.intentId);
    const existing = await requestToPromise(rows.get(id));
    if (existing) {
      if (existing.kind !== "staff-settlement" || existing.confirmedBy !== actor.id || !equal(existing.snapshot, snapshot)
        || existing.revision !== expected.expectedRevision + 1 || existing.reviewedDraftRevision !== expected.expectedDraftRevision)
        fail("SETTLEMENT_INTENT_REUSED", "같은 확정 요청의 내용이 다릅니다. 기존 확정표는 그대로 보관합니다.");
      return existing;
    }
    checkVersions(expected, current);
    if (snapshot.terms?.bonusSettlement) assertBonusSources(sources, actor, snapshot.terms.bonusSettlement, proof.bonus);
    if (snapshot.terms?.insurance) assertStaffInsuranceSettlementSources(sources, actor, snapshot.terms, proof.insurance);
    if (snapshot.terms?.monthlyNetTarget) assertStaffMonthlyNetSettlementSources(sources, actor, snapshot.terms, proof.monthly);
    const fresh = prepareSettlementSnapshot(target, sources, actor);
    if (!equal(snapshot, fresh)) fail("SETTLEMENT_PREVIEW_STALE", "검토 중 판매·관리 기록 또는 계산 기준이 바뀌었습니다. 계산 결과를 다시 확인해주세요.");
    if (current.latest && !fresh.terms.correctionReason) fail("SETTLEMENT_REASON_REQUIRED", "이전 확정본을 유지합니다. 정정 이유를 입력해주세요.");
    assertBusinessWorkEntitlement(context, "staff-settlement-confirm", actor);
    const row = { id, kind: "staff-settlement", storeId: actor.storeId, staffId: fresh.staff.id, month: fresh.month,
      revision: expected.expectedRevision + 1, previousId: current.latest?.id ?? null, snapshot: fresh,
      reviewedDraftRevision: expected.expectedDraftRevision, confirmedBy: actor.id, confirmedAt: now, status: "confirmed_not_paid" };
    context.assertCurrent?.(); rows.add(row);
    // Never place full compensation in a transport queue or rewrite a confirmed original.
    if (current.draft) rows.put({ ...current.draft, confirmedBySheetId: id });
    return row;
  });
}
