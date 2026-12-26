import { DatabaseSync } from "node:sqlite";
import { createAppointmentReceiver } from "./appointmentReceiver.js";
import { createAppointmentPager } from "./appointmentPaging.js";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { APPOINTMENT_SYNC_PATH, APPOINTMENT_REQUEST_MAX_BYTES, APPOINTMENT_RESPONSE_MAX_BYTES, validAppointmentRequest } from "../../src/domain/appointmentSyncProtocol.js";

const fail = code => { throw Object.assign(new Error(code), { code, statusCode: 409 }); };
const checked = result => { if (!result?.ok) fail(result?.errorCode ?? "APPOINTMENT_AUTH_REQUIRED"); return result; };
const roles = ["therapist", "director", "hq"];
export function createAppointmentSyncService({ hub, securityStore, databasePath = ":memory:" }) {
  if (!hub?.realmId || hub.realmId !== securityStore?.realmId) throw new TypeError("APPOINTMENT_AUTHORITY_REQUIRED");
  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS appointment_stores(id TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const contexts = new WeakSet();
  const pager = createAppointmentPager();
  function current(body) {
    const device = securityStore.getDeviceAuthorizationBinding(body.deviceId);
    if (!device || device.realmId !== hub.realmId || device.storeId !== body.storeId || device.status !== "active") fail("DEVICE_SESSION_MISMATCH");
    checked(securityStore.verifyAuthGrant({ authGrantId: body.requestAuthGrantId, deviceId: body.deviceId, staffId: body.requestActorId, storeId: body.storeId, requiredRoles: roles }));
    return canonicalizeJson({ device, actorId: body.requestActorId });
  }
  const receiver = createAppointmentReceiver({
    repository: { mutate(id, change) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = db.prepare("SELECT value FROM appointment_stores WHERE id=?").get(id);
        const next = change(row ? JSON.parse(row.value) : null);
        db.prepare("INSERT INTO appointment_stores VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value").run(id, JSON.stringify(next));
        db.exec("COMMIT"); return next;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    } },
    authorize(context, original, storeId) {
      if (!contexts.has(context) || context.body.storeId !== storeId) fail("APPOINTMENT_AUTH_REQUIRED");
      const body = context.body, device = securityStore.getDeviceAuthorizationBinding(body.deviceId);
      if (!device || device.realmId !== hub.realmId || device.storeId !== storeId || device.status !== "active") fail("DEVICE_SESSION_MISMATCH");
      const grant = checked(securityStore.verifyAuthGrant({ authGrantId: body.requestAuthGrantId, deviceId: body.deviceId, staffId: body.requestActorId, storeId, requiredRoles: roles }));
      const masterFields = value => value.authorizationSource === "paired-native-master-pin" ? { authorizationSource: value.authorizationSource,
        authGrantId: value.authGrantId, masterStoreContext: value.masterStoreContext, masterIdentity: value.masterIdentity } : {};
      if (!original) return { authenticated: true, storeId, deviceId: body.deviceId, actor: { id: grant.staffId, role: grant.role, ...masterFields(grant) } };
      if (original.deviceId !== body.deviceId || typeof original.author?.authorizationId !== "string") fail("APPOINTMENT_AUTHOR_REQUIRED");
      const proof = { deviceId: body.deviceId, staffId: original.author.id, storeId, createdAtClient: original.authoredAt };
      const author = checked(original.author.authorizationId.startsWith("offline_author_")
        ? securityStore.verifyOfflineAuthorEntitlement({ ...proof, offlineAuthorizationId: original.author.authorizationId })
        : securityStore.verifyAttributionGrant({ ...proof, authGrantId: original.author.authorizationId, requiredRoles: null }));
      if (!roles.includes(author.role)) fail("ROLE_NOT_ALLOWED");
      return { authenticated: true, storeId, deviceId: body.deviceId, platform: device.platform, actor: { id: original.author.id, role: author.role, ...masterFields(author) } };
    },
    readCatalog(storeId) {
      const customerHeads = hub.listRecordHeads("customerWorkspaces").filter(h => h.storeId === storeId || h.payload?.storeId === storeId);
      const programHeads = hub.listRecordHeads("programs").filter(h => h.storeId === storeId || h.payload?.storeId === storeId || h.payload?.program?.storeId === storeId);
      const customers = customerHeads.filter(h => !h.tombstone && h.payload?.synthetic === true && h.payload.storeId === storeId)
        .map(h => h.payload.customer).filter(c => c?.synthetic === true && c.storeId === storeId);
      const programs = programHeads.filter(h => !h.tombstone).map(h => h.payload?.program ?? h.payload).filter(p => p?.storeId === storeId);
      return { customers, programs,
        knownCustomerIds: customerHeads.map(h => h.recordId), knownProgramIds: programHeads.map(h => h.recordId) };
    },
  });
  return { realmId: hub.realmId, async handle(signedRequest) {
    const body = signedRequest?.body;
    if (signedRequest?.method !== "POST" || signedRequest.path !== APPOINTMENT_SYNC_PATH || body?.contractVersion !== 1
      || body.realmId !== hub.realmId || body.syntheticDataOnly !== true || body.realCustomerDataAllowed !== false
      || !validAppointmentRequest(body.request) || body.request.storeId !== body.storeId) fail("INVALID_APPOINTMENT_REQUEST");
    if (Buffer.byteLength(canonicalizeJson(body)) > APPOINTMENT_REQUEST_MAX_BYTES) fail("APPOINTMENT_REQUEST_TOO_LARGE");
    const signed = checked(securityStore.verifySignedRequest({ ...signedRequest, path: APPOINTMENT_SYNC_PATH, body }));
    if (signed.deviceId !== body.deviceId) fail("DEVICE_SESSION_MISMATCH");
    const context = { body }; contexts.add(context);
    try {
      const owner = current(body);
      let data;
      if (body.request.page) data = pager.next(body.request.page, owner, body.request.cursor);
      else {
        const full = await receiver(body.request, context);
        if (body.request.widget) {
          const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
          const date = new Date(`${today.slice(0, 8)}01T00:00:00Z`); date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
          const days = [];
          for (let index = 0; index < 63; index++) { const key = date.toISOString().slice(0, 10); days.push({ date: key, count: full.records.filter(record => record.date === key && !record.deletedAt && !["cancelled", "no_show"].includes(record.status)).length }); date.setUTCDate(date.getUTCDate() + 1); }
          data = { storeId: body.storeId, cursor: full.cursor, records: [], decisions: [], widget: { days, receivedAt: new Date().toISOString(), basis: "pc-only" } };
        } else data = pager.first(full, owner);
      }
      if (current(body) !== owner) fail("DEVICE_SESSION_MISMATCH");
      const response = { ok: true, contractVersion: 1, realmId: hub.realmId, storeId: body.storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data };
      if (Buffer.byteLength(canonicalizeJson(response)) > APPOINTMENT_RESPONSE_MAX_BYTES) fail("APPOINTMENT_RESPONSE_TOO_LARGE");
      return response;
    } finally { contexts.delete(context); }
  }, close() { pager.close(); db.close(); } };
}
