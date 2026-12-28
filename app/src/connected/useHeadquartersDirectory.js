import { useCallback } from "react";
import { APP_EDITION } from "../domain/appEdition.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { createBusinessNativeExchange } from "../native/businessNativeClient.js";
import { reflectFinancialCopiesOnConnection } from "../storage/financialCopiesCleanupDb.js";
import {
  authenticateDirectory, prepareDirectoryPc, issueDirectoryPcEnrollment, manageDirectoryPassword,
  manageDirectorRecoveryEmail, prepareDirectorySource, reviewDirectoryAuthority,
  enrollDirectoryStaff, manageSocialSignupRequests, manageWebsiteAdministration,
  manageStoreBusinessVerification, readDirectoryPage, queueDirectoryChange, settleDirectoryChange,
} from "../storage/headquartersDirectoryDb.js";

export function useHeadquartersDirectory({
  bundleContext, businessGenerationRef, businessSession, dbRef, pairedHubRef,
  refreshStaffDirectory, withBusinessForeground,
}) {
  const authenticateHeadquartersDirectory = useCallback((input, actor) => withBusinessForeground(async () => {
    businessGenerationRef.current += 1;
    window.dispatchEvent(new Event("bc-business-identity-changed"));
    try {
      const result = await authenticateDirectory(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input);
      if (input.mode === "login" && getStaffWorkRole(actor) === "hq") {
        try { const { context, exchange } = await businessSession(actor); await reflectFinancialCopiesOnConnection(dbRef.current, context, exchange); }
        catch { /* Login remains valid; proof-only failure receipt remains unconfirmed. */ }
      }
      return result;
    }
    finally { window.dispatchEvent(new Event("bc-business-updated")); }
  }), [bundleContext, businessSession, withBusinessForeground]);
  const prepareHeadquartersPc = useCallback((input, actor) => withBusinessForeground(() => prepareDirectoryPc(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input)), [bundleContext, withBusinessForeground]);
  const issueHeadquartersPcEnrollment = useCallback((input, actor) => withBusinessForeground(() => issueDirectoryPcEnrollment(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input)), [bundleContext, withBusinessForeground]);
  const manageHeadquartersPassword = useCallback((input, actor) => manageDirectoryPassword(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input), [bundleContext]);
  const manageMasterSession = useCallback(async (input, actor) => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "headquarters" || getStaffWorkRole(actor) !== "hq" || pairedHubRef.current.platform !== "windows"
      || !input || !["status", "setup", "accounts", "create", "disable"].includes(input.action)) throw Object.assign(new Error("본사 PC의 최초 본사 계정으로 확인해주세요."), { code: "HQ_MASTER_OWNER_REQUIRED" });
    const request = structuredClone(input);
    try {
      const result = await createBusinessNativeExchange(() => pairedHubRef.current)({ action: "directory.master", storeId: actor.storeId, request });
      context.assertCurrent(); return result;
    } finally { if (request.pin) request.pin = ""; }
  }, [bundleContext]);
  const manageHeadquartersRecoveryEmail = useCallback((input, actor) => manageDirectorRecoveryEmail(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input), [bundleContext]);
  const prepareHeadquartersSource = useCallback((input, actor) => prepareDirectorySource(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input), [bundleContext]);
  const reviewHeadquartersAuthority = useCallback(async (input, actor) => {
    const result = await reviewDirectoryAuthority(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input);
    if (result?.applied) void refreshStaffDirectory({ source: "hub" }).catch(() => {});
    return result;
  }, [bundleContext, refreshStaffDirectory]);
  const enrollHeadquartersStaff = useCallback(async (input, actor) => {
    const result = await enrollDirectoryStaff(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input);
    if (result?.completed) void refreshStaffDirectory({ source: "hub" }).catch(() => {});
    return result;
  }, [bundleContext, refreshStaffDirectory]);
  const manageHeadquartersSocialSignup = useCallback((input, actor) => manageSocialSignupRequests(bundleContext(actor),
    createBusinessNativeExchange(() => pairedHubRef.current), input), [bundleContext]);
  const manageSiteMembers = useCallback((input, actor) => manageWebsiteAdministration(bundleContext(actor),
    createBusinessNativeExchange(() => pairedHubRef.current), input), [bundleContext]);
  const manageHeadquartersStoreVerification = useCallback((input, actor) => manageStoreBusinessVerification(bundleContext(actor),
    createBusinessNativeExchange(() => pairedHubRef.current), input), [bundleContext]);
  const readHeadquartersDirectory = useCallback((input, actor) => withBusinessForeground(() => readDirectoryPage(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input)), [bundleContext, withBusinessForeground]);
  const prepareHeadquartersDirectory = useCallback((input, actor) => queueDirectoryChange(dbRef.current, bundleContext(actor), input), [bundleContext]);
  const settleHeadquartersDirectory = useCallback((input, actor) => settleDirectoryChange(dbRef.current, bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), input), [bundleContext]);

  return {
    authenticateHeadquartersDirectory,
    prepareHeadquartersPc,
    issueHeadquartersPcEnrollment,
    manageHeadquartersPassword,
    manageMasterSession,
    manageHeadquartersRecoveryEmail,
    prepareHeadquartersSource,
    reviewHeadquartersAuthority,
    enrollHeadquartersStaff,
    manageHeadquartersSocialSignup,
    manageSiteMembers,
    manageHeadquartersStoreVerification,
    readHeadquartersDirectory,
    prepareHeadquartersDirectory,
    settleHeadquartersDirectory,
  };
}
