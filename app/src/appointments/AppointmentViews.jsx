import { useEffect, useRef } from "react";
import { CalendarBlank, CalendarStar, Plus, X } from "@phosphor-icons/react";
import { appointmentScheduleIssues, dayOfWeek, minuteLabel } from "../domain/localAppointments.js";
import { shopDateKey } from "../shopDate.js";
import { appointmentLanes, visibleMonthDays } from "./calendarPresentation.js";
import { appointmentColors, resourceColor } from '../domain/storePresentation.js';
import { koreanPublicHoliday } from './koreanPublicHolidays.js';
import './appointmentHolidayLabels.css';

const dayNames = ["일", "월", "화", "수", "목", "금", "토"];
const dateLabel = date => `${Number(date.slice(5, 7))}/${Number(date.slice(8))} ${dayNames[dayOfWeek(date)]}`;
const ordered = records => [...records].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
const programLabel = record => record.segments.map(s => s.programName).join(" → ");
const summary = record => `${record.customerName} · ${programLabel(record)} · ${record.date} ${minuteLabel(record.start)}–${minuteLabel(record.end)}${record.status === "cancelled" ? " · 취소됨" : ""}`;
const calendarDayTone = (date, holiday) => holiday || dayOfWeek(date) === 0 ? ' is-calendar-red-day' : '';

function CalendarDayIcon({ holiday }) {
  return holiday ? <CalendarStar size={14} aria-hidden="true" /> : <CalendarBlank size={14} aria-hidden="true" />;
}

export function AppointmentAgenda({ records, settings, onOpen }) {
  return <div className="appointment-agenda">{ordered(records).map(record => {
    const warnings = appointmentScheduleIssues(record, settings);
    return <button type="button" key={record.id} style={appointmentColors(settings, record.segments[0])} className={`appointment-agenda-item ${record.status}`} onClick={() => onOpen(record)} aria-label={summary(record)}>
      <span className="appointment-agenda-time">{minuteLabel(record.start)}<small>{minuteLabel(record.end)}</small></span>
      <span className="appointment-agenda-copy"><strong>{record.customerName}{record.status === "cancelled" ? " · 취소" : ""}</strong><span>{programLabel(record)}</span><small>{[...new Set(record.segments.map(s => `${s.therapistName} · ${s.roomName}`))].join(" / ")}</small>{warnings.length > 0 && <small className="appointment-review-label">운영시간 확인 필요</small>}</span>
      <span className="appointment-segment-colors" aria-label="프로그램별 담당·관리실">{record.segments.map((part, i) => <i key={i} style={appointmentColors(settings, part)} title={`${part.programName} · ${part.therapistName} · ${part.roomName}`} />)}</span><span aria-hidden="true">›</span>
    </button>;
  })}{!records.length && <p className="appointment-agenda-empty">예약이 없습니다.</p>}</div>;
}

export function CompactCalendar({ days, day, view, records, settings, onDay, onOpen, onNew, newDisabled = false, newDescriptionId }) {
  const selected = days.includes(day) ? day : days[0];
  return <section className="appointment-compact-calendar" aria-label="날짜별 예약">
    {view === "week" && <div className="appointment-week-days">{days.map(date => {
      const count = records.filter(r => r.date === date && r.status !== "cancelled").length;
      const holiday = koreanPublicHoliday(date);
      return <button type="button" key={date} className={`appointment-calendar-day${calendarDayTone(date, holiday)}`} aria-pressed={date === selected} aria-label={`${date} 예약 ${count}건${holiday ? ` · ${holiday}` : ''}`} title={holiday || undefined} onClick={() => onDay(date)}><small>{dayNames[dayOfWeek(date)]}</small><strong><CalendarDayIcon holiday={holiday} />{Number(date.slice(8))}</strong><span>{count}건</span></button>;
    })}</div>}
    <header className={`appointment-agenda-heading${calendarDayTone(selected, koreanPublicHoliday(selected))}`}><strong><CalendarDayIcon holiday={koreanPublicHoliday(selected)} />{dateLabel(selected)} {koreanPublicHoliday(selected) && <small>{koreanPublicHoliday(selected)}</small>}</strong><button type="button" aria-label={`${selected} 예약 추가`} disabled={newDisabled} aria-describedby={newDescriptionId} onClick={() => onNew(selected)}><Plus />예약 추가</button></header>
    <AppointmentAgenda records={records.filter(r => r.date === selected)} settings={settings} onOpen={onOpen} />
  </section>;
}

export function MonthCalendar({ days, day, settings, records, onOpen, onDay, height, compact }) {
  const today = shopDateKey(new Date());
  const dates = visibleMonthDays(days, day.slice(0, 7)), rows = dates.length / 7;
  const limit = compact ? 0 : Math.max(0, Math.min(3, Math.floor(((height - 40) / rows - 57) / 24)));
  return <div className={`appointment-month appointment-month-overview${compact ? " compact" : ""}`} style={{ height }}>
    <div className="appointment-month-head">{[1, 2, 3, 4, 5, 6, 0].map(d => <strong key={d} className={d === 0 ? 'is-calendar-red-day' : undefined}>{dayNames[d]}</strong>)}</div>
    <div className="appointment-month-grid" style={{ gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>{dates.map(date => {
      const daily = ordered(records.filter(r => r.date === date));
      const closed = settings.week[dayOfWeek(date)].closed || settings.closedDates.includes(date);
      const active = daily.filter(r => r.status !== "cancelled").length;
      const holiday = koreanPublicHoliday(date);
      return <section key={date} className={`${date.slice(0, 7) !== day.slice(0, 7) ? "outside " : ""}${closed ? "closed" : ""}${calendarDayTone(date, holiday)}`}>
        <button type="button" className="appointment-month-date appointment-calendar-day" aria-label={`${date} 예약 목록 · ${active}건${closed ? " · 휴무" : ""}${holiday ? ` · ${holiday}` : ''}`} aria-current={date === today ? "date" : undefined} onClick={() => onDay(date)} title={holiday || undefined}>
          <strong><CalendarDayIcon holiday={holiday} />{Number(date.slice(8))}</strong><small className={daily.length ? "has-bookings" : ""}>{daily.length ? `${active}건${daily.length !== active ? "·취소" : ""}` : closed ? "휴무" : "—"}</small>
          {holiday && <span className="appointment-holiday-label">{holiday}</span>}
        </button>
        {daily.slice(0, limit).map(record => <button type="button" style={appointmentColors(settings, record.segments[0])} className={`appointment-month-item ${record.status}${appointmentScheduleIssues(record, settings).length ? " needs-review" : ""}`} key={record.id} onClick={() => onOpen(record)} title={summary(record)}>{minuteLabel(record.start)} {record.customerName} · {programLabel(record)}{record.segments.length > 1 && ' · 연속'}</button>)}
        {limit > 0 && daily.length > limit && <button type="button" className="appointment-more" onClick={() => onDay(date)}>+{daily.length - limit}건</button>}
      </section>;
    })}</div>
  </div>;
}

export function TimeCalendar({ days, view, settings, records, group, filter, onNew, onOpen, onDay, height, enlarged, newDisabled = false, newDescriptionId }) {
  const shown = records.filter(r => days.includes(r.date));
  const resourceKey = group === "therapists" ? "therapistId" : "roomId";
  const active = settings[group].filter(r => (!filter || r.id === filter) && (r.active || r.id === filter || shown.some(item => item.segments.some(p => p[resourceKey] === r.id))));
  const columns = view === "day" ? active.map(resource => ({ date: days[0], resource, label: resource.name })) : days.map(date => ({ date, resource: null, label: dateLabel(date) }));
  const start = Math.min(...days.map(d => settings.week[dayOfWeek(d)].open), ...shown.map(r => r.start));
  const end = Math.max(...days.map(d => settings.week[dayOfWeek(d)].close), ...shown.map(r => r.end));
  const slot = settings.slotMinutes, scale = enlarged ? 28 / slot : (height - 52) / Math.max(1, end - start);
  const ticks = Array.from({ length: Math.ceil((end - start) / slot) }, (_, i) => start + i * slot);
  const labelEvery = Math.max(60, Math.ceil(25 / scale / 60) * 60);
  const labels = [start, ...ticks.filter(m => m !== start && m % labelEvery === 0 && (m - start) * scale > 20 && (end - m) * scale > 20), end];
  return <div className={`appointment-time-scroll appointment-time-overview${enlarged ? " enlarged" : ""}`} style={{ height }}><div className="appointment-time-grid" style={{ "--calendar-columns": Math.max(1, columns.length), minWidth: enlarged ? 60 + columns.length * 150 : 0 }}>
    <div className="appointment-time-heading">시간</div>{columns.map(c => {
      const count = shown.filter(r => r.date === c.date && (!c.resource || r.segments.some(s => s[resourceKey] === c.resource.id))).length;
      const holiday = koreanPublicHoliday(c.date);
      return <button type="button" className={`appointment-time-heading appointment-calendar-day${calendarDayTone(c.date, holiday)}`} key={`${c.date}:${c.label}`} aria-label={`${c.date} ${c.resource?.name ?? ""} 예약 목록 ${count}건${holiday ? ` · ${holiday}` : ''}`} onClick={() => onDay(c.date, c.resource?.id)} title={holiday || undefined}><strong>{c.resource ? <i className="resource-color-dot" aria-hidden="true" style={{ background: resourceColor(c.resource, group) }} /> : <CalendarDayIcon holiday={holiday} />}{c.label}</strong><small>{count}건{holiday ? ` · ${holiday}` : ''}</small></button>;
    })}
    <div className="appointment-time-axis" style={{ height: (end - start) * scale }}>{labels.map(m => <span key={m} className={m === end ? "last" : ""} style={{ top: (m - start) * scale }}>{minuteLabel(m)}</span>)}</div>
    {columns.map(column => {
      const rule = settings.week[dayOfWeek(column.date)], closed = rule.closed || settings.closedDates.includes(column.date);
      const cards = appointmentLanes(shown.filter(r => r.date === column.date).flatMap(r => r.segments.filter(p => !column.resource || p[resourceKey] === column.resource.id).map((p, i) => ({ ...p, record: r, key: `${r.id}:${p.start}:${i}` }))));
      return <div className={`appointment-time-column${calendarDayTone(column.date, koreanPublicHoliday(column.date))}`} key={`${column.date}:${column.label}`} style={{ height: (end - start) * scale }}>{ticks.map(m => {
        const resource = column.resource ?? settings[group].find(r => r.id === filter);
        const resourceUnavailable = resource && (!resource.active || (group === "therapists" && (!resource.days.includes(dayOfWeek(column.date)) || m < resource.from || m >= resource.to)));
        const unavailable = closed || resourceUnavailable || m < rule.open || m >= rule.close || (rule.breakStart != null && m >= rule.breakStart && m < rule.breakEnd);
        return <button type="button" key={m} className={`appointment-slot${unavailable ? " unavailable" : ""}`} style={{ top: (m - start) * scale, height: Math.min(slot, end - m) * scale }} disabled={unavailable || newDisabled} aria-describedby={newDescriptionId} aria-label={`${column.date} ${minuteLabel(m)} ${column.resource?.name ?? ""} 예약 추가`} onClick={() => onNew(column.date, m, resource?.id)}>{unavailable && m === ticks[0] && closed ? "휴무" : ""}</button>;
      })}{cards.map(card => {
        const record = card.record, warnings = appointmentScheduleIssues(record, settings);
        const cardHeight = Math.max(2, (card.end - card.start) * scale - 1);
        return <button type="button" key={card.key} className={`appointment-block ${record.status}${warnings.length ? " needs-review" : ""}${cardHeight < 36 ? " compact" : ""}${cardHeight < 18 ? " marker" : ""}`} style={{ ...appointmentColors(settings, card), top: (card.start - start) * scale, height: cardHeight, left: `calc(${card.lane * 100 / card.lanes}% + 2px)`, width: `calc(${100 / card.lanes}% - 4px)` }} aria-label={`${summary(record)} · ${card.therapistName} · ${card.roomName}`} onClick={() => onOpen(record)} title={`${summary(record)} · ${card.therapistName} · ${card.roomName}${warnings.length ? ` · ${warnings.join(" · ")}` : ""}`}>
          <strong>{record.customerName}{record.status === "cancelled" ? " · 취소" : ""}<span className="appointment-inline-program"> · {card.programName ?? programLabel(record)}</span></strong>
          <small className="appointment-card-program">{card.programName ?? programLabel(record)}</small>
          {cardHeight >= 28 && <span className="appointment-card-time">{minuteLabel(card.start)}–{minuteLabel(card.end)}{warnings.length ? " · 운영 확인" : ""}</span>}
          {cardHeight >= 80 && <span>{card.therapistName} · {card.roomName}</span>}
        </button>;
      })}</div>;
    })}</div></div>;
}

// Read-only detail is deliberately separate from the revision-checked edit/save flow.
export function AppointmentInspection({ inspection, records, settings, onOpen, onClose, onEdit, onNew, onCustomerWorkflow = null, newDisabled = false, newDescriptionId }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const opener = document.activeElement, dialog = dialogRef.current;
    dialog.showModal();
    return () => { dialog.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  const record = inspection.id ? records.find(r => r.id === inspection.id) : null;
  const daily = records.filter(r => r.date === inspection.date && (!inspection.resourceId || r.segments.some(s => s[inspection.resourceKey] === inspection.resourceId)));
  const warnings = record ? appointmentScheduleIssues(record, settings) : [];
  return <dialog ref={dialogRef} className="appointment-inspection" aria-label={inspection.id ? "예약 상세" : `${inspection.date} 예약 목록`} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><div><small>{record ? `${record.date} · ${dayNames[dayOfWeek(record.date)]}요일` : inspection.date}</small><h2>{record ? record.customerName : inspection.id ? "예약 확인" : "이날의 예약"}</h2></div><button type="button" aria-label="예약 상세 닫기" onClick={onClose}><X /></button></header>
    <div className="appointment-inspection-body">{record ? <>
      <p className="appointment-detail-time">{minuteLabel(record.start)}–{minuteLabel(record.end)} <span>{record.status === "cancelled" ? "취소된 예약" : "예약됨"}</span></p>
      <ol className="appointment-detail-programs">{record.segments.map((segment, index) => <li key={`${segment.start}:${index}`} style={appointmentColors(settings, segment)}><strong>{segment.programName}</strong><span>{minuteLabel(segment.start)}–{minuteLabel(segment.end)} · 관리 {segment.duration}분{segment.buffer ? ` · 정리 ${segment.buffer}분` : ""}</span><span>{segment.therapistName} · {segment.roomName}</span></li>)}</ol>
      {record.note && <section className="appointment-detail-note"><h3>예약 메모</h3><p>{record.note}</p></section>}
      {record.status === "cancelled" && <p className="appointment-warning">취소 사유: {record.cancellationReason}</p>}
      {warnings.length > 0 && <p className="appointment-warning">{warnings.join(" · ")}</p>}
    </> : inspection.id ? <p>목록이 변경됐습니다. 닫고 예약 목록을 다시 확인해주세요.</p> : <AppointmentAgenda records={daily} settings={settings} onOpen={onOpen} />}</div>
    <footer><button type="button" className="secondary-button" onClick={onClose}>닫기</button>
      {record && onCustomerWorkflow && <button type="button" className="secondary-button" onClick={() => onCustomerWorkflow(record, "customers")}>고객 열기</button>}
      {record?.status === "booked" && onCustomerWorkflow && <button type="button" className="primary-button" onClick={() => onCustomerWorkflow(record, "intake")}>방문 기록 이어가기</button>}
      {record && <button type="button" className="secondary-button" onClick={() => onEdit(record)}>{record.status === "cancelled" ? "변경 이력 보기" : "예약 수정"}</button>}{!inspection.id && <button type="button" className="primary-button" disabled={newDisabled} aria-describedby={newDescriptionId} onClick={() => onNew(inspection.date)}>예약 추가</button>}</footer>
  </dialog>;
}
