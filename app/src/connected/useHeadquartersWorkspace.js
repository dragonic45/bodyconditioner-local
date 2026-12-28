import { useCallback } from "react";
import { APP_EDITION } from "../domain/appEdition.js";
import { validateEmployeeDocumentInput, validateEmployeeDocumentResult } from "../domain/employeeDocuments.js";
import { requireBusinessBinding } from "../domain/headquartersBusinessScope.js";
import { directoryId } from "../domain/headquartersDirectory.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { buildStoreSalesAnalysisView, STORE_ANALYSIS_LEVELS } from "../domain/storeAnalysisEntitlement.js";
import { buildStoreBusinessHardEntitlementView } from "../domain/storeBusinessHardEntitlement.js";
import { createBusinessNativeExchange } from "../native/businessNativeClient.js";
import { loadBusinessWorkspace as readBusinessWorkspace } from "../storage/businessOperationsDb.js";
import {
  loadCloseRedeliveries, readCloseRedelivery, prepareCloseRedelivery, settleCloseRedelivery,
} from "../storage/headquartersCloseRedeliveryDb.js";
import { loadDirectoryWorkspace as readDirectoryWorkspace, openStoreAiCredits } from "../storage/headquartersDirectoryDb.js";
import {
  loadDocumentsWorkspace, receivePublishedNotices, readDocuments, queueDocumentRequest,
  settleDocumentRequest,
} from "../storage/headquartersDocumentsDb.js";
import {
  loadSupportWorkspace, saveSupportDraft, readSupport, queueSupportRequest, settleSupportRequest,
} from "../storage/headquartersSupportDb.js";
import { loadScheduledNoticeCopies, receiveScheduledNotices } from "../storage/scheduledNoticesDb.js";

export function useHeadquartersWorkspace({
  bundleContext, businessContext, businessForegroundRef, businessSession, dbRef, pairedHubRef,
  readStoreHardEntitlementView, withBusinessForeground, workWindow,
}) {
  const loadBusinessWorkspace = useCallback((month, actor, { section = "consulting", assertReadCurrent = null } = {}) => withBusinessForeground(async () => {
    const needsAnalysis = ["consulting", "sources"].includes(section);
    const session = await businessSession(actor, { readOnly: true, assertReadCurrent });
    session.context.assertCurrent();
    let reportProjection = APP_EDITION === "store" ? "none" : "detailed";
    let entitlementView = null;
    let hardEntitlement = null;
    if (APP_EDITION !== "store") {
      hardEntitlement = buildStoreBusinessHardEntitlementView({ actor, localOperation: true });
    } else if (needsAnalysis) {
      try {
        entitlementView = await readStoreHardEntitlementView(session.context, { issueIfUnavailable: true });
        try {
          const detailed = buildStoreSalesAnalysisView({
            actor,
            entitlementView,
            scope: { localStoreId: session.context.actor?.storeId ?? null, realmId: session.context.realmId ?? null },
            request: { level: STORE_ANALYSIS_LEVELS.DETAILED, unit: "month", anchor: `${month}-01`, now: `${month}-01` },
            data: {},
          });
          reportProjection = detailed.authorization.grantedLevel === STORE_ANALYSIS_LEVELS.DETAILED ? "detailed" : "basic";
        } catch {
          try {
            buildStoreSalesAnalysisView({
              actor,
              entitlementView,
              scope: { localStoreId: session.context.actor?.storeId ?? null, realmId: session.context.realmId ?? null },
              request: { level: STORE_ANALYSIS_LEVELS.BASIC, unit: "month", anchor: `${month}-01`, now: `${month}-01` },
              data: {},
            });
            reportProjection = "basic";
          } catch { reportProjection = "none"; }
        }
        hardEntitlement = buildStoreBusinessHardEntitlementView({
          actor,
          entitlementView,
          scope: { localStoreId: session.context.actor?.storeId ?? null, realmId: session.context.realmId ?? null },
        });
      } catch (error) {
        session.context.assertCurrent();
        hardEntitlement = { available: false, authorization: null, errorCode: error.code ?? "HQ_STORE_HARD_ENTITLEMENT_UNAVAILABLE",
          message: error.message || "목표·주변 시장 기능의 이용권을 확인하지 못했습니다." };
      }
    }
    session.context.assertCurrent();
    const result = await readBusinessWorkspace(dbRef.current, month, { ...session.context, businessReportProjection: reportProjection, businessSection: section });
    session.context.assertCurrent();
    if (session.status.central) result.connection = { ...result.connection, central: true,
      ...(session.status.configured ? { stores: session.status.stores, storeIds: session.status.storeIds }
        : { status: "waiting", code: session.status.code, storeIds: [], stores: [] }) };
    result.hardEntitlement = hardEntitlement ?? buildStoreBusinessHardEntitlementView({ actor, localOperation: APP_EDITION !== "store" });
    return result;
  }), [businessSession, readStoreHardEntitlementView, withBusinessForeground]);
  const loadHeadquartersDirectory = useCallback((actor, options) => withBusinessForeground(() =>
    readDirectoryWorkspace(dbRef.current, bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current), options)), [bundleContext, withBusinessForeground]);
  const openStoreAiCreditWorkspace = useCallback(actor => withBusinessForeground(() =>
    openStoreAiCredits(bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current))), [bundleContext, withBusinessForeground]);
  const loadHeadquartersDocuments = useCallback(actor => withBusinessForeground(async () => {
    const { context } = await businessSession(actor, { readOnly: true }); return loadDocumentsWorkspace(dbRef.current, context);
  }), [businessSession, withBusinessForeground]);
  const scheduledNoticeContext = useCallback(async (actor, assertCurrent = () => {}) => {
    const hub = pairedHubRef.current;
    if (APP_EDITION !== "store" || workWindow.secondary || !hub.nativeAvailable || hub.platform !== "windows" || getStaffWorkRole(actor) !== "director") return null;
    const local = businessContext(actor), current = () => { assertCurrent(); local.assertCurrent(); };
    current();
    // This narrow native action uses the current PIN grant and persisted last
    // applied directory authority; it never calls the central login endpoint.
    const reply = await createBusinessNativeExchange(() => pairedHubRef.current)({ action: "documents.offlineScope", storeId: actor.storeId }); current();
    if (reply?.available === false && Object.keys(reply).length === 1) return null;
    const binding = reply?.binding;
    if (!reply || Object.keys(reply).sort().join() !== "available,binding,localStaffId,nativeDeviceId,role,sourceStoreId,storeId"
      || reply.available !== true || reply.role !== "director" || reply.sourceStoreId !== actor.storeId || reply.localStaffId !== actor.id
      || reply.nativeDeviceId !== hub.deviceId || !directoryId(reply.storeId)
      || !binding || Object.keys(binding).sort().join() !== "accountId,authorizationVersion,destinationId,organizationId"
      || !directoryId(binding.organizationId) || !directoryId(binding.accountId) || !Number.isSafeInteger(binding.authorizationVersion)
      || binding.authorizationVersion < 1 || !/^[a-f0-9]{64}$/.test(binding.destinationId)) {
      throw Object.assign(new Error("예약 공지의 현재 연결 범위를 확인하지 못했습니다."), { code: "HQ_BUSINESS_SCOPE_CHANGED" });
    }
    return { ...local, nativeDeviceId: reply.nativeDeviceId, assertCurrent: current,
      centralBusiness: { binding, role: reply.role, storeId: reply.storeId, sourceStoreId: reply.sourceStoreId, storeIds: [reply.storeId] } };
  }, [businessContext, workWindow.secondary]);
  const loadScheduledNotices = useCallback(async (actor, { assertCurrent = () => {} } = {}) => {
    const context = await scheduledNoticeContext(actor, assertCurrent);
    if (!context) return { available: false, items: [], nextPublishAt: null };
    return loadScheduledNoticeCopies(dbRef.current, context);
  }, [scheduledNoticeContext]);
  const syncScheduledNotices = useCallback(async (actor, { cursor = null, assertCurrent = () => {} } = {}) => {
    const local = await scheduledNoticeContext(actor, assertCurrent);
    if (!local) return { available: false };
    const { context, exchange } = await businessSession(actor, { readOnly: true, priority: "notices",
      assertReadCurrent: local.assertCurrent, shouldDefer: () => businessForegroundRef.current.size > 0 }); local.assertCurrent(); context.assertCurrent();
    if (!context.centralBusiness?.binding) return { available: false };
    const binding = local.centralBusiness.binding;
    requireBusinessBinding(binding, context);
    if (context.centralBusiness.role !== "director" || context.centralBusiness.storeId !== local.centralBusiness.storeId) {
      throw Object.assign(new Error("예약 공지의 매장 연결이 바뀌었습니다."), { code: "HQ_BUSINESS_SCOPE_CHANGED" });
    }
    const current = () => { local.assertCurrent(); context.assertCurrent(); };
    const afterId = cursor?.deviceId === local.deviceId && cursor?.nativeDeviceId === local.nativeDeviceId
      && JSON.stringify(cursor.binding) === JSON.stringify(binding) ? cursor.afterId : null;
    const result = await receiveScheduledNotices(dbRef.current, { binding, afterId }, { ...local, assertCurrent: current }, async request => {
      current(); const response = await exchange(request); current(); return response;
    });
    current();
    return { ...result, cursor: result.nextAfterId === null ? null : {
      binding: structuredClone(binding), deviceId: local.deviceId, nativeDeviceId: local.nativeDeviceId, afterId: result.nextAfterId } };
  }, [businessSession, scheduledNoticeContext]);
  const syncPublishedNotices = useCallback(async (actor, { cursor = null, assertCurrent = () => {} } = {}) => {
    const hub = pairedHubRef.current;
    if (APP_EDITION !== "store" || workWindow.secondary || !hub.nativeAvailable || hub.platform !== "windows" || getStaffWorkRole(actor) !== "director") return { available: false };
    assertCurrent();
    const { context, exchange } = await businessSession(actor, { readOnly: true, priority: "notices",
      assertReadCurrent: assertCurrent, shouldDefer: () => businessForegroundRef.current.size > 0 }); assertCurrent(); context.assertCurrent();
    const binding = context.centralBusiness?.binding;
    if (!binding || context.centralBusiness.role !== "director") return { available: false };
    const afterId = cursor?.deviceId === context.deviceId && JSON.stringify(cursor.binding) === JSON.stringify(binding) ? cursor.afterId : null;
    const current = () => { assertCurrent(); context.assertCurrent(); };
    const result = await receivePublishedNotices(dbRef.current, { binding, afterId }, { ...context, assertCurrent: current }, async request => {
      current(); const response = await exchange(request); current(); return response;
    });
    current();
    return { ...result, cursor: result.nextAfterId === null ? null : { binding: structuredClone(binding), deviceId: context.deviceId, afterId: result.nextAfterId } };
  }, [businessSession, workWindow.secondary]);
  const loadHeadquartersSupport = useCallback(actor => withBusinessForeground(async () => {
    const { context, status } = await businessSession(actor, { readOnly: true });
    const workspace = await loadSupportWorkspace(dbRef.current, context);
    return { ...workspace, connectionCode: /^HQ_[A-Z_]{1,90}$/.test(status?.code ?? "") ? status.code : null };
  }), [businessSession, withBusinessForeground]);
  const saveHeadquartersSupportDraft = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context } = await businessSession(actor); return saveSupportDraft(dbRef.current, input, context);
  }), [businessSession, withBusinessForeground]);
  const readHeadquartersSupport = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return readSupport(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const prepareHeadquartersSupport = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context } = await businessSession(actor); return queueSupportRequest(dbRef.current, input, context);
  }), [businessSession, withBusinessForeground]);
  const settleHeadquartersSupport = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return settleSupportRequest(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const loadHeadquartersCloseRedeliveries = useCallback((actor, { includeCandidates = false, preferredStoreId = null } = {}) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor, { readOnly: true });
    const workspace = await loadCloseRedeliveries(dbRef.current, context);
    if (!includeCandidates || !workspace.available || workspace.role !== "hq" || !workspace.stores.length) return workspace;
    const storeId = workspace.stores.find(store => store.id === preferredStoreId)?.id ?? workspace.stores[0].id;
    // Reuse authority only within this one initial read. The exchange retains
    // its current-account binding and the server's final permission checks.
    try {
      const result = await readCloseRedelivery(dbRef.current, { binding: workspace.binding,
        request: { action: "closeRedelivery.candidates", storeId, cursor: null } }, context, exchange);
      context.assertCurrent();
      return { ...workspace, initialCandidates: { storeId, result, code: null } };
    } catch (error) {
      context.assertCurrent();
      return { ...workspace, initialCandidates: { storeId, result: null, code: error.code ?? "HQ_CLOSE_REDELIVERY_RETRY_REQUIRED" } };
    }
  }), [businessSession, withBusinessForeground]);
  const readHeadquartersCloseRedelivery = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return readCloseRedelivery(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const prepareHeadquartersCloseRedelivery = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context } = await businessSession(actor); return prepareCloseRedelivery(dbRef.current, input, context);
  }), [businessSession, withBusinessForeground]);
  const settleHeadquartersCloseRedelivery = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return settleCloseRedelivery(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const readEmployeeDocuments = useCallback(async (input, actor) => {
    const context = bundleContext(actor); context.assertCurrent();
    validateEmployeeDocumentInput(input);
    const result = await createBusinessNativeExchange(() => pairedHubRef.current)({ action: "employee.documents", storeId: actor.storeId, input });
    await validateEmployeeDocumentResult(result, input); context.assertCurrent();
    if (result.scope.staffId !== actor.id) throw new Error("직원 계정이 바뀌었습니다. 다시 확인해주세요.");
    return result;
  }, [bundleContext]);
  const readHeadquartersDocuments = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return readDocuments(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const prepareHeadquartersDocument = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context } = await businessSession(actor); return queueDocumentRequest(dbRef.current, input, context);
  }), [businessSession, withBusinessForeground]);
  const settleHeadquartersDocument = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return settleDocumentRequest(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);

  return {
    loadBusinessWorkspace,
    loadHeadquartersDirectory,
    openStoreAiCreditWorkspace,
    loadHeadquartersDocuments,
    loadScheduledNotices,
    syncScheduledNotices,
    syncPublishedNotices,
    loadHeadquartersSupport,
    saveHeadquartersSupportDraft,
    readHeadquartersSupport,
    prepareHeadquartersSupport,
    settleHeadquartersSupport,
    loadHeadquartersCloseRedeliveries,
    readHeadquartersCloseRedelivery,
    prepareHeadquartersCloseRedelivery,
    settleHeadquartersCloseRedelivery,
    readEmployeeDocuments,
    readHeadquartersDocuments,
    prepareHeadquartersDocument,
    settleHeadquartersDocument,
  };
}
