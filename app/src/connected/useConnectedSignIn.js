import { useCallback } from "react";
import { cloudDeviceClient } from "../cloud/cloudDeviceClient.js";
import { configureCloudSyntheticHub as configureStoredCloudSyntheticHub } from "../storage/syntheticSyncClient.js";

export function useConnectedSignIn({
  authenticateClinicStaff, cloudConnectionRef, dbRef, deviceIdRef, refresh,
}) {
  const applyCloudConnectionProfile = useCallback(async (connection) => {
    cloudConnectionRef.current = connection;
    if (connection.deviceId) deviceIdRef.current = connection.deviceId;
    if (dbRef.current && connection.realmId && connection.deviceId) {
      await configureStoredCloudSyntheticHub(dbRef.current, {
        realmId: connection.realmId,
        deviceId: connection.deviceId,
        hubState: "offline",
      });
    }
    await refresh();
    return connection;
  }, [refresh]);
  const activateCloudStore = useCallback(async (input) => {
    const connection = await cloudDeviceClient.activateStore(input);
    return applyCloudConnectionProfile(connection);
  }, [applyCloudConnectionProfile]);
  const enrollCloudDevice = useCallback(async (input) => {
    const connection = await cloudDeviceClient.enrollDevice(input);
    return applyCloudConnectionProfile(connection);
  }, [applyCloudConnectionProfile]);
  const createCloudDeviceInvite = useCallback(async () => (
    cloudDeviceClient.createDeviceInvite()
  ), []);
  const refreshCloudConnectionStatus = useCallback(async () => {
    const connection = await cloudDeviceClient.getStatus({ verify: true });
    cloudConnectionRef.current = connection;
    await refresh();
    return connection;
  }, [refresh]);
  const authenticateAccount = useCallback(input => authenticateClinicStaff(input, true), [authenticateClinicStaff]);
  const authenticateEmail = useCallback(input => authenticateClinicStaff({ ...input, mode: "online" }, "email"), [authenticateClinicStaff]);
  const acceptNativeCentralStaff = useCallback(actor => authenticateClinicStaff(actor, "native-central"), [authenticateClinicStaff]);

  return {
    activateCloudStore,
    enrollCloudDevice,
    createCloudDeviceInvite,
    refreshCloudConnectionStatus,
    authenticateAccount,
    authenticateEmail,
    acceptNativeCentralStaff,
  };
}
