// Reproducible licence collection only; no native build, network, or app data.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectDesktopThirdPartyNotices, validateDesktopNoticeCatalog } from "./lib/desktopThirdPartyNotices.mjs";
const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
if (args.some(arg => arg !== "--check" && arg !== "--local-only") || new Set(args).size !== args.length) {
  throw new Error("Usage: build-desktop-notices.mjs [--local-only] [--check]");
}
const localOnly = args.includes("--local-only");
const target = join(root, "src/generated/desktopThirdPartyNotices.json");
const catalog = collectDesktopThirdPartyNotices(root, undefined, { localOnly });
validateDesktopNoticeCatalog(catalog, root, { localOnly });
const source = `${JSON.stringify(catalog, null, 2)}\n`;
if (args.includes("--check")) {
  if (readFileSync(target, "utf8") !== source) throw new Error(`PC 고지 수집 원본이 바뀌었습니다. npm run notices:desktop${localOnly ? " -- --local-only" : ""}으로 갱신해 주세요.`);
} else {
  mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, source);
}
console.log(JSON.stringify({ components: catalog.components.length, withOriginals: catalog.components.filter(item => item.notices.length).length,
  missingOriginals: catalog.components.filter(item => !item.notices.length).map(item => `${item.name}@${item.version}`),
  scope: catalog.scope, installedAppsChanged: false }, null, 2));
