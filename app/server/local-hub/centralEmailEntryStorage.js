import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createEmployeeBackupPrivateDirectory, inspectEmployeeBackupPrivatePath, inspectEmployeeBackupPrivatePaths } from '../headquarters/employeeBackupPrivateStorage.js';
import { createHeadquartersStorageInspector } from '../headquarters/storageInspection.js';

const fail = () => { throw Object.assign(new Error('HQ_CENTRAL_EMAIL_LOCAL_STORAGE_UNAVAILABLE'), { code: 'HQ_CENTRAL_EMAIL_LOCAL_STORAGE_UNAVAILABLE' }); };
const present = path => { try { lstatSync(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };

// Existing requests stay at their exact location. New Windows requests use the
// current user's private namespace: AppData ancestors may grant application
// capabilities directory replacement rights. Never loosen those checks or ACLs.
export function createCentralEmailEntryStorage(directory, { platform = process.platform, userDirectory = homedir() } = {}) {
  const root = resolve(directory), legacy = join(root, 'central-email-entry');
  const useLegacy = platform !== 'win32' || present(legacy);
  const userRoot = resolve(userDirectory);
  const scope = createHash('sha256').update(root.toLowerCase()).digest('hex');
  const parents = [join(userRoot, '.bodyconditioner'), join(userRoot, '.bodyconditioner', 'central-email-entry')];
  const selected = useLegacy ? legacy : join(parents[1], scope);
  const inspect = createHeadquartersStorageInspector();
  function assertSelection() {
    try {
      const checked = inspect(root, { directory: true });
      if (realpathSync(root).toLowerCase() !== root.toLowerCase() || (!useLegacy && present(legacy))) fail();
      return checked;
    } catch { fail(); }
  }
  function assertCurrent() {
    try {
      assertSelection();
      // The following exact-file read / protected-directory write checks all
      // ancestors and ACLs. Do not duplicate their OS query on each read.
    } catch { fail(); }
  }
  function localReadiness() {
    if (platform !== 'win32') return;
    try {
      // Match prepare's existing private leaves. Before the first directory
      // exists, creation checks the home solely as a namespace parent.
      const existing = useLegacy || present(selected) ? [selected] : parents.filter(present);
      inspectEmployeeBackupPrivatePaths(existing.length
        ? existing.map(path => ({ path, directory: true }))
        : [{ path: userRoot, directory: true, privateLeaf: false }]);
    } catch (error) {
      // An inconclusive probe cannot promise success or replace prepare().
      if (['HQ_EMPLOYEE_BACKUP_PRIVATE_PARENT_REQUIRED', 'HQ_EMPLOYEE_BACKUP_PRIVATE_PARENT_CHANGED',
        'HQ_PRIVATE_LOCAL_PATH_REQUIRED', 'HQ_NETWORK_STORAGE_NOT_ALLOWED', 'HQ_PATH_INVALID',
        'EACCES', 'EPERM', 'ENOTDIR'].includes(error?.code)) return 'storage-unavailable';
    }
  }
  async function prepare() {
    try {
      const before = assertSelection();
      const directories = useLegacy || present(selected) ? [selected] : [...parents, selected];
      for (const path of directories) {
        if (!present(path)) {
          try { await createEmployeeBackupPrivateDirectory(path); }
          catch (e) { if (!['EEXIST', 'HQ_EMPLOYEE_BACKUP_PATH_EXISTS'].includes(e.code)) throw e; }
        }
        inspectEmployeeBackupPrivatePath(path, { directory: true }).assertCurrent();
      }
      const after = assertSelection();
      if (before.info.dev !== after.info.dev || before.info.ino !== after.info.ino) fail();
      return selected;
    } catch { fail(); }
  }
  return Object.freeze({ directory: selected, assertCurrent, prepare, localReadiness });
}
