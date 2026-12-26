import { STORE_NAMES as S } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { collectStaffInsuranceProfile } from "../domain/staffInsuranceProfile.js";
import { collectStaffBonusPaymentSources } from "./staffBonusPaymentSourcesDb.js";
import { staffInsuranceCalculationFromProfile } from "./staffInsuranceProfileDb.js";
import { normalizeStaffBonusNetTargetInput, staffBonusNetTargetEqual as same, staffBonusNetTargetFail as fail } from "../domain/staffBonusNetTarget.js";
import { staffBonusCalculationReceipt } from "../domain/staffBonusCalculation.js";
import { buildStaffBonusNetSettlementReceipt } from "../domain/staffBonusSettlement.js";
import { buildStaffInsuranceSettlementReceipt } from "../domain/staffInsuranceSettlement.js";
import { replaceStaffSettlementInsuranceItems } from "../domain/staffSettlementInsurance.js";
import { deriveStaffInsuranceSuggestion } from "../domain/staffInsuranceSuggestion.js";
import { prepareStaffBonusNetTarget, assertStaffBonusNetTargetCurrent } from "./staffBonusNetTargetDb.js";
import { prepareStaffBonusSettlement, prepareStaffSettlement, bindStaffBonusSettlementNetTarget } from "./staffSettlementDb.js";
import { staffInsuranceSettlementProof, assertStaffInsuranceSettlementSources } from "./staffInsuranceSettlementDb.js";

const issued = new WeakSet(), stores = [S.businessOperations, S.staffMembers];
const identity = actor => ({ id: actor.id, storeId: actor.storeId, role: actor.role });
function current(context, actor) {
  context.assertCurrent?.();
  if (!same(identity(assertSettlementActor(context)), actor))
    fail("BONUS_NET_SETTLEMENT_SESSION_CHANGED", "현재 직원·매장관리자 연결로 다시 준비해주세요.");
}
async function capture(db, request, context) {
  const actor = identity(assertSettlementActor(context)); current(context, actor);
  if (!db) fail("SETTLEMENT_STORAGE_WAIT", "매장 PC 저장소가 준비된 뒤 확인해주세요.");
  const tx = db.transaction(stores, "readonly"), done = transactionDone(tx); done.catch(() => {});
  let sources, payments, profile;
  try {
    const [rows, staff] = await Promise.all(stores.map(n => requestToPromise(tx.objectStore(n).getAll())));
    current(context, actor); sources = { rows, staff: context.staffMembers ?? staff };
    payments = structuredClone(collectStaffBonusPaymentSources(rows, sources.staff, actor, request.calculationInput.sourceQuery));
    profile = structuredClone(collectStaffInsuranceProfile(rows, sources.staff, actor, payments.body.staffId, request.insurance.coverageMonth));
    await done; current(context, actor);
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  const [paymentsHash, profileHash] = await Promise.all([documentHash(payments), documentHash(profile)]);
  current(context, actor);
  return { actor, sources, payments, profile, sourceHashes: { payments: paymentsHash, insuranceProfile: profileHash } };
}

// An issued runtime proof is private to this preparation. Its full source rows
// are never serialized into a settlement or accepted from a caller object.
export function assertStaffBonusNetSettlementProof(db, actor, receipt, proof) {
  if (!proof || !issued.has(proof) || proof.db !== db || !same(proof.actor, identity(actor)) || !same(proof.receipt, receipt))
    fail("BONUS_NET_SETTLEMENT_PREPARED_INVALID", "상여 목표의 준비 결과와 현재 저장소·직원 연결을 다시 확인해주세요.");
}
export function assertStaffBonusNetSettlementSources(sources, actor, receipt, proof) {
  assertStaffBonusNetSettlementProof(proof?.db, actor, receipt, proof);
  const request = receipt.request;
  const payments = collectStaffBonusPaymentSources(sources.rows, sources.staff, actor, request.calculationInput.sourceQuery);
  const profile = collectStaffInsuranceProfile(sources.rows, sources.staff, actor, payments.body.staffId, request.insurance.coverageMonth);
  if (!same(payments, proof.payments) || !same(profile, proof.profile)
    || !same(staffInsuranceCalculationFromProfile(profile.body, request.insurance.paymentFacts).result, receipt.insurance.baseline))
    fail("BONUS_NET_SETTLEMENT_STALE", "같은 정산 저장 거래에서 지급·보험 기준·정리 상태 변경을 확인했습니다. 다시 준비해주세요.");
}

async function reprepareInsurance(db, requested, prepared, proof, context, result) {
  const originalTerms = requested.insuranceBaseTerms ?? requested.terms, previous = originalTerms?.insurance;
  const dynamic = result.insurance.withTarget;
  if (!previous && !dynamic) return prepared;
  // First validate the original receipt under its original ordinary/bonus scope.
  // Then rebuild under the NEW bonus scope via the existing guarded importer.
  // Do not rename a scope on an old receipt or silently drop source evidence.
  const originalState = await capture(db, requested.netTargetInput, context);
  if (previous) assertStaffInsuranceSettlementSources(originalState.sources, originalState.actor, originalTerms, proof);
  const terms = prepared.snapshot.terms;
  let rebuilt = null;
  for (const [index, entry] of (previous?.entries ?? []).entries()) {
    // Replace only the dynamic employment key; retain every other insurance,
    // month, original calculation and actual-payment scope proof.
    const remaining = entry.items.filter(item => !(dynamic && item.insurance === "employment"
      && item.coverageMonth === requested.netTargetInput.insurance.coverageMonth));
    if (!remaining.length) continue;
    const items = remaining.map(item => {
      const declaration = requested.netTargetInput.insurance.deductions.find(v => v.insurance === item.insurance);
      if (item.coverageMonth !== requested.netTargetInput.insurance.coverageMonth || declaration?.mode !== "fixed") return structuredClone(item);
      const matching = terms.deductions.flatMap(v => v.insuranceItems ?? []).filter(v => v.insurance === item.insurance && v.coverageMonth === item.coverageMonth);
      if (!matching.length) fail("BONUS_NET_SETTLEMENT_DEDUCTION_MISMATCH", "선택한 보험·월의 명시 예정액을 유지해주세요. 미입력을 0원으로 바꾸지 않습니다.");
      return { ...item, amountWon: matching.reduce((n, v) => n + v.amountWon, 0) };
    });
    let suggestion;
    if (entry.suggestion) {
      suggestion = structuredClone(entry.suggestion);
      suggestion.scope.paymentScope = "bonus";
      // These remain explicit adopted CURRENT amounts, not a new monthly T-D
      // inference. The existing service verifies the actual prior source set.
      suggestion.overrides = items.map(v => ({ insurance: v.insurance, amountWon: v.amountWon }));
    }
    const source = proof.evidence[index].body;
    const calculation = { coverageMonth: entry.coverageMonth, profileId: source.profileId,
      profileRevision: source.profileRevision, revision: source.revision, sourceHash: entry.source.sourceHash,
      ...staffInsuranceCalculationFromProfile(source, entry.paymentFacts), ...(suggestion ? { suggestion } : {}) };
    if (suggestion?.paymentSituation.state === "all_prior_records_included") {
      const view = deriveStaffInsuranceSuggestion(suggestion, calculation.result);
      const selected = list => list.map(v => ({ recordId: v.recordId ?? v.id, amounts: v.amounts })).sort((a, b) => a.recordId.localeCompare(b.recordId));
      if (!same(selected(view.sheet), selected(terms.bonusSettlement.composition.paidIncluded)))
        fail("BONUS_NET_SETTLEMENT_INSURANCE_SCOPE_MISMATCH", "보험 근거의 앞선 지급과 이번 정산에 명시 포함한 원기록을 맞춰주세요.");
    }
    rebuilt = buildStaffInsuranceSettlementReceipt({ storeId: originalState.actor.storeId, staffId: requested.staffId, month: requested.month },
      terms, calculation, items, rebuilt);
  }
  if (dynamic) {
    const source = originalState.profile.body, { type: _, month: __, ...paymentFacts } = dynamic.facts.employment.basis;
    const calculation = { coverageMonth: source.coverageMonth, profileId: source.profileId, profileRevision: source.profileRevision,
      revision: source.revision, sourceHash: originalState.sourceHashes.insuranceProfile,
      ...staffInsuranceCalculationFromProfile(source, paymentFacts) };
    if (!same(calculation.result, dynamic)) fail("BONUS_NET_SETTLEMENT_STALE", "상여를 더한 지급보수와 현재 보험 기준의 예정액이 다릅니다.");
    const item = { insurance: "employment", coverageMonth: source.coverageMonth,
      amountWon: dynamic.insurances.employment.employeeAmountWon };
    const priorSuggestion = previous?.entries.find(entry => entry.coverageMonth === source.coverageMonth
      && entry.items.some(v => v.insurance === "employment"))?.suggestion;
    if (priorSuggestion) {
      calculation.suggestion = structuredClone(priorSuggestion);
      calculation.suggestion.scope.paymentScope = "bonus";
      calculation.suggestion.overrides = [{ insurance: "employment", amountWon: item.amountWon }];
      if (priorSuggestion.paymentSituation.state === "all_prior_records_included") {
        const view = deriveStaffInsuranceSuggestion(calculation.suggestion, calculation.result);
        const selected = list => list.map(v => ({ recordId: v.recordId ?? v.id, amounts: v.amounts })).sort((a, b) => a.recordId.localeCompare(b.recordId));
        if (!same(selected(view.sheet), selected(terms.bonusSettlement.composition.paidIncluded)))
          fail("BONUS_NET_SETTLEMENT_INSURANCE_SCOPE_MISMATCH", "동적 고용보험의 앞선 실제 지급 포함 범위를 유지해주세요.");
      }
    }
    rebuilt = buildStaffInsuranceSettlementReceipt({ storeId: originalState.actor.storeId, staffId: requested.staffId, month: requested.month },
      terms, calculation, [item], rebuilt);
  }
  terms.insurance = rebuilt;
  // The normal service re-captures EVERY profile and, for suggestion entries,
  // every actual-payment source. Builder output alone never authorizes a write.
  await staffInsuranceSettlementProof(db, { ...requested, terms }, context);
  // Issue the bonus proof for the final normalized snapshot as well. All newly
  // rebuilt insurance entries remain bound to their current source evidence.
  return prepareStaffBonusSettlement(db, { ...requested, terms,
    calculationInput: prepared.snapshot.terms.bonusSettlement.calculation.inputs, composition: requested.composition }, context);
}

export async function prepareStaffBonusNetSettlement(db, input, context) {
  const netTarget = input?.netTarget, requested = structuredClone({ ...input, netTarget: undefined });
  delete requested.netTarget;
  const request = normalizeStaffBonusNetTargetInput(requested.netTargetInput);
  requested.netTargetInput = request;
  if (request.calculationInput?.sourceQuery?.staffId !== requested.staffId)
    fail("BONUS_NET_SETTLEMENT_SCOPE_INVALID", "상여 목표의 원자료와 정산 대상 직원이 다릅니다.");
  const result = netTarget ? await assertStaffBonusNetTargetCurrent(db, netTarget, context)
    : await prepareStaffBonusNetTarget(db, request, context);
  if (!same(result.request, request)) fail("BONUS_NET_SETTLEMENT_INPUT_CHANGED", "확인한 실수령 목표와 정산 준비의 입력이 다릅니다.");
  if (result.status !== "ready") return { status: result.status, prepared: null, snapshot: null, terms: requested.terms,
    netTarget: result, missing: result.missing, reviewReasons: result.reviewReasons };
  if (requested.insuranceBaseTerms && !same(requested.insuranceBaseTerms.insurance ?? null, requested.terms?.insurance ?? null))
    fail("BONUS_NET_SETTLEMENT_INSURANCE_BASE_CHANGED", "수정 전 보험 원근거를 유지하고 명시 선택액만 다시 준비해주세요.");
  const monthlyBase = requested.insuranceBaseTerms ?? requested.terms;
  const replacesMonthlyNet = !!monthlyBase?.monthlyNetTarget;
  if (replacesMonthlyNet) {
    // This explicit bonus preparation replaces the CURRENT calculation mode.
    // Revalidate the old monthly preparation first; keep its fixed pay and all
    // saved originals, then let the bonus receipt describe the new calculation.
    await prepareStaffSettlement(db, { staffId: requested.staffId, month: requested.month,
      expectedRevision: requested.expectedRevision, expectedDraftRevision: requested.expectedDraftRevision, terms: monthlyBase }, context);
  }
  const insuranceProof = await staffInsuranceSettlementProof(db, { ...requested, terms: requested.insuranceBaseTerms ?? requested.terms }, context);
  const state = await capture(db, request, context);
  if (!same(result.sourceHashes, state.sourceHashes)) fail("BONUS_NET_SETTLEMENT_STALE", "상여 목표 계산 뒤 원자료가 바뀌었습니다.");
  const deductions = result.insurance.withTarget ? replaceStaffSettlementInsuranceItems(requested.terms.deductions,
    { expectedDeductions: requested.terms.deductions, items: [{ insurance: "employment", coverageMonth: request.insurance.coverageMonth,
      amountWon: result.insurance.withTarget.insurances.employment.employeeAmountWon }] }) : requested.terms.deductions;
  let prepared = await prepareStaffBonusSettlement(db, { ...requested,
    terms: { ...requested.terms, deductions, withholding: null, bonusSettlement: null, insurance: null, paymentComposition: null, monthlyNetTarget: null },
    calculationInput: result.calculationInput }, context);
  if (prepared.status !== "ready" || !same(prepared.snapshot.terms.bonusSettlement.calculation, staffBonusCalculationReceipt(result.calculation)))
    fail("BONUS_NET_SETTLEMENT_FORWARD_MISMATCH", "실수령 목표의 정방향 계산과 정산 구성이 다릅니다.");
  prepared = await reprepareInsurance(db, requested, prepared, insuranceProof, context, result);
  const receipt = buildStaffBonusNetSettlementReceipt(result, prepared.snapshot.terms);
  const latest = await capture(db, request, context);
  if (!same(latest.sourceHashes, state.sourceHashes)) fail("BONUS_NET_SETTLEMENT_STALE", "정산 준비 중 지급·보험 기준 또는 정리 상태가 바뀌었습니다.");
  const proof = { db, actor: state.actor, receipt: structuredClone(receipt), payments: state.payments, profile: state.profile };
  issued.add(proof); bindStaffBonusSettlementNetTarget(prepared, receipt, proof);
  current(context, state.actor);
  return { status: "ready", prepared, snapshot: prepared.snapshot, terms: prepared.snapshot.terms,
    netTarget: result, missing: [], reviewReasons: [], ...(replacesMonthlyNet ? { calculationTransition: "monthly_net_to_bonus_net" } : {}) };
}
