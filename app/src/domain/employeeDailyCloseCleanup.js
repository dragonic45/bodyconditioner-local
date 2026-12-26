import { createEmployeeCleanupContract, cleanupExact, cleanupRevision } from "./employeeCleanupContract.js";
import { documentHash, documentHashValid } from "./headquartersDocuments.js";
import { validDataCaseTime } from "./employeeDataCases.js";
import { businessDateValid, closeIdValid, validateDailyClose, validDailyCloseAuthor } from "./dailyCloseContract.js";

export const DAILY_CLOSE_CLEANUP = "employeeData.dailyCloseCleanup.";
export const DAILY_CLOSE_CLEANUP_SCHEMA = "BC-EMPLOYEE-DAILY-CLOSE-CLEANUP-1";
export const RETAINED_DAILY_CLOSE_SCHEMA = "BC-HQ-DAILY-CLOSE-RETAINED-1";
export const RETAINED_DAILY_SNAPSHOT_SCHEMA = "BC-DAILY-CLOSE-RETAINED-SNAPSHOT-1";
export const DAILY_CLOSE_CLEANUP_LABEL = "개인별 기록 정리 후 집계";
const fail = () => { throw Object.assign(new Error("정리된 일별 마감의 범위·집계·검증값을 확인해주세요."), { code: "DAILY_CLOSE_RETAINED_INVALID" }); };
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e12;
const label = value => typeof value === "string" && value.length <= 160;
const summary = value => cleanupExact(value, ["records", "customers", "amount", "discount"])
  && Object.values(value).every(count) && value.customers <= value.records;
const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);
const unique = (rows, field) => new Set(rows.map(row => row[field])).size === rows.length;

export const dailyCloseCleanupContract = createEmployeeCleanupContract({ prefix: DAILY_CLOSE_CLEANUP, schema: DAILY_CLOSE_CLEANUP_SCHEMA,
  policyGroup: "daily_close", rowKind: "employee-daily-close-cleanup", caseGroup: "performance", errorPrefix: "DAILY_CLOSE_CLEANUP", label: "일별 마감의 직원 연결",
  itemKey: item => item.businessDate,
  validateItem: item => cleanupExact(item, ["businessDate", "sourceHash", "versions", "revision", "cleanupRevision", "at"])
    && businessDateValid(item.businessDate) && documentHashValid(item.sourceHash) && cleanupRevision(item.versions)
    && cleanupRevision(item.revision) && Number.isSafeInteger(item.cleanupRevision) && item.cleanupRevision >= 0 && validDataCaseTime(item.at),
});
export const { validateRequest: validateDailyCloseCleanupRequest, validatePlan: validateDailyCloseCleanupPlan,
  validateResult: validateDailyCloseCleanupResult } = dailyCloseCleanupContract;

export function validateDailyCloseCleanupVerification(value) {
  if (!cleanupExact(value, ["checkedAt", "absent", "reappeared", "markersMissing", "remaining"])
    || !validDataCaseTime(value.checkedAt)
    || ![value.reappeared, value.markersMissing].every(n => Number.isSafeInteger(n) && n >= 0)
    || value.remaining !== null && (!Number.isSafeInteger(value.remaining) || value.remaining < 0)
    || value.absent !== (value.reappeared === 0 && value.markersMissing === 0 && value.remaining !== null))
    throw Object.assign(new Error("일별 마감 정리 후 재조회 결과가 올바르지 않습니다."), { code: "DAILY_CLOSE_CLEANUP_INVALID" });
  return value;
}

// A retained view is deliberately NOT an original signed close. Its staff sum
// may be below the store total; the original contract's equality is unchanged.
export function validateRetainedDailyClose(view) {
  if (!cleanupExact(view, ["schema", "storeId", "businessDate", "cleanupRevision", "originalRef", "confirmedBy", "snapshot", "hash"])
    || view.schema !== RETAINED_DAILY_CLOSE_SCHEMA || !closeIdValid(view.storeId) || !businessDateValid(view.businessDate)
    || !cleanupRevision(view.cleanupRevision) || !documentHashValid(view.hash)) fail();
  const ref = view.originalRef;
  if (!cleanupExact(ref, ["id", "revision", "previousCloseId", "businessDate", "confirmedAt", "hash", "receivedAt"])
    || !closeIdValid(ref.id) || !cleanupRevision(ref.revision) || ref.businessDate !== view.businessDate
    || (ref.revision === 1 ? ref.previousCloseId !== null : !closeIdValid(ref.previousCloseId))
    || ref.previousCloseId === ref.id || ![ref.confirmedAt, ref.receivedAt].every(validDataCaseTime) || !documentHashValid(ref.hash)
    || !(view.confirmedBy === null || validDailyCloseAuthor(view.confirmedBy))) fail();
  const s = view.snapshot;
  if (!cleanupExact(s, ["schema", "storeId", "businessDate", "basis", "scope", "total", "programs", "staff", "reservations"])
    || s.schema !== RETAINED_DAILY_SNAPSHOT_SCHEMA || s.storeId !== view.storeId || s.businessDate !== view.businessDate
    || s.basis !== "manual_internal_sales" || s.scope !== "this_pc_records" || !summary(s.total)
    || !Array.isArray(s.programs) || s.programs.length > 2000
    || s.programs.some(p => !cleanupExact(p, ["programId", "name", "amount", "quantity"]) || !closeIdValid(p.programId)
      || !label(p.name) || !count(p.amount) || !Number.isFinite(p.quantity) || p.quantity < 0 || p.quantity > 1e12)
    || !unique(s.programs, "programId")
    || sum(s.programs, "amount") !== s.total.amount
    || !Array.isArray(s.staff) || s.staff.length > 500
    || s.staff.some(p => !cleanupExact(p, ["staffId", "name", "records", "customers", "amount", "discount"])
      || !closeIdValid(p.staffId) || !label(p.name) || !summary({ records: p.records, customers: p.customers, amount: p.amount, discount: p.discount }))
    || !unique(s.staff, "staffId")
    || ["records", "amount", "discount"].some(field => sum(s.staff, field) > s.total[field])) fail();
  const r = s.reservations;
  if (!cleanupExact(r, ["count", "booked", "cancelled", "hours"]) || ![r.count, r.booked, r.cancelled].every(count)
    || r.count !== r.booked + r.cancelled || !Array.isArray(r.hours) || r.hours.length !== 24
    || r.hours.some((h, hour) => !cleanupExact(h, ["hour", "booked", "cancelled"]) || h.hour !== hour || !count(h.booked) || !count(h.cancelled))
    || sum(r.hours, "booked") !== r.booked || sum(r.hours, "cancelled") !== r.cancelled) fail();
  return view;
}
export async function validateRetainedDailyCloseHash(view) {
  validateRetainedDailyClose(view); const { hash, ...body } = view;
  if (hash !== await documentHash(body)) fail(); return view;
}
export const closeVersionRef = version => version.retainedView ? version.retainedView.originalRef
  : { id: version.close.id, revision: version.close.revision, previousCloseId: version.close.previousCloseId,
    businessDate: version.close.businessDate, confirmedAt: version.close.confirmedAt, hash: version.hash, receivedAt: version.receivedAt };
export const dailyCloseData = row => row.retainedView ?? row.close;
export const dailyCloseRevision = row => row.retainedView?.originalRef.revision ?? row.close.revision;
export const dailyCloseCleanupRevision = row => row.retainedView?.cleanupRevision ?? 0;
export function validateDailyCloseData(row) {
  if (row.retainedView) { if (Object.hasOwn(row, "close")) fail(); return validateRetainedDailyClose(row.retainedView); }
  return validateDailyClose(row.close);
}

// Called only after the raw close's existing validation/approval checks. Reuse
// the original reference across further cleanups without retaining older views.
export function retainedDailyCloseBody(version, cleanupRevision, targets) {
  const value = version.retainedView ?? validateDailyClose(version.close);
  if (version.retainedView) validateRetainedDailyClose(value);
  const staff = new Set(targets.map(target => target.staffId));
  const confirmers = new Set(targets.flatMap(target => [target.staffId, target.accountId]));
  return { schema: RETAINED_DAILY_CLOSE_SCHEMA, storeId: value.storeId, businessDate: value.businessDate, cleanupRevision,
    originalRef: structuredClone(closeVersionRef(version)),
    confirmedBy: value.confirmedBy && !confirmers.has(value.confirmedBy.accountId) ? structuredClone(value.confirmedBy) : null,
    snapshot: { ...structuredClone(value.snapshot), schema: RETAINED_DAILY_SNAPSHOT_SCHEMA,
      staff: value.snapshot.staff.filter(person => !staff.has(person.staffId)).map(person => structuredClone(person)) } };
}
