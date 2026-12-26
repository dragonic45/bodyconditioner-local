import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { stableHash } from "../../src/domain/customerDataRequestLedger.js";
import { hashCustomerDataRequestWorkspaceTarget } from "../../src/domain/customerDataRequestCleanup.js";
import { CUSTOMER_USE_SCHEMA, failCustomerUse as fail, validCustomerUseAck, validCustomerUseExchange,
  validateCustomerUseSelection, customerUseWorkspaceChanged, projectCustomerUseWorkspace,
  restoreCustomerUseWorkspace, activeCustomerUseTargets } from "../../src/domain/customerDataUseControl.js";
import { customerDeviceBindingHash } from "./customerDataRequestDeviceResults.js";

/** Authority metadata only. The preserved workspace remains in its original
 * store; neither the request audit nor device ACK contains health text. */
export function createCustomerDataUseControlStore(db, { realmId, now, readWorkspace }) {
  db.exec(`CREATE TABLE IF NOT EXISTS customer_use_controls (
    realm_id TEXT NOT NULL, request_id TEXT NOT NULL, store_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    revision INTEGER NOT NULL, control_json TEXT NOT NULL, PRIMARY KEY(realm_id, request_id));
    CREATE TABLE IF NOT EXISTS customer_use_events (
    realm_id TEXT NOT NULL, action_id TEXT NOT NULL, request_id TEXT NOT NULL, event_json TEXT NOT NULL,
    PRIMARY KEY(realm_id, action_id));
    CREATE TABLE IF NOT EXISTS customer_use_devices (
    realm_id TEXT NOT NULL, request_id TEXT NOT NULL, device_id TEXT NOT NULL, binding_hash TEXT NOT NULL,
    descriptor_json TEXT NOT NULL, PRIMARY KEY(realm_id, request_id, device_id, binding_hash));
    CREATE TABLE IF NOT EXISTS customer_use_acknowledgements (
    realm_id TEXT NOT NULL, request_id TEXT NOT NULL, device_id TEXT NOT NULL, binding_hash TEXT NOT NULL,
    revision INTEGER NOT NULL, authority_hash TEXT NOT NULL, received_at TEXT NOT NULL,
    PRIMARY KEY(realm_id, request_id, device_id, binding_hash, revision));`);
  const find = db.prepare("SELECT * FROM customer_use_controls WHERE realm_id=? AND request_id=?");
  const listRows = db.prepare("SELECT * FROM customer_use_controls WHERE realm_id=? AND store_id=? ORDER BY request_id");
  const findEvent = db.prepare("SELECT event_json FROM customer_use_events WHERE realm_id=? AND action_id=?");
  const stamp = () => new Date(now()).toISOString();
  const list = (storeId, customerId = null) => listRows.all(realmId, storeId).filter(row => !customerId || row.customer_id === customerId)
    .map(row => JSON.parse(row.control_json));
  function transaction(assertCurrent, work) {
    db.exec("BEGIN IMMEDIATE");
    try { assertCurrent(); const result = work(); assertCurrent(); db.exec("COMMIT"); return result; }
    catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }
  function capture(control, roster) {
    const insert = db.prepare("INSERT OR IGNORE INTO customer_use_devices VALUES (?, ?, ?, ?, ?)");
    for (const device of roster ?? []) {
      const binding = device.binding;
      if (binding?.realmId !== realmId || binding.storeId !== control.storeId) continue;
      insert.run(realmId, control.requestId, binding.deviceId, customerDeviceBindingHash(binding), canonicalizeJson({
        deviceId: binding.deviceId, name: String(device.name ?? binding.deviceId).slice(0, 120), platform: binding.platform,
        registrationState: binding.status, knownAt: stamp() }));
    }
  }
  function devices(control) {
    const rows = db.prepare("SELECT * FROM customer_use_devices WHERE realm_id=? AND request_id=? ORDER BY device_id,binding_hash")
      .all(realmId, control.requestId);
    return rows.map(row => {
      const ack = db.prepare("SELECT * FROM customer_use_acknowledgements WHERE realm_id=? AND request_id=? AND device_id=? AND binding_hash=? AND revision=?")
        .get(realmId, control.requestId, row.device_id, row.binding_hash, control.revision);
      return { ...JSON.parse(row.descriptor_json), bindingHash: row.binding_hash,
        state: ack?.authority_hash === control.authorityHash ? "applied" : "unconfirmed", receivedAt: ack?.received_at ?? null };
    });
  }
  function read(input) {
    const row = find.get(realmId, input.requestId);
    if (!row || row.store_id !== input.storeId || row.customer_id !== input.customerId) fail("CUSTOMER_USE_NOT_FOUND");
    return JSON.parse(row.control_json);
  }
  function requireHead(input) {
    const control = read(input);
    if (control.revision !== input.expectedRevision || control.authorityHash !== input.authorityHash)
      fail("CUSTOMER_USE_SUPERSEDED", "활용 상태가 바뀌었습니다. 현재 상태를 다시 확인해주세요.");
    return control;
  }
  function receive(acks, { binding, assertCurrent, roster = [] }) {
    if (!Array.isArray(acks) || acks.length > 100 || binding?.realmId !== realmId || binding.status !== "active") fail("CUSTOMER_USE_ACK_INVALID");
    const bindingHash = customerDeviceBindingHash(binding);
    return transaction(assertCurrent, () => acks.map(ack => {
      if (!validCustomerUseAck(ack) || ack.realmId !== realmId || ack.storeId !== binding.storeId
        || ack.deviceId !== binding.deviceId || ack.bindingHash !== bindingHash) fail("CUSTOMER_USE_ACK_INVALID");
      const control = read(ack);
      if (control.revision !== ack.revision || control.authorityHash !== ack.authorityHash) fail("CUSTOMER_USE_SUPERSEDED");
      capture(control, [...roster, { binding }]);
      db.prepare("INSERT OR IGNORE INTO customer_use_acknowledgements VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(realmId, control.requestId, binding.deviceId, bindingHash, control.revision, control.authorityHash, stamp());
      return { ...ack, receivedAt: db.prepare("SELECT received_at FROM customer_use_acknowledgements WHERE realm_id=? AND request_id=? AND device_id=? AND binding_hash=? AND revision=?")
        .get(realmId, control.requestId, binding.deviceId, bindingHash, control.revision).received_at };
    }));
  }
  async function exchange(input, { actor, deviceId, assertCurrent, roster = [], binding }) {
    if (!validCustomerUseExchange(input) || actor?.authenticated !== true || actor.role !== "director"
      || actor.storeId !== input.storeId || binding?.deviceId !== deviceId || binding.status !== "active") fail("CUSTOMER_USE_AUTH_REQUIRED");
    assertCurrent();
    let records = null, acknowledgements = [];
    if (input.action === "use-restrict") {
      const selection = await validateCustomerUseSelection(input.selection);
      if (selection.targets.some(target => target.storeName === "syncMeta")) fail("CUSTOMER_USE_LOCAL_SCOPE_INVALID");
      if (selection.requestedBy.actorId !== actor.id || selection.requestedBy.storeId !== actor.storeId || selection.deviceId !== deviceId)
        fail("CUSTOMER_USE_AUTH_REQUIRED");
      const existing = find.get(realmId, input.requestId);
      if (existing) {
        const current = read(input);
        if (canonicalizeJson(current.selection) !== canonicalizeJson(selection)) fail("CUSTOMER_USE_REQUEST_REUSED");
      } else {
        const workspace = readWorkspace(input.customerId);
        if (!workspace || workspace.storeId !== input.storeId) fail("CUSTOMER_USE_NOT_FOUND", "현재 PC에서 이 고객의 원 기록을 먼저 확인해주세요.");
        const before = canonicalizeJson(workspace);
        for (const target of selection.targets) {
          if (await hashCustomerDataRequestWorkspaceTarget(workspace, target) !== target.hash)
            fail("CUSTOMER_USE_TARGET_CHANGED", "선택한 건강 기록이 PC 확인본과 다릅니다. 기록을 맞춘 뒤 다시 확인해주세요.");
        }
        const time = stamp();
        const body = { schema: CUSTOMER_USE_SCHEMA, realmId, storeId: input.storeId, customerId: input.customerId,
          requestId: input.requestId, selection, revision: 1, state: "restricted", actorId: actor.id, deviceId,
          createdAt: time, updatedAt: time, confirmation: null };
        const control = { ...body, authorityHash: await stableHash(body) };
        transaction(assertCurrent, () => {
          if (find.get(realmId, input.requestId)) fail("CUSTOMER_USE_REQUEST_REUSED");
          if (canonicalizeJson(readWorkspace(input.customerId)) !== before) fail("CUSTOMER_USE_TARGET_CHANGED");
          db.prepare("INSERT INTO customer_use_controls VALUES (?, ?, ?, ?, ?, ?)")
            .run(realmId, input.requestId, input.storeId, input.customerId, 1, canonicalizeJson(control));
          db.prepare("INSERT INTO customer_use_events VALUES (?, ?, ?, ?)").run(realmId, input.requestId, input.requestId,
            canonicalizeJson({ action: "restrict", requestId: input.requestId, actorId: actor.id, deviceId,
              revision: 1, targetHash: selection.targetHash, occurredAt: time }));
          capture(control, [...roster, { binding }]);
        });
      }
    } else if (input.action === "use-resume") {
      const previous = findEvent.get(realmId, input.actionId);
      const fingerprint = canonicalizeJson({ ...input, actorId: actor.id, deviceId });
      if (previous) {
        if (JSON.parse(previous.event_json).fingerprint !== fingerprint) fail("CUSTOMER_USE_REQUEST_REUSED");
      } else {
        const control = requireHead(input), time = stamp();
        if (control.state !== "restricted" || Date.parse(input.confirmation.confirmedAt) < Date.parse(control.createdAt)
          || Date.parse(input.confirmation.confirmedAt) > Date.parse(time) + 300_000)
          fail("CUSTOMER_USE_CONFIRMATION_REQUIRED", "활용 중단 뒤 새로 확인한 고객의 의사와 확인 시각을 남겨주세요.");
        const body = { ...control, revision: control.revision + 1, state: "resumed", actorId: actor.id, deviceId,
          updatedAt: time, confirmation: structuredClone(input.confirmation) };
        delete body.authorityHash;
        const next = { ...body, authorityHash: await stableHash(body) };
        transaction(assertCurrent, () => {
          requireHead(input);
          db.prepare("UPDATE customer_use_controls SET revision=?,control_json=? WHERE realm_id=? AND request_id=?")
            .run(next.revision, canonicalizeJson(next), realmId, input.requestId);
          db.prepare("INSERT INTO customer_use_events VALUES (?, ?, ?, ?)").run(realmId, input.actionId, input.requestId,
            canonicalizeJson({ action: "resume", requestId: input.requestId, actorId: actor.id, deviceId,
              revision: next.revision, occurredAt: time, confirmation: next.confirmation, fingerprint }));
          capture(next, [...roster, { binding }]);
        });
      }
    } else if (input.action === "use-review") {
      const control = requireHead(input);
      if (control.state !== "restricted") fail("CUSTOMER_USE_NOT_RESTRICTED");
      const workspace = readWorkspace(input.customerId);
      if (!workspace || workspace.storeId !== input.storeId) fail("CUSTOMER_USE_NOT_FOUND");
      records = control.selection.targets.map(target => {
        const source = target.storeName === "customers" ? workspace.customer : workspace[target.storeName]?.find(row => row.id === target.recordId);
        return { target: { storeName: target.storeName, recordId: target.recordId, field: target.field },
          record: source ? (target.field == null ? structuredClone(source) : { id: source.id, [target.field]: structuredClone(source[target.field] ?? null) }) : null };
      });
      transaction(assertCurrent, () => {
        requireHead(input);
        db.prepare("INSERT INTO customer_use_events VALUES (?, ?, ?, ?)").run(realmId, crypto.randomUUID(), input.requestId,
          canonicalizeJson({ action: "review", requestId: input.requestId, revision: control.revision,
            actorId: actor.id, deviceId, purpose: input.purpose, occurredAt: stamp() }));
      });
    } else if (input.action === "use-ack") {
      acknowledgements = receive([input.acknowledgement], { binding, assertCurrent, roster });
    }
    assertCurrent();
    const controls = list(input.storeId, input.customerId);
    transaction(assertCurrent, () => controls.forEach(control => capture(control, [...roster, { binding }])));
    return { contractVersion: 1, realmId, storeId: input.storeId, customerId: input.customerId, requestId: input.requestId,
      controls, devices: controls.map(control => ({ requestId: control.requestId, revision: control.revision, devices: devices(control) })),
      bindingHash: customerDeviceBindingHash(binding), acknowledgements, ...(records ? { records } : {}) };
  }
  return { exchange, list, receive,
    assertOrdinaryRead(resource, storeId) {
      const name = resource.recordKind === "careRecord" ? "careRecords" : "chartSessions";
      if (activeCustomerUseTargets(list(storeId, resource.customerId)).some(target => target.storeName === name && target.recordId === resource.recordId))
        fail("CUSTOMER_USE_RESTRICTED", "활용 중단한 기록입니다. 관리자 요청 처리·보존 확인 열람을 이용해주세요.");
    },
    prepareWrite(previous, incoming) {
      const controls = list(previous?.storeId ?? incoming?.storeId, previous?.id ?? incoming?.id);
      if (!incoming?.metadata?.customerUseProjection && activeCustomerUseTargets(controls).length)
        fail("CUSTOMER_USE_PROJECTION_REQUIRED", "활용 중단 상태를 먼저 받아주세요. 대기 원문은 보존됩니다.");
      return incoming?.metadata?.customerUseProjection
        ? restoreCustomerUseWorkspace(incoming, previous, controls, { requireOriginals: true }) : incoming;
    },
    project(payload) { return projectCustomerUseWorkspace(payload, list(payload?.storeId, payload?.id)); },
    assertWrite(previous, next) {
      if (customerUseWorkspaceChanged(previous, next, list(previous?.storeId ?? next?.storeId, previous?.id ?? next?.id)))
        fail("CUSTOMER_USE_RESTRICTED", "활용 중단한 건강 기록은 일반 상담·차팅에서 수정할 수 없습니다.");
    } };
}
