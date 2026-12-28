import { useCallback } from "react";
import { APP_EDITION } from "../domain/appEdition.js";
import {
  buildStoreBusinessHardEntitlementView, assertStoreBusinessHardEntitlement, STORE_HARD_FEATURES,
} from "../domain/storeBusinessHardEntitlement.js";
import {
  loadMarketInsightCenter as loadStoredMarketInsightCenter,
  previewMarketInsightImport as previewStoredMarketInsightImport,
  importMarketInsightPackage as importStoredMarketInsightPackage,
  setMarketInsightAlertDecision as setStoredMarketInsightAlertDecision,
  updateMarketInsightReportLink as updateStoredMarketInsightReportLink,
  getMarketInsightEvidenceLink as getStoredMarketInsightEvidenceLink,
  getMarketInsightAlertHistory as getStoredMarketInsightAlertHistory,
  refreshMarketInsightSchedule as refreshStoredMarketInsightSchedule,
  getMarketInsightCodexReference as getStoredMarketInsightCodexReference,
} from "../storage/marketInsightsDb.js";

export function useMarketInsights({
  businessContext, dbRef, deviceIdRef, readStoreHardEntitlementView, withStoreHardEntitlement,
}) {
  const loadMarketInsightCenter = useCallback(async (actor, now = new Date()) => {
    const center = await loadStoredMarketInsightCenter(dbRef.current, {
      actor,
      deviceId: deviceIdRef.current,
      now,
    });
    let hardEntitlement = null;
    if (APP_EDITION !== "store") {
      hardEntitlement = buildStoreBusinessHardEntitlementView({ actor, localOperation: true });
    } else {
      try {
        const context = businessContext(actor);
        const view = await readStoreHardEntitlementView(context, { issueIfUnavailable: true });
        hardEntitlement = buildStoreBusinessHardEntitlementView({
          actor,
          entitlementView: view,
          scope: { localStoreId: context.actor?.storeId ?? null, realmId: context.realmId ?? null },
        });
      } catch (error) {
        hardEntitlement = { available: false, authorization: null, errorCode: error.code ?? "HQ_STORE_HARD_ENTITLEMENT_UNAVAILABLE",
          message: error.message || "공개 시장자료 기능의 이용권을 확인하지 못했습니다." };
      }
    }
    return { ...center, hardEntitlement };
  }, [businessContext, readStoreHardEntitlementView]);
  const previewMarketInsightImport = useCallback(async (rawText, meta = {}, actor) => {
    const context = await withStoreHardEntitlement(businessContext(actor), { issueIfUnavailable: true });
    const authorization = assertStoreBusinessHardEntitlement(context, STORE_HARD_FEATURES);
    const result = await previewStoredMarketInsightImport(dbRef.current, rawText, {
      ...meta,
      actor,
      deviceId: deviceIdRef.current,
      assertCurrent: context.assertCurrent,
      hardEntitlement: authorization,
    });
    context.assertCurrent();
    return result;
  }, [businessContext, withStoreHardEntitlement]);
  const importMarketInsightPackage = useCallback(async (rawText, meta = {}, actor) => {
    const context = await withStoreHardEntitlement(businessContext(actor), { issueIfUnavailable: true });
    const authorization = assertStoreBusinessHardEntitlement(context, STORE_HARD_FEATURES);
    const result = await importStoredMarketInsightPackage(dbRef.current, rawText, {
      ...meta,
      actor,
      deviceId: deviceIdRef.current,
      assertCurrent: context.assertCurrent,
      hardEntitlement: authorization,
    });
    context.assertCurrent();
    return result;
  }, [businessContext, withStoreHardEntitlement]);
  const setMarketInsightAlertDecision = useCallback((input, actor) => (
    setStoredMarketInsightAlertDecision(dbRef.current, input, {
      actor,
      deviceId: deviceIdRef.current,
    })
  ), []);
  const updateMarketInsightReportLink = useCallback((input, actor) => (
    updateStoredMarketInsightReportLink(dbRef.current, input, {
      actor,
      deviceId: deviceIdRef.current,
    })
  ), []);
  const getMarketInsightEvidenceLink = useCallback((input, actor) => (
    getStoredMarketInsightEvidenceLink(dbRef.current, input, {
      actor,
      deviceId: deviceIdRef.current,
    })
  ), []);
  const getMarketInsightAlertHistory = useCallback((input, actor) => (
    getStoredMarketInsightAlertHistory(dbRef.current, input, {
      actor,
      deviceId: deviceIdRef.current,
    })
  ), []);
  const refreshMarketInsightSchedule = useCallback((actor, now = new Date()) => (
    refreshStoredMarketInsightSchedule(dbRef.current, {
      actor,
      deviceId: deviceIdRef.current,
      now,
    })
  ), []);
  const getMarketInsightCodexReference = useCallback((actor) => (
    getStoredMarketInsightCodexReference(dbRef.current, {
      actor,
      deviceId: deviceIdRef.current,
    })
  ), []);

  return {
    loadMarketInsightCenter,
    previewMarketInsightImport,
    importMarketInsightPackage,
    setMarketInsightAlertDecision,
    updateMarketInsightReportLink,
    getMarketInsightEvidenceLink,
    getMarketInsightAlertHistory,
    refreshMarketInsightSchedule,
    getMarketInsightCodexReference,
  };
}
