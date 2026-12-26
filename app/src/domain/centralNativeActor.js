import {
  PAIRED_LOCAL_AUTHORIZATION_SOURCE_ALIASES,
  PAIRED_ONLINE_AUTHORIZATION_SOURCE,
  isOfflineAuthorAuthorizationId,
} from './offlineAuthorization.js';

// Only a completed native login is an actor. Provider profiles and account
// selection rows are never sufficient, including on an already paired phone.
export function centralNativeActor(result) {
  const local = result?.authMode === 'local';
  const source = result?.authorizationSource ?? PAIRED_ONLINE_AUTHORIZATION_SOURCE;
  const localReady = result?.localAuthenticated === true;
  if (result?.ok !== true || !result.actorId || !result.realmId || !result.deviceId || !result.storeId
    || !['therapist', 'director', 'hq'].includes(result.role) || !result.attributionAuthGrantId
    || !Number.isFinite(Date.parse(result.expiresAt))
    || (local ? !localReady || !PAIRED_LOCAL_AUTHORIZATION_SOURCE_ALIASES.includes(source)
      : source !== PAIRED_ONLINE_AUTHORIZATION_SOURCE)
    || (localReady && (!isOfflineAuthorAuthorizationId(result.attributionAuthGrantId)
      || result.localActorId !== result.actorId || result.localActorRole !== result.role
      || result.localAuthorizationId !== result.attributionAuthGrantId))) {
    throw Object.assign(new Error('인증한 계정의 사용 권한을 확인하지 못했습니다.'), { code: 'AUTH_RESULT_INVALID' });
  }
  return { id: result.actorId, displayName: result.displayName, role: result.role, storeId: result.storeId,
    authenticated: true, localAuthenticated: localReady, authorizationSource: source,
    authGrantId: result.attributionAuthGrantId, grantExpiresAt: result.expiresAt,
    realmId: result.realmId, deviceId: result.deviceId,
    localActorId: localReady ? result.localActorId : null,
    localActorRole: localReady ? result.localActorRole : null,
    localAuthorizationId: localReady ? result.localAuthorizationId : null,
    localCredentialAvailable: result.localCredentialAvailable === true,
    centralSessionExpiresAt: result.centralSessionExpiresAt ?? null,
    benefitSessionGeneration: result.benefitSessionGeneration,
    benefitCurrentAuthorityVerified: result.benefitCurrentAuthorityVerified === true,
    authMode: local ? 'local' : 'online',
    ...(result.localWork === true ? { localWork: true } : {}),
    ...(Number.isSafeInteger(result.loginResponseAt) ? { loginResponseAt: result.loginResponseAt } : {}) };
}
