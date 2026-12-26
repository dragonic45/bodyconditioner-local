import { formatWon } from '../money.js';
import { CASH_KINDS, CASH_METHODS } from './cashLedger.js';

const scopeName = name => name || '매장 전체';
const periodLabel = (from, to) => from || to ? `${from || '처음'} ~ ${to || '현재'}` : '전체 기간';
export const ledgerPrintMoney = amount => Number.isSafeInteger(amount)
  ? `${amount < 0 ? '-' : ''}${formatWon(Math.abs(amount))}` : '확인 필요';
const column = (label, width, numeric = false) => ({ label, width, numeric });
const managementAmounts = [
  column('관리금', 14, true), column('차감', 12, true),
  column('별도 수납', 13, true), column('미수금', 13, true),
];
const amounts = row => [row.amount, row.benefitApplied, row.cashApplied, row.outstanding].map(ledgerPrintMoney);
const dateColumn = column('날짜', 13);
const textCell = value => typeof value === 'string' && value.trim() ? value : '—';
const sum = (rows, field) => rows.every(row => Number.isSafeInteger(row[field]))
  ? rows.reduce((total, row) => total + row[field], 0) : null;

export function cashLedgerPrintReport({ storeName, from, to, customerName, rows, nameForCustomer, voided, totals }) {
  return {
    title:'수납·환급 장부', storeName, scope:scopeName(customerName), period:periodLabel(from, to),
    summary:[['수납',ledgerPrintMoney(totals.receipt)],['환급',ledgerPrintMoney(totals.refund)],['순수납',ledgerPrintMoney(totals.net)]],
    note:'순수납은 수납에서 환급을 뺀 금액입니다. 취소된 기록은 합계에서 제외합니다.',
    sections:[{
      title:'수납·환급 내역',
      columns:[dateColumn,column('고객',18),column('구분 · 수단',22),column('금액',17,true),column('메모 · 기록 번호',30)],
      rows:rows.map(row => ({ id:row.id, cells:[
        row.date, textCell(nameForCustomer(row.customerId)),
        [CASH_KINDS[row.kind], CASH_METHODS[row.method], voided.has(row.id) ? '취소됨' : null].filter(Boolean).join(' · '),
        row.kind === 'void' ? '합계 제외' : ledgerPrintMoney(row.amount),
        [row.memo, `번호 ${row.id.slice(-8)}`, row.referenceId && `원기록 ${row.referenceId.slice(-8)}`].filter(Boolean).join('\n'),
      ] })),
    }],
  };
}

export function visitLedgerPrintReport({ storeName, from, to, customerName, rows }) {
  const recorded = rows.flatMap(row => row.charge ? [row.charge] : []);
  return {
    title:'방문별 장부', storeName, scope:scopeName(customerName), period:periodLabel(from, to),
    summary:[
      ['관리금',ledgerPrintMoney(sum(recorded,'amount'))], ['차감',ledgerPrintMoney(sum(recorded,'benefitApplied'))],
      ['별도 수납',ledgerPrintMoney(sum(recorded,'cashApplied'))], ['미수금',ledgerPrintMoney(sum(recorded,'outstanding'))],
    ],
    note:'관리금이 입력된 건으로 합계를 계산합니다. 미입력과 0원은 구분해 표시합니다.',
    sections:[{
      title:'방문·관리 내역',
      columns:[dateColumn,column('고객',16),column('관리 내용',19),...managementAmounts],
      rows:rows.map(row => ({ id:row.id, cells:[
        row.date, textCell(row.customer.name), row.charge ? textCell(row.charge.label) : '관리내용 미입력',
        ...(row.charge ? amounts(row.charge) : ['미입력','—','—','미확정']),
      ] })),
    }],
  };
}

export function customerLedgerPrintReport({ storeName, customer, workspace, rows, accounts, topups, topupTotal, totalBalance }) {
  const corrected = workspace.charges.filter(row => row.status === 'void');
  const sections = [{
    title:'날짜별 관리 내역',
    columns:[dateColumn,column('관리 내용',35),...managementAmounts],
    rows:rows.map(row => ({ id:row.id, cells:[row.date,textCell(row.label),...amounts(row)] })),
  }];
  if (topups.length) sections.push({
    title:'충전·반환 내역',
    columns:[column('충전 날짜',24),column('충전금',25,true),column('현재 반환 가능',26,true),column('수단',25)],
    rows:topups.map(row => ({ id:row.id, cells:[
      row.date,ledgerPrintMoney(row.amount),
      ledgerPrintMoney(Math.min(row.refundableAmount,accounts.find(account => account.id === row.accountId)?.currentValue ?? 0)),
      CASH_METHODS[row.method] || '—',
    ] })),
  });
  if (corrected.length) sections.push({
    title:'정정된 관리금',
    columns:[column('날짜',18),column('관리 내용',48),column('원래 관리금',21,true),column('상태',13)],
    rows:corrected.map(row => ({id:row.id,cells:[row.date,textCell(row.label),ledgerPrintMoney(row.amount),'정정됨']})),
  });
  return {
    title:'고객별 장부', storeName, scope:textCell(customer.name), period:'전체 기간',
    summary:[['충전금',topupTotal],['잔금',ledgerPrintMoney(totalBalance)],['관리금',ledgerPrintMoney(workspace.totals.charged)],['미수금',ledgerPrintMoney(workspace.totals.outstanding)]],
    note:'정정된 관리금은 합계에서 제외합니다.',
    sections,
  };
}
