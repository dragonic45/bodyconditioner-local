import { normalizePcSessionHours } from "../domain/centralSessionPolicy.js";

const APP_IDS = new Set();
const ROLES = new Set(["therapist", "director", "hq"]);
const STATES = new Set(["active", "locked", "closed", "unsupported"]);

function normalizeAppId(value, { optional = false } = {}) {
  if (optional && (value === null || value === undefined || value === "")) return null;
  const appId = String(value ?? "").trim();
  if (!APP_IDS.has(appId)) throw clientError("DESKTOP_ADDON_UNSUPPORTED_APP");
  return appId;
}

function hasTauriRuntime() {
  return Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__);
}

async function loadInvoke() {
  if (!hasTauriRuntime()) return null;
  try {
    const api = await import("@tauri-apps/api/core");
    return typeof api.invoke === "function" ? api.invoke : null;
  } catch {
    return null;
  }
}

function clientError(code, cause = null) {
  const normalizedCode = String(code ?? "DESKTOP_ADDON_FAILED").trim().toUpperCase();
  return Object.assign(new Error(normalizedCode), {
    code: normalizedCode,
    cause,
    managedByDesktopApp: true,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  });
}

function normalizeNativeError(error, fallbackCode) {
  const raw = typeof error === 'string' ? { code: error } : error;
  const diagnostic = publicDesktopLaunchDiagnostic(raw);
  const code = diagnostic.code === 'DESKTOP_ADDON_FAILED' ? fallbackCode : diagnostic.code;
  return Object.assign(clientError(code), { diagnostic: { ...diagnostic, code } });
}

const DIAGNOSTIC_STAGES = new Set(['bundle-verify', 'ticket-issue', 'ticket-validate', 'database-prepare',
  'process-spawn', 'process-stdio', 'process-bind', 'bootstrap-write', 'ready-wait', 'ready-validate', 'registration-verify', 'runtime-observe']);
// Enumerate public diagnostics: a valid-looking prefix is not permission to disclose a value.
const CHILD_CODES = new Set([
  'APP_UNSUPPORTED', 'BINDING_CHANGED', 'BINDING_INVALID', 'BOOTSTRAP_EXPIRED', 'BOOTSTRAP_INVALID',
  'BOOTSTRAP_MISSING', 'BOOTSTRAP_TIMEOUT', 'BOOTSTRAP_TOO_LARGE', 'BROKER_CONFIG_INVALID',
  'BROKER_RESPONSE_INVALID', 'BROKER_RESPONSE_TOO_LARGE', 'BROKER_UNAVAILABLE', 'CLIENT_CLOSED',
  'COMMAND_INVALID', 'CONTRACT_MISMATCH', 'CREDENTIAL_INVALID', 'DATABASE_PATH_INVALID',
  'INSTANCE_INVALID', 'LAUNCH_CONSUMED', 'LAUNCH_EXPIRED', 'LAUNCH_INVALID', 'LAUNCH_NONCE_INVALID',
  'LAUNCH_TICKET_INVALID', 'NOT_REGISTERED', 'ORIGIN_INVALID', 'PROCESS_INVALID', 'PROJECTION_INVALID',
  'PROTOCOL_UNSUPPORTED', 'REGISTER_REJECTED', 'REGISTRATION_MISMATCH', 'START_FAILED', 'STDIN_FAILED',
  'UI_SESSION_INVALID', 'UI_SESSION_UNAVAILABLE', 'UNAUTHORIZED',
].map(suffix => `STORE_SERVICE_${suffix}`));
const PUBLIC_CODES = new Set([
  ...CHILD_CODES,
  ...['UNSUPPORTED_APP', 'EXITED', 'STATUS_FAILED', 'NOT_READY', 'STATE_UNAVAILABLE', 'SHUTTING_DOWN',
    'DATABASE_PATH_UNAVAILABLE', 'BUNDLE_INVALID', 'STDIN_UNAVAILABLE', 'STDOUT_UNAVAILABLE', 'STDERR_UNAVAILABLE',
    'BIND_REJECTED', 'BOOTSTRAP_WRITE_FAILED', 'STATUS_REJECTED', 'READY_INVALID', 'STOP_STATUS_FAILED',
    'DRAIN_FAILED', 'STOP_WAIT_FAILED', 'STOP_KILL_FAILED', 'RANDOM_FAILED', 'BROKER_NOT_READY',
    'READY_READ_FAILED', 'CHILD_REPORTED_ERROR', 'READY_TIMEOUT'].map(suffix => `STORE_SERVICE_${suffix}`),
  ...['FAILED', 'BOOTSTRAP_FAILED', 'STATE_FAILED', 'PROCESS_STATUS_FAILED', 'LAUNCH_FAILED',
    'STDIN_UNAVAILABLE', 'STDIN_WRITE_FAILED', 'CLOSE_REQUEST_FAILED', 'BROKER_INVALID', 'BIND_FAILED',
    'UNSUPPORTED_APP', 'PATH_REJECTED', 'BUNDLE_UNAVAILABLE', 'BUNDLE_INVALID', 'NOT_INSTALLED',
    'RANDOM_FAILED', 'BOOTSTRAP_INVALID', 'RESULT_INVALID', 'STATUS_FAILED'].map(suffix => `DESKTOP_ADDON_${suffix}`),
  ...['AUTH_FAILED', 'INVALID_REQUEST', 'INVALID_RESPONSE', 'ORDER_FAILED', 'READ_FAILED', 'REDIRECT_REJECTED',
    'REQUEST_FAILED', 'REQUEST_TOO_LARGE', 'RESPONSE_TOO_LARGE', 'SERIALIZATION_FAILED', 'TOKEN_UNAVAILABLE',
    'UNAVAILABLE', 'UNSUPPORTED_ACTION', 'WRITE_FAILED'].map(suffix => `DESKTOP_BRIDGE_${suffix}`),
  'NATIVE_UNAVAILABLE', 'DESKTOP_SUITE_ACTIVITY_FAILED',
]);

export function publicDesktopLaunchDiagnostic(error, appId = null) {
  const source = error?.diagnostic ?? error ?? {};
  return {
    report: 'BC-WORKROOM-1', problem: '312',
    ...(APP_IDS.has(appId) ? { appId } : {}),
    code: PUBLIC_CODES.has(source.code) ? source.code : 'DESKTOP_ADDON_FAILED',
    ...(CHILD_CODES.has(source.childCode) ? { childCode: source.childCode } : {}),
    ...(DIAGNOSTIC_STAGES.has(source.stage) ? { stage: source.stage } : {}),
    ...(Number.isInteger(source.exitCode) && source.exitCode >= -2147483648 && source.exitCode <= 2147483647 ? { exitCode: source.exitCode } : {}),
  };
}

async function invokeDesktop(command, args, fallbackCode) {
  const invoke = await loadInvoke();
  if (!invoke) throw clientError("NATIVE_UNAVAILABLE");
  try {
    return await invoke(command, args);
  } catch (error) {
    throw normalizeNativeError(error, fallbackCode);
  }
}

function safeActor(value) {
  if (!value || typeof value !== "object") return null;
  const actor = {
    staffId: String(value.staffId ?? "").trim(),
    displayName: String(value.displayName ?? "").trim(),
    role: String(value.role ?? "").trim(),
    storeId: String(value.storeId ?? "").trim(),
    employmentState: String(value.employmentState ?? "").trim(),
  };
  if (!actor.staffId || !actor.displayName || !ROLES.has(actor.role) || !actor.storeId
    || actor.employmentState !== "active") return null;
  return actor;
}

function safeSuiteStatus(value, { requestedAppId = null, nativeAvailable = true } = {}) {
  const state = STATES.has(value?.state) ? value.state : "locked";
  const actor = safeActor(value?.actor);
  const appId = normalizeAppId(value?.appId ?? requestedAppId, { optional: true });
  const activeApps = Array.isArray(value?.activeApps)
    ? [...new Set(value.activeApps.filter((id) => APP_IDS.has(id)))].sort()
    : [];
  return {
    nativeAvailable,
    authenticated: value?.authenticated === true && state === "active" && actor !== null,
    state,
    generation: Number.isSafeInteger(value?.generation) ? value.generation : null,
    actor,
    lastActivityAt: typeof value?.lastActivityAt === "string" ? value.lastActivityAt : null,
    idleDeadline: typeof value?.idleDeadline === "string" ? value.idleDeadline : null,
    activeApps,
    appId,
    appState: STATES.has(value?.appState) ? value.appState : null,
    processRunning: value?.processRunning === true,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
}

export async function launchDesktopAddon(appId) {
  const normalizedAppId = normalizeAppId(appId);
  const result = await invokeDesktop("desktop_addon_launch", { appId: normalizedAppId }, "DESKTOP_ADDON_LAUNCH_FAILED");
  if (result?.appId !== normalizedAppId
    || !["launched", "re_authenticated"].includes(result?.state)
    || result?.processRunning !== true) {
    throw clientError("DESKTOP_ADDON_RESULT_INVALID");
  }
  return {
    appId: normalizedAppId,
    state: result.state,
    processRunning: true,
    processReused: result.processReused === true,
    nativeAvailable: true,
  };
}

export async function getDesktopSuiteStatus() {
  const invoke = await loadInvoke();
  if (!invoke) return safeSuiteStatus({ state: "unsupported" }, { nativeAvailable: false });
  try {
    const result = await invoke("desktop_addon_status", { appId: null });
    return safeSuiteStatus(result, { nativeAvailable: true });
  } catch (error) {
    throw normalizeNativeError(error, "DESKTOP_ADDON_STATUS_FAILED");
  }
}

export async function getDesktopAddonStatus(appId) {
  const normalizedAppId = normalizeAppId(appId);
  const result = await invokeDesktop(
    "desktop_addon_status",
    { appId: normalizedAppId },
    "DESKTOP_ADDON_STATUS_FAILED",
  );
  return safeSuiteStatus(result, { requestedAppId: normalizedAppId, nativeAvailable: true });
}

export async function touchDesktopSuite({ centralSessionHours = 8 } = {}) {
  const hours = normalizePcSessionHours(centralSessionHours);
  const result = await invokeDesktop(
    "desktop_suite_activity",
    { idleLockMinutes: hours * 60, centralSessionHours: hours },
    "DESKTOP_SUITE_ACTIVITY_FAILED",
  );
  return safeSuiteStatus(result, { nativeAvailable: true });
}

export const desktopAddonClient = Object.freeze({
  launch: launchDesktopAddon,
  status: getDesktopAddonStatus,
  suiteStatus: getDesktopSuiteStatus,
  touchSuite: touchDesktopSuite,
});
