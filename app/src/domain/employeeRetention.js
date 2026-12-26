import { canonicalizeJson } from "./deviceSync.js";
import { documentHash } from "./headquartersDocuments.js";
import { directoryId } from "./headquartersDirectory.js";
import { validDataCaseId, validDataCaseTime, dataCaseFail } from "./employeeDataCases.js";

export const RETENTION_SCHEMA = "BC-EMPLOYEE-RETENTION-1";
export const RETENTION_GROUPS = Object.freeze({ settlement: "매장 PC 정산자료", notice_receipts: "직원 안내문 읽음 기록", activity_history: "중앙 로그인·업무 실행 이력", account_history: "계정 변경·종료된 복구 이력", daily_close: "중앙 일별 마감의 직원 연결", monthly_report: "과거 월별 보고의 개인 연결", business_read_history: "직원 실적 조회 기록의 직원 연결" });
export const retentionGroup = request => request?.group ?? "settlement";
export const retentionFail = (message, code = "EMPLOYEE_RETENTION_INVALID") => dataCaseFail(message, code);
const exact = (v, keys) => v && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const text = v => typeof v === "string" && !!v.trim() && v.length <= 2000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);
export function validateRetentionTerms(terms) {
  if (!exact(terms, ["status", "months", "startRule", "basis", "exceptions"])
    || !["active", "suspended"].includes(terms.status) || !Number.isSafeInteger(terms.months) || terms.months < 0 || terms.months > 1200
    || ![terms.startRule, terms.basis, terms.exceptions].every(text)) retentionFail("기간·시작일 기준·근거·보존 예외를 모두 확인해주세요. 실제 기준을 임의로 채우지 않습니다.");
  return terms;
}
export function validateRetentionRequest(request) {
  const publish = request?.action === "employeeRetention.publish";
  const keys = publish ? ["action", "storeId", "operationId", "expectedRevision", "terms", "confirmed"] : ["action", "storeId"];
  if (Object.hasOwn(request ?? {}, "group")) keys.push("group");
  if (!["employeeRetention.get", "employeeRetention.publish"].includes(request?.action)
    || !exact(request, keys) || !Object.hasOwn(RETENTION_GROUPS, retentionGroup(request))
    || !directoryId(request.storeId)) retentionFail("보관 기준 요청의 범위를 확인해주세요.");
  if (publish) {
    if (!validDataCaseId(request.operationId) || !Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0 || request.confirmed !== true) retentionFail("공통 기준과 적용 범위를 확인한 뒤 게시해주세요.");
    validateRetentionTerms(request.terms);
  }
  return request;
}
export async function validateRetentionPolicy(value, organizationId, group = "settlement") {
  if (!value || !exact(value, ["schema", "organizationId", "group", "revision", "previousHash", "terms", "publishedAt", "publishedBy", "hash"])
    || value.schema !== RETENTION_SCHEMA || value.organizationId !== organizationId || value.group !== group || !Object.hasOwn(RETENTION_GROUPS, group)
    || !Number.isSafeInteger(value.revision) || value.revision < 1 || !directoryId(value.publishedBy) || !validDataCaseTime(value.publishedAt)
    || (value.revision === 1 ? value.previousHash !== null : !/^[a-f0-9]{64}$/.test(value.previousHash ?? ""))) retentionFail("본사 보관 기준 원문을 확인할 수 없습니다.");
  validateRetentionTerms(value.terms);
  const { hash, ...body } = value;
  if (hash !== await documentHash(body)) retentionFail("보관 기준 원문이 달라졌습니다.");
  return value;
}
export function retentionDeadline(anchorDate, months) {
  if (typeof anchorDate !== "string" || !/^\d{4}-\d\d-\d\d$/.test(anchorDate) || anchorDate < "1900-01-01"
    || !Number.isFinite(Date.parse(`${anchorDate}T00:00:00.000Z`)) || new Date(`${anchorDate}T00:00:00.000Z`).toISOString().slice(0, 10) !== anchorDate
    || !Number.isSafeInteger(months) || months < 0 || months > 1200) retentionFail("확인한 기준일을 정확히 입력해주세요.");
  const [year, month, day] = anchorDate.split("-").map(Number), index = month - 1 + months;
  const endYear = year + Math.floor(index / 12), endMonth = index % 12;
  if (endYear > 9999) retentionFail("보관 종료일을 확인해주세요.");
  return new Date(Date.UTC(endYear, endMonth, Math.min(day, new Date(Date.UTC(endYear, endMonth + 1, 0)).getUTCDate()))).toISOString().slice(0, 10);
}
export const retentionEqual = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
// Kept without compensation content: prevents a stale editor/retry rebuilding
// already cleaned sheets. This marker is not anonymous or a whole-case erasure.
export const settlementCleanupKey = (storeId, staffId, month) => `employee-settlement-cleaned:${JSON.stringify([storeId, staffId, month])}`;
