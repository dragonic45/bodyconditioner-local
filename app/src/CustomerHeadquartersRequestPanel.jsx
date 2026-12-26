import { useEffect, useId, useRef, useState } from "react";
import "./CustomerDataRequestPanel.css";
import "./CustomerHeadquartersRequestPanel.css";

const fresh = () => crypto.randomUUID();
const emptyDraft = () => ({ intentId: fresh(), note: "", purposes: ["quality_review"],
  trigger: null });
const editable = saved => saved ? { intentId: fresh(), note: saved.note ?? "", purposes: [...saved.purposes],
  trigger: saved.trigger ? { ...saved.trigger } : null } : emptyDraft();
const purposes = { quality_review: "관리 관련 문의", direct_counseling: "고객상담 도움 요청" };
const triggers = { customer_request: "고객이 상담을 요청함", store_handoff: "매장에서 상담을 인계함", arranged_followup: "미리 안내한 관리 후 확인" };
const errorLabel = failure => ({
  CUSTOMER_HQ_REQUEST_SOURCE_CHANGED: "고객 또는 자료 보호 상태가 변경되었습니다. 최신 상태를 불러와 확인해 주세요. 입력한 내용은 유지됩니다.",
  CUSTOMER_HQ_REQUEST_REVISION_CONFLICT: "다른 화면에서 초안이 바뀌었습니다. 최신 초안을 불러와 확인해 주세요. 입력한 내용은 유지됩니다.",
  CUSTOMER_HQ_REQUEST_SOURCE_SHARING_DEFERRED: "현재는 문의 글만 준비합니다. 차트·문진·상담 원문의 본사 연결은 보류되어 있습니다.",
  CUSTOMER_HQ_REQUEST_RELATION_MISMATCH: "현재 고객에게 속한 기록인지 다시 확인해 주세요.",
  CUSTOMER_HQ_REQUEST_TRIGGER_INVALID: "본사 고객상담을 요청하는 이유를 선택해 주세요.",
  AUTH: "현재 매장관리자 로그인을 다시 확인해 주세요. 저장된 초안은 유지됩니다.",
}[failure?.code] || "초안을 저장하거나 불러오지 못했습니다. 입력 내용은 유지됩니다. 현재 고객과 연결 상태를 확인해 주세요.");

/** Local preparation only. A draft is never a consent, transport queue or HQ receipt. */
export function CustomerHeadquartersRequestPanel({ customerId, api, active = true, requestScope = "", onDirtyChange }) {
  const titleId = useId();
  const [open, setOpen] = useState(false), [workspace, setWorkspace] = useState(null), [draft, setDraft] = useState(emptyDraft);
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const dialog = useRef(null), opener = useRef(null), heading = useRef(null), alive = useRef(true), dataGeneration = useRef(null);
  const operation = useRef(false), guard = useRef({ customerId, active, requestScope, generation: 0 });
  const callbacks = useRef({ api, onDirtyChange }); callbacks.current = { api, onDirtyChange };
  if (guard.current.customerId !== customerId || guard.current.active !== active || guard.current.requestScope !== requestScope) {
    guard.current = { customerId, active, requestScope, generation: guard.current.generation + 1 };
  }
  const current = token => alive.current && guard.current.active && guard.current.generation === token;
  const data = current(dataGeneration.current) ? workspace : null;
  const noteBlocked = ["restricted", "source_redacted"].includes(data?.draft?.noteState);
  useEffect(() => { alive.current = true; return () => { alive.current = false; callbacks.current.onDirtyChange?.(false); }; }, []);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => {
    dialog.current?.close(); setOpen(false); setWorkspace(null); setDraft(emptyDraft()); setDirty(false);
    setBusy(false); operation.current = false; setError(""); setNotice(""); setReviewing(false); setConflict(false);
  }, [customerId]);
  useEffect(() => {
    // A temporary lock/renewed grant invalidates reads, not the same owner's unsaved input.
    dialog.current?.close(); setOpen(false); setBusy(false); operation.current = false; setReviewing(false);
    setError(""); setNotice("");
  }, [active, requestScope]);
  useEffect(() => {
    if (open) { if (!dialog.current.open) dialog.current.showModal(); heading.current?.focus(); }
    else dialog.current?.close();
  }, [open, reviewing]);
  function change(patch) {
    setDraft(value => ({ ...value, ...patch, intentId: fresh() }));
    setDirty(true); setError(""); setNotice("");
  }
  function toggle(field, value) {
    const values = draft[field].includes(value) ? draft[field].filter(id => id !== value) : [...draft[field], value];
    change({ [field]: values, ...(field === "purposes" ? {
      trigger: values.includes("direct_counseling") ? draft.trigger || { type: "store_handoff" } : null,
    } : {}) });
  }
  function close() {
    if (operation.current || dirty && !window.confirm("저장하지 않은 요청 내용을 버리고 닫을까요?")) return;
    setOpen(false); setDirty(false); opener.current?.focus();
  }
  async function load({ preserveInput = false } = {}) {
    if (operation.current) return;
    const token = guard.current.generation;
    operation.current = true; setBusy(true); setError("");
    try {
      const result = await callbacks.current.api.load({ customerId });
      if (!current(token)) return;
      if (result?.customer?.id !== customerId || result.state !== "local_draft") throw new Error("CUSTOMER_MISMATCH");
      setReviewing(false);
      const loadedNoteWasRedacted = preserveInput && result.draft?.noteState === "redacted"
        && workspace?.draft?.revision === result.draft.revision && workspace?.draft?.noteState !== "redacted";
      if (loadedNoteWasRedacted) setDraft(value => ({ ...value, note: "", intentId: fresh() }));
      if (preserveInput && workspace && result.savedRevision !== workspace.savedRevision) {
        dataGeneration.current = token;
        setWorkspace({ ...result, savedRevision: workspace.savedRevision });
        setConflict(true); setError("다른 화면에서 저장한 초안이 있습니다. 현재 입력은 유지했습니다. 저장된 초안을 불러와 확인해 주세요."); return;
      }
      dataGeneration.current = token; setWorkspace(result);
      setConflict(false);
      if (!preserveInput) { setDraft(editable(result.draft)); setDirty(false); setNotice(""); }
      else setNotice(loadedNoteWasRedacted
        ? "이전에 저장한 메모가 정리되어, 열려 있던 입력칸의 메모도 비웠습니다. 요청 목적은 유지됩니다."
        : "최신 상태를 불러왔습니다. 작성한 내용과 요청 목적은 유지됩니다.");
    } catch (failure) { if (current(token)) setError(errorLabel(failure)); }
    finally { if (current(token)) { operation.current = false; setBusy(false); } }
  }
  function review() {
    if (!data || busy || noteBlocked || conflict) return;
    if (!draft.note.trim()) { setError("본사에서 확인할 내용을 적어 주세요."); return; }
    if (!draft.purposes.length) { setError("요청 목적을 선택해 주세요."); return; }
    setError(""); setReviewing(true);
  }
  async function save() {
    if (operation.current || !data || !dirty || noteBlocked || conflict) return;
    const token = guard.current.generation;
    operation.current = true; setBusy(true); setError("");
    try {
      const result = await callbacks.current.api.save({ ...draft, customerId, storeId: data.customer.storeId,
        expectedRevision: data.savedRevision, modelFingerprint: data.modelFingerprint });
      if (!current(token)) return;
      if (result?.state !== "local_draft" || result.draft?.customerId !== customerId
        || result.draft.storeId !== data.customer.storeId) throw new Error("CUSTOMER_MISMATCH");
      setWorkspace(value => ({ ...value, draft: result.draft, savedRevision: result.revision, sourceChanged: false }));
      setDraft(editable(result.draft)); setDirty(false); setReviewing(false);
      setNotice(result.draft.noteState && result.draft.noteState !== "current"
        ? "저장했던 초안의 현재 상태를 확인했습니다. 정리하거나 사용을 중단한 메모는 다시 불러오지 않습니다."
        : "이 매장 PC에 초안을 저장했습니다. 다시 열어 이어서 작성할 수 있습니다. 본사에는 아직 접수되지 않았습니다.");
    } catch (failure) { if (current(token)) {
      setError(errorLabel(failure));
      setConflict(failure?.code === "CUSTOMER_HQ_REQUEST_REVISION_CONFLICT");
    } }
    finally { if (current(token)) { operation.current = false; setBusy(false); } }
  }
  return <>
    <button type="button" ref={opener} className="secondary-button customer-request-entry"
      disabled={!active || !customerId || !api?.load || !api?.save}
      onClick={() => { setOpen(true); void load({ preserveInput: dirty }); }}>본사 도움 요청</button>
    <dialog ref={dialog} className="customer-request-dialog customer-hq-request-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); close(); }}>
      <header className="customer-request-heading"><div><span className="eyebrow">매장관리자 · 본사 공용 접수 준비</span>
        <h2 id={titleId} ref={heading} tabIndex={-1}>{reviewing ? "요청 내용 확인" : "본사 도움 요청"}</h2></div>
        <button type="button" className="secondary-button" disabled={busy} onClick={close}>닫기</button></header>
      <div className="customer-request-body">
        <section className="customer-request-person"><strong>{data?.customer.name || "선택 고객"}</strong>
          <p>본사 공용 접수함에 도움을 요청하는 글을 준비합니다.</p></section>
        <p className="customer-hq-request-status">현재는 매장에 초안을 저장할 수 있습니다. 본사 전송 연결과 고객별 안내 확인이 준비되면 접수를 이어갈 수 있습니다.</p>
        <p>문진·차트·상담 원문은 매장에 보관합니다. 이 요청에 자동으로 첨부하지 않습니다. 문의 글에는 필요한 설명만 적어 주세요.</p>
        {error && <p role="alert" className="customer-request-error">{error}</p>}
        {conflict && <button type="button" className="secondary-button" disabled={busy} onClick={() => {
          if (window.confirm("현재 화면에서 저장하지 않은 입력을 버리고, 다른 화면에서 저장한 최신 초안을 불러올까요?")) void load();
        }}>저장된 초안 불러오기</button>}
        {notice && <p role="status" className="customer-request-review">{notice}</p>}
        {busy && !data && <p role="status">선택 고객과 문의 초안을 확인하고 있습니다…</p>}
        {!busy && !data && error && <button type="button" className="secondary-button" onClick={() => void load({ preserveInput: dirty })}>다시 불러오기</button>}
        {data && <>
          {data.sourceChanged && <p className="customer-request-review">초안을 저장한 뒤 고객 또는 자료 보호 상태가 달라졌습니다. 현재 상태를 확인한 뒤 이어서 작성해 주세요.</p>}
          {data.draft?.sourceSelectionDeferred && <p className="customer-request-review">이전 초안에서 골랐던 기록의 본사 연결은 보류되었습니다. 기존 초안의 보호 이력은 매장에 유지하며, 이 화면에서는 문의 글만 준비합니다.</p>}
          {data.restrictionsPresent && <p className="customer-request-error">이 고객에게 자료 사용 중단 또는 정리 요청이 있습니다. 초안 저장으로 해당 제한이 해제되거나 본사 활용이 허용되지는 않습니다.</p>}
          {noteBlocked && <p className="customer-request-error">이 요청의 메모나 관련 기록이 활용 중단·정리 대상입니다. 내용을 다시 사용하지 않도록 초안 수정을 멈췄습니다. 고객정보 요청 처리에서 현재 상태를 확인해 주세요.</p>}
          {data.draft?.noteState === "redacted" && <p className="customer-request-review">이 초안의 이전 메모는 정리되었습니다. 정리한 내용을 다시 채우지 않습니다.</p>}
          {reviewing ? <section className="customer-request-review customer-hq-request-summary">
            <h3>저장할 초안</h3><p>{draft.purposes.map(value => purposes[value]).join(" · ")}</p>
            {draft.trigger && <p>{triggers[draft.trigger.type]}</p>}
            <p className="customer-hq-request-note">{noteBlocked ? "사용 중단·정리된 메모는 표시하지 않습니다." : draft.note}</p>
            <p>차트·문진·상담 원문을 첨부하지 않습니다. 문의에 직접 적은 고객정보는 향후 본사 접수 시 글과 함께 전달되므로 내용을 확인해 주세요.</p>
            <p>저장한 초안과 본사의 실제 수신 결과는 따로 표시합니다. 이번 저장은 본사 전송이 아닙니다.</p>
          </section> : <>
            <fieldset className="customer-request-scope" disabled={busy || noteBlocked}><legend>요청 목적</legend>
              <div className="customer-request-kind-options">{Object.entries(purposes).map(([value, label]) => <label key={value}>
                <input type="checkbox" checked={draft.purposes.includes(value)} onChange={() => toggle("purposes", value)} /><span>{label}</span>
              </label>)}</div></fieldset>
            {draft.purposes.includes("direct_counseling") && <label className="customer-hq-request-field">상담 요청 이유
              <select disabled={busy || noteBlocked} value={draft.trigger?.type || "store_handoff"} onChange={event => change({ trigger: { type: event.target.value } })}>
                {Object.entries(triggers).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></label>}
            <label className="customer-hq-request-field">본사에서 확인할 내용
              <textarea rows={5} maxLength={20000} disabled={busy || noteBlocked} value={noteBlocked ? "" : draft.note}
                onChange={event => change({ note: event.target.value })} placeholder="확인이 필요한 점과 본사에 부탁할 내용을 적어 주세요." />
            </label>
          </>}
        </>}
      </div>
      <footer className="customer-request-actions">
        {data && <button type="button" className="secondary-button" disabled={busy} onClick={() => {
          void load({ preserveInput: dirty });
        }}>최신 상태 불러오기</button>}
        {reviewing ? <><button type="button" className="secondary-button" disabled={busy} onClick={() => setReviewing(false)}>내용 수정</button>
          <button type="button" className="primary-button" disabled={busy || !dirty || noteBlocked || conflict} onClick={() => void save()}>{busy ? "저장 중…" : "매장에 초안 저장"}</button></>
          : <button type="button" className="primary-button" disabled={busy || !data || !dirty || noteBlocked || conflict} onClick={review}>내용 확인</button>}
      </footer>
    </dialog>
  </>;
}
