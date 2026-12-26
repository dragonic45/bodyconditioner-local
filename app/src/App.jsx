import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { needsOfflineStaffCharts } from "./localOperationUi.js";
import { mayReadOfflineCharts } from "./offlineStaffCharts.js";
import { flushSync } from 'react-dom';
import { CloudConnectionSetup } from "./CloudConnectionSetup.jsx";
import { IntakeApp } from "./IntakeApp.jsx";
import { PairedHubSetup } from "./PairedHubSetup.jsx";
import { PairedHubUnpairRecovery } from "./PairedHubUnpairRecovery.jsx";
import { StaffApp } from "./StaffApp.jsx";
import { WorkspaceSyncControl } from "./WorkspaceSyncControl.jsx";
import { StaffLoginScreen } from "./StaffLoginScreen.jsx";
import { DesktopRecoveryGate } from "./DesktopRecoveryGate.jsx";
import { customers as fallbackCustomers, initialPrograms } from "./data.js";
import { detectDeviceKind } from "./deviceKind.js";
import { canRestoreNativeStaffSession, isPairedSessionAuthorized, isPairedWorkspaceAuthorized } from "./pairedSessionLifecycle.js";
import { readStaffRoute, writeAppRoute } from "./staffRoute.js";
import { useClinicStore } from "./useClinicStore.js";
import { STAFF_SESSION_LOCK_REASONS, useStaffSession } from "./useStaffSession.js";
import { useVoicePipeline } from "./useVoicePipeline.js";
import { useDesktopSuiteSession } from "./useDesktopSuiteSession.js";
import { useDesktopHostExit } from "./useDesktopHostExit.js";
import { useAppVersion } from "./AppVersion.jsx";
import { APP_EDITION, LOCAL_DISTRIBUTION, PUBLIC_DISTRIBUTION, appAllowsFeature } from "./domain/appEdition.js";
import { useBookingInbox } from "./appointments/useBookingInbox.js";
import { usePublicDesktopPlan } from "./usePublicDesktopSubscription.js";
import { canImportPublicClinic } from "./storage/publicClinicImport.js";
import { isStoreManagerActor } from "./domain/masterStoreAccess.js";
import { createSupportDiagnostics } from "./domain/headquartersSupportDiagnostics.js";
import { pairedActorMatchesStatus } from "./domain/offlineAuthorization.js";
import { getWorkWindowContext, openDesktopWorkWindow, showDesktopMainWindow } from './desktopWorkWindow.js';
import { useDesktopWorkWindow } from './useDesktopWorkWindow.js';
import { useWindowsInstallStartup } from './useWindowsInstallStartup.js';
import { useAndroidInstallStartup } from './useAndroidInstallStartup.js';
import { createAndroidTrialUpdatePreparation } from './androidTrialUpdatePreparation.js';
import { PairedAndroidNotice, PairedAndroidUpdateContext, usePairedAndroidUpdate } from './PairedAndroidUpdate.jsx';
import { pairedAndroidScope } from './pairedAndroidUpdate.js';
import { StorageEditReview } from './StorageEditReview.jsx';
import { ShopPrivacyScreen, useShopPrivacy } from './ShopPrivacyScreen.jsx';
import { shopPrivacy } from './shopPrivacy.js';
import { createNoticeReceptionLifecycle } from './noticeReceptionLifecycle.js';
import { createScheduledNoticeLifecycle } from './scheduledNoticeLifecycle.js';
import { createCustomerSignatureClient } from './native/customerSignatureClient.js';
import { prepareCustomerSignatureFromClinic } from './customerSignaturePreparation.js';
import { readCustomerAccountFromClinic, linkCustomerSelfIntakeFromClinic, submitPcCustomerSelfIntakeFromClinic } from './customerPortalProcessor.js';
import { customerAccountPage } from './domain/customerAccountOverview.js';
import { createCustomerPortalClient } from './native/customerPortalClient.js';
import { useCustomerPortalProcessor } from './useCustomerPortalProcessor.js';
import { registerReceivedSelfIntakeFromClinic, startReceivedSelfIntakeConsultation } from './customerPortalProcessor.js';
import { CustomerSignatureHandoffScreen, CustomerSignaturePendingNotice, useCustomerSignatureHandoff } from './CustomerSignatureHandoff.jsx';

import { fieldDeviceKey, mobileMemberDoor, mobileStaffDoor } from './staffFieldGate.js';
import './staffFieldEntry.css';

const StaffFieldWorkspace = APP_EDITION === 'store' && !PUBLIC_DISTRIBUTION
  ? lazy(() => import('./StaffFieldWorkspace.jsx')) : null;
const MobileMemberWorkspace = APP_EDITION === 'store' && !PUBLIC_DISTRIBUTION && !LOCAL_DISTRIBUTION
  ? lazy(() => import('./MobileMemberWorkspace.jsx')) : null;
const OfflineStaffCharts = lazy(() => import('./OfflineStaffCharts.jsx'));
const getInitialMode = () => {
  if (APP_EDITION === "headquarters") return "staff";
  const requested = new URLSearchParams(window.location.search).get("mode");
  if (requested === "intake" || requested === "staff") return requested;
  return window.innerWidth < 900 ? "intake" : "staff";
};

function buildAppDeviceOperationsCenter({
  summary = {},
  syncState = null,
  conflicts = [],
  currentDeviceId = null,
  storageError = null,
  storageReady = false,
  deviceKind = "desktop_client",
  cloudConnection = null,
  appVersion = null,
} = {}) {
  const localStorageState = storageError
    ? "error"
    : summary.localStorageState ?? (storageReady ? "ready" : "preparing");
  const hubState = syncState?.hubState ?? summary.hubState ?? "unconfigured";
  const lastSuccessfulSyncAt = syncState?.lastSuccessfulSyncAt ?? summary.lastSuccessfulSyncAt ?? null;
  return {
    capturedAt: summary.capturedAt ?? syncState?.updatedAt ?? null,
    currentDeviceId,
    workspace: {
      mode: cloudConnection?.available ? "cloud_synthetic" : "synthetic",
      readiness: "technical_verification",
    },
    localStorage: {
      state: localStorageState,
      encrypted: false,
      lastWriteAt: summary.lastWriteAt ?? syncState?.lastWriteAt ?? null,
    },
    hub: {
      state: hubState,
      configured: syncState?.hubConfigured ?? summary.hubConfigured ?? false,
      endpoint: syncState?.endpoint ?? null,
      realmId: syncState?.realmId ?? null,
      lastSeenAt: lastSuccessfulSyncAt,
      transport: cloudConnection?.available ? "cloud_synthetic_https" : null,
    },
    sync: {
      state: summary.overallState ?? "preparing",
      lastSuccessfulSyncAt,
      lastAttemptAt: syncState?.lastAttemptAt ?? null,
      pendingCount: summary.pendingCount ?? 0,
      failedCount: summary.failedCount ?? 0,
      conflictCount: summary.conflictCount ?? 0,
      legacyBlockedCount: summary.legacyBlockedCount ?? 0,
    },
    devices: currentDeviceId ? [{
      id: currentDeviceId,
      displayName: "현재 기기 · 기술검증",
      kind: deviceKind,
      isCurrent: true,
      registrationState: "active",
      health: localStorageState === "error" ? "attention" : hubState === "online" ? "healthy" : "unknown",
      pendingCount: summary.pendingCount ?? 0,
      failedCount: summary.failedCount ?? 0,
      conflictCount: summary.conflictCount ?? 0,
      lastSeenAt: lastSuccessfulSyncAt,
      lastSuccessfulSyncAt,
      appVersion,
    }] : [],
    conflicts,
    backup: { state: "unconfigured" },
  };
}

export function App() {
  const workWindow = getWorkWindowContext();
  const nativeSessionRestoreAttemptedRef = useRef(false);
  const appVersion = useAppVersion();
  const [mode, setMode] = useState(getInitialMode);
  const [intakeCustomerId, setIntakeCustomerId] = useState(null);
  const [intakeAppointmentId, setIntakeAppointmentId] = useState(null);
  const [staffRoute, setStaffRoute] = useState(() => {
    const { page, visitId, workDate } = readStaffRoute(window.location.search);
    return { page, visitId, workDate };
  });
  const [selectedCustomerId, setSelectedCustomerId] = useState(
    () => readStaffRoute(window.location.search).customerId,
  );
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  const [offlineWriting, setOfflineWriting] = useState(false);
  const workspaceExitPreparation = useRef(null);
  const registerExitPreparation = useCallback(prepare => { workspaceExitPreparation.current = prepare; }, []);
  const [workspaceKey, setWorkspaceKey] = useState(0);
  const [reviewLoginEpoch, setReviewLoginEpoch] = useState(0);
  const [syncReviewOpen, setSyncReviewOpen] = useState(false);
  const [noticeReception, setNoticeReception] = useState(null);
  const [loginNotice, setLoginNotice] = useState("");
  const [scheduledNotices, setScheduledNotices] = useState(null);
  const [androidInstallPending, setAndroidInstallPending] = useState(false);
  const scheduledNoticeController = useRef(null);
  const clinic = useClinicStore();
  const shopPresence = useShopPrivacy({
    androidReady: clinic.pairedHub?.nativeAvailable === true && clinic.pairedHub?.platform === 'android',
    onRestored: () => clinic.refreshPairedHubStatus({ refreshData: true }),
  });
  const recoveryBlocked = clinic.desktopRecovery?.phase === "trial" || clinic.desktopRecovery?.restartRequired === true;
  const programs = clinic.programs.length ? clinic.programs : initialPrograms;
  const customers = clinic.hasLoadedSnapshot ? clinic.customers : APP_EDITION === "headquarters" ? [] : fallbackCustomers;
  const displaySettings = clinic.settings ?? { chartLayout: "detail", historyLayout: "split" };
  // The legacy-named session hook also renews the PC's own grant and idle boundary.
  // Retiring add-ons must not retire that core authentication lifecycle.
  const desktopSessionEnabled = clinic.pairedHub?.nativeAvailable === true && clinic.pairedHub?.platform === "windows";
  const staffSession = useStaffSession({ idleLockMinutes: displaySettings.security?.idleLockMinutes ?? 10, externalIdleLock: desktopSessionEnabled });
  useDesktopSuiteSession({ enabled: desktopSessionEnabled, actor: staffSession.actor,
    centralSessionHours: displaySettings.security?.centralSessionHours ?? 8, lock: staffSession.lock,
    onAuthorityChange: async () => { nativeSessionRestoreAttemptedRef.current = false; await clinic.refreshPairedHubStatus({ refreshData: false }); } });
  const activeStaffActor = staffSession.actor;
  const websiteAdministrationApi = useMemo(() => APP_EDITION === 'headquarters' && activeStaffActor?.role === 'hq' ? {
    load: input => clinic.manageSiteMembers(input, activeStaffActor),
    submit: input => clinic.manageSiteMembers(input, activeStaffActor),
  } : null, [clinic.manageSiteMembers, activeStaffActor, clinic.pairedHub?.realmId, clinic.pairedHub?.deviceId]);
  const staffActor = staffSession.actor ?? staffSession.lastActor;
  const role = staffActor?.role ?? "therapist";
  const deviceKind = detectDeviceKind();
  const pairedHub = clinic.pairedHub ?? {};
  const signatureStatusRef = useRef(pairedHub); signatureStatusRef.current = pairedHub;
  const signatureRuntimeRef = useRef(null);
  const customerSignatureApi = useMemo(() => {
    const client = createCustomerSignatureClient({ getStatus: () => signatureStatusRef.current });
    return { ...client,
      prepare: async input => {
        const getRuntime = () => signatureRuntimeRef.current;
        if (['ledger_ack', 'benefit_ack'].includes(input.kind) && !input.customerStatement && getRuntime().actor?.role === 'director') {
          const { overview } = await readCustomerAccountFromClinic(input.customerId, { client, getRuntime });
          input = { ...input, customerStatement: customerAccountPage(overview) };
        }
        return prepareCustomerSignatureFromClinic(input, { client, getRuntime });
      },
      linkIntake: input => linkCustomerSelfIntakeFromClinic(input, { client, getRuntime: () => signatureRuntimeRef.current }),
      submitPcIntake: input => submitPcCustomerSelfIntakeFromClinic(input,{client,getRuntime:()=>signatureRuntimeRef.current}),
      registerIntake: input => registerReceivedSelfIntakeFromClinic(input,{client,getRuntime:()=>signatureRuntimeRef.current}),
      startIntakeConsultation: input => startReceivedSelfIntakeConsultation(input,{client,getRuntime:()=>signatureRuntimeRef.current}),
      // The registered tablet's inbox is on this PC. Never poll or set up the web relay.
      surveyRelayPoll: LOCAL_DISTRIBUTION ? undefined : client.surveyRelayPoll,
      surveyRelayStatus: LOCAL_DISTRIBUTION || PUBLIC_DISTRIBUTION ? undefined : client.surveyRelayStatus,
      surveyRelaySetup: LOCAL_DISTRIBUTION ? undefined : (fields={}) => client.surveyRelaySetup({storeName:fields.storeName??signatureRuntimeRef.current?.clinic.settings?.storeName??''}),
    };
  }, []);
  const customerPortalApi = useMemo(() => createCustomerPortalClient({ client: customerSignatureApi }), [customerSignatureApi]);
  const feedbackActorRef = useRef(activeStaffActor); feedbackActorRef.current = activeStaffActor;
  const serviceFeedbackApi = useMemo(() => {
    const currentReview = async work => {
      const actor = feedbackActorRef.current;
      await clinic.checkServiceFeedbackCurrent(actor);
      const result = await work();
      await clinic.checkServiceFeedbackCurrent(actor);
      return result;
    };
    return {
    list: () => clinic.listServiceFeedbackSurveys(feedbackActorRef.current), read: id => clinic.readServiceFeedbackSurvey(id, feedbackActorRef.current),
    save: input => clinic.saveServiceFeedbackSurvey(input, feedbackActorRef.current), loadDraft: () => clinic.readServiceFeedbackDraft(feedbackActorRef.current),
    saveDraft: input => clinic.saveServiceFeedbackDraft(input, feedbackActorRef.current), clearDraft: () => clinic.clearServiceFeedbackDraft(feedbackActorRef.current),
    checkCurrent: () => clinic.checkServiceFeedbackCurrent(feedbackActorRef.current),
    listWeb: cursor => currentReview(() => customerSignatureApi.listWebFeedback(cursor)),
    readWeb: id => currentReview(async () => (await customerSignatureApi.readWebFeedback(id)).record),
    };
  }, [clinic.listServiceFeedbackSurveys, clinic.readServiceFeedbackSurvey, clinic.saveServiceFeedbackSurvey, clinic.readServiceFeedbackDraft, clinic.saveServiceFeedbackDraft, clinic.clearServiceFeedbackDraft, clinic.checkServiceFeedbackCurrent, customerSignatureApi]);
  const customerVisitGroupApi = useMemo(() => ({
    list: customerId => clinic.listCustomerVisitGroups(customerId, activeStaffActor),
    write: input => clinic.writeCustomerVisitGroup(input, activeStaffActor),
    subscribe: clinic.subscribeCustomerVisitGroups,
  }), [clinic.listCustomerVisitGroups, clinic.writeCustomerVisitGroup, clinic.subscribeCustomerVisitGroups, activeStaffActor]);
  const cloudConnection = clinic.cloudConnection ?? {};
  const cloudMode = !LOCAL_DISTRIBUTION && cloudConnection.available === true;
  const cloudRegistrationRequired = cloudMode && cloudConnection.registered !== true;
  const pairedNativeMode = pairedHub.nativeAvailable === true;
  const managedDesktopHub = pairedNativeMode && pairedHub.platform === "windows";
  const pairingRequired = !cloudMode && pairedNativeMode && !managedDesktopHub && pairedHub.paired !== true;
  const unpairConfirmationPending = !cloudMode
    && pairedNativeMode
    && pairedHub.unpairConfirmationPending === true;
  const connectionRequired = cloudRegistrationRequired || pairingRequired;
  const localPinWhileProtected = shopPresence.localWorkSupported === true && shopPresence.paired === true
    && staffSession.locked && !connectionRequired && !unpairConfirmationPending && !clinic.desktopRecovery?.restartRequired;
  const identityBlocked = recoveryBlocked || staffSession.locked || connectionRequired || unpairConfirmationPending || pairedHub.identityRecoveryInProgress === true || pairedHub.customerHandoffActive === true;
  const workspaceBlocked = shopPresence.protected || identityBlocked;
  const offlineChartsOnly = needsOfflineStaffCharts(pairedHub, shopPresence)
    || (offlineWriting && pairedHub.platform === 'android' && !!activeStaffActor);
  const offlineAuthorized = offlineChartsOnly && !workspaceBlocked && clinic.ready && mayReadOfflineCharts({
    actor: activeStaffActor, status: pairedHub, presence: shopPresence, deviceId: clinic.deviceId,
    staff: clinic.staffMembers.find(row => row.id === activeStaffActor?.id),
  });
  const offlineDirty = useCallback(value => { setOfflineWriting(value); setWorkspaceDirty(value); }, []);
  const selectOfflineChart = useCallback((customerId, visitId) => {
    setMode('staff'); setSelectedCustomerId(customerId);
    setStaffRoute({ page: customerId ? 'chart' : 'customers', visitId });
  }, []);
  const desktopPlan = usePublicDesktopPlan(pairedHub, activeStaffActor, clinic.ready && !workspaceBlocked);
  const publicDesktopSubscribed = desktopPlan?.subscribed === true;
  const canUseFeature = feature => appAllowsFeature(feature, PUBLIC_DISTRIBUTION && !publicDesktopSubscribed);
  const bookingInbox = useBookingInbox({
    enabled: canUseFeature('appointments') && managedDesktopHub && !workspaceBlocked && clinic.ready,
    actor: activeStaffActor, status: pairedHub, open: clinic.openBookingInbox, background: !workWindow.secondary,
  });
  const measuredLogin = useRef(null);
  useLayoutEffect(() => {
    const responseAt = activeStaffActor?.loginResponseAt, grant = activeStaffActor?.authGrantId;
    if (!managedDesktopHub || !clinic.ready || workspaceBlocked || !grant
      || !Number.isSafeInteger(responseAt) || measuredLogin.current === grant) return;
    const elapsedMs = Date.now() - responseAt;
    if (elapsedMs < 0 || elapsedMs > 300_000) return;
    measuredLogin.current = grant;
    try { sessionStorage.setItem(activeStaffActor.localWork ? "bc-pc-local-work-ms" : "bc-pc-login-work-ms", String(elapsedMs)); }
    catch { /* The measurement is optional. */ }
  }, [managedDesktopHub, clinic.ready, workspaceBlocked, activeStaffActor]);
  signatureRuntimeRef.current = { clinic, actor: activeStaffActor, blocked: workspaceBlocked,
    staffLedgerEnabled: canUseFeature('ledger') && isStoreManagerActor(activeStaffActor),
    onStaffLedgerSaved: customerId => window.dispatchEvent(new CustomEvent('bc-staff-ledger-saved', {
      detail: { customerId, storeId: activeStaffActor.storeId },
    })),
  };
  useCustomerPortalProcessor({ enabled: APP_EDITION === 'store' && !PUBLIC_DISTRIBUTION && managedDesktopHub && clinic.ready && !workspaceBlocked && activeStaffActor?.authenticated === true,
    scopeKey: JSON.stringify([pairedHub.realmId, pairedHub.deviceId, activeStaffActor?.id, activeStaffActor?.authGrantId]),
    api: customerSignatureApi, getRuntime: () => signatureRuntimeRef.current });
  const [administratorConnectionRevision, setAdministratorConnectionRevision] = useState(0);
  useEffect(() => {
    const changed = event => { if (event.detail?.source !== "administrator-identity") setAdministratorConnectionRevision(value => value + 1); };
    window.addEventListener("bc-business-identity-changed", changed);
    return () => window.removeEventListener("bc-business-identity-changed", changed);
  }, []);
  const administratorIdentityScope = JSON.stringify([pairedHub.realmId, pairedHub.deviceId, pairedHub.storeId,
    pairedHub.actorId, pairedHub.attributionAuthGrantId, pairedHub.benefitSessionGeneration, staffSession.locked, activeStaffActor?.id,
    workspaceBlocked, pairedHub.logoutPending, pairedHub.unpairConfirmationPending, pairedHub.networkCleanupPending, administratorConnectionRevision]);
  useEffect(() => {
    if (!clinic.ready || workspaceBlocked || !activeStaffActor || APP_EDITION === "headquarters") return;
    let stopped = false, running = false;
    const run = async () => {
      if (stopped || running || document.visibilityState !== "visible") return;
      running = true;
      try { await clinic.syncCloseRequests(activeStaffActor); }
      catch { /* Pending requests remain visible locally; no silent deletion or sales change. */ }
      finally { running = false; }
    };
    const timer = setInterval(run, 30000);
    window.addEventListener("online", run); document.addEventListener("visibilitychange", run);
    void run();
    return () => { stopped = true; clearInterval(timer); window.removeEventListener("online", run); document.removeEventListener("visibilitychange", run); };
  }, [clinic.ready, clinic.syncCloseRequests, workspaceBlocked, activeStaffActor]);
  const activeRecordCustomerId = !offlineChartsOnly && mode === "staff" && ["chart", "records"].includes(staffRoute.page) ? selectedCustomerId : null;
  useEffect(() => {
    if (clinic.ready && !workspaceBlocked && activeRecordCustomerId && activeStaffActor) {
      clinic.requestCustomerSync(activeRecordCustomerId, activeStaffActor);
    }
  }, [clinic.ready, clinic.requestCustomerSync, workspaceBlocked, activeRecordCustomerId, activeStaffActor]);
  const storeAnalysisApi = useMemo(() => {
    if (LOCAL_DISTRIBUTION || APP_EDITION !== "store" || workspaceBlocked || !isStoreManagerActor(activeStaffActor)) return null;
    return { read: input => clinic.readStoreSalesAnalysis(input, activeStaffActor) };
  }, [clinic.readStoreSalesAnalysis, workspaceBlocked, activeStaffActor?.id, activeStaffActor?.role, activeStaffActor?.storeId, activeStaffActor?.authGrantId, activeStaffActor?.authenticated]);
  const voice = useVoicePipeline({
    actor: identityBlocked ? null : activeStaffActor,
    sessionGeneration: staffSession.sessionGeneration,
    nativeAvailable: !recoveryBlocked && pairedNativeMode && APP_EDITION !== "headquarters",
    canSync: !shopPresence.protected && !recoveryBlocked && pairedHub.authenticated === true && !unpairConfirmationPending && !pairedHub.networkCleanupPending,
    backgroundOwner: !workWindow.secondary,
    platform: pairedHub.platform,
    customers,
    visits: clinic.visits,
    saveSummary: clinic.confirmVoiceSummary,
    bindIntents: { get: clinic.getVoiceBindIntent, list: clinic.listPendingVoiceBindIntents, complete: clinic.markVoiceBindIntentCompleted },
  });
  const [activeField, setActiveField] = useState(null);
  const fieldKey = activeField?.key;
  const customerHandoff = useCustomerSignatureHandoff({ status: pairedHub, suspended: !!fieldKey,
    staffReady: APP_EDITION === 'store' && clinic.ready && !workspaceBlocked && !offlineChartsOnly && activeStaffActor?.authenticated === true,
    dirty: workspaceDirty, recording: voice.recording,
    onStatusChange: () => { nativeSessionRestoreAttemptedRef.current = false; return clinic.refreshPairedHubStatus({ refreshData: false }); },
  });
  useEffect(() => {
    if (customerHandoff.active && !staffSession.locked) staffSession.lock(STAFF_SESSION_LOCK_REASONS.MANUAL);
  }, [customerHandoff.active, staffSession.locked, staffSession.lock]);
  const desktopHostExit = useDesktopHostExit({ enabled: managedDesktopHub && !workWindow.secondary });
  const workWindowExit = useDesktopWorkWindow({ enabled: managedDesktopHub, dirty: workspaceDirty, recording: voice.recording,
    prepareExitDraft: () => mode === 'staff' && workspaceExitPreparation.current?.(),
    observeClinicDatabaseVersion: clinic.observeClinicDatabaseVersion });
  useWindowsInstallStartup({ enabled: !LOCAL_DISTRIBUTION && managedDesktopHub && APP_EDITION === "store" && !workWindow.secondary,
    ready: clinic.ready, error: clinic.error, recoveryBlocked, observeClinicDatabaseVersion: clinic.observeClinicDatabaseVersion });
  const androidTrialInstallation = useAndroidInstallStartup({
    enabled: !LOCAL_DISTRIBUTION && pairedHub.platform === 'android' && APP_EDITION === 'store', ready: clinic.ready,
    error: clinic.error, recoveryBlocked: recoveryBlocked || unpairConfirmationPending,
    scope: JSON.stringify([pairedHub.realmId, pairedHub.deviceId, pairedHub.storeId]),
    observe: clinic.observeAndroidTrialInstallation,
  });
  const exitFrozen = desktopHostExit.exiting || workWindowExit.frozen;
  const androidTrialRuntimeRef = useRef(null);
  androidTrialRuntimeRef.current = {
    identity: administratorIdentityScope,
    available: pairedHub.platform === "android" && activeStaffActor?.authenticated === true && !workspaceBlocked && !exitFrozen,
    unfinished: workspaceDirty || voice.recording || clinic.syncActivity?.running === true,
    read: clinic.readAndroidUpdateContext,
  };
  const prepareAndroidTrialUpdate = useMemo(() => createAndroidTrialUpdatePreparation({
    current: () => androidTrialRuntimeRef.current,
    freeze: value => flushSync(() => setAndroidInstallPending(value)),
  }), []);
  const androidUpdateScope = APP_EDITION === 'store' && clinic.ready && androidTrialRuntimeRef.current.available
    && isPairedWorkspaceAuthorized(pairedHub) ? pairedAndroidScope(pairedHub) : null;
  const androidUpdate = usePairedAndroidUpdate({ scope: androidUpdateScope,
    connected: pairedHub.networkConnected === true && pairedHub.staffPrivateConnected !== true,
    prepareInstall: action => prepareAndroidTrialUpdate('install', action) });
  const pcSyncRequestId = androidUpdateScope && clinic.syncActivity?.pcRequestScope === androidUpdateScope
    ? clinic.syncActivity.result?.pcSyncRequestId : null;
  const noticeReceptionEnabled = !LOCAL_DISTRIBUTION && clinic.ready && APP_EDITION === "store" && managedDesktopHub && !workWindow.secondary
    && !workspaceBlocked && !exitFrozen && isStoreManagerActor(activeStaffActor);
  const noticeReceptionScopeRef = useRef(null);
  noticeReceptionScopeRef.current = noticeReceptionEnabled ? administratorIdentityScope : null;
  useEffect(() => {
    setNoticeReception(null);
    if (!noticeReceptionEnabled) return;
    const scope = administratorIdentityScope;
    const assertScope = () => {
      if (noticeReceptionScopeRef.current !== scope) throw Object.assign(new Error("Notice reception scope changed"), { code: "HQ_BUSINESS_SCOPE_CHANGED" });
    };
    const receiver = createNoticeReceptionLifecycle({
      receive: options => clinic.syncPublishedNotices(activeStaffActor, { ...options, assertCurrent: () => { assertScope(); options.assertCurrent(); } }),
      onChange: view => { if (noticeReceptionScopeRef.current === scope) setNoticeReception({ scope, view }); },
      visible: () => document.visibilityState === "visible",
      online: () => navigator.onLine !== false,
    });
    const wake = () => { void receiver.wake(); };
    window.addEventListener("online", wake); window.addEventListener("offline", wake);
    document.addEventListener("visibilitychange", wake);
    wake();
    return () => { receiver.stop(); window.removeEventListener("online", wake); window.removeEventListener("offline", wake); document.removeEventListener("visibilitychange", wake); };
  }, [noticeReceptionEnabled, administratorIdentityScope, clinic.syncPublishedNotices, activeStaffActor]);
  useEffect(() => {
    setScheduledNotices(null);
    if (!noticeReceptionEnabled) return;
    const scope = administratorIdentityScope;
    const assertScope = () => {
      if (noticeReceptionScopeRef.current !== scope) throw Object.assign(new Error("Scheduled notice scope changed"), { code: "HQ_BUSINESS_SCOPE_CHANGED" });
    };
    const controller = createScheduledNoticeLifecycle({
      receive: options => clinic.syncScheduledNotices(activeStaffActor, { ...options, assertCurrent: () => { assertScope(); options.assertCurrent(); } }),
      load: options => clinic.loadScheduledNotices(activeStaffActor, { assertCurrent: () => { assertScope(); options.assertCurrent(); } }),
      onChange: view => { if (noticeReceptionScopeRef.current === scope) setScheduledNotices({ scope, view }); },
      visible: () => document.visibilityState === "visible",
      online: () => navigator.onLine !== false,
    });
    scheduledNoticeController.current = controller;
    const wake = () => { void controller.wake(); };
    window.addEventListener("online", wake); window.addEventListener("offline", wake); window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    wake();
    return () => {
      controller.stop(); if (scheduledNoticeController.current === controller) scheduledNoticeController.current = null;
      window.removeEventListener("online", wake); window.removeEventListener("offline", wake); window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [noticeReceptionEnabled, administratorIdentityScope, clinic.syncScheduledNotices, clinic.loadScheduledNotices, activeStaffActor]);
  const nativeIdleLogoutHandledRef = useRef(false);
  const deviceOperationsCenter = useMemo(() => buildAppDeviceOperationsCenter({
    appVersion: appVersion.version,
    summary: clinic.deviceSyncSummary,
    currentDeviceId: clinic.deviceId,
    storageError: clinic.error,
    storageReady: clinic.ready,
    deviceKind,
    cloudConnection,
  }), [clinic.deviceId, clinic.deviceSyncSummary, clinic.error, clinic.ready, cloudConnection, deviceKind, appVersion.version]);

  useEffect(() => {
    const url = writeAppRoute(window.location.href, {
      mode,
      customerId: selectedCustomerId,
      page: staffRoute.page,
      visitId: staffRoute.visitId,
      workDate: staffRoute.workDate,
    });
    window.history.replaceState({}, "", url);
    const pageTitle = { customers: '고객', chart: '차팅', records: '고객 이력', appointments: '예약', benefits: '이용 혜택', programs: '프로그램', sales: '매출', surveys: '설문 조회' }[staffRoute.page];
    document.title = mode === "intake" ? "바디컨디셔너 | 첫 방문 설문" : `바디컨디셔너 | ${workWindow.secondary ? pageTitle ?? '업무' : '관리 차팅'}`;
  }, [mode, selectedCustomerId, staffRoute]);

  const staffDoor = StaffFieldWorkspace && mobileStaffDoor(pairedHub, {
    locked: staffSession.locked, handoff: customerHandoff,
    blocked: connectionRequired || recoveryBlocked || workspaceDirty || voice.recording || exitFrozen || androidInstallPending,
  });
  const memberDoor = MobileMemberWorkspace && mobileMemberDoor(pairedHub, {
    setup: pairingRequired, phone: staffDoor === 'phone', handoff: customerHandoff,
    blocked: !clinic.ready || !!clinic.error || recoveryBlocked || workspaceDirty || voice.recording || exitFrozen || androidInstallPending,
  });
  const fieldDoor = activeField?.member ? memberDoor : staffDoor;
  const currentField = fieldDoor && fieldDeviceKey(pairedHub, fieldDoor);
  const enterMember = memberDoor ? () => setActiveField({ key: fieldDeviceKey(pairedHub, memberDoor), member: true }) : undefined;
  useEffect(() => {
    if (fieldKey && currentField !== fieldKey) setActiveField(null);
  }, [fieldKey, currentField]);
  const [mobileLoginInteraction, setMobileLoginInteraction] = useState(false);

  useEffect(() => {
    if (!clinic.ready || !pairedNativeMode) return;
    if (fieldKey || mobileLoginInteraction) return;
    if (unpairConfirmationPending) {
      nativeSessionRestoreAttemptedRef.current = false;
      return;
    }
    if (!canRestoreNativeStaffSession(pairedHub, { ready: clinic.ready, alreadyRestored: nativeSessionRestoreAttemptedRef.current })) return;
    const locallyAuthorized = pairedHub.localAuthenticated && !pairedHub.authenticated;
    const restoredId = locallyAuthorized ? pairedHub.localActorId : pairedHub.actorId;
    const differentStaff = staffSession.lastActor?.id && staffSession.lastActor.id !== restoredId;
    // Never expose/discard another employee's mounted unsaved form.
    if (differentStaff && (workspaceDirty || voice.recording)) return;
    nativeSessionRestoreAttemptedRef.current = true;
    if (differentStaff) {
      setWorkspaceKey(value => value + 1); setSelectedCustomerId(null);
      setStaffRoute({ page: 'customers', visitId: null }); setMode('staff');
    }
    const restoredActor = {
      id: restoredId,
      realmId: pairedHub.realmId, deviceId: pairedHub.deviceId,
      displayName: pairedHub.actorDisplayName ?? clinic.staffMembers.find((staff) => staff.id === restoredId)?.displayName ?? restoredId,
      role: locallyAuthorized ? pairedHub.localActorRole : pairedHub.actorRole,
      storeId: pairedHub.storeId,
      authenticated: true,
      authorizationSource: locallyAuthorized ? "paired-native-local-pin" : pairedHub.authorizationSource ?? "paired-native-pin",
      authGrantId: locallyAuthorized ? pairedHub.localAuthorizationId : pairedHub.attributionAuthGrantId,
      centralSessionExpiresAt: pairedHub.centralSessionExpiresAt ?? null,
      grantExpiresAt: pairedHub.centralSessionExpiresAt ?? null,
      masterStoreContext: locallyAuthorized ? null : pairedHub.masterStoreContext ?? null,
      masterIdentity: locallyAuthorized ? null : pairedHub.masterIdentity ?? null,
    };
    if (clinic.resumeStaffSession(restoredActor)) staffSession.unlock(restoredActor);
  }, [clinic, pairedHub, pairedNativeMode, staffSession, unpairConfirmationPending, mobileLoginInteraction, fieldKey]);

  useEffect(() => {
    const authorizedId = pairedHub.authenticated ? pairedHub.actorId : pairedHub.localActorId;
    if (pairedNativeMode && activeStaffActor && (!isPairedWorkspaceAuthorized(pairedHub) || authorizedId !== activeStaffActor.id
      || !pairedActorMatchesStatus(activeStaffActor, pairedHub))) {
      nativeSessionRestoreAttemptedRef.current = false;
      const centralExpired = pairedHub.platform === 'android'
        && Number.isFinite(Date.parse(activeStaffActor.centralSessionExpiresAt))
        && Date.parse(activeStaffActor.centralSessionExpiresAt) <= Date.now();
      staffSession.lock(centralExpired ? STAFF_SESSION_LOCK_REASONS.IDLE : STAFF_SESSION_LOCK_REASONS.MANUAL);
    }
  }, [pairedNativeMode, pairedHub, activeStaffActor, staffSession.lock]);

  useEffect(() => {
    if (!unpairConfirmationPending) return;
    staffSession.lock(STAFF_SESSION_LOCK_REASONS.MANUAL);
  }, [staffSession.lock, unpairConfirmationPending]);

  const mobileLeaseRenewKey = [
    clinic.ready ? "ready" : "not-ready",
    pairedNativeMode ? "native" : "web",
    pairedHub.platform ?? "",
    pairedHub.realmId ?? "",
    pairedHub.storeId ?? "",
    pairedHub.deviceId ?? "",
    pairedHub.paired === true ? "paired" : "unpaired",
    pairedHub.identityRecoveryInProgress === true ? "identity-recovery" : "identity-ready",
    pairedHub.authorityStoragePending === true ? "authority-pending" : "authority-ready",
    pairedHub.logoutPending === true ? "logout-pending" : "logout-clear",
    pairedHub.unpairConfirmationPending === true ? "unpair-pending" : "unpair-clear",
    pairedHub.networkCleanupPending === true ? "network-cleanup" : "network-clear",
    pairedHub.authenticated ? pairedHub.actorId ?? "" : pairedHub.localActorId ?? "",
    pairedHub.authenticated ? pairedHub.actorRole ?? "" : pairedHub.localActorRole ?? "",
    pairedHub.authenticated ? pairedHub.attributionAuthGrantId ?? "" : pairedHub.localAuthorizationId ?? "",
    activeStaffActor?.id ?? "",
    activeStaffActor?.authGrantId ?? "",
    workspaceBlocked ? "blocked" : "open",
  ].join("|");
  const renewStoreDeviceLease = clinic.renewStoreDeviceLease;

  useEffect(() => {
    if (LOCAL_DISTRIBUTION || !clinic.ready || !pairedNativeMode || pairedHub.platform === "windows" || !activeStaffActor || !isPairedWorkspaceAuthorized(pairedHub) || workspaceBlocked) return;
    let stopped = false, running = false;
    const renew = async () => {
      if (stopped || running || document.visibilityState !== "visible") return;
      running = true;
      try { await renewStoreDeviceLease(); }
      catch { /* 신규 저장 시 다시 안내한다. 기존 조회·미전송 원본은 유지한다. */ }
      finally { running = false; }
    };
    const timer = setInterval(renew, 20000);
    window.addEventListener("online", renew); document.addEventListener("visibilitychange", renew);
    void renew();
    return () => { stopped = true; clearInterval(timer); window.removeEventListener("online", renew); document.removeEventListener("visibilitychange", renew); };
  }, [clinic.ready, pairedNativeMode, mobileLeaseRenewKey, renewStoreDeviceLease]);

  useEffect(() => {
    if (staffSession.lockReason !== STAFF_SESSION_LOCK_REASONS.IDLE) {
      nativeIdleLogoutHandledRef.current = false;
      return;
    }
    if (!pairedNativeMode || !isPairedWorkspaceAuthorized(pairedHub) || nativeIdleLogoutHandledRef.current) return;
    nativeIdleLogoutHandledRef.current = true;
    void clinic.logoutStaff({ reason: "idle_lock" }).catch(() => {
      nativeIdleLogoutHandledRef.current = false;
    });
  }, [clinic, pairedHub, pairedNativeMode, staffSession.lockReason]);

  const saveDisplaySettings = (patch) => {
    const next = typeof patch === "function" ? patch(displaySettings) : patch;
    return clinic.saveSettings(next, activeStaffActor);
  };

  const bindIntakeVoice = async (bundle, context) => {
    if (!voice.enabled || !context?.voiceIntakeDraftId) return;
    try {
      await voice.bind(context.voiceIntakeDraftId);
    } catch { /* The saved consultation stays saved; the audio remains recoverable in its draft scope. */ }
  };

  const saveIntake = async (form, context) => {
    const bundle = await clinic.saveIntake(form, activeStaffActor, { ...context, voiceIntakeDraftId: voice.enabled ? context?.voiceIntakeDraftId : null });
    await bindIntakeVoice(bundle, context);
    setSelectedCustomerId(bundle.customer.id);
    setStaffRoute({ page: "records", visitId: bundle.visit.id });
    setMode("staff");
    return bundle;
  };

  const createReturnVisit = async (form, context) => {
    const bundle = await clinic.saveIntake(form, activeStaffActor, { ...context, voiceIntakeDraftId: voice.enabled ? context?.voiceIntakeDraftId : null });
    await bindIntakeVoice(bundle, context);
    return bundle;
  };

  const handleReturnVisitSaved = (result) => {
    if (!result?.customer?.id || !result?.visit?.id) return;
    setSelectedCustomerId(result.customer.id);
    setStaffRoute({ page: "records", visitId: result.visit.id });
    setMode("staff");
  };

  const updateStaffRoute = (nextRoute) => {
    setStaffRoute((current) => (
      current.page === nextRoute.page && current.visitId === nextRoute.visitId && current.workDate === nextRoute.workDate
        ? current
        : nextRoute
    ));
  };

  const handleStaffAuthenticated = async (nextActor) => {
    const previousActor = staffSession.lastActor;
    const switchingStaff = Boolean(previousActor?.id && previousActor.id !== nextActor?.id);
    if (switchingStaff && workspaceDirty && typeof window.confirm === "function") {
      const confirmed = window.confirm("다른 직원으로 전환하면 현재 저장하지 않은 작업을 닫습니다. 직원 전환을 계속할까요?");
      if (!confirmed) return false;
    }
    if (pairedNativeMode && !clinic.resumeStaffSession(nextActor)) return false;
    if (switchingStaff) {
      setWorkspaceDirty(false);
      setWorkspaceKey((current) => current + 1);
      setSelectedCustomerId(null);
      setStaffRoute({ page: "customers", visitId: null });
      setMode("staff");
    }
    const unlocked = staffSession.unlock(nextActor);
    if (unlocked) setLoginNotice(nextActor.automaticLoginWarning ?? "");
    return unlocked;
  };
  const acceptSharedStaffSession = async () => {
    try {
      if (voice.recording) { window.alert('이 창의 녹음을 마친 뒤 직원을 전환해주세요.'); return; }
      const status = await clinic.refreshPairedHubStatus({ refreshData: false });
      if (status.platform !== 'windows' || !canRestoreNativeStaffSession(status, { ready: clinic.ready, alreadyRestored: false })) return;
      const nextActor = { id: status.actorId, role: status.actorRole, storeId: status.storeId,
        displayName: status.actorDisplayName ?? clinic.staffMembers.find(staff => staff.id === status.actorId)?.displayName ?? status.actorId,
        authenticated: true, authorizationSource: status.authorizationSource ?? 'paired-native-pin', authGrantId: status.attributionAuthGrantId,
        masterStoreContext: status.masterStoreContext ?? null, masterIdentity: status.masterIdentity ?? null };
      if (await handleStaffAuthenticated(nextActor)) {
        nativeSessionRestoreAttemptedRef.current = true; clinic.resumeStaffSession(nextActor);
      }
    } catch { window.alert('현재 로그인을 확인하지 못했습니다. 작성 내용은 유지됩니다. 잠시 후 다시 눌러주세요.'); }
  };

  const handleStaffLogout = async () => {
    if (workspaceDirty && typeof window.confirm === "function") {
      const confirmed = window.confirm("로그아웃해도 작성 중인 내용은 기기에 남지만, 저장하지 않은 화면 변경은 유지되지 않을 수 있습니다. 로그아웃할까요?");
      if (!confirmed) return false;
    }
    let completed = false;
    try {
      await clinic.logoutStaff();
      completed = true;
    } catch {
      completed = false;
    } finally {
      setReviewLoginEpoch(value => value + 1);
      staffSession.lock(STAFF_SESSION_LOCK_REASONS.MANUAL);
    }
    return completed;
  };

  const handleDisconnectPairedHub = async (input) => {
    if (workspaceDirty && typeof window.confirm === "function") {
      const confirmed = window.confirm("저장하지 않은 화면 변경이 있습니다. 이 PC 연결 해제를 계속할까요?");
      if (!confirmed) return false;
    }
    staffSession.lock(STAFF_SESSION_LOCK_REASONS.MANUAL);
    await clinic.disconnectPairedHub(input);
    setWorkspaceDirty(false);
    return true;
  };

  const retryUnpairConfirmation = async () => (
    clinic.recoverPairedHubConnection({ reason: "unpair_confirmation_retry" })
  );

  const recoverPairedAccount = async (input) => {
    if (workspaceDirty || voice.recording) throw Object.assign(new Error("저장 후 다시 진행해주세요."), { code: "WORKSPACE_DIRTY" });
    const result = await clinic.reconnectPairedHubFromQr(input);
    nativeSessionRestoreAttemptedRef.current = false;
    return result;
  };

  const lanPairedHubAction = async (action, payload) => {
    if (["begin", "complete"].includes(action) && (workspaceDirty || voice.recording)) {
      throw Object.assign(new Error("작성 중인 기록을 저장한 뒤 다시 진행해주세요."), { code: "WORKSPACE_DIRTY" });
    }
    const result = await clinic.lanPairedHubAction(action, payload);
    if (result.state === "completed") nativeSessionRestoreAttemptedRef.current = false;
    return result;
  };

  const buildLoadedDeviceOperationsCenter = (response = {}) => buildAppDeviceOperationsCenter({
    summary: response.summary ?? clinic.deviceSyncSummary,
    syncState: response.syncState ?? null,
    conflicts: response.conflicts ?? [],
    currentDeviceId: response.currentDeviceId ?? clinic.deviceId,
    storageError: clinic.error,
    storageReady: clinic.ready,
    deviceKind,
    cloudConnection,
  });

  const loadDeviceOperationsCenter = async (input = {}) => {
    const response = await clinic.loadDeviceOperationsCenter(input, activeStaffActor);
    return { ...response, center: buildLoadedDeviceOperationsCenter(response) };
  };

  const configureSyntheticLocalHub = async (input) => {
    const configured = await clinic.configureSyntheticLocalHub(input, activeStaffActor);
    const syncResult = await clinic.retryDeviceSync({ scope: "current_device" }, activeStaffActor);
    const response = await clinic.loadDeviceOperationsCenter({}, activeStaffActor);
    return { ...configured, ...syncResult, center: buildLoadedDeviceOperationsCenter(response) };
  };

  const retryDeviceSync = async (input) => {
    const result = await clinic.retryDeviceSync(input, activeStaffActor);
    const response = await clinic.loadDeviceOperationsCenter({}, activeStaffActor);
    return { ...result, center: buildLoadedDeviceOperationsCenter(response) };
  };

  const appWorkspace = mode === "intake" ? (
    <IntakeApp
      customers={customers}
      initialCustomer={customers.find(customer => customer.id === intakeCustomerId && customer.storeId === activeStaffActor?.storeId) ?? null}
      initialAppointmentId={intakeAppointmentId}
      loadAppointments={canUseFeature("appointments") ? () => clinic.loadAppointments(activeStaffActor) : null}
      onOpenExistingVisit={(customerId, visitId) => {
        const visit = clinic.visits.find(row => row.id === visitId && row.customerId === customerId && row.storeId === activeStaffActor?.storeId && !row.deletedAt);
        if (!visit) return;
        setSelectedCustomerId(customerId); setStaffRoute({ page: "records", visitId }); setMode("staff");
      }}
      consultationQuestions={displaySettings.consultationQuestions}
      visits={clinic.visits}
      careEpisodes={clinic.careEpisodes}
      careEpisodeEvents={clinic.careEpisodeEvents}
      sharedNotes={clinic.sharedNotes}
      episodesByCustomerId={clinic.episodesByCustomerId}
      episodeEventsByEpisodeId={clinic.episodeEventsByEpisodeId}
      sharedNotesByCustomerId={clinic.sharedNotesByCustomerId}
      programs={programs}
      getPreviousProgramCandidates={clinic.getPreviousProgramCandidates}
      recommendReturnCycle={clinic.recommendReturnCycle}
      onCreateReturnVisit={createReturnVisit}
      commitReturnVisitCycle={clinic.commitReturnVisitCycle}
      upsertCareRecord={(customerId, visitId, draft) => clinic.upsertCareRecord(customerId, visitId, draft, activeStaffActor)}
      returnActor={staffActor}
      longAbsenceDays={displaySettings.returnCycles?.longAbsenceDays ?? 90}
      pendingSync={clinic.pendingSync}
      onReturnVisitSaved={handleReturnVisitSaved}
      onDirtyChange={setWorkspaceDirty}
      voice={voice}
      onSaveIntake={saveIntake}
      onExitToStaff={() => setMode("staff")}
      storageReady={clinic.ready}
      storageError={clinic.error}
    />
  ) : (
    <StaffApp
      desktopPlan={desktopPlan}
      noticeReception={noticeReceptionEnabled && noticeReception?.scope === administratorIdentityScope ? noticeReception.view : null}
      scheduledNotices={noticeReceptionEnabled && scheduledNotices?.scope === administratorIdentityScope ? scheduledNotices.view : null}
      onRefreshScheduledNotices={() => scheduledNoticeController.current?.trigger()}
      manageAdministratorIdentity={LOCAL_DISTRIBUTION ? null : managedDesktopHub && !workWindow.secondary && !workspaceBlocked ? clinic.manageAdministratorIdentity : null}
      administratorIdentityScope={administratorIdentityScope}
      onOpenWorkWindow={managedDesktopHub && workWindow.available && APP_EDITION !== 'headquarters' ? openDesktopWorkWindow : null}
      onOpenMainWindow={managedDesktopHub && workWindow.secondary ? showDesktopMainWindow : null}
      onRequestHostExit={APP_EDITION === 'store' ? desktopHostExit.requestExit : null}
      editSessions={clinic.editSessions}
      recoveryEmailApi={!LOCAL_DISTRIBUTION && managedDesktopHub && APP_EDITION === "store" && !workWindow.secondary && !workspaceBlocked && activeStaffActor?.role === "director" ? {
        manageAdministratorIdentity: clinic.manageAdministratorIdentity,
        administratorIdentityScope,
        load: options => clinic.loadHeadquartersDirectory(activeStaffActor, options),
        authenticate: input => clinic.authenticateHeadquartersDirectory(input, activeStaffActor),
        manage: input => clinic.manageHeadquartersRecoveryEmail(input, activeStaffActor),
      } : null}
      customers={customers}
      archivedCustomers={clinic.archivedCustomers}
      setTestCustomerListArchive={cloudMode ? null : (input) => clinic.setTestCustomerListArchive(input, activeStaffActor)}
      programs={programs}
      role={role}
      pairedProgramSync={pairedNativeMode && !cloudMode}
      programSyncConflicts={clinic.programSyncConflicts}
      resolveProgramSyncConflict={(input) => clinic.resolveProgramSyncConflict(input, activeStaffActor)}
      actor={staffActor}
      workspaceActive={!workspaceBlocked}
      chartPrintActive={!workspaceBlocked && !exitFrozen}
      surveyActive={canUseFeature('survey-reading') && !workspaceBlocked && !exitFrozen}
      tossConnectionApi={!LOCAL_DISTRIBUTION && canUseFeature('ledger') && APP_EDITION === 'store' && managedDesktopHub && !workspaceBlocked && isStoreManagerActor(activeStaffActor) ? {
        status: () => clinic.manageTossConnection({ action: 'status' }, activeStaffActor),
        start: input => clinic.manageTossConnection({ ...input, action: 'start' }, activeStaffActor),
        verify: input => clinic.manageTossConnection({ ...input, action: 'verify' }, activeStaffActor),
        cancel: input => clinic.manageTossConnection({ ...input, action: 'cancel' }, activeStaffActor),
        stop: input => clinic.manageTossConnection({ ...input, action: 'stop' }, activeStaffActor),
      } : null}
      cashLedgerApi={canUseFeature('ledger') && APP_EDITION === 'store' && ['desktop_client', 'windows_tablet'].includes(deviceKind) && isStoreManagerActor(activeStaffActor) ? {
        load: () => clinic.readCashLedger(activeStaffActor), save: input => clinic.recordCashLedger(input, activeStaffActor),
        settlement: { load: customerId => clinic.readCustomerSettlement(customerId, activeStaffActor),
          save: input => clinic.recordCustomerSettlement(input, activeStaffActor) },
        ledger: { save: input => clinic.recordCustomerLedger(input, activeStaffActor) },
        summary: LOCAL_DISTRIBUTION ? null : { preview: date => clinic.previewCashSummaryTransfer(date, activeStaffActor),
          send: prepared => clinic.sendCashSummaryTransfer(prepared, activeStaffActor) },
        toss: LOCAL_DISTRIBUTION ? null : { load: () => clinic.readTossReceiptInbox(activeStaffActor),
          sync: input => clinic.syncTossReceiptInbox(input, activeStaffActor),
          apply: input => clinic.applyTossReceipt(input, activeStaffActor) },
        tossLive: LOCAL_DISTRIBUTION ? null : { load: () => clinic.readTossLiveComparison(activeStaffActor),
          sync: input => clinic.syncTossLiveComparison(input, activeStaffActor),
          history: { load: input => clinic.readTossLiveHistory(input, activeStaffActor),
            sync: input => clinic.syncTossLiveHistory(input, activeStaffActor),
            post: input => clinic.applyTossLiveReceipt(input, activeStaffActor) } },
        loadCustomer: selection => clinic.readCashLedger(activeStaffActor, selection),
      } : null}
      customerUseControls={clinic.customerUseControls ?? []}
      customerRetentionApi={APP_EDITION === "store" && managedDesktopHub && !workspaceBlocked && activeStaffActor?.role === "director" ? {
        load: input => clinic.loadCustomerRetentionLinks(input, activeStaffActor),
        save: input => clinic.saveCustomerRetentionLink(input, activeStaffActor),
        reconcile: input => clinic.reconcileCustomerRetentionLinks(input, activeStaffActor),
      } : null}
      customerDataRequestApi={APP_EDITION === "store" ? {
        load: input => clinic.loadCustomerDataRequestTargets(input, activeStaffActor),
        deletions: () => clinic.listCustomerDataRequests({ kind: 'all_customer' }, activeStaffActor),
        ...(['desktop_client', 'windows_tablet'].includes(deviceKind) ? {
          executeLocal: input => clinic.deleteCustomerLocally(input, activeStaffActor, managedDesktopHub ? {
            cleanCustomerIntakes: command => customerSignatureApi.purgeIntakes({customerId:command.customerId,requestId:`intake-cleanup:${command.requestId}`,confirmedTargetHash:command.confirmedTargetHash}),
          } : {}),
          cleanupPcCopies: input => clinic.deleteCustomerLocally(input, activeStaffActor, managedDesktopHub ? {
            cleanCustomerIntakes: command => customerSignatureApi.purgeIntakes({customerId:command.customerId,requestId:`intake-cleanup:${command.requestId}`,confirmedTargetHash:command.confirmedTargetHash}),
          } : {}),
          localStatus: async input => (await clinic.listCustomerDataRequests({ customerId: input.customerId }, activeStaffActor)).find(row => row.requestId === input.requestId),
        } : {}),
        preview: input => clinic.previewCustomerDataRequest(input, activeStaffActor),
        submit: input => clinic.submitCustomerDataRequest(input, activeStaffActor),
        ...(managedDesktopHub ? {
          reviewExecution: input => clinic.reviewCustomerDataRequestExecution(input, activeStaffActor),
          execute: input => clinic.executeCustomerDataRequest(input, activeStaffActor),
          status: input => clinic.refreshCustomerDataRequestExecution(input, activeStaffActor),
          refreshResults: input => clinic.refreshCustomerDataRequestDeviceStatus(input, activeStaffActor),
          useExchange: input => clinic.customerDataUseExchange(input, activeStaffActor),
        } : {}),
      } : null}
      serviceFeedbackApi={APP_EDITION === "store" && canUseFeature('service-feedback') ? serviceFeedbackApi : null}
      customerVisitGroupApi={APP_EDITION === 'store' && !cloudMode && !workspaceBlocked ? customerVisitGroupApi : null}
      customerPaperApi={APP_EDITION === "store" && !workspaceBlocked && ["director", "therapist"].includes(activeStaffActor?.role) ? {
        loadPolicy: () => clinic.readCustomerPaperPolicy(activeStaffActor),
        preparePolicy: () => clinic.readCustomerPaperPolicy(activeStaffActor, true),
        checkCurrent: () => clinic.readCustomerPaperPolicy(activeStaffActor, true),
      } : null}
      customerSignatureApi={APP_EDITION === 'store' && canUseFeature('survey-reading') && managedDesktopHub && ['director', 'therapist'].includes(staffActor?.role) ? customerSignatureApi : null}
      customerPortalApi={APP_EDITION === 'store' && pairedHub.platform === 'android' ? customerPortalApi : null}
      tabletLedgerApi={APP_EDITION === 'store' && canUseFeature('ledger') && pairedNativeMode && pairedHub.platform === 'android'
        && pairedHub.paired === true && !pairedHub.customerHandoffActive && isStoreManagerActor(activeStaffActor) ? customerPortalApi : null}
      onCustomerPortalPrepared={() => customerHandoff.refresh()}
      closeRequestApi={{
        load: () => clinic.loadCloseRequests(activeStaffActor, { ownOnly: true }),
        send: input => clinic.requestDailyCloseCorrection(input, activeStaffActor),
        sync: () => clinic.syncCloseRequests(activeStaffActor),
      }}
      appointmentApi={canUseFeature('appointments') ? {
        bookingInbox,
        load: () => clinic.loadAppointments(activeStaffActor),
        loadCreationEntitlement: options => clinic.readAppointmentCreationEntitlement(activeStaffActor, options),
        loadPresentation: () => clinic.loadAppointmentPresentation(activeStaffActor),
        save: (input) => clinic.saveAppointment(input, activeStaffActor),
        saveSettings: (input) => clinic.saveAppointmentSettings(input, activeStaffActor),
        widgetNavigation: () => clinic.appointmentWidgetNavigation(),
        sync: () => clinic.syncAppointments(activeStaffActor),
        adoptBaseline: input => clinic.adoptAppointmentBaseline(input, activeStaffActor),
        adoptLegacy: input => clinic.adoptAppointmentLegacy(input, activeStaffActor),
        review: input => clinic.reviewAppointmentChanges(input, activeStaffActor),
      } : null}
      businessApi={LOCAL_DISTRIBUTION ? null : {
        employeeData: managedDesktopHub ? {
          retention: { load: group => clinic.loadEmployeeRetention(activeStaffActor, group), publish: input => clinic.publishEmployeeRetention(input, activeStaffActor) },
          backupStatus: APP_EDITION === "store" ? {
            load: caseId => clinic.loadEmployeeBackupJobs(caseId, activeStaffActor),
            read: input => clinic.readEmployeeBackupJobStatus(input, activeStaffActor),
          } : null,
          noticeCleanup: APP_EDITION === "store" ? {
            load: caseId => clinic.loadEmployeeNoticeCleanup(caseId, activeStaffActor),
            prepare: input => clinic.prepareEmployeeNoticeCleanup(input, activeStaffActor),
            execute: input => clinic.executeEmployeeNoticeCleanup(input, activeStaffActor),
            confirm: (id, allowExecute) => clinic.confirmEmployeeNoticeCleanup(id, allowExecute, activeStaffActor),
          } : null,
          dailyCloseCleanup: APP_EDITION === "store" ? {
            pending: caseId => clinic.hasPendingEmployeeDailyCloseCleanup(caseId, activeStaffActor),
            load: caseId => clinic.loadEmployeeDailyCloseCleanup(caseId, activeStaffActor),
            prepare: input => clinic.prepareEmployeeDailyCloseCleanup(input, activeStaffActor),
            execute: input => clinic.executeEmployeeDailyCloseCleanup(input, activeStaffActor),
            confirm: (id, allowExecute) => clinic.confirmEmployeeDailyCloseCleanup(id, allowExecute, activeStaffActor),
          } : null,
          dailyLocalCleanup: APP_EDITION === "store" ? {
            pending:caseId=>clinic.hasPendingEmployeeDailyLocalCleanup(caseId,activeStaffActor),
            load:caseId=>clinic.loadEmployeeDailyLocalCleanup(caseId,activeStaffActor),
            prepare:input=>clinic.prepareEmployeeDailyLocalCleanup(input,activeStaffActor),
            execute:input=>clinic.executeEmployeeDailyLocalCleanup(input,activeStaffActor),
            confirm:(id,retry)=>clinic.confirmEmployeeDailyLocalCleanup(id,retry,activeStaffActor),
          }:null,
          monthlyReportCleanup: APP_EDITION === "store" ? {
            pending: caseId => clinic.hasPendingEmployeeMonthlyCleanup(caseId, activeStaffActor),
            load: caseId => clinic.loadEmployeeMonthlyReportCleanup(caseId, activeStaffActor),
            prepare: input => clinic.prepareEmployeeMonthlyReportCleanup(input, activeStaffActor),
            execute: input => clinic.executeEmployeeMonthlyReportCleanup(input, activeStaffActor),
            confirm: (id, allowExecute) => clinic.confirmEmployeeMonthlyReportCleanup(id, allowExecute, activeStaffActor),
          } : undefined,
          monthlyCopiesCleanup: APP_EDITION === "store" ? {
            pending: caseId => clinic.hasPendingEmployeeMonthlyCleanup(caseId, activeStaffActor),
            load: caseId => clinic.loadEmployeeMonthlyCopiesCleanup(caseId, activeStaffActor),
            prepare: input => clinic.prepareEmployeeMonthlyCopiesCleanup(input, activeStaffActor),
            execute: input => clinic.executeEmployeeMonthlyCopiesCleanup(input, activeStaffActor),
            confirm: (id, allowExecute) => clinic.confirmEmployeeMonthlyCopiesCleanup(id, allowExecute, activeStaffActor),
          } : undefined,
          activityCleanup: APP_EDITION === "store" ? {
            load: caseId => clinic.loadEmployeeActivityCleanup(caseId, activeStaffActor),
            prepare: input => clinic.prepareEmployeeActivityCleanup(input, activeStaffActor),
            execute: input => clinic.executeEmployeeActivityCleanup(input, activeStaffActor),
            confirm: (id, allowExecute) => clinic.confirmEmployeeActivityCleanup(id, allowExecute, activeStaffActor),
          } : null,
          businessReadCleanup: APP_EDITION === "store" ? {
            pending: caseId => clinic.hasPendingEmployeeBusinessReadCleanup(caseId, activeStaffActor),
            load: caseId => clinic.loadEmployeeBusinessReadCleanup(caseId, activeStaffActor),
            prepare: input => clinic.prepareEmployeeBusinessReadCleanup(input, activeStaffActor),
            execute: input => clinic.executeEmployeeBusinessReadCleanup(input, activeStaffActor),
            confirm: (id, allowExecute) => clinic.confirmEmployeeBusinessReadCleanup(id, allowExecute, activeStaffActor),
          } : null,
          accountCleanup: APP_EDITION === "store" ? {
            load: caseId => clinic.loadEmployeeAccountCleanup(caseId, activeStaffActor),
            prepare: input => clinic.prepareEmployeeAccountCleanup(input, activeStaffActor),
            execute: input => clinic.executeEmployeeAccountCleanup(input, activeStaffActor),
            confirm: (id, allowExecute) => clinic.confirmEmployeeAccountCleanup(id, allowExecute, activeStaffActor),
          } : null,
          accountCopies: APP_EDITION === "store" ? {
            load: caseId => clinic.loadEmployeeAccountCopies(caseId, activeStaffActor),
            prepare: input => clinic.prepareEmployeeAccountCopies(input, activeStaffActor),
            execute: input => clinic.executeEmployeeAccountCopies(input, activeStaffActor),
            confirm: id => clinic.confirmEmployeeAccountCopies(id, activeStaffActor),
          } : null,
          cleanup: APP_EDITION === "store" ? {
            prepare: input => clinic.prepareEmployeeSettlementCleanup(input, activeStaffActor),
            execute: input => clinic.executeEmployeeSettlementCleanup(input, activeStaffActor),
            verify: operationId => clinic.verifyEmployeeSettlementCleanup(operationId, activeStaffActor),
          } : null,
          load: () => clinic.loadEmployeeDataCases(activeStaffActor),
          change: input => clinic.changeEmployeeDataCase(input, activeStaffActor),
          prepareAccess: input => clinic.prepareEmployeeDataAccess(input, activeStaffActor),
          issueAccess: input => clinic.issueEmployeeDataAccess(input, activeStaffActor),
          accessFiles: APP_EDITION === "store" ? {
            load: caseId => clinic.loadEmployeeAccessFiles(caseId, activeStaffActor),
            confirm: operationId => clinic.confirmEmployeeAccessFile(operationId, activeStaffActor),
            read: input => clinic.readEmployeeAccessFile(input, activeStaffActor),
            reveal: input => clinic.revealEmployeeAccessFile(input, activeStaffActor),
            dispose: input => clinic.disposeEmployeeAccessFile(input, activeStaffActor),
            cancelAbsent: input => clinic.cancelAbsentEmployeeAccessFile(input, activeStaffActor),
            resume: input => clinic.resumeEmployeeAccessFile(input, activeStaffActor),
          } : null,
          reporting: () => clinic.loadEmployeeDataReporting(activeStaffActor),
          queue: input => clinic.queueEmployeeDataResult(input, activeStaffActor),
          send: input => clinic.sendEmployeeDataResult(input, activeStaffActor),
          read: input => clinic.readEmployeeDataResults(input, activeStaffActor),
        } : null,
        staffSettlement: managedDesktopHub && APP_EDITION === "store" ? {
          load: month => clinic.loadStaffSettlements(month, activeStaffActor),
          saveRules: input => clinic.saveStaffSettlementRules(input, activeStaffActor),
          prepare: input => clinic.prepareStaffSettlement(input, activeStaffActor),
          saveDraft: input => clinic.saveStaffSettlementDraft(input, activeStaffActor),
          confirm: input => clinic.confirmStaffSettlement(input, activeStaffActor),
          payments: {
            load: input => clinic.loadStaffPaymentRecords(input, activeStaffActor),
            save: input => clinic.saveStaffPaymentRecord(input, activeStaffActor),
          },
          statementIssuerName: typeof clinic.settings?.storeName === "string" ? clinic.settings.storeName.trim() : "",
          payStatements: {
            prepare: input => clinic.prepareStaffPayStatement(input, activeStaffActor),
            save: input => clinic.saveStaffPayStatementFile(input, activeStaffActor),
            load: input => clinic.loadStaffPayStatementFiles(input, activeStaffActor),
            confirm: operationId => clinic.confirmStaffPayStatementFile(operationId, activeStaffActor),
            resume: input => clinic.resumeStaffPayStatementFile(input, activeStaffActor),
            reveal: input => clinic.revealStaffPayStatementFile(input, activeStaffActor),
            dispose: input => clinic.disposeStaffPayStatementFile(input, activeStaffActor),
            cancelAbsent: input => clinic.cancelAbsentStaffPayStatementFile(input, activeStaffActor),
          },
          insurance: {
            load: input => clinic.loadStaffInsuranceProfile(input, activeStaffActor),
            save: async input => {
              const row = await clinic.saveStaffInsuranceProfile(input, activeStaffActor);
              window.dispatchEvent(new CustomEvent("bc-business-updated"));
              return row;
            },
            prepare: input => clinic.prepareStaffInsuranceCalculation(input, activeStaffActor),
            assertCurrent: prepared => clinic.assertStaffInsuranceCalculationCurrent(prepared, activeStaffActor),
            suggest: input => clinic.prepareStaffInsuranceSuggestion(input, activeStaffActor),
          },
          bonus: {
            loadSources: input => clinic.loadStaffBonusPaymentSources(input, activeStaffActor),
            prepare: input => clinic.prepareStaffBonusCalculation(input, activeStaffActor),
            prepareSettlement: input => clinic.prepareStaffBonusSettlement(input, activeStaffActor),
            assertCurrent: prepared => clinic.assertStaffBonusCalculationCurrent(prepared, activeStaffActor),
            prepareNetTarget: input => clinic.prepareStaffBonusNetTarget(input, activeStaffActor),
            assertNetTargetCurrent: prepared => clinic.assertStaffBonusNetTargetCurrent(prepared, activeStaffActor),
            prepareNetSettlement: input => clinic.prepareStaffBonusNetSettlement(input, activeStaffActor),
          },
          monthlyNetTarget: {
            prepare: input => clinic.prepareStaffMonthlyNetTarget(input, activeStaffActor),
            assertCurrent: prepared => clinic.assertStaffMonthlyNetTargetCurrent(prepared, activeStaffActor),
          },
        } : null,
        documents: {
          load: () => clinic.loadHeadquartersDocuments(activeStaffActor),
          read: input => clinic.readHeadquartersDocuments(input, activeStaffActor),
          prepare: input => clinic.prepareHeadquartersDocument(input, activeStaffActor),
          settle: input => clinic.settleHeadquartersDocument(input, activeStaffActor),
        },
        releaseRegistration: managedDesktopHub && APP_EDITION === "headquarters" ? {
          load: () => clinic.loadHeadquartersReleaseRegistrations(activeStaffActor),
          candidates: input => clinic.loadHeadquartersReleaseVerificationCandidates(input, activeStaffActor),
          prepare: input => clinic.prepareHeadquartersReleaseRegistration(input, activeStaffActor),
          verify: input => clinic.verifyHeadquartersReleaseRegistration(input, activeStaffActor),
          settle: input => clinic.settleHeadquartersReleaseRegistration(input, activeStaffActor),
        } : null,
        updateReviews: managedDesktopHub ? {
          load: () => clinic.loadHeadquartersUpdateReviews(activeStaffActor),
          read: input => clinic.readHeadquartersUpdateReview(input, activeStaffActor),
          queue: input => clinic.queueHeadquartersUpdateReview(input, activeStaffActor),
          settle: input => clinic.settleHeadquartersUpdateReview(input, activeStaffActor),
        } : null,
        releaseTransfers: managedDesktopHub ? {
          androidTrial: APP_EDITION === "store" ? input => clinic.manageAndroidTrialUpdate(input, activeStaffActor) : null,
          load: () => clinic.loadHeadquartersReleaseTransfers(activeStaffActor),
          read: input => clinic.readHeadquartersReleaseTransfer(input, activeStaffActor),
          queue: input => clinic.queueHeadquartersReleaseTransfer(input, activeStaffActor),
          remember: input => clinic.rememberHeadquartersReleaseTransfer(input, activeStaffActor),
          queueFileVerification: input => clinic.queueHeadquartersReleaseTransferFileVerification(input, activeStaffActor),
          rememberFileVerification: input => clinic.rememberHeadquartersReleaseTransferFileVerification(input, activeStaffActor),
          verificationLoad: () => clinic.loadHeadquartersReleaseRegistrations(activeStaffActor),
          native: Object.fromEntries(["upload", "receive", "resume", "status", "result", "cancel", "verifyReceived", "fileVerificationStatus", "fileVerificationResult", "installEvidence", "installationStatus", "install"].map(method => [method,
            input => clinic.runHeadquartersReleaseTransfer(method, input, activeStaffActor)])),
        } : null,
        communications: APP_EDITION === "headquarters" ? {
          load: () => clinic.loadHeadquartersCommunications(activeStaffActor),
          saveDraft: input => clinic.saveHeadquartersCommunicationDraft(input, activeStaffActor),
          review: input => clinic.reviewHeadquartersCommunicationDraft(input, activeStaffActor),
          prepare: input => clinic.prepareHeadquartersCommunicationBatch(input, activeStaffActor),
          settle: input => clinic.settleHeadquartersCommunicationTarget(input, activeStaffActor),
          refreshReceipts: input => clinic.refreshHeadquartersCommunicationReceipts(input, activeStaffActor),
          refreshSchedule: input => clinic.refreshHeadquartersCommunicationSchedule(input, activeStaffActor),
          cancelSchedule: input => clinic.cancelHeadquartersCommunicationSchedule(input, activeStaffActor),
        } : null,
        closeRedelivery: APP_EDITION === "headquarters" ? {
          load: options => clinic.loadHeadquartersCloseRedeliveries(activeStaffActor, options),
          read: input => clinic.readHeadquartersCloseRedelivery(input, activeStaffActor),
          prepare: input => clinic.prepareHeadquartersCloseRedelivery(input, activeStaffActor),
          settle: input => clinic.settleHeadquartersCloseRedelivery(input, activeStaffActor),
        } : null,
        support: {
          openWebsite: APP_EDITION === "store" && pairedHub?.platform === "windows" && isStoreManagerActor(activeStaffActor)
            ? () => clinic.openStoreSupportSite(activeStaffActor) : null,
          load: () => clinic.loadHeadquartersSupport(activeStaffActor),
          saveDraft: input => clinic.saveHeadquartersSupportDraft(input, activeStaffActor),
          read: input => clinic.readHeadquartersSupport(input, activeStaffActor),
          prepare: input => clinic.prepareHeadquartersSupport(input, activeStaffActor),
          settle: input => clinic.settleHeadquartersSupport(input, activeStaffActor),
          diagnostics: () => createSupportDiagnostics({
            version: appVersion.version,
            platform: pairedHub?.platform,
            errorCode: clinic.syncActivity?.errorCode ?? pairedHub?.connectionError?.code,
            hubReachable: clinic.syncActivity?.running ? null : clinic.syncActivity?.result?.hubReachable,
            headquartersReachable: null,
            syncActivity: clinic.syncActivity,
          }),
        },
        directory: {
          tossConnection: APP_EDITION === 'headquarters' && managedDesktopHub && !workspaceBlocked ? {
            status: input => clinic.manageTossConnection({ storeId: input?.storeId, action: 'status' }, activeStaffActor),
          } : null,
          manageAdministratorIdentity: managedDesktopHub && !workWindow.secondary && !workspaceBlocked ? clinic.manageAdministratorIdentity : null,
          administratorIdentityScope,
          load: options => clinic.loadHeadquartersDirectory(activeStaffActor, options),
          openAiCredits: managedDesktopHub && APP_EDITION === "store" && pairedHub?.platform === "windows"
            ? () => clinic.openStoreAiCreditWorkspace(activeStaffActor) : null,
          authenticate: input => clinic.authenticateHeadquartersDirectory(input, activeStaffActor),
          managePassword: managedDesktopHub ? input => clinic.manageHeadquartersPassword(input, activeStaffActor) : null,
          master: managedDesktopHub && APP_EDITION === "headquarters" ? {
            status: () => clinic.manageMasterSession({ action: "status" }, activeStaffActor),
            setup: input => clinic.manageMasterSession({ action: "setup", ...input }, activeStaffActor),
            accounts: () => clinic.manageMasterSession({ action: "accounts" }, activeStaffActor),
            create: input => clinic.manageMasterSession({ ...input, action: "create" }, activeStaffActor),
            disable: input => clinic.manageMasterSession({ ...input, action: "disable" }, activeStaffActor),
          } : null,
          preparePc: input => clinic.prepareHeadquartersPc(input, activeStaffActor),
          issuePcEnrollment: input => clinic.issueHeadquartersPcEnrollment(input, activeStaffActor),
          prepareSource: input => clinic.prepareHeadquartersSource(input, activeStaffActor),
          authority: managedDesktopHub && APP_EDITION === "store" ? input => clinic.reviewHeadquartersAuthority(input, activeStaffActor) : null,
          enrollStaff: managedDesktopHub && APP_EDITION === "store" ? input => clinic.enrollHeadquartersStaff(input, activeStaffActor) : null,
          socialSignupRequests: managedDesktopHub ? input => clinic.manageHeadquartersSocialSignup(input, activeStaffActor) : null,
          businessVerification: managedDesktopHub ? input => clinic.manageHeadquartersStoreVerification(input, activeStaffActor) : null,
          read: input => clinic.readHeadquartersDirectory(input, activeStaffActor),
          prepare: input => clinic.prepareHeadquartersDirectory(input, activeStaffActor),
          settle: input => clinic.settleHeadquartersDirectory(input, activeStaffActor),
        },
        websiteAdministration: websiteAdministrationApi,
        catalog: {
          preview: () => clinic.previewCatalogShare(activeStaffActor),
          confirm: input => clinic.confirmCatalogShare(input, activeStaffActor),
        },
        catalogRestore: {
          list: cursor => clinic.listCatalogCopies(cursor, activeStaffActor),
          request: input => clinic.requestCatalogCopy(input, activeStaffActor),
          preview: input => clinic.previewCatalogRestore(input, activeStaffActor),
          apply: input => clinic.applyCatalogRestore(input, activeStaffActor),
        },
        dailyClose: {
          load: date => clinic.loadDailyClose(date, activeStaffActor),
          requests: () => clinic.loadCloseRequests(activeStaffActor),
          confirm: input => clinic.confirmDailyClose(input, activeStaffActor),
          previewDelivery: date => clinic.previewDailyCloseDelivery(date, activeStaffActor),
          approveDelivery: prepared => clinic.approveDailyCloseDelivery(prepared, activeStaffActor),
          requestCorrection: input => clinic.requestDailyCloseCorrection(input, activeStaffActor),
        },
        load: (month, options) => clinic.loadBusinessWorkspace(month, activeStaffActor, options),
        save: (input) => clinic.saveBusinessDraft(input, activeStaffActor),
        queueReport: (month) => clinic.prepareBusinessReport(month, activeStaffActor),
        decidePolicy: (input) => clinic.decideBusinessPolicy(input, activeStaffActor),
        sync: () => clinic.syncBusinessWorkspace(activeStaffActor),
        syncDailyCloses: options => clinic.syncHeadquartersDailyCloses(activeStaffActor, options),
        cashSummaries: { load: input => clinic.readHeadquartersCashSummaries(input, activeStaffActor) },
        syncStoreDailyCloses: () => clinic.syncStoreDailyCloses(activeStaffActor),
        recheckFinancialCopy: input => clinic.recheckHeadquartersFinancialCopy(input, activeStaffActor),
        connection: input => clinic.configureBusinessConnection(input, activeStaffActor),
        fetchResearch: (planId, options) => clinic.fetchBusinessResearch(planId, activeStaffActor, options),
      }}
      employeeDocumentsApi={LOCAL_DISTRIBUTION ? null : input => clinic.readEmployeeDocuments(input, activeStaffActor)}
      storeTrialApi={LOCAL_DISTRIBUTION ? null : input => clinic.exchangeStoreTrial(input, activeStaffActor)}
      storeSubscriptionApi={LOCAL_DISTRIBUTION ? null : input => clinic.exchangeStoreSubscription(input, activeStaffActor)}
      paymentMethodRegistrationAdapter={LOCAL_DISTRIBUTION ? null : input => clinic.registerStorePaymentMethod(input, activeStaffActor)}
      openSubscriptionSite={LOCAL_DISTRIBUTION ? null : () => clinic.openStoreSubscriptionSite(activeStaffActor)}
      storeAnalysisApi={storeAnalysisApi}
      storeAnalysisRequired={!LOCAL_DISTRIBUTION && APP_EDITION === "store"}
      archiveApi={{
        create: (password, onProgress) => clinic.createArchive(password, onProgress, activeStaffActor),
        inspect: (serialized, password) => clinic.inspectArchive(serialized, password, activeStaffActor),
        restore: archive => clinic.restoreArchiveCopy(archive, activeStaffActor),
        openPublicArchive: !workWindow.secondary && managedDesktopHub && !workspaceBlocked && canImportPublicClinic(APP_EDITION, pairedHub)
          ? (serialized, password) => clinic.openPublicArchive(serialized, password, activeStaffActor) : null,
        openFolder: () => clinic.openArchiveFolder(activeStaffActor),
        recovery: request => clinic.changeRecovery(request, activeStaffActor),
        storageEdits: {
          inspect: () => clinic.inspectStorageEdits(activeStaffActor),
          replay: () => clinic.replayStorageEdits(activeStaffActor),
          retain: item => clinic.retainStorageEdit(item, activeStaffActor),
        },
      }}
      bundleApi={canUseFeature('ledger') ? {
        load: () => clinic.loadProgramBundles(activeStaffActor),
        save: (input) => clinic.saveProgramBundle(input, activeStaffActor),
        register: (input) => clinic.registerBundlePurchase(input, activeStaffActor),
        exchange: (input) => clinic.exchangeBundlePurchase(input, activeStaffActor),
      } : null}
      staffMembers={clinic.staffMembers}
      supportingAuthors={clinic.supportingAuthors}
      currentDeviceId={clinic.deviceId}
      customerWorkspaceSync={clinic.customerWorkspaceSync}
      canResolveWorkspaceConflict={!workspaceDirty && (!pairedNativeMode || isPairedSessionAuthorized(pairedHub))}
      createSyntheticSyncCustomer={cloudMode ? null : () => clinic.createSyntheticSyncCustomer({}, activeStaffActor)}
      syncCustomerWorkspaces={() => clinic.retryDeviceSync({}, activeStaffActor)}
      resolveCustomerWorkspaceConflict={(input) => clinic.resolveCustomerWorkspaceConflict(input, activeStaffActor)}
      deviceKind={deviceKind}
      onRequestLogout={handleStaffLogout}
      onWorkspaceDirtyChange={setWorkspaceDirty}
      onPrepareExitChange={registerExitPreparation}
      createStaffMember={(input) => clinic.createStaffMember(input, activeStaffActor)}
      loadHeadquartersSetup={LOCAL_DISTRIBUTION ? null : clinic.loadHeadquartersSetup}
      createHeadquarters={LOCAL_DISTRIBUTION ? null : clinic.createHeadquarters}
      updateStaffMember={(staffId, patch) => clinic.updateStaffMember(staffId, patch, activeStaffActor)}
      resetStaffPin={(staffId, input) => clinic.resetStaffPin(staffId, input, activeStaffActor)}
      saveProgram={(draft) => clinic.saveProgram(draft, activeStaffActor)}
      deleteProgram={(programId) => clinic.deleteProgram(programId, activeStaffActor)}
      saveSalesProposal={(input) => clinic.saveSalesProposal(input, activeStaffActor)}
      recordInternalSale={(input) => clinic.recordInternalSale(input, activeStaffActor)}
      reverseInternalSale={(input) => clinic.reverseInternalSale(input, activeStaffActor)}
      correctInternalSale={(input) => clinic.correctInternalSale(input, activeStaffActor)}
      displaySettings={displaySettings}
      setDisplaySettings={saveDisplaySettings}
      selectedCustomerId={selectedCustomerId}
      onSelectedCustomerChange={setSelectedCustomerId}
      initialNav={staffRoute.page}
      initialVisitId={staffRoute.visitId}
      initialWorkDate={staffRoute.workDate}
      onRouteChange={updateStaffRoute}
      chartSessionByVisitId={clinic.chartSessionByVisitId}
      unscopedChartByCustomerId={clinic.unscopedChartByCustomerId}
      saveChartSession={(customerId, draft) => clinic.saveChartSession(customerId, draft, activeStaffActor)}
      chartNotebook={clinic.chartNotebook}
      storageReady={clinic.ready}
      storageError={clinic.error}
      pendingSync={clinic.pendingSync}
      deviceSyncSummary={deviceOperationsCenter}
      deviceOperationsCenter={deviceOperationsCenter}
      pairedHubStatus={pairedHub}
      prepareAndroidTrialUpdate={LOCAL_DISTRIBUTION ? null : pairedHub.platform === "android" ? prepareAndroidTrialUpdate : null}
      androidTrialInstallation={LOCAL_DISTRIBUTION ? null : pairedHub.platform === "android" ? androidTrialInstallation : null}
      syncActivity={clinic.syncActivity}
      onCheckConnection={APP_EDITION !== "headquarters" && pairedNativeMode ? () => clinic.refreshPairedHubStatus({ refreshData: false }) : null}
      syncSessionKey={activeStaffActor ? JSON.stringify([pairedHub.realmId, pairedHub.deviceId, activeStaffActor.id, reviewLoginEpoch]) : ""}
      disconnectPairedHub={managedDesktopHub ? null : handleDisconnectPairedHub}
      recoverPairedAccount={managedDesktopHub ? null : recoverPairedAccount}
      lanPairedHubAction={lanPairedHubAction}
      cloudConnection={cloudConnection}
      createCloudDeviceInvite={LOCAL_DISTRIBUTION ? null : clinic.createCloudDeviceInvite}
      configureSyntheticLocalHub={configureSyntheticLocalHub}
      loadDeviceOperationsCenter={loadDeviceOperationsCenter}
      retryDeviceSync={retryDeviceSync}
      persistence={clinic.persistence}
      visits={clinic.visits}
      intakes={clinic.intakes}
      chartSessions={clinic.chartSessions}
      careRecords={clinic.careRecords}
      careRecordByVisitId={clinic.careRecordByVisitId}
      careEpisodes={clinic.careEpisodes}
      careEpisodeEvents={clinic.careEpisodeEvents}
      returnCheckIns={clinic.returnCheckIns}
      benefitAccounts={canUseFeature('ledger') ? clinic.benefitAccounts : []}
      benefitLedgerEntries={canUseFeature('ledger') ? clinic.benefitLedgerEntries : []}
      benefitSync={canUseFeature('ledger') && pairedNativeMode && pairedHub.paired ? { views: clinic.benefitViews, load: clinic.loadBenefitWorkspace, prepare: clinic.prepareBenefitBaselineReview, resolve: clinic.prepareBenefitResolution } : null}
      sharedNotes={clinic.sharedNotes}
      sharedNoteEvents={clinic.sharedNoteEvents}
      salesProposals={canUseFeature('ledger') ? clinic.salesProposals : []}
      salesLedgerEntries={canUseFeature('ledger') ? clinic.salesLedgerEntries : []}
      careEpisodeById={clinic.careEpisodeById}
      episodesByCustomerId={clinic.episodesByCustomerId}
      episodeEventsByEpisodeId={clinic.episodeEventsByEpisodeId}
      returnCheckInByVisitId={clinic.returnCheckInByVisitId}
      sharedNotesByCustomerId={clinic.sharedNotesByCustomerId}
      sharedNoteEventsByNoteId={clinic.sharedNoteEventsByNoteId}
      upsertCareRecord={(customerId, visitId, draft) => clinic.upsertCareRecord(customerId, visitId, draft, activeStaffActor)}
      completeCareRecord={(customerId, visitId, draft) => clinic.completeCareRecord(customerId, visitId, draft, activeStaffActor)}
      completeCareEpisode={(input) => clinic.completeCareEpisode(input, activeStaffActor)}
      mutateSharedNote={(input) => clinic.mutateSharedNote(input, activeStaffActor)}
      registerBenefitAccount={(input) => clinic.registerBenefitAccount(input, activeStaffActor)}
      postBenefitAdjustment={(input) => clinic.postBenefitAdjustment(input, activeStaffActor)}
      consumeBenefits={(input) => clinic.consumeBenefits(input, activeStaffActor)}
      reverseBenefitEntry={(input) => clinic.reverseBenefitEntry(input, activeStaffActor)}
      correctBenefitEntry={(input) => clinic.correctBenefitEntry(input, activeStaffActor)}
      getCustomerBenefitStatement={clinic.getCustomerBenefitStatement}
      saveReturnBenefitSettings={(patch) => clinic.saveReturnBenefitSettings(patch, activeStaffActor)}
      refreshClinic={clinic.refresh}
      loadMarketInsightCenter={clinic.loadMarketInsightCenter}
      previewMarketInsightImport={clinic.previewMarketInsightImport}
      importMarketInsightPackage={(rawText, meta) => clinic.importMarketInsightPackage(rawText, meta, activeStaffActor)}
      setMarketInsightAlertDecision={(input) => clinic.setMarketInsightAlertDecision(input, activeStaffActor)}
      updateMarketInsightReportLink={(input) => clinic.updateMarketInsightReportLink(input, activeStaffActor)}
      getMarketInsightEvidenceLink={clinic.getMarketInsightEvidenceLink}
      getMarketInsightAlertHistory={clinic.getMarketInsightAlertHistory}
      refreshMarketInsightSchedule={(_actor, now) => clinic.refreshMarketInsightSchedule(activeStaffActor, now)}
      getMarketInsightCodexReference={clinic.getMarketInsightCodexReference}
      voice={voice}
      onOpenIntake={(customerId, appointmentId = null) => { setIntakeCustomerId(customerId); setIntakeAppointmentId(appointmentId); setMode("intake"); }}
      saveCustomerBasic={(input) => clinic.saveCustomerBasic(input, activeStaffActor)}
      saveCustomerRegions={(input) => clinic.saveCustomerRegions(input, activeStaffActor)}
    />
  );
  const visibleAppWorkspace = !staffActor || recoveryBlocked ? null : !offlineChartsOnly ? appWorkspace
    : workspaceBlocked || customerHandoff.customerOnly ? null
    : <Suspense fallback={<p role="status">담당 차트를 확인하고 있습니다.</p>}>
      <OfflineStaffCharts key={JSON.stringify([pairedHub.realmId, pairedHub.deviceId, activeStaffActor.id, staffSession.sessionGeneration])}
        actor={activeStaffActor} api={offlineAuthorized ? clinic.offlineCharts : null}
        initialId={mode === 'staff' && staffRoute.page === 'chart' ? selectedCustomerId : null}
        onSelect={selectOfflineChart} onDirty={offlineDirty} onPrepareExitChange={registerExitPreparation}
        onLogout={handleStaffLogout} onReconnect={async () => {
          await clinic.refreshPairedHubStatus({ refreshData: false });
          await clinic.recoverPairedHubConnection({ reason: 'manual_recovery' });
          await shopPrivacy.refresh();
        }} />
    </Suspense>;
  const recoveryGate = inline => <DesktopRecoveryGate inline={inline} recovery={clinic.desktopRecovery} actor={activeStaffActor}
    storageError={clinic.error} onComplete={() => clinic.changeRecovery({ action: "recovery.complete", confirmed: true }, activeStaffActor)}
    onCancel={clinic.cancelRecovery} onLogout={() => clinic.logoutStaff().then(() => staffSession.lock(STAFF_SESSION_LOCK_REASONS.MANUAL))} />;

  if (currentField && fieldKey === currentField) return <Suspense fallback={<p role="status">직원 차팅 준비 중…</p>}>
    {activeField.member ? <MobileMemberWorkspace key={fieldKey} paired={pairedHub.paired} onExit={() => setActiveField(null)} />
      : <StaffFieldWorkspace key={fieldKey} prepare={activeField.prepare} terminal={staffDoor === 'terminal'} onExit={() => setActiveField(null)} />}
  </Suspense>;
  if (customerHandoff.active) return <CustomerSignatureHandoffScreen controller={customerHandoff}
    onStaffField={staffDoor === 'terminal' ? () => setActiveField({ key: currentField }) : undefined}
    staffLedgerAvailable={APP_EDITION === 'store' && canUseFeature('ledger')} />;

  return (
    <PairedAndroidUpdateContext.Provider value={androidUpdateScope ? androidUpdate : null}>
      <div className="shop-private-surface" style={{ display: "contents" }} inert={exitFrozen || androidInstallPending || shopPresence.protected || customerHandoff.busy ? true : undefined} aria-hidden={exitFrozen || androidInstallPending || shopPresence.protected || customerHandoff.busy ? "true" : undefined}>
      <style>{'@media print{.app-workspace[aria-hidden="true"]{display:none!important}.dn-chart-pane[hidden]{display:none!important}}'}</style>
      <div
        key={workspaceKey}
        className={`app-workspace${workspaceBlocked ? " app-workspace-locked" : ""}${pairedNativeMode && !offlineChartsOnly && !connectionRequired && visibleAppWorkspace ? " with-workspace-sync" : ""}`}
        inert={workspaceBlocked ? true : undefined}
        aria-hidden={workspaceBlocked ? "true" : undefined}
      >
        {APP_EDITION !== "headquarters" && pairedNativeMode && !offlineChartsOnly && !connectionRequired && visibleAppWorkspace && <WorkspaceSyncControl
          customerId={activeRecordCustomerId}
          role={role}
          activity={clinic.syncActivity}
          summary={clinic.deviceSyncSummary}
          status={pairedHub}
          customers={customers}
          customerWorkspaceSync={clinic.customerWorkspaceSync}
          programs={programs}
          programConflicts={clinic.programSyncConflicts}
          benefitSync={{ views: clinic.benefitViews, load: clinic.loadBenefitWorkspace, prepare: clinic.prepareBenefitBaselineReview, resolve: clinic.prepareBenefitResolution }}
          onResolveProgram={(input) => clinic.resolveProgramSyncConflict(input, activeStaffActor)}
          reviewEnabled={clinic.ready && !workspaceBlocked}
          reviewSessionKey={activeStaffActor ? JSON.stringify([pairedHub.realmId, pairedHub.deviceId, activeStaffActor.id, reviewLoginEpoch]) : ""}
          recording={voice.recording}
          onDialogOpenChange={setSyncReviewOpen}
          onResolve={(input) => clinic.resolveCustomerWorkspaceConflict(input, activeStaffActor)}
          dirty={workspaceDirty}
          onSync={(options = {}) => clinic.retryDeviceSync(options, activeStaffActor)}
          onCheckConnection={() => clinic.refreshPairedHubStatus({ refreshData: false })}
          onEnrol={cloudMode ? null : (input) => clinic.enrolDemoCustomers(input, activeStaffActor)}
        />}
        <div className="app-workspace-content" inert={syncReviewOpen && !offlineChartsOnly ? true : undefined} aria-hidden={syncReviewOpen && !offlineChartsOnly ? "true" : undefined}>
          {!workspaceBlocked && !offlineChartsOnly && <CustomerSignaturePendingNotice controller={customerHandoff} />}
          {androidUpdateScope && <PairedAndroidNotice key={androidUpdateScope} update={androidUpdate} requestId={pcSyncRequestId} />}
          {!offlineChartsOnly && visibleAppWorkspace && clinic.storageEditStatus && clinic.storageEditStatus.state !== 'applied' && <div className="active-storage-notice" role="status">
            <span>{clinic.storageEditStatus.state === 'cleanup_pending' ? 'DAS 저장은 완료됐으며 PC 임시 사본 정리가 남아 있습니다.' : clinic.storageEditStatus.state === 'retained' ? '업무 기록에 반영하지 않은 원문을 DAS에 따로 보관했습니다.' : '새 작성분을 이 PC에 암호화해 보관 중입니다. DAS 반영은 아직입니다.'}</span>
            <StorageEditReview key={`das-edits:${activeStaffActor?.id}`} compact customers={clinic.customers} api={{
              inspect: () => clinic.inspectStorageEdits(activeStaffActor), replay: () => clinic.replayStorageEdits(activeStaffActor),
              retain: item => clinic.retainStorageEdit(item, activeStaffActor),
            }} />
          </div>}
          {connectionRequired ? null : visibleAppWorkspace}
        </div>
      </div>
      {cloudRegistrationRequired && (
        <CloudConnectionSetup
          cloudConnection={cloudConnection}
          deviceKind={deviceKind}
          storageReady={clinic.ready}
          storageError={clinic.error}
          activateCloudStore={clinic.activateCloudStore}
          enrollCloudDevice={clinic.enrollCloudDevice}
        />
      )}
      {pairingRequired && (
        <PairedHubSetup
          onMember={memberDoor === 'member-setup' ? enterMember : undefined}
          pairedHub={pairedHub}
          storageReady={clinic.ready}
          storageError={clinic.error}
          pairPairedHubFromQr={clinic.pairPairedHubFromQr}
          lanPairedHubAction={lanPairedHubAction}
        />
      )}
      {unpairConfirmationPending && (
        <PairedHubUnpairRecovery
          storageReady={clinic.ready}
          storageError={clinic.error}
          retryConfirmation={retryUnpairConfirmation}
        />
      )}
      {recoveryBlocked && (clinic.desktopRecovery.restartRequired || !staffSession.locked) && recoveryGate(false)}
      </div>
      <div className={localPinWhileProtected ? undefined : 'shop-private-surface'} style={{ display: 'contents' }}>
      {!staffSession.locked && loginNotice && <div className="staff-login-preference-notice" role="status"><span>{loginNotice}</span><button type="button" onClick={() => setLoginNotice("")}>닫기</button></div>}
      {staffSession.locked && !clinic.desktopRecovery?.restartRequired && !connectionRequired && !unpairConfirmationPending && (
        <StaffLoginScreen
          onMember={memberDoor === 'phone' ? enterMember : undefined}
          onStaffField={staffDoor === 'phone' ? mode => setActiveField({ key: currentField, prepare: mode === 'prepare' }) : undefined}
          onLoginInteractionChange={setMobileLoginInteraction}
          recoveryNotice={recoveryBlocked ? recoveryGate(true) : managedDesktopHub && pairedHub.authenticated
            && staffSession.lastActor?.id && staffSession.lastActor.id !== pairedHub.actorId && workspaceDirty ? (
              <section className="settings-card"><p>다른 창에서 직원이 바뀌었습니다. 이 창의 미저장 내용은 자동으로 버리지 않았습니다.</p>
                <button type="button" className="secondary-button" onClick={acceptSharedStaffSession}>작성 종료 확인 후 현재 로그인으로 전환</button>
              </section>
            ) : null}
          staffMembers={clinic.staffMembers}
          authenticateStaff={clinic.authenticateStaff}
          authenticateAccount={LOCAL_DISTRIBUTION ? null : clinic.authenticateAccount}
          authenticateEmail={LOCAL_DISTRIBUTION ? null : clinic.authenticateEmail}
          prepareSocialActor={LOCAL_DISTRIBUTION ? null : pairedHub.platform === 'android' || managedDesktopHub ? clinic.acceptNativeCentralStaff : undefined}
          managePinRecovery={clinic.managePinRecovery}
          manageAdministratorIdentity={LOCAL_DISTRIBUTION ? null : managedDesktopHub && !workWindow.secondary ? clinic.manageAdministratorIdentity : null}
          administratorIdentityScope={administratorIdentityScope}
          onAuthenticated={handleStaffAuthenticated}
          lockReason={staffSession.lockReason}
          storeLabel={clinic.settings?.storeName ?? ""}
          centralSessionHours={displaySettings.security?.centralSessionHours}
          onRequestHostExit={APP_EDITION === 'store' && !workWindow.secondary ? desktopHostExit.requestExit : null}
          storageReady={clinic.ready}
          storageError={clinic.error}
          currentDeviceId={clinic.deviceId}
          deviceLabel={`${APP_EDITION === "headquarters" ? "본사 PC" : deviceKind === "desktop_client" ? "매장 PC" : deviceKind === "android_foldable" ? "매장 폴더블" : "매장 태블릿"}${APP_EDITION === "headquarters" || deviceKind === "desktop_client" ? "" : ` · ${clinic.deviceId ? `기기 ${clinic.deviceId.slice(0, 8)}` : "기기 준비 중"}`}`}
          previousStaffId={staffSession.lastActor?.id ?? pairedHub.lastActorId ?? ""}
          pairedMode={pairedNativeMode}
          pairedHubStatus={pairedHub}
          reconnectPairedHub={() => clinic.recoverPairedHubConnection({ reason: managedDesktopHub ? "desktop_manual" : "manual_recovery" })}
          lanPairedHubAction={lanPairedHubAction}
          reconnectPairedHubFromQr={managedDesktopHub ? null : recoverPairedAccount}
          staffDirectoryError={clinic.staffDirectoryError}
          staffDirectoryStatus={clinic.staffDirectoryStatus}
          staffDirectoryCacheWarning={clinic.staffDirectoryCacheWarning}
          staffDirectoryProvenance={clinic.staffDirectoryProvenance}
          refreshStaffDirectory={clinic.refreshStaffDirectory}
        />
      )}
      </div>
      {!localPinWhileProtected && <ShopPrivacyScreen state={shopPresence} />}
      {androidInstallPending && <main className="staff-login-screen" role="status" aria-live="polite">
        <section className="staff-login-card"><h1>설치 승인 화면을 준비하고 있습니다</h1><p>열린 화면과 저장된 기록을 유지한 채 잠시 입력을 기다립니다.</p></section>
      </main>}
      {exitFrozen && <main className="staff-login-screen" role="status" aria-live="polite">
        <section className="staff-login-card">
          <h1>프로그램을 안전하게 종료하고 있습니다</h1>
          <p>기록 연결 서비스를 닫고 있습니다. 창이 닫힐 때까지 잠시 기다려 주세요.</p>
        </section>
      </main>}
    </PairedAndroidUpdateContext.Provider>
  );
}
