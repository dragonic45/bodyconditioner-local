import { readFile } from 'node:fs/promises';
import { renderManual } from './offlineManual.mjs';
import { join, relative } from 'node:path';

// These modules provide live service entry points. Shared types, persistence of
// older records and the local employee/device authorization contract stay usable.
const screens = new Set([
  'src/SocialLoginOptions.jsx', 'src/StoreTrialGuide.jsx', 'src/MarketInsightsPage.jsx',
  'src/BusinessWorkspace.jsx', 'src/HeadquartersDirectoryPanel.jsx', 'src/TossReceiptInbox.jsx',
]);
const serviceClients = new Set([
  'src/native/storeSubscriptionNativeClient.js', 'src/native/storeSubscriptionSiteNativeClient.js',
  'src/native/storeSupportSiteNativeClient.js', 'src/native/storeUsageNativeClient.js',
  'src/native/storeTrialNativeClient.js', 'src/usePublicDesktopSubscription.js',
]);

export function localBundleBoundary() {
  let root;
  function source(id) {
    return relative(root, id.split('?')[0]).replaceAll('\\', '/');
  }
  return {
    name: 'local-bundle-boundary',
    apply: (_config, env) => env.command === 'build' && env.mode === 'store-local',
    configResolved(config) { root = config.root; },
    async buildStart() {
      const manualPath = join(root, 'src/manual/local-manual.json');
      const guide = await readFile(manualPath, 'utf8');
      this.emitFile({ type: 'asset', fileName: 'user-manual.json', source: guide });
      this.emitFile({ type: 'asset', fileName: 'user-manual.html', source: renderManual(JSON.parse(guide)) });
    },
    transform(_code, id) {
      // Ignore unused screen-only styles and initializers. An actual reference
      // still includes the screen and fails the check below, even in a lazy chunk.
      if (screens.has(source(id))) return { moduleSideEffects: false };
    },
    generateBundle(_output, bundle) {
      const found = new Set();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const [id, mod] of Object.entries(chunk.modules)) {
          if (!mod.renderedLength) continue;
          const file = source(id);
          if (screens.has(file) || serviceClients.has(file)
            || file.startsWith('src/connected/') || file.startsWith('src/ai-credit/')) found.add(file);
        }
      }
      if (found.size) this.error('LOCAL_BUNDLE_REMOTE_SERVICE: ' + [...found].sort().join(', '));
    },
  };
}

