import { activeCashEntries, CASH_METHODS } from './cashLedger.js';
import { getActiveSaleRecords, getSaleBusinessDate } from './salesAnalytics.js';
import { isCustomerListArchived } from './customerListArchive.js';
import { dateKey } from './localAppointments.js';

function checkedRange(from, to) {
  dateKey(from); dateKey(to);
  if (from > to) throw new Error('시작 날짜가 종료 날짜보다 늦습니다. 조회 기간을 확인해주세요.');
}
function checkedAmount(value) {
  if (!Number.isSafeInteger(value)) throw new Error('금액이 비어 있거나 계산 범위를 넘었습니다. 원기록을 확인해주세요.');
  return value;
}
const add = (a, b) => checkedAmount(a + checkedAmount(b));
function selectedCustomer(customer, storeId) {
  if (!storeId || !customer?.id || customer.storeId !== storeId || customer.deletedAt || isCustomerListArchived(customer)) {
    throw new Error('현재 매장의 고객 한 명을 선택해주세요.');
  }
}
function saleAmount(sale) {
  if (sale.internalSaleAmount != null) return checkedAmount(sale.internalSaleAmount);
  if (sale.totals?.internalSaleAmountTotal != null) return checkedAmount(sale.totals.internalSaleAmountTotal);
  if (sale.lines?.length) return sale.lines.reduce((sum, line) => add(sum, line.internalSaleAmount), 0);
  return checkedAmount(undefined);
}

// Customer operational reconciliation only, not a new store-wide sales report
// or automatic allocation of receivables / prepaid balances.
export function buildCustomerCashComparison({ storeId, customer, from, to, visits = [], sales = [], entries = [] }) {
  selectedCustomer(customer, storeId); checkedRange(from, to);
  const localSales = sales.filter(s => s.storeId === storeId && s.customerId === customer.id);
  const localCash = entries.filter(e => e.storeId === storeId && e.customerId === customer.id && !e.deletedAt);
  const visitById = new Map(visits.filter(v => v.storeId === storeId && v.customerId === customer.id).map(v => [v.id, v]));
  const groups = new Map();
  const group = visitId => {
    const key = visitId || '';
    if (!groups.has(key)) {
      const visit = visitById.get(key);
      groups.set(key, { key, visitId: visit && !visit.deletedAt ? visit.id : null,
        label: key ? !visit || visit.deletedAt ? '정리되었거나 확인되지 않는 방문' : `${visit.date} · ${visit.round || '방문'}` : '방문 연결 없음',
        sale: 0, receipt: 0, refund: 0, saleCount: 0, cashCount: 0 });
    }
    return groups.get(key);
  };
  for (const sale of getActiveSaleRecords(localSales)) {
    const date = getSaleBusinessDate(sale, localSales);
    if (!date) throw new Error('판매 날짜를 확인하지 못했습니다. 판매 원기록을 확인해주세요.');
    if (date < from || date > to) continue;
    const target = group(sale.visitId); target.sale = add(target.sale, saleAmount(sale)); target.saleCount++;
  }
  for (const entry of activeCashEntries(localCash)) {
    if (entry.date < from || entry.date > to) continue;
    if (!['receipt', 'refund'].includes(entry.kind)) throw new Error('수납 기록 구분을 확인해주세요.');
    const target = group(entry.visitId);
    target[entry.kind] = add(target[entry.kind], entry.amount); target.cashCount++;
  }
  return [...groups.values()].map(g => ({ ...g, net: checkedAmount(g.receipt - g.refund), difference: checkedAmount(g.sale - g.receipt + g.refund) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ko') || a.key.localeCompare(b.key));
}

// Output allowlist: no employee ID, note, reason, phone, birthday or raw record.
export function prepareCustomerCashStatement({ storeId, storeName = '', customer, from, to, entries = [] }) {
  selectedCustomer(customer, storeId); checkedRange(from, to);
  const local = entries.filter(e => e.storeId === storeId && e.customerId === customer.id && !e.deletedAt);
  const voided = new Set(local.filter(e => e.kind === 'void').map(e => e.referenceId));
  const rows = local.filter(e => e.date >= from && e.date <= to && ['receipt', 'refund'].includes(e.kind))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map(e => {
      if (!Object.hasOwn(CASH_METHODS, e.method) || checkedAmount(e.amount) <= 0) throw new Error('내역서의 수납 금액·수단을 확인해주세요.');
      return { date: e.date, kind: e.kind === 'receipt' ? '수납' : '환급', method: CASH_METHODS[e.method], amount: e.amount, cancelled: voided.has(e.id) };
    });
  let receipt = 0, refund = 0;
  for (const r of rows.filter(r => !r.cancelled)) { if (r.kind === '수납') receipt = add(receipt, r.amount); else refund = add(refund, r.amount); }
  return { title: '수납·환급 내역서', storeName: storeName.trim() || '매장명 미입력', customerName: customer.name, from, to,
    rows, receipt, refund, net: checkedAmount(receipt - refund) };
}
