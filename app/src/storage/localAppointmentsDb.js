import { STORE_NAMES, createUuidV4 } from "../domain/clinic.js";
import { AppointmentError, assertAppointmentActor, defaultAppointmentSettings, normalizeAppointmentSettings, prepareAppointmentChange } from "../domain/localAppointments.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { currentBundlePurchases } from "../domain/bundleExchange.js";
import { appendAppointmentTransaction } from "./appointmentExchangeDb.js";
import { appointmentMigrationStatus, appointmentOperationTouchesSettings } from "../domain/appointmentMigration.js";
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { assertBusinessWorkEntitlement } from './businessWorkEntitlementGate.js';
import { assertBusinessVerificationWriteAllowed } from './businessVerificationWriteGuard.js';
import { loadBookingDecision, stageBookingDecision } from './bookingInboxDb.js';

const S = STORE_NAMES;
const stores = [S.localAppointments, S.localAppointmentSettings, S.localAppointmentEvents, S.appointmentTransactions];
const storeRows = async (tx, store, storeId) => (await requestToPromise(tx.objectStore(store).index("storeId").getAll(storeId)));

async function transaction(db, mode, work, extra = [], storageReceipt = null) {
  if (!db) throw new AppointmentError("STORAGE", "저장소를 준비 중입니다. 잠시 후 다시 시도해주세요.");
  const tx = db.transaction([...new Set([...stores, ...extra, ...(storageReceipt ? [S.syncMeta] : [])])], mode);
  const done = transactionDone(tx);
  // Attach a rejection handler before asynchronous work so aborts cannot escape.
  done.catch(() => {});
  try {
    const prior = await readEditReceipt(tx, storageReceipt);
    if (prior) { await done; return prior.result; }
    const result = await work(tx); writeEditReceipt(tx, storageReceipt, result); await done; return result;
  }
  catch (error) { try { tx.abort(); } catch { /* already settled */ } await done.catch(() => {}); throw error; }
}
export async function loadLocalAppointments(db, { actor, deviceKind, assertCurrent = () => {} }) {
  assertAppointmentActor(actor, { deviceKind }); assertCurrent();
  return transaction(db, "readonly", async (tx) => {
    const [settings, records, events, transactions, replica] = await Promise.all([
      requestToPromise(tx.objectStore(S.localAppointmentSettings).get(actor.storeId)),
      storeRows(tx, S.localAppointments, actor.storeId), storeRows(tx, S.localAppointmentEvents, actor.storeId),
      storeRows(tx, S.appointmentTransactions, actor.storeId),
      requestToPromise(tx.objectStore(S.appointmentReplicaState).get(actor.storeId)),
    ]);
    assertCurrent();
    const [purchases, benefitAccounts] = await Promise.all([storeRows(tx, S.bundlePurchases, actor.storeId), storeRows(tx, S.benefitAccounts, actor.storeId)]);
    assertCurrent();
    return { settings: settings ?? defaultAppointmentSettings(actor.storeId), records: records.filter(r => r.syncDisposition !== "local_original_only"), retainedOriginals: records.filter(r => r.syncDisposition === "local_original_only"), events, purchases: currentBundlePurchases(purchases), benefitAccounts,
      migration: appointmentMigrationStatus(records, settings, transactions, replica),
      exchange: { pending: transactions.filter(t => t.state === "pending").length, review: transactions.filter(t => t.state === "review").length, cursor: replica?.cursor ?? 0, pcRecords: replica?.records ?? [], pcSettings: replica?.settings ?? null,
        reviews: transactions.filter(t => t.state === "review").map(t => ({ id: t.id, kind: t.operation.kind, settingsChanged: appointmentOperationTouchesSettings(t.operation), code: t.decision?.code, original: t.operation.original, authoredAt: t.operation.authoredAt })) } };
  }, [S.bundlePurchases, S.benefitAccounts, S.appointmentReplicaState]);
}
export async function loadLocalAppointmentPresentation(db, { actor, deviceKind, assertCurrent = () => {} }) {
  assertAppointmentActor(actor, { deviceKind }); assertCurrent();
  if (!db) throw new AppointmentError('STORAGE', '저장소를 준비 중입니다.');
  const tx = db.transaction([S.localAppointmentSettings], 'readonly'), done = transactionDone(tx);
  done.catch(() => {});
  try {
    const settings = await requestToPromise(tx.objectStore(S.localAppointmentSettings).get(actor.storeId));
    await done; assertCurrent();
    return settings ?? defaultAppointmentSettings(actor.storeId);
  } catch (error) { await done.catch(() => {}); throw error; }
}
export async function saveLocalAppointmentSettings(db, draft, { actor, deviceKind, deviceId, assertCurrent = () => {}, storageReceipt = null, now = new Date().toISOString() }) {
  assertAppointmentActor(actor, { manager: true, deviceKind }); assertCurrent();
  return transaction(db, "readwrite", async (tx) => {
    const old = await requestToPromise(tx.objectStore(S.localAppointmentSettings).get(actor.storeId)) ?? defaultAppointmentSettings(actor.storeId);
    const saved = normalizeAppointmentSettings(draft, old);
    assertCurrent();
    tx.objectStore(S.localAppointmentSettings).put({ ...saved, updatedAt: now, updatedBy: actor.id });
    const event = { id: createUuidV4(), storeId: actor.storeId, action: "settings", actorId: actor.id, actorName: actor.displayName ?? actor.name ?? actor.id, occurredAt: now, before: [old], after: [saved] };
    tx.objectStore(S.localAppointmentEvents).add(event);
    appendAppointmentTransaction(tx, { kind: "settings", input: draft, result: { records: [], settings: saved, event }, context: { actor, deviceId } });
    return saved;
  }, [], storageReceipt);
}
export async function saveLocalAppointment(db, draft, context = {}) {
  assertBusinessVerificationWriteAllowed(context, "appointment");
  const { actor, deviceKind, deviceId, assertCurrent = () => {}, storageReceipt = null, now = new Date().toISOString() } = context;
  assertAppointmentActor(actor, { deviceKind }); assertCurrent();
  const decision = draft?.bookingDecision;
  const preview = decision ? await loadBookingDecision(db,decision,context,now) : null;
  return transaction(db, "readwrite", async (tx) => {
    const [settings, records, customers, programs] = await Promise.all([
      requestToPromise(tx.objectStore(S.localAppointmentSettings).get(actor.storeId)),
      storeRows(tx, S.localAppointments, actor.storeId),
      requestToPromise(tx.objectStore(S.customers).getAll()), requestToPromise(tx.objectStore(S.programs).getAll()),
    ]);
    const booking = decision ? await stageBookingDecision(tx,decision,context,{
      records,customers,settings:settings ?? defaultAppointmentSettings(actor.storeId),now,preview,
    }) : null;
    if (booking?.link) {
      assertCurrent();
      booking.commit(booking.link);
      return { records:[booking.link], linked:true };
    }
    const input = booking ? booking.input : draft;
    const generatedIds = [];
    const result = prepareAppointmentChange({ input, settings: settings ?? defaultAppointmentSettings(actor.storeId), records,
      customers: customers.filter((c) => c.storeId === actor.storeId), programs: programs.filter((p) => p.storeId === actor.storeId), actor,
      now, makeId: () => { const id = createUuidV4(); generatedIds.push(id); return id; } });
    assertCurrent();
    if (!input.id) assertBusinessWorkEntitlement(context, "appointment-create", actor);
    result.records.forEach((record) => tx.objectStore(S.localAppointments).put(record));
    tx.objectStore(S.localAppointmentEvents).add(result.event);
    appendAppointmentTransaction(tx, { input, result, generatedIds, context: { actor, deviceId } });
    booking?.commit(result.records[0]);
    return result;
  }, [S.customers, S.programs, ...(decision ? [S.syncMeta, S.visits] : [])], storageReceipt);
}
