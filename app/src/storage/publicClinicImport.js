import { CLINIC_DB_VERSION, STORE_NAMES as S, formatBirth, normalizePhone } from "../domain/clinic.js";
import { clinicDatabaseDigest } from "../domain/clinicArchive.js";
import { activeCustomerUseTargets } from "../domain/customerDataUseControl.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { DEFAULT_STORE_ID } from "../domain/storeIdentity.js";
import { assertShopWriteAllowed } from "../shopPrivacy.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { loadCustomerDataRequestWriteGuards } from "./customerDataRequestWriteGuard.js";
import { customerUseControlRows } from "./customerDataUseControlDb.js";
import { assertStrictTransaction } from "./durableTransactions.js";
import { CUSTOMER_VISIT_GROUP_KIND, isAvailableVisitGroupCustomer, isStoredCustomerVisitGroup } from "./customerVisitGroupDb.js";

const publicRealm = "demo-paired-fold-public";
const storeRealm = "demo-paired-fold";
const dataStores = [S.customers, S.visits, S.chartSessions, S.careRecords];
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const validId = id => typeof id === "string" && id.trim().length > 0 && id.length <= 512;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export function isPublicClinicArchive(archive) {
  return archive?.edition === "store" && archive.client?.realmId === publicRealm;
}

export function canImportPublicClinic(edition, status) {
  return edition === "store" && status?.platform === "windows" && status.realmId === storeRealm;
}

function authorize(context) {
  context.assertCurrent();
  if (context.realmId !== storeRealm || context.deviceKind !== "desktop_client" || !validId(context.deviceId)
    || context.actor?.authenticated !== true || getStaffWorkRole(context.actor) !== "director" || !validId(context.actor.storeId)) {
    fail("PUBLIC_IMPORT_AUTH", "매장 PC의 관리자로 로그인한 뒤 가져와 주세요.");
  }
  assertShopWriteAllowed(dataStores);
}

function checkedRecords(stores, name) {
  const store = stores.get(name);
  if (store?.keyPath !== "id" || !Array.isArray(store.records)) {
    fail("PUBLIC_IMPORT_FORMAT", "고객·차팅 자료의 형식을 확인하지 못했습니다.");
  }
  const keys = new Set();
  for (const row of store.records) {
    if (!validId(row?.key) || row.value?.id !== row.key || keys.has(row.key)) {
      fail("PUBLIC_IMPORT_FORMAT", "보관 파일에 확인할 수 없는 기록 번호가 있습니다.");
    }
    keys.add(row.key);
  }
  return store.records;
}

function assertUnrestricted(meta, realm, storeId, customerIds) {
  const active = activeCustomerUseTargets(customerUseControlRows(meta, realm), { storeId });
  if (active.some(target => customerIds.has(target.customerId))) {
    fail("PUBLIC_IMPORT_RESTRICTED", "이용 제한이 적용된 고객의 자료가 있습니다. 해당 고객 자료의 처리 상태를 확인해 주세요.");
  }
}

function projectVisitGroups(metadata, customers, storeId) {
  const available = new Set(customers.filter(({ value }) => isAvailableVisitGroupCustomer(value, storeId)).map(({ key }) => key));
  const seen = new Set(), records = [];
  let skipped = 0;
  for (const { key, value } of metadata) {
    if (value?.kind !== CUSTOMER_VISIT_GROUP_KIND || value.storeId !== storeId) continue;
    if (key !== value.id || seen.has(key) || !isStoredCustomerVisitGroup(value, storeId)
      || !Number.isFinite(Date.parse(value.createdAt)) || !Number.isFinite(Date.parse(value.revisedAt)) || !validId(value.revisedBy)) {
      fail("PUBLIC_IMPORT_GROUP_FORMAT", "보관 파일의 동반 방문 기록을 확인할 수 없습니다. 무료판에서 원본을 확인해 주세요.");
    }
    seen.add(key);
    if (!value.memberIds.every(id => available.has(id))) {
      skipped += 1;
      continue;
    }
    const { id, kind, groupId, memberIds, date, note, revision, createdAt, revisedAt, revisedBy } = value;
    records.push({ key, value: { id, kind, groupId, storeId, memberIds, date, note, revision, createdAt, revisedAt, revisedBy } });
  }
  return { records, skipped };
}

function project(archive, storeId) {
  if (!isPublicClinicArchive(archive) || !uuid.test(archive.id)
    || archive.authority?.manifest?.realmId !== publicRealm || archive.authority.manifest.deviceId !== archive.client.deviceId) {
    fail("PUBLIC_IMPORT_FORMAT", "무료 공개판에서 만든 암호화 보관 파일을 선택해 주세요.");
  }
  if (archive.client.storeId !== storeId) {
    fail("PUBLIC_IMPORT_STORE", "보관 파일과 이 PC의 매장이 다릅니다. 기록을 가져올 매장으로 로그인해 주세요.");
  }
  if (archive.client.version > CLINIC_DB_VERSION) {
    fail("PUBLIC_IMPORT_NEWER", "더 새로운 버전에서 만든 보관 파일입니다. 이 PC의 앱을 업데이트해 주세요.");
  }
  const stores = new Map(archive.client.stores.map(store => [store.name, store]));
  const rows = new Map(dataStores.map(name => [name, checkedRecords(stores, name)]));
  const customers = rows.get(S.customers).filter(({ value }) => value.storeId === storeId && !value.deletedAt);
  const ids = new Set(customers.map(row => row.key));
  if (!ids.size) fail("PUBLIC_IMPORT_EMPTY", "현재 매장에서 가져올 고객 자료가 없습니다.");
  rows.set(S.customers, customers);
  for (const name of dataStores.slice(1)) {
    rows.set(name, rows.get(name).filter(({ value }) => !value.deletedAt && ids.has(value.customerId)));
    if (rows.get(name).some(({ value }) => value.storeId != null && value.storeId !== storeId)) {
      fail("PUBLIC_IMPORT_STORE", "다른 매장에 연결된 차팅 기록이 있습니다. 원본 자료의 고객 연결을 확인해 주세요.");
    }
  }
  const visitOwners = new Map(rows.get(S.visits).map(({ key, value }) => [key, value.customerId]));
  for (const name of [S.chartSessions, S.careRecords]) {
    if (rows.get(name).some(({ value }) => value.visitId && visitOwners.get(value.visitId) !== value.customerId)) {
      fail("PUBLIC_IMPORT_LINK", "방문 이력을 확인할 수 없는 차팅 기록이 있습니다. 무료판 원본 기록을 확인해 주세요.");
    }
  }
  const metadata = stores.get(S.syncMeta)?.records;
  if (!Array.isArray(metadata)) fail("PUBLIC_IMPORT_FORMAT", "보관 파일에 자료 이용 상태가 없습니다.");
  assertUnrestricted(metadata.map(row => row.value), publicRealm, storeId, ids);
  const { records: visitGroups, skipped: skippedVisitGroups } = projectVisitGroups(metadata, customers, storeId);
  const counts = Object.fromEntries(dataStores.map(name => [name, rows.get(name).length]));
  return { rows, ids, visitGroups, skippedVisitGroups, counts: { ...counts, visitGroups: visitGroups.length } };
}

function customerIdentity(value) {
  const name = typeof value.name === "string" && value.name.trim().normalize("NFC");
  const birth = typeof value.birth === "string" && formatBirth(value.birth);
  const phone = normalizePhone(value.phoneNormalized || value.phone);
  return name && birth && phone ? JSON.stringify([name, birth, phone]) : null;
}

// Import saved customer records and approved visit groups through the active
// workspace. Other machine metadata remains outside the portable selection.
export async function preparePublicClinicImport(db, archive, context) {
  authorize(context);
  if (!db) fail("PUBLIC_IMPORT_STORAGE", "이 PC의 자료 저장소가 준비된 뒤 다시 시도해 주세요.");
  const { storeId } = context.actor;
  const { rows, ids, visitGroups, skippedVisitGroups, counts } = project(archive, storeId);
  const fingerprint = await clinicDatabaseDigest({ version: archive.client.version, stores: dataStores.map(name => ({ name, records: rows.get(name) })) });
  const visitGroupsFingerprint = visitGroups.length ? await clinicDatabaseDigest({
    version: archive.client.version, stores: [{ name: S.syncMeta, records: visitGroups }],
  }) : null;
  const receiptId = JSON.stringify(["public-clinic-import", 1, storeId, archive.id]);
  authorize(context);
  const review = Object.freeze({ createdAt: archive.createdAt, storeId, counts: Object.freeze(counts), skippedVisitGroups });
  return {
    review,
    async apply() {
      authorize(context);
      const transaction = db.transaction([...dataStores, S.syncMeta], "readwrite", { durability: "strict" });
      const done = transactionDone(transaction); done.catch(() => {});
      try {
        assertStrictTransaction(transaction);
        const meta = transaction.objectStore(S.syncMeta);
        const previous = await requestToPromise(meta.get(receiptId));
        const alreadyCheckedGroups = previous && Object.hasOwn(previous, "visitGroupsFingerprint");
        if (previous && (previous.fingerprint !== fingerprint
          || alreadyCheckedGroups && previous.visitGroupsFingerprint !== visitGroupsFingerprint)) {
          fail("PUBLIC_IMPORT_CONFLICT", "같은 보관 파일 번호의 원문이 다릅니다.");
        }
        if (previous && (alreadyCheckedGroups || !visitGroups.length)) {
          authorize(context); await done;
          return { counts, skippedVisitGroups, alreadyImported: true };
        }
        const [targetMeta, cleanup, targetCustomers, ...recordKeys] = await Promise.all([
          requestToPromise(meta.getAll()),
          loadCustomerDataRequestWriteGuards(transaction, { storeId }),
          requestToPromise(transaction.objectStore(S.customers).getAll()),
          ...dataStores.slice(1).map(name => requestToPromise(transaction.objectStore(name).getAllKeys())),
        ]);
        assertUnrestricted(targetMeta, storeRealm, storeId, ids);
        if (cleanup.some(target => ids.has(target.customerId))) {
          fail("PUBLIC_IMPORT_RESTRICTED", "이 PC에서 삭제하거나 정리한 고객의 이전 기록은 가져올 수 없습니다.");
        }
        const targetMetaIds = new Set(targetMeta.map(row => row.id));
        if (visitGroups.some(({ key }) => targetMetaIds.has(key))) {
          fail("PUBLIC_IMPORT_CONFLICT", "이 PC에 같은 동반 방문 기록이 있습니다. 기존 기록을 확인해 주세요.");
        }
        authorize(context);
        if (previous) {
          // An older importer may have copied this exact clinical snapshot already.
          const available = new Set(targetCustomers.filter(row => isAvailableVisitGroupCustomer(row, storeId)).map(row => row.id));
          if (visitGroups.some(({ value }) => !value.memberIds.every(id => available.has(id)))) {
            fail("PUBLIC_IMPORT_GROUP_LINK", "이전에 가져온 고객 중 현재 사용할 수 없는 고객이 있어 동반 방문을 추가하지 못했습니다.");
          }
        } else {
          if (storeId === DEFAULT_STORE_ID && (targetCustomers.length || recordKeys.some(keys => keys.length))) {
            fail("PUBLIC_IMPORT_LOCAL_TARGET", "로컬 매장의 자료는 아직 고객·차팅이 없는 매장 업무 공간으로 가져와 주세요.");
          }
          const present = [targetCustomers.map(customer => customer.id), ...recordKeys].map(keys => new Set(keys));
          const identities = new Set(targetCustomers.filter(customer => customer.storeId === storeId).map(customerIdentity).filter(Boolean));
          if (dataStores.some((name, index) => rows.get(name).some(row => present[index].has(row.key)))
            || rows.get(S.customers).some(({ value }) => identities.has(customerIdentity(value)))) {
            fail("PUBLIC_IMPORT_CONFLICT", "이 PC에 같은 고객이나 기록이 있습니다. 어느 자료도 덮어쓰지 않았습니다.");
          }
          for (const [name, records] of rows) {
            const store = transaction.objectStore(name);
            for (const row of records) store.add(row.value);
          }
        }
        for (const { value } of visitGroups) meta.add(value);
        if (previous) meta.put({ ...previous, visitGroupsFingerprint, counts });
        else meta.add({ id: receiptId, fingerprint, visitGroupsFingerprint, counts, storeId, completedAt: new Date().toISOString(), localOnly: true });
        await done;
        return { counts, skippedVisitGroups, alreadyImported: false, ...(previous && { visitGroupsOnly: true }) };
      } catch (error) {
        try { transaction.abort(); } catch { /* The transaction may already be settled. */ }
        await done.catch(() => {});
        throw error;
      }
    },
  };
}

