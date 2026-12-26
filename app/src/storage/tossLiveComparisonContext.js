import { directoryId } from '../domain/headquartersDirectory.js';

const fail = () => { throw Object.assign(new Error('실제 토스 보관본의 현재 본사·매장 연결을 확인하지 못했습니다. 원본은 유지합니다.'), { code: 'TOSS_LIVE_SCOPE' }); };

// Reuse the existing native, local-only authority read. It checks the current
// PIN grant, applied directory authority and current destination without HTTP.
export async function prepareTossLiveComparisonReadContext(context, exchange, nativeDeviceId) {
  context.assertCurrent();
  if (typeof exchange !== 'function') return { ...context, centralBusiness: { binding: null, storeIds: [] } };
  const reply = await exchange({ action: 'documents.offlineScope', storeId: context.actor.storeId });
  context.assertCurrent();
  if (reply?.available === false && Object.keys(reply).length === 1) return { ...context, centralBusiness: { binding: null, storeIds: [] } };
  const binding = reply?.binding;
  if (!reply || Object.keys(reply).sort().join() !== 'available,binding,localStaffId,nativeDeviceId,role,sourceStoreId,storeId'
    || reply.available !== true || reply.role !== 'director' || reply.sourceStoreId !== context.actor.storeId
    || reply.localStaffId !== context.actor.id || !nativeDeviceId || reply.nativeDeviceId !== nativeDeviceId || !directoryId(reply.storeId)
    || !binding || Object.keys(binding).sort().join() !== 'accountId,authorizationVersion,destinationId,organizationId'
    || !directoryId(binding.organizationId) || !directoryId(binding.accountId) || !Number.isSafeInteger(binding.authorizationVersion)
    || binding.authorizationVersion < 1 || !/^[a-f0-9]{64}$/.test(binding.destinationId)) fail();
  return { ...context, centralBusiness: { binding: structuredClone(binding), role: reply.role, storeId: reply.storeId,
    sourceStoreId: reply.sourceStoreId, storeIds: [reply.storeId] } };
}
