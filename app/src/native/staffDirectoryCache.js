import { STORE_NAMES } from "../domain/clinic.js";
import { getOne, requestToPromise, transactionDone } from "../storage/clinicDb.js";

const cacheId = (realmId) => `paired-staff-directory:${realmId}`;

export function staffDirectoryProvenance(directory, { now = new Date() } = {}) {
  const cached = directory?.cached === true;
  const verified = directory?.lastHubVerifiedAt;
  const lastHubVerifiedAt = verified && Number.isFinite(Date.parse(verified))
    ? verified : cached ? null : now.toISOString();
  return { cached, lastHubVerifiedAt };
}

export function shouldRefreshConnectedStaffDirectory(status) {
  return canReadPairedStaffDirectory(status) && status.networkConnected === true
    && !status.statusError && !status.connectionError && !status.identityRecoveryInProgress;
}

// Login selection is device-authorized; it must not depend on a staff grant.
export function canReadPairedStaffDirectory(status) {
  return status?.nativeAvailable === true && status.paired === true
    && Boolean(status.realmId && status.deviceId)
    && !status.unpairConfirmationPending && !status.networkCleanupPending && !status.identityRecoveryInProgress;
}

// Cached names only enable selection. Native online/local PIN verification still grants access.
export async function readCachedStaffDirectory(db, realmId, deviceId) {
  if (!db || !realmId || !deviceId) return [];
  const cached = await getOne(db, STORE_NAMES.syncMeta, cacheId(realmId));
  return cached?.deviceId === deviceId && Array.isArray(cached.staffMembers) ? cached.staffMembers : [];
}

export async function saveCachedStaffDirectory(db, directory, { now = new Date() } = {}) {
  const provenance = staffDirectoryProvenance(directory, { now });
  const transaction = db.transaction(STORE_NAMES.syncMeta, "readwrite");
  const done = transactionDone(transaction);
  await Promise.all([done, requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).put({
    id: cacheId(directory.realmId),
    realmId: directory.realmId,
    deviceId: directory.deviceId,
    staffMembers: directory.staffMembers,
    ...provenance,
    // A local read is not a new PC verification. Old cache-only timestamps
    // deliberately do not become authoritative freshness evidence.
    fetchedAt: provenance.lastHubVerifiedAt,
    cachedAt: now.toISOString(),
  }))]);
  return directory.staffMembers;
}
