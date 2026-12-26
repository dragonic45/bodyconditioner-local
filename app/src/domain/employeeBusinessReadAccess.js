import { directoryId } from "./headquartersDirectory.js";
import { documentHash, documentHashValid } from "./headquartersDocuments.js";
import { dataCaseFail as fail, validDataCaseTime } from "./employeeDataCases.js";
import { shopDateKey } from "../shopDate.js";

export const EMPLOYEE_BUSINESS_READ_ACCESS = "employeeData.businessReadHistory";
export const EMPLOYEE_BUSINESS_READ_PAGE_SIZE = 25;
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...fields].sort().join();
const opaque = value => typeof value === "string" && value === value.trim() && value.length > 0
  && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const month = value => typeof value === "string" && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value);
const day = value => typeof value === "string" && /^(?!0000)\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(value)
  && validDataCaseTime(`${value}T00:00:00.000Z`);
const invalid = () => fail("직원 실적 조회 기록의 대상·기간·내용을 확인할 수 없습니다. 다시 조회해주세요.", "DATA_BUSINESS_READ_INVALID");
const validSelection = value => month(value.fromMonth) && month(value.toMonth) && value.fromMonth <= value.toMonth;
const validTarget = value => exact(value, ["localStoreId", "staffId", "accountId", "linkRevision", "accountRevision", "authorizationVersion"])
  && opaque(value.localStoreId) && opaque(value.staffId) && directoryId(value.accountId)
  && [value.linkRevision, value.accountRevision, value.authorizationVersion].every(positive);

export function validateEmployeeBusinessReadAccessRequest(request) {
  if (!exact(request, ["action", "storeId", "localStoreId", "staffId", "fromMonth", "toMonth", "afterHash", "snapshotHash"])
    || request.action !== EMPLOYEE_BUSINESS_READ_ACCESS || !directoryId(request.storeId)
    || !opaque(request.localStoreId) || !opaque(request.staffId) || !validSelection(request)
    || (request.afterHash === null ? request.snapshotHash !== null
      : !documentHashValid(request.afterHash) || !documentHashValid(request.snapshotHash))) invalid();
  return request;
}

export function employeeBusinessReadMonth(at) {
  if (!validDataCaseTime(at)) invalid();
  return shopDateKey(at).slice(0, 7);
}

// The response deliberately has no arbitrary payload: never include the raw
// multi-employee event, HQ actor, connection address or another employee ID.
function validateItem(item, target, selection) {
  if (!exact(item, ["keyHash", "sourceHash", "at", "action", "records"])
    || !documentHashValid(item.keyHash) || !documentHashValid(item.sourceHash)
    || !["closes.list", "reports.list"].includes(item.action)
    || !Array.isArray(item.records) || !item.records.length) invalid();
  const readMonth = employeeBusinessReadMonth(item.at);
  if (readMonth < selection.fromMonth || readMonth > selection.toMonth) invalid();
  const references = new Set();
  for (const record of item.records) {
    if (!exact(record, ["sourceStoreId", "referenceHash", "period", "revision", "cleanupRevision", "asStaff", "asConfirmer"])
      || record.sourceStoreId !== target.localStoreId || !documentHashValid(record.referenceHash)
      || !positive(record.revision) || !nonnegative(record.cleanupRevision)
      || typeof record.asStaff !== "boolean" || typeof record.asConfirmer !== "boolean"
      || !(record.asStaff || record.asConfirmer)
      || (item.action === "closes.list" ? !day(record.period) : !month(record.period) || record.asConfirmer)
      || references.has(record.referenceHash)) invalid();
    references.add(record.referenceHash);
  }
  return item;
}

export function employeeBusinessReadSnapshot(target, selection, items) {
  return { target, fromMonth: selection.fromMonth, toMonth: selection.toMonth, items };
}

export function validateEmployeeBusinessReadAccessPage(page, request) {
  validateEmployeeBusinessReadAccessRequest(request);
  if (!exact(page, ["scope", "target", "items", "total", "snapshotHash", "nextAfterHash"])
    || !validTarget(page.target) || page.target.localStoreId !== request.localStoreId || page.target.staffId !== request.staffId
    || !Array.isArray(page.items) || page.items.length > EMPLOYEE_BUSINESS_READ_PAGE_SIZE
    || !nonnegative(page.total) || page.total < page.items.length
    || !documentHashValid(page.snapshotHash) || request.snapshotHash !== null && page.snapshotHash !== request.snapshotHash
    || page.nextAfterHash !== null && !documentHashValid(page.nextAfterHash)) invalid();
  let previous = request.afterHash;
  for (const item of page.items) {
    validateItem(item, page.target, request);
    if (previous !== null && item.keyHash <= previous) invalid();
    previous = item.keyHash;
  }
  if (page.nextAfterHash !== null && (page.items.length !== EMPLOYEE_BUSINESS_READ_PAGE_SIZE
    || page.nextAfterHash !== previous || page.total <= page.items.length)) invalid();
  if (request.afterHash === null && page.nextAfterHash === null && page.total !== page.items.length) invalid();
  if (request.afterHash !== null && page.items.length === 0) invalid();
  return page;
}

export async function validateEmployeeBusinessReadCollection(history) {
  if (!exact(history, ["target", "fromMonth", "toMonth", "items", "snapshotHash"])
    || !validTarget(history.target) || !validSelection(history) || !Array.isArray(history.items)
    || !documentHashValid(history.snapshotHash)) invalid();
  let previous = null;
  for (const item of history.items) {
    validateItem(item, history.target, history);
    if (previous !== null && item.keyHash <= previous) invalid();
    previous = item.keyHash;
  }
  if (await documentHash(employeeBusinessReadSnapshot(history.target, history, history.items)) !== history.snapshotHash) invalid();
  return history;
}
