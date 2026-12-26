import { useEffect, useRef, useState } from 'react';
import { compareDailyCash } from './domain/dailyCashComparison.js';
import { CASH_METHODS } from './domain/cashLedger.js';
import { MoneyField } from './MoneyField.jsx';
import { formatWon, parseWonInput } from './money.js';
import { shopDateKey } from './shopDate.js';
import './dailyCashComparison.css';

const money = value => value == null ? '미입력' : value < 0 ? `−${formatWon(-value)}` : formatWon(value);
const difference = value => value == null ? '미확인' : value === 0 ? '일치' : `${value > 0 ? '+' : '−'}${formatWon(Math.abs(value))}`;
const statuses = { MATCHED: '입력한 합계 일치', UNCONFIRMED: '확인 금액 입력 필요', DIFFERENT: '차이가 있어 확인 필요' };

export function DailyCashComparison({ read, actor, active = true, onBusyChange }) {
  const scope = JSON.stringify([actor.storeId, actor.id, actor.authGrantId]);
  const [day, setDay] = useState(() => shopDateKey(new Date()));
  const [drafts, setDrafts] = useState({ scope, values: {}, invalid: {} });
  const [snapshot, setSnapshot] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const current = useRef(), pending = useRef(null), mounted = useRef(false);
  current.current = { scope, active, read, onBusyChange };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; current.current.onBusyChange?.(false); }; }, []);
  async function reload() {
    if (!current.current.active || pending.current?.scope === scope) return;
    const token = { scope }; pending.current = token; setBusy(true); setError(''); current.current.onBusyChange?.(true);
    const valid = () => mounted.current && current.current.active && current.current.scope === scope && pending.current === token;
    try {
      const result = await current.current.read();
      if (!valid()) return;
      // Validate a response before replacing the last successfully read snapshot.
      compareDailyCash({ storeId: actor.storeId, day, entries: result.entries });
      setSnapshot({ scope, entries: result.entries, at: new Date().toISOString() });
    } catch (failure) {
      if (valid()) setError(failure.message || '장부를 읽지 못했습니다. 기존 자료는 유지합니다.');
    } finally {
      if (pending.current === token) pending.current = null;
      if (mounted.current && current.current.scope === scope) { setBusy(false); current.current.onBusyChange?.(false); }
    }
  }
  useEffect(() => { setDrafts({ scope, values: {}, invalid: {} }); setSnapshot(null); setError(''); setDay(shopDateKey(new Date())); }, [scope]);
  useEffect(() => { if (active) void reload(); }, [scope, active]);
  const values = drafts.scope === scope ? drafts.values[day] ?? {} : {};
  const invalid = drafts.scope === scope ? Object.values(drafts.invalid[day] ?? {}).some(Boolean) : false;
  const saved = snapshot?.scope === scope ? snapshot : null;
  let report = null, calculationError = '';
  if (active && saved) {
    try {
      // Keep the verified ledger/input table editable even if the manually
      // entered control totals overflow. Never substitute a successful match.
      report = compareDailyCash({ storeId: actor.storeId, day, entries: saved.entries });
      report = compareDailyCash({ storeId: actor.storeId, day, entries: saved.entries,
        confirmed: Object.fromEntries(Object.keys(CASH_METHODS).map(method => [method, {
          receipt: parseWonInput(values[method]?.receipt), refund: parseWonInput(values[method]?.refund) }])) });
    }
    catch (failure) { calculationError = failure.message; }
  }
  function edit(method, kind, value, invalidMessage = '') {
    setDrafts(old => {
      const base = old.scope === scope ? old : { scope, values: {}, invalid: {} }, previous = base.values[day] ?? {};
      return { scope, values: value === null ? base.values : { ...base.values, [day]: { ...previous, [method]: { ...previous[method], [kind]: value } } },
        invalid: { ...base.invalid, [day]: { ...base.invalid[day], [`${method}:${kind}`]: invalidMessage } } };
    });
  }
  const locked = !active || busy;
  return <section className="daily-cash-comparison" aria-label="일일 수납 대조" aria-busy={busy}>
    <div className="daily-cash-tools"><h2>일일 수납 대조</h2><label>대조 날짜<input type="date" value={day} disabled={locked} onInput={event => setDay(event.currentTarget.value)} onChange={event => setDay(event.target.value)} /></label>
      <button type="button" disabled={locked || !day} onClick={reload}>장부 다시 읽기</button></div>
    <p>POS·영수증 등에서 확인한 하루 수납·환급 합계를 입력하세요. 토스 연결 없이 사용할 수 있으며, 대조 입력으로 장부가 바뀌지 않습니다.</p>
    <details><summary>부분 환급·날짜·입력 보관 안내</summary><p>부분 환급은 실제로 돌려준 금액을 기존 ‘수납·환급 기록’에 원수납과 연결해 적습니다. 이 화면은 수납일과 환급일을 각각 기준으로 하므로 어제 수납의 오늘 환급도 오늘에 포함합니다. 판매액·수수료·은행 입금액과 구분하세요. 확인 금액은 이 장부 화면 안에서 날짜·탭을 바꾸어도 유지하지만 다른 업무 화면으로 나가거나 앱을 닫으면 초기화됩니다.</p></details>
    <div className="daily-cash-feedback">{busy && <p role="status">PC 장부를 확인하고 있습니다…</p>}{error && <p role="alert">{error} {saved ? '표시된 장부는 마지막 읽기 결과입니다.' : '미확인 자료는 0원으로 표시하지 않습니다.'}</p>}{calculationError && <p role="alert">{calculationError} 대조 날짜와 확인 금액을 수정해주세요.</p>}</div>
    {report && <>
      <p className="daily-cash-meta">{day} · 매장 전체 · 장부 읽은 시각 {new Date(saved.at).toLocaleTimeString('ko-KR')}. 빈칸은 미확인입니다. 내역이 없음을 확인했을 때 0을 입력하세요.</p>
      <div className="daily-cash-table" role="region" aria-label="일일 대조 표 스크롤" tabIndex={0}><table><caption>확인 금액 − 장부 금액 · 장부에 직접 반영하지 않음</caption><thead><tr><th>수단</th><th>구분</th><th>차팅 장부</th><th>확인한 합계</th><th>차이</th></tr></thead><tbody>
        {report.rows.flatMap(row => ['receipt', 'refund'].map((kind, index) => <tr key={`${row.method}:${kind}`}>
          {index === 0 && <th rowSpan={2} scope="rowgroup">{CASH_METHODS[row.method]}</th>}<th scope="row">{kind === 'receipt' ? '수납' : '환급'}</th>
          <td>{money(row.ledger[kind])}<small>{row.counts[kind]}건</small></td>
          <td><MoneyField key={`${scope}:${day}:${row.method}:${kind}`} aria-label={`${CASH_METHODS[row.method]} 확인 ${kind === 'receipt' ? '수납' : '환급'}`} draft={values[row.method]?.[kind] ?? ''}
            onDraftChange={value => edit(row.method, kind, value)} onInvalidInput={failure => edit(row.method, kind, null, failure.message)} min={0} disabled={locked} /></td>
          <td>{calculationError || drafts.invalid[day]?.[`${row.method}:${kind}`] ? '입력 확인' : difference(kind === 'receipt' ? row.receiptDifference : row.refundDifference)}</td>
        </tr>))}</tbody></table></div>
      <div className="daily-cash-result" role="status"><strong>{busy ? '장부 확인 중' : error ? '최신 장부를 다시 확인해주세요' : invalid || calculationError ? '입력값을 확인해주세요' : statuses[report.status]}</strong>
        <span>장부 수납 {money(report.ledger.receipt)} · 환급 {money(report.ledger.refund)} · 수납−환급 {money(report.ledger.net)}</span>
        <span>{calculationError ? '확인 금액의 합계를 계산하지 못했습니다.' : <>확인한 수납 {money(report.confirmed.receipt)} · 환급 {money(report.confirmed.refund)} · 수납−환급 {money(report.confirmed.net)}</>}</span></div>
      <p className="daily-cash-meta">차이가 있으면 원거래와 장부 기록을 확인하세요. 차액을 자동으로 수납·환급에 넣지 않으며, 합계 일치만으로 개별 거래까지 확인된 것은 아닙니다.</p>
    </>}
  </section>;
}
