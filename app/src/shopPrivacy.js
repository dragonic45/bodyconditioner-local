import { pairedHubClient } from './native/pairedHubClient.js';

const empty = Object.freeze({ available: false, protected: false, mode: 'not_applicable', revision: 0, calendar: { blocks: [] } });
// The native cover stays above the WebView until the current safe UI is painted.
export function createShopPrivacyStore(client = pairedHubClient) {
  let value = empty, pending, checking, generation = 0;
  const listeners = new Set();
  const publish = next => { value = Object.freeze(next); listeners.forEach(fn => fn()); };
  const accept = next => {
    if (next.available !== true) { publish(empty); return; }
    if (next.revision < value.revision) return;
    publish({ ...next, protected: next.protected !== false && next.paired !== false,
      mode: next.paired === false ? 'setup' : next.mode, calendar: next.calendar ?? { blocks: [] } });
  };
  const refresh = () => {
    if (pending) return pending;
    const started = generation;
    // Only the local Android status read has a deadline. A late native reply
    // cannot complete the next read or release the cover.
    const android = /Android/i.test(globalThis.navigator?.userAgent ?? '');
    let timer;
    const read = client.privacy({ action: 'status' });
    const result = android ? Promise.race([read, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('SHOP_PRIVACY_STATUS_TIMEOUT')), 4000);
    })]) : read;
    pending = result.then(next => {
      if (android && value.available && next.available !== true) throw new Error('SHOP_PRIVACY_UNAVAILABLE');
      if (started === generation) accept(next);
      return value;
    }).catch(() => {
      if (started === generation) publish({ ...value, available: true, protected: true, mode: 'unavailable', emergencyReady: false });
      return value;
    }).finally(() => { clearTimeout(timer); pending = null; });
    return pending;
  };
  return {
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot: () => value,
    refresh,
    nativeChanged: next => {
      generation++;
      // Events may only restrict. Removing the shield always rechecks native state.
      if (next?.protected) publish({ ...value, available: true, protected: true, mode: 'protected', revision: Math.max(value.revision, next.revision ?? 0) });
      void (pending ?? Promise.resolve()).then(refresh);
    },
    async checkConnection() {
      if (checking) return checking;
      checking = client.staffDirectory().then(refresh).finally(() => { checking = null; });
      return checking;
    },
    async startEmergency(pin) {
      const before = await refresh();
      if (!before.emergencyReady || !before.approverId) throw new Error('미리 지정된 관리자 기기에서만 비상 업무를 시작할 수 있습니다.');
      await client.authenticateLocal({ staffId: before.approverId, pin });
      accept(await client.privacy({ action: 'startEmergency', confirmed: true, pin }));
      return value;
    },
    async endEmergency() { accept(await client.privacy({ action: 'endEmergency' })); },
    async rendered(revision) {
      if (!value.available || value.mode === 'unavailable' || revision !== value.revision) return;
      const started = generation, painted = value;
      const current = await client.privacy({ action: 'uiReady', revision });
      if (started !== generation || painted !== value || current.available !== true) return;
      if (current.revision > value.revision || current.mode !== value.mode && value.mode !== 'setup') accept(current);
    },
  };
}
export const shopPrivacy = createShopPrivacyStore();
export async function initializeShopPrivacy() {
  if (!globalThis.__TAURI_INTERNALS__ && !globalThis.__TAURI__) return;
  await shopPrivacy.refresh();
}

// Preserving the already typed draft is allowed; posting new customer work is not.
const customerStores = new Set(['customers','visits','intakes','careRecords','chartSessions','careEpisodes','sharedNotes',
  'careEpisodeEvents','returnCheckIns','sharedNoteEvents','customerWorkspaces','benefitAccounts','benefitLedgerEntries',
  'benefitTransactions','benefitBaselineReviews','benefitSyncHeads','benefitSyncEvents','salesProposals','salesLedgerEntries',
  'localAppointments','localAppointmentEvents','appointmentTransactions','bundlePurchases','bundleEvents','businessOperations']);
export function assertShopWriteAllowed(stores) {
  const current = shopPrivacy.getSnapshot();
  if (current.available && current.protected && (typeof stores === 'string' ? [stores] : [...stores]).some(store => customerStores.has(store))) {
    throw Object.assign(new Error('고객정보 보호 중입니다. 매장 연결을 확인한 뒤 저장해주세요. 작성 내용은 그대로 유지됩니다.'), { code: 'SHOP_CUSTOMER_DATA_PROTECTED' });
  }
}

export function projectBusyTimes(records, storeId, dates) {
  const days = new Set(dates);
  const time = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  return records.filter(record => record.storeId === storeId && days.has(record.date) && record.status !== 'cancelled'
    && Number.isInteger(record.start) && Number.isInteger(record.end) && record.start >= 0 && record.end > record.start && record.end <= 1440)
    .map(record => ({ date: record.date, start: time(record.start), end: time(record.end) }));
}
