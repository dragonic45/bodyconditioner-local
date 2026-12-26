import { useEffect, useId, useRef, useState } from "react";
import { buildProgramConflictReview, formatProgramReviewValue } from "./domain/programConflictReview.js";
import { latestProgramConflicts } from "./workspaceAttention.js";

function ProgramReview({ conflict, local, review, canManage, disabled, onResolve }) {
  const id = useId();
  const [choices, setChoices] = useState({});
  const [wholeChoice, setWholeChoice] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const differences = review.fields.filter(field => field.different);
  const shared = review.fields.filter(field => !field.different);
  const canSubmit = canManage && !disabled && confirmed && reason.trim()
    && (review.wholeRecordOnly ? Boolean(wholeChoice) : differences.every(field => choices[field.id]));
  const choose = (field, side) => { setChoices(previous => ({ ...previous, [field]: side })); setConfirmed(false); };
  const value = (field, side) => <span className="program-review-value">{formatProgramReviewValue(field, side)}</span>;
  return <details className="program-review-item">
    <summary><strong>{local.name || "이름 없는 프로그램"}</strong><span>{review.recoveryAbsent ? "새 등록 확인" : `${differences.length}개 항목 비교`}</span></summary>
    {review.wholeRecordOnly && <p>삭제·새 등록은 항목을 섞지 않고 전체 내용을 선택합니다. 사용 이력은 지우지 않습니다.</p>}
    {!review.wholeRecordOnly && differences.length > 0 && <p>{canManage ? "다른 항목만 선택해주세요. 같은 내용은 그대로 유지합니다." : "기기별로 다른 항목입니다. 같은 내용은 아래에서 펼쳐볼 수 있습니다."}</p>}
    {!review.wholeRecordOnly && differences.length === 0 && <p>설정 내용이 같습니다. 확인 후 같은 내용으로 다시 전달할 수 있습니다.</p>}
    <div className="program-review-fields">
      {differences.map(field => <fieldset key={field.id} className="program-review-field" disabled={!canManage || disabled}>
        <legend>{field.label}</legend>
        <div className="program-review-pair">{["hub", "local"].map(side => <label key={side} className={choices[field.id] === side ? "chosen" : ""}>
          <span className="program-review-source">{!review.wholeRecordOnly && canManage && <input type="radio" name={`${id}-${field.id}`} aria-label={`${field.label} · ${side === "hub" ? "PC" : "이 기기"} 내용`} checked={choices[field.id] === side} onChange={() => choose(field.id, side)} />}<strong>{side === "hub" ? "PC" : "이 기기"}</strong></span>
          {value(field, side)}
        </label>)}</div>
      </fieldset>)}
    </div>
    {shared.length > 0 && <details className="program-review-shared"><summary>같은 내용 {shared.length}개 보기</summary>{shared.map(field => <p key={field.id}><strong>{field.label}</strong> · {value(field, "local")}</p>)}</details>}
    {canManage && <fieldset className="program-review-decision" disabled={disabled}>
      {review.wholeRecordOnly && <div className="program-conflict-actions">
        <label><input type="radio" name={`${id}-whole`} checked={wholeChoice === "keepLocal"} onChange={() => { setWholeChoice("keepLocal"); setConfirmed(false); }} />{review.recoveryAbsent ? "이 기기 프로그램 등록" : "이 기기 전체 내용"}</label>
        {!review.recoveryAbsent && <label><input type="radio" name={`${id}-whole`} checked={wholeChoice === "keepHub"} onChange={() => { setWholeChoice("keepHub"); setConfirmed(false); }} />PC 전체 내용</label>}
      </div>}
      <label className="field"><span>선택 사유</span><input value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} placeholder="예: 시간은 PC, 가격은 수정한 내용 적용" /></label>
      <label className="program-review-confirm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />선택한 내용을 확인했습니다.</label>
      <button type="button" className="primary-button" disabled={!canSubmit} onClick={() => onResolve({
        conflictId: conflict.id, choice: review.wholeRecordOnly ? wholeChoice : "selectFields",
        reason: reason.trim(), expectedLocalRevision: local.revision,
        comparisonSignature: review.signature, fieldChoices: choices,
      }, local.name)}>선택 내용 보관하고 전달</button>
      <small>양쪽 원본과 사유를 보관합니다. PC에 닿기 전에는 반영 대기입니다.</small>
    </fieldset>}
  </details>;
}

export function ProgramSyncConflicts({ conflicts = [], programs = [], canManage, onResolve, editorOpen, onBusyChange }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const latest = latestProgramConflicts(conflicts);
  const previous = useRef(new Map());
  const reviews = latest.map(conflict => {
    const local = programs.find(item => item.id === conflict.recordId);
    try { return { conflict, local, review: buildProgramConflictReview(conflict, local) }; }
    catch { return { conflict, local, review: null }; }
  });
  useEffect(() => {
    if (reviews.some(({ conflict, review }) => previous.current.has(conflict.id)
      && previous.current.get(conflict.id) !== review?.signature)) {
      setMessage("비교 원본이 변경되어 선택을 초기화했습니다. 프로그램을 다시 열어 확인해주세요.");
    }
    previous.current = new Map(reviews.map(({ conflict, review }) => [conflict.id, review?.signature]));
  }, [conflicts, programs]);
  if (latest.length === 0) return message || busy
    ? <p className="program-sync-conflicts" role="status">{message || "선택 내용을 보관하고 있습니다."}</p>
    : null;
  const resolve = async (input, name) => {
    if (!canManage || busy || editorOpen || !onResolve) return;
    setBusy(true); onBusyChange?.(true); setMessage("");
    try {
      await onResolve(input);
      setMessage(`${name || "프로그램"} 선택 내용을 이 기기에 보관했습니다. PC 반영 여부는 기록 맞추기 상태에서 확인해주세요.`);
    } catch (error) { setMessage(error?.message ?? "최신 내용을 다시 확인해주세요."); }
    finally { setBusy(false); onBusyChange?.(false); }
  };
  return <details className="program-sync-conflicts">
    <summary>프로그램 설정 확인 필요 · {latest.length}개</summary>
    {latest.length > 0 && <p>{canManage ? "프로그램을 열어 적용할 항목을 골라주세요." : "본사 또는 실장·원장이 확인할 수 있습니다. 내용은 열람할 수 있습니다."}</p>}
    {reviews.map(({ conflict, local, review }) => {
      if (!review) return <p key={conflict.id}>프로그램 원본 확인이 필요합니다. 다시 연결해 확인해주세요. 기존 기록은 보관됩니다.</p>;
      // Changing either original invalidates selections and confirmation, even
      // when a producer failed to increment its revision number.
      return <ProgramReview key={`${canManage}:${review.signature}`} {...{ conflict, local, review, canManage }} disabled={busy || editorOpen || !onResolve} onResolve={resolve} />;
    })}
    {canManage && !onResolve && <p>현재 직원 인증을 확인한 뒤 선택 내용을 보관할 수 있습니다.</p>}
    {editorOpen && <p>열린 프로그램 편집을 먼저 저장하거나 닫아주세요.</p>}
    {message && <p role="status">{message}</p>}
  </details>;
}
