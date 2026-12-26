import { AppointmentError, dateKey, minuteLabel } from "./localAppointments.js";

export const APPOINTMENT_VISIT_SCHEMA = "BC-APPOINTMENT-VISIT-1";
const fields = ["id", "storeId", "customerId", "customerName", "seriesId", "date", "start", "end", "segments", "note", "status", "revision", "createdAt", "createdBy", "updatedAt", "updatedBy"];
const segmentFields = ["programId", "programName", "duration", "buffer", "therapistId", "therapistName", "roomId", "roomName", "start", "careEnd", "end"];
const identity = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 128 && !/[\\/\u0000-\u001f\u007f]/.test(value);
const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const fail = (code, message) => { throw new AppointmentError(code, message); };

// A snapshot is a reference to the explicitly selected booking, never an
// instruction to post its programs, sales, benefit use or scheduled visit date.
export function appointmentVisitSnapshot(record) {
  if (!record || fields.some(field => !Object.hasOwn(record, field))) fail("APPOINTMENT_LINK_INVALID", "예약 원문을 다시 확인해주세요.");
  const snapshot = Object.fromEntries(fields.map(field => [field, structuredClone(record[field])]));
  if (![snapshot.id, snapshot.storeId, snapshot.customerId, snapshot.createdBy, snapshot.updatedBy].every(identity)
    || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1 || snapshot.status !== "booked"
    || !timestamp(snapshot.createdAt) || !timestamp(snapshot.updatedAt)
    || !Number.isInteger(snapshot.start) || !Number.isInteger(snapshot.end) || snapshot.start < 0 || snapshot.end > 1440 || snapshot.start >= snapshot.end
    || typeof snapshot.customerName !== "string" || typeof snapshot.note !== "string"
    || snapshot.seriesId !== null && !identity(snapshot.seriesId)
    || !Array.isArray(snapshot.segments) || !snapshot.segments.length || snapshot.segments.length > 12) fail("APPOINTMENT_LINK_INVALID", "예약 원문을 다시 확인해주세요.");
  dateKey(snapshot.date);
  for (const segment of snapshot.segments) {
    if (!exact(segment, segmentFields) || ![segment.programId, segment.therapistId, segment.roomId].every(identity)
      || ![segment.programName, segment.therapistName, segment.roomName].every(value => typeof value === "string")
      || ![segment.duration, segment.buffer, segment.start, segment.careEnd, segment.end].every(Number.isInteger)
      || segment.duration <= 0 || segment.buffer < 0 || segment.start < snapshot.start || segment.end > snapshot.end
      || segment.careEnd !== segment.start + segment.duration || segment.end !== segment.careEnd + segment.buffer) fail("APPOINTMENT_LINK_INVALID", "예약 프로그램 원문을 다시 확인해주세요.");
  }
  return snapshot;
}

export function selectAppointmentForVisit(record, customerId, storeId) {
  if (record?.syncDisposition === "local_original_only" || record?.storeId !== storeId || record?.customerId !== customerId) fail("APPOINTMENT_LINK_SCOPE", "선택 고객과 현재 매장의 예약을 골라주세요.");
  return { schema: APPOINTMENT_VISIT_SCHEMA, snapshot: appointmentVisitSnapshot(record) };
}

export function validateAppointmentVisitSelection(selection, customerId, storeId) {
  if (!exact(selection, ["schema", "snapshot"]) || selection.schema !== APPOINTMENT_VISIT_SCHEMA
    || !exact(selection.snapshot, fields)) fail("APPOINTMENT_LINK_INVALID", "선택한 예약 정보를 다시 확인해주세요.");
  return selectAppointmentForVisit(selection.snapshot, customerId, storeId);
}

export function matchCurrentAppointment(selection, current, customerId, storeId) {
  const selected = validateAppointmentVisitSelection(selection, customerId, storeId);
  let latest;
  try { latest = selectAppointmentForVisit(current, customerId, storeId); } catch { /* Missing, cancelled and moved bookings are stale. */ }
  if (!latest || JSON.stringify(latest) !== JSON.stringify(selected)) fail("APPOINTMENT_LINK_STALE", "선택한 예약이 변경되거나 취소되었습니다. 작성 내용은 유지됩니다. 예약을 다시 선택해주세요.");
  return selected;
}

export function makeAppointmentVisitLink(selection, { customerId, storeId, requestId, linkedAt }) {
  if (!identity(requestId) || !timestamp(linkedAt)) fail("APPOINTMENT_LINK_INVALID", "방문 저장 요청을 확인해주세요.");
  return { ...validateAppointmentVisitSelection(selection, customerId, storeId), requestId, linkedAt };
}

export function validAppointmentVisitLink(link, customerId, storeId) {
  if (!exact(link, ["schema", "snapshot", "requestId", "linkedAt"])) return false;
  try { makeAppointmentVisitLink({ schema: link.schema, snapshot: link.snapshot }, { customerId, storeId, requestId: link.requestId, linkedAt: link.linkedAt }); return true; }
  catch { return false; }
}

export function sameAppointmentVisitLink(left, right, customerId, storeId) {
  if (left == null || right == null) return left === right;
  const normalized = link => makeAppointmentVisitLink({ schema: link.schema, snapshot: link.snapshot }, { customerId, storeId, requestId: link.requestId, linkedAt: link.linkedAt });
  try { return JSON.stringify(normalized(left)) === JSON.stringify(normalized(right)); } catch { return false; }
}

export function appointmentVisitLabel(snapshot) {
  return `${snapshot.date} ${minuteLabel(snapshot.start)}–${minuteLabel(snapshot.end)} · ${snapshot.segments.map(segment => segment.programName).join(" + ")}`;
}
