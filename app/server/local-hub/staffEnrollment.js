import { randomBytes, randomUUID } from "node:crypto";
import { authorityHash } from "../headquarters/directoryAuthorityProjection.js";
import { directoryError as fail, directoryId } from "../../src/domain/headquartersDirectory.js";

const TTL_MS = 5 * 60_000;
const pinValid = value => typeof value === "string" && /^\d{6}$/.test(value);
const exact = (value, keys) => value && Object.keys(value).sort().join() === [...keys].sort().join();

// Store-PC private service. PIN/token values never enter the central request,
// renderer durable queues, customer stores, logs or directory audit records.
export function createStaffEnrollment({ db, authority, now, checkPin, hashPin, hashSecret, publicStaff, audit }) {
  db.exec(`CREATE TABLE IF NOT EXISTS staff_enrollment_approvals (
    approval_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, binding_json TEXT NOT NULL,
    target_json TEXT NOT NULL, reservation_json TEXT NOT NULL, expires_at_ms INTEGER NOT NULL,
    state TEXT NOT NULL, completion_hash TEXT, result_json TEXT
  )`);
  const rowFor = id => db.prepare("SELECT * FROM staff_enrollment_approvals WHERE approval_id = ?").get(id);
  const staffFor = id => db.prepare("SELECT * FROM staff_credentials WHERE staff_id = ?").get(id);
  const binding = (input, context) => ({ organizationId: input.organizationId, centralStoreId: input.centralStoreId,
    centralActorId: input.centralActorId, destinationId: input.destinationId, localStoreId: input.localStoreId,
    deviceId: input.deviceId, source: context.state.source, actorId: context.actor.staffId,
    actorAuthVersion: context.actor.masterStoreContext?.authorizationVersion ?? Number(staffFor(context.actor.staffId).staff_auth_version),
    ...(context.actor.masterStoreContext ? { masterSessionId: context.actor.masterStoreContext.centralSessionId } : {}) });
  function checkedRow(input, request) {
    const context = authority.enrollmentContext(input), row = rowFor(request.approvalId);
    if (!row || row.token_hash !== hashSecret("staff-enrollment-token", request.token)
      || row.binding_json !== JSON.stringify(binding(input, context))) fail("HQ_STAFF_ENROLLMENT_INVALID");
    return { row, context };
  }
  function pending(row) {
    if (row.state !== "approved") fail("HQ_STAFF_ENROLLMENT_USED");
    if (row.expires_at_ms <= now()) fail("HQ_STAFF_ENROLLMENT_EXPIRED");
  }
  function status(input) {
    const { state } = authority.enrollmentContext(input);
    return { available: true, readyAccountIds: state.staff.filter(s => s.linked && staffFor(s.staffId)).map(s => s.accountId) };
  }
  async function approve(input, request, { reserve, snapshot, assertCurrent, reauthenticate = null }) {
    if (!exact(request, ["accountId", "expectedAccountRevision", "managerPin"]) || !directoryId(request.accountId)
      || !Number.isSafeInteger(request.expectedAccountRevision) || request.expectedAccountRevision < 1 || !pinValid(request.managerPin)) fail("HQ_DIRECTORY_REQUEST_INVALID");
    request = structuredClone(request);
    const before = authority.enrollmentContext(input), previousBinding = binding(input, before);
    if (before.actor.masterStoreContext && typeof reauthenticate !== "function") fail("HQ_MASTER_LOGIN_REQUIRED");
    const checked = before.actor.masterStoreContext ? await reauthenticate(request.managerPin)
      : await checkPin(previousBinding.actorId, request.managerPin, "staff_enrollment_reauth"); request.managerPin = "";
    if (!checked.ok) fail(checked.errorCode ?? "INVALID_PIN");
    assertCurrent();
    const current = authority.enrollmentContext(input);
    if (JSON.stringify(previousBinding) !== JSON.stringify(binding(input, current))
      || checked.staffAuthVersion !== previousBinding.actorAuthVersion) fail("HQ_STAFF_ENROLLMENT_INVALID");
    const reservation = await reserve({ accountId: request.accountId, expectedAccountRevision: request.expectedAccountRevision,
      actorStaffId: current.actor.staffId, deviceId: input.deviceId, operationId: randomUUID() });
    assertCurrent();
    if (!reservation || reservation.accountId !== request.accountId || !directoryId(reservation.staffId)) fail("HQ_DIRECTORY_RECEIPT_INVALID");
    const fresh = await snapshot(); assertCurrent();
    db.exec("BEGIN IMMEDIATE");
    try {
      const context = authority.enrollmentTarget({ ...input, snapshot: fresh }, reservation);
      if (JSON.stringify(previousBinding) !== JSON.stringify(binding(input, context))
        || context.target.accountRevision !== request.expectedAccountRevision) fail("HQ_STAFF_ENROLLMENT_TARGET_CHANGED");
      const approvalId = randomUUID(), token = randomBytes(32).toString("base64url"), expiresAt = now() + TTL_MS;
      // An explicit fresh approval supersedes another unfinished approval for
      // this target on this PC; already-completed receipts remain immutable.
      for (const old of db.prepare("SELECT approval_id, target_json FROM staff_enrollment_approvals WHERE state = 'approved'").all()) {
        if (JSON.parse(old.target_json).staffId === context.target.staffId) db.prepare("UPDATE staff_enrollment_approvals SET state = 'superseded' WHERE approval_id = ?").run(old.approval_id);
      }
      db.prepare("INSERT INTO staff_enrollment_approvals VALUES (?, ?, ?, ?, ?, ?, 'approved', NULL, NULL)")
        .run(approvalId, hashSecret("staff-enrollment-token", token), JSON.stringify(previousBinding), JSON.stringify(context.target), JSON.stringify(reservation), expiresAt);
      audit({ actor: context.actor.staffId, device: input.deviceId, action: "staff_enrollment_approved", result: "ok", reason: `approval:${approvalId};target:${context.target.staffId}` });
      db.exec("COMMIT");
      return { approvalId, token, expiresAt, target: { displayName: context.target.displayName, accountId: context.target.accountId } };
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  async function complete(input, request, { snapshot, assertCurrent }) {
    if (!exact(request, ["approvalId", "token", "newPin"]) || !directoryId(request.approvalId)
      || !/^[A-Za-z0-9_-]{43}$/.test(request.token) || !pinValid(request.newPin)) fail("HQ_DIRECTORY_REQUEST_INVALID");
    request = structuredClone(request);
    const digest = hashSecret("staff-enrollment-complete", request.approvalId, request.token, request.newPin);
    const prior = () => {
      const { row } = checkedRow(input, request);
      if (row.state === "completed") {
        if (row.completion_hash !== digest) fail("HQ_STAFF_ENROLLMENT_USED");
        return JSON.parse(row.result_json);
      }
      pending(row); return null;
    };
    const receipt = prior(); if (receipt) return receipt;
    const approved = rowFor(request.approvalId), target = JSON.parse(approved.target_json), reservation = JSON.parse(approved.reservation_json);
    const pin = await hashPin(target.staffId, request.newPin); request.newPin = "";
    assertCurrent();
    const fresh = await snapshot(); assertCurrent();
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = prior(); if (existing) { db.exec("COMMIT"); return existing; }
      const context = authority.enrollmentTarget({ ...input, snapshot: fresh }, reservation);
      if (authorityHash(context.target) !== authorityHash(target)) fail("HQ_STAFF_ENROLLMENT_TARGET_CHANGED");
      const at = new Date(now()).toISOString();
      // INSERT, never UPSERT: no existing credential or author can be replaced.
      db.prepare(`INSERT INTO staff_credentials (staff_id, display_name, store_id, role, employment_state,
        pin_salt, pin_hash, pin_policy_json, staff_auth_version, failed_attempts, locked_until_ms, updated_at)
        VALUES (?, ?, ?, 'therapist', 'active', ?, ?, ?, 1, 0, NULL, ?)`)
        .run(target.staffId, target.displayName, input.localStoreId, pin.salt, pin.hash, pin.policy, at);
      authority.registerEnrollment(input, context);
      const result = { completed: true, approvalId: request.approvalId, completedAt: at, staff: publicStaff(staffFor(target.staffId)) };
      db.prepare("UPDATE staff_enrollment_approvals SET state = 'completed', completion_hash = ?, result_json = ? WHERE approval_id = ?")
        .run(digest, JSON.stringify(result), request.approvalId);
      audit({ actor: context.actor.staffId, device: input.deviceId, action: "staff_enrollment_completed", result: "ok", reason: `approval:${request.approvalId};target:${target.staffId}` });
      db.exec("COMMIT"); return result;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function cancel(input, request) {
    if (!exact(request, ["approvalId", "token"]) || !directoryId(request.approvalId)
      || !/^[A-Za-z0-9_-]{43}$/.test(request.token)) fail("HQ_DIRECTORY_REQUEST_INVALID");
    db.exec("BEGIN IMMEDIATE");
    try {
      const { row, context } = checkedRow(input, request);
      if (row.state === "completed") { db.exec("COMMIT"); return JSON.parse(row.result_json); }
      if (row.state === "approved") {
        db.prepare("UPDATE staff_enrollment_approvals SET state = 'cancelled' WHERE approval_id = ?").run(request.approvalId);
        audit({ actor: context.actor.staffId, device: input.deviceId, action: "staff_enrollment_cancelled", result: "ok", reason: `approval:${request.approvalId}` });
      }
      db.exec("COMMIT"); return { cancelled: true, approvalId: request.approvalId };
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  return { status, approve, complete, cancel };
}
