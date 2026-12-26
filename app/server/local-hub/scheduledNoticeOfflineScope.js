import { getStaffWorkRole, isMasterStoreActor } from "../../src/domain/masterStoreAccess.js";

const fail = (code = "HQ_BUSINESS_SCOPE_CHANGED") => { throw Object.assign(new Error(code), { code }); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const version = value => Number.isSafeInteger(value) && value > 0;

// Local cache scope only. The native PIN grant and last applied authority are
// the source; no central login, credentials or HTTP result is required.
export function readScheduledNoticeOfflineScope({ request, securityStore, identity, localStoreId, getConnection, assertCurrent }) {
  if (!request || Object.keys(request).sort().join() !== "action,storeId" || request.action !== "documents.offlineScope"
    || request.storeId !== localStoreId || !validId(localStoreId)) fail("HQ_REQUEST_INVALID");
  const initial = assertCurrent();
  const actor = grant => ({ ...grant, id: grant?.staffId, authenticated: true });
  if (!initial || initial.storeId !== localStoreId || getStaffWorkRole(actor(initial)) !== "director") fail("HQ_FORBIDDEN");
  const local = { deviceId: identity.deviceId, localStoreId };
  const followed = securityStore.directoryAuthorityFollowState(local), connection = getConnection();
  const sessionKey = grant => [grant?.authGrantId, grant?.staffId, grant?.storeId, grant?.role, grant?.masterStoreContext ?? null];
  const connectionKey = value => value ? [value.organizationId, value.destinationId, value.storeIds,
    value.client?.destinationId] : null;
  const initialSession = structuredClone(sessionKey(initial)), initialConnection = structuredClone(connectionKey(connection));
  const current = () => {
    if (!same(sessionKey(assertCurrent()), initialSession)
      || !same(securityStore.directoryAuthorityFollowState(local), followed)
      || !same(connectionKey(getConnection()), initialConnection)) fail();
  };
  if (!followed || !connection) { current(); return { available: false }; }
  if (connection.organizationId !== followed.organizationId || connection.destinationId !== followed.destinationId
    || connection.client?.destinationId !== followed.destinationId || !connection.storeIds?.includes(followed.centralStoreId)) fail();
  let accountId, authorizationVersion;
  if (isMasterStoreActor(actor(initial))) {
    const authority = securityStore.employeeDocumentAuthority({ ...local, authGrantId: initial.authGrantId,
      organizationId: followed.organizationId, centralStoreId: followed.centralStoreId, destinationId: followed.destinationId });
    accountId = authority.author.accountId; authorizationVersion = authority.author.authorizationVersion;
    if (authority.author.staffId !== initial.staffId || accountId !== initial.masterStoreContext.accountId
      || authorizationVersion !== initial.masterStoreContext.authorizationVersion) fail();
  } else {
    const mapped = securityStore.administratorDirectorBinding({ ...local, staffId: initial.staffId });
    if (mapped.organizationId !== followed.organizationId || mapped.storeId !== followed.centralStoreId
      || mapped.destinationId !== followed.destinationId) fail();
    accountId = mapped.accountId; authorizationVersion = mapped.authorizationVersion;
  }
  if (!validId(accountId) || !version(authorizationVersion) || !validId(identity.deviceId)) fail();
  current();
  return { available: true, binding: { organizationId: followed.organizationId, accountId, authorizationVersion,
    destinationId: followed.destinationId }, role: "director", storeId: followed.centralStoreId,
    sourceStoreId: localStoreId, localStaffId: initial.staffId, nativeDeviceId: identity.deviceId };
}
