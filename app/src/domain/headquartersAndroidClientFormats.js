import { validateEmbeddedClientFormatReport } from "./headquartersClientFormats.js";

export const ANDROID_CLIENT_FORMAT_LIBRARY = "lib/arm64-v8a/libbodyconditioner_charting_demo_lib.so";
export const ANDROID_CLIENT_FORMAT_SECTION = ".bc_client_formats";
const exact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).sort().join() === [...keys].sort().join();
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const tool = value => exact(value, ["bytes", "sha256"]) && Number.isSafeInteger(value.bytes) && value.bytes > 0 && hash(value.sha256);
const fail = () => { throw Object.assign(new Error("HQ_RELEASE_ANDROID_CLIENT_FORMATS_INVALID"), { code: "HQ_RELEASE_ANDROID_CLIENT_FORMATS_INVALID" }); };
// Static APK asset observation only. Installed WebView, database migration,
// current device package and installation remain separately unchecked.
export function validateAndroidClientFormatReport(value, apkSha256) {
  if (!exact(value, ["method", "apkSha256", "library", "section", "report", "tools"])
    || value.method !== "tauri_embedded_asset_elf" || !hash(value.apkSha256) || value.apkSha256 !== apkSha256) fail();
  const library = value.library, section = value.section;
  if (!exact(library, ["path", "bytes", "sha256"]) || library.path !== ANDROID_CLIENT_FORMAT_LIBRARY
    || !Number.isSafeInteger(library.bytes) || library.bytes < 1 || library.bytes > 256 * 1024 * 1024 || !hash(library.sha256)
    || !exact(section, ["name", "bytes", "sha256", "encoding"]) || section.name !== ANDROID_CLIENT_FORMAT_SECTION
    || !Number.isSafeInteger(section.bytes) || section.bytes < 1 || section.bytes > 16384 || section.bytes > library.bytes
    || !hash(section.sha256) || section.encoding !== "brotli"
    || !exact(value.tools, ["sevenZip", "library"]) || !Object.values(value.tools).every(tool)) fail();
  try { validateEmbeddedClientFormatReport(value.report, "store"); } catch { fail(); }
  return value;
}
