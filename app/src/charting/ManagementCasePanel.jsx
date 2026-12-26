import React, { useId, useMemo, useRef, useState } from 'react';
import { suggestManagementQuestions } from './managementQuestions.js';
import './managementCasePanel.css';

const phaseLabels = {
  preparing: '녹음 준비 중',
  offered: '녹음 시작 대기',
  recording: '녹음 중',
  paused: '녹음 일시정지',
  stopping: '녹음 종료 확인 중',
  stopped: '녹음 종료',
};

function timeLabel(ms) {
  const seconds = Math.max(0, Math.floor((ms || 0) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function customerCandidate(line) {
  return line.speaker === 'other' && line.included === true && line.text.trim()
    && (!line.needsReview || line.edited === true);
}

function newReview(revision, changed = false) {
  return { revision, lineIds: [], answerIds: [], confirmed: false, changed };
}

function TranscriptButton({ onOpenTranscript, disabled }) {
  return typeof onOpenTranscript === 'function' && (
    <button type="button" className="management-case__button" onClick={onOpenTranscript} disabled={disabled}>
      상담 녹취 보기
    </button>
  );
}

function Question({ item, linesById, picked, onEdit, onPick, disabled, canPick }) {
  const questionId = useId();
  const answerId = useId();
  const evidence = item.sourceIds.map(id => linesById.get(id)).filter(Boolean);

  return (
    <details className="management-case__card">
      <summary tabIndex={0}>
        <strong>{item.label}</strong>
        {item.answer.trim() && <small>답변 작성됨</small>}
        <span>{item.question || '질문 입력 필요'}</span>
      </summary>
      <div className="management-case__question">
        <p className="management-case__hint">{item.reason}</p>
        {evidence.length > 0 && (
          <details className="management-case__evidence">
            <summary tabIndex={0}>관련 녹취 {evidence.length}줄</summary>
            <ul>
              {evidence.map(line => <li key={line.id}><time>{timeLabel(line.startMs)}</time> {line.text}</li>)}
            </ul>
          </details>
        )}
        <label htmlFor={questionId}>질문 문구</label>
        <textarea id={questionId} rows={2} value={item.question} disabled={disabled}
          onChange={event => onEdit('question', event.target.value)} />
        <label htmlFor={answerId}>직접 확인한 답변</label>
        <textarea id={answerId} rows={2} value={item.answer} disabled={disabled}
          onChange={event => onEdit('answer', event.target.value)} />
        <label className="management-case__check">
          <input type="checkbox" checked={picked} disabled={!canPick || !item.question.trim() || !item.answer.trim()}
            onChange={event => onPick(event.target.checked)} />
          <span>이 답변을 확인했고 초안에 넣습니다</span>
        </label>
      </div>
    </details>
  );
}

function CustomerStatement({ line, picked, disabled, onPick }) {
  const quoteId = useId();
  return (
    <div className="management-case__line">
      <p id={quoteId}><time>{timeLabel(line.startMs)}</time> {line.text}</p>
      <label className="management-case__check">
        <input type="checkbox" checked={picked} disabled={disabled} aria-describedby={quoteId}
          onChange={event => onPick(event.target.checked)} />
        <span>고객이 직접 한 말로 확인했고 초안에 넣습니다</span>
      </label>
    </div>
  );
}

function CaseSession({ source, enabled, disabled, onOpenDraft, onOpenTranscript }) {
  const [edits, setEdits] = useState(() => new Map());
  const [review, setReview] = useState(() => newReview(source.revision));
  const [opened, setOpened] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);

  const current = review.revision === source.revision ? review
    : newReview(source.revision, review.lineIds.length > 0 || review.answerIds.length > 0);
  if (current !== review) setReview(current);

  const { lines } = source;
  // Keep unsaved answers when a second PC window changes the preference,
  // but do not run the question matcher while assistance is off.
  const matches = useMemo(() => enabled ? ({
    linesById: new Map(lines.map(line => [line.id, line])),
    customerLines: lines.filter(customerCandidate),
    unknownCount: lines.filter(line => line.speaker === 'unknown').length,
    heldCount: lines.filter(line => line.speaker === 'other' && !customerCandidate(line)).length,
    suggestions: new Map(suggestManagementQuestions(lines).map(item => [item.id, item])),
  }) : null, [lines, enabled]);
  if (!matches) return null;
  const { linesById, customerLines, unknownCount, heldCount, suggestions } = matches;
  const questions = [...suggestions.values()].map(item => ({
    ...item,
    question: edits.get(item.id)?.question ?? item.question,
    answer: edits.get(item.id)?.answer ?? '',
    sourceIds: item.sourceIds.filter(id => linesById.has(id)),
  }));
  for (const [id, item] of edits) {
    if (!suggestions.has(id) && (item.question.trim() || item.answer.trim())) {
      questions.push({ ...item, sourceIds: [], reason: '작성한 질문입니다. 답변을 다시 확인해 주세요.' });
    }
  }

  const entries = [
    ...customerLines.filter(line => current.lineIds.includes(line.id)).map(line => ({
      label: '고객이 말한 내용', text: line.text, sourceIds: [line.id],
    })),
    ...questions.filter(item => current.answerIds.includes(item.id) && item.question.trim() && item.answer.trim()).map(item => ({
      label: '추가 문진 답변', text: item.answer, sourceIds: item.sourceIds,
    })),
  ];
  const canOpenPhase = source.phase === 'stopped' || source.phase === 'paused';
  const busy = disabled || pending;
  const canPick = !busy && !opened;
  const canOpen = typeof onOpenDraft === 'function' && !busy && canOpenPhase
    && (opened || (entries.length > 0 && current.confirmed));

  function pick(field, id, checked) {
    setReview({ ...current, [field]: checked ? [...current[field], id] : current[field].filter(value => value !== id),
      confirmed: false, changed: false });
    setNotice('');
  }

  function edit(item, field, value) {
    setEdits(previous => new Map(previous).set(item.id, { ...item, [field]: value }));
    if (current.answerIds.includes(item.id)) pick('answerIds', item.id, false);
  }

  async function openDraft() {
    if (!canOpen || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setNotice('');
    try {
      const result = await onOpenDraft({ source, entries: opened ? [] : entries });
      if (result === true) {
        setOpened(true);
        setNotice('글 차트 초안을 열었습니다. 편집은 글 차트에서 이어가세요.');
      } else {
        setNotice('초안을 열지 못했습니다. 현재 방문과 차트 상태를 확인해 주세요.');
      }
    } catch {
      setNotice('초안을 열지 못했습니다. 현재 방문과 차트 상태를 확인해 주세요.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <section className="management-case" aria-label="관리케이스">
      <header className="management-case__header">
        <div>
          <h2>관리케이스</h2>
          <p className="management-case__phase">{phaseLabels[source.phase] || '녹음 상태 확인 중'}</p>
        </div>
        <TranscriptButton onOpenTranscript={onOpenTranscript} disabled={busy} />
      </header>

      {(unknownCount > 0 || heldCount > 0) && (
        <p className="management-case__warning">
          {unknownCount > 0 && <>화자 확인 필요 {unknownCount}줄. </>}
          {heldCount > 0 && <>자막 확인 또는 보류 {heldCount}줄. </>}
          상담 녹취에서 발언과 원음을 먼저 확인해 주세요.
        </p>
      )}

      <section className="management-case__group" aria-label="추가로 물어볼 질문">
        <h3>추가로 물어볼 질문</h3>
        <p className="management-case__hint">질문은 고쳐 쓸 수 있습니다. 직접 확인한 답변을 골라 초안을 만드세요.</p>
        <div className="management-case__list">
          {questions.map(item => <Question key={item.id} item={item} linesById={linesById}
            picked={current.answerIds.includes(item.id)} disabled={busy} canPick={canPick}
            onPick={checked => pick('answerIds', item.id, checked)}
            onEdit={(field, value) => edit(item, field, value)} />)}
          {!questions.length && <p className="management-case__hint">
            {source.lines.length ? '현재 자막에서 제안할 추가 질문을 찾지 못했습니다.' : '확정된 자막이 들어오면 추가 질문을 확인할 수 있습니다.'}
          </p>}
        </div>
      </section>

      <details className="management-case__card management-case__transcript">
        <summary tabIndex={0}><strong>고객이 말한 내용</strong> <small>{customerLines.length}줄 확인 가능</small></summary>
        {customerLines.length
          ? <div className="management-case__list">
              {customerLines.map(line => <CustomerStatement key={line.id} line={line}
                picked={current.lineIds.includes(line.id)} disabled={!canPick}
                onPick={checked => pick('lineIds', line.id, checked)} />)}
            </div>
          : <p className="management-case__hint">이 방문에서 확인할 고객 발언이 아직 없습니다.</p>}
      </details>

      <footer className="management-case__footer">
        {!opened && (
          <label className="management-case__check">
            <input type="checkbox" checked={current.confirmed} disabled={!entries.length || !canPick}
              onChange={event => setReview({ ...current, confirmed: event.target.checked })} />
            <span>선택한 발언과 답변 {entries.length}개를 확인했습니다</span>
          </label>
        )}
        <button type="button" className="management-case__button management-case__primary"
          disabled={!canOpen && !pending} aria-disabled={pending || undefined} onClick={openDraft}>
          {pending ? '글 차트 초안 여는 중…' : opened ? '열어 둔 글 차트 초안 보기' : '글 차트 초안 열기'}
        </button>
        <div className="management-case__status" role="status">
          {notice && <p>{notice}</p>}
          {current.changed && !opened && <p>자막이 바뀌어 선택을 풀었습니다. 넣을 항목을 다시 확인해 주세요.</p>}
          {!canOpenPhase && <p>녹음을 일시정지하거나 끝내면 초안을 열 수 있습니다.</p>}
          {opened && !notice && <p>초안 편집은 글 차트에서 이어가세요.</p>}
        </div>
      </footer>
    </section>
  );
}

export default function ManagementCasePanel({ source, enabled = true, disabled = false, onOpenDraft, onOpenTranscript }) {
  if (!enabled && !source) return null;
  if (!source) {
    return (
      <section className="management-case" aria-label="관리케이스">
        <header className="management-case__header"><h2>관리케이스</h2></header>
        <p className="management-case__hint">이 방문에서 녹음한 내용이 들어오면 추가로 물어볼 질문을 확인할 수 있습니다.</p>
        <TranscriptButton onOpenTranscript={onOpenTranscript} disabled={disabled} />
      </section>
    );
  }
  const key = JSON.stringify([source.storeId, source.customerId, source.visitId, source.recordingId]);
  return <CaseSession key={key} source={source} enabled={enabled} disabled={disabled} onOpenDraft={onOpenDraft} onOpenTranscript={onOpenTranscript} />;
}
