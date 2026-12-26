import { makeEntityId, withMeta } from "./clinic.js";
import { shopDateKey } from "../shopDate.js";
import {
  ClinicDataError,
  DATA_ERROR_CODES,
  PROTOTYPE_AUTH_BOUNDARY,
  makeIntentId,
  normalizeActor,
} from "./returnCyclesBenefits.js";

export const PROPOSAL_STATUSES = Object.freeze([
  "draft",
  "presented",
  "selected",
  "deferred",
  "rejected",
]);

export const SALE_RECORD_STATUSES = Object.freeze([
  "posted",
  "reversed",
  "corrected",
]);

export const SALES_AUTH_BOUNDARY = Object.freeze({
  ...PROTOTYPE_AUTH_BOUNDARY,
  aggregateSalesVisibleTo: ["director", "owner", "hq"],
  customerBenefitOperationsVisibleTo: ["therapist", "director", "owner", "hq"],
  paymentProcessingImplemented: false,
});

const MANAGER_ROLES = new Set(["director", "owner", "hq"]);
const DECIDED_PROPOSAL_STATUSES = new Set(["selected", "deferred", "rejected"]);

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

function normalizeMoney(value, field, { allowNegative = false } = {}) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || (!allowNegative && number < 0)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, `${field} 금액이 올바르지 않습니다.`, {
      field,
      value,
    });
  }
  return Math.round(number);
}

function normalizeDate(value, now = new Date()) {
  return isoNow(value ?? now);
}

export function canViewAggregateSales(role) {
  return MANAGER_ROLES.has(String(role ?? "").trim());
}

export function assertSalesManager(actor) {
  return normalizeActor(actor, { managerOnly: true });
}

export function makeProgramSnapshot(program = {}) {
  const id = requiredId(program.id ?? program.programId, "programId");
  const duration = program.duration ?? program.durationSnapshot;
  const sessions = program.sessions ?? program.sessionsSnapshot;
  return {
    programId: id,
    nameSnapshot: String(program.name ?? program.programNameSnapshot ?? program.nameSnapshot ?? id),
    categorySnapshot: String(program.category ?? program.programCategorySnapshot ?? program.categorySnapshot ?? "미분류"),
    durationSnapshot: duration === null || duration === undefined || duration === ""
      ? null
      : Number(duration),
    listPriceSnapshot: normalizeMoney(program.price ?? program.listPriceSnapshot ?? 0, "listPriceSnapshot"),
    sessionsSnapshot: sessions === null || sessions === undefined || sessions === ""
      ? null
      : Number(sessions),
  };
}

export function makeProposalId(intentId) {
  return `PROPOSAL-${makeIntentId(intentId)}`;
}

export function makeSaleRecordId(intentId, suffix = "posted") {
  return `SALE-${makeIntentId(intentId)}-${requiredId(suffix, "saleSuffix")}`;
}

function normalizeProposalCandidate(candidate) {
  const snapshot = candidate?.programSnapshot ?? candidate;
  return {
    ...makeProgramSnapshot(snapshot),
    rank: candidate?.rank === undefined ? null : Number(candidate.rank),
    reason: String(candidate?.reason ?? ""),
    concernTags: Array.isArray(candidate?.concernTags) ? candidate.concernTags.map(String) : [],
    goalTags: Array.isArray(candidate?.goalTags) ? candidate.goalTags.map(String) : [],
  };
}

export function makeSalesProposal(input = {}, {
  existingProposal = null,
  now = new Date(),
  deviceId,
} = {}) {
  const normalizedActor = normalizeActor(input.actor);
  const intentId = makeIntentId(
    input.intentId
    ?? existingProposal?.intentId
    ?? makeEntityId("SALES-PROPOSAL", typeof now === "string" ? new Date(now) : now),
  );
  const status = String(input.status ?? existingProposal?.status ?? "draft");
  if (!PROPOSAL_STATUSES.includes(status)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "지원하지 않는 제안 상태입니다.", { status });
  }
  const iso = isoNow(now);
  const decidedAt = DECIDED_PROPOSAL_STATUSES.has(status)
    ? normalizeDate(input.decidedAt ?? existingProposal?.decidedAt ?? now, now)
    : null;
  const candidates = (input.candidates ?? existingProposal?.candidates ?? []).map(normalizeProposalCandidate);
  const programId = String(
    input.programId
    ?? existingProposal?.programId
    ?? input.selectedProgramIds?.[0]
    ?? candidates[0]?.programId
    ?? "",
  );
  const primaryProgram = programId ? makeProgramSnapshot({
    ...(input.programSnapshot ?? existingProposal?.programSnapshot ?? candidates[0] ?? {}),
    ...input,
    programId,
  }) : null;
  const responsibleStaffId = String(
    input.responsibleStaffId
    ?? existingProposal?.responsibleStaffId
    ?? input.salesStaffId
    ?? normalizedActor.id
    ?? "",
  ).trim() || null;

  return withMeta({
    ...existingProposal,
    id: existingProposal?.id ?? input.id ?? makeProposalId(intentId),
    intentId,
    storeId: input.storeId ?? existingProposal?.storeId ?? input.actor?.storeId ?? null,
    customerId: requiredId(input.customerId ?? existingProposal?.customerId, "customerId"),
    visitId: input.visitId ?? existingProposal?.visitId ?? null,
    episodeId: input.episodeId ?? existingProposal?.episodeId ?? null,
    concernTags: Array.isArray(input.concernTags ?? existingProposal?.concernTags)
      ? (input.concernTags ?? existingProposal.concernTags).map(String)
      : [],
    goalTags: Array.isArray(input.goalTags ?? existingProposal?.goalTags)
      ? (input.goalTags ?? existingProposal.goalTags).map(String)
      : [],
    candidates,
    selectedProgramIds: Array.isArray(input.selectedProgramIds ?? existingProposal?.selectedProgramIds)
      ? (input.selectedProgramIds ?? existingProposal.selectedProgramIds).map(String)
      : [],
    programId,
    programNameSnapshot: primaryProgram?.nameSnapshot ?? existingProposal?.programNameSnapshot ?? "",
    programCategorySnapshot: primaryProgram?.categorySnapshot ?? existingProposal?.programCategorySnapshot ?? "",
    durationSnapshot: primaryProgram?.durationSnapshot ?? existingProposal?.durationSnapshot ?? null,
    listPriceSnapshot: primaryProgram?.listPriceSnapshot ?? existingProposal?.listPriceSnapshot ?? 0,
    sessionsSnapshot: primaryProgram?.sessionsSnapshot ?? existingProposal?.sessionsSnapshot ?? null,
    status,
    decisionReason: String(input.decisionReason ?? existingProposal?.decisionReason ?? ""),
    proposedAt: normalizeDate(input.proposedAt ?? existingProposal?.proposedAt ?? now, now),
    decidedAt,
    responsibleStaffId,
    salesStaffId: responsibleStaffId,
    careStaffId: responsibleStaffId,
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
    authorizationSource: normalizedActor.authorizationSource,
  }, {
    now: iso,
    deviceId,
    revision: (Number(existingProposal?.revision) || 0) + 1,
  });
}

/**
 * v1 storage canonical model.
 *
 * IndexedDB persists one immutable-ish internal sales ledger event per row in
 * STORE_NAMES.salesLedgerEntries. Corrections/cancellations/restores are linked
 * through originalEntryId instead of editing or deleting a posted row.
 */
export function makeSalesLedgerEntry(input = {}, {
  existingEntry = null,
  now = new Date(),
  deviceId,
} = {}) {
  const normalizedActor = normalizeActor(input.actor);
  const intentId = makeIntentId(
    input.intentId
    ?? existingEntry?.intentId
    ?? makeEntityId("SALES-LEDGER", typeof now === "string" ? new Date(now) : now),
  );
  const program = makeProgramSnapshot(input.programSnapshot ?? input);
  const action = String(input.action ?? existingEntry?.action ?? "post");
  if (!["post", "cancel", "correct", "restore"].includes(action)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "지원하지 않는 내부 판매 원장 동작입니다.", { action });
  }
  const listPrice = normalizeMoney(input.listPrice ?? program.listPriceSnapshot, "listPrice");
  const internalSaleAmount = normalizeMoney(input.internalSaleAmount ?? input.saleAmount ?? listPrice, "internalSaleAmount");
  const discountAmount = normalizeMoney(input.discountAmount, "discountAmount");
  const mileageAmount = normalizeMoney(input.mileageAmount, "mileageAmount");
  const serviceAmount = normalizeMoney(input.serviceAmount, "serviceAmount");
  const consumptionValue = normalizeMoney(input.consumptionValue ?? input.careConsumptionValue ?? 0, "consumptionValue");
  const occurredAt = normalizeDate(input.occurredAt ?? existingEntry?.occurredAt ?? now, now);
  const responsibleStaffId = String(
    existingEntry?.responsibleStaffId
    ?? input.responsibleStaffId
    ?? input.salesStaffId
    ?? input.careStaffId
    ?? normalizedActor.id
    ?? "",
  ).trim() || null;

  return withMeta({
    ...existingEntry,
    id: existingEntry?.id ?? input.id ?? `SALES-LEDGER-${intentId}`,
    intentId,
    action,
    storeId: input.storeId ?? existingEntry?.storeId ?? input.actor?.storeId ?? null,
    customerId: requiredId(input.customerId ?? existingEntry?.customerId, "customerId"),
    visitId: input.visitId ?? existingEntry?.visitId ?? null,
    episodeId: input.episodeId ?? existingEntry?.episodeId ?? null,
    proposalId: input.proposalId ?? existingEntry?.proposalId ?? null,
    originalEntryId: input.originalEntryId ?? existingEntry?.originalEntryId ?? null,
    ...program,
    programId: program.programId,
    listPrice,
    internalSaleAmount,
    discountAmount,
    mileageAmount,
    serviceAmount,
    consumptionValue,
    quantity: Number(input.quantity ?? existingEntry?.quantity ?? 1),
    occurredAt,
    saleDate: shopDateKey(input.saleDate ?? existingEntry?.saleDate ?? occurredAt),
    responsibleStaffId,
    salesStaffId: responsibleStaffId,
    careStaffId: responsibleStaffId,
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
    authorizationSource: normalizedActor.authorizationSource,
    reasonCode: String(input.reasonCode ?? existingEntry?.reasonCode ?? ""),
    reasonNote: String(input.reasonNote ?? existingEntry?.reasonNote ?? ""),
    note: String(input.note ?? existingEntry?.note ?? ""),
  }, {
    now,
    deviceId,
    revision: (Number(existingEntry?.revision) || 0) + 1,
  });
}

function normalizeSaleLine(line = {}, index = 0) {
  const snapshot = line.programSnapshot ?? line;
  const program = makeProgramSnapshot(snapshot);
  const quantity = Number(line.quantity ?? 1);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "판매 수량은 0보다 커야 합니다.", {
      field: `lines.${index}.quantity`,
    });
  }
  const listPrice = normalizeMoney(line.listPrice ?? program.listPriceSnapshot, `lines.${index}.listPrice`);
  const internalSaleAmount = normalizeMoney(line.internalSaleAmount ?? line.saleAmount ?? listPrice * quantity, `lines.${index}.internalSaleAmount`);
  const discountAmount = normalizeMoney(line.discountAmount, `lines.${index}.discountAmount`);
  const mileageAmount = normalizeMoney(line.mileageAmount, `lines.${index}.mileageAmount`);
  const serviceAmount = normalizeMoney(line.serviceAmount, `lines.${index}.serviceAmount`);
  const consumptionValue = normalizeMoney(line.consumptionValue ?? line.careConsumptionValue ?? 0, `lines.${index}.consumptionValue`);
  return {
    ...program,
    lineId: String(line.lineId ?? `${program.programId}-${index + 1}`),
    quantity,
    listPrice,
    internalSaleAmount,
    discountAmount,
    mileageAmount,
    serviceAmount,
    consumptionValue,
    proposalId: line.proposalId ?? null,
    benefitAccountId: line.benefitAccountId ?? null,
    note: String(line.note ?? ""),
  };
}

function summarizeLines(lines = []) {
  return lines.reduce((totals, line) => ({
    listPriceTotal: totals.listPriceTotal + line.listPrice * line.quantity,
    internalSaleAmountTotal: totals.internalSaleAmountTotal + line.internalSaleAmount,
    discountTotal: totals.discountTotal + line.discountAmount,
    mileageTotal: totals.mileageTotal + line.mileageAmount,
    serviceTotal: totals.serviceTotal + line.serviceAmount,
    consumptionValueTotal: totals.consumptionValueTotal + line.consumptionValue,
  }), {
    listPriceTotal: 0,
    internalSaleAmountTotal: 0,
    discountTotal: 0,
    mileageTotal: 0,
    serviceTotal: 0,
    consumptionValueTotal: 0,
  });
}

function getSaleLines(record = {}) {
  if (Array.isArray(record.lines) && record.lines.length > 0) return record.lines;
  if (!record.programId && !record.programSnapshot?.programId) return [];
  return [{
    programId: String(record.programId ?? record.programSnapshot?.programId),
    nameSnapshot: record.nameSnapshot ?? record.programSnapshot?.nameSnapshot ?? record.programSnapshot?.name ?? record.programId,
    categorySnapshot: record.categorySnapshot ?? record.programSnapshot?.categorySnapshot ?? record.programSnapshot?.category ?? "미분류",
    durationSnapshot: record.durationSnapshot ?? record.programSnapshot?.durationSnapshot ?? record.programSnapshot?.duration ?? null,
    quantity: Number(record.quantity ?? 1),
    listPrice: Number(record.listPrice ?? record.listPriceSnapshot ?? record.programSnapshot?.listPriceSnapshot ?? record.programSnapshot?.price ?? 0),
    internalSaleAmount: Number(record.internalSaleAmount ?? 0),
    discountAmount: Number(record.discountAmount ?? 0),
    mileageAmount: Number(record.mileageAmount ?? 0),
    serviceAmount: Number(record.serviceAmount ?? 0),
    consumptionValue: Number(record.consumptionValue ?? record.careConsumptionValue ?? 0),
    proposalId: record.proposalId ?? null,
    benefitAccountId: record.benefitAccountId ?? null,
    note: record.note ?? "",
  }];
}

/**
 * Compatibility helper for a future multi-line sale document shape.
 *
 * The current MVP does not persist this object directly; clinicDb v5 writes the
 * flatter makeSalesLedgerEntry shape above. Aggregators intentionally accept
 * both shapes so tests and later UI work can migrate without mixing storage
 * contracts.
 */
export function makeSaleRecord(input = {}, {
  existingRecord = null,
  now = new Date(),
  deviceId,
} = {}) {
  const normalizedActor = normalizeActor(input.actor);
  const intentId = makeIntentId(
    input.intentId
    ?? existingRecord?.intentId
    ?? makeEntityId("SALE", typeof now === "string" ? new Date(now) : now),
  );
  const status = String(input.status ?? existingRecord?.status ?? "posted");
  if (!SALE_RECORD_STATUSES.includes(status)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "지원하지 않는 판매 기록 상태입니다.", { status });
  }
  const lines = (input.lines ?? existingRecord?.lines ?? []).map(normalizeSaleLine);
  if (lines.length === 0) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "판매 기록에는 한 개 이상의 프로그램 행이 필요합니다.", { field: "lines" });
  }
  const occurredAt = normalizeDate(input.occurredAt ?? existingRecord?.occurredAt ?? now, now);
  const id = existingRecord?.id ?? input.id ?? makeSaleRecordId(intentId, status);

  return withMeta({
    ...existingRecord,
    id,
    intentId,
    customerId: requiredId(input.customerId ?? existingRecord?.customerId, "customerId"),
    visitId: input.visitId ?? existingRecord?.visitId ?? null,
    episodeId: input.episodeId ?? existingRecord?.episodeId ?? null,
    proposalId: input.proposalId ?? existingRecord?.proposalId ?? null,
    status,
    originalRecordId: input.originalRecordId ?? existingRecord?.originalRecordId ?? null,
    correctionReason: String(input.correctionReason ?? existingRecord?.correctionReason ?? ""),
    occurredAt,
    saleDate: shopDateKey(input.saleDate ?? existingRecord?.saleDate ?? occurredAt),
    salesStaffId: String(input.salesStaffId ?? existingRecord?.salesStaffId ?? normalizedActor.id),
    careStaffId: input.careStaffId ?? existingRecord?.careStaffId ?? null,
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
    authorizationSource: normalizedActor.authorizationSource,
    note: String(input.note ?? existingRecord?.note ?? ""),
    lines,
    totals: summarizeLines(lines),
  }, {
    now,
    deviceId,
    revision: (Number(existingRecord?.revision) || 0) + 1,
  });
}

export function makeSaleReversalRecord(originalRecord, input = {}, options = {}) {
  if (!originalRecord || originalRecord.deletedAt) {
    throw new ClinicDataError(DATA_ERROR_CODES.NOT_FOUND, "취소할 판매 기록을 찾을 수 없습니다.");
  }
  return makeSaleRecord({
    ...input,
    customerId: originalRecord.customerId,
    visitId: input.visitId ?? originalRecord.visitId,
    episodeId: input.episodeId ?? originalRecord.episodeId,
    proposalId: input.proposalId ?? originalRecord.proposalId,
    status: "reversed",
    originalRecordId: originalRecord.id,
    salesStaffId: input.salesStaffId ?? originalRecord.salesStaffId,
    careStaffId: input.careStaffId ?? originalRecord.careStaffId,
    correctionReason: input.correctionReason ?? input.reasonNote ?? "posted reversal",
    lines: originalRecord.lines,
  }, options);
}

export function makeSaleCorrectionRecord(originalRecord, input = {}, options = {}) {
  if (!originalRecord || originalRecord.deletedAt) {
    throw new ClinicDataError(DATA_ERROR_CODES.NOT_FOUND, "정정할 판매 기록을 찾을 수 없습니다.");
  }
  return makeSaleRecord({
    ...input,
    customerId: originalRecord.customerId,
    visitId: input.visitId ?? originalRecord.visitId,
    episodeId: input.episodeId ?? originalRecord.episodeId,
    proposalId: input.proposalId ?? originalRecord.proposalId,
    status: "corrected",
    originalRecordId: originalRecord.id,
    salesStaffId: input.salesStaffId ?? originalRecord.salesStaffId,
    careStaffId: input.careStaffId ?? originalRecord.careStaffId,
    correctionReason: input.correctionReason ?? input.reasonNote ?? "posted correction",
    lines: input.lines,
  }, options);
}

function recordOriginalId(record = {}) {
  return record.originalRecordId ?? record.originalEntryId ?? null;
}

export function getSaleBusinessDate(record = {}, records = []) {
  const byId = records instanceof Map
    ? records
    : new Map(records.filter((entry) => entry?.id).map((entry) => [String(entry.id), entry]));
  let root = record;
  const seen = new Set();
  while (root && recordOriginalId(root) && byId.has(String(recordOriginalId(root))) && !seen.has(String(root.id))) {
    seen.add(String(root.id));
    root = byId.get(String(recordOriginalId(root)));
  }
  const sourceDate = root?.saleDate
    ?? root?.occurredAt
    ?? root?.createdAt
    ?? record?.saleDate
    ?? record?.occurredAt
    ?? record?.createdAt;
  return sourceDate ? shopDateKey(sourceDate) : "";
}

function isCorrectionRecord(record = {}) {
  return record.status === "corrected" || record.action === "correct";
}

function isReversalRecord(record = {}) {
  return record.status === "reversed" || record.action === "cancel";
}

function saleRecordSortKey(record = {}) {
  return [
    String(record.occurredAt ?? record.saleDate ?? record.updatedAt ?? record.createdAt ?? ""),
    String(record.updatedAt ?? record.createdAt ?? ""),
    String(record.id ?? ""),
  ].join("|");
}

function getSaleChainRootId(record, byId) {
  let current = record;
  const seen = new Set();
  while (current && recordOriginalId(current) && byId.has(recordOriginalId(current)) && !seen.has(current.id)) {
    seen.add(current.id);
    current = byId.get(recordOriginalId(current));
  }
  return String(current?.id ?? record?.id ?? "");
}

function isCurrentActiveSaleRecord(record = {}) {
  if (!record || record.deletedAt) return false;
  if (isReversalRecord(record)) return false;
  return record.action === "post"
    || record.action === "correct"
    || record.action === "restore"
    || record.status === "posted"
    || record.status === "corrected"
    || (!record.action && !record.status);
}

export function getCurrentSaleRecords(records = []) {
  const activeRecords = records.filter((record) => record && !record.deletedAt && record.id);
  const byId = new Map(activeRecords.map((record) => [String(record.id), record]));
  const childIds = new Set(activeRecords
    .map((record) => recordOriginalId(record))
    .filter((id) => id && byId.has(String(id)))
    .map(String));
  const leavesByRoot = new Map();
  activeRecords
    .filter((record) => !childIds.has(String(record.id)))
    .forEach((record) => {
      const rootId = getSaleChainRootId(record, byId);
      const current = leavesByRoot.get(rootId);
      if (!current || saleRecordSortKey(record).localeCompare(saleRecordSortKey(current)) > 0) {
        leavesByRoot.set(rootId, record);
      }
    });
  return [...leavesByRoot.values()]
    .sort((a, b) => saleRecordSortKey(b).localeCompare(saleRecordSortKey(a)));
}

export function getActiveSaleRecords(records = []) {
  return getCurrentSaleRecords(records).filter(isCurrentActiveSaleRecord);
}

export function getRestorableSaleRecords(records = []) {
  return getCurrentSaleRecords(records).filter((record) => record?.action === "cancel");
}

export function summarizeSalesBasis(records = []) {
  const activeRecords = getActiveSaleRecords(records);
  return activeRecords.reduce((summary, record) => {
    const totals = record.totals ?? summarizeLines(getSaleLines(record));
    summary.recordCount += 1;
    summary.customerIds.add(record.customerId);
    summary.internalSaleAmount += totals.internalSaleAmountTotal;
    summary.listPriceAmount += totals.listPriceTotal;
    summary.discountAmount += totals.discountTotal;
    summary.mileageAmount += totals.mileageTotal;
    summary.serviceAmount += totals.serviceTotal;
    return summary;
  }, {
    basis: "manual_internal_sales",
    recordCount: 0,
    customerIds: new Set(),
    internalSaleAmount: 0,
    listPriceAmount: 0,
    discountAmount: 0,
    mileageAmount: 0,
    serviceAmount: 0,
  });
}

export function summarizeCareConsumption(records = []) {
  const activeRecords = getActiveSaleRecords(records);
  return activeRecords.reduce((summary, record) => {
    const totals = record.totals ?? summarizeLines(getSaleLines(record));
    summary.recordCount += 1;
    summary.customerIds.add(record.customerId);
    summary.careConsumptionValue += totals.consumptionValueTotal;
    return summary;
  }, {
    basis: "care_consumption_value",
    recordCount: 0,
    customerIds: new Set(),
    careConsumptionValue: 0,
  });
}

function dateValue(value) {
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function hasReturnVisitWithin(customerId, startDate, visits = [], days = 90) {
  const start = dateValue(startDate);
  if (start === null) return false;
  const max = start + days * 24 * 60 * 60 * 1000;
  return visits.some((visit) => {
    if (String(visit?.customerId) !== String(customerId) || visit.deletedAt) return false;
    const value = dateValue(visit.date ?? visit.createdAt);
    return value !== null && value > start && value <= max;
  });
}

function hasFollowupProgramSaleWithin(records = [], sourceRecord = {}, sourceLine = {}, days = 90, allRecords = records) {
  const customerId = String(sourceRecord.customerId ?? "");
  const programId = String(sourceLine.programId ?? "");
  if (!customerId || !programId) return false;
  const start = dateValue(getSaleBusinessDate(sourceRecord, allRecords));
  if (start === null) return false;
  const max = start + days * 24 * 60 * 60 * 1000;
  return records.some((candidate) => {
    if (!candidate || candidate === sourceRecord || String(candidate.customerId) !== customerId) return false;
    const value = dateValue(getSaleBusinessDate(candidate, allRecords));
    if (value === null || value <= start || value > max) return false;
    return getSaleLines(candidate).some((line) => String(line.programId ?? "") === programId);
  });
}

function isWithinCohort(value, startDate = null, endDate = null) {
  const key = shopDateKey(value);
  if (!key) return !startDate && !endDate;
  if (startDate && key < startDate) return false;
  if (endDate && key > endDate) return false;
  return true;
}

function saleMatchesCategory(record, category = null) {
  if (!category) return true;
  return getSaleLines(record).some((line) => String(line.categorySnapshot ?? "") === String(category));
}

function proposalMatchesCategory(proposal, category = null) {
  if (!category) return true;
  const candidates = Array.isArray(proposal?.candidates) ? proposal.candidates : [];
  if (candidates.some((candidate) => String(candidate.categorySnapshot ?? "") === String(category))) return true;
  return String(proposal?.categorySnapshot ?? proposal?.programCategorySnapshot ?? "") === String(category);
}

export function buildSalesKpis({
  proposals = [],
  saleRecords = [],
  visits = [],
  returnWindowDays = 90,
  sampleThreshold = 10,
  cohortStartDate = null,
  cohortEndDate = null,
  category = null,
} = {}) {
  const decisionBase = proposals.filter((proposal) => (
    !proposal.deletedAt
    && proposal.status !== "draft"
    && isWithinCohort(proposal.proposedAt ?? proposal.createdAt, cohortStartDate, cohortEndDate)
    && proposalMatchesCategory(proposal, category)
  ));
  const selected = decisionBase.filter((proposal) => proposal.status === "selected");
  const activeRecords = getActiveSaleRecords(saleRecords);
  const cohortRecords = activeRecords.filter((record) => (
    isWithinCohort(getSaleBusinessDate(record, saleRecords), cohortStartDate, cohortEndDate)
    && saleMatchesCategory(record, category)
  ));
  const salesBasis = summarizeSalesBasis(cohortRecords);
  const consumptionBasis = summarizeCareConsumption(cohortRecords);

  const byProgram = new Map();
  cohortRecords.forEach((record) => {
    getSaleLines(record).forEach((line) => {
      const id = String(line.programId);
      const row = byProgram.get(id) ?? {
        programId: id,
        name: line.nameSnapshot,
        category: line.categorySnapshot,
        customerIds: new Set(),
        saleRecordCount: 0,
        internalSaleAmount: 0,
        careConsumptionValue: 0,
        listPriceAmount: 0,
        discountAmount: 0,
        mileageAmount: 0,
        serviceAmount: 0,
        returnVisitCustomerIds: new Set(),
        reRegistrationCustomerIds: new Set(),
      };
      row.customerIds.add(record.customerId);
      row.saleRecordCount += 1;
      row.internalSaleAmount += line.internalSaleAmount;
      row.careConsumptionValue += line.consumptionValue;
      row.listPriceAmount += line.listPrice * line.quantity;
      row.discountAmount += line.discountAmount;
      row.mileageAmount += line.mileageAmount;
      row.serviceAmount += line.serviceAmount;
      if (hasReturnVisitWithin(record.customerId, getSaleBusinessDate(record, saleRecords), visits, returnWindowDays)) {
        row.returnVisitCustomerIds.add(record.customerId);
      }
      if (hasFollowupProgramSaleWithin(activeRecords, record, line, returnWindowDays, saleRecords)) {
        row.reRegistrationCustomerIds.add(record.customerId);
      }
      byProgram.set(id, row);
    });
  });

  const programRows = [...byProgram.values()].map((row) => {
    const customerCount = row.customerIds.size;
    const benefitTotal = row.discountAmount + row.mileageAmount + row.serviceAmount;
    return {
      programId: row.programId,
      name: row.name,
      category: row.category,
      customerCount,
      saleRecordCount: row.saleRecordCount,
      internalSaleAmount: row.internalSaleAmount,
      careConsumptionValue: row.careConsumptionValue,
      averageInputAmount: customerCount ? Math.round(row.internalSaleAmount / customerCount) : 0,
      discountRatio: row.listPriceAmount ? row.discountAmount / row.listPriceAmount : 0,
      mileageRatio: row.listPriceAmount ? row.mileageAmount / row.listPriceAmount : 0,
      serviceRatio: row.listPriceAmount ? row.serviceAmount / row.listPriceAmount : 0,
      totalBenefitRatio: row.listPriceAmount ? benefitTotal / row.listPriceAmount : 0,
      returnVisitRate90: customerCount ? row.returnVisitCustomerIds.size / customerCount : 0,
      reRegistrationRate90: customerCount ? row.reRegistrationCustomerIds.size / customerCount : 0,
      insufficientSample: customerCount < sampleThreshold,
    };
  }).sort((a, b) => b.internalSaleAmount - a.internalSaleAmount);

  const returnCustomerIds = new Set(cohortRecords
    .filter((record) => hasReturnVisitWithin(record.customerId, getSaleBusinessDate(record, saleRecords), visits, returnWindowDays))
    .map((record) => record.customerId));
  const reRegisteredCustomerIds = new Set();
  cohortRecords.forEach((record) => {
    getSaleLines(record).forEach((line) => {
      if (hasFollowupProgramSaleWithin(activeRecords, record, line, returnWindowDays, saleRecords)) {
        reRegisteredCustomerIds.add(record.customerId);
      }
    });
  });

  return {
    authorizationBoundary: SALES_AUTH_BOUNDARY,
    returnWindowDays,
    sampleThreshold,
    cohort: { startDate: cohortStartDate, endDate: cohortEndDate, category },
    proposalSelectionConversion: {
      selectedCount: selected.length,
      decisionCount: decisionBase.length,
      rate: decisionBase.length ? selected.length / decisionBase.length : 0,
      insufficientSample: decisionBase.length < sampleThreshold,
    },
    returnVisit: {
      customerCount: salesBasis.customerIds.size,
      returnCustomerCount: returnCustomerIds.size,
      rate: salesBasis.customerIds.size ? returnCustomerIds.size / salesBasis.customerIds.size : 0,
      insufficientSample: salesBasis.customerIds.size < sampleThreshold,
    },
    reRegistration: {
      customerCount: salesBasis.customerIds.size,
      reRegisteredCustomerCount: reRegisteredCustomerIds.size,
      rate: salesBasis.customerIds.size ? reRegisteredCustomerIds.size / salesBasis.customerIds.size : 0,
      insufficientSample: salesBasis.customerIds.size < sampleThreshold,
    },
    salesBasis: {
      ...salesBasis,
      customerIds: [...salesBasis.customerIds],
    },
    careConsumptionBasis: {
      ...consumptionBasis,
      customerIds: [...consumptionBasis.customerIds],
    },
    programs: programRows,
  };
}
