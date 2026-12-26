import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCentralEmailEntryStorage } from './centralEmailEntryStorage.js';
import { inspectEmployeeBackupPrivatePath, openEmployeeBackupExactFile } from '../headquarters/employeeBackupPrivateStorage.js';
import { protectWindowsUserSecret, unprotectWindowsUserSecret } from '../../scripts/lib/headquartersFirstConnectionSecrets.mjs';

const fail = () => { throw Object.assign(new Error('HQ_CENTRAL_SOCIAL_LOCAL_STORAGE_UNAVAILABLE'), { code: 'HQ_CENTRAL_SOCIAL_LOCAL_STORAGE_UNAVAILABLE' }); };

// Separate encrypted record in the existing private request namespace. Nothing
// here is copied to business backup, the WebView, or the account chooser.
export function createCentralSocialLoginStorage({ directory, realmId, deviceId,
  custody = createCentralEmailEntryStorage(directory), protect = protectWindowsUserSecret,
  unprotect = unprotectWindowsUserSecret, purpose = 'social-login' } = {}) {
  if (!['social-login', 'account-closure'].includes(purpose)) fail();
  const path = join(custody.directory, purpose === 'account-closure' ? 'account-closure.enc' : 'social-current.enc');
  const scope = `bodyconditioner/${purpose === 'account-closure' ? 'pc-account-closure' : 'pc-social'}/${createHash('sha256').update(JSON.stringify([resolve(directory).toLowerCase(), realmId, deviceId])).digest('hex')}`;
  return {
    assertCurrent() {
      try { custody.assertCurrent(); } catch { fail(); }
    },
    verifyAccess() {
      try { custody.verifyAccess?.(); } catch { fail(); }
    },
    async prepareForBegin() {
      try {
        await custody.prepare();
        if (custody.journal) custody.journal.prepareForBegin();
        custody.assertCurrent();
      } catch { fail(); }
    },
    async read() {
      if (purpose === 'account-closure' && custody.verifyAccess) custody.verifyAccess();
      else custody.assertCurrent();
      if (custody.journal) return custody.journal.read(purpose);
      try { lstatSync(path); } catch (error) { if (error.code === 'ENOENT') return null; fail(); }
      const file = openEmployeeBackupExactFile(path, { maxBytes: purpose === 'account-closure' ? 262144 : 65536 });
      try {
        const value = JSON.parse(await unprotect(file.read().toString('utf8'), scope));
        file.assertCurrent(); return value;
      } catch { fail(); } finally { file.close(); }
    },
    async write(value, assertCurrent = () => {}) {
      assertCurrent();
      if (custody.journal) {
        custody.journal.write(purpose, value, { guard: assertCurrent });
        return;
      }
      const encrypted = await protect(JSON.stringify(value), scope); assertCurrent();
      await custody.prepare(); assertCurrent();
      const parent = inspectEmployeeBackupPrivatePath(custody.directory, { directory: true });
      const staged = join(custody.directory, `social-write-${randomBytes(16).toString('hex')}.tmp`);
      const fd = openSync(staged, 'wx', 0o600);
      try { writeFileSync(fd, encrypted); fsyncSync(fd); } finally { closeSync(fd); }
      parent.assertCurrent(); assertCurrent(); renameSync(staged, path);
    },
  };
}
