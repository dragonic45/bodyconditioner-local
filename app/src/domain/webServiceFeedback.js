import {
  SERVICE_FEEDBACK_QUESTIONS, SERVICE_FEEDBACK_QUESTION_VERSION,
  validateServiceFeedbackAnswers, validateServiceFeedbackQuestions, serviceFeedbackHasAnswers,
} from './serviceFeedbackSurvey.js';

export const WEB_SERVICE_FEEDBACK_SCHEMA = 'BC-WEB-SERVICE-FEEDBACK-1';
export const WEB_SERVICE_FEEDBACK_DAYS = 30;
export const webFeedbackId = value => typeof value === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

export function makeWebServiceFeedback({ id, business, answers, receivedAt, expiresAt }) {
  return validateWebServiceFeedback({
    schema: WEB_SERVICE_FEEDBACK_SCHEMA,
    id,
    businessId: business.id,
    storeName: business.name,
    questionVersion: SERVICE_FEEDBACK_QUESTION_VERSION,
    questions: SERVICE_FEEDBACK_QUESTIONS,
    answers,
    receivedAt,
    expiresAt,
  });
}

export function validateWebServiceFeedback(value) {
  if (!value || value.schema !== WEB_SERVICE_FEEDBACK_SCHEMA || !webFeedbackId(value.id)
    || !webFeedbackId(value.businessId) || typeof value.storeName !== 'string' || !value.storeName.trim()
    || value.storeName.length > 160 || value.questionVersion !== SERVICE_FEEDBACK_QUESTION_VERSION
    || typeof value.receivedAt !== 'string' || typeof value.expiresAt !== 'string'
    || Date.parse(value.expiresAt) - Date.parse(value.receivedAt) !== WEB_SERVICE_FEEDBACK_DAYS * 86_400_000) {
    throw new Error('웹 후기의 매장과 보관 정보를 확인해 주세요.');
  }
  const questions = validateServiceFeedbackQuestions(value.questions);
  const answers = validateServiceFeedbackAnswers(value.answers);
  if (!serviceFeedbackHasAnswers(answers)) throw new Error('후기 답변을 한 항목 이상 작성해 주세요.');
  return {
    schema: WEB_SERVICE_FEEDBACK_SCHEMA, id: value.id, businessId: value.businessId, storeName: value.storeName,
    questionVersion: value.questionVersion, questions, answers, receivedAt: value.receivedAt, expiresAt: value.expiresAt,
  };
}
