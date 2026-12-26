// Build/read-only verification of the Windows HQ helper, never an app-data path.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, lstat } from "node:fs/promises";
import { dirname, resolve, relative, sep, join } from "node:path";
import { spawnSync } from "node:child_process";
import { createPayrollBasisReleaseAsset } from "./staffPayrollBasisRelease.mjs";
import { STAFF_PAYROLL_BASIS_ASSET, STAFF_PAYROLL_BASIS_SOURCE_PATHS } from "../../src/domain/headquartersPayrollBasis.js";
import { desktopEntryReleaseAssets } from "./desktopEntryRelease.mjs";

export const HQ_RUNTIME_SCHEMA = "BC-HQ-DESKTOP-RUNTIME-1";
export const HQ_RUNTIME_EXECUTABLE = "bodyconditioner-headquarters-service.exe";
export const HQ_RUNTIME_ENTRIES = Object.freeze([
  ["scripts/start-headquarters-desktop.mjs", "BC-HQ-DESKTOP-HELP"],
  ["scripts/start-clinic-recovery.mjs", "BC-CLINIC-RECOVERY-HELP"],
]);
export const HQ_RUNTIME_BACKGROUND_ENTRIES = Object.freeze(["server/headquarters/employeeBackupCopyWorker.mjs", "scripts/run-release-verification-job.mjs", "scripts/run-release-transfer-job.mjs"]);
export const runtimeHash = bytes => createHash("sha256").update(bytes).digest("hex");
export const runtimePackageJson = () => JSON.stringify({ name: "bodyconditioner-headquarters-runtime", private: true, type: "module" });
const certificateImports = new Set(["@peculiar/x509", "reflect-metadata"]);
const certificateModules = new Set(["@peculiar/asn1-asym-key", "@peculiar/asn1-cms", "@peculiar/asn1-csr", "@peculiar/asn1-ecc",
  "@peculiar/asn1-pfx", "@peculiar/asn1-pkcs8", "@peculiar/asn1-pkcs9", "@peculiar/asn1-rsa", "@peculiar/asn1-schema",
  "@peculiar/asn1-x509", "@peculiar/asn1-x509-attr", "@peculiar/asn1-x509-post-quantum", "@peculiar/utils", "@peculiar/x509",
  "asn1js", "pvtsutils", "pvutils", "reflect-metadata", "tslib", "tsyringe"]);
const licenseName = name => /^licen[cs]e(?:[.-].*)?$/iu.test(name);

// Only the existing certificate issuer's locked runtime dependencies are added.
// Do not copy the project's entire node_modules tree or follow package links.
export async function collectCertificateModules(root, requested, files) {
  const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8")), visited = new Set();
  async function collect(name, prefix = `node_modules/${name}`) {
    if (!certificateModules.has(name)) throw new Error(`HQ certificate dependency requires explicit packaging: ${name}`);
    if (visited.has(prefix)) return;
    visited.add(prefix);
    const directory = join(root, prefix);
    assert.ok((await lstat(directory)).isDirectory(), `HQ module must be a real directory: ${name}`);
    const metadata = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    const locked = lock.packages?.[prefix];
    assert.equal(metadata.name, name, `HQ module name differs: ${name}`);
    assert.ok(locked?.version && metadata.version === locked.version, `HQ module version differs from lock: ${name}`);
    assert.deepEqual(metadata.dependencies ?? {}, locked.dependencies ?? {}, `HQ module dependencies differ from lock: ${name}`);
    assert.equal(Object.keys(metadata.optionalDependencies ?? {}).length, 0, `HQ optional module is not packaged: ${name}`);
    const names = await readdir(directory);
    assert.ok(names.some(licenseName), `HQ module license is missing: ${name}`);
    async function walk(path, relativePath = "") {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        assert.ok(!entry.isSymbolicLink(), `HQ module packaging does not follow links: ${name}`);
        const file = relativePath ? `${relativePath}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (entry.name === "node_modules") {
            assert.equal(relativePath, "", `Unexpected HQ nested module location: ${name}`);
            continue; // Resolve only declared, locked dependencies below.
          }
          await walk(join(path, entry.name), file);
        } else {
          assert.ok(entry.isFile(), `Unexpected HQ module file type: ${name}`);
          if (/\.[cm]?js$/iu.test(entry.name) || entry.name === "package.json" || licenseName(entry.name))
            files.set(`${prefix}/${file}`, await readFile(join(path, entry.name)));
        }
      }
    }
    await walk(directory);
    for (const dependency of Object.keys(metadata.dependencies ?? {}).sort()) {
      if (!certificateModules.has(dependency)) throw new Error(`HQ certificate dependency requires explicit packaging: ${dependency}`);
      const nested = `${prefix}/node_modules/${dependency}`;
      const installed = await lstat(join(root, nested)).catch(error => { if (error.code === "ENOENT") return null; throw error; });
      assert.ok(!installed || lock.packages?.[nested], `HQ nested module is not locked: ${dependency}`);
      await collect(dependency, installed || lock.packages?.[nested] ? nested : `node_modules/${dependency}`);
    }
  }
  for (const name of [...requested].sort()) await collect(name);
}

export async function collectHeadquartersRuntimeSources(root) {
  const files = new Map(), modules = new Set();
  async function collect(path) {
    const absolute = resolve(path), name = relative(root, absolute).split(sep).join("/");
    if (!/^(scripts|server|src)\/[a-zA-Z0-9_./-]+\.(mjs|js)$/.test(name) || name.split("/").includes(".."))
      throw new Error(`Unexpected HQ dependency: ${name}`);
    if (files.has(name)) return;
    const bytes = await readFile(absolute); files.set(name, bytes);
    for (const match of bytes.toString("utf8").matchAll(/\b(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)) {
      const specifier = match[1];
      if (specifier.startsWith("node:")) continue;
      if (certificateImports.has(specifier)) { modules.add(specifier); continue; }
      if (!specifier.startsWith(".")) throw new Error(`HQ dependency requires explicit packaging: ${specifier}`);
      await collect(resolve(dirname(absolute), specifier));
    }
  }
  for (const [entry] of HQ_RUNTIME_ENTRIES) await collect(join(root, entry));
  for (const entry of HQ_RUNTIME_BACKGROUND_ENTRIES) await collect(join(root, entry));
  // The verifier fingerprints these CLI wrappers as inputs even though it
  // invokes their shared library directly. Preserve those exact source bytes.
  if (files.has("scripts/lib/releaseVerification.mjs")) {
    for (const entry of ["scripts/verify-headquarters-package.mjs", "scripts/verify-integrated-package.mjs"])
      await collect(join(root, entry));
  }
  // The fixed Windows verifier is a data asset invoked by the managed helper,
  // not a JS import or a user-selected script. Include only this exact path.
  if (files.has("scripts/lib/windowsAuthenticodeVerification.mjs")) {
    const name = "scripts/lib/windowsAuthenticodeVerification.ps1";
    const file = join(root, name), info = await lstat(file);
    assert.ok(info.isFile() && !info.isSymbolicLink(), "Windows verifier must be a regular managed script");
    files.set(name, await readFile(file));
  }
  if (files.has("scripts/lib/staffPayrollBasisRelease.mjs")) {
    for (const name of STAFF_PAYROLL_BASIS_SOURCE_PATHS) await collect(join(root, name));
    const bytes = await createPayrollBasisReleaseAsset(path => readFile(join(root, path)));
    files.set(STAFF_PAYROLL_BASIS_ASSET, bytes);
  }
  for (const [name, bytes] of desktopEntryReleaseAssets()) files.set(name, bytes);
  if (modules.size) await collectCertificateModules(root, modules, files);
  return files;
}

async function packageFiles(root, prefix = "") {
  assert.ok((await lstat(root)).isDirectory(), "HQ runtime must be a real directory, not a link");
  const files = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    assert.ok(!entry.isSymbolicLink(), "HQ runtime verification does not follow links");
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await packageFiles(root, name));
    else { assert.ok(entry.isFile(), "Unexpected HQ runtime file type"); files.push(name); }
  }
  return files.sort();
}

// Execute only after byte-for-byte verification against the trusted build Node,
// not a manifest's self-declared executable hash. Help imports code but exits
// before credential/configuration reads, database creation and service binding.
function probeHeadquartersRuntime(root) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS; delete env.NODE_PATH;
  return HQ_RUNTIME_ENTRIES.map(([entry, marker]) => {
    const result = spawnSync(join(root, HQ_RUNTIME_EXECUTABLE), [join(root, entry), "--help"], {
      cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024,
    });
    assert.equal(result.status, 0, `HQ packaged entry cannot load: ${entry}`);
    assert.ok(result.stdout.includes(marker), `HQ help result missing: ${entry}`);
    assert.doesNotMatch(result.stdout, /^READY /m, "Help must not start an app service");
    return { entry, exitCode: result.status, mode: "help_only" };
  });
}

export async function verifyHeadquartersRuntime(root, { projectRoot, probe = true, trustedNode = process.execPath } = {}) {
  root = resolve(root); projectRoot = resolve(projectRoot);
  const sources = await collectHeadquartersRuntimeSources(projectRoot);
  const metadata = JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8"));
  const assetNames = [HQ_RUNTIME_EXECUTABLE, "NODE-LICENSE.txt", "package.json"].sort();
  // Reject extra databases/keys/configuration before reading their contents.
  assert.deepEqual(await packageFiles(root), [...sources.keys(), ...assetNames, "runtime-manifest.json"].sort(), "HQ runtime file set differs from the canonical source closure");
  const manifest = JSON.parse(await readFile(join(root, "runtime-manifest.json"), "utf8"));
  assert.equal(manifest.schema, HQ_RUNTIME_SCHEMA);
  assert.equal(manifest.edition, "headquarters"); assert.equal(manifest.appPackageVersion, metadata.version);
  assert.equal(manifest.platform, "win32"); assert.equal(manifest.architecture, process.arch);
  assert.equal(manifest.nodeVersion, process.version); assert.ok(Number(process.versions.node.split(".")[0]) >= 24);
  assert.equal(manifest.loopbackPort, 43194); assert.equal(manifest.includesMobileInstaller, false);
  assert.deepEqual(Object.keys(manifest.files ?? {}).sort(), [...sources.keys()].sort(), "HQ source manifest omitted or added a dependency");
  assert.deepEqual(Object.keys(manifest.assets ?? {}).sort(), assetNames, "HQ runtime asset manifest differs");
  for (const [name, canonical] of sources) {
    const bytes = await readFile(join(root, name));
    assert.equal(runtimeHash(bytes), manifest.files[name], `HQ source manifest hash differs: ${name}`);
    assert.equal(runtimeHash(bytes), runtimeHash(canonical), `HQ canonical source differs: ${name}`);
  }
  const trustedAssets = new Map([
    [HQ_RUNTIME_EXECUTABLE, await readFile(trustedNode)],
    ["NODE-LICENSE.txt", await readFile(join(dirname(trustedNode), "LICENSE"))],
    ["package.json", Buffer.from(runtimePackageJson())],
  ]);
  for (const [name, canonical] of trustedAssets) {
    const bytes = await readFile(join(root, name));
    assert.deepEqual(manifest.assets[name], { bytes: bytes.length, sha256: runtimeHash(bytes) }, `HQ runtime asset hash differs: ${name}`);
    assert.equal(runtimeHash(bytes), runtimeHash(canonical), `HQ trusted build asset differs: ${name}`);
  }
  return { passed: true, edition: "headquarters", version: metadata.version, sources: sources.size,
    files: sources.size + assetNames.length + 1, nodeVersion: manifest.nodeVersion, architecture: manifest.architecture,
    probes: probe ? probeHeadquartersRuntime(root) : [],
    scope: "isolated helper bytes and help entrypoints; not EXE installer, operational credentials, NAS or device acceptance" };
}
