import { randomUUID } from "node:crypto";
import { authorityHash } from "../headquarters/directoryAuthorityProjection.js";
import { DIRECTOR_PIN_RECOVERY_SCHEMA } from "./offlineOnly.js";
import { directorRecoveryContextHash } from "../headquarters/accountHistoryRetirement.js";
import { directoryId, directoryError as fail } from "../../src/domain/headquartersDirectory.js";

const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const pinValid = p => typeof p === "string" && /^\d{6}$/.test(p);

// Only this native store-PC module sees the new PIN. Central approval does not
// overwrite a credential; a fresh approved response + local version CAS does.
export function createLocalDirectorPinRecovery({ db, authority, now, hashPin, hashSecret, audit }) {
  db.exec(`CREATE TABLE IF NOT EXISTS director_pin_recovery_requests (
    request_id TEXT PRIMARY KEY, staff_id TEXT NOT NULL, binding_json TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL, remote_json TEXT, completion_hash TEXT, result_json TEXT,
    cancel_requested INTEGER NOT NULL DEFAULT 0
  )`);
  const rowFor = id => db.prepare("SELECT * FROM director_pin_recovery_requests WHERE request_id = ?").get(id);
  const latestFor = staffId => db.prepare("SELECT * FROM director_pin_recovery_requests WHERE staff_id = ? ORDER BY created_at_ms DESC, rowid DESC LIMIT 1").get(staffId);
  const saveRemote = (id, result) => {
    const previous = rowFor(id)?.remote_json;
    // A delayed pre-cancel response must not overwrite a newer cancellation.
    if (previous) { const saved = JSON.parse(previous);
      if (saved.state === "retired" || saved.revision > result.revision) return saved;
    }
    db.prepare("UPDATE director_pin_recovery_requests SET remote_json = ? WHERE request_id = ?").run(JSON.stringify(result), id);
    return result;
  };
  function connectionFor(context, getConnection) {
    const connection = getConnection();
    if (!connection || connection.organizationId !== context.organizationId || connection.destinationId !== context.destinationId
      || connection.client?.destinationId !== context.destinationId || !connection.storeIds?.includes(context.storeId)
      || typeof connection.client.recoverDirectorPin !== "function") fail("HQ_PIN_RECOVERY_CONNECTION_REQUIRED");
    return connection;
  }
  async function exchange(row, action, getConnection, extra = {}) {
    const context = JSON.parse(row.binding_json), connection = connectionFor(context, getConnection);
    const result = await connection.client.recoverDirectorPin({ schema: DIRECTOR_PIN_RECOVERY_SCHEMA, action,
      organizationId: context.organizationId, storeId: context.storeId, deviceId: context.source.deviceId, requestId: row.request_id, ...extra });
    if (connectionFor(context, getConnection).client !== connection.client) fail("HQ_PIN_RECOVERY_CHANGED");
    if (result?.state === "retired") {
      if (!exact(result, ["id", "state", "revision", "contextHash"]) || result.id !== row.request_id
        || result.contextHash !== directorRecoveryContextHash(context) || !Number.isSafeInteger(result.revision)
        || result.revision < 1) fail("HQ_PIN_RECOVERY_CHANGED");
      return saveRemote(row.request_id, result);
    }
    if (!result || result.id !== row.request_id || result.organizationId !== context.organizationId || result.storeId !== context.storeId
      || result.staffId !== context.staffId || result.accountId !== context.accountId || result.localAuthVersion !== context.localAuthVersion
      || result.accountRevision !== context.accountRevision || result.authorizationVersion !== context.authorizationVersion
      || result.linkRevision !== context.linkRevision || authorityHash(result.source) !== authorityHash(context.source)
      || !["pending", "approved", "rejected", "cancelled", "completed"].includes(result.state) || !Number.isSafeInteger(result.expiresAt)
      || !Number.isSafeInteger(result.revision) || result.revision < 1) fail("HQ_PIN_RECOVERY_CHANGED");
    return saveRemote(row.request_id, result);
  }
  function current(row, input) {
    const context = authority.directorRecoveryContext(input, row.staff_id);
    if (authorityHash(context) !== authorityHash(JSON.parse(row.binding_json))) fail("HQ_PIN_RECOVERY_CHANGED");
    return context;
  }
  const display = result => result.state === "retired" ? { requestId: result.id, state: "retired", expired: false }
    : ({ requestId: result.id, state: result.state, expired: result.expiresAt <= now(), expiresAt: result.expiresAt, displayName: result.displayName,
      ...(result.recoveryEmail ? { recoveryEmail: result.recoveryEmail, emailChallenge: result.emailChallenge ?? null } : {}),
      ...(result.emailChallenge ? { emailChallenge: result.emailChallenge } : {}),
      ...(result.emailApproval ? { verificationMethod: "email" } : {}) });
  async function acknowledge(row, getConnection) {
    const result = JSON.parse(row.result_json);
    try { const reply = await exchange(row, "completed", getConnection, { resultAuthVersion: result.authVersion });
      return { ...result, headquartersNotified: reply.state !== "retired", ...(reply.state === "retired" ? { headquartersHistoryRetired: true } : {}) }; }
    catch { return { ...result, headquartersNotified: false }; }
  }
  async function dispatch(mode, input, request, getConnection) {
    const fields = { status: ["staffId"], request: ["staffId"], cancel: ["staffId", "requestId"], complete: ["staffId", "requestId", "newPin"],
      "email-preview": ["staffId", "requestId"], "email-send": ["staffId", "requestId"], "email-verify": ["staffId", "requestId", "challengeId", "code"] }[mode];
    if (!fields || !exact(request, fields) || typeof request.staffId !== "string" || !request.staffId || request.staffId.length > 256
      || Object.hasOwn(request, "requestId") && !directoryId(request.requestId) || mode === "complete" && !pinValid(request.newPin)
      || mode === "email-verify" && (!directoryId(request.challengeId) || !pinValid(request.code))) fail("HQ_PIN_RECOVERY_INVALID");
    request = structuredClone(request);
    const context = authority.directorRecoveryContext(input, request.staffId);
    connectionFor(context, getConnection);
    let row = request.requestId ? rowFor(request.requestId) : latestFor(request.staffId);
    if (row) {
      const previous = JSON.parse(row.binding_json);
      if (row.staff_id !== request.staffId || ["organizationId", "storeId", "accountId", "destinationId"].some(field => previous[field] !== context[field])
        || authorityHash(previous.source) !== authorityHash(context.source)) fail("HQ_PIN_RECOVERY_CHANGED");
    }
    const digest = mode === "complete" && hashSecret("director-pin-completion", request.requestId, request.newPin);
    if (row?.result_json && mode !== "request") {
      if (mode === "complete" && row.completion_hash !== digest) fail("HQ_PIN_RECOVERY_USED");
      return acknowledge(row, getConnection);
    }
    if (mode === "request") {
      const prior = row?.remote_json && JSON.parse(row.remote_json);
      if (!row || row.result_json || prior && (["cancelled", "rejected", "completed", "retired"].includes(prior.state) || prior.expiresAt <= now())) {
        const id = randomUUID();
        db.prepare("INSERT INTO director_pin_recovery_requests (request_id, staff_id, binding_json, created_at_ms) VALUES (?, ?, ?, ?)")
          .run(id, request.staffId, JSON.stringify(context), now());
        row = rowFor(id);
      }
      current(row, input);
      return display(await exchange(row, "request", getConnection, { staffId: context.staffId, localAuthVersion: context.localAuthVersion }));
    }
    if (!row) { if (mode === "status") return { state: "none" }; fail("HQ_PIN_RECOVERY_NOT_FOUND"); }
    if (mode === "cancel" || mode === "status" && row.cancel_requested) {
      db.prepare("UPDATE director_pin_recovery_requests SET cancel_requested = 1 WHERE request_id = ?").run(row.request_id);
      return display(await exchange(row, "cancel", getConnection));
    }
    if (mode === "status") {
      if (authorityHash(context) !== authorityHash(JSON.parse(row.binding_json))) return { state: "changed", requestId: row.request_id };
      // Retry the exact prepared request if the initial response was lost.
      return display(await exchange(row, row.remote_json ? "status" : "request", getConnection,
        row.remote_json ? {} : { staffId: context.staffId, localAuthVersion: context.localAuthVersion }));
    }
    current(row, input);
    if (row.cancel_requested) fail("HQ_PIN_RECOVERY_USED");
    if (mode.startsWith("email-")) {
      try { return display(await exchange(row, mode.replace("email-", "email."), getConnection,
        mode === "email-verify" ? { challengeId: request.challengeId, code: request.code } : {})); }
      finally { request.code = ""; }
    }
    const approved = result => {
      if (rowFor(row.request_id)?.cancel_requested) fail("HQ_PIN_RECOVERY_USED");
      if (result.state !== "approved") fail("HQ_PIN_RECOVERY_NOT_APPROVED");
      if (result.expiresAt <= now()) fail("HQ_PIN_RECOVERY_EXPIRED");
    };
    const completedMeanwhile = () => {
      const latest = rowFor(row.request_id);
      if (!latest.result_json) return null;
      if (latest.completion_hash !== digest) fail("HQ_PIN_RECOVERY_USED");
      return latest;
    };
    const initialApproval = await exchange(row, "status", getConnection);
    const alreadyApplied = completedMeanwhile(); if (alreadyApplied) return acknowledge(alreadyApplied, getConnection);
    approved(initialApproval);
    const pin = await hashPin(request.staffId, request.newPin); request.newPin = "";
    // Recheck HQ revocation/target/expiry after the asynchronous KDF.
    const authorization = await exchange(row, "status", getConnection);
    const afterHash = completedMeanwhile(); if (afterHash) return acknowledge(afterHash, getConnection);
    approved(authorization);
    db.exec("BEGIN IMMEDIATE");
    try {
      row = rowFor(row.request_id);
      if (row.result_json) {
        if (row.completion_hash !== digest) fail("HQ_PIN_RECOVERY_USED");
        db.exec("COMMIT"); return acknowledge(row, getConnection);
      }
      if (row.cancel_requested) fail("HQ_PIN_RECOVERY_USED");
      current(row, input); approved(authorization);
      const at = new Date(now()).toISOString(), nextVersion = context.localAuthVersion + 1;
      const changed = db.prepare(`UPDATE staff_credentials SET pin_salt = ?, pin_hash = ?, pin_policy_json = ?, staff_auth_version = ?,
        failed_attempts = 0, locked_until_ms = NULL, updated_at = ? WHERE staff_id = ? AND staff_auth_version = ? AND role = 'director' AND employment_state = 'active'`)
        .run(pin.salt, pin.hash, pin.policy, nextVersion, at, request.staffId, context.localAuthVersion);
      if (changed.changes !== 1) fail("HQ_PIN_RECOVERY_CHANGED");
      db.prepare("UPDATE sessions SET consumed_at_ms = ? WHERE staff_id = ? AND consumed_at_ms IS NULL").run(now(), request.staffId);
      const result = { state: "completed", requestId: row.request_id, staffId: request.staffId, authVersion: nextVersion, completedAt: at };
      db.prepare("UPDATE director_pin_recovery_requests SET completion_hash = ?, result_json = ? WHERE request_id = ?")
        .run(digest, JSON.stringify(result), row.request_id);
      audit({ actor: request.staffId, device: input.deviceId, action: "director_pin_recovery_completed", result: "ok",
        reason: `request:${row.request_id};${authorization.emailApproval ? "verification:email" : `hq:${authorization.approvedBy}`}` });
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    return acknowledge(rowFor(row.request_id), getConnection);
  }
  return { dispatch };
}
