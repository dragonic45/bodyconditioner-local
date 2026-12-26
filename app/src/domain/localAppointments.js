import { getStaffWorkRole } from "./masterStoreAccess.js";
import { isCustomerListArchived } from "./customerListArchive.js";
import { normalizeColor, validColor } from './storePresentation.js';
import { canonicalFieldVisitNaverUrl, fieldVisitAddress, fieldVisitPoint } from './fieldVisit.js';

// Local-first reservations. Booking alone never posts care, sales or benefits.
export class AppointmentError extends Error {
  constructor(code, message, details = []) { super(message); this.name = "AppointmentError"; this.code = code; this.details = details; }
}
const fail = (code, message, details) => { throw new AppointmentError(code, message, details); };
const text = (v, max = 120) => String(v ?? "").trim().slice(0, max);
const number = (v, min, max, label) => {
  if (v === "" || v == null || !Number.isInteger(Number(v)) || Number(v) < min || Number(v) > max) fail("INPUT", `${label}을 확인해주세요.`);
  return Number(v);
};
export function assertAppointmentActor(actor, { manager = false, deviceKind = "desktop_client" } = {}) {
  if (actor?.authenticated !== true || !text(actor.id) || !text(actor.storeId) || !["therapist", "director", "hq"].includes(getStaffWorkRole(actor))) fail("AUTH", "직원 로그인 후 다시 시도해주세요.");
  if (!["desktop_client", "windows_tablet", "android_foldable", "android_tablet"].includes(deviceKind)) fail("DEVICE", "예약을 사용할 기기를 확인해주세요.");
  if (manager && !["director", "hq"].includes(getStaffWorkRole(actor))) fail("ROLE", "예약 운영 설정은 실장·원장·본사에서 변경할 수 있습니다.");
  return actor;
}
function calendarDateKey(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "")) fail("DATE", "예약 날짜를 확인해주세요.");
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) fail("DATE", "예약 날짜를 확인해주세요.");
  return value;
}
export function dateKey(value) {
  calendarDateKey(value);
  if (Number(value.slice(0, 4)) < 2000 || Number(value.slice(0, 4)) > 2199) fail("DATE", "예약 날짜는 2000년부터 2199년 사이에서 선택해주세요.");
  return value;
}
export const addDays = (value, days) => new Date(new Date(`${dateKey(value)}T00:00:00Z`).getTime() + days * 86400000).toISOString().slice(0, 10);
export const dayOfWeek = (value) => new Date(`${calendarDateKey(value)}T00:00:00Z`).getUTCDay();
export const minuteLabel = (minute) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export function parseTime(value) {
  if (!/^\d{2}:\d{2}$/.test(value ?? "")) fail("TIME", "시간을 확인해주세요.");
  const [h, m] = value.split(":").map(Number);
  if (h > 23 || m > 59) fail("TIME", "시간을 확인해주세요.");
  return h * 60 + m;
}
export function calendarDays(day, view) {
  dateKey(day);
  if (view === "day") return [day];
  const first = view === "month" ? `${day.slice(0, 7)}-01` : day;
  const start = addDays(first, -((dayOfWeek(first) + 6) % 7));
  const length = view === "month" ? 42 : 7;
  const beginning = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length }, (_, index) => new Date(beginning + index * 86400000).toISOString().slice(0, 10));
}
export function defaultAppointmentSettings(storeId) {
  return {
    id: storeId, storeId, revision: 0, configured: false, slotMinutes: 15,
    week: Array.from({ length: 7 }, (_, day) => ({ day, closed: day === 0, open: 540, close: 1080, breakStart: 780, breakEnd: 840 })),
    closedDates: [],
    therapists: [1, 2].map((i) => ({ id: `therapist-${i}`, name: `관리사 ${i}`, active: true, staffId: "", days: [1, 2, 3, 4, 5, 6], from: 0, to: 1440 })),
    rooms: [1, 2].map((i) => ({ id: `room-${i}`, name: `관리실 ${i}`, active: true })),
  };
}
export function normalizeAppointmentSettings(draft, previous) {
  if (draft.revision !== previous.revision) fail("STALE", "다른 창에서 운영 설정을 변경했습니다. 다시 불러온 뒤 저장해주세요.");
  if (!Array.isArray(draft.week) || draft.week.length !== 7) fail("INPUT", "요일별 영업시간을 확인해주세요.");
  const week = draft.week.map((day, index) => {
    const open = number(day.open, 0, 1439, "시작 시간"), close = number(day.close, 1, 1440, "마감 시간");
    if (open >= close) fail("INPUT", "마감 시간은 시작 시간보다 늦어야 합니다.");
    const hasBreak = day.breakStart != null && day.breakEnd != null;
    const breakStart = hasBreak ? number(day.breakStart, open, close, "휴게 시작") : null;
    const breakEnd = hasBreak ? number(day.breakEnd, open, close, "휴게 종료") : null;
    if (hasBreak && breakStart >= breakEnd) fail("INPUT", "휴게 종료는 시작보다 늦어야 합니다.");
    return { day: index, closed: day.closed === true, open, close, breakStart, breakEnd };
  });
  const resources = (items, oldItems, kind) => {
    if (!Array.isArray(items) || !items.length || items.length > 100) fail("INPUT", "담당자와 관리실을 각각 등록해주세요.");
    const ids = new Set(), names = new Set(), staffIds = new Set();
    const normalized = items.map((item) => {
      const id = text(item.id), name = text(item.name, 60);
      if (!id || !name || ids.has(id) || (item.active !== false && names.has(name))) fail("INPUT", "담당자·관리실 이름은 비워두거나 중복할 수 없습니다.");
      ids.add(id); if (item.active !== false) names.add(name);
      if (item.color !== undefined && !validColor(item.color)) fail("INPUT", "팔레트에서 올바른 색상을 선택해주세요.");
      const result = { id, name, active: item.active !== false };
      const oldColor = oldItems.find(row => row.id === id)?.color;
      if (item.color !== undefined || validColor(oldColor)) result.color = normalizeColor(item.color, oldColor);
      if (kind === "therapists") {
        if (!Array.isArray(item.days) || item.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) fail("INPUT", "담당자 근무 요일을 확인해주세요.");
        result.days = [...new Set(item.days)]; result.staffId = text(item.staffId);
        if (result.active && result.staffId) {
          if (staffIds.has(result.staffId)) fail("INPUT", "같은 직원을 여러 예약 담당자에 중복 연결할 수 없습니다.");
          staffIds.add(result.staffId);
        }
        result.from = number(item.from, 0, 1439, "근무 시작"); result.to = number(item.to, 1, 1440, "근무 종료");
        if (result.from >= result.to) fail("INPUT", "담당자 근무시간을 확인해주세요.");
      }
      return result;
    });
    // Removing a resource from settings is archival, never deletion of its identity/history.
    oldItems.forEach((item) => { if (!ids.has(item.id)) normalized.push({ ...item, active: false }); });
    if (!normalized.some((r) => r.active)) fail("INPUT", "사용할 담당자와 관리실이 각각 한 개 이상 필요합니다.");
    return normalized;
  };
  if (!Array.isArray(draft.closedDates) || draft.closedDates.length > 366) fail("INPUT", "별도 휴무일을 확인해주세요.");
  const slotMinutes = number(draft.slotMinutes, 5, 60, "시간 눈금");
  if (![5, 10, 15, 20, 30, 60].includes(slotMinutes)) fail("INPUT", "시간 눈금을 선택해주세요.");
  if (draft.appearance !== undefined && (!draft.appearance || !validColor(draft.appearance.accent))) fail("INPUT", "매장 테마 색상을 확인해주세요.");
  return { id: previous.storeId, storeId: previous.storeId, revision: previous.revision + 1, configured: true, slotMinutes, week,
    ...(draft.appearance || previous.appearance ? { appearance: { accent: normalizeColor(draft.appearance?.accent, normalizeColor(previous.appearance?.accent)) } } : {}),
    closedDates: [...new Set(draft.closedDates.map(dateKey))].sort(),
    therapists: resources(draft.therapists, previous.therapists, "therapists"), rooms: resources(draft.rooms, previous.rooms, "rooms") };
}
const overlap = (a, b) => a.start < b.end && b.start < a.end;
export function appointmentScheduleIssues(record, settings) {
  if (record.status === "cancelled") return [];
  const day = settings.week[dayOfWeek(record.date)];
  const issues = [];
  if (day.closed || settings.closedDates.includes(record.date)) issues.push("휴무일");
  if (record.start < day.open || record.end > day.close) issues.push("영업시간 밖");
  if (day.breakStart != null && overlap(record, { start: day.breakStart, end: day.breakEnd })) issues.push("휴게시간");
  for (const part of record.segments) {
    const person = settings.therapists.find((r) => r.id === part.therapistId && r.active);
    const room = settings.rooms.find((r) => r.id === part.roomId && r.active);
    if (!person || !person.days.includes(dayOfWeek(record.date)) || part.start < person.from || part.end > person.to) issues.push(`${part.therapistName} 근무 확인`);
    if (!room) issues.push(`${part.roomName} 사용 확인`);
  }
  return [...new Set(issues)];
}
export function findAppointmentConflicts(candidates, existing, settings) {
  const issues = [];
  for (const [index, candidate] of candidates.entries()) {
    const schedule = appointmentScheduleIssues(candidate, settings);
    if (schedule.length) issues.push({ id: candidate.id, date: candidate.date, message: schedule.join(" · ") });
    const others = [...existing, ...candidates.slice(0, index)].filter((r) => r.status !== "cancelled" && r.date === candidate.date && r.id !== candidate.id);
    for (const other of others) {
      if (candidate.customerId === other.customerId && overlap(candidate, other)) issues.push({ id: other.id, date: candidate.date, message: `${other.customerName} 고객 예약 겹침` });
      for (const part of candidate.segments) for (const previous of other.segments) {
        if (!overlap(part, previous)) continue;
        if (part.therapistId === previous.therapistId) issues.push({ id: other.id, date: candidate.date, message: `${part.therapistName} 시간 겹침 (${minuteLabel(previous.start)}–${minuteLabel(previous.end)})` });
        if (part.roomId === previous.roomId) issues.push({ id: other.id, date: candidate.date, message: `${part.roomName} 시간 겹침 (${minuteLabel(previous.start)}–${minuteLabel(previous.end)})` });
      }
    }
  }
  return issues;
}
export function appointmentTargets(records, selected, scope = "one") {
  if (!["one", "future", "all"].includes(scope)) fail("INPUT", "반복 예약 변경 범위를 선택해주세요.");
  if (!selected.seriesId || scope === "one") return [selected];
  return records.filter((r) => r.seriesId === selected.seriesId && r.status !== "cancelled" && (scope === "all" || r.date >= selected.date));
}
function makeSegments(input, programs, settings, previous, start) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 12) fail("INPUT", "프로그램을 1개 이상 선택해주세요.");
  let cursor = start;
  return input.map((part) => {
    const old = previous?.segments.find((p) => p.programId === part.programId);
    const program = programs.find((p) => p.id === part.programId && !p.deletedAt && p.active !== false);
    if (!program && !old) fail("PROGRAM", "사용 가능한 프로그램을 선택해주세요.");
    const therapist = settings.therapists.find((r) => r.id === part.therapistId && r.active);
    const room = settings.rooms.find((r) => r.id === part.roomId && r.active);
    if (!therapist || !room) fail("RESOURCE", "사용 가능한 담당자와 관리실을 선택해주세요.");
    const duration = number(part.duration, 1, 720, "관리 시간"), buffer = number(part.buffer, 0, 240, "정리 시간");
    const segment = { programId: part.programId, programName: old?.programName ?? program.name,
      duration, buffer, therapistId: therapist.id, therapistName: therapist.name, roomId: room.id, roomName: room.name,
      start: cursor, careEnd: cursor + duration, end: cursor + duration + buffer };
    cursor = segment.end;
    return segment;
  });
}

function appointmentFieldVisit(input, previous, context) {
  const { actor, customer, segments, settings } = context;
  if (input !== undefined && (input !== null || previous?.fieldVisit)
    && getStaffWorkRole(actor) !== 'director') fail('FIELD_VISIT_ROLE', '방문지는 매장관리자가 정할 수 있습니다.');
  const visit = input === undefined ? previous?.fieldVisit : input;
  if (visit == null) return null;
  const address = fieldVisitAddress(visit.address);
  const point = fieldVisitPoint(visit.point);
  if (!address || visit.point != null && !point) fail('FIELD_VISIT_ADDRESS', '방문 주소와 입구 좌표를 확인해 주세요.');
  const naverMapUrl = canonicalFieldVisitNaverUrl(visit.naverMapUrl);
  if (visit.naverMapUrl != null && !naverMapUrl) fail('FIELD_VISIT_NAVER_LINK', '네이버지도 장소 공유 링크를 확인해 주세요.');
  if (customer?.synthetic !== true) fail('FIELD_VISIT_CUSTOMER', '개발판에서는 가상 고객의 방문지만 등록할 수 있습니다.');
  const assignee = settings.therapists.find(person => person.active && person.id === segments[0].therapistId);
  if (!assignee?.staffId || segments.some(part => part.therapistId !== assignee.id)) {
    fail('FIELD_VISIT_ASSIGNEE', '직원 계정과 연결된 담당자 한 명을 선택해 주세요.');
  }
  if (previous?.fieldVisit && previous.fieldVisit.staffId !== assignee.staffId && getStaffWorkRole(actor) !== 'director') {
    fail('FIELD_VISIT_ROLE', '방문 담당자는 매장관리자가 변경할 수 있습니다.');
  }
  return { address, point, staffId: assignee.staffId, ...(naverMapUrl ? { naverMapUrl } : {}) };
}

export function prepareAppointmentChange({ input, settings, records, customers, programs, actor, now, makeId }) {
  assertAppointmentActor(actor);
  if (!settings.configured) fail("SETUP", "먼저 예약 운영시간·담당자·관리실을 확인해주세요.");
  if (input.settingsRevision !== settings.revision) fail("STALE", "예약 운영 설정이 바뀌었습니다. 다시 불러온 뒤 저장해주세요.");
  const selected = input.id ? records.find((r) => r.id === input.id && r.storeId === actor.storeId) : null;
  if (input.id && !selected) fail("MISSING", "예약을 찾지 못했습니다. 다시 불러와주세요.");
  if (selected?.status === "cancelled") fail("CANCELLED", "이미 취소된 예약입니다. 이력은 보존됩니다.");
  const action = input.action ?? "save";
  if (!["save", "cancel"].includes(action) || (action === "cancel" && !selected)) fail("INPUT", "예약 동작을 확인해주세요.");
  const reason = text(input.reason, 500);
  if (selected && !reason) fail("REASON", action === "cancel" ? "취소 사유를 입력해주세요." : "변경 사유를 입력해주세요.");
  const targets = selected ? appointmentTargets(records, selected, input.scope) : [];
  if (selected) {
    const expected = input.expectedRevisions ?? {};
    if (Object.keys(expected).length !== targets.length || targets.some((r) => expected[r.id] !== r.revision)) fail("STALE", "다른 창에서 예약을 변경했습니다. 입력 내용은 유지됩니다. 최신 예약을 확인해주세요.");
  }
  let next;
  if (action === "cancel") {
    next = targets.map((r) => ({ ...r, status: "cancelled", cancellationReason: reason, revision: r.revision + 1, updatedAt: now, updatedBy: actor.id }));
  } else {
    const customerId = text(input.customerId);
    const knownCustomer = customers.find((c) => c.id === customerId);
    const customer = knownCustomer && !knownCustomer.deletedAt && !isCustomerListArchived(knownCustomer) ? knownCustomer : null;
    if (!customer && selected?.customerId !== customerId) fail("CUSTOMER", "예약할 고객을 선택해주세요.");
    const date = dateKey(input.date), start = number(input.start, 0, 1439, "시작 시간");
    const segments = makeSegments(input.segments, programs, settings, selected, start);
    const end = segments.at(-1).end;
    if (end > 1440) fail("TIME", "하루 안에 끝나는 예약으로 입력해주세요.");
    const repeatCount = selected ? 1 : number(input.repeatCount ?? 1, 1, 52, "반복 횟수");
    const interval = selected ? 1 : number(input.intervalWeeks ?? 1, 1, 12, "반복 간격");
    const seriesId = selected?.seriesId ?? (repeatCount > 1 ? makeId() : null);
    const dates = selected ? targets.map((r) => ({ previous: r, date: addDays(r.date, Math.round((Date.parse(date) - Date.parse(selected.date)) / 86400000)) }))
      : Array.from({ length: repeatCount }, (_, index) => ({ previous: null, date: addDays(date, index * interval * 7) }));
    next = dates.map(({ previous, date: occurrence }) => {
      const fieldVisit = appointmentFieldVisit(input.fieldVisit, previous, { actor, customer: input.fieldVisit === undefined ? knownCustomer : customer, segments, settings });
      return {
        id: previous?.id ?? makeId(), storeId: actor.storeId, seriesId, date: dateKey(occurrence), start, end,
        customerId, customerName: customer?.name ?? selected.customerName,
        segments: structuredClone(segments), note: text(input.note, 1000), status: "booked",
        revision: (previous?.revision ?? 0) + 1, createdAt: previous?.createdAt ?? now, createdBy: previous?.createdBy ?? actor.id,
        updatedAt: now, updatedBy: actor.id,
        ...(fieldVisit ? { fieldVisit } : {}),
      };
    });
    const targetIds = new Set(targets.map((r) => r.id));
    const conflicts = findAppointmentConflicts(next, records.filter((r) => !targetIds.has(r.id)), settings);
    if (conflicts.length) fail("OVERLAP", "예약을 저장하지 않았습니다. 겹치는 시간·근무 조건을 확인해주세요.", conflicts);
  }
  return { records: next, event: { id: makeId(), storeId: actor.storeId, action: action === "cancel" ? "cancel" : selected ? "update" : "create",
    reason, scope: selected ? input.scope ?? "one" : "new", actorId: actor.id, actorName: actor.displayName ?? actor.name ?? actor.id,
    occurredAt: now, before: structuredClone(targets), after: structuredClone(next) } };
}
