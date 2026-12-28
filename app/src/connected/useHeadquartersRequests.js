import { useCallback } from "react";
import { pairedHubClient } from "../native/pairedHubClient.js";
import { isPairedSessionAuthorized } from "../pairedSessionLifecycle.js";
import {
  loadCustomerHeadquartersRequestWorkspace as loadStoredCustomerHeadquartersRequestWorkspace,
  saveCustomerHeadquartersRequestDraft as saveStoredCustomerHeadquartersRequestDraft,
} from "../storage/customerHeadquartersRequestDb.js";

export function useHeadquartersRequests({
  customerDataRequestContext, dbRef, pairedHubRef, refreshStaffDirectory,
}) {
  const loadCustomerHeadquartersRequestWorkspace = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await loadStoredCustomerHeadquartersRequestWorkspace(dbRef.current, input, context);
    context.assertCurrent(); return result;
  }, [customerDataRequestContext]);
  const saveCustomerHeadquartersRequestDraft = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await saveStoredCustomerHeadquartersRequestDraft(dbRef.current, input, context);
    context.assertCurrent(); return result;
  }, [customerDataRequestContext]);
  const loadHeadquartersSetup = useCallback(async () => {
    const status = pairedHubRef.current;
    if (status.platform !== "windows" || !status.nativeAvailable || !isPairedSessionAuthorized(status)) {
      throw Object.assign(new Error("PC 관리자 인증이 필요합니다."), { code: "PC_MANAGER_REQUIRED" });
    }
    return pairedHubClient.manageStaff({ action: "bootstrap-hq-status" });
  }, []);
  const createHeadquarters = useCallback(async (input) => {
    const status = pairedHubRef.current;
    if (status.platform !== "windows" || !status.nativeAvailable || !isPairedSessionAuthorized(status)) {
      throw Object.assign(new Error("PC 관리자 인증이 필요합니다."), { code: "PC_MANAGER_REQUIRED" });
    }
    const result = await pairedHubClient.manageStaff({ action: "bootstrap-hq", input });
    // A successful account creation must not become a failed creation merely
    // because a subsequent list refresh fails; that list has its own error UI.
    await refreshStaffDirectory({ source: "hub" }).catch(() => {});
    return result;
  }, [refreshStaffDirectory]);

  return {
    loadCustomerHeadquartersRequestWorkspace,
    saveCustomerHeadquartersRequestDraft,
    loadHeadquartersSetup,
    createHeadquarters,
  };
}
