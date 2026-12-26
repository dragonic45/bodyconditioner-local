import { useEffect, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { SUPPORT_PRIORITIES, validateSupportTriageRequest } from "./domain/headquartersSupportTriage.js";
import "./headquartersSupportTriage.css";

const date = value => value ? new Date(value).toLocaleString("ko-KR") : "아직 저장하지 않음";
const name = value => value ? `${value.name}${value.loginName ? ` · ${value.loginName}` : ""}` : "설정하지 않음";
const label = action => action === "support.defaults.set" ? "기본 담당 설정" : action === "support.triage.note" ? "내부 메모" : "우선순위 변경";
const errors = { HQ_SUPPORT_TRIAGE_STALE: "다른 본사 담당자가 먼저 변경했습니다. 원 요청은 보존됐습니다. 최신 내용을 읽고 새로 확인해주세요.",
  HQ_SUPPORT_ASSIGNEE_INVALID: "선택한 담당자의 현재 자격을 확인하지 못했습니다. 후보를 다시 읽고 선택해주세요.",
  HQ_SUPPORT_TRIAGE_PENDING: "같은 업무의 전송 대기가 있습니다. 원 요청 결과부터 확인해주세요.",
  HQ_FORBIDDEN: "현재 계정에 이 업무 권한이 없습니다. 조직 공통 기본 담당은 전체 매장 권한이 있는 본사 계정에서 설정합니다." };
const errorText = error => errors[error?.code] ?? "결과를 확인하지 못했습니다. 이전에 읽은 기록과 전송 대기는 유지됩니다. 다시 확인해주세요.";

// Separate HQ-only reads and durable requests. The store-facing ticket and
// reply components never receive this state or these private event bodies.
export function HeadquartersSupportTriage({ api, binding, storeId, ticketId = null, onDirtyChange, onBusyChange }) {
  const defaults = ticketId === null, client = useRef(api), alive = useRef(false), working = useRef(false); client.current = api;
  const [view, setView] = useState(null), [requests, setRequests] = useState([]), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  const [body, setBody] = useState(""), [priority, setPriority] = useState(""), [review, setReview] = useState(null);
  const [choosing, setChoosing] = useState(false), [candidates, setCandidates] = useState([]), [candidateCursor, setCandidateCursor] = useState(null);
  const [candidatesLoaded, setCandidatesLoaded] = useState(false), [choice, setChoice] = useState(null);
  const dirty = !!body || !!priority || !!choice || !!review;
  const pending = requests.filter(row => row.state === "pending"), hasPending = pending.length > 0;
  const request = (action, fields = {}) => ({ action, storeId, ...fields });
  const read = value => client.current.read({ binding, request: value });
  async function refresh() {
    const workspace = await client.current.load(); if (!alive.current) return;
    setRequests((workspace.triageRequests ?? []).filter(row => defaults ? row.request.action === "support.defaults.set"
      : row.targetStoreId === storeId && row.request.ticketId === ticketId));
    const result = await read(request(defaults ? "support.defaults.get" : "support.triage.get", defaults ? {} : { ticketId }));
    if (alive.current) setView(result);
  }
  async function perform(action) {
    if (working.current || !client.current) return; working.current = true; setBusy(true); setError(""); setMessage("");
    try { await action(); } catch (cause) { if (alive.current) setError(errorText(cause)); }
    finally { if (alive.current) { working.current = false; setBusy(false); } }
  }
  useEffect(() => { alive.current = true; void perform(refresh); return () => { alive.current = false; working.current = false; }; }, []);
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  async function loadCandidates(more = false) {
    if (!more) { setCandidates([]); setCandidateCursor(null); setChoice(null); setReview(null); setCandidatesLoaded(false); setChoosing(true); }
    const result = await read(request("support.defaults.candidates", { cursor: more ? candidateCursor : null }));
    if (!alive.current) return;
    setCandidates(old => more ? [...old, ...result.items.filter(item => !old.some(value => value.accountId === item.accountId))] : result.items);
    setCandidateCursor(result.nextCursor); setCandidatesLoaded(true);
  }
  function prepareReview(action, fields) {
    const value = request(action, { operationId: createUuidV4(), expectedRevision: defaults ? view.settings.revision : view.triage.revision, ...fields });
    validateSupportTriageRequest(value); setReview(value);
  }
  async function send() {
    const value = review, row = await client.current.prepare({ binding, request: value });
    if (!alive.current) return;
    setRequests(old => [...old.filter(saved => saved.id !== row.id), row]); setReview(null); setBody(""); setPriority(""); setChoice(null); setChoosing(false);
    setMessage("원 요청을 이 PC에 보관했습니다. 서버 수신은 아직 확인되지 않았습니다.");
    try { await client.current.settle({ binding, id: row.id }); }
    finally { if (alive.current) await refresh(); }
    if (alive.current) setMessage("서버 저장을 확인했습니다. 매장에 보내는 정식 답변과 해결 상태는 그대로입니다.");
  }
  return <section className="hq-support-section hq-support-triage" aria-label={defaults ? "조직 기본 본사 담당" : "본사 내부 검토"}>
    <header><h4>{defaults ? "조직 기본 본사 담당" : "본사 내부 검토"}</h4><span className="hq-support-triage-private">본사 전용</span></header>
    <p className="hq-support-muted">{defaults ? "조직 공통 기본 담당을 한 번 설정합니다. 새 제보의 매장에 권한이 있는 경우에만 자동 배정하며, 기존 제보의 담당은 바뀌지 않습니다."
      : "내부 메모와 우선순위는 매장에 보이지 않습니다. 매장 안내가 필요한 내용은 아래 정식 답변으로 보내주세요."}</p>
    {error && <p role="alert" className="hq-support-error">{error}</p>}{message && <p role="status">{message}</p>}
    {!view ? <p>{busy ? "현재 기록을 확인하고 있습니다." : "현재 기록 미확인"}</p> : defaults ? <>
      <p>기본 담당 · <strong>{name(view.settings.assignee)}</strong></p>
      <p>{view.availability === "not_configured" ? "기본 담당이 없어 새 제보는 미배정으로 접수됩니다."
        : view.availability === "ineligible" ? "설정한 담당자는 현재 이 매장에 배정할 수 없습니다. 새 제보는 미배정으로 보존되며 접수 후 담당을 지정할 수 있습니다."
          : "새 제보 접수 시점에 담당 자격을 다시 확인합니다."}</p>
      <small>마지막 설정 · {date(view.settings.updatedAt)}{view.settings.updatedBy ? ` · ${view.settings.updatedBy.name}` : ""}</small>
      {!view.canEdit && <p className="hq-support-muted">조직 공통 설정은 전체 매장 권한이 있는 본사 계정에서 변경합니다.</p>}
      {view.canEdit && !choosing && <button type="button" disabled={busy || hasPending} onClick={() => perform(() => loadCandidates())}>기본 담당 선택</button>}
      {choosing && !review && <div className="hq-support-triage-form">
        <label>조직의 본사 담당 후보<select value={choice?.accountId ?? ""} disabled={busy || !candidatesLoaded} onChange={event => setChoice(candidates.find(item => item.accountId === event.target.value) ?? null)}>
          <option value="">직접 선택해주세요</option>{candidates.map(item => <option key={item.accountId} value={item.accountId}>{name(item)}</option>)}</select></label>
        <p>{candidatesLoaded ? candidates.length ? "이름과 로그인 아이디를 확인해주세요. 실제 매장 배정 자격은 접수마다 다시 확인합니다." : "현재 선택할 수 있는 본사 담당이 없습니다." : "후보 미확인"}</p>
        <div className="hq-support-actions">{candidateCursor && <button type="button" disabled={busy} onClick={() => perform(() => loadCandidates(true))}>후보 더 보기</button>}
          {!candidatesLoaded && <button type="button" disabled={busy} onClick={() => perform(() => loadCandidates())}>후보 다시 조회</button>}
          <button type="button" disabled={busy || hasPending || !choice} onClick={() => prepareReview("support.defaults.set", { assigneeAccountId: choice.accountId })}>선택한 기본 담당 확인</button>
          <button type="button" disabled={busy} onClick={() => { setChoosing(false); setChoice(null); }}>선택 취소</button></div>
      </div>}
    </> : <>
      <p>현재 우선순위 · <strong>{SUPPORT_PRIORITIES[view.triage.priority]}</strong> <small>· {date(view.triage.updatedAt)}</small></p>
      {!review && <div className="hq-support-triage-form">
        <label>우선순위 변경<select disabled={busy || hasPending || !!body} value={priority} onChange={event => setPriority(event.target.value)}><option value="">새 우선순위 선택</option>
          {Object.entries(SUPPORT_PRIORITIES).map(([key, title]) => <option key={key} value={key}>{title}</option>)}</select></label>
        <div className="hq-support-actions"><button type="button" disabled={busy || hasPending || !priority} onClick={() => prepareReview("support.triage.priority", { ticketId, priority })}>우선순위 변경 확인</button>
          <button type="button" disabled={busy || !priority} onClick={() => setPriority("")}>선택 비우기</button></div>
        <label>새 내부 메모<textarea rows={4} maxLength={4000} disabled={busy || hasPending || !!priority} value={body} onChange={event => setBody(event.target.value)} /></label>
        <p className="hq-support-muted">고객 개인정보·PIN·비밀번호를 적지 마세요. 저장한 메모는 원문과 작성 이력을 보존합니다.</p>
        <div className="hq-support-actions"><button type="button" disabled={busy || hasPending || !body.trim()} onClick={() => prepareReview("support.triage.note", { ticketId, body: body.trim() })}>메모 내용 확인</button>
          <button type="button" disabled={busy || !body} onClick={() => setBody("")}>작성 내용 비우기</button></div>
      </div>}
      <details open><summary>본사 내부 이력 · 최근순</summary>
        {!view.events.length ? <p>저장된 내부 이력이 없습니다.</p> : <ol className="hq-support-history">{view.events.map(event => <li key={event.revision}><strong>{event.type === "note" ? "내부 메모" : `우선순위 · ${SUPPORT_PRIORITIES[event.priority]}`}</strong>
          <small>{date(event.at)} · {event.actor.name}</small>{event.type === "note" && <p className="hq-support-original">{event.body}</p>}</li>)}</ol>}
        {view.nextBeforeRevision !== null && <button type="button" disabled={busy || dirty} onClick={() => perform(async () => {
          const page = await read(request("support.triage.get", { ticketId, beforeRevision: view.nextBeforeRevision })); if (!alive.current) return;
          if (page.triage.revision !== view.triage.revision) { await refresh(); if (alive.current) setMessage("새 내부 기록이 있어 최신 이력부터 다시 읽었습니다."); }
          else setView({ ...page, events: [...view.events, ...page.events] });
        })}>이전 내부 이력 더 보기</button>}
      </details>
    </>}
    {review && <section className="hq-support-action-review" aria-label="본사 내부 저장 확인"><h4>{label(review.action)} 확인</h4>
      <p className="hq-support-original">{defaults ? `조직 기본 담당을 ${name(choice)}으로 설정합니다.` : review.action === "support.triage.note" ? review.body : `우선순위를 ${SUPPORT_PRIORITIES[review.priority]}으로 바꿉니다.`}</p>
      <p>매장 공개 답변이나 해결 확인을 변경하지 않습니다.</p><div className="hq-support-actions"><button type="button" disabled={busy} onClick={() => setReview(null)}>돌아가서 수정</button>
        <button type="button" className="primary-button" disabled={busy || hasPending} onClick={() => perform(send)}>확인하고 저장</button></div></section>}
    <div className="hq-support-actions"><button type="button" disabled={busy || dirty} onClick={() => perform(refresh)}>현재 기록 다시 읽기</button></div>
    {requests.length > 0 && <details open={hasPending || requests.some(row => row.state === "rejected")}><summary>내부 전송 내역 · 대기 {pending.length}건</summary>
      <ul className="hq-support-triage-delivery">{requests.map(row => <li key={row.id}><strong>{label(row.request.action)} · {row.state === "acknowledged" ? "서버 저장 확인" : row.state === "rejected" ? "반영되지 않음 · 원 요청 보존" : "수신 미확인"}</strong>
        {row.request.body && <details><summary>보관된 원 메모</summary><p className="hq-support-original">{row.request.body}</p></details>}
        {row.state === "pending" && <button type="button" disabled={busy || dirty} onClick={() => perform(async () => { try { await client.current.settle({ binding, id: row.id }); } finally { if (alive.current) await refresh(); } })}>같은 원 요청 결과 확인</button>}
        {row.state === "rejected" && <p>최신 기록을 다시 읽은 뒤 새 요청으로 선택·작성해주세요.</p>}</li>)}</ul></details>}
  </section>;
}
