import { constants, lstatSync, realpathSync, mkdirSync, openSync, closeSync, fstatSync,
  readSync, writeSync, fsyncSync, statfsSync } from "node:fs";
import { dirname, resolve, parse, join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { protectNewDirectory } from "../../scripts/lib/headquartersCertificates.mjs";
import { createHeadquartersStorageInspector } from "./storageInspection.js";
import { backupCleanupFail as fail } from "./employeeBackupCleanupFiles.js";

const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const executable = () => join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
const aclScript = String.raw`$ErrorActionPreference='Stop'
$items=ConvertFrom-Json $env:BC_HQ_BACKUP_STORAGE_CHECK
$user=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted=@($user,'S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
$parentMask=[int64]([Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership)
foreach($item in $items) {
  $attributes=[IO.File]::GetAttributes($item.path)
  if($attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'reparse' }
  $acl=if($attributes -band [IO.FileAttributes]::Directory) { [IO.Directory]::GetAccessControl($item.path) } else { [IO.File]::GetAccessControl($item.path) }
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw 'owner' }
  $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  if(-not $rules.Count) { throw 'missing ACL' }
  foreach($rule in $rules) {
    if($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) { continue }
    if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted) {
      if($item.private -or ([int64]$rule.FileSystemRights -band $parentMask)) { throw 'unprotected' }
    }
  }
}
'PRIVATE'`;

// Verify effective namespace ownership/protection, not merely a local drive or
// chmod on Windows. Privileged OS administrators remain outside this boundary.
export function inspectEmployeeBackupPrivatePath(input, { directory = false, allowMissing = false, privateLeaf = true } = {}) {
  return inspectEmployeeBackupPrivatePaths([{ path: input, directory, allowMissing, privateLeaf }])[0];
}
// Verify every selected private file/directory in one OS ACL query. Ancestors
// retain namespace checks; only explicitly selected leaves require privacy.
export function inspectEmployeeBackupPrivatePaths(inputs) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 100) fail("PRIVATE_INPUT_INVALID");
  // Reuse the existing per-inspection drive classification cache across this
  // one batch. Every selected path/ancestor and its ACL is still inspected;
  // querying the same Windows drive once per leaf added subprocess latency.
  const inspect = createHeadquartersStorageInspector();
  const descriptions = inputs.map(input => describePrivatePath(input, inspect)), merged = new Map();
  for (const { nodes } of descriptions) for (const node of nodes) {
    const previous = merged.get(node.path);
    if (previous && !same(previous.info, node.info)) fail("PRIVATE_PARENT_CHANGED");
    merged.set(node.path, { ...node, private: node.private || !!previous?.private });
  }
  const nodes = [...merged.values()];
  verifyPrivateNodes(nodes);
  return descriptions.map(({ checked, nodes: selected }) => {
    const assertCurrent = () => {
      for (const node of selected) {
        const current = lstatSync(node.path, { bigint: true });
        if (!same(current, node.info) || current.isSymbolicLink() || !samePath(realpathSync(node.path), node.path)) fail("PRIVATE_PARENT_CHANGED");
      }
    };
    assertCurrent(); return { ...checked, identities: selected.map(({ path, info }) => ({ path, info })), assertCurrent };
  });
}
function describePrivatePath({ path: input, directory = false, allowMissing = false, privateLeaf = true }, inspect) {
  const checked = inspect(input, { directory, allowMissing });
  const path = checked.path, existing = checked.info ? path : dirname(path), nodes = [];
  for (let current = existing;; current = dirname(current)) {
    const info = lstatSync(current, { bigint: true });
    if (info.isSymbolicLink() || !samePath(realpathSync(current), current)) fail("PRIVATE_PARENT_REQUIRED");
    nodes.push({ path: current, private: !!checked.info && privateLeaf && current === existing, info });
    if (current === parse(current).root) break;
  }
  return { checked, nodes };
}
function verifyPrivateNodes(nodes) {
  if (process.platform === "linux") {
    const uid = BigInt(process.getuid());
    for (const node of nodes) {
      if (node.info.uid !== uid && node.info.uid !== 0n) fail("PRIVATE_PARENT_REQUIRED");
      const mode = Number(node.info.mode & 0o7777n);
      if (node.private ? !!(mode & 0o077) : !!(mode & 0o022) && !(mode & 0o1000)) fail("PRIVATE_PARENT_REQUIRED");
    }
  } else if (process.platform === "win32") {
    try {
      const result = execFileSync(executable(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", aclScript],
        { env: { ...process.env, BC_HQ_BACKUP_STORAGE_CHECK: JSON.stringify(nodes.map(({ path, private: p }) => ({ path, private: p }))) },
          windowsHide: true, timeout: 15000, maxBuffer: 4096, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      if (result.trim() !== "PRIVATE") fail("PRIVATE_PARENT_REQUIRED");
    } catch { fail("PRIVATE_PARENT_REQUIRED"); }
  } else fail("PRIVATE_PLATFORM_UNSUPPORTED");
}

export async function createEmployeeBackupPrivateDirectory(input) {
  const path = resolve(input);
  // Never change an existing directory's ACL, even an empty selected directory.
  const before = createHeadquartersStorageInspector()(path, { directory: true, allowMissing: true });
  if (before.info) fail("PATH_EXISTS");
  const parent = inspectEmployeeBackupPrivatePath(dirname(path), { directory: true, privateLeaf: false });
  parent.assertCurrent(); mkdirSync(path, { mode: 0o700 });
  await protectNewDirectory(path); parent.assertCurrent();
  return inspectEmployeeBackupPrivatePath(path, { directory: true });
}

export function flushEmployeeBackupDirectory(path) {
  if (process.platform !== "linux") return;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
export const employeeBackupFileIdentity = info => ({ dev: String(info.dev), ino: String(info.ino), nlink: String(info.nlink), bytes: String(info.size) });

export function openEmployeeBackupExactFile(input, { maxBytes = null } = {}) {
  const checked = inspectEmployeeBackupPrivatePath(input), path = checked.path;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let closed = false;
  const initial = fstatSync(fd, { bigint: true });
  const current = () => {
    if (closed) fail("CLOSED"); checked.assertCurrent();
    const opened = fstatSync(fd, { bigint: true }), named = lstatSync(path, { bigint: true });
    if (!opened.isFile() || named.isSymbolicLink() || opened.nlink !== 1n || !same(opened, initial) || !same(opened, named)
      || opened.size !== initial.size || opened.mtimeNs !== initial.mtimeNs || opened.ctimeNs !== initial.ctimeNs) fail("COPY_FILE_CHANGED");
    return opened;
  };
  const hash = () => {
    current(); const digest = createHash("sha256"), chunk = Buffer.allocUnsafe(1024 * 1024); let position = 0;
    while (true) { const size = readSync(fd, chunk, 0, chunk.length, position); if (!size) break; digest.update(chunk.subarray(0, size)); position += size; }
    current(); return digest.digest("hex");
  };
  try {
    if (!initial.isFile() || initial.nlink !== 1n || initial.size > BigInt(Number.MAX_SAFE_INTEGER)
      || maxBytes !== null && initial.size > BigInt(maxBytes)) fail("COPY_FILE_INVALID");
    current();
    return { path, fd, info: initial, identity: employeeBackupFileIdentity(initial), hash, assertCurrent: current,
      read() { const bytes = Buffer.alloc(Number(initial.size)); current(); let position = 0;
        while (position < bytes.length) { const n = readSync(fd, bytes, position, bytes.length - position, position); if (!n) fail("COPY_FILE_CHANGED"); position += n; }
        current(); return bytes;
      },
      copyTo(destination) {
        current(); const parent = inspectEmployeeBackupPrivatePath(dirname(destination), { directory: true });
        if (statfsSync(parent.path).bavail * statfsSync(parent.path).bsize < Number(initial.size) + 16 * 1024 * 1024) fail("COPY_SPACE_LOW");
        const output = openSync(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
        try { const chunk = Buffer.allocUnsafe(1024 * 1024); let position = 0;
          while (true) { const n = readSync(fd, chunk, 0, chunk.length, position); if (!n) break;
            let written = 0; while (written < n) written += writeSync(output, chunk, written, n - written, position + written); position += n; }
          fsyncSync(output); current(); parent.assertCurrent();
        } finally { closeSync(output); }
        flushEmployeeBackupDirectory(parent.path);
      },
      close() { if (!closed) { closed = true; closeSync(fd); } },
    };
  } catch (error) { closed = true; closeSync(fd); throw error; }
}
