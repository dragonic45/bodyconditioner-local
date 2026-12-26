import { canonicalizeJson } from './deviceSync.js';
import { activeCashEntries, CASH_METHODS, refundableCashAmount } from './cashLedger.js';
import { getActiveSaleRecords, getSaleBusinessDate } from './salesAnalytics.js';
import { isBenefitUsageEntry } from './benefitUsagePolicy.js';
import { isCustomerListArchived } from './customerListArchive.js';
import { customerSettlementSummary } from './customerSettlementSummary.js';
import { ledgerGuardianRequired } from './customerLedger.js';

export const CUSTOMER_SETTLEMENT_SCHEMA = 'BC-CUSTOMER-SETTLEMENT-1';
export const settlementEntryId = (storeId, requestId) => `settlement:${JSON.stringify([storeId, requestId])}`;
export const settlementError = (suffix, message) => Object.assign(new Error(message), { code: `CUSTOMER_SETTLEMENT_${suffix}` });
const fail = (suffix, message) => { throw settlementError(suffix, message); };
const ref = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value);
const money = value => Number.isSafeInteger(value) && value > 0;
const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 120 && !/[\u0000-\u001f\u007f]/.test(value);
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const add = (a, b) => { const result = a + b; if (!Number.isSafeInteger(result)) fail('DATA', '정산 금액의 계산 범위를 확인해주세요.'); return result; };
const scoped = (rows, storeId, customerId) => rows.filter(row => row.storeId === storeId && row.customerId === customerId);
export const settlementCashBasis = row => ({ ...Object.fromEntries(['id', 'storeId', 'customerId', 'kind', 'date', 'amount', 'method', 'referenceId', 'visitId']
  .map(key => [key, row[key] ?? null])), ...(row.ledgerPurpose === undefined ? {} : { ledgerPurpose: row.ledgerPurpose }) });
export const settlementBenefitBasis = row => ({ ...Object.fromEntries(['id', 'storeId', 'customerId', 'accountId', 'action', 'benefitType', 'unit', 'delta', 'usageDelta', 'visitId', 'programId', 'originalEntryId']
  .map(key => [key, row[key] ?? null])), ...(row.ledgerChargeId === undefined ? {} : { ledgerChargeId: row.ledgerChargeId }) });
export const settlementSaleBasis = row => Object.fromEntries(['id', 'storeId', 'customerId', 'visitId', 'action', 'status', 'programId', 'quantity', 'internalSaleAmount', 'originalEntryId', 'originalRecordId']
  .map(key => [key, row[key] ?? null]));
export function settlementSaleRootId(sale, sales) {
  const byId = new Map(sales.map(row => [row.id, row])), seen = new Set(); let current = sale;
  while (current?.originalEntryId || current?.originalRecordId) {
    if (seen.has(current.id)) fail('DATA', '판매 원기록의 참조가 순환합니다.');
    seen.add(current.id); const prior = byId.get(current.originalEntryId ?? current.originalRecordId);
    if (!prior) break; current = prior;
  }
  return current.id;
}

export function validateSettlementInput(input) {
  const fields = ['requestId', 'storeId', 'customerId', 'customerRevision', 'expectedRevision', 'confirmed', 'kind'];
  const extra = { charge: ['visitId', 'saleEntryId', 'date', 'amount', 'label'], cash: ['chargeId', 'cashEntryId', 'amount'],
    benefit: ['chargeId', 'benefitEntryId', 'amount'], reverse: ['originalEntryId', 'reason'] }[input?.kind];
  if (!extra || !input || Object.keys(input).sort().join() !== [...fields, ...extra].sort().join()
    || !uuid(input.requestId) || !ref(input.storeId) || !ref(input.customerId) || input.confirmed !== true
    || !Number.isSafeInteger(input.customerRevision) || input.customerRevision < 0
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail('INPUT', '확인할 고객·청구·저장 요청을 다시 확인해주세요.');
  if (input.kind === 'charge') {
    const date = new Date(`${input.date}T00:00:00Z`);
    if (!/^\d{4}-\d\d-\d\d$/.test(input.date ?? '') || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== input.date
      || !Number.isSafeInteger(input.amount) || input.amount < 0 || !text(input.label)
      || [input.visitId, input.saleEntryId].some(value => value !== null && !ref(value))) fail('INPUT', '관리 날짜·내용·최종 관리비를 확인해주세요.');
  } else if (['cash', 'benefit'].includes(input.kind)) {
    if (!ref(input.chargeId) || !ref(input[input.kind === 'cash' ? 'cashEntryId' : 'benefitEntryId']) || !money(input.amount))
      fail('INPUT', '충당할 청구·원기록과 금액을 확인해주세요.');
  } else if (!ref(input.originalEntryId) || !text(input.reason)) fail('INPUT', '취소할 정산 원기록과 사유를 확인해주세요.');
  return input;
}

export function validateSettlementEntry(entry) {
  if (!entry || entry.schema !== CUSTOMER_SETTLEMENT_SCHEMA || entry.immutable !== true || entry.revision !== 1
    || !ref(entry.actorId) || !ref(entry.deviceId) || !Number.isFinite(Date.parse(entry.createdAt))
    || entry.id !== settlementEntryId(entry.storeId, entry.requestId) || !entry.basis || typeof entry.basis !== 'object') fail('DATA', '보관한 정산 원문을 확인하지 못했습니다.');
  validateSettlementInput(entry.command);
  if (entry.kind !== entry.command.kind || entry.storeId !== entry.command.storeId || entry.customerId !== entry.command.customerId
    || entry.requestId !== entry.command.requestId || entry.original !== canonicalizeJson(entry.command)) fail('DATA', '정산 원문과 저장 요청이 다릅니다.');
  const { fingerprint, ...original } = entry;
  if (fingerprint !== canonicalizeJson(original)) fail('DATA', '보관한 정산 기록이 변경되었습니다.');
  if (entry.kind === 'charge' ? entry.basis.visitId !== null && !ref(entry.basis.visitId)
      || entry.basis.sale === null !== (entry.command.saleEntryId === null)
      || entry.basis.sale && (entry.basis.sale.id !== entry.command.saleEntryId || !ref(entry.basis.saleRootId))
      || entry.command.visitId === null && entry.command.saleEntryId === null && entry.basis.manual !== true
    : ['cash', 'benefit'].includes(entry.kind) ? !entry.basis.source || entry.basis.source.id !== entry.command[entry.kind === 'cash' ? 'cashEntryId' : 'benefitEntryId']
      || entry.basis.source.storeId !== entry.storeId || entry.basis.source.customerId !== entry.customerId
    : entry.basis.originalEntryId !== entry.command.originalEntryId) fail('DATA', '정산 원기록의 참조가 올바르지 않습니다.');
  return entry;
}

/** Customer-local references only. Never turn a booking, sales total or benefit balance into a debt automatically. */
export function buildCustomerSettlement({ storeId, customer, visits = [], sales = [], cashEntries = [], benefitEntries = [], benefitAccounts = null, entries = [] }, { includeDeletedCustomer = false } = {}) {
  if (!customer || customer.id == null || customer.storeId !== storeId
    || (customer.deletedAt || isCustomerListArchived(customer)) && !(includeDeletedCustomer && customer.deletedAt))
    fail('CUSTOMER', '현재 매장의 사용 중인 고객을 선택해주세요.');
  const local = scoped(entries, storeId, customer.id).map(validateSettlementEntry);
  if (new Set(local.map(row => row.id)).size !== local.length) fail('DATA', '정산 기록이 중복돼 있습니다.');
  const byId = new Map(local.map(row => [row.id, row])), reversed = new Set();
  for (const row of local.filter(row => row.kind === 'reverse')) {
    const original = byId.get(row.command.originalEntryId);
    if (!original || original.kind === 'reverse' || reversed.has(original.id)) fail('DATA', '정산 취소 원기록의 연결을 확인해주세요.');
    reversed.add(original.id);
  }
  const live = local.filter(row => row.kind !== 'reverse' && !reversed.has(row.id));
  const charges = local.filter(row => row.kind === 'charge'), allocations = live.filter(row => ['cash', 'benefit'].includes(row.kind));
  for (const row of allocations) if (!byId.has(row.command.chargeId) || byId.get(row.command.chargeId).kind !== 'charge' || reversed.has(row.command.chargeId))
    fail('DATA', '충당할 청구의 원기록을 확인해주세요.');
  const localVisits = scoped(visits, storeId, customer.id), localSales = scoped(sales, storeId, customer.id), activeSales = getActiveSaleRecords(localSales);
  const cash = scoped(cashEntries, storeId, customer.id), currentCash = activeCashEntries(cash), benefits = scoped(benefitEntries, storeId, customer.id);
  const sourceInfo = (kind, id) => {
    const rows = allocations.filter(row => row.kind === kind && row.command[kind === 'cash' ? 'cashEntryId' : 'benefitEntryId'] === id);
    const applied = rows.reduce((sum, row) => add(sum, row.command.amount), 0);
    if (kind === 'cash') {
      const source = cash.find(row => row.id === id);
      if (!source || source.deletedAt || source.dataRequestRedacted || source.customerDataRequestRedacted || source.kind !== 'receipt'
        || !Object.hasOwn(CASH_METHODS, source.method) || !money(source.amount)) return { state: 'missing', available: 0, rows, source };
      if (!currentCash.some(row => row.id === id)) return { state: 'reversed', available: 0, rows, source };
      if (source.ledgerPurpose === 'prepaid-topup') return { state: rows.length ? 'review' : 'reserved', available: 0, rows, source };
      const refunded = currentCash.filter(row => row.kind === 'refund' && row.referenceId === id).reduce((sum, row) => add(sum, row.amount), 0);
      const budget = source.amount - refunded;
      if (!Number.isSafeInteger(budget) || budget < 0) fail('DATA', '수납·환급 원금의 연결을 확인해주세요.');
      const changed = rows.some(row => !equal(row.basis.source, settlementCashBasis(source)));
      return { state: changed || applied > budget ? 'review' : 'active', available: Math.max(0, budget - applied), rows, source, budget };
    }
    const source = benefits.find(row => row.id === id);
    if (!source || source.deletedAt || source.dataRequestRedacted || source.customerDataRequestRedacted || !isBenefitUsageEntry(source)
      || !['balance', 'pass'].includes(source.benefitType) || source.unit !== (source.benefitType === 'balance' ? 'amount' : 'session')
      || !Number.isFinite(source.usageDelta) || source.usageDelta <= 0 || source.usageDelta > Number.MAX_SAFE_INTEGER) return { state: 'missing', available: 0, rows, source };
    if (benefits.some(row => !row.deletedAt && row.originalEntryId === id)) return { state: 'reversed', available: 0, rows, source };
    const budget = source.benefitType === 'balance' ? -source.delta : null;
    if (budget !== null && !money(budget)) fail('DATA', '충전금 사용 금액을 확인해주세요.');
    const changed = rows.some(row => !equal(row.basis.source, settlementBenefitBasis(source)) || source.ledgerChargeId !== undefined && row.command.chargeId !== source.ledgerChargeId);
    return { state: changed || budget !== null && applied > budget || source.benefitType === 'pass' && rows.length > 1 ? 'review' : 'active',
      available: budget === null ? rows.length === 0 : Math.max(0, budget - applied), rows, source, budget };
  };
  const chargeViews = charges.map(row => {
    const command = row.command, visit = localVisits.find(v => v.id === row.basis.visitId), sale = activeSales.find(s => s.id === command.saleEntryId);
    const reviewReasons = [], isVoid = reversed.has(row.id), parts = allocations.filter(part => part.command.chargeId === row.id);
    if (!isVoid && (row.basis.visitId && (!visit || visit.deletedAt) || command.saleEntryId && (!sale || !equal(row.basis.sale, settlementSaleBasis(sale))))) reviewReasons.push('청구 근거 변경·정리 확인');
    let cashApplied = 0, benefitApplied = 0;
    for (const part of parts) {
      const info = sourceInfo(part.kind, part.command[part.kind === 'cash' ? 'cashEntryId' : 'benefitEntryId']);
      if (['missing', 'review'].includes(info.state)) reviewReasons.push(part.kind === 'cash' ? '수납·환급 배분 다시 확인' : '이용권 사용 원문 다시 확인');
      else if (info.state === 'active') { if (part.kind === 'cash') cashApplied = add(cashApplied, part.command.amount); else benefitApplied = add(benefitApplied, part.command.amount); }
    }
    if (cashApplied + benefitApplied > command.amount) fail('DATA', '청구액보다 많은 충당 기록이 있습니다.');
    const unknown = !isVoid && reviewReasons.length > 0, outstanding = isVoid ? 0 : unknown ? null : command.amount - cashApplied - benefitApplied;
    return { id: row.id, visitId: row.basis.visitId, saleEntryId: command.saleEntryId, date: command.date, label: command.label, amount: command.amount,
      cashApplied: unknown ? null : cashApplied, benefitApplied: unknown ? null : benefitApplied, outstanding,
      status: isVoid ? 'void' : unknown ? 'review_required' : outstanding === 0 ? 'settled' : outstanding === command.amount ? 'unpaid' : 'partial', reviewReasons: [...new Set(reviewReasons)] };
  });
  const availableCash = cash.filter(row => row.kind === 'receipt' && !row.deletedAt).map(row => {
    const info = sourceInfo('cash', row.id);
    return { id: row.id, date: row.date, method: row.method, amount: row.amount, available: info.state === 'active' ? info.available : 0,
      reviewRequired: ['missing', 'review'].includes(info.state) };
  });
  const availableBenefits = benefits.filter(row => !row.deletedAt && isBenefitUsageEntry(row) && ['balance', 'pass'].includes(row.benefitType)).map(row => {
    const info = sourceInfo('benefit', row.id);
    return { id: row.id, accountId: row.accountId, visitId: row.visitId, state: info.state, programName: row.programNameSnapshot ?? '', benefitType: row.benefitType,
      unit: row.unit, quantity: row.usageDelta, availableAmount: info.budget === null ? null : info.available,
      allocatedAmount: info.rows.reduce((sum, part) => add(sum, part.command.amount), 0), available: info.state === 'active' && !!info.available };
  });
  const active = chargeViews.filter(row => row.status !== 'void'), total = field => active.some(row => row[field] === null) ? null : active.reduce((sum, row) => add(sum, row[field]), 0);
  return { customer: { id: customer.id, storeId, name: customer.name, revision: customer.revision ?? 0 }, revision: local.length,
    charges: chargeViews, availableCash, availableBenefits, entries: structuredClone(local),
    summary: customerSettlementSummary({ storeId, customer, visits, cashEntries, benefitEntries, benefitAccounts }),
    prepaidAccounts: benefitAccounts === null ? null : structuredClone(scoped(benefitAccounts, storeId, customer.id).filter(row => row.type === 'balance' && !row.deletedAt)),
    prepaidEntries: structuredClone(benefits.filter(row => row.benefitType === 'balance' && !row.deletedAt)),
    signatureGuardianRequired: ledgerGuardianRequired(customer),
    signatureRetentionBasis: { lastManagementDate: localVisits.filter(row => !row.deletedAt).map(row => row.date).filter(Boolean).concat(active.map(row => row.date)).sort().at(-1) ?? null,
      benefitEndDate: (benefitAccounts ?? []).filter(row => row.storeId === storeId && row.customerId === customer.id && !row.deletedAt).map(row => row.validUntil).filter(Boolean).sort().at(-1) ?? null },
    ledgerTopups: cash.filter(row => row.kind === 'receipt' && row.ledgerPurpose === 'prepaid-topup' && currentCash.some(active => active.id === row.id))
      .map(row => ({ id: row.id, accountId: row.benefitAccountId, benefitEntryId: row.benefitEntryId??null, date: row.date, amount: row.amount, method: row.method, refundableAmount: refundableCashAmount(cash,row.id) })),
    totals: { charged: total('amount'), cashApplied: total('cashApplied'), benefitApplied: total('benefitApplied'), outstanding: total('outstanding') },
    visits: localVisits.filter(v => !v.deletedAt).map(v => ({ id: v.id, date: v.date, label: `${v.date} · ${v.id}` })),
    sales: activeSales.filter(s => !s.deletedAt).map(s => ({ id: s.id, visitId: s.visitId ?? null, date: getSaleBusinessDate(s, localSales), label: `${s.nameSnapshot ?? s.programNameSnapshot ?? s.programId ?? '판매'} · ${s.id}` })) };
}
