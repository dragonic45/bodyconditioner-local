import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { canonicalizeJson } from '../../src/domain/deviceSync.js';
import { verifyMobileAccountProofSignature } from "./offlineOnly.js";

export const MOBILE_ACCOUNT_AUTHOR_SCHEMA = 'BC-MOBILE-ACCOUNT-AUTHOR-1';
export const MOBILE_ACCOUNT_APPROVAL_SCHEMA = 'BC-MOBILE-ACCOUNT-APPROVAL-1';
const MAX_WORK_MILLIS = 86_400_000;
const fail = suffix => { const code = `HQ_MOBILE_ACCOUNT_${suffix}`; throw Object.assign(new Error(code), { code }); };
const exact = (value, fields) => value && Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).length === fields.length
  && fields.every(field => Object.hasOwn(value, field) && Object.hasOwn(Object.getOwnPropertyDescriptor(value, field), 'value'));
const id = value => typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const hash = value => createHash('sha256').update(canonicalizeJson(value)).digest('hex');
const same = (left, right) => canonicalizeJson(left) === canonicalizeJson(right);
const isoTime = value => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return positive(at) && new Date(at).toISOString() === value ? at : null;
};
const storedTime = value => positive(value) ? value : isoTime(value);
const mappingFields = ['organizationId', 'centralStoreId', 'centralAccountId', 'centralAuthorizationVersion',
  'localStaffId', 'localStaffAuthVersion', 'localStoreId', 'role'];
const sourceFields = ['deviceId', 'realmId', 'storeId', 'platform', 'status', 'grantEpoch', 'publicKeyFingerprint', 'authorityInstanceId'];
const destinationFields = ['endpoint', 'organizationId', 'audienceId', 'issuerFingerprint256'];
const bindingFields = ['realmId', 'deviceId', 'deviceKeyHash', 'deviceGrantEpoch', 'sourceDeviceId', 'source', 'mapping', 'destination'];

export function mobileAccountOfflineAuthorId({ approvalId, operationId }) {
  if (!hex(approvalId) || !/^MOBILEAUTH-[a-f0-9]{48}$/.test(operationId ?? '')) fail('AUTHORIZATION_INVALID');
  return `offline_author_${createHash('sha256').update(`${MOBILE_ACCOUNT_AUTHOR_SCHEMA}\n${canonicalizeJson({ approvalId, operationId })}`).digest('base64url')}`;
}
function validateApproval(approval, current) {
  if (!exact(approval, ['schema', 'approvalId', ...bindingFields, 'approvedAt']) || approval.schema !== MOBILE_ACCOUNT_APPROVAL_SCHEMA
    || !hex(approval.approvalId) || !isoTime(approval.approvedAt)
    || !exact(current, [...bindingFields, ...(Object.hasOwn(current ?? {}, 'displayName') ? ['displayName'] : [])])
    || !bindingFields.every(field => same(approval[field], current[field]))) fail('APPROVAL_CHANGED');
  const { approvalId, approvedAt, ...metadata } = approval;
  if (hash(metadata) !== approvalId) fail('APPROVAL_CHANGED');
  const m = approval.mapping, s = approval.source, d = approval.destination;
  if (!['realmId', 'deviceId', 'sourceDeviceId'].every(field => id(approval[field])) || !hex(approval.deviceKeyHash) || !positive(approval.deviceGrantEpoch)
    || !exact(m, mappingFields) || !['organizationId', 'centralStoreId', 'centralAccountId', 'localStaffId', 'localStoreId'].every(field => id(m[field]))
    || !positive(m.centralAuthorizationVersion) || !positive(m.localStaffAuthVersion) || !['director', 'therapist'].includes(m.role)
    || !exact(s, sourceFields) || !['deviceId', 'realmId', 'storeId', 'authorityInstanceId'].every(field => id(s[field]))
    || !['pc', 'windows'].includes(s.platform) || s.status !== 'active' || !positive(s.grantEpoch)
    || !/^sha256:[A-Za-z0-9_-]{43}$/.test(s.publicKeyFingerprint ?? '') || s.realmId !== approval.realmId
    || s.storeId !== m.localStoreId || s.deviceId !== approval.sourceDeviceId
    || !exact(d, destinationFields) || d.organizationId !== m.organizationId || !id(d.audienceId)
    || !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(d.issuerFingerprint256 ?? '')) fail('APPROVAL_CHANGED');
  let endpoint;
  try { endpoint = new URL(d.endpoint); } catch { fail('APPROVAL_CHANGED'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || endpoint.port || !endpoint.pathname.endsWith('/hq/v1/mobile-account-login')) fail('APPROVAL_CHANGED');
  return { m, d };
}

// `approval` and `current` MUST come from the PC's protected approval table and
// current registered device/staff/directory state. Never pass the phone's copy
// as either argument. This pure helper does not insert an author or a session.
export function verifyMobileAccountAuthorEvidence({ accountProof: evidence, approval, current, now = Date.now }) {
  const at = typeof now === 'function' ? now() : now;
  if (!positive(at)) fail('AUTHORIZATION_INVALID');
  const { m, d } = validateApproval(approval, current);
  if (!exact(evidence, ['schema', 'approvalId', 'proof', 'sessionHours', 'expiresAt']) || evidence.schema !== MOBILE_ACCOUNT_AUTHOR_SCHEMA
    || evidence.approvalId !== approval.approvalId || !Number.isInteger(evidence.sessionHours) || evidence.sessionHours < 8 || evidence.sessionHours > 24)
    fail('AUTHORIZATION_INVALID');
  const checked = verifyMobileAccountProofSignature(evidence.proof, { fingerprint256: d.issuerFingerprint256,
    audienceId: d.audienceId, deviceId: approval.deviceId, deviceKeyHash: approval.deviceKeyHash });
  const p = checked.payload, issuedAt = isoTime(p.issuedAt), expiresAt = isoTime(evidence.expiresAt);
  if (p.organizationId !== m.organizationId || p.accountId !== m.centralAccountId || p.storeId !== m.centralStoreId
    || p.role !== m.role || p.authorizationVersion !== m.centralAuthorizationVersion) fail('APPROVAL_CHANGED');
  if (issuedAt < isoTime(approval.approvedAt) || issuedAt > at || expiresAt !== issuedAt + evidence.sessionHours * 3_600_000
    || expiresAt - issuedAt > MAX_WORK_MILLIS) fail('AUTHOR_TIME_INVALID');
  const authorId = mobileAccountOfflineAuthorId({ approvalId: approval.approvalId, operationId: p.operationId });
  return { approvalId: approval.approvalId, receiptHash: hash(evidence), proofIssuedAt: issuedAt, authorExpiresAt: expiresAt,
    accountProof: structuredClone(evidence), offlineAuthorization: { id: authorId, staffId: m.localStaffId,
      displayName: typeof current.displayName === 'string' && id(current.displayName) ? current.displayName : m.localStaffId,
      role: m.role, storeId: m.localStoreId, realmId: approval.realmId, deviceId: approval.deviceId,
      issuedAt: p.issuedAt, authVersion: m.localStaffAuthVersion, centralSessionExpiresAt: expiresAt } };
}
export function validateMobileAccountAuthorization({ authorization, approval, current, now = Date.now, knownAuthor = null }) {
  if (!exact(authorization, ['accountProof', 'offlineAuthorizationId', 'resumeSecret'])) fail('AUTHORIZATION_INVALID');
  const result = verifyMobileAccountAuthorEvidence({ accountProof: authorization.accountProof, approval, current, now });
  const { receiptHash, proofIssuedAt: issuedAt, authorExpiresAt: expiresAt } = result, author = result.offlineAuthorization;
  const authorId = author.id, m = approval.mapping;
  const secret = authorization.resumeSecret;
  if (authorization.offlineAuthorizationId !== authorId || typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret)
    || Buffer.from(secret, 'base64url').length !== 32 || Buffer.from(secret, 'base64url').toString('base64url') !== secret) fail('AUTHORIZATION_INVALID');
  if (knownAuthor !== null && (!exact(knownAuthor, ['id', 'receiptHash', 'issuedAt', 'expiresAt', 'staffId', 'role', 'authVersion', 'deviceId', 'storeId', 'secretMatches'])
    || knownAuthor.id !== authorId || knownAuthor.receiptHash !== receiptHash || knownAuthor.secretMatches !== true
    || storedTime(knownAuthor.issuedAt) !== issuedAt || storedTime(knownAuthor.expiresAt) !== expiresAt
    || knownAuthor.staffId !== m.localStaffId || knownAuthor.role !== m.role || knownAuthor.authVersion !== m.localStaffAuthVersion
    || knownAuthor.deviceId !== approval.deviceId || knownAuthor.storeId !== m.localStoreId)) fail('AUTHOR_REUSED');
  return { ...result, status: knownAuthor ? 'already-adopted' : 'adopted', offlineAuthorization: { ...author, resumeSecret: secret } };
}

// Returning to the PC after receipt/work expiry remains valid for work authored
// within the proven lease. This does NOT permit new work after the lease ends.
export function verifyMobileAccountAuthorTime(verifiedAuthorization, authoredAt) {
  const at = storedTime(authoredAt), start = verifiedAuthorization?.proofIssuedAt, end = verifiedAuthorization?.authorExpiresAt;
  if (!positive(start) || !positive(end) || end <= start || end - start > MAX_WORK_MILLIS || at === null || at < start || at >= end)
    fail('AUTHOR_TIME_INVALID');
  return true;
}
