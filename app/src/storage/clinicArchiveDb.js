import { CLINIC_DB_VERSION, STORE_NAMES, createUuidV4 } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { validateArchive, clinicDatabaseDigest } from "../domain/clinicArchive.js";
import { useStrictTransactions } from './durableTransactions.js';

function authorize(context) {
  context.assertCurrent?.();
  if (context.actor?.authenticated !== true || !["hq", "director"].includes(context.actor.role) || !context.actor.storeId) throw new Error("자료 보관·복구는 실장·원장·본사로 로그인한 뒤 진행해주세요.");
}
export async function captureClinicDatabase(db, context) {
  authorize(context);
  const snapshot = await readClinicDatabase(db);
  authorize(context);
  // A mailbox preview belongs to one PC and one director. Only appointments
  // accepted into the ordinary local ledger are portable. Keep restore
  // verification exact for archives produced by all previous versions.
  const meta = snapshot.stores.find(s=>s.name===STORE_NAMES.syncMeta);
  if (meta) meta.records=meta.records.filter(r=>!(typeof r.key==="string" && r.key.startsWith("booking-inbox-v1:")));
  return { ...snapshot, storeId: context.actor.storeId, deviceId: context.deviceId, realmId: context.realmId ?? null, capturedAt: new Date().toISOString() };
}
async function readClinicDatabase(db) {
  if (!db || db.version > CLINIC_DB_VERSION) throw new Error("저장소 버전을 확인해주세요.");
  const names = [...db.objectStoreNames], tx = db.transaction(names, "readonly"), done = transactionDone(tx);
  const stores = await Promise.all(names.map(async name => {
    const store = tx.objectStore(name);
    const indexes = [...store.indexNames].map(key => { const index = store.index(key); return { name: key, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry }; });
    // getAllKeys also preserves stores with non-'id' and out-of-line keys.
    const [values, keys] = await Promise.all([requestToPromise(store.getAll()), requestToPromise(store.getAllKeys())]);
    return { name, keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes, records: values.map((value, i) => ({ key: keys[i], value })) };
  }));
  await done;
  return { format: "BC-INDEXEDDB-1", version: db.version, name: db.name, stores };
}

// The restore target is always a NEW isolated database, never the live database.
// No active identity pointer is changed and no authentication grants are used.
export async function createClinicRecoveryCopy(archive, context) {
  return createIsolatedRecoveryCopy(archive, () => authorize(context));
}

// The native first-run capability only proves this is an empty installation.
// It grants no staff role, active database switch or customer export permission.
export async function createFirstRunRecoveryCopy(archive, assertPristine) {
  if (typeof assertPristine !== "function" || !archive?.authority) throw new Error("PC 연결 서비스를 포함한 보관 파일을 선택해주세요.");
  return createIsolatedRecoveryCopy(archive, assertPristine);
}
async function createIsolatedRecoveryCopy(archive, assertCurrent) {
  await assertCurrent(); validateArchive(archive);
  if (archive.client.version > CLINIC_DB_VERSION) throw new Error("이 자료는 더 새로운 버전에서 만들어졌습니다. 먼저 프로그램을 업데이트해주세요.");
  const name = `body-conditioner-recovery-${createUuidV4()}`;
  let db;
  try {
    db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name, archive.client.version);
      request.onupgradeneeded = event => {
        if (event.oldVersion !== 0) { request.transaction.abort(); return; }
        try {
          for (const definition of archive.client.stores) {
            const store = request.result.createObjectStore(definition.name, { keyPath: definition.keyPath, autoIncrement: definition.autoIncrement });
            for (const index of definition.indexes) store.createIndex(index.name, index.keyPath, { unique: index.unique, multiEntry: index.multiEntry });
          }
        } catch { request.transaction.abort(); }
      };
      request.onsuccess = () => resolve(useStrictTransactions(request.result));
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("복구 사본을 준비하지 못했습니다."));
    });
    // Authorisation may involve native I/O on first run. Do not await it inside
    // a live IndexedDB transaction, which would silently auto-close first.
    await assertCurrent();
    const tx = db.transaction(archive.client.stores.map(s => s.name), "readwrite"), done = transactionDone(tx); done.catch(() => {});
    try {
      for (const definition of archive.client.stores) {
        const store = tx.objectStore(definition.name);
        for (const row of definition.records) definition.keyPath === null ? store.add(row.value, row.key) : store.add(row.value);
      }
      await done; await assertCurrent();
    } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
    const digest = await clinicDatabaseDigest(await readClinicDatabase(db));
    if (digest !== await clinicDatabaseDigest(archive.client)) throw new Error("복구 사본이 보관 파일과 일치하지 않습니다.");
    await assertCurrent();
    return { name, version: db.version, digest, archiveId: archive.id, storeId: archive.client.storeId,
      deviceId: archive.client.deviceId, realmId: archive.client.realmId, createdAt: archive.createdAt, active: false, originalPreserved: true,
      counts: Object.fromEntries(archive.client.stores.map(s => [s.name, s.records.length])) };
  } catch (error) {
    db?.close(); db = null;
    // Only this generated temporary recovery name can be removed on failure.
    await new Promise(resolve => { const request = indexedDB.deleteDatabase(name); request.onsuccess = request.onerror = request.onblocked = resolve; });
    throw error;
  } finally { db?.close(); }
}

// Checking an existing target must not create an empty replacement or migrate it
// before the verified archive digest is checked.
export async function verifyExistingClinicDatabase(name, expectedDigest = null) {
  let database;
  try {
    database = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onupgradeneeded = () => request.transaction.abort();
      request.onsuccess = () => resolve(useStrictTransactions(request.result));
      request.onerror = () => reject(new Error("복구할 기기 기록을 찾지 못했습니다. 기존 자료로 돌아가주세요."));
      request.onblocked = () => reject(new Error("다른 차팅 창을 닫은 뒤 다시 시작해주세요."));
    });
    if (expectedDigest && await clinicDatabaseDigest(await readClinicDatabase(database)) !== expectedDigest) throw new Error("복구할 기록이 확인한 사본과 다릅니다. 기존 자료로 돌아가주세요.");
  } finally { database?.close(); }
}
