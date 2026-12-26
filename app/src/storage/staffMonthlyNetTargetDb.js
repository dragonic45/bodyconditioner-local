import { STORE_NAMES as S } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertSettlementActor, buildSettlementBasis, normalizeSettlementRules, prepareSettlementSnapshot } from "../domain/staffSettlement.js";
import { prepareStaffSettlement } from "./staffSettlementDb.js";
import { collectStaffInsuranceProfile } from "../domain/staffInsuranceProfile.js";
import { collectStaffInsurancePaymentSources } from "../domain/staffInsurancePaymentSources.js";
import { staffInsuranceCalculationFromProfile } from "./staffInsuranceProfileDb.js";
import { buildStaffInsuranceSettlementReceipt, validateStaffInsuranceSettlementReceipt } from "../domain/staffInsuranceSettlement.js";
import { replaceStaffSettlementInsuranceItems } from "../domain/staffSettlementInsurance.js";
import { STAFF_INSURANCE_CODES } from "../domain/staffInsuranceDeductions.js";
import { normalizeInsurancePaymentSituation, projectInsuranceSuggestionPayments,
  deriveStaffInsuranceSuggestion, buildStaffPaymentComposition, validateStaffPaymentComposition, STAFF_INSURANCE_SUGGESTION_SCHEMA } from "../domain/staffInsuranceSuggestion.js";
import { settlementCleanupKey } from "../domain/employeeRetention.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { normalizeStaffMonthlyNetSettlementRequest, staffMonthlyNetTaxFacts, staffMonthlyNetEarnings, deriveStaffMonthlyNetSettlement,
  buildStaffMonthlyNetSettlementReceipt, validateStaffMonthlyNetSettlementReceipt, monthlyNetSame as same, monthlyNetFail as fail } from "../domain/staffMonthlyNetSettlement.js";

const stores = [S.businessOperations, S.salesLedgerEntries, S.visits, S.careRecords, S.staffMembers];
const issued = new WeakMap(), resultProofs = new WeakMap();
const identity = actor => ({ id: actor.id, storeId: actor.storeId, role: actor.role });
const clone = v => structuredClone(v);
const key = (...parts) => parts.map(encodeURIComponent).join(":");
const has = (v, k) => Object.hasOwn(v, k);
function current(context, actor) {
  context.assertCurrent?.();
  if (!same(identity(assertSettlementActor(context)), actor)) fail("MONTHLY_NET_SESSION_CHANGED", "현재 직원·매장·권한이 바뀌었습니다. 다시 확인해주세요.");
}
function versions(sources, actor, input) {
  if (sources.rows.some(v => v.id === settlementCleanupKey(actor.storeId, input.staffId, input.month) && v.kind === "employee-settlement-cleaned"))
    fail("SETTLEMENT_CLEANED", "정리한 직원·월의 자료를 이전 창에서 다시 만들지 않습니다.");
  const latest = sources.rows.filter(v => v.kind === "staff-settlement" && v.staffId === input.staffId && v.month === input.month).sort((a, b) => a.revision - b.revision).at(-1);
  const draft = sources.rows.find(v => v.id === key("staff-settlement-draft", actor.storeId, input.month, input.staffId));
  if (input.expectedRevision !== (latest?.revision ?? 0) || input.expectedDraftRevision !== (draft?.revision ?? 0))
    fail("SETTLEMENT_STALE", "정산표·초안 버전이 바뀌었습니다. 기존 입력을 유지하고 현재 내용을 확인해주세요.");
}
async function capture(db, input, context, checkVersions = true) {
  const actor = identity(assertSettlementActor(context)); current(context, actor);
  if (!db) fail("SETTLEMENT_STORAGE_WAIT", "매장 PC 저장소가 준비된 뒤 계산해주세요.");
  const tx = db.transaction(stores, "readonly"), done = transactionDone(tx); done.catch(() => {});
  let sources, profile, payments = null;
  try {
    const [allRows, sales, visits, careRecords, localStaff] = await Promise.all(stores.map(name => requestToPromise(tx.objectStore(name).getAll())));
    current(context, actor);
    const rows = allRows.filter(v => v.storeId === actor.storeId), staff = (context.staffMembers ?? localStaff).filter(v => v.storeId === actor.storeId);
    sources = { rows, sales, visits, careRecords, staff, storeRules: rows.find(v => v.id === key("staff-settlement-rule", actor.storeId) && v.kind === "staff-settlement-rule") ?? null };
    if (checkVersions) versions(sources, actor, input);
    profile = collectStaffInsuranceProfile(rows, staff, actor, input.staffId, input.month);
    if (input.taxDate) payments = collectStaffInsurancePaymentSources(rows, staff, actor,
      { staffId: input.staffId, coverageMonth: input.month, paidThrough: input.taxDate });
    await done; current(context, actor);
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  // Hashing stays outside IDB transaction lifetime; the writer compares the
  // captured raw evidence synchronously in its own readwrite transaction.
  const profileHash = await documentHash(profile); current(context, actor);
  return { actor, sources, profile, profileHash, payments };
}
function earningsEvidence(sources, actor, staffId, month, terms) {
  const rules = normalizeSettlementRules(terms.useStoreRules ? sources.storeRules?.rules : terms.rules);
  return { basis: buildSettlementBasis({ ...sources, storeId: actor.storeId, staffId, month }), rules,
    ruleOrigin: terms.useStoreRules ? { id: sources.storeRules.id, revision: sources.storeRules.revision } : null };
}
function profileReference(state) {
  return { profileId: state.profile.body.profileId, profileRevision: state.profile.body.profileRevision, sourceHash: state.profileHash };
}
function assertProfileMeaning(profile, receipt) {
  const basis = profile.body.payrollBasis, s = receipt.sourceSummary;
  if (basis?.amountAgreement.type !== "net" || basis.amountAgreement.amountWon !== s.netTargetWon
    || basis.amountAgreement.netTargetScope !== s.netTargetScope
    || !same(staffMonthlyNetTaxFacts(basis, receipt.request.taxDate), s.taxFacts))
    fail("MONTHLY_NET_PROFILE_STALE", "저장한 목표·범위·세금 기준과 현재 직원 기준이 다릅니다.");
}
function relevantTerms(terms) { const result = clone(terms); delete result.correctionReason; return result; }
export function bindStaffMonthlyNetSettlementProof(receipt, proof) { if (receipt && proof) issued.set(receipt, proof); }
export async function staffMonthlyNetSettlementProof(db, target, context) {
  const receipt = target.terms?.monthlyNetTarget;
  if (!receipt) return null;
  const actor = identity(assertSettlementActor(context)); current(context, actor);
  validateStaffMonthlyNetSettlementReceipt(receipt, target.terms, null, { storeId: actor.storeId, staffId: target.staffId, month: target.month });
  const known = issued.get(receipt);
  if (known) {
    if (known.db !== db || !same(known.actor, actor) || !same(known.receipt, receipt) || !same(known.terms, relevantTerms(target.terms)))
      fail("MONTHLY_NET_PREPARED_CHANGED", "월급 계산 뒤 기준·구성 또는 금액이 바뀌었습니다. 다시 계산해주세요.");
    return known;
  }
  const state = await capture(db, { ...target, taxDate: receipt.request.taxDate }, context, false);
  if (!same(profileReference(state), receipt.sourceSummary.profile)) fail("MONTHLY_NET_PROFILE_STALE", "복원한 계산의 직원 기준이 바뀌었습니다. 목표와 범위를 다시 대조해주세요.");
  assertProfileMeaning(state.profile, receipt);
  assertDynamicInsuranceCurrent(state, receipt, target.terms);
  const earnings = earningsEvidence(state.sources, actor, target.staffId, target.month, target.terms);
  if (await documentHash(earnings) !== receipt.earningsSourceHash) fail("MONTHLY_NET_SOURCE_STALE", "계산 뒤 월 성과 원문 또는 기준이 바뀌었습니다.");
  if (await documentHash(state.payments) !== receipt.paymentSourceHash) fail("MONTHLY_NET_SOURCE_STALE", "계산 뒤 실제 지급·정정·정리 원문이 바뀌었습니다.");
  current(context, actor);
  const proof = { db, actor, receipt: clone(receipt), terms: relevantTerms(target.terms), profile: state.profile, earnings, payments: state.payments };
  bindStaffMonthlyNetSettlementProof(receipt, proof); return proof;
}

export function assertStaffMonthlyNetSettlementSources(sources, actor, terms, proof) {
  const receipt = terms.monthlyNetTarget;
  if (!receipt) return;
  if (!proof || !same(proof.actor, identity(actor)) || !same(proof.receipt, receipt) || !same(proof.terms, relevantTerms(terms)))
    fail("MONTHLY_NET_PREPARED_CHANGED", "현재 월급 계산의 발급 근거와 구성을 확인해주세요.");
  const profile = collectStaffInsuranceProfile(sources.rows, sources.staff, actor, receipt.staffId, receipt.month);
  assertProfileMeaning(profile, receipt);
  const earnings = earningsEvidence(sources, actor, receipt.staffId, receipt.month, terms);
  const payments = collectStaffInsurancePaymentSources(sources.rows, sources.staff, actor,
    { staffId: receipt.staffId, coverageMonth: receipt.month, paidThrough: receipt.request.taxDate });
  assertDynamicInsuranceCurrent({ actor: identity(actor), sources, profile, payments }, receipt, terms);
  if (!same(profile, proof.profile) || !same(earnings, proof.earnings) || !same(payments, proof.payments))
    fail("MONTHLY_NET_SOURCE_STALE", "같은 저장 거래에서 직원 기준·성과·실제 지급 또는 정리 상태의 변경을 확인했습니다. 다시 계산해주세요.");
}

function classifiedDeductions(request, terms, missing) {
  if (request.deductionKinds && request.deductionKinds.length !== terms.deductions.length)
    fail("MONTHLY_NET_SETTLEMENT_INVALID", "공제 목록이 바뀌었습니다. 현재 항목을 다시 구분해주세요.");
  return terms.deductions.map((row, i) => {
    const kind = request.deductionKinds ? request.deductionKinds[i] : row.kind ?? null;
    if (!kind) missing.push(`deductionKinds.${i}`);
    return kind ? { ...row, kind } : row;
  });
}
function insurancePlan(request, terms, calculated, month, missing) {
  const existing = terms.deductions.filter(v => v.kind === "social_insurance");
  const existingWon = existing.reduce((n, v) => n + v.amount, 0);
  const explicit = request.insuranceDeduction;
  if (explicit && (explicit.mode !== "confirmed_planned_amount" || explicit.amountWon === null)) {
    missing.push(explicit.mode === "dynamic_payment_remuneration" ? "insuranceDeduction.dynamic_payment_remuneration" : "insuranceDeduction.amountWon");
    return { state: "pending", amountWon: null, items: [], missing: [missing.at(-1)], knownSubtotalWon: explicit.knownAmountWon ?? null, origin: "manual_input" };
  }
  if (existing.length) {
    if (explicit && explicit.amountWon !== existingWon) missing.push("insuranceDeduction.existingRowsChanged");
    return { state: explicit && explicit.amountWon !== existingWon ? "pending" : "ready", amountWon: existingWon,
      items: existing.flatMap(v => clone(v.insuranceItems ?? [])), missing: explicit && explicit.amountWon !== existingWon ? [missing.at(-1)] : [], origin: "existing_lines" };
  }
  if (explicit) {
    terms.deductions.push({ label: "사회보험 (명시 예정액)", amount: explicit.amountWon, kind: "social_insurance" });
    return { state: "ready", amountWon: explicit.amountWon, items: [], missing: [], origin: "manual_input" };
  }
  const items = [], absent = [];
  for (const insurance of STAFF_INSURANCE_CODES) {
    const result = calculated.result.insurances[insurance];
    if (!["ready", "not_applicable"].includes(result.status)) absent.push(`insurance.${insurance}`);
    else if (insurance === "employment" && calculated.result.facts.employment.basis.type === "payment_remuneration"
      && result.method !== "declared_not_applicable") absent.push("insurance.employment.dynamic_payment_remuneration");
    else items.push({ insurance, coverageMonth: month, amountWon: result.employeeAmountWon });
  }
  if (absent.length) { missing.push(...absent); return { state: "pending", amountWon: null, items, missing: absent, origin: "profile_calculation" }; }
  terms.deductions = replaceStaffSettlementInsuranceItems(terms.deductions, { expectedDeductions: terms.deductions, items });
  return { state: "ready", amountWon: items.reduce((n, v) => n + v.amountWon, 0), items, missing: [], origin: "profile_calculation" };
}

const sumWon = values => {
  const total = values.reduce((n, v) => n + BigInt(v), 0n);
  if (total < 0n || total > 1_000_000_000_000n) fail("MONTHLY_NET_SETTLEMENT_INVALID", "보험·실제 지급 구성의 합계가 계산 범위를 벗어났습니다.");
  return Number(total);
};
function dynamicInsurancePlan(state, request, terms, scope, excludedGrossWon) {
  const missing = [], declared = request.insuranceDeduction;
  const entry = request.terms?.insurance?.entries.find(v => v.coverageMonth === request.month
    && v.result.facts.employment.basis.type === "payment_remuneration");
  const originalBasis = entry?.result.facts.employment.basis ?? state.profile.body.facts.employment.basis;
  const paymentFacts = originalBasis.type === "payment_remuneration" ? Object.fromEntries(
    ["regularRemunerationWon", "irregularRemunerationWon", "irregularScope", "paidOn", "previousRegularPaidOn"].map(k => [k, originalBasis[k] ?? null])) : null;
  const rawSituation = request.paymentSituation ?? request.terms?.insurance?.paymentSituation ?? entry?.suggestion?.paymentSituation ?? null;
  const paymentSituation = rawSituation ? normalizeInsurancePaymentSituation(rawSituation) : null;
  const candidate = { state: "pending", amountWon: null, items: [], missing, origin: "same_taxable_payment_calculation", paymentFacts, paymentSituation,
    knownSubtotalWon: declared.knownAmountWon ?? null };
  if (declared.remunerationScope !== "same_taxable_regular_payment") {
    missing.push("insuranceDeduction.remunerationScope", "insuranceDeduction.dynamic_payment_remuneration"); return candidate;
  }
  if (!paymentFacts) { missing.push("insuranceDeduction.paymentFacts.type"); return candidate; }
  for (const k of ["irregularRemunerationWon", "paidOn"]) if (paymentFacts[k] === null) missing.push(`insuranceDeduction.paymentFacts.${k}`);
  if (paymentFacts.irregularRemunerationWon > 0 && paymentFacts.previousRegularPaidOn === null) missing.push("insuranceDeduction.paymentFacts.previousRegularPaidOn");
  if (paymentFacts.irregularScope !== "complete_since_previous_regular_payment") missing.push("insuranceDeduction.paymentFacts.irregularScope");
  if (paymentFacts.irregularRemunerationWon > 0 && declared.irregularRelation !== "outside_current_payroll") missing.push("insuranceDeduction.irregularRelation");
  if (paymentFacts.paidOn !== request.taxDate) missing.push("insuranceDeduction.paymentFacts.paidOn");
  if (!paymentSituation || paymentSituation.paidOn !== request.taxDate) missing.push("paymentSituation.priorEvidence");
  if (state.profile.body.payrollBasis?.withholding.incomeType !== "resident_monthly_salary") missing.push("insuranceDeduction.same_monthly_salary_income_required");
  // The zero regular probe checks enrollment/date/rule readiness only. The
  // solved taxable amount is supplied below; no unknown pay is made actual 0.
  const calculated = staffInsuranceCalculationFromProfile(state.profile.body, { ...paymentFacts, regularRemunerationWon: 0 });
  if (calculated.result.insurances.employment.status !== "ready") missing.push("insuranceDeduction.paymentFacts.currentRule");
  if (missing.length || !state.payments) return candidate;
  const records = projectInsuranceSuggestionPayments(state.payments);
  const suggestion = { schema: STAFF_INSURANCE_SUGGESTION_SCHEMA,
    scope: { storeId: state.actor.storeId, staffId: request.staffId, month: request.month, coverageMonth: request.month, paymentScope: "ordinary" },
    paymentSituation, sourceHash: "0".repeat(64), records,
    cleanedMonths: state.payments.body.months.filter(v => v.state === "cleaned").map(v => v.settlementMonth), overrides: [] };
  const view = deriveStaffInsuranceSuggestion(suggestion, calculated.result);
  missing.push(...view.missing.map(k => `paymentSituation.${k}`));
  if (view.sheet.some(v => v.reference.incomeType !== "resident_monthly_salary")
    || view.included.some(v => v.settlementMonth !== request.month && v.insuranceItems.some(i => i.insurance === "employment" && i.coverageMonth === request.month && i.amountWon > 0)))
    missing.push("insuranceDeduction.priorRegularPaymentScope");
  if (scope === "regular" && excludedGrossWon > 0 && view.sheet.length) missing.push("insuranceDeduction.priorRegularAllocation");
  if (view.included.length && paymentFacts.irregularRemunerationWon > 0) missing.push("insuranceDeduction.irregularPriorOffset");
  const existing = terms.deductions.filter(v => v.kind === "social_insurance");
  if (existing.some(v => !v.insuranceItems)) missing.push("insuranceDeduction.existingRowsClassification");
  const parts = existing.length ? existing.flatMap(v => clone(v.insuranceItems ?? []))
    .filter(v => v.insurance !== "employment" || v.coverageMonth !== request.month)
    : view.adopted.filter(v => v.insurance !== "employment");
  const byKey = new Map();
  for (const item of parts) {
    const k = `${item.insurance}:${item.coverageMonth}`, old = byKey.get(k);
    byKey.set(k, { ...item, amountWon: sumWon([old?.amountWon ?? 0, item.amountWon]) });
  }
  const items = [...byKey.values()];
  if (!existing.length) for (const insurance of STAFF_INSURANCE_CODES.filter(v => v !== "employment"))
    if (!items.some(v => v.insurance === insurance)) missing.push(`insurance.${insurance}`);
  if (missing.length) return { ...candidate, items, missing: [...new Set(missing)] };
  const priorRegularTaxableWon = sumWon(view.sheet.map(v => v.amounts.taxableAmountWon));
  const priorEmploymentWon = sumWon(view.sheet.flatMap(v => v.insuranceItems)
    .filter(v => v.insurance === "employment" && v.coverageMonth === request.month).map(v => v.amountWon));
  const knownAmountWon = sumWon([...items.map(v => v.amountWon), priorEmploymentWon]);
  return { ...candidate, state: "ready", items, knownSubtotalWon: knownAmountWon,
    dynamicInput: { mode: "dynamic_payment_remuneration", knownAmountWon, remunerationScope: declared.remunerationScope,
      ...(has(declared, "irregularRelation") ? { irregularRelation: declared.irregularRelation } : {}),
      paymentRemuneration: { coverageMonth: request.month, paidOn: paymentFacts.paidOn, previousRegularPaidOn: paymentFacts.previousRegularPaidOn,
        irregularScope: paymentFacts.irregularScope, irregularRemunerationWon: paymentFacts.irregularRemunerationWon, priorRegularTaxableWon, priorEmploymentWon } },
    priorRecords: view.sheet.map(v => ({ id: v.id, paymentId: v.paymentId, revision: v.revision, reference: clone(v.reference),
      taxableAmountWon: v.amounts.taxableAmountWon })), suggestion, view };
}

function assertDynamicInsuranceCurrent(state, receipt, terms) {
  if (!receipt.sourceSummary.insurance.dynamicInput) return;
  const s = receipt.sourceSummary, request = { ...receipt.request, staffId: receipt.staffId, month: receipt.month, terms };
  const fresh = dynamicInsurancePlan(state, request, clone(terms), s.netTargetScope, s.excludedAllowanceWon + s.excludedIncentiveWon);
  if (fresh.state !== "ready" || !same(fresh.dynamicInput, s.insurance.dynamicInput) || !same(fresh.priorRecords, s.insurance.priorRecords))
    fail("MONTHLY_NET_SOURCE_STALE", "같은 정기 지급·실제 과세 보수·보험 기공제 연결이 바뀌었습니다. 다시 준비해주세요.");
}

async function refreshedDynamicInsurance(state, request, terms, plan, original, snapshot) {
  const target = { storeId: state.actor.storeId, staffId: request.staffId, month: request.month };
  const facts = { ...clone(plan.suggestion), sourceHash: await documentHash(state.payments) };
  const paymentComposition = plan.paymentSituation.state === "all_prior_records_included"
    ? buildStaffPaymentComposition(snapshot, facts, plan.view, snapshot.withholding.facts.taxableAmountWon) : null;
  const prior = original ? { ...clone(original), entries: original.entries.flatMap(e => {
    const items = e.items.filter(i => i.insurance !== "employment" || i.coverageMonth !== request.month);
    return items.length ? [{ ...clone(e), items }] : [];
  }) } : null;
  // Preserved insurance/month entries retain their own sources. The new EI
  // item is the whole sheet's prior actual amount + THIS payment estimate.
  const other = prior?.entries.length || plan.items.some(v => v.coverageMonth === request.month) ? await refreshedInsurance(state, request, { ...terms, ...(paymentComposition ? { paymentComposition } : {}) },
    !prior?.entries.length ? { items: plan.items.filter(v => v.coverageMonth === request.month) } : null,
    prior?.entries.length ? prior : null, snapshot) : { receipt: null, missing: [] };
  const calculation = { coverageMonth: request.month, profileId: state.profile.body.profileId, profileRevision: state.profile.body.profileRevision,
    revision: state.profile.body.revision, sourceHash: state.profileHash,
    ...staffInsuranceCalculationFromProfile(state.profile.body, plan.wholeEmployment.paymentFacts), suggestion: facts };
  if (calculation.result.insurances.employment.employeeAmountWon !== plan.wholeEmployment.amountWon)
    fail("MONTHLY_NET_SETTLEMENT_INVALID", "정방향 고용보험과 역산의 이번 예정액이 다릅니다.");
  const item = { insurance: "employment", coverageMonth: request.month,
    amountWon: sumWon([plan.wholeEmployment.amountWon, plan.wholeEmployment.priorEmploymentWon]) };
  const receipt = buildStaffInsuranceSettlementReceipt(target, { ...terms, ...(paymentComposition ? { paymentComposition } : {}) }, calculation, [item], other.receipt);
  return { receipt, paymentComposition, missing: other.missing };
}

async function refreshedInsurance(state, request, terms, auto, original, snapshot) {
  const target = { storeId: state.actor.storeId, staffId: request.staffId, month: request.month };
  let receipt = null, paymentComposition = terms.paymentComposition ?? null;
  const plans = original?.entries?.length ? original.entries.map(entry => ({ ...clone(entry), existing: true }))
    : auto ? [{ coverageMonth: request.month, items: auto.items, paymentFacts: null }] : [];
  const missing = [];
  for (const plan of plans) {
    const data = collectStaffInsuranceProfile(state.sources.rows, state.sources.staff, state.actor, request.staffId, plan.coverageMonth);
    const calculation = { coverageMonth: plan.coverageMonth, profileId: data.body.profileId, profileRevision: data.body.profileRevision,
      revision: data.body.revision, sourceHash: await documentHash(data), ...staffInsuranceCalculationFromProfile(data.body, plan.paymentFacts) };
    for (const item of plan.items) if (!["ready", "not_applicable"].includes(calculation.result.insurances[item.insurance].status))
      missing.push(`insurance.${item.insurance}.${plan.coverageMonth}`);
    if (plan.suggestion) {
      const situation = request.paymentSituation ?? plan.suggestion.paymentSituation;
      const payments = collectStaffInsurancePaymentSources(state.sources.rows, state.sources.staff, state.actor,
        { staffId: request.staffId, coverageMonth: plan.coverageMonth, paidThrough: situation.paidOn });
      const facts = { ...clone(plan.suggestion), paymentSituation: normalizeInsurancePaymentSituation(situation),
        sourceHash: await documentHash(payments), records: projectInsuranceSuggestionPayments(payments),
        cleanedMonths: payments.body.months.filter(v => v.state === "cleaned").map(v => v.settlementMonth) };
      const view = deriveStaffInsuranceSuggestion(facts, calculation.result);
      missing.push(...view.missing.map(v => `paymentSituation.${v}`));
      if (!same(view.adopted.filter(v => plan.items.some(i => i.insurance === v.insurance && i.coverageMonth === v.coverageMonth)), plan.items))
        missing.push(`insurance.selection.${plan.coverageMonth}`);
      calculation.suggestion = facts;
      if (!view.missing.length && facts.paymentSituation.state === "all_prior_records_included")
        paymentComposition = buildStaffPaymentComposition(snapshot, facts, view, snapshot.withholding.facts.taxableAmountWon);
    }
    if (!missing.length) receipt = buildStaffInsuranceSettlementReceipt(target, { ...terms, ...(paymentComposition ? { paymentComposition } : {}) }, calculation, plan.items, receipt);
  }
  if (request.terms.paymentComposition && !paymentComposition) missing.push("paymentSituation.priorEvidence");
  return { receipt, paymentComposition, missing };
}

export async function prepareStaffMonthlyNetTarget(db, rawInput, context) {
  const request = normalizeStaffMonthlyNetSettlementRequest(rawInput), state = await capture(db, request, context);
  const profile = state.profile.body, basis = profile.payrollBasis, missing = [], reviewReasons = [];
  const reference = profileReference(state);
  if (!request.expectedProfile) missing.push("expectedProfile");
  else if (!same(reference, request.expectedProfile)) fail("MONTHLY_NET_PROFILE_STALE", "표시한 목표·범위와 현재 직원 기준이 다릅니다. 기존 입력을 유지하고 다시 대조해주세요.");
  if (basis?.amountAgreement.type !== "net") missing.push("payrollBasis.amountAgreement.type");
  const scope = basis?.amountAgreement.netTargetScope ?? null;
  if (!["regular", "whole_month"].includes(scope)) missing.push("payrollBasis.amountAgreement.netTargetScope");
  if (request.terms?.bonusSettlement) missing.push("terms.bonusSettlement.separateBonusPreparation");
  const originalTarget = { storeId: state.actor.storeId, staffId: request.staffId, month: request.month };
  if (request.terms?.insurance) validateStaffInsuranceSettlementReceipt(request.terms.insurance, request.terms, originalTarget);
  if (request.terms?.paymentComposition) validateStaffPaymentComposition(request.terms.paymentComposition, request.terms, null, originalTarget);
  const evidence = earningsEvidence(state.sources, state.actor, request.staffId, request.month, request.terms);
  const earnings = staffMonthlyNetEarnings(request.terms, evidence.rules, evidence.basis, scope, request.allowanceScopes);
  missing.push(...earnings.missing);
  const terms = earnings.terms;
  terms.deductions = classifiedDeductions(request, terms, missing);
  const profileCalculation = staffInsuranceCalculationFromProfile(profile);
  const dynamic = request.insuranceDeduction?.mode === "dynamic_payment_remuneration";
  const insurance = dynamic ? dynamicInsurancePlan(state, request, terms, scope,
    earnings.summary.excludedAllowanceWon + earnings.summary.excludedIncentiveWon) : insurancePlan(request, terms, profileCalculation, request.month, missing);
  if (dynamic) {
    missing.push(...insurance.missing);
    if (insurance.state === "ready" && insurance.items.length) terms.deductions = replaceStaffSettlementInsuranceItems(terms.deductions,
      { expectedDeductions: terms.deductions, items: insurance.items });
    if (insurance.paymentSituation) request.paymentSituation = clone(insurance.paymentSituation);
  }
  const otherRows = terms.deductions.filter(v => v.kind === "other");
  let otherDeductionWon = has(request, "otherDeductionWon") ? request.otherDeductionWon
    : otherRows.length ? otherRows.reduce((n, v) => n + v.amount, 0) : null;
  if (otherDeductionWon === null) missing.push("otherDeductionWon");
  else if (otherRows.length && otherDeductionWon !== otherRows.reduce((n, v) => n + v.amount, 0)) missing.push("otherDeductionWon.existingRowsChanged");
  else if (!otherRows.length && otherDeductionWon > 0) terms.deductions.push({ label: "기타 공제 (명시 예정액)", amount: otherDeductionWon, kind: "other" });
  const sourceSummary = { storeId: state.actor.storeId, staffId: request.staffId, month: request.month, profile: reference,
    netTargetWon: basis?.amountAgreement.type === "net" ? basis.amountAgreement.amountWon : null, netTargetScope: scope,
    taxFacts: staffMonthlyNetTaxFacts(basis, request.taxDate), ...earnings.summary, insurance, otherDeductionWon };
  if (request.taxDate === null) missing.push("taxDate");
  if (request.nonTaxableWon === null) missing.push("nonTaxableWon");
  if (sourceSummary.netTargetWon === null) missing.push("netTargetWon");
  for (const [field, value] of Object.entries(sourceSummary.taxFacts)) if (value === null) missing.push(`taxFacts.${field}`);
  if (scope === "regular" && sourceSummary.excludedAllowanceWon !== null && sourceSummary.excludedIncentiveWon !== null
    && sourceSummary.excludedAllowanceWon + sourceSummary.excludedIncentiveWon > 0 && request.excludedNonTaxableWon === null)
    missing.push("excludedNonTaxableWon");
  const body = { schema: "BC-STAFF-MONTHLY-NET-PREPARATION-1", status: "pending", sourceSummary, missing,
    reviewReasons, calculation: null, comparison: null, terms: null, prepared: null };
  if (missing.length) { current(context, state.actor); return body; }
  const derived = deriveStaffMonthlyNetSettlement(request, sourceSummary, terms);
  if (derived.status !== "ready") return { ...body, ...derived, terms: null, prepared: null };
  if (dynamic) {
    Object.assign(insurance, derived.insurance);
    const { suggestion, view, ...minimalInsurance } = insurance;
    sourceSummary.insurance = minimalInsurance;
  }
  const candidate = prepareSettlementSnapshot({ ...request, terms: derived.terms }, state.sources, state.actor);
  const adopted = dynamic ? await refreshedDynamicInsurance(state, request, derived.terms, insurance, request.terms.insurance ?? null, candidate)
    : await refreshedInsurance(state, request, derived.terms,
      insurance.origin === "profile_calculation" ? insurance : null, request.terms.insurance ?? null, candidate);
  const active = state.payments ? projectInsuranceSuggestionPayments(state.payments).filter(v => v.status === "recorded" && v.paidOn <= request.taxDate
    && (v.settlementMonth === request.month || v.paidOn.slice(0, 7) === request.month || v.insuranceItems.some(i => i.coverageMonth === request.month))) : [];
  if (active.length && !adopted.paymentComposition) adopted.missing.push("paymentSituation.priorEvidence");
  if (adopted.missing.length) return { ...body, calculation: derived.calculation, comparison: derived.comparison, missing: [...new Set(adopted.missing)] };
  const nextTerms = { ...derived.terms, ...(adopted.receipt ? { insurance: adopted.receipt } : {}),
    ...(adopted.paymentComposition ? { paymentComposition: adopted.paymentComposition } : {}) };
  const prepared = await prepareStaffSettlement(db, { ...request, terms: nextTerms }, context);
  const target = { storeId: state.actor.storeId, staffId: request.staffId, month: request.month };
  const earningsSourceHash = await documentHash(evidence), paymentSourceHash = await documentHash(state.payments);
  const receipt = buildStaffMonthlyNetSettlementReceipt(target, request, sourceSummary, derived.calculation, prepared.snapshot,
    { earningsSourceHash, paymentSourceHash });
  prepared.snapshot.terms.monthlyNetTarget = receipt;
  const proof = { db, actor: state.actor, receipt: clone(receipt), terms: relevantTerms(prepared.snapshot.terms), profile: state.profile,
    earnings: evidence, payments: state.payments };
  bindStaffMonthlyNetSettlementProof(receipt, proof);
  const result = { ...body, status: "ready", missing: [], calculation: derived.calculation,
    comparison: { ...derived.comparison, payment: adopted.paymentComposition ? {
      whole: clone(adopted.paymentComposition.whole), previous: clone(adopted.paymentComposition.previous), current: clone(adopted.paymentComposition.current) } : null },
    terms: prepared.snapshot.terms, prepared };
  resultProofs.set(result, { db, actor: state.actor, request: clone(request), body: clone(result), proof });
  await assertStaffMonthlyNetTargetCurrent(db, result, context);
  return result;
}

export async function assertStaffMonthlyNetTargetCurrent(db, result, context) {
  const known = result && resultProofs.get(result), actor = identity(assertSettlementActor(context)); current(context, actor);
  if (!known || known.db !== db || !same(known.actor, actor) || !same(known.body, result))
    fail("MONTHLY_NET_PREPARED_CHANGED", "현재 창에서 준비한 월급 결과를 다시 확인해주세요.");
  const state = await capture(db, known.request, context);
  assertStaffMonthlyNetSettlementSources(state.sources, actor, result.terms, known.proof);
  const fresh = prepareSettlementSnapshot({ ...known.request, terms: result.terms }, state.sources, actor);
  if (!same(fresh, result.prepared.snapshot)) fail("MONTHLY_NET_SOURCE_STALE", "원문·기준·구성이 바뀌었습니다. 입력을 유지하고 다시 계산해주세요.");
  current(context, actor); return result;
}
