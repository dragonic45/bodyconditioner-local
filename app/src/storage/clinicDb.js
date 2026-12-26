import { getStaffWorkRole, isStoreManagerActor, isMasterStoreActor } from "../domain/masterStoreAccess.js";
import { makeDatedChartRecord } from "../domain/chartDocuments.js";
import { changeChartRecordLifecycle } from "../domain/chartRecordLifecycle.js";
import { businessOwnStore, requireBusinessBinding, requireBusinessRow } from "../domain/headquartersBusinessScope.js";
import { shopPrivacy } from '../shopPrivacy.js';
import { assertBusinessWorkEntitlement } from "./businessWorkEntitlementGate.js";
import { assertBusinessVerificationWriteAllowed } from "./businessVerificationWriteGuard.js";
import { assessSelfIntakeRegistration,receivedSelfIntakeReference } from '../domain/customerSelfIntakeRegistration.js';
import {
  CLINIC_DB_NAME,
  CLINIC_DB_VERSION,
  DEFAULT_STORE_ID,
  STORE_NAMES,
  buildInitialClinicData,
  createUuidV4,
  createDeviceId,
  createIntakeBundle,
  customerFromBasic,
  formatBirth,
  calculateAge,
  customerFromIntake,
  defaultSettings,
  findChartSessionForDraft,
  makeCareRecord,
  makeCareRecordId,
  makeChartSession,
  makeCustomerPhoneMetaId,
  makeIntakeRecord,
  makeSyntheticCustomerId,
  makeSyncOutboxId,
  makeVisitFromIntake,
  markDeleted,
  mergeSettingsDefaults,
  normalizePhone,
  saveProgramDraft,
  withMeta,
} from "../domain/clinic.js";
import {
  getActiveSaleRecords,
  getRestorableSaleRecords,
  getSaleBusinessDate,
  makeSalesLedgerEntry,
  makeSalesProposal,
} from "../domain/salesAnalytics.js";
import {
  ClinicDataError,
  DATA_ERROR_CODES,
} from "../domain/returnCyclesBenefits.js";
import {
  VOICE_RECORDING_ERROR_CODES,
  VoiceRecordingError,
  prepareConfirmedVoiceSummary,
  validateVoiceBindIntentTarget,
} from "../domain/voiceRecording.js";
import { assertProgramMutationActor } from "../domain/programPermissions.js";
import { isCustomerListArchived } from "../domain/customerListArchive.js";
import {
  assertNotPairedLocalCentralActor,
  isPairedLocalActor,
} from "../domain/offlineAuthorization.js";
import {
  DEMO_STAFF_PIN_USAGE,
  STAFF_ERROR_CODES,
  StaffIdentityError,
  actorFromStaff,
  applyPinFailure,
  assertManageStaff,
  assertStaffCanAuthenticate,
  lockedUntilDate,
  makeStaffCredential,
  makeStaffMember,
  pinFailureError,
  projectStaffMember,
  resetPinFailure,
  resolveStaffAuthPolicy,
  verifyPin,
} from "../domain/staffIdentity.js";
import {
  loadDeviceSyncSummary,
  resumeLegacyOutboxMigration,
} from "./deviceSyncDb.js";
import { shopDateKey } from "../shopDate.js";
import { markCustomerRetentionDirtyInTransaction } from "./customerRetentionLinkDb.js";
import { publishWorkspaceChange } from './workspaceChanges.js';
import { useStrictTransactions } from './durableTransactions.js';
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { assertAppointmentActor, AppointmentError } from '../domain/localAppointments.js';
import { makeAppointmentVisitLink, matchCurrentAppointment } from '../domain/appointmentVisit.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import {
  customerDataRequestReplayFingerprint,
  matchesCustomerDataRequestReplayFingerprint,
} from '../domain/customerDataRequestFingerprint.js';
import { assertCustomerDataRequestWriteAllowed, assertSalesMemoWriteAllowed } from './customerDataRequestWriteGuard.js';
import { readCustomerUseControls } from './customerDataUseControlDb.js';
import { projectCustomerUseSnapshot } from '../domain/customerDataUseControl.js';
import { customerRegionChanges } from '../domain/customerRegions.js';

const MUTATING_STORES = new Set([
  STORE_NAMES.customers,
  STORE_NAMES.visits,
  STORE_NAMES.intakes,
  STORE_NAMES.chartSessions,
  STORE_NAMES.careRecords,
  STORE_NAMES.careEpisodes,
  STORE_NAMES.careEpisodeEvents,
  STORE_NAMES.returnCheckIns,
  STORE_NAMES.benefitAccounts,
  STORE_NAMES.benefitLedgerEntries,
  STORE_NAMES.sharedNotes,
  STORE_NAMES.sharedNoteEvents,
  STORE_NAMES.salesProposals,
  STORE_NAMES.salesLedgerEntries,
  STORE_NAMES.staffMembers,
  STORE_NAMES.programs,
  STORE_NAMES.settings,
]);

const LOCAL_ONLY_LEDGER_STORES = new Set([
  STORE_NAMES.benefitAccounts,
  STORE_NAMES.benefitLedgerEntries,
  STORE_NAMES.salesLedgerEntries,
]);

const VOICE_BIND_INTENT_META_PREFIX = "voice-bind-intent:";

function makeVoiceBindIntentMetaId(draftId) {
  return `${VOICE_BIND_INTENT_META_PREFIX}${encodeURIComponent(draftId)}`;
}

function voiceBindActor(actor) {
  const actorId = String(actor?.id ?? "").trim();
  const storeId = String(actor?.storeId ?? "").trim();
  const validIdentity = (value) => Boolean(value && value.length <= 128 && !/[\\/\u0000-\u001f\u007f]/.test(value));
  if (actor?.authenticated !== true || !validIdentity(actorId) || !validIdentity(storeId)) {
    throw new VoiceRecordingError(
      VOICE_RECORDING_ERROR_CODES.AUTH_REQUIRED,
      "녹음 연결 대상을 저장하려면 현재 직원 인증이 필요합니다.",
    );
  }
  return { actorId, storeId };
}

function projectVoiceBindIntent(record) {
  if (!record || record.kind !== "voice-bind-intent" || record.version !== 1) return null;
  return {
    draftId: record.draftId,
    customerId: record.customerId,
    visitId: record.visitId,
    actorId: record.actorId,
    storeId: record.storeId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    status: record.status,
    ...(record.completedAt ? { completedAt: record.completedAt } : {}),
  };
}

const OPERATIONAL_STORE_NAMES = [
  STORE_NAMES.customers,
  STORE_NAMES.visits,
  STORE_NAMES.intakes,
  STORE_NAMES.chartSessions,
  STORE_NAMES.careRecords,
  STORE_NAMES.careEpisodes,
  STORE_NAMES.careEpisodeEvents,
  STORE_NAMES.returnCheckIns,
  STORE_NAMES.benefitAccounts,
  STORE_NAMES.benefitLedgerEntries,
  STORE_NAMES.sharedNotes,
  STORE_NAMES.sharedNoteEvents,
  STORE_NAMES.salesProposals,
  STORE_NAMES.salesLedgerEntries,
  STORE_NAMES.staffMembers,
  STORE_NAMES.programs,
  STORE_NAMES.settings,
];

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      if (transaction.mode === 'readwrite' && Array.from(transaction.objectStoreNames ?? []).some(name => name !== STORE_NAMES.syncMeta)) {
        publishWorkspaceChange('data', transaction.db?.name ?? null);
      }
      resolve();
    };
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function abortTransaction(transaction) {
  const aborted = transactionDone(transaction).catch(() => undefined);
  transaction.abort();
  await aborted;
}

async function abortTransactionQuietly(transaction) {
  if (!transaction || transaction.finished === true || transaction.readyState === "done") return;
  await abortTransaction(transaction).catch(() => undefined);
}

function getUpgradeStore(db, transaction, name, options = { keyPath: "id" }) {
  if (!db.objectStoreNames.contains(name)) return db.createObjectStore(name, options);
  return transaction?.objectStore(name) ?? null;
}

function ensureIndex(store, name, keyPath, options = { unique: false }) {
  if (store && !store.indexNames.contains(name)) store.createIndex(name, keyPath, options);
}

function ensureStoreIdIndex(store) {
  ensureIndex(store, "storeId", "storeId");
}

function migrateDefaultStoreId(store) {
  if (!store) return;
  if (typeof store.openCursor === "function") {
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const value = cursor.value;
      if (value && !value.storeId) {
        cursor.update({ ...value, storeId: DEFAULT_STORE_ID });
      }
      cursor.continue();
    };
    return;
  }
  if (store.storeState?.records instanceof Map) {
    for (const [key, value] of store.storeState.records.entries()) {
      if (value && !value.storeId) store.storeState.records.set(key, { ...value, storeId: DEFAULT_STORE_ID });
    }
    return;
  }
  if (typeof store.getAll === "function") {
    const request = store.getAll();
    request.onsuccess = () => {
      (request.result ?? []).forEach((value) => {
        if (value && !value.storeId) store.put({ ...value, storeId: DEFAULT_STORE_ID });
      });
    };
  }
}

function makeAuditId(prefix, now = new Date()) {
  const stamp = (typeof now === "string" ? now : now.toISOString()).replace(/\D/g, "").slice(0, 14);
  const random = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}-${stamp}-${random}`;
}

function isoNow(now = new Date()) {
  return typeof now === "string" ? now : now.toISOString();
}

function actorAllowsAutomaticSyntheticSync(actor = null, storeName, record) {
  if (
    storeName !== STORE_NAMES.programs
    || record.synthetic !== true
    || actor?.authenticated !== true
    || !actor.id
  ) {
    return { allowed: false, authGrantId: null };
  }
  if (actor.authorizationSource === "prototype-pin") {
    return { allowed: true, authGrantId: `prototype-pin:${actor.id}:${actor.storeId ?? DEFAULT_STORE_ID}` };
  }
  if ((actor.authorizationSource === "paired-native-pin" && String(actor.authGrantId ?? "").trim()) || isMasterStoreActor(actor)) {
    return { allowed: true, authGrantId: String(actor.authGrantId) };
  }
  if (isPairedLocalActor(actor)) {
    return { allowed: true, authGrantId: String(actor.authGrantId) };
  }
  if (actor.authorizationSource === "cloud-device-pin" && String(actor.authGrantId ?? "").trim()) {
    return { allowed: true, authGrantId: String(actor.authGrantId) };
  }
  return { allowed: false, authGrantId: null };
}

export function upgradeClinicSchema(db, transaction) {
  const customers = getUpgradeStore(db, transaction, STORE_NAMES.customers);
  ensureIndex(customers, "phoneNormalized", "phoneNormalized");
  ensureIndex(customers, "updatedAt", "updatedAt");

  const visits = getUpgradeStore(db, transaction, STORE_NAMES.visits);
  ensureIndex(visits, "customerId", "customerId");
  ensureIndex(visits, "date", "date");
  ensureIndex(visits, "updatedAt", "updatedAt");

  const intakes = getUpgradeStore(db, transaction, STORE_NAMES.intakes);
  ensureIndex(intakes, "customerId", "customerId");
  ensureIndex(intakes, "visitId", "visitId");
  ensureIndex(intakes, "updatedAt", "updatedAt");

  const chartSessions = getUpgradeStore(db, transaction, STORE_NAMES.chartSessions);
  ensureIndex(chartSessions, "customerId", "customerId");
  ensureIndex(chartSessions, "updatedAt", "updatedAt");

  const careRecords = getUpgradeStore(db, transaction, STORE_NAMES.careRecords);
  ensureIndex(careRecords, "customerId", "customerId");
  ensureIndex(careRecords, "visitId", "visitId", { unique: true });
  ensureIndex(careRecords, "updatedAt", "updatedAt");

  const careEpisodes = getUpgradeStore(db, transaction, STORE_NAMES.careEpisodes);
  ensureIndex(careEpisodes, "customerId", "customerId");
  ensureIndex(careEpisodes, "activeCustomerId", "activeCustomerId", { unique: true });
  ensureIndex(careEpisodes, "status", "status");
  ensureIndex(careEpisodes, "updatedAt", "updatedAt");

  const careEpisodeEvents = getUpgradeStore(db, transaction, STORE_NAMES.careEpisodeEvents);
  ensureIndex(careEpisodeEvents, "customerId", "customerId");
  ensureIndex(careEpisodeEvents, "episodeId", "episodeId");
  ensureIndex(careEpisodeEvents, "visitId", "visitId");
  ensureIndex(careEpisodeEvents, "intentId", "intentId");
  ensureIndex(careEpisodeEvents, "occurredAt", "occurredAt");

  const returnCheckIns = getUpgradeStore(db, transaction, STORE_NAMES.returnCheckIns);
  ensureIndex(returnCheckIns, "customerId", "customerId");
  ensureIndex(returnCheckIns, "visitId", "visitId", { unique: true });
  ensureIndex(returnCheckIns, "episodeId", "episodeId");
  ensureIndex(returnCheckIns, "updatedAt", "updatedAt");

  const customerDataRequests = getUpgradeStore(db, transaction, STORE_NAMES.customerDataRequests);
  ensureIndex(customerDataRequests, "storeId", "storeId");
  ensureIndex(customerDataRequests, "customerId", "customerId");
  ensureIndex(customerDataRequests, "state", "state");
  ensureIndex(customerDataRequests, "createdAt", "createdAt");

  const benefitAccounts = getUpgradeStore(db, transaction, STORE_NAMES.benefitAccounts);
  ensureIndex(benefitAccounts, "customerId", "customerId");
  ensureIndex(benefitAccounts, "type", "type");
  ensureIndex(benefitAccounts, "status", "status");
  ensureIndex(benefitAccounts, "updatedAt", "updatedAt");

  const benefitLedgerEntries = getUpgradeStore(db, transaction, STORE_NAMES.benefitLedgerEntries);
  ensureIndex(benefitLedgerEntries, "customerId", "customerId");
  ensureIndex(benefitLedgerEntries, "accountId", "accountId");
  ensureIndex(benefitLedgerEntries, "visitId", "visitId");
  ensureIndex(benefitLedgerEntries, "originalEntryId", "originalEntryId");
  ensureIndex(benefitLedgerEntries, "intentId", "intentId");
  ensureIndex(benefitLedgerEntries, "occurredAt", "occurredAt");

  // Additive local journal. Old ledgers stay unchanged; they are not new uploads.
  const benefitTransactions = getUpgradeStore(db, transaction, STORE_NAMES.benefitTransactions);
  ensureIndex(benefitTransactions, "storeId", "storeId");
  ensureIndex(benefitTransactions, "customerId", "customerId");
  ensureIndex(benefitTransactions, "intentId", "intentId");
  ensureIndex(benefitTransactions, "createdAt", "createdAt");

  // Prepared decisions preserve both originals. They do not alter balances or
  // authorize transmission, and migration never fabricates historical reviews.
  const benefitBaselineReviews = getUpgradeStore(db, transaction, STORE_NAMES.benefitBaselineReviews);
  ensureIndex(benefitBaselineReviews, "storeId", "storeId");
  ensureIndex(benefitBaselineReviews, "customerId", "customerId");
  ensureIndex(benefitBaselineReviews, "createdAt", "createdAt");

  // Dedicated authenticated benefit receiver. Never backfill old local history
  // as a PC acknowledgement, and never include these stores in generic sync.
  for (const name of [STORE_NAMES.benefitSyncReceipts, STORE_NAMES.benefitSyncHeads,
    STORE_NAMES.benefitSyncEvents, STORE_NAMES.benefitSyncState]) {
    const store = getUpgradeStore(db, transaction, name);
    ensureIndex(store, "scopeKey", "scopeKey");
    if (name === STORE_NAMES.benefitSyncReceipts) ensureIndex(store, "recordKey", "recordKey");
  }

  const sharedNotes = getUpgradeStore(db, transaction, STORE_NAMES.sharedNotes);
  const businessOperations = getUpgradeStore(db, transaction, STORE_NAMES.businessOperations);
  ensureIndex(businessOperations, "storeId", "storeId");
  ensureIndex(businessOperations, "kind", "kind");
  for (const name of [STORE_NAMES.appointmentTransactions, STORE_NAMES.appointmentReplicaState]) {
    const store = getUpgradeStore(db, transaction, name);
    ensureIndex(store, "storeId", "storeId");
  }
  ensureIndex(sharedNotes, "customerId", "customerId");
  ensureIndex(sharedNotes, "status", "status");
  ensureIndex(sharedNotes, "pinned", "pinned");
  ensureIndex(sharedNotes, "updatedAt", "updatedAt");

  const sharedNoteEvents = getUpgradeStore(db, transaction, STORE_NAMES.sharedNoteEvents);
  ensureIndex(sharedNoteEvents, "customerId", "customerId");
  ensureIndex(sharedNoteEvents, "noteId", "noteId");
  ensureIndex(sharedNoteEvents, "intentId", "intentId", { unique: true });
  ensureIndex(sharedNoteEvents, "occurredAt", "occurredAt");

  const marketInsightPackages = getUpgradeStore(db, transaction, STORE_NAMES.marketInsightPackages);
  ensureIndex(marketInsightPackages, "disposition", "disposition");
  ensureIndex(marketInsightPackages, "reportGeneratedAt", "status.reportGeneratedAt");
  ensureIndex(marketInsightPackages, "periodEnd", "report.periodEnd");
  ensureIndex(marketInsightPackages, "contentDigest", "contentDigest");
  ensureIndex(marketInsightPackages, "importedAt", "importedAt");

  const marketInsightAlerts = getUpgradeStore(db, transaction, STORE_NAMES.marketInsightAlerts);
  ensureIndex(marketInsightAlerts, "fingerprint", "fingerprint", { unique: true });
  ensureIndex(marketInsightAlerts, "latestPackageId", "latestPackageId");
  ensureIndex(marketInsightAlerts, "category", "category");
  ensureIndex(marketInsightAlerts, "importance", "importance");
  ensureIndex(marketInsightAlerts, "checkedAt", "checkedAt");

  const marketInsightAlertStates = getUpgradeStore(db, transaction, STORE_NAMES.marketInsightAlertStates);
  ensureIndex(marketInsightAlertStates, "fingerprint", "fingerprint", { unique: true });
  ensureIndex(marketInsightAlertStates, "decisionState", "decisionState");
  ensureIndex(marketInsightAlertStates, "deferredUntil", "deferredUntil");
  ensureIndex(marketInsightAlertStates, "updatedAt", "updatedAt");

  const marketInsightAlertVersions = getUpgradeStore(db, transaction, STORE_NAMES.marketInsightAlertVersions);
  ensureIndex(marketInsightAlertVersions, "packageId", "packageId");
  ensureIndex(marketInsightAlertVersions, "fingerprint", "fingerprint");
  ensureIndex(marketInsightAlertVersions, "checkedAt", "content.checkedAt");

  const marketInsightReportLinks = getUpgradeStore(db, transaction, STORE_NAMES.marketInsightReportLinks);
  ensureIndex(marketInsightReportLinks, "latestPackageId", "latestPackageId");
  ensureIndex(marketInsightReportLinks, "connectionStatus", "connectionStatus");
  ensureIndex(marketInsightReportLinks, "updatedAt", "updatedAt");

  const marketInsightAudits = getUpgradeStore(db, transaction, STORE_NAMES.marketInsightAudits);
  ensureIndex(marketInsightAudits, "intentId", "intentId", { unique: true });
  ensureIndex(marketInsightAudits, "action", "action");
  ensureIndex(marketInsightAudits, "packageId", "packageId");
  ensureIndex(marketInsightAudits, "fingerprint", "fingerprint");
  ensureIndex(marketInsightAudits, "occurredAt", "occurredAt");

  const marketInsightRuntime = getUpgradeStore(db, transaction, STORE_NAMES.marketInsightRuntime);
  ensureIndex(marketInsightRuntime, "updatedAt", "updatedAt");

  const salesProposals = getUpgradeStore(db, transaction, STORE_NAMES.salesProposals);
  ensureIndex(salesProposals, "customerId", "customerId");
  ensureIndex(salesProposals, "visitId", "visitId");
  ensureIndex(salesProposals, "programId", "programId");
  ensureIndex(salesProposals, "status", "status");
  ensureIndex(salesProposals, "proposedAt", "proposedAt");
  ensureIndex(salesProposals, "updatedAt", "updatedAt");

  const salesLedgerEntries = getUpgradeStore(db, transaction, STORE_NAMES.salesLedgerEntries);
  ensureIndex(salesLedgerEntries, "customerId", "customerId");
  ensureIndex(salesLedgerEntries, "visitId", "visitId");
  ensureIndex(salesLedgerEntries, "proposalId", "proposalId");
  ensureIndex(salesLedgerEntries, "programId", "programId");
  ensureIndex(salesLedgerEntries, "salesStaffId", "salesStaffId");
  ensureIndex(salesLedgerEntries, "careStaffId", "careStaffId");
  ensureIndex(salesLedgerEntries, "originalEntryId", "originalEntryId");
  ensureIndex(salesLedgerEntries, "occurredAt", "occurredAt");
  ensureIndex(salesLedgerEntries, "updatedAt", "updatedAt");

  const staffMembers = getUpgradeStore(db, transaction, STORE_NAMES.staffMembers);
  ensureIndex(staffMembers, "storeId", "storeId");
  ensureIndex(staffMembers, "role", "role");
  ensureIndex(staffMembers, "employmentState", "employmentState");
  ensureIndex(staffMembers, "updatedAt", "updatedAt");

  const staffCredentials = getUpgradeStore(db, transaction, STORE_NAMES.staffCredentials);
  ensureIndex(staffCredentials, "storeId", "storeId");
  ensureIndex(staffCredentials, "staffId", "staffId", { unique: true });
  ensureIndex(staffCredentials, "updatedAt", "updatedAt");

  const staffAuthAudits = getUpgradeStore(db, transaction, STORE_NAMES.staffAuthAudits);
  ensureIndex(staffAuthAudits, "staffId", "staffId");
  ensureIndex(staffAuthAudits, "storeId", "storeId");
  ensureIndex(staffAuthAudits, "action", "action");
  ensureIndex(staffAuthAudits, "occurredAt", "occurredAt");

  const programs = getUpgradeStore(db, transaction, STORE_NAMES.programs);
  ensureIndex(programs, "category", "category");
  ensureIndex(programs, "updatedAt", "updatedAt");

  // Additive PC-local calendar schema; no legacy reservation import or sync writes.
  for (const name of [STORE_NAMES.localAppointments, STORE_NAMES.localAppointmentSettings, STORE_NAMES.localAppointmentEvents,
    STORE_NAMES.programBundles, STORE_NAMES.bundlePurchases, STORE_NAMES.bundleEvents]) {
    ensureStoreIdIndex(getUpgradeStore(db, transaction, name));
  }
  ensureIndex(getUpgradeStore(db, transaction, STORE_NAMES.bundlePurchases), "customerId", "customerId");
  const cashLedger = getUpgradeStore(db, transaction, STORE_NAMES.cashLedgerEntries);
  ensureStoreIdIndex(cashLedger);
  ensureIndex(cashLedger, "customerId", "customerId");
  // Additive customer-local financial references. Existing records are not backfilled.
  const customerSettlement = getUpgradeStore(db, transaction, STORE_NAMES.customerSettlementEntries);
  ensureStoreIdIndex(customerSettlement);
  ensureIndex(customerSettlement, "customerId", "customerId");

  const settings = getUpgradeStore(db, transaction, STORE_NAMES.settings);
  ensureIndex(settings, "updatedAt", "updatedAt");

  const syncOutbox = getUpgradeStore(db, transaction, STORE_NAMES.syncOutbox);
  ensureIndex(syncOutbox, "status", "status");
  ensureIndex(syncOutbox, "createdAt", "createdAt");

  getUpgradeStore(db, transaction, STORE_NAMES.syncMeta);

  const syncOperations = getUpgradeStore(
    db,
    transaction,
    STORE_NAMES.syncOperations,
    { keyPath: "operationId" },
  );
  ensureIndex(syncOperations, "status", "status");
  ensureIndex(syncOperations, "nextAttemptAt", "nextAttemptAt");
  ensureIndex(syncOperations, "storeName", "storeName");
  ensureIndex(syncOperations, "recordId", "recordId");
  ensureIndex(syncOperations, "transactionId", "transactionId");
  ensureIndex(syncOperations, "createdAtClient", "createdAtClient");

  const syncState = getUpgradeStore(db, transaction, STORE_NAMES.syncState);
  ensureIndex(syncState, "realmId", "realmId");
  ensureIndex(syncState, "updatedAt", "updatedAt");

  const syncConflicts = getUpgradeStore(db, transaction, STORE_NAMES.syncConflicts);
  ensureIndex(syncConflicts, "status", "status");
  ensureIndex(syncConflicts, "operationId", "operationId");
  ensureIndex(syncConflicts, "storeName", "storeName");
  ensureIndex(syncConflicts, "recordId", "recordId");
  ensureIndex(syncConflicts, "receivedAtLocal", "receivedAtLocal");

  const syncMigrationState = getUpgradeStore(db, transaction, STORE_NAMES.syncMigrationState);
  ensureIndex(syncMigrationState, "kind", "kind");
  ensureIndex(syncMigrationState, "status", "status");
  ensureIndex(syncMigrationState, "updatedAt", "updatedAt");

  OPERATIONAL_STORE_NAMES.forEach((storeName) => {
    if (!db.objectStoreNames.contains(storeName)) return;
    const store = transaction.objectStore(storeName);
    ensureStoreIdIndex(store);
    migrateDefaultStoreId(store);
  });
}

export function openClinicDb({ name = CLINIC_DB_NAME, onInvalidated } = {}) {
  if (!("indexedDB" in globalThis)) {
    return Promise.reject(new Error("IndexedDB를 사용할 수 없는 브라우저입니다."));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, CLINIC_DB_VERSION);
    request.onupgradeneeded = () => upgradeClinicSchema(request.result, request.transaction);
    request.onsuccess = () => {
      const db = useStrictTransactions(request.result);
      const close = db.close.bind(db), transaction = db.transaction.bind(db);
      let invalidatedError = null;
      const invalidate = (reason, cause) => {
        if (invalidatedError) return invalidatedError;
        invalidatedError = Object.assign(new Error(reason === "versionchange"
          ? "다른 창에서 저장 형식이 변경되었습니다. 작성 중인 내용을 보관한 뒤 프로그램을 모두 닫고 다시 실행해주세요."
          : "이 PC의 기록 저장소 연결이 종료되었습니다. 작성 중인 내용을 보관한 뒤 프로그램을 다시 실행해주세요."), {
          code: reason === "versionchange" ? "CLINIC_DB_VERSION_CHANGED" : "CLINIC_DB_CONNECTION_CLOSED",
          ...(cause ? { cause } : {}),
        });
        onInvalidated?.(invalidatedError, db);
        return invalidatedError;
      };
      Object.defineProperty(db, "close", { configurable: true, value() {
        invalidate("close");
        close();
      } });
      Object.defineProperty(db, "transaction", { configurable: true, value(...args) {
        if (invalidatedError) throw invalidatedError;
        try { return transaction(...args); }
        catch (error) {
          if (error?.name === "InvalidStateError") throw invalidate("close", error);
          throw error;
        }
      } });
      db.onversionchange = () => { invalidate("versionchange"); close(); };
      db.onclose = () => invalidate("close");
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}

export async function requestStoragePersistence() {
  if (!navigator.storage?.persist) return { supported: false, persisted: false };
  const persisted = await navigator.storage.persisted?.();
  if (persisted) return { supported: true, persisted: true };
  return { supported: true, persisted: await navigator.storage.persist() };
}

async function getAll(db, storeName, { includeDeleted = false } = {}) {
  const transaction = db.transaction(storeName, "readonly");
  const result = await requestToPromise(transaction.objectStore(storeName).getAll());
  await transactionDone(transaction);
  return includeDeleted ? result : result.filter((item) => !item.deletedAt);
}

async function getOne(db, storeName, id, { includeDeleted = false } = {}) {
  const transaction = db.transaction(storeName, "readonly");
  const result = await requestToPromise(transaction.objectStore(storeName).get(id));
  await transactionDone(transaction);
  return result && (includeDeleted || !result.deletedAt) ? result : null;
}

export async function loadChartTrash(db, customerId, { actor } = {}) {
  if (actor?.authenticated !== true || !actor.id || !actor.storeId) {
    throw Object.assign(new Error('로그인한 직원을 확인해 주세요.'), { code: 'STAFF_AUTH_REQUIRED' });
  }
  const tx = db.transaction(STORE_NAMES.chartSessions, 'readonly');
  const rows = await requestToPromise(tx.objectStore(STORE_NAMES.chartSessions).index('customerId').getAll(customerId));
  await transactionDone(tx);
  return rows.filter(row => row.deletedAt && (row.storeId ?? DEFAULT_STORE_ID) === actor.storeId);
}

async function putMany(db, storeName, records) {
  const transaction = db.transaction(storeName, "readwrite");
  const store = transaction.objectStore(storeName);
  records.forEach((record) => store.put(record));
  await transactionDone(transaction);
}

async function enqueue(tx, { storeName, record, operation, now, deviceId, actor = null }) {
  if (!MUTATING_STORES.has(storeName)) return;
  await markCustomerRetentionDirtyInTransaction(tx, { customerId: storeName === STORE_NAMES.customers ? record.id : record.customerId,
    storeId: record.storeId, storeName, recordId: record.id });
  const id = makeSyncOutboxId(storeName, record.id);
  const storeId = record.storeId ?? actor?.storeId ?? DEFAULT_STORE_ID;
  const actorId = actor?.id
    ?? record.actorId
    ?? record.lastActorId
    ?? record.authorId
    ?? record.createdByStaffId
    ?? record.lastEditedByStaffId
    ?? record.responsibleStaffId
    ?? null;
  const actorAuthenticated = actor?.authenticated === true;
  const authorizationSource = actor?.authorizationSource ?? null;
  const automaticSync = actorAllowsAutomaticSyntheticSync(actor, storeName, record);
  tx.objectStore(STORE_NAMES.syncOutbox).put({
    id,
    outboxVersion: 7,
    syncMode: "v7-outbox",
    storeId,
    storeName,
    recordId: record.id,
    operation,
    revision: record.revision,
    actorId,
    deviceId,
    actorAuthenticated,
    authorizationSource,
    authGrantId: automaticSync.authGrantId,
    automaticTransmissionAllowed: automaticSync.allowed,
    transmissionBlockedReason: automaticSync.allowed
      ? null
      : (storeName === STORE_NAMES.programs && record.synthetic === true ? "auth_required" : "not_synthetic_sync_scope"),
    createdAt: now,
    updatedAt: now,
    status: "pending",
    payload: {
      ...record,
      storeId,
    },
  });
}

function requiredValue(value, field) {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, `${field} 값이 필요합니다.`, { field });
  }
  return normalized;
}

function requireSalesReason(input = {}, label = "처리") {
  const reasonNote = String(input.reasonNote ?? input.note ?? "").trim();
  if (!reasonNote) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, `내부 판매 ${label} 사유가 필요합니다.`, {
      field: "reasonNote",
    });
  }
  return {
    reasonCode: String(input.reasonCode ?? label).trim() || label,
    reasonNote,
  };
}

function assertCurrentSalesLeaf(records, original, action) {
  const allowedRecords = action === "restore" ? getRestorableSaleRecords(records) : getActiveSaleRecords(records);
  if (!allowedRecords.some((entry) => String(entry.id) === String(original.id))) {
    throw new ClinicDataError(DATA_ERROR_CODES.ALREADY_REVERSED, "현재 처리 가능한 최신 내부 판매 원장이 아닙니다.", {
      originalEntryId: original.id,
      action,
      currentEntryIds: allowedRecords.map((entry) => entry.id),
    });
  }
}

function makeLinkedSalesInput(original, input, action, reason, records = []) {
  const preserveOriginal = ["cancel", "restore"].includes(action);
  return {
    ...input,
    action,
    storeId: original.storeId ?? input.storeId ?? DEFAULT_STORE_ID,
    customerId: original.customerId,
    visitId: input.visitId ?? original.visitId ?? null,
    episodeId: input.episodeId ?? original.episodeId ?? null,
    proposalId: input.proposalId ?? original.proposalId ?? null,
    originalEntryId: original.id,
    saleDate: getSaleBusinessDate(original, records),
    programSnapshot: preserveOriginal ? {
      programId: original.programId,
      nameSnapshot: original.nameSnapshot ?? original.programNameSnapshot ?? original.programId,
      categorySnapshot: original.categorySnapshot ?? original.programCategorySnapshot ?? "미분류",
      durationSnapshot: original.durationSnapshot ?? null,
      listPriceSnapshot: original.listPrice ?? original.listPriceSnapshot ?? 0,
      sessionsSnapshot: original.sessionsSnapshot ?? null,
    } : (input.programSnapshot ?? {
      programId: original.programId,
      nameSnapshot: original.nameSnapshot ?? original.programNameSnapshot ?? original.programId,
      categorySnapshot: original.categorySnapshot ?? original.programCategorySnapshot ?? "미분류",
      durationSnapshot: original.durationSnapshot ?? null,
      listPriceSnapshot: original.listPrice ?? original.listPriceSnapshot ?? 0,
      sessionsSnapshot: original.sessionsSnapshot ?? null,
    }),
    listPrice: preserveOriginal ? (original.listPrice ?? original.listPriceSnapshot ?? 0) : (input.listPrice ?? original.listPrice ?? original.listPriceSnapshot ?? 0),
    internalSaleAmount: preserveOriginal ? (original.internalSaleAmount ?? 0) : (input.internalSaleAmount ?? original.internalSaleAmount ?? 0),
    discountAmount: preserveOriginal ? (original.discountAmount ?? 0) : (input.discountAmount ?? original.discountAmount ?? 0),
    mileageAmount: preserveOriginal ? (original.mileageAmount ?? 0) : (input.mileageAmount ?? original.mileageAmount ?? 0),
    serviceAmount: preserveOriginal ? (original.serviceAmount ?? 0) : (input.serviceAmount ?? original.serviceAmount ?? 0),
    consumptionValue: preserveOriginal ? (original.consumptionValue ?? 0) : (input.consumptionValue ?? original.consumptionValue ?? 0),
    quantity: preserveOriginal ? (original.quantity ?? 1) : (input.quantity ?? original.quantity ?? 1),
    responsibleStaffId: original.responsibleStaffId ?? original.salesStaffId ?? original.careStaffId ?? input.responsibleStaffId ?? input.actor?.id ?? null,
    salesStaffId: input.salesStaffId ?? original.salesStaffId ?? original.actorId,
    careStaffId: input.careStaffId ?? original.careStaffId ?? null,
    reasonCode: reason.reasonCode,
    reasonNote: reason.reasonNote,
    note: input.note ?? "",
  };
}

function assertInternalSaleVisitOwnership(visit, { customerId, visitId }) {
  if (!visit || !visitId) return;
  if (String(visit.customerId) !== String(customerId)) {
    throw new ClinicDataError(
      DATA_ERROR_CODES.CUSTOMER_OWNERSHIP_MISMATCH,
      "내부 판매 연결 방문의 고객 소유권이 일치하지 않습니다.",
      {
        customerId,
        visitId,
        visitCustomerId: visit.customerId,
      },
    );
  }
}

async function resolveVisitResponsibility(db, input = {}, actor = null) {
  const visitId = String(input.visitId ?? "").trim();
  const visit = visitId ? await getOne(db, STORE_NAMES.visits, visitId) : null;
  assertInternalSaleVisitOwnership(visit, { customerId: input.customerId, visitId });
  const storeId = visit?.storeId ?? input.storeId ?? actor?.storeId ?? DEFAULT_STORE_ID;
  const responsibleStaffId = visit?.responsibleStaffId
    ?? input.responsibleStaffId
    ?? input.salesStaffId
    ?? input.careStaffId
    ?? actor?.id
    ?? null;
  return { visit, storeId, responsibleStaffId };
}

async function seedDemoStaff(db, { deviceId = createDeviceId(), now = new Date() } = {}) {
  const meta = await getOne(db, STORE_NAMES.syncMeta, "staff-seed-v1");
  if (meta?.completed) return false;
  const iso = isoNow(now);
  const members = [];
  const credentials = [];
  for (const seed of DEMO_STAFF_PIN_USAGE) {
    const member = makeStaffMember({
      id: seed.id,
      displayName: seed.displayName,
      role: seed.role,
      employmentState: "active",
      storeId: DEFAULT_STORE_ID,
      source: "seed",
    }, { deviceId, now, storeId: DEFAULT_STORE_ID });
    members.push(member);
    credentials.push(await makeStaffCredential({
      staffId: member.id,
      storeId: member.storeId,
      pin: seed.pin,
    }, { deviceId, now }));
  }
  const transaction = db.transaction([
    STORE_NAMES.staffMembers,
    STORE_NAMES.staffCredentials,
    STORE_NAMES.staffAuthAudits,
    STORE_NAMES.syncMeta,
  ], "readwrite");
  members.forEach((member) => transaction.objectStore(STORE_NAMES.staffMembers).put(member));
  credentials.forEach((credential) => transaction.objectStore(STORE_NAMES.staffCredentials).put(credential));
  transaction.objectStore(STORE_NAMES.staffAuthAudits).put({
    id: makeAuditId("STAFF-AUDIT", now),
    storeId: DEFAULT_STORE_ID,
    action: "seed-demo-staff",
    staffId: null,
    actorId: "system",
    deviceId,
    occurredAt: iso,
    count: members.length,
  });
  transaction.objectStore(STORE_NAMES.syncMeta).put({ id: "staff-seed-v1", completed: true, completedAt: iso, deviceId });
  await transactionDone(transaction);
  return true;
}

export async function seedClinicData(db, { deviceId = createDeviceId(), now = new Date(), includeCustomers = true } = {}) {
  const meta = await getOne(db, STORE_NAMES.syncMeta, "seed");
  let seededMain = false;
  if (meta?.completed) return seedDemoStaff(db, { deviceId, now });
  const initialData = buildInitialClinicData({ now, deviceId });
  const iso = typeof now === "string" ? now : now.toISOString();

  const transaction = db.transaction([
    STORE_NAMES.customers,
    STORE_NAMES.programs,
    STORE_NAMES.settings,
    STORE_NAMES.syncMeta,
  ], "readwrite");
  const customers = includeCustomers ? initialData.customers : [];
  customers.forEach((customer) => transaction.objectStore(STORE_NAMES.customers).put(customer));
  customers.forEach((customer) => transaction.objectStore(STORE_NAMES.syncMeta).put({
    id: makeCustomerPhoneMetaId(customer.phoneNormalized),
    customerId: customer.id,
    phoneNormalized: customer.phoneNormalized,
    updatedAt: iso,
  }));
  initialData.programs.forEach((program) => transaction.objectStore(STORE_NAMES.programs).put(program));
  transaction.objectStore(STORE_NAMES.settings).put(initialData.settings);
  transaction.objectStore(STORE_NAMES.syncMeta).put({ id: "seed", completed: true, completedAt: iso, deviceId });
  await transactionDone(transaction);
  seededMain = true;
  const seededStaff = await seedDemoStaff(db, { deviceId, now });
  return seededMain || seededStaff;
}

export async function loadClinicSnapshot(db) {
  if (!shopPrivacy.getSnapshot().protected) await resumeLegacyOutboxMigration(db);
  const [
    customers,
    visits,
    intakes,
    chartSessions,
    careRecords,
    careEpisodes,
    careEpisodeEvents,
    returnCheckIns,
    benefitAccounts,
    benefitLedgerEntries,
    sharedNotes,
    sharedNoteEvents,
    salesProposals,
    salesLedgerEntries,
    staffMembers,
    programs,
    settingsRecords,
    outbox,
    deviceSyncSummary,
  ] = await Promise.all([
    getAll(db, STORE_NAMES.customers),
    getAll(db, STORE_NAMES.visits),
    getAll(db, STORE_NAMES.intakes),
    getAll(db, STORE_NAMES.chartSessions),
    getAll(db, STORE_NAMES.careRecords),
    getAll(db, STORE_NAMES.careEpisodes),
    getAll(db, STORE_NAMES.careEpisodeEvents),
    getAll(db, STORE_NAMES.returnCheckIns),
    getAll(db, STORE_NAMES.benefitAccounts),
    getAll(db, STORE_NAMES.benefitLedgerEntries),
    getAll(db, STORE_NAMES.sharedNotes),
    getAll(db, STORE_NAMES.sharedNoteEvents),
    getAll(db, STORE_NAMES.salesProposals),
    getAll(db, STORE_NAMES.salesLedgerEntries),
    getAll(db, STORE_NAMES.staffMembers),
    getAll(db, STORE_NAMES.programs),
    getAll(db, STORE_NAMES.settings),
    getAll(db, STORE_NAMES.syncOutbox),
    loadDeviceSyncSummary(db),
  ]);
  const settings = mergeSettingsDefaults(
    settingsRecords.find((record) => record.id === defaultSettings.id) ?? defaultSettings,
  );

  const snapshot = {
    customers: customers.filter((customer) => !isCustomerListArchived(customer)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    archivedCustomers: customers.filter(isCustomerListArchived).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    visits: visits.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    intakes: intakes.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    chartSessions: chartSessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    careRecords: careRecords.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    careEpisodes: careEpisodes.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    careEpisodeEvents: careEpisodeEvents.sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt))),
    returnCheckIns: returnCheckIns.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    benefitAccounts: benefitAccounts.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    benefitLedgerEntries: benefitLedgerEntries.sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt))),
    sharedNotes: sharedNotes.sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.updatedAt).localeCompare(String(a.updatedAt))),
    sharedNoteEvents: sharedNoteEvents.sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt))),
    salesProposals: salesProposals.sort((a, b) => String(b.proposedAt).localeCompare(String(a.proposedAt))),
    salesLedgerEntries: salesLedgerEntries.sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt))),
    staffMembers: staffMembers
      .filter((member) => !member.deletedAt)
      .map(projectStaffMember)
      .sort((a, b) => String(a.displayName).localeCompare(String(b.displayName), "ko")),
    programs: programs.sort((a, b) => String(a.name).localeCompare(String(b.name), "ko")),
    settings,
    pendingSync: outbox.filter((item) => item.status === "pending" && !LOCAL_ONLY_LEDGER_STORES.has(item.storeName)).length,
    localOnlyPending: outbox.filter((item) => item.status === "pending" && LOCAL_ONLY_LEDGER_STORES.has(item.storeName)).length,
    deviceSyncSummary,
  };
  return projectCustomerUseSnapshot(snapshot, await readCustomerUseControls(db));
}

function putStaffAudit(transaction, { action, staffId = null, actor = null, deviceId, now = new Date(), details = {} }) {
  const iso = isoNow(now);
  transaction.objectStore(STORE_NAMES.staffAuthAudits).put({
    id: makeAuditId("STAFF-AUDIT", now),
    storeId: actor?.storeId ?? details.storeId ?? DEFAULT_STORE_ID,
    action,
    staffId,
    actorId: actor?.id ?? null,
    actorRole: actor?.role ?? null,
    deviceId,
    occurredAt: iso,
    details,
  });
}

function assertStaffMemberExists(member, staffId) {
  if (!member || member.deletedAt) {
    throw new StaffIdentityError(STAFF_ERROR_CODES.NOT_FOUND, "직원을 찾을 수 없습니다.", { staffId });
  }
  return member;
}

export async function authenticateStaff(db, { staffId, pin } = {}, {
  deviceId = createDeviceId(),
  now = new Date(),
} = {}) {
  const normalizedStaffId = requiredValue(staffId, "staffId");
  const storeNames = [
    STORE_NAMES.staffMembers,
    STORE_NAMES.staffCredentials,
    STORE_NAMES.staffAuthAudits,
    STORE_NAMES.settings,
  ];
  const readTransaction = db.transaction(storeNames, "readonly");
  const readCompleted = transactionDone(readTransaction);
  let member;
  let credential;
  try {
    const [storedMember, storedCredential] = await Promise.all([
      requestToPromise(readTransaction.objectStore(STORE_NAMES.staffMembers).get(normalizedStaffId)),
      requestToPromise(readTransaction.objectStore(STORE_NAMES.staffCredentials).get(normalizedStaffId)),
    ]);
    await readCompleted;
    member = assertStaffMemberExists(
      storedMember,
      normalizedStaffId,
    );
    assertStaffCanAuthenticate(member);
    credential = storedCredential;
    if (!credential) {
      throw new StaffIdentityError(STAFF_ERROR_CODES.NOT_FOUND, "직원 PIN credential을 찾을 수 없습니다.", { staffId: normalizedStaffId });
    }
  } catch (error) {
    await abortTransactionQuietly(readTransaction);
    throw error;
  }

  // WebCrypto completion is not an IndexedDB request and cannot keep a browser
  // transaction alive. Verify against the read snapshot before opening the
  // transaction that atomically records the result.
  const initiallyLocked = lockedUntilDate(credential, now);
  const verified = initiallyLocked ? false : await verifyPin(pin, credential);
  const transaction = db.transaction(storeNames, "readwrite");
  const completed = transactionDone(transaction);
  let authenticationError = null;
  let authenticatedMember = null;
  try {
    const [storedSettings, currentStoredMember, currentCredential] = await Promise.all([
      requestToPromise(transaction.objectStore(STORE_NAMES.settings).get(defaultSettings.id)),
      requestToPromise(transaction.objectStore(STORE_NAMES.staffMembers).get(normalizedStaffId)),
      requestToPromise(transaction.objectStore(STORE_NAMES.staffCredentials).get(normalizedStaffId)),
    ]);
    const policy = resolveStaffAuthPolicy(mergeSettingsDefaults(storedSettings ?? defaultSettings));
    const currentMember = assertStaffMemberExists(currentStoredMember, normalizedStaffId);
    assertStaffCanAuthenticate(currentMember);
    if (!currentCredential) {
      throw new StaffIdentityError(STAFF_ERROR_CODES.NOT_FOUND, "직원 PIN credential을 찾을 수 없습니다.", { staffId: normalizedStaffId });
    }

    const memberUnchanged = currentMember.id === member.id
      && currentMember.storeId === member.storeId
      && currentMember.role === member.role
      && currentMember.employmentState === member.employmentState
      && (Number(currentMember.revision) || 0) === (Number(member.revision) || 0)
      && String(currentMember.updatedAt ?? "") === String(member.updatedAt ?? "");
    const credentialUnchanged = currentCredential.id === credential.id
      && currentCredential.staffId === credential.staffId
      && currentCredential.storeId === credential.storeId
      && currentCredential.algorithm === credential.algorithm
      && currentCredential.salt === credential.salt
      && currentCredential.verifier === credential.verifier
      && (Number(currentCredential.revision) || 0) === (Number(credential.revision) || 0)
      && String(currentCredential.updatedAt ?? "") === String(credential.updatedAt ?? "");
    const lockedUntil = lockedUntilDate(currentCredential, now);
    const credentialStore = transaction.objectStore(STORE_NAMES.staffCredentials);

    if (lockedUntil) {
      putStaffAudit(transaction, { action: "pin-rate-limited", staffId: normalizedStaffId, deviceId, now, details: { storeId: currentMember.storeId, lockedUntil } });
      authenticationError = new StaffIdentityError(STAFF_ERROR_CODES.PIN_RATE_LIMITED, "PIN 잠금 중입니다.", {
        remainingAttempts: 0,
        lockedUntil,
      });
    } else if (!memberUnchanged || !credentialUnchanged) {
      putStaffAudit(transaction, {
        action: "pin-auth-stale",
        staffId: normalizedStaffId,
        deviceId,
        now,
        details: { storeId: currentMember.storeId },
      });
      authenticationError = new StaffIdentityError(
        STAFF_ERROR_CODES.PIN_INVALID,
        "로그인 정보가 변경되었습니다. PIN을 다시 입력해 주세요.",
        { remainingAttempts: null, lockedUntil, reason: "STALE_AUTH_STATE" },
      );
    } else if (!verified) {
      const failed = applyPinFailure(currentCredential, { now, deviceId, policy });
      credentialStore.put(failed);
      putStaffAudit(transaction, { action: "pin-failed", staffId: normalizedStaffId, deviceId, now, details: { storeId: currentMember.storeId, failedAttempts: failed.failedAttempts, lockedUntil: failed.lockedUntil } });
      authenticationError = pinFailureError(failed, { policy });
    } else {
      const reset = resetPinFailure(currentCredential, { now, deviceId });
      credentialStore.put(reset);
      putStaffAudit(transaction, { action: "pin-authenticated", staffId: normalizedStaffId, deviceId, now, details: { storeId: currentMember.storeId } });
      authenticatedMember = currentMember;
    }
    await completed;
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
  if (authenticationError) throw authenticationError;
  return actorFromStaff(authenticatedMember);
}

export async function createStaffMember(db, input = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
} = {}) {
  assertManageStaff(actor, null, input);
  const iso = isoNow(now);
  const member = makeStaffMember({
    ...input,
    storeId: input.storeId ?? actor?.storeId ?? DEFAULT_STORE_ID,
  }, { deviceId, now, storeId: actor?.storeId ?? DEFAULT_STORE_ID });
  assertManageStaff(actor, member, member);
  const credential = await makeStaffCredential({
    staffId: member.id,
    storeId: member.storeId,
    pin: input.pin,
  }, { deviceId, now });
  const transaction = db.transaction([
    STORE_NAMES.staffMembers,
    STORE_NAMES.staffCredentials,
    STORE_NAMES.staffAuthAudits,
    STORE_NAMES.syncOutbox,
  ], "readwrite");
  try {
    const memberStore = transaction.objectStore(STORE_NAMES.staffMembers);
    const credentialStore = transaction.objectStore(STORE_NAMES.staffCredentials);
    const [existingMember, existingCredential] = await Promise.all([
      requestToPromise(memberStore.get(member.id)),
      requestToPromise(credentialStore.get(member.id)),
    ]);
    if ((existingMember && !existingMember.deletedAt) || existingCredential) {
      throw new StaffIdentityError(STAFF_ERROR_CODES.INVALID_INPUT, "이미 존재하는 직원 ID입니다.", {
        staffId: member.id,
      });
    }
    memberStore.put(member);
    credentialStore.put(credential);
    putStaffAudit(transaction, { action: "staff-created", staffId: member.id, actor, deviceId, now, details: { storeId: member.storeId, role: member.role } });
    await enqueue(transaction, { storeName: STORE_NAMES.staffMembers, record: member, operation: "create", now: iso, deviceId, actor });
    await transactionDone(transaction);
    return projectStaffMember(member);
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
}

export async function updateStaffMember(db, staffId, patch = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
} = {}) {
  const normalizedStaffId = requiredValue(staffId, "staffId");
  const iso = isoNow(now);
  const transaction = db.transaction([
    STORE_NAMES.staffMembers,
    STORE_NAMES.staffAuthAudits,
    STORE_NAMES.syncOutbox,
  ], "readwrite");
  try {
    const store = transaction.objectStore(STORE_NAMES.staffMembers);
    const current = assertStaffMemberExists(await requestToPromise(store.get(normalizedStaffId)), normalizedStaffId);
    assertManageStaff(actor, current, patch);
    const member = makeStaffMember({
      ...current,
      ...patch,
      id: current.id,
      storeId: current.storeId,
    }, { existingMember: current, deviceId, now, storeId: current.storeId });
    if (current.employmentState === "active" && ["director", "hq"].includes(current.role)
      && (member.employmentState !== "active" || !["director", "hq"].includes(member.role))) {
      const staff = await requestToPromise(store.getAll());
      if (!staff.some((item) => item.id !== current.id && item.storeId === current.storeId
        && item.employmentState === "active" && !item.deletedAt && ["director", "hq"].includes(item.role))) {
        throw new StaffIdentityError(STAFF_ERROR_CODES.INVALID_INPUT, "마지막 재직 관리자는 퇴사·휴직 처리하거나 관리사로 변경할 수 없습니다.");
      }
    }
    store.put(member);
    putStaffAudit(transaction, { action: "staff-updated", staffId: member.id, actor, deviceId, now, details: { storeId: member.storeId, role: member.role, employmentState: member.employmentState } });
    await enqueue(transaction, { storeName: STORE_NAMES.staffMembers, record: member, operation: "update", now: iso, deviceId, actor });
    await transactionDone(transaction);
    return projectStaffMember(member);
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
}

export async function resetStaffPin(db, staffId, { pin } = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
} = {}) {
  const normalizedStaffId = requiredValue(staffId, "staffId");
  const actorId = requiredValue(actor?.id, "actor.id");
  const assertCurrentResetActor = (storedActor, targetMember) => {
    const currentActor = assertStaffMemberExists(storedActor, actorId);
    assertStaffCanAuthenticate(currentActor);
    if (actor?.authenticated !== true
      || currentActor.id !== actorId
      || currentActor.role !== actor.role
      || currentActor.storeId !== actor.storeId) {
      throw new StaffIdentityError(
        STAFF_ERROR_CODES.FORBIDDEN,
        "현재 관리자 권한을 다시 확인한 뒤 시도해 주세요.",
        { staffId: normalizedStaffId, reason: "STALE_ACTOR_STATE" },
      );
    }
    const currentActorIdentity = {
      ...actor,
      id: currentActor.id,
      displayName: currentActor.displayName,
      role: currentActor.role,
      storeId: currentActor.storeId,
    };
    assertManageStaff(currentActorIdentity, targetMember, {});
    return { currentActor, currentActorIdentity };
  };
  const storeNames = [
    STORE_NAMES.staffMembers,
    STORE_NAMES.staffCredentials,
    STORE_NAMES.staffAuthAudits,
  ];
  const readTransaction = db.transaction(storeNames, "readonly");
  const readCompleted = transactionDone(readTransaction);
  let member;
  let actorMember;
  let credentialSnapshot;
  try {
    const [storedMember, storedCredential, storedActor] = await Promise.all([
      requestToPromise(readTransaction.objectStore(STORE_NAMES.staffMembers).get(normalizedStaffId)),
      requestToPromise(readTransaction.objectStore(STORE_NAMES.staffCredentials).get(normalizedStaffId)),
      requestToPromise(readTransaction.objectStore(STORE_NAMES.staffMembers).get(actorId)),
    ]);
    await readCompleted;
    member = assertStaffMemberExists(storedMember, normalizedStaffId);
    ({ currentActor: actorMember } = assertCurrentResetActor(storedActor, member));
    credentialSnapshot = storedCredential ?? null;
  } catch (error) {
    await abortTransactionQuietly(readTransaction);
    throw error;
  }

  // PIN hashing may outlive an IndexedDB task. Build the replacement before
  // opening the transaction that revalidates and commits the reset.
  const credential = await makeStaffCredential({
    staffId: member.id,
    storeId: member.storeId,
    pin,
  }, { existingCredential: credentialSnapshot, deviceId, now });
  const transaction = db.transaction(storeNames, "readwrite");
  const completed = transactionDone(transaction);
  let resetError = null;
  let resetMember = null;
  try {
    const [currentStoredMember, currentStoredCredential, currentStoredActor] = await Promise.all([
      requestToPromise(transaction.objectStore(STORE_NAMES.staffMembers).get(normalizedStaffId)),
      requestToPromise(transaction.objectStore(STORE_NAMES.staffCredentials).get(normalizedStaffId)),
      requestToPromise(transaction.objectStore(STORE_NAMES.staffMembers).get(actorId)),
    ]);
    const currentMember = assertStaffMemberExists(currentStoredMember, normalizedStaffId);
    const {
      currentActor,
      currentActorIdentity,
    } = assertCurrentResetActor(currentStoredActor, currentMember);
    const currentCredential = currentStoredCredential ?? null;
    const memberUnchanged = currentMember.id === member.id
      && currentMember.storeId === member.storeId
      && currentMember.role === member.role
      && currentMember.employmentState === member.employmentState
      && (Number(currentMember.revision) || 0) === (Number(member.revision) || 0)
      && String(currentMember.updatedAt ?? "") === String(member.updatedAt ?? "");
    const actorUnchanged = currentActor.id === actorMember.id
      && currentActor.storeId === actorMember.storeId
      && currentActor.role === actorMember.role
      && currentActor.employmentState === actorMember.employmentState
      && (Number(currentActor.revision) || 0) === (Number(actorMember.revision) || 0)
      && String(currentActor.updatedAt ?? "") === String(actorMember.updatedAt ?? "");
    const credentialUnchanged = currentCredential === null && credentialSnapshot === null
      || Boolean(currentCredential && credentialSnapshot
        && currentCredential.id === credentialSnapshot.id
        && currentCredential.staffId === credentialSnapshot.staffId
        && currentCredential.storeId === credentialSnapshot.storeId
        && currentCredential.algorithm === credentialSnapshot.algorithm
        && currentCredential.salt === credentialSnapshot.salt
        && currentCredential.verifier === credentialSnapshot.verifier
        && (Number(currentCredential.revision) || 0) === (Number(credentialSnapshot.revision) || 0)
        && (Number(currentCredential.failedAttempts) || 0) === (Number(credentialSnapshot.failedAttempts) || 0)
        && String(currentCredential.lockedUntil ?? "") === String(credentialSnapshot.lockedUntil ?? "")
        && String(currentCredential.lastAuthenticatedAt ?? "") === String(credentialSnapshot.lastAuthenticatedAt ?? "")
        && String(currentCredential.updatedAt ?? "") === String(credentialSnapshot.updatedAt ?? ""));

    if (!actorUnchanged) {
      putStaffAudit(transaction, {
        action: "pin-reset-actor-stale",
        staffId: normalizedStaffId,
        actor: currentActorIdentity,
        deviceId,
        now,
        details: { storeId: currentMember.storeId },
      });
      resetError = new StaffIdentityError(
        STAFF_ERROR_CODES.FORBIDDEN,
        "관리자 정보가 변경되었습니다. 현재 권한을 다시 확인한 뒤 시도해 주세요.",
        { staffId: normalizedStaffId, reason: "STALE_ACTOR_STATE" },
      );
    } else if (!memberUnchanged || !credentialUnchanged) {
      putStaffAudit(transaction, {
        action: "pin-reset-stale",
        staffId: normalizedStaffId,
        actor: currentActorIdentity,
        deviceId,
        now,
        details: { storeId: currentMember.storeId },
      });
      resetError = new StaffIdentityError(
        STAFF_ERROR_CODES.INVALID_INPUT,
        "직원 또는 PIN 정보가 변경되었습니다. 현재 상태를 확인한 뒤 다시 시도해 주세요.",
        { staffId: normalizedStaffId, reason: "STALE_STAFF_STATE" },
      );
    } else {
      const credentialStore = transaction.objectStore(STORE_NAMES.staffCredentials);
      credentialStore.put(credential);
      putStaffAudit(transaction, { action: "pin-reset", staffId: currentMember.id, actor: currentActorIdentity, deviceId, now, details: { storeId: currentMember.storeId } });
      resetMember = currentMember;
    }
    await completed;
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
  if (resetError) throw resetError;
  return projectStaffMember(resetMember);
}

const basicCustomerRequestKey = requestId => `customer-basic-request:${requestId}`;
const selfIntakeCustomerKey=(storeId,id)=>`customer-self-intake:${JSON.stringify([storeId,id])}`;
export async function readSelfIntakeCustomerRegistration(db,source,context={}){
  const {actor,assertCurrent}=context;assertAppointmentActor(actor,{deviceKind:context.deviceKind??'desktop_client'});
  if(getStaffWorkRole(actor)!=='director'||typeof assertCurrent!=='function'||!source?.id||!/^[a-f0-9]{64}$/.test(source.responseHash??''))throw Object.assign(new Error('현재 매장의 설문 등록 결과를 확인해 주세요.'),{code:'CUSTOMER_SURVEY_SOURCE'});
  assertCurrent();const tx=db.transaction([STORE_NAMES.syncMeta,STORE_NAMES.customers],'readonly'),done=transactionDone(tx);
  const prior=await requestToPromise(tx.objectStore(STORE_NAMES.syncMeta).get(selfIntakeCustomerKey(actor.storeId,source.id)));
  if(!prior){await done;assertCurrent();return null;}
  if(prior.storeId!==actor.storeId||prior.responseHash!==source.responseHash)throw Object.assign(new Error('보관한 설문 등록 원문이 달라졌습니다.'),{code:'CUSTOMER_SURVEY_SOURCE'});
  const customer=await requestToPromise(tx.objectStore(STORE_NAMES.customers).get(prior.customerId));await done;assertCurrent();
  return customer&&customer.storeId===actor.storeId&&!customer.deletedAt&&!isCustomerListArchived(customer)?{status:'created',requestId:prior.requestId,customer}:{status:'inactive',customerId:prior.customerId};
}
const basicCustomerCandidate = customer => ({ id: customer.id, name: customer.name, birth: customer.birth ?? "", phone: customer.phone,
  revision: customer.revision, archived: isCustomerListArchived(customer) });

export async function saveCustomerRegions(db, input, context = {}) {
  const { actor, deviceId, deviceKind = "desktop_client", assertCurrent, storageReceipt = null, now = new Date() } = context;
  const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
  const identity = { id: actor?.id, storeId: actor?.storeId, role: actor?.role, authGrantId: actor?.authGrantId };
  const assertActor = () => {
    assertAppointmentActor(actor, { deviceKind });
    if (!["desktop_client", "windows_tablet"].includes(deviceKind) || !["director", "therapist"].includes(getStaffWorkRole(actor))
      || typeof assertCurrent !== "function" || Object.keys(identity).some(key => identity[key] !== actor[key])) fail("AUTH", "매장 PC에서 현재 직원 로그인을 확인해주세요.");
    assertCurrent();
  };
  assertActor();
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !["customerId", "storeId", "expectedRevision", "changes"].includes(key))
    || !input.customerId || input.storeId !== actor.storeId || !deviceId || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
    fail("CUSTOMER_REGION_INPUT", "현재 매장의 고객과 변경 전 기록을 확인해주세요.");
  }
  input = structuredClone(input);
  const changes = customerRegionChanges(input.changes, now);
  const tx = db.transaction([STORE_NAMES.customers, STORE_NAMES.syncOutbox, STORE_NAMES.syncMeta], "readwrite");
  const done = transactionDone(tx); done.catch(() => {});
  try {
    const acknowledged = await readEditReceipt(tx, storageReceipt);
    if (acknowledged) { assertActor(); await done; return acknowledged.result; }
    const store = tx.objectStore(STORE_NAMES.customers), current = await requestToPromise(store.get(input.customerId));
    if (!current || current.storeId !== actor.storeId || current.deletedAt || isCustomerListArchived(current)) fail("CUSTOMER_REGION_INPUT", "현재 고객 목록에서 고객을 다시 선택해주세요.");
    if (current.revision !== input.expectedRevision) fail("CUSTOMER_REGION_STALE", "다른 곳에서 고객정보가 변경됐습니다. 현재 기록을 다시 불러온 뒤 선택해주세요.");
    for (const field of Object.keys(changes)) await assertCustomerDataRequestWriteAllowed(tx, {
      storeName: STORE_NAMES.customers, recordId: current.id, customerId: current.id, storeId: current.storeId, field, baseRevision: input.expectedRevision,
    });
    assertActor();
    const saved = withMeta({ ...current, ...changes, lastEditedByStaffId: actor.id }, { now, deviceId });
    store.put(saved);
    await enqueue(tx, { storeName: STORE_NAMES.customers, record: saved, operation: "update", now: saved.updatedAt, deviceId, actor });
    writeEditReceipt(tx, storageReceipt, saved);
    assertActor(); await done; assertActor(); return saved;
  } catch (error) { try { tx.abort(); } catch { /* settled */ } await done.catch(() => {}); throw error; }
}

// A phone is a search key, never a person's identity. The review and explicit
// separate-person creation have distinct immutable requests, including no-ops.
export async function saveCustomerBasic(db, input, context = {}) {
  const { actor, deviceId, deviceKind = "desktop_client", assertCurrent, storageReceipt = null, now = new Date() } = context;
  const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
  const identity = { id: actor?.id, storeId: actor?.storeId, role: actor?.role, authGrantId: actor?.authGrantId };
  const assertActor = () => {
    assertAppointmentActor(actor, { deviceKind });
    if (!["therapist", "director"].includes(getStaffWorkRole(actor)) || typeof assertCurrent !== "function"
      || Object.keys(identity).some(key => identity[key] !== actor[key])) fail("AUTH", "현재 매장 직원 로그인을 다시 확인해주세요.");
    assertCurrent();
  };
  assertActor();
  const uuid = value => typeof value === "string" && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value);
  const manualRegistration = input?.dataOrigin === undefined && input?.selfIntakeSource === undefined;
  const validBirth = input?.birth === '' && (manualRegistration || input?.selfIntakeSource)
    || typeof input?.birth === 'string' && /^(\d{8}|\d{4}-\d{2}-\d{2})$/.test(input.birth) && calculateAge(input.birth, new Date(now)) !== null;
  const validPhone = (manualRegistration || input?.selfIntakeSource) && input?.phone === ''
    || typeof input?.phone === 'string' && /^[\d -]+$/.test(input.phone) && /^\d{10,11}$/.test(normalizePhone(input.phone));
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !["requestId", "storeId", "name", "birth", "phone", "sharedPhoneReviewId", "dataOrigin", "selfIntakeSource"].includes(key))
    || Object.values(input).includes(undefined)
    || (input.dataOrigin !== undefined && input.dataOrigin !== "customer-import")
    || !uuid(input.requestId) || !deviceId
    || typeof input.name !== "string" || !input.name.trim() || input.name.length > 120 || /[\u0000-\u001f\u007f]/.test(input.name)
    || !validBirth || !validPhone
    || (input.sharedPhoneReviewId !== undefined && (!uuid(input.sharedPhoneReviewId) || input.sharedPhoneReviewId === input.requestId))) {
    fail("CUSTOMER_BASIC_INPUT", "이름·생년월일·연락처와 저장 요청을 확인해주세요.");
  }
  if (input.storeId !== identity.storeId) fail("AUTH", "현재 매장의 새 고객만 등록할 수 있습니다.");
  let sourceRecord=null;
  if(input.selfIntakeSource!==undefined){
    const source=input.selfIntakeSource;
    if(!source||!['id,responseHash','id,responseHash,staffConfirmedName'].includes(Object.keys(source).sort().join())
      ||(Object.hasOwn(source,'staffConfirmedName')&&source.staffConfirmedName!==true)||typeof source.id!=='string'||!source.id||source.id.length>512||!/^[a-f0-9]{64}$/.test(source.responseHash??'')
      ||input.dataOrigin!==undefined||getStaffWorkRole(actor)!=='director'||!['desktop_client','windows_tablet'].includes(deviceKind)||typeof context.readSelfIntakeSource!=='function')fail('CUSTOMER_SURVEY_SOURCE','매장 PC에서 접수된 설문을 확인한 뒤 등록해 주세요.');
    sourceRecord=await context.readSelfIntakeSource(source.id);assertActor();
    const assessment=assessSelfIntakeRegistration({...sourceRecord,customerId:null},[],{storeId:identity.storeId,allowNameOnly:true,confirmedName:source.staffConfirmedName?input.name:''});
    if(sourceRecord?.id!==source.id||sourceRecord.receipt?.responseHash!==source.responseHash||assessment.state!=='ready'
      ||assessment.profile.name!==input.name.trim()||assessment.profile.phoneNormalized!==normalizePhone(input.phone)||formatBirth(assessment.profile.birth)!==formatBirth(input.birth))fail('CUSTOMER_SURVEY_SOURCE','설문 원문의 이름·연락처·접수 결과를 다시 확인해 주세요.');
  }
  if (input.dataOrigin === "customer-import" && (getStaffWorkRole(actor) !== "director" || !["desktop_client", "windows_tablet"].includes(deviceKind))) {
    fail("AUTH", "고객 명단 가져오기는 매장 PC의 관리자만 사용할 수 있습니다.");
  }
  input = structuredClone(input);
  const iso = typeof now === "string" ? now : now.toISOString();
  const original = canonicalizeJson(input), details = canonicalizeJson({ name: input.name, birth: input.birth, phone: input.phone,...(input.selfIntakeSource?{selfIntakeSource:input.selfIntakeSource}:{}) });
  const transaction = db.transaction([STORE_NAMES.customers, STORE_NAMES.syncOutbox, STORE_NAMES.syncMeta], "readwrite");
  const done = transactionDone(transaction); done.catch(() => {});
  try {
    const customers = transaction.objectStore(STORE_NAMES.customers), meta = transaction.objectStore(STORE_NAMES.syncMeta);
    const prior = await requestToPromise(meta.get(basicCustomerRequestKey(input.requestId)));
    const surveyRegistration=input.selfIntakeSource?await requestToPromise(meta.get(selfIntakeCustomerKey(identity.storeId,input.selfIntakeSource.id))):null;
    const acknowledged = await readEditReceipt(transaction, storageReceipt);
    if (prior && (prior.actorId !== identity.id || prior.storeId !== identity.storeId)) fail("AUTH", "다른 직원 또는 매장의 저장 요청입니다.");
    if (prior && !matchesCustomerDataRequestReplayFingerprint(prior.originalHash ?? prior.original, original)) fail("CUSTOMER_BASIC_REQUEST_CHANGED", "이미 처리한 저장 요청의 내용이 달라졌습니다. 기존 결과를 확인해주세요.");
    if (acknowledged && (!prior || canonicalizeJson(acknowledged.result) !== canonicalizeJson(prior.result))) fail("STORAGE_EDIT_ACK_MISMATCH", "저장 확인 원문을 다시 확인해주세요.");
    if (prior) {
      if ((input.dataOrigin === "customer-import"||input.selfIntakeSource) && prior.result?.status === "created") {
        const current = await requestToPromise(customers.get(prior.result.customer.id));
        if (!current || current.deletedAt || isCustomerListArchived(current)) fail("CUSTOMER_IMPORT_INACTIVE", input.selfIntakeSource?'이 설문으로 등록한 고객이 삭제 또는 보관되어 있습니다. 고객 목록에서 확인해주세요.':"이전에 가져온 고객이 삭제 또는 보관되어 있습니다. 고객 목록에서 확인해주세요.");
      }
      if(sourceRecord?.customerId&&prior.result?.customer?.id!==sourceRecord.customerId)fail('CUSTOMER_SURVEY_LINKED','이 설문에 이미 연결된 고객을 확인해 주세요.');
      assertActor(); writeEditReceipt(transaction, storageReceipt, prior.result); await done; assertActor(); return prior.result;
    }
    if(surveyRegistration)fail('CUSTOMER_SURVEY_REGISTERED','이 설문으로 이미 등록한 고객을 확인해 주세요.');
    if(sourceRecord?.customerId)fail('CUSTOMER_SURVEY_LINKED','이 설문은 이미 고객과 연결되어 있습니다.');
    const phoneMatches = input.phone ? await requestToPromise(customers.index("phoneNormalized").getAll(normalizePhone(input.phone))) : [];
    const candidates = phoneMatches
      .filter(customer => !customer.deletedAt && customer.storeId === identity.storeId)
      .map(basicCustomerCandidate).sort((a, b) => a.id.localeCompare(b.id));
    let reviewed = false;
    if (input.sharedPhoneReviewId) {
      const review = await requestToPromise(meta.get(basicCustomerRequestKey(input.sharedPhoneReviewId)));
      if (!review || review.actorId !== identity.id || review.storeId !== identity.storeId || review.details !== details || review.result?.status !== "phone_candidates") {
        fail("CUSTOMER_BASIC_REVIEW_INVALID", "같은 번호의 고객을 다시 확인한 뒤 별도 새 고객 등록을 선택해주세요.");
      }
      reviewed = canonicalizeJson(review.result.candidates) === canonicalizeJson(candidates);
    }
    assertActor();
    let result;
    if (candidates.length && !reviewed) {
      result = { status: "phone_candidates", requestId: input.requestId, candidates };
    } else {
      assertBusinessWorkEntitlement(context, "customer-basic-create", actor);
      const customer = customerFromBasic(input, { actor, deviceId, now: iso });
      customers.add(customer);
      if(input.selfIntakeSource)meta.add({id:selfIntakeCustomerKey(identity.storeId,input.selfIntakeSource.id),kind:'customer-self-intake-registration',storeId:identity.storeId,
        sourceId:input.selfIntakeSource.id,responseHash:input.selfIntakeSource.responseHash,customerId:customer.id,requestId:input.requestId});
      await enqueue(transaction, { storeName: STORE_NAMES.customers, record: customer, operation: "create", now: iso, deviceId, actor });
      result = { status: "created", requestId: input.requestId, customer };
    }
    meta.add({ id: basicCustomerRequestKey(input.requestId), kind: "customer-basic-request", actorId: identity.id, storeId: identity.storeId,
      original, details, result: structuredClone(result) });
    writeEditReceipt(transaction, storageReceipt, result);
    assertActor(); await done; assertActor(); return result;
  } catch (error) {
    try { transaction.abort(); } catch { /* settled */ }
    await done.catch(() => {}); throw error;
  }
}

async function saveReceivedIntakeVisit(db,{actor,deviceId,deviceKind,now,customerId,receivedIntake,assertCurrent,storageReceipt,...context}) {
  assertAppointmentActor(actor,{deviceKind}); assertCurrent();
  const fail=message=>{throw Object.assign(new Error(message),{code:'CUSTOMER_SURVEY_VISIT'});};
  if(!['desktop_client','windows_tablet'].includes(deviceKind)||typeof context.readSelfIntakeSource!=='function'
    ||typeof receivedIntake.id!=='string'||receivedIntake.id.length>512||Object.keys(receivedIntake).sort().join()!=='id,responseHash')fail('매장 PC에서 고객에 연결된 설문을 확인해 주세요.');
  const record=await context.readSelfIntakeSource(receivedIntake.id); assertCurrent();
  const source=receivedSelfIntakeReference(record,{id:receivedIntake.id,customerId,storeId:actor.storeId});
  if(source.responseHash!==receivedIntake.responseHash)fail('설문 원문이 달라졌습니다. 접수 내역을 다시 확인해 주세요.');

  const iso=typeof now==='string'?now:now.toISOString();
  const transaction=db.transaction([STORE_NAMES.customers,STORE_NAMES.visits,STORE_NAMES.syncOutbox,STORE_NAMES.syncMeta],'readwrite');
  const done=transactionDone(transaction); done.catch(()=>{});
  try {
    const customer=await requestToPromise(transaction.objectStore(STORE_NAMES.customers).get(customerId));
    if(!customer||customer.storeId!==actor.storeId||customer.deletedAt||isCustomerListArchived(customer))fail('현재 매장의 연결 고객을 다시 확인해 주세요.');
    const visits=transaction.objectStore(STORE_NAMES.visits);
    const history=(await requestToPromise(visits.index('customerId').getAll(customerId))).filter(visit=>visit.storeId===actor.storeId);
    let visit=history.find(item=>item.selfIntakeSource?.id===source.id);
    if(visit&&(visit.deletedAt||visit.selfIntakeSource.responseHash!==source.responseHash))fail('이 설문의 기존 상담 방문을 확인해 주세요.');
    const acknowledged=await readEditReceipt(transaction,storageReceipt);
    if(acknowledged&&(!visit||acknowledged.result?.visit?.id!==visit.id))fail('이 설문의 저장 확인 결과를 다시 확인해 주세요.');
    if(!visit){
      assertBusinessWorkEntitlement({...context,deviceKind},'intake-create',actor);
      visit={...makeVisitFromIntake({...customer,visit:history.some(item=>!item.deletedAt)?'재방문':'첫 방문'},{},{actor,deviceId,now:iso}),visitedAt:iso,selfIntakeSource:source};
      visits.add(visit);
      await enqueue(transaction,{storeName:STORE_NAMES.visits,record:visit,operation:'create',now:iso,deviceId,actor});
    }
    const result={customer,visit};
    assertCurrent();
    if(!acknowledged)writeEditReceipt(transaction,storageReceipt,result);
    await done; assertCurrent(); return result;
  } catch(error){
    try{transaction.abort();}catch { /* settled */ }
    await done.catch(()=>{});throw error;
  }
}

export async function saveIntake(db, form, context = {}) {
  const {
    actor = null,
    deviceId = createDeviceId(),
    now = new Date(),
    voiceIntakeDraftId = null,
    storageReceipt = null,
    storageBasis = undefined,
    customerId = null,
    appointmentSelection = null,
    intakeRequestId = null,
    receivedIntake = null,
    deviceKind = "desktop_client",
    assertCurrent = () => {},
  } = context;
  if(receivedIntake!==null){
    if(form!==null||!customerId||voiceIntakeDraftId||appointmentSelection||intakeRequestId||typeof receivedIntake!=='object')throw new AppointmentError('INTAKE_REQUEST_INVALID','접수된 설문의 방문 저장 요청을 확인해 주세요.');
    return saveReceivedIntakeVisit(db,{...context,actor,deviceId,deviceKind,now,customerId,receivedIntake,assertCurrent,storageReceipt});
  }
  const iso = typeof now === "string" ? now : now.toISOString();
  if (intakeRequestId || customerId || appointmentSelection) {
    assertAppointmentActor(actor, { deviceKind }); assertCurrent();
    if (typeof intakeRequestId !== "string" || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(intakeRequestId)) throw new AppointmentError("INTAKE_REQUEST_INVALID", "방문 저장 요청을 확인해주세요.");
    if (appointmentSelection && !customerId) throw new AppointmentError("APPOINTMENT_LINK_SCOPE", "예약할 고객을 직접 선택해주세요.");
  }
  const voiceIdentity = voiceIntakeDraftId == null ? null : voiceBindActor(actor);
  const phoneNormalized = normalizePhone(form.phone);
  const phoneMetaId = makeCustomerPhoneMetaId(phoneNormalized);
  const transaction = db.transaction([
    STORE_NAMES.customers,
    STORE_NAMES.visits,
    STORE_NAMES.intakes,
    STORE_NAMES.syncOutbox,
    STORE_NAMES.syncMeta,
    ...(appointmentSelection ? [STORE_NAMES.localAppointments] : []),
  ], "readwrite");
  const done = transactionDone(transaction); done.catch(() => {});
  try {
  const customerStore = transaction.objectStore(STORE_NAMES.customers);
  const acknowledged = await readEditReceipt(transaction, storageReceipt);
  if (acknowledged) { assertCurrent(); await done; return acknowledged.result; }
  const syncMetaStore = transaction.objectStore(STORE_NAMES.syncMeta);
  const requestKey = intakeRequestId ? `intake-request:${JSON.stringify([actor.storeId, actor.id, intakeRequestId])}` : null;
  const requestOriginal = requestKey ? canonicalizeJson({ form, customerId, appointmentSelection, voiceIntakeDraftId }) : null;
  const previousRequest = requestKey ? await requestToPromise(syncMetaStore.get(requestKey)) : null;
  if (previousRequest) {
    const savedOriginal = previousRequest.originalHash ?? previousRequest.original;
    if (!matchesCustomerDataRequestReplayFingerprint(savedOriginal, requestOriginal)) throw new AppointmentError("INTAKE_REQUEST_CHANGED", "이미 저장한 요청의 내용이 달라졌습니다. 작성 내용은 유지됩니다. 기존 방문 기록을 확인해주세요.");
    assertCurrent(); writeEditReceipt(transaction, storageReceipt, previousRequest.result); await done; return previousRequest.result;
  }
  let existingCustomer = null;
  if (customerId) {
    const selected = await requestToPromise(customerStore.get(customerId));
    if (!selected || selected.deletedAt || selected.storeId !== actor.storeId
      || normalizePhone(selected.phoneNormalized || selected.phone) !== phoneNormalized) throw new AppointmentError("APPOINTMENT_LINK_CUSTOMER", "선택 고객의 현재 정보를 다시 확인해주세요. 작성 내용은 유지됩니다.");
    existingCustomer = selected;
  } else {
    const candidates = (await requestToPromise(customerStore.index("phoneNormalized").getAll(phoneNormalized)))
      .filter(customer => !customer.deletedAt && customer.storeId === (actor?.storeId ?? DEFAULT_STORE_ID));
    if (candidates.length) throw new AppointmentError("CUSTOMER_SELECTION_REQUIRED", "같은 연락처의 고객이 있습니다. 이름과 생년월일을 확인해 고객을 직접 선택해주세요. 작성 내용은 유지됩니다.", candidates.map(basicCustomerCandidate));
  }
  if (intakeRequestId && existingCustomer && existingCustomer.storeId !== actor.storeId) throw new AppointmentError("APPOINTMENT_LINK_SCOPE", "현재 매장의 고객을 선택해주세요.");
  if (storageReceipt && (storageBasis === undefined || (existingCustomer?.id ?? null) !== (storageBasis?.id ?? null)
    || Number(existingCustomer?.revision ?? 0) !== Number(storageBasis?.revision ?? 0))) {
    throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, '기존 고객정보가 변경되어 문진 원본을 임시 보관했습니다. 내용을 확인한 뒤 반영해주세요.');
  }
  if (isCustomerListArchived(existingCustomer)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "보관된 테스트 고객입니다. 고객 목록의 ‘테스트 고객 정리·복구’에서 복구한 뒤 문진을 저장해주세요.");
  }
  const storeId = actor?.storeId ?? existingCustomer?.storeId ?? DEFAULT_STORE_ID;
  let appointmentLink = null;
  if (appointmentSelection) {
    const current = await requestToPromise(transaction.objectStore(STORE_NAMES.localAppointments).get(appointmentSelection.snapshot?.id));
    const selected = matchCurrentAppointment(appointmentSelection, current, customerId, storeId);
    const linked = (await requestToPromise(transaction.objectStore(STORE_NAMES.visits).index("customerId").getAll(customerId)))
      .find(visit => visit.storeId === storeId && visit.appointmentLink?.snapshot?.id === selected.snapshot.id);
    if (linked) throw Object.assign(new AppointmentError("APPOINTMENT_ALREADY_LINKED", "이 예약에 연결된 방문이 있습니다. 작성 내용은 유지됩니다. 예약을 다시 선택해 기존 기록을 열어주세요."), { visitId: linked.id, customerId });
    appointmentLink = makeAppointmentVisitLink(selected, { customerId, storeId, requestId: intakeRequestId, linkedAt: iso });
  }
  assertCurrent();
  assertBusinessWorkEntitlement(context, "intake-create", actor);
  const bundle = createIntakeBundle(existingCustomer ? [existingCustomer] : [], form, { deviceId, now, actor, storeId, customerId, appointmentLink });
  for (const field of ["concern", "name", "birth", "phone", "job", "referral"]) if (existingCustomer && bundle.customer?.[field] !== existingCustomer[field]) {
    await assertCustomerDataRequestWriteAllowed(transaction, {
      storeName: STORE_NAMES.customers,
      recordId: bundle.customer.id,
      customerId: bundle.customer.id,
      storeId,
      field,
      baseRevision: storageBasis?.id === bundle.customer.id ? storageBasis.revision : null,
    });
  }

  const voiceTarget = voiceIntakeDraftId == null ? null : validateVoiceBindIntentTarget({
    draftId: voiceIntakeDraftId,
    customerId: bundle.customer.id,
    visitId: bundle.visit.id,
  });
  const voiceBindIntentId = voiceTarget ? makeVoiceBindIntentMetaId(voiceTarget.draftId) : null;
  const existingVoiceBindIntent = voiceBindIntentId
    ? await requestToPromise(syncMetaStore.get(voiceBindIntentId))
    : null;
  if (existingVoiceBindIntent) {
    const sameTarget = existingVoiceBindIntent.kind === "voice-bind-intent"
      && existingVoiceBindIntent.version === 1
      && existingVoiceBindIntent.draftId === voiceTarget.draftId
      && existingVoiceBindIntent.customerId === voiceTarget.customerId
      && existingVoiceBindIntent.visitId === voiceTarget.visitId
      && existingVoiceBindIntent.actorId === voiceIdentity.actorId
      && existingVoiceBindIntent.storeId === voiceIdentity.storeId;
    if (!sameTarget) {
      throw new VoiceRecordingError(
        VOICE_RECORDING_ERROR_CODES.BIND_TARGET_CONFLICT,
        "이미 저장된 상담 녹음 연결 대상을 다른 고객·방문으로 바꿀 수 없습니다.",
        { draftId: voiceTarget.draftId },
      );
    }
  }

  transaction.objectStore(STORE_NAMES.customers).put(bundle.customer);
  transaction.objectStore(STORE_NAMES.visits).put(bundle.visit);
  transaction.objectStore(STORE_NAMES.intakes).put(bundle.intake);
  syncMetaStore.put({
    id: phoneMetaId,
    customerId: bundle.customer.id,
    phoneNormalized,
    updatedAt: iso,
    deviceId,
  });
  if (voiceBindIntentId && !existingVoiceBindIntent) {
    syncMetaStore.put({
      id: voiceBindIntentId,
      kind: "voice-bind-intent",
      version: 1,
      draftId: voiceTarget.draftId,
      customerId: voiceTarget.customerId,
      visitId: voiceTarget.visitId,
      actorId: voiceIdentity.actorId,
      storeId: voiceIdentity.storeId,
      status: "pending",
      createdAt: iso,
      updatedAt: iso,
      completedAt: null,
      deviceId,
    });
  }
  await enqueue(transaction, { storeName: STORE_NAMES.customers, record: bundle.customer, operation: bundle.merged ? "update" : "create", now: iso, deviceId, actor });
  await enqueue(transaction, { storeName: STORE_NAMES.visits, record: bundle.visit, operation: "create", now: iso, deviceId, actor });
  await enqueue(transaction, { storeName: STORE_NAMES.intakes, record: bundle.intake, operation: "create", now: iso, deviceId, actor });
  writeEditReceipt(transaction, storageReceipt, bundle);
  if (requestKey) syncMetaStore.put({ id: requestKey, kind: "intake-request", storeId, actorId: actor.id, requestId: intakeRequestId, original: requestOriginal, originalHash: customerDataRequestReplayFingerprint(requestOriginal), result: bundle, createdAt: iso });
  assertCurrent(); await done;
  return bundle;
  } catch (error) { try { transaction.abort(); } catch { /* Already settled. */ } await done.catch(() => {}); throw error; }
}

export async function getVoiceBindIntent(db, draftId, { actorId, storeId } = {}) {
  const identity = voiceBindActor({ id: actorId, storeId, authenticated: true });
  const normalizedDraftId = String(draftId ?? "").trim();
  if (!normalizedDraftId || normalizedDraftId !== draftId || normalizedDraftId.length > 128
    || /[\\/\u0000-\u001f\u007f]/.test(normalizedDraftId)) {
    throw new VoiceRecordingError(VOICE_RECORDING_ERROR_CODES.INVALID_INPUT, "draftId 식별자가 올바르지 않습니다.");
  }
  const record = await getOne(db, STORE_NAMES.syncMeta, makeVoiceBindIntentMetaId(normalizedDraftId));
  if (!record || record.actorId !== identity.actorId || record.storeId !== identity.storeId) return null;
  return projectVoiceBindIntent(record);
}

export async function listPendingVoiceBindIntents(db, { actorId, storeId } = {}) {
  const identity = voiceBindActor({ id: actorId, storeId, authenticated: true });
  return (await getAll(db, STORE_NAMES.syncMeta))
    .filter((record) => record.kind === "voice-bind-intent"
      && record.version === 1
      && record.status === "pending"
      && record.actorId === identity.actorId
      && record.storeId === identity.storeId)
    .map(projectVoiceBindIntent)
    .filter(Boolean)
    .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)) || left.draftId.localeCompare(right.draftId));
}

export async function markVoiceBindIntentCompleted(db, input, { actor, now = new Date() } = {}) {
  const identity = voiceBindActor(actor);
  const target = validateVoiceBindIntentTarget(input);
  const timestamp = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction(STORE_NAMES.syncMeta, "readwrite");
  try {
    const store = transaction.objectStore(STORE_NAMES.syncMeta);
    const id = makeVoiceBindIntentMetaId(target.draftId);
    const current = await requestToPromise(store.get(id));
    if (!current || current.kind !== "voice-bind-intent" || current.version !== 1) {
      throw new VoiceRecordingError(
        VOICE_RECORDING_ERROR_CODES.BIND_INTENT_NOT_FOUND,
        "저장된 상담 녹음 연결 대상을 찾을 수 없습니다.",
        { draftId: target.draftId },
      );
    }
    const exact = current.draftId === target.draftId
      && current.customerId === target.customerId
      && current.visitId === target.visitId
      && current.actorId === identity.actorId
      && current.storeId === identity.storeId;
    if (!exact) {
      throw new VoiceRecordingError(
        VOICE_RECORDING_ERROR_CODES.BIND_TARGET_CONFLICT,
        "상담 녹음은 저장 당시의 직원·고객·방문에만 연결할 수 있습니다.",
        { draftId: target.draftId },
      );
    }
    if (current.status === "completed") {
      await transactionDone(transaction);
      return projectVoiceBindIntent(current);
    }
    if (current.status !== "pending") {
      throw new VoiceRecordingError(
        VOICE_RECORDING_ERROR_CODES.BIND_TARGET_CONFLICT,
        "상담 녹음 연결 상태를 확인할 수 없습니다.",
        { draftId: target.draftId, status: current.status ?? null },
      );
    }
    const completed = { ...current, status: "completed", completedAt: timestamp, updatedAt: timestamp };
    store.put(completed);
    await transactionDone(transaction);
    return projectVoiceBindIntent(completed);
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
}

export async function createSyntheticSyncCustomer(db, {
  name = "합성 고객",
  phone = null,
  birth = "19900101",
  gender = "female",
  job = "기타",
  referral = "합성 데이터",
  goals = ["상담 흐름 검증"],
  concerns = ["other"],
  specialNote = "합성 고객 작업공간 동기화 검증용",
} = {}, { actor = null, deviceId = createDeviceId(), now = new Date(), cryptoImpl = globalThis.crypto } = {}) {
  const iso = typeof now === "string" ? now : now.toISOString();
  const storeDate = shopDateKey(now);
  const customerId = makeSyntheticCustomerId(cryptoImpl);
  const generatedDigits = customerId.replace(/\D/g, "").slice(0, 8).padEnd(8, "0");
  const phoneDigits = normalizePhone(phone ?? `000${generatedDigits}`);
  if (!phoneDigits.startsWith("000")) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "합성 고객 전화번호는 000으로 시작해야 합니다.", {
      field: "phone",
    });
  }
  const form = {
    name,
    phone: phoneDigits,
    birth,
    gender,
    job,
    referral,
    language: "ko",
    goals,
    concerns,
    preferences: [],
    dislikes: [],
    allergies: [],
    sectionNotes: {},
    specialNote,
  };
  const customer = {
    ...customerFromIntake(form, {
      now: iso,
      deviceId,
      storeId: actor?.storeId ?? DEFAULT_STORE_ID,
    }),
    id: customerId,
    synthetic: true,
    source: "synthetic-sync-customer",
    syncScope: STORE_NAMES.customerWorkspaces,
  };
  const visit = {
    ...makeVisitFromIntake(customer, form, {
      now: iso,
      deviceId,
      actor,
      storeId: customer.storeId,
    }),
    id: `VISIT-SYNTH-${createUuidV4(cryptoImpl)}`,
    customerId,
    date: storeDate,
    synthetic: true,
    source: "synthetic-sync-customer",
  };
  const intake = {
    ...makeIntakeRecord(customer, visit, form, {
      now: iso,
      deviceId,
      actor,
      storeId: customer.storeId,
    }),
    id: `INTAKE-SYNTH-${createUuidV4(cryptoImpl)}`,
    customerId,
    visitId: visit.id,
    synthetic: true,
    source: "synthetic-sync-customer",
  };
  const phoneMetaId = makeCustomerPhoneMetaId(phoneDigits);
  const transaction = db.transaction([
    STORE_NAMES.customers,
    STORE_NAMES.visits,
    STORE_NAMES.intakes,
    STORE_NAMES.syncOutbox,
    STORE_NAMES.syncMeta,
  ], "readwrite");
  try {
    transaction.objectStore(STORE_NAMES.customers).put(customer);
    transaction.objectStore(STORE_NAMES.visits).put(visit);
    transaction.objectStore(STORE_NAMES.intakes).put(intake);
    transaction.objectStore(STORE_NAMES.syncMeta).put({
      id: phoneMetaId,
      customerId,
      phoneNormalized: phoneDigits,
      updatedAt: iso,
      deviceId,
    });
    await enqueue(transaction, { storeName: STORE_NAMES.customers, record: customer, operation: "create", now: iso, deviceId, actor });
    await enqueue(transaction, { storeName: STORE_NAMES.visits, record: visit, operation: "create", now: iso, deviceId, actor });
    await enqueue(transaction, { storeName: STORE_NAMES.intakes, record: intake, operation: "create", now: iso, deviceId, actor });
    await transactionDone(transaction);
    return { customer, visit, intake };
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
}

export async function saveProgram(db, draft, context = {}) {
  const { actor = null, deviceId = createDeviceId(), now = new Date(), storageReceipt = null, storageBasis = undefined } = context;
  assertProgramMutationActor(actor);
  assertBusinessVerificationWriteAllowed(context, "program", actor);
  const iso = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([STORE_NAMES.programs, STORE_NAMES.syncOutbox, STORE_NAMES.syncMeta], "readwrite");
  try {
  const acknowledged = await readEditReceipt(transaction, storageReceipt);
  if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
  const programs = await requestToPromise(transaction.objectStore(STORE_NAMES.programs).getAll());
  const existing = programs.find(program => program.id === draft.id);
  if (storageReceipt && Number(storageBasis ?? 0) !== Number(existing?.revision ?? 0)) {
    throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, '프로그램 구성이 바뀌었습니다. 임시 원문을 확인해주세요.');
  }
  const { program } = saveProgramDraft(programs, draft, { deviceId, now });
  context.assertCurrent?.();
  transaction.objectStore(STORE_NAMES.programs).put(program);
  await enqueue(transaction, { storeName: STORE_NAMES.programs, record: program, operation: draft.id ? "update" : "create", now: iso, deviceId, actor });
  context.assertCurrent?.();
  writeEditReceipt(transaction, storageReceipt, program);
  await transactionDone(transaction);
  return program;
  } catch (error) { await abortTransaction(transaction); throw error; }
}

export async function decideProgramPolicy(db, input, context) {
  const { actor, deviceId, assertCurrent = () => {} } = context;
  assertProgramMutationActor(actor); assertCurrent();
  assertBusinessVerificationWriteAllowed(context, "program-policy", actor);
  if (!actor?.authenticated || !["director", "hq"].includes(actor.role)) throw new Error("매장 관리 권한으로 확인해주세요.");
  if (context.centralBusiness) {
    requireBusinessBinding(input.businessBinding, context);
    if (!isStoreManagerActor(actor) || context.centralBusiness.role !== "director") throw new Error("해당 매장관리자가 제안을 확인해주세요.");
  }
  if (input.confirmed !== true || !["apply", "decline"].includes(input.decision) || !String(input.reason ?? "").trim()) throw new Error("적용 여부와 확인 사유를 남겨주세요.");
  const tx = db.transaction([STORE_NAMES.programs, STORE_NAMES.syncOutbox, STORE_NAMES.businessOperations], "readwrite"), done = transactionDone(tx);
  done.catch(() => {});
  try {
    const [policy, programs] = await Promise.all([requestToPromise(tx.objectStore(STORE_NAMES.businessOperations).get(input.id)), requestToPromise(tx.objectStore(STORE_NAMES.programs).getAll())]);
    if (!policy || policy.kind !== "policy" || policy.storeId !== actor.storeId || (policy.targetStoreId && policy.targetStoreId !== businessOwnStore(context)) || policy.status !== "offered" || policy.revision !== input.revision) throw new Error("제안 상태가 바뀌었거나 다른 매장의 제안입니다. 해당 매장에서 확인해주세요.");
    requireBusinessRow(policy, context);
    const current = programs.find(p => p.id === policy.programId && p.storeId === actor.storeId && !p.deletedAt);
    const now = new Date().toISOString(); assertCurrent();
    if (input.decision === "apply") {
      if (!current || current.revision !== policy.programRevision) throw new Error("매장 프로그램이 제안 이후 바뀌었습니다. 새 기준으로 제안을 확인해주세요.");
      const { program } = saveProgramDraft(programs, { ...current, price: policy.price, duration: policy.duration }, { now, deviceId });
      tx.objectStore(STORE_NAMES.programs).put(program);
      await enqueue(tx, { storeName: STORE_NAMES.programs, record: program, operation: "update", now, deviceId, actor });
    }
    assertCurrent();
    const decided = { ...policy, status: input.decision === "apply" ? "applied" : "declined", revision: policy.revision + 1, decidedBy: actor.id, decidedAt: now, decisionReason: String(input.reason).trim().slice(0, 1000), decisionSyncState: "pending" };
    tx.objectStore(STORE_NAMES.businessOperations).put(decided);
    tx.objectStore(STORE_NAMES.businessOperations).add({ id: `POLICY-DECISION-${policy.id}`, kind: "audit", storeId: actor.storeId, occurredAt: now, actorId: actor.id, before: policy, after: decided });
    await done; return decided;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

export async function queueUnpublishedSeedPrograms(db, {
  actor = null,
  deviceId = createDeviceId(),
  now = new Date(),
  assertCurrentSession = () => {},
} = {}) {
  assertProgramMutationActor(actor);
  if (typeof assertCurrentSession !== "function") {
    throw new TypeError("assertCurrentSession must be a function");
  }
  const storeId = String(actor?.storeId ?? "").trim();
  if (!storeId) return { queuedPrograms: [], skippedProgramIds: [] };
  const iso = isoNow(now);
  const transaction = db.transaction([
    STORE_NAMES.programs,
    STORE_NAMES.syncOutbox,
    STORE_NAMES.syncOperations,
    STORE_NAMES.syncConflicts,
  ], "readwrite");
  try {
    const [programs, outbox, operations, conflicts] = await Promise.all([
      requestToPromise(transaction.objectStore(STORE_NAMES.programs).getAll()),
      requestToPromise(transaction.objectStore(STORE_NAMES.syncOutbox).getAll()),
      requestToPromise(transaction.objectStore(STORE_NAMES.syncOperations).getAll()),
      requestToPromise(transaction.objectStore(STORE_NAMES.syncConflicts).getAll()),
    ]);
    assertCurrentSession();
    const hasPreservedWork = (programId) => {
      const sameProgram = (row) => row?.storeName === STORE_NAMES.programs
        && String(row?.recordId ?? "") === String(programId);
      return outbox.some(sameProgram)
        || operations.some(sameProgram)
        || conflicts.some((row) => sameProgram(row) && row.status === "open");
    };
    const candidates = programs.filter((program) => (
      program?.source === "seed"
      && program.synthetic !== true
      && !program.deletedAt
      && !program.hubRecordRevision
      && !program.syncedRecordRevision
      && String(program.storeId ?? "") === storeId
      && !hasPreservedWork(program.id)
    ));
    const queuedPrograms = [];
    for (const current of candidates) {
      assertCurrentSession();
      const { program } = saveProgramDraft(programs, {
        ...current,
        synthetic: true,
      }, { deviceId, now });
      transaction.objectStore(STORE_NAMES.programs).put(program);
      await enqueue(transaction, {
        storeName: STORE_NAMES.programs,
        record: program,
        operation: "update",
        now: iso,
        deviceId,
        actor,
      });
      queuedPrograms.push(program);
    }
    assertCurrentSession();
    await transactionDone(transaction);
    return {
      queuedPrograms,
      skippedProgramIds: programs
        .filter((program) => program?.source === "seed" && !program.deletedAt && program.synthetic !== true)
        .filter((program) => !queuedPrograms.some((queued) => String(queued.id) === String(program.id)))
        .map((program) => String(program.id)),
    };
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
}

export async function deleteProgram(db, id, context = {}) {
  const { actor = null, deviceId = createDeviceId(), now = new Date(), storageReceipt = null, storageBasis = undefined } = context;
  assertBusinessVerificationWriteAllowed(context, "program-delete", actor);
  assertProgramMutationActor(actor);
  const iso = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([
    STORE_NAMES.programBundles,
    STORE_NAMES.programs,
    STORE_NAMES.benefitAccounts,
    STORE_NAMES.benefitLedgerEntries,
    STORE_NAMES.syncOutbox,
    STORE_NAMES.syncMeta,
  ], "readwrite");
  try {
    const acknowledged = await readEditReceipt(transaction, storageReceipt);
    if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
    const programId = String(id);
    const [existing, benefitAccounts, benefitLedgerEntries, bundles] = await Promise.all([
      requestToPromise(transaction.objectStore(STORE_NAMES.programs).get(programId)),
      requestToPromise(transaction.objectStore(STORE_NAMES.benefitAccounts).getAll()),
      requestToPromise(transaction.objectStore(STORE_NAMES.benefitLedgerEntries).getAll()),
      requestToPromise(transaction.objectStore(STORE_NAMES.programBundles).getAll()),
    ]);
    if (storageReceipt && Number(storageBasis ?? 0) !== Number(existing?.revision ?? 0)) {
      throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, '프로그램 구성이 바뀌었습니다. 임시 원문을 확인해주세요.');
    }
    if (!existing || existing.deletedAt) {
      writeEditReceipt(transaction, storageReceipt, null);
      await transactionDone(transaction);
      return null;
    }
    const benefitReferenced = benefitAccounts.some((account) => (
      !account?.deletedAt && (account.programIds ?? []).some((programRef) => String(programRef) === programId)
    )) || benefitLedgerEntries.some((entry) => !entry?.deletedAt && String(entry.programId ?? "") === programId)
      || bundles.some((bundle) => bundle.slots.some((slot) => slot.programIds.includes(programId)));
    const record = benefitReferenced
      ? withMeta({ ...existing, active: false, deletionDisposition: "hidden_benefit_reference" }, {
        deviceId,
        now,
        revision: (Number(existing.revision) || 0) + 1,
      })
      : markDeleted(existing, { deviceId, now });
    const operation = benefitReferenced ? "update" : "delete";
    context.assertCurrent?.();
    transaction.objectStore(STORE_NAMES.programs).put(record);
    await enqueue(transaction, { storeName: STORE_NAMES.programs, record, operation, now: iso, deviceId, actor });
    context.assertCurrent?.();
    writeEditReceipt(transaction, storageReceipt, record);
    await transactionDone(transaction);
    return record;
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
}

export async function saveSettings(db, settingsPatch, { actor = null, deviceId = createDeviceId(), now = new Date() } = {}) {
  const current = await getOne(db, STORE_NAMES.settings, defaultSettings.id);
  const centralSettingKeys = ["voiceCapture", "returnCycles", "benefits", "salesAnalytics", "security", "care", "consultationQuestions"];
  const changesCentralSetting = centralSettingKeys.some((key) => (
    Object.prototype.hasOwnProperty.call(settingsPatch ?? {}, key)
    && JSON.stringify(settingsPatch[key] ?? null) !== JSON.stringify(current?.[key] ?? defaultSettings[key] ?? null)
  ));
  if (changesCentralSetting) {
    assertNotPairedLocalCentralActor(actor, "운영·권한·통계 설정은 PC 중앙 로그인에서만 변경할 수 있습니다.");
  }
  const settings = withMeta(mergeSettingsDefaults({
    ...(current ?? defaultSettings),
    ...settingsPatch,
    id: defaultSettings.id,
    storeId: current?.storeId ?? settingsPatch?.storeId ?? DEFAULT_STORE_ID,
  }), { deviceId, now, revision: (Number(current?.revision) || 0) + 1 });
  const iso = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([STORE_NAMES.settings, STORE_NAMES.syncOutbox], "readwrite");
  transaction.objectStore(STORE_NAMES.settings).put(settings);
  await enqueue(transaction, { storeName: STORE_NAMES.settings, record: settings, operation: "update", now: iso, deviceId, actor });
  await transactionDone(transaction);
  return settings;
}

export async function upsertLatestChartSession(db, customerId, draft, context = {}) {
  const { actor = null, deviceId = createDeviceId(), origin = 'pc', now = new Date(), storageReceipt = null, storageBasis } = context;
  const iso = typeof now === "string" ? now : now.toISOString();
  const lifecycle = Object.hasOwn(draft ?? {}, 'lifecycleAction');
  const transaction = db.transaction([STORE_NAMES.chartSessions, STORE_NAMES.syncOutbox, STORE_NAMES.syncMeta,
    ...(lifecycle ? [STORE_NAMES.customers] : [])], "readwrite");
  try {
    const acknowledged = await readEditReceipt(transaction, storageReceipt);
    if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
    const chartStore = transaction.objectStore(STORE_NAMES.chartSessions);
    const sessions = (await requestToPromise(chartStore.getAll()))
      .filter((session) => !session.deletedAt && session.customerId === customerId)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const existingSession = draft.document || lifecycle
      ? await requestToPromise(chartStore.get(draft.recordId))
      : findChartSessionForDraft(sessions, customerId, draft);
    if (storageReceipt && (storageBasis ? (storageBasis.id !== (existingSession?.id ?? null) || storageBasis.revision !== Number(existingSession?.revision ?? 0))
      : !Object.hasOwn(draft ?? {}, 'expectedRevision'))) {
      throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "보관한 차트의 기준 기록이 다릅니다. 원문을 확인해주세요.");
    }
    if (
      Object.prototype.hasOwnProperty.call(draft ?? {}, "expectedRevision")
      && Number(draft.expectedRevision) !== Number(existingSession?.revision ?? 0)
    ) {
      throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "차팅 기록이 다른 기기에서 변경되었습니다.", {
        customerId,
        chartSessionId: existingSession?.id ?? null,
        expectedRevision: Number(draft.expectedRevision),
        currentRevision: Number(existingSession?.revision ?? 0),
      });
    }
    await assertCustomerDataRequestWriteAllowed(transaction, {
      storeName: STORE_NAMES.chartSessions,
      recordId: draft.document ? draft.recordId : (existingSession?.id ?? draft.recordId),
      customerId,
      storeId: existingSession?.storeId ?? draft.storeId ?? actor?.storeId ?? DEFAULT_STORE_ID,
      baseRevision: storageBasis?.revision ?? draft?.expectedRevision ?? null,
    });
    const { expectedRevision, ...persistedDraft } = draft ?? {};
    assertBusinessWorkEntitlement(context, "chart-create", actor);
    if (lifecycle) {
      const customer = await requestToPromise(transaction.objectStore(STORE_NAMES.customers).get(customerId));
      if (!customer || customer.deletedAt || (customer.storeId ?? DEFAULT_STORE_ID) !== actor?.storeId) {
        throw Object.assign(new Error('현재 매장의 고객을 확인한 뒤 차트 삭제·복구를 진행해 주세요.'), { code: 'CHART_CUSTOMER_UNAVAILABLE' });
      }
    }
    const session = lifecycle ? changeChartRecordLifecycle(existingSession, customerId, draft, { actor, deviceId, now })
      : draft.document ? makeDatedChartRecord(customerId, draft, {
      existingSession, actor, deviceId, origin, now, storeId: actor?.storeId ?? DEFAULT_STORE_ID,
    }) : makeChartSession(customerId, {
      ...persistedDraft,
      storeId: persistedDraft?.storeId ?? existingSession?.storeId ?? actor?.storeId ?? DEFAULT_STORE_ID,
    }, { existingSession, deviceId, now });
    // Legacy visit charts use a deterministic ID. Starting another detailed
    // chart must not overwrite its retained trash entry with revision 1.
    if (!existingSession && await requestToPromise(chartStore.get(session.id))) {
      throw Object.assign(new Error('이 방문의 차트가 휴지통에 있습니다. 복구하거나 오늘 날짜의 새 기록을 작성해 주세요.'), { code: 'CHART_IN_TRASH' });
    }
    chartStore.put(session);
    await enqueue(transaction, { storeName: STORE_NAMES.chartSessions, record: session, operation: existingSession ? "update" : "create", now: iso, deviceId, actor });
    writeEditReceipt(transaction, storageReceipt, session);
    await transactionDone(transaction);
    return session;
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
}

async function mutateCareRecord(db, customerId, visitId, draft, context) {
  const { actor = null, deviceId, now, storageReceipt = null, storageBasis } = context;
  const normalizedCustomerId = String(customerId ?? "").trim();
  const normalizedVisitId = String(visitId ?? "").trim();
  const id = makeCareRecordId(normalizedVisitId);
  const iso = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([
    STORE_NAMES.visits,
    STORE_NAMES.careRecords,
    STORE_NAMES.syncOutbox,
    STORE_NAMES.syncMeta,
  ], "readwrite");
  const acknowledged = await readEditReceipt(transaction, storageReceipt);
  if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
  const visit = await requestToPromise(transaction.objectStore(STORE_NAMES.visits).get(normalizedVisitId));

  if (!visit || visit.deletedAt) {
    await abortTransaction(transaction);
    throw new Error(`관리 기록을 연결할 방문을 찾을 수 없습니다: ${normalizedVisitId}`);
  }
  if (String(visit.customerId) !== normalizedCustomerId) {
    await abortTransaction(transaction);
    throw new Error("방문과 관리 기록의 고객이 일치하지 않습니다.");
  }

  const careStore = transaction.objectStore(STORE_NAMES.careRecords);
  const storedRecord = await requestToPromise(careStore.get(id));
  const existingRecord = storedRecord?.deletedAt ? null : storedRecord;
  if (storageReceipt && (storageBasis ? (storageBasis.id !== (existingRecord?.id ?? null) || storageBasis.revision !== Number(existingRecord?.revision ?? 0))
    : !Object.hasOwn(draft ?? {}, 'expectedRevision'))) {
    await abortTransaction(transaction);
    throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "보관한 관리 기록의 기준이 다릅니다. 원문을 확인해주세요.");
  }
  if (
    Object.prototype.hasOwnProperty.call(draft ?? {}, "expectedRevision")
    && Number(draft.expectedRevision) !== Number(existingRecord?.revision ?? 0)
  ) {
    await abortTransaction(transaction);
    throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "관리 기록이 다른 기기에서 변경되었습니다.", {
      customerId: normalizedCustomerId,
      visitId: normalizedVisitId,
      careRecordId: id,
      expectedRevision: Number(draft.expectedRevision),
      currentRevision: Number(existingRecord?.revision ?? 0),
    });
  }
  await assertCustomerDataRequestWriteAllowed(transaction, {
    storeName: STORE_NAMES.careRecords,
    recordId: id,
    customerId: normalizedCustomerId,
    storeId: visit.storeId ?? actor?.storeId ?? DEFAULT_STORE_ID,
    baseRevision: storageBasis?.revision ?? draft?.expectedRevision ?? null,
  });
  const { expectedRevision, ...persistedDraft } = draft ?? {};
  let record;
  try {
    assertBusinessWorkEntitlement(context, "care-record-create", actor);
    record = makeCareRecord(normalizedCustomerId, normalizedVisitId, persistedDraft, {
      existingRecord,
      deviceId,
      now,
      actor,
      storeId: visit.storeId ?? actor?.storeId ?? DEFAULT_STORE_ID,
      responsibleStaffId: visit.responsibleStaffId ?? actor?.id ?? draft.responsibleStaffId ?? draft.therapistId ?? null,
    });
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }

  careStore.put(record);
  await enqueue(transaction, {
    storeName: STORE_NAMES.careRecords,
    record,
    operation: existingRecord ? "update" : "create",
    now: iso,
    deviceId,
    actor,
  });
  writeEditReceipt(transaction, storageReceipt, record);
  await transactionDone(transaction);
  return record;
}

export async function upsertCareRecord(db, customerId, visitId, draft = {}, {
  actor = null,
  deviceId = createDeviceId(),
  now = new Date(),
  storageReceipt = null,
  storageBasis,
} = {}) {
  return mutateCareRecord(db, customerId, visitId, draft, { actor, deviceId, now, storageReceipt, storageBasis });
}

export async function completeCareRecord(db, customerId, visitId, draft = {}, {
  actor = null,
  deviceId = createDeviceId(),
  now = new Date(),
  storageReceipt = null,
  storageBasis,
} = {}) {
  return mutateCareRecord(db, customerId, visitId, { ...draft, status: "complete" }, { actor, deviceId, now, storageReceipt, storageBasis });
}

export async function confirmVoiceSummary(db, input, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
  storageReceipt = null,
} = {}) {
  if (input?.scope?.kind !== "visit" || !String(input.scope.customerId ?? "").trim()
    || !String(input.scope.visitId ?? "").trim()) {
    throw new VoiceRecordingError(
      VOICE_RECORDING_ERROR_CODES.SCOPE_MISMATCH,
      "확정 음성 요약은 저장된 방문 scope에만 적용할 수 있습니다.",
    );
  }
  const customerId = String(input?.scope?.customerId ?? "").trim();
  const visitId = String(input?.scope?.visitId ?? "").trim();
  const recordId = makeCareRecordId(visitId);
  const appliedAt = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([
    STORE_NAMES.visits,
    STORE_NAMES.careRecords,
    STORE_NAMES.syncOutbox,
    STORE_NAMES.syncMeta,
  ], "readwrite");
  try {
    const acknowledged = await readEditReceipt(transaction, storageReceipt);
    if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
    const visit = await requestToPromise(transaction.objectStore(STORE_NAMES.visits).get(visitId));
    if (!visit || visit.deletedAt || String(visit.customerId) !== customerId) {
      throw new VoiceRecordingError(
        VOICE_RECORDING_ERROR_CODES.SCOPE_MISMATCH,
        "확정 음성 요약의 고객·방문 귀속이 저장된 방문과 일치하지 않습니다.",
        { customerId, visitId },
      );
    }
    if (actor?.storeId && visit.storeId && String(actor.storeId) !== String(visit.storeId)) {
      throw new VoiceRecordingError(
        VOICE_RECORDING_ERROR_CODES.SCOPE_MISMATCH,
        "현재 직원의 매장과 음성 요약 대상 방문의 매장이 일치하지 않습니다.",
        { actorStoreId: actor.storeId, visitStoreId: visit.storeId },
      );
    }

    const careStore = transaction.objectStore(STORE_NAMES.careRecords);
    const storedRecord = await requestToPromise(careStore.get(recordId));
    const existingRecord = storedRecord?.deletedAt ? null : storedRecord;
    const prepared = prepareConfirmedVoiceSummary(existingRecord, input, actor);
    if (prepared.scope.customerId !== customerId || prepared.scope.visitId !== visitId) {
      throw new VoiceRecordingError(VOICE_RECORDING_ERROR_CODES.SCOPE_MISMATCH, "음성 요약 scope가 일치하지 않습니다.");
    }
    if (prepared.idempotent) {
      const result = {
        summaryId: prepared.reference.summaryId,
        recordId,
        scope: prepared.scope,
        appliedAt: existingRecord.updatedAt ?? prepared.reference.confirmedAt,
        contentHash: prepared.reference.contentHash,
      };
      writeEditReceipt(transaction, storageReceipt, result);
      await transactionDone(transaction); return result;
    }
    if (Object.prototype.hasOwnProperty.call(input, "expectedRecordRevision")
      && (!Number.isSafeInteger(input.expectedRecordRevision)
        || input.expectedRecordRevision !== Number(existingRecord?.revision ?? 0))) {
      throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "관리 기록이 다른 편집에서 변경되었습니다. 음성 요약은 보존되어 다시 적용할 수 있습니다.", {
        customerId,
        visitId,
        careRecordId: recordId,
        expectedRevision: input.expectedRecordRevision,
        currentRevision: Number(existingRecord?.revision ?? 0),
      });
    }

    const record = makeCareRecord(customerId, visitId, {
      voiceSummaryRefs: prepared.voiceSummaryRefs,
      specialNote: prepared.specialNote,
    }, {
      existingRecord,
      deviceId,
      now,
      actor,
      storeId: visit.storeId ?? actor?.storeId ?? DEFAULT_STORE_ID,
      responsibleStaffId: visit.responsibleStaffId ?? actor?.id ?? null,
    });
    careStore.put(record);
    await enqueue(transaction, {
      storeName: STORE_NAMES.careRecords,
      record,
      operation: existingRecord ? "update" : "create",
      now: appliedAt,
      deviceId,
      actor,
    });
    const result = {
      summaryId: prepared.reference.summaryId,
      recordId: record.id,
      scope: prepared.scope,
      appliedAt,
      contentHash: prepared.reference.contentHash,
    };
    writeEditReceipt(transaction, storageReceipt, result);
    await transactionDone(transaction); return result;
  } catch (error) {
    await abortTransactionQuietly(transaction);
    throw error;
  }
}

export async function getCareRecordByVisitId(db, visitId) {
  const transaction = db.transaction(STORE_NAMES.careRecords, "readonly");
  const index = transaction.objectStore(STORE_NAMES.careRecords).index("visitId");
  const result = await requestToPromise(index.get(String(visitId ?? "").trim()));
  await transactionDone(transaction);
  return result && !result.deletedAt ? result : null;
}

export async function getCareRecordsByCustomerId(db, customerId) {
  const transaction = db.transaction(STORE_NAMES.careRecords, "readonly");
  const index = transaction.objectStore(STORE_NAMES.careRecords).index("customerId");
  const records = await requestToPromise(index.getAll(String(customerId ?? "").trim()));
  await transactionDone(transaction);
  return records
    .filter((record) => !record.deletedAt)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export async function saveSalesProposal(db, input, context = {}) {
  const {
    actor,
    deviceId = createDeviceId(),
    now = new Date(),
    storageReceipt = null,
    assertCurrent = () => {},
  } = context;
  assertBusinessVerificationWriteAllowed(context, "sale-proposal");
  assertCurrent();
  const responsibility = await resolveVisitResponsibility(db, input, actor);
  const proposal = makeSalesProposal({
    ...input,
    actor,
    storeId: responsibility.storeId,
    responsibleStaffId: responsibility.responsibleStaffId,
  }, { deviceId, now });
  const iso = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([STORE_NAMES.salesProposals, STORE_NAMES.syncOutbox, STORE_NAMES.syncMeta], "readwrite");
  try {
  const acknowledged = await readEditReceipt(transaction, storageReceipt);
  if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
  await assertSalesMemoWriteAllowed(transaction, STORE_NAMES.salesProposals, proposal);
  assertCurrent();
  transaction.objectStore(STORE_NAMES.salesProposals).put(proposal);
  await enqueue(transaction, {
    storeName: STORE_NAMES.salesProposals,
    record: proposal,
    operation: "create",
    now: iso,
    deviceId,
    actor,
  });
  writeEditReceipt(transaction, storageReceipt, proposal);
  assertCurrent();
  await transactionDone(transaction);
  return proposal;
  } catch (error) { await abortTransaction(transaction); throw error; }
}

export async function recordInternalSale(db, input, context = {}) {
  const {
    actor,
    deviceId = createDeviceId(),
    now = new Date(),
    storageReceipt = null,
    assertCurrent = () => {},
  } = context;
  assertBusinessVerificationWriteAllowed(context, "sale-record");
  assertCurrent();
  const responsibility = await resolveVisitResponsibility(db, input, actor);
  const entry = makeSalesLedgerEntry({
    ...input,
    actor,
    storeId: responsibility.storeId,
    responsibleStaffId: responsibility.responsibleStaffId,
  }, { deviceId, now });
  const iso = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([STORE_NAMES.salesLedgerEntries, STORE_NAMES.syncOutbox, STORE_NAMES.syncMeta], "readwrite");
  try {
  const acknowledged = await readEditReceipt(transaction, storageReceipt);
  if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
  await assertSalesMemoWriteAllowed(transaction, STORE_NAMES.salesLedgerEntries, entry);
  assertCurrent();
  transaction.objectStore(STORE_NAMES.salesLedgerEntries).put(entry);
  await enqueue(transaction, {
    storeName: STORE_NAMES.salesLedgerEntries,
    record: entry,
    operation: "create",
    now: iso,
    deviceId,
    actor,
  });
  writeEditReceipt(transaction, storageReceipt, entry);
  assertCurrent();
  await transactionDone(transaction);
  return entry;
  } catch (error) { await abortTransaction(transaction); throw error; }
}

export async function reverseInternalSale(db, input = {}, context = {}) {
  const {
    actor,
    deviceId = createDeviceId(),
    now = new Date(),
    storageReceipt = null,
    assertCurrent = () => {},
  } = context;
  assertBusinessVerificationWriteAllowed(context, "sale-reverse");
  assertCurrent();
  const originalEntryId = requiredValue(input.originalEntryId, "originalEntryId");
  const action = String(input.action ?? "cancel");
  if (!["cancel", "restore"].includes(action)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "내부 판매 취소 또는 복원 동작만 사용할 수 있습니다.", { action });
  }
  const reason = requireSalesReason(input, action === "restore" ? "복원" : "취소");
  const iso = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([STORE_NAMES.salesLedgerEntries, STORE_NAMES.syncOutbox, STORE_NAMES.visits, STORE_NAMES.syncMeta], "readwrite");
  const store = transaction.objectStore(STORE_NAMES.salesLedgerEntries);
  try {
    const acknowledged = await readEditReceipt(transaction, storageReceipt);
    if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
    const original = await requestToPromise(store.get(originalEntryId));
    if (!original || original.deletedAt) {
      throw new ClinicDataError(DATA_ERROR_CODES.NOT_FOUND, "원본 내부 판매 원장을 찾을 수 없습니다.", { originalEntryId });
    }
    if (input.customerId && String(input.customerId) !== String(original.customerId)) {
      throw new ClinicDataError(DATA_ERROR_CODES.CUSTOMER_OWNERSHIP_MISMATCH, "내부 판매 원장의 고객 소유권이 일치하지 않습니다.", {
        customerId: input.customerId,
        originalCustomerId: original.customerId,
      });
    }
    const allRecords = await requestToPromise(store.getAll());
    assertCurrentSalesLeaf(allRecords, original, action);
    const linkedInput = makeLinkedSalesInput(original, { ...input, actor }, action, reason, allRecords);
    const linkedVisitId = String(linkedInput.visitId ?? "").trim();
    const linkedVisit = linkedVisitId
      ? await requestToPromise(transaction.objectStore(STORE_NAMES.visits).get(linkedVisitId))
      : null;
    assertInternalSaleVisitOwnership(linkedVisit, { customerId: linkedInput.customerId, visitId: linkedVisitId });
    const entry = makeSalesLedgerEntry(linkedInput, { deviceId, now });
    await assertSalesMemoWriteAllowed(transaction, STORE_NAMES.salesLedgerEntries, entry);
    assertCurrent();
    store.put(entry);
    await enqueue(transaction, {
      storeName: STORE_NAMES.salesLedgerEntries,
      record: entry,
      operation: "create",
      now: iso,
      deviceId,
      actor,
    });
    writeEditReceipt(transaction, storageReceipt, entry);
    assertCurrent();
    await transactionDone(transaction);
    return entry;
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export async function correctInternalSale(db, input = {}, context = {}) {
  const {
    actor,
    deviceId = createDeviceId(),
    now = new Date(),
    storageReceipt = null,
    assertCurrent = () => {},
  } = context;
  assertBusinessVerificationWriteAllowed(context, "sale-correct");
  assertCurrent();
  const originalEntryId = requiredValue(input.originalEntryId, "originalEntryId");
  const reason = requireSalesReason(input, "정정");
  const iso = typeof now === "string" ? now : now.toISOString();
  const transaction = db.transaction([STORE_NAMES.salesLedgerEntries, STORE_NAMES.syncOutbox, STORE_NAMES.visits, STORE_NAMES.syncMeta], "readwrite");
  const store = transaction.objectStore(STORE_NAMES.salesLedgerEntries);
  try {
    const acknowledged = await readEditReceipt(transaction, storageReceipt);
    if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
    const original = await requestToPromise(store.get(originalEntryId));
    if (!original || original.deletedAt) {
      throw new ClinicDataError(DATA_ERROR_CODES.NOT_FOUND, "원본 내부 판매 원장을 찾을 수 없습니다.", { originalEntryId });
    }
    if (input.customerId && String(input.customerId) !== String(original.customerId)) {
      throw new ClinicDataError(DATA_ERROR_CODES.CUSTOMER_OWNERSHIP_MISMATCH, "내부 판매 원장의 고객 소유권이 일치하지 않습니다.", {
        customerId: input.customerId,
        originalCustomerId: original.customerId,
      });
    }
    const allRecords = await requestToPromise(store.getAll());
    assertCurrentSalesLeaf(allRecords, original, "correct");
    const linkedInput = makeLinkedSalesInput(original, { ...input, actor }, "correct", reason, allRecords);
    const linkedVisitId = String(linkedInput.visitId ?? "").trim();
    const linkedVisit = linkedVisitId
      ? await requestToPromise(transaction.objectStore(STORE_NAMES.visits).get(linkedVisitId))
      : null;
    assertInternalSaleVisitOwnership(linkedVisit, { customerId: linkedInput.customerId, visitId: linkedVisitId });
    const entry = makeSalesLedgerEntry(linkedInput, { deviceId, now });
    await assertSalesMemoWriteAllowed(transaction, STORE_NAMES.salesLedgerEntries, entry);
    assertCurrent();
    store.put(entry);
    await enqueue(transaction, {
      storeName: STORE_NAMES.salesLedgerEntries,
      record: entry,
      operation: "create",
      now: iso,
      deviceId,
      actor,
    });
    writeEditReceipt(transaction, storageReceipt, entry);
    assertCurrent();
    await transactionDone(transaction);
    return entry;
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export async function findCustomerByPhone(db, phone) {
  const transaction = db.transaction(STORE_NAMES.customers, "readonly");
  const index = transaction.objectStore(STORE_NAMES.customers).index("phoneNormalized");
  const result = await requestToPromise(index.get(normalizePhone(phone)));
  await transactionDone(transaction);
  return result && !result.deletedAt ? result : null;
}

export async function replaceStoreForTest(db, storeName, records) {
  const transaction = db.transaction(storeName, "readwrite");
  const store = transaction.objectStore(storeName);
  await requestToPromise(store.clear());
  records.forEach((record) => store.put(record));
  await transactionDone(transaction);
}

export {
  abortTransaction,
  enqueue,
  getAll,
  getOne,
  putMany,
  requestToPromise,
  transactionDone,
};
