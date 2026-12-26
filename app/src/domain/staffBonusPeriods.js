import { calculateSameMonthBonusPeriodMonths } from "./staffBonusWithholding.js";

export const STAFF_BONUS_PERIODS_SCHEMA = "BC-STAFF-BONUS-PERIODS-1";
export const STAFF_BONUS_PERIOD_RULE = Object.freeze({
  id: "kr-regular-bonus-period-calendar-20261003", verifiedOn: "2026-10-03",
  calendarInterpretation: "statutory_calendar_inferred_for_declared_inclusive_midnight_to_end_of_day",
  sources: Object.freeze({
    basicTaxPeriod: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=289999&joNo=0004&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
    civilPeriod: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=284415&joNo=0155&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
    civilFirstDay: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=284415&joNo=0157&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
    civilLastDay: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=284415&joNo=0159&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
    civilCalendarMonths: "https://www.law.go.kr/LSW/lsSideInfoP.do?lsiSeq=284415&joNo=0160&joBrNo=00&docCls=jo&urlMode=lsScJoRltInfoR",
    bonusPeriod: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=280405&efYd=20260701",
    bonusSameMonth: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=290841&efYd=20261001",
    officialExample: "https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7862&mi=6426",
  }),
});
const fail = message => { throw Object.assign(new Error(message), { code: "BONUS_PERIOD_INPUT_INVALID" }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validDate = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && value.slice(0, 4) !== "0000"
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const validMonth = value => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value.slice(0, 4) !== "0000";
const monthNumber = value => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7)) - 1;
const monthText = number => `${String(Math.floor(number / 12)).padStart(4, "0")}-${String(number % 12 + 1).padStart(2, "0")}`;
const utc = (year, month, day) => { const value = new Date(0); value.setUTCFullYear(year, month - 1, day); return value; };
const lastDay = month => { const [year, number] = month.split("-").map(Number); return utc(year, number + 1, 0).getUTCDate(); };
const monthEnd = month => `${month}-${String(lastDay(month)).padStart(2, "0")}`;
const wholePeriod = (fromMonth, throughMonth) => ({ from: `${fromMonth}-01`, through: monthEnd(throughMonth), meaning: "whole_calendar_months" });

function specifiedPeriod(value = { state: "unknown" }) {
  if (exact(value, ["state"]) && ["none", "unknown"].includes(value.state)) return { ...value };
  if (exact(value, ["state", "unit"]) && value.state === "specified" && value.unit === "unknown") return { ...value };
  if (value?.state === "specified" && value.unit === "month" && exact(value, ["state", "unit", "fromMonth", "throughMonth"])
    && validMonth(value.fromMonth) && validMonth(value.throughMonth) && value.fromMonth <= value.throughMonth) return { ...value };
  if (value?.state === "specified" && value.unit === "inclusive_day" && exact(value, ["state", "unit", "from", "through"])
    && validDate(value.from) && validDate(value.through) && value.from <= value.through) return { ...value };
  fail("지정한 지급대상기간의 단위와 시작·종료를 확인해주세요. 날짜 의미를 추측하지 않습니다.");
}
function previousBonus(value = { state: "unknown" }, paymentMonth) {
  if (exact(value, ["state"]) && ["none_in_payment_year", "unknown"].includes(value.state)) return { ...value };
  if (exact(value, ["state", "paidOn"]) && value.state === "known" && validDate(value.paidOn)
    && (!paymentMonth || value.paidOn.slice(0, 4) === paymentMonth.slice(0, 4) && value.paidOn.slice(0, 7) < paymentMonth)) return { ...value };
  fail("이전 상여는 해당 연도에서 이번 지급월 이전의 마지막 실제 지급일이어야 합니다.");
}

// Civil Act calendar periods are measured from the original starting day.
// Each n-month deadline is the corresponding day minus one; a missing day
// expires at that month's end. A clamped deadline never becomes a new start.
function inclusiveCalendar(from, through) {
  const startMonth = from.slice(0, 7), startDay = Number(from.slice(8)), end = Date.parse(`${through}T00:00:00Z`);
  const deadline = count => {
    const month = monthText(monthNumber(startMonth) + count), maximum = lastDay(month);
    const [year, number] = month.split("-").map(Number), at = utc(year, number, Math.min(startDay, maximum));
    return at.getTime() - (startDay <= maximum ? 86_400_000 : 0);
  };
  const difference = monthNumber(through) - monthNumber(from);
  let calendarFullMonths = Math.max(0, difference - 1);
  while (calendarFullMonths < difference + 1 && deadline(calendarFullMonths + 1) <= end) calendarFullMonths++;
  const hasPartialMonth = deadline(calendarFullMonths) !== end;
  return { calendarFullMonths, hasPartialMonth, originalMonthCount: calendarFullMonths + Number(hasPartialMonth) };
}

function deriveItem(item, paymentMonth, prior) {
  const supplied = item.specifiedPeriod;
  let rule = null, appliedPeriod = null, measured = null, missing = [];
  const endingMonth = supplied.unit === "month" ? supplied.throughMonth : supplied.unit === "inclusive_day" ? supplied.through.slice(0, 7) : null;
  if (supplied.state === "unknown") missing.push("specifiedPeriod");
  else if (supplied.state === "specified" && supplied.unit === "unknown") missing.push("specifiedPeriod.unit");
  else if (supplied.state === "specified" && endingMonth === paymentMonth) {
    rule = "specified_period_ending_in_payment_month";
    if (supplied.unit === "month") {
      const count = monthNumber(supplied.throughMonth) - monthNumber(supplied.fromMonth) + 1;
      appliedPeriod = wholePeriod(supplied.fromMonth, supplied.throughMonth);
      measured = { calendarFullMonths: count, hasPartialMonth: false, originalMonthCount: count };
    } else {
      appliedPeriod = { from: supplied.from, through: supplied.through,
        meaning: supplied.from.endsWith("-01") && supplied.through === monthEnd(endingMonth)
          ? "whole_calendar_months" : "inclusive_midnight_to_end_of_day" };
      measured = inclusiveCalendar(supplied.from, supplied.through);
    }
  } else {
    if (prior.state === "unknown") missing.push("previousBonusBeforeMonth");
    else {
      const first = prior.state === "none_in_payment_year";
      const fromMonth = first ? `${paymentMonth.slice(0, 4)}-01` : monthText(monthNumber(prior.paidOn) + 1);
      rule = first ? "no_period_first_bonus_in_payment_year" : "no_period_after_prior_bonus_month";
      appliedPeriod = wholePeriod(fromMonth, paymentMonth);
      const count = monthNumber(paymentMonth) - monthNumber(fromMonth) + 1;
      measured = { calendarFullMonths: count, hasPartialMonth: false, originalMonthCount: count };
    }
  }
  return { paymentId: item.paymentId, paidOn: item.paidOn, specifiedPeriod: { ...supplied }, status: measured ? "ready" : "pending",
    rule, specifiedPeriodIgnored: supplied.state === "specified" && !!endingMonth && endingMonth !== paymentMonth,
    appliedPeriod, calendarFullMonths: measured?.calendarFullMonths ?? null, hasPartialMonth: measured?.hasPartialMonth ?? null,
    originalMonthCount: measured?.originalMonthCount ?? null, periodMonthCount: measured ? Math.min(12, measured.originalMonthCount) : null,
    capped: measured ? measured.originalMonthCount > 12 : null, missing };
}

export function deriveStaffBonusPeriods(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Reflect.ownKeys(input).some(key => !["sameMonthBonuses", "previousBonusBeforeMonth"].includes(key))) fail("상여 기간 산출에 필요한 실제 사실을 확인해주세요.");
  const scope = input.sameMonthBonuses ?? { state: "unknown", items: [] };
  if (!exact(scope, ["state", "items"]) || !["complete", "unknown"].includes(scope.state) || !Array.isArray(scope.items))
    fail("같은 지급월의 전체 상여 목록과 확인 범위를 구분해주세요.");
  const ids = new Set(); let paymentMonth = null;
  const supplied = Array.from(scope.items, item => {
    if (!exact(item, ["paymentId", "paidOn", "specifiedPeriod"]) || typeof item.paymentId !== "string" || !item.paymentId.trim()
      || item.paymentId.length > 1024 || /[\u0000-\u001f\u007f]/.test(item.paymentId) || ids.has(item.paymentId) || !validDate(item.paidOn))
      fail("상여 건의 식별과 실제 지급일을 중복 없이 확인해주세요.");
    const month = item.paidOn.slice(0, 7);
    if (paymentMonth && month !== paymentMonth) fail("같은 지급 연월의 상여만 하나의 목록으로 묶어주세요.");
    paymentMonth = month; ids.add(item.paymentId);
    return { paymentId: item.paymentId, paidOn: item.paidOn, specifiedPeriod: specifiedPeriod(item.specifiedPeriod) };
  });
  const prior = previousBonus(input.previousBonusBeforeMonth, paymentMonth), items = supplied.map(item => deriveItem(item, paymentMonth, prior));
  const missing = [...new Set([...(scope.state === "unknown" ? ["sameMonthBonuses.scope"] : []), ...(!items.length ? ["sameMonthBonuses.items"] : []),
    ...items.flatMap((item, index) => item.missing.map(field => `sameMonthBonuses.items[${index}].${field}`))])];
  let periodMonthCount = null, averageMonthFraction = null, aggregationRule = null;
  const reviewReasons = [];
  if (!missing.length) {
    const identical = items.every(item => ["from", "through", "meaning"].every(key => item.appliedPeriod[key] === items[0].appliedPeriod[key]));
    if (items.length === 1 || identical) {
      periodMonthCount = items[0].periodMonthCount;
      aggregationRule = items.length === 1 ? "single_period" : "same_applied_period";
    } else {
      if (items.some(item => item.originalMonthCount > 12)) reviewReasons.push("different_periods_12_month_cap_order_unconfirmed");
      if (items.some(item => item.hasPartialMonth)) reviewReasons.push("different_periods_partial_month_rounding_unconfirmed");
      if (!reviewReasons.length) {
        const averaged = calculateSameMonthBonusPeriodMonths(items.map(item => item.originalMonthCount));
        periodMonthCount = averaged.periodMonthCount; averageMonthFraction = averaged.averageMonthFraction;
        aggregationRule = "mean_different_whole_month_periods";
      }
    }
  }
  return { schema: STAFF_BONUS_PERIODS_SCHEMA, status: periodMonthCount === null ? "pending" : "ready", paymentMonth,
    sameMonthScope: scope.state, previousBonusBeforeMonth: prior, items, periodMonthCount, averageMonthFraction, aggregationRule,
    missing, reviewReasons, maxPeriodMonths: 12, regularWageAllocation: "unconfirmed", wagePeriodCompleteness: "unconfirmed",
    alreadyWithheldBonusAdjustment: "not_calculated", resultMeaning: "bonus_period_month_count_only", rule: STAFF_BONUS_PERIOD_RULE };
}
