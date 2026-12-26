import { useEffect, useState } from 'react';
import { captionSuggestions, correctionCodes, dictionaryForStore } from './captionDictionary.js';
import './captionDictionary.css';

const clock = ms => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
const empty = { pending: [], approved: [] };

export default function CaptionDictionary(props) {
  if (!props.storeId || !props.recordingId) return null;
  return <Dictionary key={JSON.stringify([props.storeId, props.recordingId])} {...props} />;
}

function Dictionary({ storeId, recordingId, rows, edits, disabled, onEdit, hideStaff }) {
  const [dictionary, setDictionary] = useState(null);
  const [{ approved, pending }, setTerms] = useState(empty);
  const [skipped, setSkipped] = useState(() => new Set());
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    dictionaryForStore(storeId).then(value => {
      if (!cancelled) setDictionary(value);
    }, () => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [storeId]);

  function refresh(source) {
    try { setTerms(source.snapshot()); setError(false); }
    catch { setTerms(empty); setError(true); }
  }

  useEffect(() => {
    if (!dictionary) return;
    refresh(dictionary);
    const sync = event => { if (dictionary.ownsKey(event.key)) refresh(dictionary); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [dictionary]);

  // Session polls may replace the rows array every 350 ms. Only a stable
  // change to a final row's vocabulary code should restart the debounce.
  const changes = JSON.stringify(correctionCodes(rows, edits));
  useEffect(() => {
    if (!dictionary || disabled || changes === '[]') return;
    const timer = window.setTimeout(() => {
      dictionary.observe(recordingId, JSON.parse(changes));
      refresh(dictionary);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [dictionary, recordingId, changes, disabled]);

  function choose(term, action) {
    if (disabled || !dictionary) return;
    try {
      dictionary.choose(term, action);
      refresh(dictionary);
    } catch { setError(true); }
  }

  function apply({ row, term, text }) {
    if (disabled || !dictionary) return;
    try {
      if (!dictionary.snapshot().approved.includes(term)) return refresh(dictionary);
    } catch { setError(true); return; }
    onEdit(row, text);
  }

  if (!approved.length && !pending.length && !error) return null;
  const matches = captionSuggestions(rows, edits, approved, hideStaff, skipped);
  return <section className="caption-dictionary" aria-label="매장 자막 사전">
    {error && <p role="alert">이 PC의 사전 설정을 확인할 수 없습니다. 자막은 직접 고칠 수 있습니다.</p>}
    {pending.map(term => <div className="caption-dictionary-line" key={term.code}>
      <span>두 번 이상 교정한 말 <strong>{term.from} → {term.to}</strong></span>
      <button type="button" disabled={disabled} onClick={() => choose(term, 'approve')}>사전에 추가</button>
      <button type="button" disabled={disabled} onClick={() => choose(term, 'dismiss')}>추천 닫기</button>
    </div>)}
    {matches.map(match => <div className="caption-dictionary-line" key={match.row.id}>
      <span>{clock(match.row.startMs)} 교정 제안 <strong>{match.term.from} → {match.term.to}</strong></span>
      <button type="button" disabled={disabled} onClick={() => apply(match)}>이 발언에 적용</button>
      <button type="button" disabled={disabled} onClick={() => setSkipped(prior =>
        new Set(prior).add(match.row.id + '/' + match.term.code))}>건너뛰기</button>
    </div>)}
    {approved.length > 0 && <details>
      <summary>이 PC의 매장 자막 사전 · {approved.length}개</summary>
      <p>직접 적용한 발언만 바뀝니다. 사전에서 삭제해도 교정한 자막은 남습니다.</p>
      {approved.map(term => <div className="caption-dictionary-entry" key={term.code}>
        <span>{term.from} → {term.to}</span>
        <button type="button" disabled={disabled} aria-label={term.from + ' 사전에서 삭제'}
          onClick={() => choose(term, 'remove')}>삭제</button>
      </div>)}
    </details>}
  </section>;
}
