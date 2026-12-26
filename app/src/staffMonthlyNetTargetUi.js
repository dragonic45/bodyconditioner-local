import { canonicalizeJson } from "./domain/deviceSync.js";

const clone = value => structuredClone(value);
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export const monthlyNetScopeLabels = { regular: "A · 정기 월급 기준 · 성과수당 별도", whole_month: "B · 월 전체 기준 · 성과수당 포함", unknown: "목표 범위 확인 중" };
export const monthlyNetDeductionLabels = { income_tax: "소득세 · 계산한 세액으로 대체", local_income_tax: "지방소득세 · 계산한 세액으로 대체", social_insurance: "사회보험료", other: "기타 공제" };
const profileKey = profile => ({ profileId: profile?.profileId ?? null, profileRevision: profile?.profileRevision ?? null, sourceHash: profile?.sourceHash ?? null });

export function monthlyNetProfileSource(profile, { staffId, storeId, month }) {
  if (!profile || profile.staffId !== staffId || profile.storeId !== storeId || profile.coverageMonth !== month)
    throw new Error("선택한 직원·월의 급여 기준을 다시 확인해주세요.");
  const basis = profile.status === "available" ? profile.payrollBasis : null, agreement = basis?.amountAgreement;
  return { staffId, storeId, month, profile: profileKey(profile), netTargetWon: agreement?.type === "net" ? agreement.amountWon : null,
    netTargetScope: agreement?.type === "net" ? agreement.netTargetScope ?? "unknown" : "unknown", taxFacts: clone(basis?.withholding ?? { incomeType: null }) };
}

// Written inputs stay first. A historical receipt keeps its own target and
// profile proof until the manager explicitly reads the latest full basis.
export function initialStaffMonthlyNetDraft({ previous, terms, profile, staffId, storeId, month }) {
  const contextKey = canonicalizeJson({ staffId, storeId, month }), allowanceKey = canonicalizeJson(terms.allowances), deductionsKey = canonicalizeJson(terms.deductions);
  if (previous?.contextKey === contextKey) return { ...clone(previous), allowanceKey, deductionsKey,
    allowanceScopes: previous.allowanceKey === allowanceKey ? [...previous.allowanceScopes] : terms.allowances.map(() => null),
    deductionKinds: previous.deductionsKey === deductionsKey ? [...previous.deductionKinds] : terms.deductions.map(row => row.kind ?? null) };
  const receipt = terms.monthlyNetTarget, saved = receipt?.request, historical = saved && receipt.sourceSummary;
  if (historical && ["staffId", "storeId", "month"].some(key => historical[key] !== ({ staffId, storeId, month })[key]))
    throw new Error("다른 직원·월의 당시 계산 근거를 가져올 수 없습니다.");
  const source = historical ? clone(receipt.sourceSummary) : monthlyNetProfileSource(profile, { staffId, storeId, month });
  const matchingTax = terms.withholding?.facts.incomeType === source.taxFacts?.incomeType ? terms.withholding.facts : null;
  return { contextKey, source, initialSource: historical ? "settlement" : "profile", expectedProfile: clone(saved?.expectedProfile ?? source.profile),
    taxDate: saved?.taxDate ?? matchingTax?.withheldOn ?? matchingTax?.paidOn ?? null,
    nonTaxableWon: saved?.nonTaxableWon ?? null, excludedNonTaxableWon: saved?.excludedNonTaxableWon ?? null,
    allowanceScopes: saved?.allowanceScopes?.length === terms.allowances.length ? [...saved.allowanceScopes] : terms.allowances.map(() => null),
    deductionKinds: saved?.deductionKinds?.length === terms.deductions.length ? [...saved.deductionKinds] : terms.deductions.map(row => row.kind ?? null),
    allowanceKey, deductionsKey, insuranceDeduction: clone(saved?.insuranceDeduction), otherDeductionWon: saved?.otherDeductionWon,
    paymentSituation: clone(saved?.paymentSituation), scopeInputs: {}, nonTaxableWritten: !!saved, changed: false };
}

export function refreshStaffMonthlyNetBasis(draft, profile, context) {
  const source = monthlyNetProfileSource(profile, context), oldScope = draft.source.netTargetScope, scope = source.netTargetScope;
  const scopeInputs = { ...draft.scopeInputs, [oldScope]: { nonTaxableWon: draft.nonTaxableWon, excludedNonTaxableWon: draft.excludedNonTaxableWon, nonTaxableWritten: draft.nonTaxableWritten } };
  return { ...clone(draft), source, initialSource: "profile", expectedProfile: clone(source.profile), scopeInputs,
    ...(scope !== oldScope ? scopeInputs[scope] ?? { nonTaxableWon: null, excludedNonTaxableWon: null, nonTaxableWritten: false } : {}), changed: true };
}

export function monthlyNetBasisChanged(draft, profile) {
  return !!draft && !!profile && !same(draft.expectedProfile, profileKey(profile));
}

export function staffMonthlyNetRequest(input, draft) {
  return { ...input, expectedProfile: clone(draft.expectedProfile), taxDate: draft.taxDate,
    nonTaxableWon: draft.nonTaxableWon, excludedNonTaxableWon: draft.excludedNonTaxableWon,
    ...(draft.source.netTargetScope === "regular" ? { allowanceScopes: draft.allowanceScopes.map(value => value || null) } : {}),
    deductionKinds: draft.deductionKinds.map(value => value || null),
    ...(draft.insuranceDeduction !== undefined ? { insuranceDeduction: clone(draft.insuranceDeduction) } : {}),
    ...(draft.otherDeductionWon !== undefined ? { otherDeductionWon: draft.otherDeductionWon } : {}),
    ...(draft.paymentSituation !== undefined ? { paymentSituation: clone(draft.paymentSituation) } : {}) };
}

export function reuseMonthlyNetTaxableFact(draft, terms, source) {
  if (draft.nonTaxableWritten || draft.nonTaxableWon !== null || !source || !terms.withholding) return draft;
  const { currentFixedPayWon, incentiveWon, allowances = [] } = source;
  if (![currentFixedPayWon, incentiveWon, ...allowances.map(row => row.amount)].every(Number.isSafeInteger)) return draft;
  const gross = currentFixedPayWon + incentiveWon + allowances.reduce((sum, row) => sum + row.amount, 0);
  const facts = terms.withholding.facts;
  const noExcluded = source.excludedAllowanceWon === 0 && source.excludedIncentiveWon === 0;
  if (terms.withholding.basisGrossWon !== gross || facts.incomeType !== source.taxFacts?.incomeType || !Number.isSafeInteger(facts.taxableAmountWon)
    || facts.taxableAmountWon > gross || draft.source.netTargetScope !== "whole_month" && !noExcluded) return draft;
  return { ...draft, nonTaxableWon: gross - facts.taxableAmountWon, nonTaxableOrigin: "이 정산에 보관된 과세액과 같은 지급 합계에서 재사용" };
}

export function canApplyStaffMonthlyNet(result, request, currentInput, draft) {
  return result?.status === "ready" && !!result.terms && !!result.prepared && !!request && same(request, staffMonthlyNetRequest(currentInput, draft));
}

const missingLabels = { netTargetWon: "직원 기준의 월급 실수령 목표", netTargetScope: "직원 기준의 목표 범위", payrollBasis: "직원 급여 기준",
  taxDate: "계산 기준 날짜", nonTaxableWon: "목표 범위의 비과세 금액", excludedNonTaxableWon: "별도 성과분의 비과세 금액",
  otherDeductionWon: "이번 기타 공제", insuranceDeduction: "보험 예정 공제", incomeType: "직원 기준의 소득 구분", familyCount: "직원 기준의 공제대상 가족 수",
  childCount: "직원 기준의 공제대상 자녀 수", withholdingPercent: "직원 기준의 원천징수 비율", applicableRule: "해당 날짜의 계산 기준" };
export function monthlyNetMissingText(value) {
  if (/remunerationScope/.test(value)) return "고용보험에 사용할 정기 지급 범위가 이번 정산의 월급·수당과 같은지 선택해주세요";
  if (/irregularRelation/.test(value)) return "기존 부정기 보수가 이번 월급에 포함하지 않은 별도 보수인지 확인해주세요";
  if (/priorRegularAllocation/.test(value)) return "성과 별도 목표에서는 앞선 실제 지급의 정기 월급·성과 몫을 확인해야 합니다";
  if (/priorRegularPaymentScope/.test(value)) return "앞선 실제 지급에 다른 소득이나 지급 범위가 섞여 있는지 확인해주세요";
  if (/irregularPriorOffset/.test(value)) return "기존 부정기 보수와 앞선 실제 고용보험 공제의 겹치는 범위를 확인해주세요";
  if (/insuranceDeduction\.paymentFacts\./.test(value)) {
    const labels = { paidOn: "이번 지급일", previousRegularPaidOn: "직전 정기 지급일", irregularRemunerationWon: "부정기 보수", irregularScope: "직전 지급 이후 부정기 보수의 전체 범위" };
    return `기존 보험 계산에서 ${labels[value.split(".").at(-1)] ?? "이번 지급 사실"}를 확인해주세요`;
  }
  if (/existingRowsChanged/.test(value)) return "기존 공제 행과 입력한 합계가 다릅니다. 정산표에서 해당 공제 행을 먼저 수정해주세요";
  if (/paymentSituation/.test(value)) return "앞선 실제 지급을 기존 보험 가져오기에서 확인하고 이번 정산에 포함해주세요";
  if (/allowanceScopes/.test(value)) { const index = value.match(/\d+/)?.[0]; return index == null ? "수당별 정기·성과 구분" : `${Number(index) + 1}번째 수당의 정기·성과 구분`; }
  if (/deductionKinds/.test(value)) { const index = value.match(/\d+/)?.[0]; return index == null ? "기존 공제의 종류" : `${Number(index) + 1}번째 공제의 종류`; }
  if (/insurance.*dynamic|dynamic_payment_remuneration/.test(value)) return "지급 보수에 따라 달라지는 보험 공제 기준 확인";
  if (/insurance/.test(value)) return "해당 월 보험 예정 공제 확인";
  if (/no_exact|negative|below/.test(value)) return "목표와 현재 지급 구성에 맞는 세전 기본급 재검토";
  if (/bonus/.test(value)) return "추가 상여는 기존 상여 계산 창에서 별도 확인";
  return missingLabels[value] ?? missingLabels[value.split(".").at(-1)] ?? "직원 기준과 이번 지급·공제 사실 확인";
}
