import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { validCustomerDataRequestExchange, CUSTOMER_DATA_REQUEST_MAX_BYTES } from "../domain/customerDataRequestProtocol.js";
import { invokePairedCustomerDataRequestExchange } from "./pairedHubClient.js";
import { activeStorageApi } from "../activeStorage.js";

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
function currentBinding(getStatus) {
  const status = getStatus();
  if (status?.platform !== "windows" || status.authenticated !== true
    || status.localAuthenticated === true || status.actorRole !== "director") {
    fail("CUSTOMER_DATA_REQUEST_PC_MANAGER_REQUIRED", "매장 PC의 현재 매장관리자로 자료 정리를 확인해주세요.");
  }
  return benefitBindingFromStatus(status);
}

/** Captured identity is a session guard; the native service resolves authority.
 * Never fall back to browser fetch or infer completion from an invocation. */
export function createCustomerDataRequestNativeExchange({ getStatus, invoke = invokePairedCustomerDataRequestExchange }) {
  if (typeof getStatus !== "function" || typeof invoke !== "function") throw new TypeError("고객 요청 연결이 필요합니다.");
  return async request => {
    const expected = currentBinding(getStatus);
    if (!validCustomerDataRequestExchange(request) || request.storeId !== expected.storeId) {
      fail("INVALID_CUSTOMER_DATA_REQUEST", "정리할 요청과 현재 매장을 다시 확인해주세요.");
    }
    const serialized = canonicalizeJson({ expected, request });
    if (new TextEncoder().encode(serialized).length > CUSTOMER_DATA_REQUEST_MAX_BYTES) {
      fail("CUSTOMER_DATA_REQUEST_TOO_LARGE", "정리 요청의 크기를 확인해주세요.");
    }
    const input = JSON.parse(serialized);
    const response = await invoke(input);
    requireBenefitBinding(expected, currentBinding(getStatus));
    if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId
      || response.storeId !== expected.storeId || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false
      || !response.data || response.data.storeId !== expected.storeId
      || response.data.requestId !== request.requestId || response.data.customerId !== request.customerId
      || (response.data.receipt && (response.data.receipt.requestId !== request.requestId
        || response.data.receipt.customerId !== request.customerId || response.data.receipt.storeId !== expected.storeId
        || (request.action === "process" && response.data.receipt.targetHash !== request.targetHash)))) {
      fail("INVALID_CUSTOMER_DATA_REQUEST_RESPONSE", "현재 매장의 자료 정리 결과를 확인하지 못했습니다.");
    }
    return response.data;
  };
}

/** Read-only inventory of the current application's managed DAS edit copies.
 * Native obtains its own PC receipt; JS never supplies deletion authority. */
export function createCustomerDataRequestCopyInspector({ getStatus, invoke = activeStorageApi.edit }) {
  return createManagedCopyExchange({ getStatus, invoke, cleanup: false });
}

/** Resumes only the exact cleanup already authorized and processed by the PC.
 * No raw edit, path or renderer-supplied deletion proof crosses this boundary. */
export function createCustomerDataRequestCopyCleaner({ getStatus, invoke = activeStorageApi.edit }) {
  return createManagedCopyExchange({ getStatus, invoke, cleanup: true });
}

function createManagedCopyExchange({ getStatus, invoke, cleanup }) {
  return async ({ database, requestId, customerId, targetHash }) => {
    const expected = currentBinding(getStatus);
    const request = { action: "status", requestId, customerId, storeId: expected.storeId };
    if (!validCustomerDataRequestExchange(request) || !/^body-conditioner-.{1,135}$/.test(database ?? "")
      || !/^sha256:[A-Za-z0-9_-]{43}$/.test(targetHash ?? "")) {
      fail("INVALID_CUSTOMER_DATA_REQUEST", "저장 대기자료를 확인할 고객과 매장 자료를 다시 확인해주세요.");
    }
    const response = await invoke({ action: cleanup ? "customer-cleanup-managed-copies" : "customer-cleanup-inventory", expected, request, database, targetHash });
    requireBenefitBinding(expected, currentBinding(getStatus));
    if (response?.enabled === false) return { state: "not_applicable", allCopiesCleaned: false };
    if (response?.enabled !== true || response.requestId !== requestId || response.customerId !== customerId
      || response.storeId !== expected.storeId || response.realmId !== expected.realmId || response.targetHash !== targetHash
      || response.database !== database || !/^[a-f\d]{32}$/.test(response.workspaceId ?? "")
      || response.state !== "pending" || response.allCopiesCleaned !== false
      || typeof response.inspectionComplete !== "boolean" || !Number.isSafeInteger(response.unresolvedCount) || response.unresolvedCount < 0
      || !Array.isArray(response.items) || response.items.length > 2000) {
      fail("INVALID_CUSTOMER_DATA_REQUEST_RESPONSE", "현재 고객의 저장 대기자료 확인 결과가 일치하지 않습니다.");
    }
    const seen = new Set();
    const items = response.items.map(item => {
      const key = `${item?.area}:${item?.id}`;
      if (!["pending", "recovered", "retained"].includes(item?.area) || !/^[a-f\d-]{36}$/i.test(item.id ?? "")
        || !/^[a-f\d]{64}$/.test(item.digest ?? "") || typeof item.kind !== "string" || !item.kind
        || typeof item.actorId !== "string" || !item.actorId || item.state !== "target_review_required" || seen.has(key)
        || (cleanup && !["applied", "pending"].includes(item.cleanupState))) {
        fail("INVALID_CUSTOMER_DATA_REQUEST_RESPONSE", "저장 사본의 원래 작업과 확인 결과를 연결하지 못했습니다.");
      }
      seen.add(key);
      return { area: item.area, id: item.id, digest: item.digest, kind: item.kind, actorId: item.actorId, state: item.state,
        ...(cleanup ? { cleanupState: item.cleanupState } : {}) };
    });
    return { state: "pending", requestId, customerId, storeId: expected.storeId, realmId: expected.realmId,
      targetHash, workspaceId: response.workspaceId, database, inspectionComplete: response.inspectionComplete,
      unresolvedCount: response.unresolvedCount, items, allCopiesCleaned: false };
  };
}
