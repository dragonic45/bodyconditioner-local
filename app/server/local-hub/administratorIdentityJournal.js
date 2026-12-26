import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { directoryError as fail } from "../../src/domain/headquartersDirectory.js";

const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const parse = value => value ? JSON.parse(value) : null;
const safeJson = value => {
  const text = JSON.stringify(value);
  if (!text || text.length > 96 * 1024 || /"(?:password|centralPassword|currentPassword|newPassword|newPin|pin|sessionToken|subjectKey|verifiedEvidence)"\s*:/u.test(text)) fail("HQ_ADMIN_IDENTITY_LOCAL_INVALID");
  return text;
};

// The renderer never calls this object. The desktop bridge supplies verified
// source/account bindings and fresh central results. Secret values never enter
// this journal; only the Windows-protected candidate reference is durable.
export function createAdministratorIdentityJournal({ db, localContext, hashPin, hashSecret, now, audit }) {
  db.exec(`CREATE TABLE IF NOT EXISTS administrator_identity_bindings (
    local_staff_id TEXT PRIMARY KEY, value_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS administrator_identity_requests (
    request_id TEXT PRIMARY KEY, local_staff_id TEXT, purpose TEXT NOT NULL, binding_json TEXT NOT NULL,
    prepare_json TEXT NOT NULL, candidate_json TEXT, credential_pointer_snapshot_json TEXT, remote_json TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0,
    pin_completion_hash TEXT, local_result_json TEXT, credential_result_json TEXT, ack_json TEXT, created_at_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS administrator_credential_pointers (
    local_staff_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, value_json TEXT NOT NULL
  )`);
  if (!db.prepare("PRAGMA table_info(administrator_identity_requests)").all().some(column => column.name === "credential_pointer_snapshot_json")) {
    db.exec("ALTER TABLE administrator_identity_requests ADD COLUMN credential_pointer_snapshot_json TEXT");
  }
  const raw = id => db.prepare("SELECT * FROM administrator_identity_requests WHERE request_id = ?").get(id);
  const decoded = row => row ? { requestId: row.request_id, purpose: row.purpose, localStaffId: row.local_staff_id,
    binding: parse(row.binding_json), prepare: parse(row.prepare_json), candidate: parse(row.candidate_json), remote: parse(row.remote_json),
    credentialPointerSnapshot: parse(row.credential_pointer_snapshot_json),
    cancelRequested: row.cancel_requested === 1, localResult: parse(row.local_result_json), credentialResult: parse(row.credential_result_json), ack: parse(row.ack_json) } : null;
  const get = id => decoded(raw(id));
  const bindingFor = staffId => parse(db.prepare("SELECT value_json FROM administrator_identity_bindings WHERE local_staff_id = ?").get(staffId)?.value_json);
  const pointerFor = staffId => parse(db.prepare("SELECT value_json FROM administrator_credential_pointers WHERE local_staff_id = ?").get(staffId)?.value_json);
  const assertLocal = (binding, { allowApplied = false, localResult = null } = {}) => {
    const current = localContext({ deviceId: binding.local.source.deviceId, localStoreId: binding.local.source.localStoreId, staffId: binding.local.staff?.id ?? null });
    const expected = structuredClone(binding.local);
    if (allowApplied && localResult && expected.staff) expected.staff.authVersion = localResult.authVersion;
    if (!same(current, expected)) fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
    return current;
  };
  return {
    get, bindingFor, pointerFor,
    latest(purpose, staffId = null) { return decoded(db.prepare(`SELECT * FROM administrator_identity_requests
      WHERE purpose = ? AND local_staff_id IS ? ORDER BY created_at_ms DESC, rowid DESC LIMIT 1`).get(purpose, staffId)); },
    bind(value) {
      assertLocal(value); const id = value.local.staff?.id;
      if (!id || value.account?.role !== value.local.staff.role || !value.account.id || !value.organizationId || !value.destinationId
        || !["directory_staff_link", "initial_owner_receipt", "current_central_login", "manager_password_approval"].includes(value.proof?.kind)) fail("HQ_ADMIN_IDENTITY_BINDING_REQUIRED");
      const prior = bindingFor(id);
      if (prior && (prior.account.id !== value.account.id || prior.organizationId !== value.organizationId || prior.destinationId !== value.destinationId
        || !same(prior.local.source, value.local.source))) fail("HQ_ADMIN_IDENTITY_BINDING_CHANGED");
      db.prepare(`INSERT INTO administrator_identity_bindings(local_staff_id,value_json) VALUES (?,?)
        ON CONFLICT(local_staff_id) DO UPDATE SET value_json=excluded.value_json`).run(id, safeJson(value));
      return structuredClone(value);
    },
    prepare({ requestId, purpose, binding, prepare, candidate = null }) {
      db.exec("BEGIN IMMEDIATE");
      try {
        assertLocal(binding); const prior = get(requestId);
        if (prior) {
          if (!same(prior.binding, binding) || !same(prior.prepare, prepare) || !same(prior.candidate, candidate)) fail("HQ_ADMIN_IDENTITY_RECOVERY_REUSED");
          db.exec("COMMIT"); return prior;
        }
        const pointer = candidate ? pointerFor(binding.local.staff?.id ?? null) : null;
        if (pointer && (pointer.accountId !== binding.account.id || !same(pointer.source, binding.local.source))) fail("HQ_ADMIN_CREDENTIAL_POINTER_CHANGED");
        // The PC may lag behind the server after recovery elsewhere. Capture
        // its exact current pointer, including absence, without assuming that
        // its version equals the server's expected credential version.
        db.prepare(`INSERT INTO administrator_identity_requests(request_id,local_staff_id,purpose,binding_json,prepare_json,candidate_json,credential_pointer_snapshot_json,created_at_ms)
          VALUES (?,?,?,?,?,?,?,?)`).run(requestId, binding.local.staff?.id ?? null, purpose, safeJson(binding), safeJson(prepare), candidate ? safeJson(candidate) : null,
            candidate ? safeJson({ pointer }) : null, now());
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
      return get(requestId);
    },
    assertCurrent(record, options = {}) {
      const row = get(record.requestId);
      if (!row || !same(record.binding, row.binding) || !same(record.prepare, row.prepare)) fail("HQ_ADMIN_IDENTITY_RECOVERY_REUSED");
      return assertLocal(row.binding, { allowApplied: true, localResult: row.localResult, ...options });
    },
    remote(requestId, value) {
      const record = get(requestId); if (!record) fail("HQ_ADMIN_IDENTITY_RECOVERY_NOT_FOUND");
      if (record.remote && record.remote.revision > value.revision) return record;
      if (record.remote && record.remote.revision === value.revision && !same(record.remote, value)) fail("HQ_ADMIN_IDENTITY_RESPONSE_CHANGED");
      db.prepare("UPDATE administrator_identity_requests SET remote_json = ? WHERE request_id = ?").run(safeJson(value), requestId);
      return get(requestId);
    },
    cancel(requestId) {
      const record = get(requestId); if (!record || record.localResult || record.credentialResult || record.remote?.state === "completed") fail("HQ_ADMIN_IDENTITY_ALREADY_COMPLETED");
      db.prepare("UPDATE administrator_identity_requests SET cancel_requested = 1 WHERE request_id = ?").run(requestId); return get(requestId);
    },
    acknowledge(requestId, value) {
      db.prepare("UPDATE administrator_identity_requests SET ack_json = ? WHERE request_id = ?").run(safeJson(value), requestId); return get(requestId);
    },
    promoteCredential(record, result) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = get(record.requestId);
        if (!row || !same(row.binding, record.binding) || !same(row.candidate, record.candidate) || !same(row.prepare, record.prepare)) fail("HQ_ADMIN_IDENTITY_RECOVERY_REUSED");
        assertLocal(row.binding, { allowApplied: true, localResult: row.localResult });
        const account = row.binding.account;
        if (!row.candidate || row.cancelRequested || row.remote?.state !== "completed" || result.accountId !== account.id
          || result.credentialVersion !== row.candidate.binding.expectedCredentialVersion + 1 || result.credentialState !== "completed") fail("HQ_ADMIN_CREDENTIAL_RESULT_INVALID");
        if (row.credentialResult) { db.exec("COMMIT"); return row; }
        const old = pointerFor(row.localStaffId), snapshot = row.credentialPointerSnapshot;
        if (!snapshot || !Object.hasOwn(snapshot, "pointer") || !same(old, snapshot.pointer)
          || old && (old.accountId !== account.id || !same(old.source, row.binding.local.source))) fail("HQ_ADMIN_CREDENTIAL_POINTER_CHANGED");
        const value = { accountId: account.id, credentialVersion: result.credentialVersion, authorizationVersion: result.authorizationVersion,
          requestId: row.requestId, candidate: row.candidate, source: row.binding.local.source };
        db.prepare(`INSERT INTO administrator_credential_pointers(local_staff_id,account_id,value_json) VALUES (?,?,?)
          ON CONFLICT(local_staff_id) DO UPDATE SET account_id=excluded.account_id,value_json=excluded.value_json`).run(row.localStaffId, account.id, safeJson(value));
        db.prepare("UPDATE administrator_identity_requests SET credential_result_json = ? WHERE request_id = ?").run(safeJson(value), row.requestId);
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
      return get(record.requestId);
    },
    async applyLocalPin(record, newPin, { refresh, assertCurrent }) {
      if (record.purpose !== "reset_local_pin" || typeof newPin !== "string" || !/^\d{6}$/.test(newPin)) fail("HQ_ADMIN_IDENTITY_PIN_INVALID");
      const completionHash = hashSecret("administrator-identity-pin", record.requestId, newPin);
      let saved = raw(record.requestId);
      if (saved?.local_result_json) {
        if (saved.pin_completion_hash !== completionHash) fail("HQ_ADMIN_IDENTITY_RECOVERY_REUSED");
        return get(record.requestId);
      }
      const approved = value => {
        const target = record.prepare.target, result = value?.result;
        if (value?.state !== "approved" || result?.localPinState !== "approved" || result.accountId !== target.accountId || result.role !== target.role
          || result.staffId !== target.staffId || result.storeId !== target.storeId || result.realmId !== target.realmId || result.deviceId !== target.deviceId
          || result.localAuthVersion !== target.localAuthVersion || !/^[a-f0-9]{64}$/.test(result.approvalHash ?? "")
          || !Number.isFinite(Date.parse(result.expiresAt)) || Date.parse(result.expiresAt) <= now()) fail("HQ_ADMIN_IDENTITY_PIN_NOT_APPROVED");
      };
      assertCurrent(); approved((await refresh()).remote); assertCurrent();
      const pin = await hashPin(record.localStaffId, newPin); newPin = "";
      const fresh = await refresh(); assertCurrent(); approved(fresh.remote);
      db.exec("BEGIN IMMEDIATE");
      try {
        saved = raw(record.requestId);
        if (saved.local_result_json) {
          if (saved.pin_completion_hash !== completionHash) fail("HQ_ADMIN_IDENTITY_RECOVERY_REUSED");
          db.exec("COMMIT"); return get(record.requestId);
        }
        if (saved.cancel_requested) fail("HQ_ADMIN_IDENTITY_CANCELLED");
        assertLocal(record.binding); approved(fresh.remote); assertCurrent();
        const staff = record.binding.local.staff, at = new Date(now()).toISOString(), nextVersion = staff.authVersion + 1;
        const changed = db.prepare(`UPDATE staff_credentials SET pin_salt=?,pin_hash=?,pin_policy_json=?,staff_auth_version=?,failed_attempts=0,locked_until_ms=NULL,updated_at=?
          WHERE staff_id=? AND staff_auth_version=? AND role=? AND employment_state='active' AND store_id=?`).run(pin.salt,pin.hash,pin.policy,nextVersion,at,staff.id,staff.authVersion,staff.role,record.binding.local.source.localStoreId);
        if (changed.changes !== 1) fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
        db.prepare("UPDATE sessions SET consumed_at_ms=? WHERE staff_id=? AND consumed_at_ms IS NULL").run(now(),staff.id);
        const result = { applied: true, staffId: staff.id, role: staff.role, authVersion: nextVersion, approvalHash: fresh.remote.result.approvalHash, completedAt: at };
        db.prepare("UPDATE administrator_identity_requests SET pin_completion_hash=?,local_result_json=? WHERE request_id=?").run(completionHash,safeJson(result),record.requestId);
        audit({ actor: staff.id, device: record.binding.local.source.deviceId, action: "administrator_identity_pin_recovery", result: "ok", reason: `request:${record.requestId};account:${record.binding.account.id}` });
        db.exec("COMMIT"); return get(record.requestId);
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  };
}
