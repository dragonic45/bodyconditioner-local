import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { collectRustStandardLibraryNotice, RUST_LIBRARY_COMPONENT } from "./lib/rustStandardLibraryNotices.mjs";
import { validateDesktopNoticeCatalog } from "./lib/desktopThirdPartyNotices.mjs";

export function verifyRustStandardLibraryNotices(root, options = {}) {
  const current = collectRustStandardLibraryNotice(root, options);
  const catalog = validateDesktopNoticeCatalog(JSON.parse(readFileSync(join(root, "src/generated/desktopThirdPartyNotices.json"), "utf8")), root, { checkSources: false });
  const captured = catalog.components.find(item => item.id === RUST_LIBRARY_COMPONENT);
  const { text, displayText, ...reference } = current.notices[0];
  const expected = { ...current, notices: [reference] };
  if (JSON.stringify(captured) !== JSON.stringify(expected)
    || catalog.originals[reference.sha256] !== text || catalog.originals[reference.displaySha256] !== displayText) throw new Error("실제 PC 제작 도구와 배포 고지가 다릅니다. npm run notices:desktop으로 갱신해 주세요.");
  return { component: current.id, version: current.version, target: current.provenance.target,
    sourceSha256: reference.sha256, sourceBytes: Buffer.byteLength(text), readableBytes: Buffer.byteLength(displayText), passed: true };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), options = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index] === "--rustc" ? "rustc" : args[index] === "--target" ? "target" : null;
    if (!key || !args[index + 1] || options[key]) throw new Error("Usage: verify-rust-standard-notices.mjs [--rustc path] [--target target]");
    options[key] = args[index + 1];
  }
  console.log(JSON.stringify(verifyRustStandardLibraryNotices(fileURLToPath(new URL("..", import.meta.url)), options), null, 2));
}
