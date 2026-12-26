import { listServiceFeedbackSurveys as listLocalServiceFeedback, readServiceFeedbackSurvey as readLocalServiceFeedback, saveServiceFeedbackSurvey as saveLocalServiceFeedback, readServiceFeedbackDraft as readLocalFeedbackDraft, saveServiceFeedbackDraft as saveLocalFeedbackDraft, clearServiceFeedbackDraft as clearLocalFeedbackDraft, assertServiceFeedbackCurrent } from './storage/serviceFeedbackSurveyDb.js';
import { listCustomerVisitGroups as listStoredCustomerVisitGroups, writeCustomerVisitGroup as writeStoredCustomerVisitGroup } from './storage/customerVisitGroupDb.js';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { exchangeCustomerUseControl } from "./storage/customerDataUseExecutionDb.js";
import { APP_EDITION, LOCAL_DISTRIBUTION, STORE_DEVELOPMENT_DISTRIBUTION } from "./domain/appEdition.js";
import { bookingInboxQuery } from "./storage/bookingInboxDb.js";
import { createBookingClient } from "./appointments/bookingClient.js";
import { loadCashLedger, saveCashLedgerEntry } from './storage/cashLedgerDb.js';
import { loadCustomerSettlement, loadCustomerSettlementCharges, saveCustomerSettlementEntry } from './storage/customerSettlementDb.js';
import { saveCustomerLedgerEvent } from './storage/customerLedgerDb.js';
import { isZeroManagementRecord } from './domain/customerLedger.js';
import { loadTossReceiptInbox, receiveTossReceiptInbox, postTossReceipt } from './storage/tossReceiptInboxDb.js';
import { loadTossLiveComparison, receiveTossLiveComparison } from './storage/tossLiveComparisonDb.js';
import { loadTossLiveHistory, receiveTossLiveHistory } from './storage/tossLiveHistoryDb.js';
import { loadTossLiveReceiptLinks, postTossLiveReceipt } from './storage/tossLiveReceiptPosting.js';
import { prepareTossLiveComparisonReadContext } from './storage/tossLiveComparisonContext.js';
import { normalizePcSessionHours } from "./domain/centralSessionPolicy.js";
import { getStaffWorkRole } from "./domain/masterStoreAccess.js";
import { BENEFIT_USAGE_WARNING_POLICY } from "./domain/benefitUsagePolicy.js";
import { createClinicArchive, inspectClinicArchive, restoreClinicArchiveCopy, openClinicArchiveFolder, changeClinicRecovery } from "./storage/clinicArchiveWorkspace.js";
import { canImportPublicClinic, preparePublicClinicImport } from "./storage/publicClinicImport.js";
import { verifyExistingClinicDatabase } from "./storage/clinicArchiveDb.js";
import { readClinicRecoveryBoot, verifyClinicRecoveryBoot, cancelClinicRecoveryBoot } from "./native/clinicRecoveryClient.js";
import { createCustomerSaveSyncQueue } from "./customerSaveSync.js";
import { detectDeviceKind } from "./deviceKind.js";
import { loadChartNotebook, saveChartNotebook } from "./storage/chartNotebook.js";
import { assertOfflineRecord, checkpointOfflineChart, mayReadOfflineCharts, offlineDenied, readOfflineCharts } from "./offlineStaffCharts.js";
import { needsOfflineStaffCharts } from "./localOperationUi.js";
import { getWorkWindowContext, withDesktopWorkspaceLock } from './desktopWorkWindow.js';
import { previewCashSummary, sendCashSummary, readHeadquartersCashSummaries as readCentralCashSummaries } from './storage/cashSummaryDb.js';
import { observeOpenedClinicDatabaseVersion } from './useDesktopWorkWindow.js';
import { publishWorkspaceChange, subscribeWorkspaceChanges } from './storage/workspaceChanges.js';
import { createStorageEditQueue } from './storage/storageEditQueue.js';
import { shouldStageBusinessWorkEntitlement } from './storage/businessWorkEntitlementStageClassifier.js';
import { isBusinessVerificationWrite } from './storage/businessVerificationWriteGuard.js';
import { applyStorageEdit } from './storage/applyStorageEdit.js';
import { createCustomerSignatureClient } from './native/customerSignatureClient.js';
import { readSelfIntakeCustomerRegistration as readStoredSelfIntakeCustomerRegistration } from './storage/clinicDb.js';
import { loadProgramBundles as readBundles, saveProgramBundle as writeBundle, registerBundlePurchase as writeBundlePurchase } from "./storage/programBundlesDb.js";
import { loadLocalAppointments as readAppointments, loadLocalAppointmentPresentation, saveLocalAppointment as writeAppointment, saveLocalAppointmentSettings as writeAppointmentSettings } from "./storage/localAppointmentsDb.js";
import { canPersistLocalEditDraft } from "./recordEditSession.js";
import { authorizeWorkspaceResolutionEdits } from "./workspaceResolutionAuthorization.js";
import {
  CLOUD_SYNTHETIC_CLINIC_DB_NAME,
  PAIRED_CLINIC_DB_NAME,
  buildCareRecordByVisitId,
  buildChartSessionIndexes,
  findChartSessionForDraft,
  CLINIC_DB_NAME,
  STORE_NAMES,
  createDeviceId,
  defaultSettings,
  normalizePhone,
} from "./domain/clinic.js";
import { cloudDeviceClient } from "./cloud/cloudDeviceClient.js";
import { pairedHubClient } from "./native/pairedHubClient.js";
import { createBenefitNativeExchange, createBenefitNativeQueue, benefitBindingFromStatus } from "./native/benefitNativeClient.js";
import { createStoreWorkEntitlementNativeExchange, createStoreWorkEntitlementStatusNativeExchange } from "./native/storeWorkEntitlementNativeClient.js";
import { createStorePaymentMethodRegistrationAdapter, createStoreSubscriptionNativeExchange } from "./native/storeSubscriptionNativeClient.js";
import { STORE_HARD_FEATURES, assertStoreBusinessHardEntitlement, buildStoreBusinessHardEntitlementView } from "./domain/storeBusinessHardEntitlement.js";
import { createBenefitWorkspace } from "./storage/benefitWorkspace.js";
import { exchangeBundlePurchase as writeBundleExchange } from "./storage/bundleExchangeDb.js";
import { loadBusinessWorkspace as readBusinessWorkspace, saveBusinessDraft as writeBusinessDraft, queueBusinessReport, syncBusinessWorkspace as exchangeBusiness, syncHeadquartersDailyCloses as receiveHeadquartersDailyCloses, syncStoreDailyCloses as exchangeStoreDailyCloses, fetchBusinessResearch as readBusinessResearch, needsBusinessAutomationConnection, runBusinessAutomation } from "./storage/businessOperationsDb.js";
import { loadDocumentsWorkspace, readDocuments, receivePublishedNotices, queueDocumentRequest, settleDocumentRequest } from "./storage/headquartersDocumentsDb.js";
import { receiveScheduledNotices, loadScheduledNoticeCopies } from "./storage/scheduledNoticesDb.js";
import { directoryId } from "./domain/headquartersDirectory.js";
import { requireBusinessBinding } from "./domain/headquartersBusinessScope.js";
import { businessVerificationDisplay } from "./domain/businessVerificationDisplay.js";
import { manageWebsiteAdministration } from './storage/headquartersDirectoryDb.js';
import { manageStoreBusinessVerification } from './storage/headquartersDirectoryDb.js';
import { loadSupportWorkspace, saveSupportDraft, readSupport, queueSupportRequest, settleSupportRequest } from "./storage/headquartersSupportDb.js";
import { loadReleaseRegistrations, loadReleaseVerificationCandidates, prepareReleaseRegistration, stageReleaseRegistrationProof, verifyReleaseRegistration, settleReleaseRegistration } from "./storage/headquartersReleaseRegistrationDb.js";
import { loadUpdateReviewWorkspace, readUpdateReview, queueUpdateReviewRequest, settleUpdateReviewRequest } from "./storage/headquartersUpdateReviewDb.js";
import { loadReleaseTransferWorkspace, readReleaseTransfer, queueReleaseTransferJob, rememberReleaseTransferJob, queueReleaseTransferFileVerification, rememberReleaseTransferFileVerification } from "./storage/headquartersReleaseTransferDb.js";
import { loadCloseRedeliveries, readCloseRedelivery, prepareCloseRedelivery, settleCloseRedelivery } from "./storage/headquartersCloseRedeliveryDb.js";
import { loadCommunicationsWorkspace, saveCommunicationDraft, reviewCommunicationDraft, prepareCommunicationBatch, settleCommunicationTarget, refreshCommunicationReceipts, refreshCommunicationSchedule, cancelCommunicationSchedule } from "./storage/headquartersCommunicationsDb.js";
import { loadDirectoryWorkspace as readDirectoryWorkspace, openStoreAiCredits, readDirectoryPage, queueDirectoryChange, settleDirectoryChange, authenticateDirectory, manageDirectoryPassword, manageDirectorRecoveryEmail, prepareDirectoryPc, issueDirectoryPcEnrollment, prepareDirectorySource, reviewDirectoryAuthority, enrollDirectoryStaff, manageSocialSignupRequests } from "./storage/headquartersDirectoryDb.js";
import { createBusinessNativeExchange } from "./native/businessNativeClient.js";
import { exchangeTossConnection } from "./storage/tossConnectionWorkspace.js";
import { createReleaseVerificationBusinessClient } from "./native/releaseVerificationBusinessClient.js";
import { createReleaseTransferBusinessClient } from "./native/releaseTransferBusinessClient.js";
import { defaultPaperPolicyView } from "./domain/customerPaper.js";
import { validatePaperPolicyView } from "./domain/customerPaperPolicy.js";
import { loadCustomerRetentionLinkWorkspace as loadStoredCustomerRetentionLinks,
  saveCustomerRetentionLink as saveStoredCustomerRetentionLink,
  reconcileCustomerRetentionLinks as reconcileStoredCustomerRetentionLinks } from "./storage/customerRetentionLinkDb.js";
import { loadCustomerHeadquartersRequestWorkspace as loadStoredCustomerHeadquartersRequestWorkspace,
  saveCustomerHeadquartersRequestDraft as saveStoredCustomerHeadquartersRequestDraft } from "./storage/customerHeadquartersRequestDb.js";
import { validateEmployeeDocumentInput, validateEmployeeDocumentResult } from "./domain/employeeDocuments.js";
import { prepareBusinessSession } from "./storage/businessSession.js";
import { loadDailyClose as readDailyClose, confirmDailyClose as writeDailyClose, requestDailyCloseCorrection as writeDailyCloseRequest, reconcileDailyCloseCustody,
  prepareDailyCloseDeliveryReview, applyDailyCloseDeliveryReview } from "./storage/dailyCloseDb.js";
import { sameCloseDeliveryTarget } from "./domain/dailyCloseDelivery.js";
import { loadStaffSettlements as readStaffSettlements, saveStaffSettlementRules as writeStaffSettlementRules,
  prepareStaffSettlement as previewStaffSettlement, prepareStaffBonusSettlement as previewStaffBonusSettlement,
  saveStaffSettlementDraft as writeStaffSettlementDraft,
  confirmStaffSettlement as writeStaffSettlement } from "./storage/staffSettlementDb.js";
import { loadStaffPaymentRecords as readStaffPaymentRecords, saveStaffPaymentRecord as writeStaffPaymentRecord } from "./storage/staffPaymentRecordsDb.js";
import { prepareStaffPayStatement as previewStaffPayStatement, assertStaffPayStatementCurrent as verifyStaffPayStatement } from "./storage/staffPayStatementDb.js";
import { prepareStaffPayStatementFile as buildStaffPayStatementFile } from "./storage/staffPayStatementDocumentsDb.js";
import { saveManagedStaffPayStatement, loadManagedStaffPayStatementFiles, confirmManagedStaffPayStatement, resumeManagedStaffPayStatement,
  readManagedStaffPayStatement, revealManagedStaffPayStatement, disposeManagedStaffPayStatement, cancelAbsentManagedStaffPayStatement } from "./storage/staffPayStatementFilesDb.js";
import { loadStaffBonusPaymentSources as readStaffBonusPaymentSources } from "./storage/staffBonusPaymentSourcesDb.js";
import { loadStaffInsurancePaymentSources as readStaffInsurancePaymentSources,
  assertStaffInsurancePaymentSourcesCurrent as verifyStaffInsurancePaymentSources } from "./storage/staffInsurancePaymentSourcesDb.js";
import { loadStaffInsuranceProfile as readStaffInsuranceProfile, saveStaffInsuranceProfile as writeStaffInsuranceProfile,
  prepareStaffInsuranceCalculation as previewStaffInsuranceCalculation,
  assertStaffInsuranceCalculationCurrent as verifyStaffInsuranceCalculation } from "./storage/staffInsuranceProfileDb.js";
import { prepareStaffInsuranceSettlement as previewStaffInsuranceSettlement,
  prepareStaffInsuranceSuggestion as previewStaffInsuranceSuggestion } from "./storage/staffInsuranceSettlementDb.js";
import { prepareStaffBonusCalculation as previewStaffBonusCalculation,
  assertStaffBonusCalculationCurrent as verifyStaffBonusCalculation } from "./storage/staffBonusCalculationDb.js";
import { prepareStaffBonusNetTarget as previewStaffBonusNetTarget,
  assertStaffBonusNetTargetCurrent as verifyStaffBonusNetTarget } from "./storage/staffBonusNetTargetDb.js";
import { prepareStaffBonusNetSettlement as previewStaffBonusNetSettlement } from "./storage/staffBonusNetSettlementDb.js";
import { prepareStaffMonthlyNetTarget as previewStaffMonthlyNetTarget,
  assertStaffMonthlyNetTargetCurrent as verifyStaffMonthlyNetTarget } from "./storage/staffMonthlyNetTargetDb.js";
import { loadEmployeeDataCases as readLocalEmployeeDataCases, changeEmployeeDataCase as writeEmployeeDataCase,
  loadEmployeeDataReporting as readEmployeeDataReporting, queueEmployeeDataResult as queueLocalEmployeeDataResult,
  sendEmployeeDataResult as deliverEmployeeDataResult, readEmployeeDataResults as fetchEmployeeDataResults } from "./storage/employeeDataCasesDb.js";
import { prepareEmployeeDataAccess as previewEmployeeDataAccess } from "./storage/employeeDataAccessDb.js";
import { loadEmployeeBackupJobs as readEmployeeBackupJobs, readEmployeeBackupJobStatus as readEmployeeBackupStatus } from "./storage/employeeBackupStatusDb.js";
import { saveManagedEmployeeAccess, loadManagedEmployeeAccessFiles, confirmManagedEmployeeAccess, resumeManagedEmployeeAccess,
  readManagedEmployeeAccess, revealManagedEmployeeAccess, disposeManagedEmployeeAccess, cancelAbsentManagedEmployeeAccess } from "./storage/employeeAccessFilesDb.js";
import { loadEmployeeRetention as readEmployeeRetention, publishEmployeeRetention as writeEmployeeRetention } from "./storage/employeeRetentionDb.js";
import { prepareEmployeeSettlementCleanup as previewEmployeeCleanup, executeEmployeeSettlementCleanup as executeEmployeeCleanup, verifyEmployeeSettlementCleanup as verifyEmployeeCleanup } from "./storage/employeeSettlementCleanupDb.js";
import { loadEmployeeNoticeCleanup as loadNoticeCleanup, prepareEmployeeNoticeCleanup as prepareNoticeCleanup, executeEmployeeNoticeCleanup as executeNoticeCleanup, confirmEmployeeNoticeCleanup as confirmNoticeCleanup } from "./storage/employeeNoticeCleanupDb.js";
import { hasPendingEmployeeDailyCloseCleanup as hasPendingDailyCloseCleanup, loadEmployeeDailyCloseCleanup as loadDailyCloseCleanup, prepareEmployeeDailyCloseCleanup as prepareDailyCloseCleanup, executeEmployeeDailyCloseCleanup as executeDailyCloseCleanup, confirmEmployeeDailyCloseCleanup as confirmDailyCloseCleanup } from "./storage/employeeDailyCloseCleanupDb.js";
import { hasPendingEmployeeMonthlyCleanup as hasPendingMonthlyCleanup, loadEmployeeMonthlyReportCleanup as loadMonthlyCleanup, prepareEmployeeMonthlyReportCleanup as prepareMonthlyCleanup, executeEmployeeMonthlyReportCleanup as executeMonthlyCleanup, confirmEmployeeMonthlyReportCleanup as confirmMonthlyCleanup } from "./storage/employeeMonthlyReportCleanupDb.js";
import { loadEmployeeMonthlyCopiesCleanup as loadMonthlyCopiesCleanup, prepareEmployeeMonthlyCopiesCleanup as prepareMonthlyCopiesCleanup, executeEmployeeMonthlyCopiesCleanup as executeMonthlyCopiesCleanup, confirmEmployeeMonthlyCopiesCleanup as confirmMonthlyCopiesCleanup } from "./storage/employeeMonthlyCopiesCleanupDb.js";
import {loadEmployeeDailyLocalCleanup as loadDailyLocalCleanup,prepareEmployeeDailyLocalCleanup as prepareDailyLocalCleanup,executeEmployeeDailyLocalCleanup as executeDailyLocalCleanup,confirmEmployeeDailyLocalCleanup as confirmDailyLocalCleanup,hasPendingEmployeeDailyLocalCleanup as hasPendingDailyLocalCleanup} from "./storage/employeeDailyLocalCleanupDb.js";
import { receiveFinancialCleanupProof, reflectFinancialCopiesOnConnection } from "./storage/financialCopiesCleanupDb.js";
import { loadEmployeeActivityCleanup as loadActivityCleanup, prepareEmployeeActivityCleanup as prepareActivityCleanup, executeEmployeeActivityCleanup as executeActivityCleanup, confirmEmployeeActivityCleanup as confirmActivityCleanup } from "./storage/employeeActivityCleanupDb.js";
import { hasPendingEmployeeBusinessReadCleanup as hasPendingBusinessReadCleanup, loadEmployeeBusinessReadCleanup as loadBusinessReadCleanup, prepareEmployeeBusinessReadCleanup as prepareBusinessReadCleanup, executeEmployeeBusinessReadCleanup as executeBusinessReadCleanup, confirmEmployeeBusinessReadCleanup as confirmBusinessReadCleanup } from "./storage/employeeBusinessReadCleanupDb.js";
import { loadEmployeeAccountCleanup as loadAccountCleanup, prepareEmployeeAccountCleanup as prepareAccountCleanup, executeEmployeeAccountCleanup as executeAccountCleanup, confirmEmployeeAccountCleanup as confirmAccountCleanup } from "./storage/employeeAccountCleanupDb.js";
import { loadEmployeeAccountCopies as loadAccountCopies, prepareEmployeeAccountCopies as prepareAccountCopies, executeEmployeeAccountCopies as executeAccountCopies, confirmEmployeeAccountCopies as confirmAccountCopies } from "./storage/employeeAccountCopyDb.js";
import { loadCloseRequests as readCloseRequests, syncCloseRequests as exchangeCloseRequests } from "./storage/closeRequestDb.js";
import { createCloseRequestNativeExchange } from "./native/closeRequestNativeClient.js";
import { createStoreUsageNativeExchange } from "./native/storeUsageNativeClient.js";
import { STORE_ANALYSIS_LEVELS, buildStoreSalesAnalysisView } from "./domain/storeAnalysisEntitlement.js";
import { prepareStoreCatalogShare, confirmStoreCatalogShare, syncStoreCatalogShares, receiveStoreCatalog } from "./storage/storeCatalogShareDb.js";
import { listStoreCatalogCopies, requestStoreCatalogCopy, previewStoreCatalogRestore, applyStoreCatalogRestore } from "./storage/storeCatalogRestoreDb.js";
import { decideProgramPolicy } from "./storage/clinicDb.js";
import { publishAppointmentWidget, consumeAppointmentWidgetNavigation } from "./native/appointmentWidget.js";
import { shopPrivacy } from './shopPrivacy.js';
import { createAppointmentNativeExchange } from "./native/appointmentNativeClient.js";
import { exchangeAppointments, stageAppointmentBaseline, stageAppointmentLegacy, stageAppointmentReview } from "./storage/appointmentExchangeDb.js";
import { canReadPairedStaffDirectory, readCachedStaffDirectory, saveCachedStaffDirectory, staffDirectoryProvenance, shouldRefreshConnectedStaffDirectory } from "./native/staffDirectoryCache.js";
import {
  applyLocalLogoutBoundary,
  createPairedSessionCoordinator,
  decideStartupLogoutBoundary,
  getLocalCanonicalAvailability,
  isHardPairedAuthorizationFailure,
  isLocalOperationMode,
  isPairedSyncRequestAuthorized,
  isPairedSessionAuthorized,
  isPairedWorkspaceAuthorized,
  isSamePairedProfile,
  mergePairedStatusRefresh,
  recoverDurableWindowsLogout,
  refreshAfterPairedAuthentication,
  resolvePairedAuthorizationRecheck,
  restorePairedSessionAfterUnpairFailure,
  runPairedIdentityRecovery,
} from "./pairedSessionLifecycle.js";
import { pairedAndroidScope } from './pairedAndroidUpdate.js';
import {
  PAIRED_LOCAL_AUTHORIZATION_SOURCE,
  PAIRED_ONLINE_AUTHORIZATION_SOURCE,
  isPairedLocalAuthorizationSource,
  pairedActorMatchesStatus,
} from "./domain/offlineAuthorization.js";
import {
  PROTOTYPE_AUTH_BOUNDARY,
  buildCustomerBenefitStatement,
  buildPreviousProgramCandidates,
  buildReturnCycleIndexes,
  recommendCareEpisode,
} from "./domain/returnCyclesBenefits.js";
import { MARKET_INSIGHT_AUTH_BOUNDARY } from "./domain/marketInsights.js";
import { buildDeviceSyncSummary } from "./domain/deviceSync.js";
import {
  completeCareRecord as completeStoredCareRecord,
  confirmVoiceSummary as confirmStoredVoiceSummary,
  correctInternalSale as correctStoredInternalSale,
  authenticateStaff as authenticateStoredStaff,
  createStaffMember as createStoredStaffMember,
  createSyntheticSyncCustomer as createStoredSyntheticSyncCustomer,
  deleteProgram as deleteStoredProgram,
  getVoiceBindIntent as getStoredVoiceBindIntent,
  getOne,
  loadChartTrash,
  listPendingVoiceBindIntents as listStoredPendingVoiceBindIntents,
  loadClinicSnapshot,
  markVoiceBindIntentCompleted as markStoredVoiceBindIntentCompleted,
  openClinicDb,
  queueUnpublishedSeedPrograms,
  requestStoragePersistence,
  recordInternalSale as recordStoredInternalSale,
  resetStaffPin as resetStoredStaffPin,
  reverseInternalSale as reverseStoredInternalSale,
  saveIntake as saveStoredIntake,
  saveCustomerBasic as saveStoredCustomerBasic,
  saveCustomerRegions as saveStoredCustomerRegions,
  saveProgram as saveStoredProgram,
  saveSalesProposal as saveStoredSalesProposal,
  saveSettings as saveStoredSettings,
  seedClinicData,
  updateStaffMember as updateStoredStaffMember,
  upsertCareRecord as upsertStoredCareRecord,
  upsertLatestChartSession,
} from "./storage/clinicDb.js";
import {
  commitReturnVisitCycle as commitStoredReturnVisitCycle,
  completeCareEpisode as completeStoredCareEpisode,
  consumeBenefits as consumeStoredBenefits,
  correctBenefitEntry as correctStoredBenefitEntry,
  mutateSharedNote as mutateStoredSharedNote,
  postBenefitAdjustment as postStoredBenefitAdjustment,
  registerBenefitAccount as registerStoredBenefitAccount,
  reverseBenefitEntry as reverseStoredBenefitEntry,
  saveReturnBenefitSettings as saveStoredReturnBenefitSettings,
  upsertReturnCheckIn as upsertStoredReturnCheckIn,
} from "./storage/returnCyclesBenefitsDb.js";
import {
  getMarketInsightAlertHistory as getStoredMarketInsightAlertHistory,
  getMarketInsightCodexReference as getStoredMarketInsightCodexReference,
  getMarketInsightEvidenceLink as getStoredMarketInsightEvidenceLink,
  importMarketInsightPackage as importStoredMarketInsightPackage,
  loadMarketInsightCenter as loadStoredMarketInsightCenter,
  previewMarketInsightImport as previewStoredMarketInsightImport,
  refreshMarketInsightSchedule as refreshStoredMarketInsightSchedule,
  setMarketInsightAlertDecision as setStoredMarketInsightAlertDecision,
  updateMarketInsightReportLink as updateStoredMarketInsightReportLink,
} from "./storage/marketInsightsDb.js";
import {
  configureCloudSyntheticHub as configureStoredCloudSyntheticHub,
  configureSyntheticLocalHub as configureStoredSyntheticLocalHub,
  configurePairedSyntheticHub as configureStoredPairedSyntheticHub,
  loadDeviceOperationsCenter as loadStoredDeviceOperationsCenter,
  retryDeviceSync as retryStoredDeviceSync,
} from "./storage/syntheticSyncClient.js";
import { loadCustomerWorkspaceSyncStatus, reconcilePristineInitialExamples, resolveCustomerWorkspaceConflict as resolveStoredWorkspaceConflict } from "./storage/customerWorkspaceSync.js";
import {
  listCustomerDataRequests as listStoredCustomerDataRequests,
  loadCustomerDataRequestTargets as loadStoredCustomerDataRequestTargets,
  previewCustomerDataRequest as previewStoredCustomerDataRequest,
  submitCustomerDataRequest as submitStoredCustomerDataRequest,
} from "./storage/customerDataRequestDb.js";
import { reviewCustomerDataRequestExecution as reviewStoredCustomerDataRequestExecution, refreshCustomerDataRequestDeviceStatus as refreshStoredCustomerDataRequestDeviceStatus } from "./storage/customerDataRequestExecutionDb.js";
import { runCustomerDataRequestExecutionWorkspace } from "./storage/customerDataRequestExecutionWorkspace.js";
import { createCustomerDataRequestNativeExchange, createCustomerDataRequestCopyCleaner } from "./native/customerDataRequestNativeClient.js";
import { enrolExistingDemoCustomers } from "./storage/demoSyncEnrollment.js";
import { setTestCustomerListArchive as setStoredTestCustomerListArchive } from "./storage/customerListArchiveDb.js";
import { deleteCustomerLocally as deleteStoredCustomerLocally } from './storage/customerDeletionDb.js';
import { deleteCustomerWithPcCopies } from './storage/customerDeletionPcCopies.js';
import { listSyncConflicts } from "./storage/deviceSyncDb.js";
import { resolveProgramSyncConflict as resolveStoredProgramConflict } from "./storage/programSyncResolution.js";
import { getWorkspaceHandoffReadiness, loadLocalEditDraft, saveLocalEditDraft, removeLocalEditDraft } from "./storage/editDrafts.js";

const cloudRuntimeAvailable = cloudDeviceClient.available === true;
const PAIRED_LOGOUT_PENDING_KEY = "bc:paired-hub:logout-pending:v1";
const PAIRED_LOGOUT_REASONS = new Set(["idle_lock", "explicit_logout"]);
const DESKTOP_PAIRED_CLINIC_DB_NAME = "body-conditioner-clinic-demo-paired-desktop-v1";
const recoveryBlocksWork = recovery => recovery?.phase === "trial" || recovery?.restartRequired === true;
const PAIRED_AUTHORITY_RECHECK_CODES = new Set([
  "AUTH_GRANT_EXPIRED",
  "INVALID_AUTH_GRANT",
  "AUTH_REQUIRED",
  "INVALID_OFFLINE_AUTHORIZATION",
  "ROLE_NOT_ALLOWED",
  "DEVICE_REVOKED",
]);

function pairedWorkspaceActorId(status) {
  if (status?.authenticated === true) return status.actorId ?? null;
  if (status?.localAuthenticated === true) return status.localActorId ?? null;
  return null;
}

function assertPairedCentralManagement(status, actor = null) {
  const actorMatches = actor == null || pairedActorMatchesStatus(actor, status);
  if (!isPairedSessionAuthorized(status) || !actorMatches || isPairedLocalAuthorizationSource(actor?.authorizationSource)) {
    throw Object.assign(new Error("직원·역할·PIN 관리는 PC 중앙 로그인에서만 가능합니다."), {
      code: "ONLINE_AUTH_REQUIRED",
    });
  }
}

const CENTRAL_SETTING_KEYS = ["voiceCapture", "returnCycles", "benefits", "salesAnalytics", "security", "care", "consultationQuestions"];

function changesCentralSettings(patch, current) {
  return CENTRAL_SETTING_KEYS.some((key) => Object.prototype.hasOwnProperty.call(patch ?? {}, key)
    && JSON.stringify(patch[key] ?? null) !== JSON.stringify(current?.[key] ?? defaultSettings[key] ?? null));
}

export function canPublishWindowsSeedCatalog({ paired, actor, syncResult } = {}) {
  return paired?.nativeAvailable === true
    && paired.platform === "windows"
    && ["director", "hq"].includes(actor?.role)
    && syncResult?.configured === true
    && syncResult?.hubReachable === true
    && Number.isSafeInteger(syncResult?.lastPulledServerSeq)
    && !syncResult?.errorCode;
}

function readPairedLogoutPending() {
  try {
    const stored = window.localStorage.getItem(PAIRED_LOGOUT_PENDING_KEY);
    if (!stored) return null;
    if (stored === "1") return "explicit_logout";
    try {
      const parsed = JSON.parse(stored);
      return PAIRED_LOGOUT_REASONS.has(parsed?.reason) ? parsed.reason : "explicit_logout";
    } catch {
      return "explicit_logout";
    }
  } catch {
    return null;
  }
}

function writePairedLogoutPending(pending, reason = "explicit_logout") {
  try {
    if (pending) window.localStorage.setItem(PAIRED_LOGOUT_PENDING_KEY, JSON.stringify({ version: 1, reason }));
    else window.localStorage.removeItem(PAIRED_LOGOUT_PENDING_KEY);
  } catch {
    // Native logoutPending remains the durable authority when WebView storage is unavailable.
  }
}

const initialSnapshot = {
  ready: false,
  hasLoadedSnapshot: false,
  error: null,
  persistence: { supported: false, persisted: false },
  deviceId: null,
  customers: [],
  archivedCustomers: [],
  visits: [],
  intakes: [],
  chartSessions: [],
  careRecords: [],
  careEpisodes: [],
  careEpisodeEvents: [],
  returnCheckIns: [],
  benefitAccounts: [],
  benefitLedgerEntries: [],
  sharedNotes: [],
  sharedNoteEvents: [],
  salesProposals: [],
  salesLedgerEntries: [],
  staffMembers: [],
  supportingAuthors: [],
  staffDirectoryError: null,
  staffDirectoryStatus: "idle",
  staffDirectoryProvenance: { cached: true, lastHubVerifiedAt: null },
  staffDirectoryCacheWarning: false,
  customerWorkspaceSync: { pendingCount: 0, stagedCount: 0, syncedCount: 0, conflictCount: 0, conflicts: [] },
  programs: [],
  programSyncConflicts: [],
  settings: defaultSettings,
  pendingSync: 0,
  syncActivity: { running: false, result: null, errorCode: null, checkedAt: null },
  pairedHub: {
    nativeAvailable: false,
    profile: "legacy_localhost",
    paired: false,
    authenticated: false,
    statusError: null,
  },
  cloudConnection: {
    available: cloudRuntimeAvailable,
    registered: false,
    profile: cloudRuntimeAvailable ? "cloud_synthetic" : "disabled",
    initializing: cloudRuntimeAvailable,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  },
  deviceSyncSummary: buildDeviceSyncSummary({
    localStorageState: "preparing",
    hubConfigured: false,
    capturedAt: null,
  }),
};

export function useClinicStore() {
  const workWindow = getWorkWindowContext();
  const desktopRecoveryRef = useRef(null);
  const dbRef = useRef(null);
  const deviceIdRef = useRef(null);
  const pairedHubRef = useRef(initialSnapshot.pairedHub);
  const cloudConnectionRef = useRef(initialSnapshot.cloudConnection);
  const programSyncInFlightRef = useRef(false);
  const syncActivityIdRef = useRef(0);
  const activeDeviceSyncCountRef = useRef(0);
  const programSyncQueueRef = useRef(createCustomerSaveSyncQueue());
  const latestProgramSyncActorRef = useRef(null);
  const pairedReconnectInFlightRef = useRef(null);
  const pairedIdentityRecoveryRef = useRef(null);
  const staffDirectoryRef = useRef([]);
  const staffDirectoryScopeRef = useRef(null);
  const staffDirectoryInFlightRef = useRef(null);
  const staffDirectoryRequestIdRef = useRef(0);
  const staffDirectoryAppliedRequestIdRef = useRef(0);
  const refreshGenerationRef = useRef(0);
  const pairedSessionCoordinatorRef = useRef(null);
  if (!pairedSessionCoordinatorRef.current) {
    pairedSessionCoordinatorRef.current = createPairedSessionCoordinator();
  }
  const scheduleProgramSyncRef = useRef(null);
  const benefitWorkspaceRef = useRef(null);
  const benefitWorkspaceFactoryRef = useRef(null);
  const storageEditsRef = useRef(null);
  const scheduleBenefitSyncRef = useRef(null);
  const scheduleAppointmentSyncRef = useRef(null);
  const appointmentExchangeRef = useRef({ running: false, status: "local", code: null });
  const [benefitViews, setBenefitViews] = useState({});
  const [state, setState] = useState(initialSnapshot);
  const snapshotRef = useRef(state); snapshotRef.current = state;
  const observeClinicDatabaseVersion = useCallback(() => {
    if (!snapshotRef.current.ready) return null;
    return observeOpenedClinicDatabaseVersion(dbRef.current);
  }, []);
  const androidUpdateReadContext = useCallback(() => {
    const db = dbRef.current, generation = pairedSessionCoordinatorRef.current.currentGeneration();
    const databaseVersion = db?.version, databaseName = db?.name;
    const identityKeys = ['id', 'storeId', 'role', 'authGrantId'];
    const identity = identityKeys.map(key => latestProgramSyncActorRef.current?.[key]);
    return {
      getClinicDatabase: () => snapshotRef.current.ready ? dbRef.current : null,
      assertCurrent: () => {
        if (!snapshotRef.current.ready || db !== dbRef.current || !pairedSessionCoordinatorRef.current.isCurrent(generation)
          || observeOpenedClinicDatabaseVersion(db) !== databaseVersion || db?.name !== databaseName
          || identity.some((value, index) => value !== latestProgramSyncActorRef.current?.[identityKeys[index]])) {
          throw Object.assign(new Error('ANDROID_RUNTIME_CONTEXT_CHANGED'), { code: 'ANDROID_RUNTIME_CONTEXT_CHANGED' });
        }
      },
    };
  }, []);
  const readAndroidUpdateRuntime = useCallback(async () => {
    const context = androidUpdateReadContext();
    const { readAndroidUpdateRuntime: read } = await import('./native/androidUpdateRuntime.js');
    return read(context);
  }, [androidUpdateReadContext]);
  const readAndroidUpdateContext = useCallback(async () => {
    const context = androidUpdateReadContext();
    const { readAndroidUpdateContext: read } = await import('./native/androidUpdateRuntime.js');
    return { ...await read(context), assertCurrent: context.assertCurrent };
  }, [androidUpdateReadContext]);
  const observeAndroidTrialInstallation = useCallback(async () => {
    const context = androidUpdateReadContext();
    const [{ readAndroidUpdateContext: read }, { mobileInstallerClient }] = await Promise.all([
      import('./native/androidUpdateRuntime.js'), import('./native/mobileInstallerClient.js'),
    ]);
    const { observation, databaseObservation } = await read(context);
    const result = await mobileInstallerClient.observeSelectedUpdateResult(observation, databaseObservation);
    context.assertCurrent();
    return result;
  }, [androidUpdateReadContext]);
  const [storageEditStatus, setStorageEditStatus] = useState(null);
  if (!storageEditsRef.current) storageEditsRef.current = createStorageEditQueue({
    getDb: () => dbRef.current,
    getContext: expected => {
      const actor = expected ?? latestProgramSyncActorRef.current, db = dbRef.current;
      const generation = pairedSessionCoordinatorRef.current.currentGeneration();
      const value = { actor, windowId: workWindow.label, realmId: pairedHubRef.current.nativeAvailable ? pairedHubRef.current.realmId : null,
        requireBusinessWorkEntitlement: APP_EDITION === "store" && pairedHubRef.current.nativeAvailable,
        assertCurrent: () => {
          if (db !== dbRef.current || !pairedSessionCoordinatorRef.current.isCurrent(generation)
            || actor?.id !== latestProgramSyncActorRef.current?.id || actor?.storeId !== latestProgramSyncActorRef.current?.storeId
            || actor?.role !== latestProgramSyncActorRef.current?.role || actor?.authGrantId !== latestProgramSyncActorRef.current?.authGrantId) {
            throw Object.assign(new Error('현재 직원과 저장 위치를 다시 확인해주세요.'), { code: 'STORAGE_EDIT_AUTH_REQUIRED' });
          }
          assertLocalCanonicalWriteActor(actor);
        },
        prepareBenefitWrite: customerId => benefitWorkspaceFactoryRef.current?.()?.prepareWrite(customerId),
        readSelfIntakeSource: id => createCustomerSignatureClient({getStatus:()=>pairedHubRef.current}).readIntake(id),
      };
      value.prepareBusinessWorkEntitlement = async (edit, { forceRefresh = false } = {}) => {
        if (!isBusinessVerificationWrite(edit.kind) && !await shouldStageBusinessWorkEntitlement(db, edit, value)) return null;
        try {
          const authorization = await attachBusinessWorkEntitlement(value, { preferCurrentProof: !forceRefresh });
          return authorization.businessWorkEntitlementLocalOperation === true
            ? { businessWorkEntitlementLocalOperation: true }
            : authorization.businessWorkEntitlementProof ?? null;
        } catch (error) { if (businessWorkOptionalCodes.has(error?.code)) return null; throw error; }
      };
      return value;
    },
    apply: applyStorageEdit,
    lock: (kind, work) => withDesktopWorkspaceLock(dbRef.current?.name, kind, work),
    onStatus: setStorageEditStatus,
  });
  const updateDesktopRecovery = useCallback(value => {
    desktopRecoveryRef.current = value;
    if (recoveryBlocksWork(value)) latestProgramSyncActorRef.current = null;
    setState(current => ({ ...current, desktopRecovery: value }));
  }, []);

  const refresh = useCallback(async () => {
    const db = dbRef.current;
    if (!db) return null;
    const generation = ++refreshGenerationRef.current;
    const [snapshot, customerWorkspaceSync, syncConflicts] = await Promise.all([
      loadClinicSnapshot(db),
      loadCustomerWorkspaceSyncStatus(db),
      listSyncConflicts(db),
    ]);
    if (db !== dbRef.current || generation !== refreshGenerationRef.current) return null;
    setState((current) => ({
      ...current,
      ...snapshot,
      ready: true,
      hasLoadedSnapshot: true,
      error: null,
      deviceId: deviceIdRef.current,
      pairedHub: pairedHubRef.current,
      cloudConnection: cloudConnectionRef.current,
      staffMembers: pairedHubRef.current?.nativeAvailable ? staffDirectoryRef.current : snapshot.staffMembers,
      customerWorkspaceSync,
      programSyncConflicts: syncConflicts.filter((conflict) => conflict.storeName === "programs"),
    }));
    return snapshot;
  }, []);

  const bindStaffDirectoryProfile = useCallback((paired) => {
    const previous = staffDirectoryScopeRef.current;
    if (previous?.realmId === paired.realmId && previous?.deviceId === paired.deviceId
      && previous?.authorityInstanceId === paired.authorityInstanceId) return;
    staffDirectoryScopeRef.current = { realmId: paired.realmId, deviceId: paired.deviceId, authorityInstanceId: paired.authorityInstanceId };
    staffDirectoryRef.current = [];
    setState((current) => ({ ...current, staffMembers: [], staffDirectoryError: null,
      staffDirectoryStatus: "idle", staffDirectoryCacheWarning: false,
      staffDirectoryProvenance: { cached: true, lastHubVerifiedAt: null } }));
  }, []);

  const reconcilePairedAuthorization = useCallback(async ({
    generation = pairedSessionCoordinatorRef.current.currentGeneration(),
    expectedProfile = pairedHubRef.current,
    hardFailure = false,
  } = {}) => {
    const coordinator = pairedSessionCoordinatorRef.current;
    if (!coordinator.isCurrent(generation)
      || !isSamePairedProfile(expectedProfile, pairedHubRef.current)) return pairedHubRef.current;

    const resolved = await resolvePairedAuthorizationRecheck({
      current: pairedHubRef.current,
      expectedProfile,
      activeActor: latestProgramSyncActorRef.current,
      hardFailure,
      getStatus: () => pairedHubClient.getStatus(),
      actorMatchesStatus: pairedActorMatchesStatus,
    });
    if (!coordinator.isCurrent(generation)
      || !isSamePairedProfile(expectedProfile, pairedHubRef.current)) return pairedHubRef.current;

    if (!resolved.trustedProfile && !hardFailure) {
      // A directory refresh is advisory. Ordinary hub unreachability must not
      // revoke an already verified, indefinitely usable local credential.
      return pairedHubRef.current;
    }
    const next = resolved.status;
    if (resolved.actorInvalidated) {
      latestProgramSyncActorRef.current = null;
      programSyncQueueRef.current.clear();
    }
    pairedHubRef.current = next;
    setState((snapshot) => ({ ...snapshot, pairedHub: next }));
    return next;
  }, []);

  const refreshStaffDirectory = useCallback(async ({ source = "local", throwOnError = false } = {}) => {
    const paired = pairedHubRef.current;
    const db = dbRef.current;
    const generation = pairedSessionCoordinatorRef.current.currentGeneration();
    bindStaffDirectoryProfile(paired);
    if (!canReadPairedStaffDirectory(paired) || !db) return [];
    const directorySource = paired.platform === "android" && source !== "hub" ? "local" : "hub";
    const previous = staffDirectoryInFlightRef.current;
    if (previous?.db === db && previous.realmId === paired.realmId && previous.deviceId === paired.deviceId
      && previous.generation === generation && previous.source === directorySource
      && previous.throwOnError === throwOnError) return previous.promise;
    const request = { db, realmId: paired.realmId, deviceId: paired.deviceId, generation,
      requestId: ++staffDirectoryRequestIdRef.current,
      profile: paired, source: directorySource, throwOnError };
    const isRequestCurrent = () => dbRef.current === db
      && pairedSessionCoordinatorRef.current.isCurrent(request.generation)
      && pairedHubRef.current.realmId === request.realmId
      && pairedHubRef.current.deviceId === request.deviceId
      && isSamePairedProfile(request.profile, pairedHubRef.current);
    const isCurrent = () => isRequestCurrent() && canReadPairedStaffDirectory(pairedHubRef.current);
    setState((current) => ({ ...current, staffDirectoryStatus: "loading" }));
    request.promise = (async () => {
      try {
        const directory = await (directorySource === "local"
          ? pairedHubClient.localStaffDirectory()
          : pairedHubClient.staffDirectory());
        if (!isCurrent() || request.requestId < staffDirectoryAppliedRequestIdRef.current) return [];
        if (directory.realmId !== request.realmId || (directory.deviceId && directory.deviceId !== request.deviceId)
          || (directorySource === "local" && directory.storeId !== pairedHubRef.current.storeId)) {
          throw Object.assign(new Error("직원 명단의 PC가 일치하지 않습니다."), { code: "REALM_MISMATCH" });
        }
        await reconcilePairedAuthorization({
          generation: request.generation,
          expectedProfile: request.profile,
        });
        if (!isCurrent()) return [];
        if (request.requestId < staffDirectoryAppliedRequestIdRef.current) return staffDirectoryRef.current;
        staffDirectoryAppliedRequestIdRef.current = request.requestId;
        // A cache write failure must not hide a successfully fetched login roster.
        let cacheWarning = false;
        try { await saveCachedStaffDirectory(db, { ...directory, deviceId: request.deviceId }); } catch { cacheWarning = true; }
        if (!isCurrent() || request.requestId < staffDirectoryAppliedRequestIdRef.current) return [];
        staffDirectoryRef.current = directory.staffMembers;
        setState((current) => ({ ...current, staffMembers: directory.staffMembers,
          supportingAuthors: directory.supportingAuthors ?? [],
          staffDirectoryError: null, staffDirectoryStatus: "ready", staffDirectoryCacheWarning: cacheWarning,
          staffDirectoryProvenance: staffDirectoryProvenance(directory) }));
        return staffDirectoryRef.current;
      } catch (error) {
        const errorCode = String(error?.code ?? "").toUpperCase();
        if (PAIRED_AUTHORITY_RECHECK_CODES.has(errorCode)) {
          await reconcilePairedAuthorization({
            generation: request.generation,
            expectedProfile: request.profile,
            hardFailure: isHardPairedAuthorizationFailure(errorCode),
          });
        }
        if (!isRequestCurrent() || request.requestId < staffDirectoryAppliedRequestIdRef.current) return [];
        setState((current) => ({ ...current, staffDirectoryError: error, staffDirectoryStatus: "error" }));
        if (throwOnError) throw error;
        return staffDirectoryRef.current;
      } finally {
        if (staffDirectoryInFlightRef.current === request) staffDirectoryInFlightRef.current = null;
      }
    })();
    staffDirectoryInFlightRef.current = request;
    return request.promise;
  }, [bindStaffDirectoryProfile, reconcilePairedAuthorization]);

  const recoverPairedHubConnection = useCallback(async ({
    reason = "automatic_reconnect",
    allowStoreNetworkSwitch = false,
  } = {}) => {
    let current = pairedHubRef.current;
    if (!dbRef.current) return current;
    if (pairedIdentityRecoveryRef.current || current.identityRecoveryInProgress) return current;
    if (cloudConnectionRef.current?.available || current?.nativeAvailable !== true || (current?.paired !== true && current.platform !== "windows")) {
      return current;
    }
    let localLogoutReason = readPairedLogoutPending();
    if (current.logoutPending === true || localLogoutReason) {
      if (current.platform !== "windows" || current.unpairConfirmationPending || current.networkCleanupPending) return current;
      const coordinator = pairedSessionCoordinatorRef.current;
      const activeLogout = coordinator.currentLogout();
      if (activeLogout) {
        if (activeLogout === pairedReconnectInFlightRef.current) return activeLogout;
        await coordinator.waitForLogout();
        current = pairedHubRef.current;
        localLogoutReason = readPairedLogoutPending();
        if (cloudConnectionRef.current?.available || current?.nativeAvailable !== true
          || (current?.paired !== true && current.platform !== "windows")) return current;
        if (current.platform !== "windows" || current.unpairConfirmationPending || current.networkCleanupPending) return current;
      }
      if (current.logoutPending !== true && !localLogoutReason) {
        if (current.profileState === "paired_connected" && current.networkConnected === true && !current.connectionError) {
          await refreshStaffDirectory({ source: "hub", throwOnError: true });
        }
        return pairedHubRef.current;
      }
      if (pairedReconnectInFlightRef.current) return pairedReconnectInFlightRef.current;
      const generation = coordinator.begin();
      const recoveryReason = localLogoutReason ?? "explicit_logout";
      const recovery = recoverDurableWindowsLogout({
        current,
        reason: recoveryReason,
        logout: (input) => pairedHubClient.logout(input),
        getStatus: () => pairedHubClient.getStatus(),
        isCurrent: () => coordinator.isCurrent(generation),
        commitStatus: async (status) => {
          if (!coordinator.isCurrent(generation)) return;
          latestProgramSyncActorRef.current = null;
          programSyncQueueRef.current.clear();
          pairedHubRef.current = status;
          if (status.deviceId) deviceIdRef.current = status.deviceId;
          setState((snapshot) => ({ ...snapshot, pairedHub: status }));
        },
        clearLocalPending: async (confirmedReason) => {
          if (readPairedLogoutPending() === confirmedReason) writePairedLogoutPending(false);
        },
        refreshStaffDirectory: () => refreshStaffDirectory({ source: "hub", throwOnError: true }),
      }).then(async ({ status }) => {
        if (!coordinator.isCurrent(generation)) return pairedHubRef.current;
        if (status.paired && dbRef.current && status.realmId && status.deviceId) {
          await configureStoredPairedSyntheticHub(dbRef.current, {
            realmId: status.realmId,
            deviceId: status.deviceId,
            authorityInstanceId: status.authorityInstanceId, recoveryRegistrationId: status.recoveryRegistrationId,
            hubState: "offline",
          });
          await refresh();
        }
        return pairedHubRef.current;
      });
      const tracked = coordinator.trackLogout(recovery, { reason: recoveryReason });
      pairedReconnectInFlightRef.current = tracked;
      void tracked.finally(() => {
        if (pairedReconnectInFlightRef.current === tracked) pairedReconnectInFlightRef.current = null;
      }).catch(() => {
        // The caller observes the original recovery rejection.
      });
      return tracked;
    }
    if (current.authorityStoragePending === true && dbRef.current) {
      // Native registration has already succeeded. Retry only the atomic local
      // archive; do not ask for another QR or require a network to finish it.
      const coordinator = pairedSessionCoordinatorRef.current;
      const generation = coordinator.currentGeneration();
      const operation = (async () => {
        await configureStoredPairedSyntheticHub(dbRef.current, {
          realmId: current.realmId, deviceId: current.deviceId,
          authorityInstanceId: current.authorityInstanceId, recoveryRegistrationId: current.recoveryRegistrationId,
          hubState: current.networkConnected ? "online" : "offline",
        });
        if (!coordinator.isCurrent(generation) || !isSamePairedProfile(current, pairedHubRef.current)) return pairedHubRef.current;
        const next = { ...pairedHubRef.current, authorityStoragePending: false, recoveryError: null };
        pairedHubRef.current = next;
        setState((snapshot) => ({ ...snapshot, pairedHub: next }));
        await refresh();
        await refreshStaffDirectory({ source: "local" });
        if (shouldRefreshConnectedStaffDirectory(next)) void refreshStaffDirectory({ source: "hub" }).catch(() => {});
        return next;
      })();
      pairedIdentityRecoveryRef.current = operation;
      try { return await operation; }
      finally { if (pairedIdentityRecoveryRef.current === operation) pairedIdentityRecoveryRef.current = null; }
    }
    if (current.profileState === "paired_connected" && current.networkConnected === true && !current.connectionError) {
      // A saved connection is not proof that the outbox drained before Android
      // paused the WebView. Resume saved work immediately, even when the cached
      // network state is healthy; a slow roster request must not delay it.
      if (isPairedSyncRequestAuthorized(current) && latestProgramSyncActorRef.current?.id) {
        scheduleProgramSyncRef.current?.(latestProgramSyncActorRef.current);
      }
      if (shouldRefreshConnectedStaffDirectory(current)) {
        if (current.platform === "windows") {
          // The PC's service check includes its authoritative staff roster. A
          // cached transport success must not hide a directory failure. Android
          // still resumes local work and queued sync without waiting for it.
          await refreshStaffDirectory({ source: "hub", throwOnError: true });
        } else {
          void refreshStaffDirectory({ source: "hub" }).catch(() => {});
        }
      }
      return pairedHubRef.current;
    }
    if (pairedReconnectInFlightRef.current) return pairedReconnectInFlightRef.current;
    const coordinator = pairedSessionCoordinatorRef.current;
    const generation = coordinator.currentGeneration();

    const operation = pairedHubClient.reconnect({ allowStoreNetworkSwitch })
      .then(async (recovered) => {
        if (!coordinator.isCurrent(generation)) return pairedHubRef.current;
        const next = {
          ...current,
          ...recovered,
          paired: recovered.paired !== false,
          connectionError: null,
          statusError: null,
          lastReconnectReason: reason,
          ...(current.unpairConfirmationPending ? { restoreStaffSession: true } : {}),
        };
        pairedHubRef.current = next;
        if (shouldRefreshConnectedStaffDirectory(next)) void refreshStaffDirectory({ source: "hub" }).catch(() => {});
        if (!coordinator.isCurrent(generation)) return pairedHubRef.current;
        if (next.deviceId) deviceIdRef.current = next.deviceId;
        if (next.paired && dbRef.current && next.realmId && next.deviceId) {
          await configureStoredPairedSyntheticHub(dbRef.current, {
            realmId: next.realmId,
            deviceId: next.deviceId,
            authorityInstanceId: next.authorityInstanceId, recoveryRegistrationId: next.recoveryRegistrationId,
            hubState: next.authenticated ? "online" : "offline",
          });
          await refresh();
        } else {
          setState((snapshot) => ({ ...snapshot, pairedHub: next }));
        }
        if (coordinator.isCurrent(generation) && isPairedSyncRequestAuthorized(pairedHubRef.current) && latestProgramSyncActorRef.current?.id) {
          scheduleProgramSyncRef.current?.(latestProgramSyncActorRef.current);
        }
        return next;
      })
      .catch((error) => {
        if (!coordinator.isCurrent(generation)) return pairedHubRef.current;
        const confirmationPending = error?.code === "UNPAIR_CONFIRMATION_PENDING"
          || current.unpairConfirmationPending === true;
        const policyState = error?.code === "WIFI_DISABLED" ? "wifi_disabled"
          : error?.code === "INTERNET_PRESERVATION_REQUIRED" ? "awaiting_network"
          : current.connectionPolicyState;
        const disconnected = {
          ...current,
          paired: true,
          profileState: confirmationPending ? "unpair_confirmation_pending" : "paired_disconnected",
          connectionState: "disconnected",
          networkConnected: false,
          connectionPolicyState: policyState,
          unpairConfirmationPending: confirmationPending,
          connectionError: error,
          lastReconnectReason: reason,
        };
        pairedHubRef.current = disconnected;
        setState((snapshot) => ({ ...snapshot, pairedHub: disconnected }));
        throw error;
      })
      .finally(() => {
        pairedReconnectInFlightRef.current = null;
      });
    pairedReconnectInFlightRef.current = operation;
    return operation;
  }, [refresh, refreshStaffDirectory]);

  const performDeviceSync = useCallback((input, actor) => withDesktopWorkspaceLock(dbRef.current?.name, 'records', async () => {
    if (!dbRef.current) throw snapshotRef.current.error ?? Object.assign(new Error("기록 저장소 준비가 끝난 뒤 다시 진행해주세요."), { code: "STORAGE_NOT_READY" });
    if (recoveryBlocksWork(desktopRecoveryRef.current)) throw new Error("복구 확인을 완료한 뒤 프로그램을 다시 시작해주세요.");
    if (APP_EDITION === "headquarters") throw Object.assign(new Error("고객 원본은 매장판에서만 주고받습니다."), { code: "EDITION_ACTION_UNAVAILABLE" });
    const generation = pairedSessionCoordinatorRef.current.currentGeneration();
    const paired = pairedHubRef.current;
    if (paired.nativeAvailable && (!isPairedSyncRequestAuthorized(paired)
      || paired.logoutPending || !pairedActorMatchesStatus(actor, paired))) {
      // A cached connection failure is not an authentication failure. Native
      // verifies the current path/grant before transmission and retains the queue.
      const code = "SYNC_SESSION_REQUIRED";
      setState((current) => ({ ...current, syncActivity: { running: false, result: null, stage: "authorization", errorCode: code, checkedAt: new Date().toISOString() } }));
      throw Object.assign(new Error("기기 기록을 보관하며 전송 상태 확인이 필요합니다."), { code });
    }
    const activityId = ++syncActivityIdRef.current;
    activeDeviceSyncCountRef.current += 1;
    setState((current) => ({ ...current, syncActivity: { ...current.syncActivity, running: true, customerId: input.customerId ?? null, reason: input.reason, stage: "transport", startedAt: new Date().toISOString() } }));
    try {
      const cloud = cloudConnectionRef.current;
      const transport = cloud?.available && cloud?.registered ? cloudDeviceClient.createTransport()
        : paired.nativeAvailable ? pairedHubClient.createTransport({
          durableQueue: paired.platform === "android",
          allowStoreNetworkSwitch: input.allowStoreNetworkSwitch === true,
        }) : null;
      const result = await retryStoredDeviceSync(dbRef.current, {
        ...input,
        pairedNetworkConnected: paired.nativeAvailable ? paired.networkConnected === true : undefined,
      }, { actor, deviceId: deviceIdRef.current, transport, assertCurrentSession: () => {
        if (!pairedSessionCoordinatorRef.current.isCurrent(generation)
          || (paired.nativeAvailable && (!isSamePairedProfile(paired, pairedHubRef.current)
            || !isPairedSyncRequestAuthorized(pairedHubRef.current)
            || !pairedActorMatchesStatus(actor, pairedHubRef.current)))) {
          throw Object.assign(new Error("직원 세션이 변경되어 전송을 보류했습니다."), { code: "AUTH_SUPERSEDED" });
        }
      } });
      const resultCode = String(result?.errorCode ?? "").toUpperCase();
      if (paired.nativeAvailable && (PAIRED_AUTHORITY_RECHECK_CODES.has(resultCode) || result?.hubReachable === true)) {
        await reconcilePairedAuthorization({
          generation,
          expectedProfile: paired,
          hardFailure: isHardPairedAuthorizationFailure(resultCode),
        });
      }
      if (pairedSessionCoordinatorRef.current.isCurrent(generation)) {
        if (paired.nativeAvailable) {
          const authExpired = ["AUTH_GRANT_EXPIRED", "INVALID_AUTH_GRANT", "DEVICE_REVOKED", "AUTH_REQUIRED"].includes(result?.errorCode);
          // A queue/read failure is not proof that the PC is offline. Preserve
          // the last observed state unless this cycle actually tested transport.
          const reachable = typeof result?.hubReachable === "boolean" ? result.hubReachable
            : result?.durableReplica !== true && !result?.errorCode && result?.configured === true ? true : null;
          pairedHubRef.current = { ...pairedHubRef.current,
            ...(reachable === null ? {} : {
              connectionError: !reachable && result?.errorCode ? { code: result.errorCode } : null,
              networkConnected: reachable,
              connectionState: reachable ? "connected" : "disconnected",
              profileState: reachable ? "paired_connected" : "paired_disconnected",
            }),
            ...(authExpired ? { authenticated: false, reauthRequired: true } : {}),
          };
        }
        const pcRequestScope = paired.platform === 'android' && result?.pcSyncRequestId
          && isSamePairedProfile(paired, pairedHubRef.current) && pairedActorMatchesStatus(actor, pairedHubRef.current)
          ? pairedAndroidScope(pairedHubRef.current) : null;
        if (syncActivityIdRef.current === activityId) setState((current) => ({ ...current, syncActivity: { running: false, customerId: input.customerId ?? null, reason: input.reason, result, pcRequestScope, stage: result?.errorStage ?? "result",
          errorCode: result?.errorCode ?? null, checkedAt: new Date().toISOString() } }));
      }
      await refresh();
      return result;
    } catch (error) {
      const errorCode = String(error?.code ?? "").toUpperCase();
      if (paired.nativeAvailable && PAIRED_AUTHORITY_RECHECK_CODES.has(errorCode)) {
        await reconcilePairedAuthorization({
          generation,
          expectedProfile: paired,
          hardFailure: isHardPairedAuthorizationFailure(errorCode),
        });
      }
      if (pairedSessionCoordinatorRef.current.isCurrent(generation)) {
        if (syncActivityIdRef.current === activityId) setState((current) => ({ ...current, syncActivity: { running: false, customerId: input.customerId ?? null, reason: input.reason, result: null, stage: error?.stage ?? "transport",
          errorCode: error?.code ?? "SYNC_FAILED", checkedAt: new Date().toISOString() } }));
      }
      throw error;
    } finally {
      activeDeviceSyncCountRef.current -= 1;
      if (syncActivityIdRef.current === activityId) {
        setState((current) => ({ ...current, syncActivity: { ...current.syncActivity, running: false } }));
      }
    }
  }), [reconcilePairedAuthorization, refresh]);

  const scheduleProgramSync = useCallback((actor = null, { customerId = null } = {}) => {
    if (recoveryBlocksWork(desktopRecoveryRef.current)) return;
    if (APP_EDITION === "headquarters") return;
    if (!dbRef.current || !actor?.id) return;
    if (workWindow.secondary) { latestProgramSyncActorRef.current = actor; publishWorkspaceChange('sync', dbRef.current.name); return; }
    const cloudConnection = cloudConnectionRef.current;
    const cloudRegistered = cloudConnection?.available === true && cloudConnection?.registered === true;
    const pairedHub = pairedHubRef.current;
    const nativePaired = pairedHub?.nativeAvailable === true;
    const authorized = cloudRegistered
      ? actor.authorizationSource === "cloud-device-pin"
      : nativePaired
      ? isPairedSyncRequestAuthorized(pairedHub) && pairedActorMatchesStatus(actor, pairedHub)
        && (pairedHub.networkConnected === true
          || getLocalCanonicalAvailability(pairedHub, { deviceId: deviceIdRef.current }).available)
      : actor.authorizationSource === "prototype-pin";
    if (!authorized) return;

    latestProgramSyncActorRef.current = actor;
    programSyncQueueRef.current.request(customerId);
    if (programSyncInFlightRef.current) return;

    programSyncInFlightRef.current = true;
    setTimeout(async () => {
      try {
        do {
          const request = programSyncQueueRef.current.take();
          if (!request) break;
          const db = dbRef.current;
          const syncActor = latestProgramSyncActorRef.current;
          if (!db || !syncActor) break;
          const currentCloudConnection = cloudConnectionRef.current;
          const currentPairedHub = pairedHubRef.current;
          const cloudAuthorized = currentCloudConnection?.available === true
            && currentCloudConnection?.registered === true
            && syncActor.authorizationSource === "cloud-device-pin";
          const pairedAuthorized = currentPairedHub?.nativeAvailable === true
            && isPairedSyncRequestAuthorized(currentPairedHub)
            && pairedActorMatchesStatus(syncActor, currentPairedHub)
            && (currentPairedHub.networkConnected === true
              || getLocalCanonicalAvailability(currentPairedHub, { deviceId: deviceIdRef.current }).available);
          const prototypeAuthorized = currentCloudConnection?.available !== true
            && currentPairedHub?.nativeAvailable !== true
            && syncActor.authorizationSource === "prototype-pin";
          if (!cloudAuthorized && !pairedAuthorized && !prototypeAuthorized) break;
          const syncGeneration = pairedSessionCoordinatorRef.current.currentGeneration();
          const syncProfile = currentPairedHub;
          const syncResult = await performDeviceSync(request, syncActor);
          scheduleBenefitSyncRef.current?.(request.customerId ?? null);
          scheduleAppointmentSyncRef.current?.();
          const assertCurrentPublicationSession = () => {
            const current = pairedHubRef.current;
            if (!pairedSessionCoordinatorRef.current.isCurrent(syncGeneration)
              || latestProgramSyncActorRef.current?.id !== syncActor.id
              || latestProgramSyncActorRef.current?.authGrantId !== syncActor.authGrantId
              || !isSamePairedProfile(syncProfile, current)
              || !isPairedSyncRequestAuthorized(current)
              || !pairedActorMatchesStatus(syncActor, current)) {
              throw Object.assign(new Error("직원 세션이 변경되어 기본 프로그램 발행을 중단했습니다."), {
                code: "AUTH_SUPERSEDED",
              });
            }
          };
          if (request.scope === "current_device" && canPublishWindowsSeedCatalog({ paired: currentPairedHub, actor: syncActor, syncResult })) {
            assertCurrentPublicationSession();
            const publication = await queueUnpublishedSeedPrograms(db, {
              actor: syncActor,
              deviceId: deviceIdRef.current,
              assertCurrentSession: assertCurrentPublicationSession,
            });
            if (publication.queuedPrograms.length > 0) {
              await refresh();
              programSyncQueueRef.current.request();
            }
          }
        } while (programSyncQueueRef.current.hasPending());
      } catch (error) {
        console.warn("Background sync deferred; local records remain queued.", error?.code ?? "SYNC_FAILED");
      } finally {
        programSyncInFlightRef.current = false;
        if (programSyncQueueRef.current.hasPending()) {
          const syncActor = latestProgramSyncActorRef.current;
          scheduleProgramSync(syncActor);
        }
      }
    }, 0);
  }, [performDeviceSync, refresh]);
  scheduleProgramSyncRef.current = scheduleProgramSync;

  const requestCustomerSync = useCallback((customerId, actor) => {
    if (customerId) scheduleProgramSync(actor, { customerId });
  }, [scheduleProgramSync]);

  useEffect(() => {
    if (workWindow.secondary) return;
    const liveCommit = () => {
      const paired = pairedHubRef.current;
      if (paired.nativeAvailable && paired.networkConnected === true && isPairedSyncRequestAuthorized(paired)) {
        scheduleProgramSync(latestProgramSyncActorRef.current);
      }
    };
    window.addEventListener('bc-chart-live-committed', liveCommit);
    const retryQueuedPrograms = () => {
      const actor = latestProgramSyncActorRef.current;
      const cloud = cloudConnectionRef.current;
      const paired = pairedHubRef.current;
      const canRetry = cloud?.available === true
        ? cloud.registered === true
        : paired?.nativeAvailable === true && paired.networkConnected === true
          && isPairedSyncRequestAuthorized(paired);
      if (actor?.id && canRetry) {
        scheduleProgramSync(actor);
      }
    };
    const interval = window.setInterval(retryQueuedPrograms, 60_000);
    window.addEventListener("online", retryQueuedPrograms);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("online", retryQueuedPrograms);
      window.removeEventListener('bc-chart-live-committed', liveCommit);
    };
  }, [scheduleProgramSync]);

  useEffect(() => {
    if (workWindow.secondary) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      const paired = pairedHubRef.current;
      if (paired.nativeAvailable && paired.networkConnected === true && isPairedSyncRequestAuthorized(paired)) {
        scheduleProgramSync(latestProgramSyncActorRef.current);
      }
    }, 5_000);
    return () => window.clearInterval(id);
  }, [scheduleProgramSync]);

  useEffect(() => {
    let cancelled = false;
    let connection = null;
    let invalidated = false;
    const onInvalidated = (error, db) => {
      if (cancelled || dbRef.current !== db) return;
      invalidated = true;
      dbRef.current = null;
      refreshGenerationRef.current += 1;
      pairedSessionCoordinatorRef.current.begin();
      staffDirectoryInFlightRef.current = null;
      programSyncQueueRef.current.clear();
      syncActivityIdRef.current += 1;
      // Keep original drafts, credentials, profile and queued records intact.
      snapshotRef.current = { ...snapshotRef.current, ready: false, error };
      setState(current => ({ ...current, ready: false, error,
        staffDirectoryStatus: "error", staffDirectoryError: error,
        syncActivity: { ...current.syncActivity, running: false, stage: "storage", errorCode: error.code } }));
    };
    const isCurrent = () => !cancelled && !invalidated && dbRef.current === connection;
    async function init() {
      try {
        let recovery = await readClinicRecoveryBoot();
        if (cancelled) return;
        updateDesktopRecovery(recovery);
        if (recovery?.restartRequired) return;
        if (recovery?.selection || recovery?.phase === "trial") {
          const name = recovery.selection?.client?.name ?? (APP_EDITION === "headquarters" ? "bodyconditioner-headquarters-v1" : DESKTOP_PAIRED_CLINIC_DB_NAME);
          await verifyExistingClinicDatabase(name, recovery.verifyClient ? recovery.selection?.client?.digest : null);
          if (recovery.phase === "trial") {
            recovery = await verifyClinicRecoveryBoot(recovery.trialId, recovery.selection?.client?.digest ?? "");
            updateDesktopRecovery(recovery);
          }
        }
        const cloudStatus = await cloudDeviceClient.getStatus();
        if (cancelled) return;
        cloudConnectionRef.current = cloudStatus;
        let pairedStatus = cloudStatus.available
          ? initialSnapshot.pairedHub
          : await pairedHubClient.getStatus();
        if (cancelled) return;
        const startupLogoutReason = !cloudStatus.available ? readPairedLogoutPending() : null;
        if (startupLogoutReason) {
          const boundary = decideStartupLogoutBoundary(pairedStatus, startupLogoutReason);
          pairedStatus = boundary.status;
          if (pairedStatus.platform === "windows") {
            // The shared recovery coordinator retries this after IndexedDB is
            // ready, then verifies status before clearing the marker and roster.
          } else if (boundary.action === "retry_logout") {
            try {
              pairedStatus = await pairedHubClient.logout({ reason: boundary.reason });
              writePairedLogoutPending(false);
            } catch {
              pairedStatus = applyLocalLogoutBoundary(pairedStatus, true);
            }
          } else if (boundary.action === "clear_local") {
            writePairedLogoutPending(false);
          }
        }
        pairedHubRef.current = pairedStatus;
        const deviceId = cloudStatus.available && cloudStatus.registered && cloudStatus.deviceId
          ? cloudStatus.deviceId
          : pairedStatus.nativeAvailable && pairedStatus.deviceId
          ? pairedStatus.deviceId
          : createDeviceId();
        deviceIdRef.current = deviceId;
        const db = await openClinicDb({
          name: recovery?.selection?.client?.name ?? (APP_EDITION === "headquarters" ? "bodyconditioner-headquarters-v1" : cloudStatus.available
            ? CLOUD_SYNTHETIC_CLINIC_DB_NAME
            : pairedStatus.nativeAvailable
            ? (pairedStatus.platform === "windows" ? DESKTOP_PAIRED_CLINIC_DB_NAME : PAIRED_CLINIC_DB_NAME)
            : CLINIC_DB_NAME),
          onInvalidated,
        });
        connection = db;
        if (cancelled) {
          db.close();
          return;
        }
        dbRef.current = db;
        if (!shopPrivacy.getSnapshot().protected && !workWindow.secondary && APP_EDITION !== "headquarters" && !recovery?.selection && recovery?.phase !== "trial") await seedClinicData(db, { deviceId, includeCustomers: !pairedStatus.nativeAvailable });
        if (!isCurrent()) return;
        if (pairedStatus.nativeAvailable) {
          bindStaffDirectoryProfile(pairedStatus);
          const directory = await readCachedStaffDirectory(db, pairedStatus.realmId, pairedStatus.deviceId);
          if (!isCurrent()) return;
          staffDirectoryRef.current = directory;
        }
        if (cloudStatus.available && cloudStatus.registered && cloudStatus.realmId && cloudStatus.deviceId) {
          await configureStoredCloudSyntheticHub(db, {
            realmId: cloudStatus.realmId,
            deviceId: cloudStatus.deviceId,
            hubState: "offline",
          });
        } else if (!recoveryBlocksWork(recovery) && pairedStatus.nativeAvailable && pairedStatus.paired && pairedStatus.realmId && pairedStatus.deviceId) {
          await configureStoredPairedSyntheticHub(db, {
            realmId: pairedStatus.realmId,
            deviceId: pairedStatus.deviceId,
            authorityInstanceId: pairedStatus.authorityInstanceId, recoveryRegistrationId: pairedStatus.recoveryRegistrationId,
            hubState: pairedStatus.authenticated ? "online" : "offline",
          });
          await reconcilePristineInitialExamples(db, { realmId: pairedStatus.realmId, deviceId: pairedStatus.deviceId });
        }
        if (!isCurrent()) return;
        const [snapshot, persistence, customerWorkspaceSync, syncConflicts] = await Promise.all([
          loadClinicSnapshot(db),
          requestStoragePersistence().catch(() => ({ supported: true, persisted: false })),
          loadCustomerWorkspaceSyncStatus(db),
          listSyncConflicts(db),
        ]);
        if (isCurrent()) {
          setState((current) => ({
            ...current,
            ...snapshot,
            ready: true,
            hasLoadedSnapshot: true,
            error: null,
            persistence,
            deviceId,
            pairedHub: pairedHubRef.current,
            cloudConnection: cloudConnectionRef.current,
            staffMembers: pairedStatus.nativeAvailable ? staffDirectoryRef.current : snapshot.staffMembers,
            customerWorkspaceSync,
            programSyncConflicts: syncConflicts.filter((conflict) => conflict.storeName === "programs"),
          }));
          if (!workWindow.secondary && pairedStatus.nativeAvailable && (pairedStatus.paired || pairedStatus.platform === "windows")) {
            void recoverPairedHubConnection({ reason: "startup" }).catch(() => {
              // 등록 프로필과 로컬 작업은 유지한다. 다음 foreground/online 이벤트가 다시 복구한다.
            });
          }
        }
      } catch (error) {
        if (!cancelled && !invalidated) setState((current) => ({ ...current, ready: false, error }));
      }
    }
    init();
    return () => {
      cancelled = true;
      if (connection && dbRef.current === connection) {
        dbRef.current = null;
        refreshGenerationRef.current += 1;
        pairedSessionCoordinatorRef.current.begin();
      }
      connection?.close?.();
    };
  }, [recoverPairedHubConnection, refreshStaffDirectory, bindStaffDirectoryProfile, updateDesktopRecovery]);

  const renewStoreDeviceLease = useCallback(async () => {
    const status = pairedHubRef.current;
    if (APP_EDITION !== "store" || status.nativeAvailable !== true || status.platform === "windows" || !isPairedWorkspaceAuthorized(status)) return null;
    return pairedHubClient.renewStoreDeviceLease();
  }, []);

  const assertCurrentVoiceBindActor = useCallback((actor) => {
    if (pairedHubRef.current.nativeAvailable
      && (!isPairedWorkspaceAuthorized(pairedHubRef.current) || !pairedActorMatchesStatus(actor, pairedHubRef.current))) {
      throw Object.assign(new Error("현재 직원 로그인과 녹음 연결 대상을 다시 확인해주세요."), { code: "AUTH_REQUIRED" });
    }
  }, []);

  const appointmentContext = useCallback((actor) => {
    const db = dbRef.current, coordinator = pairedSessionCoordinatorRef.current, generation = coordinator.currentGeneration();
    return { actor, realmId: pairedHubRef.current.nativeAvailable ? pairedHubRef.current.realmId : null, deviceKind: detectDeviceKind(), deviceId: deviceIdRef.current,
    assertCurrent: () => {
      const status = pairedHubRef.current;
      if (db !== dbRef.current || !coordinator.isCurrent(generation)
        || (status.nativeAvailable && (!isPairedWorkspaceAuthorized(status) || !pairedActorMatchesStatus(actor, status)))) {
        throw Object.assign(new Error("현재 직원 로그인을 다시 확인해주세요. 저장된 예약은 유지됩니다."), { code: "AUTH" });
      }
    },
  }; }, []);
  const attachBusinessWorkEntitlement = useCallback(async (context, { preferCurrentProof = false } = {}) => {
    if (APP_EDITION !== "store" || !pairedHubRef.current.nativeAvailable) return context;
    context.assertCurrent();
    const exchange = createStoreWorkEntitlementNativeExchange(() => pairedHubRef.current, undefined, { preferCurrentProof });
    const view = await exchange({ action: "issue", requestId: crypto.randomUUID() });
    context.assertCurrent();
    if (view.freshness === "local_operation") return { ...context, businessWorkEntitlementLocalOperation: true };
    if (!view.proof) throw Object.assign(new Error("현재 매장 이용권을 확인할 수 없습니다."), { code: "HQ_STORE_WORK_ENTITLEMENT_REQUIRED" });
    return { ...context, businessWorkEntitlementProof: view.proof };
  }, []);
  const businessWorkOptionalCodes = new Set();
  const runWithBusinessWorkEntitlement = useCallback(async (context, work, options) => {
    const required = APP_EDITION === "store" && pairedHubRef.current.nativeAvailable;
    const first = { ...context, requireBusinessWorkEntitlement: required };
    try { return await work(first); }
    catch (error) {
      if (error?.code !== "HQ_STORE_WORK_ENTITLEMENT_REQUIRED") throw error;
      let withProof;
      try { withProof = await attachBusinessWorkEntitlement(context, options); }
      catch (proofError) {
        if (businessWorkOptionalCodes.has(proofError?.code)) return work({ ...context, requireBusinessWorkEntitlement: false });
        throw proofError;
      }
      try { return await work({ ...withProof, requireBusinessWorkEntitlement: required }); }
      catch (verificationError) {
        if (verificationError?.code !== "HQ_STORE_BUSINESS_VERIFICATION_REQUIRED" || options?.preferCurrentProof !== true) throw verificationError;
        // Approval may have changed while the short native proof was cached.
        // Recheck once; keep a genuine pending result and every staged draft.
        const refreshed = await attachBusinessWorkEntitlement(context, { preferCurrentProof: false });
        return work({ ...refreshed, requireBusinessWorkEntitlement: required });
      }
    }
  }, [attachBusinessWorkEntitlement]);
  const createArchive = useCallback((password, onProgress, actor) => createClinicArchive({ db: dbRef.current, context: appointmentContext(actor),
    getStatus: () => pairedHubRef.current, edition: APP_EDITION, password, onProgress }), [appointmentContext]);
  const inspectArchive = useCallback(async (serialized, password, actor) => {
    const context = appointmentContext(actor); context.assertCurrent();
    if (!actor?.authenticated || !["director", "hq"].includes(actor.role)) throw new Error("운영 관리 계정으로 확인해주세요.");
    const archive = await inspectClinicArchive(serialized, password, APP_EDITION); context.assertCurrent(); return archive;
  }, [appointmentContext]);
  const restoreArchiveCopy = useCallback((archive, actor) => restoreClinicArchiveCopy(archive, { context: appointmentContext(actor), getStatus: () => pairedHubRef.current }), [appointmentContext]);
  const openPublicArchive = useCallback(async (serialized, password, actor) => {
    const context = appointmentContext(actor), db = dbRef.current;
    if (workWindow.secondary || !canImportPublicClinic(APP_EDITION, pairedHubRef.current)) {
      throw new Error("구독판 매장 PC의 기본 창에서 가져와 주세요.");
    }
    context.assertCurrent();
    const archive = await inspectClinicArchive(serialized, password, APP_EDITION);
    const prepared = await preparePublicClinicImport(db, archive, context);
    return { review: prepared.review, async apply() {
      const result = await prepared.apply();
      if (!result.alreadyImported && result.counts.visitGroups) publishWorkspaceChange('visit-groups', db.name);
      await refresh();
      return result;
    } };
  }, [appointmentContext, refresh, workWindow.secondary]);
  const openArchiveFolder = useCallback(actor => openClinicArchiveFolder(appointmentContext(actor), () => pairedHubRef.current), [appointmentContext]);
  const changeRecovery = useCallback(async (request, actor) => {
    const result = await changeClinicRecovery(request, appointmentContext(actor), () => pairedHubRef.current);
    if (result.restartRequired) updateDesktopRecovery({ ...desktopRecoveryRef.current, restartRequired: true });
    return result;
  }, [appointmentContext, updateDesktopRecovery]);
  const cancelRecovery = useCallback(async () => {
    const result = await cancelClinicRecoveryBoot(desktopRecoveryRef.current?.trialId ?? "");
    updateDesktopRecovery({ ...desktopRecoveryRef.current, restartRequired: result.restartRequired });
    return result;
  }, [updateDesktopRecovery]);
  const syncAppointments = useCallback(async (actor = latestProgramSyncActorRef.current) => {
    if (workWindow.secondary) { publishWorkspaceChange('sync', dbRef.current?.name ?? null); return; }
    if (recoveryBlocksWork(desktopRecoveryRef.current)) return;
    if (APP_EDITION === "headquarters") return;
    if (appointmentExchangeRef.current.running) return;
    const status = pairedHubRef.current;
    if (!actor?.authenticated || !status.nativeAvailable || !isPairedWorkspaceAuthorized(status) || !pairedActorMatchesStatus(actor, status)) return;
    const context = appointmentContext(actor), state = { running: true, status: "sending", code: null };
    appointmentExchangeRef.current = state;
    try {
      const transport = createAppointmentNativeExchange(() => pairedHubRef.current);
      transport.prepareDependencies = async () => {
        await performDeviceSync({ reason: "appointment_save" }, actor); context.assertCurrent();
      };
      const result = await exchangeAppointments(dbRef.current, context, transport);
      context.assertCurrent(); state.status = result.decisions.some(d => d.state === "review") ? "review" : "confirmed";
      const current = await readAppointments(dbRef.current, context); context.assertCurrent();
      await publishAppointmentWidget(pairedHubRef.current, current.records, current.exchange).catch(() => {});
    } catch (error) { state.status = "waiting"; state.code = error.code ?? "APPOINTMENT_EXCHANGE_FAILED"; }
    finally { state.running = false; window.dispatchEvent(new Event("bc-appointments-updated")); }
  }, [appointmentContext, performDeviceSync]);
  scheduleAppointmentSyncRef.current = () => { void syncAppointments(); };
  useEffect(() => {
    if (workWindow.secondary) return;
    const run = () => scheduleAppointmentSyncRef.current?.();
    const visible = () => { if (document.visibilityState === "visible") run(); };
    const timer = setInterval(run, 60000);
    window.addEventListener("online", run); document.addEventListener("visibilitychange", visible);
    return () => { clearInterval(timer); window.removeEventListener("online", run); document.removeEventListener("visibilitychange", visible); };
  }, []);
  const loadAppointments = useCallback(async (actor) => {
    const context = appointmentContext(actor), status = pairedHubRef.current;
    const data = await readAppointments(dbRef.current, context), bundles = await readBundles(dbRef.current, context); context.assertCurrent();
    const replaced = new Set(bundles.purchases.map(p => p.exchange?.previousPurchaseId).filter(Boolean));
    data.purchases = bundles.purchases.filter(p => !replaced.has(p.id)); data.benefitAccounts = bundles.benefitAccounts;
    const widget = await publishAppointmentWidget(status, data.records, data.exchange).catch(() => ({ available: false }));
    return { ...data, widget, exchange: { ...data.exchange, status: appointmentExchangeRef.current.status, code: appointmentExchangeRef.current.code } };
  }, [appointmentContext]);
  const appointmentWidgetNavigation = useCallback(() => consumeAppointmentWidgetNavigation(pairedHubRef.current), []);
  const readAppointmentCreationEntitlement = useCallback(async (actor, { refresh = false } = {}) => {
    const context = appointmentContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || !pairedHubRef.current.nativeAvailable) return null;
    const exchange = refresh
      ? createStoreWorkEntitlementNativeExchange(() => pairedHubRef.current)
      : createStoreWorkEntitlementStatusNativeExchange(() => pairedHubRef.current);
    const view = await exchange(refresh ? { action: "issue", requestId: crypto.randomUUID() } : undefined);
    context.assertCurrent();
    return view;
  }, [appointmentContext]);
  const loadAppointmentPresentation = useCallback(actor => loadLocalAppointmentPresentation(dbRef.current, appointmentContext(actor)), [appointmentContext]);
  const adoptAppointmentBaseline = useCallback(async (input, actor) => {
    const result = await stageAppointmentBaseline(dbRef.current, input, appointmentContext(actor));
    void syncAppointments(actor); return result;
  }, [appointmentContext, syncAppointments]);
  const reviewAppointmentChanges = useCallback(async (input, actor) => {
    const result = await stageAppointmentReview(dbRef.current, input, appointmentContext(actor));
    void syncAppointments(actor); return result;
  }, [appointmentContext, syncAppointments]);
  const adoptAppointmentLegacy = useCallback(async (input, actor) => {
    const result = await stageAppointmentLegacy(dbRef.current, input, appointmentContext(actor));
    void syncAppointments(actor); return result;
  }, [appointmentContext, syncAppointments]);
  const bundleContext = useCallback((actor) => {
    const coordinator = pairedSessionCoordinatorRef.current, generation = coordinator.currentGeneration(), db = dbRef.current;
    const existing = appointmentContext(actor);
    return { ...existing, deviceId: deviceIdRef.current, assertCurrent: () => {
      existing.assertCurrent();
      if (db !== dbRef.current || !coordinator.isCurrent(generation)) throw new Error("직원 세션이 바뀌었습니다. 다시 로그인한 뒤 등록해주세요.");
    } };
  }, [appointmentContext]);
  const serviceFeedbackContext = useCallback(actor => ({ ...bundleContext(actor), edition: APP_EDITION, storeName: snapshotRef.current.settings?.storeName ?? '' }), [bundleContext]);
  const listServiceFeedbackSurveys = useCallback(actor => listLocalServiceFeedback(dbRef.current, serviceFeedbackContext(actor)), [serviceFeedbackContext]);
  const readServiceFeedbackSurvey = useCallback((id, actor) => readLocalServiceFeedback(dbRef.current, id, serviceFeedbackContext(actor)), [serviceFeedbackContext]);
  const saveServiceFeedbackSurvey = useCallback((input, actor) => saveLocalServiceFeedback(dbRef.current, input, serviceFeedbackContext(actor)), [serviceFeedbackContext]);
  const readServiceFeedbackDraft = useCallback(actor => readLocalFeedbackDraft(dbRef.current, serviceFeedbackContext(actor)), [serviceFeedbackContext]);
  const saveServiceFeedbackDraft = useCallback((input, actor) => saveLocalFeedbackDraft(dbRef.current, input, serviceFeedbackContext(actor)), [serviceFeedbackContext]);
  const clearServiceFeedbackDraft = useCallback(actor => clearLocalFeedbackDraft(dbRef.current, serviceFeedbackContext(actor)), [serviceFeedbackContext]);
  const checkServiceFeedbackCurrent = useCallback(actor => assertServiceFeedbackCurrent(serviceFeedbackContext(actor)), [serviceFeedbackContext]);
  const loadProgramBundles = useCallback((actor) => readBundles(dbRef.current, bundleContext(actor)), [bundleContext]);
  const settlementContext = useCallback(actor => ({ ...bundleContext(actor), edition: APP_EDITION,
    staffMembers: pairedHubRef.current.nativeAvailable ? staffDirectoryRef.current : undefined }), [bundleContext]);
  const loadStaffSettlements = useCallback((month, actor) => readStaffSettlements(dbRef.current, month, settlementContext(actor)), [settlementContext]);
  const saveStaffSettlementRules = useCallback((input, actor) => writeStaffSettlementRules(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const prepareStaffSettlement = useCallback((input, actor) => previewStaffSettlement(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const saveStaffSettlementDraft = useCallback((input, actor) => writeStaffSettlementDraft(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const confirmStaffSettlement = useCallback(async (input, actor) => runWithBusinessWorkEntitlement(settlementContext(actor), context => writeStaffSettlement(dbRef.current, input, context)), [settlementContext, runWithBusinessWorkEntitlement]);
  const loadStaffPaymentRecords = useCallback((input, actor) => readStaffPaymentRecords(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const prepareStaffPayStatement = useCallback((input, actor) => previewStaffPayStatement(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const assertStaffPayStatementCurrent = useCallback((prepared, actor) => verifyStaffPayStatement(dbRef.current, prepared, settlementContext(actor)), [settlementContext]);
  const prepareStaffPayStatementFile = useCallback((input, actor) => buildStaffPayStatementFile(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const saveStaffPayStatementFile = useCallback(async (input, actor) => runWithBusinessWorkEntitlement(settlementContext(actor), context => saveManagedStaffPayStatement(dbRef.current, input, context, { nativeExchange: createBusinessNativeExchange(() => pairedHubRef.current) })), [settlementContext, runWithBusinessWorkEntitlement]);
  const loadStaffPayStatementFiles = useCallback((input, actor) => loadManagedStaffPayStatementFiles(dbRef.current, input, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const confirmStaffPayStatementFile = useCallback((operationId, actor) => confirmManagedStaffPayStatement(dbRef.current, operationId, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const resumeStaffPayStatementFile = useCallback((input, actor) => resumeManagedStaffPayStatement(dbRef.current, input, settlementContext(actor), { nativeExchange: createBusinessNativeExchange(() => pairedHubRef.current) }), [settlementContext]);
  const readStaffPayStatementFile = useCallback((input, actor) => readManagedStaffPayStatement(dbRef.current, input, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const revealStaffPayStatementFile = useCallback((input, actor) => revealManagedStaffPayStatement(dbRef.current, input, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const disposeStaffPayStatementFile = useCallback((input, actor) => disposeManagedStaffPayStatement(dbRef.current, input, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const cancelAbsentStaffPayStatementFile = useCallback((input, actor) => cancelAbsentManagedStaffPayStatement(dbRef.current, input, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const loadStaffBonusPaymentSources = useCallback((input, actor) => readStaffBonusPaymentSources(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const loadStaffInsurancePaymentSources = useCallback((input, actor) => readStaffInsurancePaymentSources(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const assertStaffInsurancePaymentSourcesCurrent = useCallback((prepared, actor) => verifyStaffInsurancePaymentSources(dbRef.current, prepared, settlementContext(actor)), [settlementContext]);
  const loadStaffInsuranceProfile = useCallback((input, actor) => readStaffInsuranceProfile(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const saveStaffInsuranceProfile = useCallback((input, actor) => writeStaffInsuranceProfile(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const prepareStaffInsuranceCalculation = useCallback((input, actor) => previewStaffInsuranceCalculation(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const prepareStaffInsuranceSettlement = useCallback((input, actor) => previewStaffInsuranceSettlement(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const prepareStaffInsuranceSuggestion = useCallback((input, actor) => previewStaffInsuranceSuggestion(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const assertStaffInsuranceCalculationCurrent = useCallback((prepared, actor) => verifyStaffInsuranceCalculation(dbRef.current, prepared, settlementContext(actor)), [settlementContext]);
  const prepareStaffBonusCalculation = useCallback((input, actor) => previewStaffBonusCalculation(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const prepareStaffBonusSettlement = useCallback((input, actor) => previewStaffBonusSettlement(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const assertStaffBonusCalculationCurrent = useCallback((prepared, actor) => verifyStaffBonusCalculation(dbRef.current, prepared, settlementContext(actor)), [settlementContext]);
  const prepareStaffBonusNetTarget = useCallback((input, actor) => previewStaffBonusNetTarget(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const assertStaffBonusNetTargetCurrent = useCallback((prepared, actor) => verifyStaffBonusNetTarget(dbRef.current, prepared, settlementContext(actor)), [settlementContext]);
  const prepareStaffBonusNetSettlement = useCallback((input, actor) => previewStaffBonusNetSettlement(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const prepareStaffMonthlyNetTarget = useCallback((input, actor) => previewStaffMonthlyNetTarget(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const assertStaffMonthlyNetTargetCurrent = useCallback((prepared, actor) => verifyStaffMonthlyNetTarget(dbRef.current, prepared, settlementContext(actor)), [settlementContext]);
  const saveStaffPaymentRecord = useCallback(async (input, actor) => {
    const result = await runWithBusinessWorkEntitlement(settlementContext(actor), context => writeStaffPaymentRecord(dbRef.current, input, context));
    window.dispatchEvent(new Event("bc-business-updated")); return result;
  }, [settlementContext, runWithBusinessWorkEntitlement]);
  const businessGenerationRef = useRef(0);
  const businessForegroundRef = useRef(new Set());
  const withBusinessForeground = useCallback(async task => {
    const token = Symbol(); businessForegroundRef.current.add(token);
    try { return await task(); }
    finally { businessForegroundRef.current.delete(token); }
  }, []);
  const businessContext = useCallback(actor => {
    const context = bundleContext(actor), generation = businessGenerationRef.current;
    return { ...context, assertCurrent() {
      context.assertCurrent();
      if (generation !== businessGenerationRef.current) throw new Error("본사 계정이 바뀌었습니다. 다시 확인해주세요.");
    } };
  }, [bundleContext]);
  const businessSession = useCallback((actor, options) => {
    const original = businessContext(actor);
    const readCheck = options?.readOnly === true && typeof options.assertReadCurrent === "function" ? options.assertReadCurrent : null;
    const context = readCheck ? { ...original, assertCurrent() { original.assertCurrent(); readCheck(); } } : original;
    return prepareBusinessSession(context, createBusinessNativeExchange(() => pairedHubRef.current,
      { priority: options?.priority ?? "foreground", assertCurrent: context.assertCurrent, shouldDefer: options?.shouldDefer }), { ...options, resumeConnection: async () => {
        context.assertCurrent();
        const status = pairedHubRef.current;
        if (status.platform !== "windows" || !status.nativeAvailable || !isPairedSessionAuthorized(status)
          || status.logoutPending || status.networkCleanupPending || status.unpairConfirmationPending
          || status.identityRecoveryInProgress || pairedIdentityRecoveryRef.current)
          throw Object.assign(new Error("현재 PC의 로그인 상태를 확인해주세요."), { code: "AUTH_SUPERSEDED" });
        // Native verifies the expired protected account is exactly unchanged.
        // This continuation therefore does not switch the UI business actor.
        await pairedHubClient.manageAdministratorIdentity({ action: "protected-login", staffId: context.actor.id, resumeExpiredOnly: true });
        context.assertCurrent();
      } });
  }, [businessContext]);
  const readStoreHardEntitlementView = useCallback(async (context, { issueIfUnavailable = false } = {}) => {
    if (APP_EDITION !== "store" || !pairedHubRef.current.nativeAvailable) return null;
    const statusExchange = createStoreWorkEntitlementStatusNativeExchange(() => pairedHubRef.current);
    let view = await statusExchange();
    context.assertCurrent();
    if (issueIfUnavailable && view.freshness === "unavailable") {
      const issueExchange = createStoreWorkEntitlementNativeExchange(() => pairedHubRef.current);
      view = await issueExchange({ action: "issue", requestId: crypto.randomUUID() });
      context.assertCurrent();
    }
    return view;
  }, []);
  const withStoreHardEntitlement = useCallback(async (context, { issueIfUnavailable = true } = {}) => {
    const view = await readStoreHardEntitlementView(context, { issueIfUnavailable });
    if (!view) return APP_EDITION === "store" ? {
      ...context,
      requireStoreHardEntitlement: true,
      storeHardEntitlementScope: { localStoreId: context.actor?.storeId ?? null, realmId: context.realmId ?? null },
    } : context;
    return {
      ...context,
      requireStoreHardEntitlement: true,
      storeHardEntitlementView: view,
      storeHardEntitlementProof: view.proof ?? null,
      storeHardEntitlementLocalOperation: view.freshness === "local_operation",
      storeHardEntitlementScope: { localStoreId: context.actor?.storeId ?? null, realmId: context.realmId ?? null },
    };
  }, [readStoreHardEntitlementView]);
  const loadEmployeeDataCases = useCallback(actor => readLocalEmployeeDataCases(dbRef.current, settlementContext(actor)), [settlementContext]);
  const changeEmployeeDataCase = useCallback((input, actor) => writeEmployeeDataCase(dbRef.current, input, settlementContext(actor)), [settlementContext]);
  const employeeAccessSession = useCallback(async actor => {
    const local = settlementContext(actor), { context, exchange } = await businessSession(actor, { readOnly: true });
    return { context: { ...context, edition: local.edition, staffMembers: local.staffMembers,
      assertCurrent() { local.assertCurrent(); context.assertCurrent(); } }, exchange };
  }, [settlementContext, businessSession]);
  const loadEmployeeBackupJobs = useCallback(async (caseId, actor) => {
    const { context } = await employeeAccessSession(actor); return readEmployeeBackupJobs(dbRef.current, caseId, context);
  }, [employeeAccessSession]);
  const readEmployeeBackupJobStatus = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return readEmployeeBackupStatus(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const prepareEmployeeDataAccess = useCallback(async (input, actor) => {
    if (!input.includeCentralNotices && !input.includeCentralBusinessReads) return previewEmployeeDataAccess(dbRef.current, input, settlementContext(actor));
    const { context, exchange } = await employeeAccessSession(actor); return previewEmployeeDataAccess(dbRef.current, input, context, exchange);
  }, [settlementContext, employeeAccessSession]);
  const loadEmployeeRetention = useCallback(async (actor, group = "settlement") => {
    const { context, exchange } = await employeeAccessSession(actor); return readEmployeeRetention(dbRef.current, context, exchange, group);
  }, [employeeAccessSession]);
  const publishEmployeeRetention = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return writeEmployeeRetention(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const prepareEmployeeSettlementCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return previewEmployeeCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const executeEmployeeSettlementCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return executeEmployeeCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const verifyEmployeeSettlementCleanup = useCallback((operationId, actor) => verifyEmployeeCleanup(dbRef.current, operationId, settlementContext(actor)), [settlementContext]);
  const loadEmployeeNoticeCleanup = useCallback(async (caseId, actor) => {
    const { context } = await employeeAccessSession(actor); return loadNoticeCleanup(dbRef.current, caseId, context);
  }, [employeeAccessSession]);
  const loadEmployeeDailyCloseCleanup = useCallback(async (caseId, actor) => {
    const { context } = await employeeAccessSession(actor); return loadDailyCloseCleanup(dbRef.current, caseId, context);
  }, [employeeAccessSession]);
  const hasPendingEmployeeDailyCloseCleanup = useCallback((caseId, actor) => hasPendingDailyCloseCleanup(dbRef.current, caseId, settlementContext(actor)), [settlementContext]);
  const hasPendingEmployeeDailyLocalCleanup=useCallback((caseId,actor)=>hasPendingDailyLocalCleanup(dbRef.current,caseId,settlementContext(actor)),[settlementContext]);
  const loadEmployeeDailyLocalCleanup=useCallback(async(caseId,actor)=>{const {context}=await employeeAccessSession(actor);return loadDailyLocalCleanup(dbRef.current,caseId,context);},[employeeAccessSession]);
  const prepareEmployeeDailyLocalCleanup=useCallback(async(input,actor)=>{const {context,exchange}=await employeeAccessSession(actor);return prepareDailyLocalCleanup(dbRef.current,input,context,exchange);},[employeeAccessSession]);
  const executeEmployeeDailyLocalCleanup=useCallback(async(input,actor)=>{const {context,exchange}=await employeeAccessSession(actor);const result=await executeDailyLocalCleanup(dbRef.current,input,context,exchange);window.dispatchEvent(new Event("bc-business-updated"));return result;},[employeeAccessSession]);
  const confirmEmployeeDailyLocalCleanup=useCallback(async(id,retry,actor)=>{const {context,exchange}=await employeeAccessSession(actor);const result=await confirmDailyLocalCleanup(dbRef.current,id,context,exchange,retry);window.dispatchEvent(new Event("bc-business-updated"));return result;},[employeeAccessSession]);
  const hasPendingEmployeeMonthlyCleanup = useCallback((caseId, actor) => hasPendingMonthlyCleanup(dbRef.current, caseId, settlementContext(actor)), [settlementContext]);
  const loadEmployeeMonthlyReportCleanup = useCallback(async (caseId, actor) => {
    const { context } = await employeeAccessSession(actor); return loadMonthlyCleanup(dbRef.current, caseId, context);
  }, [employeeAccessSession]);
  const prepareEmployeeMonthlyReportCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return prepareMonthlyCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const executeEmployeeMonthlyReportCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return executeMonthlyCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const confirmEmployeeMonthlyReportCleanup = useCallback(async (id, allowExecute, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return confirmMonthlyCleanup(dbRef.current, id, context, exchange, allowExecute);
  }, [employeeAccessSession]);
  const loadEmployeeMonthlyCopiesCleanup = useCallback(async (caseId, actor) => {
    const { context } = await employeeAccessSession(actor); return loadMonthlyCopiesCleanup(dbRef.current, caseId, context);
  }, [employeeAccessSession]);
  const prepareEmployeeMonthlyCopiesCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return prepareMonthlyCopiesCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const executeEmployeeMonthlyCopiesCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return executeMonthlyCopiesCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const confirmEmployeeMonthlyCopiesCleanup = useCallback(async (id, allowExecute, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return confirmMonthlyCopiesCleanup(dbRef.current, id, context, exchange, allowExecute);
  }, [employeeAccessSession]);
  const prepareEmployeeDailyCloseCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return prepareDailyCloseCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const executeEmployeeDailyCloseCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return executeDailyCloseCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const confirmEmployeeDailyCloseCleanup = useCallback(async (id, allowExecute, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return confirmDailyCloseCleanup(dbRef.current, id, context, exchange, allowExecute);
  }, [employeeAccessSession]);
  const prepareEmployeeNoticeCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return prepareNoticeCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const executeEmployeeNoticeCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return executeNoticeCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const confirmEmployeeNoticeCleanup = useCallback(async (id, allowExecute, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return confirmNoticeCleanup(dbRef.current, id, context, exchange, allowExecute);
  }, [employeeAccessSession]);
  const loadEmployeeActivityCleanup = useCallback(async (caseId, actor) => {
    const { context } = await employeeAccessSession(actor); return loadActivityCleanup(dbRef.current, caseId, context);
  }, [employeeAccessSession]);
  const prepareEmployeeActivityCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return prepareActivityCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const executeEmployeeActivityCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return executeActivityCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const confirmEmployeeActivityCleanup = useCallback(async (id, allowExecute, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return confirmActivityCleanup(dbRef.current, id, context, exchange, allowExecute);
  }, [employeeAccessSession]);
  const hasPendingEmployeeBusinessReadCleanup = useCallback((caseId, actor) => hasPendingBusinessReadCleanup(dbRef.current, caseId, settlementContext(actor)), [settlementContext]);
  const loadEmployeeBusinessReadCleanup = useCallback(async (caseId, actor) => {
    const { context } = await employeeAccessSession(actor); return loadBusinessReadCleanup(dbRef.current, caseId, context);
  }, [employeeAccessSession]);
  const prepareEmployeeBusinessReadCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return prepareBusinessReadCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const executeEmployeeBusinessReadCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return executeBusinessReadCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const confirmEmployeeBusinessReadCleanup = useCallback(async (id, allowExecute, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return confirmBusinessReadCleanup(dbRef.current, id, context, exchange, allowExecute);
  }, [employeeAccessSession]);
  const loadEmployeeAccountCleanup = useCallback(async (caseId, actor) => {
    const { context } = await employeeAccessSession(actor); return loadAccountCleanup(dbRef.current, caseId, context);
  }, [employeeAccessSession]);
  const prepareEmployeeAccountCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return prepareAccountCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const executeEmployeeAccountCleanup = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return executeAccountCleanup(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const confirmEmployeeAccountCleanup = useCallback(async (id, allowExecute, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return confirmAccountCleanup(dbRef.current, id, context, exchange, allowExecute);
  }, [employeeAccessSession]);
  const loadEmployeeAccountCopies = useCallback(async (caseId, actor) => {
    const { context } = await employeeAccessSession(actor); return loadAccountCopies(dbRef.current, caseId, context);
  }, [employeeAccessSession]);
  const prepareEmployeeAccountCopies = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return prepareAccountCopies(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const executeEmployeeAccountCopies = useCallback(async (input, actor) => {
    const { context, exchange } = await employeeAccessSession(actor); return executeAccountCopies(dbRef.current, input, context, exchange);
  }, [employeeAccessSession]);
  const confirmEmployeeAccountCopies = useCallback(async (id, actor) => {
    const { context } = await employeeAccessSession(actor); return confirmAccountCopies(dbRef.current, id, context);
  }, [employeeAccessSession]);
  const issueEmployeeDataAccess = useCallback(async (input, actor) => {
    const nativeExchange = createBusinessNativeExchange(() => pairedHubRef.current);
    if (!input.prepared?.document?.centralNotices && !input.prepared?.document?.centralBusinessReads) return saveManagedEmployeeAccess(dbRef.current, input, settlementContext(actor), { nativeExchange });
    const { context, exchange } = await employeeAccessSession(actor); return saveManagedEmployeeAccess(dbRef.current, input, context, { exchange, nativeExchange });
  }, [settlementContext, employeeAccessSession]);
  const loadEmployeeAccessFiles = useCallback((caseId, actor) => loadManagedEmployeeAccessFiles(dbRef.current, caseId, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const confirmEmployeeAccessFile = useCallback((operationId, actor) => confirmManagedEmployeeAccess(dbRef.current, operationId, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const readEmployeeAccessFile = useCallback((input, actor) => readManagedEmployeeAccess(dbRef.current, input, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const revealEmployeeAccessFile = useCallback((input, actor) => revealManagedEmployeeAccess(dbRef.current, input, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const disposeEmployeeAccessFile = useCallback((input, actor) => disposeManagedEmployeeAccess(dbRef.current, input, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const cancelAbsentEmployeeAccessFile = useCallback((input, actor) => cancelAbsentManagedEmployeeAccess(dbRef.current, input, settlementContext(actor), createBusinessNativeExchange(() => pairedHubRef.current)), [settlementContext]);
  const resumeEmployeeAccessFile = useCallback(async (input, actor) => {
    const nativeExchange = createBusinessNativeExchange(() => pairedHubRef.current), local = settlementContext(actor);
    const files = await loadManagedEmployeeAccessFiles(dbRef.current, input.caseId, local, nativeExchange);
    const row = files.items.find(item => item.operationId === input.operationId);
    if (!row) throw new Error("같은 접수의 관리 파일 요청을 확인해주세요.");
    if (!row.descriptor.centralNoticesSelected && !row.descriptor.centralBusinessReadsSelected) return resumeManagedEmployeeAccess(dbRef.current, input.operationId, local, { nativeExchange });
    const { context, exchange } = await employeeAccessSession(actor); return resumeManagedEmployeeAccess(dbRef.current, input.operationId, context, { nativeExchange, exchange });
  }, [settlementContext, employeeAccessSession]);
  const loadEmployeeDataReporting = useCallback(async actor => {
    const { context } = await businessSession(actor, { readOnly: true }); return readEmployeeDataReporting(dbRef.current, context);
  }, [businessSession]);
  const queueEmployeeDataResult = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return queueLocalEmployeeDataResult(dbRef.current, input, { ...context, edition: APP_EDITION });
  }, [businessSession]);
  const sendEmployeeDataResult = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return deliverEmployeeDataResult(dbRef.current, input, { ...context, edition: APP_EDITION }, exchange);
  }, [businessSession]);
  const readEmployeeDataResults = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return fetchEmployeeDataResults(input, context, exchange);
  }, [businessSession]);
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
  const readCustomerPaperPolicy = useCallback(async (actor, cached = false) => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || actor?.authenticated !== true || !["director", "therapist"].includes(getStaffWorkRole(actor))
      || !["desktop_client", "windows_tablet"].includes(context.deviceKind)) throw new Error("현재 매장 PC에서 직원으로 로그인한 뒤 준비해주세요.");
    if (LOCAL_DISTRIBUTION) {
      // Only blank paper is prepared locally. Recheck the live PIN session
      // before preparation and printing, including after a user switch.
      const status = await pairedHubClient.getStatus();
      context.assertCurrent();
      if (status.platform !== "windows" || !status.authenticated || !pairedActorMatchesStatus(actor, status))
        throw new Error("매장 PC에서 로그인한 직원을 다시 확인해 주세요.");
      return { ...defaultPaperPolicyView(), code: null };
    }
    if (!pairedHubRef.current.nativeAvailable) return defaultPaperPolicyView();
    const result = await createBusinessNativeExchange(() => pairedHubRef.current)({ action: "customer.paper.policy", storeId: actor.storeId, mode: cached ? "cached" : "refresh" });
    context.assertCurrent(); return validatePaperPolicyView(result);
  }, [bundleContext]);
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
  const loadHeadquartersReleaseRegistrations = useCallback(async actor => {
    const { context } = await businessSession(actor, { readOnly: true }); return loadReleaseRegistrations(dbRef.current, context);
  }, [businessSession]);
  const loadHeadquartersUpdateReviews = useCallback(async actor => {
    const { context } = await businessSession(actor, { readOnly: true }); return loadUpdateReviewWorkspace(dbRef.current, context);
  }, [businessSession]);
  const readHeadquartersUpdateReview = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return readUpdateReview(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const queueHeadquartersUpdateReview = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return queueUpdateReviewRequest(dbRef.current, input, context);
  }, [businessSession]);
  const settleHeadquartersUpdateReview = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return settleUpdateReviewRequest(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const prepareHeadquartersReleaseRegistration = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return prepareReleaseRegistration(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const loadHeadquartersReleaseTransfers = useCallback(async actor => {
    const { context } = await businessSession(actor, { readOnly: true }); return loadReleaseTransferWorkspace(dbRef.current, context);
  }, [businessSession]);
  const readHeadquartersReleaseTransfer = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return readReleaseTransfer(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const queueHeadquartersReleaseTransfer = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return queueReleaseTransferJob(dbRef.current, input, context);
  }, [businessSession]);
  const rememberHeadquartersReleaseTransfer = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return rememberReleaseTransferJob(dbRef.current, input, context);
  }, [businessSession]);
  const queueHeadquartersReleaseTransferFileVerification = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return queueReleaseTransferFileVerification(dbRef.current, input, context);
  }, [businessSession]);
  const rememberHeadquartersReleaseTransferFileVerification = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    return rememberReleaseTransferFileVerification(dbRef.current, input, context,
      createReleaseTransferBusinessClient(() => pairedHubRef.current, context));
  }, [businessSession]);
  const runHeadquartersReleaseTransfer = useCallback(async (method, input, actor) => {
    if (!["upload", "receive", "resume", "status", "result", "cancel", "verifyReceived", "fileVerificationStatus", "fileVerificationResult", "installEvidence", "installationStatus", "install"].includes(method)) throw new Error("지원하지 않는 파일 전달 작업입니다.");
    const { context } = await businessSession(actor);
    return createReleaseTransferBusinessClient(() => pairedHubRef.current, context)[method](input);
  }, [businessSession]);

  const manageAndroidTrialUpdate = useCallback(async (input, actor) => {
    if (APP_EDITION !== "store" || pairedHubRef.current.platform !== "windows" || getStaffWorkRole(actor) !== "director"
      || !["status", "select", "withdraw"].includes(input?.action)) {
      throw Object.assign(new Error("현재 매장 PC의 관리자로 확인해주세요."), { code: "HQ_FORBIDDEN" });
    }
    const { context } = await businessSession(actor);
    context.assertCurrent(); requireBusinessBinding(input.binding, context);
    const { binding, action, ...request } = structuredClone(input);
    const result = await createBusinessNativeExchange(() => pairedHubRef.current)({
      ...request, action: `directory.androidTrial.${action}`, storeId: actor.storeId, expectedDirectory: binding,
    });
    context.assertCurrent(); requireBusinessBinding(binding, context); return result;
  }, [businessSession]);
  const loadHeadquartersReleaseVerificationCandidates = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    return loadReleaseVerificationCandidates(input, context, createReleaseVerificationBusinessClient(() => pairedHubRef.current, context));
  }, [businessSession]);
  const verifyHeadquartersReleaseRegistration = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    return verifyReleaseRegistration(dbRef.current, input, context, createReleaseVerificationBusinessClient(() => pairedHubRef.current, context));
  }, [businessSession]);
  const stageHeadquartersReleaseRegistrationProof = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor); return stageReleaseRegistrationProof(dbRef.current, input, context);
  }, [businessSession]);
  const settleHeadquartersReleaseRegistration = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return settleReleaseRegistration(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const loadHeadquartersCommunications = useCallback(actor => withBusinessForeground(async () => {
    const { context, status } = await businessSession(actor, { readOnly: true }); return loadCommunicationsWorkspace(dbRef.current, context, status);
  }), [businessSession, withBusinessForeground]);
  const saveHeadquartersCommunicationDraft = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context } = await businessSession(actor); return saveCommunicationDraft(dbRef.current, input, context);
  }), [businessSession, withBusinessForeground]);
  const reviewHeadquartersCommunicationDraft = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return reviewCommunicationDraft(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const prepareHeadquartersCommunicationBatch = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context } = await businessSession(actor); return prepareCommunicationBatch(dbRef.current, input, context);
  }), [businessSession, withBusinessForeground]);
  const settleHeadquartersCommunicationTarget = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return settleCommunicationTarget(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const refreshHeadquartersCommunicationReceipts = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return refreshCommunicationReceipts(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const refreshHeadquartersCommunicationSchedule = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return refreshCommunicationSchedule(dbRef.current, input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const cancelHeadquartersCommunicationSchedule = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor); return cancelCommunicationSchedule(dbRef.current, input, context, exchange);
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
  const exchangeStoreTrial = useCallback(async (input, actor) => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director") throw new Error("현재 매장관리자로 확인해주세요.");
    const subscriptionExchange = pairedHubRef.current?.platform === "windows"
      ? createStoreSubscriptionNativeExchange(() => pairedHubRef.current)
      : null;
    const view = await createStoreUsageNativeExchange(() => pairedHubRef.current, { subscriptionExchange })(input);
    context.assertCurrent(); return view;
  }, [bundleContext]);
  const exchangeStoreSubscription = useCallback(async (input, actor) => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director") throw new Error("현재 매장관리자로 확인해주세요.");
    const view = await createStoreSubscriptionNativeExchange(() => pairedHubRef.current)(input);
    context.assertCurrent(); return view;
  }, [bundleContext]);
  const registerStorePaymentMethod = useCallback(async (input, actor) => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director" || pairedHubRef.current?.platform !== "windows") throw Object.assign(new Error("PC 관리자에서만 카드 등록을 진행할 수 있습니다."), { code: "HQ_STORE_SUBSCRIPTION_PC_REQUIRED" });
    const view = await createStorePaymentMethodRegistrationAdapter(() => pairedHubRef.current)(input);
    context.assertCurrent(); return view;
  }, [bundleContext]);
  const openStoreSubscriptionSite = useCallback(async actor => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director" || pairedHubRef.current?.platform !== "windows") throw new Error("현재 매장 PC의 관리자로 로그인해주세요.");
    const { openStoreSubscriptionSite: open } = await import("./native/storeSubscriptionSiteNativeClient.js");
    context.assertCurrent();
    const result = await open(() => pairedHubRef.current);
    context.assertCurrent(); return result;
  }, [bundleContext]);
  const openStoreSupportSite = useCallback(async actor => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director" || pairedHubRef.current?.platform !== "windows") throw new Error("현재 매장 PC의 관리자로 로그인해주세요.");
    const { openStoreSupportSite: open } = await import("./native/storeSupportSiteNativeClient.js");
    context.assertCurrent();
    const result = await open(() => pairedHubRef.current);
    context.assertCurrent(); return result;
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
  const previewCatalogShare = useCallback(async actor => {
    const { context, exchange } = await businessSession(actor); return prepareStoreCatalogShare(dbRef.current, context, exchange);
  }, [businessSession]);
  const listCatalogCopies = useCallback(async (beforeRevision, actor) => {
    const { context, exchange } = await businessSession(actor); return listStoreCatalogCopies(context, exchange, beforeRevision);
  }, [businessSession]);
  const requestCatalogCopy = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return requestStoreCatalogCopy(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const previewCatalogRestore = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    return previewStoreCatalogRestore(dbRef.current, input, {
      ...context, newProgramSynthetic: pairedHubRef.current.nativeAvailable && !cloudConnectionRef.current.available,
    });
  }, [businessSession]);
  const applyCatalogRestore = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    const result = await applyStoreCatalogRestore(dbRef.current, input, context);
    await refresh(); scheduleProgramSync(actor); void syncAppointments(actor);
    window.dispatchEvent(new Event("bc-business-updated")); window.dispatchEvent(new Event("bc-appointments-updated"));
    return result;
  }, [businessSession, refresh, scheduleProgramSync, syncAppointments]);
  const confirmCatalogShare = useCallback(async (input, actor) => {
    const db = dbRef.current, { context, exchange } = await businessSession(actor);
    const result = await confirmStoreCatalogShare(db, input, context, exchange);
    try {
      await syncStoreCatalogShares(db, context, exchange, await exchange({ action: "status", storeId: actor.storeId }));
      await receiveStoreCatalog(db, actor.storeId, context, exchange);
    }
    catch { /* Approved local original is retained; UI shows pending/held until exact receipt. */ }
    window.dispatchEvent(new Event("bc-business-updated")); return result;
  }, [businessSession]);
  const dailyCloseContext = useCallback(actor => ({ ...bundleContext(actor),
    staffMembers: pairedHubRef.current.nativeAvailable ? staffDirectoryRef.current : undefined }), [bundleContext]);
  const loadDailyClose = useCallback(async (date, actor) => {
    const context = dailyCloseContext(actor), day = await readDailyClose(dbRef.current, date, context);
    const status = await createBusinessNativeExchange(() => pairedHubRef.current)({ action: "status", storeId: actor.storeId });
    context.assertCurrent();
    return { ...day, deliveryMode: status.directoryBusiness ? "central" : "legacy",
      deliveryTarget: status.dailyCloseTarget ?? null, deliveryStoreName: status.dailyCloseStoreName ?? null, deliveryTargetCode: status.dailyCloseTargetCode ?? null };
  }, [dailyCloseContext]);
  const previewDailyCloseDelivery = useCallback((date, actor) => prepareDailyCloseDeliveryReview(dbRef.current, date, bundleContext(actor),
    createBusinessNativeExchange(() => pairedHubRef.current)), [bundleContext]);
  const approveDailyCloseDelivery = useCallback(async (prepared, actor) => {
    const result = await applyDailyCloseDeliveryReview(dbRef.current, prepared, bundleContext(actor),
      createBusinessNativeExchange(() => pairedHubRef.current), { confirmed: true });
    window.dispatchEvent(new Event("bc-business-updated")); return result;
  }, [bundleContext]);
  const loadCloseRequests = useCallback((actor, options) => readCloseRequests(dbRef.current, bundleContext(actor), options), [bundleContext]);
  const syncCloseRequests = useCallback(async (actor = latestProgramSyncActorRef.current) => {
    const status = pairedHubRef.current;
    if (APP_EDITION === "headquarters" || recoveryBlocksWork(desktopRecoveryRef.current)
      || !dbRef.current || !actor?.authenticated || !status.nativeAvailable
      || !isPairedWorkspaceAuthorized(status) || !pairedActorMatchesStatus(actor, status)) return { available: false };
    const context = bundleContext(actor);
    const result = await exchangeCloseRequests(dbRef.current, context, createCloseRequestNativeExchange(() => pairedHubRef.current));
    context.assertCurrent();
    if (result.sent || result.held || result.received) {
      window.dispatchEvent(new Event("bc-close-requests-updated")); window.dispatchEvent(new Event("bc-business-updated"));
      publishWorkspaceChange('sync', dbRef.current?.name ?? null);
    }
    return result;
  }, [bundleContext]);
  const confirmDailyClose = useCallback(async (input, actor) => {
    const db = dbRef.current, context = dailyCloseContext(actor);
    const rawExchange = createBusinessNativeExchange(() => pairedHubRef.current);
    const status = await rawExchange({ action: "status", storeId: actor.storeId }); context.assertCurrent();
    if ((input.deliveryMode ?? "legacy") !== (status.directoryBusiness ? "central" : "legacy")
      || !sameCloseDeliveryTarget(input.deliveryTarget, status.dailyCloseTarget)) {
      throw Object.assign(new Error("확인 중 마감 전달 대상이 바뀌었습니다. 새 내용을 확인해주세요."), { code: "HQ_CLOSE_DESTINATION_CHANGED" });
    }
    const result = await runWithBusinessWorkEntitlement(context, workContext => writeDailyClose(db, input, workContext), { preferCurrentProof: true });
    void syncCloseRequests(actor).catch(() => {}); // The review queue committed with the close.
    try { await reconcileDailyCloseCustody(db, context, rawExchange); }
    catch { /* The committed original stays pending if native custody is unavailable. */ }
    window.dispatchEvent(new Event("bc-daily-close-ready")); return result;
  }, [dailyCloseContext, syncCloseRequests, runWithBusinessWorkEntitlement]);
  const requestDailyCloseCorrection = useCallback(async (input, actor) => {
    const result = await runWithBusinessWorkEntitlement(bundleContext(actor), context => writeDailyCloseRequest(dbRef.current, input, context), { preferCurrentProof: true });
    window.dispatchEvent(new Event("bc-close-requests-updated")); window.dispatchEvent(new Event("bc-business-updated"));
    void syncCloseRequests(actor).catch(() => {});
    return result;
  }, [bundleContext, syncCloseRequests, runWithBusinessWorkEntitlement]);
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
  const syncStoreDailyCloses = useCallback(actor => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor);
    return exchangeStoreDailyCloses(dbRef.current, context, exchange);
  }), [businessSession, withBusinessForeground]);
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
  useEffect(() => {
    let running = false, stopped = false;
    let pendingForce = null;
    if (workWindow.secondary) return;
    const run = async (event) => {
      const actor = latestProgramSyncActorRef.current, status = pairedHubRef.current;
      const scope = JSON.stringify([businessGenerationRef.current, pairedSessionCoordinatorRef.current.currentGeneration(),
        actor?.id, actor?.storeId, status.realmId, status.deviceId, status.actorId, status.attributionAuthGrantId]);
      if (pendingForce && (pendingForce.scope !== scope || pendingForce.db !== dbRef.current)) pendingForce = null;
      if (event?.type === "bc-daily-close-ready") pendingForce = { scope, db: dbRef.current };
      if (recoveryBlocksWork(desktopRecoveryRef.current) || stopped || running || !dbRef.current || status.platform !== "windows" || !["director", "hq"].includes(actor?.role)
        || !isPairedWorkspaceAuthorized(status) || !pairedActorMatchesStatus(actor, status)) return;
      running = true;
      let refreshNeeded = true, verificationDisplay = null;
      try {
        const local = businessContext(actor), db = dbRef.current;
        // Collect/delegate exact approved closes with the local PIN session.
        // Optional central human login/news must not gate unattended custody.
        const custody = await reconcileDailyCloseCustody(db, bundleContext(actor), createBusinessNativeExchange(() => pairedHubRef.current));
        // A no-work pass must not trigger another server-backed screen read.
        // Unknown/partial custody results and failed work still refresh safely.
        refreshNeeded = custody !== null && !["delivered", "awaitingAuthority", "queued", "held"].every(key => custody?.[key] === 0);
        local.assertCurrent();
        const deferred = pendingForce, force = deferred !== null;
        // Keep local custody and in-flight acknowledgements intact. Optional
        // central work waits for the next normal cycle while a user connects.
        if (businessForegroundRef.current.size) return;
        if (stopped || !await needsBusinessAutomationConnection(db, local, { force })) return;
        local.assertCurrent();
        if (stopped || businessForegroundRef.current.size) return;
        const shouldDefer = () => stopped || businessForegroundRef.current.size > 0;
        const { context, exchange } = await businessSession(actor, { priority: "background", shouldDefer });
        local.assertCurrent();
        if (stopped || businessForegroundRef.current.size) return;
        try {
          const result = await runBusinessAutomation(db, context, exchange, { force, shouldDefer });
          if (pendingForce === deferred) pendingForce = null;
          context.assertCurrent?.(); local.assertCurrent();
          if (["disabled", "not_due"].includes(result?.status)) {
            verificationDisplay = businessVerificationDisplay(context, result.financialCopies);
            refreshNeeded ||= !verificationDisplay;
          } else refreshNeeded = true;
        } catch (error) {
          if (error.code !== "HQ_BACKGROUND_DEFERRED" || error.businessWorkChanged === true) refreshNeeded = true;
          throw error;
        }
      }
      catch { /* Optional HQ delivery never blocks local work or erases the queue. */ }
      finally {
        running = false;
        if (!stopped && refreshNeeded) window.dispatchEvent(new Event("bc-business-updated"));
        else if (!stopped && verificationDisplay) window.dispatchEvent(new CustomEvent("bc-business-verified", { detail: verificationDisplay }));
      }
    };
    const visible = () => { if (document.visibilityState === "visible") void run(); };
    const timer = setInterval(run, 60000); window.addEventListener("online", run); window.addEventListener("bc-business-automation", run); document.addEventListener("visibilitychange", visible);
    window.addEventListener("bc-daily-close-ready", run);
    void run();
    return () => { stopped = true; clearInterval(timer); window.removeEventListener("online", run); window.removeEventListener("bc-business-automation", run); window.removeEventListener("bc-daily-close-ready", run); document.removeEventListener("visibilitychange", visible); };
  }, [businessSession, businessContext, bundleContext, state.ready, state.pairedHub.actorId]);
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
  const saveProgramBundle = useCallback((input, actor) => {
    const baseContext = bundleContext(actor);
    return storageEditsRef.current.submit('bundle', { args: [input], deviceId: deviceIdRef.current }, actor,
      () => runWithBusinessWorkEntitlement(baseContext, context => writeBundle(dbRef.current, input, context)));
  }, [bundleContext, runWithBusinessWorkEntitlement]);
  const registerBundlePurchase = useCallback(async (input, actor) => {
    const baseContext = bundleContext(actor);
    const result = await storageEditsRef.current.submit('bundle-purchase', { args: [input], deviceId: deviceIdRef.current }, actor,
      () => runWithBusinessWorkEntitlement(baseContext, context => writeBundlePurchase(dbRef.current, input, context)));
    await refresh();
    scheduleBenefitSyncRef.current?.(input.customerId);
    return result;
  }, [bundleContext, refresh, runWithBusinessWorkEntitlement]);
  const exchangeBundlePurchase = useCallback(async (input, actor) => {
    const saved = await storageEditsRef.current.submit('bundle-exchange', { args: [input], deviceId: deviceIdRef.current }, actor, async () => {
    const context = bundleContext(actor);
    const loaded = await readBundles(dbRef.current, context);
    const purchase = loaded.purchases.find(p => p.id === input.purchaseId);
    const workspace = benefitWorkspaceFactoryRef.current?.();
    const benefitWrite = workspace && purchase ? await workspace.prepareWrite(purchase.customerId) : undefined;
    return runWithBusinessWorkEntitlement({ ...context, benefitWrite }, workContext => writeBundleExchange(dbRef.current, input, workContext), { preferCurrentProof: true });
    });
    await refresh(); scheduleBenefitSyncRef.current?.(saved.purchase.customerId);
    return saved;
  }, [bundleContext, refresh, runWithBusinessWorkEntitlement]);
  const saveAppointment = useCallback(async (input, actor) => {
    const baseContext = appointmentContext(actor);
    const saved = await storageEditsRef.current.submit('appointment', { args: [input], deviceId: deviceIdRef.current }, actor,
      () => runWithBusinessWorkEntitlement(baseContext, context => writeAppointment(dbRef.current, input, context), { preferCurrentProof: true }));
    void syncAppointments(actor); return saved;
  }, [appointmentContext, syncAppointments, runWithBusinessWorkEntitlement]);
  const saveAppointmentSettings = useCallback(async (input, actor) => {
    const saved = await storageEditsRef.current.submit('appointment-settings', { args: [input], deviceId: deviceIdRef.current }, actor,
      () => writeAppointmentSettings(dbRef.current, input, appointmentContext(actor)));
    window.dispatchEvent(new Event('bc-appointments-updated'));
    void syncAppointments(actor); return saved;
  }, [appointmentContext, syncAppointments]);

  const openBookingInbox = useCallback(actor => {
    if (!STORE_DEVELOPMENT_DISTRIBUTION) return null;
    const context = appointmentContext(actor);
    return createBookingClient({context,getStatus:()=>pairedHubRef.current,
      local:request => bookingInboxQuery(dbRef.current,request,context),
      save:input => saveAppointment(input,actor)});
  }, [appointmentContext,saveAppointment]);

  const saveIntake = useCallback(async (form, actor = null, { voiceIntakeDraftId = null, customerId = null, customerBasis, appointmentSelection = null, intakeRequestId = null, receivedIntake = null } = {}) => {
    if (voiceIntakeDraftId != null) assertCurrentVoiceBindActor(actor);
    const context = appointmentContext(actor); context.assertCurrent();
    let bundle;
    const sourceOptions = receivedIntake ? { receivedIntake } : {};
    try { bundle = await storageEditsRef.current.submit('intake', { args: [form], deviceId: deviceIdRef.current, voiceIntakeDraftId, customerBasis, customerId, appointmentSelection, intakeRequestId, ...sourceOptions }, actor, () => runWithBusinessWorkEntitlement(context, workContext => saveStoredIntake(dbRef.current, form, {
      ...workContext,
      deviceId: deviceIdRef.current,
      voiceIntakeDraftId, customerId, storageBasis: customerBasis, appointmentSelection, intakeRequestId, ...sourceOptions,
      ...(receivedIntake ? { readSelfIntakeSource: id => createCustomerSignatureClient({getStatus:()=>pairedHubRef.current}).readIntake(id) } : {}),
    }))); } catch (error) { if (error.code === "APPOINTMENT_ALREADY_LINKED") await refresh(); throw error; }
    context.assertCurrent();
    await refresh();
    scheduleProgramSync(actor, { customerId: bundle.customer.id });
    return bundle;
  }, [appointmentContext, assertCurrentVoiceBindActor, refresh, scheduleProgramSync, runWithBusinessWorkEntitlement]);

  const getVoiceBindIntent = useCallback((draftId, actor) => {
    assertCurrentVoiceBindActor(actor);
    return getStoredVoiceBindIntent(dbRef.current, draftId, {
      actorId: actor?.id,
      storeId: actor?.storeId,
    });
  }, [assertCurrentVoiceBindActor]);

  const listPendingVoiceBindIntents = useCallback((actor) => {
    assertCurrentVoiceBindActor(actor);
    return listStoredPendingVoiceBindIntents(dbRef.current, {
      actorId: actor?.id,
      storeId: actor?.storeId,
    });
  }, [assertCurrentVoiceBindActor]);

  const markVoiceBindIntentCompleted = useCallback((input, actor) => {
    assertCurrentVoiceBindActor(actor);
    return markStoredVoiceBindIntentCompleted(dbRef.current, input, { actor });
  }, [assertCurrentVoiceBindActor]);

  const createSyntheticSyncCustomer = useCallback(async (_input = {}, actor = null) => {
    if (cloudConnectionRef.current.available) throw new Error("고객 기록 연동 시험은 로컬 PC 연결에서만 제공합니다.");
    if (!actor?.authenticated || (pairedHubRef.current.nativeAvailable
      && (!isPairedWorkspaceAuthorized(pairedHubRef.current) || !pairedActorMatchesStatus(actor, pairedHubRef.current)))) {
      throw new Error("직원 로그인 후 연동 시험 고객을 만들어주세요.");
    }
    const bundle = await createStoredSyntheticSyncCustomer(dbRef.current, {
      name: `연동 시험 고객 ${new Date().toLocaleTimeString("ko-KR", { hour12: false })}`,
    }, { actor, deviceId: deviceIdRef.current });
    await refresh();
    scheduleProgramSync(actor, { customerId: bundle.customer.id });
    return bundle;
  }, [refresh, scheduleProgramSync]);

  const resolveCustomerWorkspaceConflict = useCallback(async (input, actor) => {
    const profile = pairedHubRef.current;
    const deviceId = deviceIdRef.current;
    const db = dbRef.current;
    const coordinator = pairedSessionCoordinatorRef.current;
    const generation = coordinator.currentGeneration();
    const assertCurrentSession = () => {
      const current = pairedHubRef.current;
      if (!actor?.authenticated || !db || db !== dbRef.current || deviceId !== deviceIdRef.current
        || !coordinator.isCurrent(generation)
        || (profile.nativeAvailable && (!isSamePairedProfile(profile, current)
          || !isPairedSessionAuthorized(current) || !pairedActorMatchesStatus(actor, current)
          || current.actorId !== actor.id))) {
        throw new Error("직원 또는 PC 연결 상태가 바뀌었습니다. 다시 로그인해 비교해주세요. 양쪽 원본은 보관됩니다.");
      }
    };
    assertCurrentSession();
    const result = await resolveStoredWorkspaceConflict(db, input, {
      actor, deviceId,
      authorizeEditResources: async (resources) => {
        assertCurrentSession();
        if (!profile.nativeAvailable || resources.realmId !== profile.realmId
          || resources.deviceId !== deviceId || resources.staffId !== actor.id) {
          throw new Error("PC에서 기록 수정 가능 여부를 확인하지 못했습니다. 원본을 보관하고 연결 후 다시 시도해주세요.");
        }
        return authorizeWorkspaceResolutionEdits(resources, {
          request: (request) => pairedHubClient.editSession(request), assertCurrentSession,
        });
      },
      assertCurrentSession,
    });
    await refresh();
    if (coordinator.isCurrent(generation)) scheduleProgramSync(actor);
    return result;
  }, [refresh, scheduleProgramSync]);

  const saveProgram = useCallback(async (program, actor = null) => {
    const draft = pairedHubRef.current.nativeAvailable && !cloudConnectionRef.current.available
      ? { ...program, synthetic: true } : program;
    const programBasis = snapshotRef.current.programs.find(p => p.id === draft.id)?.revision ?? 0;
    const saved = await storageEditsRef.current.submit('program', { args: [draft], deviceId: deviceIdRef.current, programBasis }, actor,
      () => runWithBusinessWorkEntitlement(appointmentContext(actor), context => saveStoredProgram(dbRef.current, draft, context), { preferCurrentProof: true }));
    await refresh();
    scheduleProgramSync(actor);
    return saved;
  }, [refresh, scheduleProgramSync, appointmentContext, runWithBusinessWorkEntitlement]);

  const enrolDemoCustomers = useCallback(async (input, actor) => {
    if (cloudConnectionRef.current.available || !isPairedSessionAuthorized(pairedHubRef.current)
      || pairedHubRef.current.actorId !== actor?.id) throw new Error("현재 PC에 직원 로그인 후 다시 확인해주세요.");
    const result = await enrolExistingDemoCustomers(dbRef.current, input, { actor, deviceId: deviceIdRef.current });
    await refresh();
    scheduleProgramSync(actor);
    return result;
  }, [refresh, scheduleProgramSync]);

  const setTestCustomerListArchive = useCallback(async (input, actor) => {
    const context = appointmentContext(actor);
    const result = await setStoredTestCustomerListArchive(dbRef.current, input, { ...context, deviceId: deviceIdRef.current });
    await refresh();
    scheduleProgramSync(actor);
    return result;
  }, [refresh, scheduleProgramSync, appointmentContext]);

  const resolveProgramSyncConflict = useCallback(async (input, actor) => {
    const profile = pairedHubRef.current;
    const db = dbRef.current, deviceId = deviceIdRef.current;
    const coordinator = pairedSessionCoordinatorRef.current, generation = coordinator.currentGeneration();
    const assertCurrentActor = () => {
      const current = pairedHubRef.current;
      if (!actor?.authenticated || !db || db !== dbRef.current || deviceId !== deviceIdRef.current
        || !coordinator.isCurrent(generation)
        || (profile.nativeAvailable && (!isSamePairedProfile(profile, current)
          || !isPairedSyncRequestAuthorized(current) || !pairedActorMatchesStatus(actor, current)))) {
        throw Object.assign(new Error("현재 직원과 PC 연결 정보를 다시 확인해주세요. 기존 기록은 보관됩니다."), { code: "AUTH_REQUIRED" });
      }
    };
    assertCurrentActor();
    let result;
    try { result = await resolveStoredProgramConflict(db, input, { actor, deviceId, assertCurrentActor }); }
    catch (error) {
      if (db === dbRef.current && coordinator.isCurrent(generation)) await refresh().catch(() => undefined);
      throw error;
    }
    await refresh();
    if (coordinator.isCurrent(generation)) scheduleProgramSync(actor);
    return result;
  }, [refresh, scheduleProgramSync]);

  const deleteProgram = useCallback(async (id, actor = null) => {
    const programBasis = snapshotRef.current.programs.find(p => p.id === id)?.revision ?? 0;
    const deleted = await storageEditsRef.current.submit('program-delete', { args: [id], deviceId: deviceIdRef.current, programBasis }, actor,
      () => runWithBusinessWorkEntitlement(appointmentContext(actor), context => deleteStoredProgram(dbRef.current, id, context), { preferCurrentProof: true }));
    await refresh();
    scheduleProgramSync(actor);
    return deleted;
  }, [refresh, scheduleProgramSync, appointmentContext, runWithBusinessWorkEntitlement]);

  const saveSettings = useCallback(async (settingsPatch, actor = null) => {
    if (pairedHubRef.current.nativeAvailable && changesCentralSettings(settingsPatch, state.settings)) {
      assertPairedCentralManagement(pairedHubRef.current, actor);
    }
    const saved = await saveStoredSettings(dbRef.current, settingsPatch, { actor, deviceId: deviceIdRef.current });
    await refresh();
    return saved;
  }, [refresh, state.settings]);

  const saveSalesProposal = useCallback(async (input, actor) => {
    const saved = await storageEditsRef.current.submit('sale-proposal', { args: [input], deviceId: deviceIdRef.current }, actor, () => runWithBusinessWorkEntitlement(appointmentContext(actor), context => saveStoredSalesProposal(dbRef.current, input, context), { preferCurrentProof: true }));
    await refresh();
    return saved;
  }, [refresh, appointmentContext, runWithBusinessWorkEntitlement]);

  const assertLocalCanonicalWriteActor = useCallback((actor) => {
    const paired = pairedHubRef.current;
    if (!isLocalOperationMode(paired)) return;
    if (!getLocalCanonicalAvailability(paired, { deviceId: deviceIdRef.current }).available
      || !pairedActorMatchesStatus(actor, paired)) {
      throw Object.assign(new Error("현재 기기의 로컬 직원 인증을 다시 확인해주세요. 기존 기록은 그대로 보관됩니다."), {
        code: "LOCAL_AUTH_REQUIRED",
      });
    }
  }, []);

  const customerVisitGroupContext = useCallback(actor => {
    const context = bundleContext(actor);
    return { ...context, edition: APP_EDITION, assertCurrent: () => {
      context.assertCurrent();
      assertLocalCanonicalWriteActor(actor);
      const current = latestProgramSyncActorRef.current;
      if (!snapshotRef.current.ready || current?.authenticated !== true
        || ['id', 'storeId', 'role', 'authGrantId'].some(key => actor?.[key] !== current?.[key]))
        throw new Error('현재 매장 직원 로그인을 다시 확인해 주세요.');
    } };
  }, [bundleContext, assertLocalCanonicalWriteActor]);

  const listCustomerVisitGroups = useCallback((customerId, actor) =>
    listStoredCustomerVisitGroups(dbRef.current, customerId, customerVisitGroupContext(actor)), [customerVisitGroupContext]);

  const writeCustomerVisitGroup = useCallback(async (input, actor) => {
    const db = dbRef.current;
    const result = await writeStoredCustomerVisitGroup(db, input, customerVisitGroupContext(actor));
    publishWorkspaceChange('visit-groups', db.name);
    return result;
  }, [customerVisitGroupContext]);

  const subscribeCustomerVisitGroups = useCallback(notify => subscribeWorkspaceChanges(({ kind, database }) => {
    if (database === dbRef.current?.name && kind === 'visit-groups') notify();
  }), []);

  const saveCustomerBasic = useCallback(async (input, actor) => {
    const context = appointmentContext(actor);
    const identity = { id: actor?.id, storeId: actor?.storeId, role: actor?.role, authGrantId: actor?.authGrantId };
    const assertCurrent = () => {
      context.assertCurrent(); assertLocalCanonicalWriteActor(actor);
      const current = latestProgramSyncActorRef.current;
      if (APP_EDITION !== "store" || current?.authenticated !== true || Object.keys(identity).some(key => identity[key] !== current?.[key])) {
        throw Object.assign(new Error("현재 매장 직원 로그인을 다시 확인해주세요. 입력 내용은 유지됩니다."), { code: "AUTH" });
      }
    };
    assertCurrent();
    const saved = await storageEditsRef.current.submit('customer-basic', { args: [input], deviceId: deviceIdRef.current }, actor,
      () => runWithBusinessWorkEntitlement({ ...context, assertCurrent,readSelfIntakeSource:id=>createCustomerSignatureClient({getStatus:()=>pairedHubRef.current}).readIntake(id) }, workContext => saveStoredCustomerBasic(dbRef.current, input, workContext)));
    assertCurrent();
    if (saved.status === "created") { await refresh(); assertCurrent(); scheduleProgramSync(actor, { customerId: saved.customer.id }); }
    return saved;
  }, [appointmentContext, assertLocalCanonicalWriteActor, refresh, scheduleProgramSync, runWithBusinessWorkEntitlement]);


  const customerDataRequestContext = useCallback((actor) => {
    const context = appointmentContext(actor);
    const identity = { id: actor?.id, storeId: actor?.storeId, role: actor?.role, authGrantId: actor?.authGrantId };
    const assertCurrent = () => {
      context.assertCurrent(); assertLocalCanonicalWriteActor(actor);
      const current = latestProgramSyncActorRef.current;
      if (APP_EDITION !== "store" || current?.authenticated !== true || Object.keys(identity).some(key => identity[key] !== current?.[key])) {
        throw Object.assign(new Error("현재 매장관리자 로그인을 다시 확인해주세요."), { code: "AUTH" });
      }
    };
    assertCurrent();
    return { ...context, actor, deviceId: deviceIdRef.current, assertCurrent };
  }, [appointmentContext, assertLocalCanonicalWriteActor]);

  const saveCustomerRegions = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const saved = await storageEditsRef.current.submit('customer-regions', { args: [input], deviceId: deviceIdRef.current }, actor,
      () => saveStoredCustomerRegions(dbRef.current, input, context));
    context.assertCurrent(); await refresh(); context.assertCurrent();
    scheduleProgramSync(actor, { customerId: saved.id });
    return saved;
  }, [customerDataRequestContext, refresh, scheduleProgramSync]);
  const readSelfIntakeCustomerRegistration=useCallback(async(source,actor)=>readStoredSelfIntakeCustomerRegistration(dbRef.current,source,customerDataRequestContext(actor)),[customerDataRequestContext]);

  const readCashLedger = useCallback(async (actor, selection = null) => {
    const context = customerDataRequestContext(actor), db = dbRef.current;
    const [ledger, settlements] = await Promise.all([
      loadCashLedger(db, context, selection),
      selection === null ? loadCustomerSettlementCharges(db, context) : Promise.resolve(null),
    ]);
    context.assertCurrent();
    return settlements ? { ...ledger, settlementCharges: settlements.charges } : ledger;
  }, [customerDataRequestContext]);
  const readCustomerSettlement = useCallback(async (customerId, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await loadCustomerSettlement(dbRef.current, { customerId }, context);
    context.assertCurrent(); return result;
  }, [customerDataRequestContext]);
  const recordCustomerSettlement = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await storageEditsRef.current.submit('customer-settlement', { args: [input], deviceId: deviceIdRef.current }, actor,
      () => runWithBusinessWorkEntitlement(context, workContext => saveCustomerSettlementEntry(dbRef.current, input, workContext), { preferCurrentProof: true }));
    context.assertCurrent(); return result;
  }, [customerDataRequestContext, runWithBusinessWorkEntitlement]);
  const cashSummarySession = useCallback(async actor => {
    const local = customerDataRequestContext(actor);
    const { context, exchange } = await businessSession(actor);
    local.assertCurrent();
    return { exchange, context: { ...context, ...local, centralBusiness: context.centralBusiness,
      assertCurrent() { local.assertCurrent(); context.assertCurrent(); } } };
  }, [customerDataRequestContext, businessSession]);
  const previewCashSummaryTransfer = useCallback((date, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await cashSummarySession(actor);
    return previewCashSummary(dbRef.current, date, context, exchange);
  }), [cashSummarySession, withBusinessForeground]);
  const sendCashSummaryTransfer = useCallback((prepared, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await cashSummarySession(actor), db = dbRef.current;
    return withDesktopWorkspaceLock(db.name, 'cash-summary', () => sendCashSummary(db, prepared, context, exchange));
  }), [cashSummarySession, withBusinessForeground]);
  const readHeadquartersCashSummaries = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor);
    return readCentralCashSummaries(input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const manageTossConnection = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor);
    return exchangeTossConnection(input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const recordCashLedger = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await storageEditsRef.current.submit('cash-ledger', { args: [input], deviceId: deviceIdRef.current }, actor,
      () => runWithBusinessWorkEntitlement(context, workContext => saveCashLedgerEntry(dbRef.current, input, workContext), { preferCurrentProof: true }));
    context.assertCurrent(); return result;
  }, [customerDataRequestContext, runWithBusinessWorkEntitlement]);
  const readTossReceiptInbox = useCallback(async actor => {
    const context = customerDataRequestContext(actor), db = dbRef.current;
    const [inbox, ledger] = await Promise.all([loadTossReceiptInbox(db, context), loadCashLedger(db, context)]);
    context.assertCurrent(); return { inbox, entries: ledger.entries };
  }, [customerDataRequestContext]);
  const syncTossReceiptInbox = useCallback((input, actor) => withBusinessForeground(async () => {
    const local = customerDataRequestContext(actor), db = dbRef.current;
    const { context, exchange } = await businessSession(actor);
    local.assertCurrent();
    const request = input?.refresh === true
      ? { action: 'toss.receipts.refresh', storeId: actor.storeId, from: input.from, to: input.to }
      : { action: 'toss.receipts.list', storeId: actor.storeId };
    const received = await exchange(request);
    const current = { ...context, ...local, centralBusiness: context.centralBusiness,
      assertCurrent() { local.assertCurrent(); context.assertCurrent(); } };
    current.assertCurrent();
    const inbox = await receiveTossReceiptInbox(db, received, current);
    const ledger = await loadCashLedger(db, current); return { inbox, entries: ledger.entries };
  }), [customerDataRequestContext, businessSession, withBusinessForeground]);
  const applyTossReceipt = useCallback((input, actor) => {
    const context = customerDataRequestContext(actor), db = dbRef.current;
    return withDesktopWorkspaceLock(db.name, 'toss-receipts', () => postTossReceipt(db, input, context, command => recordCashLedger(command, actor)));
  }, [customerDataRequestContext, recordCashLedger]);

  const readTossLiveComparison = useCallback(async actor => {
    const local = customerDataRequestContext(actor), business = businessContext(actor), hub = pairedHubRef.current;
    const assertCurrent = () => { local.assertCurrent(); business.assertCurrent(); };
    const context = await prepareTossLiveComparisonReadContext({ ...local, assertCurrent },
      hub.nativeAvailable && hub.platform === 'windows' ? createBusinessNativeExchange(() => pairedHubRef.current, { assertCurrent }) : null, hub.deviceId);
    const comparison = await loadTossLiveComparison(dbRef.current, context);
    context.assertCurrent(); return { comparison };
  }, [customerDataRequestContext, businessContext]);
  const syncTossLiveComparison = useCallback((input, actor) => withBusinessForeground(async () => {
    const local = customerDataRequestContext(actor), db = dbRef.current;
    const { context, exchange } = await businessSession(actor);
    local.assertCurrent();
    const request = input?.refresh === true
      ? { action: 'toss.comparison.refresh', storeId: actor.storeId, from: input.from, to: input.to }
      : { action: 'toss.comparison.list', storeId: actor.storeId };
    const received = await exchange(request);
    const current = { ...context, ...local, centralBusiness: context.centralBusiness,
      assertCurrent() { local.assertCurrent(); context.assertCurrent(); } };
    current.assertCurrent();
    return { comparison: await receiveTossLiveComparison(db, received, current) };
  }), [customerDataRequestContext, businessSession, withBusinessForeground]);

  const readTossLiveHistory = useCallback(async (input, actor) => {
    const local = customerDataRequestContext(actor), business = businessContext(actor), hub = pairedHubRef.current;
    const assertCurrent = () => { local.assertCurrent(); business.assertCurrent(); };
    const context = await prepareTossLiveComparisonReadContext({ ...local, assertCurrent },
      hub.nativeAvailable && hub.platform === 'windows' ? createBusinessNativeExchange(() => pairedHubRef.current, { assertCurrent }) : null, hub.deviceId);
    const history = await loadTossLiveHistory(dbRef.current, context, input);
    const { links } = await loadTossLiveReceiptLinks(dbRef.current, context);
    context.assertCurrent(); return { history, links };
  }, [customerDataRequestContext, businessContext]);
  const syncTossLiveHistory = useCallback((input, actor) => withBusinessForeground(async () => {
    const local = customerDataRequestContext(actor), db = dbRef.current;
    const { context, exchange } = await businessSession(actor);
    local.assertCurrent();
    const request = input?.sync === true ? { action: 'toss.comparison.sync', storeId: actor.storeId }
      : { action: 'toss.comparison.history', storeId: actor.storeId, offset: input?.offset ?? 0, limit: input?.limit ?? 100,
        ...(Number.isSafeInteger(input?.expectedVersion) ? { expectedVersion: input.expectedVersion } : {}) };
    const received = await exchange(request);
    const current = { ...context, ...local, centralBusiness: context.centralBusiness,
      assertCurrent() { local.assertCurrent(); context.assertCurrent(); } };
    current.assertCurrent();
    const history = await receiveTossLiveHistory(db, received, current);
    const { links } = await loadTossLiveReceiptLinks(db, current);
    current.assertCurrent(); return { history, links };
  }), [customerDataRequestContext, businessSession, withBusinessForeground]);

  const applyTossLiveReceipt = useCallback(async (input, actor) => {
    const local = customerDataRequestContext(actor), business = businessContext(actor), hub = pairedHubRef.current, db = dbRef.current;
    const assertCurrent = () => { local.assertCurrent(); business.assertCurrent(); };
    const context = await prepareTossLiveComparisonReadContext({ ...local, assertCurrent },
      hub.nativeAvailable && hub.platform === 'windows' ? createBusinessNativeExchange(() => pairedHubRef.current, { assertCurrent }) : null, hub.deviceId);
    return withDesktopWorkspaceLock(db.name, 'toss-live-receipt', async () => {
      const result = await postTossLiveReceipt(db, input, context, command => recordCashLedger(command, actor));
      const { links } = await loadTossLiveReceiptLinks(db, context);
      context.assertCurrent(); return { ...result, links };
    });
  }, [customerDataRequestContext, businessContext, recordCashLedger]);

  const loadCustomerDataRequestTargets = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await loadStoredCustomerDataRequestTargets(dbRef.current, input, context);
    context.assertCurrent();
    return result;
  }, [customerDataRequestContext]);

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

  const loadCustomerRetentionLinks = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    let paperPolicyView = null;
    try { paperPolicyView = await readCustomerPaperPolicy(actor, true); }
    catch { context.assertCurrent(); /* A missing cached notice must remain unconfirmed. */ }
    context.assertCurrent();
    const result = await loadStoredCustomerRetentionLinks(dbRef.current, input, { ...context, paperPolicyView });
    context.assertCurrent(); return result;
  }, [customerDataRequestContext, readCustomerPaperPolicy]);

  const saveCustomerRetentionLink = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await saveStoredCustomerRetentionLink(dbRef.current, input, context);
    context.assertCurrent(); return result;
  }, [customerDataRequestContext]);

  const reconcileCustomerRetentionLinks = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await reconcileStoredCustomerRetentionLinks(dbRef.current, input, context);
    context.assertCurrent(); return result;
  }, [customerDataRequestContext]);

  const previewCustomerDataRequest = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await previewStoredCustomerDataRequest(dbRef.current, input, context);
    context.assertCurrent();
    return result;
  }, [customerDataRequestContext]);

  const submitCustomerDataRequest = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await submitStoredCustomerDataRequest(dbRef.current, input, context);
    context.assertCurrent();
    return result;
  }, [customerDataRequestContext]);

  const listCustomerDataRequests = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await listStoredCustomerDataRequests(dbRef.current, input, context);
    context.assertCurrent();
    return result;
  }, [customerDataRequestContext]);

  const deleteCustomerLocally = useCallback(async (input, actor, { cleanCustomerIntakes } = {}) => {
    const context = customerDataRequestContext(actor);
    const db = dbRef.current, getStatus = () => pairedHubRef.current;
    try {
      await deleteCustomerWithPcCopies(db, input, context, {
        cleanCustomerIntakes,
        deleteLocal: command => storageEditsRef.current.submit('customer-delete', { args: [command], deviceId: deviceIdRef.current }, actor,
          () => deleteStoredCustomerLocally(db, command, context)),
        ...(context.realmId ? { exchange: createCustomerDataRequestNativeExchange({ getStatus }),
          cleanNativeCopies: createCustomerDataRequestCopyCleaner({ getStatus }) } : {}),
      });
    } finally { publishWorkspaceChange('visit-groups', db?.name ?? null); context.assertCurrent(); await refresh(); context.assertCurrent(); }
    const requests = await listStoredCustomerDataRequests(dbRef.current, { customerId: input.customerId }, context);
    context.assertCurrent(); return requests.find(row => row.requestId === input.requestId);
  }, [customerDataRequestContext, refresh]);

  const reviewCustomerDataRequestExecution = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await reviewStoredCustomerDataRequestExecution(dbRef.current, input, context);
    context.assertCurrent();
    return result;
  }, [customerDataRequestContext]);

  const exchangeCustomerRequest = useCallback(async (input, actor, action) => {
    const context = customerDataRequestContext(actor), getStatus = () => pairedHubRef.current;
    const exchange = createCustomerDataRequestNativeExchange({ getStatus });
    const cleanNativeCopies = createCustomerDataRequestCopyCleaner({ getStatus });
    return runCustomerDataRequestExecutionWorkspace(dbRef.current, { ...input, action }, context, { exchange, cleanNativeCopies, refresh });
  }, [customerDataRequestContext, refresh]);
  const executeCustomerDataRequest = useCallback((input, actor) => exchangeCustomerRequest(input, actor, "process"), [exchangeCustomerRequest]);
  const refreshCustomerDataRequestExecution = useCallback((input, actor) => exchangeCustomerRequest(input, actor, "status"), [exchangeCustomerRequest]);
  const refreshCustomerDataRequestDeviceStatus = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    return refreshStoredCustomerDataRequestDeviceStatus(dbRef.current, input, context,
      createCustomerDataRequestNativeExchange({ getStatus: () => pairedHubRef.current }));
  }, [customerDataRequestContext]);
  const customerDataUseExchange = useCallback(async (input, actor) => {
    const context = customerDataRequestContext(actor);
    const result = await exchangeCustomerUseControl(dbRef.current, input, context, {
      exchange: (request, { expectedSyncProfile } = {}) => createCustomerDataRequestNativeExchange({ getStatus: () => {
        context.assertCurrent();
        const status = pairedHubRef.current;
        if (expectedSyncProfile && (status?.realmId !== expectedSyncProfile.realmId
          || status?.deviceId !== expectedSyncProfile.deviceId || status?.storeId !== actor.storeId)) {
          throw Object.assign(new Error("처음 확인한 PC 연결 대상이 바뀌었습니다. 원래 연결을 다시 확인해주세요."), { code: "CUSTOMER_USE_PROFILE_CHANGED" });
        }
        return status;
      } })(request), refresh,
    });
    context.assertCurrent();
    if (!result.localOnly) scheduleProgramSync(actor, { customerId: input.customerId });
    return result;
  }, [customerDataRequestContext, refresh, scheduleProgramSync]);

  const recordInternalSale = useCallback(async (input, actor) => {
    const saved = await storageEditsRef.current.submit('sale-record', { args: [input], deviceId: deviceIdRef.current }, actor, () => runWithBusinessWorkEntitlement(appointmentContext(actor), context => recordStoredInternalSale(dbRef.current, input, context), { preferCurrentProof: true }));
    await refresh();
    return saved;
  }, [refresh, appointmentContext, runWithBusinessWorkEntitlement]);

  const reverseInternalSale = useCallback(async (input, actor) => {
    const saved = await storageEditsRef.current.submit('sale-reverse', { args: [input], deviceId: deviceIdRef.current }, actor, () => runWithBusinessWorkEntitlement(appointmentContext(actor), context => reverseStoredInternalSale(dbRef.current, input, context), { preferCurrentProof: true }));
    await refresh();
    return saved;
  }, [refresh, appointmentContext, runWithBusinessWorkEntitlement]);

  const correctInternalSale = useCallback(async (input, actor) => {
    const saved = await storageEditsRef.current.submit('sale-correct', { args: [input], deviceId: deviceIdRef.current }, actor, () => runWithBusinessWorkEntitlement(appointmentContext(actor), context => correctStoredInternalSale(dbRef.current, input, context), { preferCurrentProof: true }));
    await refresh();
    return saved;
  }, [refresh, appointmentContext, runWithBusinessWorkEntitlement]);

  const offlineChartContext = useCallback(actor => {
    const context = appointmentContext(actor);
    const assertCurrent = () => {
      context.assertCurrent();
      if (!snapshotRef.current.ready || !actor || latestProgramSyncActorRef.current?.authGrantId !== actor.authGrantId
        || !mayReadOfflineCharts({ actor, status: pairedHubRef.current, presence: shopPrivacy.getSnapshot(),
          staff: staffDirectoryRef.current.find(row => row.id === actor.id), deviceId: deviceIdRef.current })) throw offlineDenied();
    };
    assertCurrent();
    return { actor, assertCurrent };
  }, [appointmentContext]);

  const saveChartSession = useCallback(async (customerId, chartDraft, actor = null, scoped = false) => {
    assertLocalCanonicalWriteActor(actor);
    const offline = scoped || needsOfflineStaffCharts(pairedHubRef.current, shopPrivacy.getSnapshot());
    const limited = offline ? offlineChartContext(actor) : null;
    if (limited) assertOfflineRecord(await readOfflineCharts(dbRef.current, limited, customerId), chartDraft);
    const origin = pairedHubRef.current.platform === 'android' ? 'mobile' : 'pc';
    const sessions = snapshotRef.current.chartSessions.filter(row => !row.deletedAt && row.customerId === customerId).sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const lifecycleRecord = Object.hasOwn(chartDraft, 'lifecycleAction')
      ? await getOne(dbRef.current, STORE_NAMES.chartSessions, chartDraft.recordId, { includeDeleted: true }) : null;
    const base = Object.hasOwn(chartDraft, 'lifecycleAction')
      ? lifecycleRecord?.customerId === customerId ? lifecycleRecord : null
      : chartDraft.document ? sessions.find(row => row.id === chartDraft.recordId) : findChartSessionForDraft(sessions, customerId, chartDraft);
    const chartBasis = { id: base?.id ?? null, revision: base?.revision ?? 0 };
    const context = { ...appointmentContext(actor), actor, deviceId: deviceIdRef.current, origin: pairedHubRef.current.platform === 'android' ? 'mobile' : 'pc' };
    const saved = await storageEditsRef.current.submit('chart', { args: [customerId, chartDraft], deviceId: deviceIdRef.current, origin, chartBasis }, actor,
      () => runWithBusinessWorkEntitlement(context, async workContext => {
        // A native entitlement request can yield to a reassignment, revocation or lock.
        if (limited || needsOfflineStaffCharts(pairedHubRef.current, shopPrivacy.getSnapshot())) {
          const scope = await readOfflineCharts(dbRef.current, limited ?? offlineChartContext(actor), customerId);
          assertOfflineRecord(scope, chartDraft);
        }
        return upsertLatestChartSession(dbRef.current, customerId, chartDraft, workContext);
      }));
    await refresh();
    scheduleProgramSync(actor, { customerId });
    return saved;
  }, [assertLocalCanonicalWriteActor, refresh, scheduleProgramSync, appointmentContext, runWithBusinessWorkEntitlement, offlineChartContext]);

  const offlineWriteTail = useRef(Promise.resolve());
  const offlineCharts = useMemo(() => ({
    read: async (actor, customerId = null) => {
      const context = offlineChartContext(actor);
      await offlineWriteTail.current;
      return readOfflineCharts(dbRef.current, context, customerId);
    },
    checkpoint: (actor, customerId, record, draft) => {
      const access = offlineChartContext(actor);
      // IndexedDB orders overlapping read/write transactions at creation.
      // Start this one now so the auth check and the edit are inseparable.
      const write = checkpointOfflineChart(dbRef.current, access, customerId, record, draft);
      offlineWriteTail.current = write.catch(() => {});
      return write;
    },
    save: (actor, customerId, draft) => saveChartSession(customerId, draft, actor, true),
  }), [offlineChartContext, saveChartSession]);

  const chartNotebook = useMemo(() => ({
    loadTrash: async (customerId, actor) => {
      assertLocalCanonicalWriteActor(actor);
      if (needsOfflineStaffCharts(pairedHubRef.current, shopPrivacy.getSnapshot())) return [];
      return loadChartTrash(dbRef.current, customerId, { actor });
    },
    load: (customerId, actor, scope = 'drafts') => {
      assertLocalCanonicalWriteActor(actor);
      if (needsOfflineStaffCharts(pairedHubRef.current, shopPrivacy.getSnapshot())) throw offlineDenied();
      return loadChartNotebook(dbRef.current, { customerId, actor, scope, realmId: pairedHubRef.current.realmId ?? 'local', deviceId: deviceIdRef.current, windowId: workWindow.label });
    },
    save: (customerId, actor, value, scope = 'drafts') => {
      assertLocalCanonicalWriteActor(actor);
      if (needsOfflineStaffCharts(pairedHubRef.current, shopPrivacy.getSnapshot())) throw offlineDenied();
      const context = { customerId, scope, realmId: pairedHubRef.current.realmId ?? 'local', deviceId: deviceIdRef.current, windowId: workWindow.label };
      // Preferences and the private caption review use their own local notebook keys.
      if (scope !== 'drafts') return saveChartNotebook(dbRef.current, { ...context, actor }, value);
      return storageEditsRef.current.submit('chart-draft', { args: [context, value], deviceId: deviceIdRef.current }, actor,
        () => saveChartNotebook(dbRef.current, { ...context, actor }, value));
    },
  }), [assertLocalCanonicalWriteActor]);

  const upsertCareRecord = useCallback(async (customerId, visitId, draft, actor = null) => {
    assertLocalCanonicalWriteActor(actor);
    const base = snapshotRef.current.careRecords.find(row => !row.deletedAt && row.visitId === visitId && row.customerId === customerId);
    const careBasis = { id: base?.id ?? null, revision: base?.revision ?? 0 };
    const context = { ...appointmentContext(actor), actor, deviceId: deviceIdRef.current };
    const saved = await storageEditsRef.current.submit('care', { args: [customerId, visitId, draft], deviceId: deviceIdRef.current, careBasis }, actor,
      () => runWithBusinessWorkEntitlement(context, workContext => upsertStoredCareRecord(dbRef.current, customerId, visitId, draft, workContext)));
    await refresh();
    scheduleProgramSync(actor, { customerId });
    return saved;
  }, [assertLocalCanonicalWriteActor, refresh, scheduleProgramSync, appointmentContext, runWithBusinessWorkEntitlement]);

  const completeCareRecord = useCallback(async (customerId, visitId, draft, actor = null) => {
    assertLocalCanonicalWriteActor(actor);
    const base = snapshotRef.current.careRecords.find(row => !row.deletedAt && row.visitId === visitId && row.customerId === customerId);
    const careBasis = { id: base?.id ?? null, revision: base?.revision ?? 0 };
    const context = { ...appointmentContext(actor), actor, deviceId: deviceIdRef.current };
    const saved = await storageEditsRef.current.submit('care-complete', { args: [customerId, visitId, draft], deviceId: deviceIdRef.current, careBasis }, actor,
      () => runWithBusinessWorkEntitlement(context, workContext => completeStoredCareRecord(dbRef.current, customerId, visitId, draft, workContext)));
    await refresh();
    scheduleProgramSync(actor, { customerId });
    return saved;
  }, [assertLocalCanonicalWriteActor, refresh, scheduleProgramSync, appointmentContext, runWithBusinessWorkEntitlement]);

  const confirmVoiceSummary = useCallback(async (input, actor) => {
    if (pairedHubRef.current.nativeAvailable
      && (!isPairedWorkspaceAuthorized(pairedHubRef.current) || !pairedActorMatchesStatus(actor, pairedHubRef.current))) {
      throw Object.assign(new Error("현재 직원 로그인과 녹음 귀속을 다시 확인해주세요."), { code: "AUTH_REQUIRED" });
    }
    const base = snapshotRef.current.careRecords.find(row => !row.deletedAt && row.visitId === input.scope?.visitId && row.customerId === input.scope?.customerId);
    const staged = { ...input, expectedRecordRevision: input.expectedRecordRevision ?? base?.revision ?? 0 };
    const applied = await storageEditsRef.current.submit('voice-summary', { args: [staged], deviceId: deviceIdRef.current }, actor, () => confirmStoredVoiceSummary(dbRef.current, input, {
      actor,
      deviceId: deviceIdRef.current,
    }));
    await refresh();
    scheduleProgramSync(actor);
    return applied;
  }, [refresh, scheduleProgramSync]);

  const applyPairedHubProfile = useCallback(async (paired, { generation = pairedSessionCoordinatorRef.current.begin() } = {}) => {
    const assertCurrent = () => {
      if (!pairedSessionCoordinatorRef.current.isCurrent(generation)) throw Object.assign(new Error("기기 등록 확인 중 직원 상태가 바뀌었습니다."), { code: "AUTH_SUPERSEDED" });
    };
    assertCurrent();
    writePairedLogoutPending(false);
    pairedHubRef.current = paired;
    bindStaffDirectoryProfile(paired);
    if (paired.deviceId) deviceIdRef.current = paired.deviceId;
    if (dbRef.current && paired.realmId && paired.deviceId) {
      await configureStoredPairedSyntheticHub(dbRef.current, {
        realmId: paired.realmId,
        deviceId: paired.deviceId,
        authorityInstanceId: paired.authorityInstanceId, recoveryRegistrationId: paired.recoveryRegistrationId,
        hubState: "offline",
      });
    }
    assertCurrent();
    await refreshStaffDirectory({ source: paired.platform === "android" ? "local" : "hub" });
    assertCurrent();
    await refresh();
    assertCurrent();
    return paired;
  }, [refresh, refreshStaffDirectory, bindStaffDirectoryProfile]);

  const pairPairedHub = useCallback(async (input) => {
    const paired = await pairedHubClient.pair(input);
    return applyPairedHubProfile(paired);
  }, [applyPairedHubProfile]);

  const pairPairedHubFromQr = useCallback(async (input = {}) => {
    const paired = await pairedHubClient.pairFromQr(input);
    return applyPairedHubProfile(paired);
  }, [applyPairedHubProfile]);

  const pairPairedHubNearby = useCallback(async (input = {}) => {
    const paired = await pairedHubClient.pairNearby(input);
    return applyPairedHubProfile(paired);
  }, [applyPairedHubProfile]);

  const completePairedIdentityChange = useCallback(async (recover) => {
    const coordinator = pairedSessionCoordinatorRef.current;
    await coordinator.waitForLogout();
    if (pairedIdentityRecoveryRef.current || pairedHubRef.current.identityRecoveryInProgress) throw Object.assign(new Error("PC 등록을 확인 중입니다."), { code: "RECOVERY_IN_PROGRESS" });
    if (activeDeviceSyncCountRef.current > 0 || programSyncInFlightRef.current) throw Object.assign(new Error("진행 중인 전송이 끝난 뒤 복구해주세요."), { code: "SYNC_IN_PROGRESS" });
    if (pairedHubRef.current.unpairConfirmationPending || pairedHubRef.current.networkCleanupPending || pairedHubRef.current.logoutPending) {
      throw Object.assign(new Error("진행 중인 기기 상태 확인을 먼저 완료해주세요."), { code: "RECOVERY_IN_PROGRESS" });
    }
    const generation = coordinator.begin();
    const previous = pairedHubRef.current;
    latestProgramSyncActorRef.current = null;
    programSyncQueueRef.current.clear();
    const operation = runPairedIdentityRecovery({
      previous,
      isCurrent: () => coordinator.isCurrent(generation),
      recover,
      archive: async (paired) => {
        if (!dbRef.current) throw Object.assign(new Error("기기 기록 보관소를 다시 확인해주세요."), { code: "STORAGE_NOT_READY" });
        await configureStoredPairedSyntheticHub(dbRef.current, {
          realmId: paired.realmId, deviceId: paired.deviceId,
          authorityInstanceId: paired.authorityInstanceId, recoveryRegistrationId: paired.recoveryRegistrationId,
          hubState: "offline",
        });
      },
      commit: (paired) => {
        pairedHubRef.current = paired;
        bindStaffDirectoryProfile(paired);
        if (paired.deviceId) deviceIdRef.current = paired.deviceId;
        setState((current) => ({ ...current, pairedHub: paired }));
      },
    });
    pairedIdentityRecoveryRef.current = operation;
    try {
      const paired = await operation;
      if (coordinator.isCurrent(generation)) {
        await refreshStaffDirectory({ source: "local" });
        await refresh();
        if (coordinator.isCurrent(generation)) void refreshStaffDirectory({ source: "hub" }).catch(() => {});
      }
      return paired;
    } finally {
      if (pairedIdentityRecoveryRef.current === operation) pairedIdentityRecoveryRef.current = null;
    }
  }, [bindStaffDirectoryProfile, refresh, refreshStaffDirectory]);

  const reconnectPairedHubFromQr = useCallback((input = {}) => (
    completePairedIdentityChange(() => pairedHubClient.reconnectFromQr(input))
  ), [completePairedIdentityChange]);

  const lanPairedHubAction = useCallback(async (action, payload = {}) => {
    if (action !== "complete") return pairedHubClient.lanApproval(action, payload);
    // Native may change authority only while transfers are paused and the old
    // baselines are protected by the same recovery transaction as QR recovery.
    let result;
    const status = await completePairedIdentityChange(async () => {
      result = await pairedHubClient.lanApproval(action, payload);
      return result.status;
    });
    return { ...result, status };
  }, [completePairedIdentityChange]);

  const logoutStaff = useCallback(async ({ reason = "explicit_logout" } = {}) => {
    if (!PAIRED_LOGOUT_REASONS.has(reason)) {
      throw Object.assign(new Error("지원하지 않는 로그아웃 이유입니다."), { code: "INVALID_LOGOUT_REASON" });
    }
    await pairedIdentityRecoveryRef.current?.catch(() => null);
    const coordinator = pairedSessionCoordinatorRef.current;
    const existingLogout = coordinator.currentLogout();
    if (existingLogout) {
      if (reason !== "explicit_logout" || coordinator.currentLogoutReason() === "explicit_logout") return existingLogout;
      writePairedLogoutPending(true, "explicit_logout");
      return existingLogout.catch(() => null).then(() => logoutStaff({ reason: "explicit_logout" }));
    }
    latestProgramSyncActorRef.current = null;
    const generation = coordinator.begin();
    writePairedLogoutPending(true, reason);
    publishWorkspaceChange('auth');
    const current = pairedHubRef.current;
    const pending = {
      ...current,
      authenticated: false,
      localAuthenticated: false,
      actorId: null,
      actorRole: null,
      actorDisplayName: null, authorizationSource: null, masterStoreContext: null, masterIdentity: null,
      localActorId: null,
      localActorRole: null,
      localAuthorizationId: null,
      authMode: "none",
      reauthRequired: true,
      logoutPending: true,
    };
    pairedHubRef.current = pending;
    setState((snapshot) => ({ ...snapshot, pairedHub: pending }));

    const operation = (async () => {
      await pairedReconnectInFlightRef.current?.catch(() => null);
      if (current?.nativeAvailable && current?.paired) {
        try {
          const loggedOut = await pairedHubClient.logout({ reason });
          if (!coordinator.isCurrent(generation)) return pairedHubRef.current;
          if (readPairedLogoutPending() === reason) writePairedLogoutPending(false);
          const next = {
            ...pairedHubRef.current,
            ...loggedOut,
            paired: true,
            authenticated: false,
            localAuthenticated: false,
            actorId: null,
            actorRole: null,
            actorDisplayName: null, authorizationSource: null, masterStoreContext: null, masterIdentity: null,
            localActorId: null,
            localActorRole: null,
            localAuthorizationId: null,
            authMode: "none",
            reauthRequired: true,
            logoutPending: false,
            logoutError: null,
          };
          pairedHubRef.current = next;
          await refresh();
          return next;
        } catch (error) {
          if (!coordinator.isCurrent(generation)) throw error;
          const failed = { ...pending, logoutError: error };
          pairedHubRef.current = failed;
          setState((snapshot) => ({ ...snapshot, pairedHub: failed }));
          throw error;
        }
      }
      if (!coordinator.isCurrent(generation)) return pairedHubRef.current;
      writePairedLogoutPending(false);
      return { authenticated: false, logoutPending: false };
    })();
    return coordinator.trackLogout(operation, { reason });
  }, [refresh]);

  const disconnectPairedHub = useCallback(async ({ staffId, pin, reason }) => {
    await pairedIdentityRecoveryRef.current?.catch(() => null);
    const coordinator = pairedSessionCoordinatorRef.current;
    await coordinator.waitForLogout();
    const generation = coordinator.begin();
    const previous = pairedHubRef.current;
    const previousActor = latestProgramSyncActorRef.current;
    const pending = {
      ...previous,
      authenticated: false,
      localAuthenticated: false,
      actorId: null,
      actorRole: null,
      actorDisplayName: null, authorizationSource: null, masterStoreContext: null, masterIdentity: null,
      localActorId: null,
      localActorRole: null,
      localAuthorizationId: null,
      authMode: "none",
      reauthRequired: false,
      unpairConfirmationPending: true,
      profileState: "unpair_confirmation_pending",
      connectionState: "disconnected",
      networkConnected: false,
      unpairError: null,
    };
    latestProgramSyncActorRef.current = null;
    programSyncQueueRef.current.clear();
    pairedHubRef.current = pending;
    setState((snapshot) => ({ ...snapshot, pairedHub: pending }));
    await pairedReconnectInFlightRef.current?.catch(() => null);
    try {
      const disconnected = await pairedHubClient.unpair({ staffId, pin, reason });
      if (!coordinator.isCurrent(generation)) return pairedHubRef.current;
      latestProgramSyncActorRef.current = null;
      pairedHubRef.current = disconnected;
      await refresh();
      return disconnected;
    } catch (error) {
      if (!coordinator.isCurrent(generation)) throw error;
      const nativeStatus = await pairedHubClient.getStatus();
      if (!coordinator.isCurrent(generation)) throw error;
      const restored = { ...restorePairedSessionAfterUnpairFailure(previous, nativeStatus, error), restoreStaffSession: true };
      pairedHubRef.current = restored;
      latestProgramSyncActorRef.current = isPairedWorkspaceAuthorized(restored)
        && pairedActorMatchesStatus(previousActor, restored) ? previousActor : null;
      await refresh();
      throw error;
    }
  }, [refresh]);

  const resumeStaffSession = useCallback((actor) => {
    if (recoveryBlocksWork(desktopRecoveryRef.current)) return false;
    if (!actor?.id) return false;
    const pairedHub = pairedHubRef.current;
    if (pairedHub?.nativeAvailable === true
      && (!isPairedWorkspaceAuthorized(pairedHub) || !pairedActorMatchesStatus(actor, pairedHub))) return false;
    latestProgramSyncActorRef.current = actor;
    scheduleProgramSync(actor);
    scheduleBenefitSyncRef.current?.();
    scheduleAppointmentSyncRef.current?.();
    return true;
  }, [scheduleProgramSync]);

  const replayStorageEdits = useCallback(async (actor = latestProgramSyncActorRef.current) => {
    const result = await storageEditsRef.current.replay(actor);
    if (result.applied) { await refresh(); scheduleProgramSync(actor); scheduleBenefitSyncRef.current?.(); scheduleAppointmentSyncRef.current?.(); }
    return result;
  }, [refresh, scheduleProgramSync]);
  useEffect(() => {
    if (workWindow.secondary || !state.ready || state.pairedHub?.platform !== 'windows') return undefined;
    const retry = () => {
      const actor = latestProgramSyncActorRef.current;
      if (actor && document.visibilityState !== 'hidden') void replayStorageEdits(actor).catch(() => {});
    };
    retry(); const timer = setInterval(retry, 30000);
    window.addEventListener('focus', retry); window.addEventListener('online', retry);
    return () => { clearInterval(timer); window.removeEventListener('focus', retry); window.removeEventListener('online', retry); };
  }, [state.ready, state.pairedHub?.actorId, state.pairedHub?.platform, replayStorageEdits]);

  const refreshPairedHubStatus = useCallback(async ({ refreshData = true } = {}) => {
    if (pairedIdentityRecoveryRef.current) return pairedHubRef.current;
    const coordinator = pairedSessionCoordinatorRef.current;
    const generation = coordinator.currentGeneration();
    const incoming = applyLocalLogoutBoundary(await pairedHubClient.getStatus(), readPairedLogoutPending());
    if (!coordinator.isCurrent(generation)) return pairedHubRef.current;
    const status = mergePairedStatusRefresh(pairedHubRef.current, incoming);
    const previousActor = latestProgramSyncActorRef.current;
    if (previousActor && (!isPairedWorkspaceAuthorized(status) || !pairedActorMatchesStatus(previousActor, status))) {
      coordinator.begin(); latestProgramSyncActorRef.current = null; programSyncQueueRef.current.clear();
    }
    pairedHubRef.current = status;
    if (status.nativeAvailable && status.deviceId) deviceIdRef.current = status.deviceId;
    if (refreshData) await refresh();
    else setState(snapshot => ({ ...snapshot, pairedHub: status }));
    return status;
  }, [refresh]);

  useEffect(() => {
    if (workWindow.secondary) return;
    let stopped = false, checking = false;
    const recoverWhenAvailable = async () => {
      if (checking || document.visibilityState === "hidden") return;
      checking = true;
      try {
        const status = pairedHubRef.current;
        if (status.platform === "android" && status.paired && !status.customerHandoffActive) {
          // Rediscover the active transport before trusting the cached Wi-Fi status.
          await refreshPairedHubStatus({ refreshData: false });
        }
        if (!stopped) await recoverPairedHubConnection({ reason: "resume_or_online" });
      } catch { /* Keep the paired profile available for the next check. */ }
      finally { checking = false; }
    };
    const interval = window.setInterval(recoverWhenAvailable, 60_000);
    window.addEventListener("online", recoverWhenAvailable);
    document.addEventListener("visibilitychange", recoverWhenAvailable);
    return () => {
      stopped = true;
      window.clearInterval(interval);
      window.removeEventListener("online", recoverWhenAvailable);
      document.removeEventListener("visibilitychange", recoverWhenAvailable);
    };
  }, [recoverPairedHubConnection, refreshPairedHubStatus]);

  useEffect(() => {
    if (!state.ready || state.pairedHub.platform !== 'windows') return;
    let timer, stopped = false, syncRequested = false;
    const update = ({ kind, database }) => {
      if (database && database !== dbRef.current?.name) return;
      if (kind === 'auth' || kind === 'visit-groups') return;
      syncRequested ||= !workWindow.secondary;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (stopped) return;
        try {
          await refresh();
          if (stopped) return;
          window.dispatchEvent(new Event('bc-appointments-updated'));
          window.dispatchEvent(new Event('bc-business-updated'));
          if (syncRequested) {
            syncRequested = false;
            scheduleProgramSyncRef.current?.(latestProgramSyncActorRef.current);
            scheduleBenefitSyncRef.current?.(); scheduleAppointmentSyncRef.current?.();
          }
        } catch { /* A subsequent focus/retry reloads the durable source. */ }
      }, 120);
    };
    const unsubscribe = subscribeWorkspaceChanges(update);
    const focused = () => update({ kind: 'data', database: null });
    window.addEventListener('focus', focused);
    return () => { stopped = true; clearTimeout(timer); unsubscribe(); window.removeEventListener('focus', focused); };
  }, [state.ready, state.pairedHub.platform, refresh]);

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

  const authenticateClinicStaff = useCallback(async (input, accountMode = false) => {
    const nativeCentralMode = accountMode === "native-central";
    const emailMode = accountMode === "email";
    const nativeWindowsHandoff = nativeCentralMode && pairedHubRef.current.platform === "windows";
    accountMode = accountMode === true;
    const db = dbRef.current;
    const assertDatabaseCurrent = () => {
      if (!db || db !== dbRef.current) throw snapshotRef.current.error ?? Object.assign(new Error("기록 저장소 준비가 끝난 뒤 로그인해주세요."), { code: "STORAGE_NOT_READY" });
    };
    assertDatabaseCurrent();
    if (nativeCentralMode && (pairedHubRef.current?.nativeAvailable !== true || !["android", "windows"].includes(pairedHubRef.current.platform))) {
      throw Object.assign(new Error('이 기기의 로그인 결과를 확인하지 못했습니다.'), { code: 'AUTH_RESULT_INVALID' });
    }
    if (pairedHubRef.current?.platform === "windows") input = { ...input, centralSessionHours: normalizePcSessionHours(state.settings?.security?.centralSessionHours) };
    if (pairedIdentityRecoveryRef.current || pairedHubRef.current.identityRecoveryInProgress) throw Object.assign(new Error("PC 등록 확인이 끝난 뒤 PIN을 입력해주세요."), { code: "RECOVERY_IN_PROGRESS" });
    if (accountMode && (pairedHubRef.current?.nativeAvailable !== true || pairedHubRef.current.platform !== "windows" || input?.mode !== "online")) {
      throw Object.assign(new Error("본사 마스터 계정은 등록된 PC에서 서버 연결을 확인한 뒤 로그인해주세요."), { code: "HQ_MASTER_PC_REQUIRED" });
    }
    if (!accountMode && cloudConnectionRef.current?.available) {
      if (!cloudConnectionRef.current.registered) {
        throw new Error("매장 기기 등록을 먼저 완료해 주세요.");
      }
      const localActor = await authenticateStoredStaff(dbRef.current, input, {
        deviceId: deviceIdRef.current,
      });
      assertDatabaseCurrent();
      const actor = {
        ...localActor,
        authorizationSource: "cloud-device-pin",
        authGrantId: `cloud-synthetic:${deviceIdRef.current}:${localActor.id}`,
      };
      latestProgramSyncActorRef.current = actor;
      await refresh();
      scheduleProgramSync(actor);
      return actor;
    }
    if (pairedHubRef.current?.nativeAvailable) {
      const coordinator = pairedSessionCoordinatorRef.current;
      await coordinator.waitForLogout();
      assertDatabaseCurrent();
      if (pairedIdentityRecoveryRef.current || pairedHubRef.current.identityRecoveryInProgress) throw Object.assign(new Error("PC 등록 확인이 끝난 뒤 PIN을 입력해주세요."), { code: "RECOVERY_IN_PROGRESS" });
      const generation = coordinator.begin();
      if (accountMode || emailMode || nativeCentralMode) {
        latestProgramSyncActorRef.current = null;
        pairedHubRef.current = { ...pairedHubRef.current, authenticated: false, localAuthenticated: false,
          actorId: null, actorRole: null, actorDisplayName: null, authorizationSource: null,
          masterStoreContext: null, masterIdentity: null, attributionAuthGrantId: null,
          localActorId: null, localActorRole: null, localAuthorizationId: null, authMode: "none" };
        setState(current => ({ ...current, pairedHub: pairedHubRef.current }));
      }
      let localMode = !accountMode && !emailMode && !nativeCentralMode && (input?.mode === "local"
        || (pairedHubRef.current.platform === "android" && input?.mode == null));
      const authenticated = nativeCentralMode ? input : emailMode ? await pairedHubClient.authenticateEmail(input) : accountMode ? await pairedHubClient.authenticateAccount(input) : localMode
        ? await pairedHubClient.authenticateLocal(input)
        : await pairedHubClient.authenticate(input);
      if (emailMode || nativeCentralMode) localMode = authenticated.authMode === 'local';
      if (nativeCentralMode) {
        const current = await pairedHubClient.getStatus();
        if (!isPairedWorkspaceAuthorized(current) || !pairedActorMatchesStatus(authenticated, current)
          || authenticated.realmId !== current.realmId || authenticated.deviceId !== current.deviceId
          || authenticated.storeId !== current.storeId || (!nativeWindowsHandoff && (!current.centralSessionExpiresAt
          || authenticated.centralSessionExpiresAt !== current.centralSessionExpiresAt))) {
          throw Object.assign(new Error('현재 기기의 계정 인증을 다시 확인해주세요.'), { code: 'AUTH_RESULT_INVALID' });
        }
      }
      assertDatabaseCurrent();
      if (!coordinator.isCurrent(generation)) {
        throw Object.assign(new Error("다른 직원 세션 작업이 먼저 완료되어 PIN 로그인을 다시 확인해야 합니다."), {
          code: "AUTH_SUPERSEDED",
        });
      }
      if (!authenticated.authGrantId) {
        throw new Error("PC 허브 인증은 되었지만 attribution grant를 받지 못했습니다.");
      }
      const localStaff = accountMode ? null : state.staffMembers.find((staff) => staff.id === authenticated.id)
        ?? state.staffMembers.find((staff) => staff.id === input.staffId)
        ?? null;
      const actor = {
        id: authenticated.id,
        displayName: authenticated.displayName ?? localStaff?.displayName ?? authenticated.id,
        role: authenticated.role,
        storeId: authenticated.storeId,
        authenticated: true,
        authorizationSource: authenticated.authorizationSource
          ?? (localMode ? PAIRED_LOCAL_AUTHORIZATION_SOURCE : PAIRED_ONLINE_AUTHORIZATION_SOURCE),
        authGrantId: authenticated.authGrantId,
        grantExpiresAt: authenticated.grantExpiresAt,
        centralSessionExpiresAt: authenticated.centralSessionExpiresAt ?? null,
        realmId: authenticated.realmId ?? pairedHubRef.current.realmId,
        deviceId: authenticated.deviceId ?? pairedHubRef.current.deviceId,
        masterStoreContext: authenticated.masterStoreContext ?? null,
        masterIdentity: authenticated.masterIdentity ?? null,
        ...(authenticated.loginResponseAt ? { loginResponseAt: authenticated.loginResponseAt } : {}),
        ...(authenticated.localWork ? { localWork: true } : {}),
      };
      pairedHubRef.current = {
        ...pairedHubRef.current,
        paired: true,
        authenticated: localMode ? false : true,
        localAuthenticated: localMode ? true : authenticated.localAuthenticated === true,
        deviceId: authenticated.deviceId ?? pairedHubRef.current.deviceId,
        realmId: authenticated.realmId ?? pairedHubRef.current.realmId,
        storeId: actor.storeId,
        actorId: localMode ? null : actor.id,
        lastActorId: actor.id,
        actorRole: localMode ? null : actor.role,
        actorDisplayName: localMode ? null : actor.displayName,
        authorizationSource: localMode ? null : actor.authorizationSource,
        masterStoreContext: actor.masterStoreContext,
        masterIdentity: actor.masterIdentity,
        attributionAuthGrantId: localMode ? pairedHubRef.current.attributionAuthGrantId ?? null : actor.authGrantId,
        localActorId: localMode ? actor.id : authenticated.localActorId ?? null,
        localActorRole: localMode ? actor.role : authenticated.localActorRole ?? null,
        localAuthorizationId: localMode ? actor.authGrantId : authenticated.localAuthorizationId ?? null,
        benefitSessionGeneration: authenticated.benefitSessionGeneration ?? null,
        benefitCurrentAuthorityVerified: authenticated.benefitCurrentAuthorityVerified === true,
        authMode: authenticated.authMode ?? (localMode ? "local" : "online"),
        centralSessionExpiresAt: authenticated.centralSessionExpiresAt ?? null,
        restoreStaffSession: false,
        profileState: localMode && pairedHubRef.current.networkConnected !== true ? "paired_disconnected" : "paired_connected",
        connectionState: localMode && pairedHubRef.current.networkConnected !== true ? "disconnected" : "connected",
        networkConnected: localMode ? pairedHubRef.current.networkConnected === true : true,
        statusError: null,
        connectionError: null,
        reauthRequired: false,
        logoutPending: false,
        logoutError: null,
      };
      writePairedLogoutPending(false);
      // A successful device login may authorize local work away from the shop.
      // Recheck native privacy before snapshot maintenance or queued local writes.
      if (pairedHubRef.current.platform === 'android') await shopPrivacy.refresh();
      assertDatabaseCurrent();
      if (authenticated.deviceId) deviceIdRef.current = authenticated.deviceId;
      if (dbRef.current && pairedHubRef.current.realmId && pairedHubRef.current.deviceId) {
        await configureStoredPairedSyntheticHub(dbRef.current, {
          realmId: pairedHubRef.current.realmId,
          deviceId: pairedHubRef.current.deviceId,
          authorityInstanceId: pairedHubRef.current.authorityInstanceId, recoveryRegistrationId: pairedHubRef.current.recoveryRegistrationId,
          hubState: localMode ? "offline" : "online",
        });
      }
      if (!coordinator.isCurrent(generation)) {
        throw Object.assign(new Error("직원 세션이 변경되어 PIN 로그인을 다시 확인해야 합니다."), { code: "AUTH_SUPERSEDED" });
      }
      if (nativeWindowsHandoff) {
        // The helper has already confirmed the current PC, grant and staff.
        // Publish that state now and let roster refresh follow the first screen.
        setState(current => ({ ...current, pairedHub: pairedHubRef.current }));
        void refreshStaffDirectory({ source: "hub" }).catch(() => {});
      } else {
        await refreshAfterPairedAuthentication({
          localMode,
          refreshSnapshot: refresh,
          refreshStaffDirectory: () => refreshStaffDirectory({ source: localMode ? "local" : "hub" }),
        });
        if (!coordinator.isCurrent(generation)) {
          throw Object.assign(new Error("직원 세션이 변경되어 PIN 로그인을 다시 확인해야 합니다."), { code: "AUTH_SUPERSEDED" });
        }
      }
      latestProgramSyncActorRef.current = actor;
      scheduleProgramSync(actor);
      return actor;
    }
    const actor = await authenticateStoredStaff(dbRef.current, input, {
      deviceId: deviceIdRef.current,
    });
    await refresh();
    return actor;
  }, [refresh, refreshStaffDirectory, scheduleProgramSync, state.staffMembers, state.settings?.security?.centralSessionHours]);

  const authenticateStaff = useCallback(input => authenticateClinicStaff(input), [authenticateClinicStaff]);
  const authenticateAccount = useCallback(input => authenticateClinicStaff(input, true), [authenticateClinicStaff]);
  const authenticateEmail = useCallback(input => authenticateClinicStaff({ ...input, mode: "online" }, "email"), [authenticateClinicStaff]);
  const acceptNativeCentralStaff = useCallback(actor => authenticateClinicStaff(actor, "native-central"), [authenticateClinicStaff]);

  const managePinRecovery = useCallback(async (action, input) => {
    const status = pairedHubRef.current;
    if (status.platform !== "windows" || !status.nativeAvailable || !["approve", "complete", "cancel", "director-status", "director-request", "director-cancel", "director-complete",
      "director-email-preview", "director-email-send", "director-email-verify"].includes(action)) {
      throw Object.assign(new Error("등록된 매장 PC에서 복구해 주세요."), { code: "PIN_RECOVERY_PC_REQUIRED" });
    }
    return pairedHubClient.manageStaff({ action: action.startsWith("director-") ? `director-recovery-${action.slice(9)}` : `recovery-${action}`, input });
  }, []);

  const manageAdministratorIdentity = useCallback(input => withBusinessForeground(async () => {
    const status = pairedHubRef.current, coordinator = pairedSessionCoordinatorRef.current;
    const generation = coordinator.currentGeneration(), businessGeneration = businessGenerationRef.current;
    if (status.platform !== "windows" || !status.nativeAvailable || status.logoutPending || status.networkCleanupPending
      || status.unpairConfirmationPending || status.identityRecoveryInProgress || pairedIdentityRecoveryRef.current) {
      throw Object.assign(new Error("등록된 PC의 준비 상태를 확인한 뒤 다시 진행해주세요."), { code: "HQ_ADMIN_IDENTITY_PC_REQUIRED" });
    }
    const scope = JSON.stringify([status.realmId, status.deviceId, status.storeId, status.actorId, status.attributionAuthGrantId, status.benefitSessionGeneration]);
    const assertCurrent = () => {
      const latest = pairedHubRef.current;
      if (!coordinator.isCurrent(generation) || businessGenerationRef.current !== businessGeneration
        || scope !== JSON.stringify([latest.realmId, latest.deviceId, latest.storeId, latest.actorId, latest.attributionAuthGrantId, latest.benefitSessionGeneration])
        || latest.logoutPending || latest.networkCleanupPending || latest.unpairConfirmationPending || latest.identityRecoveryInProgress) {
        throw Object.assign(new Error("로그인 상태가 바뀌었습니다. 복구 창에서 같은 요청의 상태를 다시 확인해주세요."), { code: "AUTH_SUPERSEDED" });
      }
    };
    const request = structuredClone(input); assertCurrent();
    try {
      const result = await pairedHubClient.manageAdministratorIdentity(request); assertCurrent();
      if (["protected-login", "approved-credential-complete"].includes(input.action)
        || result?.state === "completed" && ["link_identity", "reset_central_password", "reset_master_pin"].includes(result.purpose)) {
        businessGenerationRef.current += 1;
        window.dispatchEvent(new CustomEvent("bc-business-identity-changed", { detail: { source: "administrator-identity" } }));
        window.dispatchEvent(new Event("bc-business-updated"));
      }
      return result;
    } finally { if (request.newPin) request.newPin = ""; }
  }), [withBusinessForeground]);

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

  const createStaffMember = useCallback(async (input, actor) => {
    if (pairedHubRef.current.nativeAvailable) {
      assertPairedCentralManagement(pairedHubRef.current, actor);
      const member = await pairedHubClient.manageStaff({ action: "create", input });
      await refreshStaffDirectory({ source: "hub" });
      return member;
    }
    const member = await createStoredStaffMember(dbRef.current, input, {
      actor,
      deviceId: deviceIdRef.current,
    });
    await refresh();
    return member;
  }, [refresh, refreshStaffDirectory]);

  const updateStaffMember = useCallback(async (staffId, patch, actor) => {
    if (pairedHubRef.current.nativeAvailable) {
      assertPairedCentralManagement(pairedHubRef.current, actor);
      const member = await pairedHubClient.manageStaff({ action: "update", staffId, patch });
      await refreshStaffDirectory({ source: "hub" });
      return member;
    }
    const member = await updateStoredStaffMember(dbRef.current, staffId, patch, {
      actor,
      deviceId: deviceIdRef.current,
    });
    await refresh();
    return member;
  }, [refresh, refreshStaffDirectory]);

  const resetStaffPin = useCallback(async (staffId, input, actor) => {
    if (pairedHubRef.current.nativeAvailable) {
      assertPairedCentralManagement(pairedHubRef.current, actor);
      const member = await pairedHubClient.manageStaff({ action: "reset-pin", staffId, input });
      await refreshStaffDirectory({ source: "hub" });
      return member;
    }
    const member = await resetStoredStaffPin(dbRef.current, staffId, input, {
      actor,
      deviceId: deviceIdRef.current,
    });
    await refresh();
    return member;
  }, [refresh, refreshStaffDirectory]);

  const getBenefitWorkspace = useCallback(() => {
    const db = dbRef.current, status = pairedHubRef.current;
    if (!db || !status.nativeAvailable || !status.paired) return null;
    const expected = benefitBindingFromStatus(status);
    const identity = { realmId: expected.realmId, storeId: expected.storeId, deviceId: expected.deviceId };
    const key = JSON.stringify(identity);
    if (benefitWorkspaceRef.current?.db === db && benefitWorkspaceRef.current.key === key) return benefitWorkspaceRef.current.workspace;
    const getContext = () => {
      const actor = latestProgramSyncActorRef.current, coordinator = pairedSessionCoordinatorRef.current;
      const generation = coordinator.currentGeneration(), captured = benefitBindingFromStatus(pairedHubRef.current);
      const assertCurrent = () => {
        const current = pairedHubRef.current;
        if (dbRef.current !== db || !coordinator.isCurrent(generation) || !actor?.authenticated
          || !pairedActorMatchesStatus(actor, current) || !isPairedWorkspaceAuthorized(current)
          || JSON.stringify(benefitBindingFromStatus(current)) !== JSON.stringify(captured)
          || Object.keys(identity).some(k => current[k] !== identity[k])) {
          throw Object.assign(new Error("직원이 바뀌었습니다. 저장된 기록은 유지됩니다."), { code: "BENEFIT_CURRENT_SESSION_REQUIRED" });
        }
      };
      assertCurrent(); return { ...identity, actor, assertCurrent };
    };
    const workspace = createBenefitWorkspace({ db, identity, kind: status.platform === "windows" ? "pc" : "mobile", getContext,
      exchange: createBenefitNativeExchange({ getStatus: () => pairedHubRef.current }),
      queue: status.platform === "android" ? createBenefitNativeQueue({ getStatus: () => pairedHubRef.current }) : null,
      ensureCustomer: async customerId => {
        const { actor, assertCurrent } = getContext();
        await performDeviceSync({ scope: "customer", customerId, reason: "benefit_save" }, actor);
        assertCurrent();
      } });
    benefitWorkspaceRef.current = { db, key, workspace };
    return workspace;
  }, [performDeviceSync]);

  const loadBenefitWorkspace = useCallback(async (customerId, { sync = false } = {}) => {
    const workspace = getBenefitWorkspace();
    if (!workspace) return null;
    const generation = pairedSessionCoordinatorRef.current.currentGeneration();
    const value = await (sync ? withDesktopWorkspaceLock(dbRef.current?.name, `benefits:${customerId}`, () => workspace.sync(customerId)) : workspace.read(customerId));
    if (pairedSessionCoordinatorRef.current.isCurrent(generation) && benefitWorkspaceRef.current?.workspace === workspace) {
      setBenefitViews(previous => ({ ...previous, [customerId]: { ...value, scope: benefitWorkspaceRef.current.key } }));
    }
    return value;
  }, [getBenefitWorkspace]);
  benefitWorkspaceFactoryRef.current = getBenefitWorkspace;

  // Login attention reads the already stored receipt/original state first.
  // It never waits for a network response before allowing local chart work.
  useEffect(() => {
    if (recoveryBlocksWork(desktopRecoveryRef.current) || APP_EDITION === "headquarters" || !state.ready || !isPairedWorkspaceAuthorized(state.pairedHub)
      || !state.pairedHub.actorId) return undefined;
    let cancelled = false;
    const preload = async () => {
      for (const customer of state.customers.filter(c => c.synthetic && !c.deletedAt && c.storeId === state.pairedHub.storeId)) {
        if (cancelled) break;
        try { await loadBenefitWorkspace(customer.id); } catch { /* Existing auth/local status remains visible. */ }
      }
    };
    void preload(); return () => { cancelled = true; };
  }, [state.ready, state.pairedHub.actorId, state.pairedHub.storeId, state.customers, loadBenefitWorkspace]);

  const benefitPumpRef = useRef({ pending: new Set(), running: false });
  const benefitCustomersRef = useRef([]);
  benefitCustomersRef.current = state.customers;
  const scheduleBenefitSync = useCallback((customerId = null) => {
    if (workWindow.secondary) { publishWorkspaceChange('sync', dbRef.current?.name ?? null); return; }
    if (recoveryBlocksWork(desktopRecoveryRef.current)) return;
    if (APP_EDITION === "headquarters") return;
    const status = pairedHubRef.current, actor = latestProgramSyncActorRef.current;
    if (!dbRef.current || !actor?.authenticated || !status.nativeAvailable || !status.paired
      || !isPairedWorkspaceAuthorized(status) || !pairedActorMatchesStatus(actor, status)) return;
    const pump = benefitPumpRef.current;
    for (const id of customerId ? [customerId] : benefitCustomersRef.current.filter(c => c.synthetic && !c.deletedAt && c.storeId === actor.storeId).map(c => c.id)) pump.pending.add(id);
    if (pump.running) return;
    pump.running = true;
    const generation = pairedSessionCoordinatorRef.current.currentGeneration();
    setTimeout(async () => {
      try {
        while (pump.pending.size && pairedSessionCoordinatorRef.current.isCurrent(generation)) {
          const id = pump.pending.values().next().value; pump.pending.delete(id);
          try { await loadBenefitWorkspace(id, { sync: true }); }
          catch (error) {
            if (pairedSessionCoordinatorRef.current.isCurrent(generation)) setBenefitViews(previous => ({ ...previous,
              [id]: { ...previous[id], running: false, state: "waiting", code: error.code ?? "BENEFIT_EXCHANGE_FAILED" } }));
          }
        }
      } finally { pump.pending.clear(); pump.running = false; }
    }, 0);
  }, [loadBenefitWorkspace]);
  scheduleBenefitSyncRef.current = scheduleBenefitSync;
  useEffect(() => {
    if (workWindow.secondary) return;
    const retry = () => scheduleBenefitSync();
    const visible = () => { if (document.visibilityState === "visible") retry(); };
    const interval = setInterval(retry, 60000);
    window.addEventListener("online", retry); document.addEventListener("visibilitychange", visible);
    return () => { clearInterval(interval); window.removeEventListener("online", retry); document.removeEventListener("visibilitychange", visible); };
  }, [scheduleBenefitSync]);

  const prepareBenefitBaselineReview = useCallback(async (customerId, input, decision) => {
    const workspace = getBenefitWorkspace();
    if (!workspace) throw Object.assign(new Error("PC 연결을 먼저 등록해주세요."), { code: "BENEFIT_CURRENT_SESSION_REQUIRED" });
    const saved = await workspace.prepareReview(customerId, input, decision);
    scheduleBenefitSync(customerId);
    return saved;
  }, [getBenefitWorkspace, scheduleBenefitSync]);
  const prepareBenefitResolution = useCallback(async (customerId, candidate, decision) => {
    const workspace = getBenefitWorkspace();
    if (!workspace) throw new Error("PC 연결 등록을 확인해주세요. 저장된 기록은 유지됩니다.");
    const result = await workspace.prepareResolution(customerId, candidate, decision);
    scheduleBenefitSync(customerId); return result;
  }, [getBenefitWorkspace, scheduleBenefitSync]);

  const runReturnBenefitMutation = useCallback(async (mutation, input, actor, { customerFirst = false, benefitLedger = false } = {}) => {
    const db = dbRef.current, deviceId = deviceIdRef.current, profile = pairedHubRef.current;
    const coordinator = pairedSessionCoordinatorRef.current, generation = coordinator.currentGeneration();
    const assertCurrent = benefitLedger ? () => {
      const current = pairedHubRef.current;
      if (!actor?.authenticated || !db || db !== dbRef.current || deviceId !== deviceIdRef.current
        || !coordinator.isCurrent(generation)
        || (profile.nativeAvailable && (!isSamePairedProfile(profile, current)
          || !isPairedWorkspaceAuthorized(current) || !pairedActorMatchesStatus(actor, current)))) {
        throw Object.assign(new Error("현재 직원을 다시 확인해주세요. 저장된 이용내역은 유지됩니다."), { code: "AUTH_REQUIRED" });
      }
    } : undefined;
    const workspace = benefitLedger ? getBenefitWorkspace() : null;
    const needsWorkEntitlement = [registerStoredBenefitAccount, postStoredBenefitAdjustment, consumeStoredBenefits, reverseStoredBenefitEntry, correctStoredBenefitEntry].includes(mutation);
    // Read locally cached receipts; writing never waits for PC/network access.
    const ordinary = async () => {
      const benefitWrite = workspace && mutation !== registerStoredBenefitAccount ? await workspace.prepareWrite(input.customerId) : undefined;
      const baseContext = { actor, deviceId, assertCurrent, benefitWrite };
      const work = context => mutation(db, input, context);
      return needsWorkEntitlement ? runWithBusinessWorkEntitlement(baseContext, work, { preferCurrentProof: true }) : work(baseContext);
    };
    const storageKind = new Map([[consumeStoredBenefits, 'benefit-use'], [registerStoredBenefitAccount, 'benefit-register'],
      [postStoredBenefitAdjustment, 'benefit-adjust'], [reverseStoredBenefitEntry, 'benefit-reverse'], [correctStoredBenefitEntry, 'benefit-correct'],
      [mutateStoredSharedNote, 'shared-note'], [commitStoredReturnVisitCycle, 'return-cycle'], [completeStoredCareEpisode, 'episode-complete'],
      [upsertStoredReturnCheckIn, 'return-checkin']]).get(mutation);
    const result = storageKind
      ? await storageEditsRef.current.submit(storageKind, { args: [input], deviceId }, actor, ordinary)
      : await ordinary();
    if (db === dbRef.current && coordinator.isCurrent(generation)) {
      await refresh();
      if (benefitLedger) {
        if (workspace) await loadBenefitWorkspace(input.customerId).catch(() => undefined);
        scheduleBenefitSync(input.customerId);
      } else scheduleProgramSync(actor, { customerId: customerFirst ? input.customerId : null });
    }
    return result;
  }, [refresh, scheduleProgramSync, getBenefitWorkspace, loadBenefitWorkspace, scheduleBenefitSync, runWithBusinessWorkEntitlement]);

  const commitReturnVisitCycle = useCallback(
    (input, actor) => runReturnBenefitMutation(commitStoredReturnVisitCycle, input, actor, { customerFirst: true }),
    [runReturnBenefitMutation],
  );
  const completeCareEpisode = useCallback(
    (input, actor) => runReturnBenefitMutation(completeStoredCareEpisode, input, actor, { customerFirst: true }),
    [runReturnBenefitMutation],
  );
  const upsertReturnCheckIn = useCallback(
    (input, actor) => runReturnBenefitMutation(upsertStoredReturnCheckIn, input, actor, { customerFirst: true }),
    [runReturnBenefitMutation],
  );
  const registerBenefitAccount = useCallback(
    (input, actor) => runReturnBenefitMutation(registerStoredBenefitAccount, input, actor, { benefitLedger: true }),
    [runReturnBenefitMutation],
  );
  const postBenefitAdjustment = useCallback(
    (input, actor) => runReturnBenefitMutation(postStoredBenefitAdjustment, input, actor, { benefitLedger: true }),
    [runReturnBenefitMutation],
  );
  const consumeBenefits = useCallback(
    (input, actor) => runReturnBenefitMutation(consumeStoredBenefits, { ...input, usagePolicy: BENEFIT_USAGE_WARNING_POLICY }, actor, { benefitLedger: true }),
    [runReturnBenefitMutation],
  );
  const reverseBenefitEntry = useCallback(
    (input, actor) => runReturnBenefitMutation(reverseStoredBenefitEntry, { ...input, usagePolicy: BENEFIT_USAGE_WARNING_POLICY }, actor, { benefitLedger: true }),
    [runReturnBenefitMutation],
  );

  const recordCustomerLedger = useCallback(async (input, actor) => {
    const zeroManagement = isZeroManagementRecord(input);
    const context = customerDataRequestContext(actor), workspace = zeroManagement ? null : getBenefitWorkspace();
    const result = await storageEditsRef.current.submit('customer-settlement', { args: [input], deviceId: deviceIdRef.current }, actor,
      async () => {
        const benefitWrite = workspace && !(input.operation === 'topup' && input.accountId === null) ? await workspace.prepareWrite(input.customerId) : undefined;
        return runWithBusinessWorkEntitlement(context, work => saveCustomerLedgerEvent(dbRef.current, input, { ...work, benefitWrite }), { preferCurrentProof: true });
      });
    context.assertCurrent(); await refresh(); context.assertCurrent();
    if (workspace) await loadBenefitWorkspace(input.customerId).catch(() => undefined);
    if (!zeroManagement) scheduleBenefitSync(input.customerId);
    return result;
  }, [customerDataRequestContext, getBenefitWorkspace, runWithBusinessWorkEntitlement, refresh, loadBenefitWorkspace, scheduleBenefitSync]);
  const correctBenefitEntry = useCallback(
    (input, actor) => runReturnBenefitMutation(correctStoredBenefitEntry, { ...input, usagePolicy: BENEFIT_USAGE_WARNING_POLICY }, actor, { benefitLedger: true }),
    [runReturnBenefitMutation],
  );
  const mutateSharedNote = useCallback(
    (input, actor) => runReturnBenefitMutation(mutateStoredSharedNote, input, actor, { customerFirst: true }),
    [runReturnBenefitMutation],
  );
  const saveReturnBenefitSettings = useCallback(async (patch, actor) => {
    if (pairedHubRef.current.nativeAvailable) assertPairedCentralManagement(pairedHubRef.current, actor);
    const result = await saveStoredReturnBenefitSettings(dbRef.current, patch, {
      actor,
      deviceId: deviceIdRef.current,
    });
    await refresh();
    return result;
  }, [refresh]);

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

  const configureSyntheticLocalHub = useCallback(async (input, actor) => {
    if (cloudConnectionRef.current?.available) {
      throw new Error("클라우드 연결 설치형에서는 localhost 데모 허브를 설정하지 않습니다.");
    }
    if (pairedHubRef.current?.nativeAvailable) {
      throw new Error("Android paired 설치형에서는 localhost 데모 허브를 직접 설정하지 않습니다.");
    }
    const result = await configureStoredSyntheticLocalHub(dbRef.current, {
      ...input,
      deviceId: deviceIdRef.current,
    }, { actor });
    await refresh();
    return result;
  }, [refresh]);

  const loadDeviceOperationsCenter = useCallback(async (input = {}, actor = null) => (
    loadStoredDeviceOperationsCenter(dbRef.current, {
      ...input,
      actor,
      deviceId: deviceIdRef.current,
    })
  ), []);

  const retryDeviceSync = useCallback(async (input = {}, actor) => {
    if (!dbRef.current) throw snapshotRef.current.error ?? Object.assign(new Error("기록 저장소 준비가 끝난 뒤 다시 진행해주세요."), { code: "STORAGE_NOT_READY" });
    if (pairedHubRef.current.nativeAvailable
      && (!isPairedSyncRequestAuthorized(pairedHubRef.current) || !pairedActorMatchesStatus(actor, pairedHubRef.current))) {
      setState((current) => ({ ...current, syncActivity: { running: false, result: null, stage: "authorization", errorCode: "SYNC_SESSION_REQUIRED", checkedAt: new Date().toISOString() } }));
      throw Object.assign(new Error("기기 직원 사용 상태를 확인해주세요. 기록은 보관됩니다."), { code: "SYNC_SESSION_REQUIRED" });
    }
    if (pairedHubRef.current.nativeAvailable && pairedHubRef.current.platform !== "android"
      && pairedHubRef.current.networkConnected !== true) {
      await recoverPairedHubConnection({
        reason: "manual_sync",
        allowStoreNetworkSwitch: input.allowStoreNetworkSwitch === true,
      });
    }
    return performDeviceSync({ ...input, reason: input.reason ?? "manual_refresh" }, actor);
  }, [performDeviceSync, recoverPairedHubConnection]);

  const chartIndexes = useMemo(() => buildChartSessionIndexes(state.chartSessions), [state.chartSessions]);
  const editSessions = useMemo(() => {
    const identity = { realmId: state.pairedHub.realmId, deviceId: state.deviceId,
      staffId: pairedWorkspaceActorId(state.pairedHub) || state.pairedHub.lastActorId };
    const context = (resource) => ({ ...resource, ...identity, windowId: workWindow.label });
    const assertLocalIdentity = () => {
      const draftStatus = { ...pairedHubRef.current, actorId: pairedWorkspaceActorId(pairedHubRef.current) };
      if (!dbRef.current || deviceIdRef.current !== identity.deviceId || !canPersistLocalEditDraft(draftStatus, identity)) {
        throw new Error("직원 또는 PC 연결 정보가 바뀌었습니다. 이전 직원의 초안은 그대로 보관됩니다.");
      }
    };
    const assertSession = () => {
      if (!dbRef.current || !isPairedSessionAuthorized(pairedHubRef.current)
        || identity.realmId !== pairedHubRef.current.realmId || identity.staffId !== pairedHubRef.current.actorId
        || identity.deviceId !== deviceIdRef.current) {
        throw new Error("직원 로그인 상태를 확인해주세요. 기존 초안은 그대로 보관됩니다.");
      }
    };
    const localCanonical = getLocalCanonicalAvailability(state.pairedHub, { deviceId: state.deviceId, allowWhileConnected: true });
    return {
      enabled: state.pairedHub.nativeAvailable === true,
      localCanonical,
      startInLocalOperation: isLocalOperationMode(state.pairedHub),
      identity: `${identity.realmId ?? ""}:${identity.deviceId ?? ""}:${identity.staffId ?? ""}`,
      request: async (request) => { assertSession(); return pairedHubClient.editSession(request); },
      loadDraft: async (resource) => { assertLocalIdentity(); return loadLocalEditDraft(dbRef.current, context(resource)); },
      saveDraft: async (resource, input) => {
        assertLocalIdentity(); const draftContext = context(resource);
        return storageEditsRef.current.submit('edit-draft', { args: [draftContext, input], deviceId: deviceIdRef.current }, latestProgramSyncActorRef.current,
          () => saveLocalEditDraft(dbRef.current, draftContext, input));
      },
      clearDraft: async (resource, expectedDraft) => { assertLocalIdentity(); return removeLocalEditDraft(dbRef.current, context(resource), expectedDraft); },
      synchronize: async (resource) => {
        assertSession();
        const sessionIdentity = context(resource);
        const actor = latestProgramSyncActorRef.current;
        if (!actor || actor.id !== sessionIdentity.staffId) throw new Error("현재 작성 직원을 확인하지 못했습니다.");
        const syncResult = await retryDeviceSync({}, actor);
        if (syncResult?.errorCode || syncResult?.configured !== true) {
          throw new Error("PC 최신 기록을 받지 못했습니다. 입력은 보관하고 연결 후 다시 확인해주세요.");
        }
        assertSession();
        if (sessionIdentity.staffId !== pairedHubRef.current.actorId || sessionIdentity.realmId !== pairedHubRef.current.realmId) {
          throw new Error("직원이 전환되어 이전 편집 요청을 중단했습니다.");
        }
        const snapshot = await loadClinicSnapshot(dbRef.current);
        const records = resource.recordKind === "careRecord" ? snapshot.careRecords : snapshot.chartSessions;
        const record = records.find((item) => item.customerId === resource.customerId && item.id === resource.recordId) ?? null;
        const verified = await pairedHubClient.editSession({ ...resource, action: "presence" });
        assertSession();
        const ack = await getWorkspaceHandoffReadiness(dbRef.current, resource.customerId, { verifiedHead: verified.head });
        return { record, ack };
      },
    };
  }, [retryDeviceSync, state.deviceId, state.pairedHub.actorId, state.pairedHub.authenticated,
    state.pairedHub.localActorId, state.pairedHub.localAuthenticated, state.pairedHub.localAuthorizationId,
    state.pairedHub.realmId, state.pairedHub.nativeAvailable, state.pairedHub.platform, state.pairedHub.authMode,
    state.pairedHub.networkConnected, state.pairedHub.lastActorId, state.pairedHub.paired, state.pairedHub.logoutPending,
    state.pairedHub.unpairConfirmationPending, state.pairedHub.networkCleanupPending,
    state.pairedHub.identityRecoveryInProgress, state.pairedHub.authorityStoragePending,
    state.pairedHub.actorRole, state.pairedHub.localActorRole, state.pairedHub.attributionAuthGrantId]);
  const careRecordByVisitId = useMemo(
    () => buildCareRecordByVisitId(state.careRecords),
    [state.careRecords],
  );
  const returnCycleIndexes = useMemo(() => buildReturnCycleIndexes(state), [
    state.careEpisodes,
    state.careEpisodeEvents,
    state.returnCheckIns,
    state.benefitAccounts,
    state.benefitLedgerEntries,
    state.sharedNotes,
    state.sharedNoteEvents,
  ]);
  const getPreviousProgramCandidates = useCallback(
    (customerId, currentVisitId = null) => buildPreviousProgramCandidates(
      state.visits,
      state.careRecords,
      customerId,
      currentVisitId,
    ),
    [state.visits, state.careRecords],
  );
  const recommendReturnCycle = useCallback(
    (input = {}) => recommendCareEpisode({
      ...input,
      thresholdDays: input.thresholdDays ?? state.settings.returnCycles.longAbsenceDays,
    }),
    [state.settings.returnCycles.longAbsenceDays],
  );
  const getCustomerBenefitStatement = useCallback(
    (customerId) => buildCustomerBenefitStatement(
      customerId,
      state.benefitAccounts,
      state.benefitLedgerEntries,
      state.programs,
    ),
    [state.benefitAccounts, state.benefitLedgerEntries, state.programs],
  );
  const readStoreSalesAnalysis = useCallback(async (request = {}, actor) => {
    const context = appointmentContext(actor);
    context.assertCurrent();
    let entitlementView = null;
    if (APP_EDITION === "store" && pairedHubRef.current.nativeAvailable) {
      const statusExchange = createStoreWorkEntitlementStatusNativeExchange(() => pairedHubRef.current);
      entitlementView = await statusExchange();
      context.assertCurrent();
      if (entitlementView.freshness === "unavailable") {
        const issueExchange = createStoreWorkEntitlementNativeExchange(() => pairedHubRef.current);
        entitlementView = await issueExchange({ action: "issue", requestId: crypto.randomUUID() });
        context.assertCurrent();
      }
    }
    const result = buildStoreSalesAnalysisView({
      actor,
      entitlementView,
      scope: { localStoreId: context.actor?.storeId ?? null, realmId: context.realmId },
      request,
      data: {
        customers: state.customers,
        visits: state.visits,
        careRecords: state.careRecords,
        benefitAccounts: state.benefitAccounts,
        benefitLedgerEntries: state.benefitLedgerEntries,
        salesProposals: state.salesProposals,
        salesLedgerEntries: state.salesLedgerEntries,
        staffMembers: state.staffMembers,
        programs: state.programs,
        settings: state.settings,
        stores: state.settings?.storeId ? [{ id: state.settings.storeId, name: state.settings.storeName || "현재 매장" }] : [],
      },
    });
    context.assertCurrent();
    return result;
  }, [appointmentContext, state.benefitAccounts, state.benefitLedgerEntries, state.careRecords, state.customers, state.programs,
    state.salesLedgerEntries, state.salesProposals, state.settings, state.staffMembers, state.visits]);

  return {
    ...state,
    observeClinicDatabaseVersion,
    readAndroidUpdateRuntime,
    readAndroidUpdateContext,
    observeAndroidTrialInstallation,
    storageEditStatus, replayStorageEdits,
    inspectStorageEdits: actor => storageEditsRef.current.inspect(actor),
    retainStorageEdit: (item, actor) => storageEditsRef.current.retain(item, actor),
    createArchive, inspectArchive, restoreArchiveCopy, openPublicArchive, openArchiveFolder, changeRecovery, cancelRecovery,
    benefitViews: Object.fromEntries(Object.entries(benefitViews).filter(([, value]) => value.scope === JSON.stringify({ realmId: state.pairedHub?.realmId, storeId: state.pairedHub?.storeId, deviceId: state.pairedHub?.deviceId }))),
    loadBenefitWorkspace,
    prepareBenefitBaselineReview,
    prepareBenefitResolution,
    loadAppointments,
    openBookingInbox,
    readAppointmentCreationEntitlement,
    loadAppointmentPresentation,
    syncAppointments,
    adoptAppointmentBaseline,
    adoptAppointmentLegacy,
    reviewAppointmentChanges,
    loadProgramBundles,
    loadBusinessWorkspace,
    loadHeadquartersDocuments,
    syncPublishedNotices,
    loadScheduledNotices,
    syncScheduledNotices,
    loadHeadquartersSupport,
    saveHeadquartersSupportDraft,
    readHeadquartersSupport,
    prepareHeadquartersSupport,
    settleHeadquartersSupport,
    loadHeadquartersReleaseRegistrations,
    loadHeadquartersReleaseTransfers,
    readHeadquartersReleaseTransfer,
    queueHeadquartersReleaseTransfer,
    rememberHeadquartersReleaseTransfer,
    queueHeadquartersReleaseTransferFileVerification,
    rememberHeadquartersReleaseTransferFileVerification,
    runHeadquartersReleaseTransfer,
    loadHeadquartersUpdateReviews,
    readHeadquartersUpdateReview,
    queueHeadquartersUpdateReview,
    settleHeadquartersUpdateReview,
    loadHeadquartersReleaseVerificationCandidates,
    verifyHeadquartersReleaseRegistration,
    prepareHeadquartersReleaseRegistration,
    stageHeadquartersReleaseRegistrationProof,
    settleHeadquartersReleaseRegistration,
    loadHeadquartersCloseRedeliveries,
    readHeadquartersCloseRedelivery,
    prepareHeadquartersCloseRedelivery,
    settleHeadquartersCloseRedelivery,
    loadHeadquartersCommunications,
    saveHeadquartersCommunicationDraft,
    reviewHeadquartersCommunicationDraft,
    prepareHeadquartersCommunicationBatch,
    settleHeadquartersCommunicationTarget,
    refreshHeadquartersCommunicationReceipts,
    refreshHeadquartersCommunicationSchedule,
    cancelHeadquartersCommunicationSchedule,
    readEmployeeDocuments,
    readCustomerPaperPolicy,
    listServiceFeedbackSurveys, readServiceFeedbackSurvey, saveServiceFeedbackSurvey, readServiceFeedbackDraft, saveServiceFeedbackDraft, clearServiceFeedbackDraft, checkServiceFeedbackCurrent,
    listCustomerVisitGroups, writeCustomerVisitGroup, subscribeCustomerVisitGroups,
    exchangeStoreTrial,
    exchangeStoreSubscription,
    registerStorePaymentMethod,
    openStoreSubscriptionSite,
    openStoreSupportSite,
    readHeadquartersDocuments,
    prepareHeadquartersDocument,
    settleHeadquartersDocument,
    loadHeadquartersDirectory,
    openStoreAiCreditWorkspace,
    authenticateHeadquartersDirectory,
    manageHeadquartersPassword,
    manageMasterSession,
    manageHeadquartersRecoveryEmail,
    prepareHeadquartersPc,
    issueHeadquartersPcEnrollment,
    prepareHeadquartersSource,
    reviewHeadquartersAuthority,
    enrollHeadquartersStaff,
    manageHeadquartersSocialSignup,
    manageHeadquartersStoreVerification,
    manageSiteMembers,
    readHeadquartersDirectory,
    prepareHeadquartersDirectory,
    settleHeadquartersDirectory,
    previewCatalogShare,
    listCatalogCopies,
    requestCatalogCopy,
    previewCatalogRestore,
    applyCatalogRestore,
    confirmCatalogShare,
    loadDailyClose,
    loadStaffSettlements,
    loadStaffPaymentRecords,
    saveStaffPaymentRecord,
    prepareStaffPayStatement,
    assertStaffPayStatementCurrent,
    prepareStaffPayStatementFile,
    saveStaffPayStatementFile,
    loadStaffPayStatementFiles,
    confirmStaffPayStatementFile,
    resumeStaffPayStatementFile,
    readStaffPayStatementFile,
    revealStaffPayStatementFile,
    disposeStaffPayStatementFile,
    cancelAbsentStaffPayStatementFile,
    loadStaffBonusPaymentSources,
    loadStaffInsurancePaymentSources,
    assertStaffInsurancePaymentSourcesCurrent,
    loadStaffInsuranceProfile,
    saveStaffInsuranceProfile,
    prepareStaffInsuranceCalculation,
    prepareStaffInsuranceSettlement,
    prepareStaffInsuranceSuggestion,
    assertStaffInsuranceCalculationCurrent,
    prepareStaffBonusCalculation,
    prepareStaffBonusSettlement,
    assertStaffBonusCalculationCurrent,
    prepareStaffBonusNetTarget,
    assertStaffBonusNetTargetCurrent,
    prepareStaffBonusNetSettlement,
    prepareStaffMonthlyNetTarget,
    assertStaffMonthlyNetTargetCurrent,
    loadEmployeeDataCases,
    changeEmployeeDataCase,
    loadEmployeeBackupJobs,
    readEmployeeBackupJobStatus,
    prepareEmployeeDataAccess,
    issueEmployeeDataAccess,
    loadEmployeeAccessFiles,
    confirmEmployeeAccessFile,
    readEmployeeAccessFile,
    revealEmployeeAccessFile,
    disposeEmployeeAccessFile,
    cancelAbsentEmployeeAccessFile,
    resumeEmployeeAccessFile,
    loadEmployeeRetention,
    publishEmployeeRetention,
    prepareEmployeeSettlementCleanup,
    executeEmployeeSettlementCleanup,
    verifyEmployeeSettlementCleanup,
    loadEmployeeNoticeCleanup,
    loadEmployeeDailyCloseCleanup,
    loadEmployeeDailyLocalCleanup,
    prepareEmployeeDailyLocalCleanup,
    executeEmployeeDailyLocalCleanup,
    confirmEmployeeDailyLocalCleanup,
    hasPendingEmployeeDailyLocalCleanup,
    hasPendingEmployeeDailyCloseCleanup,
    hasPendingEmployeeMonthlyCleanup,
    loadEmployeeMonthlyReportCleanup,
    prepareEmployeeMonthlyReportCleanup,
    executeEmployeeMonthlyReportCleanup,
    confirmEmployeeMonthlyReportCleanup,
    loadEmployeeMonthlyCopiesCleanup,
    prepareEmployeeMonthlyCopiesCleanup,
    executeEmployeeMonthlyCopiesCleanup,
    confirmEmployeeMonthlyCopiesCleanup,
    prepareEmployeeDailyCloseCleanup,
    executeEmployeeDailyCloseCleanup,
    confirmEmployeeDailyCloseCleanup,
    prepareEmployeeNoticeCleanup,
    executeEmployeeNoticeCleanup,
    confirmEmployeeNoticeCleanup,
    loadEmployeeActivityCleanup,
    prepareEmployeeActivityCleanup,
    executeEmployeeActivityCleanup,
    confirmEmployeeActivityCleanup,
    hasPendingEmployeeBusinessReadCleanup,
    loadEmployeeBusinessReadCleanup,
    prepareEmployeeBusinessReadCleanup,
    executeEmployeeBusinessReadCleanup,
    confirmEmployeeBusinessReadCleanup,
    loadEmployeeAccountCleanup,
    prepareEmployeeAccountCleanup,
    executeEmployeeAccountCleanup,
    confirmEmployeeAccountCleanup,
    loadEmployeeAccountCopies,
    prepareEmployeeAccountCopies,
    executeEmployeeAccountCopies,
    confirmEmployeeAccountCopies,
    loadEmployeeDataReporting,
    queueEmployeeDataResult,
    sendEmployeeDataResult,
    readEmployeeDataResults,
    saveStaffSettlementRules,
    prepareStaffSettlement,
    saveStaffSettlementDraft,
    confirmStaffSettlement,
    confirmDailyClose,
    previewDailyCloseDelivery,
    approveDailyCloseDelivery,
    requestDailyCloseCorrection,
    loadCloseRequests,
    syncCloseRequests,
    saveBusinessDraft,
    prepareBusinessReport,
    syncBusinessWorkspace,
    syncHeadquartersDailyCloses,
    syncStoreDailyCloses,
    recheckHeadquartersFinancialCopy,
    configureBusinessConnection,
    fetchBusinessResearch,
    decideBusinessPolicy,
    saveProgramBundle,
    registerBundlePurchase,
    exchangeBundlePurchase,
    saveAppointment,
    appointmentWidgetNavigation,
    saveAppointmentSettings,
    editSessions,
    chartNotebook,
    offlineCharts,
    chartSessionByVisitId: chartIndexes.byVisitId,
    unscopedChartByCustomerId: chartIndexes.unscopedByCustomerId,
    careRecordByVisitId,
    ...returnCycleIndexes,
    prototypeAuthorizationBoundary: PROTOTYPE_AUTH_BOUNDARY,
    marketInsightAuthorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
    getPreviousProgramCandidates,
    recommendReturnCycle,
    getCustomerBenefitStatement,
    readStoreSalesAnalysis,
    refresh,
    refreshStaffDirectory,
    authenticateStaff,
    authenticateAccount,
    authenticateEmail,
    acceptNativeCentralStaff,
    managePinRecovery,
    manageAdministratorIdentity,
    loadHeadquartersSetup,
    createHeadquarters,
    createStaffMember,
    updateStaffMember,
    resetStaffPin,
    saveIntake,
    saveCustomerBasic,
    readSelfIntakeCustomerRegistration,
    readCashLedger,
    readCustomerSettlement,
    recordCustomerSettlement,
    recordCustomerLedger,
    previewCashSummaryTransfer,
    sendCashSummaryTransfer,
    readHeadquartersCashSummaries,
    recordCashLedger,
    readTossReceiptInbox,
    syncTossReceiptInbox,
    applyTossReceipt,
    readTossLiveComparison,
    manageTossConnection,
    readTossLiveHistory,
    syncTossLiveHistory,
    applyTossLiveReceipt,
    syncTossLiveComparison,
    saveCustomerRegions,
    loadCustomerDataRequestTargets,
    manageAndroidTrialUpdate,
    loadCustomerHeadquartersRequestWorkspace,
    saveCustomerHeadquartersRequestDraft,
    loadCustomerRetentionLinks,
    saveCustomerRetentionLink,
    reconcileCustomerRetentionLinks,
    previewCustomerDataRequest,
    submitCustomerDataRequest,
    listCustomerDataRequests,
    deleteCustomerLocally,
    reviewCustomerDataRequestExecution,
    executeCustomerDataRequest,
    refreshCustomerDataRequestExecution,
    refreshCustomerDataRequestDeviceStatus,
    customerDataUseExchange,
    requestCustomerSync,
    getVoiceBindIntent,
    listPendingVoiceBindIntents,
    markVoiceBindIntentCompleted,
    createSyntheticSyncCustomer,
    enrolDemoCustomers,
    setTestCustomerListArchive,
    resolveProgramSyncConflict,
    resolveCustomerWorkspaceConflict,
    saveProgram,
    deleteProgram,
    saveSalesProposal,
    recordInternalSale,
    reverseInternalSale,
    correctInternalSale,
    saveSettings,
    saveChartSession,
    upsertCareRecord,
    completeCareRecord,
    confirmVoiceSummary,
    commitReturnVisitCycle,
    completeCareEpisode,
    upsertReturnCheckIn,
    registerBenefitAccount,
    postBenefitAdjustment,
    consumeBenefits,
    reverseBenefitEntry,
    correctBenefitEntry,
    mutateSharedNote,
    saveReturnBenefitSettings,
    loadMarketInsightCenter,
    previewMarketInsightImport,
    importMarketInsightPackage,
    setMarketInsightAlertDecision,
    updateMarketInsightReportLink,
    getMarketInsightEvidenceLink,
    getMarketInsightAlertHistory,
    refreshMarketInsightSchedule,
    getMarketInsightCodexReference,
    configureSyntheticLocalHub,
    activateCloudStore,
    enrollCloudDevice,
    createCloudDeviceInvite,
    refreshCloudConnectionStatus,
    pairPairedHub,
    pairPairedHubNearby,
    pairPairedHubFromQr,
    reconnectPairedHubFromQr,
    lanPairedHubAction,
    recoverPairedHubConnection,
    refreshPairedHubStatus,
    renewStoreDeviceLease,
    logoutStaff,
    disconnectPairedHub,
    resumeStaffSession,
    loadDeviceOperationsCenter,
    retryDeviceSync,
  };
}
