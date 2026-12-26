const exact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).sort().join() === [...keys].sort().join();
const fail = () => { throw Object.assign(new Error("HQ_RELEASE_CLIENT_FORMATS_INVALID"), { code: "HQ_RELEASE_CLIENT_FORMATS_INVALID" }); };
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
export const CLIENT_FORMAT_ASSET = "bc-client-formats.json";
export function validateClientFormats(value) {
  if (!exact(value, ["clinicDatabase", "deviceSync", "customerWorkspace"])
    || !Object.values(value).every(item => Number.isSafeInteger(item) && item > 0)) fail();
  return value;
}
export function validateEmbeddedClientFormatReport(value, edition) {
  if (!exact(value, ["schema", "edition", "asset", "formats"]) || value.schema !== "BC-EMBEDDED-CLIENT-FORMATS-1"
    || !["store", "headquarters"].includes(edition) || value.edition !== edition) fail();
  validateClientFormats(value.formats);
  const asset = value.asset;
  if (!exact(asset, ["path", "bytes", "sha256"]) || asset.path !== CLIENT_FORMAT_ASSET
    || !Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > 8192 || !hash(asset.sha256)) fail();
  return value;
}
export function validateEmbeddedClientFormatVerification(value, evidence) {
  if (!exact(value, ["method", "executable", "report"]) || value.method !== "tauri_embedded_asset") fail();
  validateEmbeddedClientFormatReport(value.report, evidence.product.edition);
  const executable = value.executable;
  if (!exact(executable, ["path", "bytes", "sha256"]) || executable.path !== `${evidence.product.id}.exe`
    || !Number.isSafeInteger(executable.bytes) || executable.bytes < 1 || !hash(executable.sha256)) fail();
  const file = evidence.extractedPackage.files.find(item => item.path === executable.path);
  if (!file || file.bytes !== executable.bytes || file.sha256 !== executable.sha256
    || !evidence.comparison.comparedPaths.includes(executable.path)) fail();
  const declarations = evidence.formatDeclarationVerification?.declarations;
  if (evidence.checks.extractionBinding !== "passed" || evidence.checks.formatDeclarations !== "passed"
    || value.report.formats.deviceSync !== declarations.deviceSync
    || value.report.formats.customerWorkspace !== declarations.customerWorkspace) fail();
  return value;
}
