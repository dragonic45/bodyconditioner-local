import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

export const WEBVIEW2_LOADER_REVIEW = "licenses/native/webview2-loader.json";
export const WEBVIEW2_LOADER_COMPONENT = "runtime:microsoft-webview2-loader";
const hash = value => createHash("sha256").update(value).digest("hex");

function packageFile(directory, file) {
  if (typeof file !== "string" || isAbsolute(file) || file.includes(":")
    || file.replaceAll("\\", "/").split("/").some(part => !part || part === "..")) throw new Error("WebView2 연결 도구 고지 경로 확인 필요");
  const base = realpathSync(directory), target = realpathSync(join(base, file)), location = relative(base, target);
  if (!location || location === ".." || location.startsWith(`..${sep}`) || isAbsolute(location)
    || !statSync(target).isFile()) throw new Error("WebView2 고지 원본이 구성요소 밖에 있습니다.");
  return readFileSync(target);
}

// The Rust wrapper licence does not cover Microsoft's loader. This is an
// offline, version-specific comparison, not a download or licence acceptance.
export function collectWebview2LoaderNotice(root, pkg) {
  const review = JSON.parse(readFileSync(join(root, WEBVIEW2_LOADER_REVIEW), "utf8"));
  const { sdkVersion, crate, binary, licenseText } = review;
  if (review.schema !== "BC-WEBVIEW2-LOADER-NOTICE-1" || !/^\d+\.\d+\.\d+\.\d+$/.test(sdkVersion)
    || review.packageUrl !== `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${sdkVersion}/microsoft.web.webview2.${sdkVersion}.nupkg`
    || review.licenseUrl !== `https://www.nuget.org/packages/Microsoft.Web.WebView2/${sdkVersion}/License`
    || review.license !== "BSD-3-Clause" || review.licenseFile !== "LICENSE.txt"
    || typeof licenseText !== "string" || !licenseText.trim() || hash(licenseText) !== review.licenseSha256
    || !/^[a-f0-9]{64}$/.test(review.packageSha256) || !Number.isSafeInteger(review.packageBytes) || review.packageBytes <= 0
    || crate?.name !== "webview2-com-sys" || crate?.repository !== "https://github.com/wravery/webview2-rs"
    || crate?.linkSource !== "src/lib.rs" || !/^[a-f0-9]{40}$/.test(crate?.commit ?? "")
    || binary?.file !== "x64/WebView2LoaderStatic.lib" || binary?.packageEntry !== `build/native/${binary.file}`
    || pkg?.name !== crate.name || pkg?.version !== crate.version || pkg?.repository?.replace(/\/$/, "") !== crate.repository) {
    throw new Error("WebView2 연결 도구의 사용 버전과 고지 원문을 검토해 주세요.");
  }
  const directory = dirname(pkg.manifest_path);
  const vcs = JSON.parse(packageFile(directory, ".cargo_vcs_info.json").toString("utf8"));
  const source = packageFile(directory, crate.linkSource), bytes = packageFile(directory, binary.file);
  if (vcs.git?.sha1 !== crate.commit || hash(source) !== crate.linkSourceSha256
    || bytes.length !== binary.bytes || hash(bytes) !== binary.sha256) throw new Error("WebView2 연결 도구가 검토한 원본과 다릅니다. 버전별 고지를 다시 확인해 주세요.");
  return {
    id: WEBVIEW2_LOADER_COMPONENT, name: "Microsoft WebView2Loader (SDK)", version: sdkVersion,
    license: review.license, kind: "tool", usage: ["runtime"], editions: ["store", "headquarters"],
    purpose: "Windows 앱과 화면 실행환경을 연결하는 포함 구성요소",
    reviewNote: "Microsoft SDK의 해당 버전 원본과 대조한 연결 도구입니다. Rust 연결 코드의 MIT 고지와 별개이며, 별도로 설치·업데이트되는 WebView2 런타임 전체에 이 조건을 적용하지 않습니다.",
    repository: `https://www.nuget.org/packages/Microsoft.Web.WebView2/${sdkVersion}`,
    notices: [{ file: `Microsoft.Web.WebView2 ${sdkVersion} / LICENSE.txt`, sourceUrl: review.licenseUrl,
      text: licenseText, sha256: review.licenseSha256 }],
  };
}
