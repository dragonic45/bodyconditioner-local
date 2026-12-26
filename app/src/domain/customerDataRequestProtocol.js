import { CUSTOMER_GENERAL_INFORMATION_KIND, isCustomerGeneralInformationScope, isCustomerGeneralInformationField } from "./customerDataRequestGeneralInformation.js";
import { canonicalizeJson } from "./deviceSync.js";
import { validCustomerDeviceResult } from "./customerDataRequestDeviceResults.js";
import { CUSTOMER_USE_ACTIONS, validCustomerUseExchange } from "./customerDataUseControl.js";

export const CUSTOMER_DATA_REQUEST_EXCHANGE_PATH = "/customer-data-requests/v1/exchange";
export const CUSTOMER_DATA_REQUEST_MAX_BYTES = 1024 * 1024;
export const CUSTOMER_DATA_REQUEST_CONTRACT_VERSION = 1;
export const CUSTOMER_DATA_REQUEST_EXCHANGE_ACTIONS = Object.freeze(["status", "process", "report"]);

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const HASH = /^sha256:[A-Za-z0-9_-]{43}$/;

export function validCustomerDataRequestExchange(request) {
  if (!request || typeof request !== "object" || Array.isArray(request)) return false;
  if (CUSTOMER_USE_ACTIONS.includes(request.action)) return validCustomerUseExchange(request);
  if (!CUSTOMER_DATA_REQUEST_EXCHANGE_ACTIONS.includes(request.action)) return false;
  if (!id(request.requestId) || !id(request.storeId) || !id(request.customerId)) return false;
  if (request.action === "status") return Object.keys(request).every((key) => ["action", "requestId", "storeId", "customerId"].includes(key));
  if (request.action === "report") return Object.keys(request).every(key => ["action", "requestId", "storeId", "customerId", "report"].includes(key))
    && validCustomerDeviceResult(request.report, "indexeddb") && request.report.requestId === request.requestId
    && request.report.customerId === request.customerId && request.report.scope.storeId === request.storeId;
  if (request.kind !== (isCustomerGeneralInformationScope(request.scope) ? CUSTOMER_GENERAL_INFORMATION_KIND : "health_record_delete") || !hash(request.targetHash) || !hash(request.requestHash) || !id(request.deviceId)
    || !request.requestedBy || typeof request.requestedBy !== "object" || !originalActorId(request.requestedBy.actorId ?? request.requestedBy.id)
    || !id(request.requestedBy.storeId) || !Array.isArray(request.targets) || !request.targets.length) return false;
  if (!scope(request.scope)) return false;
  return canonicalizeJson(request).length <= CUSTOMER_DATA_REQUEST_MAX_BYTES;
}

function id(value) {
  return typeof value === "string" && ID.test(value.trim());
}

// Existing staff IDs may be Korean. They remain immutable identifiers, not
// filesystem paths or newly generated request/store/device IDs.
function originalActorId(value) {
  return recordId(value) && value.length <= 2048;
}

function hash(value) {
  return typeof value === "string" && HASH.test(value);
}

function scope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (value.kind === 'all_customer') return Object.keys(value).every(key => key === 'kind');
  if (value.kind === "all_general") return Object.keys(value).every(key => key === "kind");
  if (value.kind === "selected_general") return Object.keys(value).every(key => ["kind", "fields"].includes(key))
    && Array.isArray(value.fields) && value.fields.length > 0 && value.fields.every(isCustomerGeneralInformationField)
    && new Set(value.fields).size === value.fields.length;
  if (value.kind === "all_health") return memoTargets(value.memoTargets ?? []);
  if (value.kind !== "selected") return false;
  return Array.isArray(value.visitIds) && Array.isArray(value.chartSessionIds) && memoTargets(value.memoTargets ?? []);
}

function memoTargets(values) {
  return Array.isArray(values) && values.every((target) => target && typeof target === "object"
    && id(target.storeName) && recordId(target.recordId) && id(target.field));
}

// Immutable ledger IDs include serialized tuples. These are data keys, never
// file paths; their exact value is checked against the signed target hash.
function recordId(value) {
  return typeof value === "string" && value.length > 0 && value === value.trim()
    && !/[\u0000-\u001f\u007f]/u.test(value);
}
