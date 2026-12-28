import { LOCAL_DISTRIBUTION } from "../domain/appEdition.js";
import { createCloudSyncTransport } from "./cloudSyncTransport.js";

export const CLOUD_SYNTHETIC_PROFILE_KEY = "body-conditioner.cloud-synthetic-device.v1";
export const CLOUD_SYNTHETIC_RUNTIME_MODE = "synthetic-staging";

const DEVICE_KIND_VALUES = new Set(["windows_desktop", "android_foldable"]);
const DEVICE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/u;

function jsonClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function defaultStorage() {
  return typeof globalThis.localStorage === "object" ? globalThis.localStorage : null;
}

function requiredText(value, field) {
  const normalized = String(value ?? "").trim();
  if (!normalized) throw new Error(`${field} is required`);
  return normalized;
}

function normalizeEnrollmentResult(result, fallback = {}) {
  const deviceToken = requiredText(result?.deviceToken, "deviceToken");
  const deviceId = requiredText(result?.deviceId, "deviceId");
  const realmId = requiredText(result?.realmId, "realmId");
  const storeId = requiredText(result?.storeId, "storeId");
  const deviceKind = requiredText(result?.deviceKind ?? fallback.deviceKind, "deviceKind");
  if (!realmId.startsWith("demo-") || !DEVICE_TOKEN_PATTERN.test(deviceToken) || !DEVICE_KIND_VALUES.has(deviceKind)) {
    throw new Error("Synthetic cloud enrollment response is invalid");
  }
  return {
    profileVersion: 1,
    profile: "cloud_synthetic",
    registered: true,
    deviceId,
    realmId,
    storeId,
    deviceKind,
    displayName: String(result?.displayName ?? fallback.displayName ?? "매장 기기").trim().slice(0, 80),
    deviceToken,
    registeredAt: String(result?.registeredAt ?? new Date().toISOString()),
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
    secureStorage: false,
  };
}

export function getCloudRuntimeConfig(env = import.meta.env) {
  if (import.meta.env?.MODE === "store-local") {
    return Object.freeze({ enabled: false, mode: "", endpoint: null, publishableKey: null,
      clientVersion: String(import.meta.env?.VITE_BC_APP_VERSION ?? ""), syntheticDataOnly: true, realCustomerDataAllowed: false });
  }
  const mode = String(env?.VITE_BC_CLOUD_SYNC_MODE ?? "").trim();
  const endpoint = String(env?.VITE_BC_CLOUD_SYNC_URL ?? "").trim();
  return Object.freeze({
    enabled: mode === CLOUD_SYNTHETIC_RUNTIME_MODE && Boolean(endpoint),
    mode,
    endpoint: endpoint || null,
    publishableKey: String(env?.VITE_BC_CLOUD_PUBLISHABLE_KEY ?? "").trim() || null,
    clientVersion: String(env?.VITE_BC_APP_VERSION ?? "0.2.10").trim() || "0.2.10",
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  });
}

export function loadCloudDeviceProfile({ storage = defaultStorage() } = {}) {
  if (!storage?.getItem) return null;
  const raw = storage.getItem(CLOUD_SYNTHETIC_PROFILE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return normalizeEnrollmentResult(parsed, parsed);
  } catch {
    return null;
  }
}

export function saveCloudDeviceProfile(profile, { storage = defaultStorage() } = {}) {
  if (!storage?.setItem) throw new Error("Synthetic cloud profile storage is unavailable");
  const normalized = normalizeEnrollmentResult(profile, profile);
  storage.setItem(CLOUD_SYNTHETIC_PROFILE_KEY, JSON.stringify(normalized));
  return jsonClone(normalized);
}

export function clearCloudDeviceProfile({ storage = defaultStorage() } = {}) {
  storage?.removeItem?.(CLOUD_SYNTHETIC_PROFILE_KEY);
}

const disabledClient = Object.freeze({
  available: false,
  getStatus: async () => ({
    available: false,
    registered: false,
    profile: "disabled",
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  }),
});

export function createCloudDeviceClient({
  config = getCloudRuntimeConfig(),
  storage = defaultStorage(),
  fetchImpl = globalThis.fetch,
  cryptoImpl = globalThis.crypto,
} = {}) {
  if (!config?.enabled) {
    return disabledClient;
  }

  let profile = loadCloudDeviceProfile({ storage });
  const transport = () => createCloudSyncTransport({
    endpoint: config.endpoint,
    getDeviceToken: async () => profile?.deviceToken ?? null,
    fetchImpl,
    cryptoImpl,
    clientVersion: config.clientVersion,
    publishableKey: config.publishableKey,
  });

  function safeStatus(extra = {}) {
    return {
      available: true,
      registered: Boolean(profile),
      profile: "cloud_synthetic",
      transport: "cloud_synthetic_https",
      deviceId: profile?.deviceId ?? null,
      realmId: profile?.realmId ?? null,
      storeId: profile?.storeId ?? null,
      deviceKind: profile?.deviceKind ?? null,
      displayName: profile?.displayName ?? null,
      secureStorage: false,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
      ...extra,
    };
  }

  async function saveEnrollment(result, fallback) {
    profile = saveCloudDeviceProfile(normalizeEnrollmentResult(result, fallback), { storage });
    return safeStatus({ registeredAt: profile.registeredAt });
  }

  return Object.freeze({
    available: true,
    getStatus: async ({ verify = false } = {}) => {
      if (!profile || !verify) return safeStatus();
      try {
        const remote = await transport().status();
        return safeStatus({
          remoteState: remote.deviceState ?? "active",
          lastVerifiedAt: remote.serverTime ?? new Date().toISOString(),
        });
      } catch (error) {
        return safeStatus({ statusError: error, remoteState: "unreachable" });
      }
    },
    health: () => transport().health(),
    activateStore: async ({ activationCode, displayName = "매장 PC" } = {}) => {
      const fallback = { deviceKind: "windows_desktop", displayName };
      const result = await transport().activateStore({
        activationCode: requiredText(activationCode, "activationCode"),
        deviceKind: fallback.deviceKind,
        displayName: requiredText(displayName, "displayName"),
      });
      return saveEnrollment(result, fallback);
    },
    enrollDevice: async ({ deviceCode, displayName = "매장 폴더폰" } = {}) => {
      const normalizedCode = String(deviceCode ?? "").replace(/\D/gu, "");
      if (!/^\d{6}$/u.test(normalizedCode)) throw new Error("deviceCode must be exactly six digits");
      const fallback = { deviceKind: "android_foldable", displayName };
      const result = await transport().enrollDevice({
        deviceCode: normalizedCode,
        deviceKind: fallback.deviceKind,
        displayName: requiredText(displayName, "displayName"),
      });
      return saveEnrollment(result, fallback);
    },
    createDeviceInvite: async () => {
      if (!profile) throw new Error("Cloud device registration is required");
      return transport().createDeviceInvite({ deviceKind: "android_foldable" });
    },
    createTransport: () => {
      if (!profile) throw new Error("Cloud device registration is required");
      return transport();
    },
    clear: () => {
      clearCloudDeviceProfile({ storage });
      profile = null;
      return safeStatus();
    },
  });
}

// The LAN build never opens a saved cloud profile or creates a network transport.
export const cloudDeviceClient = LOCAL_DISTRIBUTION ? disabledClient : createCloudDeviceClient();
