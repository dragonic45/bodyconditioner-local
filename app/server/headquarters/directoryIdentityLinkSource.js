import { directoryError as fail } from '../../src/domain/headquartersDirectory.js';

const fields = ['realmId', 'authorityInstanceId', 'localStoreId', 'deviceId'];
const sourceValid = source => source && fields.every(field => typeof source[field] === 'string'
  && source[field].length > 0 && source[field].length <= 256 && source[field] === source[field].trim()
  && !/[\u0000-\u001f\u007f]/.test(source[field]));
const sameSource = (a, b) => sourceValid(a) && sourceValid(b) && fields.every(field => a[field] === b[field]);
const key = (organizationId, id) => `directory-identity-link:${JSON.stringify([organizationId, id])}`;

// Additional PC mappings share the existing record kind, but never replace the
// store's original mapping. The caller supplies a registry-verified PC source.
export function directoryIdentityLinkSourceId(storeId, source) {
  if (typeof storeId !== 'string' || !storeId.length || !sourceValid(source)) fail('HQ_SOURCE_AUTHORITY_CHANGED');
  return JSON.stringify([storeId, ...fields.map(field => source[field])]);
}

export function resolveDirectoryIdentityLink(tx, { organizationId, storeId, source = null }) {
  const legacy = () => tx.get(key(organizationId, storeId))?.value ?? null;
  if (source === null) return legacy();
  const sourceId = directoryIdentityLinkSourceId(storeId, source);
  const row = tx.get(key(organizationId, sourceId));
  if (row) {
    if (row.kind !== 'directory-identity-link' || row.storeId !== organizationId
      || row.value?.organizationId !== organizationId || row.value.storeId !== storeId
      || row.value.revision !== row.revision || !sameSource(row.value.source, source)) fail('HQ_SOURCE_AUTHORITY_CHANGED');
    return row.value;
  }
  const value = legacy();
  return value && sameSource(value.source, source) ? value : null;
}

export function resolveDirectoryIdentityLinkForPeer(tx, { organizationId, storeId, peerFingerprint256, resolveAuthority }) {
  if (typeof resolveAuthority !== 'function' || typeof peerFingerprint256 !== 'string') fail('HQ_SOURCE_AUTHORITY_CHANGED');
  const source = resolveAuthority({ tx, organizationId, storeId, peerFingerprint256 });
  if (source?.then) { Promise.resolve(source).catch(() => {}); fail('HQ_SOURCE_AUTHORITY_CHANGED'); }
  if (source?.enabled !== true || source.organizationId !== organizationId || source.storeId !== storeId) fail('HQ_SOURCE_AUTHORITY_CHANGED');
  return resolveDirectoryIdentityLink(tx, { organizationId, storeId, source });
}

export function directoryIdentityLinkStorageId(tx, { organizationId, storeId, source }) {
  const selected = resolveDirectoryIdentityLink(tx, { organizationId, storeId, source });
  if (!selected) fail('HQ_AUTHORITY_LINK_REQUIRED');
  const sourceId = directoryIdentityLinkSourceId(storeId, source);
  return tx.get(key(organizationId, sourceId)) ? sourceId : storeId;
}
