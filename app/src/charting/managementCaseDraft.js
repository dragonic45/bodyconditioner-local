import { chartDay, validateChartBlocks } from '../domain/chartDocuments.js';
import { PC_STT_PREVIEW } from '../domain/localRuntime.js';
import { LOCAL_DISTRIBUTION } from '../domain/appEdition.js';
import { canAccessStaffPage } from '../staffRoute.js';
import { blank, newRecord } from './notebookModel.js';
import { replaceRange } from './textTools.js';

const recordingUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const phases = new Set(['preparing', 'offered', 'recording', 'stopping', 'paused', 'stopped']);
const speakers = new Set(['staff', 'other', 'unknown']);
const customerLabel = '고객이 말한 내용';
const answerLabel = '추가 문진 답변';
const hasText = value => typeof value === 'string' && Boolean(value.trim());
const validId = value => Number.isSafeInteger(value) && value >= 0;

export function managementCaseRecordId(recordingId) {
  if (typeof recordingId !== 'string' || !recordingUuid.test(recordingId)) return null;
  const id = recordingId.toLowerCase();
  // A custom UUID version separates this draft from the original v4 caption record.
  return 'CHART-DOC-' + id.slice(0, 14) + '8' + id.slice(15);
}

export function isManagementCaseRecordId(id) {
  return typeof id === 'string' && /^CHART-DOC-[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

export function isManagementCaseSource(source, { storeId, customerId, visitId }) {
  if (!hasText(storeId) || !hasText(customerId) || !hasText(visitId) || !source
    || source.storeId !== storeId || source.customerId !== customerId || source.visitId !== visitId
    || !managementCaseRecordId(source.recordingId) || !phases.has(source.phase) || !hasText(source.revision)
    || !Array.isArray(source.lines)) return false;

  const ids = new Set();
  for (const line of source.lines) {
    if (!line || !validId(line.id) || ids.has(line.id) || !Number.isFinite(line.startMs) || line.startMs < 0
      || !speakers.has(line.speaker) || !hasText(line.text)
      || typeof line.edited !== 'boolean' || typeof line.needsReview !== 'boolean' || typeof line.included !== 'boolean') return false;
    ids.add(line.id);
  }
  return true;
}

export function managementCaseCanOpen(source) {
  return source?.phase === 'paused' || source?.phase === 'stopped';
}

function confirmedCaseText(entries, lines, reviewedPc) {
  const byId = new Map(lines.map(line => [line.id, line]));
  const selectedQuotes = new Set(), unique = new Set();
  const approved = [];
  for (const entry of entries) {
    if (!entry || Object.keys(entry).length !== 3 || !hasText(entry.text) || !Array.isArray(entry.sourceIds)
      || new Set(entry.sourceIds).size !== entry.sourceIds.length || [...entry.sourceIds].some(id => !byId.has(id))) return null;

    if ((!LOCAL_DISTRIBUTION || PC_STT_PREVIEW) && reviewedPc) {
      const key = JSON.stringify([entry.label, entry.text.trim()]);
      if (unique.has(key) || entry.text.length > 4000 || /[\r\n\u0000]/.test(entry.text)) return null;
      unique.add(key);
      if (entry.sourceIds.some(id => {
        const row = byId.get(id);
        return !row.included || row.confirmed !== true || row.final !== true
          || row.speaker !== 'other' || (row.needsReview && !row.edited);
      })) return null;
    }
    if (entry.label === customerLabel) {
      const id = entry.sourceIds[0], line = byId.get(id);
      if (entry.sourceIds.length !== 1 || selectedQuotes.has(id) || line?.speaker !== 'other'
        || !line.included || line.needsReview && !line.edited || entry.text !== line.text) return null;
      selectedQuotes.add(id);
    } else if ((!LOCAL_DISTRIBUTION || PC_STT_PREVIEW) && reviewedPc && entry.label === '검토한 관리 방향') {
      if (!entry.sourceIds.length) return null;
    } else if (entry.label !== answerLabel) return null;
    approved.push(entry.label + ': ' + entry.text);
  }
  return approved.join('\n');
}

export function prepareManagementCaseDraft(state, {
  source, entries, currentSource, actor, customerId, visit, restricted = false, alreadyOpened = false, reviewedPc = false,
}) {
  if (LOCAL_DISTRIBUTION && !PC_STT_PREVIEW && reviewedPc) return null;
  if (source !== currentSource || !managementCaseCanOpen(source) || actor?.authenticated !== true || !actor?.id
    || !canAccessStaffPage('chart', actor.role)
    || !visit || visit.deletedAt || visit.customerId !== customerId || visit.storeId && visit.storeId !== actor.storeId
    || !isManagementCaseSource(source, { storeId: actor.storeId, customerId, visitId: visit.id })
    || !Array.isArray(entries) || restricted) return null;

  const visitTime = visit.visitedAt ?? visit.date;
  if (typeof visitTime !== 'string' || !Number.isFinite(Date.parse(visitTime))) return null;
  const body = confirmedCaseText(entries, source.lines, reviewedPc);
  if (body === null) return null;

  const id = managementCaseRecordId(source.recordingId);
  const record = state.records.find(row => row.id === id);
  if (record) {
    // A re-open never reports that freshly selected items have been added.
    if (reviewedPc && entries.length) return null;
    if (record.visitId !== visit.id || record.origin !== 'pc' || record.legacy || record.trashed || record.remoteDeleted
      || record.saved?.deletedAt || record.saved?.customerId && record.saved.customerId !== customerId
      || record.saved?.storeId && record.saved.storeId !== actor.storeId) return null;
    return { state, id, record, created: false };
  }
  if (!body || alreadyOpened) return null;

  const content = blank();
  content.blocks = replaceRange(content.blocks, { start: 0, end: 0 }, body, () => crypto.randomUUID()).blocks;
  if (!validateChartBlocks(content.blocks)) return null;
  const next = newRecord(state, { actor, origin: 'pc', visitId: visit.id, date: chartDay(visitTime), content, recordId: id });
  return { ...next, record: next.state.records.at(-1), created: true };
}
