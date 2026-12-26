import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { collectRustNotices } from "./desktopThirdPartyNotices.mjs";
import { collectRustStandardLibraryNotice } from "./rustStandardLibraryNotices.mjs";

export const ANDROID_NATIVE_TARGET = "aarch64-linux-android";
export const ANDROID_RUST_REVIEW = "licenses/android/rust-standard-library.json";
export const ANDROID_NATIVE_INPUTS = Object.freeze([
  "src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/tauri.conf.json",
  "licenses/native/supplemental.json", "licenses/native/originals.json",
  "licenses/android/native-supplemental.json", "licenses/android/native-originals.json",
  ANDROID_RUST_REVIEW, "licenses/android/ndk.json",
]);
const hash = value => createHash("sha256").update(value).digest("hex");
const json = file => JSON.parse(readFileSync(file, "utf8"));
const inputHashes = root => Object.fromEntries(ANDROID_NATIVE_INPUTS.map(file => [file, hash(readFileSync(join(root, file)))]));

export function readAndroidCargoMetadata(root, cargo = "cargo") {
  const result = spawnSync(cargo, ["metadata", "--format-version", "1", "--locked", "--offline",
    "--filter-platform", ANDROID_NATIVE_TARGET, "--features", "tauri/custom-protocol",
    "--manifest-path", join(root, "src-tauri/Cargo.toml")],
  { cwd: root, encoding: "utf8", maxBuffer: 30 * 1024 * 1024, timeout: 30000, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error("Android Rust 의존 자료를 읽지 못했습니다. 준비된 도구와 캐시를 확인해 주세요.");
  return JSON.parse(result.stdout);
}

export function collectNdkNotices(root, ndkHome) {
  const review = json(join(root, "licenses/android/ndk.json"));
  if (review.schema !== "BC-ANDROID-NDK-NOTICES-1" || review.target !== ANDROID_NATIVE_TARGET
    || review.host !== "windows-x86_64" || !Array.isArray(review.notices) || review.notices.length !== 4) throw new Error("Android NDK 고지 검토 자료 확인 필요");
  const home = realpathSync(ndkHome);
  function original(file) {
    if (isAbsolute(file) || file.includes(":") || file.includes("\\") || file.split("/").some(part => !part || part === "..")) throw new Error("NDK 고지 경로 오류");
    const path = realpathSync(join(home, file)), tail = relative(home, path);
    if (!tail || tail === ".." || tail.startsWith(`..${sep}`) || isAbsolute(tail) || !statSync(path).isFile()) throw new Error("NDK 고지 경로가 제작 도구 밖에 있습니다.");
    const bytes = readFileSync(path), text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!text.trim() || hash(text) !== hash(bytes)) throw new Error("NDK 고지 원문 인코딩 확인 필요");
    return { file, text, sha256: hash(bytes) };
  }
  const properties = original("source.properties");
  const fields = Object.fromEntries(properties.text.trim().split(/\r?\n/).map(line => line.split(/\s*=\s*/)));
  if (properties.sha256 !== review.sourcePropertiesSha256 || fields["Pkg.Revision"] !== review.revision
    || fields["Pkg.BaseRevision"] !== review.baseRevision || fields["Pkg.ReleaseName"] !== review.release) throw new Error("NDK 버전이 고지 검토 자료와 다릅니다.");
  const notices = review.notices.map(ref => {
    const item = original(ref.file);
    if (item.sha256 !== ref.sha256) throw new Error("NDK 고지 원문이 검토 자료와 다릅니다.");
    return item;
  });
  return { id: "android:ndk", name: "Android NDK · toolchain / sysroot", version: review.revision,
    license: "포함 구성요소별 원문 참조", editions: ["store"], usage: ["build", "runtime"],
    purpose: "Android 네이티브 제작 도구와 연결 가능한 실행부",
    reviewNote: "사용 중인 NDK 배포본의 고지 전체입니다. 제작 전용·다른 CPU 대상도 포함되며 전부 APK에 들어간다는 뜻은 아닙니다. 현재 도구는 r29-beta3이며 안정판으로 표시하지 않습니다. 운영체제 자체와 별도 SDK 이용 계약을 대신하지 않습니다.",
    sourceUrl: review.sourceUrl, notices };
}

export function collectAndroidNativeNotices(root, { metadata = readAndroidCargoMetadata(root),
  ndkHome = process.env.NDK_HOME || join(process.env.ANDROID_HOME || "Android/Sdk", "ndk/29.0.13846066"), rustOptions = {} } = {}) {
  const inputs = inputHashes(root);
  const components = collectRustNotices(metadata, {
    supplements: { ...json(join(root, "licenses/native/supplemental.json")), ...json(join(root, "licenses/android/native-supplemental.json")) },
    originals: { ...json(join(root, "licenses/native/originals.json")), ...json(join(root, "licenses/android/native-originals.json")) },
  }).map(item => ({ ...item, id: `android:${item.id}`, editions: ["store"],
    purpose: item.usage.includes("runtime") ? "Android Rust 실행 의존 구성요소" : "Android Rust 제작용 의존 구성요소" }));
  const standard = collectRustStandardLibraryNotice(root, { ...rustOptions, target: ANDROID_NATIVE_TARGET, reviewPath: ANDROID_RUST_REVIEW });
  components.push({ ...standard, id: `android:${standard.id}`, editions: ["store"], purpose: "Android 프로그램의 표준 실행부",
    notices: standard.notices.map(notice => ({ ...notice, assetPath: "third-party/android-rust-standard-library/COPYRIGHT-library.html" })) });
  const ndk = collectNdkNotices(root, ndkHome); components.push(ndk);
  const originals = {};
  for (const item of components) item.notices = item.notices.map(({ text, displayText, ...ref }) => {
    if (originals[ref.sha256] && originals[ref.sha256] !== text) throw new Error("Android 고지 해시 충돌");
    originals[ref.sha256] = text;
    if (displayText !== undefined) originals[ref.displaySha256] = displayText;
    return ref;
  });
  if (JSON.stringify(inputs) !== JSON.stringify(inputHashes(root))) throw new Error("수집 중 Android 제작 자료가 바뀌었습니다.");
  return { target: ANDROID_NATIVE_TARGET, compiler: standard.version, ndk: ndk.version, inputs, components, originals };
}
