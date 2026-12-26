import { isStoreManagerActor } from "./domain/masterStoreAccess.js";
import { PUBLIC_DISTRIBUTION } from './domain/appEdition.js';
import { STORE_RELEASE_POLICY, STORE_COMMERCIALIZATION_PAUSED_MESSAGE, assertStoreReleaseSubscriptionAction, assertStoreReleaseTrialAction } from "./domain/storeReleasePolicy.js";
import { FreeLightStoreGuide } from "./FreeLightStoreGuide.jsx";
import { useEffect, useRef, useState } from "react";
import { formatStoreTrialTime, STORE_TRIAL_DURATION_MS } from "./domain/storeTrial.js";
import { validateStoreUsageView, storeUsageState, storeDeviceUsageDisplayState, storeSubscriptionStatusDisplayState } from "./domain/storeUsage.js";
import { validateStoreSubscriptionView, validateStoreSubscriptionRefund, validateStoreSubscriptionRequest, formatStorePaymentCardSummary } from "./domain/storeSubscription.js";
import { beginStorePaymentMethodChange, createStorePaymentMethodChangeFlow, runStorePaymentMethodChange, storePaymentMethodChangeFailure } from "./domain/storePaymentMethodChangeUi.js";
import { STORE_PLANS as plans, STORE_COMMON_PROTECTIONS, getIncludedStorePlans } from "./domain/storePlans.js";
import "./storeTrialGuide.css";

const freeOfferLabel = STORE_RELEASE_POLICY.subscriptionsEnabled ? "무료 기본형" : "라이트 무료";
const features = items => <ul className="trial-feature-list">{items.map(item => <li key={item}>{item}</li>)}</ul>;
const included = index => <div className="trial-included-groups">{getIncludedStorePlans(plans[index].id).map(plan => <div key={plan.id}><h4>{plan.name}</h4>{features(plan.items)}</div>)}</div>;
const time = value => <time dateTime={value}>{formatStoreTrialTime(value)}</time>;
function Period({ trial }) {
  return <><dl className="trial-period"><div><dt>체험 시작</dt><dd>{time(trial.startedAt)}</dd></div><div><dt>체험 종료</dt><dd>{time(trial.endsAt)}</dd></div></dl><p className="trial-note">시작 시각부터 30일(720시간) · 한국시간(UTC+9)</p></>;
}
function errorText(error, start) {
  const code = error?.code ?? error?.message;
  if (code === "HQ_AUTHORITY_LINK_REQUIRED" || code === "HQ_DIRECTORY_NOT_CONFIGURED") return "매장 PC의 중앙 매장 연결을 먼저 확인해주세요. 준비가 끝난 뒤 이 화면에서 다시 확인할 수 있습니다.";
  if (/DIRECTOR_REQUIRED|AUTHORITY_CHANGED|SESSION_CHANGED|AUTH_REQUIRED|SCOPE_CHANGED|ROLE_NOT_ALLOWED/.test(code ?? "")) return "현재 매장관리자와 매장 연결을 확인할 수 없습니다. 로그인과 연결 상태를 확인한 뒤 다시 열어주세요.";
  if (code === "HQ_STORE_TRIAL_STALE") return "이전에 확인한 체험 이력과 중앙 응답이 다릅니다. 마지막 확인 기간을 보존했습니다. 매장 연결을 확인해주세요.";
  return start ? "시작 결과를 받지 못했습니다. 이미 시작되었을 수 있으니 ‘상태 다시 확인’으로 최초 기간을 확인해주세요." : "지금 중앙 상태를 확인하지 못했습니다. 연결이 돌아오면 다시 확인해주세요.";
}

const policyLabels = {
  configured: "한도 설정됨",
  not_configured: "한도 미설정",
  not_recorded: "한도 기록 없음",
  not_applicable: "한도 적용 제외",
  legacy_proof: "이전 이용권",
  unavailable: "확인 안 됨",
  scope_unknown: "범위 확인 필요",
};
const usageLabels = { current: "현재 조회됨", unavailable: "확인 안 됨" };
const evidenceNotes = {
  last_confirmed: "마지막 확인 정보를 표시합니다.",
  recheck_due: "마지막 확인 정보입니다. 연결 후 다시 확인할 수 있습니다.",
  clock_uncertain: "기기 시각 확인이 필요해 마지막 확인 정보로 표시합니다.",
  unavailable: "현재 기기 기준을 확인하지 못했습니다.",
};
const seatCount = (usage, kind, matchesCurrentPeriod) => matchesCurrentPeriod && usage.counts && Number.isSafeInteger(usage.counts[kind]) ? `${usage.counts[kind]}대` : "확인 불가";
const deviceLimit = (policy, kind, matchesCurrentPeriod) => {
  if (!matchesCurrentPeriod) return "확인 불가";
  const value = policy?.limit?.[kind];
  if (Number.isSafeInteger(value)) return `${value}대`;
  if (["configured", "not_configured"].includes(policy?.status)) return "미설정";
  if (["legacy_proof", "not_recorded"].includes(policy?.status)) return "기록 없음";
  if (policy?.status === "not_applicable") return "적용 제외";
  return "확인 불가";
};
const optionalTime = value => value ? time(value) : "확인 안 됨";
const uuid = () => crypto.randomUUID();
const subscription = view => view?.subscriptionStatus?.freshness === "current" ? view.subscriptionStatus.status.subscription : null;
const cancelableRenewalStatuses = ["pending", "verification_pending", "pending_unknown", "provider_canceled", "provider_partially_canceled"];
const hasPendingRenewalCancellation = view => {
  const s = subscription(view);
  return s?.state === "active" && cancelableRenewalStatuses.includes(s.nextCharge?.status);
};
const hasRenewalResumption = view => {
  const s = subscription(view);
  const state = view?.subscriptionStatus ? storeSubscriptionStatusDisplayState(view) : null;
  return s?.state === "canceled" && s.nextCharge?.status === "canceled" && state?.state === "canceled_current_period";
};
const isTrialFirstCharge = view => {
  const current = subscription(view)?.current;
  return !!view?.status?.trial?.endsAt && current?.state === "none" && /trial|no_paid_period/.test(current.reason ?? "");
};
const renewalActionLabel = (view, mode = "cancel") => mode === "resume" ? "자동갱신 다시 켜기" : isTrialFirstCharge(view) ? "첫 결제 예약 해제하기" : "자동갱신 해제하기";
const renewalConfirmTitle = (view, mode = "cancel") => mode === "resume" ? "자동갱신을 다시 켤까요?" : isTrialFirstCharge(view) ? "첫 결제 예약을 해제할까요?" : "자동갱신을 해제할까요?";
const renewalConfirmText = (view, mode = "cancel") => mode === "resume"
  ? "이미 결제한 현재 이용기간 안에서 다음 결제 예약만 다시 켭니다. 당시 약정 가격·결제일·기기 조건과 예약된 다음 기간 변경은 바꾸지 않고, 지금 추가 청구하지 않습니다."
  : isTrialFirstCharge(view)
    ? "체험이 끝난 뒤 예정된 첫 결제만 중단합니다. 남은 체험 기간과 기존 기록은 그대로 유지됩니다."
    : "다음 정기 결제만 중단합니다. 이미 결제한 현재 기간은 표시된 이용 종료 시각까지 유지됩니다.";
const renewalProtectedUntil = view => isTrialFirstCharge(view) ? view.status?.trial?.endsAt ?? null : subscription(view)?.current?.endsAt ?? null;
const renewalProtectedLabel = view => isTrialFirstCharge(view) ? "체험 종료" : "이용 종료";
const renewalResultTitle = (view, mode = "cancel") => mode === "resume" ? "자동갱신 재개 요청 결과" : isTrialFirstCharge(view) ? "첫 결제 예약 해제 요청 결과" : "자동갱신 해제 요청 결과";
const subscriptionStatusText = state => {
  if (!state) return null;
  if (state.state === "next_charge_scheduled") return <>다음 정기 결제 예정: {time(state.nextChargeAt)} (한국시간)</>;
  if (state.state === "canceled_current_period") return `자동갱신 해제됨. 이미 결제한 기간은 표시된 이용 종료 시각까지 이용하며, 종료가 확인되면 ${freeOfferLabel} 이용으로 이어집니다.`;
  if (state.state === "trial_first_charge_canceled") return "첫 결제 예약이 해제되었습니다. 남은 체험은 원래 종료 시각까지 유지됩니다.";
  if (state.state === "canceled_pending_confirmation") return "자동갱신은 해제되었지만 이미 전송된 다음 결제 결과는 아직 확인 중입니다. 새 기간·무료 전환이나 환불로 단정하지 않습니다.";
  if (state.state === "pending_confirmation") return "다음 정기 결제 결과를 확인 중입니다. 확인 전까지 해제·새 기간·무료 전환이나 환불로 단정하지 않습니다.";
  if (state.state === "none") return "신청된 유료 구독이 확인되지 않았습니다.";
  if (state.state === "charge_failed_confirmed") return "갱신 결제 실패가 중앙에서 확인되었습니다. 적용 중인 이용기간과 유예 판단은 위 상태를 따릅니다.";
  if (["provider_canceled", "provider_partially_canceled"].includes(state.state)) return <>{state.state === "provider_canceled" ? "결제사에서 해당 결제의 전체 취소를 확인했습니다." : "결제사에서 해당 결제의 부분취소를 확인했습니다."} {state.renewalState === "canceled" ? "자동갱신 해제는 유지됩니다." : "자동갱신 설정은 그대로 유지됩니다."}</>;
  if (state.state === "unavailable") return "구독 상태를 확인하지 못했습니다. 이 상태만으로 해제·무료·결제 실패로 처리하지 않습니다.";
  if (state.state === "canceled") return "자동갱신 해제가 확인되었습니다.";
  if (state.state === "refunded") return "결제 취소가 확인되어 유료 이용이 종료되고 자동갱신이 중단되었습니다.";
  return "유료 구독 상태가 확인되었습니다.";
};
function SubscriptionStatusNote({ view }) {
  if (!view?.subscriptionStatus) return null;
  const state = subscription(view)?.refund?.state === "confirmed" ? { state: "refunded", checkedAt: view.subscriptionStatus.status.checkedAt } : storeSubscriptionStatusDisplayState(view);
  if (!state) return null;
  const checkedLabel = state.state === "unavailable" ? "구독 조회 시도 시각" : "구독 조회 시각";
  return <div className="store-subscription-note" role="status">
    <p>{subscriptionStatusText(state)}</p>
    <small>{checkedLabel}: {optionalTime(state.checkedAt)}</small>
  </div>;
}
export function PendingNextPeriodChangeNote({ subscription }) {
  const basis = subscription?.pendingNextPeriodChange;
  if (!basis) return null;
  const nextChargeAmount = basis.toAmount + basis.retainedCarryAmount;
  const canceledOrder = subscription.providerCancellation?.orderId === basis.nextOrderId;
  return <div className="store-subscription-note store-next-period-change-note" role="status">
    <p>현재 약정 상품: {planLabel(basis.fromPlanId)} · 다음 예약 상품: {planLabel(basis.toPlanId)}</p>
    <p>{canceledOrder ? "이 예약 주문의 결제 취소가 확인되어 상품 전환을 적용하지 않았습니다. 실제 이용 범위는 위 이용 상태를 따릅니다." : "실제 이용 범위는 위 이용 상태를 따르며, 예약 상품은 다음 결제 성공 확인 뒤 적용됩니다."}</p>
    <dl className="trial-period">
      <div><dt>적용 예정</dt><dd>{time(basis.effectiveAt)} 이후</dd></div>
      <div><dt>{canceledOrder ? "예약에 기록된 금액" : "다음 결제 예정 금액"}</dt><dd>{money(nextChargeAmount, basis.currency)} · 새 월요금 {money(basis.toAmount, basis.currency)}{basis.retainedCarryAmount > 0 ? ` + 보존 이월액 ${money(basis.retainedCarryAmount, basis.currency)}` : ""}</dd></div>
    </dl>
  </div>;
}
export function ProviderCancellationNote({ subscription }) {
  const cancellation = subscription?.providerCancellation;
  if (!cancellation) return null;
  return <div className="store-subscription-note" role="status">
    <h3>{cancellation.status === "provider_canceled" ? "결제 취소 확인" : "결제 부분취소 확인"}</h3>
    <p>결제사가 확인한 취소 내역입니다. 환급 완료를 뜻하지 않습니다.</p>
    <dl className="trial-period">
      <div><dt>원 결제금액</dt><dd>{money(cancellation.amount, cancellation.currency)}</dd></div>
      <div><dt>결제사 확인 취소액</dt><dd>{money(cancellation.canceledAmount, cancellation.currency)}</dd></div>
      <div><dt>결제사 남은 금액</dt><dd>{money(cancellation.balanceAmount, cancellation.currency)}</dd></div>
      <div><dt>취소 거래 시각</dt><dd>{time(cancellation.canceledAt)}</dd></div>
    </dl>
    <p>{subscription.refund?.state === "confirmed" && subscription.refund.orderId === cancellation.orderId ? "결제 취소가 확인되어 유료 이용이 종료되고 자동갱신이 중단되었습니다." : "기존 이용기간과 자동갱신 설정은 그대로 유지됩니다."} 이 주문은 자동으로 다시 청구하지 않습니다.</p>
    <small>취소 내역 확인 시각: {time(cancellation.observedAt)} (한국시간)</small>
  </div>;
}
export function RenewalManagement({ view, active, busy, flow, error, actionRef, regionRef, dialogRef, titleRef, onOpen, onClose, onSubmit }) {
  const canCancel = hasPendingRenewalCancellation(view);
  const canResume = STORE_RELEASE_POLICY.subscriptionsEnabled && !canCancel && hasRenewalResumption(view);
  const currentSubscription = subscription(view);
  if (!view?.subscriptionStatus || !currentSubscription) return null;
  const state = currentSubscription.refund?.state === "confirmed" ? { state: "refunded", checkedAt: view.subscriptionStatus.status.checkedAt } : storeSubscriptionStatusDisplayState(view);
  const mode = flow?.mode ?? (canResume ? "resume" : "cancel");
  return <section id="store-renewal-management" className="store-renewal-management" aria-labelledby="store-renewal-management-title" ref={regionRef} tabIndex={-1}>
    <div>
      <p className="eyebrow">자동갱신 관리</p>
      <h2 id="store-renewal-management-title">{canCancel || canResume ? "다음 결제 예약을 확인하세요" : "현재 자동갱신 상태"}</h2>
      <p>{subscriptionStatusText(state)}</p>
    </div>
    {canCancel || canResume ? <button type="button" ref={actionRef} className="secondary-button" disabled={!active || busy} onClick={() => onOpen(canResume ? "resume" : "cancel")}>{renewalActionLabel(view, canResume ? "resume" : "cancel")}</button> : <span className="store-renewal-status-pill">추가 요청 없음</span>}
    {flow && <dialog ref={dialogRef} className="store-renewal-dialog" aria-labelledby="store-renewal-dialog-title" onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}>
      <div className="store-renewal-dialog-card">
        <button type="button" className="store-renewal-dialog-close" aria-label="닫기" disabled={busy} onClick={onClose}>×</button>
        <p className="eyebrow">{mode === "resume" ? "자동갱신 재개 확인" : "자동갱신 해제 확인"}</p>
        <h2 id="store-renewal-dialog-title" ref={titleRef} tabIndex={-1}>{flow.step === "result" ? renewalResultTitle(view, mode) : renewalConfirmTitle(view, mode)}</h2>
        {flow.step === "confirm" ? <>
          <p>{renewalConfirmText(view, mode)}</p>
          <dl className="trial-period"><div><dt>매장</dt><dd>{view.subscriptionStatus.status.storeName}</dd></div><div><dt>상품</dt><dd>{plans.find(item => item.id === currentSubscription.planId)?.name ?? currentSubscription.planId}</dd></div><div><dt>{renewalProtectedLabel(view)}</dt><dd>{renewalProtectedUntil(view) ? time(renewalProtectedUntil(view)) : "확인 안 됨"}</dd></div><div><dt>예정 결제</dt><dd>{currentSubscription.nextCharge?.scheduledAt ? time(currentSubscription.nextCharge.scheduledAt) : "확인 안 됨"}</dd></div></dl>
          <ul className="store-renewal-guardrails">{mode === "resume" ? <><li>지금 추가 청구하지 않고 기존 다음 결제 예약만 되살립니다.</li><li>완전히 종료된 뒤 재가입은 새 조건으로 처리합니다.</li><li>환불이나 카드 변경은 여기서 처리하지 않습니다.</li></> : <><li>재가입·환불·카드 변경은 여기서 처리하지 않습니다.</li><li>이미 진행 중인 결제 결과가 있으면 별도로 확인하며 성공이나 취소로 단정하지 않습니다.</li></>}</ul>
        </> : <>
          <p>{subscriptionStatusText(state)}</p>
          <dl className="trial-period"><div><dt>{renewalProtectedLabel(view)}</dt><dd>{renewalProtectedUntil(view) ? time(renewalProtectedUntil(view)) : "확인 안 됨"}</dd></div></dl>
          <small>구독 조회 시각: {optionalTime(state?.checkedAt)}</small>
        </>}
        {error && <p className="store-renewal-error" role="alert">{error}</p>}
        <div className="store-trial-actions">
          {flow.step === "confirm" && <button type="button" className="primary-button" disabled={busy} onClick={onSubmit}>{busy ? "요청 중…" : mode === "resume" ? "재개 요청" : "해제 요청"}</button>}
          <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{flow.step === "result" ? "안내로 돌아가기" : "계속 이용"}</button>
        </div>
      </div>
    </dialog>}
  </section>;
}

const paidPlanIds = new Set(["light", "middle1", "middle2", "middle3", "hard"]);
const paidApplicationDrafts = new Map();
// Transient, same-login recovery only. No card details/authKey or browser storage.
const paymentMethodChangeDrafts = new Map();
// Only public confirmation data, scoped to this login. Server intents survive
// app restarts; this map merely keeps an unreturned request ID during navigation.
const subscriptionRefundDrafts = new Map();
const publicSubscriptionView = view => view ? { ...view, registration: null } : null;
const rememberPaidApplicationDraft = (key, flow) => {
  if (!key) return;
  if (!flow) { paidApplicationDrafts.delete(key); return; }
  paidApplicationDrafts.set(key, { ...flow, open: false, subscriptionView: publicSubscriptionView(flow.subscriptionView) });
};
const planLabel = planId => plans.find(item => item.id === planId)?.name ?? planId;
const money = (amount, currency = "KRW") => currency === "KRW" && Number.isSafeInteger(amount)
  ? `${new Intl.NumberFormat("ko-KR").format(amount)}원`
  : `${amount} ${currency}`;
export function buildSubscriptionRefundConfirmRequest(preview, requestId) {
  validateStoreSubscriptionRefund(preview);
  if (preview?.state !== "preview") throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_REFUND_CHANGED"), { code: "HQ_STORE_SUBSCRIPTION_REFUND_CHANGED" });
  return validateStoreSubscriptionRequest({ action: "confirmRefund", requestId, previewRequestId: preview.requestId,
    previewHash: preview.previewHash, subscriptionId: preview.subscriptionId, orderId: preview.orderId, refundAmount: preview.refundAmount, confirmed: true });
}
const refundErrorText = error => {
  const code = error?.code ?? error?.message ?? "";
  if (/DIRECTOR_REQUIRED|AUTHORITY_CHANGED|SESSION_CHANGED|AUTH_REQUIRED|SCOPE_CHANGED|ROLE_NOT_ALLOWED/.test(code)) return "현재 매장관리자와 매장 연결을 다시 확인해주세요. 이전 계정의 결과는 적용하지 않았습니다.";
  if (/REFUND_CHANGED|REFUND_NOT_AVAILABLE|REFUND_PREVIEW/.test(code)) return "환불 조건이 바뀌었거나 확인 시간이 지났습니다. 조건을 다시 확인한 뒤 새 금액에 동의해주세요.";
  if (/CONFIGURATION_REQUIRED/.test(code)) return "자동 환불 연결이 아직 준비되지 않았습니다. 본사에 확인해주세요. 이 화면에서 환불 완료로 처리하지 않습니다.";
  if (code === "HQ_STORE_SUBSCRIPTION_REFUND_NOT_FOUND") return "원 요청의 접수를 확인하지 못했습니다. 같은 요청의 결과를 다시 확인하거나 본사에 확인해주세요.";
  return "환불 결과를 아직 확인하지 못했습니다. 같은 요청의 결과를 다시 확인해주세요. 확인 전에는 이용 종료나 환급 완료로 표시하지 않습니다.";
};
export function SubscriptionRefundNote({ refund }) {
  if (!refund || !["confirmed", "unknown"].includes(refund.state)) return null;
  return <div className="store-subscription-note" role="status"><h3>{refund.state === "confirmed" ? "환불 처리 확인" : "환불 결과 확인 중"}</h3>
    <p>{refund.state === "confirmed" ? "결제사의 취소가 확인되었습니다. 유료 이용이 종료되고 자동갱신이 중단됐습니다. 카드사 환급 완료를 뜻하지 않습니다." : "원 요청을 보존하고 결과를 확인 중입니다. 확인 전에는 유료 이용이나 갱신 상태를 임의로 바꾸지 않습니다."}</p>
    <dl className="trial-period"><div><dt>{refund.state === "confirmed" ? "확인된 환불액" : "요청한 환불액"}</dt><dd>{money(refund.refundAmount, refund.currency)}</dd></div>
      <div><dt>{refund.state === "confirmed" ? "유료 이용 종료" : "최근 확인"}</dt><dd>{time(refund.accessEndsAt ?? refund.observedAt)}</dd></div></dl></div>;
}
export function SubscriptionRefundDialog({ flow, active, busy, error, dialogRef, titleRef, canCancelRenewal, onClose, onPreview, onConfirm, onReconcile, onCancelRenewal }) {
  if (!active || !flow?.open) return null;
  const refund = flow.result, confirmed = refund?.state === "confirmed", pending = flow.step === "unknown" || refund?.state === "unknown";
  const review = flow.step === "review" && refund?.state === "preview", renewalOnly = refund?.state === "renewal_cancellation_only", manual = refund?.state === "manual_review_required";
  const title = confirmed ? "환불 처리가 확인되었습니다" : pending ? "환불 결과를 확인하고 있습니다" : review ? "환불과 유료 이용 종료를 확인해주세요" : renewalOnly ? "다음 자동갱신을 중단할 수 있습니다" : manual ? "별도 확인이 필요한 요청입니다" : "환불 조건 확인";
  return <dialog ref={dialogRef} className="store-renewal-dialog store-refund-dialog" aria-labelledby="store-refund-dialog-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="store-renewal-dialog-card store-paid-application-card">
      <button type="button" className="store-renewal-dialog-close" aria-label="환불 확인 닫기" disabled={busy} onClick={onClose}>×</button>
      <p className="eyebrow">구독 환불 · 한국시간 기준</p><h2 id="store-refund-dialog-title" ref={titleRef} tabIndex={-1}>{title}</h2>
      {review && <><p>원결제 성공 후 48시간 안의 일반 중도 해지입니다. 실제 납부액과 남은 이용시간으로 계산하며 위약금·처리 수수료는 없습니다.</p>
        <div className="store-refund-amount"><span>확인한 환불 예정액</span><strong>{money(refund.refundAmount, refund.currency)}</strong></div>
        <dl className="trial-period"><div><dt>원결제 성공</dt><dd>{time(refund.paidAt)}</dd></div><div><dt>자동 계산 기한</dt><dd>{time(refund.policy.cutoffAt)}</dd></div><div><dt>원래 이용 종료</dt><dd>{time(refund.periodEndsAt)}</dd></div><div><dt>금액 계산 시각</dt><dd>{time(refund.checkedAt)}</dd></div></dl>
        <p><strong>결제사의 취소가 확인되는 즉시 유료 이용이 끝나고 {freeOfferLabel} 이용으로 전환되며, 자동갱신도 중단됩니다.</strong> 기존 기록과 이미 판매한 이용권·받은 예약의 보호는 유지됩니다.</p>
        <p className="trial-note">아래 요청 버튼을 누르면 표시된 금액의 환불과 유료 이용 종료를 신청합니다. 결제 취소 확인과 카드사 환급 완료는 다릅니다.</p></>}
      {pending && <><p>같은 요청의 처리 결과를 다시 확인합니다. 확인되지 않은 결과를 취소 성공이나 실패로 단정하지 않으며, 새 환불 요청을 만들지 않습니다.</p>{refund && <p>요청 금액: <strong>{money(refund.refundAmount, refund.currency)}</strong></p>}<p>현재 이용 범위는 매장 이용 상태를 따릅니다. 카드사 환급 완료와도 별개입니다.</p></>}
      {confirmed && <><SubscriptionRefundNote refund={refund} /><p>{freeOfferLabel} 기능을 계속 이용할 수 있습니다. 기존 고객 기록·받은 예약·이미 판매한 이용권과 미전송 자료는 보존됩니다.</p></>}
      {renewalOnly && <><p>{refund.reason === "outside_48h_cutoff" ? "환불액 자동 계산 기한인 48시간이 지났습니다." : "현재 자동 환불할 유료기간이 확인되지 않았습니다."} 다음 결제만 중단하면 이미 결제한 기간까지 이용할 수 있습니다.</p>{refund.periodEndsAt && <p>기존 이용 종료: {time(refund.periodEndsAt)}</p>}</>}
      {manual && <p>{refund.reason === "multiple_paid_orders_in_period" ? "같은 이용기간에 여러 결제 내역이 있어 이 화면에서 환불액을 확정할 수 없습니다." : "결제 내역과 환불 범위를 별도로 확인해야 합니다."} 본사에 확인해주세요. 이 결과만으로 요청을 기각하거나 환불을 완료하지 않습니다.</p>}
      {!review && !pending && !confirmed && !renewalOnly && !manual && <p>{busy ? "현재 결제와 남은 이용기간을 확인하고 있습니다." : "중앙에서 확인한 환불 조건을 불러옵니다."}</p>}
      {!confirmed && <aside className="store-refund-help" aria-label="청약철회·중도 해지와 결제 오류">
        <strong>청약철회·중도 해지와 결제 오류</strong>
        <p>48시간이 지나도 청약철회·중도 해지를 요청할 수 있습니다. 중복 결제·과오납·서비스 미제공도 개별 확인합니다.</p>
        <div><a href="https://bodyconditioner.kr/charting/support" target="_blank" rel="noopener noreferrer">비공개 문의 열기</a><span>전화 052-222-1256</span></div>
        <small>문의는 직접 제출해야 접수됩니다. 고객 정보와 카드번호는 적지 마세요.</small>
      </aside>}
      {error && <p className="store-renewal-error" role="alert">{error}</p>}
      <div className="store-trial-actions">
        {review && <button type="button" className="primary-button" disabled={busy} onClick={onConfirm}>{busy ? "환불 확인 중…" : `${money(refund.refundAmount, refund.currency)} 환불·유료 이용 종료 요청`}</button>}
        {pending && <button type="button" className="primary-button" disabled={busy} onClick={onReconcile}>{busy ? "결과 확인 중…" : "원 요청 결과 다시 확인"}</button>}
        {!review && !pending && !confirmed && !renewalOnly && !manual && <button type="button" className="primary-button" disabled={busy} onClick={onPreview}>{busy ? "조건 확인 중…" : "환불 조건 다시 확인"}</button>}
        {renewalOnly && canCancelRenewal && <button type="button" className="primary-button" disabled={busy} onClick={onCancelRenewal}>자동갱신 해제 조건 보기</button>}
        <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{confirmed ? "매장 이용 상태로 돌아가기" : "닫기"}</button>
      </div>
    </div>
  </dialog>;
}
const applicationErrorText = error => {
  const code = error?.code ?? error?.message;
  if (code === "HQ_STORE_PAYMENT_METHOD_REGISTRATION_PENDING") return "카드 인증 완료를 기다리고 있습니다. 인증창을 마친 뒤 같은 요청 결과를 확인해주세요.";
  if (/DIRECTOR_REQUIRED|AUTHORITY_CHANGED|SESSION_CHANGED|AUTH_REQUIRED|SCOPE_CHANGED|ROLE_NOT_ALLOWED/.test(code ?? "")) return "현재 매장관리자와 매장 연결을 확인할 수 없습니다. 로그인과 연결 상태를 확인한 뒤 다시 시도해주세요.";
  if (code === "HQ_STORE_PAID_APPLICATION_REUSED") return "같은 요청번호의 신청 조건이 이전과 다릅니다. 같은 신청으로 다시 보낼 수 없습니다.";
  if (/SUBSCRIPTION_QUOTE|SUBSCRIPTION_PRICE|SUBSCRIPTION_NOTICE|PAID_APPLICATION_CHANGED/.test(code ?? "")) return "요금 또는 안내 내용이 변경됐습니다. 최종 조건을 다시 확인하고 동의해주세요.";
  if (code === "HQ_STORE_PAYMENT_METHOD_REAUTHENTICATION_REQUIRED") return "이전 카드 인증 결과를 더 이어갈 수 없습니다. 기존 카드는 바꾸지 않았고, 카드 등록을 다시 시작해주세요.";
  if (/PAYMENT_METHOD|BILLING|REGISTRATION/.test(code ?? "")) return "카드 등록 상태를 확인하지 못했습니다. 기존 등록 상태는 바꾸지 않았습니다.";
  if (/PRICE|NOTICE|QUOTE|CONDITION|REVISION/.test(code ?? "")) return "본사 요금·안내문 조건이 바뀌었습니다. 새 조건을 다시 확인해주세요.";
  return "요청 결과를 확인하지 못했습니다. 입력과 동의 상태를 보존했습니다. 같은 요청으로 다시 확인할 수 있습니다.";
};
const stepNames = ["조건", "카드", "최종 확인", "결과"];

const quoteChangedCodes = new Set(["HQ_STORE_SUBSCRIPTION_QUOTE_CHANGED", "HQ_STORE_SUBSCRIPTION_QUOTE_REUSED", "HQ_STORE_PAID_APPLICATION_CHANGED", "HQ_STORE_PAID_APPLICATION_REUSED", "HQ_STORE_SUBSCRIPTION_PRICE_CHANGED", "HQ_STORE_SUBSCRIPTION_NOTICE_CHANGED"]);
const isQuoteChangedError = error => quoteChangedCodes.has(error?.code ?? error?.message);
export function selectPaidApplicationCardRequestId(flow, createId = uuid) {
  const paymentMethod = flow?.subscriptionView?.status?.paymentMethod;
  if (flow?.cardRestartRequired) return createId();
  return flow?.cardRequestId ?? flow?.subscriptionView?.registration?.requestId ?? (["registration_pending", "registration_reauthentication_required"].includes(paymentMethod?.state) ? paymentMethod.lastRequestId : null) ?? createId();
}
export function buildPaidApplicationConfirmRequest({ requestId, quote }) {
  if (!requestId || !quote?.requestId || !quote?.quoteHash || !quote?.notice?.version || !quote?.notice?.hash) {
    throw Object.assign(new Error("HQ_STORE_PAID_APPLICATION_INVALID"), { code: "HQ_STORE_PAID_APPLICATION_INVALID" });
  }
  return { action: "confirmPaidSubscriptionApplication", requestId, quoteRequestId: quote.requestId, quoteHash: quote.quoteHash, noticeVersion: quote.notice.version, noticeHash: quote.notice.hash, automaticBillingConsent: true, accumulatedBillingConsent: true, confirmed: true };
}
const applicationStepIndex = flow => flow?.step === "result" ? 3 : flow?.step === "quote" ? 2 : flow?.step === "card" ? 1 : 0;
const upgradeDays = value => Math.max(1, Math.ceil(value / (24 * 60 * 60 * 1000)));
export function paidApplicationBillingMode(data) {
  const next = data?.nextPeriodChange;
  if (next) return { kind: "next_period_change", amount: next.toAmount, retainedCarryAmount: next.retainedCarryAmount };
  const basis = data?.upgradeProration;
  if (!basis) return { kind: "new_subscription" };
  return basis.proratedAmount >= 100 ? { kind: "upgrade_proration", amount: basis.proratedAmount, carryAmount: 0 }
    : { kind: "upgrade_carry", amount: 0, carryAmount: basis.carryAmount };
}
const upgradeProrationPanel = data => {
  const basis = data?.upgradeProration;
  if (!basis) return null;
  const mode = paidApplicationBillingMode(data);
  return <section className="store-paid-upgrade-summary" aria-label="승급 차액 기준">
    <h3>기존 결제일을 유지하는 승급입니다</h3>
    <dl className="trial-period store-paid-application-facts">
      <div><dt>변경</dt><dd>{planLabel(basis.fromPlanId)} → {planLabel(basis.toPlanId)}</dd></div>
      <div><dt>현재 기간</dt><dd>{time(basis.periodStartsAt)}부터 {time(basis.periodEndsAt)}까지</dd></div>
      <div><dt>남은 기간</dt><dd>약 {upgradeDays(basis.remainingMillis)}일 · 실제 남은 시간에 비례해 계산 · 결제일은 {time(basis.periodEndsAt)}로 유지</dd></div>
      <div><dt>월요금 변경</dt><dd>{money(basis.fromAmount, data.currency)} → {money(basis.toAmount, data.currency)}</dd></div>
      {mode.kind === "upgrade_proration" ? <div><dt>이번 차액</dt><dd>{money(mode.amount, data.currency)} · 결제 성공 확인 뒤 남은 기간 권한이 올라갑니다</dd></div>
        : <div><dt>이번 차액</dt><dd>100원 미만 {money(mode.carryAmount, data.currency)} · 다음 월요금에 합산합니다</dd></div>}
    </dl>
    <p className="trial-note">{mode.kind === "upgrade_proration" ? "차액 결제 결과가 실패하거나 아직 확인되지 않으면 현재 기간은 기존 상품 권한으로 유지됩니다." : "100원 미만 이월은 별도 즉시 결제를 만들지 않고, 신청이 접수되면 현재 기간 권한을 새 상품 기준으로 확인합니다."}</p>
  </section>;
};
const nextPeriodChangePanel = data => {
  const basis = data?.nextPeriodChange;
  if (!basis) return null;
  const currency = basis.currency;
  const nextChargeAmount = basis.toAmount + basis.retainedCarryAmount;
  return <section className="store-paid-upgrade-summary" aria-label="다음 이용기간 상품 변경 기준">
    <h3>다음 결제일부터 적용되는 상품 하향입니다</h3>
    <dl className="trial-period store-paid-application-facts">
      <div><dt>변경</dt><dd>{planLabel(basis.fromPlanId)} → {planLabel(basis.toPlanId)}</dd></div>
      <div><dt>현재 기간</dt><dd>{time(basis.periodStartsAt)}부터 {time(basis.periodEndsAt)}까지 기존 상품 권한 유지</dd></div>
      <div><dt>예약 시 결제</dt><dd>{money(0, currency)} · 지금 즉시 청구하지 않습니다</dd></div>
      <div><dt>적용 시각</dt><dd>{time(basis.effectiveAt)} 이후 다음 결제가 성공 확인되면 적용</dd></div>
      <div><dt>월요금 변경</dt><dd>{money(basis.fromAmount, currency)} → {money(basis.toAmount, currency)} · 새 약정 요금으로 고지</dd></div>
      {basis.retainedCarryAmount > 0 && <div><dt>보존 이월액</dt><dd>{money(basis.retainedCarryAmount, currency)} · 이미 확정된 다음 월 합산액은 보존</dd></div>}
      <div><dt>다음 결제 예정 금액</dt><dd>{money(nextChargeAmount, currency)} · 새 월요금 {money(basis.toAmount, currency)}{basis.retainedCarryAmount > 0 ? ` + 보존 이월액 ${money(basis.retainedCarryAmount, currency)}` : ""}</dd></div>
    </dl>
    <p className="trial-note">다음 결제 결과가 실패하거나 아직 확인되지 않으면 기존 유예·종료 규칙을 따르며, 하향 권한을 성공으로 처리하지 않습니다.</p>
  </section>;
};
const conditionSummary = data => data ? <dl className="trial-period store-paid-application-facts">
  <div><dt>상품</dt><dd>{planLabel(data.planId)}</dd></div>
  <div><dt>월 결제금액</dt><dd>{money(data.amount, data.currency)} · 부가세 포함 최종 결제금액</dd></div>
  <div><dt>{data.upgradeProration ? "결제 기준" : "첫 결제"}</dt><dd>{time(data.firstChargeAt)}</dd></div>
  <div><dt>갱신 실패 유예</dt><dd>{data.renewalGraceDays}일</dd></div>
  <div><dt>요금 기준</dt><dd>정책 {data.pricePolicyRevision} · {time(data.pricePolicyUpdatedAt)}</dd></div>
  <div><dt>고지 버전</dt><dd>{data.notice.version}</dd></div>
  {data.trialEndsAt && <div><dt>체험 종료</dt><dd>{time(data.trialEndsAt)}</dd></div>}
</dl> : null;
export function PaidApplicationDialog({ flow, busy, active, dialogRef, titleRef, error, registrationHelp, onClose, onRegisterCard, onPrepareQuote, onConsentChange, onSubmit }) {
  if (!flow?.open) return null;
  const quote = flow.quote, condition = flow.condition;
  const payment = flow.subscriptionView?.status?.paymentMethod;
  const cardHelp = registrationHelp?.(flow.cardRequestId);
  const stepIndex = applicationStepIndex(flow);
  const readyForQuote = payment?.state === "registered" || flow.cardReady;
  const readyForSubmit = !!quote && flow.billingConsent && !flow.result;
  const visibleTerms = flow.result ?? quote ?? condition;
  const billingMode = paidApplicationBillingMode(visibleTerms);
  const isUpgrade = billingMode.kind === "upgrade_proration" || billingMode.kind === "upgrade_carry";
  const isNextPeriodChange = billingMode.kind === "next_period_change";
  const isPlanChange = isUpgrade || isNextPeriodChange;
  const title = flow.step === "result" ? (isUpgrade ? "승급 신청 요청 결과" : isNextPeriodChange ? "다음 기간 하향 예약 결과" : "유료 신청 요청 결과") : flow.step === "quote" ? "최종 신청 조건을 확인하세요" : flow.step === "card" ? "카드 등록 상태를 확인하세요" : "월 납부 조건을 확인하세요";
  return <dialog ref={dialogRef} className="store-renewal-dialog store-paid-application-dialog" aria-labelledby="store-paid-application-title" onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}>
    <div className="store-renewal-dialog-card store-paid-application-card">
      <button type="button" className="store-renewal-dialog-close" aria-label="닫기" disabled={busy} onClick={onClose}>×</button>
      <p className="eyebrow">{isUpgrade ? "상품 승급" : isNextPeriodChange ? "다음 기간 상품 하향" : "유료 신청"}</p>
      <h2 id="store-paid-application-title" ref={titleRef} tabIndex={-1}>{title}</h2>
      <ol className="store-paid-application-steps" aria-label="신청 순서">{stepNames.map((name, index) => <li key={name} aria-current={index === stepIndex ? "step" : undefined}><span aria-hidden="true">{index + 1}</span>{name}</li>)}</ol>
      {flow.step !== "result" && <p>선택한 상품은 <strong>{planLabel(flow.planId)}</strong>입니다. {isUpgrade ? "기존 결제일을 유지하고 남은 기간 차액을 확인한 뒤 신청합니다." : isNextPeriodChange ? "현재 기간은 그대로 유지하고 다음 결제일부터 낮은 상품 조건을 예약합니다." : "조건 확인, 카드 등록, 별도 동의를 각각 확인해야 신청됩니다."}</p>}
      {error && <p className="store-renewal-error" role="alert">{error}</p>}
      {flow.step === "condition" && <>
        {conditionSummary(condition)}
        {upgradeProrationPanel(condition)}
        {nextPeriodChangePanel(condition)}
        {condition?.notice?.text && <details className="store-paid-notice-preview"><summary>신청 안내문 원문 보기</summary><pre>{condition.notice.text}</pre></details>}
        <p className="trial-note">이 조건을 읽거나 카드를 확인해도 신청·결제·자동갱신 동의가 접수되지 않습니다.</p>
        <div className="store-trial-actions"><button type="button" className="primary-button" disabled={!active || busy || !condition} onClick={onRegisterCard}>{busy ? "확인 중…" : "이 조건으로 카드 상태 확인"}</button><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>안내로 돌아가기</button></div>
      </>}
      {flow.step === "card" && <>
        {cardHelp}
        <div className="store-paid-card-status"><div><h3>{payment?.state === "registered" || flow.cardReady ? "카드 등록 확인" : "등록된 카드 확인 필요"}</h3>{payment?.state === "registered" && <p>{formatStorePaymentCardSummary(payment)}</p>}<p>{payment?.state === "registered" || flow.cardReady ? "중앙에서 카드 등록 상태를 확인했습니다. 카드번호 원문과 인증키는 화면에 보관하지 않습니다." : "등록창을 완료한 뒤 현재 매장관리자와 PC 범위를 다시 확인합니다."}</p></div><span>{payment?.state === "registered" || flow.cardReady ? "등록됨" : "등록 필요"}</span></div>
        <p className="trial-note">카드 등록은 신청과 별도입니다. 등록이 끝나도 자동결제 동의는 켜지지 않습니다.</p>
        <div className="store-trial-actions"><button type="button" className="secondary-button" disabled={!active || busy || payment?.state === "registered"} onClick={onRegisterCard}>{busy ? "등록 확인 중…" : flow.cardRestartRequired ? "새 카드 인증 시작" : cardHelp ? "카드 등록 결과 확인" : "카드 등록 진행"}</button><button type="button" className="primary-button" disabled={!active || busy || !readyForQuote} onClick={onPrepareQuote}>{busy ? "최종 조건 확인 중…" : "최종 조건 다시 확인"}</button><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>안내로 돌아가기</button></div>
      </>}
      {flow.step === "quote" && <>
        {conditionSummary(quote)}
        {upgradeProrationPanel(quote)}
        {nextPeriodChangePanel(quote)}
        {quote?.notice?.text && <details className="store-paid-notice-preview" open><summary>최종 고지 원문</summary><pre>{quote.notice.text}</pre></details>}
        <div className="store-paid-consents">
          <label><input type="checkbox" checked={!!flow.billingConsent} onChange={event => onConsentChange(event.target.checked)} disabled={busy} /><span><strong>{isUpgrade ? "위 상품 승급·차액 조건을 확인했고, 변경 후 매월 자동결제에 동의합니다." : isNextPeriodChange ? "위 다음 기간 상품 하향 조건과 새 월요금을 확인했고, 매월 자동결제에 동의합니다." : "위 상품·월 납부 조건을 확인했고, 매월 자동결제에 동의합니다."}</strong><small>{isUpgrade ? "차액 결제가 필요한 승급은 결제 성공 확인 뒤 권한이 올라가며, 실패·미확인은 기존 상품 권한을 유지합니다." : isNextPeriodChange ? "현재 기간과 기기 한도는 그대로 유지되며, 다음 결제 성공 확인 뒤 낮은 상품이 적용됩니다." : "카드 등록만으로 동의하지 않습니다. 확인하지 못해 남아 있는 약정 월요금은 원래 월 순서대로 각각 청구될 수 있습니다."}</small></span></label>
        </div>
        <div className="store-trial-actions"><button type="button" className="primary-button" disabled={!active || busy || !readyForSubmit} onClick={onSubmit}>{busy ? "신청 확인 중…" : isUpgrade ? "이 조건으로 승급 신청" : isNextPeriodChange ? "이 조건으로 다음 기간 하향 예약" : "이 조건으로 신청"}</button><button type="button" className="secondary-button" disabled={busy} onClick={onPrepareQuote}>조건 다시 확인</button><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>안내로 돌아가기</button></div>
      </>}
      {flow.step === "result" && <>
        <p>{flow.result?.state === "applied" ? isUpgrade ? billingMode.kind === "upgrade_proration" ? "승급 신청이 중앙 원장에 접수되었습니다. 차액 결제 성공 확인 전까지 현재 기간은 기존 상품 권한으로 유지됩니다." : "승급 신청이 중앙 원장에 접수되었습니다. 100원 미만 차액은 다음 월요금에 합산하고 현재 기간 권한은 새 상품 기준으로 확인됩니다." : isNextPeriodChange ? "다음 기간 상품 하향 예약이 중앙 원장에 접수되었습니다. 현재 기간은 기존 상품 권한을 유지하고 다음 결제 성공 확인 뒤 적용됩니다." : "신청이 중앙 원장에 접수되었습니다. 실제 유료 이용은 첫 정상 결제와 이용기간 확인 뒤 적용됩니다." : "신청 결과를 다시 확인해야 합니다."}</p>
        {flow.result?.state === "applied" && <dl className="trial-period"><div><dt>상품</dt><dd>{planLabel(flow.result.planId)}</dd></div><div><dt>{isPlanChange ? "처리 기준" : "첫 결제"}</dt><dd>{time(flow.result.firstChargeAt)}</dd></div><div><dt>신청 확인</dt><dd>{time(flow.result.checkedAt)}</dd></div></dl>}
        {upgradeProrationPanel(flow.result)}
        {nextPeriodChangePanel(flow.result)}
        <p className="trial-note">기존 무료·체험 기록과 아직 보내지 않은 업무 원본은 보존됩니다.</p>
        <div className="store-trial-actions"><button type="button" className="primary-button" disabled={busy} onClick={onClose}>안내로 돌아가기</button>{!flow.result && <button type="button" className="secondary-button" disabled={!readyForSubmit || busy} onClick={onSubmit}>같은 요청 결과 다시 확인</button>}</div>
      </>}
    </div>
  </dialog>;
}

function DeviceUsagePanel({ view }) {
  if (!view?.deviceUsage) return null;
  const { policy, usage } = view.deviceUsage;
  const display = storeDeviceUsageDisplayState(view);
  const matchesCurrentPeriod = display.matchesCurrentPeriod;
  const pcCheckedLabel = usage.status === "current" ? "매장 PC 조회 시각" : "매장 PC 조회 시도 시각";
  const badge = matchesCurrentPeriod ? policyLabels[policy.status] ?? "확인 안 됨" : "기간 기준 확인 필요";
  return <section className="store-device-status" aria-labelledby="store-device-status-title">
    <div className="store-device-status-heading"><div><p className="eyebrow">기기 사용 현황</p><h2 id="store-device-status-title">현재 기간 한도와 사용 대수</h2></div><span>{badge}</span></div>
    <p className="trial-note">사용 대수는 매장 PC에서 확인한 값입니다. 연결이 끊긴 기기의 실제 사용과 일시적으로 다를 수 있습니다.</p>
    <div className="store-device-status-grid">
      <article><p>PC</p><strong>{seatCount(usage, "pc", matchesCurrentPeriod)}</strong><small>한도 {deviceLimit(policy, "pc", matchesCurrentPeriod)}</small></article>
      <article><p>스마트폰</p><strong>{seatCount(usage, "smart", matchesCurrentPeriod)}</strong><small>한도 {deviceLimit(policy, "smart", matchesCurrentPeriod)}</small></article>
    </div>
    <dl className="store-device-status-times">
      <div><dt>본사 확인 시각</dt><dd>{optionalTime(policy.proofIssuedAt)}</dd></div>
      <div><dt>한도 기준 시각</dt><dd>{matchesCurrentPeriod && policy.capturedAt ? time(policy.capturedAt) : "기록 없음"}</dd></div>
      <div><dt>{pcCheckedLabel}</dt><dd>{optionalTime(usage.checkedAt)}</dd></div>
      <div><dt>사용 대수 확인</dt><dd>{usageLabels[usage.status] ?? "확인 안 됨"}</dd></div>
    </dl>
    {!matchesCurrentPeriod && <p className="store-device-status-note">현재 이용기간의 기기 기준을 확인하지 못했습니다.</p>}
    {matchesCurrentPeriod && usage.status !== "current" && <p className="store-device-status-note">매장 PC가 사용 대수를 확인하지 못했습니다. 확인 불가는 0대를 뜻하지 않습니다.</p>}
    {matchesCurrentPeriod && evidenceNotes[policy.evidenceState] && <p className="store-device-status-note">{evidenceNotes[policy.evidenceState]}</p>}
    {policy.status === "scope_unknown" && <p className="store-device-status-note">현재 매장 범위와 저장된 이용권 범위가 달라 기기 한도를 이 이용 상태에 붙이지 않았습니다.</p>}
  </section>;
}

export function PaymentMethodChangeDialog({ flow, busy, active, dialogRef, titleRef, error, registrationHelp, onClose, onContinue }) {
  if (!flow?.open) return null;
  const complete = flow.step === "complete", pending = flow.step === "pending", reauthenticate = flow.step === "reauthentication";
  const current = flow.subscriptionView.status;
  const title = complete ? "결제 카드 변경을 확인했습니다" : reauthenticate ? "새 카드 인증이 필요합니다" : pending ? "같은 카드 변경 결과를 확인하세요" : "결제 카드를 변경할까요?";
  return <dialog ref={dialogRef} className="store-renewal-dialog store-paid-application-dialog" aria-labelledby="store-payment-change-title" onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}>
    <div className="store-renewal-dialog-card store-paid-application-card">
      <button type="button" className="store-renewal-dialog-close" aria-label="닫기" disabled={busy} onClick={onClose}>×</button>
      <p className="eyebrow">현재 구독 · 결제 카드 변경</p>
      <h2 id="store-payment-change-title" ref={titleRef} tabIndex={-1}>{title}</h2>
      <dl className="trial-period"><div><dt>매장</dt><dd>{current.storeName}</dd></div><div><dt>현재 상품</dt><dd>{planLabel(current.subscription?.planId)}</dd></div><div><dt>{complete ? "변경 카드 등록 확인" : "현재 카드 등록 확인"}</dt><dd>{optionalTime(current.paymentMethod.registeredAt)}</dd></div></dl>
      <p><strong>{complete ? "변경된 카드" : "현재 카드"}</strong>: {formatStorePaymentCardSummary(current.paymentMethod)}</p>
      <p role="status">{complete ? "중앙에서 이번 요청의 새 카드 등록을 확인했습니다." : reauthenticate ? "이전 인증 결과를 이어갈 수 없어 새 인증이 필요합니다. 아래 버튼을 눌러 새 변경 요청을 시작할 수 있습니다." : pending ? "인증창을 완료했다면 아래에서 같은 요청의 중앙 결과를 확인해주세요. 응답을 받지 못했을 때도 같은 요청을 이어 확인합니다." : "새 카드 인증을 시작합니다. 중앙에서 변경을 확인하기 전까지 현재 카드는 유지됩니다."}</p>
      {error && <p className="store-renewal-error" role="alert">{error}</p>}
      {!complete && registrationHelp?.(flow.requestId)}
      <ul className="store-renewal-guardrails"><li>이미 시작한 결제는 당시 카드로 이어집니다. 이후 새로 시작하는 청구가 변경된 카드를 사용합니다.</li><li>카드 변경만으로 새 청구·미납 해결·상품 신청·자동갱신 해제 철회를 실행하지 않습니다.</li></ul>
      <div className="store-trial-actions">
        {!complete && <button type="button" className="primary-button" disabled={!active || busy} onClick={onContinue}>{busy ? "카드 상태 확인 중…" : reauthenticate ? "새 카드 인증 다시 시작" : pending ? "같은 카드 변경 결과 확인" : "새 카드 인증 시작"}</button>}
        <button type="button" className={complete ? "primary-button" : "secondary-button"} disabled={busy} onClick={onClose}>{complete ? "현재 구독으로 돌아가기" : "닫고 현재 구독 보기"}</button>
      </div>
    </div>
  </dialog>;
}

const cardChangeErrorText = error => {
  const code = error?.code ?? error?.message;
  if (code === "HQ_STORE_PAYMENT_METHOD_REGISTRATION_PENDING") return "카드 인증 완료를 기다리고 있습니다. 인증창을 마친 뒤 같은 요청 결과를 확인해주세요.";
  if (code === "HQ_STORE_PAYMENT_METHOD_REAUTHENTICATION_REQUIRED") return "새 인증이 필요하다는 응답을 확인했습니다. 새로 시작하기 전까지 현재 카드는 유지됩니다.";
  if (/DIRECTOR_REQUIRED|AUTHORITY_CHANGED|SESSION_CHANGED|AUTH_REQUIRED|SCOPE_CHANGED|ROLE_NOT_ALLOWED/.test(code ?? "")) return "현재 관리자와 매장 범위를 확인할 수 없습니다. 로그인과 연결 상태를 확인해주세요.";
  return "카드 변경 결과를 아직 확인하지 못했습니다. 새 요청을 만들지 않고 같은 요청 결과부터 다시 확인합니다.";
};

export function StoreTrialGuide(props) {
  const [historyScope, setHistoryScope] = useState(null);
  const scope = JSON.stringify([props.actor?.id, props.actor?.storeId, props.actor?.authGrantId, props.active]);
  if (PUBLIC_DISTRIBUTION) return <div className="workspace-page store-trial-guide has-trial">
    <header className="store-trial-heading">
      <h1>무료판 이용 안내</h1>
      <p>고객 관리, 차팅, 차팅 A4 출력과 자료 백업을 이용할 수 있습니다.</p>
      <p>예약, 장부, 통계, 설문 조회와 관리 이용 후기는 잠금 표시가 붙은 유료 기능입니다.</p>
    </header>
    <div className="store-trial-actions"><button type="button" className="primary-button" onClick={props.onReturn}>{props.returnLabel ?? '업무로 돌아가기'}</button></div>
  </div>;
  if (STORE_RELEASE_POLICY.featureTiersEnabled || historyScope === scope) return <LegacyStoreTrialGuide key={scope} {...props}
    onReturn={STORE_RELEASE_POLICY.featureTiersEnabled ? props.onReturn : () => setHistoryScope(null)}
    returnLabel={STORE_RELEASE_POLICY.featureTiersEnabled ? props.returnLabel : '기능 안내로 돌아가기'} />;
  return <div className="workspace-page store-trial-guide has-trial"><FreeLightStoreGuide fresh={true}
    status={{ storeName: '현재 매장 · 구독 등급 미적용' }} onReturn={props.onReturn} returnLabel={props.returnLabel ?? '업무로 돌아가기'}>
    <StoreEditionStatus key={scope} api={props.api} openSubscriptionSite={props.openSubscriptionSite}
      active={props.active !== false && props.actor?.authenticated === true && isStoreManagerActor(props.actor)} />
    <button type="button" className="secondary-button" disabled={props.active === false || props.actor?.authenticated !== true || !isStoreManagerActor(props.actor)}
      onClick={() => setHistoryScope(scope)}>기존 이용·결제 이력</button>
  </FreeLightStoreGuide></div>;
}

function StoreEditionStatus({ api, openSubscriptionSite, active }) {
  const apiRef = useRef(api); apiRef.current = api;
  const [status, setStatus] = useState(null), [siteMessage, setSiteMessage] = useState('');
  useEffect(() => {
    if (!active || !apiRef.current) return;
    let mounted = true, pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const view = validateStoreUsageView(await apiRef.current({ action: 'status' }));
        const value = storeUsageState(view);
        if (mounted) setStatus(value);
      } catch {
        if (mounted) setStatus(null);
      } finally { pending = false; }
    }
    void refresh();
    window.addEventListener('online', refresh);
    return () => { mounted = false; window.removeEventListener('online', refresh); };
  }, [active]);
  const names = { free: '무료', light: '라이트', middle1: '미들 1', middle2: '미들 2', middle3: '미들 3', hard: '하드' };
  const tier = names[status?.planId] ?? (status?.phase === 'free' ? names.free : status?.phase === 'active' ? '체험' : null);
  const source = status?.freshness === 'current' ? '온라인 확인' : status?.freshness === 'last_confirmed' ? '마지막 확인' : null;
  return <div className="store-edition-status">
    {tier && source && <p role="status">매장 이용 등급 {tier} · {source}</p>}
    {openSubscriptionSite && <button type="button" className="secondary-button" disabled={!active} onClick={async () => {
      setSiteMessage('');
      try { await openSubscriptionSite(); } catch { setSiteMessage('매장 구독 관리 연결을 확인해 주세요.'); }
    }}>사이트에서 구독 관리</button>}
    {siteMessage && <p role="status">{siteMessage}</p>}
  </div>;
}

function LegacyStoreTrialGuide({ api, subscriptionApi = null, paymentMethodRegistrationAdapter = null, openSubscriptionSite = null, registrationHelp = null, actor, active = true, onReturn, returnLabel = "업무로 돌아가기" }) {
  const apiRef = useRef(api); apiRef.current = api;
  const subscriptionApiRef = useRef(subscriptionApi); subscriptionApiRef.current = subscriptionApi;
  const cardRegistrationRef = useRef(paymentMethodRegistrationAdapter); cardRegistrationRef.current = paymentMethodRegistrationAdapter;
  const root = useRef(null), activeRef = useRef(active); activeRef.current = active;
  const alive = useRef(false), busyRef = useRef(false), heading = useRef(null), wideHeading = useRef(null), compactHeading = useRef(null);
  const renewalButton = useRef(null), renewalRegion = useRef(null), renewalDialog = useRef(null), renewalTitle = useRef(null);
  const applicationButton = useRef(null), applicationDialog = useRef(null), applicationTitle = useRef(null), scopeKeyRef = useRef("");
  const [view, setView] = useState(null), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const [siteOpening, setSiteOpening] = useState(false), [siteMessage, setSiteMessage] = useState("");
  const [screen, setScreen] = useState("guide"), [selected, setSelected] = useState(0), [renewalFlow, setRenewalFlow] = useState(null), [renewalError, setRenewalError] = useState("");
  const [applicationFlow, setApplicationFlow] = useState(null), [applicationError, setApplicationError] = useState("");
  const [cardChangeFlow, setCardChangeFlow] = useState(null), [cardChangeError, setCardChangeError] = useState("");
  const cardChangeFlowRef = useRef(null), cardChangeOperation = useRef(null), cardChangeButton = useRef(null), cardChangeDialog = useRef(null), cardChangeTitle = useRef(null);
  const [refundFlow, setRefundFlow] = useState(null), [refundError, setRefundError] = useState("");
  const refundFlowRef = useRef(null), refundOperation = useRef(null), refundScope = useRef(null), refundButton = useRef(null), refundDialog = useRef(null), refundTitle = useRef(null);
  const cardScopeKey = JSON.stringify([actor?.id, actor?.storeId, actor?.authGrantId ?? null, actor?.role, actor?.authenticated]);
  const cardIdentity = JSON.stringify([cardScopeKey, active]);
  const cardIdentityRef = useRef(null), cardRestoreScope = useRef(null), cardViewScope = useRef(null);
  if (cardIdentityRef.current?.key !== cardIdentity) cardIdentityRef.current = { key: cardIdentity };
  const commitCardChange = flow => {
    cardChangeFlowRef.current = flow;
    setCardChangeFlow(flow);
    if (flow) paymentMethodChangeDrafts.set(flow.scopeKey, { ...flow, open: false });
  };
  const applyView = result => {
    const next = validateStoreUsageView(result);
    cardViewScope.current = cardScopeKey;
    setView(next);
    const usage = storeUsageState(next);
    if (next.status?.trial || ["internal_operation", "free", "paid", "paid_grace"].includes(usage.phase)) setScreen("status");
    else setScreen(previous => previous === "status" ? "guide" : previous);
    if (usage.freshness !== "current") setMessage(next.status ? "현재 연결을 확인할 수 없어 마지막 확인 상태를 표시합니다." : "연결 후 매장의 이용 상태를 확인해주세요.");
    return next;
  };
  const applySubscriptionView = result => {
    const next = validateStoreSubscriptionView(result);
    cardViewScope.current = cardScopeKey;
    setView(previous => previous ? { ...previous, subscriptionStatus: next } : previous);
    return next;
  };
  const currentScopeKey = () => JSON.stringify([actor?.id, actor?.storeId, actor?.authGrantId ?? null]);
  const callSubscription = async request => {
    if (!["confirmPaymentMethodRegistration", "confirmPaidSubscriptionApplication"].includes(request?.action)) assertStoreReleaseSubscriptionAction(request?.action);
    if (!subscriptionApiRef.current) throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_UNAVAILABLE"), { code: "HQ_STORE_SUBSCRIPTION_UNAVAILABLE" });
    const scope = currentScopeKey();
    const result = await subscriptionApiRef.current(request);
    if (!alive.current || scopeKeyRef.current !== scope) throw Object.assign(new Error("BENEFIT_SESSION_CHANGED"), { code: "BENEFIT_SESSION_CHANGED" });
    return applySubscriptionView(result);
  };
  const commitRefund = flow => {
    refundFlowRef.current = flow; setRefundFlow(flow);
    if (flow) subscriptionRefundDrafts.set(flow.scopeKey, { ...flow, open: false });
  };
  const runRefund = async (mode, supplied = null) => {
    let flow = supplied ?? refundFlowRef.current;
    if (!active || busyRef.current || !isStoreManagerActor(actor) || actor?.authenticated !== true || !flow || flow.scopeKey !== cardScopeKey
      || !subscriptionApiRef.current || !apiRef.current) return;
    if (!["preview", "confirm", "reconcile"].includes(mode) || mode === "preview" && flow.step === "unknown") return;
    if (mode === "confirm" && flow.step !== "review") return;
    const identity = cardIdentityRef.current, operation = { identity };
    const current = () => alive.current && activeRef.current && cardIdentityRef.current === identity && refundOperation.current === operation;
    let request;
    if (mode === "preview") {
      flow = { ...flow, step: "loading", result: null, confirmRequest: null, reconcileRequestId: null, refundRequestId: null, previewRequestId: uuid() };
      request = { action: "previewRefund", requestId: flow.previewRequestId, subscriptionId: flow.subscriptionId, confirmed: true };
    } else if (mode === "confirm") {
      request = flow.confirmRequest ?? buildSubscriptionRefundConfirmRequest(flow.result, uuid());
      flow = { ...flow, step: "unknown", confirmRequest: request, refundRequestId: request.requestId };
    } else {
      const refundRequestId = flow.refundRequestId ?? flow.result?.requestId;
      if (!refundRequestId) return;
      flow = { ...flow, step: "unknown", refundRequestId, reconcileRequestId: flow.reconcileRequestId ?? uuid() };
      request = { action: "reconcileRefund", requestId: flow.reconcileRequestId, refundRequestId, confirmed: true };
    }
    refundOperation.current = operation; busyRef.current = true; setBusy(true); setRefundError(""); commitRefund(flow);
    try {
      const result = mode === "preview" ? await subscriptionApiRef.current(request)
        : await apiRef.current({ ...request, action: request.action === "confirmRefund" ? "confirmSubscriptionRefund" : "reconcileSubscriptionRefund" });
      if (!current()) return;
      const response = validateStoreSubscriptionView(mode === "preview" ? result : validateStoreUsageView(result).subscriptionStatus);
      const refund = validateStoreSubscriptionRefund(response.refund);
      const existingIntent = mode === "preview" && ["confirmed", "unknown"].includes(refund?.state);
      const expectedRefund = flow.confirmRequest ?? flow.result;
      if (!refund || response.status.organizationId !== flow.organizationId || response.status.storeId !== flow.storeId
        || response.status.subscription?.subscriptionId !== flow.subscriptionId || refund.subscriptionId !== flow.subscriptionId
        || !existingIntent && refund.requestId !== (mode === "preview" ? flow.previewRequestId : flow.refundRequestId)
        || mode !== "preview" && expectedRefund && (refund.orderId !== expectedRefund.orderId || refund.refundAmount !== expectedRefund.refundAmount)
        || mode !== "preview" && !["confirmed", "unknown"].includes(refund.state)) throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE"), { code: "HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE" });
      if (mode === "preview" && refund.state === "confirmed") {
        // Another device may have completed the refund after this screen loaded.
        // Refresh entitlement before showing its completion on this device.
        flow = { ...flow, refundRequestId: refund.requestId };
        const refreshed = validateStoreUsageView(await apiRef.current({ action: "status" }));
        if (!current()) return;
        const latest = refreshed.subscriptionStatus?.status, receipt = latest?.subscription?.refund;
        if (latest?.organizationId !== flow.organizationId || latest?.storeId !== flow.storeId || receipt?.state !== "confirmed"
          || receipt.requestId !== refund.requestId || receipt.orderId !== refund.orderId || receipt.refundAmount !== refund.refundAmount
          || receipt.subscriptionId !== flow.subscriptionId) throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE"), { code: "HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE" });
        applyView(refreshed);
      } else if (mode === "preview") applySubscriptionView(response); else applyView(result);
      commitRefund({ ...flow, result: refund, refundRequestId: ["confirmed", "unknown"].includes(refund.state) ? refund.requestId : null,
        step: refund.state === "preview" ? "review" : refund.state === "unknown" ? "unknown" : "result" });
    } catch (error) {
      if (!current()) return;
      const code = error?.code ?? error?.message ?? "";
      const stale = mode === "confirm" && /REFUND_CHANGED|REFUND_NOT_AVAILABLE|REFUND_PREVIEW/.test(code);
      commitRefund({ ...flow, step: mode === "preview" && !flow.refundRequestId || stale ? "error" : "unknown", ...(stale ? { result: null, confirmRequest: null, refundRequestId: null } : {}) });
      setRefundError(refundErrorText(error));
    } finally { if (refundOperation.current === operation) { refundOperation.current = null; busyRef.current = false; if (alive.current) setBusy(false); } }
  };
  const openRefund = () => {
    if (!active || busyRef.current || !isStoreManagerActor(actor) || actor?.authenticated !== true || cardViewScope.current !== cardScopeKey) return;
    const currentSubscription = subscription(view), status = view?.subscriptionStatus?.status;
    if (!currentSubscription) return;
    const saved = refundFlowRef.current;
    const reusable = saved?.scopeKey === cardScopeKey && saved.subscriptionId === currentSubscription.subscriptionId && saved.storeId === status.storeId && saved.organizationId === status.organizationId;
    const serverResult = currentSubscription.refund;
    const base = { open: true, scopeKey: cardScopeKey, subscriptionId: currentSubscription.subscriptionId, organizationId: status.organizationId, storeId: status.storeId };
    if (serverResult && ["confirmed", "unknown"].includes(serverResult.state)) {
      commitRefund({ ...base, ...(reusable ? saved : {}), open: true, result: serverResult, step: serverResult.state === "unknown" ? "unknown" : "result", refundRequestId: serverResult.requestId }); setRefundError("");
    } else if (reusable && saved.step === "unknown") { commitRefund({ ...saved, open: true }); setRefundError(""); }
    else { commitRefund(base); void runRefund("preview", base); }
  };
  const closeRefund = () => {
    if (busyRef.current) return;
    const identity = cardIdentityRef.current;
    if (refundFlowRef.current) commitRefund({ ...refundFlowRef.current, open: false });
    setRefundError("");
    setTimeout(() => { if (alive.current && activeRef.current && cardIdentityRef.current === identity) refundButton.current?.focus({ preventScroll: true }); }, 0);
  };
  const openPaidApplication = async (planId, opener = null) => {
    if (!paidPlanIds.has(planId) || busyRef.current) return;
    applicationButton.current = opener;
    const scope = currentScopeKey();
    const preserved = applicationFlow && applicationFlow.planId === planId ? applicationFlow : null;
    if (preserved?.condition || preserved?.quote || preserved?.result) {
      setApplicationError(""); setApplicationFlow({ ...preserved, open: true }); return;
    }
    const requestId = uuid();
    const base = { open: true, step: "condition", planId, conditionRequestId: requestId, condition: null, cardReady: false, quoteRequestId: null, quote: null, applicationRequestId: null, result: null, billingConsent: false, subscriptionView: view?.subscriptionStatus ?? null };
    setApplicationError(""); setApplicationFlow(base); busyRef.current = true; setBusy(true);
    try {
      const subscriptionView = await callSubscription({ action: "preparePaidSubscriptionApplicationCondition", requestId, planId, confirmed: true });
      if (!alive.current || scopeKeyRef.current !== scope) return;
      setApplicationFlow(flow => flow?.planId === planId ? { ...flow, condition: subscriptionView.application, subscriptionView, step: "condition" } : flow);
    } catch (error) {
      if (!alive.current || scopeKeyRef.current !== scope) return;
      setApplicationError(applicationErrorText(error));
    } finally { if (alive.current && scopeKeyRef.current === scope) { setBusy(false); busyRef.current = false; } }
  };
  const closeApplicationFlow = () => {
    if (busyRef.current) return;
    setApplicationFlow(flow => flow ? { ...flow, open: false } : flow); setApplicationError("");
    setTimeout(() => (applicationButton.current ?? wideHeading.current ?? compactHeading.current)?.focus({ preventScroll: true }), 0);
  };
  const openCardChange = () => {
    if (!active || busyRef.current || !subscriptionApiRef.current || !cardRegistrationRef.current || !isStoreManagerActor(actor) || actor?.authenticated !== true) return;
    const previous = cardChangeFlowRef.current;
    const reusable = previous?.scopeKey === cardScopeKey && previous.step !== "complete"
      && previous.storeId === view?.subscriptionStatus?.status?.storeId && previous.organizationId === view?.subscriptionStatus?.status?.organizationId;
    const flow = reusable ? previous : { ...createStorePaymentMethodChangeFlow(view.subscriptionStatus), scopeKey: cardScopeKey };
    setCardChangeError(""); commitCardChange({ ...flow, open: true });
  };
  const closeCardChange = () => {
    if (busyRef.current) return;
    const identity = cardIdentityRef.current;
    const flow = cardChangeFlowRef.current;
    if (flow) commitCardChange({ ...flow, open: false });
    setCardChangeError("");
    setTimeout(() => { if (alive.current && activeRef.current && cardIdentityRef.current === identity) cardChangeButton.current?.focus({ preventScroll: true }); }, 0);
  };
  const continueCardChange = async () => {
    if (!active || busyRef.current || !isStoreManagerActor(actor) || actor?.authenticated !== true || cardChangeFlowRef.current?.scopeKey !== cardScopeKey) return;
    const identity = cardIdentityRef.current, flow = beginStorePaymentMethodChange(cardChangeFlowRef.current);
    const operation = { identity, requestId: flow.requestId };
    const current = () => alive.current && activeRef.current && cardIdentityRef.current === identity && cardChangeOperation.current === operation;
    const requireCurrent = () => { if (!current()) throw Object.assign(new Error("BENEFIT_SESSION_CHANGED"), { code: "BENEFIT_SESSION_CHANGED" }); };
    cardChangeOperation.current = operation; busyRef.current = true; setBusy(true); setCardChangeError(""); commitCardChange(flow);
    try {
      const result = await runStorePaymentMethodChange(flow, {
        exchange: input => subscriptionApiRef.current(input), register: input => cardRegistrationRef.current(input), requireCurrent,
        onProgress: next => { requireCurrent(); commitCardChange(next); applySubscriptionView(next.subscriptionView); },
      });
      requireCurrent(); commitCardChange(result); applySubscriptionView(result.subscriptionView);
    } catch (error) {
      if (!current()) return;
      commitCardChange(storePaymentMethodChangeFailure(cardChangeFlowRef.current, error)); setCardChangeError(cardChangeErrorText(error));
    } finally { if (cardChangeOperation.current === operation) { cardChangeOperation.current = null; busyRef.current = false; if (alive.current) setBusy(false); } }
  };
  const registerPaymentMethod = async () => {
    if (!active || busyRef.current || !applicationFlow?.planId) return;
    const flow = applicationFlow, scope = currentScopeKey(), cardRequestId = selectPaidApplicationCardRequestId(flow);
    busyRef.current = true; setBusy(true); setApplicationError("");
    try {
      let subscriptionView = flow.cardRestartRequired ? { ...flow.subscriptionView, registration: null } : flow.subscriptionView;
      let registration = subscriptionView?.registration ?? null;
      setApplicationFlow(current => current ? { ...current, cardRequestId, cardRestartRequired: false, subscriptionView } : current);
      const originalRequestId = flow.cardRequestId ?? flow.subscriptionView?.registration?.requestId ?? flow.subscriptionView?.status?.paymentMethod?.lastRequestId;
      if (originalRequestId && subscriptionView?.status?.paymentMethod?.state !== "registered") {
        const refreshed = await callSubscription({ action: "status" });
        if (!alive.current || scopeKeyRef.current !== scope) return;
        if (refreshed.status.paymentMethod.state === "registered") {
          if (refreshed.status.paymentMethod.lastRequestId !== originalRequestId) throw Object.assign(new Error("HQ_STORE_PAYMENT_METHOD_SCOPE_CHANGED"), { code: "HQ_STORE_PAYMENT_METHOD_SCOPE_CHANGED" });
          setApplicationFlow(current => current ? { ...current, step: "card", cardReady: true, subscriptionView: refreshed } : current);
          return;
        }
        subscriptionView = { ...subscriptionView, status: refreshed.status, registration: registration ?? refreshed.registration ?? null };
        registration = subscriptionView.registration;
      }
      if (subscriptionView?.status?.paymentMethod?.state !== "registered" && !registration) {
        subscriptionView = await callSubscription({ action: "preparePaymentMethodRegistration", requestId: cardRequestId, confirmed: true });
        registration = subscriptionView.registration;
        if (!alive.current || scopeKeyRef.current !== scope) return;
        setApplicationFlow(current => current ? { ...current, step: "card", cardRequestId, subscriptionView } : current);
      }
      if (subscriptionView?.status?.paymentMethod?.state !== "registered") {
        if (!registration || !cardRegistrationRef.current) throw Object.assign(new Error("HQ_STORE_PAYMENT_METHOD_REGISTRATION_REQUIRED"), { code: "HQ_STORE_PAYMENT_METHOD_REGISTRATION_REQUIRED" });
        setApplicationFlow(current => current ? { ...current, subscriptionView } : current);
        const recoverOnly = subscriptionView.status.paymentMethod.state === "registration_reauthentication_required";
        subscriptionView = applySubscriptionView(await cardRegistrationRef.current({ registration, recoverOnly, planId: flow.planId, condition: flow.condition, actor }));
      }
      if (!alive.current || scopeKeyRef.current !== scope) return;
      setApplicationFlow(current => current ? { ...current, step: "card", cardReady: true, cardRequestId: registration?.requestId ?? current.cardRequestId ?? cardRequestId, subscriptionView } : current);
    } catch (error) {
      if (!alive.current || scopeKeyRef.current !== scope) return;
      const needsNewCardAuth = (error?.code ?? error?.message) === "HQ_STORE_PAYMENT_METHOD_REAUTHENTICATION_REQUIRED";
      setApplicationFlow(current => current ? { ...current, step: "card", cardRequestId, cardRestartRequired: needsNewCardAuth, subscriptionView: needsNewCardAuth ? { ...current.subscriptionView, registration: null } : current.subscriptionView, cardReady: needsNewCardAuth ? false : current.cardReady, billingConsent: needsNewCardAuth ? false : current.billingConsent } : current);
      setApplicationError(applicationErrorText(error));
    } finally { if (alive.current && scopeKeyRef.current === scope) { setBusy(false); busyRef.current = false; } }
  };
  const prepareFinalQuote = async () => {
    if (!active || busyRef.current || !applicationFlow?.planId) return;
    const flow = applicationFlow, requestId = flow.quoteRequestId ?? uuid(), scope = currentScopeKey();
    busyRef.current = true; setBusy(true); setApplicationError("");
    try {
      const subscriptionView = await callSubscription({ action: "preparePaidSubscriptionApplication", requestId, planId: flow.planId, confirmed: true });
      if (!alive.current || scopeKeyRef.current !== scope) return;
      setApplicationFlow(current => current ? { ...current, step: "quote", quoteRequestId: requestId, quote: subscriptionView.application, subscriptionView, billingConsent: false, result: null } : current);
    } catch (error) {
      if (!alive.current || scopeKeyRef.current !== scope) return;
      if (isQuoteChangedError(error)) setApplicationFlow(current => current ? { ...current, step: "card", quoteRequestId: null, quote: null, applicationRequestId: null, result: null, billingConsent: false } : current);
      setApplicationError(applicationErrorText(error));
    } finally { if (alive.current && scopeKeyRef.current === scope) { setBusy(false); busyRef.current = false; } }
  };
  const submitPaidApplication = async () => {
    if (!active || busyRef.current || !applicationFlow?.quote || !applicationFlow.billingConsent) return;
    const flow = applicationFlow, requestId = flow.applicationRequestId ?? uuid(), scope = currentScopeKey();
    busyRef.current = true; setBusy(true); setApplicationError("");
    try {
      const subscriptionView = await callSubscription(buildPaidApplicationConfirmRequest({ requestId, quote: flow.quote }));
      if (!alive.current || scopeKeyRef.current !== scope) return;
      setApplicationFlow(current => current ? { ...current, step: "result", applicationRequestId: requestId, result: subscriptionView.application, subscriptionView } : current);
    } catch (error) {
      if (!alive.current || scopeKeyRef.current !== scope) return;
      setApplicationFlow(current => current ? (isQuoteChangedError(error) ? { ...current, step: "card", quoteRequestId: null, quote: null, applicationRequestId: null, result: null, billingConsent: false } : { ...current, applicationRequestId: requestId }) : current);
      setApplicationError(applicationErrorText(error));
    } finally { if (alive.current && scopeKeyRef.current === scope) { setBusy(false); busyRef.current = false; } }
  };
  const load = async action => {
    if (!active || busyRef.current || !apiRef.current) return;
    busyRef.current = true; setBusy(true); setMessage("");
    try {
      assertStoreReleaseTrialAction(action);
      const result = await apiRef.current(action === "start" ? { action, confirmed: true } : { action });
      if (!alive.current) return;
      applyView(result);
    } catch (error) {
      if (!alive.current) return;
      setView(previous => previous?.status ? { ...previous, freshness: "last_confirmed" } : previous);
      setMessage(errorText(error, action === "start"));
    } finally { if (alive.current) { setBusy(false); busyRef.current = false; } }
  };
  const closeRenewalFlow = () => {
    if (busyRef.current) return;
    setRenewalFlow(null); setRenewalError("");
    setTimeout(() => (renewalButton.current ?? renewalRegion.current)?.focus({ preventScroll: true }), 0);
  };
  const submitRenewalCancellation = async () => {
    if (!active || busyRef.current || !apiRef.current || !renewalFlow || !view) return;
    const currentSubscription = subscription(view);
    if (!currentSubscription?.subscriptionId) return;
    busyRef.current = true; setBusy(true); setRenewalError(""); setMessage("");
    try {
      const result = await apiRef.current({ action: renewalFlow.mode === "resume" ? "resumeSubscriptionRenewal" : "cancelSubscriptionRenewal", requestId: renewalFlow.requestId, subscriptionId: currentSubscription.subscriptionId, confirmed: true });
      if (!alive.current) return;
      applyView(result);
      setRenewalFlow(flow => flow ? { ...flow, step: "result" } : flow);
    } catch (error) {
      if (!alive.current) return;
      setRenewalError(errorText(error, false));
    } finally { if (alive.current) { setBusy(false); busyRef.current = false; } }
  };
  useEffect(() => {
    alive.current = true;
    scopeKeyRef.current = currentScopeKey();
    const saved = paidApplicationDrafts.get(scopeKeyRef.current);
    if (saved) setApplicationFlow(saved);
    void load("status");
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    const next = currentScopeKey();
    if (scopeKeyRef.current && scopeKeyRef.current !== next) {
      setApplicationFlow(paidApplicationDrafts.get(next) ?? null); setApplicationError("");
    }
    scopeKeyRef.current = next;
  }, [actor?.id, actor?.storeId, actor?.authGrantId]);
  useEffect(() => { rememberPaidApplicationDraft(scopeKeyRef.current, applicationFlow); }, [applicationFlow]);
  useEffect(() => {
    if (cardChangeOperation.current && cardChangeOperation.current.identity !== cardIdentityRef.current) {
      cardChangeOperation.current = null; busyRef.current = false; setBusy(false);
    }
    if (cardRestoreScope.current !== cardScopeKey) {
      if (cardRestoreScope.current) paymentMethodChangeDrafts.delete(cardRestoreScope.current);
      cardRestoreScope.current = cardScopeKey;
      const saved = paymentMethodChangeDrafts.get(cardScopeKey) ?? null;
      cardChangeFlowRef.current = saved; setCardChangeFlow(saved); setCardChangeError("");
    } else if (!active && cardChangeFlowRef.current?.open) commitCardChange({ ...cardChangeFlowRef.current, open: false });
  }, [cardScopeKey, active]);
  useEffect(() => {
    if (refundOperation.current && refundOperation.current.identity !== cardIdentityRef.current) {
      refundOperation.current = null; busyRef.current = false; setBusy(false);
    }
    if (refundScope.current !== cardScopeKey) {
      if (refundScope.current) subscriptionRefundDrafts.delete(refundScope.current);
      refundScope.current = cardScopeKey;
      const saved = subscriptionRefundDrafts.get(cardScopeKey) ?? null;
      refundFlowRef.current = saved; setRefundFlow(saved); setRefundError("");
    } else if (!active && refundFlowRef.current?.open) commitRefund({ ...refundFlowRef.current, open: false });
  }, [cardScopeKey, active]);
  useEffect(() => {
    if (!active || !refundFlow?.open || refundFlow.scopeKey !== cardScopeKey || !refundDialog.current) return;
    if (!refundDialog.current.open) refundDialog.current.showModal();
    refundTitle.current?.focus({ preventScroll: true });
  }, [refundFlow?.open, refundFlow?.step, cardScopeKey, active]);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [screen]);
  useEffect(() => {
    if (!renewalFlow || !renewalDialog.current) return;
    const dialog = renewalDialog.current;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
  }, [renewalFlow]);
  useEffect(() => { renewalTitle.current?.focus({ preventScroll: true }); }, [renewalFlow?.step]);
  useEffect(() => {
    if (!applicationFlow?.open || !applicationDialog.current) return;
    const dialog = applicationDialog.current;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
  }, [applicationFlow?.open]);
  useEffect(() => { applicationTitle.current?.focus({ preventScroll: true }); }, [applicationFlow?.step, applicationFlow?.open]);
  useEffect(() => {
    if (!cardChangeFlow?.open || cardChangeFlow.scopeKey !== cardScopeKey || !active || !cardChangeDialog.current) return;
    const dialog = cardChangeDialog.current;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    cardChangeTitle.current?.focus({ preventScroll: true });
  }, [cardChangeFlow?.open, cardChangeFlow?.step, cardScopeKey, active]);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 700px)");
    let focused = root.current?.contains(document.activeElement) ? document.activeElement : null;
    const focusIn = event => {
      // A CSS-hidden focused control can become BODY before matchMedia fires.
      // Retain only that control, not a deliberate move to another surface.
      if (event.target === document.body && focused?.isConnected && !focused.getClientRects().length) return;
      focused = root.current?.contains(event.target) ? event.target : null;
    };
    const focusOut = event => {
      if (event.target === focused && (event.relatedTarget && event.relatedTarget !== document.body || focused.getClientRects().length)) focused = null;
    };
    const pointerDown = event => { if (!focused?.contains(event.target)) focused = null; };
    const changed = event => {
      const hidden = root.current?.querySelector(event.matches ? ".store-trial-wide" : ".store-trial-compact");
      const current = document.activeElement === document.body ? focused : document.activeElement;
      if (activeRef.current && current?.isConnected && hidden?.contains(current)) (event.matches ? compactHeading : wideHeading).current?.focus();
    };
    document.addEventListener("focusin", focusIn);
    document.addEventListener("focusout", focusOut);
    document.addEventListener("pointerdown", pointerDown, true);
    media.addEventListener("change", changed);
    return () => {
      media.removeEventListener("change", changed);
      document.removeEventListener("focusin", focusIn);
      document.removeEventListener("focusout", focusOut);
      document.removeEventListener("pointerdown", pointerDown, true);
    };
  }, []);
  const usage = view ? storeUsageState(view) : null;
  const status = view?.status, trial = status?.trial, fresh = usage?.freshness === "current";
  const internal = status?.phase === "internal_operation", paid = usage?.phase === "paid", paidGrace = usage?.phase === "paid_grace", free = usage?.phase === "free", hasStatus = !!trial || internal || free || paid || paidGrace;
  const canStart = active && fresh && status?.phase === "not_started" && !busy;
  const plan = plans[selected];
  const paidApplicationPcNote = !subscriptionApi ? <p className="trial-note">유료 상품 신청은 매장 PC에서 진행해주세요.</p> : null;
  const cardChangeStatus = cardViewScope.current === cardScopeKey && view?.subscriptionStatus?.freshness === "current" ? view.subscriptionStatus.status : null;
  const visibleCardChangeFlow = active && cardChangeFlow?.scopeKey === cardScopeKey ? cardChangeFlow : null;
  const widePlans = <section className="store-trial-wide"><h2 tabIndex={-1} ref={wideHeading}>{plans.length}개 상품을 한눈에 비교하세요</h2><p>위 단계는 아래 단계의 기능을 모두 포함합니다.</p>{paidApplicationPcNote}<div className="store-trial-plans">{plans.map((item, index) => <article key={item.id} className="store-trial-plan"><div><span className="eyebrow">0{index + 1}</span><h3>{item.name}</h3><p className="trial-plan-lead">{item.lead}</p><p className="trial-price">{item.priceLabel ?? "요금 검토 중"}</p></div><div><p className="trial-included-label">{index ? `${plans[index - 1].name}의 모든 기능에 추가` : "기본으로 포함"}</p>{features(item.items)}<details><summary>포함 기능 전체 보기</summary>{included(index)}{item.note && <p className="trial-note">{item.note}</p>}</details>{paidPlanIds.has(item.id) && <button type="button" className="secondary-button store-paid-apply-button" disabled={!active || busy || !subscriptionApi} onClick={event => openPaidApplication(item.id, event.currentTarget)}>{item.name} 신청 조건 보기</button>}</div></article>)}</div></section>;
  const title = screen === "confirm" ? "30일 무료체험을 시작할까요?" : screen === "status" ? internal || free || paid || paidGrace ? "우리 매장의 이용 상태" : "우리 매장의 체험 기간" : "매장 이용 안내";
  const openSite = async () => {
    if (!active || busy || siteOpening || !openSubscriptionSite) return;
    const captured = currentScopeKey(); setSiteOpening(true); setSiteMessage("");
    try {
      await openSubscriptionSite();
      if (alive.current && activeRef.current && captured === scopeKeyRef.current) setSiteMessage("브라우저에서 구독 관리를 열었습니다. 관리하는 동안 매장 프로그램을 켜 두세요.");
    } catch {
      if (alive.current && activeRef.current && captured === scopeKeyRef.current) setSiteMessage("구독 관리 창을 열지 못했습니다. 현재 매장관리자 로그인과 본사 연결을 확인해주세요.");
    } finally { if (alive.current) setSiteOpening(false); }
  };
  if (!STORE_RELEASE_POLICY.subscriptionsEnabled && !subscription(view)) return <div ref={root} className="workspace-page store-trial-guide has-trial">
    <FreeLightStoreGuide status={status} internal={internal} fresh={fresh} busy={busy} canRefresh={active && !!api} message={message}
      onRefresh={() => load("status")} onReturn={onReturn} returnLabel={returnLabel}>
      {hasStatus && <DeviceUsagePanel view={view} />}
    </FreeLightStoreGuide>
  </div>;
  return <div ref={root} className={`workspace-page store-trial-guide${hasStatus ? " has-trial" : ""}`}>
    {!STORE_RELEASE_POLICY.subscriptionsEnabled && <p className="store-trial-message">{STORE_COMMERCIALIZATION_PAUSED_MESSAGE} 기존 결제 내역 확인·갱신 중단·환불 처리는 유지합니다.</p>}
    <header className="store-trial-heading"><p className="eyebrow">매장 이용 안내</p><h1 ref={heading} tabIndex={-1}>{title}</h1><p>{!STORE_RELEASE_POLICY.subscriptionsEnabled ? "현재 이용 상태와 기존 결제 이력을 확인하세요. 새 유료 신청은 받지 않습니다." : internal ? "내부 운영 상태와 상품 안내를 확인하세요." : "무료 기본형과 30일 체험, 우리 매장에 맞는 상품을 확인하세요."}</p></header>
    {STORE_RELEASE_POLICY.subscriptionsEnabled && openSubscriptionSite && <div className="store-trial-site-entry"><button type="button" className="secondary-button" disabled={!active || busy || siteOpening || !isStoreManagerActor(actor) || actor?.authenticated !== true} onClick={openSite}>{siteOpening ? "구독 관리 여는 중…" : "사이트에서 구독 관리"}</button>{siteMessage && <p role="status">{siteMessage}</p>}</div>}
    <div className="store-trial-toolbar"><p>{status ? <><strong>{status.storeName}</strong> · {fresh ? "중앙 확인" : "마지막 확인"} {time(status.checkedAt)} (한국시간)</> : "매장의 체험 상태를 확인해주세요."}</p><button type="button" className="secondary-button" onClick={() => load("status")} aria-disabled={busy} disabled={!active || !api}>{busy ? "확인 중…" : "상태 다시 확인"}</button></div>
    {message && <p className="store-trial-message" role="status">{message}</p>}
    {screen === "confirm" && <section className="store-trial-confirm" aria-label="체험 시작 확인">
      <h2>이 매장의 최초 체험을 시작합니다</h2><dl className="trial-period"><div><dt>매장</dt><dd>{status?.storeName}</dd></div><div><dt>시작 관리자</dt><dd>{actor?.name ?? actor?.displayName ?? "현재 매장관리자"}</dd></div></dl>
      <p>아래 시작 버튼을 눌러 중앙에서 시작이 확인된 시각부터 정확히 30일 동안 상위 상품 기능을 체험합니다.</p>
      {status && <details><summary>기간 계산 예시 보기</summary><p>직전 중앙 확인 시각 기준의 예시입니다. 실제 기간은 시작이 완료되면 표시됩니다.</p><Period trial={{ startedAt: status.checkedAt, endsAt: new Date(Date.parse(status.checkedAt) + STORE_TRIAL_DURATION_MS).toISOString() }} /></details>}
      <ul><li>카드 등록이 필요하지 않습니다. 체험 종료만으로 자동 청구하지 않습니다.</li>{view?.plan.proof?.payload.grant && <li>중앙에서 체험 종료를 확인하면 {freeOfferLabel} 이용으로 이어집니다.</li>}<li>같은 매장은 재설치·PC 교체·직원 변경으로 기간이 다시 시작되지 않습니다.</li><li>유료 이용은 상품과 결제수단을 따로 선택하고 동의한 뒤 신청합니다.</li></ul>
      <div className="store-trial-actions"><button type="button" className="primary-button" disabled={!canStart} onClick={() => load("start")}>{busy ? "시작 확인 중…" : "30일 무료체험 시작 확인"}</button><button type="button" className="secondary-button" disabled={busy} onClick={() => setScreen("guide")}>안내로 돌아가기</button></div>
    </section>}
    {screen !== "confirm" && <>
      {STORE_RELEASE_POLICY.subscriptionsEnabled && !hasStatus && widePlans}
      <section className="store-trial-card" aria-labelledby="store-trial-title"><div className="store-trial-intro">
        <p className="eyebrow">{hasStatus ? status.storeName : "상위 기능을 살펴보려면"}</p>
        <h2 id="store-trial-title">{internal ? <strong>{fresh ? "내부 운영 매장" : "마지막 확인 내부 운영"}</strong> : paid || paidGrace ? <strong>{paidGrace ? "유료 갱신 유예 중" : "유료 이용 중"}</strong> : free ? <strong>{fresh ? `${freeOfferLabel} 이용 중` : `마지막 확인 ${freeOfferLabel}`}</strong> : trial ? <strong>{!fresh ? "마지막 확인 체험 기간" : status.phase === "ended" ? "30일 무료체험 종료" : status.phase === "clock_uncertain" ? "체험 시각 확인 필요" : "30일 무료체험 중"}</strong> : <>카드 등록 없이<br /><strong>30일 무료체험</strong></>}</h2>
        <p>{internal ? "중앙에서 지정한 매장의 내부 운영 상태입니다." : paid ? "검증된 유료기간을 기준으로 현재 상품 기능을 이용합니다." : paidGrace ? "갱신 실패가 확인되어 기존 유료기간의 한도로 유예 중입니다." : free ? subscription(view)?.refund?.state === "confirmed" ? `환불 처리와 유료 이용 종료가 확인되어 ${freeOfferLabel} 이용으로 이어집니다.` : trial ? `최초 체험 종료가 확인되어 ${freeOfferLabel} 이용으로 이어집니다.` : `새 매장 등록과 연결을 마쳐 ${freeOfferLabel} 이용으로 시작했습니다.` : trial ? "같은 매장의 최초 체험 기간입니다." : "준비를 마친 매장관리자가 직접 시작합니다."}</p>
        <p className="trial-no-charge">{internal ? "구독료 청구·체험 만료 제한 제외" : paid ? "유료 상품 · 결제 확인 기간 기준" : paidGrace ? "유예 중 · 기존 유료기간 한도 유지" : free ? "무료 · 기간 제한 없음 · 카드 등록 없음" : "체험 종료만으로 자동 청구하지 않음"}</p>
        {hasStatus && <SubscriptionStatusNote view={view} />}
        {hasStatus && <ProviderCancellationNote subscription={subscription(view)} />}
        {hasStatus && <SubscriptionRefundNote refund={subscription(view)?.refund} />}
        {hasStatus && <PendingNextPeriodChangeNote subscription={subscription(view)} />}
        {STORE_RELEASE_POLICY.newTrialsEnabled && (!hasStatus || free && !trial) && <button type="button" className="primary-button" disabled={!canStart} onClick={() => setScreen("confirm")}>30일 무료체험 시작</button>}
      </div>
        <div className="store-trial-body">{internal ? <><h3>내부 운영에 적용되는 기준</h3><p>이 매장은 구독료 청구와 체험 만료 제한에서 제외됩니다.</p><p>직원의 역할·매장 권한과 자료 보호는 그대로 적용됩니다. 본사 권한이나 외부 유료 자료·AI 이용 권한을 추가로 부여하지 않습니다.</p>{trial && <p>기존 최초 체험 이력은 그대로 보관됩니다.</p>}{!fresh && <p>현재 내부 운영 적용 여부는 아직 확인되지 않았습니다. 위 안내는 마지막 중앙 확인 상태이며 연결 후 다시 확인해주세요.</p>}</> : paid || paidGrace ? <><h3>{paidGrace ? "유료 갱신 유예" : "우리 매장의 유료 이용"}</h3><p>{usage?.planId ? `${plans.find(item => item.id === usage.planId)?.name ?? usage.planId} 기준으로 확인되었습니다.` : "검증된 유료기간을 기준으로 확인되었습니다."}</p>{view?.deviceUsage?.policy?.periodStartsAt && view?.deviceUsage?.policy?.periodEndsAt && <p>이용 기간: {time(view.deviceUsage.policy.periodStartsAt)}부터 {time(view.deviceUsage.policy.periodEndsAt)}까지</p>}{view?.deviceUsage?.policy?.capturedAt && <p>현재 기간 한도 기준: {time(view.deviceUsage.policy.capturedAt)}</p>}{paidGrace && usage?.graceUntil && <p>확인된 유예 종료: {time(usage.graceUntil)}</p>}{!fresh && <p>현재 연결을 확인하지 못해 마지막 확인 상태를 표시합니다. 확인대기 상태만으로 유료기간을 새로 연장하거나 무료로 바꾸지 않습니다.</p>}</> : free ? <>
          <h3>우리 매장의 {freeOfferLabel} 이용</h3><p>{STORE_RELEASE_POLICY.subscriptionsEnabled ? "고객 기본정보 등록·조회, 글 차팅 작성·수정과 그림 차팅을 기간 제한 없이 이용합니다." : "고객 관리·글·그림 차팅과 급여·세금·보험·명세서 기능을 무료로 이용합니다."} 직원의 역할·매장 권한과 자료 보호는 그대로 적용됩니다.</p>
          {trial ? <details><summary>최초 체험 이력 보기</summary><Period trial={trial} /></details> : STORE_RELEASE_POLICY.newTrialsEnabled ? <p>상위 기능의 30일 체험은 매장관리자가 별도로 시작합니다. 이 안내를 읽거나 업무로 돌아가도 체험은 시작되지 않습니다.</p> : null}
          {!fresh && <p>현재 연결을 확인하지 못해 마지막 확인 상태를 표시합니다. 연결이 끊겼다는 이유로 이용기간을 끝내거나 상품을 바꾸지 않습니다.</p>}
        </> : trial ? <><h3>우리 매장의 체험 기간</h3><Period trial={trial} />{view?.plan.proof?.payload.grant && <p>중앙에서 체험 종료를 확인하면 {freeOfferLabel} 이용으로 이어집니다.</p>}{!fresh && <p>통신이 끊긴 동안의 현재 상태는 아직 확인되지 않았습니다. 위 기간은 마지막 중앙 확인 이력입니다.</p>}{status.phase === "clock_uncertain" && <p>중앙 시각을 다시 확인해주세요. 저장된 최초 기간은 유지됩니다.</p>}</> : <><h3>무료 기본형과 상위 기능 체험</h3><ol className="store-trial-facts"><li><strong>무료 기본형은 기간 제한 없이</strong><span>고객 기본정보 등록·조회와 글·그림 차팅을 포함합니다.</span></li><li><strong>시작이 확인된 시각부터 정확히 30일</strong><span>설치하거나 안내를 열 때 시작되지 않습니다. 기간은 한국시간으로 표시합니다.</span></li><li><strong>하드까지, 직원의 역할 범위 안에서 체험</strong><span>상품 기능과 직원·매장 권한을 따로 적용합니다.</span></li><li><strong>유료 이용은 별도로 선택하고 동의</strong><span>매장관리자가 상품과 결제수단을 선택하고 별도로 신청합니다.</span></li></ol></>}
          {STORE_RELEASE_POLICY.newTrialsEnabled && !internal && <details><summary>체험 전 알아둘 내용</summary><p>재설치·PC 교체·직원 변경으로 같은 매장의 체험을 새로 시작하지 않습니다.</p><p>외부 유료 자료·AI의 실제 체험 제공 범위는 비용 조건을 확인한 뒤 안내합니다.</p></details>}</div></section>
      {hasStatus && <DeviceUsagePanel view={view} />}
      {STORE_RELEASE_POLICY.subscriptionsEnabled && hasStatus && cardChangeStatus?.subscription && cardChangeStatus.paymentMethod.state === "registered" && <section className="store-renewal-management" aria-labelledby="store-payment-change-heading">
        <div><p className="eyebrow">현재 구독</p><h2 id="store-payment-change-heading">결제 카드 관리</h2><p>{formatStorePaymentCardSummary(cardChangeStatus.paymentMethod)}</p><p>카드 등록 확인: {optionalTime(cardChangeStatus.paymentMethod.registeredAt)}</p><p>카드 변경은 구독 신청·새 청구와 별도로 진행합니다.</p>{(!subscriptionApi || !paymentMethodRegistrationAdapter) && <p className="trial-note">결제 카드 변경은 매장 PC에서 진행해주세요.</p>}</div>
        <button type="button" className="secondary-button" ref={cardChangeButton} disabled={!active || busy || !subscriptionApi || !paymentMethodRegistrationAdapter || !isStoreManagerActor(actor) || actor?.authenticated !== true} onClick={openCardChange}>{cardChangeFlow?.scopeKey === cardScopeKey && cardChangeFlow.requestId && cardChangeFlow.step !== "complete" ? "카드 변경 결과 확인" : "결제 카드 변경"}</button>
      </section>}
      <PaymentMethodChangeDialog flow={visibleCardChangeFlow} busy={busy} active={active} dialogRef={cardChangeDialog} titleRef={cardChangeTitle} error={cardChangeError} registrationHelp={registrationHelp} onClose={closeCardChange} onContinue={continueCardChange} />
      {cardChangeStatus?.subscription && <section className="store-renewal-management" aria-labelledby="store-refund-management-title"><div><p className="eyebrow">유료 이용 종료·환불</p><h2 id="store-refund-management-title">환불 조건과 결과 확인</h2><p>결제 후 48시간 동안 남은 기간에 비례해 환불액을 자동 계산합니다. 이후에도 청약철회·중도 해지를 별도로 요청할 수 있습니다.</p></div>
        <button type="button" ref={refundButton} className="secondary-button" disabled={!active || busy || !subscriptionApi || !api || !isStoreManagerActor(actor) || actor?.authenticated !== true} onClick={openRefund}>{["confirmed", "unknown"].includes(cardChangeStatus.subscription.refund?.state) || refundFlow?.step === "unknown" ? "환불 결과 확인" : "환불 조건 확인"}</button></section>}
      <SubscriptionRefundDialog flow={refundFlow?.scopeKey === cardScopeKey ? refundFlow : null} active={active} busy={busy} error={refundError} dialogRef={refundDialog} titleRef={refundTitle} canCancelRenewal={hasPendingRenewalCancellation(view)}
        onClose={closeRefund} onPreview={() => runRefund("preview")} onConfirm={() => runRefund("confirm")} onReconcile={() => runRefund("reconcile")}
        onCancelRenewal={() => { if (busyRef.current) return; commitRefund({ ...refundFlowRef.current, open: false }); setRenewalError(""); setRenewalFlow({ step: "confirm", mode: "cancel", requestId: uuid() }); }} />
      {hasStatus && <RenewalManagement view={view} active={active} busy={busy} flow={renewalFlow} error={renewalError} actionRef={renewalButton} regionRef={renewalRegion} dialogRef={renewalDialog} titleRef={renewalTitle}
        onOpen={mode => { setRenewalError(""); setRenewalFlow({ step: "confirm", mode: mode === "resume" ? "resume" : "cancel", requestId: uuid() }); }} onClose={closeRenewalFlow} onSubmit={submitRenewalCancellation} />}
      <PaidApplicationDialog flow={applicationFlow} busy={busy} active={active} dialogRef={applicationDialog} titleRef={applicationTitle} error={applicationError} registrationHelp={registrationHelp}
        onClose={closeApplicationFlow} onRegisterCard={registerPaymentMethod} onPrepareQuote={prepareFinalQuote}
        onConsentChange={value => setApplicationFlow(flow => flow ? { ...flow, billingConsent: value } : flow)} onSubmit={submitPaidApplication} />
      {hasStatus && <div className="store-trial-actions"><button type="button" className="primary-button" onClick={onReturn}>{returnLabel}</button>{STORE_RELEASE_POLICY.subscriptionsEnabled && <button type="button" className="secondary-button" onClick={() => { wideHeading.current?.focus(); compactHeading.current?.focus(); }}>상품 안내 보기</button>}</div>}
      {STORE_RELEASE_POLICY.subscriptionsEnabled && hasStatus && widePlans}
      {STORE_RELEASE_POLICY.subscriptionsEnabled && <section className="store-trial-compact"><h2 ref={compactHeading} tabIndex={-1}>상품별로 살펴보세요</h2><p>아래 선택은 상품 안내만 바꾸며 신청되지 않습니다.</p><fieldset className="trial-plan-picker"><legend>상품 안내 선택</legend>{plans.map((item, index) => <label key={item.id}><input type="radio" name="store-plan-guide" checked={selected === index} onChange={() => setSelected(index)} /><span><strong>{item.name}</strong><small>{item.lead}</small></span></label>)}</fieldset><article className="trial-selected-plan"><header><h3>{plan.name}<small>{plan.lead}</small></h3><p className="trial-price">{plan.priceLabel ?? "요금 검토 중"}</p></header><p>{selected ? `${plans[selected - 1].name}까지의 모든 기능을 포함합니다.` : "고객 관리와 기본 차팅에 필요한 기능입니다."}</p><h4>{selected ? "이 단계에서 추가되는 기능" : "포함되는 기능"}</h4>{features(plan.items)}{plan.note && <p className="trial-note">{plan.note}</p>}{selected > 0 && <details key={plan.id}><summary>아래 단계까지 포함한 기능 전체 보기</summary>{included(selected)}</details>}{selected > 0 && <button type="button" className="secondary-button store-paid-apply-button" disabled={!active || busy || !subscriptionApi} onClick={event => openPaidApplication(plan.id, event.currentTarget)}>{plan.name} 신청 조건 보기</button>}{selected > 0 && !subscriptionApi && paidApplicationPcNote}</article><p className="sr-only" role="status">{plan.name}의 상품 안내를 표시했습니다. 신청은 이루어지지 않습니다.</p></section>}
      <section className="store-trial-common"><div><p className="eyebrow">모든 상품에 공통</p><h2>상품이 달라도 지켜지는 기준</h2><p>{freeOfferLabel} 이용에는 기간 제한이 없습니다. 상품은 매장 단위이며, 직원은 같은 매장 상품과 각자의 직무 권한 범위에서 이용합니다.</p></div><ul>{STORE_COMMON_PROTECTIONS.map(protection => <li key={protection.id}>{protection.text}</li>)}</ul></section>
    </>}
  </div>;
}
