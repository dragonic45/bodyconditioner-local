import { directoryId } from "./headquartersDirectory.js";
import { documentHash, documentHashValid } from "./headquartersDocuments.js";
import { validateEmployeeReadReceipt } from "./employeeDocuments.js";
import { dataCaseFail as fail, validDataCaseTime } from "./employeeDataCases.js";
import { shopDateKey } from "../shopDate.js";

export const EMPLOYEE_NOTICE_ACCESS = "employeeData.noticeHistory";
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const opaque = v => typeof v === "string" && v === v.trim() && v.length > 0 && v.length <= 256 && !/[\u0000-\u001f\u007f]/.test(v);
const revision = v => Number.isSafeInteger(v) && v > 0;
const month = v => typeof v === "string" && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(v);
const invalid = () => fail("직원 안내 읽음 기록의 대상·기간·원문을 확인할 수 없습니다. 다시 조회해주세요.", "DATA_NOTICE_INVALID");
export function validateEmployeeNoticeAccessRequest(v) {
  if (!exact(v, ["action", "storeId", "localStoreId", "staffId", "fromMonth", "toMonth", "afterHash", "snapshotHash"])
    || v.action !== EMPLOYEE_NOTICE_ACCESS || !directoryId(v.storeId) || !opaque(v.localStoreId) || !opaque(v.staffId)
    || !month(v.fromMonth) || !month(v.toMonth) || v.fromMonth > v.toMonth
    || (v.afterHash === null ? v.snapshotHash !== null : !documentHashValid(v.afterHash) || !documentHashValid(v.snapshotHash))) invalid();
  return v;
}
export function employeeNoticeReadMonth(receipt) {
  if (!validDataCaseTime(receipt?.receivedAt)) invalid();
  return shopDateKey(receipt.receivedAt).slice(0, 7);
}
export function employeeNoticeSnapshot(target, selection, items) {
  return { target, fromMonth: selection.fromMonth, toMonth: selection.toMonth, items };
}
export async function validateEmployeeNoticeAccessPage(page, request) {
  validateEmployeeNoticeAccessRequest(request);
  if (!exact(page, ["scope", "target", "items", "total", "snapshotHash", "nextAfterHash"])
    || !exact(page.target, ["localStoreId", "staffId", "accountId", "linkRevision", "accountRevision", "authorizationVersion"])
    || page.target.localStoreId !== request.localStoreId || page.target.staffId !== request.staffId || !directoryId(page.target.accountId)
    || ![page.target.linkRevision, page.target.accountRevision, page.target.authorizationVersion].every(revision)
    || !Array.isArray(page.items) || page.items.length > 25 || !Number.isSafeInteger(page.total) || page.total < page.items.length
    || !documentHashValid(page.snapshotHash) || request.snapshotHash !== null && page.snapshotHash !== request.snapshotHash) invalid();
  let previous = request.afterHash;
  for (const item of page.items) {
    if (!exact(item, ["title", "publishedAt", "receipt"]) || typeof item.title !== "string" || !item.title.trim() || item.title.length > 120
      || !validDataCaseTime(item.publishedAt) || !directoryId(item.receipt?.documentId) || !revision(item.receipt?.revision)
      || !documentHashValid(item.receipt?.documentHash)) invalid();
    const receipt = item.receipt;
    await validateEmployeeReadReceipt(receipt, { id: receipt.documentId, revision: receipt.revision, hash: receipt.documentHash }, page.target);
    const readMonth = employeeNoticeReadMonth(receipt);
    if (readMonth < request.fromMonth || readMonth > request.toMonth || previous !== null && receipt.hash <= previous) invalid();
    previous = receipt.hash;
  }
  if (page.nextAfterHash !== null && (page.items.length !== 25 || page.nextAfterHash !== previous || page.total <= 25)) invalid();
  return page;
}
export async function validateEmployeeNoticeCollection(history) {
  if (await documentHash(employeeNoticeSnapshot(history.target, history, history.items)) !== history.snapshotHash) invalid();
  return history;
}
