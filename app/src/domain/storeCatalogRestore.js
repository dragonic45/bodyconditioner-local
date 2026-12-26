import { saveProgramDraft } from "./clinic.js";
import { canonicalizeJson } from "./deviceSync.js";
import { validateStoreCatalog, projectStoreCatalog, catalogId } from "./storeCatalogShare.js";
import { normalizeBundle } from "./programBundles.js";
import { defaultAppointmentSettings, normalizeAppointmentSettings, appointmentScheduleIssues } from "./localAppointments.js";
import { DEFAULT_ACCENT } from "./storePresentation.js";

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export const emptyCatalogSelection = () => ({ programIds: [], bundleIds: [], therapistIds: [], roomIds: [], schedule: false, appearance: false });
export function validateCatalogSelection(input, snapshot) {
  if (!input || Object.keys(input).sort().join() !== Object.keys(emptyCatalogSelection()).sort().join()
    || typeof input.schedule !== "boolean" || typeof input.appearance !== "boolean") fail("HQ_RESTORE_SELECTION", "복원할 항목을 다시 선택해주세요.");
  for (const [key, values] of [["programIds", snapshot.programs], ["bundleIds", snapshot.bundles], ["therapistIds", snapshot.booking?.therapists ?? []], ["roomIds", snapshot.booking?.rooms ?? []]]) {
    const ids = input[key];
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => !catalogId(id) || !values.some(row => row.id === id))) fail("HQ_RESTORE_SELECTION", "사본에 없는 복원 항목입니다.");
  }
  if (!snapshot.booking && (input.schedule || input.appearance)) fail("HQ_RESTORE_SELECTION", "이 사본에는 예약 운영 설정이 없습니다.");
  return structuredClone(input);
}
const basic = row => row ? Object.fromEntries(["id", "name", "category", "price", "duration", "active"].map(k => [k, k === "active" ? row[k] !== false : row[k]])) : null;
const bundleBasic = row => row ? Object.fromEntries(["id", "name", "price", "kind", "active", "slots"].map(k => [k, row[k]])) : null;
const bookingBasic = row => row ? projectStoreCatalog({ storeId: row.storeId, booking: row }).booking : null;
const withoutRevision = row => { const { revision, configured, ...rest } = row; return rest; };

// Build the same normal local mutations used by ordinary editors. Old revision
// numbers are evidence, never target revisions. No customer/purchase input here.
export function planCatalogRestore(snapshot, state, input, { now, deviceId, actorId, newProgramSynthetic = false }) {
  validateStoreCatalog(snapshot);
  const selection = validateCatalogSelection(input, snapshot), { storeId } = snapshot;
  let programs = structuredClone(state.programs);
  const changes = [], programWrites = [], bundleWrites = [];
  for (const id of selection.programIds) {
    const source = snapshot.programs.find(p => p.id === id), before = programs.find(p => p.id === id);
    if (before && before.storeId !== storeId) fail("HQ_RESTORE_ID_COLLISION", "같은 내부번호가 다른 매장에 있어 적용하지 않았습니다.");
    if (before && !before.deletedAt && same(basic(before), basic(source))) continue;
    const draft = { ...before, ...basic(source), storeId, tags: before?.tags ?? [],
      ...(!before && newProgramSynthetic ? { synthetic: true } : {}) };
    const result = saveProgramDraft(programs, draft, { now, deviceId });
    programs = result.nextPrograms; programWrites.push({ before: before ?? null, after: result.program });
    changes.push({ kind: "program", id, name: source.name, restoredDeleted: !!before?.deletedAt, before: basic(before), after: basic(result.program) });
  }
  for (const id of selection.bundleIds) {
    const source = snapshot.bundles.find(p => p.id === id), before = state.bundles.find(p => p.id === id);
    if (before && before.storeId !== storeId) fail("HQ_RESTORE_ID_COLLISION", "같은 내부번호가 다른 매장에 있어 적용하지 않았습니다.");
    if (before?.deletedAt) fail("HQ_RESTORE_BUNDLE_ARCHIVED", "삭제된 결합상품은 고객 프로그램 화면에서 먼저 확인해주세요.");
    for (const slot of source.slots) for (const programId of slot.programIds) {
      if (!programs.some(p => p.id === programId && p.storeId === storeId && !p.deletedAt)) fail("HQ_RESTORE_DEPENDENCY", `‘${source.name}’의 구성 프로그램이 없습니다. 필요한 프로그램도 함께 선택해주세요.`);
    }
    if (same(bundleBasic(before), bundleBasic(source))) continue;
    const normalized = normalizeBundle({ ...source, revision: before?.revision ?? 0 }, before, programs, storeId);
    const after = { ...before, ...normalized, createdAt: before?.createdAt ?? now, updatedAt: now, updatedBy: actorId };
    bundleWrites.push({ before: before ?? null, after });
    changes.push({ kind: "bundle", id, name: source.name, before: bundleBasic(before), after: bundleBasic(after) });
  }
  let bookingWrite = null, affectedAppointments = 0;
  if (selection.schedule || selection.appearance || selection.therapistIds.length || selection.roomIds.length) {
    const before = state.booking ?? defaultAppointmentSettings(storeId), source = snapshot.booking;
    const draft = structuredClone(before);
    if (selection.schedule) for (const key of ["slotMinutes", "week", "closedDates"]) draft[key] = structuredClone(source[key]);
    if (selection.appearance) draft.appearance = { accent: source.accent ?? DEFAULT_ACCENT };
    for (const [key, ids] of [["therapists", selection.therapistIds], ["rooms", selection.roomIds]]) {
      for (const id of ids) {
        const old = draft[key].find(r => r.id === id), saved = source[key].find(r => r.id === id);
        // Account links are not configuration recovery: preserve local linkage,
        // and leave a recovered new therapist unlinked for explicit assignment.
        const row = { ...saved, ...(key === "therapists" ? { staffId: old?.staffId ?? "" } : {}) };
        if (row.color === null) { delete row.color; if (old?.color) row.color = old.color; }
        draft[key] = old ? draft[key].map(r => r.id === id ? row : r) : [...draft[key], row];
      }
    }
    const after = { ...normalizeAppointmentSettings(draft, before), updatedAt: now, updatedBy: actorId };
    if (!state.booking || !same(withoutRevision(bookingBasic(before)), withoutRevision(bookingBasic(after)))) {
      bookingWrite = { before, after, input: draft };
      changes.push({ kind: "booking", id: storeId, name: "선택한 예약 운영 설정", newSettings: !state.booking, before: bookingBasic(before), after: bookingBasic(after) });
      affectedAppointments = state.appointments.filter(row => row.storeId === storeId && row.status !== "cancelled"
        && appointmentScheduleIssues(row, after).some(issue => !appointmentScheduleIssues(row, before).includes(issue))).length;
    }
  }
  return { selection, changes, programWrites, bundleWrites, bookingWrite, affectedAppointments };
}
