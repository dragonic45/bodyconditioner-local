import { createSupportDiagnostics } from "./domain/headquartersSupportDiagnostics.js";
import { isStoreManagerActor } from "./domain/masterStoreAccess.js";

// These props used to be separate edition checks in the main JSX. Preserve the
// explicit nulls: some screens distinguish an unavailable API from a default.
export const localBusinessProps = Object.freeze({
  businessApi: null,
  employeeDocumentsApi: null,
  storeTrialApi: null,
  storeSubscriptionApi: null,
  paymentMethodRegistrationAdapter: null,
  openSubscriptionSite: null,
  loadHeadquartersSetup: null,
  createHeadquarters: null,
});

export function connectedBusinessProps(context) {
  const { clinic, activeStaffActor } = context;
  return {
    businessApi: {
      ...employeeServices(context),
      ...releaseServices(context),
      ...accountServices(context),
      ...workspaceServices(context),
    },
    employeeDocumentsApi: input => clinic.readEmployeeDocuments(input, activeStaffActor),
    storeTrialApi: input => clinic.exchangeStoreTrial(input, activeStaffActor),
    storeSubscriptionApi: input => clinic.exchangeStoreSubscription(input, activeStaffActor),
    paymentMethodRegistrationAdapter: input => clinic.registerStorePaymentMethod(input, activeStaffActor),
    openSubscriptionSite: () => clinic.openStoreSubscriptionSite(activeStaffActor),
    loadHeadquartersSetup: clinic.loadHeadquartersSetup,
    createHeadquarters: clinic.createHeadquarters,
  };
}

function employeeServices({ clinic, activeStaffActor, managedDesktopHub, edition }) {
  return {
    employeeData: managedDesktopHub ? {
      retention: { load: group => clinic.loadEmployeeRetention(activeStaffActor, group), publish: input => clinic.publishEmployeeRetention(input, activeStaffActor) },
      backupStatus: edition === "store" ? {
        load: caseId => clinic.loadEmployeeBackupJobs(caseId, activeStaffActor),
        read: input => clinic.readEmployeeBackupJobStatus(input, activeStaffActor),
      } : null,
      noticeCleanup: edition === "store" ? {
        load: caseId => clinic.loadEmployeeNoticeCleanup(caseId, activeStaffActor),
        prepare: input => clinic.prepareEmployeeNoticeCleanup(input, activeStaffActor),
        execute: input => clinic.executeEmployeeNoticeCleanup(input, activeStaffActor),
        confirm: (id, allowExecute) => clinic.confirmEmployeeNoticeCleanup(id, allowExecute, activeStaffActor),
      } : null,
      dailyCloseCleanup: edition === "store" ? {
        pending: caseId => clinic.hasPendingEmployeeDailyCloseCleanup(caseId, activeStaffActor),
        load: caseId => clinic.loadEmployeeDailyCloseCleanup(caseId, activeStaffActor),
        prepare: input => clinic.prepareEmployeeDailyCloseCleanup(input, activeStaffActor),
        execute: input => clinic.executeEmployeeDailyCloseCleanup(input, activeStaffActor),
        confirm: (id, allowExecute) => clinic.confirmEmployeeDailyCloseCleanup(id, allowExecute, activeStaffActor),
      } : null,
      dailyLocalCleanup: edition === "store" ? {
        pending:caseId=>clinic.hasPendingEmployeeDailyLocalCleanup(caseId,activeStaffActor),
        load:caseId=>clinic.loadEmployeeDailyLocalCleanup(caseId,activeStaffActor),
        prepare:input=>clinic.prepareEmployeeDailyLocalCleanup(input,activeStaffActor),
        execute:input=>clinic.executeEmployeeDailyLocalCleanup(input,activeStaffActor),
        confirm:(id,retry)=>clinic.confirmEmployeeDailyLocalCleanup(id,retry,activeStaffActor),
      }:null,
      monthlyReportCleanup: edition === "store" ? {
        pending: caseId => clinic.hasPendingEmployeeMonthlyCleanup(caseId, activeStaffActor),
        load: caseId => clinic.loadEmployeeMonthlyReportCleanup(caseId, activeStaffActor),
        prepare: input => clinic.prepareEmployeeMonthlyReportCleanup(input, activeStaffActor),
        execute: input => clinic.executeEmployeeMonthlyReportCleanup(input, activeStaffActor),
        confirm: (id, allowExecute) => clinic.confirmEmployeeMonthlyReportCleanup(id, allowExecute, activeStaffActor),
      } : undefined,
      monthlyCopiesCleanup: edition === "store" ? {
        pending: caseId => clinic.hasPendingEmployeeMonthlyCleanup(caseId, activeStaffActor),
        load: caseId => clinic.loadEmployeeMonthlyCopiesCleanup(caseId, activeStaffActor),
        prepare: input => clinic.prepareEmployeeMonthlyCopiesCleanup(input, activeStaffActor),
        execute: input => clinic.executeEmployeeMonthlyCopiesCleanup(input, activeStaffActor),
        confirm: (id, allowExecute) => clinic.confirmEmployeeMonthlyCopiesCleanup(id, allowExecute, activeStaffActor),
      } : undefined,
      activityCleanup: edition === "store" ? {
        load: caseId => clinic.loadEmployeeActivityCleanup(caseId, activeStaffActor),
        prepare: input => clinic.prepareEmployeeActivityCleanup(input, activeStaffActor),
        execute: input => clinic.executeEmployeeActivityCleanup(input, activeStaffActor),
        confirm: (id, allowExecute) => clinic.confirmEmployeeActivityCleanup(id, allowExecute, activeStaffActor),
      } : null,
      businessReadCleanup: edition === "store" ? {
        pending: caseId => clinic.hasPendingEmployeeBusinessReadCleanup(caseId, activeStaffActor),
        load: caseId => clinic.loadEmployeeBusinessReadCleanup(caseId, activeStaffActor),
        prepare: input => clinic.prepareEmployeeBusinessReadCleanup(input, activeStaffActor),
        execute: input => clinic.executeEmployeeBusinessReadCleanup(input, activeStaffActor),
        confirm: (id, allowExecute) => clinic.confirmEmployeeBusinessReadCleanup(id, allowExecute, activeStaffActor),
      } : null,
      accountCleanup: edition === "store" ? {
        load: caseId => clinic.loadEmployeeAccountCleanup(caseId, activeStaffActor),
        prepare: input => clinic.prepareEmployeeAccountCleanup(input, activeStaffActor),
        execute: input => clinic.executeEmployeeAccountCleanup(input, activeStaffActor),
        confirm: (id, allowExecute) => clinic.confirmEmployeeAccountCleanup(id, allowExecute, activeStaffActor),
      } : null,
      accountCopies: edition === "store" ? {
        load: caseId => clinic.loadEmployeeAccountCopies(caseId, activeStaffActor),
        prepare: input => clinic.prepareEmployeeAccountCopies(input, activeStaffActor),
        execute: input => clinic.executeEmployeeAccountCopies(input, activeStaffActor),
        confirm: id => clinic.confirmEmployeeAccountCopies(id, activeStaffActor),
      } : null,
      cleanup: edition === "store" ? {
        prepare: input => clinic.prepareEmployeeSettlementCleanup(input, activeStaffActor),
        execute: input => clinic.executeEmployeeSettlementCleanup(input, activeStaffActor),
        verify: operationId => clinic.verifyEmployeeSettlementCleanup(operationId, activeStaffActor),
      } : null,
      load: () => clinic.loadEmployeeDataCases(activeStaffActor),
      change: input => clinic.changeEmployeeDataCase(input, activeStaffActor),
      prepareAccess: input => clinic.prepareEmployeeDataAccess(input, activeStaffActor),
      issueAccess: input => clinic.issueEmployeeDataAccess(input, activeStaffActor),
      accessFiles: edition === "store" ? {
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
    staffSettlement: managedDesktopHub && edition === "store" ? {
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
  };
}

function releaseServices({ clinic, activeStaffActor, managedDesktopHub, edition }) {
  return {
    documents: {
      load: () => clinic.loadHeadquartersDocuments(activeStaffActor),
      read: input => clinic.readHeadquartersDocuments(input, activeStaffActor),
      prepare: input => clinic.prepareHeadquartersDocument(input, activeStaffActor),
      settle: input => clinic.settleHeadquartersDocument(input, activeStaffActor),
    },
    releaseRegistration: managedDesktopHub && edition === "headquarters" ? {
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
      androidTrial: edition === "store" ? input => clinic.manageAndroidTrialUpdate(input, activeStaffActor) : null,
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
    communications: edition === "headquarters" ? {
      load: () => clinic.loadHeadquartersCommunications(activeStaffActor),
      saveDraft: input => clinic.saveHeadquartersCommunicationDraft(input, activeStaffActor),
      review: input => clinic.reviewHeadquartersCommunicationDraft(input, activeStaffActor),
      prepare: input => clinic.prepareHeadquartersCommunicationBatch(input, activeStaffActor),
      settle: input => clinic.settleHeadquartersCommunicationTarget(input, activeStaffActor),
      refreshReceipts: input => clinic.refreshHeadquartersCommunicationReceipts(input, activeStaffActor),
      refreshSchedule: input => clinic.refreshHeadquartersCommunicationSchedule(input, activeStaffActor),
      cancelSchedule: input => clinic.cancelHeadquartersCommunicationSchedule(input, activeStaffActor),
    } : null,
    closeRedelivery: edition === "headquarters" ? {
      load: options => clinic.loadHeadquartersCloseRedeliveries(activeStaffActor, options),
      read: input => clinic.readHeadquartersCloseRedelivery(input, activeStaffActor),
      prepare: input => clinic.prepareHeadquartersCloseRedelivery(input, activeStaffActor),
      settle: input => clinic.settleHeadquartersCloseRedelivery(input, activeStaffActor),
    } : null,
  };
}

function accountServices({
  clinic, activeStaffActor, managedDesktopHub, edition, pairedHub, appVersion,
  workspaceBlocked, workWindow, administratorIdentityScope, websiteAdministrationApi,
}) {
  return {
    support: {
      openWebsite: edition === "store" && pairedHub?.platform === "windows" && isStoreManagerActor(activeStaffActor)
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
      tossConnection: edition === 'headquarters' && managedDesktopHub && !workspaceBlocked ? {
        status: input => clinic.manageTossConnection({ storeId: input?.storeId, action: 'status' }, activeStaffActor),
      } : null,
      manageAdministratorIdentity: managedDesktopHub && !workWindow.secondary && !workspaceBlocked ? clinic.manageAdministratorIdentity : null,
      administratorIdentityScope,
      load: options => clinic.loadHeadquartersDirectory(activeStaffActor, options),
      openAiCredits: managedDesktopHub && edition === "store" && pairedHub?.platform === "windows"
        ? () => clinic.openStoreAiCreditWorkspace(activeStaffActor) : null,
      authenticate: input => clinic.authenticateHeadquartersDirectory(input, activeStaffActor),
      managePassword: managedDesktopHub ? input => clinic.manageHeadquartersPassword(input, activeStaffActor) : null,
      master: managedDesktopHub && edition === "headquarters" ? {
        status: () => clinic.manageMasterSession({ action: "status" }, activeStaffActor),
        setup: input => clinic.manageMasterSession({ action: "setup", ...input }, activeStaffActor),
        accounts: () => clinic.manageMasterSession({ action: "accounts" }, activeStaffActor),
        create: input => clinic.manageMasterSession({ ...input, action: "create" }, activeStaffActor),
        disable: input => clinic.manageMasterSession({ ...input, action: "disable" }, activeStaffActor),
      } : null,
      preparePc: input => clinic.prepareHeadquartersPc(input, activeStaffActor),
      issuePcEnrollment: input => clinic.issueHeadquartersPcEnrollment(input, activeStaffActor),
      prepareSource: input => clinic.prepareHeadquartersSource(input, activeStaffActor),
      authority: managedDesktopHub && edition === "store" ? input => clinic.reviewHeadquartersAuthority(input, activeStaffActor) : null,
      enrollStaff: managedDesktopHub && edition === "store" ? input => clinic.enrollHeadquartersStaff(input, activeStaffActor) : null,
      socialSignupRequests: managedDesktopHub ? input => clinic.manageHeadquartersSocialSignup(input, activeStaffActor) : null,
      businessVerification: managedDesktopHub ? input => clinic.manageHeadquartersStoreVerification(input, activeStaffActor) : null,
      read: input => clinic.readHeadquartersDirectory(input, activeStaffActor),
      prepare: input => clinic.prepareHeadquartersDirectory(input, activeStaffActor),
      settle: input => clinic.settleHeadquartersDirectory(input, activeStaffActor),
    },
    websiteAdministration: websiteAdministrationApi,
  };
}

function workspaceServices({ clinic, activeStaffActor }) {
  return {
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
  };
}

export function connectedMarketProps(clinic, activeStaffActor) {
  return {
    loadMarketInsightCenter: clinic.loadMarketInsightCenter,
    previewMarketInsightImport: clinic.previewMarketInsightImport,
    importMarketInsightPackage: (rawText, meta) => clinic.importMarketInsightPackage(rawText, meta, activeStaffActor),
    setMarketInsightAlertDecision: (input) => clinic.setMarketInsightAlertDecision(input, activeStaffActor),
    updateMarketInsightReportLink: (input) => clinic.updateMarketInsightReportLink(input, activeStaffActor),
    getMarketInsightEvidenceLink: clinic.getMarketInsightEvidenceLink,
    getMarketInsightAlertHistory: clinic.getMarketInsightAlertHistory,
    refreshMarketInsightSchedule: (_actor, now) => clinic.refreshMarketInsightSchedule(activeStaffActor, now),
    getMarketInsightCodexReference: clinic.getMarketInsightCodexReference,
  };
}
