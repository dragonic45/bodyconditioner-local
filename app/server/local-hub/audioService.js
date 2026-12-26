import {
  AUDIO_ERROR_CODES,
  AudioStoreError,
} from "./audioStore.js";
import { SYNTHETIC_SECURITY_ERROR_CODES } from "./syntheticSecurityStore.js";

export const AUDIO_CONTRACT_VERSION = 1;
const MANAGER_ROLES = new Set(["director", "hq"]);

function fail(code, message) {
  throw new AudioStoreError(code, message);
}

function ensureInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "audio input 객체가 필요합니다.");
  }
  return input;
}

function engineState(adapter) {
  return { state: adapter && typeof adapter.transcribe === "function" ? "ready" : "engine_required" };
}

function exactRef(ref, expected) {
  return ref?.summaryId === expected.summaryId
    && ref.segmentId === expected.segmentId
    && ref.recordingId === expected.recordingId
    && ref.contentHash === expected.contentHash
    && ref.text === expected.text
    && ref.actorId === expected.actorId
    && ref.confirmedAt === expected.confirmedAt;
}

export function createAudioService({ audioStore, securityStore, hub, engineAdapter = null } = {}) {
  if (!audioStore?.begin || !securityStore?.verifyOfflineAuthorEntitlement || !hub?.getRecordHead) {
    throw new TypeError("audioService에는 audioStore, securityStore, local hub가 필요합니다.");
  }
  if (audioStore.realmId !== securityStore.realmId || audioStore.realmId !== hub.realmId) {
    fail(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "audio/security/hub Realm이 일치하지 않습니다.");
  }

  function authContext(grant, deviceId) {
    if (!grant?.ok || !grant.staffId || grant.deviceId !== deviceId) {
      fail(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT, "현재 request grant가 필요합니다.");
    }
    return {
      actorId: grant.staffId,
      role: grant.role,
      storeId: grant.storeId,
      deviceId: grant.deviceId,
      manager: MANAGER_ROLES.has(grant.role),
      source: grant.source ?? "unknown",
    };
  }

  function assertSegmentAccess(row, auth, { upload = false } = {}) {
    if (row.store_id !== auth.storeId) fail(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "다른 매장 음성에는 접근할 수 없습니다.");
    if (upload && row.device_id !== auth.deviceId) fail(AUDIO_ERROR_CODES.AUDIO_IDENTITY_MISMATCH, "원래 녹음 장치만 업로드할 수 있습니다.");
    if (!upload && row.actor_id !== auth.actorId && !auth.manager) {
      fail(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "원작성자 또는 관리자만 음성을 처리할 수 있습니다.");
    }
  }

  function assertOriginalAuthorization(row) {
    const authored = securityStore.verifyOfflineAuthorEntitlement({
      offlineAuthorizationId: row.offline_authorization_id,
      deviceId: row.device_id,
      staffId: row.actor_id,
      storeId: row.store_id,
      createdAtClient: new Date(Number(row.started_at_ms)).toISOString(),
    });
    if (!authored.ok) fail(authored.errorCode, "녹음 원작성 권한을 확인하지 못했습니다.");
  }

  function begin(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    const recording = body.recording;
    const segment = body.segment;
    if (
      recording?.realmId !== audioStore.realmId
      || recording.storeId !== auth.storeId
      || recording.deviceId !== auth.deviceId
    ) {
      fail(AUDIO_ERROR_CODES.AUDIO_IDENTITY_MISMATCH, "녹음 귀속과 현재 장치/매장이 일치하지 않습니다.");
    }
    const authored = securityStore.verifyOfflineAuthorEntitlement({
      offlineAuthorizationId: recording?.offlineAuthorizationId,
      deviceId: recording?.deviceId,
      staffId: recording?.actorId,
      storeId: recording?.storeId,
      createdAtClient: segment?.startedAt,
    });
    if (!authored.ok) fail(authored.errorCode, "녹음 원작성 권한을 확인하지 못했습니다.");
    let retentionPolicy;
    try {
      retentionPolicy = audioStore.publicRecording(audioStore.findRecording(recording.recordingId)).retentionPolicy;
    } catch (error) {
      if (error?.code !== AUDIO_ERROR_CODES.AUDIO_NOT_FOUND) throw error;
      retentionPolicy = audioStore.resolvePolicySnapshot(auth.storeId, recording.startedAt, recording.retentionPolicy);
    }
    return audioStore.begin({
      ...body,
      recording: { ...recording, retentionPolicy },
    });
  }

  function chunk(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    const row = audioStore.findSegment(body.segmentId);
    assertSegmentAccess(row, auth, { upload: true });
    assertOriginalAuthorization(row);
    return audioStore.putChunk(body);
  }

  function commit(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    const row = audioStore.findSegment(body.segmentId);
    assertSegmentAccess(row, auth, { upload: true });
    assertOriginalAuthorization(row);
    return audioStore.commit(body);
  }

  function status(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    const segmentIds = body.segmentIds ?? [];
    if (!Array.isArray(segmentIds) || segmentIds.length > 50 || new Set(segmentIds).size !== segmentIds.length) {
      fail(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "status segmentIds는 중복 없이 최대 50개입니다.");
    }
    const segments = segmentIds.map((segmentId) => {
      const row = audioStore.findSegment(segmentId);
      assertSegmentAccess(row, auth);
      return audioStore.publicSegment(row);
    });
    return { ...audioStore.status(auth.storeId), segments, engine: engineState(engineAdapter) };
  }

  function list(input, grant, deviceId) {
    const auth = authContext(grant, deviceId);
    return {
      ...audioStore.list({ ...ensureInput(input), storeId: auth.storeId, actorId: auth.manager ? null : auth.actorId }),
      engine: engineState(engineAdapter),
    };
  }

  function sync(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    const deletion = audioStore.autoDeleteEligible({
      storeId: auth.storeId,
      actorId: auth.actorId,
      manager: auth.manager,
    });
    return {
      ...audioStore.list({ ...body, storeId: auth.storeId, actorId: auth.manager ? null : auth.actorId }),
      engine: engineState(engineAdapter),
      deletion,
    };
  }

  function validateClinicalBinding(input, row) {
    if (row.scope_kind !== "visit") fail(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "방문 연결 전에는 기록 반영을 완료할 수 없습니다.");
    const head = hub.getRecordHead("customerWorkspaces", row.customer_id);
    const payload = head?.payload;
    const visit = payload?.visits?.find((candidate) => candidate?.id === row.visit_id);
    const careRecord = payload?.careRecords?.find((record) => (
      record?.id === input.appliedRecordId && record?.visitId === row.visit_id
    ));
    const expected = audioStore.summary(row.segment_id);
    if (!expected || expected.summaryId !== input.summaryId) {
      fail(AUDIO_ERROR_CODES.AUDIO_HASH_MISMATCH, "확정 요약 ID가 일치하지 않습니다.");
    }
    if (payload?.customer?.storeId !== row.store_id
      || !visit || (visit.storeId !== undefined && visit.storeId !== row.store_id)
      || !careRecord || careRecord.storeId !== row.store_id
      || !Array.isArray(careRecord.voiceSummaryRefs)
      || !careRecord.voiceSummaryRefs.some((ref) => exactRef(ref, expected))) {
      fail(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "동일한 확정 요약이 방문 관리기록에 반영되지 않았습니다.");
    }
  }

  function update(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    const row = audioStore.findSegment(body.segmentId);
    assertSegmentAccess(row, auth);
    if (body.action === "mark_applied") validateClinicalBinding(body, row);
    return audioStore.update({
      ...body,
      actorId: auth.actorId,
    });
  }

  function bind(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    const head = hub.getRecordHead("customerWorkspaces", body.customerId);
    const customerStoreId = head?.payload?.customer?.storeId;
    const visit = head?.payload?.visits?.find((candidate) => candidate?.id === body.visitId);
    if (!visit || customerStoreId !== auth.storeId || (visit.storeId !== undefined && visit.storeId !== auth.storeId)) {
      fail(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "같은 매장의 저장 완료된 고객 방문을 찾을 수 없습니다.");
    }
    if (body.recordingId !== undefined) {
      const recordingSegment = audioStore.publicRecording(audioStore.findRecording(body.recordingId));
      if (recordingSegment.storeId !== auth.storeId) fail(AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH, "다른 매장 recording입니다.");
      if (recordingSegment.actorId !== auth.actorId && !auth.manager) {
        fail(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "원작성자 또는 관리자만 귀속을 연결할 수 있습니다.");
      }
    }
    return audioStore.bind({ ...body, actorId: auth.actorId, storeId: auth.storeId, manager: auth.manager });
  }

  function policy(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    if (body.action === "get" || (!body.action && body.policy === undefined)) return { policy: audioStore.policy(auth.storeId) };
    if (!auth.manager) fail(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "보관 정책은 관리자만 변경할 수 있습니다.");
    return { policy: audioStore.setPolicy(auth.storeId, body.policy, auth.actorId), appliesTo: "future_recordings_only" };
  }

  function deletePreview(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    const segmentIds = Array.isArray(body.targets)
      ? body.targets.map((target) => target?.segmentId)
      : body.segmentIds ?? [];
    for (const segmentId of segmentIds) assertSegmentAccess(audioStore.findSegment(segmentId), auth);
    return audioStore.deletePreview({ ...body, storeId: auth.storeId, actorId: auth.actorId });
  }

  function deleteApply(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    return audioStore.deleteApply({ ...body, actorId: auth.actorId, storeId: auth.storeId, manager: auth.manager });
  }

  function readChunk(input, grant, deviceId) {
    const body = ensureInput(input);
    const auth = authContext(grant, deviceId);
    assertSegmentAccess(audioStore.findSegment(body.segmentId), auth);
    return audioStore.readChunk(body);
  }

  return Object.freeze({
    realmId: audioStore.realmId,
    begin, chunk, commit, status, list, sync, update, bind, policy, deletePreview, deleteApply, readChunk,
  });
}
