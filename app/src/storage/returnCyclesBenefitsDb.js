import {
  STORE_NAMES,
  createDeviceId,
  defaultSettings,
  mergeSettingsDefaults,
  withMeta,
} from "../domain/clinic.js";
import {
  DATA_ERROR_CODES,
  ClinicDataError,
  PROTOTYPE_AUTH_BOUNDARY,
  applyBenefitDelta,
  buildCustomerBenefitStatement,
  changeSharedNote,
  makeBenefitAccount,
  makeBenefitLedgerEntry,
  makeBenefitLedgerEntryId,
  makeCareEpisode,
  makeCareEpisodeEvent,
  makeCareEpisodeEventId,
  makeCareEpisodeId,
  makeIntentId,
  makeReturnCheckIn,
  makeReturnCheckInId,
  makeSharedNote,
  makeSharedNoteEvent,
  makeSharedNoteEventId,
  normalizeActor,
  transitionCareEpisode,
  validateBenefitConsumption,
  validateNegativeApproval,
} from "../domain/returnCyclesBenefits.js";
import { assertNotPairedLocalCentralActor } from "../domain/offlineAuthorization.js";
import { assertBenefitStore } from "../domain/benefitTransactions.js";
import { calculateBenefitUsage } from "../domain/benefitUsage.js";
import { BENEFIT_USAGE_WARNING_POLICY, isBenefitUsageEntry } from "../domain/benefitUsagePolicy.js";
import {
  customerDataRequestReplayFingerprint,
  matchesCustomerDataRequestReplayFingerprint,
} from "../domain/customerDataRequestFingerprint.js";
import { appendBenefitTransaction } from "./benefitTransactionsDb.js";
import { benefitWriteStores, beginBenefitWrite, guardBenefitWrite } from "./benefitWriteDb.js";
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { assertBusinessWorkEntitlement } from './businessWorkEntitlementGate.js';
import { assertBusinessVerificationWriteAllowed } from './businessVerificationWriteGuard.js';
import {
  enqueue,
  getAll,
  requestToPromise,
  transactionDone,
} from "./clinicDb.js";

function isoNow(now = new Date()) {
  return typeof now === "string" ? now : now.toISOString();
}

function requiredId(value, field) {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, `${field} 값이 필요합니다.`, { field });
  }
  return normalized;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, stableValue(value[key])]),
  );
}

function fingerprint(value) {
  return customerDataRequestReplayFingerprint(JSON.stringify(stableValue(value)));
}

function assertFingerprint(record, expected) {
  if (record.requestFingerprint && !matchesCustomerDataRequestReplayFingerprint(record.requestFingerprint, expected)) {
    throw new ClinicDataError(DATA_ERROR_CODES.IDEMPOTENCY_CONFLICT, "같은 저장 의도가 다른 내용으로 재사용되었습니다.", {
      intentId: record.intentId ?? record.lastIntentId,
    });
  }
}

function assertOwned(record, customerId, label = "기록") {
  if (!record || record.deletedAt) {
    throw new ClinicDataError(DATA_ERROR_CODES.NOT_FOUND, `${label}을(를) 찾을 수 없습니다.`);
  }
  const actualCustomerId = label === "고객" ? record.id : record.customerId;
  if (String(actualCustomerId) !== String(customerId)) {
    throw new ClinicDataError(DATA_ERROR_CODES.CUSTOMER_OWNERSHIP_MISMATCH, `${label}의 고객 소유권이 일치하지 않습니다.`, {
      expectedCustomerId: customerId,
      actualCustomerId,
    });
  }
  return record;
}

function requireExpectedRevision(expectedRevision) {
  if (!Number.isInteger(Number(expectedRevision)) || Number(expectedRevision) < 1) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "최신 버전 확인값이 필요합니다.", {
      field: "expectedRevision",
      expectedRevision,
    });
  }
  return Number(expectedRevision);
}

function requireReason(reasonCode, reasonNote, action) {
  const code = String(reasonCode ?? "").trim();
  const note = String(reasonNote ?? "").trim();
  if (!code) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, `${action} 사유를 선택해야 합니다.`, {
      field: "reasonCode",
    });
  }
  if (code === "other" && !note) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "기타 사유의 메모가 필요합니다.", {
      field: "reasonNote",
    });
  }
  return { reasonCode: code, reasonNote: note };
}

async function runWriteTransaction(db, storeNames, work, assertCurrent = () => {}, storageReceipt = null) {
  assertCurrent();
  const transaction = db.transaction([...new Set([...storeNames, STORE_NAMES.syncMeta])], "readwrite");
  const done = transactionDone(transaction);
  done.catch(() => {});
  try {
    const acknowledged = await readEditReceipt(transaction, storageReceipt);
    if (acknowledged) { await done; return acknowledged.result; }
    const result = await work(transaction);
    assertCurrent();
    writeEditReceipt(transaction, storageReceipt, result);
    await done;
    return result;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      // The transaction may already have aborted because IndexedDB rejected a request.
    }
    await done.catch(() => {});
    throw error;
  }
}

async function getIndexRecords(transaction, storeName, indexName, value) {
  const index = transaction.objectStore(storeName).index(indexName);
  return requestToPromise(index.getAll(value));
}

async function validateCustomerAndVisit(transaction, customerId, visitId = null, benefitActor = null) {
  const customer = await requestToPromise(transaction.objectStore(STORE_NAMES.customers).get(customerId));
  assertOwned(customer, customerId, "고객");
  if (benefitActor) assertBenefitStore(customer, benefitActor);
  if (!visitId) return { customer, visit: null };
  const visit = await requestToPromise(transaction.objectStore(STORE_NAMES.visits).get(visitId));
  assertOwned(visit, customerId, "방문");
  if (benefitActor) assertBenefitStore(visit, benefitActor);
  return { customer, visit };
}

function mutableOperation(existing) {
  return existing ? "update" : "create";
}

export async function saveReturnBenefitSettings(db, patch = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
} = {}) {
  assertNotPairedLocalCentralActor(actor, "장기 미방문·혜택 정책은 PC 중앙 로그인에서만 변경할 수 있습니다.");
  const normalizedActor = normalizeActor(actor, { managerOnly: true });
  const longAbsenceDays = patch.longAbsenceDays;
  const mixedDeductionEnabled = patch.mixedDeductionEnabled;
  if (longAbsenceDays !== undefined && (!Number.isInteger(Number(longAbsenceDays)) || Number(longAbsenceDays) <= 0)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "장기 미방문 기준은 양의 정수여야 합니다.", {
      field: "longAbsenceDays",
      value: longAbsenceDays,
    });
  }
  if (mixedDeductionEnabled !== undefined && typeof mixedDeductionEnabled !== "boolean") {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "복합차감 설정은 참/거짓 값이어야 합니다.", {
      field: "mixedDeductionEnabled",
    });
  }

  return runWriteTransaction(db, [STORE_NAMES.settings, STORE_NAMES.syncOutbox], async (transaction) => {
    const settingsStore = transaction.objectStore(STORE_NAMES.settings);
    const current = await requestToPromise(settingsStore.get(defaultSettings.id));
    const merged = mergeSettingsDefaults(current ?? defaultSettings);
    const settings = withMeta({
      ...merged,
      returnCycles: {
        ...merged.returnCycles,
        ...(longAbsenceDays === undefined ? {} : { longAbsenceDays: Number(longAbsenceDays) }),
      },
      benefits: {
        ...merged.benefits,
        ...(mixedDeductionEnabled === undefined ? {} : { mixedDeductionEnabled }),
      },
      policyUpdatedBy: normalizedActor.id,
      policyUpdatedByRole: normalizedActor.role,
      actorAuthenticated: normalizedActor.authenticated,
      authorizationSource: normalizedActor.authorizationSource,
      id: defaultSettings.id,
    }, { deviceId, now, revision: (Number(current?.revision) || 0) + 1 });
    settingsStore.put(settings);
    await enqueue(transaction, {
      storeName: STORE_NAMES.settings,
      record: settings,
      operation: "update",
      now: isoNow(now),
      deviceId,
    });
    return { settings, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  });
}

export async function completeCareEpisode(db, {
  customerId,
  episodeId,
  visitId = null,
  intentId,
  reasonCode,
  reasonNote = "",
} = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
  storageReceipt = null, assertCurrent,
} = {}) {
  const normalizedActor = normalizeActor(actor);
  const normalizedCustomerId = requiredId(customerId, "customerId");
  const normalizedEpisodeId = requiredId(episodeId, "episodeId");
  const normalizedIntentId = makeIntentId(intentId);
  const eventId = makeCareEpisodeEventId(normalizedIntentId, "complete", normalizedEpisodeId);
  const requestFingerprint = fingerprint({
    normalizedCustomerId,
    normalizedEpisodeId,
    visitId,
    reasonCode,
    reasonNote,
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
  });

  return runWriteTransaction(db, [
    STORE_NAMES.customers,
    STORE_NAMES.visits,
    STORE_NAMES.careEpisodes,
    STORE_NAMES.careEpisodeEvents,
    STORE_NAMES.syncOutbox,
  ], async (transaction) => {
    const { visit } = await validateCustomerAndVisit(transaction, normalizedCustomerId, visitId);
    if (visit?.episodeId && visit.episodeId !== normalizedEpisodeId) {
      throw new ClinicDataError(DATA_ERROR_CODES.CUSTOMER_OWNERSHIP_MISMATCH, "방문과 완료할 관리주기가 일치하지 않습니다.", {
        visitId: visit.id,
        visitEpisodeId: visit.episodeId,
        episodeId: normalizedEpisodeId,
      });
    }
    const episodeStore = transaction.objectStore(STORE_NAMES.careEpisodes);
    const eventStore = transaction.objectStore(STORE_NAMES.careEpisodeEvents);
    const existingEvent = await requestToPromise(eventStore.get(eventId));
    if (existingEvent) {
      assertFingerprint(existingEvent, requestFingerprint);
      const existingEpisode = await requestToPromise(episodeStore.get(normalizedEpisodeId));
      return { episode: existingEpisode, event: existingEvent, idempotent: true, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
    }
    const current = assertOwned(await requestToPromise(episodeStore.get(normalizedEpisodeId)), normalizedCustomerId, "관리주기");
    const { episode, event } = transitionCareEpisode(current, "complete", {
      intentId: normalizedIntentId,
      actor: normalizedActor,
      visitId,
      reasonCode,
      reasonNote,
    }, { deviceId, now });
    event.requestFingerprint = requestFingerprint;
    episodeStore.put(episode);
    eventStore.put(event);
    await enqueue(transaction, { storeName: STORE_NAMES.careEpisodes, record: episode, operation: "update", now: isoNow(now), deviceId });
    await enqueue(transaction, { storeName: STORE_NAMES.careEpisodeEvents, record: event, operation: "create", now: isoNow(now), deviceId });
    return { episode, event, idempotent: false, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  }, assertCurrent, storageReceipt);
}

export async function commitReturnVisitCycle(db, input = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
  storageReceipt = null, assertCurrent,
} = {}) {
  const normalizedActor = normalizeActor(actor);
  const customerId = requiredId(input.customerId, "customerId");
  const visitId = requiredId(input.visitId, "visitId");
  const intentId = makeIntentId(input.intentId);
  const selectedAction = String(input.selectedAction ?? "");
  if (!["resume", "new"].includes(selectedAction)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "관리주기 재개 또는 새 주기 시작을 선택해야 합니다.");
  }
  const requestFingerprint = fingerprint({ ...input, actorId: normalizedActor.id, actorRole: normalizedActor.role });
  const checkInId = makeReturnCheckInId(visitId);

  return runWriteTransaction(db, [
    STORE_NAMES.customers,
    STORE_NAMES.visits,
    STORE_NAMES.careEpisodes,
    STORE_NAMES.careEpisodeEvents,
    STORE_NAMES.returnCheckIns,
    STORE_NAMES.syncOutbox,
  ], async (transaction) => {
    const { visit } = await validateCustomerAndVisit(transaction, customerId, visitId);
    const episodeStore = transaction.objectStore(STORE_NAMES.careEpisodes);
    const eventStore = transaction.objectStore(STORE_NAMES.careEpisodeEvents);
    const checkInStore = transaction.objectStore(STORE_NAMES.returnCheckIns);
    const existingCheckIn = await requestToPromise(checkInStore.get(checkInId));
    if (existingCheckIn?.intentId === intentId) {
      assertFingerprint(existingCheckIn, requestFingerprint);
      const episode = await requestToPromise(episodeStore.get(existingCheckIn.episodeId));
      const events = await getIndexRecords(transaction, STORE_NAMES.careEpisodeEvents, "intentId", intentId);
      return { episode, events, checkIn: existingCheckIn, visit, idempotent: true, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
    }
    if (existingCheckIn) {
      throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "이 방문의 재방문 체크인이 이미 저장되었습니다.", {
        visitId,
        current: existingCheckIn,
      });
    }
    if (visit.episodeId || visit.returnCheckInId) {
      throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "이 방문은 이미 관리주기에 연결되어 있습니다.", {
        visitId,
        episodeId: visit.episodeId ?? null,
        returnCheckInId: visit.returnCheckInId ?? null,
      });
    }

    const activeEpisode = await requestToPromise(episodeStore.index("activeCustomerId").get(customerId));
    const events = [];
    const episodeMutations = [];
    let selectedEpisode;

    if (selectedAction === "resume") {
      const episodeId = requiredId(input.episodeId, "episodeId");
      const current = assertOwned(await requestToPromise(episodeStore.get(episodeId)), customerId, "관리주기");
      if (current.status === "complete") {
        if (activeEpisode && activeEpisode.id !== current.id) {
          throw new ClinicDataError(DATA_ERROR_CODES.ACTIVE_EPISODE_EXISTS, "다른 진행 중 관리주기가 있어 완료 주기를 재개할 수 없습니다.", {
            activeEpisodeId: activeEpisode.id,
          });
        }
        const reopened = transitionCareEpisode(current, "reopen", {
          intentId,
          actor: normalizedActor,
          visitId,
          reasonCode: input.selectionReasonCode,
          reasonNote: input.selectionReasonNote,
        }, { deviceId, now });
        reopened.event.requestFingerprint = requestFingerprint;
        selectedEpisode = reopened.episode;
        events.push(reopened.event);
        episodeMutations.push({ record: selectedEpisode, operation: "update" });
      } else if (current.status === "active") {
        if (activeEpisode && activeEpisode.id !== current.id) {
          throw new ClinicDataError(DATA_ERROR_CODES.ACTIVE_EPISODE_EXISTS, "고객에게 다른 진행 중 관리주기가 있습니다.", {
            activeEpisodeId: activeEpisode.id,
          });
        }
        selectedEpisode = current;
      } else {
        throw new ClinicDataError(DATA_ERROR_CODES.INVALID_EPISODE_TRANSITION, "재개할 수 없는 관리주기 상태입니다.");
      }
    } else {
      const newEpisodeId = makeCareEpisodeId(intentId);
      const collision = await requestToPromise(episodeStore.get(newEpisodeId));
      if (collision) {
        throw new ClinicDataError(DATA_ERROR_CODES.IDEMPOTENCY_CONFLICT, "관리주기 저장 의도 ID가 이미 사용되었습니다.", {
          episodeId: newEpisodeId,
        });
      }
      if (activeEpisode) {
        if (input.completeActiveEpisode !== true) {
          throw new ClinicDataError(DATA_ERROR_CODES.ACTIVE_EPISODE_EXISTS, "진행 중 관리주기를 명시적으로 완료해야 새 주기를 시작할 수 있습니다.", {
            activeEpisodeId: activeEpisode.id,
          });
        }
        const completed = transitionCareEpisode(activeEpisode, "complete", {
          intentId,
          actor: normalizedActor,
          visitId,
          reasonCode: input.completeReasonCode ?? "new-episode",
          reasonNote: input.completeReasonNote,
        }, { deviceId, now });
        completed.event.requestFingerprint = requestFingerprint;
        events.push(completed.event);
        episodeMutations.push({ record: completed.episode, operation: "update" });
      }
      selectedEpisode = makeCareEpisode({
        customerId,
        goals: input.priorityCare?.goalIds,
        bodyAreas: input.priorityCare?.bodyAreaIds,
        intentId,
        actor: normalizedActor,
        visitId,
      }, { deviceId, now });
      const startEvent = makeCareEpisodeEvent({
        episode: selectedEpisode,
        type: "start",
        intentId,
        actor: normalizedActor,
        visitId,
        reasonCode: input.selectionReasonCode,
        reasonNote: input.selectionReasonNote,
      }, { deviceId, now });
      startEvent.requestFingerprint = requestFingerprint;
      events.push(startEvent);
      episodeMutations.push({ record: selectedEpisode, operation: "create" });
    }

    const checkIn = makeReturnCheckIn({
      customerId,
      visitId,
      episodeId: selectedEpisode.id,
      priorityCare: input.priorityCare,
      precautions: input.precautions,
      recommendation: input.recommendation,
      selectedAction,
      overrideReasonCode: input.overrideReasonCode,
      overrideReasonNote: input.overrideReasonNote,
      intentId,
      actor: normalizedActor,
    }, { deviceId, now });
    checkIn.requestFingerprint = requestFingerprint;
    const updatedVisit = withMeta({
      ...visit,
      episodeId: selectedEpisode.id,
      returnCheckInId: checkIn.id,
    }, { deviceId, now, revision: (Number(visit.revision) || 0) + 1 });

    checkInStore.put(checkIn);
    transaction.objectStore(STORE_NAMES.visits).put(updatedVisit);
    for (const mutation of episodeMutations) {
      episodeStore.put(mutation.record);
      await enqueue(transaction, { storeName: STORE_NAMES.careEpisodes, record: mutation.record, operation: mutation.operation, now: isoNow(now), deviceId });
    }
    for (const event of events) {
      eventStore.put(event);
      await enqueue(transaction, { storeName: STORE_NAMES.careEpisodeEvents, record: event, operation: "create", now: isoNow(now), deviceId });
    }
    await enqueue(transaction, { storeName: STORE_NAMES.returnCheckIns, record: checkIn, operation: "create", now: isoNow(now), deviceId });
    await enqueue(transaction, { storeName: STORE_NAMES.visits, record: updatedVisit, operation: "update", now: isoNow(now), deviceId });
    return { episode: selectedEpisode, events, checkIn, visit: updatedVisit, idempotent: false, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  }, assertCurrent, storageReceipt);
}

export async function upsertReturnCheckIn(db, input = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
  storageReceipt = null, assertCurrent,
} = {}) {
  const normalizedActor = normalizeActor(actor);
  const customerId = requiredId(input.customerId, "customerId");
  const visitId = requiredId(input.visitId, "visitId");
  const episodeId = requiredId(input.episodeId, "episodeId");
  const intentId = makeIntentId(input.intentId);
  const checkInId = makeReturnCheckInId(visitId);
  const requestFingerprint = fingerprint({ ...input, actorId: normalizedActor.id, actorRole: normalizedActor.role });

  return runWriteTransaction(db, [
    STORE_NAMES.customers,
    STORE_NAMES.visits,
    STORE_NAMES.careEpisodes,
    STORE_NAMES.returnCheckIns,
    STORE_NAMES.syncOutbox,
  ], async (transaction) => {
    const { visit } = await validateCustomerAndVisit(transaction, customerId, visitId);
    const episode = assertOwned(
      await requestToPromise(transaction.objectStore(STORE_NAMES.careEpisodes).get(episodeId)),
      customerId,
      "관리주기",
    );
    if (visit.episodeId && visit.episodeId !== episode.id) {
      throw new ClinicDataError(DATA_ERROR_CODES.CUSTOMER_OWNERSHIP_MISMATCH, "방문과 관리주기 연결이 일치하지 않습니다.");
    }
    const checkInStore = transaction.objectStore(STORE_NAMES.returnCheckIns);
    const existing = await requestToPromise(checkInStore.get(checkInId));
    if (existing) assertOwned(existing, customerId, "재방문 체크인");
    if (existing?.intentId === intentId) {
      assertFingerprint(existing, requestFingerprint);
      return { checkIn: existing, visit, idempotent: true, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
    }
    if (existing) {
      if (existing.episodeId !== episodeId) {
        throw new ClinicDataError(DATA_ERROR_CODES.CUSTOMER_OWNERSHIP_MISMATCH, "저장된 체크인의 관리주기를 인라인 변경할 수 없습니다.", {
          expectedEpisodeId: existing.episodeId,
          requestedEpisodeId: episodeId,
        });
      }
      if (Number(existing.revision) !== requireExpectedRevision(input.expectedRevision)) {
        throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "재방문 체크인이 다른 기기에서 변경되었습니다.", {
          expectedRevision: input.expectedRevision,
          actualRevision: existing.revision,
          current: existing,
        });
      }
      if (existing.selectedAction !== input.selectedAction) {
        throw new ClinicDataError(DATA_ERROR_CODES.INVALID_EPISODE_TRANSITION, "저장된 관리주기 선택은 체크인 편집으로 바꿀 수 없습니다.", {
          selectedAction: existing.selectedAction,
          requestedAction: input.selectedAction,
        });
      }
    }
    const checkIn = makeReturnCheckIn({
      ...input,
      customerId,
      visitId,
      episodeId,
      intentId,
      actor: normalizedActor,
    }, { existingRecord: existing, deviceId, now });
    checkIn.requestFingerprint = requestFingerprint;
    const updatedVisit = withMeta({ ...visit, episodeId, returnCheckInId: checkIn.id }, {
      deviceId,
      now,
      revision: (Number(visit.revision) || 0) + 1,
    });
    checkInStore.put(checkIn);
    transaction.objectStore(STORE_NAMES.visits).put(updatedVisit);
    await enqueue(transaction, { storeName: STORE_NAMES.returnCheckIns, record: checkIn, operation: mutableOperation(existing), now: isoNow(now), deviceId });
    await enqueue(transaction, { storeName: STORE_NAMES.visits, record: updatedVisit, operation: "update", now: isoNow(now), deviceId });
    return { checkIn, visit: updatedVisit, idempotent: false, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  }, assertCurrent, storageReceipt);
}

function updateBenefitAccount(account, currentValue, intentId, actor, { deviceId, now }) {
  return withMeta({
    ...account,
    currentValue,
    lastIntentId: intentId,
    lastActorId: actor.id,
    lastActorRole: actor.role,
    actorAuthenticated: actor.authenticated,
    authorizationSource: actor.authorizationSource,
  }, { deviceId, now, revision: (Number(account.revision) || 0) + 1 });
}

async function getIdempotentLedgerEntries(transaction, intentId, requestFingerprint, customerId, actor) {
  const entries = await getIndexRecords(transaction, STORE_NAMES.benefitLedgerEntries, "intentId", intentId);
  if (entries.length === 0) return null;
  entries.forEach((entry) => {
    assertOwned(entry, customerId, "혜택 원장 이벤트");
    assertBenefitStore(entry, actor);
    assertFingerprint(entry, requestFingerprint);
  });
  const accounts = [];
  const accountStore = transaction.objectStore(STORE_NAMES.benefitAccounts);
  for (const accountId of [...new Set(entries.map((entry) => entry.accountId))]) {
    const account = assertOwned(await requestToPromise(accountStore.get(accountId)), customerId, "혜택 계정");
    assertBenefitStore(account, actor);
    accounts.push(account);
  }
  return { entries, accounts };
}

async function validateLinkedVisit(transaction, customerId, visitId, benefitActor = null) {
  if (!visitId) return null;
  const visit = await requestToPromise(transaction.objectStore(STORE_NAMES.visits).get(visitId));
  if (benefitActor) assertBenefitStore(visit, benefitActor);
  return assertOwned(visit, customerId, "방문");
}

async function resolveBenefitProgramSnapshot(transaction, programId, providedName = null) {
  const normalizedProgramId = String(programId ?? "").trim();
  if (!normalizedProgramId) return null;
  const program = await requestToPromise(transaction.objectStore(STORE_NAMES.programs).get(normalizedProgramId));
  return {
    programId: normalizedProgramId,
    programNameSnapshot: String(providedName ?? program?.name ?? "").trim() || normalizedProgramId,
    categorySnapshot: String(program?.category ?? "").trim() || "미분류",
  };
}

export async function registerBenefitAccount(db, input = {}, context = {}) {
  const {
    actor,
    deviceId = createDeviceId(),
    now = new Date(),
    assertCurrent,
    storageReceipt = null,
  } = context;
  const normalizedActor = normalizeActor(actor);
  const customerId = requiredId(input.customerId, "customerId");
  const intentId = makeIntentId(input.intentId);
  const requestFingerprint = fingerprint({ ...input, actorId: normalizedActor.id, actorRole: normalizedActor.role });

  return runWriteTransaction(db, [
    STORE_NAMES.customers,
    STORE_NAMES.benefitAccounts,
    STORE_NAMES.benefitLedgerEntries,
    STORE_NAMES.benefitTransactions,
    STORE_NAMES.syncOutbox,
  ], async (transaction) => {
    const { customer } = await validateCustomerAndVisit(transaction, customerId, null, normalizedActor);
    const account = makeBenefitAccount({ ...input, customerId, intentId, actor: normalizedActor }, { deviceId, now });
    const accountStore = transaction.objectStore(STORE_NAMES.benefitAccounts);
    const ledgerStore = transaction.objectStore(STORE_NAMES.benefitLedgerEntries);
    const existing = await requestToPromise(accountStore.get(account.id));
    if (existing) {
      assertOwned(existing, customerId, "혜택 계정");
      assertBenefitStore(existing, normalizedActor);
      assertFingerprint(existing, requestFingerprint);
      const entries = await getIndexRecords(transaction, STORE_NAMES.benefitLedgerEntries, "intentId", intentId);
      return { account: existing, entries, idempotent: true, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
    }
    assertBusinessWorkEntitlement(context, "benefit-account-register", normalizedActor);
    account.requestFingerprint = requestFingerprint;
    const entry = makeBenefitLedgerEntry({
      id: makeBenefitLedgerEntryId(intentId, account.id, "register"),
      intentId,
      groupId: `BENEFIT-GROUP-${intentId}`,
      customerId,
      account,
      action: "register",
      delta: account.initialValue,
      balanceBefore: 0,
      balanceAfter: account.currentValue,
      actor: normalizedActor,
      reasonCode: input.reasonCode ?? "registration",
      reasonNote: input.reasonNote,
      requestFingerprint,
    }, { deviceId, now });
    accountStore.put(account);
    ledgerStore.put(entry);
    await enqueue(transaction, { storeName: STORE_NAMES.benefitAccounts, record: account, operation: "create", now: isoNow(now), deviceId });
    await enqueue(transaction, { storeName: STORE_NAMES.benefitLedgerEntries, record: entry, operation: "create", now: isoNow(now), deviceId });
    await appendBenefitTransaction(transaction, { customer, intentId, accounts: [account], entries: [entry] }, { actor, deviceId, now });
    return { account, entries: [entry], idempotent: false, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  }, assertCurrent, storageReceipt);
}

export async function postBenefitAdjustment(db, input = {}, context = {}) {
  const {
    actor,
    deviceId = createDeviceId(),
    now = new Date(),
    assertCurrent,
    benefitWrite,
    storageReceipt = null,
  } = context;
  const normalizedActor = normalizeActor(actor);
  const customerId = requiredId(input.customerId, "customerId");
  const accountId = requiredId(input.accountId, "accountId");
  const intentId = makeIntentId(input.intentId);
  const action = String(input.action ?? "");
  if (!["grant", "adjust"].includes(action)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "지급 또는 조정 동작만 사용할 수 있습니다.", { action });
  }
  const delta = Number(input.delta);
  if (!Number.isFinite(delta) || delta === 0 || (action === "grant" && delta < 0)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "혜택 변동량이 올바르지 않습니다.", { delta, action });
  }
  const reason = action === "adjust"
    ? requireReason(input.reasonCode, input.reasonNote, "조정")
    : { reasonCode: input.reasonCode ?? "grant", reasonNote: String(input.reasonNote ?? "").trim() };
  const expectedRevision = requireExpectedRevision(input.expectedRevision);
  const requestFingerprint = fingerprint({ ...input, actorId: normalizedActor.id, actorRole: normalizedActor.role });
  const entryId = makeBenefitLedgerEntryId(intentId, accountId, action);

  return runWriteTransaction(db, [
    STORE_NAMES.customers,
    STORE_NAMES.visits,
    STORE_NAMES.benefitAccounts,
    STORE_NAMES.benefitLedgerEntries,
    STORE_NAMES.benefitTransactions,
    STORE_NAMES.programs,
    STORE_NAMES.syncOutbox,
    ...benefitWriteStores(benefitWrite),
  ], async (transaction) => {
    const { customer } = await validateCustomerAndVisit(transaction, customerId, null, normalizedActor);
    await validateLinkedVisit(transaction, customerId, input.visitId, normalizedActor);
    const idempotent = await getIdempotentLedgerEntries(transaction, intentId, requestFingerprint, customerId, normalizedActor);
    if (idempotent) return { ...idempotent, idempotent: true, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };

    assertBusinessWorkEntitlement(context, "benefit-adjustment-post", normalizedActor);
    const writing = await beginBenefitWrite(transaction, benefitWrite, { db, customerId, deviceId, actor });
    const accountStore = transaction.objectStore(STORE_NAMES.benefitAccounts);
    const ledgerStore = transaction.objectStore(STORE_NAMES.benefitLedgerEntries);
    const current = assertOwned(writing ? writing.account(accountId) : await requestToPromise(accountStore.get(accountId)), customerId, "혜택 계정");
    const programSnapshot = await resolveBenefitProgramSnapshot(transaction, input.programId, input.programNameSnapshot);
    const change = applyBenefitDelta(current, delta, {
      intentId,
      actor: normalizedActor,
      expectedRevision,
    }, { deviceId, now });
    const approval = validateNegativeApproval(change.after, {
      allowNegative: input.allowNegative === true,
      approval: input.negativeApproval,
    });
    const entry = makeBenefitLedgerEntry({
      id: entryId,
      intentId,
      groupId: `BENEFIT-GROUP-${intentId}`,
      customerId,
      account: change.account,
      action,
      delta,
      balanceBefore: change.before,
      balanceAfter: change.after,
      actor: normalizedActor,
      reasonCode: reason.reasonCode,
      reasonNote: reason.reasonNote,
      visitId: input.visitId,
      programId: programSnapshot?.programId,
      programNameSnapshot: programSnapshot?.programNameSnapshot,
      ...(programSnapshot ? { categorySnapshot: programSnapshot.categorySnapshot } : {}),
      approval,
      requestFingerprint,
    }, { deviceId, now });
    accountStore.put(change.account);
    ledgerStore.put(entry);
    await enqueue(transaction, { storeName: STORE_NAMES.benefitAccounts, record: change.account, operation: "update", now: isoNow(now), deviceId });
    await enqueue(transaction, { storeName: STORE_NAMES.benefitLedgerEntries, record: entry, operation: "create", now: isoNow(now), deviceId });
    await appendBenefitTransaction(transaction, { customer, intentId, beforeAccounts: [current], accounts: [change.account], entries: [entry], writeBases: writing?.bases([current]) }, { actor, deviceId, now, negativeApproval: input.negativeApproval });
    return { accounts: [change.account], entries: [entry], idempotent: false, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  }, guardBenefitWrite(benefitWrite, assertCurrent), storageReceipt);
}

export async function consumeBenefits(db, input = {}, context = {}) {
  const {
    actor,
    deviceId = createDeviceId(),
    now = new Date(),
    assertCurrent,
    benefitWrite,
    storageReceipt = null,
  } = context;
  assertBusinessVerificationWriteAllowed(context, "benefit-use");
  const usageWarning = input.usagePolicy === BENEFIT_USAGE_WARNING_POLICY;
  const normalizedActor = normalizeActor(actor);
  const customerId = requiredId(input.customerId, "customerId");
  const visitId = requiredId(input.visitId, "visitId");
  const programId = requiredId(input.programId, "programId");
  const intentId = makeIntentId(input.intentId);
  const sources = Array.isArray(input.sources) ? input.sources.map((source) => ({ ...source })) : [];
  if (sources.length === 0) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "차감할 혜택 출처를 선택해야 합니다.", { field: "sources" });
  }
  const accountIds = sources.map((source) => requiredId(source.accountId, "accountId"));
  if (new Set(accountIds).size !== accountIds.length) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "같은 혜택 계정을 복합차감에 중복 사용할 수 없습니다.");
  }
  sources.forEach((source) => requireExpectedRevision(source.expectedRevision));
  const normalizedSources = sources
    .map((source) => ({ ...source, accountId: requiredId(source.accountId, "accountId") }))
    .sort((a, b) => a.accountId.localeCompare(b.accountId));
  const requestFingerprint = fingerprint({
    customerId,
    visitId,
    programId,
    programNameSnapshot: input.programNameSnapshot,
    intentId,
    sources: normalizedSources,
    expectedTotalValue: input.expectedTotalValue,
    ...(input.usagePolicy === undefined ? {} : { usagePolicy: input.usagePolicy }),
    allowNegative: input.allowNegative === true,
    negativeApproval: input.negativeApproval,
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
  });
  const occurredAt = isoNow(input.occurredAt ?? now);

  return runWriteTransaction(db, [
    STORE_NAMES.customers,
    STORE_NAMES.visits,
    STORE_NAMES.settings,
    STORE_NAMES.benefitAccounts,
    STORE_NAMES.benefitLedgerEntries,
    STORE_NAMES.benefitTransactions,
    STORE_NAMES.programs,
    STORE_NAMES.syncOutbox,
    ...benefitWriteStores(benefitWrite),
  ], async (transaction) => {
    const { customer } = await validateCustomerAndVisit(transaction, customerId, visitId, normalizedActor);
    const idempotent = await getIdempotentLedgerEntries(transaction, intentId, requestFingerprint, customerId, normalizedActor);
    if (idempotent) return { ...idempotent, idempotent: true, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };

    const writing = await beginBenefitWrite(transaction, benefitWrite, { db, customerId, deviceId, actor });
    const storedSettings = await requestToPromise(transaction.objectStore(STORE_NAMES.settings).get(defaultSettings.id));
    const settings = mergeSettingsDefaults(storedSettings ?? defaultSettings);
    if (normalizedSources.length > 1 && settings.benefits.mixedDeductionEnabled !== true) {
      throw new ClinicDataError(DATA_ERROR_CODES.MIXED_DEDUCTION_DISABLED, "현재 설정에서는 복합차감을 사용할 수 없습니다.", {
        sourceCount: normalizedSources.length,
      });
    }
    if (input.expectedTotalValue !== undefined && input.expectedTotalValue !== null) {
      const expectedTotal = Number(input.expectedTotalValue);
      const appliedValues = normalizedSources.map((source) => Number(source.appliedValue));
      const appliedTotal = appliedValues.reduce((sum, value) => sum + value, 0);
      if (
        !Number.isFinite(expectedTotal)
        || expectedTotal < 0
        || appliedValues.some((value) => !Number.isFinite(value) || value < 0)
        || Math.abs(appliedTotal - expectedTotal) > 0.000001
      ) {
        throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "복합차감 출처 합계가 총 이용분과 일치하지 않습니다.", {
          expectedTotal,
          appliedTotal,
        });
      }
    }

    const accountStore = transaction.objectStore(STORE_NAMES.benefitAccounts);
    const ledgerStore = transaction.objectStore(STORE_NAMES.benefitLedgerEntries);
    const programSnapshot = await resolveBenefitProgramSnapshot(transaction, programId, input.programNameSnapshot);
    const accounts = [];
    const entries = [];
    const beforeAccounts = [];
    for (const source of normalizedSources) {
      const current = assertOwned(writing ? writing.account(source.accountId) : await requestToPromise(accountStore.get(source.accountId)), customerId, "혜택 계정");
      const history = writing ? writing.history(current.id) : await getIndexRecords(transaction, STORE_NAMES.benefitLedgerEntries, "accountId", current.id);
      const usage = calculateBenefitUsage(history, current.id, occurredAt);
      const quantity = validateBenefitConsumption(current, {
        quantity: source.quantity,
        occurredAt,
        programId,
        monthlyUsed: usage.monthly,
        periodUsed: usage.period,
        usageWarning,
      });
      const change = applyBenefitDelta(current, -quantity, {
        intentId,
        actor: normalizedActor,
        expectedRevision: source.expectedRevision,
      }, { deviceId, now });
      const approval = usageWarning ? null : validateNegativeApproval(change.after, {
        allowNegative: input.allowNegative === true,
        approval: input.negativeApproval,
      });
      const entry = makeBenefitLedgerEntry({
        id: makeBenefitLedgerEntryId(intentId, current.id, "consume"),
        intentId,
        groupId: `BENEFIT-GROUP-${intentId}`,
        customerId,
        account: change.account,
        action: "consume",
        delta: -quantity,
        usageDelta: quantity,
        balanceBefore: change.before,
        balanceAfter: change.after,
        actor: normalizedActor,
        reasonCode: input.reasonCode ?? "visit-use",
        reasonNote: input.reasonNote,
        visitId,
        programId: programSnapshot.programId,
        programNameSnapshot: programSnapshot.programNameSnapshot,
        categorySnapshot: programSnapshot.categorySnapshot,
        approval,
        requestFingerprint,
        occurredAt,
      }, { deviceId, now });
      accounts.push(change.account);
      beforeAccounts.push(current);
      entries.push(entry);
    }

    for (const account of accounts) {
      accountStore.put(account);
      await enqueue(transaction, { storeName: STORE_NAMES.benefitAccounts, record: account, operation: "update", now: isoNow(now), deviceId });
    }
    for (const entry of entries) {
      ledgerStore.put(entry);
      await enqueue(transaction, { storeName: STORE_NAMES.benefitLedgerEntries, record: entry, operation: "create", now: isoNow(now), deviceId });
    }
    await appendBenefitTransaction(transaction, { customer, intentId, beforeAccounts, accounts, entries, writeBases: writing?.bases(beforeAccounts), usagePolicy: input.usagePolicy }, { actor, deviceId, now, negativeApproval: input.negativeApproval });
    return { accounts, entries, idempotent: false, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  }, guardBenefitWrite(benefitWrite, assertCurrent), storageReceipt);
}

export async function reverseBenefitEntry(db, input = {}, context = {}) {
  const {
    actor,
    deviceId = createDeviceId(),
    now = new Date(),
    assertCurrent,
    benefitWrite,
    storageReceipt = null,
  } = context;
  assertBusinessVerificationWriteAllowed(context, "benefit-reverse");
  const normalizedActor = normalizeActor(actor);
  const customerId = requiredId(input.customerId, "customerId");
  const originalEntryId = requiredId(input.originalEntryId, "originalEntryId");
  const intentId = makeIntentId(input.intentId);
  const action = String(input.action ?? "");
  if (!["cancel", "restore"].includes(action)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "취소 또는 복원 동작만 사용할 수 있습니다.", { action });
  }
  const expectedRevision = requireExpectedRevision(input.expectedRevision);
  const requestFingerprint = fingerprint({ ...input, actorId: normalizedActor.id, actorRole: normalizedActor.role });

  return runWriteTransaction(db, [
    STORE_NAMES.customers,
    STORE_NAMES.benefitAccounts,
    STORE_NAMES.benefitLedgerEntries,
    STORE_NAMES.benefitTransactions,
    STORE_NAMES.syncOutbox,
    ...benefitWriteStores(benefitWrite),
  ], async (transaction) => {
    const { customer } = await validateCustomerAndVisit(transaction, customerId, null, normalizedActor);
    const idempotent = await getIdempotentLedgerEntries(transaction, intentId, requestFingerprint, customerId, normalizedActor);
    if (idempotent) return { ...idempotent, idempotent: true, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
    const writing = await beginBenefitWrite(transaction, benefitWrite, { db, customerId, deviceId, actor });
    const ledgerStore = transaction.objectStore(STORE_NAMES.benefitLedgerEntries);
    const original = assertOwned(writing ? writing.entry(originalEntryId) : await requestToPromise(ledgerStore.get(originalEntryId)), customerId, "원본 원장 이벤트");
    const usageWarning = input.usagePolicy === BENEFIT_USAGE_WARNING_POLICY && isBenefitUsageEntry(original);
    const reason = usageWarning ? { reasonCode: input.reasonCode || "usage-correction", reasonNote: String(input.reasonNote ?? "").trim() }
      : requireReason(input.reasonCode, input.reasonNote, action === "cancel" ? "취소" : "복원");
    const linked = writing ? writing.linked(originalEntryId) : await getIndexRecords(transaction, STORE_NAMES.benefitLedgerEntries, "originalEntryId", originalEntryId);
    if (linked.length > 0) {
      throw new ClinicDataError(DATA_ERROR_CODES.ALREADY_REVERSED, "이미 취소·복원·정정된 원장 이벤트입니다.", {
        originalEntryId,
        linkedEntryIds: linked.map((entry) => entry.id),
      });
    }
    if (action === "restore" && original.action !== "consume") {
      throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "차감 이벤트만 복원할 수 있습니다.");
    }
    const accountStore = transaction.objectStore(STORE_NAMES.benefitAccounts);
    const current = assertOwned(writing ? writing.account(original.accountId) : await requestToPromise(accountStore.get(original.accountId)), customerId, "혜택 계정");
    const change = applyBenefitDelta(current, -Number(original.delta), {
      intentId,
      actor: normalizedActor,
      expectedRevision,
    }, { deviceId, now });
    const approval = usageWarning ? null : validateNegativeApproval(change.after, {
      allowNegative: input.allowNegative === true,
      approval: input.negativeApproval,
    });
    const entry = makeBenefitLedgerEntry({
      id: makeBenefitLedgerEntryId(intentId, current.id, action),
      intentId,
      groupId: `BENEFIT-GROUP-${intentId}`,
      customerId,
      account: change.account,
      action,
      delta: -Number(original.delta),
      usageDelta: -(Number(original.usageDelta) || 0),
      balanceBefore: change.before,
      balanceAfter: change.after,
      actor: normalizedActor,
      reasonCode: reason.reasonCode,
      reasonNote: reason.reasonNote,
      visitId: original.visitId,
      programId: original.programId,
      programNameSnapshot: original.programNameSnapshot,
      ...(Object.prototype.hasOwnProperty.call(original, "categorySnapshot") ? { categorySnapshot: original.categorySnapshot } : {}),
      originalEntryId,
      approval,
      requestFingerprint,
    }, { deviceId, now });
    accountStore.put(change.account);
    ledgerStore.put(entry);
    await enqueue(transaction, { storeName: STORE_NAMES.benefitAccounts, record: change.account, operation: "update", now: isoNow(now), deviceId });
    await enqueue(transaction, { storeName: STORE_NAMES.benefitLedgerEntries, record: entry, operation: "create", now: isoNow(now), deviceId });
    await appendBenefitTransaction(transaction, { customer, intentId, beforeAccounts: [current], accounts: [change.account], entries: [entry], references: [original], writeBases: writing?.bases([current]), ...(usageWarning ? { usagePolicy: input.usagePolicy } : {}) }, { actor, deviceId, now, negativeApproval: input.negativeApproval });
    return { accounts: [change.account], entries: [entry], original, idempotent: false, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  }, guardBenefitWrite(benefitWrite, assertCurrent), storageReceipt);
}

export async function correctBenefitEntry(db, input = {}, context = {}) {
  const {
    actor,
    deviceId = createDeviceId(),
    now = new Date(),
    assertCurrent,
    benefitWrite,
    storageReceipt = null,
  } = context;
  assertBusinessVerificationWriteAllowed(context, "benefit-correct");
  const normalizedActor = normalizeActor(actor);
  const customerId = requiredId(input.customerId, "customerId");
  const originalEntryId = requiredId(input.originalEntryId, "originalEntryId");
  const intentId = makeIntentId(input.intentId);
  const expectedRevision = requireExpectedRevision(input.expectedRevision);
  const replacementDelta = Number(input.replacementDelta);
  if (!Number.isFinite(replacementDelta) || replacementDelta === 0) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "정정할 변동량은 0이 아닌 숫자여야 합니다.", {
      replacementDelta: input.replacementDelta,
    });
  }
  const requestFingerprint = fingerprint({ ...input, actorId: normalizedActor.id, actorRole: normalizedActor.role });

  return runWriteTransaction(db, [
    STORE_NAMES.customers,
    STORE_NAMES.visits,
    STORE_NAMES.benefitAccounts,
    STORE_NAMES.benefitLedgerEntries,
    STORE_NAMES.benefitTransactions,
    STORE_NAMES.syncOutbox,
    ...benefitWriteStores(benefitWrite),
  ], async (transaction) => {
    const { customer } = await validateCustomerAndVisit(transaction, customerId, null, normalizedActor);
    await validateLinkedVisit(transaction, customerId, input.visitId, normalizedActor);
    const idempotent = await getIdempotentLedgerEntries(transaction, intentId, requestFingerprint, customerId, normalizedActor);
    if (idempotent) return { ...idempotent, idempotent: true, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
    const writing = await beginBenefitWrite(transaction, benefitWrite, { db, customerId, deviceId, actor });
    const ledgerStore = transaction.objectStore(STORE_NAMES.benefitLedgerEntries);
    const original = assertOwned(writing ? writing.entry(originalEntryId) : await requestToPromise(ledgerStore.get(originalEntryId)), customerId, "원본 원장 이벤트");
    const usageWarning = input.usagePolicy === BENEFIT_USAGE_WARNING_POLICY && isBenefitUsageEntry(original) && replacementDelta < 0;
    const reason = usageWarning ? { reasonCode: input.reasonCode || "usage-correction", reasonNote: String(input.reasonNote ?? "").trim() }
      : requireReason(input.reasonCode, input.reasonNote, "정정");
    const linked = writing ? writing.linked(originalEntryId) : await getIndexRecords(transaction, STORE_NAMES.benefitLedgerEntries, "originalEntryId", originalEntryId);
    if (linked.length > 0) {
      throw new ClinicDataError(DATA_ERROR_CODES.ALREADY_REVERSED, "이미 취소·복원·정정된 원장 이벤트입니다.", {
        originalEntryId,
      });
    }
    const accountStore = transaction.objectStore(STORE_NAMES.benefitAccounts);
    const current = assertOwned(writing ? writing.account(original.accountId) : await requestToPromise(accountStore.get(original.accountId)), customerId, "혜택 계정");
    if (Number(current.revision) !== expectedRevision) {
      throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "혜택 잔여량이 다른 기기에서 변경되었습니다.", {
        expectedRevision,
        actualRevision: current.revision,
        currentValue: current.currentValue,
      });
    }
    const balanceBefore = Number(current.currentValue);
    const afterReverse = balanceBefore - Number(original.delta);
    const finalValue = afterReverse + replacementDelta;
    const approval = usageWarning ? null : validateNegativeApproval(finalValue, {
      allowNegative: input.allowNegative === true,
      approval: input.negativeApproval,
    });
    const account = updateBenefitAccount(current, finalValue, intentId, normalizedActor, { deviceId, now });
    const reverseEntry = makeBenefitLedgerEntry({
      id: makeBenefitLedgerEntryId(intentId, current.id, "correction-reverse"),
      intentId,
      groupId: `BENEFIT-GROUP-${intentId}`,
      customerId,
      account,
      action: "cancel",
      delta: -Number(original.delta),
      usageDelta: -(Number(original.usageDelta) || 0),
      balanceBefore,
      balanceAfter: afterReverse,
      actor: normalizedActor,
      reasonCode: reason.reasonCode,
      reasonNote: reason.reasonNote,
      visitId: original.visitId,
      programId: original.programId,
      programNameSnapshot: original.programNameSnapshot,
      ...(Object.prototype.hasOwnProperty.call(original, "categorySnapshot") ? { categorySnapshot: original.categorySnapshot } : {}),
      originalEntryId,
      approval,
      requestFingerprint,
    }, { deviceId, now });
    const replacementUsageDelta = input.replacementUsageDelta === undefined
      ? (Number(original.usageDelta) ? Math.max(0, -replacementDelta) : 0)
      : Number(input.replacementUsageDelta);
    if (!Number.isFinite(replacementUsageDelta) || replacementUsageDelta < 0) {
      throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "정정 이용량은 0 이상의 숫자여야 합니다.", {
        replacementUsageDelta: input.replacementUsageDelta,
      });
    }
    if (replacementUsageDelta > 0) {
      const history = writing ? writing.history(current.id)
        : await getIndexRecords(transaction, STORE_NAMES.benefitLedgerEntries, "accountId", current.id);
      const usage = calculateBenefitUsage([...history, reverseEntry], current.id, isoNow(now));
      validateBenefitConsumption(current, { quantity: replacementUsageDelta, occurredAt: isoNow(now),
        programId: input.programId ?? original.programId, monthlyUsed: usage.monthly, periodUsed: usage.period, usageWarning });
    }
    const replacementEntry = makeBenefitLedgerEntry({
      id: makeBenefitLedgerEntryId(intentId, current.id, "correction-replacement"),
      intentId,
      groupId: `BENEFIT-GROUP-${intentId}`,
      customerId,
      account,
      action: "correct",
      delta: replacementDelta,
      usageDelta: replacementUsageDelta,
      balanceBefore: afterReverse,
      balanceAfter: finalValue,
      actor: normalizedActor,
      reasonCode: reason.reasonCode,
      reasonNote: reason.reasonNote,
      visitId: input.visitId ?? original.visitId,
      programId: input.programId ?? original.programId,
      programNameSnapshot: input.programNameSnapshot ?? original.programNameSnapshot,
      ...(Object.prototype.hasOwnProperty.call(original, "categorySnapshot") ? { categorySnapshot: original.categorySnapshot } : {}),
      originalEntryId,
      approval,
      requestFingerprint,
    }, { deviceId, now });
    accountStore.put(account);
    ledgerStore.put(reverseEntry);
    ledgerStore.put(replacementEntry);
    await enqueue(transaction, { storeName: STORE_NAMES.benefitAccounts, record: account, operation: "update", now: isoNow(now), deviceId });
    await enqueue(transaction, { storeName: STORE_NAMES.benefitLedgerEntries, record: reverseEntry, operation: "create", now: isoNow(now), deviceId });
    await enqueue(transaction, { storeName: STORE_NAMES.benefitLedgerEntries, record: replacementEntry, operation: "create", now: isoNow(now), deviceId });
    await appendBenefitTransaction(transaction, { customer, intentId, beforeAccounts: [current], accounts: [account], entries: [reverseEntry, replacementEntry], references: [original], writeBases: writing?.bases([current]), ...(usageWarning ? { usagePolicy: input.usagePolicy } : {}) }, { actor, deviceId, now, negativeApproval: input.negativeApproval });
    return { accounts: [account], entries: [reverseEntry, replacementEntry], original, idempotent: false, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  }, guardBenefitWrite(benefitWrite, assertCurrent), storageReceipt);
}

export async function mutateSharedNote(db, input = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
  assertCurrent,
  storageReceipt = null,
} = {}) {
  const normalizedActor = normalizeActor(actor);
  const customerId = requiredId(input.customerId, "customerId");
  const intentId = makeIntentId(input.intentId);
  const action = String(input.action ?? "create");
  const eventId = makeSharedNoteEventId(intentId);
  const requestFingerprint = fingerprint({ ...input, actorId: normalizedActor.id, actorRole: normalizedActor.role });

  return runWriteTransaction(db, [
    STORE_NAMES.customers,
    STORE_NAMES.visits,
    STORE_NAMES.sharedNotes,
    STORE_NAMES.sharedNoteEvents,
    STORE_NAMES.syncOutbox,
  ], async (transaction) => {
    await validateCustomerAndVisit(transaction, customerId);
    await validateLinkedVisit(transaction, customerId, input.sourceVisitId);
    const noteStore = transaction.objectStore(STORE_NAMES.sharedNotes);
    const eventStore = transaction.objectStore(STORE_NAMES.sharedNoteEvents);
    const existingEvent = await requestToPromise(eventStore.get(eventId));
    if (existingEvent) {
      assertOwned(existingEvent, customerId, "공유메모 변경 이벤트");
      assertFingerprint(existingEvent, requestFingerprint);
      const note = await requestToPromise(noteStore.get(existingEvent.noteId));
      return { note, event: existingEvent, idempotent: true, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
    }

    let note;
    let operation;
    if (action === "create") {
      note = makeSharedNote({
        ...input,
        customerId,
        intentId,
        actor: normalizedActor,
      }, { deviceId, now });
      const collision = await requestToPromise(noteStore.get(note.id));
      if (collision) {
        throw new ClinicDataError(DATA_ERROR_CODES.IDEMPOTENCY_CONFLICT, "공유메모 저장 의도 ID가 이미 사용되었습니다.", {
          noteId: note.id,
        });
      }
      operation = "create";
    } else {
      const noteId = requiredId(input.noteId, "noteId");
      const current = assertOwned(await requestToPromise(noteStore.get(noteId)), customerId, "공유메모");
      if (Number(current.revision) !== requireExpectedRevision(input.expectedRevision)) {
        throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "공유메모가 다른 직원에 의해 변경되었습니다.", {
          expectedRevision: input.expectedRevision,
          actualRevision: current.revision,
          current,
        });
      }
      note = changeSharedNote(current, action, {
        ...input,
        intentId,
        actor: normalizedActor,
      }, { deviceId, now });
      operation = "update";
    }
    note.requestFingerprint = requestFingerprint;
    const event = makeSharedNoteEvent(note, action, {
      intentId,
      actor: normalizedActor,
    }, { deviceId, now });
    event.requestFingerprint = requestFingerprint;
    noteStore.put(note);
    eventStore.put(event);
    await enqueue(transaction, { storeName: STORE_NAMES.sharedNotes, record: note, operation, now: isoNow(now), deviceId });
    await enqueue(transaction, { storeName: STORE_NAMES.sharedNoteEvents, record: event, operation: "create", now: isoNow(now), deviceId });
    return { note, event, idempotent: false, authorizationBoundary: PROTOTYPE_AUTH_BOUNDARY };
  }, assertCurrent, storageReceipt);
}

async function getByIndex(db, storeName, indexName, value, sortField = "updatedAt", descending = true) {
  const transaction = db.transaction(storeName, "readonly");
  const records = await requestToPromise(transaction.objectStore(storeName).index(indexName).getAll(value));
  await transactionDone(transaction);
  return records
    .filter((record) => !record.deletedAt)
    .sort((a, b) => {
      const result = String(a[sortField] ?? "").localeCompare(String(b[sortField] ?? ""));
      return descending ? -result : result;
    });
}

export function getCareEpisodesByCustomerId(db, customerId) {
  return getByIndex(db, STORE_NAMES.careEpisodes, "customerId", requiredId(customerId, "customerId"));
}

export function getCareEpisodeEvents(db, episodeId) {
  return getByIndex(db, STORE_NAMES.careEpisodeEvents, "episodeId", requiredId(episodeId, "episodeId"), "occurredAt", false);
}

export async function getReturnCheckInByVisitId(db, visitId) {
  const transaction = db.transaction(STORE_NAMES.returnCheckIns, "readonly");
  const record = await requestToPromise(
    transaction.objectStore(STORE_NAMES.returnCheckIns).index("visitId").get(requiredId(visitId, "visitId")),
  );
  await transactionDone(transaction);
  return record && !record.deletedAt ? record : null;
}

export function getBenefitAccountsByCustomerId(db, customerId) {
  return getByIndex(db, STORE_NAMES.benefitAccounts, "customerId", requiredId(customerId, "customerId"));
}

export function getBenefitLedgerByCustomerId(db, customerId) {
  return getByIndex(db, STORE_NAMES.benefitLedgerEntries, "customerId", requiredId(customerId, "customerId"), "occurredAt", true);
}

export async function getCustomerBenefitStatement(db, customerId) {
  const [accounts, entries, programs] = await Promise.all([
    getBenefitAccountsByCustomerId(db, customerId),
    getBenefitLedgerByCustomerId(db, customerId),
    getAll(db, STORE_NAMES.programs),
  ]);
  return buildCustomerBenefitStatement(customerId, accounts, entries, programs);
}

export function getSharedNotesByCustomerId(db, customerId) {
  return getByIndex(db, STORE_NAMES.sharedNotes, "customerId", requiredId(customerId, "customerId"));
}

export function getSharedNoteEvents(db, noteId) {
  return getByIndex(db, STORE_NAMES.sharedNoteEvents, "noteId", requiredId(noteId, "noteId"), "occurredAt", false);
}
