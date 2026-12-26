import { PC_INVITATION_MS, validatePcInvitation, validatePcRegistration } from "./headquartersPc.js";

export const PC_ENROLLMENT_SCHEMA = "BC-HQ-PC-ENROLLMENT-1";
export const PC_ENROLLMENT_RECORD_SCHEMA = "BC-HQ-PC-ENROLLMENT-RECORD-1";
export const PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA = "BC-HQ-PC-ENROLLMENT-INVITATION-BUNDLE-1";
export const PC_ENROLLMENT_KEY_LABEL = "ENROLLMENT-KEY";
export const PC_ENROLLMENT_SOURCE_LABEL = "ENROLLMENT-SOURCE";
export const PC_ENROLLMENT_STATUS_LABEL = "ENROLLMENT-STATUS";
export const PC_ENROLLMENT_REGISTRATION_LABEL = "ENROLLMENT-REGISTRATION";

// The caller supplies a freshly checked central account, never renderer claims.
// This permits one HQ-reviewed enrollment without widening ordinary login scopes.
export function pcEnrollmentHqReviewerMatches(invitation, account) {
  try { validatePcInvitation(invitation); } catch { return false; }
  return account?.role === "hq" && account.storeId === null
    && account.employmentState === "active" && account.identityState === "ready"
    && account.id === invitation.reviewerId && account.organizationId === invitation.organizationId
    && account.authorizationVersion === invitation.reviewerAuthorizationVersion
    && (account.scope?.allStores === true || invitation.storeId !== null
      && Array.isArray(account.scope?.storeIds) && account.scope.storeIds.includes(invitation.storeId));
}

const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const id = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
const localId = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const pem = (value, kind) => typeof value === "string" && value.length <= 8192
  && new RegExp(`^-----BEGIN ${kind}-----\\r?\\n[\\s\\S]+\\r?\\n-----END ${kind}-----\\s*$`).test(value);
const sig = value => typeof value === "string" && /^[A-Za-z0-9_-]{86}$/.test(value);

const fingerprint = value => typeof value === "string" && /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(value);
const destination = value => exact(value, ["endpoint", "organizationId", "audienceId", "storeId", "storeName", "clientCaPem", "issuerFingerprints"])
  && typeof value.endpoint === "string" && value.endpoint.length <= 512
  && id(value.organizationId) && id(value.audienceId) && (value.storeId === null || id(value.storeId))
  && typeof value.storeName === "string" && value.storeName.trim() && value.storeName.length <= 80
  && pem(value.clientCaPem, "CERTIFICATE")
  && exact(value.issuerFingerprints, ["storePlan", "storeWorkEntitlement"])
  && Object.values(value.issuerFingerprints).every(fingerprint);
const hex = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const fail = () => { throw Object.assign(new Error("HQ_PC_ENROLLMENT_INVALID"), { code: "HQ_PC_ENROLLMENT_INVALID" }); };

export const PC_ENROLLMENT_DIRECTORY_FIELDS = Object.freeze({
  "directory.pc.enrollment.pending": ["storeId", "invitationId"],
  "directory.pc.enrollment.get": ["requestId", "requestHash"],
  "directory.pc.enrollment.publish": ["requestId", "requestHash", "certificatePem"],
});

export function pcEnrollmentKeyPayload(request) {
  return { schema: PC_ENROLLMENT_SCHEMA, organizationId: request.organizationId, invitation: request.invitation,
    displayName: request.displayName, publicKeyPem: request.publicKeyPem, source: request.source };
}

export function pcEnrollmentStatusPayload(request) {
  return { schema: PC_ENROLLMENT_SCHEMA, organizationId: request.organizationId, requestId: request.requestId, requestHash: request.requestHash };
}

export function pcEnrollmentRegistrationPayload(request) {
  return { ...pcEnrollmentStatusPayload(request), registrationHash: request.registrationHash };
}

export function validatePcEnrollmentInvitationBundle(value) {
  if (!exact(value, ["schema", "invitation", "destination"]) || value.schema !== PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA
    || !destination(value.destination)) fail();
  validatePcInvitation(value.invitation);
  if (value.destination.organizationId !== value.invitation.organizationId
    || value.destination.audienceId !== value.invitation.audienceId
    || value.destination.storeId !== value.invitation.storeId) fail();
  return value;
}

export function validatePcEnrollmentPublicRequest(request) {
  if (!exact(request, ["schema", "organizationId", "action", ...(request?.action === "pc.enrollment.create"
    ? ["invitation", "displayName", "publicKeyPem", "source", "keySignature", "sourceSignature"]
    : request?.action === "pc.enrollment.registration.submit"
      ? ["requestId", "requestHash", "registration", "registrationHash", "signature"]
    : ["requestId", "requestHash", "signature"])] ) || request.schema !== PC_ENROLLMENT_SCHEMA
    || !id(request.organizationId)) fail();
  if (request.action === "pc.enrollment.create") {
    validatePcInvitation(request.invitation);
    if (request.invitation.organizationId !== request.organizationId || !localId(request.displayName) || request.displayName.length > 80
      || !pem(request.publicKeyPem, "PUBLIC KEY") || !sig(request.keySignature)) fail();
    if (request.invitation.storeId === null) {
      if (request.source !== null || request.sourceSignature !== null) fail();
    } else if (!exact(request.source, ["realmId", "localStoreId", "authorityInstanceId", "deviceId", "grantEpoch", "publicKeyPem"])
      || ![request.source.realmId, request.source.localStoreId, request.source.authorityInstanceId, request.source.deviceId].every(localId)
      || !Number.isSafeInteger(request.source.grantEpoch) || request.source.grantEpoch < 1
      || !pem(request.source.publicKeyPem, "PUBLIC KEY") || !sig(request.sourceSignature)) fail();
  } else if (request.action === "pc.enrollment.status") {
    if (!id(request.requestId) || !hex(request.requestHash) || !sig(request.signature)) fail();
  } else if (request.action === "pc.enrollment.registration.submit") {
    if (!id(request.requestId) || !hex(request.requestHash) || !hex(request.registrationHash) || !sig(request.signature)) fail();
    validatePcRegistration(request.registration);
  } else fail();
  return request;
}

export function validatePcEnrollmentDirectoryRequest(request) {
  if (request.action === "directory.pc.enrollment.pending") {
    if (request.storeId !== null && !id(request.storeId) || !/^[A-Za-z0-9_-]{43}$/.test(request.invitationId)) fail();
  } else if (request.action === "directory.pc.enrollment.get") {
    if (!id(request.requestId) || !hex(request.requestHash)) fail();
  } else if (request.action === "directory.pc.enrollment.publish") {
    if (!id(request.requestId) || !hex(request.requestHash) || !pem(request.certificatePem, "CERTIFICATE")) fail();
  } else fail();
  return request;
}

export function assertPcEnrollmentInvitationClock(invitation, now) {
  const at = Number(now);
  if (!Number.isFinite(at) || at < Date.parse(invitation.issuedAt) || at >= Date.parse(invitation.expiresAt)
    || Date.parse(invitation.expiresAt) - Date.parse(invitation.issuedAt) !== PC_INVITATION_MS) {
    throw Object.assign(new Error("HQ_PC_INVITATION_EXPIRED"), { code: "HQ_PC_INVITATION_EXPIRED" });
  }
}
