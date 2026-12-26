import { canonicalizeJson } from "./domain/deviceSync.js";
import { deriveStaffBonusPeriods } from "./domain/staffBonusPeriods.js";
import { STAFF_INSURANCE_CODES, STAFF_INSURANCE_DEDUCTION_LABELS } from "./domain/staffInsuranceDeductions.js";

export { STAFF_INSURANCE_DEDUCTION_LABELS as bonusInsuranceLabels };
const clone = value => structuredClone(value);
const key = value => canonicalizeJson(value);
const uid = () => crypto.randomUUID();
const known = value => Number.isSafeInteger(value) && value >= 0;
const fail = message => { throw new Error(message); };
export const bonusPartLabels = { regular_current: "이번에 지급할 일반급여", non_taxable_current: "이번 비과세 금액", paid_included: "이미 지급한 몫", bonus_current: "함께 계산할 다른 상여" };
export const bonusAmountKeys = ["grossWon", "taxableAmountWon", "paidAmountWon", "nationalTaxWon", "localIncomeTaxWon"];

export function bonusSettlementComponents(snapshot) {
  const c = snapshot.calculation;
  return [{ componentId: "fixedPay", label: "고정급·고정보수", amount: c.fixedPay },
    { componentId: "salesIncentive", label: "판매 인센티브", amount: c.salesIncentive },
    { componentId: "careIncentive", label: "관리 인센티브", amount: c.careIncentive },
    ...snapshot.terms.allowances.map((row, index) => ({ componentId: `allowance:${index}`, label: row.label, amount: row.amount }))];
}

const emptyBonus = (paymentId, paidOn = null) => ({ paymentId, paidOn, taxableWon: null, incomeType: null,
  specifiedPeriod: { state: "unknown" }, processing: { state: "unprocessed" } });
export function newBonusPart(amount = null) {
  return { id: uid(), kind: "", grossWon: amount, taxableWon: null, recordId: "", paymentId: "", periodId: "" };
}
export function newBonusWagePeriod(from = null, through = null) { return { id: uid(), from, through, state: "unknown" }; }

export function initialBonusNetDraft({ previous, snapshot, profile, month, staffId }) {
  if (previous) return clone(previous);
  const receipt = snapshot.terms.bonusSettlement, savedNet = receipt?.netTarget;
  const savedInput = savedNet?.request ?? savedNet?.netTargetInput ?? null;
  const oldInput = savedInput?.calculationInput ?? receipt?.calculation.inputs;
  const oldFacts = oldInput?.taxFacts ?? snapshot.terms.withholding?.facts;
  const tax = oldFacts ?? (profile?.payrollBasis?.withholding?.incomeType === "resident_monthly_salary" ? profile.payrollBasis.withholding : {});
  const targetId = savedInput?.target.paymentId ?? savedNet?.target?.paymentId ?? uid();
  const savedTarget = oldInput?.sameMonthBonuses.items.find(row => row.paymentId === targetId);
  const paidOn = savedTarget?.paidOn ?? oldFacts?.withheldOn ?? snapshot.terms.insurance?.paymentSituation?.paidOn ?? null;
  const periods = oldInput?.regularWages.coverage.map(row => ({ id: uid(), from: row.from, through: row.through,
    state: row.state === "no_regular_wages" ? row.basis : row.state })) ?? [];
  const periodId = part => periods.find(row => row.from === part.from && row.through === part.through)?.id ?? "";
  const components = bonusSettlementComponents(snapshot).map(row => ({ ...row, parts: (receipt?.composition.components.find(c => c.componentId === row.componentId)?.parts ?? [])
    .map(part => ({ ...part, id: uid(), periodId: part.kind === "regular_current" ? periodId(oldInput?.regularWages.plannedAllocations?.find(a => a.componentId === part.allocationId)?.parts[0] ?? {}) : "" })) }));
  const targetComponent = components.find(row => row.parts.some(part => part.kind === "bonus_current" && part.paymentId === targetId));
  for (const component of components) {
    component.parts = component.parts.filter(part => part.paymentId !== targetId);
    if (!component.parts.length && component.amount > 0 && component !== targetComponent) component.parts = [newBonusPart(component.amount)];
  }
  const deductions = clone(snapshot.terms.deductions), coverageMonth = savedInput?.insurance.coverageMonth ?? month;
  return { staffId, month, reusedBasis: !!savedInput, target: { paymentId: targetId, netTargetWon: savedInput?.target.netTargetWon ?? savedNet?.target?.netTargetWon ?? null },
    paidOn, targetAllowance: targetComponent?.componentId ?? "new", targetLabel: targetComponent?.label ?? "추가 상여",
    items: clone(oldInput?.sameMonthBonuses.items ?? [emptyBonus(targetId, paidOn)]), sameMonthState: oldInput?.sameMonthBonuses.state ?? "unknown",
    previousBonus: clone(oldInput?.previousBonusBeforeMonth ?? { state: "unknown" }),
    taxFacts: { familyCount: tax.familyCount ?? null, childCount: tax.childCount ?? null, withholdingPercent: tax.withholdingPercent ?? null },
    taxSource: oldFacts ? "이 정산의 저장된 세금 정보" : tax.incomeType ? "이 월에 유효한 직원 세금 기준" : null,
    fromMonth: oldInput?.sourceQuery.fromMonth ?? `${month.slice(0, 4)}-01`, toMonth: oldInput?.sourceQuery.toMonth ?? month,
    periods, components, actualWages: oldInput?.regularWages.allocations.flatMap(row => row.parts.map(part => ({ id: uid(), recordId: row.recordId,
      periodId: periodId(part), taxableWon: part.taxableWon, withheldNationalWon: part.withheldNationalWon,
      beforeBonusPaymentIds: clone(part.beforeBonusPaymentIds ?? []) }))) ?? [],
    deductions, coverageMonth, insurance: STAFF_INSURANCE_CODES.map(insurance => clone(savedInput?.insurance.deductions.find(row => row.insurance === insurance)
      ?? (profile?.status === "available" && profile.coverageMonth === coverageMonth && profile.facts?.[insurance]?.enrollment === "not_applicable"
        && !deductions.some(row => row.insuranceItems?.some(item => item.insurance === insurance && item.coverageMonth === coverageMonth && item.amountWon > 0))
        ? { insurance, mode: "unchanged", origin: { type: "not_applicable_profile", coverageMonth, profileRevision: profile.profileRevision } } : { insurance, mode: "unknown" }))),
    paymentFacts: clone(savedInput ? savedInput.insurance.paymentFacts ?? null : snapshot.terms.insurance?.entries.findLast(row => row.coverageMonth === coverageMonth)?.paymentFacts ?? null),
    otherDeductions: clone(savedInput?.otherDeductions ?? { withoutTargetWon: null, withTargetWon: null }) };
}

export function bonusPeriodsForDraft(draft) {
  try { return deriveStaffBonusPeriods({ sameMonthBonuses: { state: draft.sameMonthState, items: draft.items.map(row => ({ paymentId: row.paymentId,
    paidOn: row.paymentId === draft.target.paymentId ? draft.paidOn : row.paidOn, specifiedPeriod: row.specifiedPeriod })) }, previousBonusBeforeMonth: draft.previousBonus }); }
  catch { return null; }
}
export function reuseDerivedBonusPeriod(draft) {
  if (draft.periods.length) return draft;
  const result = bonusPeriodsForDraft(draft), range = result?.items[0]?.appliedPeriod;
  if (!range || !result.items.every(row => row.appliedPeriod?.from === range.from && row.appliedPeriod?.through === range.through)) return draft;
  return { ...draft, periods: [newBonusWagePeriod(range.from, range.through)] };
}

export function bonusSourcesQuery(draft) {
  const paidThrough = draft.items.reduce((date, row) => { const next = row.paymentId === draft.target.paymentId ? draft.paidOn : row.paidOn; return next > date ? next : date; }, draft.paidOn ?? "");
  return { staffId: draft.staffId, fromMonth: draft.fromMonth, toMonth: draft.toMonth, paidThrough };
}

export function processedBonusPaymentCandidates(draft, sources) {
  const paymentMonth = draft.paidOn?.slice(0, 7);
  return (sources?.records ?? []).filter(row => row.staffId === draft.staffId && row.status === "recorded" && row.eligibility === "eligible"
    && !["resident_monthly_salary", "resident_personal_service"].includes(row.reference.incomeType)
    && paymentMonth && row.facts.paidOn.slice(0, 7) === paymentMonth);
}

export function processedBonusPeriod(record) {
  const period = record?.bonusBasis?.appliedPeriod;
  if (!period) return null;
  return period.meaning === "whole_calendar_months"
    ? { state: "specified", unit: "month", fromMonth: period.from.slice(0, 7), throughMonth: period.through.slice(0, 7) }
    : { state: "specified", unit: "inclusive_day", from: period.from, through: period.through };
}

export function reuseProcessedBonusBasis(draft, record) {
  const period = processedBonusPeriod(record), tax = record?.bonusBasis?.taxFacts;
  if (!period || !tax) fail("원상여에 보관된 기간·세금 기준을 확인할 수 없습니다.");
  return { ...draft, items: draft.items.map(row => row.paymentId === draft.target.paymentId ? { ...row, specifiedPeriod: period } : row),
    taxFacts: { familyCount: tax.familyCount, childCount: tax.childCount, withholdingPercent: tax.withholdingPercent },
    taxSource: "선택한 실제 상여에 보관된 당시 세금 기준" };
}

export function connectProcessedBonusPayment(draft, index, record) {
  const current = draft.items[index];
  if (!record || !current || current.paymentId === draft.target.paymentId || !processedBonusPaymentCandidates(draft, { records: [record] }).length)
    fail("같은 지급월의 최신 실제 지급 기록을 선택해주세요.");
  if (draft.items.some((row, at) => at !== index && row.paymentId === record.paymentId)) fail("이 실제 지급은 다른 상여 입력에 이미 연결했습니다.");
  if (current.paymentId === record.paymentId && current.processing.recordId === record.id && current.processing.revision === record.revision) return clone(draft);
  const standalone = record.reference.incomeType === "resident_regular_bonus";
  const row = { ...current, _uiKey: current._uiKey ?? current.paymentId, paymentId: record.paymentId, paidOn: record.facts.paidOn,
    incomeType: ["resident_regular_bonus", "resident_salary_with_bonus"].includes(record.reference.incomeType) ? "resident_regular_bonus" : current.incomeType,
    taxableWon: standalone ? record.facts.taxableAmountWon : null, specifiedPeriod: processedBonusPeriod(record) ?? { state: "unknown" },
    processing: { state: "processed", recordId: record.id, revision: record.revision,
      reference: Object.fromEntries(["settlementId", "settlementRevision", "storeId", "staffId", "month"].map(field => [field, record.reference[field]])),
      nationalTaxWon: standalone ? record.facts.nationalTaxWon : null, localIncomeTaxWon: standalone ? record.facts.localIncomeTaxWon : null } };
  return { ...draft, items: draft.items.map((item, at) => at === index ? row : item),
    // A formerly planned amount is not silently reclassified as an already-paid
    // amount. Its unchanged money remains available for explicit composition.
    components: draft.components.map(component => ({ ...component, parts: component.parts.map(part => part.kind === "bonus_current" && part.paymentId === current.paymentId
      ? { ...part, kind: "", paymentId: "", taxableWon: null } : part) })),
    actualWages: draft.actualWages.map(wage => ({ ...wage, beforeBonusPaymentIds: wage.beforeBonusPaymentIds.filter(id => id !== current.paymentId) })) };
}

export function bonusNetRequest(draft) {
  if (!draft.paidOn) fail("상여 지급일을 입력해주세요.");
  const query = bonusSourcesQuery(draft), periods = new Map(draft.periods.map(row => [row.id, row]));
  const allocations = [];
  for (const row of draft.actualWages) {
    const period = periods.get(row.periodId), part = { from: period?.from ?? null, through: period?.through ?? null,
      taxableWon: row.taxableWon, withheldNationalWon: row.withheldNationalWon, beforeBonusPaymentIds: row.beforeBonusPaymentIds ?? [] };
    let allocation = allocations.find(value => value.recordId === row.recordId);
    if (!allocation) { allocation = { recordId: row.recordId, incomeType: "resident_monthly_salary", parts: [] }; allocations.push(allocation); }
    allocation.parts.push(part);
  }
  const plannedAllocations = draft.components.filter(row => row.componentId !== draft.targetAllowance).flatMap(row => row.parts.filter(part => part.kind === "regular_current").map(part => {
    const period = periods.get(part.periodId);
    return { componentId: part.allocationId ?? part.id, incomeType: "resident_monthly_salary", parts: [{ from: period?.from ?? null, through: period?.through ?? null, taxableWon: part.grossWon }] };
  }));
  const coverage = draft.periods.map(period => {
    const range = { from: period.from, through: period.through };
    if (period.state === "allocated") return { ...range, state: "allocated",
      recordIds: [...new Set(draft.actualWages.filter(row => row.periodId === period.id).map(row => row.recordId))],
      componentIds: draft.components.filter(row => row.componentId !== draft.targetAllowance).flatMap(row => row.parts.filter(part => part.kind === "regular_current" && part.periodId === period.id).map(part => part.allocationId ?? part.id)) };
    if (["no_employment", "unpaid_leave", "no_regular_wage_income"].includes(period.state)) return { ...range, state: "no_regular_wages", basis: period.state };
    return { ...range, state: "unknown" };
  });
  return { target: clone(draft.target), calculationInput: { sourceQuery: query,
    sameMonthBonuses: { state: draft.sameMonthState, items: draft.items.map(({ _uiKey, ...row }) => ({ ...clone(row), paidOn: row.paymentId === draft.target.paymentId ? draft.paidOn : row.paidOn })) },
    previousBonusBeforeMonth: clone(draft.previousBonus), regularWages: { allocations, plannedAllocations, coverage },
    taxFacts: { ...draft.taxFacts, withheldOn: query.paidThrough } },
    insurance: { coverageMonth: draft.coverageMonth, deductions: draft.insurance.map(({ origin, ...row }) => clone(row)), ...(draft.paymentFacts ? { paymentFacts: clone(draft.paymentFacts) } : {}) },
    otherDeductions: clone(draft.otherDeductions) };
}

export function bonusKnownDeductions(deductions, coverageMonth) {
  const allClassified = deductions.every(row => ["income_tax", "local_income_tax", "social_insurance", "other"].includes(row.kind) && known(row.amount));
  const social = deductions.filter(row => row.kind === "social_insurance"), complete = allClassified && social.every(row => Array.isArray(row.insuranceItems)
    && row.insuranceItems.every(item => STAFF_INSURANCE_CODES.includes(item.insurance) && /^\d{4}-(0[1-9]|1[0-2])$/.test(item.coverageMonth ?? "") && known(item.amountWon))
    && row.insuranceItems.reduce((n, item) => n + (item.amountWon ?? NaN), 0) === row.amount);
  return { complete, insurance: Object.fromEntries(STAFF_INSURANCE_CODES.map(code => [code, complete ? social.flatMap(row => row.insuranceItems)
    .filter(item => item.insurance === code && item.coverageMonth === coverageMonth).reduce((sum, item) => sum + item.amountWon, 0) : null])),
    otherWon: allClassified ? deductions.filter(row => row.kind === "other").reduce((sum, row) => sum + row.amount, 0) : null };
}

export function changeBonusOtherDeduction(draft, index, amount) {
  if (draft.deductions[index]?.kind !== "other") fail("기타 공제로 확인한 원래 항목을 선택해주세요.");
  const deductions = draft.deductions.map((row, at) => at === index ? { ...row, amount } : row), other = deductions.filter(row => row.kind === "other");
  return { ...draft, deductions, otherDeductions: { ...draft.otherDeductions,
    withTargetWon: other.every(row => known(row.amount)) ? other.reduce((sum, row) => sum + row.amount, 0) : null } };
}

export function bonusNetApplication({ draft, terms, snapshot, sources, result }) {
  if (result?.status !== "ready" || result.target.paymentId !== draft.target.paymentId || key(result.request) !== key(bonusNetRequest(draft)))
    fail("지금 입력한 상여 목표로 다시 계산해주세요.");
  const next = clone(terms), originalComponents = bonusSettlementComponents(snapshot);
  if (key(draft.components.map(({ componentId, label, amount }) => ({ componentId, label, amount }))) !== key(originalComponents))
    fail("정산의 항목이나 금액이 바뀌었습니다. 입력을 유지하고 최신 내용을 다시 대조해주세요.");
  if (!draft.deductions.every(row => ["income_tax", "local_income_tax", "social_insurance", "other"].includes(row.kind)))
    fail("기존 공제의 종류를 확인해주세요. 이름만으로 소득세나 보험을 구분하지 않습니다.");
  next.deductions = clone(draft.deductions.filter(row => !["income_tax", "local_income_tax"].includes(row.kind)));
  for (const declared of draft.insurance.filter(row => ["fixed", "same_payment_remuneration"].includes(row.mode))) {
    const dynamic = declared.mode === "same_payment_remuneration", calculated = result.insurance?.withTarget;
    if (dynamic && (calculated?.facts?.coverageMonth !== draft.coverageMonth || calculated.insurances?.[declared.insurance]?.status !== "ready"))
      fail("상여를 포함한 이번 지급 기준의 보험 예정액을 다시 계산해주세요.");
    const amountWon = dynamic ? calculated.insurances[declared.insurance].employeeAmountWon : declared.withTargetWon;
    if (!known(amountWon)) fail("상여를 포함한 이번 보험 공제액을 확인해주세요.");
    const matching = next.deductions.flatMap((row, at) => (row.insuranceItems ?? []).flatMap((item, itemAt) => item.insurance === declared.insurance && item.coverageMonth === draft.coverageMonth ? [{ at, itemAt }] : []));
    if (matching.length > 1) fail("같은 보험·적용월의 공제가 여러 행에 있습니다. 보험 계산 창에서 원행을 먼저 대조해주세요.");
    if (matching.length) {
      const { at, itemAt } = matching[0], row = next.deductions[at];
      row.insuranceItems[itemAt].amountWon = amountWon;
      row.amount = row.insuranceItems.reduce((sum, item) => sum + item.amountWon, 0);
    } else next.deductions.push({ label: `${STAFF_INSURANCE_DEDUCTION_LABELS[declared.insurance]} · 이번 상여 포함 공제`, kind: "social_insurance", amount: amountWon,
      insuranceItems: [{ insurance: declared.insurance, coverageMonth: draft.coverageMonth, amountWon }] });
  }
  delete next.withholding; delete next.bonusSettlement; delete next.paymentComposition;
  const bonusPart = { kind: "bonus_current", paymentId: draft.target.paymentId, grossWon: result.solution.bonusGrossWon, taxableWon: result.solution.bonusGrossWon };
  const paid = new Map(), records = new Map((sources?.records ?? []).map(row => [row.id, row]));
  const components = draft.components.map(component => {
    if (component.componentId === draft.targetAllowance) return { componentId: component.componentId, parts: [bonusPart] };
    const parts = component.parts.map(part => {
      if (!known(part.grossWon)) fail(`${component.label}의 연결 금액을 입력해주세요.`);
      if (part.kind === "non_taxable_current") return { kind: part.kind, grossWon: part.grossWon };
      if (part.kind === "regular_current") return { kind: part.kind, grossWon: part.grossWon, taxableWon: part.grossWon, allocationId: part.allocationId ?? part.id };
      if (part.kind === "bonus_current" && part.paymentId) return { kind: part.kind, grossWon: part.grossWon, taxableWon: part.grossWon, paymentId: part.paymentId };
      if (part.kind === "paid_included") {
        const row = records.get(part.recordId);
        if (!row || row.eligibility !== "eligible" || row.month !== draft.month || !known(part.taxableWon)) fail("이 정산에 포함할 같은 월의 최신 실제 지급과 과세 몫을 연결해주세요.");
        if (!paid.has(row.id)) paid.set(row.id, { recordId: row.id, amounts: Object.fromEntries(bonusAmountKeys.map(field => [field, row.facts[field]])) });
        return { kind: part.kind, grossWon: part.grossWon, taxableWon: part.taxableWon, recordId: row.id };
      }
      fail(`${component.label}이 이번 일반급여·상여·비과세·이미 지급한 몫 중 무엇인지 선택해주세요.`);
    });
    if (parts.reduce((sum, part) => sum + part.grossWon, 0) !== component.amount) fail(`${component.label}을 나눈 금액의 합계가 정산 금액과 다릅니다.`);
    return { componentId: component.componentId, parts };
  });
  if (draft.targetAllowance === "new") {
    if (next.allowances.length >= 50) fail("추가 수당이 많습니다. 이번 상여로 바꿀 수당 항목을 지정해주세요.");
    const at = next.allowances.length; next.allowances.push({ label: draft.targetLabel.trim() || "추가 상여", amount: result.solution.bonusGrossWon });
    components.push({ componentId: `allowance:${at}`, parts: [bonusPart] });
  } else {
    const match = /^allowance:(\d+)$/.exec(draft.targetAllowance), index = match ? Number(match[1]) : -1;
    if (!next.allowances[index]) fail("이번 상여를 넣을 추가 수당 항목을 다시 선택해주세요.");
    next.allowances[index].amount = result.solution.bonusGrossWon;
  }
  return { terms: next, composition: { components, paidIncluded: [...paid.values()] } };
}

export function bonusMissingText(code) {
  if (code.includes("prior_bonus_period_or_tax_basis_unconfirmed")) return "앞선 상여와 이번 상여의 원래 대상기간·가족·자녀·비율이 같은지 확인해주세요. 원근거를 확인할 수 없으면 계산을 보류합니다.";
  if (code.includes("candidate_rounding") || code.includes("dynamic_deduction")) return "고용보험 지급보수의 끝수 계산 근거 확인이 필요합니다. 공제액을 0원으로 대신 계산하지 않습니다.";
  if (code.includes("already_processed")) return "같은 달에 이미 처리한 상여의 세액 조정을 확인해야 합니다.";
  if (code.includes("different_bonus_periods") || code.includes("different_periods") || code.includes("capped_bonus")) return "서로 다른 상여 기간이나 12개월 한도의 급여 대응을 확인해야 합니다.";
  if (code.includes("negative")) return "이미 공제한 금액과의 차액이 음수입니다. 환급·상계 완료로 처리하지 않습니다.";
  if (code.startsWith("sameMonthBonuses")) return "같은 달 상여의 전체 범위·지급일·대상기간·소득 구분을 확인해주세요.";
  if (code.includes("previousBonus")) return "해당 연도의 앞선 상여 유무와 마지막 지급일을 확인해주세요.";
  if (code.startsWith("regularWages")) return "기간 전체의 일반급여와 실제 기공제 국세를 연결해주세요. 같은 날 지급은 선후도 확인합니다.";
  if (code.startsWith("taxFacts") || code.startsWith("tax.")) return "가족·자녀·원천징수 비율과 지급일의 적용 규칙을 확인해주세요.";
  if (code.startsWith("insurance.")) return "해당 보험의 가입·계산 기준과 이번 지급에서 달라지는 공제를 확인해주세요.";
  if (code.startsWith("otherDeductions")) return "상여 전후 이번 기타 공제액을 확인해주세요.";
  if (code === "target.netTargetWon") return "상여만 추가로 받을 금액을 입력해주세요.";
  return "상여 계산의 지급 범위와 최신 자료를 다시 확인해주세요.";
}
