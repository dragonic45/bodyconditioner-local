import { pairedHubClient } from './pairedHubClient.js';
import { benefitBindingFromStatus } from './benefitNativeClient.js';
import { requireBenefitBinding } from '../domain/benefitNativeProtocol.js';
import { validateChartLiveRequest, failChartLive as fail } from '../domain/chartLive.js';
import { validChartDay, validateChartBlocks } from '../domain/chartDocuments.js';
export function createChartLiveClient({getStatus = () => pairedHubClient.getStatus(), invoke = async input => {
  const {invoke: native} = await import('@tauri-apps/api/core');
  return native('hub_chart_live_exchange', {input});
}} = {}) {
  return { async exchange(request, actorId) {
    validateChartLiveRequest(request);
    const status = await getStatus();
    if (!status.nativeAvailable || !['windows','android'].includes(status.platform)) fail('CHART_LIVE_UNAVAILABLE');
    const expected = benefitBindingFromStatus(status);
    if (expected.actorId !== actorId || status.networkConnected !== true) fail('CHART_LIVE_OFFLINE');
    const response = await invoke({expected, request});
    requireBenefitBinding(expected, benefitBindingFromStatus(await getStatus()));
    if (response?.ok !== true || response.version !== 1 || response.realmId !== expected.realmId || response.storeId !== expected.storeId
      || response.customerId !== request.customerId || response.sessionId !== request.sessionId || response.sequence !== request.sequence
      || !Number.isSafeInteger(response.serverSeq) || !Array.isArray(response.previews) || response.previews.length > 4096
      || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false) fail('INVALID_CHART_LIVE_RESPONSE');
    for (const row of response.previews) if (typeof row.previewId !== 'string' || typeof row.author !== 'string'
      || !['pc','mobile'].includes(row.origin) || !validChartDay(row.date) || !validateChartBlocks(row.blocks)
      || !Number.isFinite(Date.parse(row.at)) || !Number.isFinite(Date.parse(row.updatedAt))) fail('INVALID_CHART_LIVE_RESPONSE');
    if (response.restrictedRecordIds !== undefined && (!Array.isArray(response.restrictedRecordIds)
      || response.restrictedRecordIds.length > 10000 || response.restrictedRecordIds.some(id => typeof id !== 'string' || !id || id.length > 128))) fail('INVALID_CHART_LIVE_RESPONSE');
    return response;
  }};
}
export const chartLiveClient = createChartLiveClient();
