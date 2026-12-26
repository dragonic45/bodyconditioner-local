import { isPairedLocalActor } from "./offlineAuthorization.js";

const ID_MAX_LENGTH = 128;
const SUMMARY_TEXT_MAX_BYTES = 12_000;
const MAX_SUMMARY_REFS = 50;
const MAX_SEGMENT_BYTES = 30 * 1024 * 1024;
const CONTENT_HASH_PATTERN = /^sha256:[A-Za-z0-9_-]{43}$/;
const STAFF_ROLES = new Set(["therapist", "director", "hq"]);
const RECORDING_STATES = new Set(["recording", "stopped", "interrupted", "error"]);
const SEGMENT_STATES = new Set(["sealed", "upload_pending", "received", "error"]);
const PROCESSING_STATES = new Set(["engine_required", "queued", "processing", "review", "error"]);
const RETENTION_MODES = new Set(["off", "after_confirmation", "days_after_confirmation"]);
const RECORDING_FIELDS = new Set([
  "recordingId", "realmId", "storeId", "deviceId", "actorId", "offlineAuthorizationId",
  "scope", "startedAt", "stoppedAt", "state", "retentionPolicy",
]);
const SEGMENT_FIELDS = new Set([
  "segmentId", "recordingId", "sequence", "startSample", "endSample", "sampleRate", "channels",
  "codec", "startedAt", "endedAt", "byteLength", "contentHash", "state", "receiptId",
  "pcAcknowledgedAt", "protected", "revision", "processingState", "rawTranscript", "summaryDraft",
  "confirmedSummaryId", "confirmedAt", "confirmedActorId", "appliedRecordId", "appliedAt", "appliedReceiptId", "errorCode", "audioDeletedAt",
]);
const SUMMARY_REF_FIELDS = new Set([
  "summaryId", "segmentId", "recordingId", "contentHash", "text", "actorId", "confirmedAt",
]);
const ENGINE_FIELDS = new Set(["state"]);
const STATUS_FIELDS = new Set(["recording", "elapsed", "inputSilenced", "storedCount", "pendingCount", "engine"]);
const LIST_FIELDS = new Set(["recordings", "segments", "nextCursor", "policy", "engine"]);
const ENGINE_STATES = new Set(["engine_required", "ready", "error"]);

export const VOICE_RECORDING_ERROR_CODES = Object.freeze({
  INVALID_INPUT: "VOICE_INVALID_INPUT",
  SCOPE_MISMATCH: "VOICE_SCOPE_MISMATCH",
  SUMMARY_CONFLICT: "VOICE_SUMMARY_CONFLICT",
  SUMMARY_LIMIT: "VOICE_SUMMARY_LIMIT",
  AUTH_REQUIRED: "VOICE_AUTH_REQUIRED",
  BIND_TARGET_CONFLICT: "VOICE_BIND_TARGET_CONFLICT",
  BIND_INTENT_NOT_FOUND: "VOICE_BIND_INTENT_NOT_FOUND",
});

export class VoiceRecordingError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "VoiceRecordingError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new VoiceRecordingError(code, message, details);
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function identifier(value, field) {
  if (typeof value !== "string" || value !== value.trim() || !value || value.length > ID_MAX_LENGTH
    || /[\\/\u0000-\u001f\u007f]/.test(value)) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, `${field} 식별자가 올바르지 않습니다.`, { field });
  }
  return value;
}

function optionalIdentifier(value, field) {
  return value == null ? null : identifier(value, field);
}

function timestamp(value, field, { nullable = false } = {}) {
  if (nullable && value == null) return null;
  if (typeof value !== "string" || !value.trim() || !Number.isFinite(Date.parse(value))) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, `${field} 시각이 올바르지 않습니다.`, { field });
  }
  return value;
}

function contentHash(value) {
  if (!CONTENT_HASH_PATTERN.test(String(value ?? ""))) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "contentHash는 sha256 base64url 형식이어야 합니다.", { field: "contentHash" });
  }
  return value;
}

function assertAllowedFields(value, allowed, field) {
  if (!isPlainObject(value)) fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, `${field}는 객체여야 합니다.`, { field });
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, `${field}.${key}는 공개 DTO에 허용되지 않습니다.`, { field: `${field}.${key}` });
    }
  }
}

function utf8Length(value) {
  return new TextEncoder().encode(value).byteLength;
}

function summaryText(value) {
  if (typeof value !== "string" || !value.trim() || utf8Length(value) > SUMMARY_TEXT_MAX_BYTES) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "확정 요약은 비어 있지 않은 12,000바이트 이하 문자열이어야 합니다.", { field: "text" });
  }
  return value;
}

export function normalizeVoiceScope(scope, { allowIntakeDraft = true } = {}) {
  if (!isPlainObject(scope)) fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "녹음 scope가 필요합니다.", { field: "scope" });
  if (scope.kind === "visit") {
    const allowed = new Set(["kind", "customerId", "visitId"]);
    assertAllowedFields(scope, allowed, "scope");
    return { kind: "visit", customerId: identifier(scope.customerId, "scope.customerId"), visitId: identifier(scope.visitId, "scope.visitId") };
  }
  if (allowIntakeDraft && scope.kind === "intake_draft") {
    const allowed = new Set(["kind", "intakeDraftId"]);
    assertAllowedFields(scope, allowed, "scope");
    return { kind: "intake_draft", intakeDraftId: identifier(scope.intakeDraftId, "scope.intakeDraftId") };
  }
  fail(VOICE_RECORDING_ERROR_CODES.SCOPE_MISMATCH, "확정 기록에는 저장된 방문 scope가 필요합니다.", { scopeKind: scope.kind ?? null });
}

export function normalizeVoiceRetentionPolicy(policy) {
  const allowed = new Set(["version", "mode", "days"]);
  assertAllowedFields(policy, allowed, "retentionPolicy");
  if (policy.version !== 1 || !RETENTION_MODES.has(policy.mode)) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "지원하지 않는 음성 보관 정책입니다.", { field: "retentionPolicy" });
  }
  if (policy.mode === "days_after_confirmation") {
    if (!Number.isSafeInteger(policy.days) || policy.days <= 0) {
      fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "확정 후 보관 일수는 양의 정수여야 합니다.", { field: "retentionPolicy.days" });
    }
  } else if (policy.days !== null) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "일수 기반 정책이 아니면 days는 null이어야 합니다.", { field: "retentionPolicy.days" });
  }
  return { version: 1, mode: policy.mode, days: policy.days };
}

export function validateVoiceRecordingDto(recording) {
  assertAllowedFields(recording, RECORDING_FIELDS, "recording");
  if (!RECORDING_STATES.has(recording.state)) fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "녹음 상태가 올바르지 않습니다.", { field: "state" });
  const normalized = {
    recordingId: identifier(recording.recordingId, "recordingId"),
    realmId: identifier(recording.realmId, "realmId"),
    storeId: identifier(recording.storeId, "storeId"),
    deviceId: identifier(recording.deviceId, "deviceId"),
    actorId: identifier(recording.actorId, "actorId"),
    offlineAuthorizationId: identifier(recording.offlineAuthorizationId, "offlineAuthorizationId"),
    scope: normalizeVoiceScope(recording.scope),
    startedAt: timestamp(recording.startedAt, "startedAt"),
    stoppedAt: timestamp(recording.stoppedAt, "stoppedAt", { nullable: true }),
    state: recording.state,
    retentionPolicy: normalizeVoiceRetentionPolicy(recording.retentionPolicy),
  };
  if (!normalized.offlineAuthorizationId.startsWith("offline_author_")) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "녹음 원작성 authorization ID가 올바르지 않습니다.", { field: "offlineAuthorizationId" });
  }
  if (normalized.state === "recording" && normalized.stoppedAt !== null) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "진행 중 녹음에는 stoppedAt을 둘 수 없습니다.", { field: "stoppedAt" });
  }
  return normalized;
}

export function validateVoiceSegmentDto(segment) {
  assertAllowedFields(segment, SEGMENT_FIELDS, "segment");
  if (!Number.isSafeInteger(segment.sequence) || segment.sequence < 0
    || !Number.isSafeInteger(segment.startSample) || segment.startSample < 0
    || !Number.isSafeInteger(segment.endSample) || segment.endSample <= segment.startSample
    || ![16_000, 44_100, 48_000].includes(segment.sampleRate)
    || segment.channels !== 1 || segment.codec !== "pcm_s16le"
    || !Number.isSafeInteger(segment.byteLength) || segment.byteLength <= 0 || segment.byteLength > MAX_SEGMENT_BYTES
    || typeof segment.protected !== "boolean"
    || !Number.isSafeInteger(segment.revision) || segment.revision < 1
    || !SEGMENT_STATES.has(segment.state) || !PROCESSING_STATES.has(segment.processingState)) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "음성 구간 메타데이터가 올바르지 않습니다.");
  }
  if (segment.rawTranscript != null && typeof segment.rawTranscript !== "string") {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "임시 녹취는 문자열 또는 null이어야 합니다.", { field: "rawTranscript" });
  }
  if (segment.summaryDraft != null && typeof segment.summaryDraft !== "string") {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "요약 초안은 문자열 또는 null이어야 합니다.", { field: "summaryDraft" });
  }
  const rawTranscript = segment.rawTranscript ?? null;
  const summaryDraft = segment.summaryDraft ?? null;
  if (summaryDraft !== null && utf8Length(summaryDraft) > SUMMARY_TEXT_MAX_BYTES) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "요약 초안은 12,000바이트 이하여야 합니다.", { field: "summaryDraft" });
  }
  const normalized = {
    segmentId: identifier(segment.segmentId, "segmentId"),
    recordingId: identifier(segment.recordingId, "recordingId"),
    sequence: segment.sequence,
    startSample: segment.startSample,
    endSample: segment.endSample,
    sampleRate: segment.sampleRate,
    channels: 1,
    codec: "pcm_s16le",
    startedAt: timestamp(segment.startedAt, "startedAt"),
    endedAt: timestamp(segment.endedAt, "endedAt"),
    byteLength: segment.byteLength,
    contentHash: contentHash(segment.contentHash),
    state: segment.state,
    receiptId: optionalIdentifier(segment.receiptId, "receiptId"),
    pcAcknowledgedAt: timestamp(segment.pcAcknowledgedAt, "pcAcknowledgedAt", { nullable: true }),
    protected: segment.protected === true,
    revision: segment.revision,
    processingState: segment.processingState,
    rawTranscript,
    summaryDraft,
    confirmedSummaryId: optionalIdentifier(segment.confirmedSummaryId, "confirmedSummaryId"),
    confirmedAt: timestamp(segment.confirmedAt, "confirmedAt", { nullable: true }),
    confirmedActorId: optionalIdentifier(segment.confirmedActorId, "confirmedActorId"),
    appliedRecordId: optionalIdentifier(segment.appliedRecordId, "appliedRecordId"),
    appliedAt: timestamp(segment.appliedAt, "appliedAt", { nullable: true }),
    appliedReceiptId: optionalIdentifier(segment.appliedReceiptId, "appliedReceiptId"),
    errorCode: segment.errorCode == null ? null : identifier(segment.errorCode, "errorCode"),
    audioDeletedAt: timestamp(segment.audioDeletedAt, "audioDeletedAt", { nullable: true }),
  };
  const confirmedFieldCount = [normalized.confirmedSummaryId, normalized.confirmedAt, normalized.confirmedActorId]
    .filter(Boolean).length;
  if (Boolean(normalized.receiptId) !== Boolean(normalized.pcAcknowledgedAt)
    || ![0, 3].includes(confirmedFieldCount)
    || Boolean(normalized.appliedRecordId) !== Boolean(normalized.appliedAt)
    || (normalized.appliedReceiptId && !normalized.appliedRecordId)) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "음성 구간의 ACK·확정·기록 반영 필드가 짝을 이루지 않습니다.");
  }
  return normalized;
}

export function validateVoiceEngineDto(engine) {
  assertAllowedFields(engine, ENGINE_FIELDS, "engine");
  if (!ENGINE_STATES.has(engine.state)) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "음성 처리 엔진 상태가 올바르지 않습니다.", { field: "engine.state" });
  }
  return { state: engine.state };
}

export function validateVoiceStatusDto(status) {
  assertAllowedFields(status, STATUS_FIELDS, "status");
  if (!Number.isSafeInteger(status.elapsed) || status.elapsed < 0
    || typeof status.inputSilenced !== "boolean"
    || !Number.isSafeInteger(status.storedCount) || status.storedCount < 0
    || !Number.isSafeInteger(status.pendingCount) || status.pendingCount < 0) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "음성 상태 카운터가 올바르지 않습니다.");
  }
  return {
    recording: status.recording == null ? null : validateVoiceRecordingDto(status.recording),
    elapsed: status.elapsed,
    inputSilenced: status.inputSilenced,
    storedCount: status.storedCount,
    pendingCount: status.pendingCount,
    engine: validateVoiceEngineDto(status.engine),
  };
}

export function validateVoiceListDto(list) {
  assertAllowedFields(list, LIST_FIELDS, "list");
  if (!Array.isArray(list.recordings) || list.recordings.length > 50
    || !Array.isArray(list.segments) || list.segments.length > 50) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "음성 목록은 한 페이지당 최대 50건이어야 합니다.");
  }
  return {
    recordings: list.recordings.map(validateVoiceRecordingDto),
    segments: list.segments.map(validateVoiceSegmentDto),
    nextCursor: list.nextCursor == null ? null : identifier(list.nextCursor, "nextCursor"),
    policy: normalizeVoiceRetentionPolicy(list.policy),
    engine: validateVoiceEngineDto(list.engine),
  };
}

export function validateVoiceUpdateInput(input) {
  if (!isPlainObject(input)) fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "voice update input이 필요합니다.");
  const common = { action: input.action, segmentId: identifier(input.segmentId, "segmentId") };
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "expectedRevision은 양의 정수여야 합니다.", { field: "expectedRevision" });
  }
  if (input.action === "draft") {
    assertAllowedFields(input, new Set(["action", "segmentId", "expectedRevision", "text"]), "input");
    return { ...common, expectedRevision: input.expectedRevision, text: summaryText(input.text) };
  }
  if (input.action === "protect") {
    assertAllowedFields(input, new Set(["action", "segmentId", "expectedRevision", "protected"]), "input");
    if (typeof input.protected !== "boolean") fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "protected는 boolean이어야 합니다.");
    return { ...common, expectedRevision: input.expectedRevision, protected: input.protected };
  }
  if (input.action === "confirm") {
    assertAllowedFields(input, new Set(["action", "segmentId", "expectedRevision", "text"]), "input");
    return {
      ...common,
      expectedRevision: input.expectedRevision,
      text: summaryText(input.text),
    };
  }
  if (input.action === "mark_applied") {
    assertAllowedFields(input, new Set(["action", "segmentId", "expectedRevision", "summaryId", "appliedRecordId", "appliedAt"]), "input");
    return {
      ...common,
      expectedRevision: input.expectedRevision,
      summaryId: identifier(input.summaryId, "summaryId"),
      appliedRecordId: identifier(input.appliedRecordId, "appliedRecordId"),
      appliedAt: timestamp(input.appliedAt, "appliedAt"),
    };
  }
  fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "지원하지 않는 voice update action입니다.", { action: input.action ?? null });
}

export function validateVoiceBindInput(input) {
  assertAllowedFields(input, new Set(["intakeDraftId", "customerId", "visitId"]), "input");
  return {
    intakeDraftId: identifier(input.intakeDraftId, "intakeDraftId"),
    customerId: identifier(input.customerId, "customerId"),
    visitId: identifier(input.visitId, "visitId"),
  };
}

export function validateVoiceBindIntentTarget(input) {
  assertAllowedFields(input, new Set(["draftId", "customerId", "visitId"]), "input");
  return {
    draftId: identifier(input.draftId, "draftId"),
    customerId: identifier(input.customerId, "customerId"),
    visitId: identifier(input.visitId, "visitId"),
  };
}

export function bindVoiceRecordingScope(recordingInput, bindInput) {
  const recording = validateVoiceRecordingDto(recordingInput);
  const input = validateVoiceBindInput(bindInput);
  const nextScope = { kind: "visit", customerId: input.customerId, visitId: input.visitId };
  if (recording.scope.kind === "visit") {
    if (recording.scope.customerId === nextScope.customerId && recording.scope.visitId === nextScope.visitId) return recording;
    fail(VOICE_RECORDING_ERROR_CODES.SCOPE_MISMATCH, "이미 연결된 녹음을 다른 고객·방문으로 다시 연결할 수 없습니다.");
  }
  if (recording.scope.intakeDraftId !== input.intakeDraftId) {
    fail(VOICE_RECORDING_ERROR_CODES.SCOPE_MISMATCH, "녹음과 문진 초안 식별자가 일치하지 않습니다.");
  }
  return { ...recording, scope: nextScope };
}

export function validateVoiceDeleteRequest(input) {
  assertAllowedFields(input, new Set(["segments", "reason"]), "input");
  if (!Array.isArray(input.segments) || input.segments.length === 0 || input.segments.length > 50) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "삭제 대상 구간은 1~50건이어야 합니다.");
  }
  if (typeof input.reason !== "string" || !input.reason.trim() || utf8Length(input.reason) > 1_000) {
    fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "삭제 이유는 비어 있지 않은 1,000바이트 이하 문자열이어야 합니다.");
  }
  const ids = new Set();
  const segments = input.segments.map((item, index) => {
    assertAllowedFields(item, new Set(["segmentId", "expectedRevision"]), `segments.${index}`);
    const segmentId = identifier(item.segmentId, `segments.${index}.segmentId`);
    if (ids.has(segmentId) || !Number.isSafeInteger(item.expectedRevision) || item.expectedRevision < 1) {
      fail(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "삭제 대상 ID는 중복될 수 없고 revision은 양의 정수여야 합니다.");
    }
    ids.add(segmentId);
    return { segmentId, expectedRevision: item.expectedRevision };
  });
  return { segments, reason: input.reason };
}

export function normalizeVoiceSummaryRefs(refs = [], { redactedReferences = [] } = {}) {
  if (!Array.isArray(refs) || refs.length > MAX_SUMMARY_REFS) {
    fail(VOICE_RECORDING_ERROR_CODES.SUMMARY_LIMIT, `확정 음성 요약은 관리 기록마다 최대 ${MAX_SUMMARY_REFS}개까지 저장할 수 있습니다.`);
  }
  const summaryIds = new Set();
  const segmentIds = new Set();
  return refs.map((ref, index) => {
    assertAllowedFields(ref, SUMMARY_REF_FIELDS, `voiceSummaryRefs.${index}`);
    const normalized = {
      summaryId: identifier(ref.summaryId, `voiceSummaryRefs.${index}.summaryId`),
      segmentId: identifier(ref.segmentId, `voiceSummaryRefs.${index}.segmentId`),
      recordingId: identifier(ref.recordingId, `voiceSummaryRefs.${index}.recordingId`),
      contentHash: contentHash(ref.contentHash),
      text: summaryText(ref.text),
      actorId: identifier(ref.actorId, `voiceSummaryRefs.${index}.actorId`),
      confirmedAt: timestamp(ref.confirmedAt, `voiceSummaryRefs.${index}.confirmedAt`),
    };
    // These identities come from the already stored cleanup record. Reusing
    // one cannot restore its removed body, even at a newer record revision.
    if (redactedReferences.some(prior => prior.summaryId === normalized.summaryId || prior.segmentId === normalized.segmentId)) {
      fail(VOICE_RECORDING_ERROR_CODES.SUMMARY_CONFLICT, "정리된 요약 본문을 과거 입력으로 다시 저장할 수 없습니다.");
    }
    if (summaryIds.has(normalized.summaryId) || segmentIds.has(normalized.segmentId)) {
      fail(VOICE_RECORDING_ERROR_CODES.SUMMARY_CONFLICT, "동일 summaryId 또는 segmentId를 중복 저장할 수 없습니다.", { index });
    }
    summaryIds.add(normalized.summaryId);
    segmentIds.add(normalized.segmentId);
    return normalized;
  });
}

export function prepareConfirmedVoiceSummary(existingRecord, input, actor) {
  const allowed = new Set(["summaryId", "segmentId", "recordingId", "scope", "contentHash", "text", "confirmedAt", "confirmedActorId", "expectedRecordRevision"]);
  assertAllowedFields(input, allowed, "input");
  const prototypeActor = actor?.authorizationSource === "prototype-pin";
  const grantedActor = ["paired-native-pin", "cloud-device-pin"].includes(actor?.authorizationSource)
    && typeof actor?.authGrantId === "string" && Boolean(actor.authGrantId.trim());
  if (actor?.authenticated !== true || typeof actor.id !== "string" || !actor.id.trim()
    || actor.id !== actor.id.trim() || actor.id.length > ID_MAX_LENGTH || !STAFF_ROLES.has(actor.role)
    || !actor.storeId || (!prototypeActor && !grantedActor && !isPairedLocalActor(actor))) {
    fail(VOICE_RECORDING_ERROR_CODES.AUTH_REQUIRED, "확정 음성 요약 저장에는 현재 직원 인증이 필요합니다.");
  }
  const scope = normalizeVoiceScope(input.scope, { allowIntakeDraft: false });
  const reference = normalizeVoiceSummaryRefs([{
    summaryId: input.summaryId,
    segmentId: input.segmentId,
    recordingId: input.recordingId,
    contentHash: input.contentHash,
    text: input.text,
    actorId: input.confirmedActorId,
    confirmedAt: input.confirmedAt,
  }], { redactedReferences: existingRecord?.dataRequestRedaction?.voiceSummaryRefs ?? [] })[0];
  const refs = normalizeVoiceSummaryRefs(existingRecord?.voiceSummaryRefs ?? []);
  const bySummary = refs.find((ref) => ref.summaryId === reference.summaryId);
  const bySegment = refs.find((ref) => ref.segmentId === reference.segmentId);
  if (bySummary || bySegment) {
    const existing = bySummary ?? bySegment;
    const immutableMatch = Boolean(bySummary && bySegment && bySummary === bySegment)
      && existing.summaryId === reference.summaryId
        && existing.segmentId === reference.segmentId
        && existing.recordingId === reference.recordingId
        && existing.contentHash === reference.contentHash
        && existing.text === reference.text
        && existing.actorId === reference.actorId
        && existing.confirmedAt === reference.confirmedAt;
    if (!immutableMatch) {
      fail(VOICE_RECORDING_ERROR_CODES.SUMMARY_CONFLICT, "이미 저장된 음성 요약 식별자의 내용 또는 귀속이 다릅니다.", {
        summaryId: reference.summaryId,
        segmentId: reference.segmentId,
      });
    }
    return { scope, reference: existing, voiceSummaryRefs: refs, specialNote: existingRecord.specialNote ?? "", idempotent: true };
  }
  if (refs.length >= MAX_SUMMARY_REFS) fail(VOICE_RECORDING_ERROR_CODES.SUMMARY_LIMIT, "관리 기록의 확정 음성 요약 한도를 초과했습니다.");
  const noteLine = `[상담 녹음 확정 요약] ${reference.text}`;
  const previousNote = String(existingRecord?.specialNote ?? "").trimEnd();
  return {
    scope,
    reference,
    voiceSummaryRefs: [...refs, reference],
    specialNote: previousNote ? `${previousNote}\n${noteLine}` : noteLine,
    idempotent: false,
  };
}

export function evaluateAutomaticVoiceDeletion(recordingInput, segmentInput, { now = new Date() } = {}) {
  const recording = validateVoiceRecordingDto(recordingInput);
  const segment = validateVoiceSegmentDto(segmentInput);
  const reasons = [];
  if (recording.recordingId !== segment.recordingId) reasons.push("recording_mismatch");
  if (recording.retentionPolicy.mode === "off") reasons.push("policy_off");
  if (segment.state !== "received" || !segment.receiptId || !segment.pcAcknowledgedAt) reasons.push("pc_receipt_required");
  if (!segment.confirmedSummaryId || !segment.confirmedAt) reasons.push("confirmed_summary_required");
  if (!segment.appliedRecordId || !segment.appliedAt || !segment.appliedReceiptId) reasons.push("applied_receipt_required");
  if (segment.protected) reasons.push("protected");
  if (segment.audioDeletedAt) reasons.push("audio_already_deleted");
  if (recording.state === "recording") reasons.push("busy");
  if (["upload_pending"].includes(segment.state) || ["queued", "processing"].includes(segment.processingState)) reasons.push("busy");
  if (recording.state === "error" || segment.state === "error" || segment.processingState === "error" || segment.errorCode) reasons.push("error");

  let deleteAfter = segment.confirmedAt;
  if (recording.retentionPolicy.mode === "days_after_confirmation" && segment.confirmedAt) {
    const confirmedTime = Date.parse(segment.confirmedAt);
    const delay = recording.retentionPolicy.days * 86_400_000;
    deleteAfter = Number.isFinite(confirmedTime + delay) ? new Date(confirmedTime + delay).toISOString() : null;
    if (!deleteAfter || Date.parse(now) < Date.parse(deleteAfter)) reasons.push("retention_not_elapsed");
  }
  return { eligible: reasons.length === 0, reasons: [...new Set(reasons)], deleteAfter };
}
