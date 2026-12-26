// Read-only program-update evidence. This contract never installs rules or
// accepts rates, employee facts or remotely supplied arithmetic.
import { canonicalizeJson } from "./deviceSync.js";
import { dailyCloseTextHash } from "./dailyCloseSourceBasis.js";
export const STAFF_PAYROLL_BASIS_ASSET = "staff-payroll-basis.json";
export const STAFF_PAYROLL_BASIS_SOURCE_PATHS = Object.freeze([
  "src/domain/staffPayrollBasisCatalog.js", "src/domain/staffWithholding.js",
  "src/domain/staffWithholdingTable.js", "src/domain/staffBonusWithholding.js",
  "src/domain/staffBonusPeriods.js", "src/domain/staffSocialInsurance.js",
  "src/domain/staffSocialInsuranceRules.js",
]);
const exact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).sort().join() === [...keys].sort().join();
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const text = value => typeof value === "string" && value.length > 0 && value.length <= 2048 && value === value.trim()
  && !/[\u0000-\u001f\u007f]/u.test(value);
const date = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const periodValue = value => value === null || date(value) || typeof value === "string" && /^\d{4}-(?:0[1-9]|1[0-2])$/u.test(value);
const period = value => exact(value, ["basis", "from", "until", "endBoundary"]) && text(value.basis)
  && periodValue(value.from) && periodValue(value.until)
  && ["exclusive", "inclusive", "inherited_from_dependency", "not_defined_in_bundled_rule"].includes(value.endBoundary);
const fail = () => { throw Object.assign(new Error("HQ_RELEASE_PAYROLL_BASIS_INVALID"), { code: "HQ_RELEASE_PAYROLL_BASIS_INVALID" }); };
export function validatePayrollBasisPin(value) {
  if (!exact(value, ["manifestSha256", "catalogSha256", "codeSetSha256"]) || !Object.values(value).every(hash)) fail();
  return value;
}
export function payrollBasisPin(manifest) {
  return validatePayrollBasisPin({ manifestSha256: manifest.manifestSha256,
    catalogSha256: manifest.catalog.catalogSha256, codeSetSha256: manifest.codeSetSha256 });
}
// Canonical wire ordering must not change the byte identity of the asset.
export const payrollBasisReleaseText = manifest => `${canonicalizeJson(manifest)}\n`;
export function validatePayrollBasisManifest(value) {
  if (!exact(value, ["schema", "purpose", "catalog", "codeHashScope", "codeFiles", "codeSetSha256", "authoritativeUpdatePackage", "manifestSha256"])
    || value.schema !== "BC-STAFF-PAYROLL-BASIS-MANIFEST-1" || value.purpose !== "local_bundled_basis_inspection"
    || value.codeHashScope !== "listed_source_files_only" || value.authoritativeUpdatePackage !== false
    || !hash(value.codeSetSha256) || !hash(value.manifestSha256)
    || !Array.isArray(value.codeFiles) || value.codeFiles.length !== STAFF_PAYROLL_BASIS_SOURCE_PATHS.length) fail();
  value.codeFiles.forEach((file, index) => {
    if (!exact(file, ["path", "byteLength", "sha256"]) || file.path !== STAFF_PAYROLL_BASIS_SOURCE_PATHS[index]
      || !Number.isSafeInteger(file.byteLength) || file.byteLength < 1 || !hash(file.sha256)) fail();
  });
  const c = value.catalog;
  if (!exact(c, ["schema", "purpose", "hashScope", "verificationMeaning", "resources", "entries", "catalogSha256"])
    || c.schema !== "BC-STAFF-PAYROLL-BASIS-CATALOG-1" || c.purpose !== "bundled_basis_inventory"
    || c.hashScope !== "exported_rule_data_only" || c.verificationMeaning !== "recorded_check_date_not_a_new_legal_review"
    || !hash(c.catalogSha256) || !Array.isArray(c.resources) || c.resources.length !== 2
    || !Array.isArray(c.entries) || !c.entries.length || c.entries.length > 100) fail();
  const [grid, annual] = c.resources;
  if (!exact(grid, ["id", "dataSha256", "rowCount", "rowRange", "separateExactTenMillionRow"])
    || grid.id !== "monthly_wage_grid" || !hash(grid.dataSha256) || !Number.isSafeInteger(grid.rowCount) || grid.rowCount < 1
    || grid.separateExactTenMillionRow !== true || !exact(grid.rowRange, ["fromWon", "untilWon", "endBoundary"])
    || !Number.isSafeInteger(grid.rowRange.fromWon) || grid.rowRange.fromWon < 0
    || !Number.isSafeInteger(grid.rowRange.untilWon) || grid.rowRange.untilWon <= grid.rowRange.fromWon
    || grid.rowRange.endBoundary !== "exclusive" || !exact(annual, ["id", "dataSha256", "kind", "applicability"])
    || !text(annual.id) || !hash(annual.dataSha256) || annual.kind !== "annual_social_insurance_rules" || !period(annual.applicability)) fail();
  const ids = new Map(c.resources.map(item => [item.id, item.dataSha256]));
  for (const entry of c.entries) {
    if (!exact(entry, ["id", "label", "kind", "target", "applicability", "verifiedOn", "sources", "dependencies", "usage", "dataSha256"])
      || !["id", "label", "kind", "target", "usage"].every(key => text(entry[key]))
      || ids.has(entry.id) || !hash(entry.dataSha256) || !date(entry.verifiedOn) || !period(entry.applicability)
      || !Array.isArray(entry.sources) || !entry.sources.length || entry.sources.length > 30
      || !Array.isArray(entry.dependencies) || entry.dependencies.length > 30) fail();
    ids.set(entry.id, entry.dataSha256);
    for (const source of entry.sources) {
      const dated = Object.hasOwn(source, "amendedOn");
      if (!exact(source, ["purpose", "url", "originalSha256", ...(dated ? ["amendedOn", "verifiedOn"] : [])])
        || !text(source.purpose) || !text(source.url) || !/^https:\/\//u.test(source.url)
        || source.originalSha256 !== null && !hash(source.originalSha256)
        || dated && (!date(source.amendedOn) || !date(source.verifiedOn))) fail();
    }
  }
  for (const entry of c.entries) for (const dependency of entry.dependencies)
    if (!exact(dependency, ["id", "dataSha256"]) || !hash(dependency.dataSha256) || ids.get(dependency.id) !== dependency.dataSha256) fail();
  const { manifestSha256, ...content } = value, { catalogSha256, ...catalog } = c;
  if (dailyCloseTextHash(canonicalizeJson(content)) !== manifestSha256
    || dailyCloseTextHash(canonicalizeJson(catalog)) !== catalogSha256
    || dailyCloseTextHash(canonicalizeJson(value.codeFiles)) !== value.codeSetSha256) fail();
  return value;
}
function validateBasisVerification(value, evidence, baselineRequired) {
  if (!exact(value, ["method", "asset", "executable", "manifest"]) || value.method !== "packaged_payroll_basis") fail();
  validatePayrollBasisManifest(value.manifest);
  const prefix = evidence.product.edition === "store" ? "paired-hub" : "resources/headquarters";
  const bound = (item, expectedPath, baselinePath) => {
    if (!exact(item, ["path", "bytes", "sha256"]) || item.path !== expectedPath
      || !Number.isSafeInteger(item.bytes) || item.bytes < 1 || !hash(item.sha256)) fail();
    const file = evidence.extractedPackage.files.find(file => file.path === item.path);
    if (!file || file.bytes !== item.bytes || file.sha256 !== item.sha256 || !evidence.comparison.comparedPaths.includes(item.path)) fail();
    if (baselinePath && baselineRequired) {
      const baseline = evidence.comparison.baselines.find(file => file.source === "project" && file.path === baselinePath);
      if (!baseline || baseline.bytes !== item.bytes || baseline.sha256 !== item.sha256) fail();
    }
  };
  bound(value.asset, `${prefix}/${STAFF_PAYROLL_BASIS_ASSET}`, `src-tauri/${evidence.product.edition === "store" ? "resources/paired-hub" : prefix}/${STAFF_PAYROLL_BASIS_ASSET}`);
  bound(value.executable, `${evidence.product.id}.exe`);
  for (const file of value.manifest.codeFiles)
    bound({ path: `${prefix}/${file.path}`, bytes: file.byteLength, sha256: file.sha256 }, `${prefix}/${file.path}`, file.path);
  const assetText = payrollBasisReleaseText(value.manifest);
  if (new TextEncoder().encode(assetText).length !== value.asset.bytes || dailyCloseTextHash(assetText) !== value.asset.sha256) fail();
  return value;
}
export function validatePayrollBasisVerification(value, evidence) { return validateBasisVerification(value, evidence, true); }
export function validateInstalledPayrollBasisVerification(value, product, files) {
  return validateBasisVerification(value, { product, extractedPackage: { files }, comparison: { comparedPaths: files.map(file => file.path) } }, false);
}
