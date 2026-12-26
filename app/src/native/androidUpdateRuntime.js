import { CLINIC_DB_VERSION } from '../domain/clinicDbVersion.js';
import { DEVICE_SYNC_CONTRACT_VERSION } from '../domain/deviceSyncVersion.js';
import { CUSTOMER_WORKSPACE_VERSION } from '../domain/customerWorkspaceVersion.js';
import { ANDROID_UPDATE_OBSERVATION_SCHEMA, ANDROID_UPDATE_OBSERVATION_SEMANTICS, validateAndroidRuntimeInfo,
  validateAndroidUpdateObservation } from '../domain/androidUpdateRuntime.js';
import { observeOpenedClinicDatabaseVersion } from '../storage/clinicDatabaseObservation.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const nativeInvoke = async command => (await import('@tauri-apps/api/core')).invoke(command);

// Dependencies are bound by the mounted clinic store, never supplied by a
// candidate, route, stored report or public native command payload.
async function readRuntime({ getClinicDatabase, assertCurrent, invoke = nativeInvoke } = {}, includeDatabaseIdentity = false) {
  if (typeof getClinicDatabase !== 'function' || typeof assertCurrent !== 'function' || typeof invoke !== 'function') fail('ANDROID_RUNTIME_CONTEXT_UNAVAILABLE');
  assertCurrent();
  const db = getClinicDatabase(), version = observeOpenedClinicDatabaseVersion(db);
  if (version === null) fail('ANDROID_RUNTIME_DATABASE_UNAVAILABLE');
  const name = db.name;
  if (includeDatabaseIdentity && (typeof name !== 'string' || !name || name !== name.trim() || name.length > 512)) {
    fail('ANDROID_RUNTIME_DATABASE_UNAVAILABLE');
  }
  const native = validateAndroidRuntimeInfo(await invoke('android_update_runtime_info'));
  assertCurrent();
  if (getClinicDatabase() !== db || observeOpenedClinicDatabaseVersion(db) !== version
    || (includeDatabaseIdentity && db.name !== name)) fail('ANDROID_RUNTIME_DATABASE_CHANGED');
  const value = { schema: ANDROID_UPDATE_OBSERVATION_SCHEMA, native: structuredClone(native),
    rendererFormats: { clinicDatabase: CLINIC_DB_VERSION, deviceSync: DEVICE_SYNC_CONTRACT_VERSION, customerWorkspace: CUSTOMER_WORKSPACE_VERSION },
    openedClinicDatabaseVersion: version, semantics: { ...ANDROID_UPDATE_OBSERVATION_SEMANTICS } };
  validateAndroidUpdateObservation(value); assertCurrent();
  return includeDatabaseIdentity ? { observation: value, databaseObservation: { name, version } } : value;
}

export const readAndroidUpdateRuntime = context => readRuntime(context);

// The install attempt and subsequent startup use metadata from this same open
// handle. The candidate and UI cannot choose the database being observed.
export const readAndroidUpdateContext = context => readRuntime(context, true);
