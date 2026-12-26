import { constants, openSync, writeSync, fsyncSync, closeSync, unlinkSync, fstatSync, lstatSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { execFile } from "node:child_process";
import { randomBytes, randomInt, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { inspectEmployeeBackupPrivatePath, openEmployeeBackupExactFile } from "../../server/headquarters/employeeBackupPrivateStorage.js";

const SCHEMA = "BC-HQ-FIRST-CONNECTION-SECRETS-1";
const OWNER_LOGIN = "owner";
const PASSWORD_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const fail = code => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const sha256 = value => createHash("sha256").update(value).digest("hex");

function validateScope(scope) {
  if (typeof scope !== "string" || scope.length < 8 || scope.length > 180 || !/^[A-Za-z0-9._:@/-]+$/.test(scope)) fail("HQ_FIRST_CONNECTION_SCOPE_INVALID");
  return scope;
}

function validatePassword(value) {
  return typeof value === "string" && /^[A-HJ-NP-Za-km-z2-9]{4}(?:-[A-HJ-NP-Za-km-z2-9]{4}){4}$/.test(value)
    && value.replaceAll("-", "").length === 20;
}

function randomInitialPassword() {
  let raw = "";
  for (let i = 0; i < 20; i += 1) raw += PASSWORD_CHARS[randomInt(PASSWORD_CHARS.length)];
  return raw.match(/.{1,4}/g).join("-");
}

function powershellPath() {
  return join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
}

const dpapiScript = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$payload=ConvertFrom-Json ([Console]::In.ReadToEnd())
$scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser
$entropy=[Text.Encoding]::UTF8.GetBytes([string]$payload.scope)
$bytes=[Convert]::FromBase64String([string]$payload.data)
if($payload.action -eq 'protect') {
  $result=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,$scope)
} elseif($payload.action -eq 'unprotect') {
  $result=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$entropy,$scope)
} else { throw 'action' }
[Console]::Out.Write([Convert]::ToBase64String($result))
`;

const userScript = String.raw`
$ErrorActionPreference='Stop'
$id=[Security.Principal.WindowsIdentity]::GetCurrent()
[Console]::Out.Write((@{ name=$id.Name; sid=$id.User.Value } | ConvertTo-Json -Compress))
`;

function runPowerShell(script, input, code) {
  if (process.platform !== "win32") fail("HQ_FIRST_CONNECTION_WINDOWS_REQUIRED");
  return new Promise((resolvePromise, reject) => {
    const child = execFile(powershellPath(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 15000, maxBuffer: 128 * 1024, encoding: "utf8" },
      (error, stdout) => error ? reject(Object.assign(new Error(code), { code })) : resolvePromise(stdout));
    child.stdin.on("error", () => {});
    child.stdin.end(input || "");
  });
}

async function currentWindowsUser() {
  try {
    const user = JSON.parse(await runPowerShell(userScript, "", "HQ_FIRST_CONNECTION_USER_UNAVAILABLE"));
    if (!user || typeof user.name !== "string" || typeof user.sid !== "string" || !user.sid) fail("HQ_FIRST_CONNECTION_USER_UNAVAILABLE");
    return user;
  } catch (error) {
    if (error.code?.startsWith("HQ_")) throw error;
    fail("HQ_FIRST_CONNECTION_USER_UNAVAILABLE");
  }
}

async function protectSecret(secret, scope) {
  const input = JSON.stringify({ action: "protect", scope, data: Buffer.from(secret, "utf8").toString("base64") });
  return (await runPowerShell(dpapiScript, input, "HQ_FIRST_CONNECTION_PROTECT_FAILED")).trim();
}

async function unprotectSecret(protectedValue, scope) {
  const input = JSON.stringify({ action: "unprotect", scope, data: protectedValue });
  try { return Buffer.from((await runPowerShell(dpapiScript, input, "HQ_FIRST_CONNECTION_UNPROTECT_FAILED")).trim(), "base64").toString("utf8"); }
  catch (error) { if (error.code?.startsWith("HQ_")) throw error; fail("HQ_FIRST_CONNECTION_UNPROTECT_FAILED"); }
}

function writeAll(fd, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset, offset);
    if (!Number.isInteger(written) || written <= 0) fail("HQ_FIRST_CONNECTION_WRITE_FAILED");
    offset += written;
  }
}

const sameFileIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino;

function unlinkCreatedFile(path, createdInfo, parent) {
  if (!createdInfo) return;
  try {
    parent.assertCurrent();
    const current = lstatSync(path);
    if (current.isFile() && !current.isSymbolicLink() && sameFileIdentity(current, createdInfo)) unlinkSync(path);
  } catch {}
}

function writeExclusiveJson(path, value, parent, { writeBytes = writeAll } = {}) {
  parent.assertCurrent();
  let fd, createdInfo = null;
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    createdInfo = fstatSync(fd);
    if (!createdInfo.isFile()) fail("HQ_FIRST_CONNECTION_WRITE_FAILED");
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
    if (error.code?.startsWith?.("HQ_")) throw error;
    fail(error.code === "EEXIST" ? "HQ_FIRST_CONNECTION_VAULT_EXISTS" : "HQ_FIRST_CONNECTION_WRITE_FAILED");
  }
  try {
    const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    writeBytes(fd, bytes);
    fsyncSync(fd);
    closeSync(fd); fd = null;
  } catch (error) {
    if (fd !== null) { try { closeSync(fd); } catch {} fd = null; }
    unlinkCreatedFile(path, createdInfo, parent);
    if (error.code?.startsWith?.("HQ_")) throw error;
    fail("HQ_FIRST_CONNECTION_WRITE_FAILED");
  }
  parent.assertCurrent();
}

function parseVault(bytes) {
  let value;
  try { value = JSON.parse(bytes.toString("utf8")); } catch { fail("HQ_FIRST_CONNECTION_VAULT_INVALID"); }
  if (!exact(value, ["schema", "scope", "createdAt", "windowsUser", "ownerLogin", "passwordPolicy", "secrets", "secretDigests"])
    || value.schema !== SCHEMA || value.ownerLogin !== OWNER_LOGIN || !exact(value.windowsUser, ["name", "sid"])
    || !exact(value.passwordPolicy, ["initialPasswordLength", "initialPasswordGrouped", "storagePasswordBytes"])
    || value.passwordPolicy.initialPasswordLength !== 20 || value.passwordPolicy.initialPasswordGrouped !== true || value.passwordPolicy.storagePasswordBytes !== 32
    || !exact(value.secrets, ["storagePassword", "initialPassword"]) || !exact(value.secretDigests, ["storagePassword", "initialPassword"])) fail("HQ_FIRST_CONNECTION_VAULT_INVALID");
  validateScope(value.scope);
  for (const item of [value.secrets.storagePassword, value.secrets.initialPassword]) if (typeof item !== "string" || !/^[A-Za-z0-9+/=]+$/.test(item)) fail("HQ_FIRST_CONNECTION_VAULT_INVALID");
  return value;
}

function normalizeOptions(options) {
  if (typeof options === "string") return { scope: options };
  if (!options || typeof options !== "object" || Array.isArray(options)) fail("HQ_FIRST_CONNECTION_SCOPE_INVALID");
  return options;
}

export async function createHeadquartersFirstConnectionSecrets(vaultPath, options, { now = () => new Date(), protectionPassword = null, headquartersPassword = null, storagePassword = null, initialPassword = null, writeBytes = undefined } = {}) {
  const opts = normalizeOptions(options);
  const checkedScope = validateScope(opts.scope), path = resolve(vaultPath), parent = inspectEmployeeBackupPrivatePath(dirname(path), { directory: true, privateLeaf: false });
  const target = inspectEmployeeBackupPrivatePath(path, { allowMissing: true });
  if (target.info) fail("HQ_FIRST_CONNECTION_VAULT_EXISTS");
  const user = await currentWindowsUser();
  const storage = protectionPassword ?? storagePassword ?? randomBytes(32).toString("base64url");
  const initial = headquartersPassword ?? initialPassword ?? randomInitialPassword();
  if (typeof storage !== "string" || Buffer.from(storage, "utf8").length < 32 || /[\x00-\x1f\x7f]/.test(storage)) fail("HQ_FIRST_CONNECTION_STORAGE_PASSWORD_INVALID");
  if (!validatePassword(initial)) fail("HQ_FIRST_CONNECTION_INITIAL_PASSWORD_INVALID");
  const dpapiScope = `${SCHEMA}:${checkedScope}:${user.sid}`;
  const vault = {
    schema: SCHEMA,
    scope: checkedScope,
    createdAt: now().toISOString(),
    windowsUser: { name: user.name, sid: user.sid },
    ownerLogin: OWNER_LOGIN,
    passwordPolicy: { storagePasswordBytes: 32, initialPasswordLength: 20, initialPasswordGrouped: true },
    secrets: {
      storagePassword: await protectSecret(storage, dpapiScope),
      initialPassword: await protectSecret(initial, dpapiScope),
    },
    secretDigests: { storagePassword: sha256(storage), initialPassword: sha256(initial) },
  };
  writeExclusiveJson(path, vault, parent, { writeBytes });
  const roundtrip = await readHeadquartersFirstConnectionSecrets(path, checkedScope);
  if (roundtrip.storagePassword !== storage || roundtrip.initialPassword !== initial) fail("HQ_FIRST_CONNECTION_ROUNDTRIP_FAILED");
  return { path, scope: checkedScope, ownerLogin: OWNER_LOGIN, windowsUser: user, createdAt: vault.createdAt,
    headquartersPasswordDigest: vault.secretDigests.initialPassword, protectionPasswordDigest: vault.secretDigests.storagePassword };
}

export async function readHeadquartersFirstConnectionSecrets(vaultPath, options) {
  const opts = normalizeOptions(options);
  const checkedScope = validateScope(opts.scope);
  const secretNames = opts.secretNames ?? ["storagePassword", "initialPassword"];
  if (!Array.isArray(secretNames) || !secretNames.length || new Set(secretNames).size !== secretNames.length
    || secretNames.some(name => !["storagePassword", "initialPassword"].includes(name))) fail("HQ_FIRST_CONNECTION_SECRET_SELECTION_INVALID");
  const file = openEmployeeBackupExactFile(vaultPath, { maxBytes: 64 * 1024 });
  try {
    const vault = parseVault(file.read());
    if (vault.scope !== checkedScope) fail("HQ_FIRST_CONNECTION_SCOPE_MISMATCH");
    const user = await currentWindowsUser();
    if (vault.windowsUser.sid !== user.sid || vault.windowsUser.name !== user.name) fail("HQ_FIRST_CONNECTION_WINDOWS_USER_MISMATCH");
    const dpapiScope = `${SCHEMA}:${checkedScope}:${user.sid}`;
    const selected = {};
    for (const name of secretNames) {
      const value = await unprotectSecret(vault.secrets[name], dpapiScope);
      if (sha256(value) !== vault.secretDigests[name] || name === "initialPassword" && !validatePassword(value)) fail("HQ_FIRST_CONNECTION_SECRET_INVALID");
      selected[name] = value;
    }
    file.assertCurrent();
    return { path: file.path, scope: checkedScope, ownerLogin: vault.ownerLogin, windowsUser: user, createdAt: vault.createdAt,
      ...selected,
      ...(Object.hasOwn(selected, "storagePassword") ? { protectionPassword: selected.storagePassword } : {}),
      ...(Object.hasOwn(selected, "initialPassword") ? { headquartersPassword: selected.initialPassword } : {}) };
  } finally { file.close(); }
}

export function formatHeadquartersFirstConnectionSecretDisplay(secrets) {
  return `본사 로그인 아이디: ${secrets.ownerLogin}\n본사 초기 비밀번호: ${secrets.headquartersPassword}\n\n암호를 선택해 복사할 수 있습니다. 다른 사람에게 보이는 화면에서는 열지 마세요.\nPC 교체·Windows 재설치에 대비하려면 본인 암호관리자에 별도로 보관해 주세요.\n프로그램 연결자료용 암호는 자동으로 관리합니다.\n`;
}

export const headquartersFirstConnectionSecretInternals = { validatePassword, randomInitialPassword };
export { currentWindowsUser as readHeadquartersFirstConnectionWindowsUser };
// Native current-user session custody. Values travel through stdin only and
// neither command arguments nor error diagnostics contain the secret.
export const protectWindowsUserSecret = (value, scope) => protectSecret(value, validateScope(scope));
export const unprotectWindowsUserSecret = (value, scope) => unprotectSecret(value, validateScope(scope));
