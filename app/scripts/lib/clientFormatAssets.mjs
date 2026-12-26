import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

export const CLIENT_FORMAT_ASSET = "bc-client-formats.json";
const sources = [
  { key: "clinicDatabase", path: "src/domain/clinicDbVersion.js", symbol: "CLINIC_DB_VERSION" },
  { key: "deviceSync", path: "src/domain/deviceSyncVersion.js", symbol: "DEVICE_SYNC_CONTRACT_VERSION" },
  { key: "customerWorkspace", path: "src/domain/customerWorkspaceVersion.js", symbol: "CUSTOMER_WORKSPACE_VERSION" },
];
const fail = code => { throw Object.assign(new Error(code), { code }); };
const modulePath = id => {
  if (typeof id !== "string" || !isAbsolute(id) || /[?#\u0000]/u.test(id)) return null;
  const path = resolve(id).replaceAll("\\", "/");
  return process.platform === "win32" ? path.toLowerCase() : path;
};
function snapshot(source, root) {
  const filename = resolve(root, source.path); let bytes, text;
  try { bytes = readFileSync(filename); text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { fail("CLIENT_FORMAT_SOURCE_UNAVAILABLE"); }
  // A leaf contains only this direct declaration. No imports, expressions,
  // comments hiding a second claim, module loading or evaluation are accepted.
  const match = text.match(new RegExp(`^[ \\t\\r\\n]*export[ \\t]+const[ \\t]+${source.symbol}[ \\t]*=[ \\t]*([1-9][0-9]*)[ \\t]*;[ \\t\\r\\n]*$`, "u"));
  if (!match || !Number.isSafeInteger(Number(match[1]))) fail("CLIENT_FORMAT_DECLARATION_INVALID");
  return { ...source, filename, bytes, text, value: Number(match[1]) };
}
function unchanged(source) {
  try { if (!readFileSync(source.filename).equals(source.bytes)) fail("CLIENT_FORMAT_SOURCE_CHANGED"); }
  catch { fail("CLIENT_FORMAT_SOURCE_CHANGED"); }
}
function parsedMatches(info, source) {
  const body = info?.ast?.body, declaration = body?.[0]?.declaration, item = declaration?.declarations?.[0];
  return info.code === source.text && body?.length === 1 && body[0].type === "ExportNamedDeclaration"
    && declaration?.type === "VariableDeclaration" && declaration.kind === "const" && declaration.declarations.length === 1
    && item.id.type === "Identifier" && item.id.name === source.symbol && item.init?.type === "Literal" && item.init.value === source.value;
}

// Build output only. The same leaves are imported by the application's real
// consumers; a loaded but tree-shaken module cannot substantiate this asset.
export function clientFormatAssetsPlugin() {
  let root, publicDir, edition, entries = new Map();
  const entry = id => entries.get(modulePath(id));
  function publicCollision() {
    if (!publicDir) return;
    let names;
    try { names = readdirSync(publicDir); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    if (names.some(name => name.toLowerCase() === CLIENT_FORMAT_ASSET)) fail("CLIENT_FORMAT_ASSET_CONFLICT");
  }
  return {
    name: "bc-client-formats",
    apply: "build",
    enforce: "pre",
    configResolved(config) {
      root = config.root;
      edition = ["headquarters", "headquarters-validation"].includes(config.mode) ? "headquarters" : "store";
      publicDir = config.publicDir && config.build.copyPublicDir !== false ? resolve(root, config.publicDir) : null;
    },
    buildStart() {
      publicCollision();
      entries = new Map(sources.map(source => {
        const value = snapshot(source, root); this.addWatchFile(value.filename);
        return [modulePath(value.filename), value];
      }));
    },
    load(id) { const source = entry(id); if (source) unchanged(source); return null; },
    transform(code, id) {
      const source = entry(id);
      if (source) { unchanged(source); if (code !== source.text) fail("CLIENT_FORMAT_SOURCE_CHANGED"); }
      return null;
    },
    // Rollup otherwise warns and permits an explicit later emit to overwrite a
    // reserved asset. Treat that same-name collision as a build failure too.
    onLog(_level, log) {
      if (log.code === "FILE_NAME_CONFLICT" && log.message.toLowerCase().includes(`"${CLIENT_FORMAT_ASSET}"`))
        fail("CLIENT_FORMAT_ASSET_CONFLICT");
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        publicCollision();
        if (Object.keys(bundle).some(name => name.toLowerCase() === CLIENT_FORMAT_ASSET)) fail("CLIENT_FORMAT_ASSET_CONFLICT");
        const included = new Set();
        for (const id of this.getModuleIds()) {
          const source = entry(id);
          if (!source) continue;
          const info = this.getModuleInfo(id);
          if (!parsedMatches(info, source)) fail("CLIENT_FORMAT_SOURCE_CHANGED");
          if (info.isIncluded === true) included.add(modulePath(id));
        }
        for (const [id, source] of entries) {
          unchanged(source);
          if (!included.has(id)) fail("CLIENT_FORMAT_MODULE_MISSING");
        }
        const formats = Object.fromEntries([...entries.values()].map(source => [source.key, source.value]));
        this.emitFile({ type: "asset", fileName: CLIENT_FORMAT_ASSET,
          source: `${JSON.stringify({ schema: "BC-CLIENT-FORMATS-1", edition, formats }, null, 2)}\n` });
      },
    },
  };
}
