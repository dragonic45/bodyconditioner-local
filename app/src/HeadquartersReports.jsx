import { useId, useMemo, useState } from "react";
import { buildHeadquartersAnalytics, headquartersChoices } from "./domain/headquartersAnalytics.js";
import { formatWon } from "./money.js";
import { shopDateKey } from "./shopDate.js";
import { staffComparisonWindowNotice } from "./domain/staffComparison.js";

const colors = ["#175cbd", "#17756c", "#96488d", "#9e5b1b", "#4c647d", "#bd576b"];
const money = amount => amount == null ? "자료 부족" : formatWon(amount);
const percent = value => `${(value * 100).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}%`;
const range = months => months.length > 1 ? `${months[0]} ~ ${months.at(-1)}` : months[0] ?? "집계 기간 없음";
const comparisonMoney = value => value.personalWindowUnavailable ? "개인 비교 기간 밖" : value.personalUnavailable && value.amount === null ? "개인 실적 미확인" : money(value.amount);

export function HeadquartersReports({ reports, month, now }) {
  const [storeId, setStoreId] = useState(""), [staffKey, setStaffKey] = useState("");
  const [unit, setUnit] = useState("month"), [comparison, setComparison] = useState("year"), [group, setGroup] = useState("program");
  const todayMonth = shopDateKey(now ?? new Date()).slice(0, 7);
  const choices = useMemo(() => headquartersChoices(reports, storeId, todayMonth), [reports, storeId, todayMonth]);
  const selectedStaff = staffKey;
  const result = useMemo(() => {
    try { return buildHeadquartersAnalytics({ reports, anchor: month, unit, comparison, storeId, staffKey: selectedStaff, todayMonth }); }
    catch (error) { return { error: error.message }; }
  }, [reports, month, unit, comparison, storeId, selectedStaff, todayMonth]);
  if (result.error) return <section className="settings-card" role="alert"><h2>관리사 비교 확인 필요</h2><p>{result.error}</p><button className="secondary-button" onClick={() => setStaffKey("")}>선택 초기화</button></section>;
  const actualGroup = selectedStaff && group === "program" ? "staff" : group;
  return <section className="settings-card headquarters-reports">
    <header className="business-heading"><h2>매장·관리사 실적 비교</h2><div className="business-actions">
      <label>매장<select value={storeId} onChange={e => { setStoreId(e.target.value); setStaffKey(""); }}><option value="">수신한 전체 매장</option>{choices.stores.map(id => <option key={id}>{id}</option>)}</select></label>
      <label>관리사<select value={selectedStaff} onChange={e => setStaffKey(e.target.value)}><option value="">전체 관리사</option>{choices.staff.map(item => <option key={item.key} value={item.key}>{item.name} · {item.storeId}</option>)}</select></label>
      <label>기간<select value={unit} onChange={e => setUnit(e.target.value)}><option value="month">월간</option><option value="quarter">분기</option><option value="year">연간</option></select></label>
      <label>비교<select value={comparison} onChange={e => setComparison(e.target.value)}><option value="year">전년 동기</option><option value="previous">직전 기간</option></select></label>
    </div></header>
    {!choices.stores.length ? <p>매장 집계가 도착하면 비교 그래프가 표시됩니다.</p> : <>
      <p>{range(result.months)} · {result.scope.length}개 매장{result.member ? ` · ${result.member.name}` : ""}</p>
      <div className="business-metrics"><Metric label="현재 기간 내부 판매" value={comparisonMoney(result.current)} note={`월 집계 ${result.current.received}/${result.current.expected}개 수신`} />
        <Metric label={range(result.previousMonths)} value={comparisonMoney(result.previous)} note={`월 집계 ${result.previous.received}/${result.previous.expected}개 수신`} />
        <Metric label="증감" value={result.changeRate == null ? result.provisional ? "집계 진행 중" : "비교 자료 부족" : `${result.changeRate > 0 ? "+" : ""}${percent(result.changeRate)}`} note={result.delta == null ? "" : money(result.delta)} />
        <Metric label={result.member ? "내부 판매 기록 수" : "예약 건수"} value={result.member ? result.current.records === null ? "개인 실적 미확인" : `${result.current.records}건` : result.current.booked == null ? "자료 부족" : `${result.current.booked}건`} note="선택한 수신 자료 기준" /></div>
      {(result.current.cleaned > 0 || result.previous.cleaned > 0) && <p>개인별 기록 정리 후 집계 · 매장·프로그램·예약 합계와 다른 직원 기록을 보존했습니다. 완전한 익명화는 아닙니다.</p>}
      {(result.current.personalUnavailable > 0 || result.previous.personalUnavailable > 0) && <p role="status">정리본에 선택한 직원의 개인 실적이 없는 월은 미확인입니다. 실제 0원·0건으로 계산하거나 완성된 개인 비교로 표시하지 않습니다.</p>}
      {(result.current.personalWindowUnavailable > 0 || result.previous.personalWindowUnavailable > 0) && <p role="status">개인 비교 기간 밖의 월은 금액·건수·증감률을 계산하지 않습니다. 허용 기간 안의 추이만 표시합니다.</p>}
      {result.current.amount == null && result.current.observedAmount != null && <p>받은 판매 기록의 부분 합계 {money(result.current.observedAmount)} · 자료가 없는 월을 0원으로 계산하지 않습니다.</p>}
      <small>고객 원문 없는 월 집계입니다. 진행 중인 달은 작년 전체 달과 증감률을 계산하지 않습니다. 카드 승인·정산 합계가 아닙니다.</small>
      <p>{staffComparisonWindowNotice(result.staffComparisonWindow)}</p>
      <div className="business-split"><section><h3>{unit === "month" ? "최근 12개월 추이" : "월별 추이"}</h3><HeadquartersTrend points={result.trend} comparison={comparison} /></section>
        <section><div className="business-heading"><h3>받은 금액의 비중</h3><select aria-label="본사 판매 비중 기준" value={actualGroup} onChange={e => setGroup(e.target.value)}><option value="program" disabled={!!selectedStaff}>프로그램</option><option value="staff">관리사</option><option value="store">매장</option></select></div>
          <HeadquartersShare rows={result.groups[actualGroup]} />{selectedStaff && <small>관리사별 프로그램 교차 집계는 수집하지 않아 표시하지 않습니다.</small>}</section></div>
      <details><summary>선택 기간의 전체 항목</summary><div className="business-table"><table className="data-table"><thead><tr><th>항목</th><th>매장</th><th>{actualGroup === "program" ? "판매 수량" : "기록 수"}</th><th>내부 판매</th></tr></thead><tbody>{result.groups[actualGroup].map(row => <tr key={row.key}><th scope="row">{row.name}</th><td>{row.storeId}</td><td>{row.records}</td><td>{money(row.amount)}</td></tr>)}</tbody></table></div></details>
    </>}
  </section>;
}
function Metric({ label, value, note }) { return <div><small>{label}</small><strong>{value}</strong><small>{note}</small></div>; }
export function HeadquartersTrend({ points, comparison, daily = false }) {
  const id = useId(), ceiling = Math.max(1, ...points.flatMap(p => [p.current.amount ?? 0, p.previous.amount ?? 0]));
  const tickCount = Math.min(6, points.length);
  const ticks = new Set(Array.from({ length: tickCount }, (_, i) => Math.round(i * (points.length - 1) / Math.max(1, tickCount - 1))));
  const x = index => 60 + index * 580 / Math.max(1, points.length - 1), y = value => 192 - value / ceiling * 155;
  const path = field => { let connected = false; return points.map((point, index) => {
    const value = point[field].amount; if (value == null) { connected = false; return ""; }
    const step = connected ? "L" : "M"; connected = true; return `${step}${x(index)},${y(value)}`;
  }).join(" "); };
  const frequency = daily ? "일별" : "월별";
  const hasValues = points.some(point => point.current.amount !== null || point.previous.amount !== null);
  return <>{hasValues ? <svg className="business-research-chart" viewBox="0 0 680 230" role="img" aria-labelledby={id}><title id={id}>{`현재와 비교 기간의 ${frequency} 내부 판매. 집계가 완성되지 않은 구간은 선을 연결하지 않습니다.`}</title>
    {[0, ceiling / 2, ceiling].map(value => <g key={value}><line x1="60" x2="640" y1={y(value)} y2={y(value)} stroke="#d9e4ef" /><text x="52" y={y(value) + 4} textAnchor="end" fontSize="11">{Math.round(value / 10000)}만</text></g>)}
    {["current", "previous"].map((field, i) => <g key={field} fill={colors[i]} stroke={colors[i]}><path d={path(field)} strokeWidth="2.5" fill="none" strokeDasharray={i ? "6 4" : undefined} />{points.map((point, index) => point[field].amount != null && <circle key={point.month} cx={x(index)} cy={y(point[field].amount)} r="3.5"><title>{`${field === "current" ? point.month : point.previousMonth} · ${money(point[field].amount)}`}</title></circle>)}</g>)}
    {points.map((point, index) => ticks.has(index) && <text key={point.month} x={x(index)} y="218" textAnchor="middle" fontSize="11">{daily ? point.month.slice(5).replace("-", ".") : point.month}</text>)}
  </svg> : <p>{points.some(point => point.current.personalWindowUnavailable || point.previous.personalWindowUnavailable) ? "개인 비교 기간 밖의 금액은 추이에 표시하지 않습니다." : `선택한 매장의 ${frequency} 집계가 아직 충분히 모이지 않았습니다. 받은 금액은 위의 수신 합계에서 확인할 수 있습니다.`}</p>}<p className="business-source-note">━ 현재 기간　┄ {comparison === "year" ? "전년 동기" : "직전 기간"}</p><details><summary>{frequency} 금액 표</summary><div className="business-table"><table className="data-table"><thead><tr><th>{daily ? "날짜" : "월"}</th><th>금액</th><th>비교 {daily ? "날짜" : "월"}</th><th>비교 금액</th></tr></thead><tbody>{points.map(point => <tr key={point.month}><th scope="row">{point.month}</th><td>{comparisonMoney(point.current)}</td><td>{point.previousMonth ?? "해당 날짜 없음"}</td><td>{comparisonMoney(point.previous)}</td></tr>)}</tbody></table></div></details></>;
}
export function HeadquartersShare({ rows }) {
  const id = useId(), total = rows.reduce((sum, row) => sum + row.amount, 0);
  if (!total) return <p>비중을 계산할 판매 금액이 없습니다.</p>;
  const shares = rows.length <= 6 ? rows : [...rows.slice(0, 5), { key: "other", name: "그 외", storeId: "", amount: rows.slice(5).reduce((sum, row) => sum + row.amount, 0) }];
  let offset = 0;
  return <div className="business-share-ring"><svg viewBox="0 0 200 200" role="img" aria-labelledby={id}><title id={id}>받은 내부 판매 금액 비중. 누락된 자료는 포함하지 않습니다.</title>{shares.map((row, index) => {
    const start = offset, share = row.amount / total * 100; offset += share;
    return <circle key={row.key} cx="100" cy="100" r="72" fill="none" stroke={colors[index]} strokeWidth="26" pathLength="100" strokeDasharray={`${share} ${100 - share}`} strokeDashoffset={-start} transform="rotate(-90 100 100)"><title>{`${row.name} · ${percent(row.amount / total)}`}</title></circle>;
  })}<text x="100" y="104" textAnchor="middle" fontSize="14">수신 금액</text></svg><ul>{shares.map((row, index) => <li key={row.key}><span style={{ color: colors[index] }} aria-hidden="true">● </span><strong>{row.name}</strong>{row.storeId && <small>{row.storeId}</small>}<span>{money(row.amount)} · {percent(row.amount / total)}</span></li>)}</ul></div>;
}
