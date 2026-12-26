import { validateProgramCopyInput, validateProgramCopyOutput } from '../program-design/programCopyContract.js';
import { validProgramCopyPolicy } from './programCopyPolicy.js';

export const PROGRAM_COPY_USAGE_SCHEMA = 'BC-HQ-PROGRAM-COPY-USAGE-1';
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const fail = () => { throw Object.assign(new Error('HQ_PROGRAM_COPY_RESPONSE_INVALID'), { code: 'HQ_PROGRAM_COPY_RESPONSE_INVALID' }); };
export function validateProgramCopyRequest(request) {
  try {
    if ('requestId' in request && !id(request.requestId)) fail();
    if (request.action === 'directory.programCopy.execute') {
      if (!digest(request.snapshotId)) fail();
      validateProgramCopyInput(request.input);
    }
  } catch { throw Object.assign(new Error('HQ_DIRECTORY_REQUEST_INVALID'), { code: 'HQ_DIRECTORY_REQUEST_INVALID' }); }
}
export function validProgramCopyUsage(usage) {
  return usage === null || exact(usage, ['inputTokens', 'outputTokens', 'totalTokens'])
    && [usage.inputTokens, usage.outputTokens, usage.totalTokens].every(value => integer(value) && value <= 10000000)
    && usage.inputTokens + usage.outputTokens === usage.totalTokens;
}
function validateEntry(row) {
  if (!exact(row, ['requestId', 'actorId', 'programName', 'snapshotId', 'status', 'createdAt', 'updatedAt', 'source',
    'estimatedMicrousd', 'costMicrousd', 'usage', 'code']) || !id(row.requestId) || !id(row.actorId) || !digest(row.snapshotId)
    || typeof row.programName !== 'string' || row.programName.length > 120
    || !['pending', 'unknown', 'completed', 'failed'].includes(row.status)
    || ![row.createdAt, row.updatedAt].every(integer) || !['openai', 'recorded'].includes(row.source)
    || !integer(row.estimatedMicrousd) || row.costMicrousd !== null && !integer(row.costMicrousd)
    || !validProgramCopyUsage(row.usage) || (row.usage === null) !== (row.costMicrousd === null)
    || row.code !== null && !/^ADVICE_[A-Z_]{1,80}$/.test(row.code)) fail();
}
export function validateProgramCopyView(view, { organizationId, accountId, action, requestId, input } = {}) {
  if (!view || view.schema !== PROGRAM_COPY_USAGE_SCHEMA || view.organizationId !== organizationId || view.accountId !== accountId) fail();
  if (action === 'directory.programCopy.list') {
    const catalog = view.syntheticOnly === false && validProgramCopyPolicy(view.programCopyPolicy);
    if (!exact(view, ['schema', 'organizationId', 'accountId', 'enabled', 'syntheticOnly', 'requests', 'truncated', 'totals',
      ...(catalog ? ['programCopyPolicy', 'notice'] : []), ...(Object.hasOwn(view, 'adviceMemorySupported') ? ['adviceMemorySupported'] : [])])
      || Object.hasOwn(view, 'adviceMemorySupported') && typeof view.adviceMemorySupported !== 'boolean'
      || typeof view.enabled !== 'boolean' || !(view.syntheticOnly === true || catalog) || typeof view.truncated !== 'boolean'
      || catalog && (typeof view.notice !== 'string' || view.notice.length > 1000)
      || !Array.isArray(view.requests) || view.requests.length > 50
      || new Set(view.requests.map(row => row.requestId)).size !== view.requests.length
      || !exact(view.totals, ['requestCount', 'knownCostMicrousd', 'unresolvedCount', 'unknownCostCount'])
      || !Object.values(view.totals).every(integer)) fail();
    view.requests.forEach(validateEntry);
  } else {
    if (!exact(view, ['schema', 'organizationId', 'accountId', 'job', 'output'])) fail();
    validateEntry(view.job);
    if (view.job.requestId !== requestId || view.job.actorId !== accountId
      || view.job.status === 'completed' && !view.output || view.job.status !== 'completed' && view.output !== null) fail();
    if (input && view.output) validateProgramCopyOutput(view.output, input, view.job.snapshotId);
  }
  return view;
}
