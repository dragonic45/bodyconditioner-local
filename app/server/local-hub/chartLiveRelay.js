import { CHART_LIVE_TTL_MS, validateChartLiveRequest, failChartLive as fail } from '../../src/domain/chartLive.js';
import { activeCustomerUseTargets } from '../../src/domain/customerDataUseControl.js';
const relays = new WeakMap();
// Transient previews only: never enter the durable chart/outbox, logs or HQ.
// Both authenticated PC RPC and paired TLS use the SAME hub-scoped relay.
export function chartLiveRelay(hub) {
  if (!relays.has(hub)) relays.set(hub, createChartLiveRelay({hub}));
  return relays.get(hub);
}
export function createChartLiveRelay({hub, now = Date.now}) {
  const sessions = new Map();
  return { exchange(raw, identity, stillAuthorized) {
    const input = validateChartLiveRequest(raw), at = now();
    if (!identity?.storeId || !identity?.deviceId || !identity?.staffId || !['pc','mobile'].includes(identity.origin)
      || !['therapist','director','hq'].includes(identity.role) || typeof stillAuthorized !== 'function' || !stillAuthorized()) fail('AUTH_REQUIRED');
    for (const [key, entry] of sessions) if (at - entry.at > CHART_LIVE_TTL_MS || !entry.stillAuthorized()) sessions.delete(key);
    const head = hub.getRecordHead('customerWorkspaces', input.customerId);
    if (!head || head.tombstone || head.payload?.storeId !== identity.storeId) fail('CHART_LIVE_CUSTOMER_NOT_READY');
    const restricted = new Set(activeCustomerUseTargets(hub.customerDataUseControls?.(identity.storeId, input.customerId) ?? [])
      .filter(target => target.storeName === 'chartSessions').map(target => target.recordId));
    const key = JSON.stringify([identity.storeId, identity.deviceId, identity.staffId, input.customerId, input.sessionId]);
    const previous = sessions.get(key);
    if (!previous && sessions.size >= 128) fail('CHART_LIVE_BUSY');
    if (!previous || input.sequence > previous.sequence) {
      sessions.set(key, {at, sequence:input.sequence, customerId:input.customerId, sessionId:input.sessionId,
        identity:{...identity}, records:structuredClone(input.records.filter(record => !restricted.has(record.recordId))), stillAuthorized});
    }
    const previews = [];
    for (const [otherKey, entry] of sessions) {
      if (otherKey === key || entry.identity.storeId !== identity.storeId || entry.customerId !== input.customerId) continue;
      for (const record of entry.records.filter(record => !restricted.has(record.recordId))) previews.push({...structuredClone(record),
        previewId:JSON.stringify([entry.identity.deviceId, entry.sessionId, record.recordId]),
        origin:entry.identity.origin, author:entry.identity.displayName, updatedAt:new Date(entry.at).toISOString()});
    }
    if (new TextEncoder().encode(JSON.stringify(previews)).length > 750 * 1024) fail('CHART_LIVE_BUSY');
    return {ok:true, version:1, realmId:hub.realmId, storeId:identity.storeId, customerId:input.customerId,
      sessionId:input.sessionId, sequence:input.sequence, serverSeq:head.serverSeq, previews, restrictedRecordIds:[...restricted],
      syntheticDataOnly:true, realCustomerDataAllowed:false};
  }};
}
