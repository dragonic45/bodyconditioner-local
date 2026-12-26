import { useEffect, useId, useRef, useState } from "react";
import { Desktop, DeviceMobile, CheckCircle, WarningCircle, Clock } from "@phosphor-icons/react";
import { buildBenefitBaselineReview } from "./domain/benefitBaselineReview.js";
import { createUuidV4 } from "./domain/clinic.js";
import "./benefitBaselineReview.css";

const statuses = { identical: "같은 이력", extended: "추가 이력 있음", "single-source": "한 기기에만 있음", review: "이력 확인 필요" };
const actions = { register: "처음 등록", grant: "추가 지급", adjust: "조정", consume: "사용", cancel: "취소", restore: "복원", correct: "정정" };
const issueLabels = {
  ACCOUNT_INVALID: "혜택 정보 확인", REGISTRATION_MISSING_OR_DUPLICATED: "처음 등록한 이력 확인", OPENING_MISMATCH: "첫 지급량 확인",
  ENTRY_INVALID: "사용 원본 확인", REFERENCE_MISSING: "취소·정정 원본 확인", REVERSAL_MISMATCH: "취소량 확인",
  DUPLICATE_REVERSAL: "겹친 취소 확인", CORRECTION_INCOMPLETE: "정정 묶음 확인", BALANCE_CHAIN_INCOMPLETE: "잔여량과 이력 확인",
  USAGE_INVALID: "이용량 확인", JOURNAL_INCOMPLETE: "거래 묶음 확인", PURCHASE_INCOMPLETE: "결합상품 약정 확인",
  ENTRY_ID_COLLISION: "같은 기록의 내용이 다름", TERMS_DIFFERENT: "구매 조건이 다름", DIVERGENT_HISTORY: "각 기기에 서로 다른 기록이 있음",
  JOURNAL_ID_COLLISION: "같은 거래의 원본이 다름", PURCHASE_ID_COLLISION: "같은 결합상품 약정의 원본이 다름",
};
const amount = (value, unit) => typeof value === "number" && Number.isFinite(value)
  ? `${value.toLocaleString("ko-KR", { maximumFractionDigits: 10 })}${{ amount: "원", session: "회", point: "P" }[unit] ?? ""}` : "확인 필요";
const dateText = value => new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));

function History({ entries, emptyText }) {
  if (!entries.length) return <p className="benefit-baseline-muted">{emptyText}</p>;
  // Dates are display order only; the domain never trusts a device clock to
  // decide which transaction supersedes another.
  const displayEntries = [...entries].sort((a, b) => (Date.parse(b.occurredAt) || 0) - (Date.parse(a.occurredAt) || 0) || a.id.localeCompare(b.id));
  return <ol className="benefit-baseline-history">{displayEntries.map(entry => <li key={entry.id}>
    <span><time dateTime={entry.occurredAt}>{Number.isFinite(Date.parse(entry.occurredAt)) ? dateText(entry.occurredAt) : "날짜 확인 필요"}</time><strong>{actions[entry.action] ?? "이력 확인"}</strong></span>
    <b>{entry.delta > 0 ? "+" : ""}{amount(entry.delta, entry.unit)}</b>
    {(entry.programNameSnapshot || entry.reasonNote) && <small>{entry.programNameSnapshot}{entry.programNameSnapshot && entry.reasonNote ? " · " : ""}{entry.reasonNote}</small>}
  </li>)}</ol>;
}

function ReviewForm({ review, canManage, busy, onPrepare, onDirtyChange }) {
  const formId = useId(), [choices, setChoices] = useState({}), [reason, setReason] = useState("");
  const intent = useRef(null);
  const [confirmed, setConfirmed] = useState(false);
  const [savedKey, setSavedKey] = useState("");
  const draftKey = JSON.stringify([choices, reason]);
  useEffect(() => { onDirtyChange?.(busy || ((Object.keys(choices).length > 0 || !!reason) && draftKey !== savedKey)); return () => onDirtyChange?.(false); }, [busy, draftKey, savedKey, onDirtyChange]);
  const chosenCount = Object.keys(choices).length, ready = chosenCount === review.groups.length && confirmed && reason.trim() && canManage && !busy;
  const choose = (accountId, sourceId) => { setChoices(old => ({ ...old, [accountId]: sourceId })); setConfirmed(false); };
  return <form onSubmit={async event => {
    event.preventDefault(); if (!ready) return;
    const key = JSON.stringify([review.signature, review.groups.map(g => [g.accountId, choices[g.accountId]]), reason.trim()]);
    if (intent.current?.key !== key) intent.current = { key, id: createUuidV4() };
    if (await onPrepare({ intentId: intent.current.id, signature: review.signature, choices, reason: reason.trim(), originalsConfirmed: confirmed })) { setConfirmed(false); setSavedKey(draftKey); }
  }}>
    <div className="benefit-baseline-items">
      {review.groups.map(group => <section key={group.accountId} className="benefit-baseline-item" aria-label={`${group.name} 비교`}>
        <header><h3>{group.name}</h3><span className={group.status === "review" ? "needs-review" : "ready"}>{group.status === "review" ? <WarningCircle /> : <CheckCircle />}{statuses[group.status]}</span></header>
        <div className="benefit-baseline-sources">{group.variants.map(variant => {
          const source = review.originals.sources.find(s => s.sourceId === variant.sourceId);
          return <div className={`benefit-baseline-source ${choices[group.accountId] === source.sourceId ? "selected" : ""}`} key={source.sourceId}>
            <div className="benefit-baseline-source-title">{source.kind === "pc" ? <Desktop /> : <DeviceMobile />}<strong>{source.label}</strong></div>
            {variant.account ? <>
              <p className="benefit-baseline-balance"><span>잔여</span><strong>{amount(variant.account.currentValue, variant.account.unit)}</strong><small>전체 이력 {variant.entries.length}건</small></p>
              {group.status !== "identical" && <History entries={variant.uniqueEntries} emptyText="이 기기에만 있는 기록 없음" />}
              <details className="benefit-baseline-original"><summary>{group.status === "identical" ? "전체 이력 보기" : "공통 이력 포함 전체 보기"}</summary><History entries={variant.entries} emptyText="이력을 아직 확인하지 못했습니다." /></details>
              {canManage && group.candidateSourceIds.includes(source.sourceId) && <label className="benefit-baseline-choice">
                <input type="radio" name={`${formId}-${group.accountId}`} checked={choices[group.accountId] === source.sourceId} onChange={() => choose(group.accountId, source.sourceId)} disabled={busy} />
                {source.label} 이력으로 기준 준비
              </label>}
            </> : <p className="benefit-baseline-absent"><Clock />이 기기의 자료는 아직 확인 안 됨</p>}
          </div>;
        })}</div>
        {group.issues.length > 0 && <p className="benefit-baseline-issues">{group.issues.map(code => issueLabels[code] ?? "원본 확인 필요").join(" · ")}. 잔여량을 선택해 덮어쓰지 않습니다.</p>}
        {canManage && <label className="benefit-baseline-later"><input type="radio" name={`${formId}-${group.accountId}`} checked={choices[group.accountId] === "later"} onChange={() => choose(group.accountId, "later")} disabled={busy} />이 혜택은 나중에 확인 · 양쪽 원본 유지</label>}
      </section>)}
    </div>
    {canManage && review.groups.length > 0 && <fieldset className="benefit-baseline-submit" disabled={busy}>
      <label htmlFor={`${formId}-reason`}>확인 사유</label>
      <input id={`${formId}-reason`} value={reason} onChange={e => { setReason(e.target.value); setConfirmed(false); }} maxLength={1000} placeholder="예: PC의 추가 사용 이력까지 확인" autoComplete="off" />
      <label className="benefit-baseline-confirm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />선택과 양쪽 원본 보관을 확인했습니다.</label>
      <div><span>{chosenCount}/{review.groups.length}개 선택</span><button className="primary-button" type="submit" disabled={!ready}>{busy ? "보관 중…" : "검토 내용 보관"}</button></div>
      <small>현재 기기에 검토만 보관합니다. 잔여량 변경·PC 반영 완료가 아닙니다.</small>
    </fieldset>}
  </form>;
}

/** Display a supplied exact comparison. No discovery, fetch, automatic choice,
 * balance write or authorization is performed by the rendering component. */
export function BenefitBaselineReview({ input, canManage = false, onPrepare, onDirtyChange }) {
  const [message, setMessage] = useState(null), [busy, setBusy] = useState(false);
  const current = useRef(null), inFlight = useRef(false), previous = useRef(null);
  let review;
  try { review = buildBenefitBaselineReview(input); } catch { review = null; }
  current.current = review?.signature ?? null;
  const [changeNotice, setChangeNotice] = useState(false);
  useEffect(() => {
    if (previous.current && previous.current !== current.current) { setChangeNotice(true); setMessage(null); }
    previous.current = current.current;
  }, [review?.signature]);
  if (!review) return <section className="benefit-baseline" role="alert">혜택 원본을 확인할 수 없습니다. 자료를 다시 확인해주세요. 기존 기록은 그대로 보관됩니다.</section>;
  async function prepare(decision) {
    if (!canManage || !onPrepare || inFlight.current) return;
    inFlight.current = true; setBusy(true); setMessage(null);
    try {
      const result = await onPrepare(decision);
      if (result?.status !== "prepared-local") throw new Error("검토 보관 결과를 확인할 수 없습니다. 다시 확인해주세요.");
      setMessage({ error: false, text: current.current === decision.signature ? "검토 내용을 이 기기에 보관했습니다. 잔여량과 사용 이력은 바꾸지 않았습니다." : "이전 검토는 보관되었습니다. 새로 도착한 기록은 다시 확인해주세요." });
      return true;
    } catch (error) { setMessage({ error: true, text: error.message || "검토 보관에 실패했습니다. 기존 기록은 그대로 유지됩니다." }); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <section className="benefit-baseline" aria-label="이용혜택 기준 확인">
    <header className="benefit-baseline-heading"><div><h2>이용혜택 기준 확인</h2><p>기기별 원본을 보고, 빠진 이력부터 확인하세요.</p></div><span>혜택 {review.counts.accounts}개 · 확인 필요 {review.counts.review}개</span></header>
    {changeNotice && <p className="benefit-baseline-notice" role="status">새 기록이 도착해 이전 선택을 초기화했습니다. 다시 확인해주세요.</p>}
    {!canManage && <p className="benefit-baseline-notice">기준 준비는 실장·원장 또는 본사가 진행합니다. 기존 혜택 업무는 계속할 수 있습니다.</p>}
    {canManage && !onPrepare && <p className="benefit-baseline-notice">현재는 비교 자료만 볼 수 있습니다. 기준 준비 연결을 확인해주세요.</p>}
    {review.groups.length ? <ReviewForm key={`${review.signature}:${canManage}`} review={review} canManage={canManage && Boolean(onPrepare)} busy={busy} onPrepare={prepare} onDirtyChange={onDirtyChange} />
      : <p>확인할 혜택이 없습니다. 이 화면에서 새 혜택을 임의로 만들지 않습니다.</p>}
    {message && <p className={`benefit-baseline-message ${message.error ? "error" : ""}`} role={message.error ? "alert" : "status"}>{message.text}</p>}
  </section>;
}
