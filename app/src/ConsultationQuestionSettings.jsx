import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowCounterClockwise, GearSix, PencilSimple, Plus, Trash, X } from "@phosphor-icons/react";
import { archiveConsultationQuestion, CONSULTATION_GROUPS, CONSULTATION_KINDS, createConsultationQuestion, createQuestionId, isConsultationQuestionRequired, isOptionalCustomerProfileQuestion, moveConsultationQuestion, normalizeConsultationQuestions, validateConsultationQuestions } from "./domain/consultationQuestions.js";
import "./settingsEditing.css";
import { useSettingsConfirmation } from "./SettingsConfirmation.jsx";

const clone = (value) => JSON.parse(JSON.stringify(value));
export function ConsultationQuestionSettings({ configuredQuestions, saveSettings, notify, onDirtyChange }) {
  const [baseline, setBaseline] = useState(() => normalizeConsultationQuestions(configuredQuestions));
  const [questions, setQuestions] = useState(() => normalizeConsultationQuestions(configuredQuestions));
  const [editingId, setEditingId] = useState(null);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [askConfirmation, confirmationDialog] = useSettingsConfirmation();
  const editorBaseline = useRef(null);
  const editorContainer = useRef(null);
  const incoming = JSON.stringify(normalizeConsultationQuestions(configuredQuestions));
  const lastIncoming = useRef(incoming);
  const dirty = JSON.stringify(questions) !== JSON.stringify(baseline);
  const edited = questions.find((item) => item.id === editingId);
  const visible = questions.filter((item) => !item.archived);
  const archived = questions.filter((item) => item.archived);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!editingId) return;
    editorContainer.current?.scrollIntoView({ block: "nearest" });
    editorContainer.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [editingId]);
  useEffect(() => {
    if (incoming === lastIncoming.current || dirty || saving) return;
    lastIncoming.current = incoming;
    setQuestions(JSON.parse(incoming));
    setBaseline(JSON.parse(incoming));
    setEditingId(null);
  }, [incoming, dirty, saving]);

  const patch = (id, update) => { setError(""); setQuestions((current) => current.map((item) => item.id === id ? { ...item, ...update } : item)); };
  async function closeEditor({ discard = false } = {}) {
    if (saving) return false;
    const changed = edited && JSON.stringify(edited) !== JSON.stringify(editorBaseline.current);
    if (discard && changed && !await askConfirmation("이 항목에서 저장하지 않은 수정을 취소할까요?")) return false;
    const original = editorBaseline.current && clone(editorBaseline.current);
    if (discard && edited) setQuestions((current) => original ? current.map((item) => item.id === editingId ? original : item) : current.filter((item) => item.id !== editingId));
    setEditingId(null);
    setError("");
    return true;
  }
  async function edit(item) {
    if (editingId === item.id) return;
    if (saving || (editingId && !await closeEditor({ discard: true }))) return;
    editorBaseline.current = clone(item);
    setEditingId(item.id);
  }
  async function add() {
    if (saving || (editingId && !await closeEditor({ discard: true }))) return;
    const next = createConsultationQuestion();
    editorBaseline.current = null;
    setQuestions((current) => [...current, next]);
    setEditingId(next.id);
  }
  async function archive(item) {
    if (saving || !await askConfirmation(`‘${item.label}’을 상담에서 삭제(보관)할까요? 이전 문진의 질문과 답변은 바뀌지 않습니다.`)) return;
    setQuestions((current) => archiveConsultationQuestion(current, item.id, new Set(baseline.map((entry) => entry.id))));
    if (item.id === editingId) setEditingId(null);
  }
  async function discardAll() {
    if (saving || (dirty && !await askConfirmation("저장하지 않은 상담 항목 변경을 모두 취소할까요?"))) return;
    setQuestions(clone(baseline)); setEditingId(null); setError("");
  }
  async function save() {
    if (saving || !dirty) return;
    const validation = validateConsultationQuestions(questions);
    if (validation) { setError(validation); return; }
    const savedQuestions = clone(questions);
    setSaving(true); setError("");
    try {
      if (typeof saveSettings !== "function") throw new Error("설정 저장을 사용할 수 없습니다.");
      const result = await saveSettings((current) => ({ ...current, consultationQuestions: savedQuestions }));
      if (result === false) throw new Error("상담 항목을 저장하지 못했습니다. 수정 내용은 유지됩니다.");
      setBaseline(savedQuestions); setEditingId(null);
      notify?.("상담 항목을 이 기기에 저장했습니다. 다음 새 문진부터 적용됩니다.");
    } catch (nextError) { setError(nextError?.message || "저장하지 못했습니다. 수정 내용은 유지됩니다."); }
    finally { setSaving(false); }
  }
  return <section className="settings-card consultation-settings-card">
    <div className="settings-card-heading"><GearSix size={23} /><div><h2>상담 항목 구성</h2><p>이름·단계·선택지·필수 여부·순서를 수정합니다. 작성 중인 문진과 이전 답변은 유지됩니다.</p></div><button className="primary-button compact" type="button" disabled={saving} onClick={add}><Plus size={17} /> 항목 추가</button></div>
    <div className="editable-settings-list" aria-label="상담 항목 목록">
      {visible.map((item, index) => <article key={item.id} className={`editable-settings-row ${item.id === editingId ? "selected" : ""}`}>
        <div className="settings-row-order"><button type="button" disabled={saving || index === 0} onClick={() => setQuestions((current) => moveConsultationQuestion(current, item.id, -1))} aria-label={`${item.label} 위로`}><ArrowUp size={17} /></button><button type="button" disabled={saving || index === visible.length - 1} onClick={() => setQuestions((current) => moveConsultationQuestion(current, item.id, 1))} aria-label={`${item.label} 아래로`}><ArrowDown size={17} /></button></div>
        <div className="settings-row-title"><strong>{item.label || "이름 미입력"}</strong><small>{item.group} · {CONSULTATION_KINDS[item.kind]} · {isConsultationQuestionRequired(item) ? "필수" : "선택"} · {item.enabled ? "사용" : "숨김"}</small></div>
        <button className="secondary-button compact" type="button" disabled={saving} onClick={() => edit(item)} aria-label={`${item.label} 수정`}><PencilSimple size={17} />수정</button><button className="settings-row-danger" type="button" disabled={saving} onClick={() => archive(item)} aria-label={`${item.label} 삭제하여 보관`}><Trash size={17} /><span>삭제</span></button>
      </article>)}
      {!visible.length && <p className="settings-empty">사용할 상담 항목이 없습니다. 필수 고객 확인은 유지되며, 항목 추가 또는 보관함에서 복원할 수 있습니다.</p>}
    </div>
    {edited && <section ref={editorContainer} className="question-settings-editor" aria-label="상담 항목 수정">
      <div className="settings-editor-heading"><h3>{edited.label || "상담 항목 수정"}</h3><button className="icon-button" type="button" onClick={() => closeEditor({ discard: true })} disabled={saving} aria-label="항목 수정 취소"><X size={19} /></button></div>
      <fieldset disabled={saving} className="settings-edit-fields">
        <label><span>항목 이름</span><input value={edited.label} maxLength={80} onChange={(event) => patch(edited.id, { label: event.target.value })} /></label>
        <label><span>표시 단계</span><select value={edited.group} onChange={(event) => patch(edited.id, { group: event.target.value })}>{CONSULTATION_GROUPS.map((group) => <option key={group}>{group}</option>)}</select></label>
        <label><span>입력 방식</span><select value={edited.kind} disabled={Boolean(edited.field)} onChange={(event) => patch(edited.id, { kind: event.target.value })}>{Object.entries(CONSULTATION_KINDS).filter(([kind]) => kind !== "scale" || edited.kind === "scale").map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select><small>{edited.field ? "기본 항목의 저장 방식은 유지합니다." : "추가한 항목의 입력 방식입니다."}</small></label>
        <div className="settings-checkboxes"><label><input type="checkbox" checked={edited.enabled} onChange={(event) => patch(edited.id, { enabled: event.target.checked })} />문진에서 사용</label><label><input type="checkbox" checked={isConsultationQuestionRequired(edited)} disabled={isOptionalCustomerProfileQuestion(edited)} onChange={(event) => patch(edited.id, { required: event.target.checked })} />필수 응답</label></div>
        {isOptionalCustomerProfileQuestion(edited) && <p className="settings-hint">직업군과 방문 경로는 선택 응답입니다. 새 문진에서 답변을 강제하지 않습니다.</p>}
      </fieldset>
      {edited.kind !== "text" && <div className="settings-options-editor"><div className="settings-editor-heading"><h4>선택지</h4><button className="secondary-button compact" type="button" disabled={saving || edited.kind === "scale"} onClick={() => { const id = createQuestionId(); patch(edited.id, { options: [...edited.options, { id, value: id, label: "", archived: false }] }); }}><Plus size={16} /> 선택지 추가</button></div>
        {edited.options.filter((option) => !option.archived).map((option, index, options) => <div className="settings-option-row" key={option.id}>
          <input aria-label={`선택지 ${index + 1} 이름`} value={option.label} maxLength={80} disabled={saving} onChange={(event) => patch(edited.id, { options: edited.options.map((entry) => entry.id === option.id ? { ...entry, label: event.target.value, en: undefined, ja: undefined } : entry) })} />
          <button type="button" aria-label={`선택지 ${index + 1} 위로`} disabled={saving || index === 0 || edited.kind === "scale"} onClick={() => { const next = [...edited.options]; const from = next.findIndex((entry) => entry.id === option.id); const to = next.findIndex((entry) => entry.id === options[index - 1].id); [next[from], next[to]] = [next[to], next[from]]; patch(edited.id, { options: next }); }}><ArrowUp size={17} /></button>
          <button type="button" aria-label={`선택지 ${index + 1} 삭제`} disabled={saving || edited.kind === "scale"} onClick={() => patch(edited.id, { options: edited.options.flatMap((entry) => entry.id !== option.id ? [entry] : baseline.some((item) => item.id === edited.id && item.options.some((saved) => saved.id === option.id)) ? [{ ...entry, archived: true }] : []) })}><Trash size={17} /></button>
        </div>)}
        {edited.options.some((option) => option.archived) && <details className="settings-options-archive"><summary>삭제한 선택지 복원</summary>{edited.options.filter((option) => option.archived).map((option) => <div className="settings-option-row" key={option.id}><span>{option.label}</span><button type="button" disabled={saving} onClick={() => patch(edited.id, { options: edited.options.map((entry) => entry.id === option.id ? { ...entry, archived: false } : entry) })}><ArrowCounterClockwise size={17} />복원</button></div>)}</details>}
        <p className="settings-hint">이름을 수정해도 기존 답변은 당시 이름으로 남습니다. 기타 응답은 각 단계의 기타·메모에 남길 수 있습니다.</p>
      </div>}
      <div className="settings-save-row"><button className="secondary-button" type="button" disabled={saving} onClick={() => closeEditor({ discard: true })}>수정 취소</button><button className="primary-button" type="button" disabled={!dirty || saving} onClick={save}>{saving ? "저장 중" : "설정 저장"}</button></div>
    </section>}
    <details className="settings-question-archive" open={archivedOpen} onToggle={(event) => setArchivedOpen(event.currentTarget.open)}><summary>삭제한 항목 보관함 · {archived.length}개</summary>{archived.map((item) => <div className="editable-settings-row" key={item.id}><div className="settings-row-title"><strong>{item.label}</strong><small>{item.group} · 이전 답변 보존</small></div><button className="secondary-button compact" type="button" disabled={saving} onClick={() => patch(item.id, { archived: false })}><ArrowCounterClockwise size={17} />복원</button></div>)}{!archived.length && <p className="settings-empty">보관된 항목이 없습니다.</p>}</details>
    {error && <p className="staff-management-message" role="alert">{error}</p>}
    <div className="settings-save-row"><span>{dirty ? "저장하지 않은 변경이 있습니다." : "이 기기에 저장된 설정 · 다음 새 문진에 적용"}</span><button className="secondary-button" type="button" disabled={!dirty || saving} onClick={discardAll}>변경 취소</button><button className="primary-button" type="button" disabled={!dirty || saving} onClick={save}>{saving ? "저장 중" : "설정 저장"}</button></div>
    {confirmationDialog}
  </section>;
}
