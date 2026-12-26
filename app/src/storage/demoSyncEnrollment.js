import { isMasterStoreActor } from "../domain/masterStoreAccess.js";
import { DEFAULT_STORE_ID, STORE_NAMES } from "../domain/clinic.js";
import { isSyncEligibleCustomer } from "../domain/customerWorkspaceSync.js";
import { DEVICE_SYNC_ERROR_CODES, DeviceSyncValidationError } from "../domain/deviceSync.js";
import { abortTransaction, enqueue, requestToPromise, transactionDone } from "./clinicDb.js";

function fail(code, message) {
  throw new DeviceSyncValidationError(code, message);
}

function confirmedActor(actor, deviceId) {
  if (
    actor?.authenticated !== true
    || (actor.authorizationSource !== "paired-native-pin" && !isMasterStoreActor(actor))
    || !["therapist", "director", "hq"].includes(actor.role)
    || !String(actor.id ?? "").trim()
    || !String(actor.authGrantId ?? "").trim()
    || !String(deviceId ?? "").trim()
  ) {
    fail(DEVICE_SYNC_ERROR_CODES.AUTH_REQUIRED, "PC에 연결된 앱에서 직원 로그인 후 테스트 고객을 연결해 주세요.");
  }
}

// The only legacy enrollment entry point. Customer metadata, the audit marker,
// and its new source outbox item commit together; related records and benefits
// are not rewritten. The normal aggregate queue snapshots those existing rows.
export async function enrolExistingDemoCustomers(db, { customerIds, confirmed } = {}, {
  actor,
  deviceId,
  now = new Date(),
} = {}) {
  confirmedActor(actor, deviceId);
  if (confirmed !== true || !Array.isArray(customerIds) || customerIds.length < 1 || customerIds.length > 500) {
    fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "테스트용 가상정보임을 확인하고 연결할 고객을 선택해 주세요.");
  }
  if (customerIds.some((id) => typeof id !== "string" || !id.trim() || id !== id.trim())) {
    fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "연결할 고객 선택이 올바르지 않습니다.");
  }
  const ids = [...new Set(customerIds)];
  const timestamp = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([STORE_NAMES.customers, STORE_NAMES.syncMeta, STORE_NAMES.syncOutbox], "readwrite");
  const enrolled = [];
  const alreadyEnrolled = [];
  try {
    const customerStore = transaction.objectStore(STORE_NAMES.customers);
    for (const id of ids) {
      const current = await requestToPromise(customerStore.get(id));
      if (!current || current.deletedAt) fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "선택한 고객을 찾을 수 없습니다. 목록을 다시 확인해 주세요.");
      if (current.source === "customer-import") fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "가져온 고객 명단은 테스트 고객으로 전환할 수 없습니다. 이 PC의 원본은 유지됩니다.");
      if ((current.storeId ?? DEFAULT_STORE_ID) !== (actor.storeId ?? DEFAULT_STORE_ID)) {
        fail(DEVICE_SYNC_ERROR_CODES.AUTH_REQUIRED, "다른 매장의 고객을 연결할 수 없습니다.");
      }
      if (isSyncEligibleCustomer(current)) {
        alreadyEnrolled.push(id);
        continue;
      }
      const syncEnrollment = {
        kind: "confirmed-demo",
        version: 1,
        actorId: actor.id,
        deviceId,
        confirmedAt: timestamp,
        sourceCustomerId: id,
      };
      const customer = {
        ...current,
        synthetic: true,
        syncScope: STORE_NAMES.customerWorkspaces,
        syncEnrollment,
        revision: (Number(current.revision) || 0) + 1,
        updatedAt: timestamp,
      };
      if (!isSyncEligibleCustomer(customer)) {
        fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "이 고객 ID는 기존 테스트 고객 연결 형식에 맞지 않습니다. 원본 기록은 변경하지 않았습니다.");
      }
      customerStore.put(customer);
      transaction.objectStore(STORE_NAMES.syncMeta).put({
        id: `demo-sync-enrollment:${encodeURIComponent(id)}`,
        customerId: id,
        storeId: current.storeId ?? DEFAULT_STORE_ID,
        syncEnrollment,
        previousSynthetic: current.synthetic === true,
        previousSyncScope: current.syncScope ?? null,
        createdAt: timestamp,
      });
      await enqueue(transaction, {
        storeName: STORE_NAMES.customers,
        record: customer,
        operation: "update",
        now: timestamp,
        actor,
        deviceId,
      });
      enrolled.push(id);
    }
    await transactionDone(transaction);
    return {
      enrolledCount: enrolled.length,
      alreadyEnrolledCount: alreadyEnrolled.length,
      customerIds: enrolled,
      alreadyEnrolledCustomerIds: alreadyEnrolled,
    };
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}
