import { directoryId } from "./headquartersDirectory.js";
import { releaseCatalogReferenceValid } from "./headquartersReleaseCatalog.js";
import { releaseRegistrationExact as exact, releaseRegistrationHashValid as hash, assertReleaseRegistrationSize } from "./headquartersReleaseRegistration.js";
import { releaseEvidencePathValid, releaseEvidenceWindowsVerificationValid, releaseEvidenceNsisVerificationValid, releaseEvidenceInstallationProtocolValid } from "./headquartersReleaseEvidence.js";
import { dailyCloseTextHash } from "./dailyCloseSourceBasis.js";
import { canonicalizeJson } from "./deviceSync.js";
import { validateReleaseFormatDeclarations } from "./headquartersReleaseFormats.js";
import { validateClientFormats } from "./headquartersClientFormats.js";
import { STAFF_PAYROLL_BASIS_ASSET, validateInstalledPayrollBasisVerification } from "./headquartersPayrollBasis.js";

export const RELEASE_INSTALLATION_EVIDENCE_SCHEMA = "BC-HQ-RELEASE-INSTALL-EVIDENCE-1";
export const RELEASE_INSTALLATION_EVIDENCE_SEMANTICS = Object.freeze({ purpose: "registered_installation_evidence_only",
  installationApproval: "not_recorded", currentWindowsSignature: "not_checked", installation: "not_checked" });
const fail = () => { throw Object.assign(new Error("HQ_RELEASE_INSTALL_EVIDENCE_INVALID"), { code: "HQ_RELEASE_INSTALL_EVIDENCE_INVALID" }); };
const pathValid = value => releaseEvidencePathValid(value) && value.split("/").every(part => part === part.trim()
  && !/[<>"|?*]/u.test(part) && !/[. ]$/u.test(part) && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part));
const fileValid = value => exact(value, ["path", "bytes", "sha256"]) && pathValid(value.path)
  && Number.isSafeInteger(value.bytes) && value.bytes >= 0 && hash(value.sha256);

// Public registered facts only. Neither a current OS trust check nor authority
// to install is conveyed by this response, including its historical signature.
export function validateReleaseInstallationEvidence(request, value) {
  const formats = Object.hasOwn(value ?? {}, "formatDeclarations"), client = Object.hasOwn(value ?? {}, "clientFormats");
  const payroll = Object.hasOwn(value ?? {}, "payrollBasisVerification");
  if (request?.action !== "release.transfer.installEvidence"
    || !exact(request, ["action", "storeId", "requestId", "transferId", "receiveId", "jobId"])
    || !["storeId", "requestId", "transferId", "receiveId", "jobId"].every(key => directoryId(request[key]))
    || !exact(value, ["schema", "organizationId", "storeId", "requestId", "transferId", "receiveId", "jobId", "observedAt", "registration", "product",
      "installerFile", "expectedSignerSha256", "installedRelativeFiles", "inventorySha256", "signatureVerification", "extractionVerification", "semantics", ...(Object.hasOwn(value ?? {}, "installationProtocol") ? ["installationProtocol"] : []),
      ...(formats ? ["formatDeclarations"] : []), ...(client ? ["clientFormats"] : []), ...(payroll ? ["payrollBasisVerification"] : [])])
    || value.schema !== RELEASE_INSTALLATION_EVIDENCE_SCHEMA || !directoryId(value.organizationId)
    || ["storeId", "requestId", "transferId", "receiveId", "jobId"].some(key => value[key] !== request[key])
    || typeof value.observedAt !== "string" || !Number.isFinite(Date.parse(value.observedAt)) || new Date(value.observedAt).toISOString() !== value.observedAt
    || !releaseCatalogReferenceValid(value.registration) || !exact(value.product, ["id", "edition", "platform", "version"])
    || value.product.id !== "bodyconditioner-charting-demo" || value.product.edition !== "store" || value.product.platform !== "windows"
    || typeof value.product.version !== "string" || !value.product.version || value.product.version.length > 160
    || value.product.version !== value.product.version.trim() || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(value.product.version)
    || !fileValid(value.installerFile) || value.installerFile.bytes < 1 || value.installerFile.path.includes("/") || !/\.exe$/iu.test(value.installerFile.path)
    || !hash(value.expectedSignerSha256) || !hash(value.inventorySha256)
    || !Array.isArray(value.installedRelativeFiles) || !value.installedRelativeFiles.length
    || canonicalizeJson(value.semantics) !== canonicalizeJson(RELEASE_INSTALLATION_EVIDENCE_SEMANTICS)) fail();
  const names = new Set(); let previous = null;
  if (Object.hasOwn(value, "installationProtocol") && !releaseEvidenceInstallationProtocolValid(value.installationProtocol, value.installerFile)) fail();
  // Preserve older inspection responses, but never invent absent format facts.
  // These are registered candidate facts; current app/data checks remain local.
  try {
    if (formats) validateReleaseFormatDeclarations(value.formatDeclarations, "store");
    if (client) {
      validateClientFormats(value.clientFormats);
      if (!formats || ["deviceSync", "customerWorkspace"].some(key => value.clientFormats[key] !== value.formatDeclarations[key])) fail();
    }
  } catch { fail(); }
  for (const file of value.installedRelativeFiles) {
    if (!fileValid(file) || previous !== null && file.path <= previous || names.has(file.path.toLowerCase())) fail();
    names.add(file.path.toLowerCase()); previous = file.path;
  }
  if (!payroll && value.installedRelativeFiles.some(file => file.path === `paired-hub/${STAFF_PAYROLL_BASIS_ASSET}`)) fail();
  if (payroll) {
    try { validateInstalledPayrollBasisVerification(value.payrollBasisVerification, value.product, value.installedRelativeFiles); } catch { fail(); }
  }
  // Registration inventories use ordered JSON, not canonical proof JSON.
  const files = value.installedRelativeFiles.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }));
  if (dailyCloseTextHash(JSON.stringify(files)) !== value.inventorySha256
    || !releaseEvidenceWindowsVerificationValid(value.signatureVerification, value.installerFile)
    || value.signatureVerification.verifiedSignerSha256 !== value.expectedSignerSha256
    || !releaseEvidenceNsisVerificationValid(value.extractionVerification, value.installerFile, { files, inventorySha256: value.inventorySha256 })) fail();
  assertReleaseRegistrationSize(value); return value;
}
