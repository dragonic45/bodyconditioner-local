import React, { useLayoutEffect, useRef, useState } from 'react';
import { buildConsultationAssist } from './consultationAssist.js';
import './consultationAssistPanel.css';

const sections = [
  ['answer', '추가 질문', '답변을 직접 확인해 적어 주세요. 질문 문구는 초안에 들어가지 않습니다.'],
  ['direction', '관리 방향', '직원 검토용 제안입니다. 상담 내용에 맞게 다듬고 확인해 주세요.'],
  ['quote', '고객 발언', '자막에서 고객의 말로 확인한 원문입니다. 문장과 화자는 자막에서 수정하세요.'],
];

function time(ms) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function range(row) {
  return time(row.startMs) + ' – ' + time(row.endMs);
}

function confirmedRows(rows) {
  const byId = new Map();
  for (const row of rows) {
    if (!Number.isSafeInteger(row?.id) || row.id < 0) continue;
    const valid = !byId.has(row.id) && row.final === true && row.confirmed === true
      && row.speaker === 'other' && (!row.needsReview || row.edited === true)
      && typeof row.text === 'string' && row.text.trim();
    byId.set(row.id, valid ? row : null);
  }
  return byId;
}

function reviewItems(rows, result) {
  const byId = confirmedRows(rows);
  const items = [];
  for (const [kind, group] of [['answer', result.questions], ['direction', result.directions], ['quote', result.evidence]]) {
    for (const item of group) {
      const sources = item.sourceIds.map(id => byId.get(id));
      if (sources.some(row => !row) || (kind === 'direction' && !sources.length)) continue;
      if (kind === 'quote' && (sources.length !== 1 || sources[0].text !== item.text)) continue;
      // A changed citation invalidates only this review, not unrelated work in the panel.
      const version = JSON.stringify([item.text, item.reason,
        sources.map(row => [row.id, row.startMs, row.endMs, row.text, row.edited])]);
      items.push({ ...item, kind, key: kind + ':' + item.id, sources, version });
    }
  }
  return items;
}

function Citations({ sources }) {
  if (!sources.length) return <p className="assist-reason">연결된 발언 없이 직접 확인할 질문입니다.</p>;
  return <details className="assist-citations">
    <summary>근거 발언 {sources.length}개 · {range(sources[0])}</summary>
    {sources.map(row => <blockquote key={row.id}>
      {sources.length > 1 && <span>{range(row)}</span>}
      {row.text}
    </blockquote>)}
  </details>;
}

function ReviewItem({ item, busy, change }) {
  const { kind, sources, prompt, entry, checked, sent, reason } = item;
  const answer = kind === 'answer';
  const confirm = { answer: '답변', direction: '관리 방향', quote: '고객 발언' }[kind];
  return <div className="assist-review">
    {kind === 'quote' ? <>
      <span className="assist-time">{range(sources[0])}</span>
      <blockquote>{entry.text}</blockquote>
    </> : <>
      <label className="assist-field">
        <span>{answer ? '질문' : '관리 방향 후보'}</span>
        <textarea rows={2} disabled={busy} value={answer ? prompt : entry.text}
          onChange={event => change({ [answer ? 'prompt' : 'text']: event.target.value })} />
      </label>
      <p className="assist-reason">{reason}</p>
      <Citations sources={sources} />
      {answer && <label className="assist-field">
        <span>직접 확인한 답변</span>
        <textarea rows={2} disabled={busy} value={entry.text} placeholder="들은 답변만 입력하세요"
          onChange={event => change({ text: event.target.value })} />
      </label>}
    </>}
    <label className="assist-check">
      <input type="checkbox" disabled={busy || sent || !entry.text.trim() || (answer && !prompt.trim())}
        checked={checked} onChange={event => change({ checked: event.target.checked })} />
      <span>{confirm}{sent ? ' · 초안에 추가됨' : ' 확인 후 초안에 포함'}</span>
    </label>
  </div>;
}

function ReviewSession({ rows, recordingId, active, onDraft }) {
  const [section, setSection] = useState('answer');
  const [edits, setEdits] = useState({});
  const [sent, setSent] = useState(new Set());
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const result = buildConsultationAssist(rows);
  const items = reviewItems(rows, result).map(item => {
    const edit = edits[item.key];
    const entry = { kind: item.kind, text: edit?.text ?? (item.kind === 'answer' ? '' : item.text), sourceIds: item.sourceIds };
    const fingerprint = JSON.stringify(entry);
    const done = sent.has(fingerprint);
    return { ...item, entry, fingerprint, sent: done, prompt: edit?.prompt ?? item.text,
      checked: !done && edit?.checked === true && edit.version === item.version };
  });
  const selected = [...new Map(items.filter(item => item.checked).map(item => [item.fingerprint, item])).values()];
  const [, title, help] = sections.find(([kind]) => kind === section);
  const current = new Map(items.map(item => [item.key, item]));
  const missing = Object.entries(edits).filter(([key, edit]) => !current.has(key) && (edit.text || edit.prompt));

  useLayoutEffect(() => {
    // Never restore a prior check when a line disappears and is later confirmed again.
    const revoked = Object.keys(edits).filter(key => edits[key].checked && !current.get(key)?.checked);
    if (!revoked.length) return;
    setEdits(prev => {
      const next = { ...prev };
      for (const key of revoked) next[key] = { ...prev[key], checked: false };
      return next;
    });
    setNotice('근거가 바뀐 항목은 다시 확인해 주세요.');
  });

  function update(item, patch) {
    if (sending.current) return;
    setNotice(item.checked && !('checked' in patch) ? '수정한 항목은 다시 확인해 주세요.' : '');
    setEdits(prev => ({ ...prev, [item.key]: {
      ...prev[item.key], question: item.kind === 'answer' ? item.prompt : undefined,
      checked: false, version: item.version, ...patch,
    } }));
  }

  async function addToDraft() {
    if (sending.current || !selected.length || typeof onDraft !== 'function') return;
    sending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const entries = selected.map(item => item.entry);
      if (await onDraft({ entries, recordingId }) !== true) throw new Error();
      setSent(prev => new Set([...prev, ...selected.map(item => item.fingerprint)]));
      setEdits(prev => {
        const next = { ...prev };
        for (const item of items) {
          if (item.checked) next[item.key] = { ...prev[item.key], checked: false };
        }
        return next;
      });
      setNotice('차팅 초안에 추가했습니다. 차팅에서 확인하고 저장하세요.');
    } catch {
      setNotice('추가 여부를 차팅에서 확인한 뒤, 빠진 항목만 다시 시도하세요.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <section className="consult-assist" aria-label="상담 보조">
    <header>
      <strong>상담 보조</strong>
      <span>{active ? '녹음 중' : '자막 검토'} · 확인 대기 {result.pendingCount}건</span>
    </header>
    <div className="assist-kinds" role="group" aria-label="검토할 항목">
      {sections.map(([kind, name]) => <button key={kind} type="button"
        aria-pressed={section === kind} onClick={() => setSection(kind)}>{name}
        <span>{items.filter(item => item.kind === kind).length}</span>
      </button>)}
    </div>
    <div key={section} className="assist-list" tabIndex={0} role="region" aria-label={title}>
      <p className="assist-help">{help}</p>
      {!items.some(item => item.kind === section) && <p className="assist-empty">
        {items.some(item => item.kind === 'quote') ? '현재 제안할 항목이 없습니다.' : '자막에서 고객의 발언을 확인해 주세요.'}
      </p>}
      {items.filter(item => item.kind === section).map(item => <ReviewItem key={item.key} item={item}
        busy={busy} change={patch => update(item, patch)} />)}
      {missing.length > 0 && <details className="assist-retained">
        <summary>이전 제안에 작성한 내용 {missing.length}건</summary>
        <p>현재 근거에서 빠져 초안에는 포함되지 않습니다.</p>
        {missing.map(([key, edit]) => <blockquote key={key}>{[edit.prompt ?? edit.question, edit.text].filter(Boolean).join('\n')}</blockquote>)}
      </details>}
    </div>
    <div className="assist-actions">
      <p role="status">{busy ? '초안에 추가하는 중…' : notice}</p>
      <button type="button" onClick={addToDraft} disabled={busy || !selected.length || typeof onDraft !== 'function'}>
        {selected.length > 0 && selected.length + '건 '}차팅 초안에 추가
      </button>
    </div>
  </section>;
}

export default function ConsultationAssistPanel({ rows = [], recordingId, onDraft, active }) {
  if (!recordingId) return <p className="consult-assist">녹음을 시작하면 상담 내용을 검토할 수 있습니다.</p>;
  return <ReviewSession key={recordingId} rows={Array.isArray(rows) ? rows : []} recordingId={recordingId} active={active} onDraft={onDraft} />;
}
