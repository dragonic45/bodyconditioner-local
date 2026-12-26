import { STORE_NAMES as S } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertSettlementActor, normalizeSettlementTerms } from "../domain/staffSettlement.js";
import { collectStaffInsuranceProfile } from "../domain/staffInsuranceProfile.js";
import { collectStaffInsurancePaymentSources } from "../domain/staffInsurancePaymentSources.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { replaceStaffSettlementInsuranceItems } from "../domain/staffSettlementInsurance.js";
import { STAFF_INSURANCE_SUGGESTION_SCHEMA, PAYMENT_AMOUNT_KEYS, normalizeInsurancePaymentSituation, deriveStaffInsuranceSuggestion,
  projectInsuranceSuggestionPayments, buildStaffPaymentComposition, staffInsuranceComparison, staffInsuranceComparisonTotals,
  insuranceSuggestionEqual as same, insuranceSuggestionWon, staffInsuranceSuggestionFail as fail } from "../domain/staffInsuranceSuggestion.js";
import { staffInsuranceCalculationFromProfile } from "./staffInsuranceProfileDb.js";
import { prepareStaffSettlement } from "./staffSettlementDb.js";
import { prepareStaffInsuranceSettlement } from "./staffInsuranceSettlementDb.js";
import { validateStaffInsuranceSettlementReceipt } from "../domain/staffInsuranceSettlement.js";

const identity = a => ({ id: a.id, storeId: a.storeId, role: a.role });
async function capture(db, input, context) {
  const actor = identity(assertSettlementActor(context));
  const current = () => { context.assertCurrent?.(); if (!same(actor, identity(assertSettlementActor(context))))
    fail("INSURANCE_SUGGESTION_SESSION_CHANGED", "현재 직원·매장·권한으로 다시 준비해주세요."); };
  current();
  if (!db) fail("SETTLEMENT_STORAGE_WAIT", "매장 PC 저장소가 준비된 뒤 확인해주세요.");
  const tx = db.transaction([S.businessOperations, S.staffMembers], "readonly"), done = transactionDone(tx); done.catch(() => {});
  let profile, payments;
  try {
    const [rows, localStaff] = await Promise.all([S.businessOperations, S.staffMembers].map(n => requestToPromise(tx.objectStore(n).getAll())));
    current(); const staff = context.staffMembers ?? localStaff;
    profile = collectStaffInsuranceProfile(rows, staff, actor, input.staffId, input.coverageMonth);
    payments = collectStaffInsurancePaymentSources(rows, staff, actor,
      { staffId: input.staffId, coverageMonth: input.coverageMonth, paidThrough: input.paymentSituation.paidOn });
    await done; current();
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  const [profileHash, sourceHash] = await Promise.all([documentHash(profile), documentHash(payments)]); current();
  return { actor, profile, payments, sourceHash, profileHash };
}

// Manager-provided payment scope is a concrete fact, not a consent checkbox.
// No row absence supplies that fact, and the result never writes actual pay.
export async function prepareStaffInsuranceSuggestion(db, input, context) {
  const requested = structuredClone(input ?? {});
  requested.paymentSituation = normalizeInsurancePaymentSituation(requested.paymentSituation);
  if (requested.wholeTaxableAmountWon != null) insuranceSuggestionWon(requested.wholeTaxableAmountWon);
  const state = await capture(db, requested, context);
  const calculation = staffInsuranceCalculationFromProfile(state.profile.body, requested.paymentFacts);
  const facts = { schema: STAFF_INSURANCE_SUGGESTION_SCHEMA,
    scope: { storeId: state.actor.storeId, staffId: requested.staffId, month: requested.month,
      coverageMonth: requested.coverageMonth, paymentScope: requested.terms?.bonusSettlement ? "bonus" : "ordinary" },
    paymentSituation: requested.paymentSituation, sourceHash: state.sourceHash,
    records: projectInsuranceSuggestionPayments(state.payments),
    cleanedMonths: state.payments.body.months.filter(v => v.state === "cleaned").map(v => v.settlementMonth),
    overrides: Array.from(requested.overrides ?? [], v => ({ insurance: v.insurance, amountWon: v.amountWon })) };
  const view = deriveStaffInsuranceSuggestion(facts, calculation.result);
  // Keep non-replaced receipt keys, including their original calculation and
  // transaction proof. Only the selected insurance+month gets new evidence.
  const previousReceipt = requested.terms?.insurance ?? null;
  if (previousReceipt) validateStaffInsuranceSettlementReceipt(previousReceipt, requested.terms,
    { storeId: state.actor.storeId, staffId: requested.staffId, month: requested.month });
  const baseline = normalizeSettlementTerms({ ...requested.terms, insurance: null, paymentComposition: null });
  if (baseline.withholding && requested.wholeTaxableAmountWon != null
    && baseline.withholding.facts.taxableAmountWon !== requested.wholeTaxableAmountWon)
    fail("INSURANCE_SUGGESTION_AMOUNT_INVALID", "명시한 전체 과세액과 기존 자동세금 사실이 다릅니다.");
  const adoptedDeductions = view.adopted.length ? replaceStaffSettlementInsuranceItems(baseline.deductions,
    { expectedDeductions: requested.expectedDeductions ?? baseline.deductions, items: view.adopted }) : baseline.deductions;
  const terms = { ...baseline, deductions: adoptedDeductions };
  let base;
  if (terms.bonusSettlement) {
    // The existing importer re-prepares the bonus when the current manual
    // total changes. Do not call ordinary preparation with that old total.
    base = await prepareStaffSettlement(db, { ...requested, terms: baseline }, context);
  } else base = await prepareStaffSettlement(db, { ...requested, terms }, context);
  const comparison = staffInsuranceComparison(base.snapshot, view.sheet, requested.wholeTaxableAmountWon ?? null);
  const missing = [...view.missing];
  if (facts.scope.paymentScope === "ordinary" && facts.paymentSituation.state === "all_prior_records_included") {
    if (PAYMENT_AMOUNT_KEYS.some(k => comparison.whole[k] === null)) missing.push("whole_payment_amounts_unconfirmed");
    else if (!view.missing.length) terms.paymentComposition = buildStaffPaymentComposition(base.snapshot, facts, view, requested.wholeTaxableAmountWon ?? null);
  }
  if (terms.bonusSettlement && facts.paymentSituation.state === "all_prior_records_included"
    && !same(terms.bonusSettlement.composition.paidIncluded.map(v => ({ recordId: v.recordId, amounts: v.amounts })),
      view.sheet.map(v => ({ recordId: v.id, amounts: v.amounts }))))
    fail("INSURANCE_SUGGESTION_BONUS_SCOPE_CHANGED", "상여 구성에 실제 포함한 앞선 지급 원기록 전체와 보험 범위를 맞춰주세요.");
  const body = { status: "pending", items: view.items, records: view.records, paymentSituation: facts.paymentSituation,
    comparison, comparisonInsurance: staffInsuranceComparisonTotals(terms, facts.scope.paymentScope === "bonus" ? [] : view.sheet),
    missing, reasons: [...new Set(view.items.flatMap(v => v.reasons))], prepared: null, terms: requested.terms,
    insurance: null, sourceHash: state.sourceHash, actualPaymentRecorded: false };
  if (missing.length || !view.adopted.length) return body;
  const outcome = await prepareStaffInsuranceSettlement(db, { ...requested, terms,
    expectedDeductions: terms.deductions, items: view.adopted, suggestion: facts, previousInsurance: previousReceipt,
    paymentScope: terms.bonusSettlement ? "bonus_current_payment" : terms.paymentComposition ? "whole_settlement_with_recorded_prior" : "whole_settlement_current_payment" }, context);
  if (!outcome.prepared) return { ...body, missing: [...missing, ...(outcome.missing ?? [])], reasons: [...body.reasons, ...(outcome.reviewReasons ?? [])] };
  const finalComparison = staffInsuranceComparison(outcome.prepared.snapshot, view.sheet, requested.wholeTaxableAmountWon ?? null);
  const currentInsurance = staffInsuranceComparisonTotals(outcome.terms).wholeWon;
  const previousInsurance = view.sheet.every(v => v.breakdownState === "complete")
    ? view.sheet.flatMap(v => v.insuranceItems).reduce((n, v) => n + v.amountWon, 0) : null;
  return { ...body, status: "ready", prepared: outcome.prepared, terms: outcome.terms, insurance: outcome.insurance,
    comparison: finalComparison,
    comparisonInsurance: terms.bonusSettlement
      ? { wholeWon: currentInsurance === null || previousInsurance === null ? null : insuranceSuggestionWon(currentInsurance + previousInsurance),
        previousWon: previousInsurance, currentWon: currentInsurance }
      : staffInsuranceComparisonTotals(outcome.terms, view.sheet) };
}
