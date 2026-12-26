import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_SPECS, isRetiredAddonPath, validatePayload, validatePayloadSource, validateStagedSuiteLayout } from "../stage-suite-addons.mjs";
import { verifyPairedHubStartup } from "../verify-paired-hub-startup.mjs";
import { collectHeadquartersRuntimeSources, verifyHeadquartersRuntime, HQ_RUNTIME_ENTRIES, HQ_RUNTIME_EXECUTABLE } from "./headquartersRuntimePackage.mjs";
import { RELEASE_EVIDENCE_SCHEMA, releaseEvidencePathValid, validateHeadquartersReleaseEvidence } from "../../src/domain/headquartersReleaseEvidence.js";
import { verifyAndroidApkSignature, validateAndroidApkTools } from "./androidApkVerification.mjs";
import { verifyWindowsAuthenticode, validateWindowsAuthenticodeTools } from "./windowsAuthenticodeVerification.mjs";
import { verifyNsisExtractionBinding, validateNsisExtractionTools } from "./nsisExtractionVerification.mjs";
import { collectReleaseFormatDeclarations } from "./releaseFormatDeclarations.mjs";
import { validateReleaseFormatDeclarations } from "../../src/domain/headquartersReleaseFormats.js";
import { inspectEmbeddedClientFormats } from "./embeddedClientFormats.mjs";
import { validateClientFormats } from "../../src/domain/headquartersClientFormats.js";
import { inspectAndroidCompiledFormats, validateAndroidCompiledFormatTools } from "./androidCompiledFormats.mjs";
import { validateAndroidCompiledFormats } from "../../src/domain/headquartersAndroidFormats.js";
import { verifyManagedWindowsInstaller } from "./windowsInstallerProtocol.mjs";
import { collectPayrollBasisReleaseVerification } from "./staffPayrollBasisRelease.mjs";
import { STAFF_PAYROLL_BASIS_ASSET, STAFF_PAYROLL_BASIS_SOURCE_PATHS, payrollBasisPin, validatePayrollBasisPin } from "../../src/domain/headquartersPayrollBasis.js";

const toolRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TOOL_FILES = Object.freeze([
  "scripts/lib/androidApkVerification.mjs",
  "scripts/lib/windowsAuthenticodeVerification.mjs", "scripts/lib/windowsAuthenticodeVerification.ps1",
  "scripts/lib/nsisExtractionVerification.mjs",
  "scripts/lib/windowsInstallerProtocol.mjs",
  "scripts/lib/releaseFormatDeclarations.mjs", "src/domain/headquartersReleaseFormats.js",
  "scripts/lib/embeddedClientFormats.mjs", "src/domain/headquartersClientFormats.js",
  "scripts/lib/androidCompiledFormats.mjs", "src/domain/headquartersAndroidFormats.js",
  "scripts/lib/headquartersRuntimePackage.mjs", "scripts/lib/releaseVerification.mjs", "scripts/stage-suite-addons.mjs",
  "scripts/verify-headquarters-package.mjs", "scripts/verify-integrated-package.mjs", "scripts/verify-paired-hub-startup.mjs",
  "src/domain/headquartersReleaseEvidence.js",
  "scripts/lib/staffPayrollBasisRelease.mjs", "scripts/lib/staffPayrollBasisManifest.mjs", "src/domain/headquartersPayrollBasis.js",
  ...STAFF_PAYROLL_BASIS_SOURCE_PATHS, "src/domain/deviceSync.js", "src/domain/deviceSyncVersion.js",
  "src/domain/dailyCloseSourceBasis.js",
]);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = value => hash(Buffer.from(JSON.stringify(value)));
const named = bytes => ({ bytes: bytes.length, sha256: hash(bytes) });
const fail = code => { throw Object.assign(new Error(code), { code }); };
const samePath = (left, right) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
const fileState = info => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String).join(":");

// Capturing files does not attest package validity. Only the concrete verifiers
// below can finish a result; no imported success JSON or boolean is accepted.
export async function createReleaseFileSnapshot(root) {
  root = path.resolve(root);
  const rootInfo = await lstat(root, { bigint: true });
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || !samePath(await realpath(root), root)) fail("RELEASE_PATH_REJECTED");
  const recorded = new Map(), directories = new Map();
  async function safe(relative, directory = false) {
    if (!releaseEvidencePathValid(relative)) fail("RELEASE_PATH_REJECTED");
    let current = root;
    const parts = relative.split("/");
    for (const [index, part] of parts.entries()) {
      current = path.join(current, part);
      const info = await lstat(current, { bigint: true });
      if (info.isSymbolicLink() || (index < parts.length - 1 || directory ? !info.isDirectory() : !info.isFile())) fail("RELEASE_PATH_REJECTED");
    }
    if (!samePath(await realpath(current), current)) fail("RELEASE_PATH_REJECTED");
    return current;
  }
  async function read(relative) {
    const absolute = await safe(relative), before = await lstat(absolute, { bigint: true });
    const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || fileState(before) !== fileState(opened)) fail("RELEASE_FILE_CHANGED");
      const bytes = await handle.readFile(), after = await handle.stat({ bigint: true }), current = await lstat(absolute, { bigint: true });
      if (fileState(opened) !== fileState(after) || fileState(opened) !== fileState(current) || current.isSymbolicLink()
        || BigInt(bytes.length) !== opened.size) fail("RELEASE_FILE_CHANGED");
      const value = { path: relative, ...named(bytes) }, old = recorded.get(relative);
      if (old && (old.state !== fileState(opened) || old.value.sha256 !== value.sha256)) fail("RELEASE_FILE_CHANGED");
      recorded.set(relative, { state: fileState(opened), value }); return bytes;
    } finally { await handle.close(); }
  }
  async function files(prefix = "") {
    const entries = await readdir(prefix ? await safe(prefix, true) : root, { withFileTypes: true });
    const names = entries.map(entry => entry.name).sort();
    if (directories.has(prefix) && JSON.stringify(directories.get(prefix)) !== JSON.stringify(names)) fail("RELEASE_FILE_CHANGED");
    directories.set(prefix, names); const result = [];
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!releaseEvidencePathValid(relative) || entry.isSymbolicLink()) fail("RELEASE_PATH_REJECTED");
      if (entry.isDirectory()) result.push(...await files(relative));
      else { if (!entry.isFile()) fail("RELEASE_PATH_REJECTED"); result.push(relative); }
    }
    return result.sort();
  }
  async function assertUnchanged() {
    const currentRoot = await lstat(root, { bigint: true });
    if (!currentRoot.isDirectory() || currentRoot.isSymbolicLink() || currentRoot.dev !== rootInfo.dev || currentRoot.ino !== rootInfo.ino
      || !samePath(await realpath(root), root)) fail("RELEASE_FILE_CHANGED");
    for (const [relative, saved] of recorded) {
      const info = await lstat(await safe(relative), { bigint: true });
      if (saved.state !== fileState(info)) fail("RELEASE_FILE_CHANGED");
    }
    for (const [prefix, names] of directories) {
      const current = (await readdir(prefix ? await safe(prefix, true) : root)).sort();
      if (JSON.stringify(current) !== JSON.stringify(names)) fail("RELEASE_FILE_CHANGED");
    }
  }
  return Object.freeze({ read, files, assertUnchanged,
    inventory: () => [...recorded.values()].map(item => ({ ...item.value })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) });
}

// A managed frozen source may link only its top-level node_modules to an
// existing dependency tree. Pin that connection and read from its real root;
// package/source/lock/candidate links still use the strict snapshot above.
export async function createManagedDependencySnapshot(projectRoot) {
  projectRoot = path.resolve(projectRoot);
  const project = await createReleaseFileSnapshot(projectRoot), entry = path.join(projectRoot, "node_modules");
  const initial = await lstat(entry, { bigint: true }).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (!initial) return null;
  if (!initial.isDirectory() && !initial.isSymbolicLink()) fail("RELEASE_PATH_REJECTED");
  const target = await realpath(entry), source = await createReleaseFileSnapshot(target);
  async function assertConnection() {
    await project.assertUnchanged();
    const current = await lstat(entry, { bigint: true });
    if (current.isSymbolicLink() !== initial.isSymbolicLink() || fileState(current) !== fileState(initial)
      || !samePath(await realpath(entry), target)) fail("RELEASE_FILE_CHANGED");
  }
  await assertConnection();
  return Object.freeze({
    async read(name) {
      if (!releaseEvidencePathValid(name) || !name.startsWith("node_modules/")) fail("RELEASE_PATH_REJECTED");
      await assertConnection(); const bytes = await source.read(name.slice("node_modules/".length)); await assertConnection(); return bytes;
    },
    async assertUnchanged() { await assertConnection(); await source.assertUnchanged(); await assertConnection(); },
    inventory: () => source.inventory().map(value => ({ ...value, path: `node_modules/${value.path}` })),
  });
}
function optionsFor(options, extra = []) {
  assert.ok(options && typeof options === "object" && !Array.isArray(options));
  assert.ok(Object.keys(options).every(key => ["projectRoot", "probe", "installerFile", ...extra].includes(key)), "Unknown release verification option");
  assert.ok(options.probe === undefined || typeof options.probe === "boolean", "probe must be boolean");
  return { projectRoot: path.resolve(options.projectRoot ?? toolRoot), probe: options.probe ?? true, installerFile: options.installerFile ?? null };
}
async function sessionFor(packageRoot, projectRoot, installerFile, windowsVerification = undefined, nsisVerification = undefined, windowsInstallerBuild = undefined) {
  assert.ok(typeof packageRoot === "string" && packageRoot, "Pass the separately extracted installer directory, not an installed application");
  let windows = null;
  if (windowsVerification !== undefined) {
    assert.ok(windowsVerification && typeof windowsVerification === "object"
      && Object.keys(windowsVerification).sort().join() === "expectedSignerSha256,powershellPath,powershellSha256"
      && /^[a-f0-9]{64}$/u.test(windowsVerification.expectedSignerSha256), "Invalid Windows signature requirement");
    const { expectedSignerSha256, ...tools } = structuredClone(windowsVerification);
    windows = { expectedSignerSha256, tools: validateWindowsAuthenticodeTools(tools) };
    if (installerFile === null) fail("RELEASE_WINDOWS_INSTALLER_REQUIRED");
  }
  const nsis = nsisVerification === undefined ? null : structuredClone(validateNsisExtractionTools(nsisVerification));
  if (nsis && installerFile === null) fail("RELEASE_NSIS_INSTALLER_REQUIRED");
  const packageFiles = await createReleaseFileSnapshot(packageRoot), project = await createReleaseFileSnapshot(projectRoot), tools = await createReleaseFileSnapshot(toolRoot);
  for (const name of TOOL_FILES) await tools.read(name);
  const snapshots = [packageFiles, project, tools], compared = new Set(), additionalBaselines = new Map();
  let installer = null;
  if (installerFile !== null) {
    assert.ok(typeof installerFile === "string" && installerFile);
    const absolute = path.resolve(installerFile), source = await createReleaseFileSnapshot(path.dirname(absolute));
    await source.read(path.basename(absolute)); installer = source.inventory()[0]; snapshots.push(source);
  }
  return {
    packageFiles, project, compared,
    json: async (snapshot, name) => JSON.parse((await snapshot.read(name)).toString("utf8")),
    async compare(name, baseline = name) {
      const [actual, expected] = await Promise.all([packageFiles.read(name), project.read(baseline)]);
      assert.equal(hash(actual), hash(expected), `Packaged bytes differ: ${name}`); compared.add(name); return actual;
    },
    async trustedNode(file) {
      const absolute = path.resolve(file), source = await createReleaseFileSnapshot(path.dirname(absolute));
      await source.read(path.basename(absolute)); await source.read("LICENSE"); snapshots.push(source);
      for (const value of source.inventory()) additionalBaselines.set(`trusted_node/${value.path}`, { source: "trusted_node", ...value });
    },
    async verifyHeadquartersSources() {
      // The collector also reads the lock; capture it before collecting. Only
      // the managed top-level dependency connection has a separate real root.
      await project.read("package-lock.json");
      const dependencies = await createManagedDependencySnapshot(projectRoot);
      if (dependencies) snapshots.push(dependencies);
      const canonical = await collectHeadquartersRuntimeSources(projectRoot);
      for (const [name, expected] of canonical) {
        const dependency = name.startsWith("node_modules/");
        if (dependency && !dependencies) fail("RELEASE_PATH_REJECTED");
        const bytes = await (dependency ? dependencies : project).read(name === STAFF_PAYROLL_BASIS_ASSET
          ? `src-tauri/resources/headquarters/${name}` : name);
        assert.equal(hash(bytes), hash(expected), `HQ canonical source changed: ${name}`);
      }
      for (const value of dependencies?.inventory() ?? []) additionalBaselines.set(`project/${value.path}`, { source: "project", ...value });
    },
    async approvedAddon(appId) {
      assert.ok(PRODUCT_SPECS.some(spec => spec.appId === appId), "Only approved addon sources may be compared");
      const source = await createReleaseFileSnapshot(path.resolve(projectRoot, "../addons"));
      await source.read("package.json");
      for (const prefix of [`${appId}/server`, `${appId}/src`, `${appId}/web`, "shared"])
        for (const name of await source.files(prefix)) await source.read(name);
      snapshots.push(source);
      for (const value of source.inventory()) additionalBaselines.set(`approved_addons/${value.path}`, { source: "approved_addons", ...value });
    },
    async assertUnchanged() { for (const snapshot of snapshots) await snapshot.assertUnchanged(); },
    async evidence(product, probe, embeddedAndroid = null, formatDeclarationVerification = null, clientFormats = null, androidFormats = null, payrollBasisVerification = null) {
      const files = packageFiles.inventory();
      // Publisher trust and the archive's exact payload are separate facts.
      const windowsAuthenticodeVerification = windows ? await verifyWindowsAuthenticode({ filePath: path.resolve(installerFile),
        expectedBytes: installer.bytes, expectedSha256: installer.sha256, ...windows }) : null;
      const nsisExtractionVerification = nsis ? await verifyNsisExtractionBinding({ installerPath: path.resolve(installerFile),
        expectedBytes: installer.bytes, expectedSha256: installer.sha256, expectedFiles: files, tools: nsis }) : null;
      if (windowsInstallerBuild && (!windows || !nsis || product.edition !== "store"
        || path.resolve(windowsInstallerBuild.configuration.projectRoot) !== path.resolve(projectRoot))) fail("RELEASE_INSTALLER_PROTOCOL_INVALID");
      const installationProtocol = windowsInstallerBuild ? await verifyManagedWindowsInstaller(windowsInstallerBuild.configuration,
        windowsInstallerBuild.profile, path.resolve(installerFile)) : null;
      let embeddedClientFormatVerification = null;
      if (clientFormats) {
        const name = `${product.id}.exe`, executable = await packageFiles.read(name);
        const report = await inspectEmbeddedClientFormats({ bytes: executable, expectedSha256: hash(executable), edition: product.edition, expectedFormats: clientFormats });
        embeddedClientFormatVerification = { method: "tauri_embedded_asset", executable: { path: name, ...named(executable) }, report };
      }
      const androidCompiledFormatVerification = androidFormats ? await inspectAndroidCompiledFormats({
        apkPath: path.join(path.resolve(packageRoot), "paired-hub/server/android-package/app.apk"),
        expectedBytes: embeddedAndroid.bytes, expectedSha256: embeddedAndroid.sha256,
        expectedFormats: androidFormats.formats, tools: androidFormats.tools }) : null;
      for (const snapshot of snapshots) await snapshot.assertUnchanged();
      const toolFiles = tools.inventory();
      const baselines = [...project.inventory().map(value => ({ source: "project", ...value })), ...additionalBaselines.values()]
        .sort((a, b) => `${a.source}/${a.path}` < `${b.source}/${b.path}` ? -1 : 1);
      return validateHeadquartersReleaseEvidence({ schema: RELEASE_EVIDENCE_SCHEMA,
        provenance: { kind: "local_file_verification", remoteAttestation: "not_provided" }, checkedAt: new Date().toISOString(), product,
        extractedPackage: { kind: "extracted_directory", files, inventorySha256: digest(files) }, installerFile: installer,
        comparison: { status: "passed", comparedPaths: [...compared].sort(), uncomparedPaths: files.map(file => file.path).filter(name => !compared.has(name)),
          baselines, baselineSha256: digest(baselines) },
        tool: { nodeVersion: process.version, files: toolFiles, fingerprintSha256: digest(toolFiles) },
        checks: { runtimeProbe: probe ? "passed" : "not_checked", windowsAuthenticode: windowsAuthenticodeVerification ? "passed" : "not_checked",
          androidApkSignature: product.edition === "store" ? (embeddedAndroid?.signatureVerification ? "passed" : "not_checked") : "not_applicable", installation: "not_checked",
          deploymentApproval: "not_recorded", extractionBinding: nsisExtractionVerification ? "passed" : "not_checked",
          ...(installationProtocol ? { windowsInstallerProtocol: "passed" } : {}),
          ...(formatDeclarationVerification ? { formatDeclarations: "passed" } : {}), ...(embeddedClientFormatVerification ? { embeddedClientFormats: "passed" } : {}),
          ...(androidCompiledFormatVerification ? { androidCompiledFormats: "passed" } : {}),
          ...(payrollBasisVerification ? { payrollBasis: "passed" } : {}) }, embeddedAndroid,
        ...(windowsAuthenticodeVerification ? { windowsAuthenticodeVerification } : {}), ...(nsisExtractionVerification ? { nsisExtractionVerification } : {}),
        ...(installationProtocol ? { installationProtocol } : {}),
        ...(formatDeclarationVerification ? { formatDeclarationVerification } : {}), ...(embeddedClientFormatVerification ? { embeddedClientFormatVerification } : {}),
        ...(androidCompiledFormatVerification ? { androidCompiledFormatVerification } : {}),
        ...(payrollBasisVerification ? { payrollBasisVerification } : {}) });
    },
  };
}
async function verifyFormatDeclarations(session, edition, options) {
  if (!Object.hasOwn(options, "formatDeclarations")) return null;
  const expected = structuredClone(validateReleaseFormatDeclarations(options.formatDeclarations, edition));
  if (!options.nsisExtractionVerification) fail("RELEASE_FORMAT_BINDING_REQUIRED");
  const checked = await collectReleaseFormatDeclarations({ edition, compare: (name, baseline) => session.compare(name, baseline) });
  if (Object.keys(expected).some(id => checked.declarations[id] !== expected[id])) fail("RELEASE_FORMAT_DECLARATIONS_MISMATCH");
  return checked;
}
function clientFormatPolicy(options, declarations) {
  if (!Object.hasOwn(options, "clientFormats")) return null;
  const expected = structuredClone(validateClientFormats(options.clientFormats));
  if (!options.nsisExtractionVerification || !declarations) fail("RELEASE_CLIENT_BINDING_REQUIRED");
  if (["deviceSync", "customerWorkspace"].some(key => expected[key] !== declarations.declarations[key])) fail("RELEASE_CLIENT_FORMATS_MISMATCH");
  return expected;
}
function androidFormatPolicy(options) {
  if (!Object.hasOwn(options, "androidCompiledFormats")) return null;
  const value = options.androidCompiledFormats;
  if (!value || Object.keys(value).sort().join() !== "formats,tools") fail("RELEASE_ANDROID_FORMAT_POLICY_INVALID");
  const expected = { formats: structuredClone(validateAndroidCompiledFormats(value.formats)),
    tools: structuredClone(validateAndroidCompiledFormatTools(value.tools)) };
  if (!options.androidApkVerification || !options.nsisExtractionVerification) fail("RELEASE_ANDROID_FORMAT_BINDING_REQUIRED");
  for (const key of ["sevenZipPath", "sevenZipSha256", "sevenZipLibrarySha256"])
    if (expected.tools[key] !== options.nsisExtractionVerification[key]) fail("RELEASE_ANDROID_FORMAT_TOOLS_MISMATCH");
  return expected;
}
async function compareNsisExecutable(session, name) {
  const actual = await session.packageFiles.read(name), original = await session.project.read(`src-tauri/target/release/${name}`), expected = Buffer.from(original);
  const unknown = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_UNK"), nsis = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_NSS"), offset = expected.indexOf(unknown);
  assert.ok(offset >= 0); assert.equal(expected.indexOf(unknown, offset + 1), -1); assert.equal(actual.indexOf(nsis), offset);
  nsis.copy(expected, offset); assert.equal(hash(actual), hash(expected), "Executable differs outside the exact Tauri NSIS marker");
  assert.ok(actual.length > 0); session.compared.add(name); return actual;
}
async function verifyPayrollBasis(session, edition, executableName, executableBytes, options) {
  const prefix = edition === "store" ? "paired-hub" : "resources/headquarters";
  const files = await session.packageFiles.files();
  const present = files.includes(`${prefix}/${STAFF_PAYROLL_BASIS_ASSET}`)
    || files.includes(`${prefix}/scripts/lib/staffPayrollBasisRelease.mjs`)
    || STAFF_PAYROLL_BASIS_SOURCE_PATHS.some(path => files.includes(`${prefix}/${path}`));
  if (!present && !Object.hasOwn(options, "payrollBasis")) return null;
  const verification = await collectPayrollBasisReleaseVerification({ edition,
    compare: (name, baseline) => session.compare(name, baseline),
    executable: { path: executableName, ...named(executableBytes) } });
  if (Object.hasOwn(options, "payrollBasis")) {
    const expected = validatePayrollBasisPin(options.payrollBasis);
    if (JSON.stringify(payrollBasisPin(verification.manifest)) !== JSON.stringify({ manifestSha256: expected.manifestSha256,
      catalogSha256: expected.catalogSha256, codeSetSha256: expected.codeSetSha256 })) fail("RELEASE_PAYROLL_BASIS_MISMATCH");
  }
  return verification;
}

// The managed caller chooses projectRoot/trustedNode. Candidate manifests do
// not choose the baseline. Evidence does not authenticate a remote verifier.
export async function verifyIntegratedPackage(packageRoot, options = {}) {
  const { projectRoot, probe, installerFile } = optionsFor(options, ["androidApkVerification", "windowsAuthenticodeVerification", "nsisExtractionVerification", "formatDeclarations", "clientFormats", "androidCompiledFormats", "windowsInstallerBuild", "payrollBasis"]);
  const androidTools = options.androidApkVerification === undefined ? null : structuredClone(validateAndroidApkTools(options.androidApkVerification));
  const androidFormats = androidFormatPolicy(options);
  const session = await sessionFor(packageRoot, projectRoot, installerFile, options.windowsAuthenticodeVerification, options.nsisExtractionVerification, options.windowsInstallerBuild);
  packageRoot = path.resolve(packageRoot);
  const extracted = await session.packageFiles.files(), windowsScript = "paired-hub/scripts/lib/windowsAuthenticodeVerification.ps1";
  const sourceFiles = extracted.filter(name => /^paired-hub\/(?:scripts|server|src)\/.+\.(?:mjs|js)$/.test(name) || name === windowsScript);
  // Staged bytes alone do not prove this fixed non-JS source is current.
  if (sourceFiles.includes("paired-hub/scripts/lib/windowsAuthenticodeVerification.mjs"))
    assert.ok(sourceFiles.includes(windowsScript), "Roadmap runtime source missing: scripts/lib/windowsAuthenticodeVerification.ps1");
  for (const name of sourceFiles) await session.compare(name, name.slice("paired-hub/".length));
  for (const name of ["server/local-hub/benefitSyncService.js", "server/local-hub/appointmentPaging.js", "server/local-hub/clinicRecoveryService.js",
    "server/local-hub/firstRunRecovery.js", "server/headquarters/connectionSetup.js", "server/headquarters/naverConsulting.js", "src/domain/storeFeatureEligibility.js"])
    assert.ok(sourceFiles.includes(`paired-hub/${name}`), `Roadmap runtime source missing: ${name}`);
  const retiredAddonFiles = extracted.filter(name => isRetiredAddonPath(name.split("/").join(path.sep)));
  assert.deepEqual(retiredAddonFiles, [], "Extracted package still contains a retired desktop workroom");
  const counts = {};
  for (const group of ["paired-hub", "suite-addons", "android-installer"]) {
    const prefix = `src-tauri/resources/${group}/`, expected = (await session.project.files(prefix.slice(0, -1))).map(name => name.slice(prefix.length));
    assert.deepEqual((await session.packageFiles.files(group)).map(name => name.slice(group.length + 1)), expected, `${group} file set mismatch`);
    for (const name of expected) await session.compare(`${group}/${name}`, `${prefix}${name}`);
    counts[group] = expected.length;
  }
  await validateStagedSuiteLayout(path.join(projectRoot, "src-tauri/resources/suite-addons"));
  await validateStagedSuiteLayout(path.join(packageRoot, "suite-addons"));
  const [app, config, windows, release] = await Promise.all(["package.json", "src-tauri/tauri.conf.json", "src-tauri/tauri.windows.conf.json", "src-tauri/platform-release.json"].map(name => session.json(session.project, name)));
  const runtime = await session.json(session.packageFiles, "paired-hub/runtime-manifest.json");
  assert.equal(app.version, release.windows.version); assert.equal(windows.version, release.windows.version);
  assert.equal(config.version, release.android.versionName); assert.equal(config.bundle.android.versionCode, release.android.versionCode);
  assert.equal(runtime.appPackageVersion, app.version); assert.equal(runtime.windowsAppVersion, release.windows.version);
  assert.equal(runtime.embeddedAndroidVersionName, release.android.versionName); assert.equal(runtime.embeddedAndroidVersionCode, release.android.versionCode);
  const androidPrefix = "paired-hub/server/android-package/", apk = await session.json(session.packageFiles, `${androidPrefix}manifest.json`);
  for (const key of ["packageId", "versionName", "versionCode", "bytes"]) assert.equal(apk[key], release.android[key]);
  for (const key of ["sha256", "signerSha256"]) assert.equal(apk[key].toUpperCase(), release.android[key].toUpperCase());
  assert.deepEqual(apk.abi, release.android.abi);
  const apkBytes = await session.packageFiles.read(`${androidPrefix}app.apk`);
  assert.equal(apkBytes.length, apk.bytes); assert.equal(hash(apkBytes), apk.sha256.toLowerCase());
  for (const product of PRODUCT_SPECS) {
    await session.approvedAddon(product.appId);
    const verified = await validatePayload(path.join(packageRoot, "suite-addons", product.appId), product);
    await validatePayloadSource(verified.manifest, path.join(projectRoot, "../addons"), product.appId);
  }
  const executable = await compareNsisExecutable(session, "bodyconditioner-charting-demo.exe");
  const payroll = await verifyPayrollBasis(session, "store", "bodyconditioner-charting-demo.exe", executable, options);
  for (const name of extracted) await session.packageFiles.read(name);
  // Finish all content/edition/executable comparisons before candidate code.
  await session.assertUnchanged();
  const signatureVerification = androidTools ? await verifyAndroidApkSignature({ apkPath: path.join(packageRoot, androidPrefix, "app.apk"),
    expectedBytes: apk.bytes, expectedSha256: apk.sha256.toLowerCase(), expectedSignerSha256: apk.signerSha256.toLowerCase(), tools: androidTools }) : null;
  if (androidTools) await session.assertUnchanged();
  const formats = await verifyFormatDeclarations(session, "store", options);
  const clientFormats = clientFormatPolicy(options, formats);
  const startup = probe ? verifyPairedHubStartup(path.join(packageRoot, "paired-hub")) : null;
  const releaseEvidence = await session.evidence({ id: "bodyconditioner-charting-demo", edition: "store", platform: "windows", version: release.windows.version }, probe,
    { packageId: apk.packageId, versionName: apk.versionName, versionCode: apk.versionCode, abi: apk.abi, bytes: apk.bytes,
      sha256: apk.sha256.toLowerCase(), declaredSignerSha256: apk.signerSha256.toLowerCase(), ...(signatureVerification ? { signatureVerification } : {}) }, formats, clientFormats, androidFormats, payroll);
  return { passed: true, version: release.windows.version, startup, counts, canonicalSources: sourceFiles.length,
    executable: { sha256: hash(executable).toUpperCase(), bundleMarker: "NSS" },
    android: { version: apk.versionName, code: apk.versionCode, bytes: apk.bytes, sha256: apk.sha256 },
    scope: "all extracted resource bytes, current domain source sets, app executable and bundled APK; not installed UI/device acceptance", releaseEvidence };
}
function probeHeadquarters(root) {
  const env = { ...process.env }; delete env.NODE_OPTIONS; delete env.NODE_PATH;
  return HQ_RUNTIME_ENTRIES.map(([entry, marker]) => {
    const result = spawnSync(path.join(root, HQ_RUNTIME_EXECUTABLE), [path.join(root, entry), "--help"],
      { cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 });
    assert.equal(result.status, 0, `HQ packaged entry cannot load: ${entry}`); assert.ok(result.stdout.includes(marker), `HQ help result missing: ${entry}`);
    assert.doesNotMatch(result.stdout, /^READY /m, "Help must not start an app service"); return { entry, exitCode: result.status, mode: "help_only" };
  });
}
export async function verifyHeadquartersPackage(packageRoot, options = {}) {
  const { projectRoot, probe, installerFile } = optionsFor(options, ["trustedNode", "windowsAuthenticodeVerification", "nsisExtractionVerification", "formatDeclarations", "clientFormats", "payrollBasis"]), trustedNode = path.resolve(options.trustedNode ?? process.execPath);
  const session = await sessionFor(packageRoot, projectRoot, installerFile, options.windowsAuthenticodeVerification, options.nsisExtractionVerification); packageRoot = path.resolve(packageRoot);
  const [app, base, windows, hq] = await Promise.all(["package.json", "src-tauri/tauri.conf.json", "src-tauri/tauri.windows.conf.json", "src-tauri/tauri.headquarters.conf.json"].map(name => session.json(session.project, name)));
  assert.equal(hq.identifier, "kr.co.bodyconditioner.headquarters"); assert.notEqual(hq.identifier, base.identifier);
  assert.equal(hq.mainBinaryName, "bodyconditioner-headquarters"); assert.deepEqual(hq.bundle.resources, ["resources/headquarters/"]);
  assert.equal(windows.version, app.version); assert.match(hq.build.beforeBuildCommand, /stage:headquarters-runtime.*build:client:headquarters/);
  const prefix = "resources/headquarters", stagedPrefix = `src-tauri/${prefix}`, packaged = path.join(packageRoot, prefix);
  const contents = await session.packageFiles.files(), staged = (await session.project.files(stagedPrefix)).map(name => name.slice(stagedPrefix.length + 1));
  const packagedFiles = (await session.packageFiles.files(prefix)).map(name => name.slice(prefix.length + 1));
  assert.deepEqual(packagedFiles, staged, "HQ resource file set differs from staged build");
  assert.deepEqual(contents.filter(name => /(?:^|\/)(?:paired-hub|android-installer|suite-addons)(?:\/|$)|(?:^|\/)adb\.exe$|\.(?:apk|sqlite|sqlite3|pem|p12|key)$/i.test(name)), [],
    "HQ package must not contain mobile/store assets, operational databases or keys");
  for (const name of staged) await session.compare(`${prefix}/${name}`, `${stagedPrefix}/${name}`);
  await session.verifyHeadquartersSources();
  await session.trustedNode(trustedNode);
  const runtime = await verifyHeadquartersRuntime(packaged, { projectRoot, probe: false, trustedNode });
  const embedded = await compareNsisExecutable(session, `${hq.mainBinaryName}.exe`);
  const payroll = await verifyPayrollBasis(session, "headquarters", `${hq.mainBinaryName}.exe`, embedded, options);
  for (const name of contents) await session.packageFiles.read(name);
  await session.assertUnchanged();
  const formats = await verifyFormatDeclarations(session, "headquarters", options);
  const clientFormats = clientFormatPolicy(options, formats);
  const runtimeProbes = probe ? probeHeadquarters(packaged) : [];
  const releaseEvidence = await session.evidence({ id: hq.mainBinaryName, edition: "headquarters", platform: "windows", version: app.version }, probe, null, formats, clientFormats, null, payroll);
  return { passed: true, edition: "headquarters", version: app.version, resources: packagedFiles.length, sources: runtime.sources, runtimeProbes,
    executable: { bytes: embedded.length, sha256: hash(embedded) },
    scope: "extracted HQ installer bytes, canonical runtime closure and edition separation; not installed UI or NAS acceptance", releaseEvidence };
}
