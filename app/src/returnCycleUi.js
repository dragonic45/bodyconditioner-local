import { shopDateKey } from "./shopDate.js";

export const RETURN_BODY_AREAS = Object.freeze([
  { id: "face", label: "얼굴 균형" },
  { id: "tmj", label: "악관절" },
  { id: "neck", label: "목·어깨" },
  { id: "back", label: "등·허리" },
  { id: "pelvis", label: "골반·하체" },
  { id: "skin", label: "피부" },
  { id: "review", label: "상담 후 확인" },
  { id: "other", label: "기타" },
]);

export const RETURN_GOALS = Object.freeze([
  { id: "pain-relief", label: "통증·불편 완화" },
  { id: "circulation", label: "부종·순환" },
  { id: "body-balance", label: "체형 균형" },
  { id: "face-balance", label: "얼굴 균형" },
  { id: "skin-condition", label: "피부 컨디션" },
  { id: "relaxation", label: "긴장 완화" },
  { id: "review", label: "상담 후 확인" },
  { id: "other", label: "기타" },
]);

export const RETURN_PRECAUTION_STATES = Object.freeze([
  { id: "none", label: "없음" },
  { id: "present", label: "있음" },
  { id: "review", label: "확인 필요" },
]);

export const RETURN_PRECAUTION_TAGS = Object.freeze([
  { id: "allergy", label: "알레르기" },
  { id: "acute-pain", label: "급성 통증" },
  { id: "bruise-wound", label: "멍·상처" },
  { id: "skin-reaction", label: "피부 반응" },
  { id: "medical-treatment", label: "치료·시술 중" },
  { id: "medication", label: "복용약 변화" },
  { id: "pregnancy", label: "임신·산후" },
  { id: "other", label: "기타" },
]);

export const RETURN_OVERRIDE_REASONS = Object.freeze([
  { id: "goal-continuation", label: "목표 지속" },
  { id: "new-goal", label: "새 목표" },
  { id: "customer-request", label: "고객 요청" },
  { id: "record-cleanup", label: "기록 정리" },
  { id: "other", label: "기타" },
]);

export const EPISODE_COMPLETE_REASONS = Object.freeze([
  { id: "goal-achieved", label: "목표 달성" },
  { id: "plan-complete", label: "계획 종료" },
  { id: "customer-request", label: "고객 요청" },
  { id: "new-episode", label: "새 주기 전환" },
  { id: "other", label: "기타" },
]);

export const SHARED_NOTE_CATEGORIES = Object.freeze([
  { id: "precaution", label: "주의·금기사항", shortLabel: "주의" },
  { id: "care-response", label: "관리 반응", shortLabel: "반응" },
  { id: "rapport-preference", label: "응대·관계 선호", shortLabel: "응대" },
  { id: "program-context", label: "프로그램·제안 맥락", shortLabel: "제안" },
]);

export const SHARED_NOTE_QUICK_PHRASES = Object.freeze({
  precaution: ["강한 압 주의", "열감 주의", "피부 반응 확인"],
  "care-response": ["관리 후 편안함 표현", "다음 방문 반응 재확인", "강도 조절 필요"],
  "rapport-preference": ["설명을 충분히 선호", "조용한 응대 선호", "결정 전 비교 설명 선호"],
  "program-context": ["단기 집중안 검토", "정기 관리안 검토", "다음 방문 재제안"],
});

const clone = (value) => JSON.parse(JSON.stringify(value));
const uniqueStrings = (values) => [...new Set((Array.isArray(values) ? values : []).map((value) => String(value ?? "").trim()).filter(Boolean))];
const normalizeId = (value) => String(value ?? "").trim();

function dateKey(value) {
  const match = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

export function calendarDaysBetween(fromValue, toValue) {
  const from = dateKey(fromValue);
  const to = dateKey(toValue);
  if (!from || !to) return null;
  const [fromYear, fromMonth, fromDay] = from.split("-").map(Number);
  const [toYear, toMonth, toDay] = to.split("-").map(Number);
  return Math.floor((Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / 86400000);
}

export function todayDateKey(now = new Date()) {
  return shopDateKey(now);
}

export function formatReturnDate(value) {
  const key = dateKey(value);
  return key ? key.replaceAll("-", ".") : "날짜 미입력";
}

export function formatReturnElapsedLabel(elapsedDays) {
  return typeof elapsedDays === "number" && Number.isFinite(elapsedDays)
    ? `${elapsedDays}일 경과`
    : "경과일 확인 필요";
}

export function formatReturnElapsedSummary(elapsedDays, thresholdDays = 90) {
  if (typeof elapsedDays !== "number" || !Number.isFinite(elapsedDays)) return "경과일 확인 필요";
  const threshold = typeof thresholdDays === "number" && Number.isFinite(thresholdDays) ? thresholdDays : 90;
  const boundary = elapsedDays < threshold
    ? `기준까지 ${threshold - elapsedDays}일 남음`
    : elapsedDays === threshold
      ? "오늘 장기 미방문 기준 도달"
      : `기준을 ${elapsedDays - threshold}일 초과`;
  return `${elapsedDays}일 경과 · ${boundary}`;
}

export function sharedNoteCategoryLabel(value) {
  return SHARED_NOTE_CATEGORIES.find((item) => item.id === value)?.label ?? "분류 미지정";
}

export function returnOptionLabel(options, value) {
  return options.find((item) => item.id === value)?.label ?? value;
}

function listFromIndex(index, key) {
  if (!index || !key) return [];
  if (typeof index.get === "function") return index.get(key) ?? [];
  return index[key] ?? [];
}

function recordFromIndex(index, key) {
  if (!index || !key) return null;
  if (typeof index.get === "function") return index.get(key) ?? null;
  return index[key] ?? null;
}

function sortLatest(records, fields = ["updatedAt", "startedAt", "date", "createdAt"]) {
  return [...records].sort((left, right) => {
    for (const field of fields) {
      const order = String(right?.[field] ?? "").localeCompare(String(left?.[field] ?? ""));
      if (order !== 0) return order;
    }
    return String(right?.id ?? "").localeCompare(String(left?.id ?? ""));
  });
}

export function getCustomerEpisodes(customerId, careEpisodes = [], episodesByCustomerId = null) {
  const normalizedCustomerId = normalizeId(customerId);
  const indexed = listFromIndex(episodesByCustomerId, normalizedCustomerId);
  const source = indexed.length ? indexed : careEpisodes;
  return sortLatest(source.filter((episode) => !episode?.deletedAt && normalizeId(episode?.customerId) === normalizedCustomerId));
}

export function getCustomerSharedNotes(customerId, sharedNotes = [], sharedNotesByCustomerId = null) {
  const normalizedCustomerId = normalizeId(customerId);
  const indexed = listFromIndex(sharedNotesByCustomerId, normalizedCustomerId);
  const source = indexed.length ? indexed : sharedNotes;
  return [...source]
    .filter((note) => !note?.deletedAt && normalizeId(note?.customerId) === normalizedCustomerId)
    .sort((left, right) => (
      Number(right.pinned === true) - Number(left.pinned === true)
      || String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? ""))
      || String(right.id ?? "").localeCompare(String(left.id ?? ""))
    ));
}

export function getEpisodeEvents(episodeId, careEpisodeEvents = [], episodeEventsByEpisodeId = null) {
  const normalizedEpisodeId = normalizeId(episodeId);
  const indexed = listFromIndex(episodeEventsByEpisodeId, normalizedEpisodeId);
  const source = indexed.length ? indexed : careEpisodeEvents;
  return [...source]
    .filter((event) => !event?.deletedAt && normalizeId(event?.episodeId) === normalizedEpisodeId)
    .sort((left, right) => String(left.occurredAt ?? "").localeCompare(String(right.occurredAt ?? "")));
}

export function getReturnCheckIn(visitId, returnCheckIns = [], returnCheckInByVisitId = null, customerId = null) {
  const normalizedVisitId = normalizeId(visitId);
  const indexed = recordFromIndex(returnCheckInByVisitId, normalizedVisitId);
  const record = indexed ?? returnCheckIns.find((item) => normalizeId(item?.visitId) === normalizedVisitId) ?? null;
  if (!record || record.deletedAt) return null;
  if (customerId && normalizeId(record.customerId) !== normalizeId(customerId)) return null;
  return record;
}

export function buildReturnCustomerContext({
  customer,
  visits = [],
  careEpisodes = [],
  careEpisodeEvents = [],
  sharedNotes = [],
  episodesByCustomerId = null,
  episodeEventsByEpisodeId = null,
  sharedNotesByCustomerId = null,
  checkInDate = todayDateKey(),
} = {}) {
  const customerId = normalizeId(customer?.id);
  const customerVisits = sortLatest(visits.filter((visit) => (
    !visit?.deletedAt && normalizeId(visit?.customerId) === customerId
  )), ["date", "createdAt", "updatedAt"]);
  const episodes = getCustomerEpisodes(customerId, careEpisodes, episodesByCustomerId);
  const activeEpisode = episodes.find((episode) => episode.status === "active") ?? null;
  const previousEpisode = activeEpisode ?? episodes[0] ?? null;
  const previousEvents = previousEpisode
    ? getEpisodeEvents(previousEpisode.id, careEpisodeEvents, episodeEventsByEpisodeId)
    : [];
  const notes = getCustomerSharedNotes(customerId, sharedNotes, sharedNotesByCustomerId);
  const lastVisit = customerVisits[0] ?? null;
  const elapsedDays = calendarDaysBetween(lastVisit?.date, checkInDate);
  const episodeVisits = previousEpisode
    ? customerVisits.filter((visit) => normalizeId(visit.episodeId) === normalizeId(previousEpisode.id))
    : [];
  return {
    customerId,
    customerVisits,
    episodes,
    activeEpisode,
    previousEpisode,
    previousEvents,
    lastVisit,
    elapsedDays,
    episodeVisitCount: episodeVisits.length,
    pinnedNotes: notes.filter((note) => note.status === "active" && note.pinned),
    notes,
    checkInDate,
  };
}

function sameStringSet(left, right) {
  const a = uniqueStrings(left).sort();
  const b = uniqueStrings(right).sort();
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

export function fallbackRecommendReturnCycle({
  checkInDate,
  lastVisitDate,
  thresholdDays = 90,
  episodeStatus,
  previousGoals = [],
  previousBodyAreas = [],
  currentGoals = [],
  currentBodyAreas = [],
  hasPreviousEpisode = true,
} = {}) {
  const threshold = Number(thresholdDays);
  if (!Number.isInteger(threshold) || threshold <= 0) throw new TypeError("장기 미방문 기준은 양의 정수여야 합니다.");
  const elapsedDays = calendarDaysBetween(lastVisitDate, checkInDate);
  const reasons = [];
  if (!hasPreviousEpisode) {
    reasons.push({ code: "NO_PREVIOUS_EPISODE", message: "기존 관리주기가 없어 새 주기를 시작합니다." });
    return { recommendation: "new", reasons, thresholdDays: threshold, elapsedDays };
  }
  if (episodeStatus === "complete") {
    reasons.push({ code: "EPISODE_COMPLETED", message: "직전 관리주기가 완료되었습니다." });
    return { recommendation: "new", reasons, thresholdDays: threshold, elapsedDays };
  }
  if (episodeStatus !== "active") {
    reasons.push({ code: "MISSING_EPISODE_STATUS", message: "직전 관리주기 상태를 확인할 수 없습니다." });
    return { recommendation: "review", reasons, thresholdDays: threshold, elapsedDays };
  }
  const hasGoalContext = uniqueStrings(previousGoals).length > 0 && uniqueStrings(currentGoals).length > 0;
  const hasAreaContext = uniqueStrings(previousBodyAreas).length > 0 && uniqueStrings(currentBodyAreas).length > 0;
  if (hasGoalContext && !sameStringSet(previousGoals, currentGoals)) reasons.push({ code: "GOAL_CHANGED", message: "오늘의 핵심 목표가 직전 주기와 다릅니다." });
  if (hasAreaContext && !sameStringSet(previousBodyAreas, currentBodyAreas)) reasons.push({ code: "BODY_AREA_CHANGED", message: "오늘의 핵심 부위가 직전 주기와 다릅니다." });
  if (reasons.length) return { recommendation: "new", reasons, thresholdDays: threshold, elapsedDays };
  if (elapsedDays !== null && elapsedDays < 0) {
    reasons.push({ code: "CONFLICTING_VISIT_DATE", message: "마지막 방문일이 현재 체크인 날짜보다 늦습니다." });
    return { recommendation: "review", reasons, thresholdDays: threshold, elapsedDays };
  }
  if (elapsedDays !== null && elapsedDays >= threshold) {
    reasons.push({ code: "LONG_ABSENCE", message: `${elapsedDays}일 경과하여 ${threshold}일 기준에 도달했습니다.` });
    return { recommendation: "new", reasons, thresholdDays: threshold, elapsedDays };
  }
  if (elapsedDays === null || (!hasGoalContext && !hasAreaContext)) {
    if (elapsedDays === null) reasons.push({ code: "MISSING_LAST_VISIT_DATE", message: "마지막 방문일을 확인할 수 없습니다." });
    if (!hasGoalContext && !hasAreaContext) reasons.push({ code: "MISSING_GOAL_CONTEXT", message: "직전·현재 목표 또는 부위 정보가 부족합니다." });
    return { recommendation: "review", reasons, thresholdDays: threshold, elapsedDays };
  }
  reasons.push({ code: "SAME_ACTIVE_CONTEXT", message: "같은 관리 맥락이며 장기 미방문 기준에 도달하지 않았습니다." });
  return { recommendation: "resume", reasons, thresholdDays: threshold, elapsedDays };
}

export function getReturnRecommendation(context, draft, recommendReturnCycle = null, thresholdDays = 90) {
  const previousEpisode = context?.previousEpisode ?? null;
  const lastVisit = context?.lastVisit ?? null;
  const input = {
    checkInDate: context?.checkInDate ?? todayDateKey(),
    lastVisitDate: lastVisit?.date ?? null,
    thresholdDays,
    episodeStatus: previousEpisode?.status,
    previousGoals: previousEpisode?.goals ?? lastVisit?.goals ?? [],
    previousBodyAreas: previousEpisode?.bodyAreas ?? lastVisit?.concerns ?? [],
    currentGoals: draft?.priorityCare?.goalIds ?? [],
    currentBodyAreas: draft?.priorityCare?.bodyAreaIds ?? [],
    hasPreviousEpisode: Boolean(previousEpisode),
  };
  return typeof recommendReturnCycle === "function"
    ? recommendReturnCycle(input)
    : fallbackRecommendReturnCycle(input);
}

export function makeReturnVisitDraft() {
  return {
    priorityCare: { bodyAreaIds: [], goalIds: [], otherNote: "" },
    precautions: { state: "", tags: [], note: "" },
    selectedProgramCandidateIds: [],
    selectedAction: "",
    overrideReasonCode: "",
    overrideReasonNote: "",
    completedResumeConfirmed: false,
    completeActiveEpisode: false,
    completeReasonCode: "new-episode",
    completeReasonNote: "",
  };
}

export function makeReturnVisitState(draft = makeReturnVisitDraft()) {
  return {
    draft: clone(draft),
    baseline: clone(draft),
    saveState: { kind: "idle" },
  };
}

function toggleInList(values, value) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

export function returnVisitReducer(state, action) {
  if (action.type === "reset") return makeReturnVisitState(action.draft ?? makeReturnVisitDraft());
  if (action.type === "save-start") return { ...state, saveState: { kind: "saving" } };
  if (action.type === "save-failure") return { ...state, saveState: { kind: "error", message: action.message, code: action.code ?? null } };
  if (action.type === "save-success") return {
    ...state,
    baseline: clone(state.draft),
    saveState: { kind: "success", savedAt: action.savedAt ?? new Date().toISOString() },
  };
  let draft = state.draft;
  if (action.type === "toggle-area") draft = { ...draft, priorityCare: { ...draft.priorityCare, bodyAreaIds: toggleInList(draft.priorityCare.bodyAreaIds, action.value) } };
  if (action.type === "toggle-goal") draft = { ...draft, priorityCare: { ...draft.priorityCare, goalIds: toggleInList(draft.priorityCare.goalIds, action.value) } };
  if (action.type === "set-priority-note") draft = { ...draft, priorityCare: { ...draft.priorityCare, otherNote: action.value } };
  if (action.type === "set-precaution-state") draft = {
    ...draft,
    precautions: {
      ...draft.precautions,
      state: action.value,
      tags: action.value === "none" ? [] : draft.precautions.tags,
      note: action.value === "none" ? "" : draft.precautions.note,
    },
  };
  if (action.type === "toggle-precaution-tag") draft = { ...draft, precautions: { ...draft.precautions, tags: toggleInList(draft.precautions.tags, action.value) } };
  if (action.type === "set-precaution-note") draft = { ...draft, precautions: { ...draft.precautions, note: action.value } };
  if (action.type === "toggle-candidate") draft = { ...draft, selectedProgramCandidateIds: toggleInList(draft.selectedProgramCandidateIds, action.value) };
  if (action.type === "select-action") draft = {
    ...draft,
    selectedAction: action.value,
    completedResumeConfirmed: false,
    completeActiveEpisode: false,
    overrideReasonCode: "",
    overrideReasonNote: "",
  };
  if (action.type === "set-field") draft = { ...draft, [action.field]: action.value };
  if (draft === state.draft) return state;
  return { ...state, draft, saveState: { kind: "idle" } };
}

export function isReturnVisitDirty(stateOrDraft, baseline = null) {
  const draft = stateOrDraft?.draft ?? stateOrDraft;
  const comparedBaseline = stateOrDraft?.baseline ?? baseline ?? makeReturnVisitDraft();
  return JSON.stringify(draft) !== JSON.stringify(comparedBaseline);
}

export function validateReturnVisitDraft(draft, recommendation, context) {
  const errors = {};
  const bodyAreas = draft?.priorityCare?.bodyAreaIds ?? [];
  const goals = draft?.priorityCare?.goalIds ?? [];
  if (!bodyAreas.length && !goals.length) errors.priorityCare = "오늘 우선관리 부위 또는 목표를 하나 이상 선택해주세요.";
  if ((bodyAreas.includes("other") || goals.includes("other")) && !draft.priorityCare.otherNote.trim()) errors.priorityOther = "기타 우선관리 내용을 짧게 남겨주세요.";
  if (!draft?.precautions?.state) errors.precautions = "새로운 주의사항을 선택해주세요.";
  if (["present", "review"].includes(draft?.precautions?.state) && !draft.precautions.tags.length && !draft.precautions.note.trim()) errors.precautionDetail = "주의 태그를 선택하거나 짧은 메모를 남겨주세요.";
  if (!draft?.selectedAction) errors.selectedAction = "이전 주기 재개 또는 새 주기 시작을 직접 선택해주세요.";
  if (draft?.selectedAction === "resume" && !context?.previousEpisode) errors.selectedAction = "재개할 관리주기가 없습니다. 새 주기를 시작해주세요.";
  if (context?.previousEpisode && normalizeId(context.previousEpisode.customerId) !== normalizeId(context.customerId)) errors.ownership = "고객 정보와 관리주기가 일치하지 않습니다.";
  if (draft?.selectedAction === "resume" && context?.previousEpisode?.status === "complete" && !draft.completedResumeConfirmed) errors.completedResumeConfirmed = "완료 이력을 유지하고 재개한다는 내용을 확인해주세요.";
  if (draft?.selectedAction === "new" && context?.activeEpisode && !draft.completeActiveEpisode) errors.completeActiveEpisode = "진행 중 주기를 완료하고 새 주기를 시작한다는 내용을 확인해주세요.";
  const recommendationValue = recommendation?.recommendation;
  if (draft?.selectedAction && recommendationValue && recommendationValue !== "review" && recommendationValue !== draft.selectedAction && !draft.overrideReasonCode) errors.overrideReasonCode = "추천과 다른 선택의 사유를 하나 선택해주세요.";
  if (draft?.overrideReasonCode === "other" && !draft.overrideReasonNote.trim()) errors.overrideReasonNote = "기타 선택 사유를 입력해주세요.";
  if (draft?.completeReasonCode === "other" && !draft.completeReasonNote.trim()) errors.completeReasonNote = "기타 완료 사유를 입력해주세요.";
  const fields = ["ownership", "priorityCare", "priorityOther", "precautions", "precautionDetail", "selectedAction", "completedResumeConfirmed", "completeActiveEpisode", "overrideReasonCode", "overrideReasonNote", "completeReasonNote"];
  return { valid: Object.keys(errors).length === 0, errors, firstField: fields.find((field) => errors[field]) ?? null };
}

export function buildMinimalReturnIntakeForm(customer, draft) {
  const phone = String(customer?.phoneNormalized ?? customer?.phone ?? "").replace(/\D/g, "");
  const birth = String(customer?.birth ?? "").replace(/\D/g, "");
  const precautionLabel = RETURN_PRECAUTION_STATES.find((item) => item.id === draft.precautions.state)?.label;
  const precautionSummary = precautionLabel ? [
    `새로운 주의사항: ${precautionLabel}`,
    ...draft.precautions.tags.map(id => returnOptionLabel(RETURN_PRECAUTION_TAGS, id)),
    draft.precautions.note,
  ].filter(Boolean).join(" · ") : "";
  return {
    name: String(customer?.name ?? "").trim(),
    birth,
    phone,
    gender: "",
    job: "",
    referral: "",
    concerns: uniqueStrings(draft.priorityCare.bodyAreaIds),
    goals: uniqueStrings(draft.priorityCare.goalIds),
    allergy: "",
    pressure: null,
    heat: "",
    aroma: "",
    preferredCare: [],
    dislikedCare: [],
    sectionNotes: {
      basic: "재방문 빠른 체크인",
      concern: [draft.priorityCare.otherNote, precautionSummary].filter(Boolean).join(" / "),
      preference: "",
    },
    specialNote: draft.precautions.note || draft.priorityCare.otherNote || "",
    language: "ko",
    intakeKind: "return-check-in",
  };
}

export function buildReturnCommitInput({ customerId, visitId, draft, recommendation, context, intentId }) {
  const selectedAction = draft.selectedAction;
  const defaultSelectionReason = selectedAction === "resume" ? "goal-continuation" : "new-goal";
  return {
    customerId,
    visitId,
    episodeId: selectedAction === "resume" ? context?.previousEpisode?.id : undefined,
    intentId,
    selectedAction,
    selectionReasonCode: draft.overrideReasonCode || defaultSelectionReason,
    selectionReasonNote: draft.overrideReasonNote,
    completeActiveEpisode: selectedAction === "new" && Boolean(context?.activeEpisode) ? draft.completeActiveEpisode : undefined,
    completeReasonCode: selectedAction === "new" && context?.activeEpisode ? draft.completeReasonCode : undefined,
    completeReasonNote: selectedAction === "new" && context?.activeEpisode ? draft.completeReasonNote : undefined,
    priorityCare: {
      bodyAreaIds: uniqueStrings(draft.priorityCare.bodyAreaIds),
      goalIds: uniqueStrings(draft.priorityCare.goalIds),
      otherNote: draft.priorityCare.otherNote.trim(),
    },
    precautions: {
      state: draft.precautions.state,
      tags: uniqueStrings(draft.precautions.tags),
      note: draft.precautions.note.trim(),
    },
    recommendation,
    overrideReasonCode: draft.overrideReasonCode || null,
    overrideReasonNote: draft.overrideReasonNote.trim(),
  };
}

export function normalizeProgramCandidates(candidates = []) {
  return candidates
    .filter((candidate) => candidate && (candidate.programId ?? candidate.id) !== undefined)
    .map((candidate, index) => ({
      candidateId: normalizeId(candidate.candidateId) || `candidate-${normalizeId(candidate.sourceVisitId) || "direct"}-${normalizeId(candidate.programId ?? candidate.id)}-${index}`,
      sourceVisitId: normalizeId(candidate.sourceVisitId) || null,
      programId: normalizeId(candidate.programId ?? candidate.id),
      nameSnapshot: String(candidate.nameSnapshot ?? candidate.name ?? "프로그램명 미입력"),
      categorySnapshot: String(candidate.categorySnapshot ?? candidate.category ?? ""),
      durationSnapshot: Number.isFinite(Number(candidate.durationSnapshot ?? candidate.duration)) ? Number(candidate.durationSnapshot ?? candidate.duration) : null,
      listPriceSnapshot: Number.isFinite(Number(candidate.listPriceSnapshot ?? candidate.price)) ? Number(candidate.listPriceSnapshot ?? candidate.price) : null,
      selected: false,
    }))
    .filter((candidate) => candidate.programId);
}

export function buildCandidateCareDraft(candidates, selectedCandidateIds, actor = null) {
  const selected = new Set(uniqueStrings(selectedCandidateIds));
  const seenPrograms = new Set();
  return {
    status: "draft",
    therapistId: actor?.id ? String(actor.id) : null,
    performedCareItems: normalizeProgramCandidates(candidates)
      .filter((candidate) => {
        if (!selected.has(candidate.candidateId) || seenPrograms.has(candidate.programId)) return false;
        seenPrograms.add(candidate.programId);
        return true;
      })
      .map((candidate) => ({
        programId: candidate.programId,
        nameSnapshot: candidate.nameSnapshot,
        categorySnapshot: candidate.categorySnapshot,
        durationSnapshot: candidate.durationSnapshot,
        listPriceSnapshot: candidate.listPriceSnapshot,
      })),
  };
}

export function makeUiIntentId(prefix = "ui", now = Date.now()) {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`;
  return `${prefix}-${now}-${Math.random().toString(36).slice(2, 10)}`;
}

export function episodePresentation({ episode, events = [], visits = [], returnCheckIns = [] } = {}) {
  if (!episode) return { statusLabel: "관리주기 없음", tone: "empty", reopened: false, longAbsence: false, visitCount: 0 };
  const episodeEvents = events.filter((event) => normalizeId(event.episodeId) === normalizeId(episode.id));
  const reopened = Boolean(episode.reopenedAt) || episodeEvents.some((event) => event.type === "reopen");
  const longCheckIn = returnCheckIns.find((checkIn) => (
    normalizeId(checkIn?.episodeId) === normalizeId(episode.id)
    && checkIn?.recommendation?.reasons?.some((reason) => reason.code === "LONG_ABSENCE")
  ));
  const visitCount = visits.filter((visit) => normalizeId(visit?.episodeId) === normalizeId(episode.id) && !visit.deletedAt).length;
  const complete = episode.status === "complete";
  return {
    statusLabel: complete ? "완료" : reopened ? "완료 후 재개" : "진행 중",
    tone: complete ? "complete" : reopened ? "reopened" : longCheckIn ? "long-absence" : "active",
    complete,
    reopened,
    longAbsence: Boolean(longCheckIn),
    elapsedDays: longCheckIn?.recommendation?.elapsedDays ?? null,
    visitCount,
    relevantDate: complete ? episode.completedAt : reopened ? episode.reopenedAt : episode.startedAt,
  };
}

export function decorateTimelineWithReturnCycles(timeline, {
  customerId,
  careEpisodes = [],
  careEpisodeEvents = [],
  returnCheckIns = [],
  careEpisodeById = null,
  returnCheckInByVisitId = null,
} = {}) {
  const episodes = new Map(
    careEpisodes
      .filter((episode) => !episode?.deletedAt && normalizeId(episode.customerId) === normalizeId(customerId))
      .map((episode) => [normalizeId(episode.id), episode]),
  );
  return timeline.map((entry) => {
    const checkIn = getReturnCheckIn(entry.visit.id, returnCheckIns, returnCheckInByVisitId, customerId);
    const episodeId = normalizeId(entry.visit.episodeId || checkIn?.episodeId);
    const indexedEpisode = recordFromIndex(careEpisodeById, episodeId);
    const episode = indexedEpisode && normalizeId(indexedEpisode.customerId) === normalizeId(customerId)
      ? indexedEpisode
      : episodes.get(episodeId) ?? null;
    const episodeEvents = episode
      ? careEpisodeEvents.filter((event) => !event?.deletedAt && normalizeId(event.episodeId) === normalizeId(episode.id))
      : [];
    return { ...entry, returnCheckIn: checkIn, episode, episodeEvents };
  });
}

export function makeSharedNoteEditorState(note = null, sourceVisitId = null) {
  const draft = note ? {
    noteId: note.id,
    category: note.category,
    text: note.text,
    pinned: note.pinned === true,
    sourceVisitId: note.sourceVisitId ?? sourceVisitId ?? null,
    expectedRevision: note.revision,
  } : {
    noteId: null,
    category: "precaution",
    text: "",
    pinned: false,
    sourceVisitId: sourceVisitId ?? null,
    expectedRevision: null,
  };
  return { mode: note ? "edit" : "create", draft: clone(draft), baseline: clone(draft), saveState: { kind: "idle" }, conflict: null };
}

export function sharedNoteEditorReducer(state, action) {
  if (action.type === "open-create") return makeSharedNoteEditorState(null, action.sourceVisitId);
  if (action.type === "open-edit") return makeSharedNoteEditorState(action.note, action.sourceVisitId);
  if (action.type === "close") return null;
  if (!state) return state;
  if (action.type === "set-field") return { ...state, draft: { ...state.draft, [action.field]: action.value }, saveState: { kind: "idle" }, conflict: null };
  if (action.type === "append-phrase") return { ...state, draft: { ...state.draft, text: [state.draft.text.trim(), action.value].filter(Boolean).join(" · ") }, saveState: { kind: "idle" }, conflict: null };
  if (action.type === "save-start") return { ...state, saveState: { kind: "saving" }, conflict: null };
  if (action.type === "save-failure") return { ...state, saveState: { kind: "error", message: action.message, code: action.code ?? null }, conflict: action.conflict ?? null };
  if (action.type === "use-latest" && action.note) return makeSharedNoteEditorState(action.note, action.note.sourceVisitId);
  if (action.type === "keep-mine" && action.note) return {
    ...state,
    draft: { ...state.draft, expectedRevision: action.note.revision },
    baseline: { ...state.baseline, expectedRevision: action.note.revision },
    saveState: { kind: "idle" },
    conflict: null,
  };
  return state;
}

export function isSharedNoteEditorDirty(editorState) {
  return Boolean(editorState) && JSON.stringify(editorState.draft) !== JSON.stringify(editorState.baseline);
}

export function buildSharedNoteMutation(customerId, editorState, intentId) {
  if (!editorState?.draft?.text?.trim()) throw new TypeError("공유메모 본문을 입력해주세요.");
  const action = editorState.mode === "create" ? "create" : "edit";
  return {
    customerId,
    noteId: editorState.draft.noteId || undefined,
    intentId,
    expectedRevision: editorState.draft.expectedRevision ?? undefined,
    action,
    category: editorState.draft.category,
    text: editorState.draft.text.trim(),
    pinned: editorState.draft.pinned,
    sourceVisitId: editorState.draft.sourceVisitId || undefined,
  };
}
