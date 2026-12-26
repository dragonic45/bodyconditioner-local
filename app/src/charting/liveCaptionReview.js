const reviewLifetimeMs = 30 * 60_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const speakerLabels = { staff: '내 발언', other: '상대 발언', unknown: '화자 확인 필요' };

export function captionChartId(recordingId) {
  return typeof recordingId === 'string' && uuid.test(recordingId) ? `CHART-DOC-${recordingId.toLowerCase()}` : null;
}

export function captionReviewRecord({ recordingId, visitId, date, lines, now = Date.now() }) {
  const id = captionChartId(recordingId);
  if (!id || !visitId || !lines.length) return null;
  const rows = lines.map(({ id, startMs, speaker, included, edited, needsReview }) => ({ id, startMs, speaker, included, edited, needsReview: needsReview === true }));
  const blocks = lines.map(line => ({ id: String(line.id), text: line.text, size: 16, color: 'ink', bold: false }));
  return {
    id, visitId, date, at: new Date(now).toISOString(), origin: 'pc', saved: null,
    captionReview: { expiresAt: now + reviewLifetimeMs, rows },
    // Use the standard draft content so customer data cleanup can remove the text.
    draft: { content: { blocks, drawings: {} }, baseRevision: 0 },
  };
}

export function readCaptionReview(record, now = Date.now()) {
  if (typeof record?.id !== 'string') return null;
  const recordingId = record.id.slice('CHART-DOC-'.length);
  const review = record?.captionReview;
  if (!review || record.dataRequestRedacted || record.draft?.dataRequestRedacted || !record.visitId
    || captionChartId(recordingId) !== record.id || !Number.isFinite(review.expiresAt) || review.expiresAt <= now
    || !Array.isArray(review.rows) || !Array.isArray(record.draft?.content?.blocks)) return null;
  const blocks = new Map(record.draft.content.blocks.filter(Boolean).map(block => [block.id, block.text]));
  const lines = [];
  for (const row of review.rows) {
    if (!row) continue;
    const text = blocks.get(String(row.id));
    if (!Number.isSafeInteger(row.id) || !Number.isFinite(row.startMs) || row.startMs < 0
      || !Object.hasOwn(speakerLabels, row.speaker) || typeof text !== 'string' || !text.trim()) continue;
    lines.push({ id: row.id, startMs: row.startMs, speaker: row.speaker, text, included: row.included === true,
      edited: row.edited === true, needsReview: row.needsReview === true, final: true });
  }
  return lines.length ? { recordingId, lines } : null;
}
