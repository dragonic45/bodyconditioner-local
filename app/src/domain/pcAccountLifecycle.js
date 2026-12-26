import { directoryId, directoryName } from './headquartersDirectory.js';

export const PC_ACCOUNT_CLOSURE_SCHEMA = 'BC-CENTRAL-ACCOUNT-CLOSURE-1';
export const PC_TERMS_VERSION = 'pc-terms-2026-11-02';
export const PC_PRIVACY_VERSION = 'pc-privacy-2026-11-02';
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...fields].sort().join();
const fail = code => { throw Object.assign(new Error(code), { code }); };
export function validatePcSignupConsent(value) {
  if (!value) fail('HQ_SIGNUP_CONSENT_REQUIRED');
  if (!exact(value, ['termsVersion', 'privacyVersion', 'accepted']) || value.termsVersion !== PC_TERMS_VERSION
    || value.privacyVersion !== PC_PRIVACY_VERSION || value.accepted !== true) fail('HQ_SIGNUP_CONSENT_INVALID');
  return value;
}
export const pcSignupConsent = () => ({ termsVersion: PC_TERMS_VERSION, privacyVersion: PC_PRIVACY_VERSION, accepted: true });
export function validatePcAccountClosureResult(value) {
  const account = value?.account;
  if (!exact(value, ['schema', 'state', 'operationId', 'account', 'lastDirector', 'requestedAt', 'completedAt', 'preservesBusinessRecords'])
    || value.schema !== PC_ACCOUNT_CLOSURE_SCHEMA || !['prepared', 'completed'].includes(value.state)
    || !exact(account, ['accountId', 'displayName', 'role', 'storeId', 'storeName', 'revision'])
    || !directoryId(account.accountId) || !directoryName(account.displayName) || !['director', 'therapist'].includes(account.role)
    || !directoryId(account.storeId) || !directoryName(account.storeName) || !Number.isSafeInteger(account.revision) || account.revision < 1
    || typeof value.lastDirector !== 'boolean' || value.lastDirector && account.role !== 'director' || value.preservesBusinessRecords !== true
    || (value.state === 'prepared' ? value.operationId !== null || value.requestedAt !== null || value.completedAt !== null
      : !directoryId(value.operationId) || !Number.isSafeInteger(value.requestedAt) || value.requestedAt < 0
        || !Number.isSafeInteger(value.completedAt) || value.completedAt < value.requestedAt)) fail('HQ_ACCOUNT_CLOSURE_RESPONSE_INVALID');
  return value;
}
