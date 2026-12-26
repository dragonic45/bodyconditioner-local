import { isStoreManagerActor } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { assertProgramMutationActor } from "../domain/programPermissions.js";
import { projectStoreCatalog, validateCatalogShare, catalogId, catalogHash } from "../domain/storeCatalogShare.js";
import { planCatalogRestore } from "../domain/storeCatalogRestore.js";
import { appointmentOperationTouchesSettings } from "../domain/appointmentMigration.js";
import { appendAppointmentTransaction } from "./appointmentExchangeDb.js";
import { enqueue, requestToPromise, transactionDone } from "./clinicDb.js";
import { businessBinding, businessCacheId, businessOwnership, businessOwnStore, requireBusinessRow, validateBusinessOrigin } from "../domain/headquartersBusinessScope.js";

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const sourceNames = [S.programs, S.programBundles, S.localAppointmentSettings, S.localAppointments, S.syncConflicts, S.syncOutbox, S.appointmentTransactions];
function director(context) {
  const actor = assertBusinessActor(context);
  if (!isStoreManagerActor(actor)) fail("HQ_STORE_CONFIRMATION_REQUIRED", "설정 복원은 매장 PC의 실장·원장이 확인해주세요.");
  assertProgramMutationActor(context.actor);
  if (!catalogId(context.deviceId)) fail("HQ_RESTORE_DEVICE", "현재 PC의 등록 상태를 확인해주세요.");
  return actor;
}
async function run(db, context, mode, names, work) {
  const actor = director(context), tx = db.transaction([...new Set([S.businessOperations, ...names])], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx, actor); context.assertCurrent?.(); await done; return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
async function receiver(context, exchange) {
  const actor = director(context), status = await exchange({ action: "status", storeId: actor.storeId }); context.assertCurrent?.();
  if (!status.configured || !status.catalogSharing || !/^[0-9a-f]{64}$/.test(status.destinationId ?? "")) fail("HQ_CATALOG_CONNECTION_REQUIRED", "승인된 본사 연결을 먼저 확인해주세요.");
  return status.destinationId;
}
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value));
export async function listStoreCatalogCopies(context, exchange, beforeRevision = null) {
  const actor = director(context); await receiver(context, exchange);
  const response = await exchange({ action: "catalog.list", storeId: actor.storeId, beforeRevision }); context.assertCurrent?.();
  const result = context.centralBusiness ? (({ scope: _scope, ...payload }) => payload)(response) : response;
  if (!result || Object.keys(result).sort().join() !== "copies,nextBeforeRevision" || !Array.isArray(result.copies) || result.copies.length > 25) fail("HQ_CATALOG_RESPONSE_INVALID", "보관 사본 목록을 확인할 수 없습니다.");
  let previous = beforeRevision ?? Infinity;
  const ids = new Set();
  for (const row of result.copies) {
    if (Object.keys(row ?? {}).sort().join() !== "booking,bundles,confirmedAt,hash,id,programs,receivedAt,revision" || !catalogId(row.id) || ids.has(row.id)
      || !/^[0-9a-f]{64}$/.test(row.hash ?? "") || !Number.isSafeInteger(row.revision) || row.revision < 1 || row.revision >= previous
      || !validTime(row.confirmedAt) || !validTime(row.receivedAt) || ![row.programs, row.bundles].every(n => Number.isInteger(n) && n >= 0 && n <= 2000)
      || typeof row.booking !== "boolean") fail("HQ_CATALOG_RESPONSE_INVALID", "보관 사본 목록이 일치하지 않습니다.");
    ids.add(row.id); previous = row.revision;
  }
  if (result.nextBeforeRevision !== null && (!result.copies.length || result.nextBeforeRevision !== previous)) fail("HQ_CATALOG_RESPONSE_INVALID", "다음 사본 목록의 기준이 다릅니다.");
  return result;
}
export async function requestStoreCatalogCopy(db, input, context, exchange) {
  const actor = director(context), destinationId = await receiver(context, exchange);
  const result = await exchange({ action: "catalog.get", storeId: actor.storeId, id: input.id, hash: input.hash }); context.assertCurrent?.();
  const copy = result?.copy;
  validateCatalogShare(copy?.share);
  if (context.centralBusiness) validateBusinessOrigin(copy?.origin, context, businessOwnStore(context), copy.share.storeId, copy.hash);
  if (copy.share.storeId !== actor.storeId || copy.share.id !== input.id || copy.hash !== input.hash || copy.hash !== await catalogHash(copy.share) || !validTime(copy.receivedAt)) fail("HQ_CATALOG_RESPONSE_INVALID", "요청한 매장 설정 사본과 받은 원문이 다릅니다.");
  if (destinationId !== await receiver(context, exchange)) fail("HQ_DESTINATION_CHANGED", "사본을 요청하는 동안 본사 연결이 바뀌었습니다.");
  return run(db, context, "readwrite", sourceNames, async tx => {
    const row = { id: businessBinding(context) ? businessCacheId("catalog-return", context, input.id, input.hash)
      : `catalog-return:${JSON.stringify([actor.storeId, destinationId, input.id, input.hash])}`, kind: "catalog-return", storeId: actor.storeId,
      ...businessOwnership(context), destinationId, share: copy.share, hash: copy.hash, receivedAt: copy.receivedAt };
    // Separate from the latest-catalog cache. Viewing an old copy is not a head rollback.
    tx.objectStore(S.businessOperations).put(row);
    const state = await readState(tx, actor.storeId);
    return { id: row.id, share: row.share, hash: row.hash, current: projectStoreCatalog({ storeId: actor.storeId, ...state }) };
  });
}
async function readState(tx, storeId) {
  const [programs, bundles, booking, appointments, conflicts, outbox, transactions] = await Promise.all([
    ...[S.programs, S.programBundles].map(s => requestToPromise(tx.objectStore(s).getAll())),
    requestToPromise(tx.objectStore(S.localAppointmentSettings).get(storeId)),
    ...[S.localAppointments, S.syncConflicts, S.syncOutbox, S.appointmentTransactions].map(s => requestToPromise(tx.objectStore(s).getAll())),
  ]);
  return { programs, bundles, booking: booking ?? null, appointments: appointments.filter(r => r.storeId === storeId),
    conflicts: conflicts.filter(r => r.storeName === S.programs), outbox: outbox.filter(r => r.storeName === S.programs),
    transactions: transactions.filter(r => r.storeId === storeId && appointmentOperationTouchesSettings(r.operation)) };
}
function guardPlan(plan, state) {
  const ids = new Set(plan.programWrites.map(row => row.after.id));
  if (state.programs.some(p => ids.has(p.id) && p.authorityRecoveryPending)
    || state.conflicts.some(r => r.storeName === S.programs && ids.has(r.recordId) && r.status === "open")
    || state.outbox.some(r => r.storeName === S.programs && ids.has(r.recordId) && ["conflict", "blocked_safety", "rejected"].includes(r.status))) fail("HQ_RESTORE_SYNC_REVIEW", "선택한 프로그램의 기기 간 차이를 먼저 검토해주세요. 설정 복원으로 충돌을 덮어쓰지 않습니다.");
  if (plan.bookingWrite && state.transactions.some(r => r.state === "review" && appointmentOperationTouchesSettings(r.operation))) fail("HQ_RESTORE_SYNC_REVIEW", "예약 운영 설정의 기기 간 차이를 먼저 검토해주세요.");
}
// Compare only selected settings and their dependencies. Background ACKs or an
// unrelated program edit must not invalidate a reviewed restore. Conflicts are
// rechecked separately at commit. No customer body is copied into this audit.
function basis(state, selection, snapshot) {
  const programIds = new Set([...selection.programIds, ...snapshot.bundles.filter(b => selection.bundleIds.includes(b.id)).flatMap(b => b.slots.flatMap(s => s.programIds))]);
  const booking = selection.schedule || selection.appearance || selection.therapistIds.length || selection.roomIds.length;
  return canonicalizeJson({ programs: state.programs.filter(p => programIds.has(p.id)), bundles: state.bundles.filter(b => selection.bundleIds.includes(b.id)),
    booking: booking ? state.booking : null,
    appointments: booking ? state.appointments.map(r => ({ id: r.id, revision: r.revision ?? 0, updatedAt: r.updatedAt ?? null })) : [] });
}
export function previewStoreCatalogRestore(db, input, context) {
  return run(db, context, "readwrite", sourceNames, async (tx, actor) => {
    const store = tx.objectStore(S.businessOperations), copy = await requestToPromise(store.get(input.copyId));
    if (!copy || copy.kind !== "catalog-return" || copy.storeId !== actor.storeId) fail("HQ_CATALOG_COPY_NOT_FOUND", "현재 매장에서 요청한 설정 사본을 다시 선택해주세요.");
    requireBusinessRow(copy, context);
    const state = await readState(tx, actor.storeId), now = new Date().toISOString();
    const options = { now, deviceId: context.deviceId, actorId: actor.id, newProgramSynthetic: context.newProgramSynthetic === true };
    const plan = planCatalogRestore(copy.share.snapshot, state, input.selection, options); guardPlan(plan, state);
    if (!plan.changes.length) fail("HQ_RESTORE_NO_CHANGE", "선택한 항목은 현재 설정과 같습니다. 다른 항목을 선택해주세요.");
    const id = `catalog-restore:${createUuidV4()}`;
    store.add({ id, kind: "catalog-restore", storeId: actor.storeId, actorId: actor.id, deviceId: context.deviceId,
      state: "prepared", copyId: copy.id, sourceHash: copy.hash, sourceShareId: copy.share.id, selection: plan.selection,
      basis: basis(state, plan.selection, copy.share.snapshot), newProgramSynthetic: options.newProgramSynthetic, preparedAt: now });
    return { id, changes: plan.changes, affectedAppointments: plan.affectedAppointments, sourceRevision: copy.share.revision };
  });
}
export function applyStoreCatalogRestore(db, input, context) {
  if (input.confirmed !== true) fail("HQ_RESTORE_CONFIRM_REQUIRED", "현재 값과 바뀔 내용을 확인한 뒤 적용해주세요.");
  return run(db, context, "readwrite", [...sourceNames, S.bundleEvents, S.localAppointmentEvents], async (tx, actor) => {
    const store = tx.objectStore(S.businessOperations), intent = await requestToPromise(store.get(input.id));
    if (!intent || intent.kind !== "catalog-restore" || intent.storeId !== actor.storeId || intent.actorId !== actor.id || intent.deviceId !== context.deviceId) fail("HQ_RESTORE_CONFIRMATION_CHANGED", "미리보기를 확인한 매장 관리자와 PC로 적용해주세요.");
    if (intent.state === "applied") return intent.receipt;
    const copy = await requestToPromise(store.get(intent.copyId));
    if (!copy || copy.hash !== intent.sourceHash) fail("HQ_CATALOG_COPY_NOT_FOUND", "확인한 설정 사본이 없습니다.");
    requireBusinessRow(copy, context);
    const state = await readState(tx, actor.storeId);
    if (intent.basis !== basis(state, intent.selection, copy.share.snapshot)) fail("HQ_RESTORE_STALE", "미리보기 이후 선택한 설정이나 관련 예약이 바뀌었습니다. 변경 비교를 다시 열어주세요.");
    const now = new Date().toISOString(), plan = planCatalogRestore(copy.share.snapshot, state, intent.selection,
      { now, deviceId: context.deviceId, actorId: actor.id, newProgramSynthetic: intent.newProgramSynthetic });
    guardPlan(plan, state);
    for (const { before, after } of plan.programWrites) {
      tx.objectStore(S.programs).put(after);
      await enqueue(tx, { storeName: S.programs, record: after, operation: before ? "update" : "create", now, deviceId: context.deviceId, actor: context.actor });
    }
    for (const { before, after } of plan.bundleWrites) {
      tx.objectStore(S.programBundles).put(after);
      tx.objectStore(S.bundleEvents).add({ id: createUuidV4(), storeId: actor.storeId, bundleId: after.id, action: before ? "edit" : "create", actorId: actor.id, occurredAt: now, before, after });
    }
    if (plan.bookingWrite) {
      const { before, after, input: draft } = plan.bookingWrite;
      const event = { id: createUuidV4(), storeId: actor.storeId, action: "settings", actorId: actor.id, actorName: actor.displayName ?? "", occurredAt: now, before: [before], after: [after] };
      tx.objectStore(S.localAppointmentSettings).put(after); tx.objectStore(S.localAppointmentEvents).add(event);
      appendAppointmentTransaction(tx, { kind: "settings", input: draft, result: { records: [], settings: after, event }, context: { actor: context.actor, deviceId: context.deviceId } });
    }
    context.assertCurrent?.();
    const receipt = { id: intent.id, appliedAt: now, programCount: plan.programWrites.length, bundleCount: plan.bundleWrites.length, bookingChanged: !!plan.bookingWrite };
    // Retain exact local before/after and superseded staging originals. Existing
    // immutable operations/conflicts/purchases are never removed or rewritten.
    store.put({ ...intent, state: "applied", receipt, audit: { programs: plan.programWrites, bundles: plan.bundleWrites, booking: plan.bookingWrite,
      priorProgramOutbox: state.outbox.filter(r => r.storeName === S.programs && plan.programWrites.some(p => p.after.id === r.recordId)) } });
    return receipt;
  });
}
