import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DESKTOP_CHANNEL } from './desktopChannel.js';

export const DESKTOP_ENTRY_FILES = Object.freeze(['central-email-entry.config.json', 'store-self-registration.config.json']);
const fail = () => { throw Object.assign(new Error('HQ_SELF_REGISTRATION_CONFIGURATION_INVALID'), { code: 'HQ_SELF_REGISTRATION_CONFIGURATION_INVALID' }); };
export function assertDesktopEntryPublicCertificate(value) {
  if (typeof value?.clientCaPem !== 'string' || !/^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----\s*$/.test(value.clientCaPem)) fail();
}

// Installed public trust anchors belong to the executable's channel. The
// renderer cannot choose this path, endpoint, organization or certificate.
export const packagedDesktopEntryDirectory = () => join(dirname(fileURLToPath(import.meta.url)), 'entry-config',
  DESKTOP_CHANNEL.publicRelease ? 'stable' : DESKTOP_CHANNEL.channel);

// These files deliberately contain public settings only. Unlike a user-owned
// key vault, an installed application's directory can be readable by all users.
// Keep the existing private-profile loader unchanged and fence this exact file.
export function readPackagedDesktopEntryFile(directory, filename) {
  if (!DESKTOP_ENTRY_FILES.includes(filename)) fail();
  const path = join(resolve(directory), filename);
  let initial;
  try { initial = lstatSync(path, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!initial.isFile() || initial.isSymbolicLink() || initial.nlink !== 1n || initial.size > 16384n) fail();
  const root = realpathSync(directory), actual = realpathSync(path), inside = relative(root, actual);
  if (inside !== filename || isAbsolute(inside)) fail();
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const same = info => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink'].every(key => info[key] === initial[key]);
  try {
    if (!same(fstatSync(fd, { bigint: true }))) fail();
    const bytes = readFileSync(fd);
    if (!same(fstatSync(fd, { bigint: true })) || !same(lstatSync(path, { bigint: true }))
      || realpathSync(directory) !== root || realpathSync(path) !== actual || !bytes.equals(readFileSync(path))) fail();
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    assertDesktopEntryPublicCertificate(value); return value;
  } catch { fail(); }
  finally { closeSync(fd); }
}
