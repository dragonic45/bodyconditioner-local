import { DEVICE_SYNC_CONTRACT_VERSION } from './domain/deviceSyncVersion.js';
import { CUSTOMER_WORKSPACE_VERSION } from './domain/customerWorkspaceVersion.js';

export function pairedAndroidScope(status) {
  return JSON.stringify([status.realmId, status.storeId, status.deviceId, status.authorityInstanceId,
    status.actorId ?? status.localActorId, status.attributionAuthGrantId ?? status.localAuthorizationId]);
}

const localFormats = { deviceSync: DEVICE_SYNC_CONTRACT_VERSION, customerWorkspace: CUSTOMER_WORKSPACE_VERSION };

export function androidSyncCompatibility(formats, local = localFormats) {
  const peer = [formats?.deviceSync, formats?.customerWorkspace];
  if (!peer.every(version => Number.isSafeInteger(version) && version > 0)) return 'unknown';
  const installed = [local.deviceSync, local.customerWorkspace];
  const pcOlder = peer.some((version, i) => version < installed[i]);
  const phoneOlder = peer.some((version, i) => version > installed[i]);
  if (pcOlder && phoneOlder) return 'both';
  if (pcOlder) return 'pc';
  if (phoneOlder) return 'phone';
  return 'compatible';
}

export function pairedAndroidCandidate(status) {
  const { metadata, currentVersionCode } = status ?? {};
  const compatibility = androidSyncCompatibility(status?.syncFormats);
  if (compatibility === 'pc' || compatibility === 'both' || status?.available !== true
    || !Number.isSafeInteger(currentVersionCode) || currentVersionCode < 1
    || !Number.isSafeInteger(metadata?.versionCode) || metadata.versionCode <= currentVersionCode) return null;
  return metadata;
}

export function isSamePairedAndroidPackage(first, second) {
  return Boolean(first && second && first.packageId === second.packageId
    && first.versionCode === second.versionCode && first.sha256 === second.sha256);
}
