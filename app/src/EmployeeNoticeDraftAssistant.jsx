import { useId, useState } from "react";
import { NOTICE_COMMON_FIELDS, NOTICE_PURPOSES, NOTICE_PURPOSE_FIELDS, newEmployeeNoticeDraft,
  employeeNoticeDraftIssues, employeeNoticeDraftText } from "./domain/employeeNoticeDraft.js";

// The parent owns publication and its exact original/hash/authority guards.
// This editor has no API, storage, automatic acknowledgement or network access.
export function EmployeeNoticeDraftAssistant({ storeName, busy = false, hasBody = false, onApply, onClose }) {
  const prefix = useId(), [draft, setDraft] = useState(newEmployeeNoticeDraft), [preview, setPreview] = useState(null);
  const [reviewed, setReviewed] = useState(false), [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const issues = employeeNoticeDraftIssues(draft), total = NOTICE_COMMON_FIELDS.length + NOTICE_PURPOSES.length * NOTICE_PURPOSE_FIELDS.length;
  const change = (id, value, purposeId) => {
    setPreview(null); setReviewed(false); setError("");
    setDraft(old => purposeId ? { ...old, purposes: { ...old.purposes, [purposeId]: { ...old.purposes[purposeId], [id]: value } } } : { ...old, [id]: value });
  };
  function field(field, purposeId) {
    const key = purposeId ? `${purposeId}-${field.id}` : field.id, id = `${prefix}-${key}`;
    const invalid = attempted && issues.some(issue => issue.id === key);
    const props = { id, value: purposeId ? draft.purposes[purposeId][field.id] : draft[field.id], maxLength: field.limit,
      disabled: busy, "aria-describedby": `${id}-hint`, "aria-invalid": invalid || undefined,
      onChange: event => change(field.id, event.target.value, purposeId) };
    return <label key={key} htmlFor={id} className={field.multiline || purposeId ? "hq-notice-wide" : undefined}>
      <span>{field.label}</span>{field.multiline || purposeId ? <textarea {...props} rows={2} /> : <input {...props} type={field.type ?? "text"} />}
      <small id={`${id}-hint`}>{field.hint}</small>
    </label>;
  }
  return <section className="hq-notice-assistant" aria-labelledby={`${prefix}-title`}>
    <header className="business-heading"><div><h4 id={`${prefix}-title`}>직원정보 안내문 작성 도우미</h4><p>{storeName}에 안내할 내용을 목적별로 정리합니다.</p></div>
      <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>도우미 입력 취소</button></header>
    <p className="hq-notice-boundary">입력한 내용으로 원문을 만듭니다. 법률 검토·개별 동의·자동 파기를 대신하지 않으며, 아직 서버에 게시하지 않습니다. 실제 직원 이름·급여액·고객정보·비밀번호는 적지 마세요.</p>
    <small>도우미 입력은 이 작성 화면에서만 유지됩니다. ‘도우미 입력 취소’는 미적용 입력만 취소하며 아래 본문은 그대로 둡니다.</small>
    <p role="status">작성 항목 {total - issues.length} / {total} · 내용의 적법성이나 실제 운영 완료율은 아닙니다.</p>
    <div className="hq-notice-grid">{NOTICE_COMMON_FIELDS.slice(0, 4).map(item => field(item))}</div>
    {NOTICE_PURPOSES.map(purpose => <details key={purpose.id} className="hq-notice-purpose" open={attempted || undefined}>
      <summary>{purpose.title}<small>{NOTICE_PURPOSE_FIELDS.length - issues.filter(issue => issue.id.startsWith(`${purpose.id}-`)).length} / {NOTICE_PURPOSE_FIELDS.length}</small></summary>
      <div className="hq-notice-grid">{NOTICE_PURPOSE_FIELDS.map(item => field(item, purpose.id))}</div>
    </details>)}
    <div className="hq-notice-grid">{NOTICE_COMMON_FIELDS.slice(4).map(item => field(item))}</div>
    {attempted && issues.length > 0 && <div role="alert"><p>다음 항목을 먼저 확인해주세요. 비어 있는 정책을 임의로 채우지 않습니다.</p>
      <ul>{issues.map(issue => <li key={issue.id}>{issue.label}</li>)}</ul></div>}
    <button type="button" className="secondary-button" disabled={busy} onClick={() => {
      setAttempted(true); setReviewed(false); setError("");
      if (!issues.length) try { setPreview(employeeNoticeDraftText(draft, storeName)); }
      catch { setPreview(null); setError("매장 이름과 입력 분량을 확인해주세요. 정리된 원문은 48,000자까지 넣을 수 있습니다."); }
    }}>정리된 원문 미리보기</button>
    {error && <p role="alert">{error}</p>}
    {preview !== null && <>
      <div className="hq-doc-body" aria-label="작성 도우미 원문 미리보기">{preview}</div>
      <label className="hq-doc-ack"><input type="checkbox" disabled={busy} checked={reviewed} onChange={event => setReviewed(event.target.checked)} />
        입력한 근거·기간·처리 절차를 실제 운영과 대조했습니다. 이 문서가 시스템의 보관·삭제 설정을 변경하지 않는다는 점을 확인했습니다.</label>
      {hasBody && <p>아래 버튼을 누르면 작성 중인 본문을 이 원문으로 교체합니다. 기존 게시 원문은 바뀌지 않습니다.</p>}
      <button type="button" className="primary-button" disabled={busy || !reviewed} onClick={() => onApply(preview)}>{hasBody ? "검토한 원문으로 본문 교체" : "검토한 원문을 본문에 넣기"}</button>
      <small>본문에 넣은 뒤 문서 전체와 대상 매장을 다시 확인하고, 기존 ‘이 버전 게시’로 전달합니다.</small>
    </>}
  </section>;
}
