import { WorkbookExportButton } from './WorkbookExportButton.jsx';
import { comparisonWorkbook } from './domain/businessWorkbookReports.js';
import { isStaffManager } from './staffRoute.js';
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChartLineUp, CurrencyCircleDollar, Receipt, CalendarDots } from "@phosphor-icons/react";
import { buildSalesComparison, compactSalesShares, prepareSalesComparisonData } from "./salesComparison.js";
import { formatWon } from "./money.js";
import { shopDateKey } from "./shopDate.js";
import "./salesComparison.css";
import { staffColor } from './domain/storePresentation.js';
import { staffComparisonWindowNotice } from "./domain/staffComparison.js";

const UNITS = [{ value: "month", label: "월간" }, { value: "quarter", label: "분기" }, { value: "year", label: "연간" }];
const GROUPS = [{ value: "program", label: "프로그램" }, { value: "staff", label: "관리사" }, { value: "store", label: "매장" }];
const COLORS = ["#0b55d4", "#0a8c8c", "#8460b1", "#c37b16", "#ca6178", "#728298"];
const money = (amount) => amount === null ? "개인 비교 미확인" : formatWon(amount);
const unavailableText = reason => reason === "outside_window" ? "개인 비교 기간 밖" : "개인 비교 미확인";
const summaryMoney = (summary, empty = "기록 없음") => summary?.comparisonUnavailable ? unavailableText(summary.comparisonUnavailable) : summary?.recordCount ? money(summary.amount) : empty;
const percent = (value) => `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 }).format(value * 100)}%`;
const dateRange = (range) => !range || range.empty ? "집계 구간 없음" : range.startDate === range.endDate ? range.startDate : `${range.startDate} ~ ${range.endDate}`;
const selectValue = (value) => value === undefined ? "" : JSON.stringify(value);
const readSelect = (value) => value === "" ? undefined : JSON.parse(value);

function axisMoney(value) {
  const divisor = value >= 100_000_000 ? 100_000_000 : value >= 10_000 ? 10_000 : 1;
  return `${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 }).format(value / divisor)}${divisor === 100_000_000 ? "억" : divisor === 10_000 ? "만" : ""}원`;
}

function TrendChart({ report }) {
  const titleId = useId();
  const plotRef = useRef(null);
  const [width, setWidth] = useState(720);
  const { trend, current, previous, periods } = report;
  const hasRecords = Boolean(current.recordCount || previous?.recordCount || trend.some(point => (point.currentAmount ?? 0) > 0 || (point.previousAmount ?? 0) > 0));
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return undefined;
    const resize = () => setWidth(Math.max(280, Math.round(plot.getBoundingClientRect().width) || 720));
    resize();
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(resize);
      observer.observe(plot);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [hasRecords]);
  if (!hasRecords) return <div className="sales-comparison-empty">{current.comparisonUnavailable || previous?.comparisonUnavailable ? "개인 비교 기간 또는 현재 재직 여부를 확인할 수 없어 추이를 표시하지 않습니다." : "선택한 기간에 저장된 내부판매 기록이 없습니다."}</div>;
  const height = 256;
  const left = 70;
  const right = width - 18;
  const top = 24;
  const bottom = height - 35;
  const largest = Math.max(1, ...trend.flatMap((point) => [point.currentAmount ?? 0, point.previousAmount ?? 0]));
  const step = 10 ** Math.floor(Math.log10(largest));
  const ceiling = Math.ceil(largest / step) * step;
  const x = (index) => trend.length === 1 ? (left + right) / 2 : left + index / (trend.length - 1) * (right - left);
  const y = (amount) => bottom - amount / ceiling * (bottom - top);
  const path = (field) => {
    let connected = false;
    return trend.map((point, index) => {
      if (point[field] === null) { connected = false; return ""; }
      const command = connected ? "L" : "M";
      connected = true;
      return `${command}${x(index).toFixed(2)},${y(point[field]).toFixed(2)}`;
    }).join(" ");
  };
  const labelEvery = Math.max(1, Math.ceil(trend.length / Math.max(2, Math.floor((right - left) / 65))));
  const series = [
    ...(previous && trend.some(point => point.previousAmount !== null) ? [{ field: "previousAmount", rangeField: "previousRange", label: periods.previous.label, className: "previous" }] : []),
    ...(trend.some(point => point.currentAmount !== null) ? [{ field: "currentAmount", rangeField: "currentRange", label: periods.current.label, className: "current" }] : []),
  ];
  return <>
    <div ref={plotRef} className="sales-trend-plot">
    <svg className="sales-trend-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId}>
      <title id={titleId}>{periods.current.label} 내부 판매액 {summaryMoney(current)}{previous ? `, ${periods.previous.label} ${summaryMoney(previous, "비교 기록 없음")}` : ""}. 날짜별 금액은 아래 표에서 확인할 수 있습니다.</title>
      {[0, ceiling / 2, ceiling].map((tick) => <g key={tick}><line x1={left} y1={y(tick)} x2={right} y2={y(tick)} className="sales-trend-grid" /><text x={left - 10} y={y(tick) + 4} textAnchor="end">{axisMoney(tick)}</text></g>)}
      {trend.map((point, index) => (index === 0 || index === trend.length - 1 || (index % labelEvery === 0 && trend.length - 1 - index >= labelEvery * 0.6)) && <text key={point.key} x={x(index)} y={height - 10} textAnchor="middle">{point.label}</text>)}
      {series.map((item) => <g key={item.field} className={`sales-trend-series ${item.className}`}>
        <path d={path(item.field)} pathLength={item.className === 'current' ? 1 : undefined} />
        {trend.map((point, index) => point[item.field] !== null && <circle key={point.key} cx={x(index)} cy={y(point[item.field])} r={trend.length > 15 ? 2.5 : 3.5}><title>{item.label} · {dateRange(point[item.rangeField])} · {money(point[item.field])}</title></circle>)}
      </g>)}
    </svg>
    </div>
    <details className="sales-chart-data"><summary>날짜별 금액 보기</summary><div className="sales-chart-table-scroll"><table><caption className="sr-only">꺾은선 그래프의 날짜별 내부판매 금액</caption><thead><tr><th>기간</th><th>현재 날짜</th><th>내부 판매액</th>{previous && <><th>비교 날짜</th><th>비교 판매액</th></>}</tr></thead><tbody>{trend.map((point) => <tr key={point.key}><th scope="row">{point.label}</th><td>{point.currentRange ? dateRange(point.currentRange) : "—"}</td><td>{point.currentUnavailable ? unavailableText(point.currentUnavailable) : !current.recordCount && !current.comparisonUnavailable ? "기록 없음" : point.currentAmount === null ? "—" : money(point.currentAmount)}</td>{previous && <><td>{point.previousRange ? dateRange(point.previousRange) : "—"}</td><td>{point.previousUnavailable ? unavailableText(point.previousUnavailable) : !previous.recordCount && !previous.comparisonUnavailable ? "비교 기록 없음" : point.previousAmount === null ? "—" : money(point.previousAmount)}</td></>}</tr>)}</tbody></table></div></details>
  </>;
}

function ShareChart({ report, group, setGroup, presentationSettings }) {
  const titleId = useId();
  const shares = compactSalesShares(report.distribution);
  const shareColor = (row, index) => group === 'staff' ? staffColor(presentationSettings, row.id) : COLORS[index % COLORS.length];
  let offset = 0;
  return <section className="sales-chart-card sales-share-card" aria-label="내부 판매액 비중">
    <div className="sales-chart-heading"><div><span className="eyebrow">COMPOSITION</span><h2>판매 비중</h2></div><div className="sales-report-segments" role="group" aria-label="판매 비중 기준">{GROUPS.map((item) => <button key={item.value} type="button" aria-pressed={group === item.value} onClick={() => setGroup(item.value)}>{item.label}</button>)}</div></div>
    {report.current.amount == null || report.current.amount === 0 ? <div className="sales-comparison-empty">{report.current.comparisonUnavailable ? unavailableText(report.current.comparisonUnavailable) : report.current.recordCount ? "0원 기록만 있어 금액 비중을 표시하지 않습니다." : "내부판매 기록이 쌓이면 비중을 확인할 수 있습니다."}</div> : <div className="sales-share-content">
      <svg className="sales-share-svg" viewBox="0 0 200 200" role="img" aria-labelledby={titleId}><title id={titleId}>{GROUPS.find((item) => item.value === group)?.label}별 내부 판매액 비중. 합계 {money(report.current.amount)}. 상세 금액은 범례와 아래 표에 표시됩니다.</title>
        {shares.map((row, index) => { const start = offset; offset += row.share * 100; return <circle key={row.id ?? "unassigned"} cx="100" cy="100" r="72" fill="none" stroke={shareColor(row, index)} strokeWidth="26" pathLength="100" strokeDasharray={`${row.share * 100} ${100 - row.share * 100}`} strokeDashoffset={-start} transform="rotate(-90 100 100)"><title>{row.name}: {money(row.amount)}, {percent(row.share)}</title></circle>; })}
        <text x="100" y="96" textAnchor="middle" className="sales-share-center-label">금액 비중</text><text x="100" y="122" textAnchor="middle" className="sales-share-center-value">100%</text>
      </svg>
      <ul className="sales-share-legend">{shares.map((row, index) => <li key={row.id ?? "unassigned"}><i aria-hidden="true" style={{ backgroundColor: shareColor(row, index) }} /><div><span title={row.name}>{row.name}</span><small>{money(row.amount)}</small></div><strong>{percent(row.share)}</strong></li>)}</ul>
    </div>}
    {report.distribution.length > 0 && <details className="sales-chart-data"><summary>전체 항목 금액 보기 · {report.distribution.length}개</summary><div className="sales-chart-table-scroll"><table><caption className="sr-only">판매 비중 전체 항목</caption><thead><tr><th>{GROUPS.find((item) => item.value === group)?.label}</th><th>기록</th><th>내부 판매액</th><th>비중</th></tr></thead><tbody>{report.distribution.map((row) => <tr key={row.id ?? "unassigned"}><th scope="row">{row.name}{row.category && <small>{row.category}</small>}</th><td>{row.recordCount}건</td><td>{money(row.amount)}</td><td>{row.share === null ? "—" : percent(row.share)}</td></tr>)}</tbody></table></div></details>}
  </section>;
}

export function SalesComparisonPanel({ records = [], programs = [], staffMembers = [], stores = [], now, presentationSettings, exportRole = null }) {
  const [today, setToday] = useState(() => shopDateKey(now ?? new Date()));
  const [unit, setUnit] = useState("month");
  const [anchor, setAnchor] = useState(() => shopDateKey(now ?? new Date()));
  const [comparison, setComparison] = useState("year");
  const [filters, setFilters] = useState({});
  const [group, setGroup] = useState("program");
  useEffect(() => {
    if (now) { setToday(shopDateKey(now)); return undefined; }
    const timer = setInterval(() => setToday(shopDateKey(new Date())), 60_000);
    return () => clearInterval(timer);
  }, [now]);
  const source = useMemo(() => prepareSalesComparisonData({ records, programs, staffMembers, stores, now: today }), [records, programs, staffMembers, stores, today]);
  const result = useMemo(() => {
    try { return { report: buildSalesComparison({ source, unit, anchor, comparison, filters, group, now: today }) }; }
    catch { return { error: "기간 또는 금액을 집계하지 못했습니다. 선택한 기간을 다시 확인해주세요. 원본 기록은 변경하지 않았습니다." }; }
  }, [source, unit, anchor, comparison, filters, group, today]);
  const report = result.report;
  const setFilter = (key, value) => setFilters((current) => ({ ...current, [key]: value }));
  const [year, month] = anchor.split("-").map(Number);
  const navigate = (direction) => {
    const startMonth = unit === "year" ? 1 : unit === "quarter" ? Math.floor((month - 1) / 3) * 3 + 1 : month;
    const shifted = new Date(Date.UTC(year, startMonth - 1 + direction * (unit === "year" ? 12 : unit === "quarter" ? 3 : 1), 1));
    return shifted.toISOString().slice(0, 10);
  };
  const comparisonText = comparison === "year" ? "전년 동기" : "직전 기간";
  const changeLabel = !report ? "—" : report.changeRate !== null ? `${report.changeRate > 0 ? "+" : ""}${percent(report.changeRate)}`
    : report.comparisonState === "comparison_unavailable" ? "개인 비교 미확인"
    : report.comparisonState === "not_requested" ? "비교 안 함"
      : report.comparisonState === "no_comparison_records" ? "비교 기록 없음"
        : report.comparisonState === "no_current_records" ? "현재 기록 없음" : "비교 기준액 0원";
  return <div className="sales-comparison-panel" style={{ '--sales-current-color': filters.staffId ? staffColor(presentationSettings, filters.staffId) : 'var(--store-accent, #0b55d4)' }}>
    <WorkbookExportButton allowed={isStaffManager(exportRole)} disabled={!report} scopeKey={JSON.stringify([unit,anchor,comparison,filters,group,exportRole])} build={() => comparisonWorkbook({report,role:exportRole,filters})} />
    <div className="sales-report-toolbar">
      <div className="sales-report-period-controls">
        <div className="sales-report-segments" role="group" aria-label="매출 집계 단위">{UNITS.map((item) => <button key={item.value} type="button" aria-pressed={unit === item.value} onClick={() => setUnit(item.value)}>{item.label}</button>)}</div>
        <div className="sales-report-period-picker">
          <button type="button" className="sales-period-arrow" aria-label="이전 기간" disabled={navigate(-1) < "1900-01-01"} onClick={() => setAnchor(navigate(-1))}>‹</button>
          {unit === "month" ? (
            <label><span className="sr-only">집계 월</span><input type="month" min="1900-01" max={today.slice(0, 7)} value={anchor.slice(0, 7)} onChange={(event) => {
              const value = event.target.value;
              if (/^\d{4}-\d{2}$/.test(value) && value >= "1900-01" && value <= today.slice(0, 7)) setAnchor(`${value}-01`);
            }} /></label>
          ) : <>
            <label><span className="sr-only">집계 연도</span><select className="sales-year-input" value={year} onChange={(event) => {
              const value = Number(event.target.value);
              const selectedMonth = value === Number(today.slice(0, 4)) ? Math.min(month, Number(today.slice(5, 7))) : month;
              setAnchor(`${value}-${String(selectedMonth).padStart(2, "0")}-01`);
            }}>{Array.from({ length: Number(today.slice(0, 4)) - 1899 }, (_, index) => Number(today.slice(0, 4)) - index).map((value) => <option key={value}>{value}</option>)}</select></label>
            <span>년</span>
            {unit === "quarter" && <label><span className="sr-only">집계 분기</span><select value={Math.floor((month - 1) / 3) + 1} onChange={(event) => setAnchor(`${year}-${String((Number(event.target.value) - 1) * 3 + 1).padStart(2, "0")}-01`)}>{[1, 2, 3, 4].map((value) => <option key={value} value={value} disabled={year === Number(today.slice(0, 4)) && value > Math.ceil(Number(today.slice(5, 7)) / 3)}>{value}분기</option>)}</select></label>}
          </>}
          <button type="button" className="sales-period-arrow" aria-label="다음 기간" disabled={navigate(1) > today} onClick={() => setAnchor(navigate(1))}>›</button>
        </div>
        <button type="button" className="sales-report-reset" onClick={() => setAnchor(today)}>이번 기간</button>
      </div>
      <div className="sales-report-filters">
        <label><span>비교</span><select value={comparison} onChange={(event) => setComparison(event.target.value)}><option value="year">전년 동기</option><option value="previous">직전 기간</option><option value="none">비교 안 함</option></select></label>
        <label><span>관리사</span><select value={selectValue(filters.staffId)} onChange={(event) => setFilter("staffId", readSelect(event.target.value))}><option value="">전체 관리사</option>{filters.staffId !== undefined && !source.staffChoices.some(item => item.id === filters.staffId) && <option value={selectValue(filters.staffId)}>개인 비교 대상 미확인</option>}{source.staffChoices.map((item) => <option key={selectValue(item.id)} value={selectValue(item.id)}>{item.label}</option>)}</select></label>
        <label><span>분류</span><select value={filters.category ?? ""} onChange={(event) => setFilter("category", event.target.value)}><option value="">전체 분류</option>{source.categories.map((category) => <option key={category}>{category}</option>)}</select></label>
        {source.storeChoices.length > 1 && <label><span>매장</span><select value={selectValue(filters.storeId)} onChange={(event) => setFilter("storeId", readSelect(event.target.value))}><option value="">저장된 전체 매장</option>{source.storeChoices.map((item) => <option key={selectValue(item.id)} value={selectValue(item.id)}>{item.label}</option>)}</select></label>}
        {(filters.staffId !== undefined || filters.storeId !== undefined || filters.category) && <button type="button" className="sales-report-reset" onClick={() => setFilters({})}>필터 초기화</button>}
      </div>
    </div>
    <p className="sales-report-scope">이 PC에 저장된 내부판매 기록 기준 · 실제 카드 결제내역이 아닙니다.</p>
    <p className="sales-report-scope">{staffComparisonWindowNotice(source.staffComparisonWindow)}</p>
    {result.error ? <p role="alert" className="sales-report-warning">{result.error}</p> : <>
      <div className="sales-report-range"><strong>{report.periods.current.label}</strong><span>{dateRange(report.periods.current)}</span>{report.periods.current.partial && !report.periods.current.empty && <small>오늘까지{report.previous ? " · 같은 경과 구간 비교" : ""}</small>}</div>
      <div className="sales-report-metrics" aria-live="polite">
        <article><span className="sales-metric-label"><CurrencyCircleDollar size={20} weight="duotone" aria-hidden="true" />내부 판매액</span><strong>{summaryMoney(report.current)}</strong><small>{report.current.comparisonUnavailable ? "기간 밖·미확인 개인값은 0으로 계산하지 않습니다." : `${report.current.recordCount}건 · 고객 ${report.current.customerCount}명`}</small></article>
        <article><span className="sales-metric-label"><CalendarDots size={20} weight="duotone" aria-hidden="true" />{comparison === "none" ? "비교 판매액" : `${comparisonText} 판매액`}</span><strong>{report.previous ? summaryMoney(report.previous) : "—"}</strong><small>{report.previous ? `${dateRange(report.periods.previous)} · ${report.previous.comparisonUnavailable ? unavailableText(report.previous.comparisonUnavailable) : `${report.previous.recordCount}건`}` : "비교를 선택하면 표시됩니다."}</small></article>
        <article><span className="sales-metric-label"><ChartLineUp size={20} weight="duotone" aria-hidden="true" />증감</span><strong className={`sales-change ${report.changeRate > 0 ? "increase" : report.changeRate < 0 ? "decrease" : ""}`}>{changeLabel}</strong><small>{report.deltaAmount === null ? "비교 가능한 기록이 있을 때 계산합니다." : `${report.deltaAmount > 0 ? "+" : report.deltaAmount < 0 ? "−" : ""}${money(Math.abs(report.deltaAmount))}`}</small></article>
        <article><span className="sales-metric-label"><Receipt size={20} weight="duotone" aria-hidden="true" />건당 내부 판매액</span><strong>{report.current.averageAmount === null ? "—" : money(report.current.averageAmount)}</strong><small>현재 기간의 판매기록 기준</small></article>
      </div>
      {report.excludedRecordCount > 0 && <p className="sales-report-warning" role="status">전체 내부판매 내역 중 날짜·금액 확인이 필요한 {report.excludedRecordCount}건은 제외했습니다. 원본 기록은 유지됩니다.</p>}
      <div className="sales-report-charts">
        <section className="sales-chart-card" aria-label="내부 판매액 추이">
          <div className="sales-chart-heading"><div><span className="eyebrow">SALES TREND</span><h2>판매 추이</h2></div><div className="sales-trend-legend"><span className="current">{report.periods.current.label}{report.current.comparisonUnavailable ? ` · ${unavailableText(report.current.comparisonUnavailable)}` : !report.current.recordCount ? " · 기록 없음" : ""}</span>{report.previous && <span className="previous">{report.periods.previous.label}{report.previous.comparisonUnavailable ? ` · ${unavailableText(report.previous.comparisonUnavailable)}` : !report.previous.recordCount ? " · 기록 없음" : ""}</span>}</div></div>
          <TrendChart report={report} />
        </section>
        <ShareChart report={report} group={group} setGroup={setGroup} presentationSettings={presentationSettings} />
      </div>
      <details className="sales-report-basis"><summary>집계 기준</summary><p>취소·정정·복원 결과를 원래 판매일에 반영합니다. 혜택 차감액과 관리 기준가는 판매액에 더하지 않습니다. 비교 기록이 없으면 0원 실적으로 단정하거나 증감률을 만들지 않습니다. 매장별 보기는 이 PC에 보관된 자료만 표시하며, 미수신 매장을 포함한 본사 전체 집계가 아닙니다.</p></details>
    </>}
  </div>;
}
