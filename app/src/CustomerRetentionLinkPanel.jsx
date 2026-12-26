import { useEffect, useRef, useState } from "react";
import { customerRetentionReasonLabel } from "./domain/customerRetentionLink.js";
import "./CustomerDataRequestPanel.css";

const fresh = () => crypto.randomUUID();
const empty = () => ({ intentId: fresh(), episodeIds: [], visitIds: [], originalRecordKeys: [], accountIds: [],
  passRelation: "unverified", careFacts: [], passFacts: [], noticeEvidence: { state: "unverified", label: "", appliedDate: null, reference: "" } });
const date = value => value?.slice(0, 10) || "날짜 미기록";
const inputStyle = { width: "100%", minHeight: 44, boxSizing: "border-box", flex: "1 1 auto" };
const stateLabel = link => link.calculation.state === "held" ? "확인 필요" : link.calculation.state === "ongoing" ? "관련 이용 진행 중 · 기산 전"
  : link.calculation.expired ? "계산된 보관기간 지남" : `${link.calculation.endsAt}까지 · 3년`;
const errorLabel = error => ({ CUSTOMER_RETENTION_SOURCE_CHANGED: "관련 기록이 변경되었습니다. 최신 목록을 확인한 뒤 다시 저장해주세요.",
  CUSTOMER_RETENTION_REVISION_CONFLICT: "다른 화면에서 연결 사실이 바뀌었습니다. 최신 내역을 확인해주세요.",
  CUSTOMER_RETENTION_NOTICE_HQ_EXCLUDED: "매장 종이 안내에는 본사 이용 목적이 포함되어 있지 않습니다. 실제 적용한 안내를 다시 확인해주세요.",
  CUSTOMER_RETENTION_SERVICE_FACT_INVALID: "완료된 관련 관리의 실제 날짜를 확인해주세요. 미래 날짜는 저장할 수 없습니다.",
  CUSTOMER_RETENTION_PASS_FACT_INVALID: "관련 이용권의 실제 종료일과 날짜 근거를 확인해주세요.",
  CUSTOMER_RETENTION_NOTICE_FACT_INVALID: "안내가 실제 적용된 날짜를 확인해주세요. 미래 적용일은 확인 사실로 저장할 수 없습니다.",
  CUSTOMER_RETENTION_SELECTION_REQUIRED: "관련 관리주기나 방문·원문을 선택해주세요.",
}[error?.code] ?? "현재 매장과 고객을 확인하고 다시 시도해주세요. 저장된 원문은 유지됩니다.");

/** Store-local relationship/fact editor; no HQ grant, consent or send action. */
export function CustomerRetentionLinkPanel({ customerId, loadWorkspace, onSave, onReconcile, active = true,
  refreshToken, onDirtyChange }) {
  const [open, setOpen] = useState(false), [dataState, setData] = useState(null), [draft, setDraft] = useState(empty);
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef(null), opener = useRef(null), heading = useRef(null), alive = useRef(true), dataGeneration = useRef(null);
  const guard = useRef({ customerId, active, generation: 0 });
  const callbacks = useRef({ loadWorkspace, onSave, onReconcile }); callbacks.current = { loadWorkspace, onSave, onReconcile };
  if (guard.current.customerId !== customerId || guard.current.active !== active) {
    guard.current = { customerId, active, generation: guard.current.generation + 1 };
  }
  const current = token => alive.current && guard.current.active && token === guard.current.generation;
  const data = current(dataGeneration.current) ? dataState : null;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    dialog.current?.close(); setOpen(false); setData(null); setDraft(empty()); setDirty(false); setBusy(false); setError(""); setNotice("");
  }, [customerId, active]);
  useEffect(() => {
    if (open) { if (!dialog.current.open) dialog.current.showModal(); heading.current?.focus(); }
    else dialog.current?.close();
  }, [open]);
  async function load({ reset = true } = {}) {
    const token = guard.current.generation;
    setBusy(true); setError("");
    try {
      const result = await callbacks.current.loadWorkspace({ customerId });
      if (!current(token)) return;
      if (result?.customer?.id !== customerId) throw new Error("CUSTOMER_MISMATCH");
      dataGeneration.current = token;
      setData(result);
      if (reset) { setDraft(empty()); setDirty(false); }
    } catch (failure) { if (current(token)) setError(errorLabel(failure)); }
    finally { if (current(token)) setBusy(false); }
  }
  useEffect(() => {
    if (open && !dirty) void load();
    // A business refresh must not overwrite an unsaved local selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);
  function change(patch) { setDraft(value => ({ ...value, ...patch, intentId: fresh() })); setDirty(true); setNotice(""); }
  function toggle(field, value) {
    const values = draft[field].includes(value) ? draft[field].filter(id => id !== value) : [...draft[field], value];
    const patch = { [field]: values };
    if (field === "episodeIds" || field === "visitIds") {
      const episodes = field === "episodeIds" ? values : draft.episodeIds;
      const selectedVisits = field === "visitIds" ? values : draft.visitIds;
      patch.careFacts = draft.careFacts.filter(fact => data.visits.some(visit => visit.id === fact.visitId
        && (selectedVisits.includes(visit.id) || episodes.includes(visit.episodeId))));
    }
    if (field === "accountIds") {
      patch.passRelation = values.length ? "selected" : "unverified";
      patch.passFacts = draft.passFacts.filter(f => values.includes(f.accountId));
    }
    change(patch);
  }
  function edit(link) {
    if (dirty && !window.confirm("저장하지 않은 입력을 버리고 이 연결을 확인할까요?")) return;
    setDraft({ ...empty(), linkId: link.id, expectedRevision: link.revision, episodeIds: [...link.episodeIds], visitIds: [...link.visitIds],
      originalRecordKeys: [...link.originalRecordKeys], accountIds: [...link.accountIds], passRelation: link.passRelation,
      careFacts: link.careFacts.map(f => ({ visitId: f.visitId, serviceDate: f.serviceDate })),
      passFacts: link.passFacts.map(f => ({ accountId: f.accountId, state: f.state, date: f.date, dateBasis: f.dateBasis })),
      noticeEvidence: { ...link.noticeEvidence } }); setDirty(false); setNotice("");
  }
  function close() {
    if (busy || dirty && !window.confirm("저장하지 않은 기간 연결 입력을 버리고 닫을까요?")) return;
    setDirty(false); setDraft(empty()); setOpen(false); opener.current?.focus();
  }
  function reload() {
    if (dirty && !window.confirm("저장하지 않은 입력을 버리고 최신 목록을 다시 확인할까요?")) return;
    void load();
  }
  async function save() {
    if (busy || !data || !dirty) return;
    const token = guard.current.generation;
    setBusy(true); setError("");
    try {
      await callbacks.current.onSave({ ...draft, customerId, modelFingerprint: data.modelFingerprint });
      if (!current(token)) return;
      setDirty(false); setNotice("관련 범위와 확인한 사실을 매장에 저장했습니다.");
      await load();
    } catch (failure) { if (current(token)) setError(errorLabel(failure)); }
    finally { if (current(token)) setBusy(false); }
  }
  const visits = data?.visits.filter(v => draft.visitIds.includes(v.id) || draft.episodeIds.includes(v.episodeId)) ?? [];
  const accountRows = data?.accounts.filter(a => draft.accountIds.includes(a.id)) ?? [];
  return <>
    <button type="button" ref={opener} className="secondary-button customer-request-entry" disabled={!active || !customerId || !loadWorkspace}
      onClick={() => { setOpen(true); void load(); }}>기록 보관기간 연결</button>
    <dialog ref={dialog} className="customer-request-dialog" aria-labelledby="customer-retention-title" onCancel={event => { event.preventDefault(); close(); }}>
      <header className="customer-request-heading"><div><span className="eyebrow">매장관리자 · 확인한 관련 사실 자동 반영</span>
        <h2 id="customer-retention-title" ref={heading} tabIndex={-1}>기록 보관기간 연결</h2></div>
        <button type="button" className="secondary-button" disabled={busy} onClick={close}>닫기</button></header>
      <div className="customer-request-body">
        <section className="customer-request-person"><strong>{data?.customer.name || "선택 고객"}</strong>
          <p>처음 연결한 관련 관리·이용권 안의 확인된 변경을 따라 3년 기간을 다시 계산합니다. 본사 열람·연락으로 연장하지 않습니다.</p></section>
        <p>기간 연결을 저장해도 본사로 자료가 전송되지는 않습니다.</p>
        {error && <p role="alert" className="customer-request-error">{error}</p>}
        {notice && <p role="status" className="customer-request-review">{notice}</p>}
        {busy && !data && <p role="status">관련 저장 사실을 확인하고 있습니다…</p>}
        {data?.links.length > 0 && <section className="customer-request-history"><h3>저장한 연결</h3><ul>{data.links.map(link => <li key={link.id}>
          <strong>{stateLabel(link)}</strong><span>관리주기 {link.episodeIds.length}개 · 개별 방문 {link.visitIds.length}개 · 이용권 {link.accountIds.length}개</span>
          {link.calculation.reasons.map(reason => <span key={reason}>{customerRetentionReasonLabel(reason)}</span>)}
          <span>당시 안내 사실: {link.noticeEvidence.state === "recorded" ? link.noticeEvidence.label : "확인 필요"}</span>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => edit(link)}>연결 사실 확인·정정</button>
        </li>)}</ul></section>}
        {data && <fieldset className="customer-request-scope" disabled={busy}>
          <legend>{draft.linkId ? "저장한 연결의 사실 정정" : "처음 연결할 관련 범위"}</legend>
          <div className="customer-request-targets">
            <section><h3>관련 관리주기</h3><p>선택한 주기에 명시적으로 연결된 이후 기록만 따라갑니다. 새 무관 주기는 포함하지 않습니다.</p>
              {data.episodes.length ? data.episodes.map((episode, index) => <label key={episode.id}><input type="checkbox"
                checked={draft.episodeIds.includes(episode.id)} onChange={() => toggle("episodeIds", episode.id)} />
                <span>관리주기 {index + 1} · 시작 {date(episode.startedAt)} · {episode.status === "active" ? "진행 중" : episode.status === "complete" ? "완료" : "상태 확인 필요"}
                  {episode.reopenedAt && <small>재개 {date(episode.reopenedAt)} · 과거 완료일로 종료 처리하지 않습니다.</small>}</span></label>) : <p>저장된 관리주기가 없습니다. 개별 방문을 선택할 수 있습니다.</p>}
            </section>
            <section><h3>개별 방문</h3>{data.visits.map((visit, index) => <label key={visit.id}><input type="checkbox"
              checked={draft.visitIds.includes(visit.id)} onChange={() => toggle("visitIds", visit.id)} />
              <span>방문 {index + 1} · {date(visit.date)} · {visit.careStatus === "complete" ? "관리기록 완료" : "관리 완료 사실 확인 필요"}</span></label>)}</section>
            {data.originals.some(row => !row.visitId) && <section><h3>방문과 별도로 저장된 원문</h3><p>필요한 기존 원문만 선택합니다. 전송 항목을 정하는 화면은 아닙니다.</p>
              {data.originals.filter(row => !row.visitId).map((row, index) => <label key={row.key}><input type="checkbox" checked={draft.originalRecordKeys.includes(row.key)}
                onChange={() => toggle("originalRecordKeys", row.key)} /><span>독립 기록 {index + 1} · {row.storeName === "chartSessions" ? "차트" : "관련 기록"}</span></label>)}</section>}
            <section><h3>실제 관리일</h3><p>접수일을 참고로 표시합니다. 실제 시행한 날짜를 확인한 완료 기록만 기간 계산에 사용합니다.</p>
              {visits.filter(v => v.careStatus === "complete").map((visit, index) => <label key={visit.id} style={{ flexWrap: "wrap" }}>
                <span>완료 관리 {index + 1} · 접수 {date(visit.date)}</span><input style={inputStyle} type="date" aria-label={`완료 관리 ${index + 1} 실제 시행일`}
                  value={draft.careFacts.find(f => f.visitId === visit.id)?.serviceDate ?? ""} onChange={event => change({ careFacts: draft.careFacts.filter(f => f.visitId !== visit.id)
                    .concat(event.target.value ? [{ visitId: visit.id, serviceDate: event.target.value }] : []) })} /></label>)}
              {!visits.some(v => v.careStatus === "complete") && <p>선택 범위에 완료된 관리기록이 아직 없습니다. 진행 중과 확인 필요를 구분해 저장합니다.</p>}
            </section>
            <section><h3>관련 이용권</h3><p>같은 고객의 모든 이용권을 묶지 않습니다. 잔여 0이나 종료일 없음은 종료·해당 없음의 근거가 아닙니다.</p>
              <label>관계 확인<select style={inputStyle} value={draft.passRelation} onChange={event => change({ passRelation: event.target.value,
                ...(event.target.value !== "selected" ? { accountIds: [], passFacts: [] } : {}) })}>
                <option value="unverified">관련 이용권 확인 필요</option><option value="not_applicable">이 범위에 관련 이용권 없음을 확인</option><option value="selected">아래 이용권을 연결</option></select></label>
              {data.accounts.map((account, index) => <label key={account.id}><input type="checkbox" checked={draft.accountIds.includes(account.id)} onChange={() => toggle("accountIds", account.id)} />
                <span>{account.name || `이용권 ${index + 1}`}<small>저장 종료일 {account.validUntil || "없음 · 종료 사실 확인 필요"}
                  {account.needsCurrentReview ? " · 현재 확정 내역 확인 필요" : ""}{account.usedVisitIds.some(id => visits.some(v => v.id === id)) ? " · 선택 방문에서 사용한 이력 있음" : ""}</small></span></label>)}
              {accountRows.map((account, index) => {
                const fact = draft.passFacts.find(f => f.accountId === account.id) ?? { accountId: account.id, state: "unverified", date: null, dateBasis: "confirmed_date" };
                const update = patch => change({ passFacts: draft.passFacts.filter(f => f.accountId !== account.id).concat({ ...fact, ...patch }) });
                return <div key={account.id}><h4>{account.name || `이용권 ${index + 1}`}의 종료 사실</h4>
                  <label>확인 상태<select style={inputStyle} value={fact.state} onChange={event => update({ state: event.target.value, date: null })}>
                    <option value="unverified">확인 필요</option><option value="ongoing">현재 관련 이용 진행 중</option><option value="closed">실제 종료일 확인</option></select></label>
                  {fact.state === "closed" && <label>실제 종료일<input style={inputStyle} type="date" value={fact.date ?? ""} onChange={event => update({ date: event.target.value || null })} /></label>}
                  <label><input type="checkbox" checked={fact.dateBasis === "valid_until"} disabled={!account.validUntil || fact.state === "unverified"}
                    onChange={event => update({ dateBasis: event.target.checked ? "valid_until" : "confirmed_date",
                      ...(event.target.checked && fact.state === "closed" ? { date: account.validUntil } : {}) })} />
                    저장된 유효기간 종료일이 실제 관련 이용 종료 기준임을 확인 · 이후 같은 이용권의 기간 변경 자동 반영</label>
                </div>;
              })}
            </section>
            <section><h3>당시 실제 적용한 안내·업무 근거</h3><p>매장에서 사용한 안내와 확인 날짜를 기록해주세요. 이 확인만으로 본사 이용에 동의한 것으로 처리하지 않습니다.</p>
              {data.policyCandidates.length ? <p>현재 수신한 매장 종이 안내에는 본사 이용 목적이 포함되어 있지 않습니다.</p> : <p>현재 받은 안내 기준을 확인하지 못했습니다. 관련 사실 연결은 저장할 수 있습니다.</p>}
              <label>당시 안내 사실<select style={inputStyle} value={draft.noticeEvidence.state} onChange={event => change({ noticeEvidence: { ...draft.noticeEvidence, state: event.target.value } })}>
                <option value="unverified">아직 확인하지 못함</option><option value="recorded">실제 적용한 별도 안내 사실 기록</option></select></label>
              {draft.noticeEvidence.state === "recorded" && <>
                <label>실제 안내 이름·판본<input style={inputStyle} maxLength={400} value={draft.noticeEvidence.label} onChange={event => change({ noticeEvidence: { ...draft.noticeEvidence, label: event.target.value } })} /></label>
                <label>실제 적용일<input style={inputStyle} type="date" value={draft.noticeEvidence.appliedDate ?? ""} onChange={event => change({ noticeEvidence: { ...draft.noticeEvidence, appliedDate: event.target.value || null } })} /></label>
                <label>확인한 업무 근거·보관 위치<input style={inputStyle} maxLength={400} value={draft.noticeEvidence.reference} onChange={event => change({ noticeEvidence: { ...draft.noticeEvidence, reference: event.target.value } })} /></label>
                <p>안내의 이름과 실제 확인 근거만 기록합니다. 고객 상세 내용을 옮겨 적을 필요는 없습니다.</p>
              </>}
            </section>
          </div>
        </fieldset>}
      </div>
      <footer className="customer-request-actions"><button className="secondary-button" type="button" disabled={busy} onClick={reload}>최신 사실 다시 확인</button>
        <button className="primary-button" type="button" disabled={busy || !data || !dirty || !onSave} onClick={() => void save()}>{busy ? "확인 중…" : "관련 범위·확인 사실 저장"}</button></footer>
    </dialog>
  </>;
}
