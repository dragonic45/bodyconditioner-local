import { checkedCustomerManagedDevices } from "./customerDataRequestDeviceResults.js";
import { CUSTOMER_GENERAL_INFORMATION_FIELDS, CUSTOMER_GENERAL_INFORMATION_KIND, customerGeneralInformationFields,
  customerGeneralInformationTargetField, isCustomerGeneralInformationField, isCustomerGeneralInformationScope } from "./customerDataRequestGeneralInformation.js";
export const customerDataRequestLabels = Object.freeze({
  customers: "고객 상담 요약", visits: "방문 기록", intakes: "문진", careRecords: "관리 기록",
  chartSessions: "글·그림 차트", careEpisodes: "관리 주기", careEpisodeEvents: "관리 주기 이력",
  returnCheckIns: "재방문 확인", sharedNotes: "공유 메모", sharedNoteEvents: "공유 메모 이력",
  salesLedgerEntries: "거래 메모", benefitLedgerEntries: "이용 혜택 메모", salesProposals: "상담 제안 메모",
  bundlePurchases: "결합상품 공통 사유",
});

export function customerDataRequestDeviceView(request) {
  return checkedCustomerManagedDevices(request.result?.managedDevices, request);
}

export function customerDeletionDeviceStatusLabel(request) {
  if (request.state === 'received') return '처리 전';
  const devices = customerDataRequestDeviceView(request);
  if (!devices || devices.state !== 'complete') return '기기·사본 확인 대기';
  const copies = request.result?.managedEditCopies;
  if (copies?.requestId !== request.requestId || copies?.targetHash !== request.targetHash) return '기기 확인 완료 · 보관본 확인 필요';
  if (copies.state === 'not_applicable') return '기기 확인 완료 · 별도 보관 사본 대상 없음';
  return copies.allCopiesCleaned === true ? '보고된 결과 확인' : '기기 확인 완료 · 보관본 확인 대기';
}
export const customerDataRequestDeviceAreaLabels = Object.freeze({ records: "앱의 선택 자료", appCopies: "앱 대기·보관 자료",
  pending: "저장 대기 사본", recovered: "복구 사본", retained: "보관 사본", entries: "전송 대기", results: "수신 결과",
  archivedEntries: "이전 전송 보관", archivedResults: "이전 수신 보관", otherQueues: "별도 거래 대기 영역", unknown: "저장 영역" });
export const customerDataRequestDeviceReasonLabels = Object.freeze({ not_reported: "이 기기의 결과가 아직 도착하지 않음",
  device_unavailable: "등록이 해제된 기기의 자료 확인 필요", registration_changed: "기기 등록이 바뀌어 다시 확인 필요",
  source_mismatch: "원문이 달라 보존", original_not_confirmed: "미전송·변경 자료의 확인 필요", area_unverified: "해당 영역의 처리 근거 확인 필요",
  inspection_incomplete: "사본 탐색이 끝나지 않음", local_changed: "현재 자료가 달라 보존" });

const validHash = value => typeof value === "string" && /^sha256:[A-Za-z0-9_-]{43}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const invalid = () => { throw Object.assign(new Error("현재 고객의 접수 대상과 처리 결과가 일치하지 않습니다. 같은 요청을 다시 확인해주세요."), { code: "CUSTOMER_DATA_REQUEST_VIEW_INVALID" }); };

export function customerDataRequestScopeLabel(scope) {
  if (scope?.kind === 'all_customer') return '고객·문진·차트 삭제 · 금액 원장 유지';
  if (scope?.kind === "all_general") return "일반정보 전체";
  if (scope?.kind === "selected_general") return `일반정보 ${scope.fields?.length ?? 0}개 항목 · ${customerDataRequestGeneralFieldLabels(scope).join(" · ")}`;
  if (scope?.kind === "all_health") return "문진·관리·차트 전체";
  return `방문 ${scope?.visitIds?.length ?? 0}건 · 독립 차트 ${scope?.chartSessionIds?.length ?? 0}건`;
}

export function customerDataRequestGeneralFieldLabels(scope) {
  const selected = customerGeneralInformationFields(scope);
  return CUSTOMER_GENERAL_INFORMATION_FIELDS.filter(item => selected.includes(item.field)).map(item => item.label);
}

export function customerDataRequestSourceLabel(storeName, request) {
  if (request?.kind === CUSTOMER_GENERAL_INFORMATION_KIND) {
    if (storeName === "customers") return "고객 기본정보";
    if (storeName === "intakes") return "문진의 일반정보";
  }
  return customerDataRequestLabels[storeName] ?? "관련 기록";
}

export function customerDataRequestTargetLabel(target, request) {
  const source = customerDataRequestSourceLabel(target.storeName, request);
  if (request?.kind !== CUSTOMER_GENERAL_INFORMATION_KIND) return source;
  const field = customerGeneralInformationTargetField(target.storeName, target.field);
  const label = CUSTOMER_GENERAL_INFORMATION_FIELDS.find(item => item.field === field)?.label;
  return label ? `${source} · ${label}` : source;
}

export function customerDataRequestHasSelection(scope, generalFields) {
  if (isCustomerGeneralInformationScope(scope)) {
    const selected = customerGeneralInformationFields(scope);
    return Array.isArray(generalFields) && generalFields.some(item => selected.includes(item.field) && count(item.targetCount) && item.targetCount > 0);
  }
  return scope?.kind === "all_health" || (scope?.visitIds?.length ?? 0) > 0 || (scope?.chartSessionIds?.length ?? 0) > 0 || (scope?.memoTargets?.length ?? 0) > 0;
}

export function customerDataRequestTime(value) {
  return value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "시각 확인 필요";
}

/** Presentation checks supplement the storage/native authority. The UI never
 * sends its displayed targets as cleanup authority or creates result evidence. */
function checkRequestShape(row, expected, requireTargets) {
  if (!row || !validHash(row.targetHash)
    || ["customerId", "storeId", "requestId", "targetHash", "kind"].some(field => expected?.[field] != null && row[field] !== expected[field])
    || !row.counts || Array.isArray(row.counts) || Object.values(row.counts).some(value => !count(value))) invalid();
  const general = isCustomerGeneralInformationScope(row.scope);
  if (general) {
    const keys = row.scope.kind === "all_general" ? ["kind"] : ["kind", "fields"];
    if (row.kind !== CUSTOMER_GENERAL_INFORMATION_KIND || Object.keys(row.scope).some(key => !keys.includes(key))
      || (row.scope.kind === "selected_general" && (!Array.isArray(row.scope.fields) || !row.scope.fields.length
        || row.scope.fields.some(field => !isCustomerGeneralInformationField(field))
        || new Set(row.scope.fields).size !== row.scope.fields.length))) invalid();
  } else if (row.kind !== "health_record_delete" || !["selected", "all_health", "all_customer"].includes(row.scope?.kind)
    || row.scope.kind !== 'all_customer' && !Array.isArray(row.scope.memoTargets)
    || (row.scope.kind === "selected" && (!Array.isArray(row.scope.visitIds) || !Array.isArray(row.scope.chartSessionIds)))) invalid();
  if (requireTargets && (!Array.isArray(row.targets) || !row.targets.length
    || row.targets.some(target => target.customerId !== row.customerId || !validHash(target.hash)))) invalid();
  if (general && Array.isArray(row.targets) && row.targets.some(target => target.kind !== "generalField"
    || target.customerId !== row.customerId || !validHash(target.hash)
    || (target.storeName === "customers" && target.recordId !== row.customerId)
    || !customerGeneralInformationFields(row.scope).includes(customerGeneralInformationTargetField(target.storeName, target.field)))) invalid();
}

function scopeKey(scope) {
  if (isCustomerGeneralInformationScope(scope)) return JSON.stringify([scope.kind, [...customerGeneralInformationFields(scope)].sort()]);
  return JSON.stringify([scope.kind, [...(scope.kind === "selected" ? scope.visitIds ?? [] : [])].sort(),
    [...(scope.kind === "selected" ? scope.chartSessionIds ?? [] : [])].sort(),
    (scope.memoTargets ?? []).map(item => JSON.stringify([item.storeName, item.recordId, item.field, item.hash])).sort()]);
}

export function checkedCustomerDataRequestPreviewView(row, expected, scope) {
  checkRequestShape(row, expected, true);
  if (scopeKey(row.scope) !== scopeKey(scope)) invalid();
  return structuredClone(row);
}

export function checkedCustomerDataRequestView(row, expected, { requireTargets = false } = {}) {
  checkRequestShape(row, expected, requireTargets);
  if (!["received", "pending"].includes(row.state) || !row.requestId) invalid();
  return structuredClone(row);
}

export function customerDataRequestExecutionInput(confirmation, expected) {
  const row = checkedCustomerDataRequestView(confirmation, expected, { requireTargets:true });
  return { customerId:row.customerId, requestId:row.requestId, confirmedTargetHash:row.targetHash };
}

/** A late response belongs to the captured customer/login generation only. */
export async function readBoundCustomerDataRequest(work, expected, current, options) {
  if (!current()) return null;
  const row = await work();
  if (!current()) return null;
  return checkedCustomerDataRequestView(row, expected, options);
}

export function customerDataRequestAreaCounts(summary) {
  if (!summary || !["partial", "processed", "applied"].includes(summary.state)
    || !count(summary.processedCount) || !count(summary.pendingCount)
    || summary.processedCount + summary.pendingCount === 0
    || (summary.state === "partial") !== (summary.pendingCount > 0)) return null;
  return { processed:summary.processedCount, pending:summary.pendingCount, total:summary.processedCount + summary.pendingCount };
}

export function customerDataRequestCopyCounts(copies) {
  const areas = ["pending", "recovered", "retained"];
  if (!copies || copies.state !== "pending" || copies.allCopiesCleaned !== false
    || !areas.every(area => count(copies.candidateCounts?.[area]))) return null;
  const hasCleaned = areas.every(area => count(copies.cleanedCounts?.[area]) && copies.cleanedCounts[area] <= copies.candidateCounts[area]);
  return {
    total:areas.reduce((sum,area) => sum + copies.candidateCounts[area],0),
    cleaned:hasCleaned ? areas.reduce((sum,area) => sum + copies.cleanedCounts[area],0) : null,
    unresolved:count(copies.unresolvedCount) ? copies.unresolvedCount : null,
    inspected:copies.inspectionComplete === true,
    areas:areas.map(area => ({ area, total:copies.candidateCounts[area], cleaned:hasCleaned ? copies.cleanedCounts[area] : null })),
  };
}
