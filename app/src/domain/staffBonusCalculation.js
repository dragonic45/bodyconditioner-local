import { sumSelectedStaffBonusPayments, validateStaffBonusPaymentQuery, validateStaffBonusPaymentBasis, staffBonusPaymentEqual as same } from "./staffBonusPaymentSources.js";
import { deriveStaffBonusPeriods } from "./staffBonusPeriods.js";
import { normalizeStaffBonusWithholdingFacts, calculateStaffBonusWithholding } from "./staffBonusWithholding.js";

export const STAFF_BONUS_CALCULATION_SCHEMA = "BC-STAFF-BONUS-CALCULATION-1";
export const staffBonusCalculationFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fail = message => staffBonusCalculationFail("BONUS_CALCULATION_INPUT_INVALID", message);
const absent = value => value === undefined || value === null || value === "";
const id = value => typeof value === "string" && !!value.trim() && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value);
const object = (value, keys) => {
  if (!value || typeof value !== "object" || Array.isArray(value) || Reflect.ownKeys(value).some(key => !keys.includes(key)))
    fail("계산에 필요한 지급·배분 사실만 전달해주세요.");
  return value;
};
const list = value => {
  if (!Array.isArray(value)) fail("지급 건과 기간의 목록을 확인해주세요.");
  return Array.from(value);
};
function ids(value) {
  const result = list(value);
  if (!result.every(id) || new Set(result).size !== result.length) fail("명시한 지급 기록을 중복 없이 연결해주세요.");
  return result.sort();
}
function money(value) {
  if (absent(value)) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000_000) fail("확인한 정수 원 금액을 입력해주세요. 빈값은 0원이 아닙니다.");
  return value;
}
function date(value) {
  if (absent(value)) return null;
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value) || value.slice(0, 4) === "0000"
    || !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value)
    fail("실제 달력의 귀속기간과 지급일을 입력해주세요.");
  return value;
}
function range(value) {
  const from = date(value.from), through = date(value.through);
  if (from && through && from > through) fail("귀속기간의 시작과 끝이 뒤집혀 있습니다.");
  return { from, through };
}
const rangeKnown = value => !!value.from && !!value.through;
const rangeEqual = (a, b) => a.from === b.from && a.through === b.through;
const total = values => {
  if (values.some(value => value === null)) return null;
  const sum = values.reduce((sum, value) => sum + BigInt(value), 0n);
  if (sum > 1_000_000_000_000n) fail("배분 또는 상여 합계가 계산 한도를 넘습니다.");
  return Number(sum);
};
const referenceKeys = ["settlementId", "settlementRevision", "storeId", "staffId", "month"];
const referenceOf = row => Object.fromEntries(referenceKeys.map(key => [key, row.reference[key]]));
function bonusReference(value) {
  object(value, referenceKeys);
  if (!referenceKeys.every(key => Object.hasOwn(value, key)) || ![value.settlementId, value.storeId, value.staffId].every(id)
    || !Number.isSafeInteger(value.settlementRevision) || value.settlementRevision < 1
    || typeof value.month !== "string" || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value.month))
    fail("앞선 상여의 원 확정표·차수·직원·매장·정산월을 정확히 연결해주세요.");
  return Object.fromEntries(referenceKeys.map(key => [key, value[key]]));
}

function normalizeInput(sources, input) {
  object(input, ["sourceQuery", "sameMonthBonuses", "previousBonusBeforeMonth", "regularWages", "taxFacts"]);
  const sourceQuery = validateStaffBonusPaymentQuery({ staffId: sources.staffId, ...sources.selection });
  if (input.sourceQuery && !same(validateStaffBonusPaymentQuery(object(input.sourceQuery, ["staffId", "fromMonth", "toMonth", "paidThrough"])), sourceQuery))
    fail("조회한 지급 원자료와 계산의 조회 범위가 다릅니다.");
  const scope = object(input.sameMonthBonuses ?? { state: "unknown", items: [] }, ["state", "items"]);
  const items = list(scope.items).map(raw => {
    const row = object(raw, ["paymentId", "paidOn", "specifiedPeriod", "taxableWon", "incomeType", "processing"]);
    const processing = object(row.processing ?? { state: "unknown" }, ["state", "nationalTaxWon", "localIncomeTaxWon", "recordId", "revision", "reference"]);
    if (!["unprocessed", "processed", "unknown"].includes(processing.state)
      || processing.state !== "processed" && Object.keys(processing).some(key => key !== "state")) fail("이미 처리한 상여 여부와 실제 원기록·세액을 구분해주세요.");
    const linked = ["recordId", "revision", "reference", "localIncomeTaxWon"].some(key => Object.hasOwn(processing, key));
    if (linked && (!absent(processing.recordId) && !id(processing.recordId)
      || !absent(processing.revision) && (!Number.isSafeInteger(processing.revision) || processing.revision < 1)))
      fail("앞선 상여의 최신 지급 기록 ID와 차수를 확인해주세요.");
    if (!absent(row.incomeType) && row.incomeType !== "resident_regular_bonus")
      staffBonusCalculationFail("BONUS_CALCULATION_TYPE_UNSUPPORTED", "일반 근로소득 상여의 확인된 사실만 이 계산에 연결합니다.");
    return { paymentId: row.paymentId, paidOn: row.paidOn, specifiedPeriod: row.specifiedPeriod ?? { state: "unknown" },
      taxableWon: money(row.taxableWon), incomeType: absent(row.incomeType) ? null : row.incomeType,
      processing: processing.state === "processed" ? { state: processing.state, nationalTaxWon: money(processing.nationalTaxWon),
        ...(linked ? { localIncomeTaxWon: money(processing.localIncomeTaxWon), recordId: processing.recordId ?? null,
          revision: processing.revision ?? null, reference: processing.reference == null ? null : bonusReference(processing.reference) } : {}) } : { state: processing.state } };
  });
  const periodInput = { sameMonthBonuses: { state: scope.state, items: items.map(({ paymentId, paidOn, specifiedPeriod }) => ({ paymentId, paidOn, specifiedPeriod })) },
    previousBonusBeforeMonth: input.previousBonusBeforeMonth ?? { state: "unknown" } };
  const periods = deriveStaffBonusPeriods(periodInput);
  const wages = object(input.regularWages ?? {}, ["allocations", "plannedAllocations", "coverage"]);
  const allocations = list(wages.allocations ?? []).map(raw => {
    const row = object(raw, ["recordId", "incomeType", "parts"]);
    if (!id(row.recordId)) fail("실제 지급 기록의 최신 ID를 연결해주세요.");
    if (!absent(row.incomeType) && row.incomeType !== "resident_monthly_salary")
      staffBonusCalculationFail("BONUS_CALCULATION_TYPE_UNSUPPORTED", "상여 외 일반 근로소득 급여에 배분한 금액만 연결합니다.");
    return { recordId: row.recordId, incomeType: absent(row.incomeType) ? null : row.incomeType,
      parts: list(row.parts ?? []).map(value => {
        object(value, ["from", "through", "taxableWon", "withheldNationalWon", "beforeBonusPaymentIds"]);
        return { ...range(value), taxableWon: money(value.taxableWon), withheldNationalWon: money(value.withheldNationalWon),
          beforeBonusPaymentIds: absent(value.beforeBonusPaymentIds) ? null : ids(value.beforeBonusPaymentIds) };
      }) };
  });
  // These are explicit unpaid components of this settlement, not actual-paid
  // records. Their amount enters S and never a predicted withholding in C.
  const plannedAllocations = list(wages.plannedAllocations ?? []).map(raw => {
    const row = object(raw, ["componentId", "incomeType", "parts"]);
    if (!id(row.componentId) || !absent(row.incomeType) && row.incomeType !== "resident_monthly_salary")
      fail("이번에 함께 지급할 일반급여 구성과 소득 성질을 확인해주세요.");
    return { componentId: row.componentId, incomeType: absent(row.incomeType) ? null : row.incomeType,
      parts: list(row.parts ?? []).map(value => {
        object(value, ["from", "through", "taxableWon"]);
        return { ...range(value), taxableWon: money(value.taxableWon) };
      }) };
  });
  if (new Set(plannedAllocations.map(row => row.componentId)).size !== plannedAllocations.length)
    fail("이번 일반급여 구성은 중복 없이 배분해주세요.");
  const coverage = list(wages.coverage ?? []).map(value => {
    object(value, ["from", "through", "state", "recordIds", "componentIds", "basis"]);
    const interval = range(value);
    if (value.state === "allocated" && !Object.hasOwn(value, "basis")) {
      const recordIds = ids(value.recordIds);
      const componentIds = value.componentIds === undefined ? [] : ids(value.componentIds);
      if (!recordIds.length && !componentIds.length) fail("배분한 기간에는 실제 지급 기록 또는 이번 일반급여 구성이 필요합니다.");
      return { ...interval, state: value.state, recordIds, ...(value.componentIds !== undefined ? { componentIds } : {}) };
    }
    if (value.state === "no_regular_wages" && !Object.hasOwn(value, "recordIds") && !Object.hasOwn(value, "componentIds")
      && ["no_employment", "unpaid_leave", "no_regular_wage_income"].includes(value.basis)) return { ...interval, state: value.state, basis: value.basis };
    if (value.state === "unknown" && !Object.hasOwn(value, "recordIds") && !Object.hasOwn(value, "componentIds") && !Object.hasOwn(value, "basis")) return { ...interval, state: value.state };
    fail("급여 범위의 배분·명시적 무급여·미확인 사실을 구분해주세요.");
  });
  const suppliedTax = object(input.taxFacts ?? {}, ["withheldOn", "familyCount", "childCount", "withholdingPercent"]);
  const tax = normalizeStaffBonusWithholdingFacts(suppliedTax);
  const taxFacts = Object.fromEntries(["withheldOn", "familyCount", "childCount", "withholdingPercent"].map(key => [key, tax[key]]));
  return { inputs: { sourceQuery, sameMonthBonuses: { state: scope.state, items }, previousBonusBeforeMonth: periods.previousBonusBeforeMonth,
    regularWages: { allocations, ...(wages.plannedAllocations !== undefined ? { plannedAllocations } : {}), coverage }, taxFacts }, periods };
}

// Coverage describes income facts for exact dates. It is not consent, approval,
// or inferred zero wages from an empty month in the payment-record search.
// unpaid_leave means actual leave without wages; merely not paying owed wages
// is not evidence for no_regular_wages or a zero S/C basis.
function checkCoverage(coverage, allocations, plannedAllocations, appliedPeriod, missing) {
  if (!coverage.length) { missing.push("regularWages.coverage"); return; }
  const ordered = [...coverage].sort((a, b) => (a.from ?? "").localeCompare(b.from ?? ""));
  let previous = null;
  for (const [index, segment] of ordered.entries()) {
    if (!rangeKnown(segment)) { missing.push(`regularWages.coverage[${index}].period`); continue; }
    if (previous && segment.from <= previous.through) fail("급여 범위가 겹칩니다. 같은 기간을 중복 배분하지 않습니다.");
    previous = segment;
    if (segment.state === "unknown") missing.push(`regularWages.coverage[${index}].facts`);
    const matching = allocations.flatMap(row => row.parts.filter(part => rangeEqual(part, segment)).map(() => row.recordId));
    const planned = plannedAllocations.flatMap(row => row.parts.filter(part => rangeEqual(part, segment)).map(() => row.componentId));
    if (segment.state === "allocated" ? !same([...new Set(matching)].sort(), segment.recordIds)
      || !same([...new Set(planned)].sort(), segment.componentIds ?? []) : segment.state === "no_regular_wages" && (matching.length || planned.length))
      fail("귀속기간과 실제 급여 배분의 연결이 일치하지 않습니다.");
  }
  for (const row of allocations) for (const part of row.parts) {
    if (rangeKnown(part) && !coverage.some(segment => segment.state === "allocated" && rangeEqual(segment, part) && segment.recordIds.includes(row.recordId)))
      missing.push(`regularWages.allocations.${row.recordId}.coverage`);
  }
  for (const row of plannedAllocations) for (const part of row.parts) {
    if (rangeKnown(part) && !coverage.some(segment => segment.state === "allocated" && rangeEqual(segment, part) && segment.componentIds?.includes(row.componentId)))
      missing.push(`regularWages.plannedAllocations.${row.componentId}.coverage`);
  }
  if (!appliedPeriod || ordered.some(segment => !rangeKnown(segment))) return;
  if (ordered[0].from !== appliedPeriod.from || ordered.at(-1).through !== appliedPeriod.through) missing.push("regularWages.appliedPeriodCoverage");
  for (let i = 1; i < ordered.length; i++) {
    const next = Date.parse(`${ordered[i - 1].through}T00:00:00Z`) + 86_400_000;
    if (next !== Date.parse(`${ordered[i].from}T00:00:00Z`)) missing.push("regularWages.coverageGap");
  }
}

function priorBonusEvidence(sources, inputs, commonPeriod, missing, reviewReasons) {
  const seen = new Set();
  return inputs.sameMonthBonuses.items.flatMap((bonus, index) => {
    const p = bonus.processing;
    if (p.state !== "processed") return [];
    if (!Object.hasOwn(p, "recordId")) {
      // Old, unbound inputs remain readable and unresolved. A tax number alone
      // does not turn an old pending calculation into a successful adjustment.
      reviewReasons.push("already_processed_same_month_bonus_adjustment_unconfirmed"); return [];
    }
    const prefix = `sameMonthBonuses.items[${index}].processing`;
    for (const key of ["recordId", "revision", "reference", "nationalTaxWon", "localIncomeTaxWon"])
      if (p[key] === null) missing.push(`${prefix}.${key}`);
    if (!p.recordId || !p.reference || p.revision === null) return [];
    const row = sources.records.find(row => row.id === p.recordId);
    if (!row || seen.has(row.id) || row.status !== "recorded" || row.eligibility !== "eligible"
      || row.paymentId !== bonus.paymentId || row.revision !== p.revision || row.facts.paidOn !== bonus.paidOn
      || row.storeId !== sources.storeId || row.staffId !== sources.staffId || !same(referenceOf(row), p.reference))
      staffBonusCalculationFail("BONUS_CALCULATION_PRIOR_REFERENCE_INVALID", "앞선 상여의 동일 직원·최신 지급·확정본·지급일을 다시 연결해주세요.");
    if (inputs.sameMonthBonuses.items.some(item => item.processing.state === "unprocessed" && item.paidOn < row.facts.paidOn))
      staffBonusCalculationFail("BONUS_CALCULATION_PRIOR_DATE_INVALID", "이번 새 상여 뒤에 지급한 원기록의 국세를 앞선 지급에 차감하지 않습니다.");
    seen.add(row.id);
    if ((bonus.taxableWon ?? 0) > row.facts.taxableAmountWon || (p.nationalTaxWon ?? 0) > row.facts.nationalTaxWon
      || (p.localIncomeTaxWon ?? 0) > row.facts.localIncomeTaxWon)
      fail("앞선 상여에 배분한 과세액·국세·지방세가 원 지급의 실제 금액을 넘습니다.");
    if (row.reference.incomeType === "resident_regular_bonus"
      && !same([bonus.taxableWon, p.nationalTaxWon, p.localIncomeTaxWon],
        [row.facts.taxableAmountWon, row.facts.nationalTaxWon, row.facts.localIncomeTaxWon]))
      fail("단독 상여의 실제 과세액·두 세액을 전액 그대로 연결해주세요.");
    const basis = row.bonusBasis ?? null;
    if (!basis) missing.push(`${prefix}.bonusBasis`);
    else {
      validateStaffBonusPaymentBasis(basis);
      if (!commonPeriod || commonPeriod.meaning !== "whole_calendar_months" || !same(basis.appliedPeriod, commonPeriod)
        || ["familyCount", "childCount", "withholdingPercent"].some(key => basis.taxFacts[key] !== inputs.taxFacts[key])
        || basis.taxFacts.withheldOn.slice(0, 7) !== bonus.paidOn.slice(0, 7))
        reviewReasons.push("prior_bonus_period_or_tax_basis_unconfirmed");
    }
    const referenceAmounts = Object.fromEntries(["taxableAmountWon", "nationalTaxWon", "localIncomeTaxWon"].map(key => [key, row.reference.amounts[key]]));
    // Reference amounts are PLANNED amounts. A reasoned actual payment can
    // legitimately differ: B/P use its verified actual portions, never those
    // planned values or an inferred installment-collection classification.
    return [{ recordId: row.id, paymentId: row.paymentId, revision: row.revision, reference: referenceOf(row),
      paidOn: row.facts.paidOn, recordedIncomeType: row.reference.incomeType,
      recordedTaxableWon: row.facts.taxableAmountWon, recordedNationalWon: row.facts.nationalTaxWon,
      recordedLocalWon: row.facts.localIncomeTaxWon, referenceAmounts, bonusBasis: structuredClone(basis) }];
  });
}

function calculate(sources, input, historical = null) {
  // Reuse source/history-derived projection checks even for an empty selection.
  if (!historical) sumSelectedStaffBonusPayments(sources, { recordIds: [] });
  const { inputs, periods } = normalizeInput(sources, input), { allocations, coverage } = inputs.regularWages,
    plannedAllocations = inputs.regularWages.plannedAllocations ?? [];
  const selection = historical ? null : sumSelectedStaffBonusPayments(sources, { recordIds: allocations.map(row => row.recordId) });
  const missing = [...periods.missing], reviewReasons = [...periods.reviewReasons], bonusIds = new Set(inputs.sameMonthBonuses.items.map(row => row.paymentId));
  const latestPaidOn = inputs.sameMonthBonuses.items.reduce((latest, row) => latest > row.paidOn ? latest : row.paidOn, "");
  if (latestPaidOn && sources.selection.paidThrough !== latestPaidOn) missing.push("sourceQuery.paidThroughMatchingBonus");
  inputs.sameMonthBonuses.items.forEach((row, index) => {
    if (row.taxableWon === null) missing.push(`sameMonthBonuses.items[${index}].taxableWon`);
    if (!row.incomeType) missing.push(`sameMonthBonuses.items[${index}].incomeType`);
    if (row.processing.state === "unknown") missing.push(`sameMonthBonuses.items[${index}].processing`);
  });
  const commonPeriod = periods.items.length && periods.items.every(row => row.status === "ready"
    && same(row.appliedPeriod, periods.items[0].appliedPeriod)) ? periods.items[0].appliedPeriod : null;
  if (periods.items.every(row => row.status === "ready") && periods.items.length && !commonPeriod)
    reviewReasons.push("different_bonus_periods_regular_wage_mapping_unconfirmed");
  if (commonPeriod && periods.items.some(row => row.capped)) reviewReasons.push("capped_bonus_period_regular_wage_window_unconfirmed");
  const priorEvidence = priorBonusEvidence(sources, inputs, commonPeriod, missing, reviewReasons);
  const linkedPrior = inputs.sameMonthBonuses.items.some(row => row.processing.state === "processed" && Object.hasOwn(row.processing, "recordId"));
  const rows = new Map(sources.records.map(row => [row.id, row]));
  const evidence = allocations.map((allocation, index) => {
    const row = rows.get(allocation.recordId);
    if (!allocation.incomeType) missing.push(`regularWages.allocations[${index}].incomeType`);
    if (!allocation.parts.length) missing.push(`regularWages.allocations[${index}].parts`);
    const ordered = [...allocation.parts].filter(rangeKnown).sort((a, b) => a.from.localeCompare(b.from));
    if (ordered.some((part, i) => i > 0 && part.from <= ordered[i - 1].through)) fail("같은 지급 건의 귀속기간을 중복 배분할 수 없습니다.");
    const allocatedTaxableWon = total(allocation.parts.map(part => part.taxableWon));
    const allocatedNationalWon = total(allocation.parts.map(part => part.withheldNationalWon));
    const knownTaxable = total(allocation.parts.map(part => part.taxableWon ?? 0)), knownNational = total(allocation.parts.map(part => part.withheldNationalWon ?? 0));
    if (knownTaxable > row.facts.taxableAmountWon || knownNational > row.facts.nationalTaxWon) fail("배분한 일반급여 또는 실제 국세가 원 지급 기록의 금액을 넘습니다.");
    // A planned bonus need not be a saved payment. When an existing payment ID
    // is used, its salary and bonus portions still share one actual amount.
    const linkedBonus = inputs.sameMonthBonuses.items.find(bonus => bonus.paymentId === row.paymentId);
    if (linkedBonus && (linkedBonus.paidOn !== row.facts.paidOn
      || BigInt(knownTaxable) + BigInt(linkedBonus.taxableWon ?? 0) > BigInt(row.facts.taxableAmountWon)
      || linkedBonus.processing.state === "processed"
        && BigInt(knownNational) + BigInt(linkedBonus.processing.nationalTaxWon ?? 0) > BigInt(row.facts.nationalTaxWon)))
      fail("같은 원 지급 건의 상여와 일반급여 배분은 실제 지급일·과세액·국세 범위와 일치해야 합니다.");
    allocation.parts.forEach((part, partIndex) => {
      const at = `regularWages.allocations[${index}].parts[${partIndex}]`;
      if (!rangeKnown(part)) missing.push(`${at}.period`);
      if (part.taxableWon === null) missing.push(`${at}.taxableWon`);
      if (part.withheldNationalWon === null) missing.push(`${at}.withheldNationalWon`);
      if (part.beforeBonusPaymentIds?.some(value => !bonusIds.has(value))) fail("같은 날의 실제 선후관계는 포함된 상여 건에 연결해주세요.");
      if (part.withheldNationalWon > 0) for (const bonus of inputs.sameMonthBonuses.items.filter(bonus => bonus.processing.state !== "processed")) {
        if (row.facts.paidOn > bonus.paidOn) reviewReasons.push("regular_withholding_after_bonus_payment");
        else if (row.facts.paidOn === bonus.paidOn && !part.beforeBonusPaymentIds?.includes(bonus.paymentId))
          missing.push(`${at}.beforeBonusPaymentIds.${bonus.paymentId}`);
      }
    });
    return { recordId: row.id, paymentId: row.paymentId, revision: row.revision, settlementId: row.reference.settlementId,
      settlementRevision: row.reference.settlementRevision, settlementMonth: row.month, paidOn: row.facts.paidOn, recordedIncomeType: row.reference.incomeType,
      recordedTaxableWon: row.facts.taxableAmountWon, recordedNationalWon: row.facts.nationalTaxWon,
      allocatedTaxableWon, allocatedNationalWon, parts: structuredClone(allocation.parts), incomeType: allocation.incomeType };
  });
  const plannedEvidence = plannedAllocations.map((row, index) => {
    if (!row.incomeType) missing.push(`regularWages.plannedAllocations[${index}].incomeType`);
    if (!row.parts.length) missing.push(`regularWages.plannedAllocations[${index}].parts`);
    const ordered = row.parts.filter(rangeKnown).sort((a, b) => a.from.localeCompare(b.from));
    if (ordered.some((part, i) => i && part.from <= ordered[i - 1].through)) fail("이번 일반급여의 귀속기간을 중복 배분하지 않습니다.");
    row.parts.forEach((part, partIndex) => {
      if (!rangeKnown(part)) missing.push(`regularWages.plannedAllocations[${index}].parts[${partIndex}].period`);
      if (part.taxableWon === null) missing.push(`regularWages.plannedAllocations[${index}].parts[${partIndex}].taxableWon`);
    });
    return { ...row, allocatedTaxableWon: total(row.parts.map(part => part.taxableWon)), creditedNationalTaxWon: 0 };
  });
  checkCoverage(coverage, allocations, plannedAllocations, commonPeriod, missing);
  const bonusTaxableWon = inputs.sameMonthBonuses.items.length ? total(inputs.sameMonthBonuses.items.map(row => row.taxableWon)) : null;
  const selectedTaxableWon = evidence.length || plannedEvidence.length ? total([...evidence, ...plannedEvidence].map(row => row.allocatedTaxableWon)) : null;
  const selectedNationalWon = evidence.length || plannedEvidence.length ? total(evidence.map(row => row.allocatedNationalWon)) : null;
  const explicitNoWages = !evidence.length && !plannedEvidence.length && coverage.length > 0 && coverage.every(segment => segment.state === "no_regular_wages" && rangeKnown(segment));
  if (!evidence.length && !plannedEvidence.length && !explicitNoWages) missing.push("regularWages.allocations");
  for (const [key, value] of Object.entries(inputs.taxFacts)) if (value === null) missing.push(`taxFacts.${key}`);
  if (inputs.taxFacts.withheldOn && latestPaidOn && inputs.taxFacts.withheldOn !== latestPaidOn) missing.push("taxFacts.withholdingDateRelation");
  const wageMissing = missing.some(value => value.startsWith("regularWages.")) || !commonPeriod;
  const basis = { bonusTaxableWon, periodMonthCount: periods.periodMonthCount,
    regularTaxableTotalWon: wageMissing ? null : explicitNoWages ? 0 : selectedTaxableWon,
    creditedNationalTaxWon: wageMissing ? null : explicitNoWages ? 0 : selectedNationalWon,
    ...(linkedPrior ? { creditedBonusNationalTaxWon: total(inputs.sameMonthBonuses.items
      .filter(row => row.processing.state === "processed").map(row => row.processing.nationalTaxWon)) } : {}) };
  let tax = null;
  if (!missing.length && !reviewReasons.length) tax = calculateStaffBonusWithholding({ incomeType: "resident_regular_bonus", calculationMethod: "period_average", ...basis, ...inputs.taxFacts });
  if (tax && priorEvidence.some(row => !same(row.bonusBasis.wageRule, tax.rule?.wageRule))) {
    reviewReasons.push("prior_bonus_period_or_tax_basis_unconfirmed"); tax = null;
  }
  if (tax?.status === "pending") missing.push(...tax.missing.map(field => `tax.${field}`));
  if (tax?.status === "review_required") reviewReasons.push(...tax.reviewReasons);
  return { schema: STAFF_BONUS_CALCULATION_SCHEMA, status: tax?.status === "ready" ? "ready" : tax?.status === "review_required" ? "review_required" : "pending",
    storeId: sources.storeId, staffId: sources.staffId, sourceHash: sources.sourceHash, inputs, periods, paymentSelection: selection,
    wageEvidence: evidence, ...(inputs.regularWages.plannedAllocations !== undefined ? { plannedWageEvidence: plannedEvidence } : {}), coverageMeaning: "declared_income_facts_not_consent_or_inferred_empty_month_zero",
    ...(linkedPrior ? { priorBonusEvidence: priorEvidence } : {}),
    selectedSubtotal: { taxableAllocatedWon: selectedTaxableWon, withheldNationalAllocatedWon: selectedNationalWon }, basis, tax,
    nationalTaxWon: tax?.nationalTaxWon ?? null, localIncomeTaxWon: tax?.localIncomeTaxWon ?? null, totalTaxWon: tax?.totalTaxWon ?? null,
    missing: [...new Set(missing)], reviewReasons: [...new Set(reviewReasons)],
    resultMeaning: "additional_after_credited_regular_national_tax", application: "not_applied",
    alreadyWithheldBonusAdjustment: linkedPrior && tax?.status === "ready" ? "same_period_actual_national_credit" : "not_calculated" };
}

export function calculateStaffBonusFromPayments(sources, input = {}) { return calculate(sources, input); }

export function staffBonusCalculationReceipt(result) {
  const { paymentSelection, ...receipt } = result;
  return structuredClone(receipt);
}

// Historical replay verifies the saved rule/facts/allocation, not current source
// availability or authorization. Only the guarded writer may establish it.
export function replayStaffBonusCalculation(receipt) {
  const query = validateStaffBonusPaymentQuery(receipt?.inputs?.sourceQuery), idsSeen = new Set();
  if (!Array.isArray(receipt.wageEvidence) || receipt.storeId == null || receipt.staffId !== query.staffId)
    fail("상여 정산의 저장된 지급 배분 근거를 확인해주세요.");
  const records = Array.from(receipt.wageEvidence, row => {
    if (!row || ![row.recordId, row.paymentId, row.settlementId].every(id) || idsSeen.has(row.recordId)
      || !Number.isSafeInteger(row.revision) || row.revision < 1 || !Number.isSafeInteger(row.settlementRevision) || row.settlementRevision < 1
      || date(row.paidOn) === null || row.paidOn > query.paidThrough || row.recordedIncomeType === "resident_personal_service"
      || money(row.recordedTaxableWon) === null || money(row.recordedNationalWon) === null
      || row.settlementMonth < query.fromMonth || row.settlementMonth > query.toMonth)
      fail("과거 정산의 실제 지급 참조 또는 금액이 맞지 않습니다.");
    idsSeen.add(row.recordId);
    return { id: row.recordId, paymentId: row.paymentId, revision: row.revision, month: row.settlementMonth,
      reference: { settlementId: row.settlementId, settlementRevision: row.settlementRevision, incomeType: row.recordedIncomeType },
      facts: { paidOn: row.paidOn, taxableAmountWon: row.recordedTaxableWon, nationalTaxWon: row.recordedNationalWon } };
  });
  if (!same([...idsSeen].sort(), receipt.inputs.regularWages.allocations.map(row => row.recordId).sort()))
    fail("과거 정산의 선택한 지급 건과 배분 근거가 다릅니다.");
  if (Object.hasOwn(receipt, "priorBonusEvidence")) {
    const seenPrior = new Set(), expectedPrior = receipt.inputs.sameMonthBonuses.items
      .filter(row => row.processing.state === "processed" && row.processing.recordId).map(row => row.processing.recordId).sort();
    for (const row of list(receipt.priorBonusEvidence)) {
      object(row, ["recordId", "paymentId", "revision", "reference", "paidOn", "recordedIncomeType",
        "recordedTaxableWon", "recordedNationalWon", "recordedLocalWon", "referenceAmounts", "bonusBasis"]);
      const reference = bonusReference(row.reference);
      if (![row.recordId, row.paymentId].every(id) || seenPrior.has(row.recordId)
        || !Number.isSafeInteger(row.revision) || row.revision < 1 || date(row.paidOn) === null || row.paidOn > query.paidThrough
        || reference.storeId !== receipt.storeId || reference.staffId !== receipt.staffId
        || reference.month < query.fromMonth || reference.month > query.toMonth
        || !["resident_regular_bonus", "resident_salary_with_bonus", null, "resident_monthly_salary"].includes(row.recordedIncomeType)
        || [row.recordedTaxableWon, row.recordedNationalWon, row.recordedLocalWon].some(value => money(value) === null))
        fail("앞선 상여의 저장된 원지급·기간·세액 근거가 맞지 않습니다.");
      object(row.referenceAmounts, ["taxableAmountWon", "nationalTaxWon", "localIncomeTaxWon"]);
      if (["taxableAmountWon", "nationalTaxWon", "localIncomeTaxWon"].some(key => !Object.hasOwn(row.referenceAmounts, key)
        || row.referenceAmounts[key] !== null && money(row.referenceAmounts[key]) === null)) fail("원 확정표의 참고 과세액·두 세액을 확인해주세요.");
      if (row.bonusBasis !== null) validateStaffBonusPaymentBasis(row.bonusBasis);
      const wage = records.find(v => v.id === row.recordId);
      if (wage && (wage.paymentId !== row.paymentId || wage.revision !== row.revision
        || wage.facts.paidOn !== row.paidOn || wage.facts.taxableAmountWon !== row.recordedTaxableWon
        || wage.facts.nationalTaxWon !== row.recordedNationalWon || wage.reference.settlementId !== reference.settlementId
        || wage.reference.settlementRevision !== reference.settlementRevision || wage.reference.incomeType !== row.recordedIncomeType
        || wage.month !== reference.month)) fail("같은 원지급의 일반급여와 앞선 상여 근거가 다릅니다.");
      const restored = { id: row.recordId, paymentId: row.paymentId, revision: row.revision,
        storeId: receipt.storeId, staffId: receipt.staffId, month: reference.month, status: "recorded", eligibility: "eligible",
        reference: { ...reference, incomeType: row.recordedIncomeType, amounts: structuredClone(row.referenceAmounts) },
        facts: { paidOn: row.paidOn, taxableAmountWon: row.recordedTaxableWon,
          nationalTaxWon: row.recordedNationalWon, localIncomeTaxWon: row.recordedLocalWon },
        ...(row.bonusBasis ? { bonusBasis: structuredClone(row.bonusBasis) } : {}) };
      if (wage) Object.assign(wage, restored); else records.push(restored);
      seenPrior.add(row.recordId);
    }
    if (!same([...seenPrior].sort(), expectedPrior)) fail("앞선 상여의 선택 목록과 당시 원지급 근거가 다릅니다.");
  }
  const sources = { storeId: receipt.storeId, staffId: receipt.staffId, sourceHash: receipt.sourceHash,
    selection: { fromMonth: query.fromMonth, toMonth: query.toMonth, paidThrough: query.paidThrough }, records };
  return staffBonusCalculationReceipt(calculate(sources, receipt.inputs, receipt));
}
