import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { collectRustStandardLibraryNotice, RUST_LIBRARY_REVIEW, RUST_LIBRARY_COMPONENT, RUST_LIBRARY_ASSET, rustLibraryReadableText } from "./rustStandardLibraryNotices.mjs";
import { windowsRuntimeNoticePlainText } from "../../src/domain/windowsRuntimeNotice.js";
import { collectWebview2LoaderNotice, WEBVIEW2_LOADER_REVIEW } from "./webview2LoaderNotice.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const read = file => readFileSync(file, "utf8");
const json = file => JSON.parse(read(file));
const LICENSE_STEWARDS = Object.freeze({ "MPL-2.0": "https://www.mozilla.org/media/MPL/2.0/index.txt" });

function readPackageText(directory, file, packageName) {
  const safeName = file.replaceAll("\\", "/");
  if (isAbsolute(file) || safeName.split("/").some(part => !part || part === "..") || safeName.includes(":")) throw new Error(`고지 경로 확인 필요: ${packageName}`);
  const actual = realpathSync(join(directory, file)), parent = realpathSync(directory);
  const inside = relative(parent, actual);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside) || !statSync(actual).isFile()) throw new Error(`고지 원본이 구성요소 밖에 있습니다: ${packageName}`);
  const text = read(actual);
  if (!text.trim()) throw new Error(`빈 고지 원문: ${packageName}`);
  return { file: safeName, text, sha256: hash(text) };
}
export const DESKTOP_NOTICE_TARGET = "x86_64-pc-windows-msvc";
// Preserve both real-require versions and each upstream notice used by the packaged reservation reader.
const STORE_HUB = "src-tauri/resources/paired-hub/";
const LOCAL_HUB = "src-tauri/resources/paired-hub-local/";
const MAIL_RUNTIME_PACKAGES = Object.freeze([
  {"path":"node_modules/@pinojs/redact","name":"@pinojs/redact","version":"0.4.0","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/@zone-eu/mailsplit","name":"@zone-eu/mailsplit","version":"5.4.32","license":"(MIT OR EUPL-1.1+)","files":["LICENSE.EUPL-1.2","LICENSE.MIT"]},
  {"path":"node_modules/atomic-sleep","name":"atomic-sleep","version":"1.0.0","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/encoding-japanese","name":"encoding-japanese","version":"2.5.0","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/iconv-lite","name":"iconv-lite","version":"0.7.3","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/imapflow","name":"imapflow","version":"2.15.1","license":"MIT","files":["LICENSE.txt"]},
  {"path":"node_modules/ip-address","name":"ip-address","version":"10.7.7","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/libbase64","name":"libbase64","version":"1.4.1","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/libmime","name":"libmime","version":"5.6.5","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/libqp","name":"libqp","version":"3.0.2","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/on-exit-leak-free","name":"on-exit-leak-free","version":"2.1.2","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/pino","name":"pino","version":"10.3.1","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/pino-abstract-transport","name":"pino-abstract-transport","version":"3.0.0","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/pino-std-serializers","name":"pino-std-serializers","version":"7.1.0","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/postal-mime","name":"postal-mime","version":"4.2.1","license":"MIT-0","files":["LICENSE.txt"]},
  {"path":"node_modules/process-warning","name":"process-warning","version":"5.1.1","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/quick-format-unescaped","name":"quick-format-unescaped","version":"4.0.4","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/real-require","name":"real-require","version":"0.2.0","license":"MIT","files":["LICENSE.md"]},
  {"path":"node_modules/safe-stable-stringify","name":"safe-stable-stringify","version":"2.5.0","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/safer-buffer","name":"safer-buffer","version":"2.1.2","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/smart-buffer","name":"smart-buffer","version":"4.2.0","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/socks","name":"socks","version":"2.8.11","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/sonic-boom","name":"sonic-boom","version":"4.2.1","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/split2","name":"split2","version":"4.2.0","license":"ISC","files":["LICENSE"]},
  {"path":"node_modules/thread-stream","name":"thread-stream","version":"4.2.1","license":"MIT","files":["LICENSE"]},
  {"path":"node_modules/thread-stream/node_modules/real-require","name":"real-require","version":"1.0.0","license":"MIT","files":["LICENSE.md"]},
]);
function hasBookingReader(root, hub) {
  const markers = ["server/local-hub/bookingNaver.js", "node_modules/imapflow/package.json"];
  if (hub === LOCAL_HUB) markers.push("server/local-hub/bookingGoogle.js", "node_modules/postal-mime/package.json");
  return markers.some(name => existsSync(join(root, hub, name)));
}
function storeMailNotices(root, hub) {
  if (!hasBookingReader(root, hub)) return [];
  const lock = json(join(root, "package-lock.json")).packages;
  return MAIL_RUNTIME_PACKAGES.map(({path, name, version, license, files}) => {
    const folder = join(root, hub, path);
    const meta = json(join(folder, "package.json"));
    if (meta.name !== name || meta.version !== version || meta.license !== license || lock[path]?.version !== version)
      throw new Error("예약 실행 구성요소와 잠금 파일이 다릅니다. " + name);
    const notices = files.map(file => readPackageText(folder, file, name));
    return { id: "runtime:npm:" + name + "@" + version, name, version, license, kind: "tool",
      usage: ["runtime"], editions: ["store"], purpose: "매장 PC 예약 알림 수신과 처리",
      reviewNote: name === "@zone-eu/mailsplit" ? "패키지의 이용 조건 표기와 두 원본 파일을 함께 보존했습니다." : null, notices };
  });
}
export const DESKTOP_NOTICE_INPUTS = Object.freeze([
  "src-tauri/Cargo.toml", "src-tauri/Cargo.lock",
  "licenses/native/supplemental.json", "licenses/native/originals.json",
  RUST_LIBRARY_REVIEW,
  WEBVIEW2_LOADER_REVIEW,
  "src-tauri/resources/paired-hub/runtime-manifest.json",
  "src-tauri/resources/paired-hub/NODE-LICENSE.txt",
  "src-tauri/resources/paired-hub/bodyconditioner-paired-hub.exe",
  "src-tauri/resources/headquarters/runtime-manifest.json",
  "src-tauri/resources/headquarters/NODE-LICENSE.txt",
  "src-tauri/resources/headquarters/bodyconditioner-headquarters-service.exe",
]);

// Only the store hub changes location. Keep the shared Rust, WebView2 and
// Node inputs in the same order as the ordinary desktop catalog.
export const LOCAL_DESKTOP_NOTICE_INPUTS = Object.freeze(DESKTOP_NOTICE_INPUTS
  .filter(file => !file.startsWith("src-tauri/resources/headquarters/"))
  .map(file => file.replace(STORE_HUB, LOCAL_HUB)));

export function readDesktopCargoMetadata(root, cargo = "cargo", { localOnly = false } = {}) {
  // No downloads, builds, lockfile changes, or executable hooks in dependencies.
  const result = spawnSync(cargo, ["metadata", "--format-version", "1", "--locked", "--offline",
    "--filter-platform", DESKTOP_NOTICE_TARGET, "--features", localOnly ? "tauri/custom-protocol,pc-local-only" : "tauri/custom-protocol",
    "--manifest-path", join(root, "src-tauri/Cargo.toml")], { encoding: "utf8", maxBuffer: 30 * 1024 * 1024, timeout: 30000, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error("PC 구성요소 정보를 읽지 못했습니다. 준비된 Rust 도구와 의존 파일을 확인해 주세요.", { cause: result.error ?? new Error(result.stderr) });
  return JSON.parse(result.stdout);
}

export function collectRustNotices(metadata, { supplements = {}, originals = {} } = {}) {
  const packages = new Map(metadata.packages?.map(item => [item.id, item]));
  const nodes = new Map(metadata.resolve?.nodes?.map(item => [item.id, item]));
  const rootId = metadata.resolve?.root;
  if (!rootId || !packages.has(rootId) || !nodes.has(rootId)) throw new Error("PC 구성요소 의존 관계 누락");
  const reached = new Map();
  function walk(id, usage) {
    const usages = reached.get(id) ?? new Set();
    if (usages.has(usage)) return;
    const pkg = packages.get(id), node = nodes.get(id);
    if (!pkg || !node || !Array.isArray(node.deps)) throw new Error("PC 구성요소 의존 관계 불일치");
    usages.add(usage); reached.set(id, usages);
    for (const dependency of node.deps) {
      if (!Array.isArray(dependency.dep_kinds) || !dependency.dep_kinds.length) throw new Error("PC 의존 유형 누락");
      for (const kind of dependency.dep_kinds) {
        if (kind.kind === "dev") continue;
        if (kind.kind !== null && kind.kind !== "build") throw new Error("미확인 PC 의존 유형");
        const child = packages.get(dependency.pkg);
        if (!child) throw new Error("PC 구성요소 정보 누락");
        const macro = child.targets?.some(target => target.kind?.includes("proc-macro"));
        walk(dependency.pkg, usage === "build" || kind.kind === "build" || macro ? "build" : "runtime");
      }
    }
  }
  walk(rootId, "runtime");
  const result = [];
  for (const [id, usage] of reached) {
    if (id === rootId) continue;
    const pkg = packages.get(id);
    if (!/^[a-zA-Z0-9_-]+$/.test(pkg.name) || !/^[a-zA-Z0-9.+_-]+$/.test(pkg.version)) throw new Error("PC 구성요소 이름/버전 오류");
    const directory = dirname(pkg.manifest_path), names = new Set();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (/^(licen[sc]e|copying|copyright|notice)(?:[._-].*)?$/i.test(entry.name)) {
        if (!entry.isFile()) throw new Error(`고지 파일 형식 확인 필요: ${pkg.name}/${entry.name}`);
        names.add(entry.name);
      }
    }
    if (pkg.license_file) names.add(pkg.license_file);
    const notices = [...names].sort().map(file => readPackageText(directory, file, pkg.name));
    const license = pkg.license || "별도 라이선스 파일";
    // MPL executable distribution must tell recipients where the covered
    // source is available. Use the published package's recorded revision,
    // never a moving default branch or an unrelated latest release.
    let sourceUrl = null, sourceArchiveUrl = null;
    if (/\bMPL-2\.0\b/.test(license)) {
      const vcs = json(join(directory, ".cargo_vcs_info.json"));
      const repository = pkg.repository?.replace(/\.git\/?$/, "").replace(/\/$/, "");
      const path = vcs.path_in_vcs ?? "";
      if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? "")
        || !/^[a-f0-9]{40}$/.test(vcs.git?.sha1 ?? "")
        || path && path.split("/").some(part => !/^[A-Za-z0-9_.-]+$/.test(part) || part === "..")) {
        throw new Error(`MPL 사용 버전의 원본 소스 확인 필요: ${pkg.name}`);
      }
      sourceUrl = `${repository}/tree/${vcs.git.sha1}${path ? `/${path}` : ""}`;
      sourceArchiveUrl = `https://crates.io/api/v1/crates/${pkg.name}/${pkg.version}/download`;
    }
    const supplement = supplements[`rust:${pkg.name}@${pkg.version}`];
    if (supplement) {
      const vcs = json(join(directory, ".cargo_vcs_info.json"));
      if (vcs.git?.sha1 !== supplement.commit || pkg.repository?.replace(/\/$/, "") !== supplement.repository
        || !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(supplement.repository)
        || !/^[a-f0-9]{40}$/.test(supplement.commit)) throw new Error(`버전별 고지 출처 불일치: ${pkg.name}`);
      const prefix = `${supplement.repository.replace("https://github.com/", "https://raw.githubusercontent.com/")}/${supplement.commit}/`;
      for (const ref of supplement.notices) {
        const text = originals[ref.sha256];
        if (!ref.sourceUrl?.startsWith(prefix) || typeof text !== "string" || !text.trim() || hash(text) !== ref.sha256) throw new Error(`버전별 고지 원문 불일치: ${pkg.name}`);
        notices.push({ ...ref, text });
      }
      // Only a reviewed, exact package/source declaration may cite the licence
      // steward. Never fill all missing notices from a generic SPDX template.
      if (supplement.licenseSteward) {
        const { license: declared, declaration, notice } = supplement.licenseSteward;
        const declarationUrl = `${prefix}${[vcs.path_in_vcs, declaration?.file].filter(Boolean).join("/")}`;
        if (!Object.hasOwn(LICENSE_STEWARDS, declared) || declared !== pkg.license
          || notice?.sourceUrl !== LICENSE_STEWARDS[declared] || declaration?.sourceUrl !== declarationUrl) throw new Error(`라이선스 발행처 근거 불일치: ${pkg.name}`);
        const source = readPackageText(directory, declaration.file, pkg.name);
        if (source.sha256 !== declaration.sha256 || !supplement.notices.some(ref => ref.sourceUrl === declaration.sourceUrl
          && source.text.startsWith(originals[ref.sha256]))) throw new Error(`라이선스 선언 원문 불일치: ${pkg.name}`);
        const text = originals[notice.sha256];
        if (typeof text !== "string" || !text.trim() || hash(text) !== notice.sha256) throw new Error(`라이선스 발행처 원문 불일치: ${pkg.name}`);
        notices.push({ ...notice, text });
      }
    }
    // Collect original texts; do not choose between dual licences, declare
    // compliance, or replace package-specific copyright with a generic licence.
    result.push({ id: `rust:${pkg.name}@${pkg.version}`, name: pkg.name, version: pkg.version,
      kind: "rust", usage: [...usage].sort(), editions: ["store", "headquarters"], license,
      purpose: usage.has("runtime") ? "PC 실행 의존 구성요소" : "PC 제작용 의존 구성요소",
      reviewNote: !notices.length ? "패키지에 고지 전문이 없습니다. 해당 버전의 공식 출처에서 확인이 필요합니다."
        : !pkg.license ? "명시된 라이선스 파일의 조건을 확인해야 합니다."
          : supplement?.licenseSteward ? `사용 버전의 선언 원문을 보존하고, 해당 선언이 가리키는 라이선스 발행처 전문을 함께 제공합니다. 해당 버전의 원본 소스: ${supplement.repository}/tree/${supplement.commit}`
            : supplement ? "사용 버전의 소스 식별값과 공식 저장소를 대조해 고지 전문을 보완했습니다." : null,
      repository: typeof pkg.repository === "string" && /^https:\/\//.test(pkg.repository) ? pkg.repository : null,
      ...(sourceUrl ? { sourceUrl, sourceArchiveUrl } : {}),
      notices });
  }
  if (new Set(result.map(item => item.id)).size !== result.length) throw new Error("같은 이름/버전의 서로 다른 PC 원본이 있습니다. 출처를 구분해야 합니다.");
  return result.sort((a, b) => a.id.localeCompare(b.id, "en"));
}

function inputHashes(root, localOnly) {
  const hub = localOnly ? LOCAL_HUB : STORE_HUB;
  const base = localOnly ? LOCAL_DESKTOP_NOTICE_INPUTS : DESKTOP_NOTICE_INPUTS;
  const inputs = hasBookingReader(root, hub) ? ["package-lock.json",
    ...MAIL_RUNTIME_PACKAGES.flatMap(({path, files}) => ["package.json", ...files].map(file => hub + path + "/" + file)),
    ...base] : base;
  const physicalRoot = localOnly && realpathSync(root);
  return Object.fromEntries(inputs.map(file => {
    const path = join(root, file);
    if (localOnly && file.startsWith(hub) && realpathSync(path) !== join(physicalRoot, file)) {
      throw new Error(`로컬 고지 입력이 동봉 경로와 다릅니다: ${file}`);
    }
    return [file, hash(readFileSync(path))];
  }));
}

export function collectDesktopThirdPartyNotices(root, metadata, { localOnly = false, ...rustOptions } = {}) {
  const before = inputHashes(root, localOnly);
  if (metadata === undefined) metadata = readDesktopCargoMetadata(root, "cargo", { localOnly });
  const components = collectRustNotices(metadata, {
    supplements: json(join(root, "licenses/native/supplemental.json")), originals: json(join(root, "licenses/native/originals.json")),
  });
  components.push(collectRustStandardLibraryNotice(root, rustOptions));
  const webviewWrapper = components.find(item => item.name === "webview2-com-sys");
  if (webviewWrapper) {
    const pkg = metadata.packages.find(item => item.name === webviewWrapper.name && item.version === webviewWrapper.version);
    components.push(collectWebview2LoaderNotice(root, pkg));
  }
  const hub = localOnly ? LOCAL_HUB : STORE_HUB;
  for (const edition of localOnly ? ["store"] : ["store", "headquarters"]) {
    const folder = edition === "store" ? hub : "src-tauri/resources/headquarters/";
    const base = join(root, folder), manifest = json(join(base, "runtime-manifest.json"));
    if (localOnly && (manifest.localOnly !== true || manifest.liveCaption != null)) {
      throw new Error("로컬 전용 연결 도우미의 실행 목록을 확인해 주세요.");
    }
    const version = manifest.nodeVersion?.replace(/^v/, "");
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Node 버전 누락: ${folder}`);
    const text = read(join(base, "NODE-LICENSE.txt"));
    if (!/Node\.js/.test(text) || !/Permission is hereby granted/.test(text)) throw new Error(`Node 원본 고지 누락: ${folder}`);
    components.push({ id: `runtime:node:${edition}`, name: "Node.js", version, license: "Node.js 및 포함 구성요소 원문 참조",
      kind: "tool", usage: ["runtime"], editions: [edition], purpose: edition === "store" ? "PC 연결 서비스" : "본사 연결 서비스",
      reviewNote: null, notices: [{ file: "NODE-LICENSE.txt", text, sha256: hash(text) }] });
  }
  components.push(...storeMailNotices(root, hub));
  if (JSON.stringify(before) !== JSON.stringify(inputHashes(root, localOnly))) throw new Error("수집 중 PC 구성요소가 변경됐습니다. 다시 수집해 주세요.");
  // The large shared licences are stored once. UI renders originals only when
  // the user opens the particular component, not hundreds of hidden <pre>s.
  const originals = {};
  for (const component of components) {
    component.notices = component.notices.map(({ text: original, displayText, ...reference }) => {
      if (originals[reference.sha256] && originals[reference.sha256] !== original) throw new Error("고지 해시 충돌");
      if (displayText !== undefined) originals[reference.displaySha256] = displayText;
      originals[reference.sha256] = original; return reference;
    });
  }
  const catalog = { schema: "BC-DESKTOP-NOTICES-1", buildVersion: json(join(root, "package.json")).version,
    target: DESKTOP_NOTICE_TARGET, ...(localOnly ? { localOnly: true } : {}), sourceInputs: before, components, originals,
    scope: "PC 제작 기준 의존 목록·포장된 실행 도구 고지",
    excludedScope: "Rust 제작용 의존성과 표준 라이브러리 고지 전체도 포함하며 모두 설치 파일에 들어간다는 뜻은 아닙니다. Microsoft WebView2Loader의 SDK 고지는 포함하지만 별도 WebView2 런타임·설치 도구, 안드로이드 앱, 그림·로고의 권리는 별도 확인 대상입니다. 고지 수집은 설치본 전체의 배포 권리 검토 완료가 아닙니다." };
  return { ...catalog, contentSha256: hash(JSON.stringify(catalog)) };
}

export function validateDesktopNoticeCatalog(catalog, root, { checkSources = true, localOnly = catalog?.localOnly === true } = {}) {
  if (catalog?.schema !== "BC-DESKTOP-NOTICES-1" || catalog.target !== DESKTOP_NOTICE_TARGET || !Array.isArray(catalog.components) || !catalog.components.length || !catalog.originals) throw new Error("PC 고지 목록 형식 오류");
  const { contentSha256, ...content } = catalog;
  if (hash(JSON.stringify(content)) !== contentSha256) throw new Error("PC 고지 목록이 수집 결과와 다릅니다.");
  if (localOnly !== (catalog.localOnly === true)) throw new Error("PC 고지의 로컬 전용 여부가 다릅니다.");
  if (checkSources && (catalog.buildVersion !== json(join(root, "package.json")).version || JSON.stringify(catalog.sourceInputs) !== JSON.stringify(inputHashes(root, localOnly)))) {
    throw new Error(`PC 고지가 현재 제작 자료와 다릅니다. npm run notices:desktop${localOnly ? " -- --local-only" : ""}으로 갱신해 주세요.`);
  }
  const seen = new Set(), used = new Set();
  for (const item of catalog.components) {
    if (seen.has(item.id) || !item.id || !item.name || !Array.isArray(item.notices) || !Array.isArray(item.editions) || !item.editions.length || item.editions.some(edition => !["store", "headquarters"].includes(edition)) || !["rust", "tool"].includes(item.kind) || !item.usage?.length || item.usage.some(usage => !["runtime", "build"].includes(usage))) throw new Error("PC 고지 항목 오류");
    seen.add(item.id);
    if (!item.notices.length && !item.reviewNote) throw new Error("전문이 없는 고지의 검토 안내 누락");
    for (const ref of item.notices) {
      const text = catalog.originals[ref.sha256];
      if (typeof text !== "string" || !text.trim() || hash(text) !== ref.sha256) throw new Error("PC 고지 원문 누락/변경");
      used.add(ref.sha256);
      if (ref.format || ref.displaySha256 || ref.assetPath) {
        const display = catalog.originals[ref.displaySha256];
        if (item.id !== RUST_LIBRARY_COMPONENT || ref.format !== "html-source" || ref.assetPath !== RUST_LIBRARY_ASSET
          || typeof display !== "string" || hash(display) !== ref.displaySha256 || display !== rustLibraryReadableText(text)) throw new Error("Rust 고지 원문과 읽기용 본문이 다릅니다.");
        used.add(ref.displaySha256);
      }
    }
  }
  if (Object.keys(catalog.originals).some(key => !used.has(key))) throw new Error("사용하지 않는 고지 원문 혼입");
  return catalog;
}

export function desktopNoticePlainText(catalog, edition) {
  const items = catalog.components.filter(item => !edition || item.editions.includes(edition));
  return [`바디컨디셔너 · PC 구성요소 안내`, `${catalog.buildVersion} · ${catalog.target}`, catalog.scope, catalog.excludedScope,
    windowsRuntimeNoticePlainText(),
    ...items.map(item => [`${item.name} ${item.version} · ${item.license}`, item.purpose, item.reviewNote,
      item.repository && `공식 저장소: ${item.repository}`,
      item.sourceUrl && `사용 버전의 원본 소스: ${item.sourceUrl}`,
      item.sourceArchiveUrl && `사용 버전의 소스 내려받기: ${item.sourceArchiveUrl}`,
      ...item.notices.map(ref => `${ref.file}\n${catalog.originals[ref.displaySha256 ?? ref.sha256]}`)].filter(Boolean).join("\n")), ""].join("\n\n");
}
