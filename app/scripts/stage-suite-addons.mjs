import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDir, '..', '..');
const tauriResources = path.resolve(scriptDir, '..', 'src-tauri', 'resources');
const destinationRoot = path.join(tauriResources, 'suite-addons');
const legacyDestinationRoot = path.join(tauriResources, 'paired-hub', 'suite-addons');

export const PRODUCT_SPECS = Object.freeze([]);

export function isRetiredAddonPath(relative) {
  const segments = relative.split(path.sep);
  const suiteIndex = segments.findIndex(segment => segment.toLowerCase() === 'suite-addons');
  const retiredSuiteDirectory = suiteIndex >= 0
    && ['marketing', 'reservation'].includes(segments[suiteIndex + 1]?.toLowerCase());
  return retiredSuiteDirectory
    || ['bcmarketing.exe', 'bcreservation.exe'].includes(segments.at(-1)?.toLowerCase());
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex').toUpperCase();
}

export function assertSafeManifestPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\\')) {
    throw new Error('suite payload manifest contains an unsafe path');
  }
  const normalized = path.posix.normalize(value);
  if (normalized !== value || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    throw new Error('suite payload manifest contains an unsafe path');
  }
  return normalized;
}

export async function validatePayload(payloadRoot, expected) {
  const manifestPath = path.join(payloadRoot, 'package-manifest.json');
  const manifestBytes = await readFile(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.product !== expected.product
      || manifest.version !== expected.version
      || manifest.scope !== 'synthetic-desktop-suite'
      || !Array.isArray(manifest.files)) {
    throw new Error(`suite payload identity mismatch: ${expected.appId}`);
  }

  const seen = new Set();
  for (const entry of manifest.files) {
    const relativePath = assertSafeManifestPath(entry?.path);
    if (seen.has(relativePath)) throw new Error(`duplicate suite payload path: ${relativePath}`);
    seen.add(relativePath);
    const absolutePath = path.resolve(payloadRoot, ...relativePath.split('/'));
    if (!absolutePath.startsWith(`${path.resolve(payloadRoot)}${path.sep}`)) {
      throw new Error(`suite payload escaped its root: ${relativePath}`);
    }
    const info = await stat(absolutePath);
    if (!info.isFile() || info.size !== entry.bytes) {
      throw new Error(`suite payload size mismatch: ${relativePath}`);
    }
    const digest = sha256(await readFile(absolutePath));
    if (digest !== String(entry.sha256 ?? '').toUpperCase()) {
      throw new Error(`suite payload hash mismatch: ${relativePath}`);
    }
  }
  if (!seen.has(expected.executable)) {
    throw new Error(`suite payload executable missing: ${expected.executable}`);
  }
  return { manifest, manifestBytes, manifestSha256: sha256(manifestBytes) };
}

// A valid old manifest proves integrity, not that today's fixes were packaged.
// Check the complete copied source set so new modules cannot silently go missing.
export async function validatePayloadSource(manifest, addonsRoot, appId) {
  if (!PRODUCT_SPECS.some(spec => spec.appId === appId)) throw new Error('unsupported suite app');
  const canonicalFiles = new Map();
  async function collect(relativeDirectory) {
    const directory = path.join(addonsRoot, ...relativeDirectory.split('/'));
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = `${relativeDirectory}/${entry.name}`;
      if (entry.isDirectory()) await collect(relative);
      else if (entry.isFile()) canonicalFiles.set(`app/${relative}`, path.join(directory, entry.name));
      else throw new Error(`suite source is not a regular file: ${relative}`);
    }
  }
  canonicalFiles.set('app/package.json', path.join(addonsRoot, 'package.json'));
  for (const directory of [`${appId}/server`, `${appId}/src`, `${appId}/web`, 'shared']) await collect(directory);
  const packagedFiles = new Map(manifest.files.filter(entry => entry.path.startsWith('app/')).map(entry => [entry.path, entry]));
  for (const [relative, file] of canonicalFiles) {
    const packaged = packagedFiles.get(relative);
    if (!packaged) throw new Error(`suite payload source missing; rebuild ${appId}: ${relative}`);
    if (sha256(await readFile(file)) !== String(packaged.sha256).toUpperCase()) {
      throw new Error(`suite payload source stale; rebuild ${appId}: ${relative}`);
    }
  }
  for (const relative of packagedFiles.keys()) {
    if (!canonicalFiles.has(relative)) throw new Error(`suite payload source retired; rebuild ${appId}: ${relative}`);
  }
}

export async function validateStagedSuiteLayout(suiteRoot, expectedSpecs = PRODUCT_SPECS) {
  const expectedApps = expectedSpecs.map(spec => spec.appId).sort();
  const entries = await readdir(suiteRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new Error(`suite staging contains a link: ${entry.name}`);
    if (entry.name === 'suite-bundle-manifest.json') {
      if (!entry.isFile()) throw new Error('suite bundle manifest is not a file');
    } else if (!entry.isDirectory() || !expectedApps.includes(entry.name)) {
      throw new Error(`suite staging contains a retired or unexpected entry: ${entry.name}`);
    }
  }
  const actualApps = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  if (JSON.stringify(actualApps) !== JSON.stringify(expectedApps)) {
    throw new Error(`suite staging app set mismatch: expected ${expectedApps.join(',')}; received ${actualApps.join(',')}`);
  }
  const bundle = JSON.parse(await readFile(path.join(suiteRoot, 'suite-bundle-manifest.json'), 'utf8'));
  if (bundle.schemaVersion !== 1 || bundle.scope !== 'synthetic-desktop-suite' || !Array.isArray(bundle.apps)) {
    throw new Error('suite bundle manifest identity mismatch');
  }
  if (JSON.stringify(bundle.apps.map(app => app.appId).sort()) !== JSON.stringify(expectedApps)) {
    throw new Error('suite bundle manifest contains a retired or missing app');
  }
  for (const spec of expectedSpecs) {
    const entriesForApp = bundle.apps.filter(app => app.appId === spec.appId);
    if (entriesForApp.length !== 1) throw new Error(`suite bundle manifest app must occur exactly once: ${spec.appId}`);
    const entry = entriesForApp[0];
    const verified = await validatePayload(path.join(suiteRoot, spec.appId), spec);
    if (entry.product !== spec.product
        || entry.version !== spec.version
        || entry.executable !== spec.executable
        || String(entry.packageManifestSha256 ?? '').toUpperCase() !== verified.manifestSha256) {
      throw new Error(`suite bundle manifest metadata mismatch: ${spec.appId}`);
    }
  }
  return { apps: actualApps, manifest: bundle };
}

async function stageSuiteAddons() {
  const temporaryRoot = path.join(tauriResources, `suite-addons.tmp-${process.pid}`);
  if (!temporaryRoot.startsWith(`${tauriResources}${path.sep}`)
      || !destinationRoot.startsWith(`${tauriResources}${path.sep}`)) {
    throw new Error('suite staging destination is outside Tauri resources');
  }
  await rm(temporaryRoot, { recursive: true, force: true });
  await mkdir(temporaryRoot, { recursive: true });
  const stagedApps = [];
  try {
    for (const spec of PRODUCT_SPECS) {
      const verified = await validatePayload(spec.source, spec);
      await validatePayloadSource(verified.manifest, path.join(workspaceRoot, 'addons'), spec.appId);
      const appDestination = path.join(temporaryRoot, spec.appId);
      await mkdir(appDestination, { recursive: true });
      await copyFile(path.join(spec.source, 'package-manifest.json'), path.join(appDestination, 'package-manifest.json'));
      for (const entry of verified.manifest.files) {
        const relativePath = assertSafeManifestPath(entry.path);
        const output = path.join(appDestination, ...relativePath.split('/'));
        await mkdir(path.dirname(output), { recursive: true });
        await copyFile(path.join(spec.source, ...relativePath.split('/')), output);
      }
      await validatePayload(appDestination, spec);
      stagedApps.push({
        appId: spec.appId,
        product: spec.product,
        version: spec.version,
        executable: spec.executable,
        packageManifestSha256: verified.manifestSha256,
      });
    }
    await writeFile(path.join(temporaryRoot, 'suite-bundle-manifest.json'), `${JSON.stringify({
      schemaVersion: 1,
      scope: 'synthetic-desktop-suite',
      apps: stagedApps,
    }, null, 2)}\n`, 'utf8');
    await validateStagedSuiteLayout(temporaryRoot);
    await rm(destinationRoot, { recursive: true, force: true });
    await rename(temporaryRoot, destinationRoot);
    await validateStagedSuiteLayout(destinationRoot);
    if (legacyDestinationRoot.startsWith(`${tauriResources}${path.sep}`)) {
      await rm(legacyDestinationRoot, { recursive: true, force: true });
    }
  } catch (error) {
    await rm(temporaryRoot, { recursive: true, force: true });
    throw error;
  }
  process.stdout.write(`${JSON.stringify({ status: 'staged', destinationRoot, apps: stagedApps })}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  stageSuiteAddons().catch((error) => {
    process.stderr.write(`suite addon staging failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
