import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

export const RUST_LIBRARY_REVIEW = "licenses/native/rust-standard-library.json";
export const RUST_LIBRARY_COMPONENT = "runtime:rust-standard-library";
export const RUST_LIBRARY_ASSET = "third-party/rust-standard-library/COPYRIGHT-library.html";
const hash = value => createHash("sha256").update(value).digest("hex");
const read = file => readFileSync(file, "utf8");
const tags = new Set(["html", "head", "meta", "title", "body", "h1", "h2", "h3", "ul", "li", "a", "b", "code", "p", "div", "pre", "details", "summary"]);
const blocks = new Set(["h1", "h2", "h3", "ul", "li", "p", "div", "pre", "details", "summary"]);
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

// Convert the reviewed Rust generator's small HTML vocabulary to readable text.
// Original HTML is retained separately, never executed or injected into the app.
// Unknown markup/entities fail collection instead of silently losing legal text.
export function rustLibraryReadableText(html) {
  if (typeof html !== "string" || !/<title>Copyright notices for The Rust Standard Library<\/title>/.test(html)) throw new Error("Rust 표준 실행부 고지 형식 확인 필요");
  const tokens = html.match(/<!DOCTYPE html>|<[^>]*>|[^<]+/gi) ?? [];
  if (tokens.join("") !== html) throw new Error("Rust 고지 원문 구분 실패");
  let inHead = false, inPre = false, output = "";
  for (const token of tokens) {
    if (/^<!DOCTYPE html>$/i.test(token)) continue;
    if (token.startsWith("<")) {
      const match = token.match(/^<(\/?)([a-z][a-z0-9]*)(?:\s[^<>]*)?\/?\s*>$/i);
      const name = match?.[2].toLowerCase();
      if (!name || !tags.has(name)) throw new Error("Rust 고지에 미확인 마크업이 있습니다.");
      if (name === "head") inHead = !match[1];
      if (name === "pre") inPre = !match[1];
      if (!inHead && blocks.has(name)) output += "\n";
      continue;
    }
    if (inHead) continue;
    const decoded = token.replace(/&([^;\s]+);/g, (_all, entity) => {
      if (Object.hasOwn(entities, entity)) return entities[entity];
      const numeric = /^#(?:[0-9]+|x[0-9a-f]+)$/i.test(entity);
      const value = numeric ? Number.parseInt(entity.slice(/^#x/i.test(entity) ? 2 : 1), /^#x/i.test(entity) ? 16 : 10) : NaN;
      if (!Number.isInteger(value) || value < 1 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) throw new Error("Rust 고지 문자 표현 확인 필요");
      return String.fromCodePoint(value);
    });
    output += inPre ? decoded : decoded.replace(/\s+/g, " ");
  }
  return `${output.trim()}\n`;
}

function toolOutput(root, rustc, args) {
  const result = spawnSync(rustc, args, { cwd: join(root, "src-tauri"), encoding: "utf8", timeout: 15000, maxBuffer: 64 * 1024, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error("현재 PC 제작 도구의 Rust 버전을 확인하지 못했습니다.");
  return result.stdout.trim();
}

export function readRustLibrarySource(root, { rustc = process.env.RUSTC || process.env.CARGO_BUILD_RUSTC || "rustc", target = "x86_64-pc-windows-msvc" } = {}) {
  const info = toolOutput(root, rustc, ["-Vv"]);
  const fields = Object.fromEntries(info.split(/\r?\n/).slice(1).map(line => {
    const index = line.indexOf(": "); return [line.slice(0, index), line.slice(index + 2)];
  }));
  const sysroot = realpathSync(toolOutput(root, rustc, ["--print", "sysroot"]));
  const inside = name => {
    const file = realpathSync(join(sysroot, name)), tail = relative(sysroot, file);
    if (!tail || tail === ".." || tail.startsWith(`..${sep}`) || isAbsolute(tail) || !statSync(file).isFile()) throw new Error("Rust 고지의 제작 도구 경로 확인 필요");
    return read(file);
  };
  const text = inside("share/doc/rust/COPYRIGHT-library.html");
  const docVersion = inside("share/doc/rust/html/version_info.html");
  const libraryManifest = inside(`lib/rustlib/manifest-rust-std-${target}`);
  if (!docVersion.includes(`>${fields.release}</span>`) && !docVersion.includes(` ${fields.release}</span>`)) throw new Error("Rust 제작 도구와 고지 문서 버전이 다릅니다.");
  if (!docVersion.includes(`/commit/${fields["commit-hash"]}`)
    || !libraryManifest.includes(`file:lib/rustlib/${target}/lib/libstd-`)) throw new Error("Rust 표준 실행부 또는 문서 출처 확인 필요");
  if (info !== toolOutput(root, rustc, ["-Vv"])) throw new Error("고지 수집 중 Rust 제작 도구가 바뀌었습니다.");
  return { version: fields.release, commit: fields["commit-hash"], host: fields.host, target, text };
}

export function collectRustStandardLibraryNotice(root, { readSource = readRustLibrarySource, rustc, target, reviewPath = RUST_LIBRARY_REVIEW } = {}) {
  const review = JSON.parse(read(join(root, reviewPath))), source = readSource(root, { rustc, target });
  if (review.schema !== "BC-RUST-STANDARD-LIBRARY-1" || !/^\d+\.\d+\.\d+$/.test(review.version)
    || !/^[a-f0-9]{40}$/.test(review.commit) || !/^[a-f0-9]{64}$/.test(review.sha256)
    || review.sourceUrl !== `https://github.com/rust-lang/rust/blob/${review.commit}/COPYRIGHT`
    || ["version", "commit", "host", "target"].some(key => review[key] !== source[key]) || hash(source.text) !== review.sha256) throw new Error("현재 Rust 표준 실행부의 버전별 고지를 검토·갱신해 주세요.");
  const displayText = rustLibraryReadableText(source.text);
  return {
    id: RUST_LIBRARY_COMPONENT, name: "Rust Standard Library", version: source.version,
    kind: "rust", usage: ["runtime"], editions: ["store", "headquarters"],
    license: "Apache-2.0 OR MIT 및 포함 구성요소별 원문 참조", purpose: "PC 프로그램의 표준 실행부",
    reviewNote: "제작 도구의 표준 라이브러리 고지 전체입니다. 다른 대상·제작용 항목도 포함될 수 있으며 모두 이 설치본에 연결됐다는 뜻은 아닙니다. HTML 원본과 읽기용 본문을 함께 보존했습니다.",
    provenance: { compilerCommit: source.commit, host: source.host, target: source.target },
    notices: [{ file: "COPYRIGHT-library.html", format: "html-source", sourceUrl: review.sourceUrl,
      assetPath: RUST_LIBRARY_ASSET, text: source.text, sha256: hash(source.text), displayText, displaySha256: hash(displayText) }],
  };
}
