import { useMemo, useState, useLayoutEffect, useRef } from 'react';
import { timeOrTextMatch } from './pcTranscriptSafety.js';
import { conversationCues } from './consultationCues.js';
import './pcTranscriptReview.css';

const pageSize = 12;
const categories = ['전체','확인 필요','보류한 구간','숫자·방향·부정','고객 확인'];
const time = ms => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
const flags = {
  'check-details':'방향·수치·부정 대조', 'split-meaning':'나뉜 발언 함께 확인', speaker:'화자 확인',
  placeholder:'내용 확인 필요', 'manual-transcript':'직접 확인할 구간',
  'speech-uncertain':'목소리 확인', overlap:'겹친 말', 'forced-cut':'긴 발언 분할',
  'invalid-decode':'인식 불명확', 'short-replacement':'문장 길이 차이',
  'low-agreement':'두 결과가 다름', 'meaning-change':'숫자·방향·부정 확인', reference:'직원 기준 발성',
};
const displayRole = {unknown:'화자 미확인', other:'상대방', staff:'직원'};

export default function PcTranscriptReview({rows, live, edits, choices, edit, choose, assignSpeaker,
  assistanceEnabled, blocked, onAssist, cueFocus}) {
  const selectedCard = useRef(null);
  const [filter, setFilter] = useState('전체');
  const [query, setQuery] = useState('');
  const [before, setBefore] = useState(null);
  const [focused, setFocused] = useState(null);
  const [returnPoint, setReturnPoint] = useState(null);
  const [dismissed, setDismissed] = useState(null);
  const data = useMemo(() => rows.filter(row => !row.calibration).map(row => ({...row,
    original:row.text, text:edits[row.id] ?? row.text, edited:Object.hasOwn(edits,row.id), confirmed:!!choices[row.id],
  })),[rows,edits,choices]);
  const {topics,question,anchor} = useMemo(() => assistanceEnabled
    ? conversationCues(data) : {topics:[], question:''}, [data,assistanceEnabled]);
  const priority = row => !row.confirmed && (row.needsReview || row.speaker === 'unknown' || !row.text.trim());
  const reviewed = data.filter(row => row.confirmed).length;
  const topic = topics.find(item => item.name === filter);
  const topicIds = new Set(topic?.ids);
  const matching = data.filter(row => timeOrTextMatch(row,query) &&
    (filter === '전체' || (filter === '확인 필요' && priority(row)) ||
      (filter === '보류한 구간' && !row.confirmed && (row.held || row.untranscribed)) ||
      (filter === '숫자·방향·부정' && !row.confirmed &&
        row.reviewFlags?.some(tag => tag === 'check-details' || tag === 'meaning-change')) ||
      (filter === '고객 확인' && row.confirmed) || topicIds.has(row.id)));
  const max = before === null ? matching.length : matching.filter(row => row.id <= before).length;
  const start = Math.max(0,max - pageSize);
  const visible = matching.slice(start,max).reverse();
  const item = data.find(row => row.id === anchor);
  const currentLive = live.slice(-2);
  const queued = live.slice(0,-2);
  const focusedIndex = data.findIndex(row => row.id === focused);
  const adjacent = focusedIndex < 0 ? [] : [data[focusedIndex-1],data[focusedIndex+1]].filter(Boolean);
  const interim = row => <p key={row.id}><b>{time(row.startMs)} · {row.text?.trim() ? '임시' : '자막 확인 중'}</b> {row.text}</p>;
  function clearPage() {setBefore(null); setFocused(null); setReturnPoint(null);}
  function jump(row) {
    if (focused === null && (query || filter !== '전체' || before !== null)) {
      setReturnPoint({query,filter,before});
    }
    setQuery(''); setFilter('전체'); setBefore(row.id); setFocused(row.id);
  }
  function backToList() {
    setQuery(returnPoint.query); setFilter(returnPoint.filter); setBefore(returnPoint.before);
    setFocused(null); setReturnPoint(null);
  }
  useLayoutEffect(() => { if (cueFocus) jump(cueFocus); }, [cueFocus]);
  useLayoutEffect(() => {
    if (focused !== null && selectedCard.current) {
      selectedCard.current.scrollIntoView({block:'nearest'});
      selectedCard.current.querySelector('textarea')?.focus({preventScroll:true});
    }
  },[focused,cueFocus]);
  return <section className="pc-transcript" aria-label="PC 자막 검토"
    onKeyDownCapture={event => {
      if (event.metaKey || event.ctrlKey) {
        if (event.key.toLowerCase() === 's') event.preventDefault();
        event.stopPropagation();
      }
    }}>
    {currentLive.length > 0 && <div className="pc-transcript-live">
      {currentLive.map(interim)}
      {queued.length > 0 && <details>
        <summary>앞선 임시 자막 {queued.length}개 · 보정 대기</summary>
        <small>순서대로 확인 중입니다. 보정이 끝나면 발언 목록으로 옮겨집니다.</small>
        {queued.map(interim)}
      </details>}
    </div>}
    {assistanceEnabled && item && focused === null && dismissed !== question && <aside className="pc-cue">
      <strong>다음 질문 후보 · 미확인</strong>
      <p>{question}</p>
      <div><button type="button" onClick={() => jump(item)}>{time(item.startMs)} 발언 보기</button>
      <button type="button" onClick={() => setDismissed(question)}>건너뛰기</button></div>
    </aside>}
    <div className="pc-review-row">
      <strong>자막 {data.length} · 확인 필요 {data.filter(priority).length}</strong>
      {assistanceEnabled && <button type="button" onClick={onAssist}>상담 보조 열기</button>}
    </div>
    <div className="pc-review-row pc-search">
      <select aria-label="자막 분류" value={filter} onChange={event=>{setFilter(event.target.value);clearPage();}}>
        {categories.map(name => <option key={name} value={name}>{name}{name === '고객 확인' ? ' ' + reviewed : ''}</option>)}
        {topics.map(entry => <option key={entry.name} value={entry.name}>{entry.name} {entry.ids.length}</option>)}
        {!categories.includes(filter) && !topic && <option>{filter}</option>}
      </select>
      <input aria-label="자막에서 찾기" placeholder="내용 또는 12:30" type="search" value={query}
        onChange={event=>{setQuery(event.target.value);clearPage();}} />
    </div>
    <p className="pc-review-note">자막과 검토 메모는 이 창에서만 유지됩니다. {assistanceEnabled
      ? '고객의 말로 확인한 내용만 상담 보조에서 사용합니다.' : '상담 보조를 켜면 질문과 초안 기능을 쓸 수 있습니다.'}</p>
    {(matching.length > pageSize || before !== null) && <nav className="pc-review-row" aria-label="자막 구간">
      <button type="button" disabled={!start} onClick={() => {setBefore(matching[start-1].id);setFocused(null);setReturnPoint(null);}}>이전 발언</button>
      <span>{max ? start + 1 : 0}–{max} / {matching.length}</span>
      {max < matching.length && <button type="button" onClick={() => {
        setBefore(matching[Math.min(max + pageSize, matching.length) - 1].id);
        setFocused(null); setReturnPoint(null);
      }}>다음 발언</button>}
      <button type="button" disabled={before === null} onClick={clearPage}>최신으로</button>
    </nav>}
    {!!data.length && !visible.length && <p>해당하는 발언이 없습니다.</p>}
    {visible.map(row => <article className="pc-caption-card" ref={focused === row.id ? selectedCard : null} data-attention={priority(row)} key={row.id}>
      <div className="pc-review-row">
        <b>{time(row.startMs)} – {time(row.endMs)}</b>
        <span>{row.confirmed ? '고객 확인됨' : displayRole[row.speaker]}{row.edited ? ' · 수정' : ''}</span>
      </div>
      {row.needsReview && !row.confirmed &&
        <small>{row.reviewFlags?.map(code=>flags[code]).filter(Boolean).join(' · ') || '발언 확인 필요'}</small>}
      {focused !== row.id ? <button type="button" className="pc-caption-content" disabled={blocked}
          onClick={() => jump(row)} aria-label={time(row.startMs) + ' 발언 검토'}>
          {row.text || (row.held ? '보류한 구간 · 직접 확인하기' : '인식하지 못한 구간 · 확인해 주세요')}</button> : <>
        {adjacent.length > 0 && <details className="pc-ahead">
          <summary>앞뒤 발언 확인</summary>
          {adjacent.map(near => <button key={near.id} type="button" disabled={blocked}
            onClick={() => jump(near)} aria-label={near.id < row.id ? '직전 발언 검토' : '직후 발언 검토'}>
            <b>{near.id < row.id ? '직전' : '직후'} · {time(near.startMs)}</b>
            <span>{near.text || '직접 확인할 구간'}</span>
          </button>)}
        </details>}
        <label>말한 사람
          <select aria-label="말한 사람" value={row.speaker} disabled={blocked} onChange={e => assignSpeaker(row,e.target.value)}>
            <option value="other">상대방</option><option value="staff">직원</option><option value="unknown">미확인·동행인</option>
          </select>
        </label>
        <label>발언 수정
          <textarea aria-label="발언 수정" value={row.text} rows={3} disabled={blocked} onChange={e=>edit(row,e.target.value)} />
        </label>
        {(row.edited || row.originalDraft || row.alternative) && <details><summary>수정 전 자막 대조</summary>
          {row.alternative && <p>보류한 후보 · {row.alternative}</p>}
          {row.edited && <p>인식 결과 · {row.original || '인식 못함'}</p>}
          {row.originalDraft && <p>초벌 · {row.originalDraft}</p>}</details>}
        {row.speaker === 'other' && (row.needsReview && !row.edited ?
          <button type="button" disabled={blocked || !row.text.trim()} onClick={() => edit(row,row.text)}>표시된 문구를 직접 확인함</button>
          : <label className="pc-check"><input type="checkbox" disabled={blocked || !row.text.trim()} checked={row.confirmed}
            onChange={e => choose(row,e.target.checked)}/>고객이 직접 한 말로 확인</label>)}
        {returnPoint && <button type="button" onClick={backToList}>검토하던 목록으로</button>}
        <button type="button" onClick={clearPage}>검토 닫고 최신으로</button>
      </>}
    </article>)}
  </section>;
}
