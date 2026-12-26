// Dated authoring records live in the existing chartSessions collection. Their
// identity is independent of visitId, so an offline addition cannot replace a
// different device's addition to the same visit.
export const CHART_DOCUMENT_VERSION = 1;
export const isChartDocument = (record) => record?.payload?.document?.version === CHART_DOCUMENT_VERSION;
const copy = (value) => structuredClone(value);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
export const chartDay = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(now));
export function validChartDay(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
export function validateChartBlocks(blocks) {
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > 3000) return false;
  const ids = new Set(); let length = 0;
  return blocks.every((block) => {
    if (!block || typeof block.id !== 'string' || !block.id || block.id.length > 128 || ids.has(block.id)
      || typeof block.text !== 'string' || typeof block.bold !== 'boolean'
      || !['ink', 'blue', 'red'].includes(block.color) || !Number.isFinite(block.size)
      || block.size < 12 || block.size > 32) return false;
    ids.add(block.id); length += block.text.length;
    return length <= 200000;
  });
}
export function assertChartDocument(record) {
  const doc = record?.payload?.document;
  if (!doc) return;
  if (doc.version !== 1 || !validChartDay(doc.date) || !['pc', 'mobile'].includes(doc.origin)
    || !doc.authorId || !doc.authorName || !Number.isFinite(Date.parse(doc.at)) || !validateChartBlocks(doc.blocks)
    || !Array.isArray(doc.originals)) fail('INVALID_CHART_DOCUMENT', '글 차트의 형식이 올바르지 않습니다. 원본을 보관하고 다시 확인해 주세요.');
  const revisions = new Set();
  for (const original of doc.originals) {
    if (!Number.isInteger(original.revision) || original.revision < 1 || revisions.has(original.revision)
      || !validateChartBlocks(original.blocks) || !original.annotationsByView || !Number.isFinite(Date.parse(original.at))) {
      fail('INVALID_CHART_DOCUMENT', '차트 수정 전 원본을 확인하지 못했습니다.');
    }
    revisions.add(original.revision);
  }
}
export function makeDatedChartRecord(customerId, draft, { existingSession = null, actor, deviceId, origin = 'pc', now = new Date(), storeId } = {}) {
  if (!actor?.id || actor.authenticated !== true || !deviceId) fail('STAFF_AUTH_REQUIRED', '로그인한 직원을 확인해 주세요.');
  if (!/^CHART-DOC-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(draft.recordId ?? '')) fail('INVALID_CHART_DOCUMENT', '작성본 식별자가 올바르지 않습니다.');
  if (!validateChartBlocks(draft.document?.blocks) || !validChartDay(draft.document?.date)) fail('INVALID_CHART_DOCUMENT', '글 차트의 날짜와 내용을 다시 확인해 주세요.');
  if (existingSession && (existingSession.id !== draft.recordId || existingSession.customerId !== customerId
    || existingSession.deletedAt || !isChartDocument(existingSession))) fail('CHART_IDENTITY_MISMATCH', '다른 고객이나 삭제된 기록에 저장할 수 없습니다.');
  if (!Number.isInteger(draft.expectedRevision) || draft.expectedRevision !== (existingSession?.revision ?? 0)) {
    fail('STALE_REVISION', '다른 수정이 도착했습니다. 작성 내용은 보관되며 두 원문을 확인할 수 있습니다.');
  }
  const iso = new Date(now).toISOString();
  const previous = existingSession?.payload.document;
  const originals = copy(previous?.originals ?? []);
  if (previous) originals.push({ revision: existingSession.revision, at: existingSession.updatedAt,
    editorId: existingSession.lastEditedByStaffId ?? previous.authorId, blocks: copy(previous.blocks),
    annotationsByView: copy(existingSession.payload.annotationsByView ?? {}) });
  const record = {
    ...copy(existingSession ?? {}), id: draft.recordId, customerId, storeId: existingSession?.storeId ?? storeId,
    visitId: existingSession?.visitId ?? draft.visitId ?? null, createdAt: existingSession?.createdAt ?? iso,
    updatedAt: iso, deviceId, revision: (existingSession?.revision ?? 0) + 1, deletedAt: null,
    createdByStaffId: existingSession?.createdByStaffId ?? actor.id, lastEditedByStaffId: actor.id,
    activeDomain: draft.domain ?? existingSession?.activeDomain ?? 'body', activeViewId: draft.activeViewId ?? 'front',
    assessment: existingSession?.assessment ?? '',
    payload: {
      ...copy(existingSession?.payload ?? {}), records: copy(existingSession?.payload.records ?? {}),
      customFields: copy(existingSession?.payload.customFields ?? []), selectedPrograms: copy(existingSession?.payload.selectedPrograms ?? []),
      memo: draft.document.blocks.map((block) => block.text).join('\n'), annotationsByView: copy(draft.annotationsByView ?? {}),
      document: { version: 1, date: previous?.date ?? draft.document.date, origin: previous?.origin ?? origin,
        authorId: previous?.authorId ?? actor.id, authorName: previous?.authorName ?? actor.displayName ?? actor.name ?? actor.id,
        at: previous?.at ?? iso, blocks: copy(draft.document.blocks), originals },
    },
  };
  // Never carry a previous editor's lease into a new local save.
  delete record.editFence;
  if (draft.editFence) record.editFence = copy(draft.editFence);
  assertChartDocument(record);
  return record;
}

export function chartDocumentText(record) {
  return isChartDocument(record) ? record.payload.document.blocks.map((block) => block.text).join('\n') : record?.payload?.memo ?? '';
}
