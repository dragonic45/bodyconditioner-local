import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { createEmployeeBackupPrivateDirectory, inspectEmployeeBackupPrivatePath } from "./employeeBackupPrivateStorage.js";
import { createHeadquartersStorageInspector } from "./storageInspection.js";
import { readHeadquartersFirstConnectionWindowsUser } from "../../scripts/lib/headquartersFirstConnectionSecrets.mjs";

const fail = code => { throw Object.assign(new Error(code), { code }); };

// AppData can have Windows app-capability ACLs. Enrollment custody is a
// separate user-private directory; the installed connection stays in AppData.
// This is native-only configuration, never a path supplied by a UI request.
export async function preparePcEnrollmentStateDirectory(directory, { userDirectory = homedir() } = {}) {
  const application = createHeadquartersStorageInspector()(directory, { directory: true });
  const originalPath = realpathSync(application.path);
  if (originalPath.toLowerCase() !== application.path.toLowerCase()) fail("HQ_PC_ENROLLMENT_LOCAL_INVALID");
  const legacy = readdirSync(application.path).some(name => /^hq-enrollment-.*\.json$/u.test(name));
  if (legacy || process.platform !== "win32") {
    inspectEmployeeBackupPrivatePath(application.path, { directory: true, privateLeaf: false });
    return application.path;
  }
  const userRoot = resolve(userDirectory);
  inspectEmployeeBackupPrivatePath(userRoot, { directory: true, privateLeaf: false });
  const user = await readHeadquartersFirstConnectionWindowsUser();
  const scope = createHash("sha256").update(`${user.sid}:${originalPath.toLowerCase()}`).digest("hex");
  let current = userRoot;
  for (const component of [".bodyconditioner", "pc-enrollment", scope]) {
    current = join(current, component);
    const existing = createHeadquartersStorageInspector()(current, { directory: true, allowMissing: true });
    if (!existing.info) {
      try { await createEmployeeBackupPrivateDirectory(current); }
      catch (error) { if (error.code !== "EEXIST" && error.code !== "HQ_EMPLOYEE_BACKUP_PATH_EXISTS") throw error; }
    }
    // Never repair the ACL of an existing directory or accept a namespace
    // replaced while preparing it. No keys are generated until this passes.
    inspectEmployeeBackupPrivatePath(current, { directory: true });
  }
  const currentApplication = lstatSync(application.path);
  if (currentApplication.dev !== application.info.dev || currentApplication.ino !== application.info.ino
    || currentApplication.isSymbolicLink() || realpathSync(application.path) !== originalPath
    || readdirSync(application.path).some(name => /^hq-enrollment-.*\.json$/u.test(name))) {
    fail("HQ_PC_ENROLLMENT_LOCAL_CHANGED");
  }
  return current;
}
