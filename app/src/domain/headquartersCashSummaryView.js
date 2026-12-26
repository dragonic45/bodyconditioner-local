import { latestHeadquartersDailyCloses } from './headquartersDailyAnalytics.js';
import { dailyCloseData } from './employeeDailyCloseCleanup.js';
import { cashSummaryRange, cashSummaryTotals } from './cashSummary.js';
import { canonicalizeJson } from './deviceSync.js';

export function headquartersCashSummaryView(result, dailyCloses = []) {
  cashSummaryRange(result.from, result.to);
  const boundCloses = result.businessBinding ? dailyCloses.filter(row => canonicalizeJson(row.businessBinding ?? null) === canonicalizeJson(result.businessBinding)) : dailyCloses;
  const latest = latestHeadquartersDailyCloses(boundCloses).filter(row => row.businessDate >= result.from && row.businessDate <= result.to);
  const dayCount = 1 + (Date.parse(`${result.to}T00:00:00Z`) - Date.parse(`${result.from}T00:00:00Z`)) / 86400000;
  return result.stores.map(store => {
    const sales = latest.filter(row => row.sourceStoreId === store.id);
    const saleAmount = sales.length ? sales.reduce((sum, row) => sum + dailyCloseData(row).snapshot.total.amount, 0) : null;
    const days = store.state === 'received' ? store.days.map(row => ({ ...row, total: cashSummaryTotals(row.summary) })) : [];
    const total = days.length ? days.reduce((sum, row) => ({ receipt: sum.receipt + row.total.receipt, refund: sum.refund + row.total.refund, net: sum.net + row.total.net }), { receipt: 0, refund: 0, net: 0 }) : null;
    return { ...store, days, total, saleAmount, saleDays: sales.length, expectedDays: dayCount, receivedDays: days.length };
  });
}
