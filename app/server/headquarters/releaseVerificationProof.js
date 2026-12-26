import { createHash, createPublicKey, verify } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { payrollBasisPin } from "../../src/domain/headquartersPayrollBasis.js";
import { directoryId } from "../../src/domain/headquartersDirectory.js";
import { validateHeadquartersReleaseEvidence } from "../../src/domain/headquartersReleaseEvidence.js";
import { RELEASE_VERIFICATION_PROOF_SCHEMA, validateReleaseProfile, validateReleaseVerificationChallenge, validateReleaseVerificationProof,
  releaseRegistrationExact as exact, releaseRegistrationError as fail } from "../../src/domain/headquartersReleaseRegistration.js";

export const releaseRegistrationDigest = value => createHash("sha256").update(canonicalizeJson(value)).digest("hex");
const inventoryDigest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export const releaseVerificationSigningBytes = payload => Buffer.from(`${RELEASE_VERIFICATION_PROOF_SCHEMA}\n${canonicalizeJson(payload)}`, "utf8");
export function releaseProducerPublicKey(pem) {
  try {
    if (typeof pem !== "string" || pem.length > 4096 || !pem.startsWith("-----BEGIN PUBLIC KEY-----")) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
    return key;
  } catch { fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); }
}
export function validateTrustedReleaseProducers(value) {
  if (!Array.isArray(value) || value.length > 64) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
  const ids = new Set();
  for (const producer of value) {
    if (!exact(producer, ["producerId", "keyId", "organizationId", "audienceId", "publicKeyPem", "profiles"])
      || !["producerId", "keyId", "organizationId", "audienceId"].every(key => directoryId(producer[key]))
      || !Array.isArray(producer.profiles) || !producer.profiles.length || producer.profiles.length > 100) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
    const id = JSON.stringify([producer.organizationId, producer.audienceId, producer.producerId]);
    if (ids.has(id)) fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); ids.add(id); releaseProducerPublicKey(producer.publicKeyPem);
    const profiles = new Set();
    for (const profile of producer.profiles) {
      validateReleaseProfile(profile);
      if (profiles.has(profile.profileId)) fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); profiles.add(profile.profileId);
    }
  }
  return structuredClone(value);
}
export function selectTrustedReleaseProducer(producers, { organizationId, audienceId, producerId, profileId }) {
  const producer = producers.find(value => value.organizationId === organizationId && value.audienceId === audienceId && value.producerId === producerId);
  const profile = producer?.profiles.find(value => value.profileId === profileId);
  if (!producer || !profile) fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); return { producer, profile };
}
export function assertReleaseEvidenceProfile(evidence, profile) {
  validateHeadquartersReleaseEvidence(evidence); validateReleaseProfile(profile);
  // Existing inventories use ordered JSON.stringify, while proof/request
  // digests use canonicalizeJson. They are deliberately not interchangeable.
  const files = values => values.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }));
  const baselines = evidence.comparison.baselines.map(({ source, path, bytes, sha256 }) => ({ source, path, bytes, sha256 }));
  const inventory = evidence.product.platform === "android" ? evidence.artifact : evidence.extractedPackage;
  if (inventoryDigest(files(inventory.files)) !== inventory.inventorySha256
    || inventoryDigest(baselines) !== evidence.comparison.baselineSha256
    || inventoryDigest(files(evidence.tool.files)) !== evidence.tool.fingerprintSha256) fail("HQ_RELEASE_PROOF_INVALID");
  if (!equal(evidence.product, profile.product) || evidence.tool.fingerprintSha256 !== profile.toolFingerprintSha256
    || evidence.comparison.baselineSha256 !== profile.baselineSha256 || evidence.tool.nodeVersion !== profile.nodeVersion
    || evidence.checks.runtimeProbe !== (profile.probe ? "passed" : "not_checked")) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  if (profile.product.platform === "android") {
    const signature = evidence.signatureVerification, formats = evidence.androidCompiledFormatVerification, pinned = profile.androidCompiledFormats;
    if (signature.tools.java.sha256 !== profile.androidApkVerification.javaSha256 || signature.tools.apksigner.sha256 !== profile.androidApkVerification.apksignerSha256
      || evidence.packageVerification.tools.aapt.sha256 !== profile.androidPackageVerification.aaptSha256
      || !equal(formats.formats, pinned.formats) || formats.tools.dexdump.sha256 !== pinned.dexdumpSha256
      || formats.tools.sevenZip.sha256 !== pinned.sevenZipSha256 || formats.tools.library.sha256 !== pinned.sevenZipLibrarySha256) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
    if (Object.hasOwn(profile, "clientFormats")) {
      const client = evidence.androidClientFormatVerification;
      if (evidence.checks.androidClientFormats !== "passed" || !client || !equal(client.report.formats, profile.clientFormats)
        || client.tools.sevenZip.sha256 !== pinned.sevenZipSha256 || client.tools.library.sha256 !== pinned.sevenZipLibrarySha256)
        fail("HQ_RELEASE_VERIFICATION_MISMATCH");
    } else if (Object.hasOwn(evidence, "androidClientFormatVerification") || Object.hasOwn(evidence.checks, "androidClientFormats"))
      fail("HQ_RELEASE_VERIFICATION_MISMATCH");
    return evidence;
  }
  const apk = profile.androidApkVerification;
  if (apk) {
    const checked = evidence.embeddedAndroid?.signatureVerification;
    if (evidence.checks.androidApkSignature !== "passed" || !checked
      || checked.tools.java.sha256 !== apk.javaSha256 || checked.tools.apksigner.sha256 !== apk.apksignerSha256) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  } else if (evidence.checks.androidApkSignature !== (profile.product.edition === "store" ? "not_checked" : "not_applicable")) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  const windows = profile.windowsAuthenticodeVerification;
  if (windows) {
    const checked = evidence.windowsAuthenticodeVerification;
    const script = evidence.tool.files.find(file => file.path === "scripts/lib/windowsAuthenticodeVerification.ps1");
    if (evidence.checks.windowsAuthenticode !== "passed" || !checked || !script
      || checked.verifiedSignerSha256 !== windows.signerSha256 || checked.tools.powershell.sha256 !== windows.powershellSha256
      || checked.tools.script.sha256 !== script.sha256 || checked.tools.script.bytes !== script.bytes) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  } else if (evidence.checks.windowsAuthenticode !== "not_checked") fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  const nsis = profile.nsisExtractionVerification;
  if (nsis) {
    const checked = evidence.nsisExtractionVerification;
    if (evidence.checks.extractionBinding !== "passed" || !checked
      || checked.tools.sevenZip.sha256 !== nsis.sevenZipSha256 || checked.tools.library.sha256 !== nsis.sevenZipLibrarySha256)
      fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  } else if (evidence.checks.extractionBinding !== "not_checked") fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  if (profile.windowsInstallerProtocol) {
    const verified = evidence.installationProtocol;
    if (evidence.checks.windowsInstallerProtocol !== "passed" || !verified
      || ["protocol", "hookSha256", "templateSha256", "makensisSha256", "generatedScriptSha256"].some(key => verified[key] !== profile.windowsInstallerProtocol[key])) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  } else if (Object.hasOwn(evidence.checks, "windowsInstallerProtocol")) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  if (Object.hasOwn(profile, "formatDeclarations")) {
    if (evidence.checks.formatDeclarations !== "passed"
      || !equal(evidence.formatDeclarationVerification?.declarations, profile.formatDeclarations)) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  } else if (Object.hasOwn(evidence.checks, "formatDeclarations")) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  if (Object.hasOwn(profile, "clientFormats")) {
    if (evidence.checks.embeddedClientFormats !== "passed"
      || !equal(evidence.embeddedClientFormatVerification?.report.formats, profile.clientFormats)) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  } else if (Object.hasOwn(evidence.checks, "embeddedClientFormats")) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  if (Object.hasOwn(profile, "androidCompiledFormats")) {
    const checked = evidence.androidCompiledFormatVerification;
    if (evidence.checks.androidCompiledFormats !== "passed" || !checked
      || !equal(checked.formats, profile.androidCompiledFormats.formats)
      || checked.tools.dexdump.sha256 !== profile.androidCompiledFormats.dexdumpSha256) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  } else if (Object.hasOwn(evidence.checks, "androidCompiledFormats")) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  if (Object.hasOwn(profile, "payrollBasis")) {
    const checked = evidence.payrollBasisVerification;
    if (evidence.checks.payrollBasis !== "passed" || !checked || !equal(payrollBasisPin(checked.manifest), profile.payrollBasis)) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  } else if (Object.hasOwn(evidence.checks, "payrollBasis")) fail("HQ_RELEASE_VERIFICATION_MISMATCH");
  return evidence;
}
export function assertReleaseChallengeTrust(challenge, { trustedProducers, audienceId }) {
  validateReleaseVerificationChallenge(challenge);
  if (challenge.audienceId !== audienceId) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
  const selected = selectTrustedReleaseProducer(trustedProducers, { ...challenge, profileId: challenge.profile.profileId });
  if (selected.producer.keyId !== challenge.keyId || !equal(selected.profile, challenge.profile)) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
  return selected;
}
// No signing API is exposed here. PC/login proof formats and caller supplied
// public keys cannot substitute for this server-configured purpose/key pair.
export function verifyReleaseVerificationProof(value, { challenge, trustedProducers, audienceId, now = Date.now() }) {
  const proof = validateReleaseVerificationProof(value), p = proof.payload;
  validateReleaseVerificationChallenge(challenge);
  if (!Number.isSafeInteger(now) || now < challenge.issuedAt || now >= challenge.expiresAt) fail("HQ_RELEASE_CHALLENGE_EXPIRED");
  if (!equal(challenge, p.challenge) || p.issuedAt < challenge.issuedAt || p.issuedAt >= challenge.expiresAt || p.issuedAt > now) fail("HQ_RELEASE_PROOF_INVALID");
  const { producer, profile } = assertReleaseChallengeTrust(challenge, { trustedProducers, audienceId });
  assertReleaseEvidenceProfile(p.evidence, profile);
  const checked = Date.parse(p.evidence.checkedAt);
  if (checked < challenge.issuedAt || checked > p.issuedAt || releaseRegistrationDigest(p.evidence) !== p.evidenceHash) fail("HQ_RELEASE_PROOF_INVALID");
  const nonce = Buffer.from(challenge.nonce, "base64url"), signature = Buffer.from(proof.signature, "base64url");
  if (nonce.length !== 32 || nonce.toString("base64url") !== challenge.nonce || signature.toString("base64url") !== proof.signature) fail("HQ_RELEASE_PROOF_INVALID");
  try { if (!verify("sha256", releaseVerificationSigningBytes(p), releaseProducerPublicKey(producer.publicKeyPem), signature)) fail("HQ_RELEASE_PROOF_INVALID"); }
  catch { fail("HQ_RELEASE_PROOF_INVALID"); }
  return structuredClone(proof);
}
