import { businessMonth } from "./businessOperations.js";
import { buildSettlementBasis, normalizeSettlementRules, normalizeSettlementTerms, calculateSettlement, settlementDeductionLines } from "./staffSettlement.js";
import { getActiveSaleRecords, getSaleBusinessDate } from "./salesAnalytics.js";
import { shopDateKey } from "../shopDate.js";
import { DATA_CASE_GROUPS, dataCaseFail as fail } from "./employeeDataCases.js";
import { buildStaffPaymentReference, validateStaffPaymentHistory } from "./staffPaymentRecords.js";
import { canonicalizeJson } from "./deviceSync.js";
import { STAFF_INSURANCE_DEDUCTION_LABELS, STAFF_INSURANCE_CODES } from "./staffInsuranceDeductions.js";
import { staffInsuranceProfileHistory, staffInsuranceProfileIntersects } from "./staffInsuranceProfile.js";
import { deriveStaffInsuranceSuggestion } from "./staffInsuranceSuggestion.js";

export const EMPLOYEE_ACCESS_SCHEMA = "BC-EMPLOYEE-LOCAL-ACCESS-1";
const roles = { therapist: "관리사", director: "매장관리자", owner: "매장관리자", hq: "본사관리자" };
const states = { active: "재직", leave: "휴직", departed: "퇴사", archived: "보관" };
const won = value => value === null ? "금액 미기록" : `${value.toLocaleString("ko-KR")}원`;
const text = value => String(value ?? "");
const stamp = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "시각 미기록";
const within = (value, selection) => typeof value === "string" && value >= selection.fromMonth && value <= selection.toMonth;
function insuranceProfileAccessRows(profile, selection) {
  const rows = [], at = stamp(profile.recordedAt);
  const enrollments = { enrolled: "가입 확인", not_applicable: "가입 대상 아님 확인", unknown: "미확인" };
  for (const period of profile.effectivePeriods) {
    if (period.fromMonth > selection.toMonth || period.throughMonth !== null && period.throughMonth < selection.fromMonth) continue;
    const from = period.fromMonth > selection.fromMonth ? period.fromMonth : selection.fromMonth;
    const through = period.throughMonth !== null && period.throughMonth < selection.toMonth ? period.throughMonth : selection.toMonth;
    const version = `${from}~${through} · 보험 기준 ${profile.revision}차 이력`;
    const push = (label, value) => rows.push([version, label, value, at]);
    push("보험 적용 사실", profile.facts.applicationType === "general_employee_workplace" ? "사업장 일반 근로자 적용 확인" : "미확인");
    push("계약 고정급 기본값 (기존 정산표·보험 기준액과 별개)", profile.defaultFixedPayWon === null ? "미확인" : won(profile.defaultFixedPayWon));
    if (profile.payrollBasis) {
      const basis = profile.payrollBasis;
      push("확인한 계약 관계 (소득·보험 구분과 별개)", { employee: "근로자", independent_contractor: "독립 용역 계약", unknown: "미확인" }[basis.relationship]);
      push("계약 기간 구분", { unknown: "미확인", indefinite: "기간의 정함 없음", fixed: "기간을 정함" }[basis.contractPeriod.type]);
      push("계약 시작일·끝일 (기준 적용 월과 별개)", `${basis.contractPeriod.from ?? "미확인"} / ${basis.contractPeriod.through ?? (basis.contractPeriod.type === "indefinite" ? "정함 없음" : "미확인")}`);
      push("근무시간 구분", { unknown: "미확인", regular: "일반 근무", part_time: "시간제" }[basis.workingTime.type]);
      push("확인한 주 근무시간", basis.workingTime.weeklyHours === null ? "미확인" : `${basis.workingTime.weeklyHours}시간`);
      push("금액 약정 구분", { unknown: "미확인", gross: "세전", net: "실수령 목표" }[basis.amountAgreement.type]);
      push("확인한 약정액 (실제 지급과 별개)", basis.amountAgreement.amountWon === null ? "미확인" : won(basis.amountAgreement.amountWon));
      if (basis.amountAgreement.type === "net" && Object.hasOwn(basis.amountAgreement, "netTargetScope"))
        push("월급 실수령 목표 범위 (추가 상여 목표는 별도)", { regular: "정기 월급 기준 · 성과수당 별도", whole_month: "월 전체 기준 · 성과수당 포함", unknown: "미확인" }[basis.amountAgreement.netTargetScope]);
      push("확인한 소득 구분", { resident_monthly_salary: "거주자의 월급", resident_personal_service: "거주자의 인적용역 사업소득" }[basis.withholding.incomeType] ?? "미확인");
      if (basis.withholding.incomeType === "resident_monthly_salary") {
        push("본인 포함 공제대상 가족 수", basis.withholding.familyCount === null ? "미확인" : `${basis.withholding.familyCount}명`);
        push("공제대상 가족 중 적용 자녀 수", basis.withholding.childCount === null ? "미확인" : `${basis.withholding.childCount}명`);
        push("원천징수 비율", basis.withholding.withholdingPercent === null ? "미확인" : `${basis.withholding.withholdingPercent}%`);
      }
    }
    for (const code of STAFF_INSURANCE_CODES) {
      const { enrollment, basis } = profile.facts[code], label = STAFF_INSURANCE_DEDUCTION_LABELS[code];
      push(`${label} 가입 구분`, enrollments[enrollment]);
      if (["assessed_employee_amount", "payment_remuneration", "exception"].includes(basis.type)
        && (!basis.month || basis.month < from || basis.month > through)) {
        push(`${label} 해당 기간 월별 고지·지급 사실`, "미확인 · 다른 월의 사실을 이월하지 않음"); continue;
      }
      const amount = (name, value) => push(`${label} ${name}`, value === null ? "미확인" : won(value));
      if (basis.type === "ordinary_month" && code === "pension")
        amount(basis.amountType === "decided_standard_monthly_income" ? "공단 결정 기준소득월액" : "공단 결정 소득월액", basis.amountWon);
      else if (basis.type === "ordinary_month" && code === "health") amount("공단 결정 보수월액", basis.remunerationMonthlyWon);
      else if (basis.type === "monthly_average_notice") amount("공단 결정 월평균보수 (실제 지급보수와 별개)", basis.monthlyAverageRemunerationWon);
      else if (basis.type === "assessed_employee_amount") amount(`${basis.month} 개인 고지 직원 부담액`, basis.employeeAmountWon);
      else if (basis.type === "payment_remuneration") {
        amount(`${basis.month} 이번 정기 지급보수`, basis.regularRemunerationWon);
        amount(`${basis.month} 직전 정기 지급 이후 부정기 보수`, basis.irregularRemunerationWon);
        push(`${label} 지급일·직전 정기 지급일`, `${basis.paidOn ?? "미확인"} / ${basis.previousRegularPaidOn ?? "미확인"}`);
        push(`${label} 부정기 보수 범위`, basis.irregularScope === "complete_since_previous_regular_payment" ? "직전 정기 지급 이후 범위 확인" : "미확인");
      } else push(`${label} 계산 기준`, basis.type === "ordinary_month" ? "확인된 통상 월 기준" : "미확인 · 해당 월 적용 사실·고지 확인 필요");
    }
  }
  return rows;
}
export const canPrepareEmployeeDataAccess = request => !!request && request.requestKind === "access"
  && (request.state === "received" || request.state === "reviewed" && request.review?.decision === "proceed")
  && (request.subjectChecked === true || request.identityCheckMode === "store");

export function employeeAccessSelection(input, request) {
  const fromMonth = businessMonth(input?.fromMonth), toMonth = businessMonth(input?.toMonth);
  if (fromMonth.startsWith("0000") || toMonth.startsWith("0000") || fromMonth > toMonth) fail("열람 시작 월과 종료 월을 확인해주세요.");
  if (!Array.isArray(input.groups) || !input.groups.length || new Set(input.groups).size !== input.groups.length
    || input.groups.some(group => !request.groups.includes(group) || !Object.hasOwn(DATA_CASE_GROUPS, group))) fail("접수한 범위 안에서 열람할 자료를 선택해주세요.");
  return { fromMonth, toMonth, groups: [...input.groups].sort() };
}

// Local manager review only. Never return customer/visit identifiers, chart text,
// credentials, other staff records, unconfirmed compensation, or central caches.
export function buildEmployeeDataAccess({ request, actor, staff, operations, sales, visits, careRecords }, rawSelection) {
  if (!canPrepareEmployeeDataAccess(request) || request.storeId !== actor.storeId) fail("현재 접수의 대상·범위를 확인해주세요. 보류·종료한 요청에서는 새 열람본을 만들지 않습니다.", "DATA_ACCESS_REVIEW_REQUIRED");
  const subject = staff.find(row => row.id === request.staffId && row.storeId === actor.storeId);
  if (!subject) fail("대상 직원의 현재 매장 소속을 확인할 수 없습니다. 이전 이름만으로 다른 사람의 자료를 모으지 않습니다.", "DATA_ACCESS_SUBJECT_MISSING");
  const selection = employeeAccessSelection(rawSelection, request), sections = [], sourceVersions = [];
  const section = (group, columns, rows, note, status = "local_scope") => ({ group, title: DATA_CASE_GROUPS[group], columns, rows, note, status });
  if (selection.groups.includes("account")) sections.push(section("account", ["항목", "현재 값"], [
    ["직원 이름", subject.displayName || subject.name || "이름 미등록"], ["역할", roles[subject.role] || "역할 미확인"],
    ["재직 상태", states[subject.employmentState ?? subject.status] || "상태 미확인"],
  ], "현재 매장 PC의 직원 명단입니다. 선택 기간의 과거 계정 변경 이력이나 본사 로그인 정보는 포함하지 않습니다."));
  if (selection.groups.includes("performance")) {
    const localSales = sales.filter(row => row.storeId === actor.storeId), localVisits = visits.filter(row => row.storeId === actor.storeId);
    const validDay = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    if (getActiveSaleRecords(localSales).some(row => (row.responsibleStaffId ?? row.salesStaffId) === subject.id && !validDay(getSaleBusinessDate(row, localSales))))
      fail("대상 직원의 판매 일자가 누락되거나 잘못되어 기간을 구분할 수 없습니다. 판매 원문을 먼저 확인해주세요.", "DATA_ACCESS_SOURCE_INVALID");
    const latestCare = new Map();
    for (const row of careRecords.filter(item => item.storeId === actor.storeId && item.visitId)) {
      const old = latestCare.get(row.visitId);
      if (!old || (row.revision ?? 0) > (old.revision ?? 0) || row.revision === old.revision && String(row.updatedAt ?? "") > String(old.updatedAt ?? "")) latestCare.set(row.visitId, row);
    }
    const localVisitById = new Map(localVisits.map(row => [row.id, row]));
    for (const row of latestCare.values()) {
      if (row.deletedAt || row.status !== "complete" || (row.responsibleStaffId ?? row.therapistId) !== subject.id) continue;
      const visit = localVisitById.get(row.visitId);
      if (visit?.deletedAt) continue;
      const rawDate = visit?.date ?? visit?.createdAt;
      if (!visit || visit.customerId !== row.customerId || !rawDate || !validDay(shopDateKey(rawDate)))
        fail("대상 직원의 완료 관리와 방문 일자를 확인할 수 없습니다. 원문을 먼저 확인해주세요.", "DATA_ACCESS_SOURCE_INVALID");
    }
    const months = [...new Set([...localSales.map(row => getSaleBusinessDate(row, localSales).slice(0, 7)),
      ...localVisits.map(row => row.date || row.createdAt ? shopDateKey(row.date ?? row.createdAt).slice(0, 7) : "")])].filter(month => /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && within(month, selection)).sort();
    const rows = [];
    for (const month of months) {
      const basis = buildSettlementBasis({ storeId: actor.storeId, staffId: subject.id, month, sales, visits, careRecords });
      for (const sale of basis.sales) { rows.push([sale.date, "내부 판매", won(sale.amount)]); sourceVersions.push(["sale", sale.id, sale.revision]); }
      for (const care of basis.care) { rows.push([care.date, "완료 관리 1항목", won(care.amount)]); sourceVersions.push(["care", care.id, care.revision, care.itemIndex]); }
    }
    rows.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    sections.push(section("performance", ["기준 일자", "구분", "금액·저장 당시 기준가"], rows,
      "현재 정정·취소가 반영된 내부 판매와 완료 관리입니다. 판매는 원래 판매일·판매 담당자, 관리는 방문일·실제 담당자 기준이며 서로 합산하지 않습니다. 카드 승인·실제 입금·지급액이 아닙니다. 고객 식별정보·프로그램명·메모·개별 변경 이력은 제외했습니다."));
  }
  if (selection.groups.includes("settlement")) {
    const sheets = operations.filter(row => row.storeId === actor.storeId && row.kind === "staff-settlement" && row.staffId === subject.id && within(row.month, selection))
      .sort((a, b) => a.month.localeCompare(b.month) || a.revision - b.revision);
    const rows = [];
    for (const sheet of sheets) {
      const snapshot = sheet.snapshot;
      if (snapshot?.storeId !== actor.storeId || snapshot.staff?.id !== subject.id || snapshot.month !== sheet.month || sheet.status !== "confirmed_not_paid") fail("확정 정산표의 직원·매장·기간이 맞지 않습니다. 원문을 먼저 확인해주세요.", "DATA_ACCESS_SOURCE_INVALID");
      const terms = normalizeSettlementTerms(snapshot.terms), rules = normalizeSettlementRules(snapshot.rules);
      const calculated = calculateSettlement(terms, rules, snapshot.basis);
      if (Object.keys(calculated).some(field => calculated[field] !== snapshot.calculation?.[field])) fail("확정 정산표의 계산 근거가 맞지 않습니다. 원문을 먼저 확인해주세요.", "DATA_ACCESS_SOURCE_INVALID");
      const version = `${sheet.month} · ${sheet.revision}차${sheet.previousId ? " 정정본" : " 확정본"}`, at = stamp(sheet.confirmedAt);
      for (const [label, value] of [["고정급·고정보수", calculated.fixedPay], ["판매 인센티브", calculated.salesIncentive], ["관리 인센티브", calculated.careIncentive],
        ...terms.allowances.map(line => [`추가 수당 · ${line.label}`, line.amount]), ...settlementDeductionLines(snapshot).map(line => [`공제 · ${line.label}`, line.amount]),
        ...(terms.bonusSettlement || terms.paymentComposition ? [["월 전체 과세 금액", calculated.taxableAmountWon], ["월 전체 순액", calculated.payable],
          ["이미 실제 지급한 순액", calculated.alreadyPaidAmountWon], ["이번 지급 구성 합계", calculated.currentGrossWon],
          ["이번 과세 금액", calculated.currentTaxableWon], ["이번 지급예정액", calculated.currentPayableWon]] : [["최종 지급예정액", calculated.payable]])
      ]) rows.push([version, label, won(value), at]);
      if (terms.paymentComposition) {
        const p = terms.paymentComposition;
        for (const [name, amounts] of [["표 전체", p.whole], ["앞선 실제 지급 포함", p.previous], ["이번 지급 예정", p.current]])
          for (const [label, key] of [["구성 합계", "grossWon"], ["과세 금액", "taxableAmountWon"], ["순액", "paidAmountWon"], ["국세", "nationalTaxWon"], ["지방소득세", "localIncomeTaxWon"]])
            rows.push([version, `${name} · ${label}`, won(amounts[key]), at]);
      }
      if (terms.monthlyNetTarget) {
        const monthly = terms.monthlyNetTarget, scope = monthly.sourceSummary.netTargetScope;
        rows.push([version, "월급 실수령 목표 범위", scope === "regular" ? "정기 월급 · 성과수당 별도" : "월 전체 · 성과수당 포함", at]);
        rows.push([version, "당시 약정 목표 순액 (실제 지급 아님)", won(monthly.sourceSummary.netTargetWon), at]);
        rows.push([version, "목표 범위 계산 순액", won(monthly.calculation.solution.netWon), at]);
        rows.push([version, "계산 후 기본급·고정보수", won(calculated.fixedPay), at]);
        rows.push([version, "성과 포함 월 전체 지급예정액", won(calculated.payable), at]);
      }
      // Explanatory detail of an existing planned deduction: never an extra
      // charge or a conversion to the separately recorded actual payment facts.
      for (const line of terms.deductions) for (const item of line.insuranceItems ?? [])
        rows.push([version, `${terms.bonusSettlement ? "이번 지급 예정" : "표 전체 예정"} 공제 내역 · ${STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance]} · 적용 ${item.coverageMonth} (공제 행 합계에 포함)`, won(item.amountWon), at]);
      // Only the adopted insurance calculation facts are projected. Profile
      // originals, actor IDs, hashes and unrelated pending insurance stay private.
      for (const entry of terms.insurance?.entries ?? []) for (const item of entry.items) {
        const calculated = entry.result.insurances[item.insurance];
        const method = calculated.method === "assessed_employee_amount" ? "직원 개인 고지액"
          : calculated.method === "declared_not_applicable" ? "확인된 가입 대상 아님"
          : calculated.method === "statutory_employer_liability" ? "사용자 부담 법적 기준" : "당시 확인된 보험 계산";
        rows.push([version, `${terms.bonusSettlement ? "이번 지급" : "표 전체"} 예정 공제 계산 근거 · ${STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance]} · 적용 ${item.coverageMonth}`,
          `계산 ${won(calculated.employeeAmountWon)} / 예정 선택 ${won(item.amountWon)} · ${method} · 기준 ${entry.source.profileRevision}차 · 규칙 ${calculated.rule.id}`, at]);
        if (entry.suggestion) {
          const adopted = deriveStaffInsuranceSuggestion(entry.suggestion, entry.result).items.find(v => v.insurance === item.insurance);
          rows.push([version, `이번 지급 예정 선택 · ${STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance]} · 적용 ${entry.coverageMonth}`,
            `${won(adopted.selectedCurrentWon)} · 확인한 앞선 공제 ${won(adopted.confirmedPriorWon)} · 실제 지급·공제 완료 아님`, at]);
        }
      }
      sourceVersions.push(["settlement", sheet.id, sheet.revision]);
    }
    const payments = operations.filter(row => row.storeId === actor.storeId && row.kind === "staff-payment-record" && row.staffId === subject.id && within(row.month, selection))
      .sort((a, b) => a.month.localeCompare(b.month) || a.expectedVersion - b.expectedVersion);
    const paymentHeads = new Map(), paymentNumbers = new Map();
    for (const month of new Set(payments.map(row => row.month))) {
      try {
        for (const [id, row] of validateStaffPaymentHistory(payments.filter(item => item.month === month))) paymentHeads.set(id, row);
      } catch {
        fail("실제 지급 기록의 직원·매장·기간 또는 정정 연결이 맞지 않습니다. 원문을 먼저 확인해주세요.", "DATA_ACCESS_SOURCE_INVALID");
      }
    }
    for (const payment of payments) {
      const source = sheets.find(sheet => sheet.id === payment.reference.settlementId);
      if (!source || canonicalizeJson(buildStaffPaymentReference(source)) !== canonicalizeJson(payment.reference))
        fail("실제 지급 기록이 참조한 확정 정산표가 맞지 않습니다. 원문을 먼저 확인해주세요.", "DATA_ACCESS_SOURCE_INVALID");
      if (!paymentNumbers.has(payment.paymentId)) paymentNumbers.set(payment.paymentId, paymentNumbers.size + 1);
      const current = paymentHeads.get(payment.paymentId)?.id === payment.id;
      const state = `${current ? "현재" : "이전 이력"}${payment.status === "voided" ? " · 기록 취소" : ""}`;
      const version = `${payment.month} · 실제 지급 기록 ${paymentNumbers.get(payment.paymentId)} · ${payment.revision}차 ${state} · 정산 ${payment.reference.settlementRevision}차 참조`;
      const at = stamp(payment.recordedAt), facts = payment.facts;
      rows.push([version, "실제 지급일", facts.paidOn, at]);
      for (const [label, key] of [["실제 지급 구성 합계", "grossWon"], ["실제 과세 금액", "taxableAmountWon"], ["실제 지급액", "paidAmountWon"],
        ["실제 공제 소득세", "nationalTaxWon"], ["실제 공제 지방소득세", "localIncomeTaxWon"]]) rows.push([version, label, won(facts[key]), at]);
      if (Object.hasOwn(facts, "deductionBreakdown")) {
        for (const item of facts.deductionBreakdown.insuranceItems)
          rows.push([version, `실제 공제 ${STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance]} · 적용 ${item.coverageMonth}`, won(item.amountWon), at]);
        rows.push([version, "실제 보험 공제 합계", won(facts.deductionBreakdown.insuranceItems.reduce((sum, item) => sum + item.amountWon, 0)), at]);
        rows.push([version, "실제 기타 공제 합계", won(facts.deductionBreakdown.otherDeductionWon), at]);
      } else rows.push([version, "실제 보험별·기타 공제 내역", "미확인", at]);
      sourceVersions.push(["staff-payment-record", payment.id, payment.revision]);
    }
    const profiles = staffInsuranceProfileHistory(operations, actor.storeId, subject.id)
      .filter(profile => staffInsuranceProfileIntersects(profile, selection.fromMonth, selection.toMonth));
    for (const profile of profiles) {
      rows.push(...insuranceProfileAccessRows(profile, selection));
      sourceVersions.push(["staff-insurance-profile", profile.id, profile.revision, profile.effectivePeriods, profile.cleanupOperationId]);
    }
    sections.push(section("settlement", ["정산 월·버전", "항목", payments.length || profiles.length ? "금액·기록 내용" : "금액", payments.length || profiles.length ? "확정·기록 시각" : "확정 시각"], rows,
      (payments.length
        ? "선택한 정산 월의 확정본·정정본과 매장관리자가 입력한 실제 지급·공제 기록의 모든 이력을 표시합니다. 같은 지급 기록의 이전 이력·취소 이력을 합산하지 마세요. 기간은 참조한 정산 월 기준이며 실제 지급 월과 다를 수 있습니다. 보험별 적용 월은 참조 정산 월이나 지급일과 구분합니다. 내역이 없는 보험·기타 공제는 미확인이며 0원으로 추정하지 않습니다. 지급예정액과 실제 기록은 별개이며 은행 이체·세금 신고 확인이나 공식 급여명세서가 아닙니다. 기록된 보험 공제는 적법한 산식·공단 납부 확인이 아닙니다. 미확정 초안·정정/취소 사유·고객별 근거는 제외했습니다. 추가 수당·공제 항목명은 제공 전 다른 사람의 정보가 없는지 확인해주세요."
        : "선택 월의 확정본과 정정본을 모두 표시합니다. 서로 더하지 마세요. 미확정 초안·정정 사유·고객별 근거는 제외했으며 실제 지급·세금 신고·공식 급여명세서가 아닙니다. 추가 수당·공제 항목명은 직접 입력된 문구이므로 제공 전 다른 사람의 정보가 없는지 확인해주세요.")
        + (profiles.length ? " 직원 보험 기준의 선택한 적용 기간과 이전 수정 이력도 포함합니다. 저장한 고용·급여 기준이 있을 때는 계약 관계·기간·시간·세전 또는 실수령 약정·확인한 소득 사실을 구분해 표시합니다. 이 사실만으로 법적 신분·보험 가입·세율을 자동 판정하지 않습니다. 계약 고정급 기본값·약정액·공단 결정 기준액·월별 고지·지급보수 사실은 서로 다릅니다. 기존 정산표를 변경하거나 실제 지급·공제·납부·신고를 확인한 결과가 아닙니다." : "")));
  }
  if (selection.groups.includes("receipts")) sections.push(section("receipts", [], [],
    "직원 개인의 안내 읽음·중앙 접속 이력은 이 PC 열람본에서 수집하지 않았습니다. ‘자료 없음’이 아닙니다. 기존 안내 문서의 읽음 확인과 해당 보관처에서 별도 확인·처리해야 합니다.", "not_collected"));
  return { schema: EMPLOYEE_ACCESS_SCHEMA, caseId: request.id, caseRevision: request.revision, storeId: actor.storeId,
    subject: { id: subject.id, name: subject.displayName || subject.name || "이름 미등록" }, selection, sections, sourceVersions,
    limits: ["이 매장 PC의 선택 범위만 모은 열람용 사본입니다. 전체 개인정보 제공·백업·복구 완료를 의미하지 않습니다.",
      "고객 차트·고객번호·연락처·PIN·비밀번호·다른 직원의 자료와 본사 서버 원문·보관 사본은 포함하지 않습니다.",
      "파일은 암호화되지 않습니다. 저장 위치와 전달 상대를 직접 확인하고 별도 보관 정책에 따라 관리해주세요.",
      "파일 준비·관리 위치 저장과 요청자에게 실제 제공한 사실은 다릅니다. 전달은 매장관리자가 직접합니다."] };
}

export function employeeDataAccessText(document, generatedAt) {
  const lines = ["바디컨디셔너 · 직원자료 열람본", `대상: ${document.subject.name}`, `${document.centralBusinessReads ? "자료 조회 기간" : "실적·정산 기간"}: ${document.selection.fromMonth} ~ ${document.selection.toMonth}`, `준비 시각: ${stamp(generatedAt)}`, ""];
  for (const part of document.sections) {
    lines.push(`■ ${part.title}`, part.note);
    if (part.status !== "not_collected") {
      lines.push(part.columns.join(" | "));
      lines.push(...(part.rows.length ? part.rows.map(row => row.map(value => text(value).replace(/[\r\n\t]/g, " ")).join(" | ")) : [employeeAccessEmptyText(part)]));
    }
    lines.push("");
  }
  lines.push("■ 범위와 주의사항", ...document.limits);
  return lines.join("\r\n");
}

export const employeeAccessEmptyText = part => part.status === "central_notices"
  ? "선택 기간에 현재 연결된 해당 직원의 중앙 안내 읽음 기록이 없습니다. 중앙 접속 이력 등 다른 자료까지 확인한 결과는 아닙니다."
  : ["central_business_reads", "central_notices_and_business_reads"].includes(part.status)
  ? "선택 기간에 현재 연결된 해당 직원의 선택한 중앙 기록을 찾지 못했습니다. 다른 업무 이력·보관 사본까지 확인한 결과는 아닙니다."
  : "선택한 PC 범위·기간에서 해당 기록을 찾지 못했습니다. 다른 보관처까지 확인한 결과는 아닙니다.";

export function withEmployeeNoticeAccess(document, centralNotices) {
  const { history } = centralNotices;
  const rows = [...history.items].sort((a, b) => a.receipt.receivedAt.localeCompare(b.receipt.receivedAt) || a.receipt.documentId.localeCompare(b.receipt.documentId))
    .map(item => [item.title, `${item.receipt.revision}차`, stamp(item.publishedAt), stamp(item.receipt.receivedAt), item.receipt.name]);
  return { ...document, centralNotices, sections: document.sections.map(part => part.group === "receipts" ? { ...part,
    status: "central_notices", title: "중앙 안내문 읽음 기록", columns: ["안내 제목", "버전", "게시 시각", "읽음 시각", "당시 이름"], rows,
    note: "현재 연결된 해당 직원의 안내문 버전별 읽음 기록입니다. 선택 기간은 한국 시간의 읽음 날짜 기준입니다. 퇴사·이름 변경 전 원문을 유지하며, 읽음은 동의가 아닙니다. 중앙 로그인·접속 이력은 수집하지 않았습니다. 제목에 다른 사람의 정보가 없는지 검토해주세요." } : part),
    limits: ["선택한 매장 PC 자료와 별도로 조회한 해당 직원의 중앙 안내 읽음 기록입니다. 전체 개인정보 제공·백업·복구 완료를 의미하지 않습니다.",
      "고객자료·PIN·비밀번호·다른 직원의 자료·안내문 본문·중앙 로그인 및 접속 이력·보관 사본은 포함하지 않습니다.", ...document.limits.slice(2)] };
}

export function withEmployeeBusinessReadAccess(document, centralBusinessReads) {
  const notices = document.centralNotices?.history.items ?? [];
  const rows = [...notices].sort((a, b) => a.receipt.receivedAt.localeCompare(b.receipt.receivedAt) || a.receipt.hash.localeCompare(b.receipt.hash))
    .map(item => ["안내문 읽음", stamp(item.receipt.receivedAt), item.title, `${item.receipt.revision}차`, `${item.receipt.name} · ${stamp(item.publishedAt)} 게시`]);
  for (const item of [...centralBusinessReads.history.items].sort((a, b) => a.at.localeCompare(b.at) || a.keyHash.localeCompare(b.keyHash))) {
    for (const record of item.records) rows.push([item.action === "closes.list" ? "일별 마감 조회" : "월별 보고 조회", stamp(item.at), record.period,
      `${record.revision}차${record.cleanupRevision ? ` · 당시 직원 연결 정리 ${record.cleanupRevision}차` : ""}`,
      [record.asStaff && "실적 직원", record.asConfirmer && "마감 확정·정정자"].filter(Boolean).join(" · ")]);
  }
  const hasNotices = !!document.centralNotices;
  return { ...document, centralBusinessReads, sections: document.sections.map(part => part.group === "receipts" ? { ...part,
    status: hasNotices ? "central_notices_and_business_reads" : "central_business_reads",
    title: hasNotices ? "중앙 안내문 읽음·실적 조회 기록" : "중앙 실적 조회 기록",
    columns: ["기록 종류", "기록 시각", "대상 자료·기간", "자료 버전", "직원과의 관계"], rows,
    note: `현재 연결된 해당 직원의 ${hasNotices ? "안내문 읽음과 " : ""}일별·월별 실적 조회 기록입니다. 조회 기록의 기간은 한국 시간의 조회 발생 월이며 대상 실적의 일자·월과 다릅니다. 조회 시각은 서버가 응답을 준비한 때로, 실제 화면 열람이나 수신 완료를 뜻하지 않습니다.${hasNotices ? " 안내문 읽음은 동의가 아닙니다. 제목에 다른 사람의 정보가 없는지 검토해주세요." : " 안내문 읽음 기록은 선택하지 않아 수집하지 않았습니다."}` } : part),
    limits: ["선택한 매장 PC 자료와 해당 직원에 대해 별도로 조회한 중앙 기록입니다. 전체 개인정보 제공·백업·복구 완료를 의미하지 않습니다.",
      "고객자료·PIN·비밀번호·다른 직원의 자료·본사 수행자 계정/접속정보·중앙 로그인 이력·보관 사본은 포함하지 않습니다.", ...document.limits.slice(2)] };
}
