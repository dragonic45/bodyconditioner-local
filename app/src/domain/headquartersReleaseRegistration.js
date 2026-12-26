import { canonicalizeJson } from "./deviceSync.js";
import { directoryId } from "./headquartersDirectory.js";
import { supportCapacity } from "./headquartersSupport.js";
import { validateHeadquartersReleaseEvidence } from "./headquartersReleaseEvidence.js";
import { validateReleaseFormatDeclarations } from "./headquartersReleaseFormats.js";
import { validateClientFormats } from "./headquartersClientFormats.js";
import { validateAndroidCompiledFormats } from "./headquartersAndroidFormats.js";
import { validateAndroidReleaseProfile } from "./headquartersAndroidRelease.js";
import { validatePayrollBasisPin } from "./headquartersPayrollBasis.js";

export const RELEASE_REGISTRATION_SCHEMA = "BC-HQ-RELEASE-REGISTRATION-1";
export const RELEASE_VERIFICATION_CHALLENGE_SCHEMA = "BC-HQ-RELEASE-CHALLENGE-1";
export const RELEASE_VERIFICATION_PROOF_SCHEMA = "BC-HQ-RELEASE-VERIFICATION-PROOF-1";
export const RELEASE_VERIFICATION_PURPOSE = "register_release_evidence";
export const RELEASE_VERIFICATION_CHALLENGE_LIFETIME_MS = 15 * 60 * 1000;
export const RELEASE_REGISTRATION_MAX_BYTES = 1024 * 1024 - 4096;
export const releaseRegistrationError = (code = "HQ_RELEASE_REGISTRATION_INVALID") => { throw Object.assign(new Error(code), { code }); };
export const releaseRegistrationExact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Object.keys(value).sort().join() === [...keys].sort().join();
export const releaseRegistrationHashValid = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const exact = releaseRegistrationExact, hash = releaseRegistrationHashValid, fail = releaseRegistrationError;
const text = (value, max = 160) => typeof value === "string" && value.length > 0 && value.length <= max && value === value.trim()
  && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value);
const time = value => Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const fingerprint = value => typeof value === "string" && /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/u.test(value);
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);

export function assertReleaseRegistrationSize(value) {
  let bytes;
  try { bytes = new TextEncoder().encode(canonicalizeJson(value)).length; } catch { fail(); }
  if (bytes > RELEASE_REGISTRATION_MAX_BYTES) fail("HQ_RELEASE_REGISTRATION_TOO_LARGE");
  return bytes;
}
export function validateReleaseProfile(profile) {
  if (profile?.product?.platform === "android") return validateAndroidReleaseProfile(profile);
  const apkRequired = !!profile && Object.hasOwn(profile, "androidApkVerification");
  const windowsRequired = !!profile && Object.hasOwn(profile, "windowsAuthenticodeVerification");
  const nsisRequired = !!profile && Object.hasOwn(profile, "nsisExtractionVerification");
  const protocolRequired = !!profile && Object.hasOwn(profile, "windowsInstallerProtocol");
  const formatsRequired = !!profile && Object.hasOwn(profile, "formatDeclarations");
  const clientRequired = !!profile && Object.hasOwn(profile, "clientFormats");
  const androidFormatsRequired = !!profile && Object.hasOwn(profile, "androidCompiledFormats");
  const payrollRequired = !!profile && Object.hasOwn(profile, "payrollBasis");
  if (!exact(profile, ["profileId", "product", "toolFingerprintSha256", "baselineSha256", "nodeVersion", "probe",
    ...(apkRequired ? ["androidApkVerification"] : []), ...(windowsRequired ? ["windowsAuthenticodeVerification"] : []), ...(nsisRequired ? ["nsisExtractionVerification"] : []),
    ...(formatsRequired ? ["formatDeclarations"] : []), ...(clientRequired ? ["clientFormats"] : []), ...(androidFormatsRequired ? ["androidCompiledFormats"] : []), ...(protocolRequired ? ["windowsInstallerProtocol"] : []), ...(payrollRequired ? ["payrollBasis"] : [])])
    || !directoryId(profile.profileId) || !hash(profile.toolFingerprintSha256) || !hash(profile.baselineSha256)
    || !text(profile.nodeVersion) || typeof profile.probe !== "boolean") fail();
  const p = profile.product;
  if (!exact(p, ["id", "edition", "platform", "version"]) || p.platform !== "windows" || !text(p.version)
    || !["store", "headquarters"].includes(p.edition)
    || p.id !== (p.edition === "store" ? "bodyconditioner-charting-demo" : "bodyconditioner-headquarters")) fail();
  if (apkRequired && (p.edition !== "store" || !exact(profile.androidApkVerification, ["javaSha256", "apksignerSha256"])
    || !hash(profile.androidApkVerification.javaSha256) || !hash(profile.androidApkVerification.apksignerSha256))) fail();
  if (windowsRequired && (!exact(profile.windowsAuthenticodeVerification, ["powershellSha256", "signerSha256"])
    || !hash(profile.windowsAuthenticodeVerification.powershellSha256) || !hash(profile.windowsAuthenticodeVerification.signerSha256))) fail();
  if (nsisRequired && (!exact(profile.nsisExtractionVerification, ["sevenZipSha256", "sevenZipLibrarySha256"])
    || !hash(profile.nsisExtractionVerification.sevenZipSha256) || !hash(profile.nsisExtractionVerification.sevenZipLibrarySha256))) fail();
  if (protocolRequired && (!windowsRequired || !nsisRequired || p.edition !== "store"
    || !exact(profile.windowsInstallerProtocol, ["protocol", "hookSha256", "templateSha256", "makensisSha256", "generatedScriptSha256"])
    || profile.windowsInstallerProtocol.protocol !== "BC-WINDOWS-CONTROLLED-UPDATE-1"
    || ["hookSha256", "templateSha256", "makensisSha256", "generatedScriptSha256"].some(key => !hash(profile.windowsInstallerProtocol[key])))) fail();
  if (formatsRequired) {
    if (!nsisRequired) fail();
    try { validateReleaseFormatDeclarations(profile.formatDeclarations, p.edition); } catch { fail(); }
  }
  if (clientRequired) {
    if (!nsisRequired || !formatsRequired) fail();
    try { validateClientFormats(profile.clientFormats); } catch { fail(); }
    if (["deviceSync", "customerWorkspace"].some(key => profile.clientFormats[key] !== profile.formatDeclarations[key])) fail();
  }
  if (androidFormatsRequired) {
    if (p.edition !== "store" || !apkRequired || !nsisRequired
      || !exact(profile.androidCompiledFormats, ["formats", "dexdumpSha256"]) || !hash(profile.androidCompiledFormats.dexdumpSha256)) fail();
    try { validateAndroidCompiledFormats(profile.androidCompiledFormats.formats); } catch { fail(); }
  }
  if (payrollRequired) {
    try { validatePayrollBasisPin(profile.payrollBasis); } catch { fail(); }
  }
  return profile;
}
export function validateReleaseRegistrationPrincipal(principal) {
  if (!exact(principal, ["organizationId", "storeId", "effectiveRole", "actor", "pc"])
    || !directoryId(principal.organizationId) || !directoryId(principal.storeId)
    || supportCapacity(principal.actor, principal.effectiveRole) !== "headquarters"
    || !text(principal.actor.localStaffId, 256) || !exact(principal.pc, ["id", "role", "fingerprint256"])
    || !directoryId(principal.pc.id) || principal.pc.role !== "hq" || !fingerprint(principal.pc.fingerprint256)) fail("HQ_FORBIDDEN");
  return principal;
}
export function validateReleaseVerificationChallenge(value) {
  if (!exact(value, ["schema", "purpose", "audienceId", "organizationId", "storeId", "operationId", "releaseId", "producerId", "keyId",
    "accountId", "localStaffId", "pcId", "pcFingerprint256", "profile", "nonce", "issuedAt", "expiresAt"])
    || value.schema !== RELEASE_VERIFICATION_CHALLENGE_SCHEMA || value.purpose !== RELEASE_VERIFICATION_PURPOSE
    || !["audienceId", "organizationId", "storeId", "operationId", "releaseId", "producerId", "keyId", "accountId", "pcId"].every(key => directoryId(value[key]))
    || !text(value.localStaffId, 256) || !fingerprint(value.pcFingerprint256) || typeof value.nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(value.nonce)
    || !time(value.issuedAt) || !time(value.expiresAt) || value.expiresAt !== value.issuedAt + RELEASE_VERIFICATION_CHALLENGE_LIFETIME_MS) fail();
  validateReleaseProfile(value.profile); return value;
}
export function validateReleaseVerificationProof(value) {
  if (!exact(value, ["payload", "signature"]) || !exact(value.payload, ["schema", "purpose", "challenge", "evidence", "evidenceHash", "issuedAt"])
    || value.payload.schema !== RELEASE_VERIFICATION_PROOF_SCHEMA || value.payload.purpose !== RELEASE_VERIFICATION_PURPOSE
    || !hash(value.payload.evidenceHash) || !time(value.payload.issuedAt) || typeof value.signature !== "string"
    || !/^[A-Za-z0-9_-]{80,128}$/u.test(value.signature)) fail("HQ_RELEASE_PROOF_INVALID");
  validateReleaseVerificationChallenge(value.payload.challenge); validateHeadquartersReleaseEvidence(value.payload.evidence);
  assertReleaseRegistrationSize(value); return value;
}
export function validateReleaseRegistrationRequest(value) {
  const fields = value?.action === "release.registration.prepare" ? ["producerId", "profileId"]
    : value?.action === "release.registration.submit" ? ["proof"] : null;
  if (!fields || !exact(value, ["action", "storeId", "operationId", "releaseId", ...fields])
    || !["storeId", "operationId", "releaseId"].every(key => directoryId(value[key]))) fail();
  if (value.action === "release.registration.prepare") {
    if (!directoryId(value.producerId) || !directoryId(value.profileId)) fail();
  } else validateReleaseVerificationProof(value.proof);
  assertReleaseRegistrationSize(value); return value;
}
export function validateReleaseRegistrationReceipt(value) {
  if (!exact(value, ["schema", "organizationId", "storeId", "operationId", "releaseId", "registeredAt", "actor", "pc", "attestation", "evidenceHash", "evidence"])
    || value.schema !== RELEASE_REGISTRATION_SCHEMA || !["organizationId", "storeId", "operationId", "releaseId"].every(key => directoryId(value[key]))
    || !stamp(value.registeredAt) || !hash(value.evidenceHash)) fail("HQ_RELEASE_REGISTRATION_RESPONSE_INVALID");
  validateReleaseRegistrationPrincipal({ organizationId: value.organizationId, storeId: value.storeId, effectiveRole: "hq", actor: value.actor, pc: value.pc });
  const a = value.attestation;
  // This records a configured software verifier's signature, not hardware
  // execution attestation, publisher signing, installation or approval.
  if (!exact(a, ["kind", "producerId", "keyId", "profileId", "proofHash", "issuedAt"]) || a.kind !== "configured_software_verifier"
    || !["producerId", "keyId", "profileId"].every(key => directoryId(a[key])) || !hash(a.proofHash) || !time(a.issuedAt)) fail("HQ_RELEASE_REGISTRATION_RESPONSE_INVALID");
  validateHeadquartersReleaseEvidence(value.evidence); assertReleaseRegistrationSize(value); return value;
}
export function validateReleaseRegistrationResponse(request, value) {
  validateReleaseRegistrationRequest(request);
  if (request.action === "release.registration.prepare") {
    if (!exact(value, ["challenge"])) fail("HQ_RELEASE_REGISTRATION_RESPONSE_INVALID");
    const c = validateReleaseVerificationChallenge(value.challenge);
    if (["storeId", "operationId", "releaseId", "producerId"].some(key => c[key] !== request[key]) || c.profile.profileId !== request.profileId) fail("HQ_RELEASE_REGISTRATION_RESPONSE_INVALID");
  } else {
    if (!exact(value, ["acknowledged", "operationId", "receipt"]) || value.acknowledged !== true || value.operationId !== request.operationId) fail("HQ_RELEASE_REGISTRATION_RESPONSE_INVALID");
    const r = validateReleaseRegistrationReceipt(value.receipt), p = request.proof.payload, c = p.challenge;
    if (["storeId", "operationId", "releaseId"].some(key => r[key] !== request[key]) || r.organizationId !== c.organizationId
      || r.actor.accountId !== c.accountId || r.actor.localStaffId !== c.localStaffId || r.pc.id !== c.pcId || r.pc.fingerprint256 !== c.pcFingerprint256
      || r.attestation.producerId !== c.producerId || r.attestation.keyId !== c.keyId || r.attestation.profileId !== c.profile.profileId
      || r.attestation.issuedAt !== p.issuedAt || r.evidenceHash !== p.evidenceHash || !equal(r.evidence, p.evidence)) fail("HQ_RELEASE_REGISTRATION_RESPONSE_INVALID");
  }
  assertReleaseRegistrationSize(value); return value;
}
