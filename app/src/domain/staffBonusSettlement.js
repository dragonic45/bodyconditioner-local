import { canonicalizeJson } from "./deviceSync.js";
import { documentHashValid } from "./headquartersDocuments.js";
import { staffBonusCalculationReceipt, replayStaffBonusCalculation } from "./staffBonusCalculation.js";
import { replayStaffBonusNetTarget } from "./staffBonusNetTarget.js";
import { STAFF_INSURANCE_CODES } from "./staffInsuranceDeductions.js";
import { assertStaffSettlementInsuranceDeductions } from "./staffSettlementInsurance.js";

export const STAFF_BONUS_SETTLEMENT_SCHEMA = "BC-STAFF-BONUS-SETTLEMENT-1";
export const bonusSettlementFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fail = message => bonusSettlementFail("BONUS_SETTLEMENT_INPUT_INVALID", message);
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const id = value => typeof value === "string" && !!value.trim() && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value);
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const list = value => { if (!Array.isArray(value)) fail("지급 구성과 포함 지급 기록의 목록을 확인해주세요."); return Array.from(value); };
const money = value => { if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000_000) fail("확인한 정수 금액을 입력해주세요. 빈값은 0원이 아닙니다."); return value; };
const sum = values => { const value = values.reduce((a, b) => a + BigInt(money(b)), 0n); if (value > 1_000_000_000_000n) fail("지급 구성 합계가 계산 한도를 넘습니다."); return Number(value); };
const amountKeys = ["grossWon", "taxableAmountWon", "paidAmountWon", "nationalTaxWon", "localIncomeTaxWon"];
function amounts(value) {
  if (!exact(value, amountKeys)) fail("이미 지급한 몫의 지급 구성·과세액·순액·두 세금을 모두 확인해주세요.");
  const result = Object.fromEntries(amountKeys.map(key => [key, money(value[key])]));
  if (result.taxableAmountWon > result.grossWon || sum([result.paidAmountWon, result.nationalTaxWon, result.localIncomeTaxWon]) > result.grossWon)
    fail("이미 지급한 몫의 금액 관계가 맞지 않습니다.");
  return result;
}

// Locations bind fixed pay, each incentive, and each allowance (including its
// exact label/amount). Equal grand totals never imply equal source components.
export function staffBonusSettlementComponents(terms, calculation) {
  return [{ componentId: "fixedPay", amount: money(calculation.fixedPay), label: "fixedPay" },
    { componentId: "salesIncentive", amount: money(calculation.salesIncentive), label: "salesIncentive" },
    { componentId: "careIncentive", amount: money(calculation.careIncentive), label: "careIncentive" },
    ...terms.allowances.map((row, index) => ({ componentId: `allowance:${index}`, amount: money(row.amount), label: row.label }))];
}

function composition(value, componentBasis) {
  if (!exact(value, ["components", "paidIncluded"])) fail("이번 표의 기존 포함 지급과 이번 지급 구성을 구분해주세요.");
  const raw = list(value.components), seen = new Set();
  if (raw.length !== componentBasis.length) fail("정산표의 모든 지급 구성 위치를 연결해주세요.");
  const components = componentBasis.map(component => {
    const row = raw.find(item => item?.componentId === component.componentId);
    if (!exact(row, ["componentId", "parts"]) || seen.has(row.componentId)) fail("지급 구성 위치가 중복되거나 빠졌습니다.");
    seen.add(row.componentId);
    const parts = list(row.parts).map(part => {
      if (!part || !["paid_included", "regular_current", "bonus_current", "non_taxable_current"].includes(part.kind)) fail("지급 구성의 실제 성질을 명시해주세요.");
      const keys = part.kind === "non_taxable_current" ? ["kind", "grossWon"] : ["kind", "grossWon", "taxableWon",
        part.kind === "paid_included" ? "recordId" : part.kind === "regular_current" ? "allocationId" : "paymentId"];
      if (!exact(part, keys)) fail("지급 구성의 출처와 금액을 정확히 연결해주세요.");
      const result = Object.fromEntries(keys.map(key => [key, ["grossWon", "taxableWon"].includes(key) ? money(part[key]) : part[key]]));
      if (part.kind !== "non_taxable_current" && (!id(result[keys.at(-1)]) || result.taxableWon > result.grossWon
        || part.kind !== "paid_included" && result.taxableWon !== result.grossWon))
        fail("이번 과세 일반급여·상여와 비과세 금액을 분리해 연결해주세요.");
      return result;
    });
    if (sum(parts.map(part => part.grossWon)) !== component.amount) fail("연결한 지급 구성 합계가 해당 정산 항목과 다릅니다.");
    return { componentId: row.componentId, parts };
  });
  if (raw.some(row => !seen.has(row?.componentId))) fail("현재 정산표에 없는 지급 구성 위치입니다.");
  const paidSeen = new Set(), paidIncluded = list(value.paidIncluded).map(row => {
    if (!exact(row, ["recordId", "amounts"]) || !id(row.recordId) || paidSeen.has(row.recordId)) fail("실제 지급 기록은 중복 없이 포함해주세요.");
    paidSeen.add(row.recordId); return { recordId: row.recordId, amounts: amounts(row.amounts) };
  }).sort((a, b) => a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0);
  const parts = components.flatMap(row => row.parts);
  if (!same([...new Set(parts.filter(part => part.kind === "paid_included").map(part => part.recordId))].sort(), [...paidSeen].sort()))
    fail("기존 지급의 포함 구성과 실제 지급 기록 목록이 다릅니다.");
  for (const row of paidIncluded) {
    const linked = parts.filter(part => part.kind === "paid_included" && part.recordId === row.recordId);
    if (sum(linked.map(part => part.grossWon)) !== row.amounts.grossWon || sum(linked.map(part => part.taxableWon)) !== row.amounts.taxableAmountWon)
      fail("기존 실제 지급의 채택한 금액과 구성 배분이 다릅니다.");
  }
  return { components, paidIncluded };
}

function includedEvidence(target, declared, sources) {
  const records = new Map(sources.records.map(row => [row.id, row]));
  return declared.paidIncluded.map(part => {
    const row = records.get(part.recordId), reference = row?.reference;
    if (!row || row.status !== "recorded" || row.eligibility !== "eligible" || row.storeId !== target.storeId || row.staffId !== target.staffId
      || row.month !== target.month || reference.storeId !== target.storeId || reference.staffId !== target.staffId || reference.month !== target.month
      || reference.incomeType === "resident_personal_service" || amountKeys.some(key => part.amounts[key] > row.facts[key]))
      fail("같은 직원·월의 최신 실제 지급 기록과 확인한 포함 몫을 연결해주세요.");
    // A valid included portion also leaves a valid remainder. Otherwise an
    // allocation could manufacture non-taxable money or other deductions.
    amounts(Object.fromEntries(amountKeys.map(key => [key, row.facts[key] - part.amounts[key]])));
    return { recordId: row.id, paymentId: row.paymentId, revision: row.revision,
      reference: { settlementId: reference.settlementId, settlementRevision: reference.settlementRevision,
        storeId: reference.storeId, staffId: reference.staffId, month: reference.month }, paidOn: row.facts.paidOn, amounts: { ...part.amounts } };
  });
}

function derived(target, componentBasis, declared, calculation, paidEvidence, manualDeductions) {
  if (calculation.status !== "ready" || calculation.storeId !== target.storeId || calculation.staffId !== target.staffId
    || !documentHashValid(calculation.sourceHash) || calculation.resultMeaning !== "additional_after_credited_regular_national_tax")
    fail("현재 직원의 준비된 상여 세액과 실제 배분 근거를 확인해주세요.");
  const parts = declared.components.flatMap(row => row.parts), currentRegular = parts.filter(part => part.kind === "regular_current"),
    currentBonus = parts.filter(part => part.kind === "bonus_current"), paid = parts.filter(part => part.kind === "paid_included");
  const planned = calculation.plannedWageEvidence ?? [], bonuses = calculation.inputs.sameMonthBonuses.items
    .filter(row => row.processing.state === "unprocessed");
  if (!same([...new Set(currentRegular.map(row => row.allocationId))].sort(), planned.map(row => row.componentId).sort())
    || !same([...new Set(currentBonus.map(row => row.paymentId))].sort(), bonuses.map(row => row.paymentId).sort()))
    fail("이번 일반급여·상여 구성과 세액 계산 목록이 일치하지 않습니다.");
  for (const row of planned) if (sum(currentRegular.filter(part => part.allocationId === row.componentId).map(part => part.taxableWon)) !== row.allocatedTaxableWon)
    fail("이번 일반급여의 정산 구성과 실제 귀속기간 배분 금액이 다릅니다.");
  for (const row of bonuses) if (sum(currentBonus.filter(part => part.paymentId === row.paymentId).map(part => part.taxableWon)) !== row.taxableWon
    || paidEvidence.some(part => part.paymentId === row.paymentId)) fail("이번 상여의 지급 구성과 계산 금액이 다르거나 이미 실제 지급한 건입니다.");
  if (!same(paidEvidence.map(row => ({ recordId: row.recordId, amounts: row.amounts })), declared.paidIncluded))
    fail("기존 포함 지급의 원자료 근거가 다릅니다.");
  if (!manualDeductions.every(row => ["social_insurance", "other"].includes(row.kind)))
    fail("이번 수동 공제는 보험·기타로 명시해주세요. 기존 세금과 상여 계산을 중복 공제하지 않습니다.");
  const grossWon = sum(componentBasis.map(row => row.amount)), taxableAmountWon = sum(parts.map(part => part.taxableWon ?? 0)),
    alreadyPaidGrossWon = sum(paid.map(part => part.grossWon)), alreadyPaidAmountWon = sum(paidEvidence.map(row => row.amounts.paidAmountWon)),
    alreadyNationalTaxWon = sum(paidEvidence.map(row => row.amounts.nationalTaxWon)), alreadyLocalIncomeTaxWon = sum(paidEvidence.map(row => row.amounts.localIncomeTaxWon)),
    alreadyOtherDeductionWon = alreadyPaidGrossWon - sum([alreadyPaidAmountWon, alreadyNationalTaxWon, alreadyLocalIncomeTaxWon]),
    currentGrossWon = grossWon - alreadyPaidGrossWon, currentTaxableWon = taxableAmountWon - sum(paid.map(part => part.taxableWon)),
    currentManualDeductionWon = sum(manualDeductions.map(row => row.amount)), currentNationalTaxWon = money(calculation.nationalTaxWon),
    currentLocalIncomeTaxWon = money(calculation.localIncomeTaxWon), currentDeductionWon = sum([currentManualDeductionWon, currentNationalTaxWon, currentLocalIncomeTaxWon]);
  if (currentDeductionWon > currentGrossWon) fail("이번 지급할 금액보다 공제 합계가 큽니다. 지급 범위를 다시 확인해주세요.");
  const currentPayableWon = currentGrossWon - currentDeductionWon, deductionTotal = sum([alreadyPaidGrossWon - alreadyPaidAmountWon, currentDeductionWon]),
    payable = grossWon - deductionTotal;
  if (sum([alreadyPaidAmountWon, currentPayableWon]) !== payable || currentTaxableWon !== sum([...currentRegular, ...currentBonus].map(row => row.taxableWon)))
    fail("월 전체 정산과 기존·이번 지급 범위가 맞지 않습니다.");
  return { grossWon, taxableAmountWon, alreadyPaidGrossWon, alreadyPaidAmountWon, alreadyNationalTaxWon, alreadyLocalIncomeTaxWon,
    alreadyOtherDeductionWon, currentGrossWon, currentTaxableWon, currentManualDeductionWon, currentNationalTaxWon, currentLocalIncomeTaxWon,
    currentPayableWon, deductionTotal, payable };
}

export function buildStaffBonusSettlementReceipt(base, rawComposition, result, sources) {
  const bonusIds = new Set(result.inputs.sameMonthBonuses.items.filter(row => row.processing.state !== "processed").map(row => row.paymentId));
  if (sources.records.some(row => row.status === "recorded" && bonusIds.has(row.paymentId)))
    bonusSettlementFail("BONUS_SETTLEMENT_ALREADY_PAID", "이미 실제 지급 기록이 있는 건을 이번 새 상여 지급으로 다시 준비하지 않습니다.");
  const target = { storeId: base.storeId, staffId: base.staff.id, month: base.month }, componentBasis = staffBonusSettlementComponents(base.terms, base.calculation),
    declared = composition(rawComposition, componentBasis), calculation = staffBonusCalculationReceipt(result), paidEvidence = includedEvidence(target, declared, sources),
    totals = derived(target, componentBasis, declared, calculation, paidEvidence, base.terms.deductions);
  return { schema: STAFF_BONUS_SETTLEMENT_SCHEMA, ...target, componentBasis, composition: declared, calculation, paidEvidence, totals,
    incomeType: totals.currentTaxableWon === sum(calculation.inputs.sameMonthBonuses.items
      .filter(row => row.processing.state === "unprocessed").map(row => row.taxableWon)) ? "resident_regular_bonus" : "resident_salary_with_bonus" };
}

export function validateStaffBonusSettlementReceipt(receipt, terms, calculation) {
  if (!exact(receipt, ["schema", "storeId", "staffId", "month", "componentBasis", "composition", "calculation", "paidEvidence", "totals", "incomeType", ...(Object.hasOwn(receipt ?? {}, "netTarget") ? ["netTarget"] : [])])
    || receipt.schema !== STAFF_BONUS_SETTLEMENT_SCHEMA || !id(receipt.storeId) || !id(receipt.staffId)
    || typeof receipt.month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(receipt.month) || receipt.month.startsWith("0000")
    || terms.withholding) fail("상여 정산의 저장 형식·대상·세금 계산 종류를 확인해주세요.");
  const componentBasis = staffBonusSettlementComponents(terms, calculation);
  if (!same(receipt.componentBasis, componentBasis)) bonusSettlementFail("BONUS_SETTLEMENT_COMPONENT_CHANGED", "고정급·수당의 구성 위치나 원문이 바뀌었습니다. 다시 준비해주세요.");
  const declared = composition(receipt.composition, componentBasis), replayed = replayStaffBonusCalculation(receipt.calculation);
  if (!same(replayed, receipt.calculation)) fail("상여 정산의 당시 규칙·기간·배분·계산 결과가 맞지 않습니다.");
  const paidEvidence = list(receipt.paidEvidence);
  for (const row of paidEvidence) {
    if (!exact(row, ["recordId", "paymentId", "revision", "reference", "paidOn", "amounts"])
      || ![row.recordId, row.paymentId].every(id) || !Number.isSafeInteger(row.revision) || row.revision < 1
      || !exact(row.reference, ["settlementId", "settlementRevision", "storeId", "staffId", "month"])
      || !id(row.reference.settlementId) || !Number.isSafeInteger(row.reference.settlementRevision) || row.reference.settlementRevision < 1
      || row.reference.storeId !== receipt.storeId || row.reference.staffId !== receipt.staffId || row.reference.month !== receipt.month
      || typeof row.paidOn !== "string" || !/^\d{4}-\d\d-\d\d$/.test(row.paidOn)
      || !Number.isFinite(Date.parse(`${row.paidOn}T00:00:00Z`)) || new Date(`${row.paidOn}T00:00:00Z`).toISOString().slice(0, 10) !== row.paidOn)
      fail("상여 정산의 기존 지급 참조·직원·기간이 맞지 않습니다.");
    amounts(row.amounts);
  }
  const totals = derived(receipt, componentBasis, declared, replayed, paidEvidence, terms.deductions),
    incomeType = totals.currentTaxableWon === sum(replayed.inputs.sameMonthBonuses.items
      .filter(row => row.processing.state === "unprocessed").map(row => row.taxableWon)) ? "resident_regular_bonus" : "resident_salary_with_bonus";
  if (!same(receipt.composition, declared) || !same(receipt.totals, totals) || receipt.incomeType !== incomeType) fail("상여 정산의 월 전체·이번 지급 합계가 맞지 않습니다.");
  if (Object.hasOwn(receipt, "netTarget")) validateStaffBonusNetSettlementReceipt(receipt.netTarget, receipt, terms);
  return receipt;
}

function netAdoption(result, terms) {
  assertStaffSettlementInsuranceDeductions(terms.deductions);
  if (terms.deductions.some(row => !["social_insurance", "other"].includes(row.kind)
    || row.kind === "social_insurance" && !Array.isArray(row.insuranceItems)))
    bonusSettlementFail("BONUS_NET_SETTLEMENT_DEDUCTIONS_UNCONFIRMED", "이번 지급의 보험별 내역과 기타 공제를 구분해주세요.");
  const insuranceItems = structuredClone(terms.deductions.flatMap(row => row.insuranceItems ?? []));
  const insuranceAmounts = STAFF_INSURANCE_CODES.map(insurance => {
    const withTargetWon = sum(insuranceItems.filter(v => v.insurance === insurance
      && v.coverageMonth === result.request.insurance.coverageMonth).map(v => v.amountWon));
    const declared = result.request.insurance.deductions.find(v => v.insurance === insurance);
    const zeroDynamic = declared?.mode === "same_payment_remuneration" && result.solution.bonusGrossWon === 0
      && result.insurance.baseline.insurances[insurance].employeeAmountWon === withTargetWon;
    const dynamic = declared?.mode === "same_payment_remuneration" && insurance === "employment"
      && result.insurance.withTarget?.insurances.employment.status === "ready"
      && result.insurance.withTarget.insurances.employment.employeeAmountWon === withTargetWon
      && insuranceItems.some(v => v.insurance === insurance && v.coverageMonth === result.request.insurance.coverageMonth);
    if (declared?.mode === "fixed" && declared.withTargetWon !== withTargetWon
      || !declared || !["fixed", "unchanged"].includes(declared.mode) && !zeroDynamic && !dynamic)
      bonusSettlementFail("BONUS_NET_SETTLEMENT_DEDUCTION_MISMATCH", "역산에 사용한 보험 공제와 이번 정산의 명시 예정액이 다릅니다.");
    return { insurance, withoutTargetWon: declared.mode === "fixed" ? declared.withoutTargetWon
      : dynamic ? result.insurance.baseline.insurances.employment.employeeAmountWon : withTargetWon, withTargetWon };
  });
  const otherWon = sum(terms.deductions.filter(v => v.kind === "other").map(v => v.amount));
  if (otherWon !== result.request.otherDeductions.withTargetWon
    || insuranceAmounts.reduce((n, v) => n + v.withTargetWon - v.withoutTargetWon, 0) !== result.solution.additionalInsuranceWon
    || otherWon - result.request.otherDeductions.withoutTargetWon !== result.solution.additionalOtherDeductionWon)
    bonusSettlementFail("BONUS_NET_SETTLEMENT_DEDUCTION_MISMATCH", "이번 예정 공제와 상여를 추가하기 전후 공제 차액을 다시 맞춰주세요.");
  return { insuranceItems, insuranceAmounts, otherDeductions: structuredClone(result.request.otherDeductions) };
}

export function buildStaffBonusNetSettlementReceipt(result, terms) {
  if (result.status !== "ready" || !result.solution || !result.searchEvidence.minimalExact)
    bonusSettlementFail("BONUS_NET_SETTLEMENT_NOT_READY", "필요한 사실을 확인한 실수령 목표 계산만 정산에 연결할 수 있습니다.");
  return { schema: "BC-STAFF-BONUS-NET-SETTLEMENT-1", request: structuredClone(result.request),
    solution: structuredClone(result.solution), baseline: staffBonusCalculationReceipt(result.baseline),
    insurance: structuredClone(result.insurance), sourceHashes: structuredClone(result.sourceHashes),
    insuranceProfile: structuredClone(result.insuranceProfile), searchEvidence: structuredClone(result.searchEvidence),
    adoption: netAdoption(result, terms), resultMeaning: result.resultMeaning };
}

export function validateStaffBonusNetSettlementReceipt(net, bonus, terms) {
  if (!exact(net, ["schema", "request", "solution", "baseline", "insurance", "sourceHashes", "insuranceProfile", "searchEvidence", "adoption", "resultMeaning"])
    || net.schema !== "BC-STAFF-BONUS-NET-SETTLEMENT-1"
    || !exact(net.sourceHashes, ["payments", "insuranceProfile"]) || !Object.values(net.sourceHashes).every(documentHashValid)
    || net.sourceHashes.payments !== bonus.calculation.sourceHash
    || !exact(net.insuranceProfile, ["coverageMonth", "profileId", "profileRevision", "historyRevision"])
    || net.insuranceProfile.coverageMonth !== net.request?.insurance?.coverageMonth
    || !Number.isSafeInteger(net.insuranceProfile.historyRevision) || net.insuranceProfile.historyRevision < 0
    || !Number.isSafeInteger(net.insuranceProfile.profileRevision) || net.insuranceProfile.profileRevision < 0
    || net.insuranceProfile.profileRevision > net.insuranceProfile.historyRevision
    || (net.insuranceProfile.profileId === null ? net.insuranceProfile.profileRevision !== 0
      : !id(net.insuranceProfile.profileId) || net.insuranceProfile.profileRevision < 1)
    || net.baseline?.storeId !== bonus.storeId || net.baseline?.staffId !== bonus.staffId)
    bonusSettlementFail("BONUS_NET_SETTLEMENT_RECEIPT_INVALID", "실수령 목표의 당시 대상·출처·보험 기준 버전을 확인해주세요.");
  const replayed = replayStaffBonusNetTarget({ request: net.request, baseline: net.baseline, insuranceResult: net.insurance?.baseline });
  if (replayed.status !== "ready" || !same(replayed.solution, net.solution) || !same(replayed.request, net.request)
    || !same(replayed.baseline, net.baseline) || !same(replayed.insurance, net.insurance)
    || !same(replayed.searchEvidence, net.searchEvidence) || replayed.resultMeaning !== net.resultMeaning
    || !same(replayed.calculation, bonus.calculation) || !same(netAdoption(replayed, terms), net.adoption))
    bonusSettlementFail("BONUS_NET_SETTLEMENT_RECEIPT_INVALID", "당시 목표·정방향 세액·보험 차액·지급 구성의 계산 근거가 맞지 않습니다.");
  return net;
}

export function staffBonusSettlementDeductionLines(receipt) {
  const t = receipt.totals, rows = [];
  if (receipt.paidEvidence.length) rows.push({ label: "이미 지급한 소득세", amount: t.alreadyNationalTaxWon, kind: "income_tax" },
    { label: "이미 지급한 지방소득세", amount: t.alreadyLocalIncomeTaxWon, kind: "local_income_tax" },
    { label: "이미 지급한 기타 공제", amount: t.alreadyOtherDeductionWon, kind: "other" });
  return [...rows, { label: "이번 지급 소득세 (상여 계산)", amount: t.currentNationalTaxWon, kind: "income_tax" },
    { label: "이번 지급 지방소득세 (상여 계산)", amount: t.currentLocalIncomeTaxWon, kind: "local_income_tax" }];
}
