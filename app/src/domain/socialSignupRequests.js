import { directoryId, directoryName } from './headquartersDirectory.js';

const fail = () => { throw Object.assign(new Error('직원 참여 요청을 확인하지 못했습니다.'), { code: 'HQ_CENTRAL_SOCIAL_REQUEST_INVALID' }); };
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).sort().join() === [...keys].sort().join();
const positive = value => Number.isSafeInteger(value) && value > 0;

export function validateSocialSignupManagementRequest(value) {
  if (['inviteList', 'inviteCreate', 'inviteResend', 'inviteRevoke'].includes(value?.action)) {
    const fields = ['action', 'storeId', ...(value.action === 'inviteList' ? (Object.hasOwn(value, 'afterId') ? ['afterId'] : [])
      : value.action === 'inviteCreate' ? ['managementOperationId', 'displayName', 'email', 'accountId', 'expectedAccountRevision']
        : ['managementOperationId', 'invitationId', 'expectedRevision'])];
    if (!exact(value, fields) || !directoryId(value.storeId)
      || value.action === 'inviteList' && value.afterId != null && !directoryId(value.afterId)
      || value.action !== 'inviteList' && !directoryId(value.managementOperationId)
      || value.action === 'inviteCreate' && (!directoryName(value.displayName) || value.displayName !== value.displayName.trim()
        || typeof value.email !== 'string' || value.email.length > 254 || value.email !== value.email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.email)
        || (value.accountId === null ? value.expectedAccountRevision !== null : !directoryId(value.accountId) || !positive(value.expectedAccountRevision)))
      || ['inviteResend', 'inviteRevoke'].includes(value.action) && (!directoryId(value.invitationId) || !positive(value.expectedRevision))) fail();
    return structuredClone(value);
  }
  const fields = ['action', 'storeId', ...(value?.action === 'list'
    ? (Object.hasOwn(value, 'afterId') ? ['afterId'] : [])
    : ['requestId', 'expectedRevision', 'managementOperationId'])];
  if (!exact(value, fields) || !['list', 'approve', 'reject'].includes(value.action) || !directoryId(value.storeId)
    || value.action === 'list' && value.afterId != null && !directoryId(value.afterId)
    || value.action !== 'list' && (!directoryId(value.requestId) || !positive(value.expectedRevision)
      || !directoryId(value.managementOperationId))) fail();
  return structuredClone(value);
}

export function validateSocialSignupManagementResult(request, value) {
  if (request.action.startsWith('invite')) {
    const row = item => {
      if (!exact(item, ['invitationId', 'accountId', 'displayName', 'storeId', 'storeName', 'maskedEmail', 'state', 'revision', 'expiresAt', 'updatedAt', 'deliveryState'])
        || !directoryId(item.invitationId) || !directoryId(item.accountId) || item.storeId !== request.storeId
        || !directoryName(item.displayName) || !directoryName(item.storeName) || !positive(item.revision)
        || !positive(item.expiresAt) || !positive(item.updatedAt) || typeof item.maskedEmail !== 'string' || item.maskedEmail.length > 320 || !item.maskedEmail.includes('*')
        || !['pending', 'expired', 'accepted', 'revoked'].includes(item.state) || !['sending', 'sent', 'failed'].includes(item.deliveryState)) fail();
    };
    if (request.action === 'inviteList') {
      if (!exact(value, ['items', 'nextAfterId']) || !Array.isArray(value.items) || value.items.length > 50
        || value.nextAfterId !== null && !directoryId(value.nextAfterId)) fail();
      value.items.forEach(row); if (new Set(value.items.map(item => item.invitationId)).size !== value.items.length) fail();
    } else {
      row(value);
      if (request.invitationId && value.invitationId !== request.invitationId
        || request.action === 'inviteCreate' && request.accountId !== null && value.accountId !== request.accountId
        || request.action === 'inviteRevoke' && value.state !== 'revoked') fail();
    }
    return structuredClone(value);
  }
  const row = value => {
    if (!exact(value, ['requestId', 'state', 'revision', 'storeId', 'storeName', 'displayName', 'provider', 'maskedEmail', 'requestedAt', 'updatedAt', 'accountId'])
      || !directoryId(value.requestId) || value.storeId !== request.storeId || !positive(value.revision)
      || !['pending', 'approved', 'rejected', 'withdrawn'].includes(value.state)
      || !directoryName(value.storeName) || !directoryName(value.displayName) || !['google', 'naver'].includes(value.provider)
      || typeof value.maskedEmail !== 'string' || value.maskedEmail.length > 320 || !value.maskedEmail.includes('*')
      || !positive(value.requestedAt) || !positive(value.updatedAt) || value.updatedAt < value.requestedAt
      || (value.state === 'approved' ? !directoryId(value.accountId) : value.accountId !== null)) fail();
    return value;
  };
  if (request.action === 'list') {
    if (!exact(value, ['items', 'nextAfterId']) || !Array.isArray(value.items) || value.items.length > 50
      || value.nextAfterId !== null && !directoryId(value.nextAfterId)) fail();
    value.items.forEach(row);
    if (new Set(value.items.map(item => item.requestId)).size !== value.items.length) fail();
  } else {
    row(value);
    if (value.requestId !== request.requestId || value.state !== (request.action === 'approve' ? 'approved' : 'rejected')) fail();
  }
  return structuredClone(value);
}
