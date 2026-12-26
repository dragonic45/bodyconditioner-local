// Stable question/option identities keep configuration edits separate from past answers.
export const CONSULTATION_GROUPS = Object.freeze(["고객 확인", "고민·목표", "관리 선호", "공통"]);
export const CONSULTATION_KINDS = Object.freeze({ single: "하나 선택", multi: "복수 선택", scale: "강도 선택", text: "메모" });
const choices = (values, prefix) => values.map((value, index) => ({ id: `${prefix}-${index + 1}`, value, label: String(value), archived: false }));
const question = (id, field, label, group, kind, options = [], required = false) => ({ id, field, label, group, kind, options, enabled: true, archived: false, required });
const DEFAULT_QUESTIONS = [
  question("1", "job", "직업군", "고객 확인", "single", choices(["사무·컴퓨터", "장시간 서서 근무", "서비스·판매", "운전·이동", "육체·현장", "의료·돌봄", "운동·강사", "주부", "학생", "자영업", "기타"], "job")),
  question("2", "referral", "방문 경로", "고객 확인", "single", choices(["지인 소개", "검색·지도", "인스타그램", "기존 고객", "지나가다 발견", "기타"], "referral")),
  question("3", "concerns", "고민 부위", "고민·목표", "multi", [
    { id: "face", value: "face", label: "얼굴 균형", en: "Facial balance", ja: "顔のバランス" },
    { id: "tmj", value: "tmj", label: "악관절", en: "TMJ / jaw", ja: "顎関節" },
    { id: "neck", value: "neck", label: "목·어깨", en: "Neck & shoulders", ja: "首・肩" },
    { id: "back", value: "back", label: "등·허리", en: "Back & waist", ja: "背中・腰" },
    { id: "pelvis", value: "pelvis", label: "골반·하체", en: "Pelvis & legs", ja: "骨盤・下半身" },
    { id: "skin", value: "skin", label: "피부 고민", en: "Skin condition", ja: "肌のお悩み" },
    { id: "other", value: "other", label: "기타·복합 고민", en: "Other / mixed", ja: "その他・複合" },
  ], true),
  question("4", "goals", "이번 관리의 목표", "고민·목표", "multi", choices(["통증·불편 완화", "부종·순환", "체형 균형", "얼굴 균형", "피부 컨디션", "긴장 완화", "기타"], "goals")),
  question("5", "allergy", "알레르기·주의사항", "고민·목표", "single", choices(["없음", "있음", "확인 필요", "기타"], "allergy")),
  question("6", "pressure", "선호 압 강도", "관리 선호", "scale", [1, 2, 3, 4, 5].map((value) => ({ id: `pressure-${value}`, value, label: ["매우 약함", "약함", "보통", "강함", "매우 강함"][value - 1] }))),
  question("7", "heat", "열감 선호", "관리 선호", "single", choices(["피하고 싶음", "약하게", "보통", "따뜻하게", "기타"], "heat")),
  question("aroma", "aroma", "향 선호", "관리 선호", "single", choices(["무향", "은은하게", "무관", "민감", "기타"], "aroma")),
  question("preferredCare", "preferredCare", "선호 관리", "관리 선호", "multi", choices(["수기 관리", "기기 관리", "스트레칭·교정", "피부 관리", "복합 관리", "상담 후 결정", "기타"], "preferred")),
  question("dislikedCare", "dislikedCare", "비선호 관리", "관리 선호", "multi", choices(["강한 압", "열감", "향", "기기 관리", "괄사·스크래핑", "얼굴·두피 접촉", "특별히 없음", "기타"], "disliked")),
  question("8", "specialNote", "특이사항", "공통", "text"),
];
const copy = (value) => JSON.parse(JSON.stringify(value));
export const createQuestionId = () => `QUESTION-${globalThis.crypto.randomUUID()}`;

export function normalizeConsultationQuestions(config) {
  if (!Array.isArray(config)) return copy(DEFAULT_QUESTIONS);
  const legacy = config.length > 0 && config.every((item) => item && !Object.hasOwn(item, "kind") && !Object.hasOwn(item, "field"));
  const normalized = config.filter((item) => item && item.id !== undefined).map((item) => {
    const id = String(item.id);
    const original = DEFAULT_QUESTIONS.find((entry) => entry.id === id);
    const base = original ?? question(id, null, "새 상담 항목", "고민·목표", "multi", []);
    const suppliedOptions = Array.isArray(item.options) ? item.options : base.options;
    return {
      ...copy(base), ...copy(item), id,
      field: original?.field ?? null,
      group: CONSULTATION_GROUPS.includes(item.group) ? item.group : base.group,
      kind: original?.kind ?? (Object.hasOwn(CONSULTATION_KINDS, item.kind) ? item.kind : base.kind),
      enabled: item.enabled !== false, archived: item.archived === true, required: item.required === true,
      options: suppliedOptions.map((option, index) => typeof option === "string"
        ? { id: `${id}-legacy-${index}`, value: option, label: option, archived: false }
        : { ...copy(option), id: String(option.id ?? `${id}-legacy-${index}`), value: option.value ?? option.id ?? `${id}-legacy-${index}`, label: String(option.label ?? ""), archived: option.archived === true }),
    };
  });
  // The old eight-row mock did not expose these already-live intake controls.
  if (legacy) for (const field of ["aroma", "preferredCare", "dislikedCare"]) {
    if (!normalized.some((item) => item.field === field)) normalized.push(copy(DEFAULT_QUESTIONS.find((item) => item.field === field)));
  }
  return normalized;
}

export function createConsultationQuestion(id = createQuestionId()) {
  return question(id, null, "새 상담 항목", "고민·목표", "multi", [{ id: `${id}-other`, value: `${id}-other`, label: "기타", archived: false }]);
}

export function isOptionalCustomerProfileQuestion(item) {
  return item.field === "job" || item.field === "referral";
}

export function isConsultationQuestionRequired(item) {
  return item.required === true && !isOptionalCustomerProfileQuestion(item);
}

// Apply the current input rule without rewriting stored settings or old snapshots.
export function questionsForNewConsultation(config) {
  return normalizeConsultationQuestions(config).map(item => ({ ...item, required: isConsultationQuestionRequired(item) }));
}

export function getActiveConsultationQuestions(questions, step = null) {
  return questions.filter((item) => item.enabled && !item.archived && (step === null || CONSULTATION_GROUPS.indexOf(item.group) === step));
}

export function getConsultationAnswer(form, item) {
  return item.field ? form[item.field] : form.customAnswers?.[item.id];
}

export function getConsultationAnswerLabels(form, item, language = "ko") {
  const answer = getConsultationAnswer(form, item);
  if (item.kind === "text") return String(answer ?? "").trim() ? [String(answer)] : [];
  const values = Array.isArray(answer) ? answer : answer === undefined || answer === null || answer === "" ? [] : [answer];
  return values.map((value) => {
    const option = item.options.find((candidate) => String(candidate.value) === String(value));
    return String((language !== "ko" && option?.[language]) || option?.label || value);
  });
}

export function validateConsultationQuestions(questions) {
  const ids = new Set();
  for (const item of questions) {
    if (!item.id || ids.has(item.id)) return "상담 항목의 식별자가 중복되었습니다. 다시 확인해 주세요.";
    ids.add(item.id);
    if (item.archived) continue;
    if (!String(item.label).trim()) return "항목 이름을 입력해 주세요.";
    const options = item.options.filter((option) => !option.archived);
    if (item.kind !== "text" && options.length === 0) return `‘${item.label}’에 선택지를 하나 이상 남겨주세요.`;
    if (options.some((option) => !option.label.trim())) return `‘${item.label}’의 빈 선택지 이름을 입력해 주세요.`;
    if (new Set(options.map((option) => option.label.trim())).size !== options.length) return `‘${item.label}’의 선택지 이름이 중복됩니다.`;
    if (new Set(item.options.map((option) => option.id)).size !== item.options.length) return `‘${item.label}’의 선택지 식별자가 중복됩니다.`;
  }
  return "";
}

export function getMissingConsultationQuestions(form, questions, step = null) {
  return getActiveConsultationQuestions(questions, step).filter((item) => isConsultationQuestionRequired(item) && getConsultationAnswerLabels(form, item).length === 0);
}

export function snapshotConsultation(form, questions, language = "ko") {
  return {
    schemaVersion: 1,
    questions: getActiveConsultationQuestions(questions).map((item) => ({
      id: item.id, field: item.field, label: item.label, group: item.group, kind: item.kind, required: item.required,
      answer: copy(getConsultationAnswer(form, item) ?? (item.kind === "multi" ? [] : "")),
      answerLabels: getConsultationAnswerLabels(form, item, language),
      options: item.options.map(({ id, value, label, archived }) => ({ id, value, label, archived: archived === true })),
    })),
  };
}

export function archiveConsultationQuestion(questions, id, savedIds) {
  return questions.flatMap((item) => item.id !== id ? [item] : savedIds.has(id) ? [{ ...item, archived: true }] : []);
}

export function moveConsultationQuestion(questions, id, direction) {
  const index = questions.findIndex((item) => item.id === id);
  const visible = questions.map((item, originalIndex) => ({ item, originalIndex })).filter(({ item }) => !item.archived);
  const position = visible.findIndex(({ item }) => item.id === id);
  const target = visible[position + direction]?.originalIndex;
  if (index < 0 || target === undefined) return questions;
  const next = [...questions];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
