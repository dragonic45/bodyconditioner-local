import { useEffect, useId, useRef, useState } from 'react';
import { buildSajuAnalysis } from './sajuAnalysisCore.js';
import { buildSajuNarrative } from './sajuNarrative.js';
import './sajuAnalysis.css';

const pad = value => String(value).padStart(2, '0');
const selectedDate = value => `${value.year}-${pad(value.month)}-${pad(value.day)}`;
const selectionKey = value => `${value.directionBasis}:${selectedDate(value)}`;
const displayedDate = value => String(value ?? '').replaceAll('-', '.');
const age = value => Number.isFinite(value) ? `${Number(value.toFixed(1))}세` : '미확정';
function defaultSelection(natal) {
  const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const [birthYear, birthMonth, birthDay] = natal.solarDate.split('-').map(Number), maxYear = birthYear + 80;
  const maxDay = Math.min(birthDay, new Date(Date.UTC(maxYear, birthMonth, 0)).getUTCDate());
  const latest = `${maxYear}-${pad(birthMonth)}-${pad(maxDay)}`;
  const value = today < natal.solarDate ? natal.solarDate : today > latest ? latest : today;
  const [year, month, day] = value.split('-').map(Number);
  return { directionBasis:'', year:String(year), month, day };
}

function NarrativeSections({ sections = [], label }) {
  return <div className="saju-analysis-sections" aria-label={label}>{sections.map((section, index) => <details className="saju-analysis-card" key={section.id} open={index === 0}>
    <summary>{section.title}</summary><div className="saju-analysis-card-body">
      <h4>계산한 근거</h4><ul className="saju-analysis-evidence">{section.evidence.map((line, lineIndex) => <li key={`${section.id}:${lineIndex}`}>{line}</li>)}</ul>
      <h4>전통적 해석</h4><p>{section.interpretation}</p>
      <div className="saju-analysis-question"><h4>응대 준비</h4><p>{section.action}</p><p><strong>확인할 질문</strong> · {section.question}</p></div>
      <p className="saju-analysis-caution"><strong>주의</strong> · {section.caution}</p>
    </div>
  </details>)}</div>;
}

function PeriodPillar({ value }) {
  if (!value) return null;
  return <div><strong>{value.label}</strong><span>{value.text || '경계 · 미확정'}</span>
    {value.text ? <small>{value.stemTenGod} · {value.branchTenGod}</small> : <small>{value.alternatives?.map(item => item.text).filter(Boolean).join(' / ')}</small>}
  </div>;
}

export function SajuAnalysisWorkspace({ natal, birthInput, active = true }) {
  const headingId = useId();
  const [selection, setSelection] = useState(() => defaultSelection(natal));
  const [computed, setComputed] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [selectedCycle, setSelectedCycle] = useState(null);
  const running = useRef(false), timer = useRef(null), generation = useRef(0);
  const resultKey = selectionKey(selection), current = computed?.key === resultKey ? computed.analysis : null;
  const narrative = computed?.narrative;
  const periods = current?.daewoon?.periods ?? [];
  const chosenCycle = periods.find(period => period.index === selectedCycle) ?? periods.find(period => period.index === current?.period?.activeDaewoon?.index) ?? periods[0];

  const cancel = () => {
    generation.current += 1; clearTimeout(timer.current); timer.current = null; running.current = false;
  };
  const calculate = () => {
    if (running.current || !active) return;
    running.current = true; const request = ++generation.current;
    const requestedSelection = { ...selection };
    setBusy(true); setError('');
    // Yield once so the working state is painted, then calculate only one date.
    timer.current = setTimeout(() => {
      if (request !== generation.current) return;
      try {
        const analysis = buildSajuAnalysis({ ...birthInput, directionBasis:requestedSelection.directionBasis }, { date:selectedDate(requestedSelection) });
        const nextNarrative = buildSajuNarrative(analysis);
        if (request !== generation.current) return;
        setComputed({ key:selectionKey(requestedSelection), analysis, narrative:nextNarrative });
        setSelectedCycle(analysis.period?.activeDaewoon?.index ?? null);
      } catch (failure) {
        if (request === generation.current) setError(failure.message || '선택한 분석 기준을 확인해주세요.');
      } finally {
        if (request === generation.current) { running.current = false; timer.current = null; setBusy(false); }
      }
    }, 20);
  };
  useEffect(() => {
    if (active && !computed) calculate();
    if (!active) { cancel(); setBusy(false); }
    return cancel;
  }, [active]);
  const change = (key, value) => {
    cancel(); setBusy(false); setError(''); setSelectedCycle(null);
    setSelection(previous => {
      const next = { ...previous, [key]:value };
      const year = Number(next.year);
      if (['year', 'month'].includes(key) && Number.isInteger(year) && year >= 1920 && year <= 2200) {
        next.day = Math.min(Number(next.day), new Date(Date.UTC(year, Number(next.month), 0)).getUTCDate());
      }
      return next;
    });
  };
  const minYear = Number(natal.solarDate.slice(0, 4)), maxYear = minYear + 80;
  const days = Number.isInteger(Number(selection.year)) && Number(selection.year) >= 1920
    ? new Date(Date.UTC(Number(selection.year), Number(selection.month), 0)).getUTCDate() : 31;

  return <section className="saju-analysis" aria-labelledby={headingId}>
    <h3 id={headingId}>직원용 종합 분석</h3>
    <p className="saju-analysis-caption">PC 안에서 계산한 근거와 전통 해석을 함께 봅니다. 실제 고객 선호와 관찰 내용은 별도로 확인합니다.</p>
    {narrative && <section className="saju-analysis-overview" aria-label="기본 종합 해설">
      <h3>{narrative.overview.title}</h3>{narrative.overview.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
      <NarrativeSections sections={narrative.natalSections} label="원국 종합 해설" />
    </section>}
    <section aria-label="분석 기간 선택">
      <h3>대운과 선택 날짜</h3>
      <form className="saju-analysis-form" onSubmit={event => { event.preventDefault(); calculate(); }}>
        <label>대운 계산 기준<select aria-label="대운 계산 기준" value={selection.directionBasis} onChange={event => change('directionBasis', event.target.value)}>
          <option value="">미선택</option><option value="male">남성 기준</option><option value="female">여성 기준</option>
        </select></label>
        <label>연도<input type="number" aria-label="분석 연도" min={minYear} max={maxYear} step="1" value={selection.year} required onChange={event => change('year', event.target.value)} /></label>
        <label>월<select aria-label="분석 월" value={selection.month} onChange={event => change('month', Number(event.target.value))}>{Array.from({ length:12 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}월</option>)}</select></label>
        <label>날짜<select aria-label="분석 날짜" value={selection.day} onChange={event => change('day', Number(event.target.value))}>{Array.from({ length:days }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}일</option>)}</select></label>
        <button type="submit" disabled={busy}>{busy ? '계산 중…' : '선택한 기준으로 분석'}</button>
        <p className="saju-analysis-form-note">대운의 방향은 선택한 기준과 년간으로 정합니다. 고객정보의 성별을 자동으로 사용하지 않습니다. 날짜는 양력이며, 출생일부터 80세 생일까지 선택합니다.</p>
      </form>
      {busy && <p className="saju-analysis-busy" role="status">선택한 날짜의 근거와 해설을 계산하고 있습니다.</p>}
      {error && <p className="saju-error" role="alert">{error}</p>}
      {!busy && !error && computed && !current && <p className="saju-analysis-notice" role="status">선택 기준이 바뀌었습니다. ‘선택한 기준으로 분석’을 누르면 새 대운과 날짜 해설을 보여줍니다.</p>}
    </section>
    {current && <>
      <section aria-label="출생부터 80세까지 대운 흐름">
        <h3>출생부터 80세까지 · 대운 흐름</h3>
        {current.daewoon.status !== 'ready' ? <p className="saju-analysis-notice">{current.daewoon.reasonText}</p> : <>
          <p>{current.daewoon.directionLabel} · 대운 시작 약 {age(current.daewoon.startAgeYears)} · {displayedDate(current.daewoon.startDate)} (환산 추정)</p>
          <p className="saju-analysis-caption">구간을 누르면 해당 계산 근거를 펼칩니다. 선택한 날짜의 세부 해설과 구분해서 보세요.</p>
          <ol className="saju-cycle-list">{periods.map(period => <li key={period.index}><button type="button" aria-pressed={chosenCycle?.index === period.index} onClick={() => setSelectedCycle(period.index)}>
            <span>{period.label}</span><strong>{period.text || '출생 구간'}</strong><span>{age(period.startAgeYears)}–{age(period.endAgeYears)}</span><small>{displayedDate(period.startDate)}–{displayedDate(period.endDate)}</small>
          </button></li>)}</ol>
          {chosenCycle && <div className="saju-cycle-detail" aria-label="선택 대운 구간 근거">
            <h4>{chosenCycle.label} · {chosenCycle.text || '대운 시작 전'}</h4>
            <dl><div><dt>해당 구간</dt><dd>{displayedDate(chosenCycle.startDate)}–{displayedDate(chosenCycle.endDate)} (환산 추정)</dd></div>
              <div><dt>십성 관계</dt><dd>{[chosenCycle.stemTenGod, chosenCycle.branchTenGod].filter(Boolean).join(' · ') || '첫 대운 시작 전 구간입니다.'}</dd></div>
              {chosenCycle.shinsal && <div><dt>12신살</dt><dd>{chosenCycle.shinsal}</dd></div>}
            </dl>
            <p className="saju-analysis-caption">시작일은 절입까지의 간격을 나이로 환산한 값입니다. 날짜 중 구간이 바뀌면 같은 날짜가 두 구간에 표시될 수 있습니다.</p>
          </div>}
        </>}
      </section>
      <section aria-label="선택일 기준 연월일 해설">
        <div className="saju-period-meta"><strong>{displayedDate(current.period.date)} 기준 해설</strong><span>선택한 날짜가 속한 연·월과 그날의 관계</span></div>
        <div className="saju-period-pillars"><PeriodPillar value={current.period.year} /><PeriodPillar value={current.period.month} /><PeriodPillar value={current.period.day} /></div>
        {current.period.activeDaewoonAlternatives?.length > 0 && <p className="saju-analysis-notice">이 날짜 중 대운이 바뀝니다: {current.period.activeDaewoonAlternatives.map(item => `${item.label} ${item.text || ''}`.trim()).join(' / ')}. 하루 전체에 하나의 대운을 적용하지 않았습니다.</p>}
        <NarrativeSections sections={narrative.periodSections} label="선택 기간 상세 해설" />
      </section>
      <details className="saju-analysis-limits"><summary>이번 분석의 범위와 불확실한 부분</summary><ul>{[...new Set([...(current.warnings ?? []), ...(narrative.limitations ?? [])])].map((line, index) => <li key={index}>{line}</li>)}</ul></details>
    </>}
  </section>;
}
