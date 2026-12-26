import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { createEmployeeBackupPrivateDirectory, inspectEmployeeBackupPrivatePath } from "../headquarters/employeeBackupPrivateStorage.js";
import { createHeadquartersStorageInspector } from "../headquarters/storageInspection.js";
import { readHeadquartersFirstConnectionWindowsUser } from "../../scripts/lib/headquartersFirstConnectionSecrets.mjs";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const present = path => { try { lstatSync(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } };

// Keep an existing credential location exact. New Windows credentials use a
// user-private namespace, because AppData ancestors can allow app capabilities
// to replace directories even when the application's own leaf is private.
// The native runtime supplies this path; renderer input cannot select it.
export async function prepareAdministratorCredentialDirectory(directory, { userDirectory = homedir() } = {}) {
  const inspect = createHeadquartersStorageInspector();
  const application = inspect(directory, { directory: true }), originalPath = realpathSync(application.path);
  if (originalPath.toLowerCase() !== application.path.toLowerCase()) fail("HQ_ADMIN_CREDENTIAL_DIRECTORY_INVALID");
  const legacy = join(application.path, "administrator-credentials");
  if (present(legacy) || process.platform !== "win32") {
    inspectEmployeeBackupPrivatePath(application.path, { directory: true, privateLeaf: false });
    if (present(legacy)) inspectEmployeeBackupPrivatePath(legacy, { directory: true });
    return legacy;
  }
  const userRoot = resolve(userDirectory);
  inspectEmployeeBackupPrivatePath(userRoot, { directory: true, privateLeaf: false });
  const user = await readHeadquartersFirstConnectionWindowsUser();
  const scope = createHash("sha256").update(`${user.sid}:${originalPath.toLowerCase()}`).digest("hex");
  let current = userRoot;
  for (const component of [".bodyconditioner", "administrator-credentials", scope]) {
    current = join(current, component);
    if (!inspect(current, { directory: true, allowMissing: true }).info) {
      try { await createEmployeeBackupPrivateDirectory(current); }
      catch (error) { if (error.code !== "EEXIST" && error.code !== "HQ_EMPLOYEE_BACKUP_PATH_EXISTS") throw error; }
    }
    inspectEmployeeBackupPrivatePath(current, { directory: true });
  }
  const after = lstatSync(application.path);
  if (after.dev !== application.info.dev || after.ino !== application.info.ino || after.isSymbolicLink()
    || realpathSync(application.path) !== originalPath || present(legacy)) fail("HQ_ADMIN_CREDENTIAL_DIRECTORY_CHANGED");
  return current;
}
