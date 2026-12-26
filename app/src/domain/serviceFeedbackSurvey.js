import { canonicalizeJson } from './deviceSync.js';

export const SERVICE_FEEDBACK_SCHEMA = 'BC-SERVICE-FEEDBACK-1';
export const SERVICE_FEEDBACK_QUESTION_VERSION = '2026-11-28.1';
const ratings = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'].map((label, value) => ({ value, label }));
export const SERVICE_FEEDBACK_QUESTIONS = Object.freeze([
  { id: 'serviceUsed', label: '이용한 관리', kind: 'text' },
  { id: 'overall', label: '전반 만족도', kind: 'rating', options: ratings },
  { id: 'staffExplanation', label: '응대/설명', kind: 'rating', options: ratings },
  { id: 'environment', label: '시설/환경', kind: 'rating', options: ratings },
  { id: 'liked', label: '좋았던 점', kind: 'text' },
  { id: 'improvements', label: '불편/개선사항', kind: 'text' },
  { id: 'revisit', label: '재방문 의향', kind: 'choice', options: [
    { value: 'yes', label: '원함' }, { value: 'unsure', label: '모르겠음' }, { value: 'no', label: '생각 없음' },
  ] },
  { id: 'comments', label: '자유의견', kind: 'text' },
].map(question => Object.freeze({ ...question, ...(question.options ? { options: Object.freeze(question.options.map(option => Object.freeze({ ...option }))) } : {}) })));
export const emptyServiceFeedbackAnswers = () => ({ serviceUsed: '', overall: null, staffExplanation: null, environment: null, liked: '', improvements: '', revisit: null, comments: '' });
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const text = (value, max) => typeof value === 'string' && value.length <= max;
const exact = (value, keys) => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === [...keys].sort().join();
export function feedbackFailure(code, message) { return Object.assign(new Error(message), { code }); }
const invalid = () => { throw feedbackFailure('SERVICE_FEEDBACK_INVALID', '후기 항목과 선택값을 확인해주세요. 입력 내용은 그대로 유지됩니다.'); };

export function validateServiceFeedbackAnswers(value) {
  if (!exact(value, SERVICE_FEEDBACK_QUESTIONS.map(question => question.id))) invalid();
  for (const question of SERVICE_FEEDBACK_QUESTIONS) {
    const answer = value[question.id];
    if (question.kind === 'text' ? !text(answer, question.id === 'serviceUsed' ? 500 : 4000)
      : answer !== null && !question.options.some(option => option.value === answer)) invalid();
  }
  return structuredClone(value);
}
export function serviceFeedbackHasAnswers(value) {
  return SERVICE_FEEDBACK_QUESTIONS.some(question => question.kind === 'text' ? !!value?.[question.id]?.trim() : value?.[question.id] != null);
}
export function validateServiceFeedbackQuestions(questions) {
  if (!Array.isArray(questions) || questions.length !== SERVICE_FEEDBACK_QUESTIONS.length) invalid();
  questions.forEach((question, index) => {
    const definition = SERVICE_FEEDBACK_QUESTIONS[index];
    if (!exact(question, definition.options ? ['id', 'label', 'kind', 'options'] : ['id', 'label', 'kind'])
      || question.id !== definition.id || question.kind !== definition.kind || !text(question.label, 150) || !question.label) invalid();
    if (definition.options && (!Array.isArray(question.options) || question.options.length !== definition.options.length
      || question.options.some((option, at) => !exact(option, ['value', 'label']) || option.value !== definition.options[at].value || !text(option.label, 100) || !option.label))) invalid();
  });
  return structuredClone(questions);
}
export function makeServiceFeedbackCommand(answers, { id = crypto.randomUUID(), answeredAt = new Date().toISOString() } = {}) {
  const value = validateServiceFeedbackAnswers(answers);
  if (!serviceFeedbackHasAnswers(value)) throw feedbackFailure('SERVICE_FEEDBACK_EMPTY', '후기 답변을 한 항목 이상 작성해주세요. 빈 양식은 보관하지 않고 출력할 수 있습니다.');
  if (!uuid(id) || !time(answeredAt)) invalid();
  return { schema: 'BC-SERVICE-FEEDBACK-COMMAND-1', id, questionVersion: SERVICE_FEEDBACK_QUESTION_VERSION,
    questions: structuredClone(SERVICE_FEEDBACK_QUESTIONS), answers: value, answeredAt };
}
export function validateServiceFeedbackCommand(command) {
  if (!exact(command, ['schema', 'id', 'questionVersion', 'questions', 'answers', 'answeredAt'])
    || command.schema !== 'BC-SERVICE-FEEDBACK-COMMAND-1' || !uuid(command.id) || !time(command.answeredAt)
    || command.questionVersion !== SERVICE_FEEDBACK_QUESTION_VERSION) invalid();
  validateServiceFeedbackQuestions(command.questions); validateServiceFeedbackAnswers(command.answers);
  if (canonicalizeJson(command.questions) !== canonicalizeJson(SERVICE_FEEDBACK_QUESTIONS) || !serviceFeedbackHasAnswers(command.answers)) invalid();
  return structuredClone(command);
}
export function validateServiceFeedbackRecord(record) {
  if (!exact(record, ['schema', 'id', 'storeId', 'storeName', 'questionVersion', 'questions', 'answers', 'answeredAt', 'savedAt', 'operator', 'inputMode', 'status'])
    || record.schema !== SERVICE_FEEDBACK_SCHEMA || !uuid(record.id) || !text(record.storeId, 160) || !record.storeId
    || !text(record.storeName, 160) || !text(record.questionVersion, 80) || !record.questionVersion || !time(record.answeredAt)
    || record.inputMode !== 'store_pc' || !['saved', 'draft'].includes(record.status)
    || (record.status === 'saved' ? !time(record.savedAt) : record.savedAt !== null)
    || !exact(record.operator, ['id', 'displayName']) || !text(record.operator.id, 160) || !record.operator.id || !text(record.operator.displayName, 160)) invalid();
  validateServiceFeedbackQuestions(record.questions); validateServiceFeedbackAnswers(record.answers);
  return structuredClone(record);
}
export function serviceFeedbackDisplayDraft(answers, { storeId, storeName = '', operator, answeredAt = new Date().toISOString(), id = crypto.randomUUID() }) {
  return { schema: SERVICE_FEEDBACK_SCHEMA, id, storeId, storeName, questionVersion: SERVICE_FEEDBACK_QUESTION_VERSION,
    questions: structuredClone(SERVICE_FEEDBACK_QUESTIONS), answers: validateServiceFeedbackAnswers(answers), answeredAt,
    savedAt: null, operator: { id: operator.id, displayName: operator.displayName ?? operator.name ?? '' }, inputMode: 'store_pc', status: 'draft' };
}
