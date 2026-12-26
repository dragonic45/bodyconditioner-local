import { validChartDay, validateChartBlocks } from './chartDocuments.js';
export const CHART_LIVE_PATH = '/charts/v1/live';
export const CHART_LIVE_MAX_BYTES = 240 * 1024;
export const CHART_LIVE_TTL_MS = 15_000;
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const id = v => typeof v === 'string' && v.length > 0 && v.length <= 160;
export const failChartLive = (code = 'INVALID_CHART_LIVE_REQUEST') => { throw Object.assign(new Error(code), {code}); };
export function validateChartLiveRequest(value) {
  if (!exact(value, ['version','customerId','sessionId','sequence','records']) || value.version !== 1
    || !id(value.customerId) || !/^[0-9a-f-]{36}$/i.test(value.sessionId ?? '') || !Number.isSafeInteger(value.sequence) || value.sequence < 1
    || !Array.isArray(value.records) || value.records.length > 32
    || new TextEncoder().encode(JSON.stringify(value)).length > CHART_LIVE_MAX_BYTES) failChartLive();
  const seen = new Set();
  for (const row of value.records) {
    if (!exact(row, ['recordId','date','at','baseRevision','blocks']) || !/^CHART-DOC-[0-9a-f-]{36}$/i.test(row.recordId ?? '')
      || seen.has(row.recordId) || !validChartDay(row.date) || !Number.isFinite(Date.parse(row.at))
      || !Number.isSafeInteger(row.baseRevision) || row.baseRevision < 0 || !validateChartBlocks(row.blocks)) failChartLive();
    seen.add(row.recordId);
  }
  return value;
}
export function chartLiveDrafts(records, isDirty) {
  return records.filter(row => !row.saved?.deletedAt && !row.trashed && !row.remoteDeleted).filter(isDirty).map(row => ({recordId:row.id, date:row.date, at:row.at,
    baseRevision:row.draft.baseRevision, blocks:structuredClone(row.draft.content.blocks)}));
}
