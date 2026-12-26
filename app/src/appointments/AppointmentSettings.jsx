import { useEffect, useMemo, useState } from "react";
import { Plus, ArrowCounterClockwise } from "@phosphor-icons/react";
import { createUuidV4 } from "../domain/clinic.js";
import { appointmentScheduleIssues, minuteLabel, parseTime } from "../domain/localAppointments.js";
import { useAppointmentData } from "./useAppointmentData.js";
import "./appointments.css";
import { ColorPalette } from './ColorPalette.jsx';
import { DEFAULT_ACCENT, appointmentColors, normalizeColor, resourceColor, suggestResourceColor, themeVariables } from '../domain/storePresentation.js';

const days = ["일", "월", "화", "수", "목", "금", "토"];
const timeValue = (n) => Number.isInteger(n) ? minuteLabel(n === 1440 ? 0 : n) : "";
function TimeInput({ value, onChange, end = false, label, disabled }) {
  return <input type="time" aria-label={label} value={timeValue(value)} disabled={disabled} onChange={(e) => { const n = e.target.value ? parseTime(e.target.value) : null; onChange(end && n === 0 ? 1440 : n); }} />;
}

export function AppointmentSettingsHost({ api, actor, ready, staffMembers, onDirtyChange }) {
  const model = useAppointmentData(api, `${actor?.storeId}:${actor?.id}:${actor?.authGrantId}`, ready);
  return <div className="appointments-settings-host">
    {model.error && <p role="alert" className="appointment-error">예약 설정을 불러오지 못했습니다. <button type="button" onClick={model.refresh}>다시 확인</button></p>}
    {model.data ? <AppointmentSettings settings={model.data.settings} records={model.data.records} staffMembers={staffMembers} onSave={(draft) => model.commit(draft, true)} onDirtyChange={onDirtyChange} /> : <p role="status">예약 설정 준비 중…</p>}
  </div>;
}

export function AppointmentSettings({ settings, records, staffMembers = [], onSave, onDirtyChange, onClose, allowColors = true }) {
  const [draft, setDraft] = useState(() => structuredClone(settings));
  const [baseline, setBaseline] = useState(() => JSON.stringify(settings));
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [closedInput, setClosedInput] = useState("");
  const dirty = JSON.stringify(draft) !== baseline;
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) { setDraft(structuredClone(settings)); setBaseline(JSON.stringify(settings)); }
  }, [settings]); // A newly loaded revision must not overwrite an open settings draft.
  const impact = useMemo(() => {
    try { return records.filter((r) => r.status !== "cancelled" && appointmentScheduleIssues(r, draft).length).length; }
    catch { return 0; }
  }, [records, draft]);
  const patch = (values) => { setDraft((current) => ({ ...current, ...values })); setMessage(""); };
  const patchDay = (index, values) => patch({ week: draft.week.map((day, i) => i === index ? { ...day, ...values } : day) });
  const patchResource = (kind, id, values) => patch({ [kind]: draft[kind].map((r) => r.id === id ? { ...r, ...values } : r) });
  const save = async (event) => {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    try { const saved = await onSave(draft); setDraft(structuredClone(saved)); setBaseline(JSON.stringify(saved)); setMessage("예약 운영 설정을 저장했습니다."); }
    catch (failure) { setError(failure.message || "저장하지 못했습니다. 입력 내용은 그대로 유지됩니다."); }
    finally { setBusy(false); }
  };
  return <form className="appointment-settings" onSubmit={save}>
    <header className="appointment-section-heading"><div><h2>예약 운영·매장 색상</h2><span>담당자 {draft.therapists.filter((r) => r.active).length}명 · 관리실 {draft.rooms.filter((r) => r.active).length}개</span></div>{onClose && <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>달력으로</button>}</header>
    <fieldset disabled={busy || !allowColors}><legend>매장 공통 테마</legend><p className="appointment-hint">저장하면 연결된 PC·휴대폰에 함께 적용됩니다. 글·그림 차트의 기록 색상은 바뀌지 않습니다.</p>
      <ColorPalette label="메인 색상" value={normalizeColor(draft.appearance?.accent)} reset={DEFAULT_ACCENT} onChange={accent => patch({ appearance: { accent } })} />
      <div className="store-theme-preview" style={themeVariables(draft.appearance)} aria-label="매장 테마 미리보기"><strong>BC</strong><span>바디컨디셔너<small>매장 업무</small></span><span className="store-theme-preview-button">선택한 메뉴</span></div>
    </fieldset>
    <div className="appointment-palette-preview" style={appointmentColors(draft, { therapistId: draft.therapists.find(r => r.active)?.id, roomId: draft.rooms.find(r => r.active)?.id })}><strong>예약 색상 미리보기</strong><span>배경 · {draft.therapists.find(r => r.active)?.name || '관리사'}</span><span>왼쪽 표시 · {draft.rooms.find(r => r.active)?.name || '관리실'}</span><small>담당자 색은 직원 연결 시 관리사별 실적에도 사용합니다.</small></div>
    <fieldset disabled={busy}>
      <legend>영업시간</legend>
      <div className="appointment-settings-toolbar"><label>시간 눈금 <select value={draft.slotMinutes} onChange={(e) => patch({ slotMinutes: Number(e.target.value) })}>{[5, 10, 15, 20, 30, 60].map((n) => <option key={n} value={n}>{n}분</option>)}</select></label><small>종료 00:00은 자정입니다.</small></div>
      <div className="appointment-hours-table"><table><thead><tr><th>요일</th><th>운영</th><th>시작</th><th>마감</th><th>휴게</th><th>휴게 시작</th><th>휴게 종료</th></tr></thead><tbody>
        {[1, 2, 3, 4, 5, 6, 0].map((index) => { const day = draft.week[index]; return <tr key={index}>
          <th>{days[index]}</th><td><label><input type="checkbox" checked={!day.closed} onChange={(e) => patchDay(index, { closed: !e.target.checked })} aria-label={`${days[index]}요일 영업`} />{day.closed ? "휴무" : "영업"}</label></td>
          <td><TimeInput label={`${days[index]}요일 시작`} value={day.open} disabled={day.closed} onChange={(open) => patchDay(index, { open })} /></td>
          <td><TimeInput label={`${days[index]}요일 마감`} value={day.close} disabled={day.closed} end onChange={(close) => patchDay(index, { close })} /></td>
          <td><input type="checkbox" aria-label={`${days[index]}요일 휴게 사용`} checked={day.breakStart != null} disabled={day.closed} onChange={(e) => patchDay(index, { breakStart: e.target.checked ? Math.min(day.open + 240, day.close - 60) : null, breakEnd: e.target.checked ? Math.min(day.open + 300, day.close) : null })} /></td>
          <td><TimeInput label={`${days[index]}요일 휴게 시작`} value={day.breakStart} disabled={day.closed || day.breakStart == null} onChange={(breakStart) => patchDay(index, { breakStart })} /></td>
          <td><TimeInput label={`${days[index]}요일 휴게 종료`} value={day.breakEnd} disabled={day.closed || day.breakStart == null} end onChange={(breakEnd) => patchDay(index, { breakEnd })} /></td>
        </tr>; })}
      </tbody></table></div>
      <div className="appointment-closed-days"><label>별도 휴무일 <input type="date" value={closedInput} onChange={(e) => setClosedInput(e.target.value)} /></label><button type="button" className="secondary-button" disabled={!closedInput} onClick={() => { patch({ closedDates: [...new Set([...draft.closedDates, closedInput])].sort() }); setClosedInput(""); }}>휴무일 추가</button>
        {draft.closedDates.map((date) => <button type="button" key={date} className="appointment-date-chip" aria-label={`${date} 휴무 해제`} onClick={() => patch({ closedDates: draft.closedDates.filter((d) => d !== date) })}>{date} ×</button>)}
      </div>
    </fieldset>
    <fieldset disabled={busy}><legend>예약 담당자</legend><p className="appointment-hint">예약 시간표의 담당자입니다. 로그인 계정은 생성하거나 변경하지 않습니다.</p>
      {draft.therapists.map((resource, index) => <div key={resource.id} className={`appointment-resource-row${resource.active ? "" : " archived"}`}>
        <label>표시 이름 <input required maxLength={60} aria-label={`예약 담당자 ${index + 1} 이름`} value={resource.name} onChange={(e) => patchResource("therapists", resource.id, { name: e.target.value })} /></label>
        <label>직원 연결 <select value={resource.staffId} onChange={(e) => { const staff = staffMembers.find((s) => s.id === e.target.value); patchResource("therapists", resource.id, { staffId: e.target.value, ...(staff ? { name: staff.displayName ?? staff.name } : {}) }); }}><option value="">별도 이름 사용</option>{resource.staffId && !staffMembers.some((s) => s.id === resource.staffId) && <option value={resource.staffId}>이전 직원 연결 유지</option>}{staffMembers.filter((s) => !s.deletedAt && s.employmentState !== "departed").map((staff) => <option key={staff.id} value={staff.id}>{staff.displayName ?? staff.name}</option>)}</select></label>
        <ColorPalette disabled={!allowColors} label={`${resource.name || '새 담당자'} 배경색`} value={resourceColor(resource)} reset={resourceColor({ id: resource.id })} onChange={color => patchResource('therapists', resource.id, { color })} />
        <div className="appointment-workdays" role="group" aria-label={`${resource.name} 근무 요일`}>{[1, 2, 3, 4, 5, 6, 0].map((d) => <label key={d}><input type="checkbox" checked={resource.days.includes(d)} onChange={(e) => patchResource("therapists", resource.id, { days: e.target.checked ? [...resource.days, d] : resource.days.filter((day) => day !== d) })} />{days[d]}</label>)}</div>
        <label>근무 시작 <TimeInput label={`${resource.name} 근무 시작`} value={resource.from} onChange={(from) => patchResource("therapists", resource.id, { from })} /></label>
        <label>근무 종료 <TimeInput label={`${resource.name} 근무 종료`} value={resource.to} end onChange={(to) => patchResource("therapists", resource.id, { to })} /></label>
        <button type="button" className="secondary-button" onClick={() => patchResource("therapists", resource.id, { active: !resource.active })}>{resource.active ? "사용 중지" : "다시 사용"}</button>
      </div>)}
      <button type="button" className="secondary-button" onClick={() => patch({ therapists: [...draft.therapists, { id: createUuidV4(), name: "", staffId: "", color: suggestResourceColor(draft.therapists), active: true, days: [1, 2, 3, 4, 5, 6], from: 0, to: 1440 }] })}><Plus />담당자 추가</button>
    </fieldset>
    <fieldset disabled={busy}><legend>관리실·베드</legend><div className="appointment-rooms">
      {draft.rooms.map((room, index) => <div key={room.id} className={`appointment-room-row${room.active ? "" : " archived"}`}><label>관리실 {index + 1}<input required maxLength={60} value={room.name} onChange={(e) => patchResource("rooms", room.id, { name: e.target.value })} /></label><ColorPalette disabled={!allowColors} label={`${room.name || '새 관리실'} 표시색`} value={resourceColor(room, 'rooms')} reset={resourceColor({ id: room.id }, 'rooms')} onChange={color => patchResource('rooms', room.id, { color })} /><button type="button" className="secondary-button" onClick={() => patchResource("rooms", room.id, { active: !room.active })}>{room.active ? "사용 중지" : "다시 사용"}</button></div>)}
      <button type="button" className="secondary-button" onClick={() => patch({ rooms: [...draft.rooms, { id: createUuidV4(), name: "", color: suggestResourceColor(draft.rooms, 'rooms'), active: true }] })}><Plus />관리실 추가</button>
    </div></fieldset>
    {impact > 0 && <p className="appointment-warning" role="status">현재 조건에서 확인할 기존 예약 {impact}건이 있습니다. 예약은 삭제되지 않으며 달력에 ‘운영 확인’으로 표시됩니다.</p>}
    {error && <p className="appointment-error" role="alert">{error}</p>}{message && <p className="appointment-success" role="status">{message}</p>}
    <footer className="appointment-form-footer"><span>{dirty ? "저장 전 변경 있음" : settings.configured ? "저장된 운영 설정" : "운영 조건 확인 후 저장해주세요"}</span><button className="secondary-button" type="button" disabled={busy} onClick={() => { setDraft(structuredClone(settings)); setBaseline(JSON.stringify(settings)); setError(""); }}><ArrowCounterClockwise />변경 취소</button><button className="primary-button" type="submit" disabled={busy || (!dirty && settings.configured)}>{busy ? "저장 중…" : "예약 설정 저장"}</button></footer>
  </form>;
}
