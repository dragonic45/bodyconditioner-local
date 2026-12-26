import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { getStaffWorkRole, isMasterStoreActor } from "../../src/domain/masterStoreAccess.js";
import { CLOSE_REQUEST_PATH, CLOSE_REQUEST_MAX_BYTES, CLOSE_REQUEST_PAGE_SIZE, validCloseRequestExchange } from "../../src/domain/closeRequestProtocol.js";

const fail = code => { throw Object.assign(new Error(code), { code, statusCode: 409 }); };
const checked = result => { if (!result?.ok) fail(result?.errorCode ?? "CLOSE_REQUEST_AUTH_REQUIRED"); return result; };
const roles = ["therapist", "director", "hq"];
const hashOf = value => `sha256:${createHash("sha256").update(canonicalizeJson(value)).digest("base64url")}`;

export function createCloseRequestService({ hub, securityStore, databasePath = ":memory:" }) {
  if (!hub?.realmId || hub.realmId !== securityStore?.realmId) throw new TypeError("CLOSE_REQUEST_AUTHORITY_REQUIRED");
  const db = new DatabaseSync(databasePath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS close_request_events(sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE, store_id TEXT NOT NULL, owner_id TEXT NOT NULL, request_id TEXT NOT NULL,
      kind TEXT NOT NULL, value TEXT NOT NULL, hash TEXT NOT NULL, received_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS close_requests_scope ON close_request_events(store_id, owner_id, sequence);
    CREATE UNIQUE INDEX IF NOT EXISTS close_request_single_review ON close_request_events(request_id) WHERE kind='review';`);
  function current(body) {
    const device = securityStore.getDeviceAuthorizationBinding(body.deviceId);
    if (!device || device.realmId !== hub.realmId || device.storeId !== body.storeId || device.status !== "active") fail("DEVICE_SESSION_MISMATCH");
    const grant = checked(securityStore.verifyAuthGrant({ authGrantId: body.requestAuthGrantId,
      deviceId: body.deviceId, staffId: body.requestActorId, storeId: body.storeId, requiredRoles: roles }));
    return { device, actorId: grant.staffId, role: grant.role, workRole: getStaffWorkRole(grant) };
  }
  function store(op, body, device) {
    const hash = hashOf(op);
    if (op.deviceId !== body.deviceId || op.realmId !== hub.realmId) fail("CLOSE_REQUEST_AUTHOR_REQUIRED");
    const old = db.prepare("SELECT * FROM close_request_events WHERE id=?").get(op.id);
    if (old) {
      if (old.store_id !== body.storeId || old.hash !== hash) fail("CLOSE_REQUEST_ID_REUSED");
      return { id: op.id, hash, state: "accepted", sequence: old.sequence, receivedAt: old.received_at };
    }
    const proof = { deviceId: body.deviceId, staffId: op.author.id, storeId: body.storeId, createdAtClient: op.authoredAt };
    const author = checked(op.author.authorizationId.startsWith("offline_author_")
      ? securityStore.verifyOfflineAuthorEntitlement({ ...proof, offlineAuthorizationId: op.author.authorizationId })
      : securityStore.verifyAttributionGrant({ ...proof, authGrantId: op.author.authorizationId, requiredRoles: null }));
    if (!roles.includes(author.role) || author.role !== op.author.role) fail("ROLE_NOT_ALLOWED");
    if ((op.author.capacity === "hq_master") !== isMasterStoreActor(author)) fail("ROLE_NOT_ALLOWED");
    let ownerId = op.author.id;
    if (op.kind === "review") {
      if (getStaffWorkRole(author) !== "director" || !["windows", "pc"].includes(device.platform)) fail("CLOSE_REQUEST_PC_MANAGER_REQUIRED");
      const original = db.prepare("SELECT * FROM close_request_events WHERE id=? AND kind='request'").get(op.requestId);
      if (!original) fail("CLOSE_REQUEST_NOT_RECEIVED");
      if (original.store_id !== body.storeId || JSON.parse(original.value).businessDate !== op.businessDate) fail("CLOSE_REQUEST_SCOPE_MISMATCH");
      if (db.prepare("SELECT id FROM close_request_events WHERE request_id=? AND kind='review'").get(op.requestId)) fail("CLOSE_REQUEST_ALREADY_REVIEWED");
      ownerId = original.owner_id;
    }
    const receivedAt = new Date().toISOString();
    const inserted = db.prepare("INSERT INTO close_request_events(id,store_id,owner_id,request_id,kind,value,hash,received_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(op.id, body.storeId, ownerId, op.kind === "request" ? op.id : op.requestId, op.kind, JSON.stringify(op), hash, receivedAt);
    return { id: op.id, hash, state: "accepted", sequence: Number(inserted.lastInsertRowid), receivedAt };
  }
  return { realmId: hub.realmId, async handle(signedRequest) {
    const body = signedRequest?.body;
    if (signedRequest?.method !== "POST" || signedRequest.path !== CLOSE_REQUEST_PATH || body?.contractVersion !== 1
      || body.realmId !== hub.realmId || body.syntheticDataOnly !== true || body.realCustomerDataAllowed !== false
      || !validCloseRequestExchange(body.request) || body.request.storeId !== body.storeId) fail("INVALID_CLOSE_REQUEST");
    if (Buffer.byteLength(canonicalizeJson(body)) > CLOSE_REQUEST_MAX_BYTES) fail("CLOSE_REQUEST_TOO_LARGE");
    const signed = checked(securityStore.verifySignedRequest({ ...signedRequest, path: CLOSE_REQUEST_PATH, body }));
    if (signed.deviceId !== body.deviceId) fail("DEVICE_SESSION_MISMATCH");
    const identity = current(body), request = body.request;
    db.exec("BEGIN IMMEDIATE");
    try {
      const before = Number(db.prepare("SELECT COALESCE(MAX(sequence),0) AS seq FROM close_request_events").get().seq);
      if (request.cursor > before) fail("CLOSE_REQUEST_CURSOR_AHEAD");
      const receipts = request.operations.map(op => {
        try { return store(op, body, identity.device); }
        catch (error) {
          // Only explicit domain refusals are item-level holds. Disk/SQLite
          // failures roll back the entire exchange, never masquerade as ACKs.
          if (!error.code || !/^[A-Z0-9_]{1,80}$/.test(error.code) || error.code.startsWith("ERR_")) throw error;
          return { id: op.id, hash: hashOf(op), state: "held", code: error.code };
        }
      });
      const allStore = identity.workRole === "director" && ["windows", "pc"].includes(identity.device.platform);
      const rows = db.prepare(`SELECT * FROM close_request_events WHERE store_id=? AND sequence>? ${allStore ? "" : "AND owner_id=?"} ORDER BY sequence LIMIT ?`)
        .all(...[body.storeId, request.cursor, ...(allStore ? [] : [identity.actorId]), CLOSE_REQUEST_PAGE_SIZE + 1]);
      const hasMore = rows.length > CLOSE_REQUEST_PAGE_SIZE;
      const events = rows.slice(0, CLOSE_REQUEST_PAGE_SIZE).map(row => ({ operation: JSON.parse(row.value), sequence: row.sequence, hash: row.hash, receivedAt: row.received_at }));
      const cursor = hasMore ? events.at(-1).sequence : Number(db.prepare("SELECT COALESCE(MAX(sequence),0) AS seq FROM close_request_events").get().seq);
      if (canonicalizeJson(current(body)) !== canonicalizeJson(identity)) fail("DEVICE_SESSION_MISMATCH");
      db.exec("COMMIT");
      return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId: body.storeId, syntheticDataOnly: true, realCustomerDataAllowed: false,
        data: { storeId: body.storeId, cursor, hasMore, receipts, events } };
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }, close() { db.close(); } };
}
