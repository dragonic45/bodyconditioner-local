export const PC_RENEWAL_INVITATION_SCHEMA = "BC-HQ-PC-RENEWAL-INVITATION-1";
export const PC_RENEWAL_SCHEMA = "BC-HQ-PC-RENEWAL-1";
export const PC_RENEWAL_FIELDS = {
  "directory.pc.renewal.invite": ["pcId", "expectedRevision"],
  "directory.pc.renewal.preview": ["renewal"],
  "directory.pc.renewal.approve": ["operationId", "confirmed", "renewal", "previewHash", "comparisonCode"],
};
const exact = (v, fields) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === fields.sort().join();
const id = v => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(v);
const revision = v => Number.isSafeInteger(v) && v >= 1;
const fingerprint = v => typeof v === "string" && /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(v);
const iso = v => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const fail = () => { throw Object.assign(new Error("HQ_PC_RENEWAL_INVALID"), { code: "HQ_PC_RENEWAL_INVALID" }); };
export function validatePcRenewalInvitation(v) {
  if (!exact(v, ["schema", "id", "audienceId", "organizationId", "storeId", "reviewerId", "reviewerAuthorizationVersion", "issuedAt", "expiresAt", "pcId", "expectedRevision", "oldFingerprint256", "pcName"])
    || v.schema !== PC_RENEWAL_INVITATION_SCHEMA || !/^[A-Za-z0-9_-]{43}$/.test(v.id)
    || ![v.audienceId, v.organizationId, v.reviewerId, v.pcId].every(id) || v.storeId !== null && !id(v.storeId)
    || !revision(v.reviewerAuthorizationVersion) || !revision(v.expectedRevision) || !fingerprint(v.oldFingerprint256)
    || !iso(v.issuedAt) || !iso(v.expiresAt) || Date.parse(v.expiresAt) - Date.parse(v.issuedAt) !== 600000
    || typeof v.pcName !== "string" || !v.pcName.trim() || v.pcName.length > 80 || /[\x00-\x1f\x7f]/.test(v.pcName)) fail();
  return v;
}
export function validatePcRenewal(v) {
  if (!exact(v, ["payload", "oldSignature", "newSignature"]) || !exact(v.payload, ["schema", "invitation", "operationId", "newCertificatePem"])
    || v.payload.schema !== PC_RENEWAL_SCHEMA || !id(v.payload.operationId)
    || typeof v.payload.newCertificatePem !== "string" || v.payload.newCertificatePem.length > 8192
    || !/^-----BEGIN CERTIFICATE-----\r?\n[\s\S]+\r?\n-----END CERTIFICATE-----\s*$/.test(v.payload.newCertificatePem)
    || ![v.oldSignature, v.newSignature].every(s => typeof s === "string" && /^[A-Za-z0-9_-]{80,1400}$/.test(s))) fail();
  validatePcRenewalInvitation(v.payload.invitation); return v;
}
export function validatePcRenewalRequest(request) {
  if (request.action === "directory.pc.renewal.invite") {
    if (!id(request.pcId) || !revision(request.expectedRevision)) fail();
  } else {
    validatePcRenewal(request.renewal);
    if (request.action === "directory.pc.renewal.approve" && (request.operationId !== request.renewal.payload.operationId
      || !/^[a-f0-9]{64}$/.test(request.previewHash) || !/^\d{8}$/.test(request.comparisonCode))) fail();
  }
  return request;
}
