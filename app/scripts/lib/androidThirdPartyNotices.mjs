import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { androidRuntimeNoticePlainText } from "../../src/domain/androidRuntimeNotice.js";
import { ANDROID_NATIVE_INPUTS, ANDROID_NATIVE_TARGET } from "./androidNativeThirdPartyNotices.mjs";
import { rustLibraryReadableText } from "./rustStandardLibraryNotices.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const inputs = ["src-tauri/gen/android/app/build.gradle.kts", "src-tauri/gen/android/app/tauri.build.gradle.kts",
  "src-tauri/gen/android/build.gradle.kts", "src-tauri/gen/android/settings.gradle",
  "src-tauri/gen/android/gradle/wrapper/gradle-wrapper.properties", "src-tauri/Cargo.lock"];

export function validateAndroidNoticeCatalog(catalog, root, { checkSources = true } = {}) {
  const { contentSha256, ...data } = catalog;
  if (catalog.schema !== "BC-ANDROID-NOTICES-2" || hash(JSON.stringify(data)) !== contentSha256
    || !Array.isArray(catalog.components) || !catalog.components.length
    || catalog.native?.target !== ANDROID_NATIVE_TARGET || !catalog.originals) throw new Error("Android 고지 자료 확인 필요");
  if (checkSources) {
    if (catalog.buildVersion !== JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version) throw new Error("Android 제작 버전 고지를 다시 수집해 주세요.");
    for (const file of inputs) if (hash(readFileSync(join(root, file))) !== catalog.inputs[file]) throw new Error(`Android 고지를 다시 수집해 주세요: ${file}`);
    for (const file of ANDROID_NATIVE_INPUTS) if (hash(readFileSync(join(root, file))) !== catalog.native.inputs[file]) throw new Error(`Android 네이티브 고지를 다시 수집해 주세요: ${file}`);
    for (const [file, expected] of [["licenses/android/maven-metadata.json", catalog.metadataSha256], ["licenses/android/supplemental.json", catalog.supplementalSha256]]) {
      if (hash(readFileSync(join(root, file))) !== expected) throw new Error("Android 고지 근거가 바뀌었습니다. 다시 수집해 주세요.");
    }
  }
  const ids = new Set(), used = new Set();
  for (const item of catalog.components) {
    if (ids.has(item.id) || !item.id.startsWith("android:") || !item.name || !item.version || !Array.isArray(item.notices)) throw new Error("Android 구성요소 정보 확인 필요");
    ids.add(item.id);
    if (!item.notices.length && !item.reviewNote) throw new Error("Android 고지 검토 안내 누락");
    for (const notice of item.notices) {
      const text = catalog.originals[notice.sha256];
      if (!text || hash(text) !== notice.sha256) throw new Error("Android 고지 원문 누락 또는 변경");
      used.add(notice.sha256);
      if (notice.format || notice.displaySha256 || notice.assetPath) {
        const display = catalog.originals[notice.displaySha256];
        if (item.id !== "android:runtime:rust-standard-library" || notice.format !== "html-source"
          || notice.assetPath !== "third-party/android-rust-standard-library/COPYRIGHT-library.html"
          || !display || hash(display) !== notice.displaySha256 || display !== rustLibraryReadableText(text)) throw new Error("Android Rust 고지 원문과 읽기용 본문이 다릅니다.");
        used.add(notice.displaySha256);
      }
    }
  }
  if (!ids.has("android:runtime:rust-standard-library") || !ids.has("android:ndk")
    || !catalog.components.some(item => item.id.startsWith("android:rust:"))) throw new Error("Android 네이티브 고지 범위 누락");
  if (Object.keys(catalog.originals).some(key => !used.has(key))) throw new Error("사용하지 않는 Android 고지 원문 혼입");
  return catalog;
}

export function androidNoticePlainText(catalog) {
  return ["바디컨디셔너 · Android 구성요소 안내", catalog.scope, catalog.excludedScope,
    androidRuntimeNoticePlainText(), ...catalog.components.map(item => [
      `${item.name} ${item.version} · ${item.license}`, item.reviewNote,
      ...(item.declaredLicenses ?? []).map(license => `${license.name}\n${license.url}`),
      ...item.notices.map(notice => `${notice.file}\n${catalog.originals[notice.displaySha256 ?? notice.sha256]}`),
    ].filter(Boolean).join("\n\n")), ""].join("\n\n");
}
