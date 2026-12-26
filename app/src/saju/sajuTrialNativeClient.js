import { createBusinessNativeExchange } from '../native/businessNativeClient.js';

const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/u.test(value);
const invalid = () => { throw Object.assign(new Error('가상 사주 시험 요청을 확인해 주세요.'), { code: 'SAJU_TRIAL_REQUEST_INVALID' }); };
export function createSajuTrialNativeClient({ getStatus, assertCurrent, invoke } = {}) {
  const exchange = createBusinessNativeExchange(getStatus, { assertCurrent, ...(invoke ? { invoke } : {}) });
  const send = (action, fields = {}) => {
    const status = getStatus();
    if (status?.platform !== 'windows') throw Object.assign(new Error('매장 PC에서 가상 사주 시험을 확인해 주세요.'), { code: 'SAJU_TRIAL_PC_REQUIRED' });
    return exchange({ action, storeId: status.storeId, ...fields });
  };
  return Object.freeze({
    status: () => send('saju.trial.status'),
    generate(input) {
      if (!input || Object.keys(input).sort().join() !== 'caseId,requestId' || !validId(input.caseId) || !validId(input.requestId)) invalid();
      return send('saju.trial.generate', input);
    },
    get(input) {
      if (!input || Object.keys(input).join() !== 'requestId' || !validId(input.requestId)) invalid();
      return send('saju.trial.get', input);
    },
  });
}
