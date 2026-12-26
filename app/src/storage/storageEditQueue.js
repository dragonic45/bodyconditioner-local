import { createUuidV4 } from '../domain/clinic.js';
import { activeStorageApi, storageErrorMessage } from '../activeStorage.js';
import { verifyEditCommit } from './storageEditReceipt.js';

// No separate customer DB or shadow snapshot is created on the PC. The only
// native payloads are explicit new save/draft intents. Canonical stores and
// their normal author/revision/conflict checks remain the authority.
export function createStorageEditQueue({ getDb, getContext, apply, api = activeStorageApi, lock = (_name, work) => work(), onStatus = () => {} }) {
  const retries = new Map(); let enabled = null, replaying = null;
  async function active() {
    if (enabled === null) { const status = await api.status(); enabled = status.available === true && status.mode === 'das'; }
    return enabled;
  }
  function context(expected) {
    const value = getContext(expected);
    if (!value?.actor?.authenticated || !value.actor.id || !value.actor.storeId || !getDb()) throw Object.assign(new Error('현재 직원과 저장 위치를 확인해주세요.'), { code: 'STORAGE_EDIT_AUTH_REQUIRED' });
    value.assertCurrent?.(); return value;
  }
  async function ensureBusinessWorkEntitlement(edit, current, { replay = false, forceRefresh = false } = {}) {
    if (current.requireBusinessWorkEntitlement !== true || !replay && (edit.payload.businessWorkEntitlementProof || edit.payload.businessWorkEntitlementLocalOperation === true)) return current;
    if (typeof current.prepareBusinessWorkEntitlement !== 'function') return current;
    const candidate = replay ? { ...edit, payload: { ...edit.payload } } : edit;
    if (replay) { delete candidate.payload.businessWorkEntitlementProof; delete candidate.payload.businessWorkEntitlementLocalOperation; }
    const authorization = await current.prepareBusinessWorkEntitlement(candidate, { forceRefresh });
    current.assertCurrent?.();
    if (!authorization) return { ...current, requireBusinessWorkEntitlement: false };
    if (authorization.businessWorkEntitlementLocalOperation === true) {
      if (!replay) edit.payload = { ...edit.payload, businessWorkEntitlementLocalOperation: true };
      return { ...current, requireBusinessWorkEntitlement: false, businessWorkEntitlementLocalOperation: true };
    }
    const proof = authorization.businessWorkEntitlementProof ?? authorization;
    if (!replay) edit.payload = { ...edit.payload, businessWorkEntitlementProof: proof };
    return { ...current, businessWorkEntitlementProof: proof };
  }
  async function perform(edit, receipt, current) {
    current.assertCurrent?.(); const db = getDb();
    let result;
    try { result = await apply(db, edit, receipt, current); }
    catch (error) {
      if (error?.code !== 'HQ_STORE_BUSINESS_VERIFICATION_REQUIRED' || typeof current.prepareBusinessWorkEntitlement !== 'function') throw error;
      const refreshed = await ensureBusinessWorkEntitlement(edit, current, { replay: true, forceRefresh: true });
      current.assertCurrent?.(); result = await apply(db, edit, receipt, refreshed);
    }
    current.assertCurrent?.();
    const commit = await verifyEditCommit(db, receipt);
    try {
      await api.edit({ action: 'acknowledge', receipt, commit });
      onStatus({ state: 'applied', id: edit.id });
      return { result, acknowledged: true };
    } catch (error) {
      // Canonical strict commit succeeded. Do not ask the UI to save again;
      // the immutable receipt makes the later cleanup retry idempotent.
      onStatus({ state: 'cleanup_pending', code: error?.code, id: edit.id });
      return { result, acknowledged: false };
    }
  }
  return {
    async inspect(actor) {
      if (!await active()) return { items: [], retained: [] };
      const current = context(actor), database = getDb().name;
      const pending = await api.edit({ action: 'list', database }); current.assertCurrent?.();
      const stored = await api.edit({ action: 'retained', database }); current.assertCurrent?.();
      return { items: pending.items ?? [], retained: stored.items ?? [] };
    },
    async retain(item, actor) {
      const current = context(actor);
      if (item.customerDataRequestCleanup) throw Object.assign(new Error('고객정보 정리 대상의 처리 현황을 확인해주세요.'), { code: 'STORAGE_EDIT_CUSTOMER_CLEANUP' });
      if (item.edit.actorId !== current.actor.id || item.edit.storeId !== current.actor.storeId || item.edit.database !== getDb().name) throw new Error('STORAGE_EDIT_AUTH_REQUIRED');
      return lock('das-new-edits', async () => {
        current.assertCurrent?.();
        const result = await api.edit({ action: 'retain', receipt: item.receipt, confirmed: true }); current.assertCurrent?.();
        for (const [key, edit] of retries) if (edit.id === item.edit.id) retries.delete(key);
        onStatus({ state: 'retained', id: item.edit.id }); return result;
      });
    },
    async submit(kind, payload, actor, ordinary) {
      if (!await active()) return ordinary();
      // Normal typing writes straight to the protected DAS. Only a failed
      // draft write needs a PC rescue copy; formal saves journal first.
      if (['chart-draft', 'edit-draft'].includes(kind)) { try { return await ordinary(); } catch {} }
      const current = context(actor), db = getDb();
      const key = JSON.stringify([db.name, current.actor.id, current.actor.storeId, current.windowId, kind, payload]);
      const edit = retries.get(key) ?? { id: createUuidV4(), kind, payload: structuredClone(payload), database: db.name,
        actorId: current.actor.id, storeId: current.actor.storeId, windowId: current.windowId ?? 'main', createdAt: new Date().toISOString() };
      return lock('das-new-edits', async () => {
        current.assertCurrent?.();
        const effective = await ensureBusinessWorkEntitlement(edit, current);
        const receipt = await api.edit({ action: 'stage', edit });
        retries.set(key, edit);
        try {
          const { result } = await perform(edit, receipt, effective); retries.delete(key); return result;
        } catch (cause) {
          // A rejected cash entry has no committed business write. Preserve its
          // encrypted intent as history, but never auto-replay a rejected refund
          // later when another correction might make its balance sufficient.
          if (kind === 'cash-ledger' && cause?.cashRejected === true || kind === 'customer-settlement' && cause?.settlementRejected === true) {
            current.assertCurrent?.();
            try {
              await api.edit({ action: 'retain', receipt, confirmed: true });
              retries.delete(key); onStatus({ state: 'retained', id: edit.id });
            } catch { throw Object.assign(new Error(storageErrorMessage('STORAGE_EDIT_PENDING')), { code: 'STORAGE_EDIT_PENDING', cause, encryptedSaved: true }); }
            throw cause;
          }
          onStatus({ state: 'pending', id: edit.id, code: cause?.code });
          throw Object.assign(new Error(storageErrorMessage('STORAGE_EDIT_PENDING')), { code: 'STORAGE_EDIT_PENDING', cause, encryptedSaved: true });
        }
      });
    },
    replay(actor) {
      if (replaying) return replaying;
      replaying = (async () => {
        if (!await active()) return { applied: 0, pending: 0 };
        const current = context(actor), db = getDb();
        return lock('das-new-edits', async () => {
          const { items = [] } = await api.edit({ action: 'list', database: db.name });
          let applied = 0, pending = 0;
          for (const item of items) {
            current.assertCurrent?.();
            if (item.edit.actorId !== current.actor.id || item.edit.storeId !== current.actor.storeId || item.edit.database !== db.name) throw new Error('STORAGE_EDIT_AUTH_REQUIRED');
            if (item.customerDataRequestCleanup) { pending++; onStatus({ state: 'cleanup_pending', id: item.edit.id, code: 'STORAGE_EDIT_CUSTOMER_CLEANUP' }); continue; }
            try { const effective = await ensureBusinessWorkEntitlement(item.edit, current, { replay: true });
              const result = await perform(item.edit, item.receipt, effective); if (result.acknowledged) applied++; else pending++; }
            catch (error) {
              if (item.edit.kind === 'cash-ledger' && error?.cashRejected === true || item.edit.kind === 'customer-settlement' && error?.settlementRejected === true) {
                current.assertCurrent?.();
                try { await api.edit({ action: 'retain', receipt: item.receipt, confirmed: true }); onStatus({ state: 'retained', id: item.edit.id }); continue; }
                catch { /* Preserve the original pending intent if retention failed. */ }
              }
              pending++; onStatus({ state: 'pending', id: item.edit.id, code: error?.code });
            }
          }
          if (!pending && items.length) onStatus({ state: 'applied', count: applied });
          return { applied, pending };
        });
      })().finally(() => { replaying = null; });
      return replaying;
    },
  };
}
