import { chartDay, isChartDocument, validChartDay } from '../domain/chartDocuments.js';
export const clone = (value) => structuredClone(value);
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const blank = () => ({ blocks: [{ id: crypto.randomUUID(), text: '', size: 16, color: 'ink', bold: false }], drawings: {} });
const contentOf = (record) => ({ blocks: clone(record.payload.document.blocks), drawings: clone(record.payload.annotationsByView ?? {}) });
const draftOf = (content, revision = 0) => ({ content: clone(content), baseline: clone(content), baseRevision: revision, undo: [], redo: [] });
export const dirty = (record) => !record.legacy && (record.saved ? !same(record.draft.content, record.draft.baseline)
  : record.draft.content.blocks.some((block) => block.text.trim()) || Object.values(record.draft.content.drawings).some((marks) => marks.length));
export const hasPendingDrawingText = (record) => !record.legacy && typeof record.draft?.pendingDrawingText === 'string' && !!record.draft.pendingDrawingText.trim();
export const hasLocalDraft = (record) => dirty(record) || hasPendingDrawingText(record);
const retainPendingDrawingText = (projected, local) => hasPendingDrawingText(local)
  ? { ...projected, draft: { ...projected.draft, pendingDrawingText: local.draft.pendingDrawingText } } : projected;
export function projectRecord(record, visits = []) {
  const document = record.payload?.document;
  const legacy = !isChartDocument(record);
  const memo = [record.payload?.memo ?? '', record.assessment ?? ''].filter(Boolean).join('\n');
  const content = legacy ? { blocks: (memo || '그림·상세 입력 기록').split('\n').map((text, index) => ({ id: `legacy-${index}`, text, size: 16, color: 'ink', bold: false })), drawings: clone(record.payload?.annotationsByView ?? {}) } : contentOf(record);
  const at = [document?.at, record.createdAt, record.updatedAt].find((value) => value && Number.isFinite(Date.parse(value))) ?? '';
  const visit = visits.find((item) => item.id === record.visitId);
  const visitAt = visit?.visitedAt ?? visit?.date;
  const date = document?.date ?? (validChartDay(visitAt) ? visitAt : visitAt && Number.isFinite(Date.parse(visitAt)) ? chartDay(visitAt) : at ? chartDay(at) : '날짜 미상');
  return { id: record.id, visitId: record.visitId, date, at, origin: document?.origin ?? 'legacy',
    author: document?.authorName ?? '기존 기록', saved: clone(record), legacy, trashed: !!record.deletedAt,
    draft: draftOf(content, record.revision), history: document?.originals ?? [] };
}
export function receiveRecords(state, records, customerId, visits = []) {
  const incoming = records.filter((row) => row.customerId === customerId);
  const byId = new Map(state.records.map((record) => [record.id, record]));
  for (const row of incoming) {
    const local = byId.get(row.id);
    if (local?.saved && Number(local.saved.revision) > Number(row.revision)) continue;
    const projected = projectRecord(row, visits);
    if (row.deletedAt) {
      byId.set(row.id, local && hasLocalDraft(local)
        ? { ...local, saved: clone(row), trashed: true, remoteDeleted: true } : projected);
      continue;
    }
    // A save from another window can acknowledge this exact draft as well.
    // Different text or drawings still retain the local baseline for comparison.
    const keepDraft = local && hasLocalDraft(local) && (projected.legacy || !same(local.draft.content, projected.draft.content));
    byId.set(row.id, keepDraft ? { ...local, saved: clone(row), trashed: false, remoteDeleted: false, history: projected.history } : local ? retainPendingDrawingText(projected, local) : projected);
  }
  return { records: [...byId.values()] };
}
export function newRecord(state, { actor, origin, visitId = null, date = chartDay(), now = new Date(), content = null, recordId = null }) {
  const empty = !content && state.records.find((row) => !row.saved && row.date === date && row.origin === origin && !hasLocalDraft(row));
  if (empty) return { state, id: empty.id };
  const id = recordId ?? `CHART-DOC-${crypto.randomUUID()}`;
  const record = { id, visitId, date, at: now.toISOString(), origin, author: actor.displayName ?? actor.name ?? actor.id,
    saved: null, legacy: false, history: [], draft: draftOf(content ?? blank()) };
  return { state: { records: [...state.records, record] }, id };
}
export function changeRecord(state, id, transform) {
  return { records: state.records.map((record) => {
    if (record.id !== id || record.legacy) return record;
    const content = transform(clone(record.draft.content));
    if (same(content, record.draft.content)) return record;
    const group = typeof transform.historyGroup === 'string' && transform.historyGroup ? transform.historyGroup : null;
    const continuing = group !== null && group === record.draft.undoGroup;
    return { ...record, draft: { ...record.draft, content, undoGroup: group,
      undo: continuing ? record.draft.undo : [...record.draft.undo.slice(-49), clone(record.draft.content)], redo: [] } };
  }) };
}
export function changePendingDrawingText(state, id, text) {
  return { records: state.records.map((record) => record.id !== id || record.legacy
    ? record : { ...record, draft: { ...record.draft, pendingDrawingText: text } }) };
}
export function stepRecord(state, id, direction) {
  return { records: state.records.map((record) => {
    const from = direction === 'redo' ? 'redo' : 'undo', to = from === 'redo' ? 'undo' : 'redo';
    if (record.id !== id || !record.draft[from].length) return record;
    return { ...record, draft: { ...record.draft, undoGroup: null, content: clone(record.draft[from].at(-1)), [from]: record.draft[from].slice(0, -1), [to]: [...record.draft[to].slice(-49), clone(record.draft.content)] } };
  }) };
}
export function toSaveDraft(record) {
  return { recordId: record.id, visitId: record.visitId, expectedRevision: record.draft.baseRevision,
    document: { date: record.date, blocks: clone(record.draft.content.blocks) }, annotationsByView: clone(record.draft.content.drawings) };
}
export function finishSave(state, id, captured, saved) {
  return { records: state.records.map((record) => {
    if (record.id !== id) return record;
    const projected = projectRecord(saved);
    return same(record.draft.content, captured) ? retainPendingDrawingText(projected, record) : { ...projected, draft: { ...record.draft,
      undoGroup: null, baseline: contentOf(saved), baseRevision: saved.revision } };
  }) };
}
export function checkpoint(state) {
  return { version: 1, records: state.records.filter(hasLocalDraft).map((record) => ({ ...clone(record),
    history: [], draft: { ...clone(record.draft), undoGroup: null, undo: [], redo: [] } })) };
}
export function hasAcknowledgedDraft(before, after) {
  const acknowledged = new Set(after.records.filter(record => record.saved && !dirty(record)).map(record => record.id));
  return before.records.some(record => dirty(record) && acknowledged.has(record.id));
}
export function restoreCheckpoint(state, snapshot) {
  if (snapshot?.version !== 1 || !Array.isArray(snapshot.records)) return state;
  const byId = new Map(state.records.map((row) => [row.id, row]));
  for (const record of snapshot.records) {
    const current = byId.get(record.id);
    if (current?.trashed) {
      // A pre-trash checkpoint cannot make a record active again. Keep only
      // genuinely different local work, explicitly marked for conflict review.
      byId.set(record.id, !same(current.draft.content, record.draft.content) || hasPendingDrawingText(record)
        ? { ...record, saved: current.saved, trashed: true, remoteDeleted: true } : current);
      continue;
    }
    // A save may have committed before the app stopped, while checkpoint cleanup
    // did not. Exact content equality means no false conflict or duplicate save.
    if (current && same(current.draft.content, record.draft.content)) {
      byId.set(record.id, retainPendingDrawingText(current, record));
      continue;
    }
    byId.set(record.id, { ...record, saved: current?.saved ?? record.saved });
  }
  return { records: [...byId.values()] };
}
// Undated legacy records are still browseable, after records with known dates.
const compareChartDates = (a, b) => Number(a === '날짜 미상') - Number(b === '날짜 미상') || b.localeCompare(a);

export const CHART_HISTORY_PAGE_SIZE = 24;
export function chartHistoryPage(records, { date = null, limit = CHART_HISTORY_PAGE_SIZE, keep = [] } = {}) {
  const candidates = records.filter(record => !date || record.date === date)
    .sort((a, b) => compareChartDates(a.date, b.date) || b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  const displayed = new Set(keep);
  for (const record of candidates.slice(0, limit)) displayed.add(record.id);
  if (!date) {
    // A dense stream from one device must not hide the other device's newest chart.
    for (const origin of ['pc', 'mobile', 'legacy']) {
      const latest = candidates.find(record => record.origin === origin);
      if (latest) displayed.add(latest.id);
    }
  }
  const remaining = candidates.slice(limit).filter(record => !displayed.has(record.id));
  return {
    displayed: records.filter(record => displayed.has(record.id)),
    nextId: remaining[0]?.id ?? null,
    remaining: remaining.length,
    scopedCount: candidates.length,
  };
}

export function groups(state) {
  const dates = new Map();
  const ordered = state.records.filter(record => !record.trashed || hasLocalDraft(record))
    .sort((a, b) => compareChartDates(a.date, b.date) || a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  for (const record of ordered) {
    if (!dates.has(record.date)) dates.set(record.date, { date: record.date, pc: [], mobile: [], legacy: [] });
    dates.get(record.date)[record.origin].push(record);
  }
  return [...dates.values()];
}
export function findDates(state, query) {
  const normalized = query.trim().replace(/[./]/g, '-');
  return groups(state).filter(({ date }) => date.includes(normalized) || date.replaceAll('-', '').includes(normalized));
}
export function findText(state, query) {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return [];
  return groups(state).flatMap((day) => [...day.legacy, ...day.pc, ...day.mobile]).flatMap((record) => record.draft.content.blocks.flatMap((block) => {
    const hits = []; let cursor = 0;
    while (cursor <= block.text.length) {
      const start = block.text.toLocaleLowerCase().indexOf(term, cursor); if (start < 0) break;
      hits.push({ recordId: record.id, blockId: block.id, date: record.date, text: block.text, start }); cursor = start + term.length;
    }
    return hits;
  }));
}
