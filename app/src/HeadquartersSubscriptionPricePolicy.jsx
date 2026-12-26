import { WON_INPUT_PATTERN } from "./money.js";
import { DEFAULT_SUBSCRIPTION_RENEWAL_GRACE_DAYS, DEFAULT_SUBSCRIPTION_RETRY_INTERVALS_TEXT, parseSubscriptionPriceMoney, subscriptionMoneyReading, subscriptionMoneyText, subscriptionPlanLead, subscriptionPlanName, subscriptionPriceDraft, subscriptionPriceSummary, subscriptionPriceSummaryFromInput } from "./domain/storeSubscriptionPricePolicyUi.js";

function SeparatePlans() {
  return <div className="hq-price-separate-plans"><div><strong>무료 기본형</strong><span>무료 · 기간 제한 없음</span></div><div><strong>30일 무료체험</strong><span>월요금표와 별도 기준 · 카드 없이 시작</span></div></div>;
}
function TaxNote() {
  return <aside className="hq-price-note"><strong>부가세 포함 최종 월 결제금액</strong><p>매장이 실제로 낼 월 결제금액을 입력합니다. 실제 금액이 정해지지 않은 상품은 빈칸으로 둡니다.</p></aside>;
}
function BillingPolicy({ children }) {
  return <section className="hq-price-billing" aria-label="공통 결제 기준"><div><h4>모든 유료 상품의 공통 결제 기준</h4><ul><li>첫 정상 결제일 기준으로 매월 같은 일·시각에 갱신합니다. 해당 날짜가 없는 달만 그달 말일로 맞춥니다.</li><li>체험 중 신청하면 체험이 끝날 때 처음 결제합니다.</li><li>결제 실패가 확인되면 기존 유료기간 끝부터 저장된 유예 기준을 적용합니다.</li><li>재청구는 처음 실패한 날을 기준으로 저장된 간격에 맞춰 시도합니다.</li></ul></div>{children}</section>;
}
function RetryPolicyText({ policy }) {
  if (!policy) return `${DEFAULT_SUBSCRIPTION_RETRY_INTERVALS_TEXT}일 · 최대 3회 · 최초 제시값`;
  return `${policy.intervalsDays.join(" · ")}일 · 최대 ${policy.maxAttempts}회`;
}
function PriceTable({ values, before = null, onChange = null, autoFocus = false }) {
  const previous = before?.policy ?? null;
  return <div className="business-table hq-price-table"><table className="data-table"><caption>유료 5개 상품의 월요금 · 원화 / 월</caption><colgroup><col className="plan-column" /><col className="before-column" /><col className="input-column" /></colgroup>
    <thead><tr><th scope="col">상품</th><th scope="col">현재 월요금</th><th scope="col">편집할 월요금</th></tr></thead><tbody>{values.prices.map((row, index) => {
      const saved = previous?.prices?.find(item => item.planId === row.planId)?.amount ?? null;
      return <tr key={row.planId}><th scope="row">{subscriptionPlanName(row.planId)}<small>{subscriptionPlanLead(row.planId)}</small></th><td data-label="현재 월요금">{subscriptionMoneyText(saved)}</td><td data-label="편집할 월요금">{onChange ? <><label className="hq-price-input"><span className="sr-only">{subscriptionPlanName(row.planId)} 월요금</span><input inputMode="numeric" pattern={WON_INPUT_PATTERN} maxLength={16} placeholder="미설정" value={row.amount} autoFocus={autoFocus && index === 0} onChange={event => onChange({ ...values, prices: values.prices.map((item, i) => i === index ? { ...item, amount: event.target.value } : item) })} /><span aria-hidden="true">원</span></label><small>{subscriptionMoneyReading(row.amount)}</small></> : subscriptionMoneyText(parseSubscriptionPriceMoney(row.amount))}</td></tr>;
    })}</tbody></table></div>;
}
function NoticeView({ title, version, text }) {
  return <section className="hq-price-notice-view"><h4>{title}</h4><dl><div><dt>안내문 버전</dt><dd>{version ?? "저장된 안내문 없음"}</dd></div></dl>{text ? <pre>{text}</pre> : <p>저장된 자동결제 안내문이 없습니다.</p>}</section>;
}

export function HeadquartersSubscriptionPricePolicy({ record, disabled, onEdit, onRefresh, headingRef }) {
  const values = subscriptionPriceDraft(record);
  const policy = record?.policy;
  return <section className="hq-subscription-price" aria-label="상품별 월요금과 자동결제 안내문"><header className="business-heading"><div><h3 ref={headingRef} tabIndex={-1}>상품별 월요금·자동결제 안내문</h3>
    <p>{record ? `중앙에 저장됨 · 기준 ${record.revision}` : "아직 중앙에 저장되지 않았습니다. 실제 금액과 안내문이 정해지면 저장합니다."}</p></div>
    <button type="button" className="secondary-button" aria-disabled={disabled} onClick={() => { if (!disabled) onRefresh(); }}>요금표 다시 읽기</button></header>
    <SeparatePlans /><TaxNote />
    <BillingPolicy><div className="hq-price-grace"><strong>기본 결제 실패 유예</strong><span>{policy ? `${policy.renewalGraceDays}일` : `${DEFAULT_SUBSCRIPTION_RENEWAL_GRACE_DAYS}일 · 최초 제시값`}</span><small>기존 계약의 유예 기준은 당시 원문을 유지합니다.</small><strong>확정 실패 재청구</strong><span><RetryPolicyText policy={policy?.chargeRetry} /></span><small>분실·정지·만료 카드처럼 조치가 필요한 실패는 자동 재청구하지 않습니다.</small></div></BillingPolicy>
    <PriceTable values={values} before={record} />
    <details className="hq-price-notice" open={!!policy?.notice?.text}><summary>자동결제 안내문 확인</summary><NoticeView title="현재 저장안" version={policy?.notice?.version} text={policy?.notice?.text} /></details>
    <p>요금표 저장은 기존 계약 당시 약정요금과 안내문을 덮지 않습니다. 신규 가입·매장관리자 상품 변경·재가입부터 새 기준을 확인합니다.</p>
    <div className="business-actions"><button type="button" className="primary-button" disabled={disabled} onClick={onEdit}>월요금·안내문 수정</button></div>
  </section>;
}

export function SubscriptionPriceEditor({ values, before, onChange, revealNotice = false }) {
  return <><h3>상품별 월요금·자동결제 안내문 수정</h3><p>다섯 유료 상품의 월요금을 비교하고, 매장이 유료 신청 전에 읽을 안내문 원문을 함께 확인합니다.</p>
    <SeparatePlans /><TaxNote />
    <BillingPolicy><div className="hq-price-grace"><label>기본 결제 실패 유예<input inputMode="numeric" pattern="[0-9]*" maxLength={2} value={values.renewalGraceDays} onChange={event => onChange({ ...values, renewalGraceDays: event.target.value })} /></label><span>일</span><small>0~60일. 초기 기준은 7일이며 신규·다음 계약부터 적용됩니다.</small><label>확정 실패 재청구 최대 횟수<input inputMode="numeric" pattern="[0-9]*" maxLength={2} value={values.retryMaxAttempts} onChange={event => onChange({ ...values, retryMaxAttempts: event.target.value })} /></label><label>최초 실패일 기준 재청구 간격<input inputMode="numeric" pattern="[0-9, ]*" maxLength={40} value={values.retryIntervalsDays} onChange={event => onChange({ ...values, retryIntervalsDays: event.target.value })} /></label><small>쉼표나 공백으로 구분합니다. 예: 1, 3, 5. 간격 개수는 최대 횟수와 같아야 합니다.</small></div></BillingPolicy>
    <PriceTable values={values} before={before} autoFocus onChange={onChange} />
    <details className="hq-price-notice" open={revealNotice}><summary>안내문 펼쳐서 편집</summary><div className="hq-price-notice-editor"><NoticeView title="현재 저장안" version={before?.policy?.notice?.version} text={before?.policy?.notice?.text} />
      <section><h4>변경안</h4><p>버전은 저장할 때 자동으로 구분합니다. 금액만 바꾸면 기존 안내문 버전을 유지합니다.</p><label>매장이 읽을 안내문 원문<textarea rows={8} required value={values.noticeText} onChange={event => onChange({ ...values, noticeText: event.target.value })} /></label><small>줄바꿈과 문단은 그대로 보관합니다. 공백뿐인 내용은 저장할 수 없습니다.</small></section></div></details></>;
}

export function SubscriptionPriceReview({ before, values, input = null }) {
  const summary = input ? subscriptionPriceSummaryFromInput(before, input) : subscriptionPriceSummary(before, values), after = summary.input;
  return <><p>{before ? `중앙 기준 ${before.revision}의 변경 내용을 확인합니다.` : "상품별 월요금과 안내문을 처음으로 중앙에 저장합니다."}</p>
    <TaxNote /><dl className="hq-price-summary">{summary.priceRows.map(row => <div key={row.planId} className={row.changed ? "is-changed" : undefined}><dt>{subscriptionPlanName(row.planId)}</dt><dd>{row.changed && <><del>{subscriptionMoneyText(row.before)}</del><span aria-hidden="true"> → </span></>}{subscriptionMoneyText(row.amount)}</dd></div>)}
      <div className={summary.graceChanged ? "is-changed" : undefined}><dt>기본 결제 실패 유예</dt><dd>{summary.graceChanged && <><del>{before?.policy?.renewalGraceDays ?? "미저장"}일</del><span aria-hidden="true"> → </span></>}{after.renewalGraceDays}일</dd></div>
      <div className={summary.retryChanged ? "is-changed" : undefined}><dt>확정 실패 재청구</dt><dd>{summary.retryChanged && before?.policy?.chargeRetry && <><del>{before.policy.chargeRetry.intervalsDays.join(" · ")}일 · 최대 {before.policy.chargeRetry.maxAttempts}회</del><span aria-hidden="true"> → </span></>}{after.chargeRetry.intervalsDays.join(" · ")}일 · 최대 {after.chargeRetry.maxAttempts}회<small>기존 약정에는 소급하지 않고 신규·다음 약정부터 저장합니다.</small></dd></div>
      <div className={summary.noticeChanged ? "is-changed" : undefined}><dt>안내문 버전</dt><dd>{summary.noticeChanged && before?.policy?.notice?.version && <><del>{before.policy.notice.version}</del><span aria-hidden="true"> → </span></>}{after.notice.version}{summary.noticeChanged ? <small>본문 변경으로 새 버전을 자동 생성합니다.</small> : <small>본문이 같아 기존 버전을 유지합니다.</small>}</dd></div></dl>
    <div className="hq-price-notice-review"><NoticeView title="현재 저장안" version={before?.policy?.notice?.version} text={before?.policy?.notice?.text} /><NoticeView title="저장할 원문" version={after.notice.version} text={after.notice.text} /></div>
    <p>기존 신청·약정·주문은 당시 요금과 안내문 근거를 유지합니다. 이 변경은 신규 확인 자료부터 사용합니다.</p></>;
}