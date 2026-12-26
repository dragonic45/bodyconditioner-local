import { isCustomerListArchived } from './customerListArchive.js';
import { activeCashEntries } from './cashLedger.js';
import { getActiveSaleRecords } from './salesAnalytics.js';
import { shopDateKey } from '../shopDate.js';
import { formatWon } from '../money.js';

// A read-only index of existing work. A booking or elapsed time never creates
// a visit, a completed service, a sale, or a payment status.
export function buildDailyWork({ storeId, date, customers = [], appointments = [], visits = [],
  careRecords = [], chartSessions = [], sales = [], cashEntries = null, settlementCharges = null, showCancelled = false }) {
  const people = new Map(customers.filter(c => c.storeId === storeId && !c.deletedAt && !isCustomerListArchived(c)).map(c => [c.id, c]));
  const localVisits = visits.filter(v => v.storeId === storeId && people.has(v.customerId));
  const localSales = getActiveSaleRecords(sales.filter(s => s.storeId === storeId && people.has(s.customerId)));
  const cash = cashEntries === null ? null : activeCashEntries(cashEntries.filter(e => e.storeId === storeId && people.has(e.customerId)));
  const used = new Set(), result = [];
  const row = (booking, visit, removed = false) => {
    const customer = people.get(booking?.customerId ?? visit.customerId);
    const saved = visit && [...careRecords, ...chartSessions].some(r => !r.deletedAt && r.storeId === storeId && r.customerId === customer.id && r.visitId === visit.id);
    const money = cash === null ? null : cash.filter(e => {
      return e.customerId === customer.id && visit && e.visitId === visit.id;
    });
    const charges = visit && settlementCharges !== null ? settlementCharges.filter(entry => entry.customerId === customer.id && entry.visitId === visit.id && entry.status !== 'void') : [];
    let settlement = null;
    if (settlementCharges !== null) {
      if (!visit) settlement = '방문 연결 전';
      else if (!charges.length) settlement = '확정 청구 없음';
      else if (charges.some(entry => !['unpaid', 'partial', 'settled'].includes(entry.status) || !Number.isSafeInteger(entry.outstanding) || entry.outstanding < 0)) settlement = '청구·충당 확인 필요';
      else {
        const outstanding = charges.reduce((sum, entry) => sum + entry.outstanding, 0);
        settlement = !Number.isSafeInteger(outstanding) ? '청구·충당 확인 필요' : outstanding > 0 ? `외상 ${formatWon(outstanding)}` : '확정 청구 충당 완료';
      }
    }
    result.push({ key: `${booking?.id ?? 'visit'}:${visit?.id ?? 'none'}`, customer, appointment: booking ?? null, visit: visit ?? null,
      time: Number.isInteger(booking?.start) ? booking.start : null, removedVisit: removed,
      chart: visit ? saved ? '저장 기록 있음' : '저장 기록 없음' : removed ? '연결 방문 정리됨' : '방문 연결 전',
      sale: visit ? localSales.some(s => s.customerId === customer.id && s.visitId === visit.id) ? '판매 기록 있음' : '판매 기록 없음' : '방문 연결 전',
      cash: money === null ? null : !visit ? '방문 연결 전' : money.length ? money.some(e => e.kind === 'refund') ? '수납·환급 기록 확인' : '수납 기록 있음' : '연결 수납 없음',
      settlement,
    });
  };
  for (const booking of appointments.filter(b => b.storeId === storeId && !b.deletedAt && b.date === date && people.has(b.customerId)
    && (b.status === 'booked' || showCancelled && b.status === 'cancelled'))) {
    const linked = localVisits.filter(v => v.customerId === booking.customerId && v.appointmentLink?.snapshot?.id === booking.id);
    const live = linked.filter(v => !v.deletedAt);
    if (!live.length) row(booking, null, linked.length > 0);
    for (const visit of live) { row(booking, visit); used.add(visit.id); }
  }
  for (const visit of localVisits.filter(v => !v.deletedAt && shopDateKey(v.date ?? v.createdAt) === date && !used.has(v.id))) row(null, visit);
  return result.sort((a, b) => (a.time ?? 1440) - (b.time ?? 1440) || a.customer.name.localeCompare(b.customer.name, 'ko') || a.key.localeCompare(b.key));
}
