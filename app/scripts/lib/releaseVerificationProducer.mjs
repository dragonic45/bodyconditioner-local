import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import path from "node:path";
import { verifyIntegratedPackage, verifyHeadquartersPackage } from "./releaseVerification.mjs";
import { validateAndroidApkTools } from "./androidApkVerification.mjs";
import { validateWindowsAuthenticodeTools } from "./windowsAuthenticodeVerification.mjs";
import { validateNsisExtractionTools } from "./nsisExtractionVerification.mjs";
import { validateAndroidCompiledFormatTools } from "./androidCompiledFormats.mjs";
import { verifyStandaloneAndroidApk } from "./androidReleaseVerification.mjs";
import { validateAndroidPackageTools } from "./androidPackageVerification.mjs";
import { validateManagedInstallerConfiguration } from "./windowsInstallerProtocol.mjs";
import { RELEASE_VERIFICATION_PROOF_SCHEMA, RELEASE_VERIFICATION_PURPOSE, validateReleaseVerificationChallenge, validateReleaseVerificationProof,
  validateReleaseRegistrationRequest, releaseRegistrationExact as exact, releaseRegistrationError as fail } from "../../src/domain/headquartersReleaseRegistration.js";
import { validateTrustedReleaseProducers, assertReleaseChallengeTrust, assertReleaseEvidenceProfile,
  releaseVerificationSigningBytes, releaseRegistrationDigest, releaseProducerPublicKey } from "../../server/headquarters/releaseVerificationProof.js";

// Called only by a managed executor with protected, fixed configuration. Its
// software signature is not hardware attestation. Neither a browser request
// nor candidate metadata can select the private key or comparison baseline.
// toolFingerprintSha256 covers the file-verifier inputs listed in evidence, not a
// remote measurement of this producer. The configured executor and dedicated
// purpose key remain a separate administrative trust boundary.
export function createReleaseVerificationProducer(configuration) {
  if (!exact(configuration, ["producerId", "keyId", "organizationId", "audienceId", "publicKeyPem", "privateKeyPem", "profiles"])
    || !Array.isArray(configuration.profiles) || !configuration.profiles.length) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
  const local = structuredClone(configuration), publicProfiles = [];
  for (const item of local.profiles) {
    const standaloneAndroid = item.profile?.product?.platform === "android";
    const apkRequired = !!item.profile && Object.hasOwn(item.profile, "androidApkVerification");
    const windowsRequired = !!item.profile && Object.hasOwn(item.profile, "windowsAuthenticodeVerification");
    const nsisRequired = !!item.profile && Object.hasOwn(item.profile, "nsisExtractionVerification");
    const protocolRequired = !!item.profile && Object.hasOwn(item.profile, "windowsInstallerProtocol");
    const androidFormatsRequired = !!item.profile && Object.hasOwn(item.profile, "androidCompiledFormats");
    if (!exact(item, ["profile", "projectRoot", "trustedNode", ...(apkRequired ? ["androidTools"] : []), ...(standaloneAndroid ? ["androidPackageTools"] : []), ...(windowsRequired ? ["windowsTools"] : []), ...(nsisRequired ? ["nsisTools"] : []), ...(androidFormatsRequired ? ["androidFormatTools"] : []), ...(protocolRequired ? ["windowsInstallerBuild"] : [])]) || typeof item.projectRoot !== "string" || !path.isAbsolute(item.projectRoot)
      || item.trustedNode !== null && (typeof item.trustedNode !== "string" || !path.isAbsolute(item.trustedNode))) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
    if (item.profile?.product?.edition === "headquarters" && item.trustedNode === null) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
    if (protocolRequired) {
      try { validateManagedInstallerConfiguration(item.windowsInstallerBuild); } catch { fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); }
      if (path.resolve(item.windowsInstallerBuild.projectRoot) !== path.resolve(item.projectRoot)) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
      if (item.windowsInstallerBuild.expectedGeneratedScriptSha256 !== item.profile.windowsInstallerProtocol.generatedScriptSha256) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
    }
    if (apkRequired) {
      if (!exact(item.androidTools, ["javaPath", "apksignerPath"])) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
      try { validateAndroidApkTools({ ...item.androidTools, ...item.profile.androidApkVerification }); }
      catch { fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); }
    }
    if (standaloneAndroid) {
      if (!exact(item.androidPackageTools, ["aaptPath"]) || item.trustedNode !== null) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
      try { validateAndroidPackageTools({ ...item.androidPackageTools, ...item.profile.androidPackageVerification }); }
      catch { fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); }
    }
    if (windowsRequired) {
      if (!exact(item.windowsTools, ["powershellPath"])) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
      try { validateWindowsAuthenticodeTools({ ...item.windowsTools, powershellSha256: item.profile.windowsAuthenticodeVerification.powershellSha256 }); }
      catch { fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); }
    }
    if (nsisRequired) {
      if (!exact(item.nsisTools, ["sevenZipPath"])) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
      try { validateNsisExtractionTools({ ...item.nsisTools, ...item.profile.nsisExtractionVerification }); }
      catch { fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); }
    }
    if (androidFormatsRequired) {
      if ((!standaloneAndroid && !nsisRequired) || !apkRequired || !exact(item.androidFormatTools, standaloneAndroid ? ["dexdumpPath", "sevenZipPath"] : ["dexdumpPath"])) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
      try { validateAndroidCompiledFormatTools({ ...item.androidFormatTools, ...item.nsisTools, ...(standaloneAndroid ? {
        sevenZipSha256: item.profile.androidCompiledFormats.sevenZipSha256, sevenZipLibrarySha256: item.profile.androidCompiledFormats.sevenZipLibrarySha256,
      } : item.profile.nsisExtractionVerification),
        dexdumpSha256: item.profile.androidCompiledFormats.dexdumpSha256 }); }
      catch { fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); }
    }
    publicProfiles.push(item.profile);
  }
  const trusted = validateTrustedReleaseProducers([{ producerId: local.producerId, keyId: local.keyId, organizationId: local.organizationId,
    audienceId: local.audienceId, publicKeyPem: local.publicKeyPem, profiles: publicProfiles }]);
  let privateKey;
  try {
    privateKey = createPrivateKey(local.privateKeyPem);
    if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
      || !createPublicKey(privateKey).export({ type: "spki", format: "der" }).equals(releaseProducerPublicKey(local.publicKeyPem).export({ type: "spki", format: "der" }))) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
  } catch { fail("HQ_RELEASE_PRODUCER_UNTRUSTED"); }
  // No external evidence JSON, verifier callback or success flag is accepted.
  return async input => {
    if (!exact(input, ["challenge", "packageRoot", "installerFile"]) || typeof input.packageRoot !== "string" || !path.isAbsolute(input.packageRoot)
      || input.installerFile !== null && (typeof input.installerFile !== "string" || !path.isAbsolute(input.installerFile))) fail();
    const challenge = structuredClone(validateReleaseVerificationChallenge(input.challenge));
    if (challenge.organizationId !== local.organizationId || challenge.producerId !== local.producerId) fail("HQ_RELEASE_PRODUCER_UNTRUSTED");
    const { profile } = assertReleaseChallengeTrust(challenge, { trustedProducers: trusted, audienceId: local.audienceId });
    const at = Date.now(); if (at < challenge.issuedAt || at >= challenge.expiresAt) fail("HQ_RELEASE_CHALLENGE_EXPIRED");
    const selected = local.profiles.find(value => value.profile.profileId === profile.profileId);
    const standaloneAndroid = profile.product.platform === "android";
    const options = { projectRoot: selected.projectRoot, probe: profile.probe, installerFile: input.installerFile };
    if (profile.androidApkVerification) options.androidApkVerification = { ...selected.androidTools, ...profile.androidApkVerification };
    if (standaloneAndroid) options.androidPackageVerification = { ...selected.androidPackageTools, ...profile.androidPackageVerification };
    if (profile.windowsAuthenticodeVerification) options.windowsAuthenticodeVerification = { ...selected.windowsTools,
      powershellSha256: profile.windowsAuthenticodeVerification.powershellSha256, expectedSignerSha256: profile.windowsAuthenticodeVerification.signerSha256 };
    if (profile.nsisExtractionVerification) options.nsisExtractionVerification = { ...selected.nsisTools, ...profile.nsisExtractionVerification };
    if (profile.windowsInstallerProtocol) options.windowsInstallerBuild = { configuration: selected.windowsInstallerBuild, profile: profile.windowsInstallerProtocol };
    if (Object.hasOwn(profile, "formatDeclarations")) options.formatDeclarations = structuredClone(profile.formatDeclarations);
    if (Object.hasOwn(profile, "clientFormats")) options.clientFormats = structuredClone(profile.clientFormats);
    if (Object.hasOwn(profile, "payrollBasis")) options.payrollBasis = structuredClone(profile.payrollBasis);
    if (Object.hasOwn(profile, "androidCompiledFormats")) options.androidCompiledFormats = {
      formats: structuredClone(profile.androidCompiledFormats.formats), tools: { ...selected.androidFormatTools, ...selected.nsisTools,
        ...(standaloneAndroid ? { sevenZipSha256: profile.androidCompiledFormats.sevenZipSha256,
          sevenZipLibrarySha256: profile.androidCompiledFormats.sevenZipLibrarySha256 } : profile.nsisExtractionVerification), dexdumpSha256: profile.androidCompiledFormats.dexdumpSha256 } };
    let result;
    try {
      result = standaloneAndroid ? await verifyStandaloneAndroidApk(input.packageRoot, options) : profile.product.edition === "headquarters"
        ? await verifyHeadquartersPackage(input.packageRoot, { ...options, trustedNode: selected.trustedNode })
        : await verifyIntegratedPackage(input.packageRoot, options);
    } catch { fail("HQ_RELEASE_VERIFICATION_FAILED"); }
    const evidence = structuredClone(assertReleaseEvidenceProfile(result.releaseEvidence, profile)), issuedAt = Date.now();
    if (issuedAt >= challenge.expiresAt || Date.parse(evidence.checkedAt) < challenge.issuedAt || Date.parse(evidence.checkedAt) > issuedAt) fail("HQ_RELEASE_CHALLENGE_EXPIRED");
    const payload = { schema: RELEASE_VERIFICATION_PROOF_SCHEMA, purpose: RELEASE_VERIFICATION_PURPOSE, challenge, evidence,
      evidenceHash: releaseRegistrationDigest(evidence), issuedAt };
    const proof = validateReleaseVerificationProof({ payload, signature: sign("sha256", releaseVerificationSigningBytes(payload), privateKey).toString("base64url") });
    // Enforce the existing request boundary before handing a result to the PC.
    validateReleaseRegistrationRequest({ action: "release.registration.submit", storeId: challenge.storeId, operationId: challenge.operationId,
      releaseId: challenge.releaseId, proof });
    return proof;
  };
}
