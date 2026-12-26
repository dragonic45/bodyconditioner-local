import { useEffect, useRef, useState } from "react";
import { appointmentVisitLabel, selectAppointmentForVisit } from "../domain/appointmentVisit.js";
import "./intakeAppointment.css";

export function AppointmentVisitNotice({ selection, onChange, disabled = false }) {
  if (!selection) return null;
  const snapshot = selection.snapshot;
  return <section className="intake-appointment-notice" aria-label="이번 방문과 연결할 예약"><div><strong>이번 방문과 연결할 예약</strong><p>{appointmentVisitLabel(snapshot)}</p><small>예약 당시 내용은 방문에 함께 보관됩니다. 시행 프로그램은 문진·차팅에서 따로 기록합니다.</small></div>{onChange && <button type="button" className="secondary-button" onClick={onChange} disabled={disabled}>예약 다시 선택</button>}</section>;
}

export function IntakeAppointmentPicker({ customer, storeId, load, visits = [], initialAppointmentId = null, onContinue, onCancel, onOpenVisit }) {
  const [state, setState] = useState({ loading: true, records: [], error: "" });
  const [selected, setSelected] = useState("");
  const [retry, setRetry] = useState(0);
  const heading = useRef(null), loadRef = useRef(load); loadRef.current = load;
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let current = true; setState({ loading: true, records: [], error: "" }); setSelected("");
    Promise.resolve().then(() => loadRef.current?.()).then(data => {
      if (!data || !Array.isArray(data.records)) throw new Error("예약 목록을 확인할 연결이 준비되지 않았습니다.");
      const records = data.records.filter(record => record.customerId === customer.id && record.storeId === storeId && record.status === "booked" && record.syncDisposition !== "local_original_only")
        .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start || a.id.localeCompare(b.id));
      records.forEach(record => selectAppointmentForVisit(record, customer.id, storeId));
      if (current) {
        const requested = records.find(record => record.id === initialAppointmentId);
        setSelected(requested ? requested.id : "");
        setState({ loading: false, records, error: "", missingRequested: !!initialAppointmentId && !requested });
      }
    }).catch(error => { if (current) setState({ loading: false, records: [], error: error?.message ?? "예약 목록을 확인하지 못했습니다." }); });
    return () => { current = false; };
  }, [customer.id, storeId, retry, initialAppointmentId]);
  const linked = appointmentId => visits.find(visit => !visit.deletedAt && visit.customerId === customer.id && visit.storeId === storeId && visit.appointmentLink?.snapshot?.id === appointmentId);
  const continueSelected = () => {
    try {
      const record = state.records.find(row => row.id === selected);
      if (!record || linked(record.id)) return;
      onContinue(selectAppointmentForVisit(record, customer.id, storeId));
    } catch (error) { setState(previous => ({ ...previous, error: error.message })); }
  };
  return <main className="intake-page assisted-intake-page"><section className="intake-shell assisted-intake-shell intake-appointment-picker">
    <header><p className="eyebrow">관리사 문진 시작</p><h1 ref={heading} tabIndex={-1}>연결할 예약을 골라주세요</h1><p>고객: <strong>{customer.name}</strong></p><p>{initialAppointmentId ? "예약 화면에서 고른 예약을 확인해주세요." : "예약은 자동 선택되지 않습니다."} 문진을 저장할 때 이번 방문에 연결됩니다.</p></header>
    {state.missingRequested && <p role="alert">고른 예약이 취소되었거나 목록이 변경됐습니다. 현재 예약을 다시 선택해주세요.</p>}
    {state.loading && <p role="status">이 고객의 예약을 확인하고 있습니다.</p>}
    {state.error && <p role="alert">{state.error}</p>}
    {!state.loading && !state.error && !state.records.length && <p>이 고객의 예약이 없습니다. 예약 없이 문진을 계속할 수 있습니다.</p>}
    <fieldset disabled={state.loading}><legend>이번 방문의 예약 선택</legend>{state.records.map(record => {
      const visit = linked(record.id);
      return <div className="intake-appointment-option" key={record.id}>{visit
        ? <><div><strong>{appointmentVisitLabel(record)}</strong><p>이미 연결된 방문 기록이 있습니다.</p></div><button type="button" className="secondary-button" onClick={() => onOpenVisit?.(customer.id, visit.id)}>기존 기록 열기</button></>
        : <label><input type="radio" name="intake-appointment" value={record.id} checked={selected === record.id} onChange={() => setSelected(record.id)} /><span><strong>{appointmentVisitLabel(record)}</strong><small>{record.segments.map(segment => `${segment.therapistName} · ${segment.roomName}`).join(" / ")}</small></span></label>}</div>;
    })}</fieldset>
    <div className="intake-appointment-actions"><button type="button" className="primary-button" disabled={!selected || !!linked(selected) || state.loading || !!state.error} onClick={continueSelected}>선택한 예약으로 문진 계속</button><button type="button" className="secondary-button" onClick={() => onContinue(null)}>예약 없이 문진 계속</button><button type="button" className="secondary-button" onClick={() => setRetry(value => value + 1)} disabled={state.loading}>예약 다시 확인</button><button type="button" className="secondary-button" onClick={onCancel}>뒤로</button></div>
  </section></main>;
}
