import { normalizeVoiceSummaryRefs } from "./voiceRecording.js";
import { assertChartDocument } from './chartDocuments.js';
import { validAppointmentVisitLink, sameAppointmentVisitLink } from './appointmentVisit.js';

export const CUSTOMER_WORKSPACE_STORE_NAME = "customerWorkspaces";
import { CUSTOMER_WORKSPACE_VERSION } from "./customerWorkspaceVersion.js";
export { CUSTOMER_WORKSPACE_VERSION };
export const SYNTHETIC_CUSTOMER_ID_PREFIX = "BC-SYNTH-";

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SYNTHETIC_CUSTOMER_ID_PATTERN = /^BC-SYNTH-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LEGACY_CUSTOMER_ID_PATTERN = /^BC-[0-9]{6}-[A-Za-z0-9-]{1,80}$/;
const ENROLLMENT_FIELDS = Object.freeze(["kind", "version", "actorId", "deviceId", "confirmedAt", "sourceCustomerId"]);
const ISO_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-](\d{2}):(\d{2}))$/;
const COLLECTION_NAMES = Object.freeze([
  "visits",
  "intakes",
  "careRecords",
  "chartSessions",
  "careEpisodes",
  "careEpisodeEvents",
  "returnCheckIns",
  "sharedNotes",
  "sharedNoteEvents",
  "events",
]);
const ROOT_FIELDS = new Set([
  "id",
  "customerId",
  "synthetic",
  "storeId",
  "schemaVersion",
  "workspaceVersion",
  "customer",
  "visits",
  "intakes",
  "careRecords",
  "chartSessions",
  "careEpisodes",
  "careEpisodeEvents",
  "returnCheckIns",
  "sharedNotes",
  "sharedNoteEvents",
  "events",
  "createdAt",
  "updatedAt",
  "metadata",
]);
const COMPLETED_STATUSES = new Set(["complete", "completed"]);
const DRAFT_STATUSES = new Set(["draft"]);
const RESPONSIBILITY_FIELDS = Object.freeze(["responsibleStaffId", "therapistId"]);
const FORBIDDEN_CARE_AUDIO_FIELDS = new Set([
  "recording", "recordings", "segment", "segments", "rawTranscript", "summaryDraft",
  "audio", "audioBytes", "audioChunks", "chunks", "path", "filePath",
]);

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function addIssue(issues, code, field, message) {
  issues.push({ code, field, message });
}

function text(value) {
  return String(value ?? "").trim();
}

function isSyntheticCustomerId(value) {
  return SYNTHETIC_CUSTOMER_ID_PATTERN.test(text(value));
}

function isEnrollmentIdentity(value) {
  return typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 128;
}

function isEnrollmentTimestamp(value) {
  if (typeof value !== "string") return false;
  const match = ISO_TIMESTAMP_PATTERN.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [, year, month, day, hour, minute, second, offsetHour, offsetMinute] = match.map((part, index) => index === 0 ? part : Number(part ?? 0));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
    && hour <= 23 && minute <= 59 && second <= 59 && offsetHour <= 23 && offsetMinute <= 59;
}

// A synthetic flag alone must never enroll an ordinary/seed customer. Existing
// UUID trials retain their original contract; legacy identities need the explicit
// on-device confirmation marker, without renaming the customer or its children.
export function isSyncEligibleCustomer(customer) {
  if (!isPlainObject(customer) || customer.synthetic !== true || typeof customer.id !== "string") return false;
  if (customer.id !== customer.id.trim()) return false;
  if (isSyntheticCustomerId(customer.id)) return true;
  if (!LEGACY_CUSTOMER_ID_PATTERN.test(customer.id) || customer.syncScope !== CUSTOMER_WORKSPACE_STORE_NAME) return false;
  const enrollment = customer.syncEnrollment;
  return isPlainObject(enrollment)
    && Object.keys(enrollment).length === ENROLLMENT_FIELDS.length
    && ENROLLMENT_FIELDS.every((field) => Object.prototype.hasOwnProperty.call(enrollment, field))
    && enrollment.kind === "confirmed-demo"
    && enrollment.version === 1
    && isEnrollmentIdentity(enrollment.actorId)
    && isEnrollmentIdentity(enrollment.deviceId)
    && isEnrollmentTimestamp(enrollment.confirmedAt)
    && enrollment.sourceCustomerId === customer.id;
}

export function createSyntheticCustomerWorkspaceId(cryptoImpl = globalThis.crypto) {
  let id = typeof cryptoImpl?.randomUUID === "function"
    ? cryptoImpl.randomUUID()
    : null;
  if (!id && typeof cryptoImpl?.getRandomValues === "function") {
    const bytes = cryptoImpl.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  if (!id) {
    const hex = () => Math.floor(Math.random() * 16).toString(16);
    id = `${Array.from({ length: 8 }, hex).join("")}-${Array.from({ length: 4 }, hex).join("")}-4${Array.from({ length: 3 }, hex).join("")}-8${Array.from({ length: 3 }, hex).join("")}-${Array.from({ length: 12 }, hex).join("")}`;
  }
  if (!id || !UUID_V4_PATTERN.test(id)) {
    throw new Error("UUID v4를 만들 수 없습니다.");
  }
  return `${SYNTHETIC_CUSTOMER_ID_PREFIX}${id}`;
}

function validateRoot(payload, issues) {
  if (!isPlainObject(payload)) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "payload", "고객 작업공간 payload는 객체여야 합니다.");
    return false;
  }
  for (const field of Object.keys(payload)) {
    if (!ROOT_FIELDS.has(field)) {
      addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", field, `허용되지 않은 고객 작업공간 필드입니다: ${field}`);
    }
  }
  if (payload.synthetic !== true) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "synthetic", "합성 고객 작업공간만 동기화할 수 있습니다.");
  }
  if (!isSyncEligibleCustomer(payload.customer)) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "customer", "새 합성 고객 또는 직원이 명시적으로 확인한 기존 테스트 고객만 동기화할 수 있습니다.");
  }
  if (text(payload.customerId) !== text(payload.id)) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "customerId", "customerId와 작업공간 id가 일치해야 합니다.");
  }
  if (!text(payload.storeId)) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "storeId", "storeId가 필요합니다.");
  }
  if ((payload.schemaVersion ?? payload.workspaceVersion) !== CUSTOMER_WORKSPACE_VERSION) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "schemaVersion", "고객 작업공간 schemaVersion 1이 필요합니다.");
  }
  if (!isPlainObject(payload.customer)) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "customer", "customer 루트가 필요합니다.");
  }
  for (const collectionName of COLLECTION_NAMES.filter((name) => name !== "events")) {
    if (!Object.prototype.hasOwnProperty.call(payload, collectionName)) {
      addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", collectionName, `${collectionName} 배열이 필요합니다.`);
    }
  }
  return true;
}

function validateCustomerRoot(payload, issues) {
  const customer = payload.customer;
  if (!isPlainObject(customer)) return;
  if (text(customer.id) !== text(payload.id)) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "customer.id", "customer.id와 작업공간 id가 일치해야 합니다.");
  }
  if (customer.synthetic !== true) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "customer.synthetic", "customer.synthetic은 true여야 합니다.");
  }
  if (text(customer.storeId || payload.storeId) !== text(payload.storeId)) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", "customer.storeId", "customer.storeId와 작업공간 storeId가 일치해야 합니다.");
  }
}

function validateCollection(payload, collectionName, issues) {
  const value = payload[collectionName] ?? [];
  if (!Array.isArray(value)) {
    addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", collectionName, `${collectionName}은 배열이어야 합니다.`);
    return new Set();
  }
  const ids = new Set();
  value.forEach((item, index) => {
    const field = `${collectionName}.${index}`;
    if (!isPlainObject(item)) {
      addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", field, "배열 항목은 객체여야 합니다.");
      return;
    }
    const id = text(item.id);
    if (!id || id.length > 128) {
      addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", `${field}.id`, "항목 id가 필요합니다.");
    } else if (ids.has(id)) {
      addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", `${field}.id`, "동일 collection 안에서 id가 중복되었습니다.");
    } else {
      ids.add(id);
    }
    if (text(item.customerId) && text(item.customerId) !== text(payload.id)) {
      addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", `${field}.customerId`, "항목 customerId가 작업공간 id와 일치해야 합니다.");
    }
    if (text(item.storeId) && text(item.storeId) !== text(payload.storeId)) {
      addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", `${field}.storeId`, "항목 storeId가 작업공간 storeId와 일치해야 합니다.");
    }
  });
  return ids;
}

function validateVisitOwnership(payload, collectionName, visitIds, issues) {
  for (const [index, item] of (payload[collectionName] ?? []).entries()) {
    const visitId = text(item?.visitId);
    if (visitId && !visitIds.has(visitId)) {
      addIssue(
        issues,
        "INVALID_CUSTOMER_WORKSPACE",
        `${collectionName}.${index}.visitId`,
        "visitId가 같은 작업공간의 visits에 존재해야 합니다.",
      );
    }
  }
}

function byId(items = []) {
  const map = new Map();
  for (const item of items) {
    const id = text(item?.id);
    if (id) map.set(id, item);
  }
  return map;
}

function validateNoSilentOmissions(currentPayload, proposedPayload, collectionName, issues) {
  const current = byId(currentPayload?.[collectionName] ?? []);
  const proposed = byId(proposedPayload?.[collectionName] ?? []);
  for (const id of current.keys()) {
    if (!proposed.has(id)) {
      addIssue(
        issues,
        "CUSTOMER_WORKSPACE_OMITTED_RECORD",
        collectionName,
        `기존 ${collectionName} 항목 ${id}가 제안 payload에서 누락되었습니다.`,
      );
    }
  }
}

function validateNoCompletedRollback(currentPayload, proposedPayload, collectionName, issues) {
  const current = byId(currentPayload?.[collectionName] ?? []);
  const proposed = byId(proposedPayload?.[collectionName] ?? []);
  for (const [id, currentItem] of current.entries()) {
    const nextItem = proposed.get(id);
    if (
      COMPLETED_STATUSES.has(text(currentItem.status))
      && DRAFT_STATUSES.has(text(nextItem?.status))
    ) {
      addIssue(
        issues,
        "CUSTOMER_WORKSPACE_COMPLETED_ROLLBACK",
        `${collectionName}.${id}.status`,
        "완료된 기록을 초안 상태로 되돌릴 수 없습니다.",
      );
    }
  }
}

function validateResponsibilityStable(currentPayload, proposedPayload, collectionName, issues) {
  const current = byId(currentPayload?.[collectionName] ?? []);
  const proposed = byId(proposedPayload?.[collectionName] ?? []);
  for (const [id, currentItem] of current.entries()) {
    const nextItem = proposed.get(id);
    if (!nextItem) continue;
    for (const field of RESPONSIBILITY_FIELDS) {
      const before = text(currentItem[field]);
      const after = text(nextItem[field]);
      if (before && after && before !== after) {
        addIssue(
          issues,
          "CUSTOMER_WORKSPACE_RESPONSIBILITY_REASSIGNMENT",
          `${collectionName}.${id}.${field}`,
          "책임관리사는 편집 부작용으로 바꿀 수 없습니다.",
        );
      }
    }
  }
}

function validateVoiceSummaryReferences(payload, currentPayload, issues, voiceSummaryCleanupBasis) {
  const summaryOwners = new Map();
  const segmentOwners = new Map();
  const currentCareRecords = byId(currentPayload?.careRecords ?? []);
  for (const [index, careRecord] of (payload.careRecords ?? []).entries()) {
    const field = `careRecords.${index}`;
    for (const key of Object.keys(careRecord ?? {})) {
      if (FORBIDDEN_CARE_AUDIO_FIELDS.has(key)) {
        addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", `${field}.${key}`, "원음·임시 녹취·파일 정보는 고객 작업공간에 넣을 수 없습니다.");
      }
    }
    const currentRecord = currentCareRecords.get(text(careRecord?.id));
    let currentRefs = [], expectedRefs = [];
    try {
      currentRefs = normalizeVoiceSummaryRefs(currentRecord?.voiceSummaryRefs ?? []);
      expectedRefs = currentRefs;
      // Only the cleanup caller supplies this Map after checking the selected
      // record hash. A payload marker alone cannot remove confirmed references.
      const basis = voiceSummaryCleanupBasis?.get?.(text(careRecord?.id));
      if (basis && currentRecord && careRecord.dataRequestRedacted === true
        && JSON.stringify(normalizeVoiceSummaryRefs(basis)) === JSON.stringify(currentRefs)) {
        expectedRefs = [];
      }
    } catch {
      addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", `${field}.voiceSummaryRefs`, "기존 확정 음성 요약 참조를 안전하게 검증할 수 없습니다.");
      continue;
    }
    let refs;
    try {
      refs = normalizeVoiceSummaryRefs(careRecord?.voiceSummaryRefs ?? [], {
        redactedReferences: currentRecord?.dataRequestRedaction?.voiceSummaryRefs ?? [],
      });
    } catch (error) {
      addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", `${field}.voiceSummaryRefs`, error.message);
      continue;
    }
    for (const ref of refs) {
      if (summaryOwners.has(ref.summaryId)) {
        addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", `${field}.voiceSummaryRefs`, "summaryId는 고객 작업공간에서 중복될 수 없습니다.");
      }
      if (segmentOwners.has(ref.segmentId)) {
        addIssue(issues, "INVALID_CUSTOMER_WORKSPACE", `${field}.voiceSummaryRefs`, "segmentId는 고객 작업공간에서 중복될 수 없습니다.");
      }
      summaryOwners.set(ref.summaryId, careRecord.id);
      segmentOwners.set(ref.segmentId, careRecord.id);
    }

    if (!currentRecord) continue;
    const retainedRefs = careRecord.dataRequestRedaction?.voiceSummaryRefs ?? [];
    for (const removed of currentRecord.dataRequestRedaction?.voiceSummaryRefs ?? []) {
      if (!retainedRefs.some(ref => Object.keys(removed).every(key => ref[key] === removed[key]))) {
        addIssue(issues, "CUSTOMER_WORKSPACE_VOICE_SUMMARY_REWRITE", `${field}.dataRequestRedaction`, "정리된 요약의 원 참조 근거를 누락하거나 바꿀 수 없습니다.");
      }
    }
    const proposedBySummary = new Map(refs.map((ref) => [ref.summaryId, ref]));
    for (const currentRef of expectedRefs) {
      const proposedRef = proposedBySummary.get(currentRef.summaryId);
      if (!proposedRef || JSON.stringify(proposedRef) !== JSON.stringify(currentRef)) {
        addIssue(
          issues,
          "CUSTOMER_WORKSPACE_VOICE_SUMMARY_REWRITE",
          `${field}.voiceSummaryRefs.${currentRef.summaryId}`,
          "이미 확정된 음성 요약 참조를 누락하거나 다시 쓸 수 없습니다.",
        );
      }
    }
  }
}

export function validateCustomerWorkspacePayload(payload, { currentPayload = null, voiceSummaryCleanupBasis = null } = {}) {
  const issues = [];
  if (!validateRoot(payload, issues)) {
    return { valid: false, errors: issues, value: null };
  }
  validateCustomerRoot(payload, issues);
  const visitIds = validateCollection(payload, "visits", issues);
  const linkedAppointments = new Set(), previousVisits = new Map((currentPayload?.visits ?? []).map(visit => [visit.id, visit]));
  for (const visit of payload.visits ?? []) {
    if (!visit || typeof visit !== "object") continue;
    const link = visit.appointmentLink, previous = previousVisits.get(visit.id);
    if (link !== undefined) {
      const appointmentId = link?.snapshot?.id;
      if (!validAppointmentVisitLink(link, payload.id, payload.storeId) || linkedAppointments.has(appointmentId)) {
        addIssue(issues, "CUSTOMER_WORKSPACE_APPOINTMENT_CONFLICT", `visits.${visit.id}.appointmentLink`, "예약과 방문의 원문 연결을 확인해주세요. 두 원본은 보존됩니다.");
      }
      linkedAppointments.add(appointmentId);
    }
    if (previous && !sameAppointmentVisitLink(previous.appointmentLink, link, payload.id, payload.storeId)) {
      addIssue(issues, "CUSTOMER_WORKSPACE_APPOINTMENT_CONFLICT", `visits.${visit.id}.appointmentLink`, "저장된 방문의 예약 연결을 지우거나 바꾸거나 소급 추가할 수 없습니다.");
    }
  }
  for (const collectionName of COLLECTION_NAMES.filter((name) => name !== "visits")) {
    validateCollection(payload, collectionName, issues);
  }
  for (const collectionName of ["intakes", "careRecords", "chartSessions", "returnCheckIns"]) {
    validateVisitOwnership(payload, collectionName, visitIds, issues);
  }
  validateVoiceSummaryReferences(payload, currentPayload, issues, voiceSummaryCleanupBasis);
  for (const record of payload.chartSessions ?? []) {
    try { assertChartDocument(record); }
    catch { addIssue(issues, 'INVALID_CHART_DOCUMENT', `chartSessions.${record.id}`, '글 차트와 수정 전 원본을 확인해 주세요.'); }
  }

  if (currentPayload) {
    if (text(currentPayload.id) !== text(payload.id) || text(currentPayload.storeId) !== text(payload.storeId)) {
      addIssue(issues, "CUSTOMER_WORKSPACE_IDENTITY_MISMATCH", "id", "기존 작업공간과 id/storeId가 일치하지 않습니다.");
    }
    for (const collectionName of COLLECTION_NAMES) {
      validateNoSilentOmissions(currentPayload, payload, collectionName, issues);
    }
    for (const collectionName of ["visits", "careRecords", "careEpisodes"]) {
      validateNoCompletedRollback(currentPayload, payload, collectionName, issues);
    }
    for (const collectionName of ["visits", "careRecords"]) {
      validateResponsibilityStable(currentPayload, payload, collectionName, issues);
    }
  }

  return {
    valid: issues.length === 0,
    errors: issues,
    value: issues.length === 0 ? structuredClone(payload) : null,
  };
}

export function firstCustomerWorkspaceConflict(payload, currentPayload) {
  const result = validateCustomerWorkspacePayload(payload, { currentPayload });
  if (result.valid) return null;
  return result.errors.find((error) => String(error.code).startsWith("CUSTOMER_WORKSPACE_")) ?? null;
}
