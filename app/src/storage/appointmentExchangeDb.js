import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertAppointmentActor } from "../domain/localAppointments.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { prepareAppointmentLegacyResolution, prepareAppointmentResolution } from "../domain/appointmentResolution.js";
import { appointmentMigrationStatus, appointmentOperationIds, appointmentOperationTouchesSettings, sameAppointmentValue, validateAppointmentBaseline } from "../domain/appointmentMigration.js";
import { collectAppointmentPage, removeAppointmentPages } from "./appointmentPageDb.js";
import { APPOINTMENT_REQUEST_MAX_BYTES } from "../domain/appointmentSyncProtocol.js";

export function appendAppointmentTransaction(tx, { input, result, generatedIds = [], context, kind = "appointment" }) {
  const actor = context.actor;
  const operation = { schema: "BC-APPOINTMENT-1", id: result.event.id, kind, storeId: actor.storeId, deviceId: context.deviceId,
    author: { id: actor.id, role: actor.role, displayName: actor.displayName ?? actor.name ?? actor.id, authorizationId: actor.authGrantId ?? actor.localAuthorizationId ?? null },
    authoredAt: result.event.occurredAt, input: structuredClone(input), generatedIds, original: structuredClone(result) };
  if (!operation.deviceId) throw new Error("예약을 보관할 기기 정보를 확인해주세요.");
  tx.objectStore(S.appointmentTransactions).add({ id: operation.id, storeId: actor.storeId, state: "pending", operation });
}

export async function readAppointmentExchange(db, context) {
  assertAppointmentActor(context.actor, context); context.assertCurrent?.();
  const tx = db.transaction([S.appointmentTransactions, S.appointmentReplicaState], "readonly"), done = transactionDone(tx);
  const [transactions, replica] = await Promise.all([requestToPromise(tx.objectStore(S.appointmentTransactions).index("storeId").getAll(context.actor.storeId)), requestToPromise(tx.objectStore(S.appointmentReplicaState).get(context.actor.storeId))]);
  await done; context.assertCurrent?.(); return { transactions, replica };
}

// Transport verifies the signed response before this function. A PC receipt
// does not discard newer local bookings: their original operations stay queued.
export async function commitAppointmentExchange(db, response, context) {
  assertAppointmentActor(context.actor, context); context.assertCurrent?.();
  if (response?.widget) throw new Error("위젯 요약은 예약 원본으로 저장할 수 없습니다.");
  if (response?.page) {
    const full = await collectAppointmentPage(db, response, context);
    if (!full) return { partial: true, next: response.page.next };
    await commitAppointmentExchange(db, full, context);
    await removeAppointmentPages(db, response, context); return { partial: false };
  }
  if (response?.storeId !== context.actor.storeId || !Number.isSafeInteger(response.cursor) || !Array.isArray(response.records) || !Array.isArray(response.decisions)) throw new Error("예약 응답을 확인하지 못했습니다. 기존 예약은 보관됩니다.");
  const tx = db.transaction([S.localAppointments, S.localAppointmentSettings, S.appointmentTransactions, S.appointmentReplicaState], "readwrite"), done = transactionDone(tx); done.catch(() => {});
  try {
    const [rows, previous, localRecords] = await Promise.all([requestToPromise(tx.objectStore(S.appointmentTransactions).index("storeId").getAll(context.actor.storeId)), requestToPromise(tx.objectStore(S.appointmentReplicaState).get(context.actor.storeId)), requestToPromise(tx.objectStore(S.localAppointments).index("storeId").getAll(context.actor.storeId))]);
    // A durable background result may arrive after a newer foreground pull.
    // Reconcile exact operation receipts, but never roll back the PC snapshot.
    const olderSnapshot = response.cursor < (previous?.cursor ?? 0);
    for (const decision of response.decisions) {
      const local = rows.find(r => r.id === decision.id);
      if (!local || !["acknowledged", "review", "resolved"].includes(decision.state) || canonicalizeJson(decision.original) !== canonicalizeJson(local.operation)) throw new Error("예약 수신 확인이 원본과 다릅니다.");
      if (!Number.isSafeInteger(decision.cursor) || decision.cursor > response.cursor) throw new Error("예약 수신 순서를 확인하지 못했습니다.");
      if (decision.cursor >= (local.decision?.cursor ?? -1)) {
        local.state = decision.state; local.decision = decision; tx.objectStore(S.appointmentTransactions).put(local);
      }
    }
    if (olderSnapshot) response = { ...response, cursor: previous.cursor, records: previous.records, settings: previous.settings, initialized: previous.initialized };
    const legacy = appointmentMigrationStatus(localRecords, null, rows, previous);
    const protectedIds = new Set([...legacy.legacyIds, ...rows.filter(r => !["acknowledged", "resolved"].includes(r.state)).flatMap(r => appointmentOperationIds(r.operation))]);
    for (const record of response.records) {
      if (record.storeId !== context.actor.storeId || !record.id || !Number.isSafeInteger(record.revision)) throw new Error("다른 매장의 예약 응답입니다.");
      if (!protectedIds.has(record.id)) tx.objectStore(S.localAppointments).put(record);
    }
    const localSettings = await requestToPromise(tx.objectStore(S.localAppointmentSettings).get(context.actor.storeId));
    const keepLegacySettings = localSettings?.configured && !previous?.initialized && !rows.some(r => r.operation.kind === "settings" || r.operation.kind === "baseline");
    if (response.settings && !keepLegacySettings && !rows.some(r => !["acknowledged", "resolved"].includes(r.state) && appointmentOperationTouchesSettings(r.operation))) {
      if (response.settings.storeId !== context.actor.storeId) throw new Error("예약 설정의 매장이 다릅니다.");
      tx.objectStore(S.localAppointmentSettings).put(response.settings);
    }
    for (const row of rows.filter(r => ["review", "legacy"].includes(r.operation.kind) && response.decisions.some(d => d.id === r.id && d.state === "acknowledged"))) {
      for (const id of row.operation.original.localOnlyIds ?? []) {
        const original = localRecords.find(r => r.id === id);
        if (original && !protectedIds.has(id) && !response.records.some(r => r.id === id)) tx.objectStore(S.localAppointments).put({ ...original, syncDisposition: "local_original_only", reviewedBy: row.id });
      }
    }
    context.assertCurrent?.();
    tx.objectStore(S.appointmentReplicaState).put({ id: context.actor.storeId, storeId: context.actor.storeId, cursor: response.cursor, initialized: response.initialized === true, records: response.records, settings: response.settings, confirmedAt: new Date().toISOString() });
    await done;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

export async function stageAppointmentLegacy(db, input, context) {
  assertAppointmentActor(context.actor, { ...context, manager: true }); context.assertCurrent?.();
  const tx = db.transaction([S.localAppointments, S.localAppointmentSettings, S.localAppointmentEvents,
    S.appointmentTransactions, S.appointmentReplicaState, S.customers, S.programs], "readwrite");
  const done = transactionDone(tx); done.catch(() => {});
  try {
    const [local, settings, rows, replica, events, customers, programs] = await Promise.all([
      requestToPromise(tx.objectStore(S.localAppointments).index("storeId").getAll(context.actor.storeId)),
      requestToPromise(tx.objectStore(S.localAppointmentSettings).get(context.actor.storeId)),
      requestToPromise(tx.objectStore(S.appointmentTransactions).index("storeId").getAll(context.actor.storeId)),
      requestToPromise(tx.objectStore(S.appointmentReplicaState).get(context.actor.storeId)),
      requestToPromise(tx.objectStore(S.localAppointmentEvents).index("storeId").getAll(context.actor.storeId)),
      requestToPromise(tx.objectStore(S.customers).getAll()), requestToPromise(tx.objectStore(S.programs).getAll()),
    ]);
    const migration = appointmentMigrationStatus(local, settings, rows, replica);
    if (!migration.canReconcile || input.cursor !== replica.cursor || !Array.isArray(input.localRecords) || !input.localRecords.length
      || input.localRecords.some(r => !migration.legacyIds.includes(r.id) || !sameAppointmentValue(local.find(v => v.id === r.id), r))) {
      throw new Error("기존 예약이나 PC 연결 기준이 바뀌었습니다. 비교를 다시 열어주세요.");
    }
    const sourceIds = new Set(input.localRecords.map(r => r.id)), pcRecords = replica.records.filter(r => sourceIds.has(r.id));
    if (!sameAppointmentValue(pcRecords, input.pcRecords)) throw new Error("PC 예약이 바뀌었습니다. 비교를 다시 열어주세요.");
    const reason = String(input.reason ?? "").trim().slice(0, 500), originalInput = {
      cursor: replica.cursor, originals: input.localRecords, records: pcRecords, settings: replica.settings,
      sourceEvents: events.filter(e => [...(e.before ?? []), ...(e.after ?? [])].some(r => sourceIds.has(r.id))),
      mode: input.mode, changes: input.changes ?? [], reason, confirmed: input.confirmed === true,
    };
    const id = createUuidV4(), now = new Date().toISOString(), generatedIds = [];
    const result = prepareAppointmentLegacyResolution({ input: originalInput, records: replica.records, settings: replica.settings,
      customers: customers.filter(c => c.storeId === context.actor.storeId), programs: programs.filter(p => p.storeId === context.actor.storeId),
      actor: context.actor, now, eventId: id, makeId: () => { const next = createUuidV4(); generatedIds.push(next); return next; } });
    context.assertCurrent?.(); appendAppointmentTransaction(tx, { kind: "legacy", input: originalInput, result, generatedIds, context });
    tx.objectStore(S.localAppointmentEvents).add(result.event);
    await done; return result;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

export async function exchangeAppointments(db, context, transport) {
  if (transport.queue) await transport.queue.collect(response => commitAppointmentExchange(db, response, context));
  const { transactions, replica } = await readAppointmentExchange(db, context);
  const baseline = transactions.find(r => r.state === "pending" && r.operation.kind === "baseline");
  const candidates = baseline ? [baseline.operation] : transactions.filter(r => r.state === "pending").sort((a, b) => a.operation.authoredAt.localeCompare(b.operation.authoredAt)).slice(0, 100).map(r => r.operation);
  const operations = [];
  for (const operation of candidates) {
    if (new TextEncoder().encode(canonicalizeJson([...operations, operation])).length > APPOINTMENT_REQUEST_MAX_BYTES - 8192) {
      if (!operations.length) throw Object.assign(new Error("한 예약 작업의 크기가 전송 범위를 넘었습니다. 원본은 보관됩니다."), { code: "APPOINTMENT_OPERATION_TOO_LARGE" });
      break;
    }
    operations.push(operation);
  }
  const request = { storeId: context.actor.storeId, cursor: replica?.cursor ?? 0, operations };
  if (transport.queue && operations.length) await transport.queue.enqueue(request);
  // Keep the durable booking first, then publish its customer/program stream.
  // Native queue acceptance is not proof that those prerequisites reached PC.
  if (operations.length) { await transport.prepareDependencies?.(); context.assertCurrent?.(); }
  // Immediate pull remains independent; enqueue is not a receipt. The native
  // executor can finish the queued original after the WebView is suspended.
  let response = await transport(transport.queue ? { ...request, operations: [] } : request);
  for (let page = 0; ; page++) {
    context.assertCurrent?.(); await commitAppointmentExchange(db, response, context);
    if (!response.page?.next) break;
    if (page >= 255) throw new Error("예약 목록을 나누어 받는 중입니다. 다시 확인하면 이어서 받습니다.");
    response = await transport({ storeId: request.storeId, cursor: response.cursor, operations: [], page: response.page.next });
  }
  if (transport.queue) await transport.queue.collect(next => commitAppointmentExchange(db, next, context));
  return response;
}

export async function stageAppointmentBaseline(db, input, context) {
  assertAppointmentActor(context.actor, { ...context, manager: true }); context.assertCurrent?.();
  if (!["desktop_client", "windows_tablet"].includes(context.deviceKind) || input.confirmed !== true || !String(input.reason ?? "").trim()) throw new Error("PC에서 기존 예약을 확인한 뒤 연결 기준을 등록해주세요.");
  const tx = db.transaction([S.localAppointments, S.localAppointmentSettings, S.localAppointmentEvents, S.appointmentTransactions, S.appointmentReplicaState], "readwrite"), done = transactionDone(tx); done.catch(() => {});
  try {
    const [records, settings, events, rows, replica] = await Promise.all([
      requestToPromise(tx.objectStore(S.localAppointments).index("storeId").getAll(context.actor.storeId)), requestToPromise(tx.objectStore(S.localAppointmentSettings).get(context.actor.storeId)),
      requestToPromise(tx.objectStore(S.localAppointmentEvents).index("storeId").getAll(context.actor.storeId)), requestToPromise(tx.objectStore(S.appointmentTransactions).index("storeId").getAll(context.actor.storeId)), requestToPromise(tx.objectStore(S.appointmentReplicaState).get(context.actor.storeId))]);
    const status = appointmentMigrationStatus(records, settings, rows, replica);
    if (!status.canStart || input.cursor !== replica.cursor || !sameAppointmentValue(input.records, records) || !sameAppointmentValue(input.settings, settings)) throw new Error("예약 목록이 바뀌었습니다. 새로고침 후 다시 확인해주세요.");
    const snapshot = validateAppointmentBaseline({ settings, records, events }, context.actor.storeId);
    const id = createUuidV4(), now = new Date().toISOString();
    const result = { settings, records, event: { id, storeId: context.actor.storeId, action: "baseline", actorId: context.actor.id,
      actorName: context.actor.displayName ?? context.actor.name ?? context.actor.id, occurredAt: now, before: [], after: records, reason: String(input.reason).trim().slice(0, 500) } };
    const covered = rows.filter(r => ["pending", "review"].includes(r.state) && r.operation.kind !== "baseline").map(r => r.operation);
    context.assertCurrent?.();
    appendAppointmentTransaction(tx, { kind: "baseline", input: { snapshot, cursor: replica.cursor, covered, reason: result.event.reason, confirmed: true }, result, context });
    tx.objectStore(S.localAppointmentEvents).add(result.event);
    await done; return result;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

export async function stageAppointmentReview(db, input, context) {
  assertAppointmentActor(context.actor, context); context.assertCurrent?.();
  if (input.confirmed !== true || !String(input.reason ?? "").trim() || !Array.isArray(input.reviewIds) || !input.reviewIds.length) throw new Error("비교한 예약과 확인 사유를 선택해주세요.");
  const tx = db.transaction([S.localAppointments, S.localAppointmentEvents, S.appointmentTransactions, S.appointmentReplicaState, S.customers, S.programs], "readwrite"), done = transactionDone(tx); done.catch(() => {});
  try {
    const [rows, replica, local] = await Promise.all([requestToPromise(tx.objectStore(S.appointmentTransactions).index("storeId").getAll(context.actor.storeId)), requestToPromise(tx.objectStore(S.appointmentReplicaState).get(context.actor.storeId)), requestToPromise(tx.objectStore(S.localAppointments).index("storeId").getAll(context.actor.storeId))]);
    const selected = rows.filter(r => input.reviewIds.includes(r.id));
    if (!replica?.initialized || replica.cursor !== input.cursor || selected.length !== new Set(input.reviewIds).size || selected.some(r => r.state !== "review")) throw new Error("예약 비교가 바뀌었습니다. 최신 PC 예약을 확인해주세요.");
    if (selected.some(r => appointmentOperationTouchesSettings(r.operation))) assertAppointmentActor(context.actor, { ...context, manager: true });
    const ids = new Set(selected.flatMap(r => appointmentOperationIds(r.operation)));
    if (rows.some(r => !input.reviewIds.includes(r.id) && ["pending", "review"].includes(r.state) && appointmentOperationIds(r.operation).some(id => ids.has(id)))) throw new Error("같은 예약의 다른 변경도 먼저 전달·확인해주세요. 새로운 변경은 보관되어 있습니다.");
    const records = replica.records.filter(r => ids.has(r.id)), before = local.filter(r => ids.has(r.id));
    if (!sameAppointmentValue(input.localRecords, before) || !sameAppointmentValue(input.pcRecords, records)) throw new Error("표시한 예약이 바뀌었습니다. 비교를 다시 열어주세요.");
    const id = createUuidV4(), now = new Date().toISOString(), reason = String(input.reason).trim().slice(0, 500);
    let result = { records, localOnlyIds: [...ids].filter(id => !records.some(r => r.id === id)), event: { id, storeId: context.actor.storeId, action: "review_pc", actorId: context.actor.id,
      actorName: context.actor.displayName ?? context.actor.name ?? context.actor.id, occurredAt: now, reason, before, after: records } };
    const sources = selected.map(r => r.operation), generatedIds = [];
    if (input.mode === "edit") {
      const [customers, programs] = await Promise.all([requestToPromise(tx.objectStore(S.customers).getAll()), requestToPromise(tx.objectStore(S.programs).getAll())]);
      result = prepareAppointmentResolution({ sources, changes: input.changes, records: replica.records, settings: replica.settings,
        customers: customers.filter(c => c.storeId === context.actor.storeId), programs: programs.filter(p => p.storeId === context.actor.storeId),
        actor: context.actor, now, eventId: id, reason, before, makeId: () => { const value = createUuidV4(); generatedIds.push(value); return value; } });
    }
    context.assertCurrent?.(); appendAppointmentTransaction(tx, { kind: "review", input: { cursor: replica.cursor, sources, records, settings: replica.settings, reason, confirmed: true,
      ...(input.mode === "edit" ? { mode: "edit", changes: input.changes, localRecords: before } : {}) }, result, generatedIds, context });
    tx.objectStore(S.localAppointmentEvents).add(result.event); await done; return result;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
