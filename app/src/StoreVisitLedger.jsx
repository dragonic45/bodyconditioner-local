import { useMemo, useState } from 'react';
import { formatWon } from './money.js';
import { useContextActions } from './ContextActionsMenu.jsx';
import { customerContactLabel } from './domain/customerIdentityLabel.js';
import { visitLedgerPrintReport } from './domain/ledgerPrint.js';
import { LedgerPrintButton } from './LedgerPrint.jsx';

const money = amount => Number.isSafeInteger(amount) && amount >= 0 ? formatWon(amount) : '확인 필요';
/** Date-first index into existing visits/charges. This view never creates a
 * visit, debt, cash event or benefit deduction merely by listing a row. */
export function StoreVisitLedger({ customers, visits, charges, actor, from, to, customerId, locked, onOpen, storeName, canPrint }) {
  const [ascending, setAscending] = useState(false), menu = useContextActions();
  const revision = useMemo(() => [charges, visits], [charges, visits]);
  const people = new Map(customers.filter(row => row.storeId === actor.storeId && !row.deletedAt).map(row => [row.id, row]));
  const known = Array.isArray(charges), rows = [], used = new Set();
  for (const visit of visits.filter(row => row.storeId === actor.storeId && !row.deletedAt && people.has(row.customerId))) {
    const attached = (charges ?? []).filter(row => row.visitId === visit.id && row.customerId === visit.customerId && row.status !== 'void');
    for (const charge of attached.length ? attached : [null]) {
      if (charge) used.add(charge.id);
      rows.push({ id: charge?.id ?? `visit:${visit.id}`, customer: people.get(visit.customerId), visitId: visit.id, date: visit.date, charge });
    }
  }
  for (const charge of charges ?? []) if (!used.has(charge.id) && charge.status !== 'void') rows.push({ id: charge.id,
    customer: people.get(charge.customerId) ?? { id: charge.customerId, name: '정리된 고객', deletedAt: true }, date: charge.date, visitId: charge.visitId, charge });
  const invalidPeriod = from && to && from > to;
  const customerName = people.get(customerId)?.name;
  const shown = invalidPeriod ? [] : rows.filter(row => (!from || row.date >= from) && (!to || row.date <= to) && (!customerId || row.customer.id === customerId));
  shown.sort((a, b) => (ascending ? 1 : -1) * String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
  const actions = row => [{ label: row.charge ? '방문 정산 열기' : '관리금액 적기', disabled: locked || row.customer.deletedAt,
    run: () => onOpen({ customerId: row.customer.id, visitId: row.visitId || null, entry: row.charge ? null : 'charge' }) }];
  return <section className="store-visit-ledger" aria-label="매장 방문 날짜별 장부">
    <div className="visit-ledger-list-heading"><h2>방문별 장부</h2><span>{shown.length}건</span><button type="button" onClick={() => setAscending(value => !value)}>{ascending ? '오래된 날짜순' : '최근 날짜순'}</button>
      <LedgerPrintButton available={canPrint && known && !invalidPeriod && (!customerId || !!customerName)}
        scope={JSON.stringify([actor.storeId, actor.id, actor.authGrantId, from, to, customerId, ascending, storeName, customerName])} revision={revision}
        build={() => visitLedgerPrintReport({ storeName, from, to, customerName, rows: shown })} />
    </div>
    {!known && <p role="alert">관리금액을 확인하지 못했습니다. 빈 금액을 0원으로 표시하지 않습니다.</p>}
    <div className="customer-settlement-table" role="region" aria-label="매장 방문 장부 목록" tabIndex={0}><table>
      <thead><tr><th>방문 날짜</th><th>고객</th><th>관리 내용</th><th>관리금액</th><th>차감 반영</th><th>수납 반영</th><th>남은 외상</th><th>작업</th></tr></thead>
      <tbody>{shown.map(row => <tr key={row.id} data-store-visit={row.visitId} onContextMenu={event => menu.open(event, `${row.date} · ${row.customer.name}`, actions(row))}>
        <th scope="row">{row.date}</th><td>{row.customer.name}<small>{row.customer.deletedAt ? '' : customerContactLabel(row.customer)}</small></td>
        <td>{row.charge?.label || (known ? '관리내용 미입력' : '확인 필요')}</td><td>{row.charge ? money(row.charge.amount) : known ? '미입력' : '확인 필요'}</td>
        <td>{row.charge ? money(row.charge.benefitApplied) : '—'}</td><td>{row.charge ? money(row.charge.cashApplied) : '—'}</td><td>{row.charge ? money(row.charge.outstanding) : '미확정'}</td>
        <td><button type="button" disabled={locked || row.customer.deletedAt} onClick={() => actions(row)[0].run()}>{row.charge ? '내역 열기' : '금액 적기'}</button></td>
      </tr>)}</tbody>
    </table>{!shown.length && <p>{invalidPeriod ? '조회 기간을 확인해주세요.' : '이 기간의 방문·관리금액 기록이 없습니다.'}</p>}</div>{menu.element}
  </section>;
}
