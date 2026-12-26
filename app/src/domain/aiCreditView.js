import { PROGRAM_COPY_OUTPUT_SCHEMA, PROGRAM_COPY_PROMPT_VERSIONS } from '../program-design/programCopyContract.js';
import { validProgramCopyPolicy } from './programCopyPolicy.js';

const fail = () => { throw Object.assign(new Error("AI_CREDIT_RESPONSE_INVALID"), { code: "AI_CREDIT_RESPONSE_INVALID" }); };
const number = value => Number.isSafeInteger(value) && value >= 0;
const states = ["reserved", "processing", "unknown", "succeeded", "failed", "cancelled"];
const exact = (value, keys) => !!value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Object.keys(value).sort().join() === [...keys].sort().join();
const renderedText = (value, max) => typeof value === 'string' && !!value.trim() && value.length <= max
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff{}<>]/u.test(value)
  && !/(?:https?:|www\.|mailto:|javascript:|data:|ftp:)/iu.test(value);
// Provider templates are grounded and rendered by programCopyContract before
// entering this trusted result boundary. Rendered source numbers are legitimate.
export function isProgramCopyCreditResult(value, snapshotId) {
  const output = value?.programCopy;
  return exact(value, ['source', 'snapshotId', 'programCopy']) && ['recorded', 'openai'].includes(value.source)
    && typeof snapshotId === 'string' && /^[a-f0-9]{64}$/u.test(snapshotId) && value.snapshotId === snapshotId
    && exact(output, ['schema', 'promptVersion', 'snapshotId', 'candidates', 'checks', 'reviewRequired'])
    && output.schema === PROGRAM_COPY_OUTPUT_SCHEMA && PROGRAM_COPY_PROMPT_VERSIONS.includes(output.promptVersion)
    && output.snapshotId === snapshotId && output.reviewRequired === true
    && Array.isArray(output.candidates) && output.candidates.length >= 1 && output.candidates.length <= 3
    && new Set(output.candidates.map(row => row?.id)).size === output.candidates.length
    && output.candidates.every(row => exact(row, ['id', 'headline', 'body', 'evidenceIds'])
      && Number.isInteger(row.id) && row.id >= 1 && row.id <= 3 && renderedText(row.headline, 80) && renderedText(row.body, 700)
      && Array.isArray(row.evidenceIds) && row.evidenceIds.length >= 1 && row.evidenceIds.length <= 4
      && new Set(row.evidenceIds).size === row.evidenceIds.length
      && row.evidenceIds.every(id => ['name', 'category', 'description', 'composition'].includes(id)))
    && Array.isArray(output.checks) && output.checks.length <= 3 && output.checks.every(text => renderedText(text, 400));
}
export function validateAiCreditView(value, { organizationId, storeId, accountId = null, report = false } = {}) {
  if (!value || value.schema !== (report ? "BC-HQ-AI-CREDITS-1" : "BC-AI-CREDIT-VIEW-1")
    || value.organizationId !== organizationId || value.storeId !== storeId
    || (report && value.accountId !== accountId)
    || !["included", "purchased", "promotion", "available", "reserved", "consumed", "expired"].every(k => number(value.balance?.[k]))
    || !Array.isArray(value.requests) || value.requests.some(job => typeof job.id !== "string" || typeof job.actorId !== "string"
      || !states.includes(job.state) || !["basic", "comparison", "program_copy"].includes(job.feature) || !number(job.credits)
      || job.feature === 'program_copy' && (job.credits !== 1 || !report && job.result !== null
        && !isProgramCopyCreditResult(job.result, job.snapshotId)))
    || !Array.isArray(value.events) || !Array.isArray(value.grants)) fail();
  if (report) {
    if (value.store?.id !== storeId || !Array.isArray(value.accounts)
      || !["consumed", "pending", "returned"].every(k => number(value.usage?.[k]))
      || value.requests.some(job => "result" in job || "snapshotId" in job || accountId !== null && job.actorId !== accountId)) fail();
  } else if (typeof value.actorId !== "string" || !(value.syntheticOnly === true
      || value.syntheticOnly === false && validProgramCopyPolicy(value.programCopyPolicy))
    || typeof value.trialEnabled !== "boolean" || typeof value.tariffVersion !== "string"
    || !["basic", "comparison"].every(k => typeof value.features?.[k]?.allowed === "boolean" && number(value.features[k].credits))
    || value.features.program_copy !== undefined && (!exact(value.features.program_copy, ['allowed', 'credits'])
      || typeof value.features.program_copy.allowed !== 'boolean' || value.features.program_copy.credits !== 1)) fail();
  return value;
}
