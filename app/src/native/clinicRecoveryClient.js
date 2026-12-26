async function invoke(command, input = {}) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke(command, input);
}
export function readClinicRecoveryBoot() {
  if (!globalThis.__TAURI_INTERNALS__ && !globalThis.__TAURI__) return Promise.resolve(null);
  return invoke("hub_recovery_boot");
}
export const verifyClinicRecoveryBoot = (trialId, digest) => invoke("hub_recovery_verify", { trialId, digest });
export const cancelClinicRecoveryBoot = trialId => invoke("hub_recovery_cancel", { trialId });
