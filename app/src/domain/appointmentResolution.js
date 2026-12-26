import { prepareAppointmentChange } from "./localAppointments.js";
import { appointmentOperationIds } from "./appointmentMigration.js";

// A reviewed edit is a new normal scheduling operation over the exact PC
// snapshot. Original rejected operations are not rewritten or force-applied.
export function prepareAppointmentResolution({ sources, changes, records, settings, customers, programs, actor, now, makeId, eventId, reason, before, importAsNew = false }) {
  const ids = new Set(sources.flatMap(appointmentOperationIds));
  if (!Array.isArray(changes) || !changes.length || changes.length > 100
    || new Set(changes.map(c => c.sourceId)).size !== changes.length || changes.some(c => !ids.has(c.sourceId))) {
    throw new Error("수정할 예약을 선택해주세요.");
  }
  let current = [...records];
  const selected = new Map(records.filter(r => ids.has(r.id)).map(r => [r.id, r]));
  for (const change of changes) {
    const source = before.find(r => r.id === change.sourceId);
    if (!source || source.storeId !== actor.storeId) throw new Error("비교한 기기 원본을 확인해주세요.");
    const pc = importAsNew ? null : current.find(r => r.id === change.sourceId);
    if (!pc && change.status === "cancelled") {
      // There is no PC booking to cancel. Preserve the local cancellation only.
      continue;
    }
    const input = { id: pc?.id, action: change.status === "cancelled" ? "cancel" : "save", scope: "one",
      expectedRevisions: pc ? { [pc.id]: pc.revision } : {}, settingsRevision: settings.revision,
      customerId: source.customerId, date: change.date, start: change.start, segments: change.segments,
      note: change.note, reason, repeatCount: 1, intervalWeeks: 1 };
    const result = prepareAppointmentChange({ input, settings, records: current, customers, programs, actor, now, makeId });
    current = [...current.filter(r => !result.records.some(n => n.id === r.id)), ...result.records];
    result.records.forEach(r => selected.set(r.id, r));
  }
  const after = [...selected.values()];
  return { records: after, localOnlyIds: [...ids].filter(id => !after.some(r => r.id === id)),
    event: { id: eventId, storeId: actor.storeId, action: "review_edit", actorId: actor.id,
      actorName: actor.displayName ?? actor.name ?? actor.id, occurredAt: now, reason, before, after } };
}

// Legacy devices did not author signed operations. A manager can preserve that
// exact local snapshot and explicitly create NEW bookings under the current
// rules, or retain it as history. It is never accepted as a historical PC write.
export function prepareAppointmentLegacyResolution({ input, records, settings, customers, programs, actor, now, makeId, eventId }) {
  const originals = input.originals;
  if (!["director", "hq"].includes(actor?.role) || !Array.isArray(originals) || !originals.length || originals.length > 100
    || input.confirmed !== true || !String(input.reason ?? "").trim() || !["pc", "edit"].includes(input.mode)
    || new Set(originals.map(r => r.id)).size !== originals.length
    || originals.some(r => !r.id || r.storeId !== actor.storeId || !Number.isSafeInteger(r.revision) || r.revision < 1 || !Array.isArray(r.segments))) {
    throw new Error("기존 예약 원본과 반영 방식을 다시 확인해주세요.");
  }
  const ids = new Set(originals.map(r => r.id)), pc = records.filter(r => ids.has(r.id));
  let result = { records: pc, localOnlyIds: [...ids].filter(id => !pc.some(r => r.id === id)), event: {
    id: eventId, storeId: actor.storeId, action: "legacy_pc", actorId: actor.id,
    actorName: actor.displayName ?? actor.name ?? actor.id, occurredAt: now, reason: input.reason, before: originals, after: pc,
  } };
  if (input.mode === "edit") {
    result = prepareAppointmentResolution({ sources: [{ original: { records: originals } }], changes: input.changes,
      records, settings, customers, programs, actor, now, makeId, eventId, reason: input.reason, before: originals, importAsNew: true });
    result.event.action = "legacy_import";
  }
  return result;
}
