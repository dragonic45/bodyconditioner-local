import { STORE_RELEASE_POLICY } from './storeReleasePolicy.js';

// Shared product descriptions, not an entitlement or an authorization decision.
// Only confirmed phase-3 assignments belong here. Role/store/safety checks and
// development access remain independent; unassigned features have no fallback.
const definitions = [
  { id: "free", name: "무료 기본형", lead: "고객 관리와 기본 차팅", priceLabel: "무료 · 기간 제한 없음", groups: [
    { label: "고객 기본정보 등록·조회", featureIds: ["customer-management", "customer-basic-create", "customer-basic-read", "intake-create"] },
    { label: "글 차팅 작성·수정", featureIds: ["text-charts", "text-chart-create", "text-chart-edit", "chart-create", "care-record-create"] },
    { label: "그림 차팅", featureIds: ["image-charts"] },
  ] },
  { id: "light", name: "라이트", lead: "급여와 휴대폰 차팅", groups: [
    { label: "급여·세금·보험 계산", featureIds: ["payroll-calculation", "tax-calculation", "insurance-calculation", "staff-payment-record", "staff-settlement-confirm"] },
    { label: "새 급여 명세서 작성", featureIds: ["payroll-statement-create", "staff-pay-statement-file"] },
    { label: "허용된 휴대폰의 고객 관리·글/그림 차팅·실무 연동", featureIds: ["mobile-customer-work", "mobile-chart-work", "mobile-work-sync"] },
  ], note: "직원의 역할·매장 권한 안에서 이용합니다. 급여·세무 원문은 PC에서만 다룹니다." },
  { id: "middle1", name: "미들1", lead: "예약과 이용혜택", groups: [
    { label: "로컬 예약", featureIds: ["local-appointments", "basic-program-setup", "appointment-create"] },
    { label: "기본 이용혜택", featureIds: ["basic-benefits", "local-benefit-register", "local-benefit-use", "local-benefit-correct", "benefit-account-register", "benefit-adjustment-post", "bundle-purchase-register"] },
    { label: "휴대폰 예약 조회·등록·수정·취소와 위젯 조회", featureIds: ["mobile-appointments-read", "widget-appointments-read", "mobile-appointments-create", "mobile-appointments-update", "mobile-appointments-cancel"] },
    { label: "휴대폰 이용혜택 업무", featureIds: ["mobile-benefit-work"] },
  ], note: "라이트의 휴대폰 업무에 예약·이용혜택 기능을 더하며, 직원의 역할·매장 권한을 따릅니다." },
  { id: "middle2", name: "미들2", lead: "매출과 기간별 집계", groups: [
    { label: "프로그램 소개 문구 AI", featureIds: ["program-copy-ai"] },
    { label: "사주 AI 해설", featureIds: ["saju-ai"] },
    { label: "현재 기간(월·분기·연간) 합계·건수·고객 수·평균", featureIds: ["basic-sales", "current-period-sales-total", "current-period-sales-count", "current-period-customer-count", "current-period-sales-average"] },
    { label: "날짜별 금액", featureIds: ["date-sales-amounts"] },
  ] },
  { id: "middle3", name: "미들3", lead: "상품 구성과 상세 분석", groups: [
    { label: "고급 결합상품 구성", featureIds: ["advanced-product-bundles", "program-bundle-save"] },
    { label: "관리사·프로그램별 분석", featureIds: ["therapist-analysis", "program-analysis"] },
    { label: "상세 보고 · 전년·직전 비교와 증감·추이", featureIds: ["detailed-reports", "year-over-year-analysis", "previous-period-analysis", "period-change-analysis", "period-trend-analysis"] },
    { label: "매장 전체 신규·재방문·제안 전환·재등록 분석", featureIds: ["store-new-returning-customer-analysis", "store-proposal-conversion-analysis", "store-reregistration-analysis"] },
    { label: "고객별·집중 후보 분석", featureIds: ["customer-level-analysis", "focus-candidate-analysis"] },
  ] },
  { id: "hard", name: "하드", lead: "비교와 운영 제안", groups: [
    { label: "지역 가격·수요 비교", featureIds: ["regional-price-comparison", "regional-demand-comparison"] },
    { label: "목표 관리", featureIds: ["goals"] },
    { label: "공개 시장자료 기반 운영 제안", featureIds: ["public-market-operating-advice"] },
  ], note: "외부 유료 자료·AI의 실제 제공 범위와 비용 조건은 미정입니다. 상품 등급이 본사 권한을 부여하지 않습니다." },
];

// Display items and feature assignments come from the same groups, without a
// second feature-to-tier table for a central service or another app to maintain.
export const STORE_PLANS = Object.freeze(definitions.map(({ groups, ...plan }) => Object.freeze({
  ...plan,
  groups: Object.freeze(groups.map(group => Object.freeze({ ...group, featureIds: Object.freeze(group.featureIds),
    ...(group.undecidedPlanIds ? { undecidedPlanIds: Object.freeze(group.undecidedPlanIds) } : {}) }))),
  items: Object.freeze(groups.map(group => group.label)),
  featureIds: Object.freeze(groups.flatMap(group => group.featureIds)),
})));

// These protections have no minimum product tier. Keeping an authored outbox or
// fulfilling an existing benefit does not grant new mobile work after downgrade.
// Security updates also remain separate from paid practical synchronization.
// Prior-appointment completion requires evidence that the booking preceded the
// confirmed subscription/trial end. It grants neither new bookings nor a grace
// period, and never replaces the current role/store/data-protection checks.
export const STORE_COMMON_PROTECTIONS = Object.freeze([
  { id: "records", text: "기록 조회·반출과 기본 복구를 보호합니다.", featureIds: [
    "records-read", "records-export", "basic-recovery", "authored-mobile-outbox-preserve", "authored-mobile-outbox-recover", "authored-mobile-outbox-deliver",
  ] },
  { id: "existing-benefits", text: "이미 판매한 이용권의 이행·정정을 보존합니다.", featureIds: [
    "existing-benefits-fulfill", "existing-benefits-correct", "benefit-ledger-preserve",
  ] },
  { id: "prior-appointments", text: "확인된 구독·체험 종료 전에 잡힌 일반 예약의 관리·차팅 마무리를 보호합니다.", featureIds: [
    "pre-end-appointment-management", "pre-end-appointment-chart-completion",
  ] },
  { id: "authority-and-data", text: "직원의 역할·매장 권한과 자료 보호는 상품과 별도로 적용합니다.", featureIds: [
    "staff-store-authority", "data-encryption", "device-enrollment", "staff-revocation", "subscription-status-refresh",
  ] },
].map(protection => Object.freeze({ ...protection, featureIds: Object.freeze(protection.featureIds) })));

const plansById = new Map(STORE_PLANS.map(plan => [plan.id, plan]));
const minimumByFeature = new Map(STORE_PLANS.flatMap(plan => plan.featureIds.map(featureId => [featureId, plan.id])));
const undecidedByFeature = new Map(STORE_PLANS.flatMap(plan => plan.groups.flatMap(group =>
  group.featureIds.map(featureId => [featureId, group.undecidedPlanIds ?? []]))));

export function getStorePlan(planId) {
  return plansById.get(planId) ?? null;
}

export function getMinimumStorePlanForFeature(featureId) {
  return minimumByFeature.get(featureId) ?? null;
}

export function getIncludedStorePlans(planId) {
  const plan = getStorePlan(planId);
  return plan ? Object.freeze(STORE_PLANS.slice(0, STORE_PLANS.indexOf(plan) + 1)) : null;
}

export function getIncludedStorePlanFeatures(planId) {
  const included = getIncludedStorePlans(planId);
  return included ? Object.freeze(included.flatMap(plan => plan.featureIds)) : null;
}

// true/false describe only a confirmed product inclusion. null means an unknown
// product or an unassigned feature, not a default tier or a new business ban.
// Common protections are deliberately queried from STORE_COMMON_PROTECTIONS.
export function storePlanIncludesFeature(planId, featureId) {
  const plan = getStorePlan(planId), minimum = getStorePlan(getMinimumStorePlanForFeature(featureId));
  if (undecidedByFeature.get(featureId)?.includes(planId)) return null;
  return plan && minimum ? STORE_PLANS.indexOf(plan) >= STORE_PLANS.indexOf(minimum) : null;
}

// The catalog above remains historical data. Current feature access follows
// the owner policy; it never supplies identity, store scope, or a staff role.
export function storePlanFeatureAccess(planId, featureId) {
  if (!getStorePlan(planId) || !getMinimumStorePlanForFeature(featureId)) return null;
  return !STORE_RELEASE_POLICY.featureTiersEnabled || storePlanIncludesFeature(planId, featureId);
}
