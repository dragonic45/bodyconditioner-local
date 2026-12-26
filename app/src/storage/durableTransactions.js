import { assertShopWriteAllowed } from '../shopPrivacy.js';
// Request the browser's strict durable commit for business writes. A completed
// default/relaxed transaction must never acknowledge encrypted DAS staging.
const installed = new WeakSet();
export function useStrictTransactions(db) {
  if (installed.has(db)) return db;
  const transaction = db.transaction.bind(db);
  Object.defineProperty(db, 'transaction', { configurable: true, value(stores, mode, options) {
    if (mode === 'readwrite') assertShopWriteAllowed(stores);
    return transaction(stores, mode, mode === 'readwrite' ? { ...options, durability: 'strict' } : options);
  } });
  installed.add(db); return db;
}

export function assertStrictTransaction(transaction) {
  if (transaction.durability !== 'strict') {
    try { transaction.abort(); } catch {}
    throw Object.assign(new Error('안전한 저장 확정을 지원하는 최신 프로그램에서 다시 진행해주세요. 임시 원본은 보존됩니다.'), { code: 'STORAGE_DURABILITY_REQUIRED' });
  }
}
