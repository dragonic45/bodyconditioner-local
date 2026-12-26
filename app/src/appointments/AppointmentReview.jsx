import { useState } from "react";
import { minuteLabel, parseTime } from "../domain/localAppointments.js";

export function AppointmentReview({ data, onReview, onDirtyChange, disabled, legacy = false }) {
  const [comparison, setComparison] = useState(null), [reason, setReason] = useState(""), [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [mode, setMode] = useState("pc"), [changes, setChanges] = useState([]);
  const capture = () => {
    if (reason && !window.confirm("작성한 확인 사유를 지우고 최신 비교를 열까요?")) return;
    const reviews = legacy ? [] : data.exchange.reviews;
    const ids = new Set(legacy ? data.migration.legacyIds.slice(0, 100) : reviews.flatMap(r => [...r.original.records.map(record => record.id), ...(r.original.localOnlyIds ?? [])]));
    setComparison({ reviews, reviewIds: reviews.map(r => r.id), cursor: data.exchange.cursor,
      localRecords: data.records.filter(r => ids.has(r.id)), pcRecords: data.exchange.pcRecords.filter(r => ids.has(r.id)),
      localSettings: data.settings, pcSettings: data.exchange.pcSettings });
    setMode("pc"); setChanges([]); setReason(""); setConfirmed(false); setError(""); onDirtyChange?.(false);
  };
  const submit = async e => {
    e.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    try { await onReview({ ...comparison, reason, confirmed, mode, changes }); setComparison(null); setReason(""); onDirtyChange?.(false); }
    catch (failure) { setError(failure.message); } finally { setBusy(false); }
  };
  return <section className="appointment-review">
    <header><strong>{legacy ? `업데이트 전 기기 예약 ${data.migration.legacyIds.length}건` : `확인이 필요한 예약 ${data.exchange.review}건`}</strong><button type="button" className="secondary-button" disabled={disabled || busy} onClick={capture}>{comparison ? "최신 내용으로 다시 비교" : "양쪽 원본 비교"}</button></header>
    {comparison && <form onSubmit={submit}>
      <p>{legacy ? "선택한 기존 예약은 현재 운영시간·담당자에 맞춰 새 예약으로 추가됩니다. 같은 예약이 PC에 이미 있으면 PC 내용 사용을 선택하세요. 원본은 보관하며 한 번에 최대 100건을 확인합니다." : "PC 내용을 사용하거나, 이 기기의 예약을 수정해 새 조정본으로 제출하세요. 다른 원본과 이전 이력은 남습니다."}</p>
      <div className="appointment-review-columns"><section><h3>연결된 PC 예약</h3><RecordList records={comparison.pcRecords} /></section><section><h3>이 기기에 저장한 예약</h3><RecordList records={comparison.localRecords} /></section></div>
      {comparison.reviews.some(r => r.settingsChanged) && <div className="appointment-review-columns"><SettingsSummary title="PC 운영 설정" settings={comparison.pcSettings} /><SettingsSummary title="이 기기 운영 설정" settings={comparison.localSettings} /></div>}
      <label>반영 방식<select value={mode} disabled={busy} onChange={e => { setMode(e.target.value); setConfirmed(false); onDirtyChange?.(true); }}><option value="pc">PC 예약 사용 · 기기 원본 보관</option><option value="edit">{legacy ? "선택한 기기 예약을 조정하여 새로 추가" : "기기 예약을 수정하여 제출"}</option></select></label>
      {mode === "edit" && <fieldset disabled={busy}><legend>조정할 예약 선택 · 선택하지 않은 항목은 PC 내용 유지</legend>{comparison.localRecords.map(record => {
        const draft = changes.find(c => c.sourceId === record.id);
        const patch = values => { setChanges(previous => previous.map(c => c.sourceId === record.id ? { ...c, ...values } : c)); setConfirmed(false); onDirtyChange?.(true); };
        return <section key={record.id} className="settings-card"><label><input type="checkbox" checked={!!draft} onChange={e => {
          setChanges(previous => e.target.checked ? [...previous, { sourceId: record.id, date: record.date, start: record.start, note: record.note,
            segments: structuredClone(record.segments), status: record.status }] : previous.filter(c => c.sourceId !== record.id)); setConfirmed(false); onDirtyChange?.(true);
        }} />{record.customerName} · {record.date} {minuteLabel(record.start)}</label>
        {draft && <><label>방문일<input type="date" required value={draft.date} onChange={e => patch({ date: e.target.value })} /></label>
          <label>시작 시간<input type="time" required value={draft.start === "" ? "" : minuteLabel(draft.start)} onChange={e => patch({ start: e.target.value ? parseTime(e.target.value) : "" })} /></label>
          <label>상태<select value={draft.status} onChange={e => patch({ status: e.target.value })}><option value="booked">예약</option><option value="cancelled">취소</option></select></label>
          {draft.segments.map((segment, index) => <div key={index}><strong>{segment.programName}</strong>{[["therapistId", "therapists", "담당자"], ["roomId", "rooms", "관리실"]].map(([field, list, label]) => <label key={field}>{label}<select required value={segment[field]} onChange={e => patch({ segments: draft.segments.map((s, i) => i === index ? { ...s, [field]: e.target.value } : s) })}><option value="">선택</option>{comparison.pcSettings?.[list].filter(r => r.active).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>)}<label>관리 시간(분)<input type="number" min="1" max="720" required value={segment.duration} onChange={e => patch({ segments: draft.segments.map((s, i) => i === index ? { ...s, duration: Number(e.target.value) } : s) })} /></label></div>)}
          <label>예약 메모<textarea maxLength={1000} value={draft.note} onChange={e => patch({ note: e.target.value })} /></label></>}
        </section>;
      })}</fieldset>}
      <label>확인 사유<input required maxLength={500} value={reason} disabled={busy} onChange={e => { setReason(e.target.value); onDirtyChange?.(true); }} /></label>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => { setConfirmed(e.target.checked); onDirtyChange?.(true); }} />{mode === "edit" ? "변경할 날짜·시간·담당자·관리실을 확인했습니다." : "PC 예약을 사용할 내용인지 확인했습니다."} 다른 원본은 보관합니다.</label>
      {data.exchange.cursor !== comparison.cursor && <p role="status">새 예약이 도착했습니다. ‘최신 내용으로 다시 비교’를 눌러주세요.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="appointment-review-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => { if ((!reason && !changes.length) || window.confirm("확인 사유 작성을 닫을까요? 원본은 그대로 보관됩니다.")) { setComparison(null); setReason(""); onDirtyChange?.(false); } }}>비교 닫기</button><button className="primary-button" disabled={busy || !confirmed || !reason.trim() || (legacy ? !comparison.localRecords.length : !comparison.reviewIds.length) || data.exchange.cursor !== comparison.cursor || (mode === "edit" && !changes.length)}>{busy ? "보관 중…" : mode === "edit" ? "조정본 보관·전달" : "PC 내용 사용 · 다른 원본 보관"}</button></div>
    </form>}
    {!comparison && <small>충돌 확인은 예약·프로그램별 원본을 보관하며, 매출이나 이용권 차감에는 영향을 주지 않습니다.</small>}
  </section>;
}
function RecordList({ records }) { return records.length ? <ul>{records.map(r => <li key={r.id}><strong>{r.date} {minuteLabel(r.start)}–{minuteLabel(r.end)} · {r.customerName}</strong><p>{r.segments.map(s => `${s.programName} / ${s.therapistName} / ${s.roomName}`).join(" → ")}</p><p>{r.note}</p>{r.status === "cancelled" && <p>취소 · {r.cancellationReason}</p>}</li>)}</ul> : <p>해당 예약이 없습니다. 없는 예약을 취소된 예약으로 처리하지는 않습니다.</p>; }
function SettingsSummary({ title, settings }) { return <section><h3>{title}</h3>{settings ? <><p>{settings.therapists.filter(r => r.active).map(r => r.name).join(" · ")} / {settings.rooms.filter(r => r.active).map(r => r.name).join(" · ")}</p>{settings.week.map((d, i) => <p key={i}>{"일월화수목금토"[i]} {d.closed ? "휴무" : `${minuteLabel(d.open)}–${minuteLabel(d.close)}`}{!d.closed && d.breakStart != null ? ` · 휴게 ${minuteLabel(d.breakStart)}–${minuteLabel(d.breakEnd)}` : ""}</p>)}</> : <p>PC 설정을 확인하지 못했습니다.</p>}</section>; }
