// This is the public projection of a native, PC-bound master session. The
// native grant and central session remain the authority; this helper never
// creates a grant or promotes an ordinary HQ account from a role claim.
export const MASTER_PIN_AUTHORIZATION_SOURCE = "paired-native-master-pin";
export const MASTER_STORE_ACTOR_SCHEMA = "BC-HQ-MASTER-STORE-ACTOR-1";
const id = value => typeof value === "string" && /^[a-zA-Z0-9_:.-]{1,200}$/.test(value);
const version = value => Number.isSafeInteger(value) && value > 0;
const time = value => typeof value === "string" && Number.isFinite(Date.parse(value));

export function isMasterStoreActor(actor) {
  const access = actor?.masterStoreContext;
  return actor?.authenticated === true && actor.role === "hq"
    && actor.authorizationSource === MASTER_PIN_AUTHORIZATION_SOURCE && id(actor.authGrantId)
    && access?.schema === MASTER_STORE_ACTOR_SCHEMA && access.type === "headquarters-master"
    && id(actor.id) && actor.id === access.accountId && id(actor.storeId) && actor.storeId === access.localStoreId
    && [access.organizationId, access.centralStoreId, access.pcId, access.realmId, access.deviceId, access.centralSessionId].every(id)
    && version(access.authorizationVersion) && version(access.designationRevision) && version(access.pinVersion)
    && time(access.expiresAt)
    && (!actor.realmId || actor.realmId === access.realmId)
    && (!actor.deviceId || actor.deviceId === access.deviceId);
}

export function isMasterHeadquartersActor(actor) {
  const identity = actor?.masterIdentity;
  return actor?.authenticated === true && actor.role === "hq" && !actor.masterStoreContext
    && actor.authorizationSource === MASTER_PIN_AUTHORIZATION_SOURCE && id(actor.authGrantId)
    && identity?.accountId === actor.id && id(identity.accountId) && version(identity.designationRevision);
}

export function getStaffWorkRole(actor) {
  if (isMasterStoreActor(actor)) return "director";
  // A malformed store projection must never fall through to HQ privileges.
  if (actor?.masterStoreContext) return "";
  if (actor?.authorizationSource === MASTER_PIN_AUTHORIZATION_SOURCE && !isMasterHeadquartersActor(actor)) return "";
  return actor?.role ?? "";
}

export const isStoreManagerActor = actor => getStaffWorkRole(actor) === "director";
export const isHeadquartersActor = actor => getStaffWorkRole(actor) === "hq";

// A verified native directory response keeps the central account unchanged.
// These values describe the work scope, never an account role mutation.
export function directoryWorkRole(connection) {
  const access = connection?.access, account = connection?.account;
  if (access?.kind === "master_store") return connection.authenticated === true && account?.role === "hq"
    && access.accountId === account.id && access.originalRole === "hq" && access.effectiveRole === "director"
    && id(access.actingStoreId) && id(access.pcId) && version(access.designationRevision) && version(access.pinVersion) ? "director" : "";
  if (access && access.kind !== "headquarters") return "";
  return account?.role ?? "";
}

export const directoryWorkStoreId = connection => connection?.access?.kind === "master_store"
  ? (directoryWorkRole(connection) === "director" ? connection.access.actingStoreId : null) : connection?.account?.storeId;

export function masterActorMetadata(actor) {
  if (isMasterStoreActor(actor)) return { authGrantId: actor.authGrantId, masterStoreContext: structuredClone(actor.masterStoreContext) };
  if (isMasterHeadquartersActor(actor)) return { authGrantId: actor.authGrantId, masterIdentity: structuredClone(actor.masterIdentity) };
  return {};
}
