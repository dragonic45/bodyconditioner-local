import { STORE_NAMES as S } from '../domain/clinic.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { assertAppointmentActor } from '../domain/localAppointments.js';
import { validateBusinessScope } from '../domain/headquartersBusinessScope.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import { validateTossLiveComparison, buildTossLiveComparison } from '../domain/tossLiveComparison.js';
import { requestToPromise as request, transactionDone } from './clinicDb.js';
import { assertStrictTransaction } from './durableTransactions.js';

const fail = code => { throw Object.assign(new Error('실제 토스 내역의 매장·관리자 연결을 확인해주세요. 기존 자료는 유지합니다.'), { code }); };
const cacheId = storeId => `toss-live-comparison:${storeId}`;
const empty = storeId => ({ id: cacheId(storeId), kind: 'toss-live-comparison', storeId, organizationId: null,
  centralStoreId: null, destinationId: null, merchantId: null, configured: false, version: 0, lastSyncedAt: null, from: null, to: null,
  payments: [], cancellationAmount: null, providerNet: null, remoteFingerprint: null });
function authority(context) {
  const captured = JSON.stringify([context.actor?.id, context.actor?.storeId, context.actor?.role, context.actor?.authGrantId]);
  return () => {
    assertAppointmentActor(context.actor, { deviceKind: context.deviceKind });
    if (getStaffWorkRole(context.actor) !== 'director' || !['desktop_client', 'windows_tablet'].includes(context.deviceKind)
      || !context.deviceId || typeof context.assertCurrent !== 'function'
      || captured !== JSON.stringify([context.actor.id, context.actor.storeId, context.actor.role, context.actor.authGrantId])) fail('TOSS_LIVE_AUTH');
    context.assertCurrent();
  };
}
export async function loadTossLiveComparison(db, context) {
  const check = authority(context); check();
  const tx = db.transaction(S.syncMeta, 'readonly'), done = transactionDone(tx);
  const saved = await request(tx.objectStore(S.syncMeta).get(cacheId(context.actor.storeId))) ?? empty(context.actor.storeId);
  await done; check();
  buildTossLiveComparison({ comparison: saved, storeId: context.actor.storeId });
  const central = context.centralBusiness;
  if (saved.organizationId && (!central?.binding || central.role !== 'director' || !central.storeIds?.includes(central.storeId)
    || saved.organizationId !== central.binding.organizationId || saved.centralStoreId !== central.storeId
    || saved.destinationId !== central.binding.destinationId)) fail('TOSS_LIVE_SCOPE');
  return saved;
}

// Only the separate read-only cache is written. The cash ledger and test inbox
// are never part of this transaction and cannot receive this schema.
export async function receiveTossLiveComparison(db, received, context) {
  const check = authority(context); check();
  const central = context.centralBusiness;
  if (!central?.binding || central.role !== 'director' || !central.storeId || !/^[a-f0-9]{64}$/.test(central.binding.destinationId)) fail('TOSS_LIVE_SCOPE');
  validateBusinessScope(received?.scope, context, central.storeId);
  const incoming = validateTossLiveComparison(received);
  if (received.scope.sourceStoreId !== context.actor.storeId || incoming.organizationId !== central.binding.organizationId
    || incoming.storeId !== central.storeId) fail('TOSS_LIVE_SCOPE');
  const tx = db.transaction(S.syncMeta, 'readwrite'), done = transactionDone(tx); done.catch(() => {});
  try {
    assertStrictTransaction(tx);
    const store = tx.objectStore(S.syncMeta), previous = await request(store.get(cacheId(context.actor.storeId))) ?? empty(context.actor.storeId);
    if (previous.organizationId && (previous.organizationId !== incoming.organizationId || previous.centralStoreId !== incoming.storeId
      || previous.destinationId !== central.binding.destinationId
      || incoming.configured && previous.merchantId && previous.merchantId !== incoming.merchantId)) fail('TOSS_LIVE_SCOPE');
    let next;
    if (!incoming.configured) next = { ...previous, organizationId: incoming.organizationId, centralStoreId: incoming.storeId,
      destinationId: central.binding.destinationId, configured: false };
    else {
      const fingerprint = canonicalizeJson({ payments: incoming.payments, from: incoming.from, to: incoming.to, lastSyncedAt: incoming.lastSyncedAt });
      if (previous.remoteFingerprint && (incoming.version < previous.version
        || incoming.version === previous.version && fingerprint !== previous.remoteFingerprint)) fail('TOSS_LIVE_STALE');
      next = { ...empty(context.actor.storeId), organizationId: incoming.organizationId, centralStoreId: incoming.storeId,
        destinationId: central.binding.destinationId,
        merchantId: incoming.merchantId, configured: true, version: incoming.version, lastSyncedAt: incoming.lastSyncedAt,
        from: incoming.from, to: incoming.to, payments: incoming.payments, remoteFingerprint: fingerprint };
    }
    check(); store.put(next); await done; check(); return next;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
