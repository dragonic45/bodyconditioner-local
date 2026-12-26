import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { normalizeAdviceReference } from './adviceMemoryContract.js';
import { validateAdviceSummaryRow } from './approvedSummaryContract.js';

export const LOCAL_ADVICE_DB = 'bodyconditioner-ai-advice-local-v1';
// Limits apply to a single read/export, never to the lifetime of a store's history.
export const LOCAL_ADVICE_LIMITS = Object.freeze({ page: 50, archiveRows: 50, archiveBytes: 16 * 1024 * 1024, jsonBytes: 65536 });
const tasks = ['program_copy', 'sales_basic', 'sales_comparison', 'saju_analysis'], stores = ['records', 'memories', 'summaries'];
const transactionStores = [...stores, 'changes'];
const fail = (code, message = '현재 계정과 AI 로컬 보관 자료를 확인해 주세요.') => { throw Object.assign(new Error(message), { code }); };
const plain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, required, optional = []) => plain(value) && required.every(key => Object.hasOwn(value, key))
  && Reflect.ownKeys(value).every(key => typeof key === 'string' && [...required, ...optional].includes(key)
    && Object.getOwnPropertyDescriptor(value, key)?.enumerable && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
const size = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const same = (a, b) => canonical(a) === canonical(b);
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (plain(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
const id = value => typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} _.:-]{0,199}$/u.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;
const stamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value));
const text = (value, max) => {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)) fail('LOCAL_ADVICE_INPUT');
  return value.normalize('NFC').replace(/\r\n?/gu, '\n');
};
const safeTask = task => { if (!tasks.includes(task)) fail('LOCAL_ADVICE_INPUT'); return task; };
function json(value, depth = 0) {
  if (depth > 12) fail('LOCAL_ADVICE_INPUT');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) fail('LOCAL_ADVICE_INPUT'); return value; }
  if (typeof value === 'string') return text(value, 32000);
  if (Array.isArray(value)) { if (value.length > 500) fail('LOCAL_ADVICE_INPUT'); return value.map(item => json(item, depth + 1)); }
  if (!plain(value) || Reflect.ownKeys(value).length > 100) fail('LOCAL_ADVICE_INPUT');
  const result = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !Object.getOwnPropertyDescriptor(value, key)?.enumerable
      || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')
      || /^(?:__proto__|constructor|prototype)$/iu.test(key)
      || /(?:password|passwd|credential|secret|authorization|accessToken|refreshToken|sessionToken|apiKey|privateKey|pinHash)/iu.test(key)
      || /^(?:token|pin|customers?|customerId|customerName|customerPhone|intakes?|payroll|salary|charts?|medicalRecords?|bankAccount|ssn)$/iu.test(key)) fail('LOCAL_ADVICE_INPUT');
    result[key] = json(value[key], depth + 1);
  }
  if (size(result) > LOCAL_ADVICE_LIMITS.jsonBytes) fail('LOCAL_ADVICE_QUOTA');
  return result;
}
const payload = value => { const result = json(value); if (size(result) > LOCAL_ADVICE_LIMITS.jsonBytes) fail('LOCAL_ADVICE_QUOTA'); return result; };
const fingerprint = actor => canonical([actor?.authenticated, actor?.id, actor?.storeId, actor?.role, actor?.authGrantId ?? null,
  actor?.authorizationSource ?? null, actor?.masterStoreContext ?? null, actor?.masterIdentity ?? null]);
const requestEvent = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
const completed = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = tx.onerror = () => reject(tx.error ?? Object.assign(new Error('AI 기록 저장이 중단됐습니다.'), { code: 'LOCAL_ADVICE_ABORT' })); });

export function createLocalAdviceStore({ actor, edition, assertCurrent, dbName = LOCAL_ADVICE_DB } = {}) {
  if (!['store', 'headquarters'].includes(edition) || typeof assertCurrent !== 'function' || !id(dbName)
    || /^body-conditioner-/iu.test(dbName)) fail('LOCAL_ADVICE_SCOPE');
  const captured = fingerprint(actor), localStoreId = actor?.storeId, actorId = actor?.id;
  const scope = { edition, localStoreId, actorId }, partition = JSON.stringify([edition, localStoreId, actorId]);
  const memoryPartition = JSON.stringify([edition, localStoreId]);
  let database, opening, closed = false;
  const active = new Set();
  function check(current = true) {
    if (closed) fail('LOCAL_ADVICE_CLOSED');
    if (fingerprint(actor) !== captured || actor?.authenticated !== true || !id(actorId) || !id(localStoreId)
      || !['director', 'hq'].includes(getStaffWorkRole(actor))) fail('LOCAL_ADVICE_AUTH');
    if (current) {
      const result = assertCurrent();
      if (result && typeof result.then === 'function') { result.catch?.(() => {}); fail('LOCAL_ADVICE_SCOPE', '현재 계정 확인은 동기 검사여야 합니다.'); }
    }
  }
  check(false);
  const wait = async promise => { promise?.catch?.(() => {}); check(); const value = await promise; check(); return value; };
  function open() {
    check();
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) { reject(Object.assign(new Error('AI 로컬 저장소를 열 수 없습니다.'), { code: 'LOCAL_ADVICE_UNAVAILABLE' })); return; }
      const request = indexedDB.open(dbName, 3);
      request.onupgradeneeded = () => { try {
        check();
        for (const name of stores) {
          const table = request.result.objectStoreNames.contains(name) ? request.transaction.objectStore(name) : request.result.createObjectStore(name, { keyPath: 'id' });
          if (!table.indexNames.contains('owner')) table.createIndex('owner', 'partition');
          if (!table.indexNames.contains('archive')) table.createIndex('archive', ['partition', 'id']);
          if (name === 'records' && !table.indexNames.contains('history')) table.createIndex('history', ['partition', 'row.task', 'row.subjectKey', 'row.createdAt', 'row.requestId']);
          // Missing selected.summary excludes unselected records from this index, including v1 records.
          if (name === 'records' && !table.indexNames.contains('selectedHistory')) table.createIndex('selectedHistory', ['partition', 'row.task', 'row.subjectKey', 'row.createdAt', 'row.requestId', 'row.selected.summary']);
          if (name === 'summaries' && !table.indexNames.contains('request')) table.createIndex('request', ['partition', 'row.requestId']);
        }
        if (!request.result.objectStoreNames.contains('changes')) request.result.createObjectStore('changes', { keyPath: 'id' });
      } catch (error) { request.transaction.abort(); reject(error); } };
      request.onerror = () => { opening = null; reject(request.error); };
      request.onblocked = () => { closed = true; reject(Object.assign(new Error('다른 AI 보관 창을 닫고 다시 열어 주세요.'), { code: 'LOCAL_ADVICE_BLOCKED' })); };
      request.onsuccess = () => { try { check(); database = request.result; database.onversionchange = () => api.close(); resolve(database); } catch (error) { request.result.close(); reject(error); } };
    });
    return opening;
  }
  const key = (owner, value) => JSON.stringify([owner, value]);
  const recordKey = requestId => { if (!id(requestId)) fail('LOCAL_ADVICE_INPUT'); return key(partition, requestId); };
  const own = row => row && row.edition === edition && row.localStoreId === localStoreId && row.actorId === actorId;
  const ownerOf = name => name === 'memories' ? memoryPartition : partition;
  async function transaction(mode, work) {
    check(); const db = await wait(open()); check();
    const tx = db.transaction(transactionStores, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined), done = completed(tx); done.catch(() => {}); active.add(tx);
    try {
      if (mode === 'readwrite' && tx.durability !== 'strict') fail('LOCAL_ADVICE_DURABILITY');
      const req = request => wait(requestEvent(request));
      const value = await wait(work(tx, req)); check(); await wait(done); return structuredClone(value);
    } catch (error) {
      try { tx.abort(); } catch { /* A committed transaction is never replayed. */ }
      await done.catch(() => {});
      if (error?.name === 'QuotaExceededError') fail('LOCAL_ADVICE_QUOTA', 'AI 기록 저장 공간이 부족합니다. 기존 자료는 유지됩니다.');
      throw error;
    } finally { active.delete(tx); }
  }
  async function put(tx, req, name, publicRow, rowId, owner = ownerOf(name)) {
    const wrapper = { id: key(owner, rowId), partition: owner, row: publicRow };
    check(); await req(tx.objectStore(name).put(wrapper));
    const changes = tx.objectStore('changes'), previous = (await req(changes.get(owner)))?.revision ?? 0;
    if (!Number.isSafeInteger(previous + 1)) fail('LOCAL_ADVICE_CONFLICT');
    await req(changes.put({ id: owner, revision: previous + 1 })); check(); return publicRow;
  }
  function cursorRows(index, range, direction, limit, accept = () => true) {
    return new Promise((resolve, reject) => {
      const rows = [], request = index.openCursor(range, direction);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { try {
        check(); const cursor = request.result;
        if (!cursor) { resolve(rows); return; }
        if (accept(cursor.value)) rows.push({ key: cursor.key, value: cursor.value });
        if (rows.length >= limit) resolve(rows); else cursor.continue();
      } catch (error) { reject(error); } };
    });
  }
  function history(tx, filter, selectedOnly = false) {
    if (!exact(filter, ['task', 'subjectKey'], ['before', 'limit'])) fail('LOCAL_ADVICE_INPUT');
    const { task, subjectKey, before = null, limit = LOCAL_ADVICE_LIMITS.page } = filter;
    safeTask(task); if (!id(subjectKey) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('LOCAL_ADVICE_INPUT');
    if (before !== null && (!exact(before, ['createdAt', 'requestId']) || !stamp(before.createdAt) || !id(before.requestId))) fail('LOCAL_ADVICE_INPUT');
    const prefix = [partition, task, subjectKey];
    return cursorRows(tx.objectStore('records').index(selectedOnly ? 'selectedHistory' : 'history'), IDBKeyRange.bound(prefix,
      before ? [...prefix, before.createdAt, before.requestId] : [...prefix, []], false, !!before), 'prev', selectedOnly ? 1 : limit + 1);
  }
  function scopeRow(row) { if (!own(row)) fail('LOCAL_ADVICE_SCOPE'); }
  function requestInput(input) {
    if (!exact(input, ['requestId', 'task', 'subjectKey', 'promptVersion', 'instructions', 'input', 'reference'], ['createdAt'])
      || !id(input.requestId) || !id(input.subjectKey) || !id(input.promptVersion)) fail('LOCAL_ADVICE_INPUT');
    const reference = normalizeAdviceReference(input.reference ?? { notes: '', recentSummary: '' });
    return { requestId: input.requestId, task: safeTask(input.task), subjectKey: input.subjectKey, promptVersion: input.promptVersion,
      instructions: text(input.instructions, 16000), input: payload(input.input), reference };
  }
  const selectedInput = value => {
    if (!exact(value, ['summary'], ['headline', 'body'])) fail('LOCAL_ADVICE_INPUT');
    const summary = normalizeAdviceReference({ notes: '', recentSummary: value.summary }).recentSummary;
    if (!summary) fail('LOCAL_ADVICE_INPUT');
    return { ...(Object.hasOwn(value, 'headline') ? { headline: text(value.headline, 500) } : {}),
      ...(Object.hasOwn(value, 'body') ? { body: text(value.body, 8000) } : {}), summary };
  };
  async function updateRecord(requestId, transform) {
    const rowKey = recordKey(requestId); check();
    return transaction('readwrite', async (tx, req) => {
      const previous = (await req(tx.objectStore('records').get(rowKey)))?.row; check();
      if (!previous) fail('LOCAL_ADVICE_NOT_FOUND'); scopeRow(previous);
      const next = transform(previous); if (next === previous) return previous;
      return put(tx, req, 'records', { ...next, revision: previous.revision + 1, updatedAt: new Date().toISOString() }, requestId);
    });
  }
  const api = {
    async listPage(filter) {
      return transaction('readonly', async tx => {
        const limit = filter.limit ?? LOCAL_ADVICE_LIMITS.page, entries = await history(tx, filter), rows = entries.slice(0, limit).map(item => item.value.row), last = rows.at(-1);
        return { rows, next: entries.length > limit ? { createdAt: last.createdAt, requestId: last.requestId } : null };
      });
    },
    async latestSelected(filter) { return transaction('readonly', async tx => (await history(tx, filter, true))[0]?.value.row ?? null); },
    async list(filter = {}) {
      if (!exact(filter, [], ['task', 'subjectKey'])) fail('LOCAL_ADVICE_INPUT');
      const { task, subjectKey } = filter;
      if (task !== undefined) safeTask(task); if (subjectKey !== undefined && !id(subjectKey)) fail('LOCAL_ADVICE_INPUT');
      return transaction('readonly', async (tx, req) => (await req(tx.objectStore('records').index('owner').getAll(partition)))
        .map(item => item.row).filter(row => (task === undefined || row.task === task) && (subjectKey === undefined || row.subjectKey === subjectKey))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.requestId.localeCompare(a.requestId)));
    },
    async get(requestId) { const rowKey = recordKey(requestId); return transaction('readonly', async (tx, req) => (await req(tx.objectStore('records').get(rowKey)))?.row ?? null); },
    async saveRequest(input) {
      const normalized = requestInput(input), rowKey = recordKey(input.requestId);
      if (input.createdAt !== undefined && !stamp(input.createdAt)) fail('LOCAL_ADVICE_INPUT');
      return transaction('readwrite', async (tx, req) => {
        const previous = (await req(tx.objectStore('records').get(rowKey)))?.row; check();
        if (previous) {
          scopeRow(previous);
          if (!same(requestInput(previousRequest(previous)), normalized) || input.createdAt !== undefined && input.createdAt !== previous.createdAt) fail('LOCAL_ADVICE_CONFLICT');
          return previous;
        }
        const now = new Date().toISOString();
        return put(tx, req, 'records', { schema: 'BC-LOCAL-ADVICE-RECORD-1', ...scope, ...normalized,
          createdAt: input.createdAt ?? now, updatedAt: now, revision: 1, status: 'pending', output: null, code: null, selected: null }, normalized.requestId);
      });
    },
    async complete(requestId, value) {
      if (!exact(value, ['status', 'output'], ['code']) || !['completed', 'failed', 'unknown'].includes(value.status)
        || value.code !== undefined && !id(value.code) || value.status !== 'completed' && value.output !== null) fail('LOCAL_ADVICE_INPUT');
      const update = { status: value.status, output: payload(value.output), code: value.code ?? null };
      return updateRecord(requestId, previous => {
        if (same({ status: previous.status, output: previous.output, code: previous.code }, update)) return previous;
        if (['completed', 'failed'].includes(previous.status)) fail('LOCAL_ADVICE_CONFLICT');
        return { ...previous, ...update };
      });
    },
    async select(requestId, value) {
      const selected = selectedInput(value);
      return updateRecord(requestId, previous => {
        if (previous.status !== 'completed') fail('LOCAL_ADVICE_INPUT');
        return same(previous.selected, selected) ? previous : { ...previous, selected };
      });
    },
    async loadMemory(task) { safeTask(task); return transaction('readonly', async (tx, req) => (await req(tx.objectStore('memories').get(key(memoryPartition, task))))?.row ?? { notes: '', revision: 0 }); },
    async saveMemory(task, value) {
      if (!exact(value, ['notes', 'expectedRevision'])) fail('LOCAL_ADVICE_INPUT');
      let { notes, expectedRevision } = value;
      safeTask(task); if (!revision(expectedRevision)) fail('LOCAL_ADVICE_INPUT');
      notes = normalizeAdviceReference({ notes, recentSummary: '' }).notes;
      return transaction('readwrite', async (tx, req) => {
        const previous = (await req(tx.objectStore('memories').get(key(memoryPartition, task))))?.row; check();
        if (previous?.revision === expectedRevision + 1 && previous.notes === notes) return previous;
        if ((previous?.revision ?? 0) !== expectedRevision) fail('LOCAL_ADVICE_CONFLICT');
        return put(tx, req, 'memories', { schema: 'BC-LOCAL-ADVICE-MEMORY-1', edition, localStoreId, task, notes,
          revision: expectedRevision + 1, updatedBy: actorId, updatedAt: new Date().toISOString() }, task);
      });
    },
    async saveSummary(input) {
      if (!exact(input, ['id', 'task', 'requestId', 'summary', 'outcome', 'expectedRevision']) || !id(input.id) || !id(input.requestId) || !revision(input.expectedRevision)) fail('LOCAL_ADVICE_INPUT');
      const ref = normalizeAdviceReference({ notes: input.outcome, recentSummary: input.summary }); if (!ref.recentSummary) fail('LOCAL_ADVICE_INPUT');
      const content = { id: input.id, task: safeTask(input.task), requestId: input.requestId, summary: ref.recentSummary, outcome: ref.notes };
      return transaction('readwrite', async (tx, req) => {
        const record = (await req(tx.objectStore('records').get(recordKey(input.requestId))))?.row; check();
        if (record?.status !== 'completed' || record.task !== input.task) fail('LOCAL_ADVICE_INPUT'); scopeRow(record);
        const previous = (await req(tx.objectStore('summaries').get(key(partition, input.id))))?.row; check();
        if (previous && (!own(previous) || previous.requestId !== input.requestId || previous.task !== input.task)) fail('LOCAL_ADVICE_CONFLICT');
        if (previous?.revision === input.expectedRevision + 1 && Object.keys(content).every(field => same(previous[field], content[field]))) return previous;
        if ((previous?.revision ?? 0) !== input.expectedRevision) fail('LOCAL_ADVICE_CONFLICT');
        return put(tx, req, 'summaries', { schema: 'BC-LOCAL-ADVICE-SUMMARY-1', ...scope, ...content, approved: true,
          revision: input.expectedRevision + 1, confirmedAt: new Date().toISOString(), published: null }, input.id);
      });
    },
    async markSummaryPublished(summaryId, value) {
      if (!exact(value, ['revision', 'receipt'])) fail('LOCAL_ADVICE_INPUT');
      let { revision: expected, receipt } = value;
      if (!id(summaryId) || !revision(expected) || !plain(receipt)) fail('LOCAL_ADVICE_INPUT'); receipt = payload(receipt);
      return transaction('readwrite', async (tx, req) => {
        const row = (await req(tx.objectStore('summaries').get(key(partition, summaryId))))?.row; check();
        if (!row || !own(row) || row.revision !== expected) fail('LOCAL_ADVICE_CONFLICT');
        if (row.published) { if (same(row.published.receipt, receipt)) return row; fail('LOCAL_ADVICE_CONFLICT'); }
        return put(tx, req, 'summaries', { ...row, published: { revision: expected, receipt, publishedAt: new Date().toISOString() } }, summaryId);
      });
    },
    async saveReceivedSummary(value) {
      check(); if (edition !== 'headquarters' || getStaffWorkRole(actor) !== 'hq') fail('LOCAL_ADVICE_AUTH');
      const row = validateAdviceSummaryRow(value), rowId = JSON.stringify(['received', row.organizationId, row.storeId, row.id]);
      return transaction('readwrite', async (tx, req) => {
        const previous = (await req(tx.objectStore('summaries').get(key(partition, rowId))))?.row; check();
        if (previous && (previous.revision > row.revision || previous.revision === row.revision && !same(previous, row))) fail('LOCAL_ADVICE_CONFLICT');
        if (previous && same(previous, row)) return previous;
        return put(tx, req, 'summaries', row, rowId);
      });
    },
    async listSummaries(requestId) { return transaction('readonly', async (tx, req) => (await req(requestId
      ? tx.objectStore('summaries').index('request').getAll([partition, requestId])
      : tx.objectStore('summaries').index('owner').getAll(partition))).map(row => row.row)); },
    async exportArchivePage(position = null) {
      if (position !== null && (!exact(position, ['table', 'after', 'revisions', 'setId']) || !Number.isInteger(position.table) || position.table < 0 || position.table >= stores.length || typeof position.after !== 'string'
        || !Array.isArray(position.revisions) || position.revisions.length !== 2 || !position.revisions.every(revision) || !id(position.setId))) fail('LOCAL_ADVICE_INPUT');
      return transaction('readonly', async (tx, req) => {
        const revisions = [];
        for (const owner of [partition, memoryPartition]) revisions.push((await req(tx.objectStore('changes').get(owner)))?.revision ?? 0);
        if (position && !same(position.revisions, revisions)) fail('LOCAL_ADVICE_ARCHIVE_CHANGED', '내보내는 동안 AI 기록이나 매장 메모가 변경됐습니다. 지금까지 받은 묶음은 전체 보관본이 아닙니다. ‘내보내기 처음부터’를 눌러 새 묶음을 모두 저장해 주세요. 원문은 유지됩니다.');
        const setId = position?.setId ?? crypto.randomUUID();
        const archive = { schema: 'BC-AI-ADVICE-LOCAL-ARCHIVE-1', ...scope, records: [], memories: [], summaries: [], receivedSummaries: [] };
        let remaining = LOCAL_ADVICE_LIMITS.archiveRows, next = null;
        for (let i = position?.table ?? 0; i < stores.length; i++) {
          const name = stores[i], owner = ownerOf(name), after = position?.table === i ? position.after : null;
          const found = await cursorRows(tx.objectStore(name).index('archive'), IDBKeyRange.bound([owner, after ?? ''], [owner, []], !!after), 'next', remaining + 1);
          const entries = found.slice(0, remaining);
          for (const { value: item } of entries) {
            archive[name === 'summaries' && item.row.schema === 'BC-ADVICE-SUMMARY-1' ? 'receivedSummaries' : name].push(item.row);
            // Each file is independently restorable, including the source of an approved summary.
            if (name === 'summaries' && item.row.schema === 'BC-LOCAL-ADVICE-SUMMARY-1' && !archive.records.some(row => row.requestId === item.row.requestId)) {
              const record = (await req(tx.objectStore('records').get(recordKey(item.row.requestId))))?.row;
              if (!record) fail('LOCAL_ADVICE_CONFLICT'); archive.records.push(record);
            }
          }
          remaining -= entries.length;
          if (found.length > entries.length) { next = { table: i, after: entries.at(-1)?.value.id ?? after ?? '', revisions, setId }; break; }
          if (!remaining && i < stores.length - 1) { next = { table: i + 1, after: '', revisions, setId }; break; }
        }
        if (size(archive) > LOCAL_ADVICE_LIMITS.archiveBytes) fail('LOCAL_ADVICE_QUOTA', '보관 파일 한 묶음의 크기가 큽니다. 기존 기록은 유지됩니다.');
        return { archive, next, setId };
      });
    },
    async exportArchive() {
      return transaction('readonly', async (tx, req) => {
        const result = { schema: 'BC-AI-ADVICE-LOCAL-ARCHIVE-1', ...scope, records: [], memories: [], summaries: [], receivedSummaries: [] };
        for (const name of stores) {
          const rows = await req(tx.objectStore(name).index('owner').getAll(ownerOf(name))); check();
          for (const item of rows) result[name === 'summaries' && item.row.schema === 'BC-ADVICE-SUMMARY-1' ? 'receivedSummaries' : name].push(item.row);
        }
        if (size(result) > LOCAL_ADVICE_LIMITS.archiveBytes) fail('LOCAL_ADVICE_QUOTA', '기록이 많습니다. 나눠 내보내기를 사용해 주세요.');
        return result;
      });
    },
    async importArchive(archive) {
      check(); const rows = validateArchive(archive);
      return transaction('readwrite', async (tx, req) => {
        let imported = 0;
        for (const [name, rowId, row] of rows) {
          const previous = (await req(tx.objectStore(name).get(key(ownerOf(name), rowId))))?.row; check();
          if (previous) { if (!same(previous, row)) fail('LOCAL_ADVICE_CONFLICT'); continue; }
          await wait(put(tx, req, name, row, rowId)); imported++;
        }
        return { imported, unchanged: rows.length - imported };
      });
    },
    close() { closed = true; for (const tx of active) { try { tx.abort(); } catch {} } database?.close(); },
  };
  function previousRequest(row) { return Object.fromEntries(['requestId', 'task', 'subjectKey', 'promptVersion', 'instructions', 'input', 'reference'].map(field => [field, row[field]])); }
  function validateArchive(archive) {
    if (!exact(archive, ['schema', 'edition', 'localStoreId', 'actorId', 'records', 'memories', 'summaries', 'receivedSummaries'])
      || archive.schema !== 'BC-AI-ADVICE-LOCAL-ARCHIVE-1' || !own(archive) || size(archive) > LOCAL_ADVICE_LIMITS.archiveBytes) fail('LOCAL_ADVICE_SCOPE');
    for (const name of ['records', 'memories', 'summaries', 'receivedSummaries']) if (!Array.isArray(archive[name]) || archive[name].length > (name === 'memories' ? tasks.length : 20000)) fail('LOCAL_ADVICE_INPUT');
    const result = [], seen = new Set();
    const add = (name, rowId, row) => { const index = key(name, rowId); if (seen.has(index)) fail('LOCAL_ADVICE_INPUT'); seen.add(index); result.push([name, rowId, structuredClone(row)]); };
    for (const row of archive.records) {
      if (!exact(row, ['schema', ...Object.keys(scope), 'requestId', 'task', 'subjectKey', 'promptVersion', 'instructions', 'input', 'reference', 'createdAt', 'updatedAt', 'revision', 'status', 'output', 'code', 'selected'])
        || row.schema !== 'BC-LOCAL-ADVICE-RECORD-1' || !own(row) || !stamp(row.createdAt) || !stamp(row.updatedAt) || !revision(row.revision) || row.revision < 1
        || !['pending', 'completed', 'failed', 'unknown'].includes(row.status) || row.code !== null && !id(row.code)
        || row.status !== 'completed' && (row.output !== null || row.selected !== null)) fail('LOCAL_ADVICE_INPUT');
      if (!same(previousRequest(row), requestInput(previousRequest(row)))) fail('LOCAL_ADVICE_INPUT'); payload(row.output);
      if (row.selected !== null && !same(row.selected, selectedInput(row.selected))) fail('LOCAL_ADVICE_INPUT'); add('records', row.requestId, row);
    }
    for (const row of archive.memories) {
      if (!exact(row, ['schema', 'edition', 'localStoreId', 'task', 'notes', 'revision', 'updatedBy', 'updatedAt']) || row.schema !== 'BC-LOCAL-ADVICE-MEMORY-1'
        || row.edition !== edition || row.localStoreId !== localStoreId || !id(row.updatedBy) || !stamp(row.updatedAt) || !revision(row.revision) || row.revision < 1) fail('LOCAL_ADVICE_INPUT');
      safeTask(row.task); if (normalizeAdviceReference({ notes: row.notes, recentSummary: '' }).notes !== row.notes) fail('LOCAL_ADVICE_INPUT'); add('memories', row.task, row);
    }
    for (const row of archive.summaries) {
      if (!exact(row, ['schema', ...Object.keys(scope), 'id', 'task', 'requestId', 'summary', 'outcome', 'approved', 'revision', 'confirmedAt', 'published'])
        || row.schema !== 'BC-LOCAL-ADVICE-SUMMARY-1' || !own(row) || !id(row.id) || !revision(row.revision) || row.revision < 1
        || row.approved !== true || !stamp(row.confirmedAt)) fail('LOCAL_ADVICE_INPUT');
      const ref = normalizeAdviceReference({ notes: row.outcome, recentSummary: row.summary });
      if (!ref.recentSummary || ref.recentSummary !== row.summary || ref.notes !== row.outcome
        || !archive.records.some(record => record.requestId === row.requestId && record.task === row.task && record.status === 'completed')) fail('LOCAL_ADVICE_INPUT');
      if (row.published !== null && (!exact(row.published, ['revision', 'receipt', 'publishedAt']) || row.published.revision !== row.revision || !stamp(row.published.publishedAt) || !plain(row.published.receipt))) fail('LOCAL_ADVICE_INPUT');
      if (row.published) payload(row.published.receipt); add('summaries', row.id, row);
    }
    for (const row of archive.receivedSummaries) {
      if (edition !== 'headquarters' || getStaffWorkRole(actor) !== 'hq') fail('LOCAL_ADVICE_AUTH');
      const checked = validateAdviceSummaryRow(row); add('summaries', JSON.stringify(['received', checked.organizationId, checked.storeId, checked.id]), checked);
    }
    return result;
  }
  return api;
}
