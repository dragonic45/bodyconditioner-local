import { useMemo, useState } from "react";
import { buildHeadquartersDailyAnalytics } from "./domain/headquartersDailyAnalytics.js";
import { HeadquartersTrend, HeadquartersShare } from "./HeadquartersReports.jsx";
import { formatWon } from "./money.js";
import { shopDateKey } from "./shopDate.js";
import { staffComparisonWindowNotice } from "./domain/staffComparison.js";

const money = value => value === null ? "아직 없음" : formatWon(value);
const range = months => months.length > 1 ? `${months[0]} ~ ${months.at(-1)}` : months[0];
const receivedMoney = value => value.personalWindowUnavailable ? "개인 비교 기간 밖" : value.observedAmount === null && value.personalUnavailable ? "개인 실적 미확인" : money(value.observedAmount);
const receivedNote = value => `${value.received}/${value.expected}개 매장·날짜 마감${value.personalUnavailable ? ` · 개인 실적 ${value.personalUnavailable}일 미확인` : ""}`;

export function HeadquartersDailyReports({ rows = [], month, stores = [], knownStoreIds = [], today = shopDateKey() }) {
  const [storeId, setStoreId] = useState(""), [staffKey, setStaffKey] = useState(""), [unit, setUnit] = useState("month");
  const [comparison, setComparison] = useState("year"), [group, setGroup] = useState("program");
  const result = useMemo(() => {
    try { return buildHeadquartersDailyAnalytics({ rows, anchor: month, unit, comparison, storeId, staffKey, knownStoreIds, today }); }
    catch (error) { return { error: error.message }; }
  }, [rows, month, unit, comparison, storeId, staffKey, knownStoreIds, today]);
  if (result.error) return <section className="settings-card" role="alert"><h2>마감 비교 확인 필요</h2><p>{result.error}</p><button className="secondary-button" onClick={() => { setStoreId(""); setStaffKey(""); }}>선택 초기화</button></section>;
  const storeLabel = id => stores.find(store => store.id === id)?.name || `매장 ${result.choices.stores.indexOf(id) + 1} · 이름 등록 전`;
  const actualGroup = staffKey && group === "program" ? "staff" : group;
  const shares = result.groups[actualGroup].map(row => ({ ...row, name: actualGroup === "store" ? storeLabel(row.storeId) : row.name, storeId: storeLabel(row.storeId) }));
  return <section className="settings-card headquarters-reports" aria-label="일별 마감 기준 실적 비교">
    <header className="business-heading"><div><h2>확정 마감 실적 비교</h2><small>일별 마감 기준 · 이전 월 집계와 중복 합산하지 않음</small></div><div className="business-actions">
      <label>매장<select value={storeId} onChange={e => { setStoreId(e.target.value); setStaffKey(""); }}><option value="">연결된 전체 매장</option>{result.choices.stores.map(id => <option key={id} value={id}>{storeLabel(id)}</option>)}</select></label>
      <label>관리사<select value={staffKey} onChange={e => setStaffKey(e.target.value)}><option value="">전체 관리사</option>{result.choices.staff.map(person => <option key={person.key} value={person.key}>{person.name} · {storeLabel(person.storeId)}</option>)}</select></label>
      <label>기간<select value={unit} onChange={e => setUnit(e.target.value)}><option value="month">월간</option><option value="quarter">분기</option><option value="year">연간</option></select></label>
      <label>비교<select value={comparison} onChange={e => setComparison(e.target.value)}><option value="year">전년 동기</option><option value="previous">직전 기간</option></select></label>
    </div></header>
    <HeadquartersDailyMetrics result={result} />
    <p>빈 날짜는 0원으로 단정하지 않습니다. 영업하지 않은 날도 0원 마감을 확인하면 수신일에 포함됩니다. 서로 다른 날의 고객 수는 같은 고객일 수 있어 합산하지 않습니다.</p>
    {(result.current.cleanupApplied || result.previous.cleanupApplied) && <p>개인별 기록 정리 후 집계 · 정리 대상의 이름과 개별 실적 연결을 제거한 자료가 포함됩니다. 매장 합계·프로그램·예약과 다른 관리사 실적은 유지되며, 완전한 익명화 자료는 아닙니다.</p>}
    <p>{staffComparisonWindowNotice(result.staffComparisonWindow)}</p>
    <div className="business-split"><section><h3>{unit === "month" ? "일별" : "월별"} 확정 실적</h3><HeadquartersTrend points={result.trend} comparison={comparison} daily={unit === "month"} /></section>
      <section><div className="business-heading"><h3>내부 판매액 비중</h3><select aria-label="일별 마감 비중 기준" value={actualGroup} onChange={e => setGroup(e.target.value)}><option value="program" disabled={!!staffKey}>프로그램</option><option value="staff">관리사</option><option value="store">매장</option></select></div><HeadquartersShare rows={shares} />
        {staffKey && <small>관리사별 프로그램 교차 자료는 수집하지 않아 추정하지 않습니다.</small>}</section></div>
    <small>관리자 확인을 거친 내부판매 기준입니다. 카드 승인·정산이나 전체 기간의 고유 고객 수가 아닙니다.</small>
  </section>;
}
export function HeadquartersDailyMetrics({ result }) {
  const unavailable = result.current.personalUnavailable || result.previous.personalUnavailable;
  return <><div className="business-metrics">
    <Metric label={`${range(result.months)} · 수신 합계`} value={receivedMoney(result.current)} note={receivedNote(result.current)} />
    <Metric label={`${range(result.previousMonths)} · 수신 합계`} value={receivedMoney(result.previous)} note={receivedNote(result.previous)} />
    <Metric label="기간 증감률" value={result.changeRate === null ? result.provisional ? "기간 진행 중" : "비교 자료 부족" : `${result.changeRate > 0 ? "+" : ""}${(result.changeRate * 100).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}%`} note={result.member ? "양쪽 기간의 날짜와 개인 실적을 모두 확인한 경우" : "양쪽 기간의 날짜가 모두 확정된 경우"} />
    <Metric label={result.member ? "판매 기록" : "예약 건수"} value={result.member ? result.current.records === null ? "개인 실적 미확인" : `${result.current.records}건` : result.current.booked === null ? "아직 없음" : `${result.current.booked}건`} note={result.member && result.current.personalUnavailable ? "확인할 수 있는 개인 자료 기준" : "받은 마감 내역 기준"} />
  </div>{result.member && unavailable > 0 && <p>선택한 관리사의 개인 실적을 확인할 수 없는 정리 날짜가 있습니다. 수신 합계와 기록 수는 확인할 수 있는 날짜만 포함하며, 미확인 날짜를 0으로 계산하거나 기간 증감률에 포함하지 않습니다.</p>}
    {(result.current.personalWindowUnavailable > 0 || result.previous.personalWindowUnavailable > 0) && <p role="status">개인 비교 기간 밖의 날짜는 금액·건수·증감률을 계산하지 않습니다. 허용 기간 안의 추이만 표시합니다.</p>}</>;
}
function Metric({ label, value, note }) { return <div><small>{label}</small><strong>{value}</strong><small>{note}</small></div>; }
