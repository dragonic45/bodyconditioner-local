import { useEffect, useRef, useState } from 'react';
import { createLocalAdviceStore } from './localAdviceStore.js';
import { normalizeAdviceReference } from './adviceMemoryContract.js';

const scopeOf = (actor, edition, task, subjectKey) => JSON.stringify([edition, actor?.id, actor?.storeId, actor?.role, actor?.authGrantId,
  actor?.authenticated, actor?.authorizationSource, actor?.masterStoreContext, actor?.masterIdentity, task, subjectKey]);
export function useAdviceNotebook({ actor, edition = 'store', task, subjectKey = '', active = true, open = true, dbName }) {
  const scope = scopeOf(actor, edition, task, subjectKey), current = useRef(), mounted = useRef(false), storage = useRef(null);
  current.current = { scope, active };
  const [records, setRecords] = useState([]), [memory, setMemory] = useState({ notes: '', revision: 0 });
  const [notes, setNotes] = useState(''), [recentSummary, setRecentSummary] = useState('');
  const [ready, setReady] = useState(false), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  const [paging, setPaging] = useState({ before: null, next: null, previous: [] });
  const assertCurrent = () => {
    if (!mounted.current || current.current.scope !== scope || !current.current.active)
      throw new Error('현재 계정의 잠금을 해제한 뒤 AI 기록을 다시 열어 주세요.');
  };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    setReady(false); setRecords([]); setError(''); setNotes(''); setRecentSummary(''); setPaging({ before: null, next: null, previous: [] });
    if (!actor) return;
    let store;
    try { store = createLocalAdviceStore({ actor, edition, assertCurrent, ...(dbName ? { dbName } : {}) }); storage.current = store; }
    catch (failure) { setError(failure.message); }
    return () => { store?.close(); if (storage.current === store) storage.current = null; };
  }, [scope, dbName]);
  useEffect(() => {
    let cancelled = false;
    if (!actor || !open || !active || !storage.current) return;
    setReady(false); setError('');
    Promise.all([storage.current.loadMemory(task), storage.current.listPage({ task, subjectKey }), storage.current.latestSelected({ task, subjectKey })]).then(([memo, page, selected]) => {
      if (cancelled || current.current.scope !== scope || !current.current.active) return;
      setMemory(memo); setNotes(memo.notes); setRecords(page.rows); setPaging({ before: null, next: page.next, previous: [] });
      setRecentSummary(selected?.selected.summary ?? ''); setReady(true);
    }).catch(failure => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [scope, task, subjectKey, active, open, revision]);
  const refreshRecords = async () => {
    const page = await storage.current.listPage({ task, subjectKey }); assertCurrent(); setRecords(page.rows); setPaging({ before: null, next: page.next, previous: [] }); return page.rows;
  };
  const loadPage = async (before, previous) => {
    assertCurrent(); const page = await storage.current.listPage({ task, subjectKey, before }); assertCurrent();
    setRecords(page.rows); setPaging({ before, next: page.next, previous });
  };
  let reference, referenceError = '';
  try { reference = normalizeAdviceReference({ schema: 'BC-ADVICE-REFERENCE-1', notes, recentSummary }); }
  catch (failure) { referenceError = failure.message; }
  return {
    scope, enabled: !!actor, ready: !actor || ready, error, referenceError, records, memory, notes, recentSummary, reference, paging,
    async nextPage() { if (paging.next) await loadPage(paging.next, [...paging.previous, paging.before]); },
    async previousPage() { if (paging.previous.length) await loadPage(paging.previous.at(-1), paging.previous.slice(0, -1)); },
    unconfirmedNotes: !!actor && notes.trim() !== memory.notes.trim(),
    setNotes, setRecentSummary, setError,
    reload: () => setRevision(value => value + 1),
    async saveMemory() {
      assertCurrent(); const value = await storage.current.saveMemory(task, { notes, expectedRevision: memory.revision }); assertCurrent(); setMemory(value); setNotes(value.notes); return value;
    },
    async begin(value) { if (!actor) return; assertCurrent(); await storage.current.saveRequest({ ...value, task, subjectKey }); assertCurrent(); },
    async finish(requestId, value) { if (!actor) return; assertCurrent(); await storage.current.complete(requestId, value); assertCurrent(); await refreshRecords(); },
    async select(requestId, value) { if (!actor) return; assertCurrent(); const row = await storage.current.select(requestId, value); assertCurrent(); await refreshRecords(); if (task !== 'program_copy') setRecentSummary(row.selected.summary); },
    async get(requestId) { if (!actor) return null; assertCurrent(); return storage.current.get(requestId); },
    async saveSummary(value) { assertCurrent(); return storage.current.saveSummary({ ...value, task }); },
    async pendingSummary(requestId) { assertCurrent(); const rows = await storage.current.listSummaries(requestId); assertCurrent(); return rows.find(row => row.requestId === requestId && row.task === task && !row.published) ?? null; },
    async markPublished(id, value) { assertCurrent(); return storage.current.markSummaryPublished(id, value); },
    async exportArchive() { assertCurrent(); return storage.current.exportArchive(); },
    async exportArchivePage(position) { assertCurrent(); return storage.current.exportArchivePage(position); },
    async importArchive(value) { assertCurrent(); await storage.current.importArchive(value); assertCurrent(); setRevision(n => n + 1); },
  };
}
