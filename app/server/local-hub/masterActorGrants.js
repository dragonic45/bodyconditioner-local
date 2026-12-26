import { randomBytes } from "node:crypto";
import { isMasterStoreActor, isMasterHeadquartersActor } from "../../src/domain/masterStoreAccess.js";

const invalid = (errorCode = "INVALID_AUTH_GRANT") => ({ ok: false, errorCode });
const iso = value => new Date(value).toISOString();
const sameDevice = (a, b) => a && b && ["realmId", "storeId", "deviceId", "status", "platform", "grantEpoch", "authorityInstanceId", "publicKeyFingerprint"]
  .every(field => a[field] === b[field]);
export const isMasterGrantId = value => /^master_(?:request|attribution)_[A-Za-z0-9_-]{43}$/.test(String(value ?? ""));

// Only the native, freshly authenticated central-account bridge may issue a
// principal. No renderer request accepts principal/proof/role data. Request
// grants are process-local; the durable table keeps hash-only attribution and
// its original central identity, never a PIN or a central bearer token.
export function createMasterActorGrants({ db, realmId, now, hashGrant, getDeviceBinding, audit }) {
  db.exec(`CREATE TABLE IF NOT EXISTS master_actor_attribution (
    grant_hash TEXT PRIMARY KEY, principal_json TEXT NOT NULL, device_json TEXT NOT NULL,
    issued_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, ended_at_ms INTEGER
  )`);
  const requests = new Map();
  const readAttribution = db.prepare("SELECT * FROM master_actor_attribution WHERE grant_hash = ?");
  const saveAttribution = db.prepare("INSERT INTO master_actor_attribution VALUES (?, ?, ?, ?, ?, NULL)");
  const endAttribution = db.prepare("UPDATE master_actor_attribution SET ended_at_ms = COALESCE(ended_at_ms, ?) WHERE grant_hash = ?");
  function projection(row, authGrantId, kind) {
    const p = row.principal;
    return { ok: true, authenticated: true, id: p.id, kind, authGrantId, realmId, deviceId: row.device.deviceId, staffId: p.id,
      displayName: p.displayName, role: "hq", storeId: p.storeId, grantEpoch: row.device.grantEpoch,
      authorizationSource: "paired-native-master-pin", masterStoreContext: p.masterStoreContext ?? null,
      masterIdentity: p.masterIdentity ?? null, issuedAt: iso(row.issuedAt), expiresAt: iso(row.expiresAt) };
  }
  function checked(row, { deviceId, staffId = null, storeId = null, requiredRoles = null } = {}) {
    if (!row || row.device.deviceId !== deviceId || row.device.realmId !== realmId
      || (staffId !== null && row.principal.id !== staffId) || (storeId !== null && row.principal.storeId !== storeId)) return invalid();
    const current = getDeviceBinding(deviceId);
    if (!sameDevice(current, row.device) || current.status !== "active" || !["pc", "windows"].includes(current.platform)) return invalid("DEVICE_SESSION_MISMATCH");
    const effective = row.principal.masterStoreContext ? "director" : "hq";
    if (Array.isArray(requiredRoles) && requiredRoles.length && !requiredRoles.includes(effective)) return invalid("ROLE_NOT_ALLOWED");
    return { ok: true };
  }
  function issue({ principal, deviceId, expiresAt, requestExpiresInMs = 10 * 60_000 }) {
    const device = getDeviceBinding(deviceId), issuedAt = now(), expiry = Number(expiresAt);
    const requestId = `master_request_${randomBytes(32).toString("base64url")}`;
    const attributionId = `master_attribution_${randomBytes(32).toString("base64url")}`;
    const actor = { ...structuredClone(principal), authenticated: true, authGrantId: attributionId };
    if (!(isMasterStoreActor(actor) || isMasterHeadquartersActor(actor)) || !device || device.status !== "active"
      || device.realmId !== realmId || device.deviceId !== deviceId || device.storeId !== actor.storeId
      || !["pc", "windows"].includes(device.platform) || !Number.isSafeInteger(expiry) || expiry <= issuedAt
      || !Number.isSafeInteger(requestExpiresInMs) || requestExpiresInMs <= 0
      || actor.masterStoreContext && (actor.masterStoreContext.realmId !== realmId || actor.masterStoreContext.deviceId !== deviceId
        || Date.parse(actor.masterStoreContext.expiresAt) !== expiry)) throw Object.assign(new Error("HQ_MASTER_PROOF_INVALID"), { code: "HQ_MASTER_PROOF_INVALID" });
    // Raw local attribution IDs are returned once and stored only as hashes.
    const { authGrantId: _secret, ...safePrincipal } = actor;
    const attributionHash = hashGrant(attributionId);
    const row = { principal: safePrincipal, device: structuredClone(device), issuedAt, expiresAt: expiry, attributionHash };
    saveAttribution.run(attributionHash, JSON.stringify(safePrincipal), JSON.stringify(device), issuedAt, expiry);
    const requestRow = { ...row, expiresAt: Math.min(expiry, issuedAt + requestExpiresInMs), centralExpiresAt: expiry };
    requests.set(hashGrant(requestId), requestRow);
    audit({ actor: actor.id, device: deviceId, action: "master_actor_login", result: "ok", reason: "central master verified on registered PC" });
    return { ok: true, requestGrant: projection(requestRow, requestId, "request"), attributionGrant: projection(row, attributionId, "attribution") };
  }
  function verifyRequest(input) {
    const row = requests.get(hashGrant(input.authGrantId)), check = checked(row, input);
    if (!check.ok) return check;
    if (row.expiresAt <= now()) return invalid("AUTH_GRANT_EXPIRED");
    return projection(row, input.authGrantId, "request");
  }
  function verifyAttribution(input) {
    const saved = readAttribution.get(hashGrant(input.authGrantId));
    if (!saved) return invalid();
    const row = { principal: JSON.parse(saved.principal_json), device: JSON.parse(saved.device_json),
      issuedAt: Number(saved.issued_at_ms), expiresAt: Number(saved.expires_at_ms) };
    const check = checked(row, input);
    if (!check.ok) return check;
    const authoredAt = Date.parse(input.createdAtClient);
    if (!Number.isFinite(authoredAt) || authoredAt < row.issuedAt || authoredAt >= row.expiresAt
      || saved.ended_at_ms !== null && authoredAt >= Number(saved.ended_at_ms)) return invalid();
    if (authoredAt > now()) return invalid("REQUEST_NOT_YET_VALID");
    return projection(row, input.authGrantId, "attribution");
  }
  function renew(authGrantId, expiresInMs) {
    const row = requests.get(hashGrant(authGrantId));
    if (!row || !Number.isSafeInteger(expiresInMs) || expiresInMs <= 0) return invalid();
    const verified = verifyRequest({ authGrantId, deviceId: row.device.deviceId, staffId: row.principal.id, storeId: row.principal.storeId });
    if (!verified.ok) return verified;
    row.expiresAt = Math.min(row.centralExpiresAt, now() + expiresInMs);
    return { ok: true, authGrant: projection(row, authGrantId, "request") };
  }
  function revoke(authGrantId, reason = "logout") {
    const key = hashGrant(authGrantId), row = requests.get(key);
    if (!row) return;
    requests.delete(key); endAttribution.run(now(), row.attributionHash);
    audit({ actor: row.principal.id, device: row.device.deviceId, action: "master_actor_logout", result: "ok", reason });
  }
  function authorDirectory() {
    const result = new Map();
    for (const row of db.prepare("SELECT principal_json FROM master_actor_attribution ORDER BY issued_at_ms").all()) {
      const p = JSON.parse(row.principal_json);
      result.set(p.id, { id: p.id, displayName: p.displayName, storeId: p.storeId, role: "hq", type: "hq_master" });
    }
    return [...result.values()];
  }
  return { issue, verifyRequest, verifyAttribution, renew, revoke, authorDirectory };
}
