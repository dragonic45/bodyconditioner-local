const exact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).sort().join() === [...keys].sort().join();
const fail = () => { throw Object.assign(new Error("HQ_RELEASE_ANDROID_FORMATS_INVALID"), { code: "HQ_RELEASE_ANDROID_FORMATS_INVALID" }); };
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const tool = value => exact(value, ["bytes", "sha256"]) && Number.isSafeInteger(value.bytes) && value.bytes > 0 && hash(value.sha256);
export const ANDROID_COMPILED_FORMAT_KEYS = Object.freeze(["pairedHubProtocol", "syncQueueDocument", "localOfflineAuth"]);
export function validateAndroidCompiledFormats(value) {
  if (!exact(value, ANDROID_COMPILED_FORMAT_KEYS)
    || !Object.values(value).every(item => Number.isSafeInteger(item) && item > 0 && item <= 2147483647)) fail();
  return value;
}
// These are observed named DEX declarations, not a claim that all APK/web
// formats or an installed device's migration/rollback are compatible.
export function validateAndroidCompiledFormatReport(value, apkSha256) {
  if (!exact(value, ["method", "apkSha256", "formats", "dexFiles", "tools"]) || value.method !== "dexdump_static_fields") fail();
  validateAndroidCompiledFormats(value.formats);
  if (!hash(value.apkSha256) || value.apkSha256 !== apkSha256) fail();
  const files = value.dexFiles;
  if (!Array.isArray(files) || !files.length || files.length > 64) fail();
  const numbers = new Set(); let total = 0;
  for (let index = 0; index < files.length; index++) {
    const file = files[index], match = typeof file?.path === "string" && /^classes(?:([2-9]|[1-9][0-9]+))?\.dex$/u.exec(file.path);
    if (!exact(file, ["path", "bytes", "sha256"]) || !match || (index > 0 && files[index - 1].path >= file.path)
      || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > 64 * 1024 * 1024 || !hash(file.sha256)) fail();
    numbers.add(match[1] ? Number(match[1]) : 1); total += file.bytes;
  }
  if (total > 256 * 1024 * 1024 || !files.every((_, index) => numbers.has(index + 1))) fail();
  if (!exact(value.tools, ["sevenZip", "library", "dexdump"]) || !Object.values(value.tools).every(tool)) fail();
  return value;
}
export function validateAndroidCompiledFormatVerification(value, evidence) {
  const android = evidence.embeddedAndroid;
  validateAndroidCompiledFormatReport(value, android?.sha256);
  if (evidence.product.edition !== "store" || evidence.checks.androidApkSignature !== "passed" || evidence.checks.extractionBinding !== "passed") fail();
  const apkPath = "paired-hub/server/android-package/app.apk";
  const apk = evidence.extractedPackage.files.find(item => item.path === apkPath);
  if (!apk || apk.sha256 !== value.apkSha256 || apk.bytes !== android.bytes || !evidence.comparison.comparedPaths.includes(apkPath)) fail();
  const nsis = evidence.nsisExtractionVerification;
  if (!nsis || ["sevenZip", "library"].some(key => value.tools[key].sha256 !== nsis.tools[key].sha256
    || value.tools[key].bytes !== nsis.tools[key].bytes)) fail();
  return value;
}
