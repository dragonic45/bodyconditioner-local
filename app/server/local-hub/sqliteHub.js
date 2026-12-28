import { CUSTOMER_GENERAL_INFORMATION_KIND, customerGeneralInformationTargetField, hasCustomerGeneralInformationField } from "../../src/domain/customerDataRequestGeneralInformation.js";
import { mkdirSync } from "node:fs";
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CUSTOMER_WORKSPACE_STORE_NAME,
  firstCustomerWorkspaceConflict,
  isSyncEligibleCustomer,
} from "../../src/domain/customerWorkspaceSync.js";
import {
  DEVICE_SYNC_CONTRACT_VERSION,
  DEVICE_SYNC_ERROR_CODES,
  DEVICE_SYNC_SAFETY_BOUNDARY,
  assertValidSyncEnvelope,
  computeOperationFingerprint,
  computePayloadHash,
  canonicalizeJson,
} from "../../src/domain/deviceSync.js";
import {
  CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES,
  cleanupRequestFingerprint,
  customerDataRequestAdmissionHash,
  normalizeCleanupRequest,
  prepareCustomerDataRequestCleanup,
  redactCustomerDataRequestHistoryPayload,
} from "../../src/domain/customerDataRequestCleanup.js";
import { stableHash } from "../../src/domain/customerDataRequestLedger.js";
import { createCustomerDataRequestSyncBundle, CUSTOMER_DATA_REQUEST_REDACTED_ACK } from "../../src/domain/customerDataRequestSyncProtocol.js";

export const LOCAL_HUB_SCHEMA_VERSION = 4;
export const LOCAL_HUB_DEFAULT_HOST = "127.0.0.1";
export const LOCAL_HUB_MAX_PUSH_OPERATIONS = 100;
export const LOCAL_HUB_MAX_PUSH_BYTES = 1024 * 1024;
export const LOCAL_HUB_DEFAULT_PULL_LIMIT = 200;
export const LOCAL_HUB_MAX_PULL_LIMIT = 500;
export const LOCAL_HUB_MAX_TRANSACTION_SIZE = 1;

export const LOCAL_HUB_SAFETY_BOUNDARY = Object.freeze({
  ...DEVICE_SYNC_SAFETY_BOUNDARY,
  bindHost: LOCAL_HUB_DEFAULT_HOST,
  sqliteEncrypted: false,
  productionReady: false,
  warning: "평문 SQLite·합성 프로그램·127.0.0.1 전용입니다. 실고객·LAN 운영은 금지됩니다.",
});

export const LOCAL_HUB_ERROR_CODES = Object.freeze({
  BATCH_TOO_LARGE: "BATCH_TOO_LARGE",
  INVALID_REQUEST: "INVALID_REQUEST",
  REALM_MISMATCH: "REALM_MISMATCH",
  DEVICE_MISMATCH: "DEVICE_MISMATCH",
  TRANSACTION_GROUP_NOT_SUPPORTED: "TRANSACTION_GROUP_NOT_SUPPORTED",
  SAME_BASE_REVISION: "SAME_BASE_REVISION",
  MISSING_BASE_REVISION: "MISSING_BASE_REVISION",
  TOMBSTONE_STALE_UPDATE: "TOMBSTONE_STALE_UPDATE",
  OPERATION_ID_REUSED: DEVICE_SYNC_ERROR_CODES.OPERATION_ID_REUSED,
  OPERATION_IMMUTABLE_MISMATCH: DEVICE_SYNC_ERROR_CODES.OPERATION_IMMUTABLE_MISMATCH,
  EDIT_SESSION_INVALID_ACTION: "EDIT_SESSION_INVALID_ACTION",
  EDIT_SESSION_INVALID_RESOURCE: "EDIT_SESSION_INVALID_RESOURCE",
  EDIT_LEASE_HELD: "EDIT_LEASE_HELD",
  EDIT_LEASE_NOT_FOUND: "EDIT_LEASE_NOT_FOUND",
  EDIT_LEASE_STALE: "EDIT_LEASE_STALE",
  EDIT_LEASE_RELEASE_NEEDS_ACK: "EDIT_LEASE_RELEASE_NEEDS_ACK",
  EDIT_FENCE_STALE: "EDIT_FENCE_STALE",
});

const EDIT_LEASE_TTL_MS = 120_000;
const EDIT_RECORD_COLLECTIONS = Object.freeze({
  careRecord: "careRecords",
  chartSession: "chartSessions",
});
const EDIT_RECORD_KINDS = new Set(Object.keys(EDIT_RECORD_COLLECTIONS));
const SYNTHETIC_CUSTOMER_ID_PATTERN = /^BC-SYNTH-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ENROLLABLE_CUSTOMER_ID_PATTERN = /^BC-[0-9]{6}-[A-Za-z0-9-]{1,80}$/;
const RECORD_METADATA_FIELDS = new Set([
  "editFence",
  "createdAt",
  "updatedAt",
  "revision",
  "deviceId",
]);

function isoNow(now) {
  const value = typeof now === "function" ? now() : now;
  return typeof value === "string" ? value : value.toISOString();
}

function parseJson(value) {
  return value === null || value === undefined ? null : JSON.parse(value);
}

function normalizeDatabasePath(databasePath) {
  if (databasePath === ":memory:") return databasePath;
  const absolutePath = resolve(databasePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  return absolutePath;
}

function initializeSchema(db, realmId) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;

    CREATE TABLE IF NOT EXISTS hub_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS operations (
      realm_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      operation_fingerprint TEXT NOT NULL,
      status TEXT NOT NULL,
      store_name TEXT NOT NULL,
      record_id TEXT NOT NULL,
      operation_type TEXT NOT NULL,
      base_revision INTEGER NOT NULL,
      client_revision INTEGER NOT NULL,
      record_revision INTEGER,
      server_seq INTEGER,
      envelope_json TEXT NOT NULL,
      ack_json TEXT NOT NULL,
      received_at_hub TEXT NOT NULL,
      PRIMARY KEY (realm_id, operation_id)
    );

    CREATE TABLE IF NOT EXISTS record_heads (
      realm_id TEXT NOT NULL,
      store_name TEXT NOT NULL,
      record_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      tombstone INTEGER NOT NULL CHECK (tombstone IN (0, 1)),
      payload_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      server_seq INTEGER NOT NULL,
      operation_id TEXT NOT NULL,
      updated_at_hub TEXT NOT NULL,
      PRIMARY KEY (realm_id, store_name, record_id)
    );

    CREATE TABLE IF NOT EXISTS change_log (
      server_seq INTEGER PRIMARY KEY AUTOINCREMENT,
      realm_id TEXT NOT NULL,
      transaction_id TEXT NOT NULL,
      transaction_index INTEGER NOT NULL,
      transaction_size INTEGER NOT NULL,
      operation_id TEXT NOT NULL,
      store_name TEXT NOT NULL,
      record_id TEXT NOT NULL,
      record_revision INTEGER NOT NULL,
      tombstone INTEGER NOT NULL CHECK (tombstone IN (0, 1)),
      payload_hash TEXT NOT NULL,
      change_json TEXT NOT NULL,
      committed_at_hub TEXT NOT NULL,
      UNIQUE (realm_id, operation_id)
    );

    CREATE TABLE IF NOT EXISTS conflicts (
      conflict_id TEXT PRIMARY KEY,
      realm_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      conflict_type TEXT NOT NULL,
      store_name TEXT NOT NULL,
      record_id TEXT NOT NULL,
      base_revision INTEGER NOT NULL,
      current_revision INTEGER,
      current_server_seq INTEGER,
      payload_hash TEXT NOT NULL,
      proposed_json TEXT NOT NULL,
      current_json TEXT,
      status TEXT NOT NULL,
      detected_at_hub TEXT NOT NULL,
      UNIQUE (realm_id, operation_id)
    );

    CREATE TABLE IF NOT EXISTS edit_leases (
      realm_id TEXT NOT NULL,
      lease_id TEXT NOT NULL,
      resource_key TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      record_kind TEXT NOT NULL,
      record_id TEXT NOT NULL,
      holder_device_id TEXT NOT NULL,
      holder_staff_id TEXT NOT NULL,
      holder_staff_name TEXT NOT NULL,
      holder_role TEXT,
      generation INTEGER NOT NULL,
      base_record_revision INTEGER,
      base_operation_id TEXT,
      last_known_server_seq INTEGER,
      expires_at_ms INTEGER NOT NULL,
      released_at_ms INTEGER,
      handoff_requested_by_device_id TEXT,
      handoff_requested_by_staff_id TEXT,
      handoff_requested_by_staff_name TEXT,
      handoff_requested_at_ms INTEGER,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (realm_id, lease_id)
    );

    CREATE INDEX IF NOT EXISTS operations_status
      ON operations (realm_id, status);
    CREATE INDEX IF NOT EXISTS operations_record
      ON operations (realm_id, store_name, record_id);
    CREATE INDEX IF NOT EXISTS change_log_realm_seq
      ON change_log (realm_id, server_seq);
    CREATE INDEX IF NOT EXISTS conflicts_status
      ON conflicts (realm_id, status);
    CREATE INDEX IF NOT EXISTS conflicts_record
      ON conflicts (realm_id, store_name, record_id);
    CREATE INDEX IF NOT EXISTS edit_leases_resource
      ON edit_leases (realm_id, resource_key, generation DESC);
    CREATE INDEX IF NOT EXISTS edit_leases_holder
      ON edit_leases (realm_id, holder_device_id, holder_staff_id);

    CREATE TABLE IF NOT EXISTS customer_data_request_receipts (
      realm_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      target_hash TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      status TEXT NOT NULL,
      operation_id TEXT,
      record_revision INTEGER,
      server_seq INTEGER,
      payload_hash TEXT,
      summary_json TEXT NOT NULL,
      processed_at_hub TEXT NOT NULL,
      PRIMARY KEY (realm_id, request_id)
    );
    CREATE INDEX IF NOT EXISTS customer_data_request_receipts_scope
      ON customer_data_request_receipts (realm_id, store_id, customer_id);

  `);

  const getMeta = db.prepare("SELECT value FROM hub_meta WHERE key = ?");
  const existingRealm = getMeta.get("realm_id")?.value ?? null;
  if (existingRealm && existingRealm !== realmId) {
    throw new Error(`SQLite 허브 Realm이 일치하지 않습니다: ${existingRealm}`);
  }
  const existingSchemaVersionValue = getMeta.get("schema_version")?.value ?? null;
  const existingSchemaVersion = existingSchemaVersionValue === null
    ? null
    : Number(existingSchemaVersionValue);
  if (
    existingSchemaVersion !== null
    && (!Number.isSafeInteger(existingSchemaVersion) || existingSchemaVersion < 1)
  ) {
    throw new Error(`SQLite 허브 스키마 버전이 올바르지 않습니다: ${existingSchemaVersionValue}`);
  }
  if (existingSchemaVersion > LOCAL_HUB_SCHEMA_VERSION) {
    throw new Error(`더 새로운 SQLite 허브 스키마를 열 수 없습니다: ${existingSchemaVersion}`);
  }

  const operationColumns = db.prepare("PRAGMA table_info(operations)").all();
  if (!operationColumns.some((column) => column.name === "operation_fingerprint")) {
    db.exec("ALTER TABLE operations ADD COLUMN operation_fingerprint TEXT");
  }

  const setMeta = db.prepare("INSERT OR IGNORE INTO hub_meta (key, value) VALUES (?, ?)");
  setMeta.run("schema_version", String(LOCAL_HUB_SCHEMA_VERSION));
  db.prepare("UPDATE hub_meta SET value = ? WHERE key = 'schema_version'")
    .run(String(LOCAL_HUB_SCHEMA_VERSION));
  setMeta.run("contract_version", String(DEVICE_SYNC_CONTRACT_VERSION));
  setMeta.run("realm_id", realmId);
  setMeta.run("safety_mode", LOCAL_HUB_SAFETY_BOUNDARY.mode);
  setMeta.run("synthetic_data_only", "true");
  setMeta.run("real_customer_data_allowed", "false");
  setMeta.run("encrypted_at_rest", "false");
  setMeta.run("bind_host", LOCAL_HUB_DEFAULT_HOST);
}

function publicError(error) {
  return {
    errorCode: error?.code ?? DEVICE_SYNC_ERROR_CODES.INVALID_ENVELOPE,
    message: error?.message ?? "동기화 연산을 거부했습니다.",
  };
}

function rejectedAck(operation, error) {
  return {
    operationId: typeof operation?.operationId === "string" ? operation.operationId : null,
    payloadHash: typeof operation?.payloadHash === "string" ? operation.payloadHash : null,
    status: "rejected",
    serverSeq: null,
    recordRevision: null,
    ...publicError(error),
  };
}

export class LocalHubRequestError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "LocalHubRequestError";
    this.code = code;
    this.details = details;
  }
}

function currentMillis(now) {
  const value = typeof now === "function" ? now() : now;
  if (typeof value === "number") return value;
  const parsed = Date.parse(typeof value === "string" ? value : value?.toISOString?.());
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function editResourceKey(customerId, recordKind, recordId) {
  return `${String(customerId).trim()}:${String(recordKind).trim()}:${String(recordId).trim()}`;
}

function normalizeEditResource(input = {}) {
  const customerId = String(input.customerId ?? "").trim();
  const recordKind = String(input.recordKind ?? "").trim();
  const recordId = String(input.recordId ?? "").trim();
  if (
    (!SYNTHETIC_CUSTOMER_ID_PATTERN.test(customerId) && !ENROLLABLE_CUSTOMER_ID_PATTERN.test(customerId))
    || !EDIT_RECORD_KINDS.has(recordKind)
    || !recordId
    || recordId.length > 128
    || recordId.includes(":")
  ) {
    throw new LocalHubRequestError(
      LOCAL_HUB_ERROR_CODES.EDIT_SESSION_INVALID_RESOURCE,
      "편집 세션은 합성 고객의 careRecord/chartSession 기록에만 사용할 수 있습니다.",
    );
  }
  return {
    customerId,
    recordKind,
    recordId,
    collectionName: EDIT_RECORD_COLLECTIONS[recordKind],
    resourceKey: editResourceKey(customerId, recordKind, recordId),
  };
}

function publicHead(head) {
  if (!head) return null;
  return {
    recordRevision: Number(head.revision),
    serverSeq: Number(head.server_seq),
    operationId: head.operation_id,
    payloadHash: head.payload_hash,
  };
}

function cloneWithoutRecordMetadata(value) {
  if (Array.isArray(value)) return value.map((item) => cloneWithoutRecordMetadata(item));
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const [key, nested] of Object.entries(value)) {
    if (RECORD_METADATA_FIELDS.has(key)) continue;
    result[key] = cloneWithoutRecordMetadata(nested);
  }
  return result;
}

function substantiveRecordChanged(before, after) {
  return JSON.stringify(cloneWithoutRecordMetadata(before ?? null))
    !== JSON.stringify(cloneWithoutRecordMetadata(after ?? null));
}

function recordsById(items = []) {
  const map = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const id = String(item?.id ?? "").trim();
    if (id) map.set(id, item);
  }
  return map;
}

function changedEditableRecords(currentPayload, proposedPayload) {
  const changes = [];
  for (const [recordKind, collectionName] of Object.entries(EDIT_RECORD_COLLECTIONS)) {
    const current = recordsById(currentPayload?.[collectionName] ?? []);
    const proposed = recordsById(proposedPayload?.[collectionName] ?? []);
    const ids = new Set([...current.keys(), ...proposed.keys()]);
    for (const recordId of ids) {
      if (substantiveRecordChanged(current.get(recordId), proposed.get(recordId))) {
        changes.push({
          recordKind,
          recordId,
          collectionName,
          current: current.get(recordId) ?? null,
          proposed: proposed.get(recordId) ?? null,
        });
      }
    }
  }
  return changes;
}

import { createCustomerDeviceResultStore } from "./customerDataRequestDeviceResults.js";
import { createCustomerDataUseControlStore } from "./customerDataUseControl.js";
import { customerDeviceResultHash } from "../../src/domain/customerDataRequestDeviceResults.js";

export function createLocalHub({
  databasePath = ":memory:",
  realmId = "demo-localhost",
  now = () => new Date(),
} = {}) {
  if (!String(realmId).startsWith("demo-")) {
    throw new LocalHubRequestError(
      LOCAL_HUB_ERROR_CODES.REALM_MISMATCH,
      LOCAL_HUB_SAFETY_BOUNDARY.warning,
    );
  }
  const resolvedPath = normalizeDatabasePath(databasePath);
  const db = new DatabaseSync(resolvedPath, { timeout: 5_000 });
  try {
    initializeSchema(db, realmId);
  } catch (error) {
    db.close();
    throw error;
  }

  const customerDeviceResults = createCustomerDeviceResultStore(db, { realmId, now });
  const customerUseControls = createCustomerDataUseControlStore(db, { realmId, now,
    readWorkspace: customerId => getRecordHead(CUSTOMER_WORKSPACE_STORE_NAME, customerId)?.payload ?? null });
  const statements = {
    getOperation: db.prepare(`
      SELECT payload_hash, operation_fingerprint, status, ack_json, envelope_json
      FROM operations
      WHERE realm_id = ? AND operation_id = ?
    `),
    getHead: db.prepare(`
      SELECT revision, tombstone, payload_json, payload_hash, server_seq, operation_id, updated_at_hub
      FROM record_heads
      WHERE realm_id = ? AND store_name = ? AND record_id = ?
    `),
    listHeads: db.prepare(`
      SELECT record_id, revision, tombstone, payload_json, payload_hash, server_seq, operation_id, updated_at_hub
      FROM record_heads
      WHERE realm_id = ? AND store_name = ?
      ORDER BY record_id ASC
    `),
    insertOperation: db.prepare(`
      INSERT INTO operations (
        realm_id, operation_id, payload_hash, operation_fingerprint, status, store_name, record_id,
        operation_type, base_revision, client_revision, record_revision,
        server_seq, envelope_json, ack_json, received_at_hub
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    backfillOperationFingerprint: db.prepare(`
      UPDATE operations
      SET operation_fingerprint = ?
      WHERE realm_id = ? AND operation_id = ? AND operation_fingerprint IS NULL
    `),
    insertChange: db.prepare(`
      INSERT INTO change_log (
        realm_id, transaction_id, transaction_index, transaction_size,
        operation_id, store_name, record_id, record_revision, tombstone,
        payload_hash, change_json, committed_at_hub
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    upsertHead: db.prepare(`
      INSERT INTO record_heads (
        realm_id, store_name, record_id, revision, tombstone, payload_json,
        payload_hash, server_seq, operation_id, updated_at_hub
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (realm_id, store_name, record_id) DO UPDATE SET
        revision = excluded.revision,
        tombstone = excluded.tombstone,
        payload_json = excluded.payload_json,
        payload_hash = excluded.payload_hash,
        server_seq = excluded.server_seq,
        operation_id = excluded.operation_id,
        updated_at_hub = excluded.updated_at_hub
    `),
    insertConflict: db.prepare(`
      INSERT INTO conflicts (
        conflict_id, realm_id, operation_id, conflict_type, store_name,
        record_id, base_revision, current_revision, current_server_seq,
        payload_hash, proposed_json, current_json, status, detected_at_hub
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    highWatermark: db.prepare(`
      SELECT COALESCE(MAX(server_seq), 0) AS high_watermark
      FROM change_log
      WHERE realm_id = ?
    `),
    pull: db.prepare(`
      SELECT server_seq, change_json
      FROM change_log
      WHERE realm_id = ? AND server_seq > ? AND server_seq <= ?
      ORDER BY server_seq ASC
      LIMIT ?
    `),
    // Filter before LIMIT. A client advances to the last row it actually
    // received, never to the last hidden customer in the shared journal.
    pullStorePrograms: db.prepare(`
      SELECT server_seq, change_json FROM change_log
      WHERE realm_id = ? AND server_seq > ? AND server_seq <= ?
        AND store_name = 'programs' AND json_extract(change_json, '$.payload.storeId') = ?
      ORDER BY server_seq ASC LIMIT ?
    `),
    operationCount: db.prepare("SELECT COUNT(*) AS count FROM operations WHERE realm_id = ?"),
    changeCount: db.prepare("SELECT COUNT(*) AS count FROM change_log WHERE realm_id = ?"),
    conflictCount: db.prepare("SELECT COUNT(*) AS count FROM conflicts WHERE realm_id = ?"),
    listConflicts: db.prepare(`
      SELECT conflict_id, conflict_type, operation_id, store_name, record_id,
        base_revision, current_revision, current_server_seq, payload_hash,
        proposed_json, current_json, status, detected_at_hub
      FROM conflicts
      WHERE realm_id = ?
      ORDER BY detected_at_hub ASC, conflict_id ASC
    `),
    activeEditLease: db.prepare(`
      SELECT *
      FROM edit_leases
      WHERE realm_id = ?
        AND resource_key = ?
        AND released_at_ms IS NULL
        AND expires_at_ms > ?
      ORDER BY generation DESC
      LIMIT 1
    `),
    editLeaseById: db.prepare(`
      SELECT *
      FROM edit_leases
      WHERE realm_id = ? AND lease_id = ?
    `),
    editLeaseMaxGeneration: db.prepare(`
      SELECT COALESCE(MAX(generation), 0) AS generation
      FROM edit_leases
      WHERE realm_id = ? AND resource_key = ?
    `),
    insertEditLease: db.prepare(`
      INSERT INTO edit_leases (
        realm_id, lease_id, resource_key, customer_id, record_kind, record_id,
        holder_device_id, holder_staff_id, holder_staff_name, holder_role,
        generation, base_record_revision, base_operation_id, last_known_server_seq,
        expires_at_ms, released_at_ms, handoff_requested_by_device_id,
        handoff_requested_by_staff_id, handoff_requested_by_staff_name,
        handoff_requested_at_ms, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateEditLeaseHeartbeat: db.prepare(`
      UPDATE edit_leases
      SET expires_at_ms = ?, updated_at_ms = ?
      WHERE realm_id = ?
        AND lease_id = ?
        AND generation = ?
        AND holder_device_id = ?
        AND holder_staff_id = ?
        AND released_at_ms IS NULL
    `),
    updateEditLeaseHandoff: db.prepare(`
      UPDATE edit_leases
      SET handoff_requested_by_device_id = ?,
        handoff_requested_by_staff_id = ?,
        handoff_requested_by_staff_name = ?,
        handoff_requested_at_ms = ?,
        updated_at_ms = ?
      WHERE realm_id = ?
        AND lease_id = ?
        AND released_at_ms IS NULL
    `),
    releaseEditLease: db.prepare(`
      UPDATE edit_leases
      SET released_at_ms = ?, expires_at_ms = ?, updated_at_ms = ?
      WHERE realm_id = ?
        AND lease_id = ?
        AND generation = ?
        AND holder_device_id = ?
        AND holder_staff_id = ?
        AND released_at_ms IS NULL
    `),
    getCustomerDataRequestReceipt: db.prepare(`
      SELECT request_id, store_id, customer_id, target_hash, request_fingerprint, status,
        operation_id, record_revision, server_seq, payload_hash, summary_json, processed_at_hub
      FROM customer_data_request_receipts
      WHERE realm_id = ? AND request_id = ?
    `),
    insertCustomerDataRequestReceipt: db.prepare(`
      INSERT INTO customer_data_request_receipts (
        realm_id, request_id, store_id, customer_id, target_hash, request_fingerprint, status,
        operation_id, record_revision, server_seq, payload_hash, summary_json, processed_at_hub
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    listCustomerDataRequestReceiptsForCustomer: db.prepare(`
      SELECT request_id, store_id, customer_id, target_hash, request_fingerprint, status,
        operation_id, record_revision, server_seq, payload_hash, summary_json, processed_at_hub
      FROM customer_data_request_receipts
      WHERE realm_id = ? AND store_id = ? AND customer_id = ?
    `),
    listOperationsForCustomerDataRequestRedaction: db.prepare(`
      SELECT operation_id, payload_hash, operation_fingerprint, status, store_name, record_id,
        envelope_json, ack_json
      FROM operations
      WHERE realm_id = ? AND store_name = ? AND record_id = ? AND operation_id <> ?
    `),
    updateOperationRedaction: db.prepare(`
      UPDATE operations
      SET envelope_json = ?, ack_json = ?
      WHERE realm_id = ? AND operation_id = ?
    `),
    listChangesForCustomerDataRequestRedaction: db.prepare(`
      SELECT server_seq, operation_id, payload_hash, store_name, record_id, change_json
      FROM change_log
      WHERE realm_id = ? AND store_name = ? AND record_id = ? AND operation_id <> ?
    `),
    updateChangeRedaction: db.prepare(`
      UPDATE change_log SET change_json = ? WHERE server_seq = ?
    `),
    listConflictsForCustomerDataRequestRedaction: db.prepare(`
      SELECT conflict_id, operation_id, payload_hash, store_name, record_id, proposed_json, current_json
      FROM conflicts
      WHERE realm_id = ? AND store_name = ? AND record_id = ?
    `),
    updateConflictRedaction: db.prepare(`
      UPDATE conflicts SET proposed_json = ?, current_json = ? WHERE conflict_id = ?
    `),
    appliedOperation: db.prepare(`
      SELECT status, store_name, record_id, record_revision, envelope_json, ack_json
      FROM operations
      WHERE realm_id = ? AND operation_id = ?
    `),
  };

  function getHighWatermark() {
    return Number(statements.highWatermark.get(realmId)?.high_watermark ?? 0);
  }

  function duplicateAck(existing) {
    const original = parseJson(existing.ack_json);
    if (original.redactedByCustomerDataRequest) return { ...original, status: CUSTOMER_DATA_REQUEST_REDACTED_ACK };
    return {
      ...original,
      status: "duplicate",
      originalStatus: original.status,
    };
  }

  async function getPersistedOperationFingerprint(existing, operationId) {
    if (existing.operation_fingerprint) return existing.operation_fingerprint;
    try {
      const originalEnvelope = parseJson(existing.envelope_json);
      const fingerprint = await computeOperationFingerprint(originalEnvelope);
      statements.backfillOperationFingerprint.run(fingerprint, realmId, operationId);
      return statements.getOperation.get(realmId, operationId)?.operation_fingerprint ?? fingerprint;
    } catch {
      return null;
    }
  }

  async function existingOperationAck(existing, operation, operationFingerprint) {
    if (existing.payload_hash !== operation.payloadHash) {
      return rejectedAck(operation, new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.OPERATION_ID_REUSED,
        "같은 operationId에 다른 payloadHash를 사용할 수 없습니다.",
      ));
    }
    const storedFingerprint = await getPersistedOperationFingerprint(existing, operation.operationId);
    if (!storedFingerprint || storedFingerprint !== operationFingerprint) {
      return rejectedAck(operation, new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.OPERATION_IMMUTABLE_MISMATCH,
        "같은 operationId의 불변 봉투 메타데이터를 바꿀 수 없습니다.",
      ));
    }
    return duplicateAck(existing);
  }

  function publicEditLease(row, atMs = currentMillis(now)) {
    if (!row) return null;
    return {
      leaseId: row.lease_id,
      generation: Number(row.generation),
      resourceKey: row.resource_key,
      holder: {
        deviceId: row.holder_device_id,
        staffId: row.holder_staff_id,
        displayName: row.holder_staff_name,
      },
      expiresAt: new Date(Number(row.expires_at_ms)).toISOString(),
      expired: Number(row.expires_at_ms) <= atMs,
      released: row.released_at_ms !== null,
      handoffRequestedBy: row.handoff_requested_by_staff_id ? {
        deviceId: row.handoff_requested_by_device_id,
        staffId: row.handoff_requested_by_staff_id,
        displayName: row.handoff_requested_by_staff_name,
        requestedAt: new Date(Number(row.handoff_requested_at_ms)).toISOString(),
      } : null,
    };
  }

  function editSessionResponse(state, lease, head, atMs = currentMillis(now)) {
    return {
      state,
      lease: publicEditLease(lease, atMs),
      head: publicHead(head),
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    };
  }

  function assertEditIdentity(identity = {}) {
    const deviceId = String(identity.deviceId ?? "").trim();
    const staffId = String(identity.staffId ?? "").trim();
    if (!deviceId || !staffId) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.EDIT_SESSION_INVALID_RESOURCE,
        "편집 세션에는 검증된 deviceId와 staffId가 필요합니다.",
      );
    }
    return {
      deviceId,
      staffId,
      displayName: String(identity.displayName ?? staffId).trim() || staffId,
      role: String(identity.role ?? "").trim() || null,
    };
  }

  function assertResourceCompatibleWithHead(resource, head) {
    // The request contains only an identity, never enrollment authority. Legacy
    // IDs must first arrive in a validated workspace operation on this hub.
    if (!head && SYNTHETIC_CUSTOMER_ID_PATTERN.test(resource.customerId)) return;
    const payload = head ? parseJson(head.payload_json) : null;
    if (payload?.id !== resource.customerId || !isSyncEligibleCustomer(payload?.customer)) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.EDIT_SESSION_INVALID_RESOURCE,
        "PC 허브에서 테스트 동기화 등록이 확인된 고객 기록만 편집할 수 있습니다.",
      );
    }
    const record = (payload?.[resource.collectionName] ?? [])
      .find((item) => String(item?.id ?? "").trim() === resource.recordId);
    if (!record) return;
    if (String(record.customerId ?? payload.id ?? "").trim() !== resource.customerId) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.EDIT_SESSION_INVALID_RESOURCE,
        "편집 기록의 customerId가 고객 작업공간과 일치하지 않습니다.",
      );
    }
    const visitId = String(record.visitId ?? "").trim();
    if (visitId) {
      const visitExists = (payload.visits ?? [])
        .some((visit) => String(visit?.id ?? "").trim() === visitId);
      if (!visitExists) {
        throw new LocalHubRequestError(
          LOCAL_HUB_ERROR_CODES.EDIT_SESSION_INVALID_RESOURCE,
          "편집 기록의 visitId가 고객 작업공간의 방문과 연결되어 있지 않습니다.",
        );
      }
    }
  }

  function holderMatches(row, identity) {
    return row
      && row.holder_device_id === identity.deviceId
      && row.holder_staff_id === identity.staffId;
  }

  function activeLeaseForResource(resource, atMs = currentMillis(now)) {
    return statements.activeEditLease.get(realmId, resource.resourceKey, atMs) ?? null;
  }

  function maxLeaseGeneration(resource) {
    return Number(statements.editLeaseMaxGeneration.get(realmId, resource.resourceKey)?.generation ?? 0);
  }

  function normalizeTtl(ttlMs) {
    const value = Number(ttlMs);
    if (!Number.isFinite(value) || value <= 0) return EDIT_LEASE_TTL_MS;
    return Math.max(30_000, Math.min(EDIT_LEASE_TTL_MS, value));
  }

  function operationBelongsToHolder(row, holder) {
    if (!row || row.status !== "applied" || row.store_name !== CUSTOMER_WORKSPACE_STORE_NAME) return false;
    const envelope = parseJson(row.envelope_json);
    return envelope?.deviceId === holder.deviceId && envelope?.actorId === holder.staffId;
  }

  function assertLeaseCanRelease({ lease, identity, head, acknowledgedOperationId }) {
    if (!lease || !holderMatches(lease, identity) || lease.released_at_ms !== null) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.EDIT_LEASE_STALE,
        "편집 세션 소유자 또는 세대가 일치하지 않습니다.",
      );
    }
    const currentRevision = head ? Number(head.revision) : 0;
    const baseRevision = lease.base_record_revision === null ? 0 : Number(lease.base_record_revision);
    const baseOperationId = lease.base_operation_id ?? null;
    if (currentRevision === baseRevision && (head?.operation_id ?? null) === baseOperationId) return;

    const ackId = String(acknowledgedOperationId ?? "").trim();
    const applied = ackId ? statements.appliedOperation.get(realmId, ackId) : null;
    if (
      applied
      && operationBelongsToHolder(applied, identity)
      && applied.record_id === lease.customer_id
      && head?.operation_id === ackId
      && Number(applied.record_revision) === currentRevision
    ) {
      return;
    }
    throw new LocalHubRequestError(
      LOCAL_HUB_ERROR_CODES.EDIT_LEASE_RELEASE_NEEDS_ACK,
      "편집 세션은 최신 변경이 PC 허브에 반영된 뒤에만 넘길 수 있습니다.",
      {
        currentRecordRevision: currentRevision,
        currentOperationId: head?.operation_id ?? null,
      },
    );
  }

  function editSession(request = {}, identityInput = {}) {
    const action = String(request.action ?? "").trim();
    if (!["presence", "acquire", "heartbeat", "request-handoff", "release"].includes(action)) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.EDIT_SESSION_INVALID_ACTION,
        "지원하지 않는 편집 세션 동작입니다.",
      );
    }
    const resource = normalizeEditResource(request);
    const identity = assertEditIdentity(identityInput);
    const atMs = currentMillis(now);
    const head = statements.getHead.get(realmId, CUSTOMER_WORKSPACE_STORE_NAME, resource.customerId) ?? null;
    assertResourceCompatibleWithHead(resource, head);
    customerUseControls.assertOrdinaryRead(resource, head ? parseJson(head.payload_json).storeId : null);

    if (action === "presence") {
      const active = activeLeaseForResource(resource, atMs);
      if (!active) return editSessionResponse("available", null, head, atMs);
      return editSessionResponse(holderMatches(active, identity) ? "owned" : "held", active, head, atMs);
    }

    if (action === "acquire") {
      const active = activeLeaseForResource(resource, atMs);
      if (active && !holderMatches(active, identity)) return editSessionResponse("held", active, head, atMs);
      if (active && holderMatches(active, identity)) {
        const expiresAt = atMs + normalizeTtl(request.ttlMs);
        statements.updateEditLeaseHeartbeat.run(
          expiresAt,
          atMs,
          realmId,
          active.lease_id,
          Number(active.generation),
          identity.deviceId,
          identity.staffId,
        );
        return editSessionResponse("owned", statements.editLeaseById.get(realmId, active.lease_id), head, atMs);
      }
      const leaseId = `lease_${randomUUID()}`;
      const generation = maxLeaseGeneration(resource) + 1;
      const expiresAt = atMs + normalizeTtl(request.ttlMs);
      statements.insertEditLease.run(
        realmId,
        leaseId,
        resource.resourceKey,
        resource.customerId,
        resource.recordKind,
        resource.recordId,
        identity.deviceId,
        identity.staffId,
        identity.displayName,
        identity.role,
        generation,
        head ? Number(head.revision) : 0,
        head?.operation_id ?? null,
        head ? Number(head.server_seq) : 0,
        expiresAt,
        null,
        null,
        null,
        null,
        null,
        atMs,
        atMs,
      );
      return editSessionResponse("owned", statements.editLeaseById.get(realmId, leaseId), head, atMs);
    }

    const leaseId = String(request.leaseId ?? "").trim();
    const generation = Number(request.generation);
    const lease = leaseId ? statements.editLeaseById.get(realmId, leaseId) : null;
    if (!lease || lease.resource_key !== resource.resourceKey || Number(lease.generation) !== generation) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.EDIT_LEASE_NOT_FOUND,
        "편집 세션을 찾을 수 없습니다.",
      );
    }

    if (action === "heartbeat") {
      if (!holderMatches(lease, identity) || lease.released_at_ms !== null || Number(lease.expires_at_ms) <= atMs) {
        throw new LocalHubRequestError(
          LOCAL_HUB_ERROR_CODES.EDIT_LEASE_STALE,
          "편집 세션이 만료되었거나 소유자가 바뀌었습니다.",
        );
      }
      statements.updateEditLeaseHeartbeat.run(
        atMs + normalizeTtl(request.ttlMs),
        atMs,
        realmId,
        lease.lease_id,
        generation,
        identity.deviceId,
        identity.staffId,
      );
      return editSessionResponse("owned", statements.editLeaseById.get(realmId, lease.lease_id), head, atMs);
    }

    if (action === "request-handoff") {
      if (lease.released_at_ms !== null || Number(lease.expires_at_ms) <= atMs) {
        return editSessionResponse("available", null, head, atMs);
      }
      if (!holderMatches(lease, identity)) {
        statements.updateEditLeaseHandoff.run(
          identity.deviceId,
          identity.staffId,
          identity.displayName,
          atMs,
          atMs,
          realmId,
          lease.lease_id,
        );
      }
      return editSessionResponse(
        holderMatches(lease, identity) ? "owned" : "held",
        statements.editLeaseById.get(realmId, lease.lease_id),
        head,
        atMs,
      );
    }

    assertLeaseCanRelease({
      lease,
      identity,
      head,
      acknowledgedOperationId: request.acknowledgedOperationId,
    });
    statements.releaseEditLease.run(
      atMs,
      atMs,
      atMs,
      realmId,
      lease.lease_id,
      generation,
      identity.deviceId,
      identity.staffId,
    );
    return editSessionResponse("available", null, head, atMs);
  }

  function editFenceConflict(operation, head, { verifiedLocalOperation = false } = {}) {
    if (operation.storeName !== CUSTOMER_WORKSPACE_STORE_NAME || operation.operation !== "upsert") return null;
    const currentPayload = head ? parseJson(head.payload_json) : null;
    const changes = changedEditableRecords(currentPayload, operation.payload);
    if (changes.length === 0) return null;
    const atMs = currentMillis(now);
    for (const change of changes) {
      const resource = normalizeEditResource({
        customerId: operation.recordId,
        recordKind: change.recordKind,
        recordId: change.recordId,
      });
      const active = activeLeaseForResource(resource, atMs);
      if (
        active
        && (
          active.holder_device_id !== operation.deviceId
          || active.holder_staff_id !== operation.actorId
        )
      ) {
        return LOCAL_HUB_ERROR_CODES.EDIT_LEASE_HELD;
      }
      const fence = change.proposed?.editFence ?? null;
      const historicalGeneration = maxLeaseGeneration(resource);
      // An Android save authored under a separately verified offline-author
      // entitlement is a local CAS operation, not a stale online lease write.
      // It may proceed only without a forged/copied fence and only when no
      // competing holder exists; the head revision is checked before here.
      if (verifiedLocalOperation && !fence) continue;
      if (historicalGeneration === 0 && !active && !fence) continue;
      if (
        !fence
        || fence.leaseId !== active?.lease_id
        || Number(fence.generation) !== Number(active?.generation)
        || fence.resourceKey !== resource.resourceKey
        || fence.deviceId !== operation.deviceId
        || fence.deviceId !== active?.holder_device_id
        || fence.staffId !== operation.actorId
        || fence.staffId !== active?.holder_staff_id
      ) {
        return LOCAL_HUB_ERROR_CODES.EDIT_FENCE_STALE;
      }
    }
    return null;
  }

  function customerDataRequestRedactionMarker({ requestId, operationId, payloadHash, storeName, recordId, redactedAtHub, kind, redactedProjection = null, reason = "history" }) {
    return {
      redactedByCustomerDataRequest: true,
      reason,
      requestId,
      operationId: operationId ?? null,
      payloadHash: payloadHash ?? null,
      storeName,
      recordId,
      kind,
      redactedAtHub,
      redactedProjection,
    };
  }

  function rawReintroductionMarker({ operation, rawReintroduction, redactedAtHub, kind, redactedProjection }) {
    return customerDataRequestRedactionMarker({
      requestId: rawReintroduction.requestIds.join(","),
      operationId: operation.operationId,
      payloadHash: operation.payloadHash,
      storeName: operation.storeName,
      recordId: operation.recordId,
      redactedAtHub,
      kind,
      reason: CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.RAW_REINTRODUCED,
      redactedProjection,
    });
  }

  function persistConflict(operation, operationFingerprint, head, conflictType, receivedAtHub, { rawReintroduction = null } = {}) {
    const conflictId = `conflict:${operation.operationId}`;
    const currentRevision = head ? Number(head.revision) : null;
    const currentServerSeq = head ? Number(head.server_seq) : null;
    const ack = {
      operationId: operation.operationId,
      payloadHash: operation.payloadHash,
      status: "conflict",
      conflictId,
      conflictType,
      serverSeq: null,
      recordRevision: null,
      currentRecordRevision: currentRevision,
      currentServerSeq,
      currentPayload: rawReintroduction ? null : (head ? parseJson(head.payload_json) : null),
      currentPayloadHash: head?.payload_hash ?? null,
      currentOperationId: head?.operation_id ?? null,
      detectedAtHub: receivedAtHub,
      ...(rawReintroduction ? { redactedByCustomerDataRequest: true, requestId: rawReintroduction.requestIds.join(",") } : {}),
    };
    const proposedJson = rawReintroduction
      ? rawReintroductionMarker({
        operation,
        rawReintroduction,
        redactedAtHub: receivedAtHub,
        kind: "proposed_conflict",
        redactedProjection: rawReintroduction.wholeCustomerDeleted ? null : { ...operation, payload: rawReintroduction.proposedPayload },
      })
      : operation;
    const currentJson = rawReintroduction
      ? rawReintroductionMarker({
        operation,
        rawReintroduction,
        redactedAtHub: receivedAtHub,
        kind: "current_conflict",
        redactedProjection: head ? parseJson(head.payload_json) : null,
      })
      : (head ? parseJson(head.payload_json) : null);
    statements.insertConflict.run(
      conflictId,
      realmId,
      operation.operationId,
      conflictType,
      operation.storeName,
      operation.recordId,
      operation.baseRevision,
      currentRevision,
      currentServerSeq,
      operation.payloadHash,
      JSON.stringify(proposedJson),
      currentJson === null ? null : JSON.stringify(currentJson),
      "open",
      receivedAtHub,
    );
    statements.insertOperation.run(
      realmId,
      operation.operationId,
      operation.payloadHash,
      operationFingerprint,
      "conflict",
      operation.storeName,
      operation.recordId,
      operation.operation,
      operation.baseRevision,
      operation.clientRevision,
      null,
      null,
      JSON.stringify(proposedJson),
      JSON.stringify(ack),
      receivedAtHub,
    );
    return ack;
  }

  function redactStoredCustomerDataJson({ request, jsonValue, row, redactedAtHub, kind }) {
    if (jsonValue === null || jsonValue === undefined) return { changed: false, value: jsonValue };
    let value;
    try {
      value = typeof jsonValue === "string" ? parseJson(jsonValue) : structuredClone(jsonValue);
    } catch {
      return { changed: false, value: jsonValue };
    }
    if (value?.redactedByCustomerDataRequest && value.redactedProjection) {
      const projection = redactStoredCustomerDataJson({
        request,
        jsonValue: value.redactedProjection,
        row,
        redactedAtHub,
        kind: `${kind}_projection`,
      });
      if (!projection.changed) return { changed: false, value };
      const nextProjection = projection.value?.redactedByCustomerDataRequest
        ? projection.value.redactedProjection
        : projection.value;
      return {
        changed: true,
        value: customerDataRequestRedactionMarker({
          requestId: request.requestId,
          operationId: row.operation_id ?? value.operationId ?? null,
          payloadHash: row.payload_hash ?? value.payloadHash ?? null,
          storeName: row.store_name ?? value.storeName ?? CUSTOMER_WORKSPACE_STORE_NAME,
          recordId: row.record_id ?? value.recordId ?? request.customerId,
          redactedAtHub,
          kind,
          redactedProjection: nextProjection,
        }),
      };
    }
    const payload = value && typeof value === "object" && value.payload && typeof value.payload === "object"
      ? value.payload
      : (value && typeof value === "object" && value.id && value.storeId ? value : null);
    if (!payload) return { changed: false, value };
    const redacted = redactCustomerDataRequestHistoryPayload({
      request,
      workspacePayload: payload,
      actorId: "customer-data-request-history",
      deviceId: "customer-data-request-history",
      now: redactedAtHub,
    });
    if (!redacted.redactedTargets.length) return { changed: false, value };
    const redactedProjection = value.payload && typeof value.payload === "object"
      ? { ...value, payload: redacted.payload }
      : redacted.payload;
    return {
      changed: true,
      value: customerDataRequestRedactionMarker({
        requestId: request.requestId,
        operationId: row.operation_id ?? value.operationId ?? null,
        payloadHash: row.payload_hash ?? value.payloadHash ?? null,
        storeName: row.store_name ?? value.storeName ?? CUSTOMER_WORKSPACE_STORE_NAME,
        recordId: row.record_id ?? value.recordId ?? request.customerId,
        redactedAtHub,
        kind,
        redactedProjection,
      }),
    };
  }

  function buildCustomerWorkspaceHistoryRedactions({ request, operation, redactedAtHub }) {
    const operations = [];
    for (const row of statements.listOperationsForCustomerDataRequestRedaction.all(realmId, operation.storeName, operation.recordId, operation.operationId)) {
      const envelope = redactStoredCustomerDataJson({ request, jsonValue: row.envelope_json, row, redactedAtHub, kind: "operation" });
      if (!envelope.changed) continue;
      const ack = customerDataRequestRedactionMarker({
        requestId: request.requestId,
        operationId: row.operation_id,
        payloadHash: row.payload_hash,
        storeName: row.store_name,
        recordId: row.record_id,
        redactedAtHub,
        kind: "operation_ack",
        redactedProjection: { status: row.status },
      });
      operations.push({ operationId: row.operation_id, envelopeJson: JSON.stringify(envelope.value), ackJson: JSON.stringify(ack) });
    }
    const changes = [];
    for (const row of statements.listChangesForCustomerDataRequestRedaction.all(realmId, operation.storeName, operation.recordId, operation.operationId)) {
      const change = redactStoredCustomerDataJson({ request, jsonValue: row.change_json, row, redactedAtHub, kind: "change" });
      if (change.changed) changes.push({ serverSeq: row.server_seq, changeJson: JSON.stringify(change.value) });
    }
    const conflicts = [];
    for (const row of statements.listConflictsForCustomerDataRequestRedaction.all(realmId, operation.storeName, operation.recordId)) {
      const proposed = redactStoredCustomerDataJson({ request, jsonValue: row.proposed_json, row, redactedAtHub, kind: "conflict_proposed" });
      const current = redactStoredCustomerDataJson({ request, jsonValue: row.current_json, row, redactedAtHub, kind: "conflict_current" });
      if (proposed.changed || current.changed) {
        conflicts.push({
          conflictId: row.conflict_id,
          proposedJson: JSON.stringify(proposed.changed ? proposed.value : parseJson(row.proposed_json)),
          currentJson: row.current_json === null ? null : JSON.stringify(current.changed ? current.value : parseJson(row.current_json)),
        });
      }
    }
    return { operations, changes, conflicts };
  }

  function applyCustomerWorkspaceHistoryRedactions(redactions) {
    for (const item of redactions.operations) {
      statements.updateOperationRedaction.run(item.envelopeJson, item.ackJson, realmId, item.operationId);
    }
    for (const item of redactions.changes) {
      statements.updateChangeRedaction.run(item.changeJson, item.serverSeq);
    }
    for (const item of redactions.conflicts) {
      statements.updateConflictRedaction.run(item.proposedJson, item.currentJson, item.conflictId);
    }
  }

  function cleanupTargetExistsInPayload(payload, target) {
    if (!payload || !target?.storeName || !target?.recordId) return false;
    if (target.storeName === "customers") {
      return String(payload.customer?.id ?? "") === String(target.recordId) && (!target.field
        || (customerGeneralInformationTargetField(target.storeName, target.field)
          ? hasCustomerGeneralInformationField(target.storeName, payload.customer, target.field)
          : Object.prototype.hasOwnProperty.call(payload.customer ?? {}, target.field)));
    }
    const collectionByStore = {
      visits: "visits",
      intakes: "intakes",
      careRecords: "careRecords",
      chartSessions: "chartSessions",
      returnCheckIns: "returnCheckIns",
      careEpisodes: "careEpisodes",
      sharedNotes: "sharedNotes",
      salesProposals: "salesProposals",
      salesLedgerEntries: "salesLedgerEntries",
      benefitLedgerEntries: "benefitLedgerEntries",
    };
    const record = (payload[collectionByStore[target.storeName]] ?? []).find((item) => String(item?.id ?? "") === String(target.recordId));
    return Boolean(record && (!target.field || (customerGeneralInformationTargetField(target.storeName, target.field)
      ? hasCustomerGeneralInformationField(target.storeName, record, target.field) : Object.prototype.hasOwnProperty.call(record, target.field))));
  }

  function detectCustomerDataRequestRawReintroduction(operation, receivedAtHub) {
    if (operation.storeName !== CUSTOMER_WORKSPACE_STORE_NAME || operation.operation !== "upsert" || !operation.payload) return null;
    const storeId = String(operation.payload.storeId ?? "").trim();
    const customerId = String(operation.payload.id ?? operation.recordId ?? "").trim();
    if (!storeId || !customerId) return null;
    let proposedPayload = operation.payload;
    const requestIds = [];
    const targets = [];
    let wholeCustomerDeleted = false;
    const rows = statements.listCustomerDataRequestReceiptsForCustomer.all(realmId, storeId, customerId);
    for (const row of rows) {
      const receipt = publicCustomerDataRequestReceipt(row);
      const manifest = parseJson(row.request_fingerprint);
      const whole = manifest?.scope?.kind === 'all_customer';
      if (!whole && Number(operation.baseRevision) >= Number(receipt.recordRevision ?? 0)) continue;
      const summaryTargets = [
        ...(receipt.summary?.processedTargets ?? []),
        ...(receipt.summary?.redactedTargets ?? []),
      ].filter((target) => cleanupTargetExistsInPayload(proposedPayload, target));
      if (!summaryTargets.length) continue;
      // This manifest was admitted and committed by the PC. A receipt summary
      // alone lacks the general field kind/revision and cannot replace it.
      const general = manifest?.kind === CUSTOMER_GENERAL_INFORMATION_KIND;
      const admitted = general || whole ? normalizeCleanupRequest(manifest) : null;
      if ((general || whole) && (cleanupRequestFingerprint(admitted) !== row.request_fingerprint
        || admitted.requestId !== receipt.requestId || admitted.customerId !== receipt.customerId
        || admitted.storeId !== receipt.storeId || admitted.targetHash !== receipt.targetHash)) {
        throw new LocalHubRequestError(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "저장된 고객정보 요청 근거를 확인해주세요.");
      }
      const selected = general || whole ? admitted.targets.filter(target => summaryTargets.some(item =>
        item.storeName === target.storeName && item.recordId === target.recordId && item.field === target.field && item.hash === target.hash)) : null;
      if ((general || whole) && !selected.length) continue;
      const request = general || whole ? { ...admitted, targets: selected } : {
        requestId: receipt.requestId,
        kind: "health_record_delete",
        storeId: receipt.storeId,
        customerId: receipt.customerId,
        scope: { kind: "all_health", memoTargets: summaryTargets.filter((target) => target.field).map((target) => ({ storeName: target.storeName, recordId: target.recordId, field: target.field })) },
        targets: summaryTargets.map((target) => ({ ...target, customerId: receipt.customerId })),
        targetHash: receipt.targetHash,
        requestHash: receipt.requestHash ?? receipt.request_fingerprint ?? "customer-data-request-raw-reintroduced",
        requestedBy: { actorId: "customer-data-request-raw-reintroduced", storeId: receipt.storeId },
        deviceId: "customer-data-request-raw-reintroduced",
      };
      const redacted = redactCustomerDataRequestHistoryPayload({
        request,
        workspacePayload: proposedPayload,
        actorId: "customer-data-request-raw-reintroduced",
        deviceId: operation.deviceId,
        now: receivedAtHub,
      });
      if (general && !redacted.redactedTargets.length) continue;
      proposedPayload = redacted.payload;
      wholeCustomerDeleted ||= whole;
      requestIds.push(receipt.requestId);
      targets.push(...summaryTargets);
    }
    return requestIds.length ? { requestIds, targets, proposedPayload, wholeCustomerDeleted } : null;
  }

  // Local receipt only. Never expose a workspace, request credential or redacted source.
  function assignedChartReceipt(operationId) {
    const row = statements.getOperation.get(realmId, operationId);
    if (!row) return null;
    if (row.status !== "applied") return false;
    const operation = parseJson(row.envelope_json);
    return operation?.operationId === operationId && operation.storeName === CUSTOMER_WORKSPACE_STORE_NAME
      && !operation.redactedByCustomerDataRequest && /^assigned-import-v1:[0-9a-f]{64}:[0-9a-f]{64}$/.test(operation.authGrantId)
      ? operation.authGrantId : false;
  }

  async function processValidatedOperation(operation, operationFingerprint, authorization = {}) {
    const originalOperation = operation;
    const existingBeforeTransaction = statements.getOperation.get(realmId, operation.operationId);
    if (existingBeforeTransaction) {
      return existingOperationAck(existingBeforeTransaction, operation, operationFingerprint);
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = statements.getOperation.get(realmId, operation.operationId);
      if (existing) {
        db.exec("COMMIT");
        return existingOperationAck(existing, operation, operationFingerprint);
      }
      if (
        operation.transactionSize !== LOCAL_HUB_MAX_TRANSACTION_SIZE
        || operation.transactionIndex !== 0
      ) {
        throw new LocalHubRequestError(
          LOCAL_HUB_ERROR_CODES.TRANSACTION_GROUP_NOT_SUPPORTED,
          "1차 합성 슬라이스는 단일 연산 transaction만 허용합니다.",
        );
      }

      const head = statements.getHead.get(realmId, operation.storeName, operation.recordId);
      if (operation.storeName === CUSTOMER_WORKSPACE_STORE_NAME) {
        operation = { ...operation, payload: customerUseControls.prepareWrite(head ? parseJson(head.payload_json) : null, operation.payload) };
        customerUseControls.assertWrite(head ? parseJson(head.payload_json) : null, operation.payload);
      }
      const receivedAtHub = isoNow(now);
      const rawReintroduction = detectCustomerDataRequestRawReintroduction(operation, receivedAtHub);
      let conflictType = rawReintroduction ? CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.RAW_REINTRODUCED : null;
      if (!conflictType && !head && operation.baseRevision !== 0) {
        conflictType = LOCAL_HUB_ERROR_CODES.MISSING_BASE_REVISION;
      } else if (!conflictType && head && Number(head.revision) !== operation.baseRevision) {
        conflictType = Number(head.tombstone) === 1 && operation.operation === "upsert"
          ? LOCAL_HUB_ERROR_CODES.TOMBSTONE_STALE_UPDATE
          : LOCAL_HUB_ERROR_CODES.SAME_BASE_REVISION;
      } else if (!conflictType && head && Number(head.tombstone) === 1 && operation.operation === "upsert") {
        conflictType = LOCAL_HUB_ERROR_CODES.TOMBSTONE_STALE_UPDATE;
      }
      if (!conflictType && head && operation.storeName === CUSTOMER_WORKSPACE_STORE_NAME) {
        const semanticConflict = firstCustomerWorkspaceConflict(operation.payload, parseJson(head.payload_json));
        conflictType = semanticConflict?.code ?? null;
      }
      if (!conflictType) {
        conflictType = editFenceConflict(operation, head, authorization);
      }

      // A field transfer is an explicit one-record addition. Its draft stays on
      // the device if the assignment, head or edit fence changed during hashing.
      if (authorization.assertAssignedImport && (conflictType || authorization.assertAssignedImport() !== true)) {
        throw new LocalHubRequestError("ASSIGNED_IMPORT_CONFLICT", "담당과 최신 방문을 다시 확인해 주세요.");
      }
      if (conflictType) {
        const ack = persistConflict(originalOperation, operationFingerprint, head, conflictType, receivedAtHub, { rawReintroduction });
        db.exec("COMMIT");
        return ack;
      }

      const recordRevision = Number(head?.revision ?? 0) + 1;
      const change = {
        contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
        realmId,
        operationId: operation.operationId,
        deviceId: operation.deviceId,
        transactionId: operation.transactionId,
        transactionIndex: operation.transactionIndex,
        transactionSize: operation.transactionSize,
        storeName: operation.storeName,
        recordId: operation.recordId,
        operation: operation.operation,
        baseRevision: operation.baseRevision,
        clientRevision: operation.clientRevision,
        recordRevision,
        serverSeq: null,
        tombstone: operation.tombstone,
        payload: operation.payload,
        payloadHash: operation.payloadHash,
        ...(originalOperation.payload?.metadata?.customerUseProjection ? { composedForCustomerUse: true } : {}),
        committedAtHub: receivedAtHub,
      };
      const changeInsert = statements.insertChange.run(
        realmId,
        operation.transactionId,
        operation.transactionIndex,
        operation.transactionSize,
        operation.operationId,
        operation.storeName,
        operation.recordId,
        recordRevision,
        operation.tombstone ? 1 : 0,
        operation.payloadHash,
        JSON.stringify(change),
        receivedAtHub,
      );
      const serverSeq = Number(changeInsert.lastInsertRowid);
      change.serverSeq = serverSeq;
      db.prepare("UPDATE change_log SET change_json = ? WHERE server_seq = ?")
        .run(JSON.stringify(change), serverSeq);
      statements.upsertHead.run(
        realmId,
        operation.storeName,
        operation.recordId,
        recordRevision,
        operation.tombstone ? 1 : 0,
        JSON.stringify(operation.payload),
        operation.payloadHash,
        serverSeq,
        operation.operationId,
        receivedAtHub,
      );
      const ack = {
        operationId: operation.operationId,
        payloadHash: operation.payloadHash,
        status: "applied",
        serverSeq,
        recordRevision,
      };
      statements.insertOperation.run(
        realmId,
        operation.operationId,
        operation.payloadHash,
        operationFingerprint,
        "applied",
        operation.storeName,
        operation.recordId,
        operation.operation,
        operation.baseRevision,
        operation.clientRevision,
        recordRevision,
        serverSeq,
        JSON.stringify(originalOperation),
        JSON.stringify(ack),
        receivedAtHub,
      );
      db.exec("COMMIT");
      return ack;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // The transaction may already have been rolled back by SQLite.
      }
      throw error;
    }
  }

  function publicCustomerDataRequestReceipt(row) {
    if (!row) return null;
    return {
      requestId: row.request_id,
      storeId: row.store_id,
      customerId: row.customer_id,
      targetHash: row.target_hash,
      status: row.status,
      operationId: row.operation_id ?? null,
      recordRevision: row.record_revision === null ? null : Number(row.record_revision),
      serverSeq: row.server_seq === null ? null : Number(row.server_seq),
      payloadHash: row.payload_hash ?? null,
      processedAtHub: row.processed_at_hub,
      summary: parseJson(row.summary_json),
    };
  }

  function cleanupSyncEvidence(items, { operations = [], pullRows = null } = {}) {
    const bundles = new Map();
    const byOperation = new Map(operations.map(operation => [operation.operationId, operation]));
    const values = items.map((original, index) => {
      // Privacy evidence never turns a rejected/tampered envelope into an
      // accepted original. Preserve attribution and immutable-ID failures.
      if (!pullRows && original.status === "rejected") return original;
      const operation = byOperation.get(original.operationId);
      // A cleanup may have committed after the operation ACK was prepared.
      // Read the durable final result before returning a success ACK.
      const persisted = operation ? statements.getOperation.get(realmId, operation.operationId) : null;
      const storedAck = persisted ? parseJson(persisted.ack_json) : null;
      const item = storedAck?.redactedByCustomerDataRequest ? storedAck : original;
      if ((item.storeName ?? operation?.storeName) !== CUSTOMER_WORKSPACE_STORE_NAME) return original;
      const markerReceipt = item.requestId ? statements.getCustomerDataRequestReceipt.get(realmId, item.requestId) : null;
      const storeId = item.payload?.storeId ?? operation?.payload?.storeId ?? markerReceipt?.store_id;
      const customerId = item.recordId ?? operation?.recordId;
      if (!storeId || !customerId) return original;
      const receipts = statements.listCustomerDataRequestReceiptsForCustomer.all(realmId, storeId, customerId)
        .sort((left, right) => Number(left.server_seq) - Number(right.server_seq));
      if (!receipts.length) return original;
      for (const row of receipts) bundles.set(row.request_id, createCustomerDataRequestSyncBundle({
        realmId, request: parseJson(row.request_fingerprint), receipt: publicCustomerDataRequestReceipt(row), includeManagedSalesCopies: true,
      }));
      const customerDataRequestIds = receipts.map(row => row.request_id);
      if (item.redactedByCustomerDataRequest) return {
        contractVersion: DEVICE_SYNC_CONTRACT_VERSION, realmId, storeId,
        storeName: CUSTOMER_WORKSPACE_STORE_NAME, recordId: customerId,
        operationId: item.operationId, payloadHash: item.payloadHash,
        redactedByCustomerDataRequest: true, customerDataRequestIds,
        ...(pullRows ? { serverSeq: Number(pullRows[index].server_seq) }
          : { status: CUSTOMER_DATA_REQUEST_REDACTED_ACK }),
      };
      return { ...original, customerDataRequestIds };
    });
    return { values, customerDataRequests: [...bundles.values()] };
  }

  function duplicateCustomerDataRequestResult(row) {
    const receipt = publicCustomerDataRequestReceipt(row);
    return {
      contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
      realmId,
      storeId: receipt.storeId,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
      status: "duplicate",
      requestId: receipt.requestId,
      customerId: receipt.customerId,
      receipt,
      head: {
        recordRevision: receipt.recordRevision,
        serverSeq: receipt.serverSeq,
        payloadHash: receipt.payloadHash,
        operationId: receipt.operationId,
      },
      summary: receipt.summary,
    };
  }

  function customerDataRequestStatus(input = {}) {
    const request = normalizeCleanupRequestForStatus(input);
    const receipt = statements.getCustomerDataRequestReceipt.get(realmId, request.requestId);
    if (receipt && (receipt.store_id !== request.storeId || receipt.customer_id !== request.customerId)) {
      throw new LocalHubRequestError(
        CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.REQUEST_REUSED,
        "같은 고객정보 요청 ID의 범위가 다릅니다.",
      );
    }
    const head = statements.getHead.get(realmId, CUSTOMER_WORKSPACE_STORE_NAME, request.customerId);
    if (head) {
      const payload = parseJson(head.payload_json);
      if (String(payload?.id ?? "") !== request.customerId || String(payload?.storeId ?? "") !== request.storeId) {
        throw new LocalHubRequestError(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.NOT_FOUND, "현재 PC의 고객 작업공간과 요청 범위가 일치하지 않습니다.");
      }
    }
    return {
      contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
      realmId,
      storeId: request.storeId,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
      status: receipt ? "known" : "pending",
      requestId: request.requestId,
      customerId: request.customerId,
      receipt: publicCustomerDataRequestReceipt(receipt),
      head: head ? publicHead(head) : null,
    };
  }

  // Internal only: public status/sync receipts never gain a caller-supplied
  // manifest. Planning uses the immutable request admitted by this PC.
  async function customerDataRequestManagedManifest(input, expectedReceipt) {
    const scope = normalizeCleanupRequestForStatus(input);
    const row = statements.getCustomerDataRequestReceipt.get(realmId, scope.requestId);
    if (!row || !["processed", "partial"].includes(row.status)
      || row.store_id !== scope.storeId || row.customer_id !== scope.customerId
      || canonicalizeJson(publicCustomerDataRequestReceipt(row)) !== canonicalizeJson(expectedReceipt)) return null;
    try {
      const request = normalizeCleanupRequest(parseJson(row.request_fingerprint));
      if (cleanupRequestFingerprint(request) !== row.request_fingerprint
        || request.requestId !== scope.requestId || request.storeId !== scope.storeId || request.customerId !== scope.customerId
        || request.targetHash !== row.target_hash
        || await customerDataRequestAdmissionHash(request, request.requestedBy, request.deviceId) !== request.requestHash
        || await stableHash({ version: 1, storeId: request.storeId, customerId: request.customerId,
          scope: request.scope, targets: request.targets }) !== request.targetHash) return null;
      const current = statements.getCustomerDataRequestReceipt.get(realmId, scope.requestId);
      if (!current || current.request_fingerprint !== row.request_fingerprint
        || canonicalizeJson(publicCustomerDataRequestReceipt(current)) !== canonicalizeJson(expectedReceipt)) return null;
      return request;
    } catch { return null; }
  }

  async function processCustomerDataRequest(input = {}, context = {}) {
    const request = normalizeCleanupRequest(input);
    const requestFingerprint = cleanupRequestFingerprint(request);
    const existingBefore = statements.getCustomerDataRequestReceipt.get(realmId, request.requestId);
    if (existingBefore) {
      if (existingBefore.request_fingerprint !== requestFingerprint) {
        throw new LocalHubRequestError(
          CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.REQUEST_REUSED,
          "같은 고객정보 요청 ID에 다른 대상을 사용할 수 없습니다.",
        );
      }
      return duplicateCustomerDataRequestResult(existingBefore);
    }
    const head = statements.getHead.get(realmId, CUSTOMER_WORKSPACE_STORE_NAME, request.customerId);
    if (!head || Number(head.tombstone) === 1) {
      throw new LocalHubRequestError(
        CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.NOT_FOUND,
        "현재 PC에 요청 고객의 작업공간 원문이 없습니다.",
      );
    }
    const receivedAtHub = isoNow(now);
    const prepared = await prepareCustomerDataRequestCleanup({
      request,
      workspacePayload: parseJson(head.payload_json),
      actor: context.actor,
      deviceId: context.deviceId,
      now: receivedAtHub,
    });
    const operationId = `customer-data-request:${request.requestId}`;
    const recordRevision = Number(head.revision) + 1;
    const operation = {
      contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
      realmId,
      operationId,
      deviceId: String(context.deviceId ?? "customer-data-request").trim() || "customer-data-request",
      deviceSeq: recordRevision,
      actorId: prepared.actor.actorId,
      authGrantId: String(context.authGrantId ?? "local_customer_data_request").trim() || "local_customer_data_request",
      transactionId: operationId,
      transactionIndex: 0,
      transactionSize: 1,
      storeName: CUSTOMER_WORKSPACE_STORE_NAME,
      recordId: request.customerId,
      operation: "upsert",
      baseRevision: Number(head.revision),
      clientRevision: recordRevision,
      tombstone: false,
      payload: prepared.cleanedPayload,
      payloadHash: null,
      authoredAt: receivedAtHub,
      safetyBoundary: DEVICE_SYNC_SAFETY_BOUNDARY,
    };
    operation.payloadHash = await computePayloadHash(operation);
    const operationFingerprint = await computeOperationFingerprint(operation);
    const summary = { ...prepared.summary, operationId, recordRevision, payloadHash: operation.payloadHash };

    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = statements.getCustomerDataRequestReceipt.get(realmId, request.requestId);
      if (existing) {
        if (existing.request_fingerprint !== requestFingerprint) {
          throw new LocalHubRequestError(
            CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.REQUEST_REUSED,
            "같은 고객정보 요청 ID에 다른 대상을 사용할 수 없습니다.",
          );
        }
        db.exec("COMMIT");
        return duplicateCustomerDataRequestResult(existing);
      }
      const currentHead = statements.getHead.get(realmId, CUSTOMER_WORKSPACE_STORE_NAME, request.customerId);
      if (!currentHead || Number(currentHead.tombstone) === 1
        || Number(currentHead.revision) !== Number(head.revision)
        || currentHead.payload_hash !== head.payload_hash) {
        throw new LocalHubRequestError(
          CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.TARGET_STALE,
          "요청 대상 원문이 접수 뒤 변경되었습니다. 다시 확인해주세요.",
        );
      }
      if (typeof context.assertCurrent === "function") context.assertCurrent();
      const change = {
        contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
        realmId,
        operationId: operation.operationId,
        deviceId: operation.deviceId,
        transactionId: operation.transactionId,
        transactionIndex: 0,
        transactionSize: 1,
        storeName: operation.storeName,
        recordId: operation.recordId,
        operation: operation.operation,
        baseRevision: operation.baseRevision,
        clientRevision: operation.clientRevision,
        recordRevision,
        serverSeq: null,
        tombstone: false,
        payload: operation.payload,
        payloadHash: operation.payloadHash,
        committedAtHub: receivedAtHub,
      };
      const changeInsert = statements.insertChange.run(
        realmId,
        operation.transactionId,
        0,
        1,
        operation.operationId,
        operation.storeName,
        operation.recordId,
        recordRevision,
        0,
        operation.payloadHash,
        JSON.stringify(change),
        receivedAtHub,
      );
      const serverSeq = Number(changeInsert.lastInsertRowid);
      change.serverSeq = serverSeq;
      db.prepare("UPDATE change_log SET change_json = ? WHERE server_seq = ?")
        .run(JSON.stringify(change), serverSeq);
      statements.upsertHead.run(
        realmId,
        operation.storeName,
        operation.recordId,
        recordRevision,
        0,
        JSON.stringify(operation.payload),
        operation.payloadHash,
        serverSeq,
        operation.operationId,
        receivedAtHub,
      );
      const ack = { operationId, payloadHash: operation.payloadHash, status: "applied", serverSeq, recordRevision };
      statements.insertOperation.run(
        realmId,
        operation.operationId,
        operation.payloadHash,
        operationFingerprint,
        "applied",
        operation.storeName,
        operation.recordId,
        operation.operation,
        operation.baseRevision,
        operation.clientRevision,
        recordRevision,
        serverSeq,
        JSON.stringify(operation),
        JSON.stringify(ack),
        receivedAtHub,
      );
      applyCustomerWorkspaceHistoryRedactions(buildCustomerWorkspaceHistoryRedactions({ request, operation, redactedAtHub: receivedAtHub }));
      statements.insertCustomerDataRequestReceipt.run(
        realmId,
        request.requestId,
        request.storeId,
        request.customerId,
        request.targetHash,
        requestFingerprint,
        prepared.state,
        operationId,
        recordRevision,
        serverSeq,
        operation.payloadHash,
        JSON.stringify(summary),
        receivedAtHub,
      );
      customerDeviceResults.capture(request.requestId, context.deviceRoster ?? []);
      const receipt = statements.getCustomerDataRequestReceipt.get(realmId, request.requestId);
      db.exec("COMMIT");
      return {
        contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
        realmId,
        storeId: request.storeId,
        syntheticDataOnly: true,
        realCustomerDataAllowed: false,
        status: prepared.state,
        requestId: request.requestId,
        customerId: request.customerId,
        receipt: publicCustomerDataRequestReceipt(receipt),
        head: { recordRevision, serverSeq, payloadHash: operation.payloadHash, operationId },
        summary,
      };
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  function normalizeCleanupRequestForStatus(input = {}) {
    const requestId = String(input.requestId ?? input.id ?? "").trim();
    const storeId = String(input.storeId ?? "").trim();
    const customerId = String(input.customerId ?? "").trim();
    if (!requestId || !storeId || !customerId) {
      throw new LocalHubRequestError(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "고객정보 요청 상태 범위가 필요합니다.");
    }
    return { requestId, storeId, customerId };
  }

  async function push(request = {}, trustedContext = {}) {
    if (!Array.isArray(request.operations) || !String(request.deviceId ?? "").trim()) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.INVALID_REQUEST,
        "push에는 deviceId와 operations 배열이 필요합니다.",
      );
    }
    if (Buffer.byteLength(JSON.stringify(request), "utf8") > LOCAL_HUB_MAX_PUSH_BYTES) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.BATCH_TOO_LARGE,
        "한 push 본문은 1 MiB를 넘을 수 없습니다.",
      );
    }
    const operations = request.operations;
    if (operations.length > LOCAL_HUB_MAX_PUSH_OPERATIONS) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.BATCH_TOO_LARGE,
        `한 push는 최대 ${LOCAL_HUB_MAX_PUSH_OPERATIONS}개 연산만 허용합니다.`,
      );
    }
    if (request.contractVersion !== DEVICE_SYNC_CONTRACT_VERSION || request.realmId !== realmId) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.REALM_MISMATCH,
        "허브 Realm 또는 계약 버전이 일치하지 않습니다.",
      );
    }

    const verifiedOfflineOperationIds = trustedContext?.verifiedOfflineOperationIds instanceof Set
      ? trustedContext.verifiedOfflineOperationIds
      : new Set();
    const acknowledgements = [];
    for (const candidate of operations) {
      try {
        const operation = await assertValidSyncEnvelope(candidate);
        if (operation.realmId !== realmId) {
          throw new LocalHubRequestError(
            LOCAL_HUB_ERROR_CODES.REALM_MISMATCH,
            "연산 Realm이 허브와 일치하지 않습니다.",
          );
        }
        if (request.deviceId && request.deviceId !== operation.deviceId) {
          throw new LocalHubRequestError(
            LOCAL_HUB_ERROR_CODES.DEVICE_MISMATCH,
            "요청 장치와 연산 장치가 일치하지 않습니다.",
          );
        }
        const assertAssignedImport = trustedContext?.assertAssignedImport;
        if (String(operation.authGrantId).startsWith("assigned-import-v1:") || assertAssignedImport) {
          if (typeof assertAssignedImport !== "function" || operations.length !== 1
            || !String(operation.authGrantId).startsWith("assigned-import-v1:")
            || operation.storeName !== CUSTOMER_WORKSPACE_STORE_NAME) {
            throw new LocalHubRequestError("ASSIGNED_CHART_DENIED", "등록 기기와 직원 승인을 확인해 주세요.");
          }
        }
        const operationFingerprint = await computeOperationFingerprint(operation);
        acknowledgements.push(await processValidatedOperation(operation, operationFingerprint, {
          assertAssignedImport,
          verifiedLocalOperation: String(operation.authGrantId ?? "").startsWith("offline_author_")
            && verifiedOfflineOperationIds.has(operation.operationId),
        }));
      } catch (error) {
        acknowledgements.push(rejectedAck(candidate, error));
      }
    }
    const cleanupEvidence = cleanupSyncEvidence(acknowledgements, { operations });
    return {
      contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
      realmId,
      syntheticDataOnly: true,
      acknowledgements: cleanupEvidence.values,
      ...(cleanupEvidence.customerDataRequests.length ? { customerDataRequests: cleanupEvidence.customerDataRequests } : {}),
      serverHighWatermark: getHighWatermark(),
    };
  }

  function pull({
    requestedRealmId = realmId,
    afterServerSeq = 0,
    limit = LOCAL_HUB_DEFAULT_PULL_LIMIT,
    highWatermarkServerSeq = null,
    programScope = null,
  } = {}) {
    if (requestedRealmId !== realmId) {
      throw new LocalHubRequestError(
        LOCAL_HUB_ERROR_CODES.REALM_MISMATCH,
        "pull Realm이 허브와 일치하지 않습니다.",
      );
    }
    const after = Math.max(0, Number(afterServerSeq) || 0);
    const currentHighWatermark = getHighWatermark();
    const highWatermark = highWatermarkServerSeq === null
      ? currentHighWatermark
      : Math.min(currentHighWatermark, Math.max(0, Number(highWatermarkServerSeq) || 0));
    const safeLimit = Math.max(
      1,
      Math.min(LOCAL_HUB_MAX_PULL_LIMIT, Number(limit) || LOCAL_HUB_DEFAULT_PULL_LIMIT),
    );
    const rows = programScope
      ? statements.pullStorePrograms.all(realmId, after, highWatermark, programScope.storeId, safeLimit + 1)
      : statements.pull.all(realmId, after, highWatermark, safeLimit + 1);
    const pageRows = rows.slice(0, safeLimit);
    const cleanupEvidence = cleanupSyncEvidence(pageRows.map(row => parseJson(row.change_json)), { pullRows: pageRows });
    const changes = cleanupEvidence.values;
    if (programScope?.priorCopy === true) {
      // Legacy registrations may need cleanup notices even when this page
      // contains no programs. Keep those separate from the visible cursor.
      const through = rows.length > safeLimit ? changes.at(-1).serverSeq : highWatermark;
      const receipts = db.prepare(`SELECT * FROM customer_data_request_receipts
        WHERE realm_id=? AND store_id=? AND server_seq>? AND server_seq<=? ORDER BY server_seq`)
        .all(realmId, programScope.storeId, after, through);
      for (const row of receipts) cleanupEvidence.customerDataRequests.push(createCustomerDataRequestSyncBundle({
        realmId, request:parseJson(row.request_fingerprint), receipt:publicCustomerDataRequestReceipt(row),
        includeManagedSalesCopies:true,
      }));
    }
    return {
      contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
      realmId,
      syntheticDataOnly: true,
      changes,
      ...(cleanupEvidence.customerDataRequests.length ? { customerDataRequests: cleanupEvidence.customerDataRequests } : {}),
      nextAfterServerSeq: changes.at(-1)?.serverSeq ?? after,
      highWatermarkServerSeq: highWatermark,
      hasMore: rows.length > safeLimit,
    };
  }

  function getRecordHead(storeName, recordId) {
    const head = statements.getHead.get(realmId, storeName, String(recordId));
    if (!head) return null;
    return {
      realmId,
      storeName,
      recordId: String(recordId),
      revision: Number(head.revision),
      tombstone: Number(head.tombstone) === 1,
      payload: parseJson(head.payload_json),
      payloadHash: head.payload_hash,
      serverSeq: Number(head.server_seq),
      operationId: head.operation_id,
      updatedAtHub: head.updated_at_hub,
    };
  }

  function listRecordHeads(storeName) {
    const normalizedStoreName = String(storeName ?? "").trim();
    if (!normalizedStoreName) throw new LocalHubRequestError(LOCAL_HUB_ERROR_CODES.INVALID_REQUEST, "storeName이 필요합니다.");
    return statements.listHeads.all(realmId, normalizedStoreName).map((head) => ({
      realmId,
      storeName: normalizedStoreName,
      recordId: String(head.record_id),
      revision: Number(head.revision),
      tombstone: Number(head.tombstone) === 1,
      payload: parseJson(head.payload_json),
      payloadHash: head.payload_hash,
      serverSeq: Number(head.server_seq),
      operationId: head.operation_id,
      updatedAtHub: head.updated_at_hub,
    }));
  }

  function listConflicts() {
    return statements.listConflicts.all(realmId).map((row) => ({
      id: row.conflict_id,
      type: row.conflict_type,
      operationId: row.operation_id,
      storeName: row.store_name,
      recordId: row.record_id,
      baseRevision: Number(row.base_revision),
      currentRecordRevision: row.current_revision === null ? null : Number(row.current_revision),
      currentServerSeq: row.current_server_seq === null ? null : Number(row.current_server_seq),
      payloadHash: row.payload_hash,
      proposed: parseJson(row.proposed_json),
      current: parseJson(row.current_json),
      status: row.status,
      detectedAtHub: row.detected_at_hub,
    }));
  }

  function getDiagnostics() {
    return {
      realmId,
      databasePath: resolvedPath,
      operationCount: Number(statements.operationCount.get(realmId).count),
      changeCount: Number(statements.changeCount.get(realmId).count),
      conflictCount: Number(statements.conflictCount.get(realmId).count),
      serverHighWatermark: getHighWatermark(),
      safetyBoundary: LOCAL_HUB_SAFETY_BOUNDARY,
    };
  }

  return {
    boundary: LOCAL_HUB_SAFETY_BOUNDARY,
    readSchemaVersion() {
      const version = db.prepare("SELECT value FROM hub_meta WHERE key='schema_version'").get()?.value;
      const contract = db.prepare("SELECT value FROM hub_meta WHERE key='contract_version'").get()?.value;
      if (version !== String(LOCAL_HUB_SCHEMA_VERSION) || contract !== String(DEVICE_SYNC_CONTRACT_VERSION)) throw Object.assign(new Error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"), { code: "HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE" });
      return Number(version);
    },
    realmId,
    databasePath: resolvedPath,
    push,
    pull,
    editSession,
    customerDataUseExchange: customerUseControls.exchange,
    customerDataUseControls: customerUseControls.list,
    receiveCustomerUseAcknowledgements: customerUseControls.receive,
    customerUseReadProjection: customerUseControls.project,
    customerUseWorkspaces(storeId) {
      return [...new Set(customerUseControls.list(storeId).map(row => row.customerId))].map(customerId => {
        const head = getRecordHead(CUSTOMER_WORKSPACE_STORE_NAME, customerId);
        return head && { ...head, recordRevision: head.revision, committedAtHub: head.updatedAtHub,
          payload: null, customerUseProjection: customerUseControls.project(head.payload) };
      }).filter(Boolean);
    },
    customerDataRequestStatus,
    customerDataRequestManagedManifest,
    customerDataRequestDeviceSummary(input, roster = []) {
      const result = customerDataRequestStatus(input);
      if (result.receipt) customerDeviceResults.capture(input.requestId, roster);
      return customerDeviceResults.summary(input.requestId);
    },
    receiveCustomerDeviceResults: customerDeviceResults.receive,
    nextCustomerNativeResultRevision: customerDeviceResults.nextNativeRevision,
    customerDeviceResultRequests(binding) {
      return db.prepare("SELECT * FROM customer_data_request_receipts WHERE realm_id=? AND store_id=? ORDER BY server_seq")
        .all(realmId, binding.storeId).filter(row => {
          const device = customerDeviceResults.summary(row.request_id)?.devices.find(d => d.deviceId === binding.deviceId
            && d.bindingHash === customerDeviceResultHash(binding));
          return device?.state !== "complete";
        }).map(row => createCustomerDataRequestSyncBundle({ realmId, request: parseJson(row.request_fingerprint), receipt: publicCustomerDataRequestReceipt(row), includeManagedSalesCopies: true }));
    },
    processCustomerDataRequest,
    getRecordHead,
    assignedChartReceipt,
    listRecordHeads,
    listConflicts,
    getDiagnostics,
    close: () => db.close(),
  };
}
