import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { calculateSajuReference, normalizeBirthDate, SAJU_DATE_RANGE, SAJU_RULE_VERSION } from './sajuReference.js';
import { ELEMENT_REFERENCE, SHINSAL_REFERENCE, TEN_GOD_REFERENCE } from './sajuInterpretation.js';
import { SajuAnalysisWorkspace } from './SajuAnalysisWorkspace.jsx';
import thirdPartyNotices from './THIRD-PARTY-NOTICES.txt?raw';
import './sajuReference.css';

const LABELS = { year: '년주', month: '월주', day: '일주', hour: '시주' };

function SajuDialog({ customer, onClose }) {
  const headingId = useId(), noteId = useId(), tabsId = useId(), dialog = useRef(null);
  const [input, setInput] = useState({ birthDate: normalizeBirthDate(customer.birth), calendar: '', leapMonth: false, time: '' });
  const [result, setResult] = useState(null), [error, setError] = useState('');
  const [tab, setTab] = useState('reference');
  useEffect(() => { dialog.current?.showModal(); }, []);
  const change = (key, value) => {
    setInput(previous => ({ ...previous, [key]: value, ...(key === 'calendar' ? { leapMonth: false } : {}) }));
    setResult(null); setError(''); setTab('reference');
  };
  const calculate = event => {
    event.preventDefault();
    try { setResult(calculateSajuReference(input)); setError(''); setTab('reference'); }
    catch (failure) { setResult(null); setError(failure.message); }
  };
  const reference = result && ELEMENT_REFERENCE[result.dayElement];
  const tabKeyDown = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'reference' : event.key === 'End' ? 'analysis' : tab === 'reference' ? 'analysis' : 'reference';
    setTab(next); document.getElementById(`${tabsId}-${next}-tab`)?.focus();
  };
  return <dialog ref={dialog} className="saju-dialog" aria-labelledby={headingId} aria-describedby={noteId}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="saju-heading"><div><h2 id={headingId}>사주·오행 참고 <span>{customer.name || '선택 고객'}</span></h2>
      <p id={noteId}>전통 해석을 대화 준비에 참고합니다. 실제 성격·건강을 판단하는 자료가 아니며, 선호는 직접 확인하세요.</p></div>
      <button type="button" onClick={onClose} aria-label="사주 참고 닫기">닫기</button></header>
    <div className="saju-body">
      <form onSubmit={calculate} className="saju-form" aria-label="사주 계산 입력">
        <label>확인한 생년월일<input type="text" inputMode="numeric" placeholder="1990-01-31" maxLength={10}
          aria-label="사주 생년월일" value={input.birthDate} onChange={event => change('birthDate', event.target.value)} /></label>
        <label>생일 종류<select aria-label="양력 또는 음력" value={input.calendar} onChange={event => change('calendar', event.target.value)}>
          <option value="">확인 후 선택</option><option value="solar">양력</option><option value="lunar">한국 음력</option></select></label>
        <label><span>출생시간 <small>모르면 비워 두세요</small></span><input type="time" aria-label="사주 출생시간" value={input.time} onChange={event => change('time', event.target.value)} /></label>
        {input.calendar === 'lunar' && <label className="saju-check"><input type="checkbox" checked={input.leapMonth} onChange={event => change('leapMonth', event.target.checked)} />윤달 생일</label>}
        <div className="saju-form-actions"><span>한국 표준시 UTC+9 · 입력 범위 1920–2050년</span><button type="submit" className="primary-button">확인한 생일로 계산</button></div>
      </form>
      <p className="saju-local-note">이 창의 입력은 기존 고객정보를 수정하지 않습니다. 계산은 PC 안에서 끝나며, 입력·결과는 창을 닫으면 비워집니다.</p>
      {error && <p className="saju-error" role="alert">{error}</p>}
      {!result && !error && <p className="saju-empty">생일 종류를 확인하고 계산하면 오행·십성·12신살과 응대 준비 질문을 볼 수 있습니다.</p>}
      {result && <section className="saju-result" aria-label="사주 계산 결과" aria-live="polite">
        <div className="saju-result-meta"><strong>양력 {result.solarDate}</strong><span>음력 {result.lunarDate}{result.lunarLeap ? ' (윤달)' : ' (평달)'}</span><span>{result.time ? `${result.time} · 한국 표준시` : '출생시간 미입력'}</span></div>
        {result.warnings.length > 0 && <ul className="saju-warnings">{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
        <div className="saju-result-tabs" role="tablist" aria-label="사주 결과 보기" onKeyDown={tabKeyDown}>
          <button type="button" role="tab" id={`${tabsId}-reference-tab`} aria-controls={`${tabsId}-reference-panel`} aria-selected={tab === 'reference'} tabIndex={tab === 'reference' ? 0 : -1} onClick={() => setTab('reference')}>원국·기초 참고</button>
          <button type="button" role="tab" id={`${tabsId}-analysis-tab`} aria-controls={`${tabsId}-analysis-panel`} aria-selected={tab === 'analysis'} tabIndex={tab === 'analysis' ? 0 : -1} onClick={() => setTab('analysis')}>종합 분석</button>
        </div>
        <div className="saju-tab-panel" role="tabpanel" id={`${tabsId}-reference-panel`} aria-labelledby={`${tabsId}-reference-tab`} hidden={tab !== 'reference'}>
        <div className="saju-result-grid"><section aria-label="사주와 오행"><h3>사주 · 십성</h3>
          <div className="saju-table-scroll"><table className="saju-pillars"><thead><tr><th scope="col">구분</th>{result.pillars.map(entry => <th key={entry.key} scope="col">{LABELS[entry.key]}</th>)}</tr></thead><tbody>
            <tr><th scope="row">간지</th>{result.pillars.map(entry => <td key={entry.key}>{entry.text ? <><strong>{entry.text}</strong><small>{entry.hanja}</small></> : <><strong>미확정</strong><small>{entry.alternatives ? entry.alternatives.join(' / ') : '시간 미입력'}</small></>}</td>)}</tr>
            <tr><th scope="row">오행</th>{result.pillars.map(entry => <td key={entry.key}>{entry.text ? `${entry.stemElement} · ${entry.branchElement}` : '—'}</td>)}</tr>
            <tr><th scope="row">천간 십성</th>{result.pillars.map(entry => <td key={entry.key}>{entry.stemTenGod || '—'}</td>)}</tr>
            <tr><th scope="row">지지 십성<small>본기 기준</small></th>{result.pillars.map(entry => <td key={entry.key}>{entry.branchTenGod || '—'}</td>)}</tr>
            <tr><th scope="row">12신살<small>년지 기준</small></th>{result.pillars.map(entry => <td key={entry.key}>{entry.shinsal || '—'}</td>)}</tr>
          </tbody></table></div>
          <h3>겉으로 드러난 오행 <small>확정한 {result.countedCharacters}글자</small></h3>
          <div className="saju-elements">{result.elements.map(element => <div key={element.label}><strong>{element.label}</strong><span className="saju-element-track"><span style={{ width: `${element.count / 8 * 100}%` }} /></span><span>{element.count}개</span></div>)}</div>
          <p className="saju-caption">천간·지지 각 1글자를 세었습니다. 지장간 가중치·강약·좋고 나쁨의 점수가 아닙니다.</p>
        </section><section className="saju-reading" aria-label="전통 해석과 응대 참고"><h3>일간의 오행 · {result.dayElement}</h3>
          <strong>{reference.symbol}</strong><p>{reference.explanation} 이것만으로 이 고객의 성격을 확정할 수는 없습니다.</p>
          <div className="saju-question"><h4>응대 전에 확인할 질문</h4><p>{reference.question}</p><p>답을 들은 뒤 실제 선호에 맞춰 응대하세요. 사주 결과로 가격·혜택이나 관리 강도를 정하지 않습니다.</p></div>
          <details><summary>십성·12신살 용어 보기</summary><p>다음은 전통적인 상징을 짧게 풀어 쓴 참고 설명입니다. 길흉이나 사건을 예측한 결과가 아닙니다.</p>
            <dl>{[...new Set(result.pillars.flatMap(entry => [entry.stemTenGod, entry.branchTenGod, entry.shinsal]))].filter(name => TEN_GOD_REFERENCE[name] || SHINSAL_REFERENCE[name]).map(name => <div key={name}><dt>{name}</dt><dd>{TEN_GOD_REFERENCE[name] || SHINSAL_REFERENCE[name]}</dd></div>)}</dl>
          </details>
        </section></div>
        </div>
        <div className="saju-tab-panel" role="tabpanel" id={`${tabsId}-analysis-panel`} aria-labelledby={`${tabsId}-analysis-tab`} hidden={tab !== 'analysis'}>
          <SajuAnalysisWorkspace natal={result} birthInput={input} active={tab === 'analysis'} />
        </div>
      </section>}
      <details className="saju-basis"><summary>계산 기준·지원 범위</summary><ul>
        <li>한국 음력 변환 · 양력 {SAJU_DATE_RANGE.min}–{SAJU_DATE_RANGE.max} · 미래 생일 제외.</li>
        <li>년주는 입춘, 월주는 12절의 절입 시각으로 나눕니다. 절입 전후 3분은 경계값을 함께 표시합니다.</li>
        <li>일주는 자정(00:00)에 바뀌며, 23시 자시는 당일 일간을 사용합니다. 시간이 없으면 시주를 비웁니다.</li>
        <li>한국 표준시 UTC+9 고정입니다. 출생지 경도·진태양시·과거 표준시·서머타임 보정은 적용하지 않습니다.</li>
        <li>십성은 일간과의 관계, 지지는 본기 기준입니다. 12신살은 년지의 삼합 그룹을 기준으로 보는 방식입니다.</li>
        <li>음력 변환: korean-lunar-calendar 0.4.0. 절입 계산: Astronomy Engine 2.1.19. 계산 규칙 {SAJU_RULE_VERSION}.</li>
      </ul><details><summary>계산 라이브러리 저작권 안내</summary><pre className="saju-license">{thirdPartyNotices}</pre></details></details>
    </div>
  </dialog>;
}

export function SajuReferencePanel({ customer, active = true }) {
  const [open, setOpen] = useState(false), opener = useRef(null), wasOpen = useRef(false);
  const close = () => setOpen(false);
  useEffect(() => {
    if (!open && wasOpen.current) opener.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open]);
  useEffect(() => { setOpen(false); }, [customer?.id, active]);
  if (!active || !customer || customer.deletedAt || customer.archivedAt) return null;
  return <><button ref={opener} className="secondary-button" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>사주·오행 참고</button>
    {open && createPortal(<SajuDialog key={customer.id} customer={customer} onClose={close} />, document.body)}</>;
}
