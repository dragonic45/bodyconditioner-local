import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  Archive,
  ArrowCounterClockwise,
  Check,
  CheckCircle,
  ClockCounterClockwise,
  FloppyDisk,
  Info,
  NotePencil,
  Plus,
  PushPin,
  PushPinSlash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  EPISODE_COMPLETE_REASONS,
  RETURN_BODY_AREAS,
  RETURN_GOALS,
  SHARED_NOTE_CATEGORIES,
  SHARED_NOTE_QUICK_PHRASES,
  buildSharedNoteMutation,
  episodePresentation,
  formatReturnDate,
  getCustomerEpisodes,
  getCustomerSharedNotes,
  getEpisodeEvents,
  isSharedNoteEditorDirty,
  makeUiIntentId,
  returnOptionLabel,
  sharedNoteCategoryLabel,
  sharedNoteEditorReducer,
} from "./returnCycleUi.js";

const noop = () => {};

function formatDateTime(value) {
  if (!value) return "시각 미입력";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}

function listFromIndex(index, key, fallback = []) {
  if (index && typeof index.get === "function") return index.get(key) ?? [];
  if (index && Array.isArray(index[key])) return index[key];
  return fallback;
}

function ErrorBox({ state, onRetry, onUseLatest }) {
  if (state?.kind !== "error") return null;
  return (
    <div className="return-panel-error" role="alert">
      <WarningCircle size={19} />
      <span><strong>저장하지 못했습니다.</strong>{state.message}</span>
      {onUseLatest && <button type="button" onClick={onUseLatest}>최신 상태로 다시 검토</button>}
      {onRetry && <button type="button" onClick={onRetry}>다시 시도</button>}
    </div>
  );
}

function EpisodeEventList({ events }) {
  if (!events.length) return <p className="return-panel-empty compact">주기 이벤트가 없습니다.</p>;
  const labels = { start: "시작", complete: "완료", reopen: "완료 후 재개" };
  return (
    <ol className="episode-event-list">
      {events.map((event) => <li key={event.id}><span className={event.type}>{labels[event.type] ?? event.type}</span><div><strong>{formatReturnDate(event.occurredAt)}</strong><small>{event.actorId || "담당자 미입력"}{event.reasonNote ? ` · ${event.reasonNote}` : ""}</small></div></li>)}
    </ol>
  );
}

export function CareEpisodePanel({
  customer,
  visits = [],
  careEpisodes = [],
  careEpisodeEvents = [],
  returnCheckIns = [],
  episodesByCustomerId = null,
  episodeEventsByEpisodeId = null,
  completeCareEpisode = null,
  actor = null,
  storageReady = true,
  storageError = null,
  pendingSync = 0,
  onDirtyChange = null,
  notify = noop,
}) {
  const customerId = String(customer?.id ?? "");
  const episodes = useMemo(() => getCustomerEpisodes(customerId, careEpisodes, episodesByCustomerId), [customerId, careEpisodes, episodesByCustomerId]);
  const [completion, setCompletion] = useState(null);
  const [saveState, setSaveState] = useState({ kind: "idle" });
  const intentRef = useRef(null);
  const activeEpisode = episodes.find((episode) => episode.status === "active") ?? null;
  const connected = typeof completeCareEpisode === "function" && Boolean(actor?.id && actor?.role) && storageReady !== false && !storageError;
  const dirty = Boolean(completion);

  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const startCompletion = () => {
    if (!activeEpisode || !connected) return;
    intentRef.current = null;
    setCompletion({ episode: activeEpisode, reasonCode: "goal-achieved", reasonNote: "" });
    setSaveState({ kind: "idle" });
  };

  const closeCompletion = () => {
    if (saveState.kind === "saving") return;
    setCompletion(null);
    setSaveState({ kind: "idle" });
    intentRef.current = null;
  };

  const saveCompletion = async () => {
    if (!completion || saveState.kind === "saving") return;
    if (completion.reasonCode === "other" && !completion.reasonNote.trim()) {
      setSaveState({ kind: "error", message: "기타 완료 사유를 입력해주세요." });
      return;
    }
    if (!connected) {
      setSaveState({ kind: "error", message: storageError?.message ?? "관리주기 완료 저장 연결을 준비하고 있습니다." });
      return;
    }
    if (!intentRef.current) intentRef.current = makeUiIntentId("episode-complete");
    setSaveState({ kind: "saving" });
    try {
      const episodeVisits = visits
        .filter((visit) => visit.customerId === customerId && visit.episodeId === completion.episode.id && !visit.deletedAt)
        .sort((left, right) => String(right.date ?? "").localeCompare(String(left.date ?? "")));
      const result = await completeCareEpisode({
        customerId,
        episodeId: completion.episode.id,
        visitId: episodeVisits[0]?.id ?? null,
        intentId: intentRef.current,
        reasonCode: completion.reasonCode,
        reasonNote: completion.reasonNote.trim(),
      }, actor);
      if (!result?.episode || result.episode.status !== "complete") throw new Error("완료된 관리주기를 확인하지 못했습니다.");
      setSaveState({ kind: "success", savedAt: result.event?.occurredAt });
      setCompletion(null);
      intentRef.current = null;
      notify("관리주기를 완료했습니다. 완료 이력은 그대로 보존됩니다.");
    } catch (error) {
      setSaveState({ kind: "error", message: error?.message ?? "관리주기를 완료하지 못했습니다.", code: error?.code });
    }
  };

  return (
    <section className="return-record-panel episode-panel" aria-labelledby="episode-panel-title">
      <header className="return-record-panel-header">
        <div><span>CARE CYCLES</span><h2 id="episode-panel-title">관리주기</h2><p>완료·장기 미방문·완료 후 재개를 이력과 함께 구분합니다.</p></div>
        <button type="button" className="secondary-button compact" onClick={startCompletion} disabled={!activeEpisode || !connected || saveState.kind === "saving"} title={!connected ? "관리주기 완료 저장 연결을 준비하고 있습니다." : undefined}><CheckCircle size={18} /> 현재 주기 완료</button>
      </header>

      {!episodes.length ? (
        <div className="return-panel-empty"><ClockCounterClockwise size={26} /><strong>등록된 관리주기가 없습니다</strong><span>재방문 체크인에서 첫 관리주기를 시작할 수 있습니다.</span></div>
      ) : (
        <div className="episode-card-list">
          {episodes.map((episode) => {
            const events = getEpisodeEvents(episode.id, careEpisodeEvents, episodeEventsByEpisodeId);
            const presentation = episodePresentation({ episode, events, visits, returnCheckIns });
            return (
              <article className={`episode-card ${presentation.tone}`} key={episode.id}>
                <header>
                  <div><span className={`episode-status ${presentation.tone}`}>{presentation.statusLabel}</span>{presentation.longAbsence && <span className="episode-status long-absence">장기 미방문 · {presentation.elapsedDays}일</span>}</div>
                  <small>{formatReturnDate(episode.startedAt)} 시작 · {presentation.visitCount}회 방문</small>
                </header>
                <p>{[...(episode.goals ?? []), ...(episode.bodyAreas ?? [])].map((value) => returnOptionLabel([...RETURN_GOALS, ...RETURN_BODY_AREAS], value)).join(" · ") || "목표·부위 기록 없음"}</p>
                <details><summary>주기 변경 이력 {events.length}건</summary><EpisodeEventList events={events} /></details>
              </article>
            );
          })}
        </div>
      )}

      {!connected && activeEpisode && <p className="return-panel-connection"><Info size={17} /> {storageError ? "기기 저장소 오류로 주기 완료를 저장할 수 없습니다." : "주기 완료 기능은 공통 연결 후 사용할 수 있습니다."}</p>}
      {saveState.kind === "success" && <p className="return-panel-success" role="status"><CheckCircle size={17} weight="fill" /> 이 기기에 완료 이력이 저장됨{Number(pendingSync) > 0 ? ` · PC 동기화 ${pendingSync}건 대기` : ""}</p>}
      {!completion && <ErrorBox state={saveState} />}

      {completion && (
        <div className="return-inline-editor episode-completion-editor">
          <header><div><span>완료 확인</span><h3>현재 관리주기를 완료합니다</h3><p>시스템이 자동으로 닫지 않으며 완료 이벤트를 새로 남깁니다.</p></div><button type="button" onClick={closeCompletion} disabled={saveState.kind === "saving"} aria-label="주기 완료 취소"><X size={19} /></button></header>
          <div className="episode-completion-reasons" role="radiogroup" aria-label="관리주기 완료 사유">
            {EPISODE_COMPLETE_REASONS.map((reason) => <button key={reason.id} type="button" className={completion.reasonCode === reason.id ? "selected" : ""} aria-pressed={completion.reasonCode === reason.id} onClick={() => { intentRef.current = null; setCompletion((current) => ({ ...current, reasonCode: reason.id })); setSaveState({ kind: "idle" }); }}>{completion.reasonCode === reason.id && <Check size={15} />}{reason.label}</button>)}
          </div>
          {completion.reasonCode === "other" && <label><span>기타 완료 사유 *</span><input value={completion.reasonNote} onChange={(event) => { intentRef.current = null; setCompletion((current) => ({ ...current, reasonNote: event.target.value })); setSaveState({ kind: "idle" }); }} /></label>}
          <ErrorBox state={saveState} onRetry={saveState.code ? saveCompletion : null} />
          <div className="return-inline-editor-actions"><button type="button" className="secondary-button" onClick={closeCompletion} disabled={saveState.kind === "saving"}>계속 진행</button><button type="button" className="primary-button" onClick={saveCompletion} disabled={saveState.kind === "saving"}>{saveState.kind === "saving" ? "저장 중…" : "완료 이력 저장"}</button></div>
        </div>
      )}
    </section>
  );
}

function NoteHistory({ note, events }) {
  return (
    <details className="shared-note-history">
      <summary>변경 이력 · v{note.version ?? events.length}</summary>
      {events.length ? <ol>{[...events].reverse().map((event) => <li key={event.id}><span>{formatDateTime(event.occurredAt)}</span><strong>{event.action}</strong><p>{event.textSnapshot}</p><small>{event.actorId || "담당자 미입력"}{event.sourceVisitId ? ` · 방문 ${event.sourceVisitId}` : ""}</small></li>)}</ol> : <p>연결된 변경 이력이 없습니다.</p>}
    </details>
  );
}

export function SharedNotesPanel({
  customer,
  visits = [],
  sharedNotes = [],
  sharedNoteEvents = [],
  sharedNotesByCustomerId = null,
  sharedNoteEventsByNoteId = null,
  mutateSharedNote = null,
  actor = null,
  selectedVisitId = null,
  storageReady = true,
  storageError = null,
  pendingSync = 0,
  onDirtyChange = null,
  notify = noop,
}) {
  const customerId = String(customer?.id ?? "");
  const notes = useMemo(() => getCustomerSharedNotes(customerId, sharedNotes, sharedNotesByCustomerId), [customerId, sharedNotes, sharedNotesByCustomerId]);
  const activeNotes = notes.filter((note) => note.status === "active");
  const archivedNotes = notes.filter((note) => note.status === "archived");
  const [showArchived, setShowArchived] = useState(false);
  const [editor, dispatchEditor] = useReducer(sharedNoteEditorReducer, null);
  const [quickState, setQuickState] = useState({ kind: "idle" });
  const [lastQuickMutation, setLastQuickMutation] = useState(null);
  const editorIntentRef = useRef(null);
  const quickIntentRef = useRef(null);
  const connected = typeof mutateSharedNote === "function" && Boolean(actor?.id && actor?.role) && storageReady !== false && !storageError;
  const editorDirty = isSharedNoteEditorDirty(editor);
  const editorRestricted = Boolean(editor?.draft.noteId && notes.find(note => note.id === editor.draft.noteId)?.customerUseRestricted);
  const sourceVisitId = selectedVisitId ?? visits
    .filter((visit) => visit.customerId === customerId && !visit.deletedAt)
    .sort((left, right) => String(right.date ?? "").localeCompare(String(left.date ?? "")))[0]?.id ?? null;

  useEffect(() => { onDirtyChange?.(editorDirty || quickState.kind === "saving"); }, [editorDirty, quickState.kind, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const openCreate = () => {
    editorIntentRef.current = null;
    dispatchEditor({ type: "open-create", sourceVisitId });
  };
  const openEdit = (note) => {
    editorIntentRef.current = null;
    dispatchEditor({ type: "open-edit", note, sourceVisitId: note.sourceVisitId ?? sourceVisitId });
  };
  const closeEditor = () => {
    if (editor?.saveState?.kind === "saving") return;
    if (editorDirty && typeof window.confirm === "function" && !window.confirm("저장하지 않은 공유메모가 있습니다. 작성 내용을 버릴까요?")) return;
    editorIntentRef.current = null;
    dispatchEditor({ type: "close" });
  };
  const changeEditor = (action) => {
    editorIntentRef.current = null;
    dispatchEditor(action);
  };

  const saveEditor = async () => {
    if (!editor || editorRestricted || editor.saveState.kind === "saving") return;
    if (!connected) {
      dispatchEditor({ type: "save-failure", message: storageError?.message ?? "공유메모 저장 연결을 준비하고 있습니다." });
      return;
    }
    if (!editorIntentRef.current) editorIntentRef.current = makeUiIntentId("shared-note");
    dispatchEditor({ type: "save-start" });
    try {
      const input = buildSharedNoteMutation(customerId, editor, editorIntentRef.current);
      const result = await mutateSharedNote(input, actor);
      if (!result?.note) throw new Error("저장된 공유메모를 확인하지 못했습니다.");
      notify(editor.mode === "create" ? "공유메모를 추가했습니다." : "공유메모의 새 버전을 저장했습니다.");
      editorIntentRef.current = null;
      dispatchEditor({ type: "close" });
    } catch (error) {
      const conflict = error?.code === "STALE_REVISION" ? error?.details?.current ?? null : null;
      dispatchEditor({ type: "save-failure", message: error?.message ?? "공유메모를 저장하지 못했습니다.", code: error?.code, conflict });
    }
  };

  const runQuickMutation = async (payload, { retry = false } = {}) => {
    if (quickState.kind === "saving") return;
    if (!connected) {
      setQuickState({ kind: "error", message: storageError?.message ?? "공유메모 저장 연결을 준비하고 있습니다." });
      return;
    }
    if (!retry || !quickIntentRef.current) quickIntentRef.current = makeUiIntentId(`shared-note-${payload.action}`);
    const input = { ...payload, customerId, intentId: quickIntentRef.current };
    setLastQuickMutation(input);
    setQuickState({ kind: "saving" });
    try {
      const result = await mutateSharedNote(input, actor);
      if (!result?.note) throw new Error("변경된 공유메모를 확인하지 못했습니다.");
      setQuickState({ kind: "success", action: payload.action });
      setLastQuickMutation(null);
      quickIntentRef.current = null;
      notify(payload.action === "archive" ? "공유메모를 보관했습니다." : payload.action === "restore" ? "공유메모를 복원했습니다." : payload.action === "pin" ? "공유메모를 고정했습니다." : "공유메모 고정을 해제했습니다.");
    } catch (error) {
      setQuickState({ kind: "error", message: error?.message ?? "공유메모 상태를 변경하지 못했습니다.", code: error?.code, conflict: error?.details?.current ?? null });
    }
  };

  const retryQuick = () => {
    if (!lastQuickMutation) return;
    const conflict = quickState.conflict;
    const payload = conflict ? { ...lastQuickMutation, expectedRevision: conflict.revision, intentId: undefined } : lastQuickMutation;
    if (conflict) quickIntentRef.current = null;
    runQuickMutation(payload, { retry: !conflict });
  };

  const visibleNotes = showArchived ? archivedNotes : activeNotes;
  return (
    <section className="return-record-panel shared-notes-panel" aria-labelledby="shared-notes-title">
      <header className="return-record-panel-header">
        <div><span>TEAM NOTES</span><h2 id="shared-notes-title">전 직원 공유메모</h2><p>고객 전체에 귀속되며 고객 확인 화면에는 표시하지 않습니다.</p></div>
        <button type="button" className="primary-button compact" onClick={openCreate} disabled={!connected || editor?.saveState?.kind === "saving"}><Plus size={18} /> 메모 추가</button>
      </header>
      <div className="shared-note-filters" role="group" aria-label="공유메모 상태 필터"><button type="button" className={!showArchived ? "active" : ""} aria-pressed={!showArchived} onClick={() => setShowArchived(false)}>활성 {activeNotes.length}</button><button type="button" className={showArchived ? "active" : ""} aria-pressed={showArchived} onClick={() => setShowArchived(true)}>보관 {archivedNotes.length}</button></div>

      {!connected && <p className="return-panel-connection"><Info size={17} /> {storageError ? "기기 저장소 오류로 공유메모를 변경할 수 없습니다." : "메모는 조회할 수 있으며 추가·수정 연결을 준비하고 있습니다."}</p>}
      <ErrorBox state={quickState} onRetry={lastQuickMutation && !quickState.conflict ? retryQuick : null} onUseLatest={quickState.conflict ? retryQuick : null} />
      {quickState.kind === "success" && <p className="return-panel-success" role="status"><CheckCircle size={17} weight="fill" /> 이 기기에 메모 변경이 저장됨{Number(pendingSync) > 0 ? ` · PC 동기화 ${pendingSync}건 대기` : ""}</p>}

      {!visibleNotes.length ? (
        <div className="return-panel-empty"><NotePencil size={26} /><strong>{showArchived ? "보관된 공유메모가 없습니다" : "공유 메모가 없습니다"}</strong><span>{showArchived ? "보관한 메모는 이곳에서 복원할 수 있습니다." : "주의사항과 고객 반응을 전 직원이 함께 확인할 수 있습니다."}</span>{!showArchived && <button type="button" onClick={openCreate} disabled={!connected}>메모 추가</button>}</div>
      ) : (
        <div className="shared-note-list">
          {visibleNotes.map((note) => {
            const events = listFromIndex(sharedNoteEventsByNoteId, note.id, sharedNoteEvents.filter((event) => event.noteId === note.id && !event.deletedAt));
            const sourceVisit = visits.find((visit) => visit.id === note.sourceVisitId && visit.customerId === customerId);
            return (
              <article className={`shared-note-card ${note.category}${note.pinned ? " pinned" : ""}${note.status === "archived" ? " archived" : ""}`} key={note.id}>
                <header><div><span className="shared-note-category">{note.category === "precaution" && <WarningCircle size={15} weight="fill" />}{sharedNoteCategoryLabel(note.category)}</span>{note.pinned && <span className="shared-note-pinned"><PushPin size={14} weight="fill" /> 고정</span>}{note.status === "archived" && <span className="shared-note-archived">보관</span>}</div><small>v{note.version ?? 1}</small></header>
                <p>{note.customerUseRestricted ? "고객 요청으로 일반 활용이 중단된 메모입니다." : note.text}</p>
                <footer><span>작성 {note.authorId || "미입력"} · 최근 수정 {formatDateTime(note.updatedAt)}</span><small>{sourceVisit ? `출처 ${formatReturnDate(sourceVisit.date)} 방문` : note.sourceVisitId ? `출처 방문 ${note.sourceVisitId}` : "출처 방문 없음"}</small></footer>
                {!note.customerUseRestricted && <NoteHistory note={note} events={events} />}
                {!note.customerUseRestricted && <div className="shared-note-actions">
                  {note.status === "active" ? <>
                    <button type="button" onClick={() => openEdit(note)} disabled={!connected}><NotePencil size={16} /> 수정</button>
                    <button type="button" onClick={() => runQuickMutation({ noteId: note.id, expectedRevision: note.revision, action: note.pinned ? "unpin" : "pin" })} disabled={!connected || quickState.kind === "saving"}>{note.pinned ? <PushPinSlash size={16} /> : <PushPin size={16} />}{note.pinned ? "고정 해제" : "고정"}</button>
                    <button type="button" onClick={() => runQuickMutation({ noteId: note.id, expectedRevision: note.revision, action: "archive" })} disabled={!connected || quickState.kind === "saving"}><Archive size={16} /> 보관</button>
                  </> : <button type="button" onClick={() => runQuickMutation({ noteId: note.id, expectedRevision: note.revision, action: "restore" })} disabled={!connected || quickState.kind === "saving"}><ArrowCounterClockwise size={16} /> 복원</button>}
                </div>}
              </article>
            );
          })}
        </div>
      )}

      {editorRestricted && <p role="status">작성 중 이 메모의 일반 활용이 중단되었습니다. 미저장 입력은 유지되며 일반 상담에서는 표시하지 않습니다.</p>}
      {editor && !editorRestricted && (
        <div className="return-inline-editor shared-note-editor">
          <header><div><span>{editor.mode === "create" ? "새 공유메모" : `공유메모 v${editor.draft.expectedRevision} 수정`}</span><h3>{editor.mode === "create" ? "전 직원에게 남길 내용을 기록합니다" : "원문을 덮지 않고 새 버전으로 저장합니다"}</h3></div><button type="button" onClick={closeEditor} disabled={editor.saveState.kind === "saving"} aria-label="공유메모 편집 닫기"><X size={19} /></button></header>
          <fieldset><legend>분류 *</legend><div className="shared-note-category-grid" role="radiogroup">{SHARED_NOTE_CATEGORIES.map((category) => <button key={category.id} type="button" className={editor.draft.category === category.id ? "selected" : ""} aria-pressed={editor.draft.category === category.id} onClick={() => changeEditor({ type: "set-field", field: "category", value: category.id })}>{editor.draft.category === category.id && <Check size={15} />}{category.label}</button>)}</div></fieldset>
          <div className="shared-note-quick-phrases" role="group" aria-label="빠른 문구">{(SHARED_NOTE_QUICK_PHRASES[editor.draft.category] ?? []).map((phrase) => <button key={phrase} type="button" onClick={() => changeEditor({ type: "append-phrase", value: phrase })}><Plus size={14} />{phrase}</button>)}</div>
          <label><span>메모 내용 *</span><textarea value={editor.draft.text} onChange={(event) => changeEditor({ type: "set-field", field: "text", value: event.target.value })} placeholder="태블릿에서는 빠른 문구를 선택하고, 긴 내용은 PC에서 보완할 수 있습니다." /></label>
          <button type="button" className={`shared-note-pin-toggle${editor.draft.pinned ? " selected" : ""}`} aria-pressed={editor.draft.pinned} onClick={() => changeEditor({ type: "set-field", field: "pinned", value: !editor.draft.pinned })}><PushPin size={17} weight={editor.draft.pinned ? "fill" : "regular"} /> 고객 헤더와 빠른 기록에 우선 고정</button>
          {editor.conflict && <div className="shared-note-conflict" role="alert"><WarningCircle size={19} /><div><strong>다른 직원이 먼저 수정했습니다.</strong><p><span>최신 버전</span>{editor.conflict.text}</p><p><span>내 작성 내용</span>{editor.draft.text}</p></div><div><button type="button" onClick={() => dispatchEditor({ type: "use-latest", note: editor.conflict })}>최신 내용 사용</button><button type="button" onClick={() => dispatchEditor({ type: "keep-mine", note: editor.conflict })}>내 내용 유지 후 재검토</button></div></div>}
          <ErrorBox state={editor.saveState} onRetry={editor.saveState.code && editor.saveState.code !== "STALE_REVISION" ? saveEditor : null} />
          <div className="return-inline-editor-actions"><span>{editorDirty ? "작성 중 · 저장되지 않음" : "변경 없음"}</span><button type="button" className="secondary-button" onClick={closeEditor} disabled={editor.saveState.kind === "saving"}>취소</button><button type="button" className="primary-button" onClick={saveEditor} disabled={editor.saveState.kind === "saving" || !editor.draft.text.trim()}><FloppyDisk size={17} /> {editor.saveState.kind === "saving" ? "저장 중…" : "새 버전 저장"}</button></div>
        </div>
      )}
    </section>
  );
}
