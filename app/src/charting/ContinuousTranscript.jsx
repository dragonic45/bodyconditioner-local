import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, Check, Play, SpeakerHigh, Stop, WarningCircle, X } from '@phosphor-icons/react';
import { speakerLabels } from './liveCaptionReview.js';
import './continuousTranscript.css';

const roles = speakerLabels;
const clock = ms => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');

function cautions(row) {
  const issues = [];
  if (row.languageUncertain) issues.push('인식 언어 확인');
  if (row.mixedSpeakers) issues.push('겹친 발언 확인');
  if (row.refinementFailed) issues.push('보정 실패 · 임시 자막');
  else if (row.lowAgreement) issues.push('임시 자막과 차이 큼');
  return issues.join(' · ') || (row.needsReview ? '내용과 화자 확인' : '');
}

// Keep word wrapping continuous, with just enough timestamps to find a passage.
function paragraphs(rows) {
  const parts = [];
  for (const row of rows) {
    const group = parts.at(-1);
    if (!group || row.startMs - group[0].startMs >= 25000) parts.push([row]);
    else group.push(row);
  }
  return parts;
}

function CaptionEditor({ row, text, chosen, locked, onEdit, onInclude, onSpeaker, close, canPlayAudio, onReplay, readback }) {
  const time = clock(row.startMs);
  const speaking = readback?.speakingRow === row.id;
  return <div className="ct-edit" onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      close();
    }
  }}>
    <div className="ct-edit-bar">
      <strong>{time} · 발언 교정</strong>
      <button type="button" onClick={close} aria-label="발언 교정 닫기"><X aria-hidden size={16}/></button>
    </div>
    <div className="ct-roles" role="group" aria-label="발언 화자">
      {Object.entries(roles).map(([id, name]) => <button key={id} type="button"
        disabled={locked} aria-pressed={row.speaker === id} onClick={() => onSpeaker(row, id)}>
        <span className="ct-dot" data-voice={id}/>{name}
      </button>)}
    </div>
    {cautions(row) && <p className="ct-caution">{cautions(row)}</p>}
    <textarea rows={2} lang="ko" spellCheck={false} readOnly={locked} aria-label={time + ' ' + speakerLabels[row.speaker] + ' 자막'}
      value={text} onChange={event => onEdit(row, event.target.value)}/>
    {text !== row.text && <details><summary>{row.edited ? '복구한 문장' : '처음 인식한 문장'}</summary><p>{row.text}</p></details>}
    <div className="ct-edit-actions">
      <label><input type="checkbox" checked={chosen} disabled={locked || (!chosen && !text.trim())}
        aria-label={time + ' ' + speakerLabels[row.speaker] + ' 차트에 넣기'}
        onChange={event => onInclude(row, event.target.checked)}/>차트에 넣기</label>
      {canPlayAudio && onReplay && <button type="button" onClick={() => onReplay(row)} aria-label={time + ' 녹음 다시 듣기'}>
        <Play size={15} aria-hidden/>원음
      </button>}
      {canPlayAudio && readback && <button type="button" disabled={!speaking && !text.trim()}
        aria-label={time + (speaking ? ' 자막 읽기 중지' : ' 자막 읽기')}
        onClick={() => speaking && readback.stop ? readback.stop() : readback.read(row.id, text.trim())}>
        {speaking ? <Stop size={15} aria-hidden/> : <SpeakerHigh size={15} aria-hidden/>}{speaking ? '중지' : '읽기'}
      </button>}
    </div>
  </div>;
}

export default function ContinuousTranscript({ rows, edits, included, onInclude, onEdit, onSpeaker, locked,
  canPlayAudio, onReplay, onStopAudio, readback, recording, correctingIds }) {
  const scroller = useRef(null);
  const editor = useRef(null);
  const [activeId, setActiveId] = useState(null);
  const [following, setFollowing] = useState(true);
  const [cursor, setCursor] = useState(null);
  const active = rows.find(row => row.final && row.id === activeId);
  const tabStop = rows.find(row => row.final && row.id === cursor) ?? rows.findLast(row => row.final);
  const latest = rows.at(-1);

  useLayoutEffect(() => {
    if (!active && following && scroller.current) {
      scroller.current.scrollTop = scroller.current.scrollHeight;
    }
  }, [active, following, latest?.id, latest?.text, latest?.final, rows.length, correctingIds?.size]);

  // An edit must not silently reopen after its source was filtered away.
  useLayoutEffect(() => {
    if (!active) setActiveId(null);
  }, [active]);

  const stopReading = readback?.stop;
  useLayoutEffect(() => {
    if (!canPlayAudio || activeId == null) return;
    return () => { stopReading?.(); onStopAudio?.(); };
  }, [activeId, canPlayAudio, stopReading, onStopAudio]);

  function openEditor(row, changeRole = false) {
    setFollowing(false);
    setCursor(row.id);
    setActiveId(row.id);
    requestAnimationFrame(() => {
      if (editor.current?.dataset.source !== String(row.id)) return;
      const item = scroller.current?.querySelector('[aria-expanded="true"]');
      if (item) {
        const bounds = item.getBoundingClientRect();
        const viewport = scroller.current.getBoundingClientRect();
        if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) {
          scroller.current.scrollTop += bounds.top - viewport.top - 6;
        }
      }
      const target = editor.current.querySelector(changeRole && !locked ? '[aria-pressed="true"]' : 'textarea');
      target?.focus({ preventScroll: true });
      editor.current.scrollIntoView({ block: 'nearest' });
    });
  }
  function closeEditor() {
    setActiveId(null);
    scroller.current?.querySelector('[aria-expanded="true"]')?.focus({ preventScroll: true });
  }
  function navigate(event, row) {
    if (event.key === 'Enter' || event.key === ' ' || (event.altKey && event.key.toLowerCase() === 'r')) {
      event.preventDefault();
      openEditor(row, event.altKey);
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      const nodes = [...scroller.current.querySelectorAll('[role="button"]')];
      const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1 : nodes.indexOf(event.currentTarget) + step;
      event.preventDefault();
      setFollowing(false);
      nodes[next]?.focus();
    }
  }

  return <div className="ct-transcript">
    <div className="ct-tools">
      {Object.entries(roles).map(([id, name]) => <span key={id}><i className="ct-dot" data-voice={id}/>{name}</span>)}
      {!following && !active && <button type="button" onClick={() => setFollowing(true)} aria-label="최신 자막 보기">
        최신<ArrowDown size={14} aria-hidden/>
      </button>}
    </div>
    <div className="ct-scroll" role="region" aria-label="상담 자막" ref={scroller}
      onScroll={event => {
        const el = event.currentTarget;
        if (!active) setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 12);
      }}>
      {!rows.length && <p className="ct-empty">{recording ? '발언을 기다리고 있습니다.' : '표시할 자막이 없습니다.'}</p>}
      {paragraphs(rows).map(group => <p className="ct-paragraph" key={group[0].id}>
        <span className="ct-time">{clock(group[0].startMs)}</span>
        {group.map(row => {
          const text = edits[row.id] ?? row.text;
          const review = cautions(row);
          const time = clock(row.startMs);
          return <Fragment key={row.id}>
            {row.final
              ? <span role="button" data-voice={row.speaker} className="ct-words" tabIndex={row.id === tabStop?.id ? 0 : -1}
                title={[time, speakerLabels[row.speaker], review && '원음 확인', review, '클릭해 교정, 우클릭해 화자 지정'].filter(Boolean).join(' · ')}
                aria-label={[time, speakerLabels[row.speaker], review, text || '빈 자막', included(row) && '차트 선택'].filter(Boolean).join(' ')}
                aria-expanded={row.id === activeId} onClick={() => openEditor(row)}
                onFocus={() => setCursor(row.id)} onKeyDown={event => navigate(event, row)}
                onContextMenu={event => { event.preventDefault(); openEditor(row, true); }}>
                {review && <WarningCircle className="ct-alert" size={14} aria-hidden weight="fill"/>}
                {text || '빈 자막'}{included(row) && <Check size={13} weight="bold" aria-hidden/>}
              </span>
              : <span className="ct-pending"><small>{correctingIds?.has(row.id) ? '보정 중' : '받아쓰는 중'}</small>{row.text}</span>}
            {' '}
          </Fragment>;
        })}
      </p>)}
    </div>
    {active ? <div ref={editor} data-source={active.id}>
      <CaptionEditor key={active.id} row={active} text={edits[active.id] ?? active.text} chosen={included(active)} locked={locked}
        onEdit={onEdit} onInclude={onInclude} onSpeaker={onSpeaker} close={closeEditor}
        canPlayAudio={canPlayAudio} onReplay={onReplay} readback={readback}/>
    </div> : tabStop && <p className="ct-help">문장 클릭으로 교정 · 우클릭으로 화자 지정</p>}
  </div>;
}
