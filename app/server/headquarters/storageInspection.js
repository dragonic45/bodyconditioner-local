import { lstatSync, realpathSync, statfsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const remotePath = path => /^[/\\]{2}/.test(path);
// Linux UAPI filesystem magic numbers; FUSE/unknown types are not assumed local.
const networkFilesystems = new Set([0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x1021997, 0x00c36400, 0x5346414f]);
const localFilesystems = new Set([0xef53, 0x58465342, 0x9123683e, 0x2fc12fc1, 0xf2f52010, 0x794c7630]);
export function classifyHeadquartersStorage({ platform, driveType, filesystemType }) {
  if (platform === "win32") {
    if (driveType === 4) return "network";
    return driveType === 2 || driveType === 3 ? "local" : "unverified";
  }
  if (platform === "linux") {
    const type = Number(filesystemType) >>> 0;
    if (networkFilesystems.has(type)) return "network";
    return localFilesystems.has(type) ? "local" : "unverified";
  }
  return "unverified";
}

function windowsDriveType(root) {
  if (!/^[A-Z]:\\$/.test(root)) fail("HQ_STORAGE_TYPE_UNVERIFIED");
  // A fixed, read-only .NET metadata query, no credentials/profile/ACL changes.
  // Only the validated drive letter enters the command; errors never escape.
  const executable = join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  const output = execFileSync(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    `$ErrorActionPreference='Stop'; [int]([System.IO.DriveInfo]::new('${root}').DriveType)`],
  { windowsHide: true, timeout: 5000, maxBuffer: 4096, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  return /^\s*[0-6]\s*$/.test(output) ? Number(output.trim()) : null;
}

export function createHeadquartersStorageInspector({ platform = process.platform, getDriveType = windowsDriveType,
  lstat = lstatSync, realpath = realpathSync, statfs = statfsSync } = {}) {
  const driveTypes = new Map();
  return (value, { directory = false, allowMissing = false } = {}) => {
    if (typeof value !== "string" || !isAbsolute(value) || remotePath(value)) fail("HQ_PRIVATE_LOCAL_PATH_REQUIRED");
    const path = resolve(value);
    let info;
    try { info = lstat(path); }
    catch (error) { if (error.code !== "ENOENT" || !allowMissing) fail("HQ_FILE_OR_DIRECTORY_UNAVAILABLE"); }
    if (info && (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile()))) fail("HQ_PATH_INVALID");
    let canonical, space, driveType;
    try {
      const existing = info ? path : dirname(path);
      if (!info && !lstat(existing).isDirectory()) fail("HQ_PATH_INVALID");
      canonical = realpath(existing);
      if (remotePath(canonical)) fail("HQ_NETWORK_STORAGE_NOT_ALLOWED");
      space = statfs(existing);
      if (platform === "win32") {
        const root = canonical.slice(0, 3).toUpperCase();
        if (!driveTypes.has(root)) driveTypes.set(root, getDriveType(root));
        driveType = driveTypes.get(root);
      }
    } catch (error) {
      if (error.code === "HQ_NETWORK_STORAGE_NOT_ALLOWED") throw error;
      fail("HQ_STORAGE_TYPE_UNVERIFIED");
    }
    const kind = classifyHeadquartersStorage({ platform, driveType, filesystemType: space.type });
    if (kind !== "local") fail(kind === "network" ? "HQ_NETWORK_STORAGE_NOT_ALLOWED" : "HQ_STORAGE_TYPE_UNVERIFIED");
    // Locality alone never proves ACL isolation, encryption, durability or backup.
    return { path, info, space };
  };
}
