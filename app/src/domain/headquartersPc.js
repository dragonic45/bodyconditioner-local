// Public registration documents contain certificates/public keys, never secrets.
import { PC_RENEWAL_FIELDS, validatePcRenewalRequest } from "./headquartersPcRenewal.js";
export const PC_INVITATION_SCHEMA = "BC-HQ-PC-INVITATION-1";
export const PC_REGISTRATION_SCHEMA = "BC-HQ-PC-REGISTRATION-1";
export const PC_INVITATION_MS = 10 * 60 * 1000;
export const PC_FIELDS = {
  ...PC_RENEWAL_FIELDS,
  "directory.pcs": ["storeId", "afterId", "directoryRevision"],
  "directory.pc.invite": ["storeId"],
  "directory.pc.preview": ["registration"],
  "directory.pc.approve": ["operationId", "confirmed", "registration", "previewHash", "comparisonCode"],
  "directory.pc.revoke": ["operationId", "confirmed", "pcId", "expectedRevision"],
  "directory.pc.enrollment.pending": ["storeId", "invitationId"],
  "directory.pc.enrollment.get": ["requestId", "requestHash"],
  "directory.pc.enrollment.publish": ["requestId", "requestHash", "certificatePem"],
};
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const id = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
const localId = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const fail = () => { throw Object.assign(new Error("HQ_PC_REQUEST_INVALID"), { code: "HQ_PC_REQUEST_INVALID" }); };
export function validatePcInvitation(value) {
  if (!exact(value, ["schema", "id", "audienceId", "organizationId", "storeId", "reviewerId", "reviewerAuthorizationVersion", "issuedAt", "expiresAt"])
    || value.schema !== PC_INVITATION_SCHEMA || !/^[A-Za-z0-9_-]{43}$/.test(value.id)
    || ![value.audienceId, value.organizationId, value.reviewerId].every(id) || value.storeId !== null && !id(value.storeId)
    || !Number.isSafeInteger(value.reviewerAuthorizationVersion) || value.reviewerAuthorizationVersion < 1
    || !validTime(value.issuedAt) || !validTime(value.expiresAt) || Date.parse(value.expiresAt) - Date.parse(value.issuedAt) !== PC_INVITATION_MS) fail();
  return value;
}
export function validatePcRegistration(value) {
  const body = value?.payload;
  if (!exact(value, ["payload", "signature", "sourceSignature"]) || !exact(body, ["schema", "invitation", "displayName", "certificatePem", "source"])
    || body.schema !== PC_REGISTRATION_SCHEMA || !localId(body.displayName) || body.displayName.length > 80
    || typeof body.certificatePem !== "string" || body.certificatePem.length > 8192
    || !/^-----BEGIN CERTIFICATE-----\r?\n[\s\S]+\r?\n-----END CERTIFICATE-----\s*$/.test(body.certificatePem)
    || typeof value.signature !== "string" || !/^[A-Za-z0-9_-]{80,1400}$/.test(value.signature)) fail();
  validatePcInvitation(body.invitation);
  if (body.invitation.storeId === null) {
    if (body.source !== null || value.sourceSignature !== null) fail();
  } else if (!exact(body.source, ["realmId", "localStoreId", "authorityInstanceId", "deviceId", "grantEpoch", "publicKeyPem"])
    || ![body.source.realmId, body.source.localStoreId, body.source.authorityInstanceId, body.source.deviceId].every(localId)
    || !Number.isSafeInteger(body.source.grantEpoch) || body.source.grantEpoch < 1
    || typeof body.source.publicKeyPem !== "string" || body.source.publicKeyPem.length > 2048
    || !/^[A-Za-z0-9_-]{86}$/.test(value.sourceSignature)) fail();
  return value;
}
export function validatePcRequest(request) {
  if (Object.hasOwn(PC_RENEWAL_FIELDS, request.action)) return validatePcRenewalRequest(request);
  if (["directory.pcs", "directory.pc.invite"].includes(request.action)) {
    if (request.storeId !== null && !id(request.storeId)) fail();
  } else if (["directory.pc.preview", "directory.pc.approve"].includes(request.action)) {
    validatePcRegistration(request.registration);
    if (request.action.endsWith("approve") && (!/^[a-f0-9]{64}$/.test(request.previewHash) || !/^\d{8}$/.test(request.comparisonCode))) fail();
  } else if (request.action === "directory.pc.revoke" && (!id(request.pcId) || !Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1)) fail();
  else if (request.action === "directory.pc.enrollment.pending") {
    if (request.storeId !== null && !id(request.storeId) || !/^[A-Za-z0-9_-]{43}$/.test(request.invitationId)) fail();
  } else if (request.action === "directory.pc.enrollment.get") {
    if (!id(request.requestId) || !/^[a-f0-9]{64}$/.test(request.requestHash)) fail();
  } else if (request.action === "directory.pc.enrollment.publish") {
    if (!id(request.requestId) || !/^[a-f0-9]{64}$/.test(request.requestHash)
      || typeof request.certificatePem !== "string" || request.certificatePem.length > 8192
      || !/^-----BEGIN CERTIFICATE-----\r?\n[\s\S]+\r?\n-----END CERTIFICATE-----\s*$/.test(request.certificatePem)) fail();
  }
  return request;
}
