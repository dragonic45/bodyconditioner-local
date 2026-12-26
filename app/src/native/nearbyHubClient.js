const SAFE_NEARBY_FIELDS = new Set([
  "platform",
  "supported",
  "peripheralRoleSupported",
  "gattPeripheralSupported",
  "gattProbeResult",
  "fallbackRecommended",
  "fallbackReason",
  "radioState",
  "advertising",
  "gattServiceActive",
  "connectable",
  "sessionId",
  "expiresInSeconds",
  "manufacturerId",
  "discoveryMarker",
  "serviceUuid",
  "protection",
  "pairingBootstrapExpiresAt",
  "syntheticDataOnly",
  "realCustomerDataAllowed",
  "capabilitySpikeOnly",
  "pairingTransportReady",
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

function normalizeNearbyStatus(status = {}, { nativeAvailable = true } = {}) {
  const safe = {
    nativeAvailable,
    platform: status.platform ?? (nativeAvailable ? "windows" : "browser"),
    supported: status.supported === true,
    peripheralRoleSupported: status.peripheralRoleSupported === true,
    gattPeripheralSupported: status.gattPeripheralSupported === true,
    gattProbeResult: status.gattProbeResult ?? null,
    fallbackRecommended: status.fallbackRecommended === true,
    fallbackReason: status.fallbackReason ?? null,
    radioState: status.radioState ?? null,
    advertising: status.advertising === true,
    gattServiceActive: status.gattServiceActive === true,
    connectable: status.connectable === true,
    sessionId: status.sessionId ?? null,
    expiresInSeconds: Number.isFinite(Number(status.expiresInSeconds)) ? Number(status.expiresInSeconds) : 0,
    manufacturerId: Number.isInteger(Number(status.manufacturerId)) ? Number(status.manufacturerId) : null,
    discoveryMarker: status.discoveryMarker ?? null,
    serviceUuid: status.serviceUuid ?? null,
    protection: status.protection ?? null,
    pairingBootstrapExpiresAt: status.pairingBootstrapExpiresAt ?? null,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
    capabilitySpikeOnly: false,
    pairingTransportReady: status.pairingTransportReady === true,
  };
  for (const key of Object.keys(safe)) {
    if (!SAFE_NEARBY_FIELDS.has(key) && key !== "nativeAvailable") delete safe[key];
  }
  return safe;
}

function normalizeNearbyError(error, fallbackCode = "BLE_NEARBY_FAILED") {
  if (error && typeof error === "object") {
    return Object.assign(new Error(error.message ?? String(error)), {
      code: error.code ?? fallbackCode,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
      capabilitySpikeOnly: false,
    });
  }
  return Object.assign(new Error(String(error ?? fallbackCode)), {
    code: fallbackCode,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
    capabilitySpikeOnly: false,
  });
}

async function invokeNearby(command, fallbackCode) {
  const invoke = await loadInvoke();
  if (!invoke) {
    throw normalizeNearbyError({
      code: "NATIVE_UNAVAILABLE",
      message: "Windows 설치형 PC 허브에서만 BLE 근거리 발견을 확인할 수 있습니다.",
    }, fallbackCode);
  }
  try {
    return await invoke(command);
  } catch (error) {
    throw normalizeNearbyError(error, fallbackCode);
  }
}

export async function getNearbyHubCapability() {
  const invoke = await loadInvoke();
  if (!invoke) return normalizeNearbyStatus({}, { nativeAvailable: false });
  try {
    return normalizeNearbyStatus(await invoke("ble_nearby_capability"));
  } catch (error) {
    if (error?.code === "PLATFORM_NOT_SUPPORTED") return normalizeNearbyStatus({}, { nativeAvailable: false });
    throw normalizeNearbyError(error, "BLE_NEARBY_CAPABILITY_FAILED");
  }
}

export async function getNearbyHubStatus() {
  const invoke = await loadInvoke();
  if (!invoke) return normalizeNearbyStatus({}, { nativeAvailable: false });
  try {
    return normalizeNearbyStatus(await invoke("ble_nearby_status"));
  } catch (error) {
    if (error?.code === "PLATFORM_NOT_SUPPORTED") return normalizeNearbyStatus({}, { nativeAvailable: false });
    throw normalizeNearbyError(error, "BLE_NEARBY_STATUS_FAILED");
  }
}

export async function startNearbyHubAdvertisement() {
  return normalizeNearbyStatus(await invokeNearby("ble_nearby_start", "BLE_NEARBY_START_FAILED"));
}

export async function stopNearbyHubAdvertisement() {
  return normalizeNearbyStatus(await invokeNearby("ble_nearby_stop", "BLE_NEARBY_STOP_FAILED"));
}

export const nearbyHubClient = Object.freeze({
  getCapability: getNearbyHubCapability,
  getStatus: getNearbyHubStatus,
  startAdvertisement: startNearbyHubAdvertisement,
  stopAdvertisement: stopNearbyHubAdvertisement,
});
