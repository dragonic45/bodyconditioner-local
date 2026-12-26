import { directoryId, directoryName } from './headquartersDirectory.js';

// Discovery describes the authenticated person's memberships. It never grants
// access to the current PC's records or accepts a renderer-selected role.
export function checkedSocialMemberships(value, invalid) {
  const fields = ['accountId', 'displayName', 'role', 'scope', 'storeId', 'storeName'];
  if (!Array.isArray(value) || value.length > 100) return invalid();
  const seen = new Set();
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).sort().join() !== fields.join()
      || !directoryId(item.accountId) || !directoryName(item.displayName)
      || !['hq', 'director', 'therapist'].includes(item.role)
      || !['current-store', 'other-store', 'unregistered-source'].includes(item.scope)
      || (item.role === 'hq' ? item.storeId !== null : !directoryId(item.storeId))
      || !directoryName(item.storeName) || seen.has(item.accountId)) return invalid();
    seen.add(item.accountId);
    return Object.fromEntries(fields.map(field => [field, item[field]]));
  });
}
