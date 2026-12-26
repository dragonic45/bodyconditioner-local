// Read only metadata on the currently opened handle. Never open another DB or
// read a customer record. A readonly transaction rejects a closed connection.
export function observeOpenedClinicDatabaseVersion(db) {
  if (!db || !Number.isSafeInteger(db.version) || db.version < 1 || !db.objectStoreNames?.length) return null;
  try {
    const transaction = db.transaction([db.objectStoreNames[0]], 'readonly');
    transaction.abort();
    return db.version;
  } catch { return null; }
}
