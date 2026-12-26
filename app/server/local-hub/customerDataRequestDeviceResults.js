import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { CUSTOMER_DEVICE_AREAS, customerDeviceResultHash, validCustomerDeviceResult } from "../../src/domain/customerDataRequestDeviceResults.js";

const fail = code => { throw Object.assign(new Error("기기 처리 결과의 요청·기기·회차를 확인하지 못했습니다."), { code, statusCode: 409 }); };
export const customerDeviceBindingHash = binding => customerDeviceResultHash(binding);

/** Same PC database and transaction as the request. No customer bodies enter
 * this ledger; registration snapshots and acknowledgements are append-only. */
export function createCustomerDeviceResultStore(db, { realmId, now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS customer_request_devices (
    realm_id TEXT NOT NULL, request_id TEXT NOT NULL, device_id TEXT NOT NULL, binding_hash TEXT NOT NULL,
    descriptor_json TEXT NOT NULL, known_at TEXT NOT NULL,
    PRIMARY KEY (realm_id, request_id, device_id, binding_hash));
    CREATE TABLE IF NOT EXISTS customer_request_device_results (
    realm_id TEXT NOT NULL, request_id TEXT NOT NULL, device_id TEXT NOT NULL, binding_hash TEXT NOT NULL,
    source TEXT NOT NULL, revision INTEGER NOT NULL, report_id TEXT NOT NULL, report_json TEXT NOT NULL, received_at TEXT NOT NULL,
    PRIMARY KEY (realm_id, request_id, device_id, binding_hash, source, revision));`);
  const insertDevice = db.prepare("INSERT OR IGNORE INTO customer_request_devices VALUES (?, ?, ?, ?, ?, ?)");
  const devices = db.prepare("SELECT * FROM customer_request_devices WHERE realm_id=? AND request_id=? ORDER BY known_at, device_id, binding_hash");
  const latest = db.prepare(`SELECT * FROM customer_request_device_results WHERE realm_id=? AND request_id=? AND device_id=? AND binding_hash=? AND source=? ORDER BY revision DESC LIMIT 1`);
  const insert = db.prepare("INSERT INTO customer_request_device_results VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const request = db.prepare("SELECT * FROM customer_data_request_receipts WHERE realm_id=? AND request_id=?");
  const stamp = () => new Date(now()).toISOString();
  function capture(requestId, roster) {
    for (const device of roster ?? []) {
      if (!device?.binding || device.binding.realmId !== realmId) fail("CUSTOMER_DEVICE_BINDING_INVALID");
      const descriptor = { deviceId: device.binding.deviceId, name: String(device.name ?? device.binding.deviceId).slice(0, 120),
        platform: device.binding.platform, registrationState: device.binding.status, binding: device.binding };
      insertDevice.run(realmId, requestId, descriptor.deviceId, customerDeviceBindingHash(device.binding), canonicalizeJson(descriptor), stamp());
    }
  }
  function receive(reports, { binding, assertCurrent, allowedSources, roster = [] }) {
    if (!Array.isArray(reports) || reports.length > 100 || binding?.realmId !== realmId || binding.status !== "active") fail("CUSTOMER_DEVICE_RESULT_INVALID");
    const bindingHash = customerDeviceBindingHash(binding), acknowledgements = [];
    db.exec("BEGIN IMMEDIATE");
    try {
      assertCurrent();
      for (const report of reports) {
        if (!validCustomerDeviceResult(report) || !allowedSources.includes(report.source)
          || report.scope.realmId !== realmId || report.scope.storeId !== binding.storeId || report.scope.deviceId !== binding.deviceId
          || report.bindingHash !== bindingHash) fail("CUSTOMER_DEVICE_RESULT_BINDING_MISMATCH");
        const row = request.get(realmId, report.requestId), manifest = row && JSON.parse(row.request_fingerprint);
        if (!row || row.store_id !== binding.storeId || row.customer_id !== report.customerId
          || row.target_hash !== report.targetHash || manifest.requestHash !== report.requestHash
          || Number(row.record_revision) !== report.receipt.recordRevision || Number(row.server_seq) !== report.receipt.serverSeq
          || row.payload_hash !== report.receipt.payloadHash) fail("CUSTOMER_DEVICE_RESULT_REQUEST_MISMATCH");
        if (report.source === "indexeddb") {
          const area = report.areas.find(a => a.area === "records");
          if (area.processedCount + area.pendingCount !== manifest.targets.length) fail("CUSTOMER_DEVICE_RESULT_COVERAGE_MISMATCH");
        }
        const previous = latest.get(realmId, report.requestId, binding.deviceId, bindingHash, report.source);
        if (previous && (report.revision < Number(previous.revision)
          || (report.revision === Number(previous.revision) && previous.report_id !== report.reportId))) fail("CUSTOMER_DEVICE_RESULT_SUPERSEDED");
        capture(report.requestId, roster.filter(d => d.binding.storeId === binding.storeId));
        capture(report.requestId, [{ binding, name: roster.find(d => d.binding.deviceId === binding.deviceId)?.name }]);
        const receivedAt = previous?.report_id === report.reportId ? previous.received_at : stamp();
        if (!previous || report.revision > Number(previous.revision)) insert.run(realmId, report.requestId, binding.deviceId,
          bindingHash, report.source, report.revision, report.reportId, canonicalizeJson(report), receivedAt);
        acknowledgements.push({ schema: "customer-managed-device-ack-v1", reportId: report.reportId, requestId: report.requestId,
          deviceId: binding.deviceId, bindingHash, source: report.source, revision: report.revision, receivedAt });
      }
      assertCurrent(); db.exec("COMMIT"); return acknowledgements;
    } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }
  function summary(requestId) {
    const row = request.get(realmId, requestId);
    if (!row) return null;
    const manifest = JSON.parse(row.request_fingerprint);
    const rows = devices.all(realmId, requestId).map(row => {
      const descriptor = JSON.parse(row.descriptor_json);
      const nativeSource = ["pc", "windows"].includes(descriptor.platform) ? "windows-native"
        : ["android", "foldable"].includes(descriptor.platform) ? "android-native" : null;
      const sources = ["indexeddb", nativeSource].filter(Boolean);
      const reports = sources.map(source => latest.get(realmId, requestId, descriptor.deviceId, row.binding_hash, source));
      const areas = sources.flatMap((source, index) => {
        const report = reports[index] && JSON.parse(reports[index].report_json);
        return CUSTOMER_DEVICE_AREAS[source].map(area => ({ source, ...(report?.areas.find(a => a.area === area)
          ?? { area, state: "pending", processedCount: 0, pendingCount: 1,
            reason: descriptor.registrationState === "active" ? "not_reported" : "device_unavailable" }),
          receivedAt: reports[index]?.received_at ?? null }));
      });
      if (!nativeSource) areas.push({ source: "native", area: "unknown", state: "pending", processedCount: 0, pendingCount: 1, reason: "area_unverified", receivedAt: null });
      return { deviceId: descriptor.deviceId, name: descriptor.name, platform: descriptor.platform,
        bindingHash: row.binding_hash, knownAt: row.known_at, registrationState: descriptor.registrationState,
        state: areas.every(a => a.state === "complete") ? "complete" : "pending", areas };
    });
    return { schema: "customer-managed-devices-v1", scope: "confirmed_managed_devices", realmId, requestId,
      storeId: row.store_id, customerId: row.customer_id, targetHash: row.target_hash, requestHash: manifest.requestHash,
      state: rows.length && rows.every(d => d.state === "complete") ? "complete" : "pending", devices: rows };
  }
  function nextNativeRevision(requestId, binding) {
    const previous = latest.get(realmId, requestId, binding.deviceId, customerDeviceBindingHash(binding), "windows-native");
    return Math.max(Date.now(), Number(previous?.revision ?? 0) + 1);
  }
  return { capture, receive, summary, nextNativeRevision };
}
