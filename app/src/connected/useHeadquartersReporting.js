import { useCallback } from "react";
import { APP_EDITION } from "../domain/appEdition.js";
import { requireBusinessBinding } from "../domain/headquartersBusinessScope.js";
import { buildStoreSalesAnalysisView, STORE_ANALYSIS_LEVELS } from "../domain/storeAnalysisEntitlement.js";
import { buildStoreBusinessHardEntitlementView } from "../domain/storeBusinessHardEntitlement.js";
import { createBusinessNativeExchange } from "../native/businessNativeClient.js";
import {
  saveBusinessDraft as writeBusinessDraft, queueBusinessReport,
  syncBusinessWorkspace as exchangeBusiness,
  syncHeadquartersDailyCloses as receiveHeadquartersDailyCloses,
  loadBusinessWorkspace as readBusinessWorkspace, fetchBusinessResearch as readBusinessResearch,
} from "../storage/businessOperationsDb.js";
import { decideProgramPolicy } from "../storage/clinicDb.js";
import { receiveFinancialCleanupProof } from "../storage/financialCopiesCleanupDb.js";

export function useHeadquartersReporting({
  bundleContext, businessContext, businessGenerationRef, businessSession, dbRef, pairedHubRef,
  readStoreHardEntitlementView, refresh, runWithBusinessWorkEntitlement, scheduleProgramSync,
  withBusinessForeground, withStoreHardEntitlement,
}) {
  const saveBusinessDraft = useCallback(async (input, actor) => {
    const baseContext = input.kind === "policy" ? (await businessSession(actor)).context : businessContext(actor);
    const context = ["plan", "price"].includes(input.kind) ? await withStoreHardEntitlement(baseContext, { issueIfUnavailable: true }) : baseContext;
    return writeBusinessDraft(dbRef.current, input, context);
  }, [businessSession, businessContext, withStoreHardEntitlement]);
  const prepareBusinessReport = useCallback(async (month, actor) => {
    const context = bundleContext(actor);
    if (APP_EDITION === "store") {
      if (!pairedHubRef.current.nativeAvailable) throw Object.assign(new Error("현재 매장 이용권을 확인할 수 없습니다."), { code: "HQ_STORE_ANALYSIS_ENTITLEMENT_REQUIRED" });
      const entitlementView = await readStoreHardEntitlementView(context, { issueIfUnavailable: true });
      buildStoreSalesAnalysisView({
        actor,
        entitlementView,
        scope: { localStoreId: context.actor?.storeId ?? null, realmId: context.realmId ?? null },
        request: { level: STORE_ANALYSIS_LEVELS.DETAILED, unit: "month", anchor: `${month}-01`, now: `${month}-01` },
        data: {},
      });
      context.assertCurrent();
    }
    return runWithBusinessWorkEntitlement(context, workContext => queueBusinessReport(dbRef.current, month, workContext), { preferCurrentProof: true });
  }, [bundleContext, readStoreHardEntitlementView, runWithBusinessWorkEntitlement]);
  const syncBusinessWorkspace = useCallback(async actor => {
    const { context, exchange } = await businessSession(actor); return exchangeBusiness(dbRef.current, context, exchange);
  }, [businessSession]);
  const syncHeadquartersDailyCloses = useCallback((actor, { month = null, businessBinding: expectedBinding = null } = {}) => withBusinessForeground(async () => {
    if (month !== null && (typeof month !== "string" || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month))) throw new Error("조회 월을 확인해주세요.");
    const { context, exchange, status } = await businessSession(actor);
    if (expectedBinding) requireBusinessBinding(expectedBinding, context);
    const received = await receiveHeadquartersDailyCloses(dbRef.current, context, exchange);
    context.assertCurrent();
    if (month === null) return received;
    // Finish this same foreground operation with a LOCAL display read. Its
    // session was just verified by receipt; do not open another overview.
    let workspace;
    try {
      workspace = await readBusinessWorkspace(dbRef.current, month, { ...context,
        businessReportProjection: APP_EDITION === "store" ? "none" : "detailed", businessSection: "records" });
    } catch {
      // The receipt remains confirmed if only the local display read failed.
      // Keep the old fresh-read recovery, but never cross an identity change.
      context.assertCurrent();
      if (expectedBinding) requireBusinessBinding(expectedBinding, context);
      return received;
    }
    context.assertCurrent();
    if (expectedBinding) requireBusinessBinding(expectedBinding, context);
    if (status.central) workspace.connection = { ...workspace.connection, central: true, stores: status.stores, storeIds: status.storeIds };
    workspace.hardEntitlement = buildStoreBusinessHardEntitlementView({ actor, localOperation: APP_EDITION !== "store" });
    return { ...received, display: { month, actorId: actor.id, actorStoreId: actor.storeId, workspace } };
  }), [businessSession, withBusinessForeground]);
  const recheckHeadquartersFinancialCopy = useCallback((input, actor) => withBusinessForeground(async () => {
    try {
      const { context, exchange } = await businessSession(actor);
      return await receiveFinancialCleanupProof(dbRef.current, input?.sourceStoreId, context, exchange, input?.financialKind);
    } finally { window.dispatchEvent(new Event("bc-business-updated")); }
  }), [businessSession, withBusinessForeground]);
  const configureBusinessConnection = useCallback((input, actor) => withBusinessForeground(async () => {
    if (!["director", "hq"].includes(actor?.role) || !["connection.inspect", "connection.apply", "connection.status", "connection.prepared.status", "connection.prepared.apply", "connection.prepared.login"].includes(input?.action)) throw new Error("PC 운영 관리 계정으로 연결 설정을 확인해주세요.");
    const login = input.action === "connection.prepared.login";
    if (login) {
      businessGenerationRef.current += 1;
      window.dispatchEvent(new Event("bc-business-identity-changed"));
    }
    try {
      const context = bundleContext(actor); context.assertCurrent();
      const result = await createBusinessNativeExchange(() => pairedHubRef.current)({ ...input, storeId: actor.storeId });
      context.assertCurrent(); return result;
    } finally { if (login) window.dispatchEvent(new Event("bc-business-updated")); }
  }), [bundleContext, withBusinessForeground]);
  const fetchBusinessResearch = useCallback(async (planId, actor, options) => {
    const { context: baseContext, exchange } = await businessSession(actor);
    const context = await withStoreHardEntitlement(baseContext, { issueIfUnavailable: true });
    return readBusinessResearch(dbRef.current, planId, context, exchange, options);
  }, [businessSession, withStoreHardEntitlement]);
  const decideBusinessPolicy = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    const result = await runWithBusinessWorkEntitlement(context, workContext => decideProgramPolicy(dbRef.current, input, workContext), { preferCurrentProof: true });
    await refresh(); scheduleProgramSync(actor); return result;
  }, [businessSession, refresh, scheduleProgramSync, runWithBusinessWorkEntitlement]);

  return {
    saveBusinessDraft,
    prepareBusinessReport,
    syncBusinessWorkspace,
    syncHeadquartersDailyCloses,
    recheckHeadquartersFinancialCopy,
    configureBusinessConnection,
    fetchBusinessResearch,
    decideBusinessPolicy,
  };
}
