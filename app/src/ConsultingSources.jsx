import { useState } from "react";
import { RESEARCH_MIN_DATE, RESEARCH_TIME_UNITS, validateResearchPeriod, researchPeriodLabel, researchErrorText } from "./domain/consultingResearch.js";
import { shopDateKey } from "./shopDate.js";

const colors = ["#175cbd", "#17756c", "#96488d", "#9e5b1b", "#4c647d"];
export function ConsultingSources({ plans = [], research = [], busy, onFetch, children, today = shopDateKey(), canFetch = true, unavailableMessage = "" }) {
  const [planId, setPlanId] = useState(""), [custom, setCustom] = useState(false), [period, setPeriod] = useState(null);
  const [error, setError] = useState(""), [historyId, setHistoryId] = useState("");
  const plan = plans.find(p => p.id === planId) ?? plans[0];
  const adjustable = plan?.periodSelection === true && Object.hasOwn(RESEARCH_MIN_DATE, plan.kind);
  const currentPeriod = period ?? plan?.defaultPeriod ?? { startDate: `${today.slice(0, 7)}-01`, endDate: today, timeUnit: "month" };
  const observations = [...research].sort((a, b) => String(b.result.fetchedAt ?? "").localeCompare(String(a.result.fetchedAt ?? "")) || b.id.localeCompare(a.id));
  const shown = observations.find(row => row.id === historyId) ?? observations[0];
  function preset(months) {
    const start = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - months, 1)).toISOString().slice(0, 10);
    setPeriod({ startDate: start < RESEARCH_MIN_DATE[plan.kind] ? RESEARCH_MIN_DATE[plan.kind] : start, endDate: today, timeUnit: months === 1 ? "date" : "month" });
    setCustom(true); setError("");
  }
  async function submit(event) {
    event.preventDefault(); if (busy || !plan || !canFetch) return; setError("");
    try {
      const options = adjustable && custom ? { period: validateResearchPeriod(currentPeriod, { kind: plan.kind, today }) } : undefined;
      const saved = await onFetch(plan.id, options);
      if (saved?.id) setHistoryId(saved.id);
    } catch (next) { setError(researchErrorText(next) ?? "조회하지 못했습니다. 이전 결과는 그대로 보관되어 있습니다."); }
  }
  return <div className="business-sources"><section className="settings-card"><h2>공개 검색 수요·주변 업소</h2>
    {!canFetch && <p className="business-source-note">{unavailableMessage || "공개 시장자료 새 조회는 하드에서 사용할 수 있습니다. 기존에 보관한 조사 결과는 그대로 확인할 수 있습니다."}</p>}
    {plans.length ? <form className="research-query" onSubmit={submit} aria-label="공개 자료 조회 조건">
      <label>조사 주제<select value={plan.id} disabled={busy || !canFetch} onChange={e => { setPlanId(e.target.value); setCustom(false); setPeriod(null); setError(""); }}>
        {plans.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
      {adjustable && <>
        <label>조회 기간<select value={custom ? "custom" : "default"} disabled={busy || !canFetch} onChange={e => { setCustom(e.target.value === "custom"); setError(""); }}>
          <option value="default">서버 기본 기간</option><option value="custom">직접 선택</option></select></label>
        <div className="research-presets"><button type="button" className="secondary-button" disabled={busy || !canFetch} onClick={() => preset(1)}>이번 달</button>
          <button type="button" className="secondary-button" disabled={busy || !canFetch} onClick={() => preset(12)}>최근 12개월</button></div>
        {custom ? <fieldset className="research-period" disabled={busy || !canFetch}><legend>기간·집계 단위</legend>
          <label>시작일<input type="date" required min={RESEARCH_MIN_DATE[plan.kind]} max={today} value={currentPeriod.startDate} onChange={e => setPeriod({ ...currentPeriod, startDate: e.target.value })} /></label>
          <label>종료일<input type="date" required min={currentPeriod.startDate || RESEARCH_MIN_DATE[plan.kind]} max={today} value={currentPeriod.endDate} onChange={e => setPeriod({ ...currentPeriod, endDate: e.target.value })} /></label>
          <label>집계 단위<select value={currentPeriod.timeUnit} onChange={e => setPeriod({ ...currentPeriod, timeUnit: e.target.value })}>{Object.entries(RESEARCH_TIME_UNITS).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select></label>
        </fieldset> : <p className="research-default">{researchPeriodLabel({ conditions: plan.defaultPeriod })}</p>}
      </>}
      <p className="business-source-note">승인된 주제만 조회합니다. 고객 기록·자유 입력 검색어는 보내지 않으며, 서버의 사용 승인 기간과 조회 한도를 유지합니다.</p>
      <div className="business-actions"><button type="submit" className="primary-button" disabled={busy || !canFetch}>{busy ? "확인 중…" : "선택 조건으로 조회"}</button></div>
    </form>
      : <p>본사 서버의 승인된 조사 주제가 연결되면 조회할 수 있습니다. 고객 기록은 검색어로 보내지 않습니다.</p>}
    {error && <p className="business-error" role="alert">{error}</p>}
    <div className="research-history"><h3>보관한 조사 결과 <small>{observations.length}건</small></h3>
      {observations.length > 0 ? <label>결과 선택<select value={shown.id} onChange={e => setHistoryId(e.target.value)}>{observations.map(row => <option key={row.id} value={row.id}>
        {row.result.conditions?.title ?? row.result.planId} · {researchPeriodLabel(row.result)} · {new Date(row.result.fetchedAt).toLocaleString("ko-KR")}</option>)}</select></label>
        : <p>조회한 결과를 조건과 함께 보관합니다. 다시 조회해도 이전 결과를 지우지 않습니다.</p>}
    </div>
    {shown && <ResearchObservation key={shown.id} result={shown.result} />}
  </section><details className="settings-card"><summary>기존 조사 파일·자료 분석</summary>{children}</details></div>;
}
function ResearchObservation({ result }) {
  return <article className="business-research"><h3>{result.conditions?.title ?? result.conditions?.query ?? result.planId}</h3>
      <p className="research-period-title">{researchPeriodLabel(result)}</p>
      <small>{result.source} · {new Date(result.fetchedAt).toLocaleString("ko-KR")}{result.cached ? " · 보관 자료" : ""}</small>
      {result.state === "empty" ? <p>요청 조건에 맞는 자료가 없습니다.</p> : result.series ? <ResearchSeries series={result.series} />
        : <ul>{(result.items ?? []).map((item, index) => <li key={`${item.url}:${index}`}><strong>{item.url && /^https?:\/\//.test(item.url) ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a> : item.title}</strong><p>{item.description}</p>{item.address && <small>{item.address}</small>}</li>)}</ul>}
      <p className="business-source-note">{result.limitation}</p>
      {result.series && <p className="business-source-note">서로 다른 조회 결과의 100은 같은 검색량이 아닙니다. 기간을 비교하려면 한 번의 조회에 비교할 기간을 함께 포함하세요. 지역명이 포함된 검색어라도 그 지역 주민만의 수요를 뜻하지는 않습니다.</p>}
      <details className="research-conditions"><summary>조회 조건 확인</summary>
        {result.conditions?.query && <p>공개 검색어: {result.conditions.query}</p>}
        {(result.conditions?.keywordGroups ?? []).map((g, i) => <p key={i}>{g.groupName}: {g.keywords.join(" · ")}</p>)}
        {(result.conditions?.category ?? []).map((c, i) => <p key={i}>쇼핑 분야: {c.name} ({c.param.join(" · ")})</p>)}
        <small>개별 고객 수·매출 또는 확인된 관리 가격이 아닙니다.</small>
      </details>
    </article>;
}
function ResearchSeries({ series }) {
  const periods = [...new Set(series.flatMap(s => s.data.map(p => p.period)))].sort();
  return <><svg viewBox="0 0 760 230" className="business-research-chart" role="img" aria-label="요청 기간별 검색 관심 상대지수. 자세한 값은 아래 표에서 확인할 수 있습니다.">
    {[0, 50, 100].map(value => <g key={value}><line x1="42" x2="734" y1={202 - value * 1.7} y2={202 - value * 1.7} stroke="#d9e4ef" /><text x="8" y={206 - value * 1.7} fontSize="12" fill="#526a80">{value}</text></g>)}
    {series.map((s, index) => <g key={`${s.title}:${index}`}><polyline stroke={colors[index % colors.length]} strokeWidth="2.5" fill="none" points={s.data.map(p => `${42 + periods.indexOf(p.period) * 690 / Math.max(1, periods.length - 1)},${202 - p.ratio * 1.7}`).join(" ")} />
      {s.data.length === 1 && <circle cx="42" cy={202 - s.data[0].ratio * 1.7} r="4" fill={colors[index % colors.length]} />}</g>)}
    <text x="42" y="224" fontSize="12" fill="#526a80">{periods[0]}</text><text x="734" y="224" textAnchor="end" fontSize="12" fill="#526a80">{periods.at(-1)}</text>
  </svg><div className="business-actions">{series.map((s, index) => <span key={s.title} style={{ color: colors[index % colors.length] }}>━ {s.title}</span>)}</div>
    <details><summary>지수 표로 보기</summary><div className="business-table"><table className="data-table"><thead><tr><th>기간</th>{series.map(s => <th key={s.title}>{s.title}</th>)}</tr></thead><tbody>{periods.map(period => <tr key={period}><td>{period}</td>{series.map(s => <td key={s.title}>{s.data.find(p => p.period === period)?.ratio ?? "자료 없음"}</td>)}</tr>)}</tbody></table></div></details></>;
}

