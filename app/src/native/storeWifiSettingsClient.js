import { mobileInstallerEnvironment } from "./mobileInstallerClient.js";

// Credentials belong only to this explicitly opened PC settings view, never to status polling.
async function invokeSettings(command, args = {}) {
  if (mobileInstallerEnvironment() !== "windows") {
    throw new Error("설치된 PC 프로그램에서 Wi-Fi 설정을 열어주세요.");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke(command, args);
  } catch (failure) {
    const error = new Error(typeof failure?.message === "string" ? failure.message : "PC 전용 Wi-Fi 설정을 확인하지 못했습니다. 잠시 후 다시 확인해주세요.");
    error.code = failure?.code ?? "HOTSPOT_SETTINGS_FAILED";
    throw error;
  }
}

export const storeWifiSettingsClient = Object.freeze({
  read: () => invokeSettings("store_hotspot_read_settings"),
  update: (settings) => invokeSettings("store_hotspot_update_settings", settings),
});
