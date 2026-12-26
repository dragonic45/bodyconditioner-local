import { STORE_NAMES, createUuidV4, withMeta } from "../domain/clinic.js";
import { ClinicDataError, DATA_ERROR_CODES, normalizeActor } from "../domain/returnCyclesBenefits.js";
import { isCustomerListArchived, isRegisteredTestArchiveCandidate, isTestCustomerArchiveCandidate } from "../domain/customerListArchive.js";
import { abortTransaction, enqueue, requestToPromise, transactionDone } from "./clinicDb.js";

export async function setTestCustomerListArchive(db, input, { actor, deviceId, now = new Date(), assertCurrent = () => {} } = {}) {
  const includeRegisteredTests = input?.includeRegisteredTests === true;
  const author = normalizeActor(actor, { managerOnly: includeRegisteredTests });
  if (!author.authenticated) throw new ClinicDataError(DATA_ERROR_CODES.FORBIDDEN, "직원 로그인 후 테스트 고객을 정리해주세요.");
  assertCurrent();
  const selected = input?.customers;
  if (typeof input?.archived !== "boolean" || input?.confirmedTestData !== true
    || !Array.isArray(selected) || !selected.length || selected.length > 1000
    || selected.some((row) => typeof row?.id !== "string" || !row.id || !Number.isSafeInteger(row.revision) || row.revision < 1)
    || new Set(selected.map((row) => row.id)).size !== selected.length) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "정리할 테스트 고객을 선택하고 가상정보임을 확인해주세요.");
  }
  const timestamp = (now instanceof Date ? now : new Date(now)).toISOString();
  const transaction = db.transaction([STORE_NAMES.customers, STORE_NAMES.syncOutbox, STORE_NAMES.syncMeta], "readwrite");
  try {
    const store = transaction.objectStore(STORE_NAMES.customers);
    const rows = [];
    // Validate the complete selection before the first write. A stale row must
    // not silently archive a different/newly edited customer or partially apply.
    for (const selectedRow of selected) {
      const row = await requestToPromise(store.get(selectedRow.id));
      if (!(isTestCustomerArchiveCandidate(row) || includeRegisteredTests && isRegisteredTestArchiveCandidate(row)) || row.storeId !== author.storeId) {
        throw new ClinicDataError(DATA_ERROR_CODES.FORBIDDEN, "현재 매장의 예시·연동 테스트 고객만 정리할 수 있습니다.");
      }
      if (row.revision !== selectedRow.revision) throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "선택한 고객 기록이 변경되었습니다. 목록을 새로 확인해주세요.");
      rows.push(row);
    }
    let changed = 0;
    assertCurrent();
    for (const row of rows) {
      if (isCustomerListArchived(row) === input.archived) continue;
      const eventId = `CUSTOMER-LIST-${createUuidV4()}`;
      const listArchive = { version: 1, archived: input.archived, changedAt: timestamp, actorId: author.id, eventId,
        ...(isRegisteredTestArchiveCandidate(row) ? { localTestConfirmed: true } : {}) };
      const next = withMeta({ ...row, listArchive }, { now: timestamp, deviceId });
      store.put(next);
      await enqueue(transaction, { storeName: STORE_NAMES.customers, record: next, operation: "update", now: timestamp, deviceId, actor });
      transaction.objectStore(STORE_NAMES.syncMeta).put({
        id: eventId, kind: "test-customer-list-archive", customerId: row.id, storeId: row.storeId,
        archived: input.archived, actorId: author.id, deviceId, occurredAt: timestamp,
        previousRevision: row.revision, revision: next.revision,
      });
      changed += 1;
    }
    assertCurrent();
    await transactionDone(transaction);
    return { changed, archived: input.archived };
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}
