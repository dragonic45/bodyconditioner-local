import { readPackagedDesktopEntryFile, DESKTOP_ENTRY_FILES } from '../../server/local-hub/desktopEntryConfiguration.js';
import { validateStoreSelfRegistrationConfig } from '../../server/local-hub/storeSelfRegistrationBridge.js';

// Build-time opt-in, never a renderer or runtime environment override. Public
// anchors require an explicit validation/stable channel and exact destination.
// Secret/issuer/connection packages do not match the exact settings schema.
export function desktopEntryReleaseAssets({ directory = process.env.BC_DESKTOP_ENTRY_CONFIG_DIRECTORY,
  channel = process.env.BC_DESKTOP_ENTRY_CONFIG_CHANNEL,
  expected = { endpoint: process.env.BC_DESKTOP_ENTRY_EXPECTED_ENDPOINT,
    organizationId: process.env.BC_DESKTOP_ENTRY_EXPECTED_ORGANIZATION,
    audienceId: process.env.BC_DESKTOP_ENTRY_EXPECTED_AUDIENCE }, required = false } = {}) {
  if (!directory && !channel) {
    if (required) throw new Error('DESKTOP_ENTRY_RELEASE_CONFIG_REQUIRED');
    return new Map();
  }
  if (!directory || !['validation', 'stable'].includes(channel)) throw new Error('DESKTOP_ENTRY_RELEASE_CHANNEL_REQUIRED');
  if (!expected?.endpoint || !expected.organizationId || !expected.audienceId) throw new Error('DESKTOP_ENTRY_RELEASE_DESTINATION_REQUIRED');
  const result = new Map();
  for (const filename of DESKTOP_ENTRY_FILES) {
    const value = readPackagedDesktopEntryFile(directory, filename);
    if (value === null) continue;
    validateStoreSelfRegistrationConfig(value, { schema: filename === 'central-email-entry.config.json' ? 'BC-CENTRAL-EMAIL-CONFIG-1' : 'BC-STORE-SELF-REGISTRATION-CONFIG-1' });
    if (value.endpoint !== expected.endpoint || value.organizationId !== expected.organizationId || value.audienceId !== expected.audienceId)
      throw new Error('DESKTOP_ENTRY_RELEASE_DESTINATION_MISMATCH');
    result.set(`server/local-hub/entry-config/${channel}/${filename}`, Buffer.from(`${JSON.stringify(value, null, 2)}\n`));
  }
  if (!result.size || required && !result.has(`server/local-hub/entry-config/${channel}/central-email-entry.config.json`))
    throw new Error('DESKTOP_ENTRY_RELEASE_CONFIG_REQUIRED');
  return result;
}
