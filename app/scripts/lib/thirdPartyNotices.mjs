import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { desktopNoticePlainText, validateDesktopNoticeCatalog } from "./desktopThirdPartyNotices.mjs";
import { androidNoticePlainText, validateAndroidNoticeCatalog } from "./androidThirdPartyNotices.mjs";
import { WINDOWS_RUNTIME_TERMS } from "../../src/domain/windowsRuntimeNotice.js";
import { assetCreationNoticeText } from "../../src/domain/assetCreationNotice.js";
import { programCreationNoticeText } from "../../src/domain/programCreationNotice.js";

export const QR_UPSTREAM_LICENSE = Object.freeze({
  version: "2.0.4", file: "licenses/qrcode-generator-2.0.4-LICENSE.txt",
  url: "https://raw.githubusercontent.com/kazuhikoarase/qrcode-generator/83b7e8fe3fddd3b0368dbafd6ce56995bd25e3c8/LICENSE",
  sha256: "3a850fa5f08101db6f40676c2786e10bd2cd5fff7b12ffdf1e0c434d4e49d90c",
});

// These are the libraries shipped by the web UI, not a claim about the complete
// Windows/Android installer. Build-time tooling is deliberately not included.
export const WEB_NOTICE_PACKAGES = Object.freeze([
  { name: "@fontsource/noto-sans-kr", purpose: "한글 글꼴 · Noto Sans KR" },
  { name: "@phosphor-icons/react", purpose: "화면 아이콘" },
  { name: "@tauri-apps/api", purpose: "앱 화면과 기기 기능 연결" },
  { name: "astronomy-engine", purpose: "PC 내부 절입 시각 계산", sourceNotice: "astronomy.js" },
  { name: "korean-lunar-calendar", purpose: "한국 양력·음력 변환" },
  { name: "qrcode-generator", purpose: "QR 표시", sourceNotice: "dist/qrcode.mjs" },
  { name: "react", purpose: "화면 구성" },
  { name: "react-dom", purpose: "화면 표시" },
  { name: "scheduler", purpose: "화면 작업 처리" },
]);

export const WEB_NOTICE_ASSETS = Object.freeze([
  { name: "google-sans", version: "14.000", license: "OFL-1.1", purpose: "Google 로그인 버튼 글꼴",
    file: "src/assets/social-login/google-sans-medium.ttf",
    sha256: "4d6fb537efc4fd169ff6779cff64b3be9fe375dc8451a03bbcc171ad72f20029",
    noticeFile: "src/assets/social-login/GoogleSans-OFL.txt",
    noticeSha256: "2b75ef20f13d83a7514aee452c4782c20cdc9ff2dee17600f44d37a06d4fb958",
    sourceUrl: "https://github.com/googlefonts/googlesans" },
]);

const hash = text => createHash("sha256").update(text).digest("hex");
const read = path => readFileSync(path, "utf8");
const metadata = path => JSON.parse(read(path));

export function packageNameFromModuleId(id) {
  if (typeof id !== "string" || id.startsWith("\0")) return null;
  const path = id.split("?")[0].replaceAll("\\", "/");
  const marker = "/node_modules/", index = path.lastIndexOf(marker);
  if (index < 0) return null;
  const tail = path.slice(index + marker.length);
  const match = tail.match(/^((?:@[^/]+\/)?[^/]+)(?:\/|$)/);
  return match?.[1] ?? null;
}

export function verifyNoticeCoverage(moduleIds, catalog) {
  const known = new Set(catalog.components.map(item => item.name));
  const used = [...new Set(moduleIds.map(packageNameFromModuleId).filter(Boolean))].sort();
  for (const name of used) {
    if (!known.has(name)) throw new Error(`화면에 포함되는 구성요소의 고지를 먼저 등록해 주세요: ${name}`);
  }
  return used;
}

export function collectThirdPartyNotices(root, specs = WEB_NOTICE_PACKAGES, assets = WEB_NOTICE_ASSETS) {
  const components = specs.map(spec => {
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(spec.name)) throw new Error("Invalid notice package name");
    const directory = join(root, "node_modules", spec.name);
    const pkg = metadata(join(directory, "package.json"));
    if (pkg.name !== spec.name || !pkg.version || typeof pkg.license !== "string") throw new Error(`구성요소 정보 확인 필요: ${spec.name}`);
    const files = readdirSync(directory, { withFileTypes: true }).filter(file => file.isFile() && /^(licen[sc]e|copying|notice|ofl)(?:[._-].*)?$/i.test(file.name)).map(file => file.name).sort();
    const notices = files.map(file => ({ file, kind: "license_file", text: read(join(directory, file)) }));
    if (!notices.length && spec.name === "astronomy-engine" && spec.sourceNotice === "astronomy.js") {
      const source = read(join(directory, spec.sourceNotice)), end = source.indexOf('*/');
      const text = source.slice(0, end + 2);
      if (!source.startsWith('/**') || end < 0 || !text.includes('MIT License') || !text.includes('Don Cross')
        || !text.includes('Permission is hereby granted') || !text.includes('THE SOFTWARE IS PROVIDED "AS IS"')) throw new Error('천문 계산 원본 고지 형식 확인 필요');
      notices.push({ file: `${spec.sourceNotice} (header)`, kind: 'upstream_notice', text });
    }
    if (!notices.length && spec.name === "qrcode-generator" && spec.sourceNotice === "dist/qrcode.mjs") {
      const source = read(join(directory, spec.sourceNotice)), marker = "//---------------------------------------------------------------------";
      const end = source.indexOf(marker, marker.length);
      if (!source.startsWith(marker) || end < 0) throw new Error("QR 원본 고지 형식 확인 필요");
      const text = source.slice(0, end + marker.length);
      if (!/Copyright \(c\) 2009 Kazuhiko Arase/.test(text) || !/Licensed under the MIT license/.test(text)) throw new Error("QR 원본 고지 내용 확인 필요");
      notices.push({ file: `${spec.sourceNotice} (header)`, kind: "upstream_notice", text });
      const licenseText = read(join(root, QR_UPSTREAM_LICENSE.file));
      if (pkg.version !== QR_UPSTREAM_LICENSE.version || hash(licenseText) !== QR_UPSTREAM_LICENSE.sha256) throw new Error("QR 버전별 고지 전문 확인 필요");
      notices.push({ file: "LICENSE (official version source)", kind: "versioned_upstream_license", text: licenseText, sourceUrl: QR_UPSTREAM_LICENSE.url });
    }
    if (!notices.length || notices.some(item => !item.text.trim())) throw new Error(`고지 원문 누락: ${spec.name}`);
    return { name: pkg.name, version: pkg.version, license: pkg.license, purpose: spec.purpose,
      reviewNote: notices.some(item => item.kind === "versioned_upstream_license") ? "패키지 원본 헤더와 같은 버전의 공식 저장소 라이선스 전문을 함께 보존했습니다." : null,
      notices: notices.map(item => ({ ...item, sha256: hash(item.text) })) };
  });
  for (const asset of assets) {
    const text = read(join(root, asset.noticeFile));
    if (hash(readFileSync(join(root, asset.file))) !== asset.sha256 || hash(text) !== asset.noticeSha256) {
      throw new Error(`글꼴 원본 또는 고지 변경 확인 필요: ${asset.name}`);
    }
    components.push({ name: asset.name, version: asset.version, license: asset.license, purpose: asset.purpose,
      reviewNote: null, notices: [{ file: asset.noticeFile, kind: "bundled_asset_license", text,
        sha256: hash(text), sourceUrl: asset.sourceUrl }] });
  }
  if (new Set(components.map(item => item.name)).size !== components.length) throw new Error("중복 구성요소 고지");
  return {
    schema: "BC-WEB-NOTICES-1", buildVersion: metadata(join(root, "package.json")).version,
    scope: "앱 웹 화면 코드·아이콘·글꼴", components,
    excludedScope: "PC·Android 실행 도구와 직접 추가한 그림·로고의 권리는 별도 검토 대상입니다. 이 목록은 설치본 전체의 배포 권리 검토 완료를 뜻하지 않습니다.",
  };
}

export function noticePlainText(catalog) {
  return [`바디컨디셔너 · 사용 구성요소 안내`, `웹 화면 빌드 ${catalog.buildVersion} · ${catalog.scope}`, catalog.excludedScope,
    ...catalog.components.map(item => ["", `${item.name} ${item.version} · ${item.license}`, item.purpose, item.reviewNote,
      ...item.notices.map(notice => `${notice.file}\n${notice.text}`)].filter(value => value != null).join("\n")), ""].join("\n\n");
}

export function thirdPartyNoticesPlugin() {
  let root, catalog, desktopCatalog, androidCatalog, edition, windowsTerms;
  const collect = () => (catalog ??= collectThirdPartyNotices(root));
  return {
    name: "bc-third-party-notices",
    configResolved(config) { root = config.root; edition = ["headquarters", "headquarters-validation"].includes(config.mode) ? "headquarters" : "store"; },
    buildStart() {
      catalog = null;
      // PC packaging regenerates this snapshot *after* runtime staging. A web
      // or Android build must not newly require Windows executables or Cargo.
      desktopCatalog = validateDesktopNoticeCatalog(metadata(join(root, "src/generated/desktopThirdPartyNotices.json")), root, { checkSources: false });
      androidCatalog = validateAndroidNoticeCatalog(metadata(join(root, "src/generated/androidThirdPartyNotices.json")), join(root, "../android-inputs"));
      windowsTerms = read(join(root, WINDOWS_RUNTIME_TERMS.file));
      if (hash(windowsTerms) !== WINDOWS_RUNTIME_TERMS.sha256) throw new Error("Windows 실행환경 이용·배포 조건 원문 확인 필요");
      // A regular, generated JSON module also works in existing isolated UI
      // fixtures; they must not all depend on this Vite plugin to render.
      const target = join(root, "src", "generated", "webThirdPartyNotices.json");
      const source = `${JSON.stringify(collect(), null, 2)}\n`;
      mkdirSync(dirname(target), { recursive: true });
      if (!existsSync(target) || read(target) !== source) writeFileSync(target, source);
    },
    generateBundle(_options, bundle) {
      const notices = collect();
      const moduleIds = Object.values(bundle).filter(item => item.type === "chunk").flatMap(item => Object.keys(item.modules));
      verifyNoticeCoverage(moduleIds, notices);
      this.emitFile({ type: "asset", fileName: "third-party-notices.json", source: `${JSON.stringify(notices, null, 2)}\n` });
      this.emitFile({ type: "asset", fileName: "third-party-notices.txt", source: noticePlainText(notices) });
      this.emitFile({ type: "asset", fileName: "asset-creation-notice.txt", source: assetCreationNoticeText() });
      this.emitFile({ type: "asset", fileName: "program-creation-notice.txt", source: programCreationNoticeText() });
      const components = desktopCatalog.components.filter(item => item.editions.includes(edition));
      const references = new Set(components.flatMap(item => item.notices.flatMap(notice => [notice.sha256, notice.displaySha256].filter(Boolean))));
      const { contentSha256: _integrity, ...full } = desktopCatalog;
      const selected = { ...full, edition, components, originals: Object.fromEntries(Object.entries(desktopCatalog.originals).filter(([key]) => references.has(key))) };
      selected.contentSha256 = hash(JSON.stringify(selected));
      this.emitFile({ type: "asset", fileName: "third-party-notices-pc.json", source: `${JSON.stringify(selected, null, 2)}\n` });
      this.emitFile({ type: "asset", fileName: "third-party-notices-pc.txt", source: desktopNoticePlainText(selected, edition) });
      this.emitFile({ type: "asset", fileName: WINDOWS_RUNTIME_TERMS.assetPath, source: windowsTerms });
      if (edition === "store") {
        this.emitFile({ type: "asset", fileName: "third-party-notices-android.json", source: `${JSON.stringify(androidCatalog, null, 2)}\n` });
        this.emitFile({ type: "asset", fileName: "third-party-notices-android.txt", source: androidNoticePlainText(androidCatalog) });
        for (const item of androidCatalog.components) for (const notice of item.notices) {
          if (notice.assetPath) this.emitFile({ type: "asset", fileName: notice.assetPath, source: androidCatalog.originals[notice.sha256] });
        }
      }
      for (const item of components) for (const notice of item.notices) {
        if (notice.assetPath) this.emitFile({ type: "asset", fileName: notice.assetPath, source: desktopCatalog.originals[notice.sha256] });
      }
    },
  };
}
