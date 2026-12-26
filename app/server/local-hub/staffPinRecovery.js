import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

// A recovery approval is a short-lived, device-bound capability, not a login.
// Only its keyed digest is durable. The UI keeps the token in memory only.
export const PIN_RECOVERY_TTL_MS = 5 * 60_000;
function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function fields(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).sort().join() !== [...keys].sort().join()) {
    fail("PIN_RECOVERY_INVALID", "PIN 복구 요청을 다시 확인해 주세요.");
  }
}
function equal(a, b) {
  const left = Buffer.from(String(a)), right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}
function pin(value) {
  if (typeof value !== "string" || !/^\d{6}$/.test(value)) fail("PIN_RECOVERY_INVALID", "PIN은 숫자 6자리입니다.");
}

export function createStaffPinRecovery({ db, realmId, installationKind, now, readStaff,
  readDevice, checkPin, hashPin, hashSecret, publicStaff, audit }) {
  db.exec(`CREATE TABLE IF NOT EXISTS staff_pin_recoveries (
    approval_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, realm_id TEXT NOT NULL,
    device_id TEXT NOT NULL, device_epoch INTEGER NOT NULL, store_id TEXT NOT NULL,
    actor_staff_id TEXT NOT NULL, actor_auth_version INTEGER NOT NULL,
    target_staff_id TEXT NOT NULL, target_auth_version INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('approved','completed','cancelled','superseded')),
    completed_at_ms INTEGER, result_auth_version INTEGER, completion_hash TEXT
  )`);
  const get = db.prepare("SELECT * FROM staff_pin_recoveries WHERE approval_id = ?");
  const insert = db.prepare(`INSERT INTO staff_pin_recoveries
    (approval_id, token_hash, realm_id, device_id, device_epoch, store_id, actor_staff_id,
     actor_auth_version, target_staff_id, target_auth_version, created_at_ms, expires_at_ms, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved')`);
  const supersede = db.prepare(`UPDATE staff_pin_recoveries SET state = 'superseded'
    WHERE realm_id = ? AND target_staff_id = ? AND state = 'approved'`);
  const setPin = db.prepare(`UPDATE staff_credentials SET pin_salt = ?, pin_hash = ?, pin_policy_json = ?,
    staff_auth_version = staff_auth_version + 1, failed_attempts = 0, locked_until_ms = NULL, updated_at = ?
    WHERE staff_id = ? AND staff_auth_version = ?`);
  const applied = db.prepare(`UPDATE staff_pin_recoveries SET state = 'completed', completed_at_ms = ?,
    result_auth_version = ?, completion_hash = ? WHERE approval_id = ? AND state = 'approved'`);
  const cancelled = db.prepare("UPDATE staff_pin_recoveries SET state = 'cancelled' WHERE approval_id = ? AND state = 'approved'");

  function transaction(work) {
    db.exec("BEGIN IMMEDIATE");
    try { const value = work(); db.exec("COMMIT"); return value; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function deviceFor(deviceId) {
    const device = readDevice(deviceId);
    if (installationKind !== "store" || !device || device.realm_id !== realmId
      || device.status !== "active" || !["pc", "windows"].includes(device.platform)) {
      fail("PIN_RECOVERY_PC_REQUIRED", "등록된 매장 PC에서 복구해 주세요.");
    }
    return device;
  }
  function actors(actorId, targetId, device) {
    const actor = readStaff(actorId), target = readStaff(targetId);
    if (!actor || !target || !["director", "hq"].includes(actor.role)
      || actor.employment_state !== "active" || target.employment_state !== "active"
      || target.role !== "therapist" || actor.staff_id === target.staff_id
      || actor.store_id !== target.store_id || actor.store_id !== device.store_id) {
      fail("PIN_RECOVERY_FORBIDDEN", "같은 매장 관리자가 재직 중인 일반 직원의 복구를 승인해야 합니다.");
    }
    return { actor, target };
  }
  function readApproval(deviceId, input) {
    if (typeof input.approvalId !== "string" || typeof input.token !== "string"
      || !/^pin_recovery_[0-9a-f-]{36}$/.test(input.approvalId) || !/^[A-Za-z0-9_-]{43}$/.test(input.token)) {
      fail("PIN_RECOVERY_INVALID", "다시 관리자 승인을 받아 주세요.");
    }
    const device = deviceFor(deviceId), row = get.get(input.approvalId);
    if (!row || row.realm_id !== realmId || row.device_id !== deviceId
      || Number(row.device_epoch) !== Number(device.grant_epoch) || row.store_id !== device.store_id
      || !equal(row.token_hash, hashSecret("pin-recovery-token", input.token))) {
      fail("PIN_RECOVERY_INVALID", "다시 관리자 승인을 받아 주세요.");
    }
    return { row, device };
  }
  function assertCurrent(row, device) {
    if (row.state !== "approved") fail("PIN_RECOVERY_USED", "이미 처리되거나 취소된 승인입니다.");
    if (Number(row.expires_at_ms) <= now()) fail("PIN_RECOVERY_EXPIRED", "승인 시간이 지났습니다. 다시 승인해 주세요.");
    const value = actors(row.actor_staff_id, row.target_staff_id, device);
    if (Number(value.actor.staff_auth_version) !== Number(row.actor_auth_version)
      || Number(value.target.staff_auth_version) !== Number(row.target_auth_version)) {
      fail("PIN_RECOVERY_CHANGED", "직원 권한이나 PIN이 바뀌었습니다. 다시 승인해 주세요.");
    }
    return value;
  }
  function receipt(row) {
    return { ok: true, approvalId: row.approval_id, state: row.state, staffId: row.target_staff_id,
      approvedBy: row.actor_staff_id, completedAt: row.completed_at_ms == null ? null : new Date(Number(row.completed_at_ms)).toISOString(),
      authVersion: row.result_auth_version == null ? null : Number(row.result_auth_version) };
  }
  async function approve(deviceId, input) {
    fields(input, ["actorStaffId", "targetStaffId", "managerPin"]); pin(input.managerPin);
    if (![input.actorStaffId, input.targetStaffId].every(v => typeof v === "string" && v.length > 0 && v.length <= 256)) {
      fail("PIN_RECOVERY_INVALID", "직원을 선택해 주세요.");
    }
    const beforeDevice = deviceFor(deviceId), before = actors(input.actorStaffId, input.targetStaffId, beforeDevice);
    const checked = await checkPin(input.actorStaffId, input.managerPin, "staff_pin_recovery_reauth");
    if (!checked.ok) return checked;
    return transaction(() => {
      const device = deviceFor(deviceId), { actor, target } = actors(input.actorStaffId, input.targetStaffId, device);
      if (Number(device.grant_epoch) !== Number(beforeDevice.grant_epoch)
        || Number(actor.staff_auth_version) !== Number(checked.staffAuthVersion)
        || Number(actor.staff_auth_version) !== Number(before.actor.staff_auth_version)
        || Number(target.staff_auth_version) !== Number(before.target.staff_auth_version)) {
        fail("PIN_RECOVERY_CHANGED", "직원 정보가 바뀌었습니다. 다시 승인해 주세요.");
      }
      const approvalId = `pin_recovery_${randomUUID()}`, token = randomBytes(32).toString("base64url");
      const created = now(), expires = created + PIN_RECOVERY_TTL_MS;
      supersede.run(realmId, target.staff_id);
      insert.run(approvalId, hashSecret("pin-recovery-token", token), realmId, deviceId, device.grant_epoch,
        device.store_id, actor.staff_id, actor.staff_auth_version, target.staff_id, target.staff_auth_version, created, expires);
      audit({ actor: actor.staff_id, device: deviceId, action: "staff_pin_recovery_approved", result: "ok", reason: `target:${target.staff_id};approval:${approvalId}` });
      return { ok: true, approvalId, token, expiresAt: new Date(expires).toISOString(), target: publicStaff(target), state: "approved" };
    });
  }
  async function complete(deviceId, input) {
    fields(input, ["approvalId", "token", "newPin"]); pin(input.newPin);
    const digest = hashSecret("pin-recovery-completion", input.approvalId, input.token, input.newPin);
    function inspect() {
      const { row, device } = readApproval(deviceId, input);
      // A lost acknowledgement may be retried after expiry, but only for the
      // exact original operation; it must never apply a different PIN twice.
      if (row.state === "completed") {
        if (!equal(row.completion_hash, digest)) fail("PIN_RECOVERY_USED", "이미 다른 내용으로 처리된 승인입니다.");
        return { row, replay: true };
      }
      assertCurrent(row, device);
      return { row, replay: false };
    }
    const first = inspect();
    if (first.replay) return receipt(first.row);
    const credential = await hashPin(first.row.target_staff_id, input.newPin);
    return transaction(() => {
      const current = inspect();
      if (current.replay) return receipt(current.row);
      const { row } = current, appliedAt = now(), version = Number(row.target_auth_version) + 1;
      const result = setPin.run(credential.salt, credential.hash, credential.policy,
        new Date(appliedAt).toISOString(), row.target_staff_id, row.target_auth_version);
      if (Number(result.changes) !== 1) fail("PIN_RECOVERY_CHANGED", "직원 정보가 바뀌었습니다. 다시 승인해 주세요.");
      applied.run(appliedAt, version, digest, row.approval_id);
      db.prepare("UPDATE sessions SET consumed_at_ms = ? WHERE staff_id = ? AND consumed_at_ms IS NULL").run(appliedAt, row.target_staff_id);
      audit({ actor: row.actor_staff_id, device: deviceId, action: "staff_pin_recovery_completed", result: "ok", reason: `target:${row.target_staff_id};approval:${row.approval_id}` });
      return receipt(get.get(row.approval_id));
    });
  }
  function cancel(deviceId, input) {
    fields(input, ["approvalId", "token"]);
    return transaction(() => {
      const { row } = readApproval(deviceId, input);
      if (row.state === "approved") {
        cancelled.run(row.approval_id);
        audit({ actor: row.actor_staff_id, device: deviceId, action: "staff_pin_recovery_cancelled", result: "ok", reason: `target:${row.target_staff_id};approval:${row.approval_id}` });
      }
      return receipt(get.get(row.approval_id));
    });
  }
  return { approve, complete, cancel };
}
