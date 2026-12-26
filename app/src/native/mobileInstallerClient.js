import { compareAndroidUpdateObservation, validateAndroidUpdateObservation } from '../domain/androidUpdateRuntime.js';

export function validateSelectedAndroidUpdate(status, observation, expectedOfferId = null) {
  validateAndroidUpdateObservation(observation);
  if (status?.available === false) return status;
  const fail = () => { throw Object.assign(new Error('ANDROID_UPDATE_TRIAL_EVIDENCE_INVALID'), { code: 'ANDROID_UPDATE_TRIAL_EVIDENCE_INVALID' }); };
  if (status?.available !== true || typeof status.offerId !== 'string' || !status.offerId || (expectedOfferId && status.offerId !== expectedOfferId)) fail();
  const target = status.target;
  if (!target || Object.keys(target).sort().join() !== ['realmId', 'deviceId', 'storeId', 'centralStoreId'].sort().join()
    || !Object.values(target).every(value => typeof value === 'string' && value.trim() === value && value.length > 0)
    || target.centralStoreId !== status.evidenceRequest?.storeId || target.centralStoreId !== status.evidence?.storeId) fail();
  const comparison = compareAndroidUpdateObservation(status.evidenceRequest, status.evidence, observation);
  const metadata = status.metadata, evidence = status.evidence;
  if (comparison.state !== 'metadata_matched' || comparison.versionRelation !== 'newer'
    || metadata?.packageId !== evidence.androidPackage.packageId || metadata.versionCode !== evidence.androidPackage.versionCode
    || metadata.versionName !== evidence.androidPackage.versionName || metadata.bytes !== evidence.apkFile.bytes
    || metadata.sha256 !== evidence.apkFile.sha256 || metadata.signerSha256 !== evidence.expectedSignerSha256) fail();
  return { ...status, comparison };
}

export function validateAndroidTrialDatabase(database, observation) {
  validateAndroidUpdateObservation(observation);
  if (!database || Object.keys(database).sort().join() !== 'name,version' || typeof database.name !== 'string'
    || !database.name.trim() || database.name.length > 255 || database.version !== observation.openedClinicDatabaseVersion) {
    throw Object.assign(new Error('ANDROID_INSTALL_STORAGE_CHANGED'), { code: 'ANDROID_INSTALL_STORAGE_CHANGED' });
  }
  return database;
}

export function validateAndroidTrialInstallResult(value) {
  const fail = () => { throw Object.assign(new Error('ANDROID_INSTALL_RESULT_INVALID'), { code: 'ANDROID_INSTALL_RESULT_INVALID' }); };
  const exact = (object, keys) => object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).sort().join() === [...keys].sort().join();
  const hash = text => typeof text === 'string' && /^[a-f0-9]{64}$/u.test(text);
  const pkg = object => exact(object, ['packageId', 'versionName', 'versionCode']) && typeof object.packageId === 'string'
    && typeof object.versionName === 'string' && object.versionName.length > 0 && Number.isSafeInteger(object.versionCode) && object.versionCode > 0;
  const formats = (object, keys) => exact(object, keys) && Object.values(object).every(value => Number.isSafeInteger(value) && value > 0);
  if (!exact(value, ['schema', 'attemptId', 'state', 'code', 'expected', 'observed', 'observedAt', 'semantics'])
    || value.schema !== 'BC-ANDROID-TRIAL-INSTALL-RESULT-1' || !['none', 'awaiting_restart', 'candidate_installed', 'previous_version', 'different_package', 'unknown'].includes(value.state)
    || (value.attemptId !== null && (typeof value.attemptId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value.attemptId)))
    || typeof value.observedAt !== 'string' || !Number.isFinite(Date.parse(value.observedAt))
    || !exact(value.semantics, ['purpose', 'centralReception', 'businessReadiness'])
    || value.semantics.purpose !== 'local_native_installation_observation' || value.semantics.centralReception !== 'not_sent' || value.semantics.businessReadiness !== 'not_checked'
    || (value.state === 'none' ? value.attemptId !== null || value.code !== null || value.expected !== null || value.observed !== null
      : typeof value.code !== 'string' || !/^ANDROID_[A-Z_]+$/u.test(value.code))) fail();
  if (value.expected !== null && (!exact(value.expected, ['offerId', 'target', 'package', 'apkSha256'])
    || typeof value.expected.offerId !== 'string' || !value.expected.offerId || !pkg(value.expected.package) || !hash(value.expected.apkSha256)
    || !exact(value.expected.target, ['realmId', 'deviceId', 'storeId', 'centralStoreId']) || !Object.values(value.expected.target).every(text => typeof text === 'string' && text.length > 0))) fail();
  if (value.observed !== null && (!exact(value.observed, ['package', 'apkSha256', 'currentSignerSha256', 'nativeFormats', 'clientFormats', 'database'])
    || !pkg(value.observed.package) || !hash(value.observed.apkSha256) || !Array.isArray(value.observed.currentSignerSha256)
    || !value.observed.currentSignerSha256.length || !value.observed.currentSignerSha256.every(hash)
    || !formats(value.observed.nativeFormats, ['pairedHubProtocol', 'syncQueueDocument', 'localOfflineAuth'])
    || !formats(value.observed.clientFormats, ['clinicDatabase', 'deviceSync', 'customerWorkspace'])
    || !exact(value.observed.database, ['name', 'version']) || typeof value.observed.database.name !== 'string' || !value.observed.database.name
    || !Number.isSafeInteger(value.observed.database.version) || value.observed.database.version < 1)) fail();
  if (['candidate_installed', 'previous_version', 'different_package'].includes(value.state) && (!value.attemptId || !value.expected || !value.observed)) fail();
  if (value.state === 'awaiting_restart' && (!value.attemptId || value.code !== 'ANDROID_INSTALL_RESTART_REQUIRED')) fail();
  if (value.state === 'previous_version' && value.code !== 'ANDROID_INSTALL_PREVIOUS_VERSION') fail();
  if (value.state === 'different_package' && !['ANDROID_INSTALL_APK_CHANGED', 'ANDROID_INSTALL_SIGNER_CHANGED'].includes(value.code)) fail();
  if (value.state === 'candidate_installed' && (value.code !== 'ANDROID_INSTALL_CANDIDATE_OBSERVED'
    || value.expected.apkSha256 !== value.observed.apkSha256 || ['packageId', 'versionName', 'versionCode'].some(key => value.expected.package[key] !== value.observed.package[key]))) fail();
  return value;
}

export function mobileInstallerEnvironment() {
  if (!globalThis.__TAURI_INTERNALS__ && !globalThis.__TAURI__) return "browser";
  return /Android/i.test(globalThis.navigator?.userAgent ?? "") ? "android" : "windows";
}

export function selectPreferredInstallPortalTargetIndex(targets = []) {
  // The hub orders physical LAN before the optional hotspot. A hotspot client
  // count cannot identify the phone that is scanning an installation QR.
  const index = targets.findIndex((target) => target.networkKind === "regular-lan");
  return index >= 0 ? index : 0;
}

export function getInstallPortalTargetLabel(targets = [], index = 0, preferredIndex = 0) {
  if (!Array.isArray(targets) || targets.length < 2) return "설치 연결";
  const target = targets[index];
  const regular = targets.filter((item) => item.networkKind === "regular-lan");
  const route = target?.networkKind === "hotspot" ? "PC 직접 연결 · 보조"
    : regular.length > 1 ? `매장 연결 ${regular.indexOf(target) + 1}` : "평소 매장 Wi-Fi";
  return index === preferredIndex ? `${route} · 기본` : route;
}

async function invoke(command, payload = {}) {
  if (mobileInstallerEnvironment() === "browser") throw new Error("설치된 PC 프로그램 또는 Android 앱에서 이용해주세요.");
  const { invoke: nativeInvoke } = await import("@tauri-apps/api/core");
  try { return await nativeInvoke(command, payload); }
  catch (error) {
    const code = error?.code || String(error || "ANDROID_INSTALL_FAILED");
    const detail = error?.message || "설치 작업을 완료하지 못했습니다. 연결과 휴대폰의 승인 화면을 확인해주세요.";
    const result = new Error(detail); result.code = code; throw result;
  }
}

export const mobileInstallerClient = Object.freeze({
  lanPortalStatus: () => invoke("android_lan_install_portal_status"),
  openLanPortal: () => invoke("android_lan_install_portal_open"),
  closeLanPortal: () => invoke("android_lan_install_portal_close"),
  openPcWifiSettings: () => invoke("android_install_open_pc_wifi_settings"),
  status: () => invoke("android_usb_install_status"),
  devices: () => invoke("android_usb_list_devices"),
  inspect: (serial) => invoke("android_usb_inspect_device", { serial }),
  installUsb: (serial, manifest) => invoke("android_usb_install_update", {
    serial, confirmedPackageId: manifest.packageId, confirmedVersionCode: manifest.versionCode,
  }),
  checkUpdate: () => invoke("hub_check_app_update"),
  download: (manifest) => invoke("hub_download_app_update", { packageId: manifest.packageId, versionCode: manifest.versionCode }),
  install: (manifest) => invoke("hub_install_app_update", { packageId: manifest.packageId, versionCode: manifest.versionCode }),
  checkSelectedUpdate: async (observation) => validateSelectedAndroidUpdate(await invoke('hub_check_app_update', { selectedTrial: { observation } }), observation),
  downloadSelectedUpdate: async (status, observation) => {
    validateSelectedAndroidUpdate(status, observation, status.offerId);
    const result = await invoke('hub_download_app_update', { packageId: status.metadata.packageId, versionCode: status.metadata.versionCode,
      selectedTrial: { offerId: status.offerId, observation } });
    validateSelectedAndroidUpdate(result, observation, status.offerId);
    return result;
  },
  installSelectedUpdate: async (status, observation, databaseObservation) => {
    validateSelectedAndroidUpdate(status, observation, status.offerId);
    validateAndroidTrialDatabase(databaseObservation, observation);
    const result = await invoke('hub_install_app_update', { packageId: status.metadata.packageId, versionCode: status.metadata.versionCode,
      selectedTrial: { offerId: status.offerId, observation, databaseObservation } });
    validateSelectedAndroidUpdate(result, observation, status.offerId);
    return result;
  },
  observeSelectedUpdateResult: async (observation, databaseObservation) => {
    validateAndroidTrialDatabase(databaseObservation, observation);
    return validateAndroidTrialInstallResult(await invoke('hub_observe_selected_app_update_result', { selectedTrial: { observation, databaseObservation } }));
  },
  openSettings: () => invoke("hub_open_update_settings"),
});

export function usbInstallReadiness({ manifest, inspection, serial, manager, busy }) {
  return Boolean(!busy && manager && serial && inspection?.serial === serial && manifest?.packageId
    && inspection.deviceState === "device" && inspection.upgradeAllowed === true
    && inspection.abiCompatible === true && inspection.packageIdMatches === true
    && Number(inspection.candidateVersionCode) === Number(manifest.versionCode));
}
