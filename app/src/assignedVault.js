import { validChartDay, validateChartBlocks } from './domain/chartDocuments.js';
import { chartLiveDrafts, validateChartLiveRequest } from './domain/chartLive.js';
import { dirty, hasLocalDraft, projectRecord, toSaveDraft } from './charting/notebookModel.js';

const MAX_BYTES = 1536 * 1024;
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const isId = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 160;
const docId = value => isId(value) && /^CHART-DOC-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
const isTime = value => typeof value === 'string' && validChartDay(value.slice(0,10))
  && /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
function same(left, right) {
  if (left === right) return true;
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length
    && left.every((value, index) => same(value, right[index]));
  return isObject(left) && isObject(right) && Object.keys(left).length === Object.keys(right).length
    && Object.keys(left).every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
}
const size = text => new TextEncoder().encode(text).length;
const messages = {
  ASSIGNED_SCOPE: '현재 직원과 이 기기의 담당 권한을 다시 확인해 주세요.',
  ASSIGNED_EXPIRED: '담당 자료의 사용 기간이 끝났습니다. PC에 연결해 다시 확인해 주세요.',
  ASSIGNED_CHANGED: '담당 또는 기준 기록이 변경됐습니다. 초안을 자동으로 덮어쓰지 않았습니다.',
  ASSIGNED_CONFLICT: '보관함이 다른 화면에서 변경됐습니다. 최신 내용을 다시 열어 주세요.',
  ASSIGNED_TOO_LARGE: '보관 용량을 초과했습니다. 기존 자료는 그대로 보관됩니다.',
  ASSIGNED_INVALID: '전용 보관 자료를 확인하지 못했습니다. 기존 자료는 바꾸지 않았습니다.',
  ASSIGNED_PREVIEW: '미리보기를 확인하지 못했습니다. 초안은 기기에 남습니다.',
};
function check(condition, code = 'ASSIGNED_INVALID') {
  if (!condition) throw Object.assign(new Error(messages[code]), { code });
}
const unique = values => new Set(values).size === values.length;
const only = (value, keys) => isObject(value) && Object.keys(value).every(key => keys.includes(key));
const pick = (source, keys) => Object.fromEntries(keys.filter(key => source[key] !== undefined).map(key => [key, source[key]]));

// Keep the editor's actual fields. A preview must never carry a nested saved record,
// history, survey data or an annotation through an opaque paragraph property.
function blocksOf(blocks) {
  check(validateChartBlocks(blocks));
  return blocks.map(block => ({
    id: block.id, text: block.text, bold: block.bold, color: block.color, size: block.size,
    ...(block.kind === 'paragraph' ? { kind: 'paragraph' } : {}),
  }));
}
function drawingsOf(drawings) {
  check(isObject(drawings));
  return Object.fromEntries(Object.entries(drawings).map(([view, marks]) => {
    check(/^[a-zA-Z0-9_-]{1,80}$/.test(view) && Array.isArray(marks));
    return [view, marks.map(mark => {
      check(isObject(mark) && isId(mark.id) && ['brush','line','point','text'].includes(mark.tool)
        && Array.isArray(mark.points) && mark.points.length > 0);
      const fields = pick(mark, ['id','tool','symptom','severity','color','label','size','text']);
      check(Object.values(fields).every(value => typeof value === 'string' || Number.isFinite(value)));
      return { ...fields, points: mark.points.map(point => {
        check(Number.isFinite(point?.x) && Number.isFinite(point?.y));
        return { x: point.x, y: point.y };
      }) };
    })];
  }));
}

function chartOf(row, customer, expected) {
  check(isObject(row) && isId(row.id) && row.customerId === customer.id
    && row.storeId === expected.storeId
    && (row.realmId == null || row.realmId === expected.realmId)
    && (row.visitId == null ? customer.visitId === null : customer.visitIds.includes(row.visitId))
    && !row.deletedAt && !row.revokedAt && !row.archivedAt && !row.trashed && !row.tombstone
    && Number.isSafeInteger(row.revision) && row.revision > 0 && isObject(row.payload), 'ASSIGNED_SCOPE');
  const doc = row.payload.document;
  for (const staff of [row.responsibleStaffId, row.createdByStaffId, doc?.authorId]) {
    check(staff == null || staff === expected.staffId, 'ASSIGNED_SCOPE');
  }
  const chart = { id: row.id, customerId: customer.id, storeId: expected.storeId, visitId: row.visitId ?? null,
    revision: row.revision, payload: { annotationsByView: drawingsOf(row.payload.annotationsByView ?? {}) } };
  for (const key of ['createdAt','updatedAt']) if (isTime(row[key])) chart[key] = row[key];
  if (doc != null) {
    check(docId(row.id) && doc.version === 1 && validChartDay(doc.date) && isTime(doc.at)
      && ['mobile','pc'].includes(doc.origin));
    // The dedicated PC projection deliberately omits identity and history.
    chart.payload.document = { version: 1, date: doc.date, origin: doc.origin, at: doc.at,
      blocks: blocksOf(doc.blocks), originals: [] };
  } else {
    check(row.visitId && row.id === 'CHART-' + row.visitId);
    if (typeof row.payload.memo === 'string') chart.payload.memo = row.payload.memo;
    if (typeof row.assessment === 'string') chart.assessment = row.assessment;
  }
  return chart;
}

function customersOf(rows, expected) {
  check(Array.isArray(rows));
  const ids = new Set(), visits = new Set(), charts = new Set();
  return rows.map(row => {
    check(only(row, ['id','name','visitId','visitIds','charts']) && isId(row.id) && row.id !== 'assigned'
      && !ids.has(row.id) && typeof row.name === 'string' && row.name.trim() && Array.isArray(row.charts)
      && Array.isArray(row.visitIds) && unique(row.visitIds) && row.visitIds.every(id => isId(id) && !visits.has(id))
      && (row.visitId === null || row.visitIds.includes(row.visitId)));
    ids.add(row.id);
    for (const id of row.visitIds) visits.add(id);
    const customer = { id: row.id, name: row.name, visitId: row.visitId, visitIds: [...row.visitIds] };
    customer.charts = row.charts.map(item => {
      const chart = chartOf(item, customer, expected);
      check(!charts.has(chart.id));
      charts.add(chart.id);
      return chart;
    });
    return customer;
  });
}

function baseFor(customer, entry) {
  if (!customer || entry.visitId != null && !customer.visitIds.includes(entry.visitId)) return false;
  const chart = customer.charts.find(row => row.id === entry.id);
  if (entry.baseRevision === 0) return !chart && (entry.visitId != null || customer.visitId === null);
  return !!chart?.payload.document && chart.revision === entry.baseRevision && chart.visitId === entry.visitId;
}
function restore(entry, customer, displayName) {
  const chart = customer.charts.find(row => row.id === entry.id);
  const base = chart ? projectRecord(chart) : null;
  return { id: entry.id, visitId: entry.visitId, date: entry.date, at: entry.at, origin: base?.origin ?? 'mobile',
    author: base?.author ?? displayName, saved: chart ?? null, legacy: false, history: [],
    draft: { content: entry.content, baseline: base?.draft.baseline ?? { blocks: [], drawings: {} },
      baseRevision: entry.baseRevision, undo: [], redo: [], pendingDrawingText: entry.pendingDrawingText } };
}
function validateEntry(entry) {
  check(only(entry, ['id','customerId','visitId','at','date','baseRevision','content','pendingDrawingText','held'])
    && docId(entry.id) && isId(entry.customerId) && (entry.visitId === null || isId(entry.visitId))
    && validChartDay(entry.date) && isTime(entry.at) && Number.isSafeInteger(entry.baseRevision) && entry.baseRevision >= 0
    && typeof entry.pendingDrawingText === 'string' && typeof entry.held === 'boolean' && isObject(entry.content));
  return { ...entry, content: { blocks: blocksOf(entry.content.blocks), drawings: drawingsOf(entry.content.drawings) } };
}
function entriesFor(state, customer) {
  return state.entries.filter(row => !row.held && row.customerId === customer.id && baseFor(customer, row));
}
function findCustomer(state, customerId) {
  const customer = state.customers.find(row => row.id === customerId);
  check(customer, 'ASSIGNED_SCOPE');
  return customer;
}

// No clinic store, IndexedDB, normal synchronization or canonical writes. Native
// binds this one document to the authenticated profile and performs the CAS.
export function createAssignedVault({ actor, vault, exchange, assertCurrent, now = Date.now, localAssigned = false }) {
  const expected = Object.freeze({ realmId: actor?.realmId, storeId: actor?.storeId, staffId: actor?.id, deviceId: actor?.deviceId });
  check(Object.values(expected).every(isId) && ['director','therapist'].includes(actor.role)
    && typeof assertCurrent === 'function' && typeof vault === 'function' && typeof exchange === 'function', 'ASSIGNED_SCOPE');
  const displayName = actor.displayName || actor.id;
  const sessionId = crypto.randomUUID();
  const opened = new Map();
  function advance(previous, current) {
    for (const [id, known] of opened) if (known === previous) opened.set(id, current);
  }
  let sequence = 0, lastRefresh = 0, blocked = false, tail = Promise.resolve();
  function guard() { check(assertCurrent() !== false, 'ASSIGNED_SCOPE'); }
  async function send(request, version) {
    guard();
    try {
      const response = await exchange(structuredClone(request));
      guard();
      binding(response, request);
      return response;
    } catch (error) {
      // Loss of connectivity alone never revokes a valid cached assignment.
      if (request.sequence < lastRefresh) throw error;
      if (['ASSIGNED_CHART_DENIED','ASSIGNED_SCOPE','ASSIGNED_SCOPE_REQUIRED','DEVICE_REVOKED'].includes(error?.code))
        blocked = true;
      if (['ASSIGNED_CHART_DENIED','DEVICE_REVOKED'].includes(error?.code)) {
        await exclusive(async () => {
          const current = await read();
          if (!current.state || request.sequence < lastRefresh || current.version !== version) return;
          // A preview denial is scoped to that customer. A device or list
          // denial invalidates every cached assignment, including after restart.
          const denied = id => error.code === 'DEVICE_REVOKED' || request.scope === 'assigned-charts-v1'
            || request.customerId === id;
          const { customers, entries } = current.state;
          await write(version, { ...current.state, customers: customers.filter(row => !denied(row.id)),
            entries: entries.map(row => denied(row.customerId) ? { ...row, held:true } : row) });
        });
      }
      throw error;
    }
  }
  function exclusive(work) {
    const next = tail.then(work);
    tail = next.catch(() => {});
    return next;
  }
  function live(state) {
    guard();
    check(!blocked, 'ASSIGNED_CHANGED');
    const time = now();
    check(Date.parse(state.issuedAt) <= time && time < Date.parse(state.expiresAt), 'ASSIGNED_EXPIRED');
  }
  function binding(value, request) {
    check(value?.ok === true && value.version === 1 && value.realmId === expected.realmId
      && value.storeId === expected.storeId && value.staffId === expected.staffId
      && value.customerId === request.customerId && value.sessionId === request.sessionId && value.sequence === request.sequence
      && value.syntheticDataOnly === !localAssigned && value.realCustomerDataAllowed === localAssigned, 'ASSIGNED_SCOPE');
  }
  async function read() {
    guard();
    const result = await vault({ action:'read', expected });
    guard();
    check(result?.ok === true && Number.isSafeInteger(result.version) && result.version >= 0);
    const { version, content } = result;
    if (version === 0 && content === null) return { version, state: null };
    check(version > 0 && typeof content === 'string' && size(content) <= MAX_BYTES);
    let state;
    try { state = JSON.parse(content); } catch { check(false); }
    check(only(state, ['schema','expected','issuedAt','expiresAt','customers','entries'])
      && state.schema === 1 && isObject(state.expected)
      && Object.keys(expected).every(key => expected[key] === state.expected[key]), 'ASSIGNED_SCOPE');
    check(isTime(state.issuedAt) && isTime(state.expiresAt) && Date.parse(state.issuedAt) < Date.parse(state.expiresAt)
      && Array.isArray(state.entries));
    const customers = customersOf(state.customers, expected), entries = state.entries.map(validateEntry);
    check(unique(entries.map(row => row.id)));
    return { version, state: { ...state, expected, customers, entries } };
  }
  async function write(version, state) {
    const content = JSON.stringify(state);
    check(size(content) <= MAX_BYTES, 'ASSIGNED_TOO_LARGE');
    guard();
    const result = await vault({ action:'write', expected, version, content });
    guard();
    check(result?.ok === true && result.version === version + 1 && (result.content == null || result.content === content),
      'ASSIGNED_CONFLICT');
    return result.version;
  }
  async function refresh() {
    guard();
    const request = { version:1, customerId:'assigned', sessionId, sequence:++sequence, scope:'assigned-charts-v1' };
    lastRefresh = request.sequence;
    const initialVersion = await exclusive(async () => (await read()).version);
    check(lastRefresh === request.sequence, 'ASSIGNED_CONFLICT');
    const response = await send(request, initialVersion);
    check(lastRefresh === request.sequence, 'ASSIGNED_CONFLICT');
    // A new grant may revoke the old list. Never fall back to stale authority if
    // parsing or durable replacement fails. A transport outage before a reply
    // leaves the unexpired local grant usable.
    blocked = true;
    const { issuedAt, expiresAt } = response;
    check(isTime(issuedAt) && isTime(expiresAt) && Date.parse(issuedAt) <= now() && now() < Date.parse(expiresAt), 'ASSIGNED_EXPIRED');
    const customers = customersOf(response.customers, expected);
    await exclusive(async () => {
      const { state, version } = await read();
      check(lastRefresh === request.sequence && version === initialVersion, 'ASSIGNED_CONFLICT');
      check(!state || Date.parse(state.issuedAt) <= Date.parse(issuedAt), 'ASSIGNED_CHANGED');
      const entries = (state?.entries ?? []).map(entry => {
        const next = customers.find(row => row.id === entry.customerId);
        const previous = state.customers.find(row => row.id === entry.customerId);
        const base = customer => customer?.charts.find(row => row.id === entry.id);
        const keep = !entry.held && baseFor(previous, entry) && baseFor(next, entry)
          && same(base(previous), base(next)) && !customers.some(c => c.id !== entry.customerId && base(c));
        return { ...entry, held: !keep };
      });
      check(now() < Date.parse(expiresAt), 'ASSIGNED_EXPIRED');
      const committed = await write(version, { schema:1, expected, issuedAt, expiresAt, customers, entries });
      advance(version, committed);
      check(lastRefresh === request.sequence, 'ASSIGNED_CONFLICT');
      blocked = false;
    });
  }
  async function list() {
    return exclusive(async () => {
      const { state } = await read();
      if (!state) return [];
      live(state);
      return state.customers.map(customer => ({ id: customer.id, name: customer.name, draftCount: entriesFor(state, customer).length }));
    });
  }
  async function open(customerId) {
    return exclusive(async () => {
      const { state, version } = await read();
      check(state, 'ASSIGNED_SCOPE'); live(state);
      const customer = findCustomer(state, customerId);
      opened.set(customerId, version);
      return { ...customer, assigned:true, drafts: { version:1,
        records: entriesFor(state, customer).map(row => restore(row, customer, displayName)) } };
    });
  }
  async function checkpoint(customerId, record, draft) {
    const row = structuredClone(record), input = structuredClone(draft);
    return exclusive(async () => {
      const { state, version } = await read();
      check(state, 'ASSIGNED_SCOPE'); live(state);
      const customer = findCustomer(state, customerId);
      check(!opened.has(customerId) || opened.get(customerId) === version, 'ASSIGNED_CONFLICT');
      check(docId(input?.recordId) && input.document && !Object.hasOwn(input, 'lifecycleAction'));
      const prior = state.entries.find(entry => entry.id === input.recordId);
      check(!prior || !prior.held && prior.customerId === customerId, 'ASSIGNED_CHANGED');
      check(!prior || opened.get(customerId) === version, 'ASSIGNED_CONFLICT');
      const match = { id: input.recordId, visitId: input.visitId ?? null, baseRevision: input.expectedRevision };
      check(baseFor(customer, match) && !state.customers.some(c => c.id !== customerId && c.charts.some(item => item.id === match.id)),
        'ASSIGNED_CHANGED');
      const base = customer.charts.find(item => item.id === match.id);
      const next = state.entries.filter(entry => entry.id !== match.id);
      if (row === null) {
        // The editor sends null on undo-to-baseline. It is not a delete API.
        if (base) check(same(toSaveDraft(projectRecord(base)), input), 'ASSIGNED_CHANGED');
        else check(validateChartBlocks(input.document.blocks) && input.document.blocks.every(block => !block.text.trim())
          && Object.values(input.annotationsByView ?? {}).every(marks => Array.isArray(marks) && !marks.length));
        if (!prior) return;
      } else {
        check(row && !row.legacy && !row.remoteDeleted && !row.trashed && !row.deletedAt && !row.saved?.deletedAt
          && Object.keys(expected).every(key => row[key] == null || row[key] === expected[key])
          && (row.customerId == null || row.customerId === customerId) && (row.authorId == null || row.authorId === expected.staffId)
          && same(toSaveDraft(row), input) && hasLocalDraft(row));
        if (base) {
          check(row.saved?.id === base.id && row.saved.customerId === customerId && row.saved.revision === base.revision
            && same(chartOf(row.saved, customer, expected), base)
            && row.date === base.payload.document.date && same(row.draft.baseline, projectRecord(base).draft.content), 'ASSIGNED_CHANGED');
        } else check(!row.saved && row.origin === 'mobile', 'ASSIGNED_SCOPE');
        next.push(validateEntry({ ...match, customerId, date: row.date, at: row.at, content: row.draft.content,
          pendingDrawingText: row.draft.pendingDrawingText ?? '', held:false }));
      }
      live(state);
      const committed = await write(version, { ...state, entries:next });
      advance(version, committed);
      opened.set(customerId, committed);
    });
  }
  async function preview(customerId, recordId) {
    const { request, version } = await exclusive(async () => {
      const { state, version } = await read();
      check(state, 'ASSIGNED_SCOPE'); live(state);
      const customer = findCustomer(state, customerId);
      check(!opened.has(customerId) || opened.get(customerId) === version, 'ASSIGNED_CONFLICT');
      const entries = entriesFor(state, customer);
      const selected = recordId === undefined ? entries : entries.filter(row => row.id === recordId);
      if (recordId !== undefined) check(docId(recordId) && selected.length === 1, 'ASSIGNED_CHANGED');
      const records = chartLiveDrafts(selected.map(row => restore(row, customer, displayName)),
        row => dirty(row) && (row.saved ? !same(row.draft.content.blocks, row.draft.baseline.blocks)
          : row.draft.content.blocks.some(block => block.text.trim())));
      const request = validateChartLiveRequest({ version:1, customerId, sessionId, sequence:++sequence, records });
      return { request, version };
    });
    const response = await send({ ...request, scope:'assigned-preview-v1' }, version);
    check(Array.isArray(response.previews) && !response.previews.length, 'ASSIGNED_PREVIEW');
    const current = await read();
    check(current.version === version, 'ASSIGNED_CONFLICT');
    live(current.state);
  }
  return Object.freeze({ refresh, list, open, checkpoint, preview });
}
