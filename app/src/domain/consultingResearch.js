import { shopDateKey } from "../shopDate.js";

export const RESEARCH_MIN_DATE = Object.freeze({ trend: "2016-01-01", shopping: "2017-08-01" });
export const RESEARCH_TIME_UNITS = Object.freeze({ date: "일간", week: "주간", month: "월간" });
const fail = code => { throw Object.assign(new Error(code), { code }); };
export const researchDateValid = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

// Only period controls cross this boundary. Keywords/categories/URLs/keys stay
// in the operator-approved server plan and cannot be supplied by a chart.
export function validateResearchPeriod(period, { kind, today } = {}) {
  if (!period || Array.isArray(period) || Object.keys(period).sort().join() !== "endDate,startDate,timeUnit"
    || !researchDateValid(period.startDate) || !researchDateValid(period.endDate)
    || period.startDate > period.endDate || !Object.hasOwn(RESEARCH_TIME_UNITS, period.timeUnit)) fail("NAVER_PERIOD_INVALID");
  if (kind !== undefined && (!Object.hasOwn(RESEARCH_MIN_DATE, kind) || period.startDate < RESEARCH_MIN_DATE[kind])) fail("NAVER_PERIOD_INVALID");
  if (today !== undefined && (!researchDateValid(today) || period.endDate > today)) fail("NAVER_PERIOD_INVALID");
  return { startDate: period.startDate, endDate: period.endDate, timeUnit: period.timeUnit };
}

export function researchPlanWithPeriod(plan, period, today = shopDateKey()) {
  if (period !== undefined) return { ...plan, ...validateResearchPeriod(period, { kind: plan.kind, today }) };
  if (Object.hasOwn(RESEARCH_MIN_DATE, plan.kind)) validateResearchPeriod({ startDate: plan.startDate, endDate: plan.endDate, timeUnit: plan.timeUnit }, { kind: plan.kind, today });
  return { ...plan };
}

export function researchPeriodLabel(result) {
  const p = result.conditions;
  return p?.startDate && p?.endDate ? `${p.startDate} ~ ${p.endDate} · ${RESEARCH_TIME_UNITS[p.timeUnit] ?? p.timeUnit}` : "조회 시점의 공개 검색 결과";
}

export function researchErrorText(error) {
  return ({ NAVER_PERIOD_INVALID: "조회 시작일·종료일과 집계 단위를 확인해주세요. 미래 날짜는 조회할 수 없습니다.",
    NAVER_PUBLIC_PLAN_REQUIRED: "승인된 조사 주제를 다시 선택해주세요. 고객 기록은 검색어로 보내지 않습니다.",
    NAVER_PERIOD_RESPONSE_MISMATCH: "선택한 기간과 다른 응답입니다. 기존 자료는 유지했습니다. 서버 버전과 조회 조건을 확인해주세요.",
    NAVER_SERVER_KEY_REQUIRED: "본사 서버에 API 연결 준비가 필요합니다. 기존 보관 자료는 확인할 수 있습니다.",
    NAVER_COST_REVIEW_REQUIRED: "무료 사용 승인 기간을 확인해야 합니다. 추가 조회나 유료 전환은 하지 않았습니다.",
    NAVER_DAILY_LIMIT: "오늘의 조회 한도에 도달했습니다. 보관된 결과를 확인하거나 다음 날 다시 조회해주세요.",
    NAVER_RETRY_LATER: "외부 서비스의 재시도 대기 중입니다. 기존 결과는 그대로 보관되어 있습니다.",
    NAVER_LIMIT_REACHED: "외부 서비스가 조회 한도를 알렸습니다. 잠시 후 다시 시도해주세요.",
    NAVER_AUTH_FAILED: "서버의 API 인증을 확인해야 합니다. 키를 대화나 화면 메모에 입력하지 마세요.",
    NAVER_RESPONSE_INVALID: "조회 결과 형식을 확인하지 못했습니다. 기존 결과는 그대로 보관되어 있습니다.",
    NAVER_CONNECTION_FAILED: "조사 서비스에 연결하지 못했습니다. 기존 결과는 그대로 보관되어 있습니다.",
    NAVER_REQUEST_FAILED: "외부 조사를 완료하지 못했습니다. 기존 결과는 그대로 보관되어 있습니다." })[error?.code] ?? null;
}
