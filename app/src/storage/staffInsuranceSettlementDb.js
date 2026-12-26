import { STORE_NAMES as S } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertSettlementActor, normalizeSettlementTerms } from "../domain/staffSettlement.js";
import { collectStaffInsuranceProfile } from "../domain/staffInsuranceProfile.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { replaceStaffSettlementInsuranceItems } from "../domain/staffSettlementInsurance.js";
import { buildStaffInsuranceSettlementReceipt, validateStaffInsuranceSettlementReceipt, staffInsuranceSettlementScope,
  staffInsuranceSettlementFail as fail, staffInsuranceSettlementEqual as same } from "../domain/staffInsuranceSettlement.js";
import { staffInsuranceCalculationFromProfile } from "./staffInsuranceProfileDb.js";
import { prepareStaffSettlement, prepareStaffBonusSettlement } from "./staffSettlementDb.js";
import { collectStaffInsurancePaymentSources } from "../domain/staffInsurancePaymentSources.js";
import { projectInsuranceSuggestionPayments, deriveStaffInsuranceSuggestion } from "../domain/staffInsuranceSuggestion.js";

const issued = new WeakMap(), stores = [S.businessOperations, S.staffMembers];
const identity = actor => ({ id: actor.id, storeId: actor.storeId, role: actor.role });
function current(context, actor) {
  context.assertCurrent?.();
  if (!same(identity(assertSettlementActor(context)), actor))
    fail("INSURANCE_SETTLEMENT_SESSION_CHANGED", "직원·매장·권한이 바뀌었습니다. 현재 연결에서 다시 준비해주세요.");
}
async function capture(db, target, queries, context) {
  const actor = identity(assertSettlementActor(context)); current(context, actor);
  if (!db) fail("SETTLEMENT_STORAGE_WAIT", "매장 PC 저장소가 준비된 뒤 확인해주세요.");
  const tx = db.transaction(stores, "readonly"), done = transactionDone(tx); done.catch(() => {});
  let evidence, paymentEvidence;
  try {
    const [rows, staff] = await Promise.all(stores.map(name => requestToPromise(tx.objectStore(name).getAll())));
    current(context, actor);
    evidence = queries.map(query => collectStaffInsuranceProfile(rows, context.staffMembers ?? staff, actor, target.staffId, query.coverageMonth));
    paymentEvidence = queries.map(query => query.suggestion ? collectStaffInsurancePaymentSources(rows, context.staffMembers ?? staff, actor,
      { staffId: target.staffId, coverageMonth: query.coverageMonth, paidThrough: query.suggestion.paymentSituation.paidOn }) : null);
    await done; current(context, actor);
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  // Digests occur after transaction completion. Full profile histories and the
  // authenticated subject stay only in runtime evidence, never in the receipt.
  const calculations = await Promise.all(evidence.map(async (data, index) => {
    const suggestion = queries[index].suggestion;
    if (suggestion) {
      const payments = paymentEvidence[index];
      if (suggestion.sourceHash !== await documentHash(payments) || !same(suggestion.records, projectInsuranceSuggestionPayments(payments))
        || !same(suggestion.cleanedMonths, payments.body.months.filter(v => v.state === "cleaned").map(v => v.settlementMonth)))
        fail("INSURANCE_SUGGESTION_STALE", "앞선 실제 지급·정정·정리 상태가 바뀌었습니다. 다시 제안해주세요.");
    }
    return {
    coverageMonth: data.body.coverageMonth, profileId: data.body.profileId, profileRevision: data.body.profileRevision,
    revision: data.body.revision, sourceHash: await documentHash(data),
    ...staffInsuranceCalculationFromProfile(data.body, queries[index].paymentFacts),
    ...(suggestion ? { suggestion: structuredClone(suggestion) } : {}) };
  }));
  current(context, actor); return { actor, evidence, paymentEvidence, calculations };
}

export function bindStaffInsuranceSettlementProof(receipt, proof) {
  if (receipt && proof) issued.set(receipt, proof);
}

export async function staffInsuranceSettlementProof(db, target, context) {
  const receipt = target.terms?.insurance;
  if (!receipt) return null;
  const actor = identity(assertSettlementActor(context)); current(context, actor);
  validateStaffInsuranceSettlementReceipt(receipt, target.terms, { storeId: actor.storeId, staffId: target.staffId, month: target.month });
  const known = issued.get(receipt), deductions = normalizeSettlementTerms(target.terms).deductions;
  if (known) {
    if (known.db !== db || !same(known.actor, actor) || !same(known.receipt, receipt) || !same(known.deductions, deductions))
      fail("INSURANCE_SETTLEMENT_PREPARED_INVALID", "보험 준비 이후 예정 공제·근거 또는 직원 연결이 바뀌었습니다. 다시 준비해주세요.");
    if (!same(known.paymentComposition ?? null, target.terms.paymentComposition ?? null))
      fail("INSURANCE_SUGGESTION_STALE", "준비한 전체·앞선·이번 지급 구성이 바뀌었습니다. 다시 준비해주세요.");
    return known;
  }
  // A cloned/restored draft is automatically reconstructed from stored facts;
  // the saved hash alone never grants current authority or skips cleanup guards.
  const state = await capture(db, target, receipt.entries, context);
  receipt.entries.forEach((entry, index) => {
    const calculated = state.calculations[index];
    if (!same(entry.source, { profileId: calculated.profileId, profileRevision: calculated.profileRevision,
      historyRevision: calculated.revision, sourceHash: calculated.sourceHash })
      || !same(entry.paymentFacts, calculated.paymentFacts) || !same(entry.result, calculated.result))
      fail("INSURANCE_SETTLEMENT_STALE", "복원한 보험 근거와 현재 프로필·정리 상태·적용 규칙이 다릅니다. 입력을 유지하고 다시 준비해주세요.");
  });
  const proof = { db, actor, receipt: structuredClone(receipt), deductions: structuredClone(deductions), evidence: state.evidence,
    paymentEvidence: state.paymentEvidence, paymentComposition: structuredClone(target.terms.paymentComposition ?? null) };
  bindStaffInsuranceSettlementProof(receipt, proof); return proof;
}

// Called by the settlement writer with rows/staff read in its OWN readwrite
// transaction. This synchronous comparison covers the full profile/history,
// current subject and cleanup evidence. No WeakMap read assertion replaces it.
export function assertStaffInsuranceSettlementSources(sources, actor, terms, proof) {
  const receipt = terms.insurance;
  if (!receipt) return;
  if (!proof || !same(proof.actor, identity(actor)) || !same(proof.receipt, receipt)
    || !same(proof.deductions, normalizeSettlementTerms(terms).deductions)
    || !same(proof.paymentComposition ?? null, terms.paymentComposition ?? null))
    fail("INSURANCE_SETTLEMENT_PREPARED_INVALID", "현재 정산의 보험 준비 근거와 선택 공제를 다시 확인해주세요.");
  receipt.entries.forEach((entry, index) => {
    const actual = collectStaffInsuranceProfile(sources.rows, sources.staff, actor, receipt.staffId, entry.coverageMonth);
    if (!same(actual, proof.evidence[index])) fail("INSURANCE_SETTLEMENT_STALE", "보험 프로필·직원 연결·정리 상태가 바뀌었습니다. 다시 준비해주세요.");
    // paymentFacts are explicit month/payment facts, not actual-paid evidence.
    // Persisted profile facts and these exact supplied facts produce the result.
    const fresh = staffInsuranceCalculationFromProfile(actual.body, entry.paymentFacts);
    if (!same(fresh.paymentFacts, entry.paymentFacts) || !same(fresh.result, entry.result))
      fail("INSURANCE_SETTLEMENT_STALE", "보험 계산에 채택한 월별 지급 사실·규칙이 바뀌었습니다.");
    if (entry.suggestion) {
      const payments = collectStaffInsurancePaymentSources(sources.rows, sources.staff, actor,
        { staffId: receipt.staffId, coverageMonth: entry.coverageMonth, paidThrough: entry.suggestion.paymentSituation.paidOn });
      if (!same(payments, proof.paymentEvidence?.[index]))
        fail("INSURANCE_SUGGESTION_STALE", "같은 저장 거래에서 실제 지급·정정·참조·정리 변경을 확인했습니다. 다시 제안해주세요.");
    }
  });
}

export async function prepareStaffInsuranceSettlement(db, input, context) {
  const requested = structuredClone(input ?? {}), actor = identity(assertSettlementActor(context));
  const target = { storeId: actor.storeId, staffId: requested.staffId, month: requested.month };
  const baseline = normalizeSettlementTerms(requested.terms);
  // Ordinary sheets require the concrete fact that this whole table is the
  // current payment. Absence of a bonus receipt does not prove paid-inclusion.
  if (requested.paymentScope !== staffInsuranceSettlementScope(baseline))
    fail("INSURANCE_SETTLEMENT_PAYMENT_SCOPE_REQUIRED", "표 전체가 이번 지급인지, 상여 구성의 이번 지급인지 확인된 범위를 전달해주세요.");
  const previous = requested.previousInsurance ?? baseline.insurance ?? null;
  if (previous && !requested.previousInsurance) validateStaffInsuranceSettlementReceipt(previous, baseline, target);
  // An importer may replace selected keys before supplying the previous
  // receipt. The merged final receipt and EVERY remaining source are validated
  // below; this is not a caller-provided approval or a skipped source check.
  const state = await capture(db, target, [{ coverageMonth: requested.coverageMonth, paymentFacts: requested.paymentFacts,
    suggestion: requested.suggestion }], context);
  if (requested.suggestion) {
    const expected = deriveStaffInsuranceSuggestion(requested.suggestion, state.calculations[0].result).adopted;
    if (!same(expected, requested.items)) fail("INSURANCE_SUGGESTION_RECEIPT_INVALID", "현재 확인한 보험 제안과 선택 예정액을 다시 준비해주세요.");
  }
  const terms = { ...baseline, deductions: replaceStaffSettlementInsuranceItems(requested.terms.deductions,
    { expectedDeductions: requested.expectedDeductions ?? requested.terms.deductions, items: requested.items }) };
  const receipt = buildStaffInsuranceSettlementReceipt(target, terms, state.calculations[0], requested.items, previous);
  terms.insurance = receipt;
  // Also re-prepare any unchanged insurance/month evidence already adopted.
  await staffInsuranceSettlementProof(db, { ...target, terms }, context);
  const bonusReprepared = !!terms.bonusSettlement && terms.deductions.reduce((sum, row) => sum + row.amount, 0)
    !== terms.bonusSettlement.totals.currentManualDeductionWon;
  // A changed current deduction requires a NEW bonus preview, not editing or
  // erasing its historical receipt. Reuse its explicit composition/input facts
  // and revalidate actual bonus sources; this preparation never stores a sheet.
  const prepared = bonusReprepared ? await prepareStaffBonusSettlement(db, { ...requested, terms,
    calculationInput: terms.bonusSettlement.calculation.inputs, composition: terms.bonusSettlement.composition }, context)
    : await prepareStaffSettlement(db, { ...requested, terms }, context);
  if (!prepared.snapshot) return { status: prepared.status, prepared: null, terms, insurance: receipt, bonusReprepared,
    missing: prepared.missing, reviewReasons: prepared.reviewReasons };
  return { status: "ready", prepared, terms: prepared.snapshot.terms, insurance: prepared.snapshot.terms.insurance, bonusReprepared };
}

export { prepareStaffInsuranceSuggestion } from "./staffInsuranceSuggestionDb.js";
