import { directoryId, directoryError as fail, validateLocalDirectorySource } from "./headquartersDirectory.js";

export const DIRECTORY_APPROVAL_LIFETIME_MS = 10 * 60 * 1000;
export const DIRECTORY_CHALLENGE_SCHEMA = "BC-DIRECTORY-LINK-CHALLENGE-1";
export const DIRECTORY_SOURCE_APPROVAL_SCHEMA = "BC-DIRECTORY-SOURCE-APPROVAL-1";
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const localId = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);

export function validateDirectoryChallenge(value) {
  if (!exact(value, ["schema", "id", "audienceId", "organizationId", "storeId", "reviewerId", "reviewerAuthorizationVersion", "issuedAt", "expiresAt"])
    || value.schema !== DIRECTORY_CHALLENGE_SCHEMA || ![value.audienceId, value.organizationId, value.storeId, value.reviewerId].every(directoryId)
    || !/^[A-Za-z0-9_-]{43}$/.test(value.id) || !Number.isSafeInteger(value.reviewerAuthorizationVersion) || value.reviewerAuthorizationVersion < 1
    || !timestamp(value.issuedAt) || !timestamp(value.expiresAt)
    || Date.parse(value.expiresAt) - Date.parse(value.issuedAt) !== DIRECTORY_APPROVAL_LIFETIME_MS) fail("HQ_SOURCE_CHALLENGE_INVALID");
  return value;
}

// Browser-safe structural validation only. Authenticity and the source hash
// are ALWAYS checked by the server using its independently approved PC key.
export function validateDirectorySourceApproval(value) {
  if (!exact(value, ["payload", "signature"]) || !exact(value.payload, ["schema", "challenge", "sourceHash", "approvedBy", "realmId", "localStoreId", "authorityInstanceId", "deviceId", "grantEpoch", "keyFingerprint"])
    || value.payload.schema !== DIRECTORY_SOURCE_APPROVAL_SCHEMA || !/^[a-f0-9]{64}$/.test(value.payload.sourceHash)
    || ![value.payload.approvedBy, value.payload.realmId, value.payload.localStoreId, value.payload.authorityInstanceId, value.payload.deviceId].every(localId)
    || !Number.isSafeInteger(value.payload.grantEpoch) || value.payload.grantEpoch < 1
    || !/^sha256:[A-Za-z0-9_-]{43}$/.test(value.payload.keyFingerprint)
    // 64-byte IEEE-P1363 signature: the unused bits of the final base64url
    // character must be zero (same canonical rule as Buffer round-tripping).
    || typeof value.signature !== "string" || !/^[A-Za-z0-9_-]{85}[AQgw]$/.test(value.signature)) fail("HQ_LOCAL_DIRECTORY_UNVERIFIED");
  validateDirectoryChallenge(value.payload.challenge); return value;
}

export function validateDirectorySourcePacket(value) {
  if (!exact(value, ["source", "sourceHash", "approval"])) fail("HQ_LOCAL_DIRECTORY_UNVERIFIED");
  validateLocalDirectorySource(value.source); validateDirectorySourceApproval(value.approval);
  const payload = value.approval.payload;
  if (value.sourceHash !== payload.sourceHash || payload.approvedBy !== value.source.capturedBy
    || ["realmId", "localStoreId", "authorityInstanceId", "deviceId"].some(field => payload[field] !== value.source[field])) fail("HQ_LOCAL_DIRECTORY_UNVERIFIED");
  return value;
}

export function validateDirectoryRequestApproval(request, approval) {
  if (!["directory.link.preview", "directory.link.commit"].includes(request.action)) {
    if (approval != null) fail("HQ_DIRECTORY_REQUEST_INVALID");
    return null;
  }
  validateDirectorySourcePacket({ source: request.source, sourceHash: approval?.payload?.sourceHash, approval });
  const challenge = approval.payload.challenge;
  if (challenge.organizationId !== request.organizationId || challenge.storeId !== request.storeId) fail("HQ_SOURCE_DESTINATION_CHANGED");
  return approval;
}
