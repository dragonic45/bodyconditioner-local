import { memo, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowClockwise, CaretRight, X } from "@phosphor-icons/react";
import { dateKey, minuteLabel, parseTime } from "../domain/localAppointments.js";
import { isCustomerListArchived } from "../domain/customerListArchive.js";
import { parseBookingNotice } from "../domain/bookingNotice.js";
import { newBookingIndex, receiveBookings, bookingRows } from "../domain/bookingInbox.js";
import "./bookingInbox.css";

const tabs = ["받은 알림", "알림 붙여넣기", "연결 설정"];

// A disposable example uses the same parser and merge rules as the inbox.
// No account, clipboard, IPC channel or store repository is passed into it.
const examples = [
  ["신청", "예약 신청"],
  ["확정", "예약이 확정되었습니다."],
  ["취소", "예약 취소 알림"],
];
const BookingRehearsal = memo(function BookingRehearsal() {
  const [step, setStep] = useState(0);
  const at = "2026-12-20T01:25:00Z";
  const batch = examples.slice(0, step + 1).flatMap(([label, subject], seq) =>
    ["gmail", "naver"].map((source, channel) => {
      const key = String(2 * seq + channel + 1).repeat(64);
      const parsed = parseBookingNotice({
        source, subject: "[네이버 예약] " + subject,
        text: ["업체명: 가상 매장", "예약번호: TEST-20261223-001", "예약자명: 가상하늘",
          "이용일시: 2026. 12. 23. (수) 오전 10:00 ~ 오전 11:00", label + "일시: 2026-12-20 09:" + seq + "0"].join("\n"),
      });
      // Stable, fictional references for the same customer and shop in every example.
      return { ...parsed, source, sourceKey:key, messageKey:key, receivedAt:at, uncertain:parsed.issues.length > 0,
        personKey:parsed.customerName && "a".repeat(64), locationKey:parsed.businessName && "b".repeat(64) };
    }));
  const rows = bookingRows(receiveBookings(newBookingIndex("practice"), batch, at), []);
  const current = rows[0];
  return <details className="bi-practice">
    <summary>가상 알림으로 연습</summary>
    <div className="bi-notice">
      <p>같은 예약이 Gmail과 네이버 메일 양쪽에 도착한 예시입니다. 연습 중에는 실제 메일과 예약표를 사용하지 않습니다.</p>
      <div className="bi-actions">
        {examples.map(([label], idx) => <button type="button" key={label} aria-pressed={step === idx}
          onClick={() => setStep(idx)}>{label} 예시</button>)}
      </div>
      <div aria-live="polite" aria-atomic="true">
        <strong>알림 {batch.length}건 → 예약 {rows.length}건 · {statuses[current.status]}</strong>
        <p>{current.reason}</p>
      </div>
    </div>
  </details>;
});
const sources = { naver: "네이버", gmail: "Gmail", calendar: "Google 캘린더", manual: "직접 입력" };
const statuses = { requested: "신청", confirmed: "확정", cancelled: "취소", unknown: "미분류" };
const states = { applied: "반영됨", dismissed: "검토 제외", review: "확인 필요", pending: "검토 전" };
const actions = { create: "새 예약 등록", update: "연결된 예약 변경", cancel: "연결된 예약 취소", link: "기존 예약에 연결", dismiss: "검토에서 제외" };
const inReview = row => row.state === "pending" || row.state === "review";
const find = (items, id) => items.find(item => item.id === id);
const last4 = person => (person.phone || "").replace(/\D/g, "").slice(-4);
const customerLabel = person => person.name + (last4(person) ? " · 끝 " + last4(person) : "");
const blocked = row => row.blocked === true || !row.externalId;
const sourceNames = row => [...new Set(row.sources || [])].map(key => sources[key]).filter(Boolean).join(" · ");
const clock = minutes => Number.isInteger(minutes) ? minuteLabel(minutes) : "";
const schedule = row => [row.date || "날짜 미확인", clock(row.start) || "시간 미확인", clock(row.end) && "– " + clock(row.end)].filter(Boolean).join(" ");
const koreanTime = value => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "확인 전";

function eligible(record) {
  return record && record.status === "booked" && !record.seriesId && !record.fieldVisit && record.syncDisposition !== "local_original_only"
    && record.segments?.length === 1 && Number.isInteger(record.revision);
}

function recordLabel(record) {
  const part = record.segments[0];
  return [record.customerName, schedule(record), part.programName, part.therapistName, part.roomName].filter(Boolean).join(" · ");
}

// Freeze the notification and versions being reviewed, including across background polls.
function startReview(row, settings, records) {
  const record = find(records, row.appointmentId);
  const part = record?.segments?.[0];
  return { row, settingsRevision: settings?.revision, dirty: false, search: "",
    form: { customerId: record?.customerId || "", date: row.date || "", time: clock(row.start),
      programId: part?.programId || "", therapistId: part?.therapistId || "", roomId: part?.roomId || "",
      duration: part?.duration ?? "", buffer: part?.buffer ?? "" } };
}

// A later notice can identify a different person than the original manual link.
function linkedCustomerHold(row, linked, customers) {
  const inStore = person => !linked.storeId || person.storeId === linked.storeId;
  const person = customers.find(item => item.id === linked.customerId && inStore(item));
  if (!person) return "연결된 고객을 찾을 수 없습니다. 매장 고객 정보를 확인해 주세요.";
  if (!row.customerName || !linked.customerName) return "예약자 이름을 확인할 수 없습니다. 고객 이름과 연락처를 대조하세요.";
  if (row.customerName !== linked.customerName || row.customerName !== person.name)
    return "예약자 이름이 다릅니다. 고객 이름과 연락처를 대조하세요.";
  if (row.phoneLast4 && last4(person) !== row.phoneLast4)
    return "연락처 끝 4자리가 다르거나 빠져 있습니다. 매장 고객과 알림의 연락처를 대조하세요.";
  if (row.candidateId && row.candidateId !== person.id)
    return "알림과 일치하는 고객이 다릅니다. 연결된 고객의 연락처를 대조하세요.";
  if (customers.some(item => item.id !== person.id && inStore(item) && item.name === person.name
    && (!row.phoneLast4 || last4(item) === row.phoneLast4)))
    return "같은 이름의 고객이 여러 명입니다. 예약자와 연결된 고객의 연락처를 대조하세요.";
  return "";
}

// Match prepareBookingDecision before offering cancellation. A midnight start is valid.
function cancellationHold(row, linked) {
  const reasons = [];
  if (linked.date == null || row.date == null) reasons.push("예약 날짜를 확인할 수 없습니다.");
  else if (linked.date !== row.date) reasons.push("예약 날짜가 다릅니다.");
  if (linked.start == null || row.start == null) reasons.push("시작 시간을 확인할 수 없습니다.");
  else if (linked.start !== row.start) reasons.push("시작 시간이 다릅니다.");
  if (!row.businessName) reasons.push("외부 알림에 업체명이 없습니다.");
  if (row.origin === "calendar") reasons.push("캘린더 알림만으로는 취소할 수 없습니다.");
  return reasons.join(" ");
}

function prepare(edit, data) {
  const { rows, records, settings, customers, programs, rooms, therapists } = data;
  const { row, form } = edit;
  const current = find(rows, row.id);
  if (!current || current.version !== row.version || !inReview(current) || blocked(current) !== blocked(row)
    || current.externalId !== row.externalId || current.status !== row.status
    || current.appointmentId !== row.appointmentId || current.appointmentRevision !== row.appointmentRevision
    || (row.appointmentId && (current.customerName !== row.customerName || current.phoneLast4 !== row.phoneLast4
      || current.candidateId !== row.candidateId))) {
    return { stale: true, hint: "알림이 바뀌었습니다. 보정한 내용을 확인하고 목록에서 다시 열어 주세요." };
  }
  if (blocked(row)) return { hint: row.reason || (!row.externalId ? "예약번호가 없습니다. 외부 예약을 확인해 주세요." : "알림 정보가 서로 다릅니다. 원래 예약을 확인해 주세요.") };
  if (row.status === "requested") return { hint: "신청 단계입니다. 확정 알림을 받을 때까지 달력의 시간을 비워 둡니다." };
  if (!["confirmed", "cancelled"].includes(row.status)) return { hint: "신청·확정·취소를 구분할 수 없습니다. 원래 예약 상태를 확인해 주세요." };
  const linked = find(records, row.appointmentId);
  const base = { id: row.id, version: row.version };
  if (row.appointmentId) {
    if (!eligible(linked) || linked.revision !== row.appointmentRevision
      || rows.some(other => other.id !== row.id && other.appointmentId === linked.id)) {
      return { staleRecord: true, hint: "연결된 예약이 변경됐거나 여기서 처리할 수 없습니다. 달력에서 최신 예약을 확인해 주세요. 반복·복합·방문 예약은 따로 검토합니다." };
    }
    const conflict = linkedCustomerHold(row, linked, customers);
    if (conflict) return { linked, linkedHold: true, hint: conflict + " 매장 예약은 그대로입니다." };
    Object.assign(base, { appointmentId: linked.id, expectedRevision: linked.revision });
    if (row.status === "cancelled") {
      const reason = cancellationHold(row, linked);
      if (reason) return { linked, linkedHold: true, hint: reason + " 매장 예약은 그대로입니다. 외부 예약과 달력을 확인해 주세요." };
      return { linked, payload: { ...base, action: "cancel" }, summary: recordLabel(linked) };
    }
  } else if (row.status === "cancelled") {
    return { hint: "연결된 예약이 없어 취소할 수 없습니다. 달력에서 대상 예약을 확인해 주세요." };
  }
  const sameTime = linked || !row.customerName ? [] : records.filter(r => {
    if (!eligible(r) || r.customerName !== row.customerName || r.date !== row.date || r.start !== row.start) return false;
    return !rows.some(other => other.id !== row.id && other.appointmentId === r.id);
  });
  const matches = sameTime.filter(record => !linkedCustomerHold(row, record, customers));
  const linkConflict = sameTime.length > 0 && !matches.length;
  const view = { linked, matches, linkConflict, editable: true, linkLabel: record => {
    const digits = last4(find(customers, record.customerId));
    return recordLabel(record) + (digits ? " · 끝 " + digits : "");
  } };
  if (settings?.revision !== edit.settingsRevision || !Number.isInteger(settings?.revision)) {
    return { ...view, hint: "운영 설정을 다시 확인한 뒤 목록에서 이 알림을 다시 열어 주세요." };
  }
  const person = find(customers, form.customerId);
  const program = find(programs, form.programId);
  const therapist = find(therapists, form.therapistId);
  const room = find(rooms, form.roomId);
  if (!person || !therapist || !room || !program || !form.time || !form.date || form.buffer === "" || !form.duration) {
    return { ...view, hint: "고객과 예약 정보를 모두 확인해 주세요." };
  }
  let start;
  try {
    dateKey(form.date);
    start = parseTime(form.time);
  } catch {
    return { ...view, hint: "예약 날짜와 시작 시간을 확인해 주세요." };
  }
  const duration = Number(form.duration), buffer = Number(form.buffer);
  if (!Number.isInteger(duration) || duration < 1 || duration > 720 || !Number.isInteger(buffer) || buffer < 0 || buffer > 240 || start + duration + buffer > 1440) {
    return { ...view, hint: "관리 시간은 1~720분, 정리는 0~240분이며 당일 안에 끝나야 합니다." };
  }
  if (records.some(r => r.id !== linked?.id && r.status !== "cancelled" && r.customerId === person.id && r.date === form.date && r.start === start)) {
    return { ...view, hint: "같은 고객의 같은 시간 예약이 있습니다. 기존 예약에 연결하거나 달력에서 먼저 확인해 주세요." };
  }
  return { ...view, payload: { ...base, action: linked ? "update" : "create", customerId: person.id,
    date: form.date, start, programId: program.id, therapistId: therapist.id, roomId: room.id, duration, buffer, settingsRevision: settings.revision },
    summary: [customerLabel(person), form.date + " " + form.time + " – " + clock(start + duration + buffer),
      program.name, therapist.name, room.name, "관리 " + duration + "분 · 정리 " + buffer + "분"].join(" · ") };
}

function Choice({ title, value, items, onChange, label = item => item.name }) {
  return <label>{title}<select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">선택해 주세요</option>
    {items.map(item => <option key={item.id} value={item.id}>{label(item)}</option>)}
  </select></label>;
}

function Corrections({ edit, patch, data, locked }) {
  const { row, form, search } = edit;
  const { customers, programs, therapists, rooms } = data;
  const hints = !locked && row.customerName && /^\d{4}$/.test(row.phoneLast4)
    ? customers.filter(c => c.name === row.customerName && last4(c) === row.phoneLast4) : [];
  const needle = search.trim();
  const filtered = customers.filter(c => c.id === form.customerId || c.name.includes(needle) || last4(c).includes(needle));
  const field = key => ({ value: form[key], onChange: event => patch({ [key]: event.target.value }) });
  function chooseProgram(programId) {
    const program = find(programs, programId);
    patch({ programId, duration: program?.duration ?? "", buffer: program?.preparationMinutes ?? 0 });
  }
  return <div className="bi-form">
    <h3>{locked ? "변경할 내용" : "새 예약 정보"}</h3>
    {locked ? <p>예약 고객 고정 · {find(customers, form.customerId)?.name || "고객 확인 필요"}</p> : <>
      {hints.length === 1 && hints[0].id === row.candidateId && <button type="button" className="bi-suggestion" onClick={() => patch({ customerId: hints[0].id })}>
        이름과 뒷번호 일치 · {customerLabel(hints[0])} 선택</button>}
      <label>고객 검색<input type="search" placeholder="이름 또는 뒤 네 자리" value={search} onChange={e => patch({}, e.target.value)} /></label>
      <Choice title="예약 고객" items={filtered} label={customerLabel} value={form.customerId} onChange={customerId => patch({ customerId })} />
      <p>찾는 고객이 없으면 고객 목록에서 신규 고객을 등록한 뒤 이 알림을 다시 열어 주세요.</p>
    </>}
    <label>예약 날짜<input type="date" min="2000-01-01" max="2199-12-31" {...field("date")} /></label>
    <label>시작 시간<input type="time" {...field("time")} /></label>
    <Choice title="프로그램" items={programs} value={form.programId} onChange={chooseProgram} />
    <Choice title="담당자" items={therapists} value={form.therapistId} onChange={therapistId => patch({ therapistId })} />
    <Choice title="관리실" items={rooms} value={form.roomId} onChange={roomId => patch({ roomId })} />
    <div className="bi-times">
      <label>관리(분)<input type="number" min="1" max="720" {...field("duration")} /></label>
      <label>정리(분)<input type="number" min="0" max="240" {...field("buffer")} /></label>
    </div>
  </div>;
}

function InboxList({ rows, history, setHistory, open }) {
  const pending = rows.filter(inReview).length;
  const visible = rows.filter(row => inReview(row) !== history);
  return <>
    <div className="bi-actions">
      <button aria-pressed={!history} onClick={() => setHistory(false)}>검토할 알림 {pending}</button>
      <button aria-pressed={history} onClick={() => setHistory(true)}>처리 내역 {rows.length - pending}</button>
    </div>
    {!visible.length && <p className="bi-empty">{history ? "처리한 알림이 없습니다." : "검토할 알림이 없습니다. ‘알림 붙여넣기’에서 가상 알림으로 먼저 연습할 수 있습니다."}</p>}
    {visible.map(row => {
      const content = <>
        <span className="bi-status" data-status={row.status}>{statuses[row.status] || "미분류"}</span>
        <span><strong>{schedule(row)}</strong><small>{[history && row.externalId && "예약번호 " + row.externalId, sourceNames(row),
          row.receivedAt && koreanTime(row.receivedAt) + " 수신"].filter(Boolean).join(" · ")}</small></span>
        <span>{states[row.state]} {!history && <CaretRight aria-hidden="true" />}</span>
      </>;
      return history ? <div key={row.id} className="bi-row">{content}</div> :
        <button key={row.id} className="bi-row" onClick={() => open(row)}>{content}</button>;
    })}
  </>;
}

function Notification({ row, linkedHold }) {
  if (blocked(row)) return null;
  return <section className="bi-notice">
    <h3>{linkedHold && "외부 "}{statuses[row.status]} · {schedule(row)}</h3>
    <p>{row.customerName || "고객 미확인"}{row.phoneLast4 && " · 끝 " + row.phoneLast4} · {row.serviceName || "프로그램 미확인"} · {row.staffName || "담당자 미확인"}</p>
    <small>{[row.businessName, row.externalId && "예약번호 " + row.externalId, sourceNames(row), koreanTime(row.receivedAt)].filter(Boolean).join(" · ")}</small>
    {!linkedHold && row.reason && <p className="bi-attention">{row.reason}</p>}
  </section>;
}

function Review({ edit, data, view, patch, confirm }) {
  const { row } = edit;
  return <>
    <Notification row={row} linkedHold={view.linkedHold} />
    {view.linked && <p>현재 연결된 예약 · {recordLabel(view.linked)}</p>}
    {view.linkConflict && <p className="bi-attention">같은 이름과 시간의 예약이 있지만 고객을 확인할 수 없습니다. 매장 예약과 알림의 연락처를 대조하세요.</p>}
    {!!view.matches?.length && <section className="bi-matches">
      <h3>이름과 시작 시간이 같은 예약</h3>
      <p>같은 예약이면 기존 건에 연결하세요. 예약을 새로 만들지 않습니다.</p>
      {view.matches.map(record => <button key={record.id} onClick={() => confirm({
        payload: { id: row.id, version: row.version, action: "link", appointmentId: record.id, expectedRevision: record.revision },
        summary: view.linkLabel(record) })}>{view.linkLabel(record)} · 연결 검토</button>)}
    </section>}
    {view.editable && <Corrections edit={edit} patch={patch} data={data} locked={!!view.linked} />}
    {(view.stale || view.staleRecord) && edit.dirty && <fieldset className="bi-work" disabled>
      <legend>갱신 전 입력 내용</legend>
      <Corrections edit={edit} data={data} patch={patch} locked={!!row.appointmentId} />
    </fieldset>}
    {view.hint && <p className="bi-attention">{view.hint}</p>}
    {!view.stale && <div className="bi-actions bi-end">
      <button onClick={() => confirm({ payload: { id: row.id, version: row.version, action: "dismiss" } })}>검토에서 제외</button>
      {(view.editable || view.payload) && <button className="bi-primary" disabled={!view.payload} onClick={() => confirm(view)}>
        {actions[view.payload?.action || (view.linked ? "update" : "create")]} 검토</button>}
    </div>}
  </>;
}

function stillValid(confirmation, view) {
  if (view.stale) return false;
  const { action, appointmentId, expectedRevision } = confirmation.payload;
  if (action === "dismiss") return true;
  if (action === "link") {
    const match = find(view.matches || [], appointmentId);
    return match && match.revision === expectedRevision && view.linkLabel(match) === confirmation.summary;
  }
  return confirmation.summary === view.summary && JSON.stringify(confirmation.payload) === JSON.stringify(view.payload);
}

function Confirm({ row, view, confirmation, back, send }) {
  const { action } = confirmation.payload;
  const valid = stillValid(confirmation, view);
  const dismiss = action === "dismiss";
  return <>
    <Notification row={row} linkedHold={view.linkedHold} />
    <section className="bi-review">
      <h3>{actions[action]}</h3>
      {(view.linkedHold || (dismiss && blocked(row))) && <p>{view.hint}</p>}
      {action === "update" && view.linked && <p>변경 전 · {recordLabel(view.linked)}</p>}
      {confirmation.summary && <strong>{confirmation.summary}</strong>}
      <p>{dismiss ? "목록에서만 제외합니다. 기존 예약은 취소하지 않습니다." :
        action === "link" ? "기존 예약과 연결만 합니다. 날짜와 시간은 바뀌지 않습니다." :
        action === "cancel" ? "이번 예약만 프로그램에서 취소합니다." : "이번 예약만 프로그램에 반영합니다."} {!dismiss && <strong>내 달력만 변경됩니다. </strong>}외부 예약은 바뀌지 않습니다.</p>
      {!valid && <p role="alert">검토 중 예약 정보가 바뀌었습니다. 뒤로 가서 다시 확인해 주세요.</p>}
      <div className="bi-actions bi-end">
        <button onClick={back}>뒤로</button>
        <button className={action === "cancel" ? "bi-danger" : "bi-primary"} disabled={!valid} onClick={send}>
          {dismiss ? "제외하기" : action === "cancel" ? "이번 예약만 취소" : "프로그램에 반영"}</button>
      </div>
    </section>
  </>;
}

export default function BookingInbox({ snapshot, busy, error, onClose, onRefresh, onApply, onDismiss, onManual,
  sourcePanel, records = [], customers = [], settings, programs = [], onDirtyChange }) {
  const title = useId();
  const dialog = useRef(null), heading = useRef(null), body = useRef(null);
  const flight = useRef(false);
  const [pending, setPending] = useState(false);
  const [tab, setTab] = useState(0);
  const [history, setHistory] = useState(false);
  const [manual, setManual] = useState("");
  const [edit, setEdit] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const [discard, setDiscard] = useState("");
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const locked = busy || pending;
  const dirty = !!(manual || edit?.dirty || confirmation);
  const rows = snapshot?.rows || [];
  const data = edit && { rows, records, settings,
    customers: customers.filter(item => !item.deletedAt && !isCustomerListArchived(item)),
    programs: programs.filter(item => !item.deletedAt && item.active !== false),
    therapists: (settings?.therapists || []).filter(item => item.active),
    rooms: (settings?.rooms || []).filter(item => item.active) };
  const view = edit && prepare(edit, data);

  useLayoutEffect(() => {
    const node = dialog.current, previous = document.activeElement;
    node.showModal();
    heading.current.focus();
    return () => { node.close(); previous?.focus?.({ preventScroll: true }); };
  }, []);
  useLayoutEffect(() => { onDirtyChange?.(dirty || pending); }, [onDirtyChange, dirty, pending]);
  const step = discard || (confirmation ? "confirm" : edit ? "edit" : "list");
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    if (dialog.current) dialog.current.scrollTop = 0;
    heading.current.focus();
  }, [step, tab]);

  function close() {
    if (locked || flight.current) return;
    if (discard) setDiscard("");
    else if (dirty) setDiscard("close");
    else onClose();
  }
  function reset() {
    setDiscard(""); setConfirmation(null); setEdit(null); setFailure("");
  }
  function back() {
    if (edit.dirty) setDiscard("list");
    else reset();
  }
  function patch(change, search = edit.search) {
    setFailure("");
    setEdit({ ...edit, dirty: true, search, form: { ...edit.form, ...change } });
  }
  async function run(command, done) {
    if (locked || flight.current) return;
    flight.current = true;
    setPending(true); setFailure(""); setNotice("");
    try {
      await command();
      done();
    } catch (cause) {
      const message = cause instanceof Error && cause.message;
      setFailure(message && /^[가-힣0-9 .,·'‘’“”()!?~:\-\n]{1,240}$/.test(message) && /[가-힣]/.test(message)
        ? message : "처리 결과를 확인하지 못했습니다. 연결을 확인하고 새로 확인을 눌러 주세요.");
    } finally {
      setPending(false);
      flight.current = false;
    }
  }
  function submit() {
    if (!stillValid(confirmation, view)) return;
    const { action, ...input } = confirmation.payload;
    run(() => action === "dismiss" ? onDismiss(input) : onApply(confirmation.payload), () => {
      reset();
      setNotice(action === "dismiss" ? "검토에서 제외했습니다. 예약은 그대로입니다." : "프로그램에 반영했습니다. 외부 예약은 그대로입니다.");
    });
  }
  useLayoutEffect(() => {
    if (failure || error) body.current.querySelector('[role="alert"]')?.focus();
  }, [failure, error]);

  const label = discard ? "입력 내용을 지울까요?" : confirmation ? "처리 전 확인" : edit && tab === 0 ? "알림 검토" : tabs[tab];
  return createPortal(<dialog className="booking-inbox" ref={dialog} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }} onKeyDown={event => event.stopPropagation()}>
    <header className="bi-header">
      <h2 id={title}>예약 알림</h2>
      <button className="bi-refresh" disabled={locked || !!discard || !!confirmation}
        onClick={() => run(onRefresh, () => setNotice("새 알림을 확인했습니다."))}><ArrowClockwise aria-hidden="true" /> 새로 확인</button>
      <button aria-label="닫기" disabled={locked} onClick={close}><X aria-hidden="true" /></button>
    </header>
    {!discard && !confirmation && <nav aria-label="예약 알림 메뉴">
      {tabs.map((name, idx) => <button key={name} disabled={locked} aria-pressed={tab === idx} onClick={() => {
        setTab(idx); setFailure(""); setNotice("");
      }}>{name}</button>)}
    </nav>}
    <div className="bi-body" ref={body}>
      <div className="bi-heading">
        <h3 tabIndex="-1" ref={heading}>{label}</h3>
        {!discard && !confirmation && tab === 0 && (edit ? <button disabled={locked} onClick={back}>목록으로</button> :
          <small>마지막 확인 · {koreanTime(snapshot?.lastCheckedAt)}</small>)}
      </div>
      <div role="status">{locked ? "처리 중입니다…" : notice}</div>
      {(failure || error) && <p role="alert" tabIndex="-1">{failure || error}</p>}
      {discard && <section className="bi-review">
        <p>{discard === "close" ? "이 창에 입력한 알림이나 보정한 내용이 사라집니다." : "이번 알림에서 보정한 내용이 사라집니다."} 기존 예약은 바뀌지 않습니다.</p>
        <div className="bi-actions"><button disabled={locked} onClick={() => setDiscard("")}>계속 편집</button>
          <button disabled={locked} onClick={discard === "close" ? onClose : reset}>{discard === "close" ? "지우고 닫기" : "지우고 목록으로"}</button></div>
      </section>}
      <fieldset disabled={locked} hidden={!!discard} className="bi-work">
        {tab === 0 && (!edit ? <InboxList rows={rows} history={history} setHistory={setHistory}
          open={row => { setEdit(startReview(row, settings, records)); setNotice(""); setFailure(""); }} /> :
          confirmation ? <Confirm row={edit.row} view={view} confirmation={confirmation} back={() => { setConfirmation(null); setFailure(""); }} send={submit} /> :
          <Review edit={edit} data={data} view={view} patch={patch} confirm={({ payload, summary }) => setConfirmation({ payload, summary })} />)}
        {tab === 1 && <div className="bi-manual">
          <BookingRehearsal />
          <p>보관이 허용된 알림만 입력하세요. 네이버 예약 고객정보는 허용 근거를 확인하기 전에는 붙여넣지 마세요.</p>
          <p>상담 내용은 빼 주세요. 검토 목록에 넣으면 예약번호와 이름, 연락처 끝자리 등은 이 PC에 보호 저장하고 원문은 남기지 않습니다.</p>
          <label htmlFor={title + "-text"}>알림 본문</label>
          <textarea id={title + "-text"} rows="7" autoComplete="off" spellCheck={false} value={manual}
            onChange={event => { setManual(event.target.value); setFailure(""); }} />
          <small>{manual.length.toLocaleString("ko-KR")} / 8,192자</small>
          {manual.length > 8192 && <p role="alert">8,192자 이내로 줄여 주세요.</p>}
          <button className="bi-primary" disabled={!manual.trim() || manual.length > 8192}
            onClick={() => run(() => onManual({ text: manual }), () => {
              setManual(""); setTab(0); setHistory(false); setNotice(edit ? "알림을 받았습니다. 목록에서 확인해 주세요." : "알림을 받았습니다. 내용을 검토해 주세요.");
            })}>검토 목록에 넣기</button>
        </div>}
      </fieldset>
      <div hidden={!!discard || tab !== 2}>{sourcePanel}</div>
    </div>
    <footer>예약 변경은 이 프로그램에만 반영됩니다. 전용 캘린더 자동 등록은 연결 설정에서 별도로 관리합니다.</footer>
  </dialog>, document.body);
}
