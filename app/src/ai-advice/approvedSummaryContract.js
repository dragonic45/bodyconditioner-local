// The only store advice content visible to HQ: an explicitly confirmed summary.
// Never accept raw instructions, prompts, model output, customer or payroll fields.
export const ADVICE_SUMMARY_SCHEMA = 'BC-ADVICE-SUMMARY-1';
export const ADVICE_TASKS = ['program_copy', 'sales_basic', 'sales_comparison', 'saju_analysis'];
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/u.test(value);
const fail = () => { throw Object.assign(new Error('확인한 AI 요약의 내용과 범위를 확인해 주세요.'), { code: 'ADVICE_SUMMARY_INVALID' }); };
const exact = (value, keys) => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const text = (value, limit, required = false) => {
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(value)) fail();
  const result = value.replace(/\r\n?/gu, '\n').normalize('NFC').trim();
  if (required && !result || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:01[016789]|0[2-6][1-5]?)[ -]?\d{3,4}[ -]?\d{4}|\d{6}[ -]?[1-4]\d{6}/iu.test(result.normalize('NFKC'))) fail();
  return result;
};
export function validateAdviceSummaryInput(value) {
  if (!exact(value, ['id', 'task', 'requestId', 'summary', 'outcome']) || !id(value.id) || !id(value.requestId) || !ADVICE_TASKS.includes(value.task)) fail();
  return { id: value.id, task: value.task, requestId: value.requestId, summary: text(value.summary, 1200, true), outcome: text(value.outcome, 800) };
}
export function validateAdviceSummaryRow(value, scope = {}) {
  if (!exact(value, ['schema', 'organizationId', 'storeId', 'id', 'task', 'requestId', 'summary', 'outcome', 'revision', 'confirmedBy', 'confirmedAt'])
    || value.schema !== ADVICE_SUMMARY_SCHEMA || ![value.organizationId, value.storeId, value.confirmedBy].every(id)
    || !Number.isSafeInteger(value.revision) || value.revision < 1 || !Number.isSafeInteger(value.confirmedAt) || value.confirmedAt <= 0
    || scope.organizationId && scope.organizationId !== value.organizationId || scope.storeId && scope.storeId !== value.storeId) fail();
  const input = validateAdviceSummaryInput({ id: value.id, task: value.task, requestId: value.requestId, summary: value.summary, outcome: value.outcome });
  if (input.summary !== value.summary || input.outcome !== value.outcome) fail();
  return structuredClone(value);
}
export function validateAdviceSummaryView(value, scope) {
  if (!exact(value, ['schema', 'organizationId', 'storeId', 'summaries', 'truncated']) || value.schema !== ADVICE_SUMMARY_SCHEMA
    || value.organizationId !== scope.organizationId || value.storeId !== scope.storeId || !Array.isArray(value.summaries)
    || value.summaries.length > 50 || typeof value.truncated !== 'boolean') fail();
  const summaries = value.summaries.map(row => validateAdviceSummaryRow(row, scope));
  if (new Set(summaries.map(row => row.id)).size !== summaries.length) fail();
  return { ...value, summaries };
}
