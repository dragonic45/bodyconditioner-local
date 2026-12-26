import { useEffect, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { canReviewBenefitUsageWarning } from "./domain/benefitUsagePolicy.js";
import { formatBenefitRemaining } from "./benefits.js";
const labels = { INSUFFICIENT_BENEFIT: "다른 기기의 사용분까지 더하면 잔여분이 부족합니다.", ALREADY_REVERSED: "이미 취소·정정된 원본을 다시 취소하려는 기록입니다.", ACCOUNT_ALREADY_REGISTERED: "이미 등록된 혜택과 겹칩니다.", MONTHLY_LIMIT_EXCEEDED: "월 이용 한도를 확인해주세요." };
export function BenefitTransactionReview({ items = [], onResolve, canManage, onDirtyChange }) {
  const [selected, setSelected] = useState(null);
  return <details className="benefit-baseline"><summary>겹친 사용·취소 {items.length}건 확인</summary>
    <div className="benefit-baseline-groups">{items.map(candidate => <section key={candidate.transaction.id} className="benefit-baseline-item">
      <header><h3>{candidate.transaction.mutations.map(m => m.after.name).join(" · ")}</h3><span>{new Date(candidate.transaction.createdAt).toLocaleString("ko-KR")}</span></header>
      <p>{labels[candidate.receipt.code] ?? "PC 반영 전에 이용 원본을 확인해야 합니다."}</p>
      <p>작성 직원 {candidate.transaction.author.id} · 사용·취소 원본 {candidate.transaction.entries.length}개</p>
      <button type="button" className="secondary-button" disabled={(!canManage && !canReviewBenefitUsageWarning(candidate)) || !onResolve || (selected && selected !== candidate.transaction.id)} onClick={() => setSelected(candidate.transaction.id)}>원본과 잔여분 보고 조정</button>
      {selected === candidate.transaction.id && <ResolutionForm key={JSON.stringify([candidate.receipt.decisionSeq, candidate.heads])} candidate={candidate} onResolve={onResolve} onDirtyChange={onDirtyChange} onClose={() => setSelected(null)} />}
    </section>)}</div>
  </details>;
}
function ResolutionForm({ candidate, onResolve, onDirtyChange, onClose }) {
  const usageWarning = canReviewBenefitUsageWarning(candidate);
  const [choice, setChoice] = useState(""), [reason, setReason] = useState(""), [confirmed, setConfirmed] = useState(false), [allowNegative, setAllowNegative] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false), [intentId] = useState(createUuidV4);
  useEffect(() => { onDirtyChange?.(!saved && (!!choice || !!reason || busy)); return () => onDirtyChange?.(false); }, [choice, reason, busy, saved, onDirtyChange]);
  const duplicate = candidate.receipt.issues.some(issue => ["ALREADY_REVERSED", "ACCOUNT_ALREADY_REGISTERED", "ENTRY_ID_REUSED"].includes(issue.code));
  const balances = candidate.heads.map(row => ({ ...row, change: candidate.transaction.entries.filter(entry => entry.accountId === row.accountId).reduce((sum, entry) => sum + entry.delta, 0) }));
  const negative = balances.some(row => row.head && row.head.currentValue + row.change < 0);
  async function submit(event) {
    event.preventDefault(); if (busy || !confirmed || !choice || (!usageWarning && !reason.trim())) return;
    setBusy(true); setError("");
    try { await onResolve(candidate, { intentId, choice, reason, confirmed, usageWarning, allowNegative: choice === "apply" && negative && (usageWarning || allowNegative) }); setSaved(true); }
    catch (error) { setError(error.code === "BENEFIT_REVIEW_CHANGED" ? "그동안 PC 기록이 바뀌었습니다. 혜택 다시 확인 후 새 잔여분으로 선택해주세요." : "조정 내용을 보관하지 못했습니다. 원본은 유지됩니다. 다시 확인해주세요."); }
    finally { setBusy(false); }
  }
  if (saved) return <div role="status"><p>조정 선택을 이 기기에 보관했습니다. PC가 확인하기 전까지는 기존 잔여분을 유지합니다.</p><button type="button" onClick={onClose}>닫기</button></div>;
  return <form onSubmit={submit}><dl>{balances.map(row => <div key={row.accountId}><dt>{candidate.transaction.mutations.find(m => m.accountId === row.accountId)?.after.name}</dt><dd>PC {formatBenefitRemaining(row.head?.registrationAccount, row.head?.currentValue ?? null)} → 원본 반영 시 {formatBenefitRemaining(row.head?.registrationAccount, row.head ? row.head.currentValue + row.change : null)}</dd></div>)}</dl>
    <details><summary>저장된 이용 원본 보기</summary>{candidate.transaction.entries.map(entry => <p key={entry.id}>{entry.occurredAt.slice(0, 10)} · {entry.action} · {entry.delta > 0 ? "+" : ""}{entry.delta}{entry.unit} · {entry.reasonNote || entry.reasonCode || "이용 기록"}</p>)}</details>
    <fieldset disabled={busy}><label><input type="radio" name={`choice-${intentId}`} checked={choice === "keep-pc"} onChange={() => setChoice("keep-pc")} />PC 잔여분 유지 · 이 요청은 원본만 보관</label>
      <label><input type="radio" name={`choice-${intentId}`} checked={choice === "apply"} disabled={duplicate || balances.some(row => !row.head)} onChange={() => setChoice("apply")} />실제 사용·정정 원본을 반영</label>
      {duplicate && <p>이미 처리한 취소·등록은 다시 반영할 수 없습니다. PC 내용 유지 후, 필요한 새 정정은 해당 이용내역에서 진행해주세요.</p>}
      {choice === "apply" && negative && !usageWarning && <label><input type="checkbox" checked={allowNegative} onChange={event => setAllowNegative(event.target.checked)} />위에 표시된 음수 잔여분을 확인하고 예외 반영합니다.</label>}
      <label>{usageWarning ? "메모 (선택)" : "조정 사유"}<textarea rows={2} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />원본과 반영 후 잔여분을 확인했습니다.</label>
      <button type="submit" className="primary-button" disabled={!choice || (!usageWarning && !reason.trim()) || !confirmed || (choice === "apply" && negative && !usageWarning && !allowNegative)}>{busy ? "보관 중" : "선택 내용 보관하고 전달"}</button>
      <button type="button" className="secondary-button" onClick={onClose}>나중에</button>
    </fieldset>{error && <p role="alert">{error}</p>}
  </form>;
}
