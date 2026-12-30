import { mkdirSync } from "node:fs";
import { Buffer } from "node:buffer";
import { dirname, resolve } from "node:path";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createRecordingHistory } from "./recordingHistory.js";

export const AUDIO_SCHEMA_VERSION = 1;
export const AUDIO_MAX_CHUNK_BYTES = 256 * 1024;
export const AUDIO_MAX_SEGMENT_BYTES = 30 * 1024 * 1024;
export const AUDIO_ERROR_CODES = Object.freeze({
  INVALID_AUDIO_REQUEST: "INVALID_AUDIO_REQUEST",
  AUDIO_SCOPE_MISMATCH: "AUDIO_SCOPE_MISMATCH",
  AUDIO_IDENTITY_MISMATCH: "AUDIO_IDENTITY_MISMATCH",
  AUDIO_UPLOAD_CONFLICT: "AUDIO_UPLOAD_CONFLICT",
  AUDIO_CHUNK_TOO_LARGE: "AUDIO_CHUNK_TOO_LARGE",
  AUDIO_SEGMENT_TOO_LARGE: "AUDIO_SEGMENT_TOO_LARGE",
  AUDIO_HASH_MISMATCH: "AUDIO_HASH_MISMATCH",
  AUDIO_INCOMPLETE: "AUDIO_INCOMPLETE",
  AUDIO_NOT_FOUND: "AUDIO_NOT_FOUND",
  REVISION_CONFLICT: "REVISION_CONFLICT",
  DELETE_NOT_ALLOWED: "DELETE_NOT_ALLOWED",
  ENGINE_REQUIRED: "ENGINE_REQUIRED",
});

export class AudioStoreError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "AudioStoreError";
    this.code = code;
    this.details = details;
  }
}

function databasePathFor(path) {
  if (path === ":memory:") return path;
  const absolute = resolve(path);
  mkdirSync(dirname(absolute), { recursive: true });
  return absolute;
}

function nowMs(now) {
  const value = typeof now === "function" ? now() : now;
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function hashBytes(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("base64url")}`;
}

function fingerprint(value) {
  return hashBytes(Buffer.from(JSON.stringify(value), "utf8"));
}

function decodeBase64(value, name) {
  const encoded = String(value ?? "");
  if (encoded.length === 0 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, `${name} 형식이 올바르지 않습니다.`);
  }
  return Buffer.from(encoded, "base64");
}

function assertId(value, name) {
  const id = String(value ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, `${name} 형식이 올바르지 않습니다.`);
  }
  return id;
}

function assertActorId(value) {
  const id = String(value ?? "").trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M}._:-]{0,127}$/u.test(id)) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "actorId 형식이 올바르지 않습니다.");
  }
  return id;
}

function assertHash(value, name = "contentHash") {
  const hash = String(value ?? "").trim();
  if (!/^sha256:[A-Za-z0-9_-]{43}$/.test(hash)) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, `${name} 형식이 올바르지 않습니다.`);
  }
  return hash;
}

function assertIso(value, name) {
  const ms = Date.parse(String(value ?? ""));
  if (!Number.isFinite(ms)) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, `${name} 시각이 올바르지 않습니다.`);
  }
  return { value: new Date(ms).toISOString(), ms };
}

function transaction(db, callback) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = callback();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw error;
  }
}

function normalizePolicy(policy, fallbackVersion = 1) {
  const mode = String(policy?.mode ?? "off");
  if (!new Set(["off", "after_confirmation", "days_after_confirmation"]).has(mode)) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "지원하지 않는 음성 보관 정책입니다.");
  }
  const days = mode === "days_after_confirmation" ? Number(policy?.days) : null;
  if (mode === "days_after_confirmation" && (!Number.isSafeInteger(days) || days < 1)) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "보관 일수는 1 이상의 정수여야 합니다.");
  }
  const version = policy?.version === undefined ? fallbackVersion : Number(policy.version);
  if (!Number.isInteger(version) || version < 1 || version > 2_147_483_647) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "보관 정책 version이 올바르지 않습니다.");
  }
  return { version, mode, days };
}

function normalizeScope(scope) {
  if (scope?.kind === "visit") {
    return {
      kind: "visit",
      customerId: assertId(scope.customerId, "customerId"),
      visitId: assertId(scope.visitId, "visitId"),
      intakeDraftId: null,
    };
  }
  if (scope?.kind === "intake_draft") {
    return {
      kind: "intake_draft",
      customerId: null,
      visitId: null,
      intakeDraftId: assertId(scope.intakeDraftId, "intakeDraftId"),
    };
  }
  throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "지원하지 않는 녹음 귀속입니다.");
}

function publicScope(row) {
  return row.scope_kind === "visit"
    ? { kind: "visit", customerId: row.customer_id, visitId: row.visit_id }
    : { kind: "intake_draft", intakeDraftId: row.intake_draft_id };
}

function sameScope(left, right) {
  return left?.kind === right?.kind
    && (left?.kind === "visit"
      ? left.customerId === right.customerId && left.visitId === right.visitId
      : left?.intakeDraftId === right?.intakeDraftId);
}

export function createAudioStore({
  databasePath = ":memory:",
  realmId,
  securityPepper,
  now = () => new Date(),
} = {}) {
  if (!String(realmId ?? "").startsWith("demo-")) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "audio store는 demo Realm만 허용합니다.");
  }
  const pepper = Buffer.from(securityPepper ?? "");
  if (pepper.length < 32) {
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "audio store 보안 pepper가 필요합니다.");
  }
  const key = Buffer.from(hkdfSync(
    "sha256",
    pepper,
    Buffer.from(String(realmId), "utf8"),
    Buffer.from("body-conditioner/audio-store/aes-gcm/v1", "utf8"),
    32,
  ));
  const resolvedPath = databasePathFor(databasePath);
  const db = new DatabaseSync(resolvedPath, { timeout: 5_000 });
  let closed = false;
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS audio_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS retention_policies (
      store_id TEXT PRIMARY KEY, version INTEGER NOT NULL, mode TEXT NOT NULL,
      days INTEGER, updated_at_ms INTEGER NOT NULL, updated_by TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS retention_policy_history (
      store_id TEXT NOT NULL, version INTEGER NOT NULL, mode TEXT NOT NULL, days INTEGER,
      effective_at_ms INTEGER NOT NULL, updated_by TEXT NOT NULL,
      PRIMARY KEY (store_id, version)
    );
    CREATE TABLE IF NOT EXISTS recordings (
      recording_id TEXT PRIMARY KEY, realm_id TEXT NOT NULL, store_id TEXT NOT NULL,
      device_id TEXT NOT NULL, actor_id TEXT NOT NULL, offline_authorization_id TEXT NOT NULL,
      scope_kind TEXT NOT NULL, customer_id TEXT, visit_id TEXT, intake_draft_id TEXT,
      started_at_ms INTEGER NOT NULL, stopped_at_ms INTEGER, state TEXT NOT NULL,
      policy_version INTEGER NOT NULL, policy_mode TEXT NOT NULL, policy_days INTEGER,
      immutable_fingerprint TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      created_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS segments (
      segment_id TEXT PRIMARY KEY, recording_id TEXT NOT NULL, sequence INTEGER NOT NULL,
      start_sample INTEGER NOT NULL, end_sample INTEGER NOT NULL, sample_rate INTEGER NOT NULL,
      channels INTEGER NOT NULL, codec TEXT NOT NULL, started_at_ms INTEGER NOT NULL,
      ended_at_ms INTEGER NOT NULL, byte_length INTEGER NOT NULL, content_hash TEXT NOT NULL,
      immutable_fingerprint TEXT NOT NULL, state TEXT NOT NULL, receipt_id TEXT,
      pc_acknowledged_at_ms INTEGER, protected INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1, processing_state TEXT NOT NULL DEFAULT 'engine_required',
      transcript_cipher BLOB, transcript_iv BLOB, transcript_tag BLOB,
      draft_cipher BLOB, draft_iv BLOB, draft_tag BLOB,
      confirmed_summary_id TEXT, confirmed_at_ms INTEGER, applied_record_id TEXT,
      applied_at_ms INTEGER, applied_receipt_id TEXT, error_code TEXT,
      deleted_at_ms INTEGER, delete_reason TEXT,
      FOREIGN KEY (recording_id) REFERENCES recordings(recording_id)
    );
    CREATE TABLE IF NOT EXISTS uploads (
      upload_id TEXT PRIMARY KEY, segment_id TEXT NOT NULL UNIQUE, chunk_size INTEGER NOT NULL,
      next_chunk_index INTEGER NOT NULL DEFAULT 0, next_offset INTEGER NOT NULL DEFAULT 0,
      committed_at_ms INTEGER, receipt_id TEXT,
      FOREIGN KEY (segment_id) REFERENCES segments(segment_id)
    );
    CREATE TABLE IF NOT EXISTS audio_chunks (
      upload_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, byte_offset INTEGER NOT NULL,
      byte_length INTEGER NOT NULL, chunk_hash TEXT NOT NULL,
      cipher BLOB NOT NULL, iv BLOB NOT NULL, tag BLOB NOT NULL,
      PRIMARY KEY (upload_id, chunk_index), FOREIGN KEY (upload_id) REFERENCES uploads(upload_id)
    );
    CREATE TABLE IF NOT EXISTS recording_bindings (
      binding_id INTEGER PRIMARY KEY AUTOINCREMENT, recording_id TEXT NOT NULL,
      intake_draft_id TEXT NOT NULL, customer_id TEXT NOT NULL, visit_id TEXT NOT NULL,
      bound_at_ms INTEGER NOT NULL, bound_by TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS summaries (
      summary_id TEXT PRIMARY KEY, segment_id TEXT NOT NULL UNIQUE, content_hash TEXT NOT NULL,
      text_cipher BLOB NOT NULL, text_iv BLOB NOT NULL, text_tag BLOB NOT NULL,
      actor_id TEXT NOT NULL, confirmed_at_ms INTEGER NOT NULL,
      applied_receipt_id TEXT, applied_at_ms INTEGER,
      FOREIGN KEY (segment_id) REFERENCES segments(segment_id)
    );
    CREATE TABLE IF NOT EXISTS audio_operations (
      operation_id TEXT PRIMARY KEY, segment_id TEXT NOT NULL, actor_id TEXT NOT NULL,
      action TEXT NOT NULL, input_fingerprint TEXT NOT NULL, resulting_revision INTEGER NOT NULL,
      applied_receipt_id TEXT, created_at_ms INTEGER NOT NULL,
      FOREIGN KEY (segment_id) REFERENCES segments(segment_id)
    );
    CREATE TABLE IF NOT EXISTS delete_previews (
      preview_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, store_id TEXT NOT NULL,
      mode TEXT NOT NULL, reason TEXT NOT NULL, segment_ids_json TEXT NOT NULL,
      revisions_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL,
      applied_at_ms INTEGER, deletion_receipt_id TEXT
    );
  `);
  const deletePreviewColumns = new Set(db.prepare("PRAGMA table_info(delete_previews)").all().map((row) => row.name));
  if (!deletePreviewColumns.has("deletion_receipt_id")) {
    db.exec("ALTER TABLE delete_previews ADD COLUMN deletion_receipt_id TEXT");
  }
  const meta = db.prepare("INSERT INTO audio_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  const existingRealm = db.prepare("SELECT value FROM audio_meta WHERE key='realm_id'").get()?.value;
  const existingSchema = Number(db.prepare("SELECT value FROM audio_meta WHERE key='schema_version'").get()?.value ?? 0);
  if (existingRealm && existingRealm !== realmId) {
    db.close();
    throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "audio store Realm이 일치하지 않습니다.");
  }
  if (!Number.isInteger(existingSchema) || existingSchema < 0 || existingSchema > AUDIO_SCHEMA_VERSION) {
    db.close();
    throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "지원하지 않는 audio DB schema입니다.");
  }
  meta.run("realm_id", realmId);
  meta.run("schema_version", String(AUDIO_SCHEMA_VERSION));
  meta.run("syntheticDataOnly", "true");

  function encrypt(bytes, aad) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return { ciphertext, iv, tag: cipher.getAuthTag() };
  }

  function decrypt(row, prefix, aad) {
    const ciphertext = row[`${prefix}_cipher`] ?? row.cipher;
    const iv = row[`${prefix}_iv`] ?? row.iv;
    const tag = row[`${prefix}_tag`] ?? row.tag;
    if (!ciphertext || !iv || !tag) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv));
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(tag));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext)), decipher.final()]);
  }

  function policy(storeId = "STORE-DEFAULT") {
    const id = assertId(storeId, "storeId");
    const row = db.prepare("SELECT * FROM retention_policies WHERE store_id=?").get(id);
    return row ? { version: 1, mode: row.mode, days: row.days === null ? null : Number(row.days) }
      : { version: 1, mode: "off", days: null };
  }

  function policyAt(storeId, startedAt) {
    const id = assertId(storeId, "storeId");
    const started = assertIso(startedAt, "recording.startedAt");
    const row = db.prepare(`SELECT * FROM retention_policy_history
      WHERE store_id=? AND effective_at_ms<=? ORDER BY effective_at_ms DESC,version DESC LIMIT 1`)
      .get(id, started.ms);
    return row
      ? { version: 1, mode: row.mode, days: row.days === null ? null : Number(row.days) }
      : { version: 1, mode: "off", days: null };
  }

  function resolvePolicySnapshot(storeId, startedAt, claimedPolicy) {
    const claimed = normalizePolicy(claimedPolicy);
    const known = policyAt(storeId, startedAt);
    if (claimed.version === known.version && claimed.mode === known.mode && claimed.days === known.days) return claimed;
    if (claimed.mode === "off") return claimed;
    return { version: claimed.version, mode: "off", days: null };
  }

  function setPolicy(storeId, next, actorId) {
    const id = assertId(storeId, "storeId");
    const currentRow = db.prepare("SELECT version FROM retention_policies WHERE store_id=?").get(id);
    const internalVersion = Number(currentRow?.version ?? 1) + 1;
    const normalized = normalizePolicy(next, 1);
    return transaction(db, () => {
      const effectiveAt = nowMs(now);
      const actor = assertActorId(actorId);
      db.prepare(`INSERT INTO retention_policies(store_id,version,mode,days,updated_at_ms,updated_by)
        VALUES(?,?,?,?,?,?) ON CONFLICT(store_id) DO UPDATE SET version=excluded.version,
        mode=excluded.mode,days=excluded.days,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by`)
        .run(id, internalVersion, normalized.mode, normalized.days, effectiveAt, actor);
      db.prepare(`INSERT INTO retention_policy_history(store_id,version,mode,days,effective_at_ms,updated_by)
        VALUES(?,?,?,?,?,?)`).run(id, internalVersion, normalized.mode, normalized.days, effectiveAt, actor);
      return normalized;
    });
  }

  function normalizeRecording(recording) {
    const scope = normalizeScope(recording?.scope);
    const started = assertIso(recording?.startedAt, "startedAt");
    const stopped = recording?.stoppedAt ? assertIso(recording.stoppedAt, "stoppedAt") : null;
    const state = String(recording?.state ?? "stopped");
    if (!["recording", "stopped", "interrupted", "error"].includes(state)) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "recording state가 올바르지 않습니다.");
    }
    if (stopped && stopped.ms < started.ms) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "recording 종료 시각이 시작보다 빠릅니다.");
    }
    if ((state === "recording") !== (stopped === null)) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "recording 상태와 stoppedAt이 일치하지 않습니다.");
    }
    return {
      recordingId: assertId(recording?.recordingId, "recordingId"),
      realmId: String(recording?.realmId), storeId: assertId(recording?.storeId, "storeId"),
      deviceId: assertId(recording?.deviceId, "deviceId"), actorId: assertActorId(recording?.actorId),
      offlineAuthorizationId: String(recording?.offlineAuthorizationId ?? "").trim(), scope,
      startedAt: started.value, startedAtMs: started.ms,
      stoppedAt: stopped?.value ?? null, stoppedAtMs: stopped?.ms ?? null,
      state, retentionPolicy: normalizePolicy(recording?.retentionPolicy),
    };
  }

  function normalizeSegment(segment, recordingId) {
    const started = assertIso(segment?.startedAt, "segment.startedAt");
    const ended = assertIso(segment?.endedAt, "segment.endedAt");
    const byteLength = Number(segment?.byteLength);
    const startSample = Number(segment?.startSample);
    const endSample = Number(segment?.endSample);
    const sampleRate = Number(segment?.sampleRate);
    if (assertId(segment?.recordingId, "segment.recordingId") !== recordingId) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "segment와 recording 귀속이 일치하지 않습니다.");
    }
    if (!Number.isInteger(byteLength) || byteLength < 1 || byteLength > AUDIO_MAX_SEGMENT_BYTES) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SEGMENT_TOO_LARGE, "음성 구간은 최대 30 MiB입니다.");
    }
    if (!Number.isInteger(startSample) || !Number.isInteger(endSample) || endSample <= startSample
      || byteLength !== (endSample - startSample) * 2) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "PCM sample 범위와 byteLength가 일치하지 않습니다.");
    }
    if (!Number.isInteger(Number(segment?.sequence)) || Number(segment.sequence) < 0 || ended.ms < started.ms) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "segment 순서 또는 시각 범위가 올바르지 않습니다.");
    }
    if (![16000, 44100, 48000].includes(sampleRate) || segment?.channels !== 1 || segment?.codec !== "pcm_s16le") {
      throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "지원하지 않는 PCM 형식입니다.");
    }
    if (endSample - startSample > sampleRate * 300) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SEGMENT_TOO_LARGE, "음성 구간은 최대 5분입니다.");
    }
    return {
      segmentId: assertId(segment?.segmentId, "segmentId"), recordingId,
      sequence: Number(segment?.sequence), startSample, endSample, sampleRate,
      channels: 1, codec: "pcm_s16le", startedAt: started.value, startedAtMs: started.ms,
      endedAt: ended.value, endedAtMs: ended.ms, byteLength,
      contentHash: assertHash(segment?.contentHash),
    };
  }

  function begin({ recording: rawRecording, segment: rawSegment, chunkSize = AUDIO_MAX_CHUNK_BYTES }) {
    const recording = normalizeRecording(rawRecording);
    const segment = normalizeSegment(rawSegment, recording.recordingId);
    const size = Number(chunkSize);
    if (!Number.isInteger(size) || size < 1 || size > AUDIO_MAX_CHUNK_BYTES) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_CHUNK_TOO_LARGE, "chunkSize는 최대 256 KiB입니다.");
    }
    const recordingFp = fingerprint({
      recordingId: recording.recordingId,
      realmId: recording.realmId,
      storeId: recording.storeId,
      deviceId: recording.deviceId,
      actorId: recording.actorId,
      offlineAuthorizationId: recording.offlineAuthorizationId,
      startedAt: recording.startedAt,
      retentionPolicy: recording.retentionPolicy,
    });
    const segmentFp = fingerprint(segment);
    return transaction(db, () => {
      const oldRecording = db.prepare("SELECT * FROM recordings WHERE recording_id=?").get(recording.recordingId);
      if (oldRecording && oldRecording.immutable_fingerprint !== recordingFp) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "같은 recordingId의 메타데이터가 다릅니다.");
      }
      if (oldRecording) {
        const currentScope = publicScope(oldRecording);
        const linkedOriginalScope = oldRecording.scope_kind === "visit" && oldRecording.intake_draft_id
          ? { kind: "intake_draft", intakeDraftId: oldRecording.intake_draft_id }
          : null;
        if (!sameScope(recording.scope, currentScope) && !sameScope(recording.scope, linkedOriginalScope)) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "recording 귀속은 검증된 방문 연결 외에는 바꿀 수 없습니다.");
        }
      }
      if (!oldRecording) {
        db.prepare(`INSERT INTO recordings(recording_id,realm_id,store_id,device_id,actor_id,offline_authorization_id,
          scope_kind,customer_id,visit_id,intake_draft_id,started_at_ms,stopped_at_ms,state,policy_version,
          policy_mode,policy_days,immutable_fingerprint,created_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(recording.recordingId, recording.realmId, recording.storeId, recording.deviceId, recording.actorId,
            recording.offlineAuthorizationId, recording.scope.kind, recording.scope.customerId, recording.scope.visitId,
            recording.scope.intakeDraftId, recording.startedAtMs, recording.stoppedAtMs, recording.state,
            recording.retentionPolicy.version, recording.retentionPolicy.mode, recording.retentionPolicy.days,
            recordingFp, nowMs(now));
      } else if (oldRecording.state === "recording" && recording.state !== "recording") {
        db.prepare("UPDATE recordings SET stopped_at_ms=?,state=?,revision=revision+1 WHERE recording_id=?")
          .run(recording.stoppedAtMs, recording.state, recording.recordingId);
      } else if (oldRecording.state !== "recording" && recording.state !== "recording"
        && (oldRecording.state !== recording.state || Number(oldRecording.stopped_at_ms) !== Number(recording.stoppedAtMs))) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "종료된 recording 상태는 변경할 수 없습니다.");
      }
      const oldSegment = db.prepare("SELECT * FROM segments WHERE segment_id=?").get(segment.segmentId);
      if (oldSegment && (oldSegment.immutable_fingerprint !== segmentFp || oldSegment.deleted_at_ms !== null)) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "같은 segmentId의 내용이 다르거나 삭제되었습니다.");
      }
      if (!oldSegment) {
        const sequenceOwner = db.prepare("SELECT segment_id FROM segments WHERE recording_id=? AND sequence=?")
          .get(segment.recordingId, segment.sequence);
        if (sequenceOwner) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "같은 recording sequence가 이미 사용 중입니다.");
        }
        db.prepare(`INSERT INTO segments(segment_id,recording_id,sequence,start_sample,end_sample,sample_rate,channels,
          codec,started_at_ms,ended_at_ms,byte_length,content_hash,immutable_fingerprint,state)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'upload_pending')`)
          .run(segment.segmentId, segment.recordingId, segment.sequence, segment.startSample, segment.endSample,
            segment.sampleRate, segment.channels, segment.codec, segment.startedAtMs, segment.endedAtMs,
            segment.byteLength, segment.contentHash, segmentFp);
      }
      let upload = db.prepare("SELECT * FROM uploads WHERE segment_id=?").get(segment.segmentId);
      if (!upload) {
        const uploadId = `audio_upload_${randomUUID()}`;
        db.prepare("INSERT INTO uploads(upload_id,segment_id,chunk_size) VALUES(?,?,?)")
          .run(uploadId, segment.segmentId, size);
        upload = db.prepare("SELECT * FROM uploads WHERE upload_id=?").get(uploadId);
      }
      return { uploadId: upload.upload_id, nextChunkIndex: Number(upload.next_chunk_index), chunkSize: Number(upload.chunk_size) };
    });
  }

  function putChunk(input) {
    const uploadId = assertId(input?.uploadId, "uploadId");
    const segmentId = assertId(input?.segmentId, "segmentId");
    const chunkIndex = Number(input?.chunkIndex);
    const offset = Number(input?.offset);
    const byteLength = Number(input?.byteLength);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || !Number.isInteger(offset) || offset < 0
      || !Number.isInteger(byteLength) || byteLength < 1 || byteLength > AUDIO_MAX_CHUNK_BYTES) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_CHUNK_TOO_LARGE, "chunk 범위가 올바르지 않습니다.");
    }
    const bytes = decodeBase64(input?.dataBase64, "dataBase64");
    const chunkHash = assertHash(input?.chunkHash, "chunkHash");
    if (bytes.length !== byteLength || hashBytes(bytes) !== chunkHash) {
      throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_HASH_MISMATCH, "chunk 길이 또는 hash가 일치하지 않습니다.");
    }
    return transaction(db, () => {
      const upload = db.prepare("SELECT * FROM uploads WHERE upload_id=?").get(uploadId);
      if (!upload || upload.segment_id !== segmentId || upload.committed_at_ms !== null) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "활성 upload를 찾을 수 없습니다.");
      }
      const segment = db.prepare("SELECT byte_length FROM segments WHERE segment_id=? AND deleted_at_ms IS NULL").get(segmentId);
      if (!segment || offset + byteLength > Number(segment.byte_length)) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SEGMENT_TOO_LARGE, "chunk가 선언된 segment 범위를 초과합니다.");
      }
      const existing = db.prepare("SELECT * FROM audio_chunks WHERE upload_id=? AND chunk_index=?").get(uploadId, chunkIndex);
      if (existing) {
        if (Number(existing.byte_offset) !== offset || Number(existing.byte_length) !== byteLength || existing.chunk_hash !== chunkHash) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "같은 chunk index의 내용이 다릅니다.");
        }
        return { uploadId, nextChunkIndex: Number(upload.next_chunk_index) };
      }
      if (chunkIndex !== Number(upload.next_chunk_index) || offset !== Number(upload.next_offset)
        || byteLength > Number(upload.chunk_size)) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_INCOMPLETE, "다음 chunk 위치가 연속적이지 않습니다.");
      }
      const encrypted = encrypt(bytes, `audio-chunk:${uploadId}:${chunkIndex}`);
      db.prepare(`INSERT INTO audio_chunks(upload_id,chunk_index,byte_offset,byte_length,chunk_hash,cipher,iv,tag)
        VALUES(?,?,?,?,?,?,?,?)`).run(uploadId, chunkIndex, offset, byteLength, chunkHash,
        encrypted.ciphertext, encrypted.iv, encrypted.tag);
      db.prepare("UPDATE uploads SET next_chunk_index=?,next_offset=? WHERE upload_id=?")
        .run(chunkIndex + 1, offset + byteLength, uploadId);
      return { uploadId, nextChunkIndex: chunkIndex + 1 };
    });
  }

  function commit(input) {
    const uploadId = assertId(input?.uploadId, "uploadId");
    const segmentId = assertId(input?.segmentId, "segmentId");
    const contentHash = assertHash(input?.contentHash);
    const byteLength = Number(input?.byteLength);
    const endSample = Number(input?.endSample);
    return transaction(db, () => {
      const upload = db.prepare("SELECT * FROM uploads WHERE upload_id=?").get(uploadId);
      const segment = db.prepare("SELECT * FROM segments WHERE segment_id=?").get(segmentId);
      if (!upload || !segment || upload.segment_id !== segmentId) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_NOT_FOUND, "upload 또는 segment를 찾을 수 없습니다.");
      }
      if (upload.committed_at_ms !== null) {
        if (segment.content_hash !== contentHash || Number(segment.byte_length) !== byteLength || Number(segment.end_sample) !== endSample) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "commit 재전송 내용이 다릅니다.");
        }
        return { receiptId: upload.receipt_id, segmentId, contentHash, byteLength, pcAcknowledgedAt: iso(Number(upload.committed_at_ms)) };
      }
      if (segment.content_hash !== contentHash || Number(segment.byte_length) !== byteLength
        || Number(segment.end_sample) !== endSample || Number(upload.next_offset) !== byteLength) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_INCOMPLETE, "segment commit 메타데이터가 완전하지 않습니다.");
      }
      const chunks = db.prepare("SELECT * FROM audio_chunks WHERE upload_id=? ORDER BY chunk_index").all(uploadId);
      const plain = Buffer.concat(chunks.map((row) => decrypt(row, "", `audio-chunk:${uploadId}:${row.chunk_index}`)));
      if (plain.length !== byteLength || hashBytes(plain) !== contentHash) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_HASH_MISMATCH, "전체 음성 hash가 일치하지 않습니다.");
      }
      const committedAt = nowMs(now);
      const receiptId = `audio_receipt_${randomUUID()}`;
      db.prepare("UPDATE uploads SET committed_at_ms=?,receipt_id=? WHERE upload_id=?").run(committedAt, receiptId, uploadId);
      db.prepare("UPDATE segments SET state='received',receipt_id=?,pc_acknowledged_at_ms=?,revision=revision+1 WHERE segment_id=?")
        .run(receiptId, committedAt, segmentId);
      return { receiptId, segmentId, contentHash, byteLength, pcAcknowledgedAt: iso(committedAt) };
    });
  }

  function publicRecording(row) {
    return {
      recordingId: row.recording_id, realmId: row.realm_id, storeId: row.store_id,
      deviceId: row.device_id, actorId: row.actor_id, offlineAuthorizationId: row.offline_authorization_id,
      scope: publicScope(row), startedAt: iso(Number(row.started_at_ms)),
      stoppedAt: row.stopped_at_ms === null ? null : iso(Number(row.stopped_at_ms)), state: row.state,
      retentionPolicy: { version: Number(row.policy_version), mode: row.policy_mode, days: row.policy_days === null ? null : Number(row.policy_days) },
    };
  }

  function publicSegment(row) {
    const transcript = decrypt(row, "transcript", `audio-text:transcript:${row.segment_id}`);
    const storedSummary = row.confirmed_summary_id
      ? db.prepare("SELECT * FROM summaries WHERE summary_id=? AND segment_id=?")
        .get(row.confirmed_summary_id, row.segment_id)
      : null;
    let draft = decrypt(row, "draft", `audio-text:draft:${row.segment_id}`);
    if (!draft && storedSummary) draft = decrypt(storedSummary, "text", `audio-summary:${storedSummary.summary_id}`);
    return {
      segmentId: row.segment_id, recordingId: row.recording_id, sequence: Number(row.sequence),
      startSample: Number(row.start_sample), endSample: Number(row.end_sample), sampleRate: Number(row.sample_rate),
      channels: Number(row.channels), codec: row.codec, startedAt: iso(Number(row.started_at_ms)), endedAt: iso(Number(row.ended_at_ms)),
      byteLength: Number(row.byte_length), contentHash: row.content_hash, state: row.state,
      receiptId: row.receipt_id, pcAcknowledgedAt: row.pc_acknowledged_at_ms === null ? null : iso(Number(row.pc_acknowledged_at_ms)),
      protected: Boolean(row.protected), revision: Number(row.revision), processingState: row.processing_state,
      rawTranscript: transcript?.toString("utf8") ?? null, summaryDraft: draft?.toString("utf8") ?? null,
      confirmedSummaryId: row.confirmed_summary_id, confirmedAt: row.confirmed_at_ms === null ? null : iso(Number(row.confirmed_at_ms)),
      confirmedActorId: storedSummary?.actor_id ?? null,
      appliedRecordId: row.applied_record_id, appliedAt: row.applied_at_ms === null ? null : iso(Number(row.applied_at_ms)),
      appliedReceiptId: row.applied_receipt_id, errorCode: row.error_code,
      audioDeletedAt: row.deleted_at_ms === null ? null : iso(Number(row.deleted_at_ms)),
    };
  }

  function findSegment(segmentId) {
    const row = db.prepare(`SELECT s.*,r.store_id,r.actor_id,r.device_id,r.offline_authorization_id,
      r.scope_kind,r.customer_id,r.visit_id,r.intake_draft_id,r.policy_version,r.policy_mode,r.policy_days
      FROM segments s JOIN recordings r ON r.recording_id=s.recording_id WHERE s.segment_id=?`).get(assertId(segmentId, "segmentId"));
    if (!row) throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_NOT_FOUND, "segment를 찾을 수 없습니다.");
    return row;
  }

  function findRecording(recordingId) {
    const row = db.prepare("SELECT * FROM recordings WHERE recording_id=?").get(assertId(recordingId, "recordingId"));
    if (!row) throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_NOT_FOUND, "recording을 찾을 수 없습니다.");
    return row;
  }

  function list({ storeId, actorId = null, scope = null, cursor = 0, limit = 50 } = {}) {
    const bounded = Math.min(50, Math.max(1, Number(limit) || 50));
    const after = Math.max(0, Number(cursor) || 0);
    const normalizedScope = scope ? normalizeScope(scope) : null;
    const rows = db.prepare(`SELECT s.*,s.rowid AS segment_rowid,r.store_id,r.actor_id,r.device_id,r.scope_kind,r.customer_id,r.visit_id,r.intake_draft_id,
      r.realm_id,r.offline_authorization_id,r.started_at_ms AS recording_started_at_ms,r.stopped_at_ms,r.state AS recording_state,
      r.policy_version,r.policy_mode,r.policy_days,r.revision AS recording_revision
      FROM segments s JOIN recordings r ON r.recording_id=s.recording_id
      WHERE r.store_id=? AND (? IS NULL OR r.actor_id=?) AND s.rowid>?
        AND (? IS NULL OR (r.scope_kind=? AND (
          (?='visit' AND r.customer_id=? AND r.visit_id=?)
          OR (?='intake_draft' AND r.intake_draft_id=?))))
      ORDER BY s.rowid LIMIT ?`).all(
      assertId(storeId, "storeId"), actorId, actorId, after,
      normalizedScope?.kind ?? null, normalizedScope?.kind ?? null,
      normalizedScope?.kind ?? null, normalizedScope?.customerId ?? null, normalizedScope?.visitId ?? null,
      normalizedScope?.kind ?? null, normalizedScope?.intakeDraftId ?? null,
      bounded + 1,
    );
    const selected = rows.slice(0, bounded);
    const recordings = [...new Map(selected.map((row) => [row.recording_id, {
      recordingId: row.recording_id, realmId: row.realm_id, storeId: row.store_id, deviceId: row.device_id,
      actorId: row.actor_id, offlineAuthorizationId: row.offline_authorization_id, scope: publicScope(row),
      startedAt: iso(Number(row.recording_started_at_ms)), stoppedAt: row.stopped_at_ms === null ? null : iso(Number(row.stopped_at_ms)),
      state: row.recording_state, retentionPolicy: { version: Number(row.policy_version), mode: row.policy_mode, days: row.policy_days },
    }])).values()];
    return { recordings, segments: selected.map(publicSegment), nextCursor: rows.length > bounded ? String(selected.at(-1)?.segment_rowid) : null, policy: policy(storeId) };
  }

  function status(storeId) {
    const row = db.prepare(`SELECT COUNT(*) AS stored_count,
      SUM(CASE WHEN s.state='upload_pending' THEN 1 ELSE 0 END) AS pending_count,
      SUM(CASE WHEN s.processing_state='engine_required' THEN 1 ELSE 0 END) AS engine_required_count
      FROM segments s JOIN recordings r ON r.recording_id=s.recording_id WHERE r.store_id=? AND s.deleted_at_ms IS NULL`)
      .get(assertId(storeId, "storeId"));
    return { storedCount: Number(row.stored_count), pendingCount: Number(row.pending_count ?? 0), engineRequiredCount: Number(row.engine_required_count ?? 0), policy: policy(storeId) };
  }

  function bind({ recordingId = null, intakeDraftId, customerId, visitId, actorId, storeId = null, manager = false }) {
    return transaction(db, () => {
      const draft = assertId(intakeDraftId, "intakeDraftId");
      const customer = assertId(customerId, "customerId");
      const visit = assertId(visitId, "visitId");
      const author = assertActorId(actorId);
      const rows = recordingId === null
        ? db.prepare("SELECT * FROM recordings WHERE intake_draft_id=? ORDER BY created_at_ms,recording_id").all(draft)
        : [db.prepare("SELECT * FROM recordings WHERE recording_id=?").get(assertId(recordingId, "recordingId"))]
          .filter(Boolean);
      if (recordingId !== null && rows.length === 0) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_NOT_FOUND, "recording을 찾을 수 없습니다.");
      }
      const boundAt = nowMs(now);
      for (const row of rows) {
        if ((storeId !== null && row.store_id !== storeId) || (!manager && row.actor_id !== author)) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_IDENTITY_MISMATCH, "recording 귀속을 연결할 권한이 없습니다.");
        }
        if (row.scope_kind === "visit") {
          if (row.customer_id !== customer || row.visit_id !== visit
            || (row.intake_draft_id !== null && row.intake_draft_id !== draft)) {
            throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "recording은 다른 방문으로 다시 연결할 수 없습니다.");
          }
          const binding = db.prepare("SELECT * FROM recording_bindings WHERE recording_id=?").get(row.recording_id);
          if (binding) {
            if (binding.intake_draft_id !== draft || binding.customer_id !== customer || binding.visit_id !== visit) {
              throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "recording 연결 이력이 일치하지 않습니다.");
            }
            continue;
          }
          db.prepare("UPDATE recordings SET intake_draft_id=?,revision=revision+1 WHERE recording_id=?")
            .run(draft, row.recording_id);
        } else {
          if (row.intake_draft_id !== draft) {
            throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "intake draft 귀속이 다릅니다.");
          }
          db.prepare(`UPDATE recordings SET scope_kind='visit',customer_id=?,visit_id=?,revision=revision+1 WHERE recording_id=?`)
            .run(customer, visit, row.recording_id);
        }
        db.prepare(`INSERT INTO recording_bindings(recording_id,intake_draft_id,customer_id,visit_id,bound_at_ms,bound_by)
          VALUES(?,?,?,?,?,?)`).run(row.recording_id, draft, customer, visit, boundAt, author);
      }
      const recordings = rows.map((row) => publicRecording(
        db.prepare("SELECT * FROM recordings WHERE recording_id=?").get(row.recording_id),
      ));
      return {
        intakeDraftId: draft,
        scope: { kind: "visit", customerId: customer, visitId: visit },
        recordings,
        ...(recordingId !== null && recordings.length === 1 ? { recording: recordings[0] } : {}),
      };
    });
  }

  function update(input) {
    const row = findSegment(input?.segmentId);
    const action = String(input?.action ?? "");
    const operationId = input?.operationId === undefined ? null : assertId(input.operationId, "operationId");
    const operationFingerprint = fingerprint({
      segmentId: row.segment_id,
      expectedRevision: Number(input?.expectedRevision),
      action,
      actorId: String(input?.actorId ?? ""),
      text: input?.text ?? input?.summary ?? input?.summaryDraft ?? null,
      protected: action === "protect" ? input?.protected !== false : null,
      summaryId: input?.summaryId ?? null,
      confirmedAt: input?.confirmedAt ?? null,
      appliedRecordId: input?.appliedRecordId ?? null,
      appliedAt: input?.appliedAt ?? null,
      contentHash: input?.contentHash ?? null,
    });
    if (operationId) {
      const operation = db.prepare("SELECT * FROM audio_operations WHERE operation_id=?").get(operationId);
      if (operation) {
        if (operation.segment_id !== row.segment_id || operation.actor_id !== String(input?.actorId)
          || operation.action !== action || operation.input_fingerprint !== operationFingerprint) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "같은 audio operationId의 내용이 다릅니다.");
        }
        return {
          segment: publicSegment(row),
          ...(operation.applied_receipt_id ? { appliedReceiptId: operation.applied_receipt_id } : {}),
        };
      }
    }
    if (action === "confirm" && row.confirmed_summary_id !== null) {
      const hasSummaryId = input?.summaryId !== undefined;
      const hasConfirmedAt = input?.confirmedAt !== undefined;
      if (hasSummaryId !== hasConfirmedAt) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "offline summaryId와 confirmedAt은 함께 필요합니다.");
      }
      const requestedSummaryId = input?.summaryId === undefined ? null : assertId(input.summaryId, "summaryId");
      const requestedConfirmedAt = input?.confirmedAt === undefined ? null : assertIso(input.confirmedAt, "confirmedAt").value;
      const requestedText = String(input?.text ?? input?.summary ?? "");
      const summary = db.prepare("SELECT * FROM summaries WHERE summary_id=? AND segment_id=?")
        .get(row.confirmed_summary_id, row.segment_id);
      const existingText = summary
        ? decrypt(summary, "text", `audio-summary:${summary.summary_id}`)?.toString("utf8")
        : null;
      if (requestedSummaryId === row.confirmed_summary_id
        && requestedConfirmedAt === iso(Number(row.confirmed_at_ms))
        && requestedText === existingText) {
        return { segment: publicSegment(row) };
      }
      throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "이미 확정된 요약은 ID나 문면을 바꿀 수 없습니다.");
    }
    if (Number(input?.expectedRevision) !== Number(row.revision)) {
      if (action === "mark_applied" && row.applied_receipt_id !== null
        && row.confirmed_summary_id === String(input?.summaryId)
        && row.applied_record_id === String(input?.appliedRecordId)) {
        return { segment: publicSegment(row), appliedReceiptId: row.applied_receipt_id };
      }
      throw new AudioStoreError(AUDIO_ERROR_CODES.REVISION_CONFLICT, "segment revision이 변경되었습니다.");
    }
    return transaction(db, () => {
      const finish = (result) => {
        if (operationId) {
          db.prepare(`INSERT INTO audio_operations(operation_id,segment_id,actor_id,action,input_fingerprint,
            resulting_revision,applied_receipt_id,created_at_ms) VALUES(?,?,?,?,?,?,?,?)`)
            .run(operationId, row.segment_id, assertActorId(input.actorId), action, operationFingerprint,
              Number(result.segment.revision), result.appliedReceiptId ?? null, nowMs(now));
        }
        return result;
      };
      if (action === "draft") {
        const text = String(input?.text ?? input?.summaryDraft ?? "");
        if (Buffer.byteLength(text, "utf8") > 12_000) throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "요약 초안이 너무 깁니다.");
        const encrypted = encrypt(Buffer.from(text, "utf8"), `audio-text:draft:${row.segment_id}`);
        db.prepare("UPDATE segments SET draft_cipher=?,draft_iv=?,draft_tag=?,revision=revision+1 WHERE segment_id=?")
          .run(encrypted.ciphertext, encrypted.iv, encrypted.tag, row.segment_id);
      } else if (action === "protect") {
        db.prepare("UPDATE segments SET protected=?,revision=revision+1 WHERE segment_id=?").run(input.protected === false ? 0 : 1, row.segment_id);
      } else if (action === "confirm") {
        if (row.state !== "received") throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_INCOMPLETE, "PC 수신 전에는 요약을 확정할 수 없습니다.");
        const hasSummaryId = input.summaryId !== undefined;
        const hasConfirmedAt = input.confirmedAt !== undefined;
        if (hasSummaryId !== hasConfirmedAt) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "offline summaryId와 confirmedAt은 함께 필요합니다.");
        }
        const summaryId = assertId(input.summaryId ?? `voice_summary_${randomUUID()}`, "summaryId");
        if (db.prepare("SELECT 1 FROM summaries WHERE summary_id=?").get(summaryId)) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT, "같은 summaryId가 이미 사용 중입니다.");
        }
        const text = String(input.text ?? input.summary ?? "");
        if (!text || Buffer.byteLength(text, "utf8") > 12_000) throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "확정 요약이 필요합니다.");
        const contentHash = row.content_hash;
        const confirmedAt = hasConfirmedAt ? assertIso(input.confirmedAt, "confirmedAt").ms : nowMs(now);
        if (confirmedAt < Number(row.ended_at_ms) || confirmedAt > nowMs(now) + 5 * 60_000) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "요약 확정 시각이 segment 범위와 일치하지 않습니다.");
        }
        const encrypted = encrypt(Buffer.from(text, "utf8"), `audio-summary:${summaryId}`);
        const currentDraft = encrypt(Buffer.from(text, "utf8"), `audio-text:draft:${row.segment_id}`);
        db.prepare(`INSERT INTO summaries(summary_id,segment_id,content_hash,text_cipher,text_iv,text_tag,actor_id,confirmed_at_ms)
          VALUES(?,?,?,?,?,?,?,?)`).run(summaryId, row.segment_id, contentHash, encrypted.ciphertext, encrypted.iv,
          encrypted.tag, assertActorId(input.actorId), confirmedAt);
        db.prepare(`UPDATE segments SET confirmed_summary_id=?,confirmed_at_ms=?,processing_state='review',
          draft_cipher=?,draft_iv=?,draft_tag=?,revision=revision+1 WHERE segment_id=?`)
          .run(summaryId, confirmedAt, currentDraft.ciphertext, currentDraft.iv, currentDraft.tag, row.segment_id);
      } else if (action === "mark_applied") {
        const summaryId = assertId(input.summaryId, "summaryId");
        const summary = db.prepare("SELECT * FROM summaries WHERE summary_id=? AND segment_id=?").get(summaryId, row.segment_id);
        if (!summary || summary.content_hash !== row.content_hash
          || (input.contentHash !== undefined && summary.content_hash !== assertHash(input.contentHash))) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_HASH_MISMATCH, "확정 요약 hash가 일치하지 않습니다.");
        }
        if (summary.applied_receipt_id !== null) return finish({ segment: publicSegment(findSegment(row.segment_id)), appliedReceiptId: summary.applied_receipt_id });
        const appliedAt = input.appliedAt === undefined ? nowMs(now) : assertIso(input.appliedAt, "appliedAt").ms;
        if (appliedAt < Number(row.confirmed_at_ms) || appliedAt > nowMs(now) + 5 * 60_000) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "기록 반영 시각이 확정 시각과 일치하지 않습니다.");
        }
        const receipt = `audio_applied_${randomUUID()}`;
        const recordId = assertId(input.appliedRecordId, "appliedRecordId");
        db.prepare("UPDATE summaries SET applied_receipt_id=?,applied_at_ms=? WHERE summary_id=?").run(receipt, appliedAt, summaryId);
        db.prepare(`UPDATE segments SET applied_record_id=?,applied_at_ms=?,applied_receipt_id=?,revision=revision+1 WHERE segment_id=?`)
          .run(recordId, appliedAt, receipt, row.segment_id);
        return finish({ segment: publicSegment(findSegment(row.segment_id)), appliedReceiptId: receipt });
      } else {
        throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "지원하지 않는 segment update입니다.");
      }
      return finish({ segment: publicSegment(findSegment(row.segment_id)) });
    });
  }

  function readChunk({ segmentId, index: requestedIndex, chunkIndex: legacyChunkIndex }) {
    const segment = findSegment(segmentId);
    if (segment.deleted_at_ms !== null) throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_NOT_FOUND, "삭제된 segment입니다.");
    const upload = db.prepare("SELECT * FROM uploads WHERE segment_id=? AND committed_at_ms IS NOT NULL").get(segment.segment_id);
    const index = Number(requestedIndex ?? legacyChunkIndex);
    if (!upload || !Number.isInteger(index) || index < 0) throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "chunk 범위가 올바르지 않습니다.");
    const row = db.prepare("SELECT * FROM audio_chunks WHERE upload_id=? AND chunk_index=?").get(upload.upload_id, index);
    if (!row) throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_NOT_FOUND, "chunk를 찾을 수 없습니다.");
    const bytes = decrypt(row, "", `audio-chunk:${upload.upload_id}:${index}`);
    return {
      dataBase64: bytes.toString("base64"), index, byteLength: bytes.length,
      sampleRate: Number(segment.sample_rate), channels: Number(segment.channels),
    };
  }

  function summary(segmentId) {
    const row = findSegment(segmentId);
    if (!row.confirmed_summary_id) return null;
    const stored = db.prepare("SELECT * FROM summaries WHERE summary_id=? AND segment_id=?")
      .get(row.confirmed_summary_id, row.segment_id);
    if (!stored) return null;
    return {
      summaryId: stored.summary_id,
      segmentId: row.segment_id,
      recordingId: row.recording_id,
      contentHash: stored.content_hash,
      text: decrypt(stored, "text", `audio-summary:${stored.summary_id}`).toString("utf8"),
      actorId: stored.actor_id,
      confirmedAt: iso(Number(stored.confirmed_at_ms)),
    };
  }

  function automaticDeleteEligible(row) {
    return !row.protected
      && row.state === "received"
      && row.processing_state !== "processing"
      && row.processing_state !== "error"
      && row.receipt_id !== null
      && row.pc_acknowledged_at_ms !== null
      && row.confirmed_at_ms !== null
      && row.applied_at_ms !== null
      && row.error_code === null
      && row.policy_mode !== "off"
      && (row.policy_mode === "after_confirmation"
        || nowMs(now) >= Number(row.confirmed_at_ms) + Number(row.policy_days) * 86_400_000);
  }

  function autoDeleteEligible({ storeId, actorId, manager = false, limit = 50 }) {
    const store = assertId(storeId, "storeId");
    const author = assertActorId(actorId);
    const bounded = Math.min(50, Math.max(1, Number(limit) || 50));
    return transaction(db, () => {
      const at = nowMs(now);
      const rows = db.prepare(`SELECT s.*,r.store_id,r.actor_id,r.device_id,r.offline_authorization_id,
        r.scope_kind,r.customer_id,r.visit_id,r.intake_draft_id,r.policy_version,r.policy_mode,r.policy_days
        FROM segments s JOIN recordings r ON r.recording_id=s.recording_id
        WHERE r.store_id=? AND (?=1 OR r.actor_id=?) AND s.deleted_at_ms IS NULL
          AND s.protected=0 AND s.state='received' AND s.processing_state NOT IN ('processing','error')
          AND s.receipt_id IS NOT NULL AND s.pc_acknowledged_at_ms IS NOT NULL
          AND s.confirmed_at_ms IS NOT NULL AND s.applied_at_ms IS NOT NULL AND s.error_code IS NULL
          AND (r.policy_mode='after_confirmation'
            OR (r.policy_mode='days_after_confirmation' AND r.policy_days IS NOT NULL
              AND s.confirmed_at_ms + (r.policy_days * 86400000) <= ?))
        ORDER BY s.rowid LIMIT ?`).all(store, manager ? 1 : 0, author, at, bounded);
      for (const row of rows) {
        if (row.store_id !== store || (!manager && row.actor_id !== author) || !automaticDeleteEligible(row)) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.DELETE_NOT_ALLOWED, "자동 삭제 직전 자격이 변경되었습니다.");
        }
      }
      if (rows.length === 0) {
        return { deletedCount: 0, deletionReceiptId: null, segmentIds: [], revisions: {}, deletedAt: null };
      }
      const ids = rows.map((row) => row.segment_id);
      const revisions = Object.fromEntries(rows.map((row) => [row.segment_id, Number(row.revision)]));
      const previewId = `audio_delete_${randomUUID()}`;
      const deletionReceiptId = `audio_delete_receipt_${randomUUID()}`;
      const reason = "retention_policy_automatic";
      for (const row of rows) {
        const upload = db.prepare("SELECT upload_id FROM uploads WHERE segment_id=?").get(row.segment_id);
        if (upload) {
          db.prepare("DELETE FROM audio_chunks WHERE upload_id=?").run(upload.upload_id);
          db.prepare("DELETE FROM uploads WHERE upload_id=?").run(upload.upload_id);
        }
        db.prepare("UPDATE segments SET deleted_at_ms=?,delete_reason=?,revision=revision+1 WHERE segment_id=?")
          .run(at, reason, row.segment_id);
      }
      db.prepare(`INSERT INTO delete_previews(preview_id,actor_id,store_id,mode,reason,segment_ids_json,revisions_json,
        created_at_ms,expires_at_ms,applied_at_ms,deletion_receipt_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run(previewId, author, store, "automatic", reason, JSON.stringify(ids), JSON.stringify(revisions),
          at, at, at, deletionReceiptId);
      return {
        deletedCount: ids.length,
        deletionReceiptId,
        segmentIds: ids,
        revisions: Object.fromEntries(ids.map((id) => [id, revisions[id] + 1])),
        deletedAt: iso(at),
      };
    });
  }

  function deletePreview({ storeId, actorId, mode = "manual", reason, targets, segmentIds, expectedRevisions }) {
    const requestedTargets = Array.isArray(targets)
      ? targets.map((target) => ({
        segmentId: assertId(target?.segmentId, "segmentId"),
        expectedRevision: Number(target?.expectedRevision),
      }))
      : (segmentIds ?? []).map((id) => ({
        segmentId: assertId(id, "segmentId"),
        expectedRevision: Number(expectedRevisions?.[id]),
      }));
    const ids = [...new Set(requestedTargets.map((target) => target.segmentId))];
    if (ids.length < 1 || ids.length > 50 || !String(reason ?? "").trim()) throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "삭제 대상과 사유가 필요합니다.");
    if (ids.length !== requestedTargets.length) throw new AudioStoreError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "삭제 대상은 중복될 수 없습니다.");
    const revisions = {};
    const segments = ids.map((id) => {
      const row = findSegment(id);
      const expectedRevision = requestedTargets.find((target) => target.segmentId === id)?.expectedRevision;
      if (row.store_id !== storeId || !Number.isInteger(expectedRevision) || expectedRevision !== Number(row.revision)) throw new AudioStoreError(AUDIO_ERROR_CODES.REVISION_CONFLICT, "삭제 대상 revision이 변경되었습니다.");
      if (row.deleted_at_ms !== null) throw new AudioStoreError(AUDIO_ERROR_CODES.DELETE_NOT_ALLOWED, "이미 원음이 삭제된 segment입니다.");
      if (row.protected || row.state !== "received" || row.processing_state === "processing") throw new AudioStoreError(AUDIO_ERROR_CODES.DELETE_NOT_ALLOWED, "보호·진행·미수신 음성은 삭제할 수 없습니다.");
      if (mode === "automatic") {
        if (!automaticDeleteEligible(row)) throw new AudioStoreError(AUDIO_ERROR_CODES.DELETE_NOT_ALLOWED, "자동 삭제 조건이 충족되지 않았습니다.");
      }
      revisions[id] = Number(row.revision);
      return publicSegment(row);
    });
    const previewId = `audio_delete_${randomUUID()}`;
    const created = nowMs(now);
    db.prepare(`INSERT INTO delete_previews(preview_id,actor_id,store_id,mode,reason,segment_ids_json,revisions_json,created_at_ms,expires_at_ms)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(previewId, actorId, storeId, mode, String(reason).slice(0, 500), JSON.stringify(ids), JSON.stringify(revisions), created, created + 5 * 60_000);
    return {
      previewId,
      targets: ids.map((segmentId) => ({ segmentId, expectedRevision: revisions[segmentId] })),
      segments,
      expectedRevisions: revisions,
      reason: String(reason),
      expiresAt: iso(created + 5 * 60_000),
    };
  }

  function deleteApply({ previewId, actorId, storeId, manager = false, confirmed }) {
    if (confirmed !== true) throw new AudioStoreError(AUDIO_ERROR_CODES.DELETE_NOT_ALLOWED, "명시적 삭제 확인이 필요합니다.");
    return transaction(db, () => {
      const preview = db.prepare("SELECT * FROM delete_previews WHERE preview_id=?").get(assertId(previewId, "previewId"));
      if (!preview || preview.actor_id !== actorId
        || (preview.applied_at_ms === null && Number(preview.expires_at_ms) <= nowMs(now))) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.DELETE_NOT_ALLOWED, "유효한 삭제 미리보기가 아닙니다.");
      }
      const ids = JSON.parse(preview.segment_ids_json);
      const revisions = JSON.parse(preview.revisions_json);
      if (preview.store_id !== storeId) {
        throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "삭제 미리보기 매장 권한이 변경되었습니다.");
      }
      if (preview.applied_at_ms !== null) {
        return {
          previewId: preview.preview_id,
          deletionReceiptId: preview.deletion_receipt_id,
          segmentIds: ids,
          revisions: Object.fromEntries(ids.map((id) => [id, Number(revisions[id]) + 1])),
          deletedAt: iso(Number(preview.applied_at_ms)),
        };
      }
      for (const id of ids) {
        const row = findSegment(id);
        if (row.store_id !== storeId || (!manager && row.actor_id !== actorId)) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.AUDIO_IDENTITY_MISMATCH, "삭제 실행 권한이 변경되었습니다.");
        }
        if (row.deleted_at_ms !== null || Number(row.revision) !== Number(revisions[id]) || row.protected
          || row.state !== "received" || row.processing_state === "processing") {
          throw new AudioStoreError(AUDIO_ERROR_CODES.REVISION_CONFLICT, "삭제 직전 상태가 변경되었습니다.");
        }
        if (preview.mode === "automatic" && !automaticDeleteEligible(row)) {
          throw new AudioStoreError(AUDIO_ERROR_CODES.DELETE_NOT_ALLOWED, "자동 삭제 조건이 더 이상 충족되지 않습니다.");
        }
      }
      const deletedAt = nowMs(now);
      const deletionReceiptId = `audio_delete_receipt_${randomUUID()}`;
      for (const id of ids) {
        const upload = db.prepare("SELECT upload_id FROM uploads WHERE segment_id=?").get(id);
        if (upload) {
          db.prepare("DELETE FROM audio_chunks WHERE upload_id=?").run(upload.upload_id);
          db.prepare("DELETE FROM uploads WHERE upload_id=?").run(upload.upload_id);
        }
        db.prepare("UPDATE segments SET deleted_at_ms=?,delete_reason=?,revision=revision+1 WHERE segment_id=?")
          .run(deletedAt, preview.reason, id);
      }
      db.prepare("UPDATE delete_previews SET applied_at_ms=?,deletion_receipt_id=? WHERE preview_id=?")
        .run(deletedAt, deletionReceiptId, preview.preview_id);
      return {
        previewId: preview.preview_id,
        deletionReceiptId,
        segmentIds: ids,
        revisions: Object.fromEntries(ids.map((id) => [id, Number(revisions[id]) + 1])),
        deletedAt: iso(deletedAt),
      };
    });
  }

  const history = createRecordingHistory({db, encrypt, decrypt});
  return Object.freeze({
    history,
    realmId, databasePath: resolvedPath, begin, putChunk, commit, status, list, policy, policyAt,
    readSchemaVersion() {
      const version = db.prepare("SELECT value FROM audio_meta WHERE key='schema_version'").get()?.value;
      if (version !== String(AUDIO_SCHEMA_VERSION)) throw Object.assign(new Error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"), { code: "HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE" });
      return Number(version);
    },
    resolvePolicySnapshot, setPolicy,
    findSegment, findRecording, publicRecording, publicSegment, summary, bind, update, readChunk,
    autoDeleteEligible, deletePreview, deleteApply,
    close: () => {
      if (closed) return;
      closed = true;
      history.close();
      key.fill(0);
      db.close();
    },
  });
}
