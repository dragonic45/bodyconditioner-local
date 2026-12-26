// Shared preparation for a standalone recovery helper. Only fixed installation
// files are inspected; this module never imports the package, opens an app-data
// directory, starts/stops a process or contacts a server.
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const LOCAL_RECOVERY_CONFIGURATION_SCHEMA = "BC-LOCAL-RECOVERY-CONFIGURATION-1";
const MAX_METADATA_BYTES = 16 * 1024;
const PACKAGE_NAME = "bodyconditioner-paired-hub-runtime";
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-zA-Z0-9.-]{1,40})?$/;
const FILES = Object.freeze([
  ["runtime", "bodyconditioner-paired-hub.exe", "executable"],
  ["package", "package.json", "package"],
  ["manifest", "runtime-manifest.json", "manifest"],
  ["entry", "scripts/start-paired-synthetic-hub.mjs", "source"],
  ["service", "server/local-hub/index.js", "source"],
]);
const PRESENT_CODES = Object.freeze({ runtime: "EXECUTABLE_HEADER_PRESENT", package: "PACKAGE_METADATA_RECOGNIZED", manifest: "RUNTIME_METADATA_RECOGNIZED", entry: "FILE_PRESENT", service: "FILE_PRESENT" });
const NOT_CHECKED = Object.freeze([
  "publisher_signature", "complete_package_integrity", "application_launch",
  "user_records", "unsaved_work", "local_network", "headquarters_connection",
]);

function samePath(left, right) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function fileError(error) {
  if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return "FILE_MISSING";
  if (["EACCES", "EPERM"].includes(error?.code)) return "FILE_UNREADABLE";
  return "FILE_CHECK_UNAVAILABLE";
}

function row(id, state, code) { return { id, state, code }; }

// Each component must belong to this installation. In particular, do not follow
// a replaced scripts directory or junction into a profile/backup/private folder.
async function openManagedFile(root, name) {
  const components = name.split("/");
  let current = root;
  for (let index = 0; index < components.length; index += 1) {
    current = join(current, components[index]);
    const info = await lstat(current);
    if (info.isSymbolicLink() || (index < components.length - 1 ? !info.isDirectory() : !info.isFile())) {
      return { code: "FILE_LOCATION_UNCONFIRMED" };
    }
  }
  const physical = await realpath(current);
  const inside = relative(root, physical);
  if (!samePath(physical, current) || !inside || isAbsolute(inside) || inside === ".." || inside.startsWith(`..${sep}`)) {
    return { code: "FILE_LOCATION_UNCONFIRMED" };
  }
  const handle = await open(current, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) { await handle.close(); return { code: "FILE_LOCATION_UNCONFIRMED" }; }
    return { handle, size: info.size };
  } catch (error) { await handle.close(); throw error; }
}

async function checkFile(root, [id, name, kind]) {
  let handle;
  try {
    const selected = await openManagedFile(root, name);
    if (!selected.handle) return row(id, "unconfirmed", selected.code);
    handle = selected.handle;
    if (selected.size === 0) return row(id, "attention", "FILE_EMPTY");
    if (kind === "source") return row(id, "present", "FILE_PRESENT");
    if (kind === "executable") {
      const header = Buffer.alloc(2);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      return bytesRead === 2 && header.toString("ascii") === "MZ"
        ? row(id, "present", "EXECUTABLE_HEADER_PRESENT")
        : row(id, "attention", "EXECUTABLE_HEADER_UNRECOGNIZED");
    }
    if (selected.size > MAX_METADATA_BYTES) return row(id, "attention", "METADATA_TOO_LARGE");
    // Bounded read even if another process grows the file after stat().
    const bytes = Buffer.alloc(MAX_METADATA_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > MAX_METADATA_BYTES) return row(id, "attention", "METADATA_TOO_LARGE");
    let data;
    try { data = JSON.parse(bytes.subarray(0, bytesRead).toString("utf8")); }
    catch { return row(id, "attention", "METADATA_INVALID"); }
    if (kind === "package") {
      return data?.name === PACKAGE_NAME && data?.private === true && data?.type === "module"
        ? row(id, "present", "PACKAGE_METADATA_RECOGNIZED")
        : row(id, "attention", "PACKAGE_METADATA_UNRECOGNIZED");
    }
    const valid = data?.runtime === "Node.js" && typeof data.nodeVersion === "string"
      && VERSION.test(data.nodeVersion) && Number(data.nodeVersion.split(".")[0]) >= 24
      && typeof data.appPackageVersion === "string" && VERSION.test(data.appPackageVersion)
      && typeof data.windowsAppVersion === "string" && VERSION.test(data.windowsAppVersion);
    return valid ? { ...row(id, "present", "RUNTIME_METADATA_RECOGNIZED"), version: data.windowsAppVersion }
      : row(id, "attention", "RUNTIME_METADATA_UNRECOGNIZED");
  } catch (error) {
    const code = fileError(error);
    return row(id, code === "FILE_MISSING" ? "attention" : "unconfirmed", code);
  } finally { if (handle) await handle.close().catch(() => {}); }
}

export async function inspectLocalRecoveryConfiguration(runtimeRoot, { signal } = {}) {
  const startedAt = new Date().toISOString();
  const finish = (checks, cancelled = false) => ({
    schema: LOCAL_RECOVERY_CONFIGURATION_SCHEMA, scope: "store_installation_configuration",
    startedAt, completedAt: new Date().toISOString(),
    state: cancelled ? "cancelled" : checks.every(check => check.state === "present") ? "configuration_present" : "needs_attention",
    checks, notChecked: [...NOT_CHECKED],
  });
  if (signal?.aborted) return finish([], true);
  if (typeof runtimeRoot !== "string" || !isAbsolute(runtimeRoot) || runtimeRoot.includes("\0")) {
    return finish([row("location", "unconfirmed", "INSTALLATION_LOCATION_UNCONFIRMED")]);
  }
  const root = resolve(runtimeRoot);
  try {
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(root), root)) {
      return finish([row("location", "unconfirmed", "INSTALLATION_LOCATION_UNCONFIRMED")]);
    }
  } catch {
    return finish([row("location", "unconfirmed", "INSTALLATION_LOCATION_UNCONFIRMED")]);
  }
  const checks = [];
  for (const file of FILES) {
    if (signal?.aborted) return finish(checks, true);
    checks.push(await checkFile(root, file));
  }
  return finish(checks, signal?.aborted === true);
}

const LABELS = Object.freeze({ runtime: "프로그램 실행 구성", package: "실행 구성 안내", manifest: "설치 버전 안내", entry: "연결 서비스 시작 구성", service: "연결 서비스 기본 구성", location: "설치 위치" });
const DETAILS = Object.freeze({
  FILE_PRESENT: "파일이 있습니다. 실제 실행 여부는 아직 확인하지 않았습니다.",
  EXECUTABLE_HEADER_PRESENT: "실행 파일의 기본 형식을 확인했습니다. 정상 실행이나 제작자 서명 확인을 뜻하지 않습니다.",
  PACKAGE_METADATA_RECOGNIZED: "이 프로그램의 실행 구성 안내를 읽었습니다.",
  RUNTIME_METADATA_RECOGNIZED: "설치 버전 안내를 읽었습니다. 앱에서 사용하는 실제 버전과는 별도 확인입니다.",
  FILE_MISSING: "필요한 구성 파일을 찾지 못했습니다. 현재 자료를 지우거나 새 매장을 등록하지 말고 이 결과를 알려 주세요.",
  FILE_EMPTY: "구성 파일이 비어 있습니다.",
  FILE_UNREADABLE: "구성 파일을 읽을 수 없습니다. 확인되지 않은 항목으로 남겨 둡니다.",
  FILE_LOCATION_UNCONFIRMED: "구성 파일의 설치 위치를 확인하지 못했습니다.",
  INSTALLATION_LOCATION_UNCONFIRMED: "이 프로그램의 설치 위치를 확인하지 못했습니다.",
  EXECUTABLE_HEADER_UNRECOGNIZED: "실행 파일의 기본 형식을 확인하지 못했습니다.",
  METADATA_TOO_LARGE: "설치 안내 파일의 크기가 예상 범위를 벗어났습니다.",
  METADATA_INVALID: "설치 안내 파일을 읽지 못했습니다.",
  PACKAGE_METADATA_UNRECOGNIZED: "이 프로그램의 실행 구성 안내인지 확인하지 못했습니다.",
  RUNTIME_METADATA_UNRECOGNIZED: "지원하는 실행 구성과 버전 안내인지 확인하지 못했습니다.",
  FILE_CHECK_UNAVAILABLE: "이 구성의 확인을 마치지 못했습니다.",
});

export function describeLocalRecoveryConfiguration(report) {
  const valid = report?.schema === LOCAL_RECOVERY_CONFIGURATION_SCHEMA && report.scope === "store_installation_configuration";
  const checks = valid && Array.isArray(report.checks) ? report.checks : [];
  const cancelled = valid && report.state === "cancelled";
  const present = valid && report.state === "configuration_present" && checks.length === FILES.length
    && FILES.every(([id]) => checks.filter(check => check?.id === id && check.state === "present" && check.code === PRESENT_CODES[id]).length === 1);
  return {
    title: cancelled ? "구성 확인을 중단했습니다" : present ? "기본 설치 구성이 있습니다" : "확인이 필요한 설치 구성이 있습니다",
    detail: "이 결과는 설치 구성에 한정됩니다. 앱 열기·저장 자료·연결 상태나 문제 해결 여부는 아직 확인하지 않았습니다.",
    checks: checks.filter(check => check && Object.hasOwn(LABELS, check.id)).slice(0, FILES.length + 1).map(check => ({
      label: LABELS[check.id],
      state: ["present", "attention", "unconfirmed"].includes(check.state) ? check.state : "unconfirmed",
      detail: Object.hasOwn(DETAILS, check.code) ? DETAILS[check.code] : DETAILS.FILE_CHECK_UNAVAILABLE,
    })),
  };
}
