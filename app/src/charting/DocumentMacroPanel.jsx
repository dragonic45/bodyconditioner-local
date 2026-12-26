import { useState } from "react";
import { ArrowCounterClockwise, Check, PencilSimple, Plus, Trash } from "@phosphor-icons/react";
import { chartWritingTemplates, expandMacro, setNewRecordMacro, validateMacro, TOKEN_NAMES } from "./textTools.js";

export function DocumentMacroPanel({ macros, setMacros, context, onInsert, onDate, canInsert = true, onPrevious, startingMacro }) {
  const [editing, setEditing] = useState(null), [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  function save(event) {
    event.preventDefault();
    const message = validateMacro(editing, macros); setError(message);
    if (message) return;
    const item = { ...editing, alias: editing.alias.trim(), enabled: true };
    setMacros((values) => values.some((value) => value.id === item.id) ? values.map((value) => value.id === item.id ? item : value) : [...values, item]);
    setEditing(null);
  }
  return <div className="tl-macro-panel">
    <p className="dc-muted">선택한 글 위치에 넣습니다. 문구 설정은 이 기기에 직원별로 보관됩니다.</p>
    <div className="dn-macro-new-settings"><label>새 차팅 기본 문구
      <select value={startingMacro?.id ?? ''} onChange={event => {
        const selected = event.target.value;
        void setMacros(items => setNewRecordMacro(items, selected));
      }}>
        <option value="">빈 기록으로 시작</option>
        {macros.filter(item => item.enabled).map(item => <option key={item.id} value={item.id}>{item.alias}</option>)}
      </select></label>
      {onPrevious && <button type="button" className="secondary-button" disabled={!canInsert} onClick={onPrevious}>이전 기록에서 가져오기</button>}
    </div>
    {!canInsert && <p role="status">‘오늘 날짜 · 새 기록’ 또는 기존 기록의 ‘이어서 쓰기’를 선택한 뒤 문구를 넣을 수 있습니다.</p>}
    <details className="tl-writing-templates"><summary>관리 기록 틀</summary><p className="dc-muted">항목 제목만 넣습니다. 고객의 말씀·관찰·실제 수행한 내용을 직접 작성해주세요. 기존 내 문구는 유지됩니다.</p>
      <div className="tl-system-macros">{chartWritingTemplates.map(item => <button key={item.id} disabled={!canInsert} title={item.text} onClick={() => onInsert(expandMacro(item.text, context()))}>{item.label}</button>)}</div>
    </details>
    <h3>자동 정보</h3>
    <div className="tl-system-macros">{TOKEN_NAMES.map((name) => <button key={name} disabled={name !== '오늘' && !canInsert} onClick={() => name === "오늘" ? onDate() : onInsert(context()[name])}><span>{name === "오늘" ? "오늘 날짜 · 새 기록" : name}</span><small>{name === "오늘" ? "Ctrl+D" : name === "시간" ? "Ctrl+Shift+D" : context()[name]}</small></button>)}</div>
    <div className="tl-macro-heading"><h3>내 문구 · 약어</h3><button onClick={() => { setEditing({ id: crypto.randomUUID(), alias: "", text: "", enabled: true }); setError(""); }}><Plus size={18} />추가</button></div>
    <input className="tl-macro-search" aria-label="매크로 검색" placeholder="약어 또는 문구 찾기" value={filter} onChange={(event) => setFilter(event.target.value)} />
    <div className="tl-macro-list">{macros.filter((item) => item.enabled && `${item.alias} ${item.text}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase())).map((item) => <div key={item.id}>
      <button className="tl-insert-macro" disabled={!canInsert} onClick={() => onInsert(expandMacro(item.text, context()))}><strong>{item.alias}</strong><span>{item.text}</span></button>
      <button aria-label={`${item.alias} 매크로 수정`} onClick={() => { setEditing({ ...item }); setError(""); }}><PencilSimple size={18} /></button>
      <button aria-label={`${item.alias} 매크로 숨김`} onClick={() => setMacros((values) => values.map((value) => value.id === item.id ? { ...value, enabled: false } : value))}><Trash size={18} /></button>
    </div>)}</div>
    {!macros.some((item) => item.enabled && `${item.alias} ${item.text}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase())) && <p className="dc-muted">일치하는 문구가 없습니다.</p>}
    {macros.some((item) => !item.enabled) && <details><summary>숨긴 매크로 복원</summary>{macros.filter((item) => !item.enabled).map((item) => <button key={item.id} onClick={() => setMacros((values) => values.map((value) => value.id === item.id ? { ...value, enabled: true } : value))}><ArrowCounterClockwise size={17} />{item.alias} 복원</button>)}</details>}
    {editing && <form className="tl-macro-form" onSubmit={save}><h3>{macros.some((item) => item.id === editing.id) ? "매크로 수정" : "매크로 추가"}</h3>
      <label>약어<input autoFocus value={editing.alias} maxLength={24} onChange={(event) => setEditing({ ...editing, alias: event.target.value })} placeholder="예: 관찰" /></label>
      <label>넣을 문구<textarea rows={4} value={editing.text} maxLength={2000} onChange={(event) => setEditing({ ...editing, text: event.target.value })} placeholder="예: 관리사 관찰: " /></label>
      <small>자동 항목도 넣을 수 있습니다: {TOKEN_NAMES.map((name) => `{{${name}}}`).join(" · ")}</small>
      {error && <p role="alert" className="tl-error">{error}</p>}
      <div className="tl-form-actions"><button type="button" onClick={() => setEditing(null)}>취소</button><button className="dc-primary" type="submit"><Check size={18} />매크로 저장</button></div>
    </form>}
    <details className="tl-help-details"><summary>단축키 사용 안내</summary><p>글 입력 중에만 Ctrl+D는 현재 날짜, Ctrl+Shift+D는 현재 시각을 넣습니다. 방문일은 별도 항목입니다. 약어 후보는 ↓로 고르고 Enter로 적용하거나 직접 누릅니다. 자동으로 글을 바꾸지는 않습니다.</p><p>굵기·색상·크기는 커서가 있는 문단(여러 문단을 선택했으면 해당 문단 전체)에 적용됩니다. Ctrl+B는 굵게, Ctrl+Z는 되돌리기, Ctrl+S는 차트 저장입니다.</p></details>
  </div>;
}
