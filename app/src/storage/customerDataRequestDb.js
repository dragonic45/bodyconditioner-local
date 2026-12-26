import { isStoreManagerActor } from "../domain/masterStoreAccess.js";
import { isCustomerHeadquartersRequestRevision } from "../domain/customerHeadquartersRequestDraft.js";
import { readInternalCustomerHeadquartersRequestNoteStateInTransaction } from "./customerHeadquartersRequestDb.js";
import { CUSTOMER_GENERAL_INFORMATION_FIELDS, isCustomerGeneralInformationScope, customerGeneralInformationFields, hasCustomerGeneralInformationValue } from "../domain/customerDataRequestGeneralInformation.js";
import { STORE_NAMES } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import {
  CUSTOMER_DATA_REQUEST_ERROR_CODES,
  CustomerDataRequestError,
  buildCustomerDataRequestPreview,
  createCustomerDataRequestRow,
  customerDataRequestMemoHashPayload,
  customerDataRequestMemoValue,
  customerDataRequestRecordHashPayload,
  normalizeCustomerDataRequestScope,
  stableHash,
  summarizeCustomerDataRequestRow,
  validateCustomerDataRequestPreview,
} from "../domain/customerDataRequestLedger.js";
import { requestToPromise, transactionDone, abortTransaction } from "./clinicDb.js";

const SOURCE_STORES = [
  STORE_NAMES.customers,
  STORE_NAMES.visits,
  STORE_NAMES.intakes,
  STORE_NAMES.careRecords,
  STORE_NAMES.chartSessions,
  STORE_NAMES.returnCheckIns,
  STORE_NAMES.careEpisodes,
  STORE_NAMES.sharedNotes,
  STORE_NAMES.sharedNoteEvents,
  STORE_NAMES.salesProposals,
  STORE_NAMES.salesLedgerEntries,
  STORE_NAMES.benefitLedgerEntries,
  STORE_NAMES.bundlePurchases,
  STORE_NAMES.syncMeta,
];

const MEMO_FIELDS = Object.freeze({
  [STORE_NAMES.customers]: [{ field: "concern", label: "고객 공통 고민" }],
  [STORE_NAMES.careEpisodes]: [
    { field: "goals", label: "에피소드 목표" },
    { field: "bodyAreas", label: "에피소드 신체 부위" },
  ],
  [STORE_NAMES.sharedNotes]: [{ field: "text", label: "공유 메모" }],
  [STORE_NAMES.salesProposals]: [
    { field: "decisionReason", label: "제안 결정 사유" },
  ],
  [STORE_NAMES.salesLedgerEntries]: [
    { field: "note", label: "내부 판매 메모" },
    { field: "reasonNote", label: "내부 판매 정정 사유" },
  ],
  [STORE_NAMES.benefitLedgerEntries]: [
    { field: "note", label: "혜택 원장 메모" },
    { field: "reasonNote", label: "혜택 정정 사유" },
  ],
  [STORE_NAMES.bundlePurchases]: [{ field: "exchange.reason", label: "결합상품 공통 변경 사유" }],
  [STORE_NAMES.syncMeta]: [{ field: "draft.note", label: "본사 문의 원문 · 저장 판본" }],
});

export async function loadCustomerDataRequestTargets(db, input = {}, context = {}) {
  const tx = db.transaction([...SOURCE_STORES, STORE_NAMES.customerDataRequests], "readonly");
  const completed = transactionDone(tx);
  try {
    const raw = await readTargetModel(tx, input, context);
    const requests = await readRequestsForCustomer(tx, raw.customer.id, raw.customer.storeId);
    await completed;
    const model = await finalizeTargetModel(raw);
    const restricted = activeCustomerUseTargets(await readCustomerUseControls(db), { customerId: model.customer.id, storeId: model.customer.storeId });
    return {
      customerId: model.customer.id,
      storeId: model.customer.storeId,
      visits: model.visits.map((visit) => ({ id: visit.id, date: visit.date ?? null, hidden: Boolean(visit.deletedAt) })),
      standaloneCharts: model.standaloneCharts.map((chart) => ({ id: chart.id, date: chart.date ?? chart.createdAt ?? chart.updatedAt ?? null, hidden: Boolean(chart.deletedAt) })),
      generalFields: CUSTOMER_GENERAL_INFORMATION_FIELDS.map(item => ({ ...item,
        targetCount: buildRawGeneralCandidates(model).filter(target => target.field === item.field || target.field === `form.${item.field}`).length })),
      memoCandidates: model.memoCandidates.map(memo => model.headquartersRequestNoteStates?.[memo.recordId] === "source_redacted"
        || model.headquartersRequestNoteStates?.[memo.recordId] === "restricted"
        ? { ...memo, text: "활용 중단 또는 정리된 기록에 연결된 문의입니다. 일반 메모에서 원문을 열 수 없습니다.", useRestricted: true,
          noteState: model.headquartersRequestNoteStates[memo.recordId] }
        : restricted.some(target => target.storeName === memo.storeName
        && target.recordId === memo.recordId && target.field === memo.field) ? { ...memo, text: "활용 중단한 메모입니다. 아래 관리자 별도 열람에서 확인해주세요.", useRestricted: true } : memo),
      requests: requests.map(summarizeCustomerDataRequestRow),
    };
  } catch (error) {
    throw error;
  }
}

export async function previewCustomerDataRequest(db, input = {}, context = {}) {
  const tx = db.transaction(SOURCE_STORES, "readonly");
  const completed = transactionDone(tx);
  try {
    const raw = await readTargetModel(tx, input, context);
    await completed;
    const model = await finalizeTargetModel(raw);
    const scope = normalizeCustomerDataRequestScope(input.scope);
    const targets = await selectTargets(model, scope);
    return await buildCustomerDataRequestPreview({
      customer: model.customer,
      scope,
      targets,
      actor: context.actor,
      deviceId: context.deviceId,
      now: context.now,
    });
  } catch (error) {
    throw error;
  }
}

export async function submitCustomerDataRequest(db, input = {}, context = {}) {
  const requestId = requiredText(input.requestId, "requestId");
  const preview = await validateCustomerDataRequestPreview(input.preview, context);
  const row = await createCustomerDataRequestRow({ requestId, preview, actor: context.actor, deviceId: context.deviceId, now: context.now });
  const existing = await readExistingCustomerDataRequest(db, requestId);
  if (existing && !existing.deletedAt) {
    if (existing.requestHash !== row.requestHash) {
      throw new CustomerDataRequestError(
        CUSTOMER_DATA_REQUEST_ERROR_CODES.REQUEST_REUSED,
        "같은 요청 ID로 다른 고객정보 요청을 접수할 수 없습니다.",
        { requestId },
      );
    }
    return { status: "received", request: summarizeCustomerDataRequestRow(existing), idempotent: true };
  }

  const preflight = await readCurrentPreviewForSubmit(db, preview, context, input.preview?.previewedAt);
  if (preflight.preview.targetHash !== preview.targetHash || preflight.preview.submitToken !== preview.submitToken) {
    throw new CustomerDataRequestError(
      CUSTOMER_DATA_REQUEST_ERROR_CODES.TARGET_STALE,
      "요청 대상이 확인 뒤 변경되었습니다. 대상을 다시 확인해주세요.",
      { expected: preview.targetHash, current: preflight.preview.targetHash },
    );
  }
  const tx = db.transaction([...SOURCE_STORES, STORE_NAMES.customerDataRequests], "readwrite");
  let completedSettled = false;
  const completed = transactionDone(tx).finally(() => { completedSettled = true; });
  try {
    const raw = await readTargetModel(tx, { customerId: preview.customerId, scope: preview.scope }, context);
    const model = rawTargetModel(raw);
    const rawTargets = selectRawTargets(model, preview.scope, { checkMemoHash: false });
    const signature = sourceSignature(raw.customer, preview.scope, rawTargets);
    if (signature !== preflight.signature) {
      throw new CustomerDataRequestError(
        CUSTOMER_DATA_REQUEST_ERROR_CODES.TARGET_STALE,
        "요청 대상이 저장 직전에 변경되었습니다. 대상을 다시 확인해주세요.",
      );
    }
    const store = tx.objectStore(STORE_NAMES.customerDataRequests);
    const currentExisting = await requestToPromise(store.get(requestId));
    if (currentExisting && !currentExisting.deletedAt) {
      if (currentExisting.requestHash !== row.requestHash) {
        throw new CustomerDataRequestError(
          CUSTOMER_DATA_REQUEST_ERROR_CODES.REQUEST_REUSED,
          "같은 요청 ID로 다른 고객정보 요청을 접수할 수 없습니다.",
          { requestId },
        );
      }
      await completed;
      return { status: "received", request: summarizeCustomerDataRequestRow(currentExisting), idempotent: true };
    }
    context.assertCurrent?.();
    store.add(row);
    await completed;
    return { status: "received", request: summarizeCustomerDataRequestRow(row), idempotent: false };
  } catch (error) {
    if (!completedSettled) await abortTransaction(tx).catch(() => undefined);
    throw error;
  }
}

/** PC-local deletion uses the same admission/source checks without requiring a
 * mirrored customer or manufacturing a hub receipt. Recheck under the write lock. */
export async function prepareLocalCustomerDeletionSource(db, request, context) {
  const current = await readCurrentPreviewForSubmit(db, request, context);
  if (current.preview.targetHash !== request.targetHash) throw new CustomerDataRequestError(
    CUSTOMER_DATA_REQUEST_ERROR_CODES.TARGET_STALE, '고객 기록이 확인 뒤 변경되었습니다. 삭제 대상을 다시 확인해주세요.');
  return current.signature;
}
export async function assertLocalCustomerDeletionSource(tx, request, context, signature) {
  const raw = await readTargetModel(tx, { customerId: request.customerId }, context);
  const actual = sourceSignature(raw.customer, request.scope, selectRawTargets(rawTargetModel(raw), request.scope, { checkMemoHash: false }));
  if (actual !== signature) throw new CustomerDataRequestError(CUSTOMER_DATA_REQUEST_ERROR_CODES.TARGET_STALE,
    '삭제 직전에 고객 기록이 변경되었습니다. 기록은 지우지 않았습니다.');
}

async function readExistingCustomerDataRequest(db, requestId) {
  const tx = db.transaction(STORE_NAMES.customerDataRequests, "readonly");
  const completed = transactionDone(tx);
  try {
    const row = await requestToPromise(tx.objectStore(STORE_NAMES.customerDataRequests).get(requestId));
    await completed;
    return row ?? null;
  } catch (error) {
    throw error;
  }
}

export async function listCustomerDataRequests(db, input = {}, context = {}) {
  const tx = db.transaction(STORE_NAMES.customerDataRequests, "readonly");
  const completed = transactionDone(tx);
  try {
    const actor = requireActor(context.actor);
    const deletionsOnly = input.kind === 'all_customer' && Object.keys(input).length === 1;
    const customerId = deletionsOnly ? null : requiredText(input.customerId, "customerId");
    const rows = await requestToPromise(tx.objectStore(STORE_NAMES.customerDataRequests).getAll());
    await completed;
    return rows
      .filter((row) => !row.deletedAt && row.storeId === actor.storeId && (deletionsOnly ? row.scope?.kind === 'all_customer' : row.customerId === customerId))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map(summarizeCustomerDataRequestRow);
  } catch (error) {
    throw error;
  }
}

async function readCurrentPreviewForSubmit(db, preview, context, previewedAt) {
  const tx = db.transaction(SOURCE_STORES, "readonly");
  const completed = transactionDone(tx);
  try {
    const raw = await readTargetModel(tx, { customerId: preview.customerId, scope: preview.scope }, context);
    await completed;
    const model = await finalizeTargetModel(raw);
    const targets = await selectTargets(model, preview.scope);
    const currentPreview = await buildCustomerDataRequestPreview({
      customer: model.customer,
      scope: preview.scope,
      targets,
      actor: context.actor,
      deviceId: context.deviceId,
      now: previewedAt ?? context.now,
    });
    return { preview: currentPreview, signature: sourceSignature(raw.customer, preview.scope, selectRawTargets(rawTargetModel(raw), preview.scope, { checkMemoHash: false })) };
  } catch (error) {
    throw error;
  }
}

async function readTargetModel(tx, input = {}, context = {}) {
  const actor = requireActor(context.actor);
  const customerId = requiredText(input.customerId, "customerId");
  const customerRequest = requestToPromise(tx.objectStore(STORE_NAMES.customers).get(customerId));
  const recordRequests = SOURCE_STORES.slice(1).map((storeName) => requestToPromise(tx.objectStore(storeName).getAll()));
  const [customer, records] = await Promise.all([customerRequest, Promise.all(recordRequests)]);
  if (!customer || customer.deletedAt || customer.storeId !== actor.storeId) {
    throw new CustomerDataRequestError(CUSTOMER_DATA_REQUEST_ERROR_CODES.NOT_FOUND, "현재 매장의 고객을 다시 선택해주세요.", { customerId });
  }
  const [visitsAll, intakesAll, careRecordsAll, chartSessionsAll, returnCheckInsAll, careEpisodesAll,
    sharedNotesAll, sharedNoteEventsAll, salesProposalsAll, salesLedgerEntriesAll, benefitLedgerEntriesAll, bundlePurchasesAll, syncMetaAll] = records;
  const visits = visitsAll.filter((row) => belongs(row, customer.id, actor.storeId));
  const chartSessions = chartSessionsAll.filter((row) => belongs(row, customer.id, actor.storeId));
  const sharedNotes = sharedNotesAll.filter((row) => belongs(row, customer.id, actor.storeId));
  const sharedNoteIds = new Set(sharedNotes.map((row) => row.id));
  const headquartersRequestRevisions = syncMetaAll.filter(row => isCustomerHeadquartersRequestRevision(row, { customerId, storeId: actor.storeId }));
  const headquartersRequestNoteStates = Object.fromEntries(await Promise.all(headquartersRequestRevisions.map(async row =>
    [row.id, await readInternalCustomerHeadquartersRequestNoteStateInTransaction(tx, row)])));
  return {
    customer,
    visits,
    intakes: intakesAll.filter((row) => belongs(row, customer.id, actor.storeId)),
    careRecords: careRecordsAll.filter((row) => belongs(row, customer.id, actor.storeId)),
    chartSessions,
    standaloneCharts: chartSessions.filter((row) => !row.visitId),
    returnCheckIns: returnCheckInsAll.filter((row) => belongs(row, customer.id, actor.storeId)),
    careEpisodes: careEpisodesAll.filter((row) => belongs(row, customer.id, actor.storeId)),
    sharedNotes,
    sharedNoteEvents: sharedNoteEventsAll.filter((row) => row && row.customerId === customer.id && (row.storeId ?? actor.storeId) === actor.storeId && (!row.noteId || sharedNoteIds.has(row.noteId))),
    salesProposals: salesProposalsAll.filter((row) => belongs(row, customer.id, actor.storeId)),
    salesLedgerEntries: salesLedgerEntriesAll.filter((row) => belongs(row, customer.id, actor.storeId)),
    benefitLedgerEntries: benefitLedgerEntriesAll.filter((row) => belongs(row, customer.id, actor.storeId)),
    bundlePurchases: bundlePurchasesAll.filter((row) => belongs(row, customer.id, actor.storeId)),
    headquartersRequestRevisions, headquartersRequestNoteStates,
  };
}

async function finalizeTargetModel(raw) {
  const rawMemoCandidates = await finalizeRawTargets(buildRawMemoCandidates(raw));
  return {
    ...raw,
    rawMemoCandidates,
    memoCandidates: rawMemoCandidates.map((candidate) => ({ ...publicTargetFromRaw(candidate), date: candidate.date, text: candidate.text })),
  };
}

function rawTargetModel(raw) {
  return { ...raw, memoCandidates: buildRawMemoCandidates(raw) };
}

async function selectTargets(model, scope) {
  const sourceModel = model.rawMemoCandidates ? { ...model, memoCandidates: model.rawMemoCandidates } : model;
  return finalizeTargetsForPreview(selectRawTargets(sourceModel, scope), model.customer.storeId);
}

function selectRawTargets(model, scope, options = {}) {
  if (scope.kind === 'all_customer') {
    // Financial originals stay unchanged. Only customer/health originals and
    // their non-financial memo copies belong to this deletion.
    const root = rawTargetFromRecord(STORE_NAMES.customers, model.customer, { kind: 'customer' });
    root.customerId = model.customer.id;
    return [root, ...allDirectTargetsForModel(model), ...model.memoCandidates.filter(target =>
      [STORE_NAMES.careEpisodes, STORE_NAMES.sharedNotes].includes(target.storeName))];
  }
  if (isCustomerGeneralInformationScope(scope)) {
    const selected = customerGeneralInformationFields(scope);
    return buildRawGeneralCandidates(model).filter(target => selected.includes(target.field.replace(/^form\./, "")));
  }
  const memoTargets = selectMemoTargets(model.memoCandidates, scope.memoTargets ?? [], options);
  if (scope.kind === "all_health") {
    return [...allDirectTargetsForModel(model), ...memoTargets];
  }
  const selectedVisits = new Set(scope.visitIds);
  const selectedCharts = new Set(scope.chartSessionIds);
  const knownVisitIds = new Set(model.visits.map((visit) => visit.id));
  const knownStandaloneIds = new Set(model.standaloneCharts.map((chart) => chart.id));
  for (const visitId of selectedVisits) {
    if (!knownVisitIds.has(visitId)) throw new CustomerDataRequestError(CUSTOMER_DATA_REQUEST_ERROR_CODES.NOT_FOUND, "선택한 방문을 현재 고객에게서 찾을 수 없습니다.", { visitId });
  }
  for (const chartSessionId of selectedCharts) {
    if (!knownStandaloneIds.has(chartSessionId)) throw new CustomerDataRequestError(CUSTOMER_DATA_REQUEST_ERROR_CODES.NOT_FOUND, "선택한 독립 차트를 현재 고객에게서 찾을 수 없습니다.", { chartSessionId });
  }
  return [...targetsForModel(model, selectedVisits, selectedCharts), ...memoTargets];
}

function allDirectTargetsForModel(model) {
  const visitById = new Map(model.visits.map((visit) => [visit.id, visit]));
  const targets = [];
  for (const visit of model.visits) targets.push(rawTargetFromRecord(STORE_NAMES.visits, visit, { kind: "visit", visit }));
  for (const intake of model.intakes) targets.push(rawTargetFromRecord(STORE_NAMES.intakes, intake, { kind: "intake", visit: visitById.get(intake.visitId) }));
  for (const record of model.careRecords) targets.push(rawTargetFromRecord(STORE_NAMES.careRecords, record, { kind: "careRecord", visit: visitById.get(record.visitId) }));
  for (const checkIn of model.returnCheckIns) targets.push(rawTargetFromRecord(STORE_NAMES.returnCheckIns, checkIn, { kind: "returnCheckIn", visit: visitById.get(checkIn.visitId) }));
  for (const chart of model.chartSessions) targets.push(rawTargetFromRecord(STORE_NAMES.chartSessions, chart, { kind: "chartSession", visit: visitById.get(chart.visitId), chartScope: chart.visitId ? "visit" : "standalone" }));
  return targets;
}

function targetsForModel(model, visitIds, standaloneChartIds) {
  const visitById = new Map(model.visits.map((visit) => [visit.id, visit]));
  const targets = [];
  for (const visit of model.visits) if (visitIds.has(visit.id)) targets.push(rawTargetFromRecord(STORE_NAMES.visits, visit, { kind: "visit", visit }));
  for (const intake of model.intakes) if (visitIds.has(intake.visitId)) targets.push(rawTargetFromRecord(STORE_NAMES.intakes, intake, { kind: "intake", visit: visitById.get(intake.visitId) }));
  for (const record of model.careRecords) if (visitIds.has(record.visitId)) targets.push(rawTargetFromRecord(STORE_NAMES.careRecords, record, { kind: "careRecord", visit: visitById.get(record.visitId) }));
  for (const checkIn of model.returnCheckIns) if (visitIds.has(checkIn.visitId)) targets.push(rawTargetFromRecord(STORE_NAMES.returnCheckIns, checkIn, { kind: "returnCheckIn", visit: visitById.get(checkIn.visitId) }));
  for (const chart of model.chartSessions) {
    if (chart.visitId && visitIds.has(chart.visitId)) targets.push(rawTargetFromRecord(STORE_NAMES.chartSessions, chart, { kind: "chartSession", visit: visitById.get(chart.visitId), chartScope: "visit" }));
    if (!chart.visitId && standaloneChartIds.has(chart.id)) targets.push(rawTargetFromRecord(STORE_NAMES.chartSessions, chart, { kind: "chartSession", chartScope: "standalone" }));
  }
  return targets;
}

function buildRawGeneralCandidates({ customer, intakes }) {
  const targets = [];
  for (const [storeName, rows] of [[STORE_NAMES.customers, [customer]], [STORE_NAMES.intakes, intakes]]) {
    for (const record of rows) for (const { field, label } of CUSTOMER_GENERAL_INFORMATION_FIELDS) {
      const selectedField = storeName === STORE_NAMES.intakes ? `form.${field}` : field;
      if (!hasCustomerGeneralInformationValue(storeName, record, selectedField)) continue;
      targets.push({ storeName, kind: "generalField", recordId: record.id, customerId: customer.id,
        visitId: record.visitId ?? null, visitDate: null, chartScope: null, field: selectedField, label,
        hidden: Boolean(record.deletedAt), revision: Number(record.revision) || 0,
        hashPayload: customerDataRequestMemoHashPayload(storeName, record, selectedField, { customerStoreId: customer.storeId }) });
    }
  }
  return targets;
}

function buildRawMemoCandidates({ customer, careEpisodes, sharedNotes, sharedNoteEvents, salesProposals, salesLedgerEntries, benefitLedgerEntries, bundlePurchases, headquartersRequestRevisions = [] }) {
  return [
    ...memoCandidatesFromRows(STORE_NAMES.customers, [customer], customer, []),
    ...memoCandidatesFromRows(STORE_NAMES.careEpisodes, careEpisodes, customer, []),
    ...memoCandidatesFromRows(STORE_NAMES.sharedNotes, sharedNotes, customer, sharedNoteEvents),
    ...memoCandidatesFromRows(STORE_NAMES.salesProposals, salesProposals, customer, []),
    ...memoCandidatesFromRows(STORE_NAMES.salesLedgerEntries, salesLedgerEntries, customer, []),
    ...memoCandidatesFromRows(STORE_NAMES.benefitLedgerEntries, benefitLedgerEntries, customer, []),
    ...memoCandidatesFromRows(STORE_NAMES.bundlePurchases, bundlePurchases, customer, []),
    ...memoCandidatesFromRows(STORE_NAMES.syncMeta, headquartersRequestRevisions, customer, []),
  ].sort((a, b) => `${a.date ?? ""}\u0000${a.storeName}\u0000${a.recordId}\u0000${a.field}`.localeCompare(`${b.date ?? ""}\u0000${b.storeName}\u0000${b.recordId}\u0000${b.field}`));
}

function memoCandidatesFromRows(storeName, rows, customer, sharedNoteEvents) {
  const fields = MEMO_FIELDS[storeName] ?? [];
  const eventsByNote = new Map();
  if (storeName === STORE_NAMES.sharedNotes) {
    for (const event of sharedNoteEvents) {
      if (!event.noteId) continue;
      if (!eventsByNote.has(event.noteId)) eventsByNote.set(event.noteId, []);
      eventsByNote.get(event.noteId).push(event);
    }
  }
  const candidates = [];
  for (const row of rows) {
    if (!row || (row.customerId ?? row.id ?? row.activeCustomerId) !== customer.id) continue;
    for (const { field, label } of fields) {
      const text = memoText(customerDataRequestMemoValue(storeName, row, field));
      if (!text) continue;
      const relatedEvents = eventsByNote.get(row.id) ?? [];
      candidates.push({
        storeName,
        kind: "memoField",
        recordId: row.id,
        customerId: customer.id,
        visitId: null,
        visitDate: row.date ?? row.visitDate ?? row.occurredAt ?? row.proposedAt ?? row.createdAt ?? row.updatedAt ?? null,
        chartScope: null,
        field,
        label,
        hidden: Boolean(row.deletedAt),
        revision: storeName === STORE_NAMES.syncMeta ? row.draft.revision : Number.isFinite(Number(row.revision)) ? Number(row.revision) : 0,
        date: row.date ?? row.visitDate ?? row.occurredAt ?? row.proposedAt ?? row.createdAt ?? row.updatedAt ?? row.draft?.savedAt ?? null,
        text,
        hashPayload: customerDataRequestMemoHashPayload(storeName, row, field, { customerStoreId: customer.storeId, relatedEvents }),
      });
    }
  }
  return candidates;
}

function selectMemoTargets(candidates, refs, { checkMemoHash = true } = {}) {
  const byKey = new Map(candidates.map((candidate) => [`${candidate.storeName}:${candidate.recordId}:${candidate.field}`, candidate]));
  return refs.map((ref) => {
    const key = `${ref.storeName}:${ref.recordId}:${ref.field}`;
    const candidate = byKey.get(key);
    if (!candidate) throw new CustomerDataRequestError(CUSTOMER_DATA_REQUEST_ERROR_CODES.NOT_FOUND, "선택한 메모 항목을 찾을 수 없습니다.", { key });
    if (checkMemoHash && ref.hash && ref.hash !== candidate.hash) {
      throw new CustomerDataRequestError(CUSTOMER_DATA_REQUEST_ERROR_CODES.TARGET_STALE, "메모 항목이 확인 뒤 변경되었습니다. 다시 확인해주세요.", { key });
    }
    return candidate;
  });
}

function rawTargetFromRecord(storeName, record, { kind, visit = null, chartScope = null } = {}) {
  return {
    storeName,
    kind,
    recordId: record.id,
    customerId: record.customerId,
    visitId: record.visitId ?? visit?.id ?? null,
    visitDate: visit?.date ?? null,
    chartScope,
    field: null,
    label: null,
    revision: Number.isFinite(Number(record.revision)) ? Number(record.revision) : 0,
    hidden: Boolean(record.deletedAt),
    hashPayload: customerDataRequestRecordHashPayload(storeName, record, { customerStoreId: record.storeId ?? visit?.storeId ?? null }),
  };
}

function publicTargetFromRaw(target) {
  const { hashPayload, text: _text, date: _date, ...publicTarget } = target;
  return { ...publicTarget, hidden: Boolean(target.hidden), hash: target.hash ?? null };
}

async function finalizeRawTarget(target, customerStoreId = null) {
  const hashPayload = target.hashPayload.record
    ? customerDataRequestRecordHashPayload(target.storeName, target.hashPayload.record, { customerStoreId })
    : target.hashPayload;
  return { ...target, hash: await stableHash(hashPayload) };
}

async function finalizeRawTargets(targets, customerStoreId = null) {
  return Promise.all(targets.map(target => finalizeRawTarget(target, customerStoreId)));
}

async function finalizeTargetsForPreview(rawTargets, customerStoreId) {
  return (await finalizeRawTargets(rawTargets, customerStoreId)).map(publicTargetFromRaw);
}

function sourceSignature(customer, scope, rawTargets) {
  return canonicalizeJson({
    customer: { id: customer.id, storeId: customer.storeId, revision: customer.revision ?? 0 },
    scope,
    targets: rawTargets.map((target) => ({
      storeName: target.storeName,
      recordId: target.recordId,
      field: target.field ?? null,
      hashPayload: target.hashPayload,
    })),
  });
}

async function readRequestsForCustomer(tx, customerId, storeId) {
  const rows = await requestToPromise(tx.objectStore(STORE_NAMES.customerDataRequests).getAll());
  return rows
    .filter((row) => !row.deletedAt && row.customerId === customerId && row.storeId === storeId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function memoText(value) {
  if (Array.isArray(value)) return value.map((item) => typeof item === "string" ? item : JSON.stringify(item)).join(" · ").trim();
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value ?? "").trim();
}

function belongs(row, customerId, storeId) {
  return row && (row.customerId ?? row.activeCustomerId) === customerId && (row.storeId ?? storeId) === storeId;
}

function requireActor(actor = null) {
  if (actor?.authenticated !== true || !isStoreManagerActor(actor) || !actor.id || !actor.storeId) {
    throw new CustomerDataRequestError(CUSTOMER_DATA_REQUEST_ERROR_CODES.AUTH_REQUIRED, "현재 매장관리자로 고객정보 요청을 접수해주세요.");
  }
  return { actorId: String(actor.id), storeId: String(actor.storeId) };
}

function requiredText(value, field) {
  const text = String(value ?? "").trim();
  if (!text || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw new CustomerDataRequestError(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, `${field} 값이 필요합니다.`, { field });
  }
  return text;
}
import { readCustomerUseControls } from "./customerDataUseControlDb.js";
import { activeCustomerUseTargets } from "../domain/customerDataUseControl.js";
