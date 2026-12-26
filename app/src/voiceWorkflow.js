import { normalizeVoiceScope, validateVoiceSegmentDto } from "./domain/voiceRecording.js";

export function sameVoiceScope(left, right) {
  if (!left || !right || left.kind !== right.kind) return false;
  return left.kind === "visit"
    ? left.customerId === right.customerId && left.visitId === right.visitId
    : left.kind === "intake_draft" && left.intakeDraftId === right.intakeDraftId;
}

export function describeVoiceScope(scope, customers = [], visits = []) {
  if (!scope) return "대상 방문을 선택해주세요";
  if (scope.kind === "intake_draft") return "저장 전 상담 · 문진 저장 후 방문 연결";
  const customer = customers.find((item) => item.id === scope.customerId);
  const visit = visits.find((item) => item.id === scope.visitId);
  const date = visit?.visitedAt ?? visit?.visitDate ?? visit?.createdAt;
  return `${customer?.name ?? scope.customerId} · ${date ? new Date(date).toLocaleDateString("ko-KR") : scope.visitId}`;
}

function fail(code) { throw Object.assign(new Error(code), { code }); }

// Audio confirmation is not clinical persistence. Only an independent PC receipt
// after an actual care-record save can qualify source deletion.
export async function applyVoiceSummary({ client, job, text, scope, saveSummary, assertCurrent = () => {} }) {
  const target = normalizeVoiceScope(scope, { allowIntakeDraft: false });
  if (!sameVoiceScope(job.scope, target)) fail("VOICE_SCOPE_MISMATCH");
  if (typeof saveSummary !== "function") fail("VOICE_AUTH_REQUIRED");
  assertCurrent();
  let confirmed = job;
  if (!job.confirmedSummaryId) {
    const response = await client.update({ action: "confirm", segmentId: job.segmentId, expectedRevision: job.revision, text });
    confirmed = validateVoiceSegmentDto(response.segment);
    if (confirmed.segmentId !== job.segmentId || confirmed.recordingId !== job.recordingId
      || confirmed.contentHash !== job.contentHash || confirmed.summaryDraft !== text
      || !confirmed.confirmedSummaryId || !confirmed.confirmedAt) fail("VOICE_SCOPE_MISMATCH");
  } else if (text !== job.summaryDraft) fail("VOICE_SUMMARY_CONFLICT");
  assertCurrent();
  const saved = await saveSummary({
    summaryId: confirmed.confirmedSummaryId, segmentId: confirmed.segmentId,
    recordingId: confirmed.recordingId, scope: target,
    contentHash: confirmed.contentHash, text: confirmed.summaryDraft,
    confirmedAt: confirmed.confirmedAt,
    confirmedActorId: confirmed.confirmedActorId,
  });
  if (!saved?.recordId || saved.summaryId !== confirmed.confirmedSummaryId
    || saved.contentHash !== confirmed.contentHash || !sameVoiceScope(saved.scope, target)
    || !saved.appliedAt) fail("VOICE_SCOPE_MISMATCH");
  try {
    assertCurrent();
    const result = await client.update({
      action: "mark_applied", segmentId: confirmed.segmentId, expectedRevision: confirmed.revision,
      summaryId: confirmed.confirmedSummaryId, appliedRecordId: saved.recordId, appliedAt: saved.appliedAt,
    });
    const applied = validateVoiceSegmentDto(result.segment);
    const pcConfirmed = Boolean(applied.appliedReceiptId)
      && applied.segmentId === confirmed.segmentId && applied.recordingId === confirmed.recordingId
      && applied.contentHash === confirmed.contentHash && applied.confirmedSummaryId === confirmed.confirmedSummaryId
      && applied.confirmedActorId === confirmed.confirmedActorId && applied.confirmedAt === confirmed.confirmedAt
      && applied.summaryDraft === confirmed.summaryDraft && applied.appliedRecordId === saved.recordId
      && applied.appliedAt === saved.appliedAt && applied.revision >= confirmed.revision;
    return { saved, pcConfirmed };
  } catch {
    // The clinical save succeeded. Retry the same summary ID, never delete audio
    // or report the entire clinical save as failed on this partial success.
    return { saved, pcConfirmed: false };
  }
}

export function validateVoiceDeletePreview(value, request, now = Date.now()) {
  if (!value || typeof value.previewId !== "string" || !value.previewId
    || !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= now
    || value.reason !== request.reason || !Array.isArray(value.segments)
    || value.segments.length !== request.segments.length
    || Object.keys(value.expectedRevisions ?? {}).length !== request.segments.length) fail("VOICE_INVALID_DELETE_PREVIEW");
  for (const target of request.segments) {
    const segment = value.segments.find((item) => item.segmentId === target.segmentId);
    if (!segment || validateVoiceSegmentDto(segment).revision !== target.expectedRevision
      || value.expectedRevisions[target.segmentId] !== target.expectedRevision) fail("VOICE_INVALID_DELETE_PREVIEW");
  }
  return value;
}

export function validateVoiceDeleteReceipt(value, preview) {
  const ids = Object.keys(preview.expectedRevisions);
  if (!value || value.previewId !== preview.previewId || typeof value.deletionReceiptId !== "string" || !value.deletionReceiptId
    || !Number.isFinite(Date.parse(value.deletedAt)) || !Array.isArray(value.segmentIds)
    || value.segmentIds.length !== ids.length || new Set(value.segmentIds).size !== ids.length
    || Object.keys(value.revisions ?? {}).length !== ids.length
    || ids.some((id) => !value.segmentIds.includes(id) || value.revisions[id] !== preview.expectedRevisions[id] + 1)) fail("VOICE_INVALID_DELETE_RECEIPT");
  return value;
}
