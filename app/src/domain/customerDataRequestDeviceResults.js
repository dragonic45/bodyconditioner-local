import { canonicalizeJson } from "./deviceSync.js";
import { dailyCloseTextHash } from "./dailyCloseSourceBasis.js";

export const CUSTOMER_DEVICE_RESULT_SCHEMA = "customer-managed-device-result-v1";
export const CUSTOMER_DEVICE_AREAS = Object.freeze({
  indexeddb: ["records", "appCopies"],
  "windows-native": ["pending", "recovered", "retained"],
  "android-native": ["entries", "results", "archivedEntries", "archivedResults", "otherQueues"],
});
export const CUSTOMER_DEVICE_REASONS = Object.freeze(["not_reported", "source_mismatch", "original_not_confirmed",
  "area_unverified", "inspection_incomplete", "registration_changed", "device_unavailable", "local_changed"]);
const hash = value => typeof value === "string" && /^sha256:[A-Za-z0-9_-]{43}$/.test(value);
const id = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const keys = (value, names) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
export function customerDeviceResultHash(value) {
  const hex = dailyCloseTextHash(canonicalizeJson(value));
  return `sha256:${btoa(String.fromCharCode(...hex.match(/../g).map(part => parseInt(part, 16))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}
export function validCustomerDeviceResult(value, source = null) {
  if (!keys(value, ["schema", "scope", "requestId", "customerId", "targetHash", "requestHash", "receipt", "bindingHash",
    "source", "revision", "observedAt", "areas", "reportId"]) || value.schema !== CUSTOMER_DEVICE_RESULT_SCHEMA
    || !CUSTOMER_DEVICE_AREAS[value.source] || (source && value.source !== source)
    || !keys(value.scope, ["realmId", "storeId", "deviceId"]) || !Object.values(value.scope).every(id)
    || !id(value.requestId) || !id(value.customerId) || ![value.targetHash, value.requestHash, value.bindingHash, value.reportId].every(hash)
    || !keys(value.receipt, ["recordRevision", "serverSeq", "payloadHash"])
    || ![value.receipt.recordRevision, value.receipt.serverSeq, value.revision, value.observedAt].every(n => count(n) && n > 0)
    || !hash(value.receipt.payloadHash) || !Array.isArray(value.areas)) return false;
  const expected = CUSTOMER_DEVICE_AREAS[value.source];
  if (value.areas.length !== expected.length || new Set(value.areas.map(a => a?.area)).size !== expected.length
    || value.areas.some(a => !keys(a, ["area", "state", "processedCount", "pendingCount", "reason"])
      || !expected.includes(a.area) || !["complete", "pending"].includes(a.state)
      || !count(a.processedCount) || !count(a.pendingCount)
      || (a.state === "complete" ? a.pendingCount !== 0 || a.reason !== null
        : a.pendingCount < 1 || !CUSTOMER_DEVICE_REASONS.includes(a.reason)))) return false;
  const { reportId, ...body } = value;
  return customerDeviceResultHash(body) === reportId;
}
export function makeCustomerDeviceResult(body) {
  const result = { schema: CUSTOMER_DEVICE_RESULT_SCHEMA, ...body, reportId: customerDeviceResultHash({ schema: CUSTOMER_DEVICE_RESULT_SCHEMA, ...body }) };
  if (!validCustomerDeviceResult(result)) throw Object.assign(new Error("기기 처리 결과의 범위를 확인해주세요."), { code: "CUSTOMER_DEVICE_RESULT_INVALID" });
  return result;
}
export function customerDeviceArea(area, processedCount, pendingCount, reason = "area_unverified") {
  return { area, state: pendingCount ? "pending" : "complete", processedCount, pendingCount, reason: pendingCount ? reason : null };
}

export function checkedCustomerManagedDevices(value, request, realmId = value?.realmId) {
  if (!value || value.schema !== "customer-managed-devices-v1" || value.scope !== "confirmed_managed_devices"
    || value.realmId !== realmId || ["requestId", "customerId", "storeId", "targetHash"].some(k => value[k] !== request[k])
    || !hash(value.requestHash) || (request.requestHash != null && value.requestHash !== request.requestHash)
    || !Array.isArray(value.devices) || value.devices.length > 1000) return null;
  const seen = new Set();
  for (const device of value.devices) {
    const key = `${device?.deviceId}:${device?.bindingHash}`;
    if (!id(device?.deviceId) || !hash(device.bindingHash) || seen.has(key) || typeof device.name !== "string"
      || !Number.isFinite(Date.parse(device.knownAt)) || !Array.isArray(device.areas) || !device.areas.length) return null;
    seen.add(key);
    const nativeSource = ["pc", "windows"].includes(device.platform) ? "windows-native"
      : ["android", "foldable"].includes(device.platform) ? "android-native" : "native";
    const expected = [...CUSTOMER_DEVICE_AREAS.indexeddb.map(area => `indexeddb:${area}`),
      ...(CUSTOMER_DEVICE_AREAS[nativeSource] ?? ["unknown"]).map(area => `${nativeSource}:${area}`)];
    const actual = device.areas.map(area => `${area.source}:${area.area}`);
    if (actual.length !== expected.length || new Set(actual).size !== expected.length || expected.some(key => !actual.includes(key))) return null;
    for (const area of device.areas) {
      if (!(CUSTOMER_DEVICE_AREAS[area.source]?.includes(area.area) || area.source === "native" && area.area === "unknown")
        || !count(area.processedCount) || !count(area.pendingCount)
        || (area.state === "complete" ? area.pendingCount !== 0 || area.reason !== null || !Number.isFinite(Date.parse(area.receivedAt))
          : area.state !== "pending" || area.pendingCount < 1 || !CUSTOMER_DEVICE_REASONS.includes(area.reason))) return null;
    }
    if ((device.state === "complete") !== device.areas.every(a => a.state === "complete")) return null;
  }
  if ((value.state === "complete") !== (value.devices.length > 0 && value.devices.every(d => d.state === "complete"))) return null;
  return structuredClone(value);
}
