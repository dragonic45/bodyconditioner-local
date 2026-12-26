const SAFE_HOTSPOT_FIELDS = new Set([
  "platform",
  "available",
  "ready",
  "capability",
  "operationalState",
  "connectedClients",
  "maximumClients",
  "existingConfiguration",
  "hotspotAddressReady",
  "autoRecovery",
  "diagnosticCode",
  "operatorMessage",
]);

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

function normalizeHotspotStatus(status = {}, { nativeAvailable = true } = {}) {
  const safe = {
    nativeAvailable,
    platform: status.platform ?? (nativeAvailable ? "windows" : "browser"),
    available: status.available === true,
    ready: status.ready === true,
    capability: status.capability ?? "unknown",
    operationalState: status.operationalState ?? "unknown",
    connectedClients: Number.isInteger(Number(status.connectedClients))
      ? Number(status.connectedClients)
      : null,
    maximumClients: Number.isInteger(Number(status.maximumClients))
      ? Number(status.maximumClients)
      : null,
    existingConfiguration: status.existingConfiguration === true,
    hotspotAddressReady: status.hotspotAddressReady === true,
    autoRecovery: status.autoRecovery === true,
    diagnosticCode: status.diagnosticCode ?? null,
    operatorMessage: status.operatorMessage ?? "매장 전용망 상태를 확인하고 있습니다.",
  };
  for (const key of Object.keys(safe)) {
    if (!SAFE_HOTSPOT_FIELDS.has(key) && key !== "nativeAvailable") delete safe[key];
  }
  return safe;
}

function normalizeHotspotError(error, fallbackCode) {
  if (error && typeof error === "object") {
    return Object.assign(new Error(error.message ?? "매장 전용망 작업을 완료하지 못했습니다."), {
      code: error.code ?? fallbackCode,
    });
  }
  return Object.assign(new Error("매장 전용망 작업을 완료하지 못했습니다."), {
    code: fallbackCode,
  });
}

async function invokeHotspot(command, fallbackCode) {
  const invoke = await loadInvoke();
  if (!invoke) return normalizeHotspotStatus({}, { nativeAvailable: false });
  try {
    return normalizeHotspotStatus(await invoke(command));
  } catch (error) {
    throw normalizeHotspotError(error, fallbackCode);
  }
}

export function getStoreHotspotStatus() {
  return invokeHotspot("store_hotspot_capability", "HOTSPOT_STATUS_FAILED");
}

export function prepareStoreHotspot() {
  return invokeHotspot("store_hotspot_prepare", "HOTSPOT_PREPARE_FAILED");
}

export const storeHotspotClient = Object.freeze({
  getStatus: getStoreHotspotStatus,
  prepare: prepareStoreHotspot,
});
