// A structural contract for local facts, not remote producer authentication,
// publisher signature trust, installation acceptance or deployment approval.
import { validateReleaseFormatVerification } from "./headquartersReleaseFormats.js";
import { validateEmbeddedClientFormatVerification } from "./headquartersClientFormats.js";
import { validateAndroidCompiledFormatVerification } from "./headquartersAndroidFormats.js";
import { ANDROID_RELEASE_EVIDENCE_SCHEMA, validateAndroidReleaseEvidence } from "./headquartersAndroidRelease.js";
import { STAFF_PAYROLL_BASIS_ASSET, validatePayrollBasisVerification } from "./headquartersPayrollBasis.js";
export const RELEASE_EVIDENCE_SCHEMA = "BC-HQ-RELEASE-EVIDENCE-1";
const exact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).sort().join() === [...keys].sort().join();
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const text = value => typeof value === "string" && value.length > 0 && value.length <= 160 && value === value.trim()
  && !/[\u0000-\u001f\u007f]/u.test(value);
export const releaseEvidencePathValid = value => typeof value === "string" && value.length > 0 && value.length <= 2048
  && !/[\\:\u0000-\u001f\u007f]/u.test(value) && !value.startsWith("/")
  && value.split("/").every(part => part && part !== "." && part !== "..");
const file = value => exact(value, ["path", "bytes", "sha256"]) && releaseEvidencePathValid(value.path)
  && Number.isSafeInteger(value.bytes) && value.bytes >= 0 && hash(value.sha256);
const ordered = (values, field) => Array.isArray(values) && values.every((value, index) => index === 0 || values[index - 1][field] < value[field]);
const paths = values => Array.isArray(values) && values.every((value, index) => releaseEvidencePathValid(value) && (index === 0 || values[index - 1] < value));
const fail = () => { throw Object.assign(new Error("HQ_RELEASE_EVIDENCE_INVALID"), { code: "HQ_RELEASE_EVIDENCE_INVALID" }); };
export function releaseEvidenceApkVerificationValid(value, android) {
  const tool = item => exact(item, ["bytes", "sha256"]) && Number.isSafeInteger(item.bytes) && item.bytes > 0 && hash(item.sha256);
  return exact(value, ["method", "signerCount", "apkSha256", "verifiedSignerSha256", "tools"])
    && value.method === "apksigner_verify" && value.signerCount === 1 && hash(value.apkSha256) && hash(value.verifiedSignerSha256)
    && value.apkSha256 === android.sha256 && value.verifiedSignerSha256 === android.declaredSignerSha256
    && exact(value.tools, ["java", "apksigner"]) && tool(value.tools.java) && tool(value.tools.apksigner);
}
export function releaseEvidenceWindowsVerificationValid(value, installer) {
  const tool = item => exact(item, ["bytes", "sha256"]) && Number.isSafeInteger(item.bytes) && item.bytes > 0 && hash(item.sha256);
  return !!installer && exact(value, ["method", "fileSha256", "verifiedSignerSha256", "signatureType", "trustStatus", "tools"])
    && value.method === "windows_authenticode" && value.signatureType === "authenticode" && value.trustStatus === "valid"
    && hash(value.fileSha256) && value.fileSha256 === installer.sha256 && hash(value.verifiedSignerSha256)
    && exact(value.tools, ["powershell", "script"]) && tool(value.tools.powershell) && tool(value.tools.script);
}
export function releaseEvidenceNsisVerificationValid(value, installer, extracted) {
  const tool = item => exact(item, ["bytes", "sha256"]) && Number.isSafeInteger(item.bytes) && item.bytes > 0 && hash(item.sha256);
  return !!installer && exact(value, ["method", "installerSha256", "inventorySha256", "fileCount", "tools"])
    && value.method === "nsis_extract_compare" && value.installerSha256 === installer.sha256
    && value.inventorySha256 === extracted.inventorySha256 && value.fileCount === extracted.files.length
    && exact(value.tools, ["sevenZip", "library"]) && tool(value.tools.sevenZip) && tool(value.tools.library);
}
export function releaseEvidenceInstallationProtocolValid(value, installer) {
  return !!installer && exact(value, ["protocol", "option", "installerSha256", "hookSha256", "templateSha256", "generatedScriptSha256", "buildBindingSha256", "makensisSha256"])
    && value.protocol === "BC-WINDOWS-CONTROLLED-UPDATE-1" && value.option === "/BC-CONTROLLED-UPDATE-v1"
    && value.installerSha256 === installer.sha256
    && ["installerSha256", "hookSha256", "templateSha256", "generatedScriptSha256", "buildBindingSha256", "makensisSha256"].every(key => hash(value[key]));
}
export function validateHeadquartersReleaseEvidence(value) {
  if (value?.schema === ANDROID_RELEASE_EVIDENCE_SCHEMA) return validateAndroidReleaseEvidence(value);
  const windowsChecked = value?.checks?.windowsAuthenticode === "passed";
  const nsisChecked = value?.checks?.extractionBinding === "passed";
  const protocolChecked = value?.checks?.windowsInstallerProtocol === "passed";
  const formatsChecked = value?.checks?.formatDeclarations === "passed";
  const clientChecked = value?.checks?.embeddedClientFormats === "passed";
  const androidFormatsChecked = value?.checks?.androidCompiledFormats === "passed";
  const payrollChecked = value?.checks?.payrollBasis === "passed";
  if (!exact(value, ["schema", "provenance", "checkedAt", "product", "extractedPackage", "installerFile", "comparison", "tool", "checks", "embeddedAndroid",
    ...(windowsChecked ? ["windowsAuthenticodeVerification"] : []), ...(nsisChecked ? ["nsisExtractionVerification"] : []),
    ...(formatsChecked ? ["formatDeclarationVerification"] : []), ...(clientChecked ? ["embeddedClientFormatVerification"] : []),
    ...(androidFormatsChecked ? ["androidCompiledFormatVerification"] : []), ...(protocolChecked ? ["installationProtocol"] : []),
    ...(payrollChecked ? ["payrollBasisVerification"] : [])])
    || value.schema !== RELEASE_EVIDENCE_SCHEMA || !exact(value.provenance, ["kind", "remoteAttestation"])
    || value.provenance.kind !== "local_file_verification" || value.provenance.remoteAttestation !== "not_provided") fail();
  const date = new Date(value.checkedAt);
  if (typeof value.checkedAt !== "string" || !Number.isFinite(date.getTime()) || date.toISOString() !== value.checkedAt) fail();
  const product = value.product;
  if (!exact(product, ["id", "edition", "platform", "version"]) || product.platform !== "windows" || !text(product.version)
    || !["store", "headquarters"].includes(product.edition)
    || product.id !== (product.edition === "store" ? "bodyconditioner-charting-demo" : "bodyconditioner-headquarters")) fail();
  const extracted = value.extractedPackage;
  if (!exact(extracted, ["kind", "files", "inventorySha256"]) || extracted.kind !== "extracted_directory"
    || !ordered(extracted.files, "path") || !extracted.files.length || !extracted.files.every(file) || !hash(extracted.inventorySha256)) fail();
  if (value.installerFile !== null && (!file(value.installerFile) || value.installerFile.path.includes("/"))) fail();
  const comparison = value.comparison;
  if (!exact(comparison, ["status", "comparedPaths", "uncomparedPaths", "baselines", "baselineSha256"])
    || comparison.status !== "passed" || !paths(comparison.comparedPaths) || !comparison.comparedPaths.length || !paths(comparison.uncomparedPaths)
    || !Array.isArray(comparison.baselines) || !comparison.baselines.length || !hash(comparison.baselineSha256)) fail();
  if (JSON.stringify([...comparison.comparedPaths, ...comparison.uncomparedPaths].sort()) !== JSON.stringify(extracted.files.map(item => item.path))) fail();
  let prior = "";
  for (const baseline of comparison.baselines) {
    if (!exact(baseline, ["source", "path", "bytes", "sha256"]) || !["project", "trusted_node", "approved_addons"].includes(baseline.source)
      || !file({ path: baseline.path, bytes: baseline.bytes, sha256: baseline.sha256 })) fail();
    const key = `${baseline.source}/${baseline.path}`; if (key <= prior) fail(); prior = key;
  }
  const tool = value.tool;
  if (!exact(tool, ["nodeVersion", "files", "fingerprintSha256"]) || !text(tool.nodeVersion) || !ordered(tool.files, "path")
    || !tool.files.length || !tool.files.every(file) || !hash(tool.fingerprintSha256)) fail();
  const checks = value.checks;
  if (!exact(checks, ["runtimeProbe", "windowsAuthenticode", "androidApkSignature", "installation", "deploymentApproval", "extractionBinding", ...(formatsChecked ? ["formatDeclarations"] : []), ...(clientChecked ? ["embeddedClientFormats"] : []), ...(androidFormatsChecked ? ["androidCompiledFormats"] : []), ...(protocolChecked ? ["windowsInstallerProtocol"] : []), ...(payrollChecked ? ["payrollBasis"] : [])])
    || !["passed", "not_checked"].includes(checks.runtimeProbe) || !["passed", "not_checked"].includes(checks.windowsAuthenticode)
    || !(product.edition === "store" ? ["not_checked", "passed"].includes(checks.androidApkSignature) : checks.androidApkSignature === "not_applicable")
    || checks.installation !== "not_checked" || checks.deploymentApproval !== "not_recorded" || !["passed", "not_checked"].includes(checks.extractionBinding)) fail();
  if (windowsChecked && !releaseEvidenceWindowsVerificationValid(value.windowsAuthenticodeVerification, value.installerFile)) fail();
  if (nsisChecked && !releaseEvidenceNsisVerificationValid(value.nsisExtractionVerification, value.installerFile, extracted)) fail();
  if (protocolChecked && (!windowsChecked || !nsisChecked || product.edition !== "store" || !releaseEvidenceInstallationProtocolValid(value.installationProtocol, value.installerFile))) fail();
  if (formatsChecked) {
    if (!nsisChecked) fail();
    try { validateReleaseFormatVerification(value.formatDeclarationVerification, product.edition, value); } catch { fail(); }
  }
  if (clientChecked) {
    try { validateEmbeddedClientFormatVerification(value.embeddedClientFormatVerification, value); } catch { fail(); }
  }
  if (product.edition === "headquarters") { if (value.embeddedAndroid !== null) fail(); }
  else {
    const android = value.embeddedAndroid;
    const signatureChecked = checks.androidApkSignature === "passed";
    if (!exact(android, ["packageId", "versionName", "versionCode", "abi", "bytes", "sha256", "declaredSignerSha256", ...(signatureChecked ? ["signatureVerification"] : [])])
      || !text(android.packageId) || !text(android.versionName) || !Number.isSafeInteger(android.versionCode) || android.versionCode < 1
      || !Array.isArray(android.abi) || !android.abi.length || android.abi.some(abi => !text(abi))
      || !Number.isSafeInteger(android.bytes) || android.bytes < 1 || !hash(android.sha256) || !hash(android.declaredSignerSha256)) fail();
    if (signatureChecked && !releaseEvidenceApkVerificationValid(android.signatureVerification, android)) fail();
  }
  if (androidFormatsChecked) {
    try { validateAndroidCompiledFormatVerification(value.androidCompiledFormatVerification, value); } catch { fail(); }
  }
  if (!payrollChecked && extracted.files.some(file => file.path === `${product.edition === "store" ? "paired-hub" : "resources/headquarters"}/${STAFF_PAYROLL_BASIS_ASSET}`)) fail();
  if (payrollChecked) {
    try { validatePayrollBasisVerification(value.payrollBasisVerification, value); } catch { fail(); }
  }
  return value;
}
