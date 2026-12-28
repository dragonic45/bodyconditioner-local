import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

// These modules are not part of a recording-only runtime, even if the build
// machine has development models installed.
export const speechModules = new Set([
  'liveCaptionAssets.js', 'liveCaptionWorker.js', 'qwenDecoder.js', 'utteranceCut.js',
]);

// Old LAN stages may still contain services removed from this edition.
const retiredSources = [
  'server/local-hub/storePaymentMethodRegistrationBridge.js',
  'server/local-hub/storeSubscriptionSiteBridge.js',
  'server/local-hub/storeSupportSiteBridge.js',
  'server/local-hub/centralEmailEntryBridge.js',
  'server/local-hub/centralSocialEntryBridge.js',
  'server/local-hub/newStorePcInstallation.js',
  'scripts/lib/releaseVerificationJobs.mjs',
  'server/headquarters/releaseVerificationNative.js',
];

export function localHubSourcePlan(files) {
  const paths = new Set();
  const seen = new Set(retiredSources.map(name => name.toLowerCase()));
  for (const name of files) {
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error('Duplicate or retired local hub source: ' + name);
    seen.add(key);
    paths.add(name);
  }
  return paths;
}

// The source check and the copy step must use the same module contents.
// Keep the recording API and the TLS route identifier without starting a
// speech worker or shipping the private relay connector.
export async function localHubOverrides(projectRoot) {
  const marker = 'src/domain/localRuntime.js';
  const source = await readFile(join(projectRoot, marker), 'utf8');
  const declaration = 'export const LOCAL_RUNTIME = false;';
  if (source.split(declaration).length !== 2) throw new Error('LOCAL_RUNTIME_DECLARATION_REQUIRED');
  return new Map([
    [marker, source.replace(declaration, 'export const LOCAL_RUNTIME = true;')],
    ['server/local-hub/recordingBackend.js', 'export const createLiveCaptionEngine = () => null;\n'],
    ['server/local-hub/staffHttpsRelay.js', [
      "export const STAFF_RELAY_ACCESS_PATH = '/staff-private/v1/relay-settings';",
      'export const readStaffRelayConfiguration = async () => null;',
      'export const staffRelayPhoneSettings = () => null;',
      'export const startStaffRelayConnector = () => null;',
      '',
    ].join('\n')],
  ]);
}

// Never delete an earlier package, its models, or externally supplied files.
// Only a clean stage or a previous local-only stage can be reused.
export async function assertLocalHubStage(runtimeRoot) {
  const root = await lstat(runtimeRoot).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!root) return;
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error('LOCAL_RUNTIME_CLEAN_STAGE_REQUIRED: root');
  // A junction or shared file would let a local rebuild write into another edition.
  async function checkTree(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await checkTree(path);
      else if (!entry.isFile() || (await lstat(path)).nlink !== 1) {
        throw new Error('LOCAL_RUNTIME_CLEAN_STAGE_REQUIRED: linked or special file');
      }
    }
  }
  await checkTree(runtimeRoot);
  const forbidden = [
    ...retiredSources,
    'chart-speech', 'private-tunnel', 'server/local-hub/entry-config', 'server/headquarters/start.mjs',
    'src/domain/liveCaption.js', ...Array.from(speechModules, name => 'server/local-hub/' + name),
  ];
  for (const name of forbidden) {
    const found = await lstat(join(runtimeRoot, name)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (found) throw new Error('LOCAL_RUNTIME_CLEAN_STAGE_REQUIRED: ' + name);
  }
  const manifest = await readFile(join(runtimeRoot, 'runtime-manifest.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (manifest !== undefined && JSON.parse(manifest).localOnly !== true) {
    throw new Error('LOCAL_RUNTIME_CLEAN_STAGE_REQUIRED: runtime-manifest.json');
  }
}
