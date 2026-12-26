import { STORE_NAMES as S } from '../domain/clinic.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { assertAppointmentActor } from '../domain/localAppointments.js';
import { validateBusinessScope } from '../domain/headquartersBusinessScope.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import { validateTossLiveHistory } from '../domain/tossLiveHistory.js';
import { requestToPromise as request, transactionDone } from './clinicDb.js';
import { assertStrictTransaction } from './durableTransactions.js';

const fail = (code, text) => { throw Object.assign(new Error(text), { code }); };
const id = storeId => `toss-live-history:${storeId}`;
const pageId = (storeId, offset, limit) => `${id(storeId)}:page:${offset}:${limit}`;
const metadata = value => Object.fromEntries(Object.entries(value).filter(([key]) => !['scope', 'payments', 'offset', 'limit', 'nextOffset'].includes(key)));
function authority(context) {
  const captured = JSON.stringify([context.actor?.id, context.actor?.storeId, context.actor?.role, context.actor?.authGrantId]);
  return () => {
    assertAppointmentActor(context.actor, { deviceKind: context.deviceKind });
    if (getStaffWorkRole(context.actor) !== 'director' || !['desktop_client', 'windows_tablet'].includes(context.deviceKind)
      || !context.deviceId || typeof context.assertCurrent !== 'function'
      || captured !== JSON.stringify([context.actor.id, context.actor.storeId, context.actor.role, context.actor.authGrantId]))
      fail('TOSS_HISTORY_AUTH', '현재 매장관리자의 PC 로그인을 확인해주세요.');
    context.assertCurrent();
  };
}
function scope(saved, context) {
  const central = context.centralBusiness;
  if (!central?.binding || central.role !== 'director' || !central.storeIds?.includes(central.storeId)
    || !/^[a-f0-9]{64}$/.test(central.binding.destinationId ?? '')
    || saved && (saved.storeId !== context.actor.storeId || saved.organizationId !== central.binding.organizationId
      || saved.centralStoreId !== central.storeId || saved.destinationId !== central.binding.destinationId))
    fail('TOSS_HISTORY_SCOPE', '현재 연결된 매장의 보관본을 다시 확인해주세요.');
  return central;
}

export async function loadTossLiveHistory(db, context, { offset = 0, limit = 100 } = {}) {
  const check = authority(context); check();
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    fail('TOSS_HISTORY_PAGE', '목록의 페이지를 확인해주세요.');
  const tx = db.transaction(S.syncMeta, 'readonly'), done = transactionDone(tx), store = tx.objectStore(S.syncMeta);
  const [saved, page] = await Promise.all([request(store.get(id(context.actor.storeId))), request(store.get(pageId(context.actor.storeId, offset, limit)))]);
  await done; check(); scope(saved, context);
  if (!saved) return null;
  if (!page || page.version !== saved.version || page.organizationId !== saved.organizationId || page.centralStoreId !== saved.centralStoreId
    || page.destinationId !== saved.destinationId || page.storeId !== saved.storeId)
    fail('TOSS_HISTORY_PAGE_UNAVAILABLE', '이 페이지의 최신 보관본이 없습니다. 연결 후 누적 목록을 열어주세요.');
  const history = validateTossLiveHistory(page.history);
  if (canonicalizeJson(metadata(history)) !== saved.fingerprint || history.version !== saved.version)
    fail('TOSS_HISTORY_DATA', '보관한 누적 목록을 확인하지 못했습니다.');
  return { ...history, connectionAvailable: saved.connectionAvailable };
}

// Store only a verified page of the separate provider history. No cash/customer changes.
export async function receiveTossLiveHistory(db, response, context) {
  const check = authority(context); check();
  const central = scope(null, context), incoming = validateTossLiveHistory(response);
  validateBusinessScope(response?.scope, context, central.storeId);
  if (response.scope.sourceStoreId !== context.actor.storeId || incoming.organizationId !== central.binding.organizationId
    || incoming.storeId !== central.storeId) fail('TOSS_HISTORY_SCOPE', '다른 매장의 누적 목록은 저장하지 않습니다.');
  const tx = db.transaction(S.syncMeta, 'readwrite'), done = transactionDone(tx); done.catch(() => {});
  try {
    assertStrictTransaction(tx);
    const store = tx.objectStore(S.syncMeta), previous = await request(store.get(id(context.actor.storeId)));
    scope(previous, context);
    if (!incoming.configured && previous) {
      check(); store.put({ ...previous, connectionAvailable: false }); await done; check();
      return await loadTossLiveHistory(db, context);
    }
    const fingerprint = canonicalizeJson(metadata(incoming));
    if (previous && (incoming.version < previous.version || incoming.version === previous.version && previous.merchantId && fingerprint !== previous.fingerprint
      || previous.merchantId && previous.merchantId !== incoming.merchantId))
      fail('TOSS_HISTORY_STALE', '조회 중 누적 목록이 바뀌었습니다. 첫 페이지를 다시 열어주세요.');
    const key = pageId(context.actor.storeId, incoming.offset, incoming.limit), oldPage = await request(store.get(key));
    if (previous?.merchantId && oldPage?.version === incoming.version && canonicalizeJson(oldPage.history) !== canonicalizeJson(incoming))
      fail('TOSS_HISTORY_STALE', '같은 버전의 조회 내용이 다릅니다. 이전 보관본을 유지합니다.');
    const binding = { storeId: context.actor.storeId, organizationId: incoming.organizationId, centralStoreId: incoming.storeId,
      destinationId: central.binding.destinationId, merchantId: incoming.merchantId, version: incoming.version };
    check();
    store.put({ ...binding, id: id(context.actor.storeId), kind: 'toss-live-history', fingerprint, connectionAvailable: incoming.configured });
    store.put({ ...binding, id: key, kind: 'toss-live-history-page', history: incoming });
    await done; check(); return { ...incoming, connectionAvailable: incoming.configured };
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
