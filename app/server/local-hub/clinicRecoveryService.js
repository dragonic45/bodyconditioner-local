import { createHash, createPrivateKey, createPublicKey, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, openSync, fsyncSync, closeSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const fail = code => { throw Object.assign(new Error(code), { code, errorCode: code }); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const filenames = { hub: "hub.sqlite", security: "security.sqlite", identity: "desktop-device.json", pepper: "security-pepper.bin", key: "private-key.pem", certificate: "certificate.pem", benefits: "benefits.sqlite", appointments: "appointments.sqlite", audio: "audio.sqlite", legacy: "legacy-workroom.sqlite", closeRequests: "close-requests.sqlite", closeCustody: "close-custody.sqlite" };
function atomicJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, path);
}
function validateSelection(value, edition) {
  if (value === null) return;
  if (!value || !UUID.test(value.id) || value.edition !== edition || !/^body-conditioner-recovery-[a-f0-9-]{36}$/.test(value.client?.name)
    || !/^[a-f0-9]{64}$/.test(value.client?.digest) || !Number.isSafeInteger(value.client.version)
    || value.client.version < 1 || value.client.storeId !== value.storeId || value.client.deviceId !== value.deviceId
    || value.client.realmId !== value.realmId) fail("ARCHIVE_RECOVERY_STATE_INVALID");
}

// The native launcher, not a webview request, owns baseRoot/currentSet/trialId.
// Restored identity is never exposed on LAN until a restored manager confirms it.
export function createClinicRecoveryService({ baseRoot, archiveRoot, edition, realmId, currentSet = "", trialId = "" }) {
  if (!baseRoot) return null;
  const root = resolve(baseRoot), statePath = join(root, "recovery-selection.json");
  if (/^[/\\]{2}/.test(root)) fail("ARCHIVE_LOCAL_PATH_REQUIRED");
  const fresh = () => ({ schema: "BC-RECOVERY-SELECTION-1", edition, revision: 0, active: null, previous: null, pending: null, hasPrevious: false });
  function read() {
    const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : fresh();
    if (state.schema !== "BC-RECOVERY-SELECTION-1" || state.edition !== edition || !Number.isSafeInteger(state.revision)) fail("ARCHIVE_RECOVERY_STATE_INVALID");
    for (const field of ["active", "previous"]) validateSelection(state[field], edition);
    if (state.pending) { if (!UUID.test(state.pending.id)) fail("ARCHIVE_RECOVERY_STATE_INVALID"); validateSelection(state.pending.selection, edition); }
    return state;
  }
  function write(state) { state.revision += 1; mkdirSync(root, { recursive: true, mode: 0o700 }); atomicJson(statePath, state); }
  function assertRunning(state) {
    const selected = trialId ? state.pending?.selection : state.active;
    if ((trialId && state.pending?.id !== trialId) || (selected?.id ?? "") !== currentSet) fail("ARCHIVE_RESTART_REQUIRED");
  }
  function prepare(request, binding) {
    const state = read(); assertRunning(state);
    if (trialId || state.pending || !UUID.test(request.recoveryId)) fail("ARCHIVE_RECOVERY_BUSY");
    const source = join(archiveRoot, `recovery-${request.recoveryId}`);
    const recovered = JSON.parse(readFileSync(join(source, "recovery.json"), "utf8")), manifest = recovered.manifest;
    if (manifest?.format !== "BC-PC-AUTHORITY-1" || manifest.edition !== edition || manifest.realmId !== realmId
      || recovered.active !== false || !Array.isArray(manifest.files)) fail("ARCHIVE_EDITION_MISMATCH");
    const client = request.client;
    const selection = { id: randomUUID(), edition, realmId, storeId: manifest.storeId, deviceId: manifest.deviceId,
      createdAt: manifest.capturedAt, preparedAt: new Date().toISOString(), client };
    validateSelection(selection, edition);
    const assets = new Map();
    for (const file of manifest.files) {
      if (!Object.hasOwn(filenames, file.id) || assets.has(file.id)) fail("ARCHIVE_SOURCE_INVALID");
      const bytes = readFileSync(join(source, filenames[file.id]));
      if (bytes.length !== file.bytes || hash(bytes) !== file.sha256) fail("ARCHIVE_HASH_MISMATCH");
      assets.set(file.id, bytes);
    }
    for (const id of ["hub", "security", "identity", "pepper", ...(edition === "store" ? ["key", "certificate"] : [])]) if (!assets.has(id)) fail("ARCHIVE_SOURCE_MISSING");
    if (assets.get("pepper").length !== 32) fail("ARCHIVE_SOURCE_INVALID");
    const identity = JSON.parse(assets.get("identity").toString("utf8"));
    if (identity.deviceId !== manifest.deviceId || !same(
      createPublicKey(createPrivateKey(identity.privateKeyPem)).export({ format: "jwk" }), createPublicKey(identity.publicKeyPem).export({ format: "jwk" }))) fail("ARCHIVE_IDENTITY_MISMATCH");
    for (const [id, table] of [["hub", "hub_meta"], ["security", "security_meta"]]) {
      const db = new DatabaseSync(join(source, filenames[id]), { readOnly: true });
      try {
        if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok" || db.prepare(`SELECT value FROM ${table} WHERE key = 'realm_id'`).get()?.value !== realmId) fail("ARCHIVE_DATABASE_INVALID");
      } finally { db.close(); }
    }
    const destination = join(root, "recovery-data", selection.id);
    for (const folder of ["db", "secrets", "certificates"]) mkdirSync(join(destination, folder), { recursive: true, mode: 0o700 });
    const targets = {
      hub: "db/paired-fold-hub.sqlite", security: "db/paired-fold-security.sqlite", identity: "db/paired-fold-security.sqlite.desktop-device.json",
      pepper: "secrets/security-pepper.bin", key: "certificates/paired-hub-stable-key.pem", certificate: "certificates/archive-original.pem",
      benefits: `db/paired-fold-hub.sqlite.benefits.${hash(manifest.storeId)}.sqlite`, appointments: "db/paired-fold-hub.sqlite.appointments.sqlite",
      audio: "db/paired-fold-security.sqlite.audio.sqlite", legacy: "db/paired-fold-hub.sqlite.workroom.sqlite",
      closeRequests: "db/paired-fold-hub.sqlite.close-requests.sqlite",
      closeCustody: "db/paired-fold-security.sqlite.desktop-device.json.headquarters-outbox.sqlite",
    };
    for (const [id, bytes] of assets) {
      const path = join(destination, targets[id]), fd = openSync(path, "wx", 0o600);
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
      if (hash(readFileSync(path)) !== hash(bytes)) fail("ARCHIVE_HASH_MISMATCH");
    }
    // Only this manager/session may schedule this prepared copy. No client path is used.
    atomicJson(join(destination, "selection.json"), { selection, preparedBy: binding });
    return { selection, originalPreserved: true };
  }
  return {
    handle(request, binding) {
      const state = read(); assertRunning(state);
      switch (request.action) {
        case "recovery.status": return { active: state.active, canReturn: state.hasPrevious, pending: !!state.pending, trial: !!trialId };
        case "recovery.prepare": return prepare(request, binding);
        case "recovery.schedule": {
          if (trialId || state.pending || !UUID.test(request.id) || request.confirmed !== true) fail("ARCHIVE_RECOVERY_BUSY");
          const prepared = JSON.parse(readFileSync(join(root, "recovery-data", request.id, "selection.json"), "utf8"));
          validateSelection(prepared.selection, edition);
          if (!same(prepared.preparedBy, binding) || prepared.selection.id !== request.id) fail("ARCHIVE_SESSION_CHANGED");
          state.pending = { id: randomUUID(), selection: prepared.selection, verifyClient: true, clientVerified: false };
          write(state); return { restartRequired: true, originalPreserved: true };
        }
        case "recovery.return": {
          if (trialId || state.pending || !state.hasPrevious || request.confirmed !== true) fail("ARCHIVE_RECOVERY_BUSY");
          state.pending = { id: randomUUID(), selection: state.previous, verifyClient: false, clientVerified: false };
          write(state); return { restartRequired: true, originalPreserved: true };
        }
        case "recovery.complete": {
          if (!trialId || !state.pending?.clientVerified || request.confirmed !== true) fail("ARCHIVE_RECOVERY_NOT_READY");
          const selected = state.pending.selection;
          if (selected && (selected.storeId !== binding.storeId || selected.deviceId !== binding.deviceId || selected.realmId !== binding.realmId)) fail("ARCHIVE_IDENTITY_MISMATCH");
          state.previous = state.active; state.active = selected; state.hasPrevious = true; state.pending = null;
          write(state); return { restartRequired: true, originalPreserved: true };
        }
        default: fail("ARCHIVE_ACTION_INVALID");
      }
    },
  };
}
