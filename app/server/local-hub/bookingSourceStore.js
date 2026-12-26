import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

const MAX_BYTES = 2 * 1024 * 1024;
const CONFIG = "BOOKING_CONFIGURATION";
const FAILED = "BOOKING_READ_FAILED";
const BUSY = "BOOKING_BUSY";
const error = code => Object.assign(new Error(code), { code });

// The helper is constant. Only the scope digest, expected version and base64
// document cross stdin. No interpolated commands, profile loading or CLI secrets.
// The OS releases the per-scope writer lock on exit, even after a timeout.
const script = String.raw`
$ErrorActionPreference = "Stop"
$lock = $null
$temp = $null
try {
  Add-Type -AssemblyName System.Security
  $tag = [Console]::In.ReadLine()
  $expected = [Console]::In.ReadLine()
  $writing = $expected -ne "read"
  $file = [IO.Path]::Combine([Environment]::CurrentDirectory, "booking-sources-$tag.dpapi")
  $entropy = [Text.Encoding]::ASCII.GetBytes("BC-BOOKING-SOURCES-1/$tag")
  $user = [Security.Cryptography.DataProtectionScope]::CurrentUser
  if ($writing) {
    $inputBytes = [Convert]::FromBase64String([Console]::In.ReadLine())
    try {
      $lock = [IO.FileStream]::new("$file.lock", [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite,
        [IO.FileShare]::None, 4096, [IO.FileOptions]::DeleteOnClose)
    } catch [IO.IOException] {
      if (($_.Exception.HResult -band 65535) -in 32,33) { [Console]::Out.Write("busy"); return }
      throw
    }
  }
  # Missing is the only fresh state. An unreadable, empty or damaged file fails closed.
  $version = 0L
  try {
    $attrs = [IO.File]::GetAttributes($file)
    if ($attrs -band [IO.FileAttributes]::ReparsePoint) { throw "invalid" }
    $stream = [IO.File]::Open($file, 'Open', 'Read', 'Read, Delete')
    try {
      if ($stream.Length -le 0 -or $stream.Length -gt 2162688) { throw "invalid" }
      $cipher = [IO.BinaryReader]::new($stream).ReadBytes([int]$stream.Length)
    } finally { $stream.Dispose() }
    $plain = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $entropy, $user)
    $version = [BitConverter]::ToInt64($plain, 0)
    if ($version -lt 1 -or $version -gt 9007199254740991 -or $plain.Length -gt 2097160 -or $plain.Length -lt 10) { throw "invalid" }
  } catch [IO.FileNotFoundException] {
    if ($null -ne $attrs) { throw }
  }
  if (!$writing) {
    if ($version -eq 0) { [Console]::Out.Write("empty"); return }
    [Console]::Out.Write([Convert]::ToBase64String($plain))
    return
  }
  if ($version -ne [long]$expected) { [Console]::Out.Write("busy"); return }
  $next = [byte[]]::new(8 + $inputBytes.Length)
  [BitConverter]::GetBytes([long]($version+1)).CopyTo($next, 0)
  $inputBytes.CopyTo($next, 8)
  $sealed = [Security.Cryptography.ProtectedData]::Protect($next, $entropy, $user)
  $candidate = "$file.$([Guid]::NewGuid().ToString('N')).tmp"
  $stream = [IO.File]::Open($candidate, 'CreateNew', 'Write', 'None')
  $temp = $candidate
  try {
    $stream.Write($sealed, 0, $sealed.Length)
    $stream.Flush($true)
  } finally { $stream.Dispose() }
  if (!$version) { [IO.File]::Move($temp, $file) }
  else { [IO.File]::Replace($temp, $file, [NullString]::Value) }
  $temp = $null
  [Console]::Out.Write("saved")
} catch { [Console]::Out.Write("failed") }
finally {
  if ($temp) { try { [IO.File]::Delete($temp) } catch {} }
  if ($lock) { $lock.Dispose() }
}
`;

async function execute(directory, input) {
  const { SystemRoot = "C:\\Windows", TEMP, TMP } = process.env;
  const executable = join(SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const output = await new Promise((accept, reject) => {
    const child = execFile(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      { cwd: directory, env: { SystemRoot, windir: SystemRoot, TEMP, TMP }, windowsHide: true,
        timeout: 15000, encoding: "ascii", maxBuffer: 3 * 1024 * 1024 },
      (failure, result) => failure ? reject(error(FAILED)) : accept(result));
    child.stdin.on("error", () => reject(error(FAILED)));
    child.stdin.end(input, "ascii");
  }).catch(() => { throw error(FAILED); });
  if (output === "busy") throw error(BUSY);
  if (output === "failed" || !output) throw error(FAILED);
  return output;
}

// Only configuration and provider checkpoints belong here. Never accept a
// notification, customer record or provider response as a checkpoint.
const fields = new Set([
  "key", "connectorId", "credentials", "checkedAt", "skipped", "lastBatch", "businessName",
  "schema", "version", "sources", "naver", "gmail", "calendar", "google",
  "source", "enabled", "email", "appPassword", "folder", "sender", "oauth",
  "clientId", "clientSecret", "refreshToken", "accessToken", "expiresAt", "scope",
  "cursor", "v", "uidValidity", "lastUid", "since", "pageToken", "syncToken",
  "historyId", "offset", "prefix", "lastCheckedAt", "more",
]);
// Dynamic HMAC keys are allowed only inside the export journal. Validate
// every level separately so text, headers and provider payloads cannot enter
// that journal or silently expand the original mailbox schema.
const plain = value => !!value && Object.getPrototypeOf(value) === Object.prototype;
const shape = (value,names) => plain(value) && Object.keys(value).sort().join(" ") === names;
const token = value => typeof value === "string" && /^[!-~]{1,8192}$/.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function interval(item,saved=false) {
  if (!shape(item,saved ? "date end etag start" : "date end start")) return false;
  return typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date) &&
    Number.isFinite(Date.parse(item.date)) && new Date(item.date).toISOString().slice(0,10) === item.date &&
    Number.isInteger(item.start) && item.start >= 0 && Number.isInteger(item.end) &&
    item.start < item.end && item.end <= 1440 &&
    (!saved || typeof item.etag === "string" && /^"[!#-~]{1,256}"$/.test(item.etag));
}
function checkpoint(item) {
  if (!shape(item,"at attempt contact desired hold id person saved") ||
      typeof item.hold !== "boolean" || !Number.isSafeInteger(item.at) || item.at < 0 ||
      (item.person !== null && !digest(item.person)) || (item.contact !== null && !digest(item.contact)) ||
      (item.id !== null && (typeof item.id !== "string" || !/^bc[a-f0-9]{64}$/.test(item.id))) ||
      (item.desired !== null && !interval(item.desired)) ||
      (item.saved !== null && (!item.id || !interval(item.saved,true)))) return false;
  const op = item.attempt;
  if (op === null) return true;
  return !!item.id && shape(op,"action window") &&
    (op.action === "remove" ? item.saved !== null && op.window === null :
      op.action === (item.saved ? "update" : "insert") && interval(op.window));
}
function exportRecord(record) {
  if (!shape(record,"calendarId credentials enabled epoch inbox lastSyncedAt message plan schema since") ||
      record.schema !== "BC-BOOKING-CALENDAR-1" || typeof record.enabled !== "boolean" ||
      typeof record.inbox !== "string" || !/^[0-9a-f-]{36}$/.test(record.inbox) ||
      (record.calendarId !== null && (typeof record.calendarId !== "string" ||
        !/^[a-z0-9_-]{1,200}@group\.calendar\.google\.com$/.test(record.calendarId))) ||
      (record.enabled && (!record.calendarId || !record.since || !record.epoch)) ||
      (record.epoch !== null && (typeof record.epoch !== "string" || !/^[a-f0-9]{32}$/.test(record.epoch))) ||
      (record.since !== null && (!Number.isSafeInteger(record.since) || record.since < 0)) ||
      (record.lastSyncedAt !== null && (typeof record.lastSyncedAt !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(record.lastSyncedAt))) ||
      !["","BOOKING_AUTH","BOOKING_LIMIT","BOOKING_OFFLINE","BOOKING_CONFLICT","BOOKING_UNCERTAIN",
        "BOOKING_TIMEOUT","BOOKING_CONFIGURATION","BOOKING_READ_FAILED"].includes(record.message) ||
      !shape(record.credentials,"clientId clientSecret refreshToken") ||
      !Object.values(record.credentials).every(token)) return false;
  const plan = record.plan;
  return shape(plan,"entries full reviews") && plain(plan.entries) && plain(plan.reviews) && typeof plan.full === "boolean" &&
    Object.keys(plan.entries).length + Object.keys(plan.reviews).length <= 1500 &&
    Object.entries(plan.reviews).every(([key,v]) => digest(key) && (v === true ||
      (digest(v) && (!plan.entries[v] || plan.entries[v].hold === true)))) &&
    Object.entries(plan.entries).every(([key,v]) => digest(key) && checkpoint(v));
}
function document(content) {
  if (!content || typeof content !== "object" || Array.isArray(content)) throw error(CONFIG);
  const {calendarExport,...settings} = content;
  if (Object.hasOwn(content,"calendarExport") && (!exportRecord(calendarExport) ||
      calendarExport.inbox !== settings.sources?.gmail?.connectorId)) throw error(CONFIG);
  JSON.stringify(settings, (_key, value) => {
    if (value && typeof value === "object" &&
        (Array.isArray(value) || Object.keys(value).some(key => !fields.has(key)))) throw error(CONFIG);
    return value;
  });
  const json = JSON.stringify(content);
  if (Buffer.byteLength(json) > MAX_BYTES || !isDeepStrictEqual(content, JSON.parse(json))) throw error(CONFIG);
  return Buffer.from(json, "utf8");
}

// Only the authenticated director's hub constructs this store. Session/role
// rechecks belong at the caller, never in data supplied by the browser.
export function createBookingSourceStore(options) {
  const { identityPath, scope } = options ?? {};
  if (process.platform !== "win32" || typeof identityPath !== "string" || !identityPath.trim()) throw error(CONFIG);
  const path = resolve(identityPath);
  const keys = ["realmId", "storeId", "deviceId", "actorId"];
  const ids = keys.map(key => scope?.[key]);
  if (!/^[a-z]:\\/i.test(path) || ids.some(id => typeof id !== "string" || !id.trim() || id.length > 2048)) throw error(CONFIG);
  const tag = createHash("sha256").update(JSON.stringify([basename(path).toLowerCase(), ...ids])).digest("hex");
  // Never retarget an existing handle or return a delayed credential to a
  // caller that has switched context. Re-read after an uncertain write.
  function assertBound() {
    if (options.identityPath !== identityPath || options.scope !== scope ||
        keys.some((key, index) => scope[key] !== ids[index])) throw error(BUSY);
  }
  async function call(body) {
    assertBound();
    const result = await execute(dirname(path), `${tag}\n${body}\n`);
    assertBound();
    return result;
  }
  return {
    async read() {
      const out = await call("read");
      if (out === "empty") return { version: 0, content: null };
      try {
        const bytes = Buffer.from(out, "base64");
        const version = Number(bytes.readBigInt64LE());
        const content = JSON.parse(bytes.subarray(8).toString("utf8"));
        if (!Number.isSafeInteger(version) || version < 1 || !document(content).equals(bytes.subarray(8))) throw error(FAILED);
        return { version, content };
      } catch { throw error(FAILED); }
    },
    async write(input) {
      let version, bytes;
      try {
        version = input.version;
        if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER) throw error(CONFIG);
        bytes = document(input.content);
      } catch { throw error(CONFIG); }
      const result = await call(`${version}\n${bytes.toString("base64")}`);
      if (result !== "saved") throw error(FAILED);
      return { version: version + 1, content: JSON.parse(bytes.toString("utf8")) };
    },
  };
}
