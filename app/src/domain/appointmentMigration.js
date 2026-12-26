import { canonicalizeJson } from "./deviceSync.js";
import { dateKey, defaultAppointmentSettings, normalizeAppointmentSettings } from "./localAppointments.js";
import { validStoredFieldVisit } from './fieldVisit.js';

export const sameAppointmentValue = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export const appointmentOperationIds = op => [...new Set([...(op.original?.records ?? []).map(r => r.id), ...(op.original?.localOnlyIds ?? [])])];
export const appointmentOperationTouchesSettings = op => ["settings", "baseline"].includes(op.kind) || (op.kind === "review" && (op.input.sources ?? []).some(appointmentOperationTouchesSettings));
export function appointmentMigrationStatus(records, settings, transactions, replica) {
  const known = new Set(transactions.flatMap(t => appointmentOperationIds(t.operation)));
  const remote = new Map((replica?.records ?? []).map(r => [r.id, r]));
  const legacyIds = records.filter(r => !known.has(r.id) && !sameAppointmentValue(remote.get(r.id) ?? null, r)).map(r => r.id);
  const pendingBaseline = transactions.some(t => t.operation.kind === "baseline" && t.state === "pending");
  return { required: legacyIds.length > 0 || (!!settings?.configured && !replica?.initialized && !transactions.length),
    legacyIds, pendingBaseline, canStart: !!replica && !replica.initialized && !replica.records.length && !pendingBaseline,
    canReconcile: replica?.initialized === true && legacyIds.length > 0,
    cursor: replica?.cursor ?? 0 };
}

// A first PC adoption preserves the complete local snapshot and history. It is
// a manager's explicit migration, never a reconstruction of old booking actions.
export function validateAppointmentBaseline(snapshot, storeId) {
  if (!snapshot || snapshot.settings?.storeId !== storeId || snapshot.settings.id !== storeId
    || !Number.isSafeInteger(snapshot.settings.revision) || snapshot.settings.revision < 1 || snapshot.settings.configured !== true
    || !Array.isArray(snapshot.records) || snapshot.records.length > 10000 || !Array.isArray(snapshot.events)) throw new Error("INVALID_APPOINTMENT_BASELINE");
  const normalized = normalizeAppointmentSettings({ ...snapshot.settings, revision: 0 }, defaultAppointmentSettings(storeId));
  for (const key of ["week", "closedDates", "therapists", "rooms", "slotMinutes"]) {
    if (!sameAppointmentValue(normalized[key], snapshot.settings[key])) throw new Error("INVALID_APPOINTMENT_BASELINE");
  }
  const ids = new Set();
  for (const row of snapshot.records) {
    if (row.storeId !== storeId || !row.id || ids.has(row.id) || !Number.isSafeInteger(row.revision) || row.revision < 1
      || !["booked", "cancelled"].includes(row.status) || !row.customerId || !Array.isArray(row.segments) || !row.segments.length
      || (Object.hasOwn(row, 'fieldVisit') && !validStoredFieldVisit(row.fieldVisit))
      || !Number.isInteger(row.start) || row.start < 0 || !Number.isInteger(row.end) || row.end > 1440 || row.end <= row.start) throw new Error("INVALID_APPOINTMENT_BASELINE");
    dateKey(row.date); ids.add(row.id);
    if (row.segments[0].start !== row.start || row.segments.at(-1).end !== row.end || row.segments.some((p, i) => !p.programId || !p.therapistId || !p.roomId
      || !Number.isInteger(p.start) || !Number.isInteger(p.end) || p.end <= p.start || (i && p.start !== row.segments[i - 1].end))) throw new Error("INVALID_APPOINTMENT_BASELINE");
  }
  if (snapshot.events.some(event => event.storeId !== storeId || !event.id || !Array.isArray(event.before) || !Array.isArray(event.after))) throw new Error("INVALID_APPOINTMENT_BASELINE");
  return snapshot;
}
