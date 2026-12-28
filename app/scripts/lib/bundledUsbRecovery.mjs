import { existsSync, readFileSync } from "node:fs";

// The public local build supplies its APK through the LAN portal. Only builds
// that actually ship the Windows platform tools can offer cable recovery.
export function bundledUsbRecovery(root, hasFile = existsSync) {
  const config = name => JSON.parse(readFileSync(new URL(name, root), "utf8")).bundle?.resources;
  const resources = { ...config("tauri.conf.json"), ...config("tauri.windows.conf.json"), ...config("tauri.local.windows.conf.json") };
  const dir = "resources/android-installer/";
  if (resources[dir] !== "android-installer/") return false;
  return ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "NOTICE.txt", "source.properties"]
    .every(file => hasFile(new URL(dir + "platform-tools/" + file, root)));
}
