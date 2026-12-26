import { isMasterStoreActor, isMasterHeadquartersActor } from "./masterStoreAccess.js";

export const PAIRED_ONLINE_AUTHORIZATION_SOURCE = "paired-native-pin";
export const PAIRED_MASTER_AUTHORIZATION_SOURCE = "paired-native-master-pin";
export const PAIRED_LOCAL_AUTHORIZATION_SOURCE = "paired-native-local-pin";

// Kept as an input compatibility alias while native clients roll forward. New
// sessions use paired-native-local-pin.
export const PAIRED_LOCAL_AUTHORIZATION_SOURCE_ALIASES = Object.freeze([
  PAIRED_LOCAL_AUTHORIZATION_SOURCE,
  "paired-local-pin",
]);

export function isOfflineAuthorAuthorizationId(value) {
  return /^offline_author_[A-Za-z0-9._:-]+$/.test(String(value ?? "").trim());
}

export function isPairedLocalAuthorizationSource(value) {
  return PAIRED_LOCAL_AUTHORIZATION_SOURCE_ALIASES.includes(String(value ?? "").trim());
}

export function isPairedLocalActor(actor) {
  return Boolean(
    actor?.authenticated === true
    && String(actor.id ?? "").trim()
    && isPairedLocalAuthorizationSource(actor.authorizationSource)
    && isOfflineAuthorAuthorizationId(actor.authGrantId),
  );
}

export function pairedActorMatchesStatus(actor, status) {
  if (!actor?.id || status?.paired !== true) return false;
  if (actor.authorizationSource === PAIRED_MASTER_AUTHORIZATION_SOURCE) {
    if (!(isMasterStoreActor(actor) || isMasterHeadquartersActor(actor))) return false;
    if (status.authenticated !== true || status.authorizationSource !== PAIRED_MASTER_AUTHORIZATION_SOURCE
      || actor.role !== "hq" || status.actorRole !== "hq" || actor.id !== status.actorId
      || actor.storeId !== status.storeId || actor.authGrantId !== status.attributionAuthGrantId) return false;
    const context = actor.masterStoreContext, current = status.masterStoreContext;
    if (context || current) return Boolean(context && current && context.accountId === actor.id
      && context.localStoreId === actor.storeId && context.realmId === status.realmId && context.deviceId === status.deviceId
      && Object.keys(context).length === Object.keys(current).length
      && Object.keys(context).every(key => context[key] === current[key]));
    const identity = actor.masterIdentity, liveIdentity = status.masterIdentity;
    return Boolean(identity && liveIdentity && identity.accountId === actor.id
      && Object.keys(identity).length === Object.keys(liveIdentity).length
      && Object.keys(identity).every(key => identity[key] === liveIdentity[key]));
  }
  const localMatch = status.localAuthenticated === true
    && String(status.localActorId ?? "") === String(actor.id)
    && String(status.localActorRole ?? "") === String(actor.role)
    && String(status.localAuthorizationId ?? "") === String(actor.authGrantId);
  if (isPairedLocalAuthorizationSource(actor.authorizationSource)) return localMatch;
  const onlineMatch = actor.authorizationSource === PAIRED_ONLINE_AUTHORIZATION_SOURCE
    && status.authenticated === true
    && String(status.actorId ?? "") === String(actor.id)
    && String(status.actorRole ?? "") === String(actor.role)
    && String(status.attributionAuthGrantId ?? "") === String(actor.authGrantId);
  // An online PIN actor and its local continuation share the immutable offline
  // author ID. This prevents a request-grant expiry from orphaning open work.
  return onlineMatch || (actor.authorizationSource === PAIRED_ONLINE_AUTHORIZATION_SOURCE && localMatch);
}

export function assertNotPairedLocalCentralActor(actor, message = "이 설정은 PC 중앙 관리에서만 변경할 수 있습니다.") {
  if (isPairedLocalAuthorizationSource(actor?.authorizationSource)) {
    const error = new Error(message);
    error.code = "ONLINE_AUTH_REQUIRED";
    throw error;
  }
  return actor;
}
