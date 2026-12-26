import { canonicalizeJson } from "./deviceSync.js";
import { directoryId } from "./headquartersDirectory.js";
import { validateReleaseFormatDeclarations } from "./headquartersReleaseFormats.js";
import { validateClientFormats } from "./headquartersClientFormats.js";
import { validateAndroidCompiledFormats } from "./headquartersAndroidFormats.js";
import { androidReleaseProductValid, androidReleaseChecksValid, androidPackageIdentityValid } from "./headquartersAndroidRelease.js";
import { validatePayrollBasisPin, payrollBasisPin } from "./headquartersPayrollBasis.js";
import { validateReleaseRegistrationPrincipal, validateReleaseRegistrationReceipt, assertReleaseRegistrationSize,
  releaseRegistrationExact as exact, releaseRegistrationHashValid as hash } from "./headquartersReleaseRegistration.js";

export const RELEASE_CATALOG_PAGE_SIZE = 25;
export const RELEASE_CATALOG_ACTIONS = Object.freeze(["release.catalog.list", "release.catalog.get", "support.release.list", "support.release.history", "support.release.link", "support.release.unlink"]);
export const RELEASE_CATALOG_WRITE_ACTIONS = Object.freeze(["support.release.link", "support.release.unlink"]);
export const releaseCatalogError = (code = "HQ_RELEASE_CATALOG_INVALID") => { throw Object.assign(new Error(code), { code }); };
const fail = releaseCatalogError, invalidResponse = () => fail("HQ_RELEASE_CATALOG_RESPONSE_INVALID");
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const revision = value => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const productValid = p => androidReleaseProductValid(p) || exact(p, ["id", "edition", "platform", "version"]) && p.platform === "windows"
  && ["store", "headquarters"].includes(p.edition) && p.id === (p.edition === "store" ? "bodyconditioner-charting-demo" : "bodyconditioner-headquarters")
  && typeof p.version === "string" && p.version.length > 0 && p.version.length <= 160 && p.version === p.version.trim() && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(p.version);
export const releaseCatalogReferenceValid = r => exact(r, ["releaseId", "storeId", "proofHash", "resultHash"])
  && directoryId(r.releaseId) && directoryId(r.storeId) && hash(r.proofHash) && hash(r.resultHash);
export const releaseCatalogReference = entry => ({ releaseId: entry.releaseId, storeId: entry.storeId, proofHash: entry.proofHash, resultHash: entry.resultHash });
export function validateReleaseCatalogEntry(e) {
  const android = e?.product?.platform === "android";
  const formatsChecked = e?.checks?.formatDeclarations === "passed";
  const clientChecked = e?.checks?.embeddedClientFormats === "passed";
  const androidFormatsChecked = e?.checks?.androidCompiledFormats === "passed";
  const protocolChecked = e?.checks?.windowsInstallerProtocol === "passed";
  const payrollChecked = e?.checks?.payrollBasis === "passed";
  if (!exact(e, ["releaseId", "storeId", "registeredAt", "product", "fileCount", "inventorySha256", "evidenceHash", "proofHash", "resultHash", "producerId", "keyId", "profileId", "checks", ...(android ? ["androidPackage"] : []), ...(formatsChecked ? ["formatDeclarations"] : []), ...(clientChecked ? ["clientFormats"] : []), ...(androidFormatsChecked ? ["androidCompiledFormats"] : []), ...(payrollChecked ? ["payrollBasis"] : [])])
    || !["releaseId", "storeId", "producerId", "keyId", "profileId"].every(key => directoryId(e[key]))
    || !stamp(e.registeredAt) || !productValid(e.product) || !Number.isSafeInteger(e.fileCount) || e.fileCount < 1
    || !["inventorySha256", "evidenceHash", "proofHash", "resultHash"].every(key => hash(e[key]))) invalidResponse();
  const c = e.checks;
  if (android) {
    if (!androidReleaseChecksValid(c) || !androidPackageIdentityValid(e.androidPackage) || e.androidPackage.versionName !== e.product.version || e.fileCount !== 1) invalidResponse();
    try { validateAndroidCompiledFormats(e.androidCompiledFormats); } catch { invalidResponse(); }
    return e;
  }
  if (!exact(c, ["runtimeProbe", "windowsAuthenticode", "androidApkSignature", "installation", "deploymentApproval", "extractionBinding", ...(formatsChecked ? ["formatDeclarations"] : []), ...(clientChecked ? ["embeddedClientFormats"] : []), ...(androidFormatsChecked ? ["androidCompiledFormats"] : []), ...(protocolChecked ? ["windowsInstallerProtocol"] : []), ...(payrollChecked ? ["payrollBasis"] : [])])
    || !["passed", "not_checked"].includes(c.runtimeProbe) || !["passed", "not_checked"].includes(c.windowsAuthenticode)
    || !(e.product.edition === "store" ? ["not_checked", "passed"].includes(c.androidApkSignature) : c.androidApkSignature === "not_applicable")
    || c.installation !== "not_checked" || c.deploymentApproval !== "not_recorded" || !["passed", "not_checked"].includes(c.extractionBinding)) invalidResponse();
  if (protocolChecked && (e.product.edition !== "store" || c.windowsAuthenticode !== "passed" || c.extractionBinding !== "passed")) invalidResponse();
  if (formatsChecked) {
    if (c.extractionBinding !== "passed") invalidResponse();
    try { validateReleaseFormatDeclarations(e.formatDeclarations, e.product.edition); } catch { invalidResponse(); }
  }
  if (clientChecked) {
    if (!formatsChecked) invalidResponse();
    try { validateClientFormats(e.clientFormats); } catch { invalidResponse(); }
    if (["deviceSync", "customerWorkspace"].some(key => e.clientFormats[key] !== e.formatDeclarations[key])) invalidResponse();
  }
  if (androidFormatsChecked) {
    if (e.product.edition !== "store" || c.androidApkSignature !== "passed" || c.extractionBinding !== "passed") invalidResponse();
    try { validateAndroidCompiledFormats(e.androidCompiledFormats); } catch { invalidResponse(); }
  }
  if (payrollChecked) {
    try { validatePayrollBasisPin(e.payrollBasis); } catch { invalidResponse(); }
  }
  return e;
}
export function buildReleaseCatalogEntry(receipt, resultHash) {
  validateReleaseRegistrationReceipt(receipt);
  const e = receipt.evidence, a = receipt.attestation;
  const android = e.product.platform === "android", inventory = android ? e.artifact : e.extractedPackage;
  return validateReleaseCatalogEntry({ releaseId: receipt.releaseId, storeId: receipt.storeId, registeredAt: receipt.registeredAt,
    product: structuredClone(e.product), fileCount: inventory.files.length, inventorySha256: inventory.inventorySha256,
    evidenceHash: receipt.evidenceHash, proofHash: a.proofHash, resultHash, producerId: a.producerId, keyId: a.keyId, profileId: a.profileId,
    checks: structuredClone(e.checks), ...(android ? { androidPackage: structuredClone(e.packageVerification.identity) } : {}), ...(e.checks.formatDeclarations === "passed" ? { formatDeclarations: structuredClone(e.formatDeclarationVerification.declarations) } : {}),
    ...(e.checks.embeddedClientFormats === "passed" ? { clientFormats: structuredClone(e.embeddedClientFormatVerification.report.formats) } : {}),
    ...(e.checks.androidCompiledFormats === "passed" ? { androidCompiledFormats: structuredClone(e.androidCompiledFormatVerification.formats) } : {}),
    ...(e.checks.payrollBasis === "passed" ? { payrollBasis: payrollBasisPin(e.payrollBasisVerification.manifest) } : {}) });
}
export function validateReleaseCatalogRequest(r) {
  const fields = { "release.catalog.list": ["cursor"], "release.catalog.get": ["releaseId"], "support.release.list": ["ticketId", "cursor"],
    "support.release.history": ["ticketId", "beforeRevision"], "support.release.link": ["ticketId", "operationId", "expectedRevision", "release"],
    "support.release.unlink": ["ticketId", "operationId", "expectedRevision", "release"] };
  if (!Object.hasOwn(fields, r?.action ?? "") || !exact(r, ["action", "storeId", ...fields[r.action]]) || !directoryId(r.storeId)) fail();
  for (const key of ["ticketId", "releaseId", "operationId"]) if (key in r && !directoryId(r[key])) fail();
  if ("cursor" in r && r.cursor !== null && !directoryId(r.cursor) || "beforeRevision" in r && r.beforeRevision !== null && (!revision(r.beforeRevision) || r.beforeRevision === 0)
    || "expectedRevision" in r && (!revision(r.expectedRevision) || r.expectedRevision === Number.MAX_SAFE_INTEGER - 1)
    || "release" in r && !releaseCatalogReferenceValid(r.release)) fail();
  assertReleaseRegistrationSize(r); return r;
}
export function validateReleaseLinkReceipt(r) {
  if (!exact(r, ["organizationId", "type", "storeId", "ticketId", "operationId", "revision", "at", "actor", "pc", "capacity", "release"])
    || !["organizationId", "storeId", "ticketId", "operationId"].every(key => directoryId(r[key])) || !["linked", "unlinked"].includes(r.type)
    || !revision(r.revision) || r.revision === 0 || !stamp(r.at) || r.capacity !== "headquarters" || !releaseCatalogReferenceValid(r.release)) invalidResponse();
  validateReleaseRegistrationPrincipal({ organizationId: r.organizationId, storeId: r.storeId, effectiveRole: "hq", actor: r.actor, pc: r.pc });
  return r;
}
export function validateReleaseCatalogResponse(request, result) {
  validateReleaseCatalogRequest(request);
  if (request.action === "release.catalog.list") {
    if (!exact(result, ["items", "nextCursor"]) || !Array.isArray(result.items) || result.items.length > RELEASE_CATALOG_PAGE_SIZE) invalidResponse();
    let previous = request.cursor;
    for (const entry of result.items) { validateReleaseCatalogEntry(entry); if (previous !== null && entry.releaseId <= previous) invalidResponse(); previous = entry.releaseId; }
    if (result.nextCursor !== null && (result.items.length !== RELEASE_CATALOG_PAGE_SIZE || result.nextCursor !== previous)) invalidResponse();
  } else if (request.action === "release.catalog.get") {
    if (!exact(result, ["entry", "registration", "currentTrust"]) || !exact(result.registration, ["acknowledged", "operationId", "receipt"])
      || result.registration.acknowledged !== true) invalidResponse();
    const entry = validateReleaseCatalogEntry(result.entry), r = validateReleaseRegistrationReceipt(result.registration.receipt), trust = result.currentTrust;
    if (entry.releaseId !== request.releaseId || r.operationId !== result.registration.operationId
      || !equal(entry, buildReleaseCatalogEntry(r, entry.resultHash))
      || !exact(trust, ["status", "reason"]) || (trust.status === "trusted" ? trust.reason !== null
        : trust.status !== "unavailable" || !["configuration_missing_or_changed", "signature_no_longer_verifies"].includes(trust.reason))) invalidResponse();
  } else if (request.action === "support.release.list" || request.action === "support.release.history") {
    const history = request.action === "support.release.history", itemsKey = history ? "events" : "items", cursorKey = history ? "nextBeforeRevision" : "nextCursor";
    if (!exact(result, ["storeId", "ticketId", "revision", itemsKey, cursorKey]) || result.storeId !== request.storeId || result.ticketId !== request.ticketId
      || !revision(result.revision) || !Array.isArray(result[itemsKey]) || result[itemsKey].length > RELEASE_CATALOG_PAGE_SIZE) invalidResponse();
    let previous = history ? request.beforeRevision ?? Infinity : request.cursor;
    for (const item of result[itemsKey]) {
      if (history) {
        validateReleaseLinkReceipt(item);
        if (item.storeId !== request.storeId || item.ticketId !== request.ticketId || item.revision > result.revision || item.revision >= previous) invalidResponse();
        previous = item.revision;
      } else {
        if (!releaseCatalogReferenceValid(item) || previous !== null && item.releaseId <= previous) invalidResponse(); previous = item.releaseId;
      }
    }
    if (result[cursorKey] !== null && (result[itemsKey].length !== RELEASE_CATALOG_PAGE_SIZE || result[cursorKey] !== previous)) invalidResponse();
  } else {
    if (!exact(result, ["acknowledged", "operationId", "receipt"]) || result.acknowledged !== true || result.operationId !== request.operationId) invalidResponse();
    const receipt = validateReleaseLinkReceipt(result.receipt);
    if (receipt.operationId !== request.operationId || receipt.storeId !== request.storeId || receipt.ticketId !== request.ticketId
      || receipt.revision !== request.expectedRevision + 1 || receipt.type !== (request.action === "support.release.link" ? "linked" : "unlinked")
      || !equal(receipt.release, request.release)) invalidResponse();
  }
  // Linked/unlinked never implies notification, installation, deployment
  // approval or resolution. The ticket's own revision and states are separate.
  assertReleaseRegistrationSize(result); return result;
}
