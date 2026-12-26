export const RESPONSE_OPTIONS = Object.freeze([
  { value: 1, label: "불편함 증가" },
  { value: 2, label: "변화 적음" },
  { value: 3, label: "일부 편안" },
  { value: 4, label: "편안함 증가" },
  { value: 5, label: "매우 편안함" },
]);

export const RESPONSE_TAG_OPTIONS = Object.freeze([
  { id: "discomfort_relief", label: "불편 감소" },
  { id: "movement_easier", label: "움직임 편안" },
  { id: "tension_relief", label: "긴장 완화" },
  { id: "swelling_relief", label: "부종·무거움 감소" },
  { id: "skin_comfort", label: "피부 편안" },
  { id: "heat_sensitive", label: "열감·민감 반응" },
  { id: "post_care_discomfort", label: "관리 후 불편" },
  { id: "little_change", label: "변화 체감 적음" },
  { id: "other", label: "기타 반응" },
]);

export const ASSESSMENT_OPTIONS = Object.freeze([
  { id: "none", label: "일반 기록" },
  { id: "initial", label: "최초 평가" },
  { id: "mid", label: "중간 평가" },
  { id: "final", label: "최종 평가" },
]);

const emptyDraft = Object.freeze({
  therapistId: null,
  status: "draft",
  specialNote: "",
  beforeNote: "",
  performedCareItems: [],
  responseLevel: null,
  responseTags: [],
  responseNote: "",
  nextVisitNote: "",
  beforeAfterNote: "",
  recommendedProgramIds: [],
  assessmentType: "none",
});

const normalizeId = (value) => String(value ?? "").trim();
const activeRecord = (record) => record && !record.deletedAt ? record : null;
const STAFF_DEPARTED_STATUSES = new Set(["departed", "inactive", "retired", "terminated", "퇴사"]);

export function buildStaffLookup(staffMembers = [], supportingAuthors = [], storeId = null) {
  const lookup = new Map(staffMembers
    .map((staff) => [normalizeId(staff?.id ?? staff?.staffId), staff])
    .filter(([id]) => id));
  // Support authors label existing records only; they never join the staff roster.
  for (const author of supportingAuthors) {
    const id = normalizeId(author?.id);
    if (id && storeId && author.storeId === storeId && author.type === "hq_master"
      && author.role === "hq" && !lookup.has(id)) lookup.set(id, author);
  }
  return lookup;
}

function isDepartedStaff(staff) {
  const status = normalizeId(staff?.employmentStatus ?? staff?.status ?? "");
  return STAFF_DEPARTED_STATUSES.has(status) || staff?.active === false;
}

export function formatStaffName(staffId, staffLookup, { emptyLabel = "미지정", includeDeparted = true } = {}) {
  const id = normalizeId(staffId);
  if (!id) return emptyLabel;
  const staff = staffLookup instanceof Map ? staffLookup.get(id) : null;
  const name = normalizeId(staff?.name ?? staff?.displayName ?? staff?.fullName) || id;
  if (staff?.type === "hq_master" && staff.role === "hq") return `${name} · 본사 마스터`;
  return includeDeparted && staff && isDepartedStaff(staff) ? `${name} · 퇴사` : name;
}

export function resolveResponsibleStaffId(careRecord = null, visit = null) {
  return normalizeId(careRecord?.responsibleStaffId)
    || normalizeId(visit?.responsibleStaffId)
    || normalizeId(careRecord?.therapistId)
    || "";
}

export function getCareRecordStaffPresentation({ careRecord = null, visit = null, staffLookup = new Map() } = {}) {
  const responsibleStaffId = resolveResponsibleStaffId(careRecord, visit);
  const lastEditedByStaffId = normalizeId(careRecord?.lastEditedByStaffId);
  return {
    responsibleStaffId,
    responsibleLabel: formatStaffName(responsibleStaffId, staffLookup),
    lastEditedByStaffId,
    lastEditedLabel: careRecord?.status === "complete" && lastEditedByStaffId && lastEditedByStaffId !== responsibleStaffId
      ? formatStaffName(lastEditedByStaffId, staffLookup, { includeDeparted: false })
      : null,
  };
}

export function buildCareRecordContentPayload(draft, status) {
  const normalized = makeCareDraft(draft);
  return {
    status,
    specialNote: normalized.specialNote,
    beforeNote: normalized.beforeNote,
    performedCareItems: cloneCareItems(normalized.performedCareItems),
    responseLevel: normalized.responseLevel,
    responseTags: [...normalized.responseTags],
    responseNote: normalized.responseNote,
    nextVisitNote: normalized.nextVisitNote,
    beforeAfterNote: normalized.beforeAfterNote,
    recommendedProgramIds: [...normalized.recommendedProgramIds],
    assessmentType: normalized.assessmentType,
  };
}

function cloneCareItems(items = []) {
  return items.map((item) => ({
    programId: normalizeId(item.programId),
    nameSnapshot: String(item.nameSnapshot ?? ""),
    categorySnapshot: String(item.categorySnapshot ?? ""),
    durationSnapshot: item.durationSnapshot === null || item.durationSnapshot === undefined || item.durationSnapshot === ""
      ? null
      : Number(item.durationSnapshot),
    listPriceSnapshot: item.listPriceSnapshot === null || item.listPriceSnapshot === undefined || item.listPriceSnapshot === ""
      ? null
      : Number(item.listPriceSnapshot),
  })).filter((item) => item.programId);
}

export function makeCareDraft(record = null) {
  const source = activeRecord(record) ?? emptyDraft;
  return {
    therapistId: source.therapistId ?? null,
    status: source.status === "complete" ? "complete" : "draft",
    specialNote: String(source.specialNote ?? ""),
    beforeNote: String(source.beforeNote ?? ""),
    performedCareItems: cloneCareItems(source.performedCareItems),
    responseLevel: Number.isInteger(source.responseLevel) && source.responseLevel >= 1 && source.responseLevel <= 5
      ? source.responseLevel
      : null,
    responseTags: [...new Set((source.responseTags ?? []).map(normalizeId).filter(Boolean))],
    responseNote: String(source.responseNote ?? ""),
    nextVisitNote: String(source.nextVisitNote ?? ""),
    beforeAfterNote: String(source.beforeAfterNote ?? ""),
    recommendedProgramIds: [...new Set((source.recommendedProgramIds ?? []).map(normalizeId).filter(Boolean))],
    assessmentType: ["initial", "mid", "final"].includes(source.assessmentType) ? source.assessmentType : "none",
  };
}

export function careDraftSignature(draft = emptyDraft) {
  const normalized = makeCareDraft(draft);
  return JSON.stringify(normalized);
}

export function isCareDraftDirty(draft, baselineRecord) {
  return careDraftSignature(draft) !== careDraftSignature(baselineRecord);
}

export function careRecordRemoteSignature(record = null) {
  const active = activeRecord(record);
  if (!active) return JSON.stringify({ recordId: null, revision: 0, updatedAt: null, draft: makeCareDraft(null) });
  return JSON.stringify({
    recordId: active.id ?? null,
    revision: Number(active.revision) || 0,
    updatedAt: active.updatedAt ?? null,
    draft: makeCareDraft(active),
  });
}

export function careRecordRemoteVersion(record = null) {
  const active = activeRecord(record);
  return {
    revision: Number(active?.revision) || 0,
    updatedAt: String(active?.updatedAt ?? ""),
  };
}

export function isIncomingCareRecordOlder(incomingVersion = {}, baselineVersion = {}) {
  const incomingRevision = Number(incomingVersion.revision) || 0;
  const baselineRevision = Number(baselineVersion.revision) || 0;
  if (incomingRevision !== baselineRevision) return incomingRevision < baselineRevision;
  const incomingUpdatedAt = String(incomingVersion.updatedAt ?? "");
  const baselineUpdatedAt = String(baselineVersion.updatedAt ?? "");
  return Boolean(incomingUpdatedAt && baselineUpdatedAt && incomingUpdatedAt < baselineUpdatedAt);
}

export function decideCareDraftHydration({
  incomingSignature,
  baselineSignature,
  dirty = false,
  saving = false,
} = {}) {
  if (incomingSignature === baselineSignature) return "ignore";
  return dirty || saving ? "defer" : "apply";
}

export function shouldReplaceCareDraftAfterSave({ savedDraftSignature, currentDraftSignature } = {}) {
  return savedDraftSignature === currentDraftSignature;
}

export function togglePerformedProgram(draft, program) {
  const id = normalizeId(program?.id);
  if (!id) return draft;
  const selected = draft.performedCareItems.some((item) => item.programId === id);
  return {
    ...draft,
    performedCareItems: selected
      ? draft.performedCareItems.filter((item) => item.programId !== id)
       : [...draft.performedCareItems, {
         programId: id,
         nameSnapshot: String(program.name ?? ""),
         categorySnapshot: String(program.category ?? ""),
         durationSnapshot: program.duration !== "" && Number.isFinite(Number(program.duration))
           ? Number(program.duration)
           : null,
         listPriceSnapshot: program.price !== "" && Number.isFinite(Number(program.price))
           ? Number(program.price)
           : null,
       }],
  };
}

export function setResponseLevel(draft, responseLevel) {
  return {
    ...draft,
    responseLevel,
    responseTags: draft.responseTags.filter((tag) => tag !== "not_checked"),
  };
}

export function toggleResponseTag(draft, tag) {
  if (tag === "not_checked") {
    const selected = draft.responseTags.includes(tag);
    return {
      ...draft,
      responseLevel: null,
      responseTags: selected ? [] : ["not_checked"],
    };
  }
  const withoutNotChecked = draft.responseTags.filter((item) => item !== "not_checked");
  return {
    ...draft,
    responseTags: withoutNotChecked.includes(tag)
      ? withoutNotChecked.filter((item) => item !== tag)
      : [...withoutNotChecked, tag],
  };
}

export function toggleRecommendedProgram(draft, programId) {
  const id = normalizeId(programId);
  if (!id) return draft;
  return {
    ...draft,
    recommendedProgramIds: draft.recommendedProgramIds.includes(id)
      ? draft.recommendedProgramIds.filter((item) => item !== id)
      : [...draft.recommendedProgramIds, id],
  };
}

export function validateCareCompletion(draft) {
  const errors = {};
  if (!draft.performedCareItems?.length) {
    errors.performedCareItems = "진행한 프로그램을 한 개 이상 선택해주세요.";
  }
  const tags = draft.responseTags ?? [];
  const hasResponse = (
    Number.isInteger(draft.responseLevel) && draft.responseLevel >= 1 && draft.responseLevel <= 5
  ) || tags.length > 0 || Boolean(draft.responseNote?.trim());
  if (!hasResponse) {
    errors.response = "고객 반응 1~5 또는 ‘반응 확인 못함’을 선택해주세요.";
  }
  if (tags.includes("other") && !draft.responseNote?.trim()) {
    errors.responseNote = "기타 반응을 선택한 경우 반응 메모를 입력해주세요.";
  }
  const firstField = ["performedCareItems", "response", "responseNote"].find((key) => errors[key]) ?? null;
  return { valid: Object.keys(errors).length === 0, errors, firstField };
}

function valueFromLookup(lookup, key) {
  if (!lookup) return null;
  if (typeof lookup.get === "function") return activeRecord(lookup.get(key));
  return activeRecord(lookup[key]);
}

function recordForVisit(record, customerId, visitId) {
  if (!record) return null;
  return normalizeId(record.customerId) === customerId && normalizeId(record.visitId) === visitId
    ? record
    : null;
}

function isNewerRecord(candidate, current) {
  const revisionDifference = (Number(candidate?.revision) || 0) - (Number(current?.revision) || 0);
  if (revisionDifference) return revisionDifference > 0;
  return String(candidate?.updatedAt ?? "").localeCompare(String(current?.updatedAt ?? "")) > 0;
}

function newestByVisit(records = []) {
  const map = new Map();
  records.forEach((record) => {
    if (!record?.visitId || record.deletedAt) return;
    const current = map.get(record.visitId);
    if (!current || isNewerRecord(record, current)) map.set(record.visitId, record);
  });
  return map;
}

function compareVisits(a, b) {
  const byDate = String(b.date ?? "").localeCompare(String(a.date ?? ""));
  if (byDate) return byDate;
  const byCreated = String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""));
  if (byCreated) return byCreated;
  return String(b.id ?? "").localeCompare(String(a.id ?? ""));
}

export function buildCustomerTimeline({
  customerId,
  visits = [],
  intakes = [],
  chartSessions = [],
  chartSessionByVisitId,
  careRecords = [],
  careRecordByVisitId,
} = {}) {
  const normalizedCustomerId = normalizeId(customerId);
  if (!normalizedCustomerId) return [];
  const intakeLookup = newestByVisit(intakes.filter((item) => normalizeId(item.customerId) === normalizedCustomerId));
  const chartLookup = newestByVisit(chartSessions.filter((item) => normalizeId(item.customerId) === normalizedCustomerId));
  const careLookup = newestByVisit(careRecords.filter((item) => normalizeId(item.customerId) === normalizedCustomerId));
  const customerVisits = visits
    .filter((visit) => !visit.deletedAt && normalizeId(visit.customerId) === normalizedCustomerId)
    .sort(compareVisits);

  return customerVisits.map((visit, index) => {
    const visitId = normalizeId(visit.id);
    const careRecord = recordForVisit(valueFromLookup(careRecordByVisitId, visitId), normalizedCustomerId, visitId)
      ?? careLookup.get(visitId)
      ?? null;
    const chartSession = recordForVisit(valueFromLookup(chartSessionByVisitId, visitId), normalizedCustomerId, visitId)
      ?? chartLookup.get(visitId)
      ?? null;
    const ordinal = customerVisits.length - index;
    return {
      visit,
      intake: intakeLookup.get(visitId) ?? null,
      chartSession,
      careRecord,
      state: careRecord?.status === "complete" ? "complete" : careRecord ? "draft" : "empty",
      roundLabel: visit.round && /\d+회차/.test(visit.round)
        ? visit.round
        : ordinal === 1 || visit.round === "첫 방문" ? "첫 방문" : `${ordinal}회차`,
    };
  });
}

export function buildAssessmentCandidates(timeline = []) {
  return timeline.filter((entry) => (
    entry.careRecord?.status === "complete" &&
    ["initial", "mid", "final"].includes(entry.careRecord.assessmentType) &&
    entry.chartSession?.visitId === entry.visit.id
  ));
}

export function responseLabel(value) {
  return RESPONSE_OPTIONS.find((option) => option.value === value)?.label ?? null;
}

export function responseTagLabel(id) {
  if (id === "not_checked") return "반응 확인 못함";
  return RESPONSE_TAG_OPTIONS.find((option) => option.id === id)?.label ?? id;
}

export function assessmentLabel(id) {
  return ASSESSMENT_OPTIONS.find((option) => option.id === id)?.label ?? "일반 기록";
}
