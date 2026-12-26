import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { validateDesign } from './model.js';

export const PROGRAM_DESIGN_DRAFT_LIMITS = Object.freeze({ count: 20, scopeBytes: 32 * 1024 * 1024 });
const DEFAULT_DB = 'bodyconditioner-program-design-drafts-v1';
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const identifier = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(value);
const request = value => new Promise((resolve, reject) => { value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error); });
const completion = tx => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('초안 저장이 중단됐습니다.')); });
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const fingerprint = actor => JSON.stringify([actor?.authenticated, actor?.id, actor?.storeId, actor?.role, actor?.authGrantId ?? null,
  actor?.authorizationSource ?? null, actor?.masterStoreContext ?? null, actor?.masterIdentity ?? null]);

// Separate local design DB. No clinic identity, catalog or business ledger is modified.
export function createDesignDraftStore({ actor, edition, scopeKey, assertCurrent, dbName = DEFAULT_DB } = {}) {
  const captured = fingerprint(actor), storeId = actor?.storeId, accountId = actor?.id;
  if (!identifier(edition) || typeof scopeKey !== 'string' || scopeKey.length > 1000 || /[\u0000-\u001f\u007f]/u.test(scopeKey) || !identifier(dbName) || /^body-conditioner-/i.test(dbName)
    || typeof assertCurrent !== 'function') fail('DESIGN_DRAFT_SCOPE', '제작 초안을 열 현재 계정·매장·앱을 확인해주세요.');
  const partition = JSON.stringify([edition, storeId, accountId]);
  let database = null, opening = null, closed = false;
  const check = (assertScope = true) => {
    if (closed) fail('DESIGN_DRAFT_CLOSED', '초안 보관함이 닫혔습니다. 제작 화면을 다시 열어주세요.');
    if (fingerprint(actor) !== captured || actor?.authenticated !== true || !identifier(actor.id) || !identifier(actor.storeId)
      || !['director', 'hq'].includes(getStaffWorkRole(actor))) fail('DESIGN_DRAFT_AUTH', '현재 매장관리자·본사 계정으로 초안을 열어주세요.');
    const result = assertScope ? assertCurrent() : undefined;
    if (result && typeof result.then === 'function') {
      result.catch?.(() => {});
      fail('DESIGN_DRAFT_SCOPE', '초안의 현재 계정 확인은 동기 검사로 연결해주세요.');
    }
  };
  check(false);
  const open = () => {
    check();
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) { reject(Object.assign(new Error('이 환경에서는 초안 보관함을 열 수 없습니다. 편집 내용은 유지됩니다.'), { code: 'DESIGN_DRAFT_UNAVAILABLE' })); return; }
      const pending = indexedDB.open(dbName, 1);
      pending.onupgradeneeded = () => {
        if (!pending.result.objectStoreNames.contains('drafts')) pending.result.createObjectStore('drafts', { keyPath: 'id' });
      };
      pending.onerror = () => { opening = null; reject(pending.error); };
      pending.onblocked = () => { closed = true; reject(Object.assign(new Error('다른 창의 초안 보관함을 확인한 뒤 다시 열어주세요.'), { code: 'DESIGN_DRAFT_BLOCKED' })); };
      pending.onsuccess = () => {
        try {
          check(); database = pending.result;
          database.onversionchange = () => { closed = true; database.close(); };
          resolve(database);
        } catch (error) { pending.result.close(); reject(error); }
      };
    });
    return opening;
  };
  const scopedDocument = input => {
    const document = validateDesign(input);
    if (document.items.some(item => item.source && item.source.storeId !== storeId)) fail('DESIGN_DRAFT_STORE', '다른 매장의 프로그램·가격이 연결된 초안은 적용할 수 없습니다. 공통 서식으로 가져온 뒤 현재 매장 항목을 적용해주세요.');
    return document;
  };
  const key = id => {
    if (!identifier(id)) fail('DESIGN_DRAFT_INPUT', '초안 번호를 확인해주세요.');
    return JSON.stringify([partition, id]);
  };
  async function transact(mode, work) {
    check(); const db = await open(); check();
    const tx = db.transaction('drafts', mode, mode === 'readwrite' ? { durability: 'strict' } : undefined), done = completion(tx);
    done.catch(() => {});
    try { const value = await work(tx.objectStore('drafts')); check(); await done; check(); return value; }
    catch (error) {
      try { tx.abort(); } catch { /* Already settled: keep the committed draft. */ }
      await done.catch(() => {});
      if (error?.name === 'QuotaExceededError') fail('DESIGN_DRAFT_QUOTA', '초안 저장 공간이 부족합니다. 기존 초안은 지우지 않았으며 현재 편집 내용도 유지됩니다.');
      throw error;
    }
  }
  return {
    async list() {
      return transact('readonly', async store => {
        const rows = await request(store.getAll()); check();
        return rows.filter(row => row.partition === partition).map(row => ({ id: row.documentId, name: row.name, revision: row.revision, updatedAt: row.updatedAt }))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
      });
    },
    async load(id) {
      const recordKey = key(id);
      return transact('readonly', async store => {
        const row = await request(store.get(recordKey)); check();
        if (!row) return null;
        if (row.partition !== partition || row.documentId !== id) fail('DESIGN_DRAFT_SCOPE', '현재 계정의 초안이 아닙니다.');
        return { document: scopedDocument(row.document), revision: row.revision };
      });
    },
    async save(input, expectedRevision = 0) {
      check();
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail('DESIGN_DRAFT_INPUT', '저장할 초안 버전을 확인해주세요.');
      const document = scopedDocument(input), recordKey = key(document.id);
      return transact('readwrite', async store => {
        const previous = await request(store.get(recordKey)); check();
        if ((previous?.revision ?? 0) !== expectedRevision) fail('DESIGN_DRAFT_CONFLICT', '다른 창에서 초안이 바뀌었습니다. 현재 편집 내용은 유지하고 최신 초안을 다시 열어 비교해주세요.');
        const rows = await request(store.getAll()); check();
        const others = rows.filter(row => row.partition === partition && row.id !== recordKey);
        const size = bytes(document);
        if (others.length >= PROGRAM_DESIGN_DRAFT_LIMITS.count || others.reduce((total, row) => total + bytes(row.document), 0) + size > PROGRAM_DESIGN_DRAFT_LIMITS.scopeBytes)
          fail('DESIGN_DRAFT_QUOTA', '이 계정의 초안 보관 한도를 넘었습니다. 기존 초안은 지우지 않았으며 현재 편집 내용도 유지됩니다.');
        const revision = (previous?.revision ?? 0) + 1, updatedAt = new Date().toISOString();
        check();
        await request(store.put({ id: recordKey, partition, documentId: document.id, name: document.name, document, revision, updatedAt })); check();
        return { id: document.id, document, revision, updatedAt };
      });
    },
    close() { closed = true; database?.close(); },
  };
}
