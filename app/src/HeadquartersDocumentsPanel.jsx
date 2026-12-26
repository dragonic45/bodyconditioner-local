import { useEffect, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { DOCUMENT_CATEGORIES, DOCUMENT_SCHEMA, validateDocument, validateDocumentChoices } from "./domain/headquartersDocuments.js";
import { COMMUNICATION_KINDS } from "./domain/headquartersCommunications.js";
import { CommunicationBasis } from "./HeadquartersCommunicationsPanel.jsx";
import { ConnectionProgress } from "./ConnectionProgress.jsx";
import { EmployeeNoticeDraftAssistant } from "./EmployeeNoticeDraftAssistant.jsx";
import "./headquartersDocuments.css";

const date = value => new Date(value).toLocaleString("ko-KR");
const errors = {
  HQ_DOCUMENT_CENTRAL_REQUIRED: "중앙 계정 연결 후 사용할 수 있습니다. 매장 로컬 업무에는 영향이 없습니다.",
  HQ_DOCUMENT_INVALID: "제목·본문·항목을 확인해주세요. 본문은 48,000자, 선택 항목은 12개까지 지원합니다.",
  HQ_DOCUMENT_PERSONAL_CONSENT_UNSUPPORTED: "안내 문서는 읽음 확인만 받습니다. 직원·고객의 개인 동의는 여기서 대신 받을 수 없습니다.",
  HQ_DOCUMENT_CHOICES_REQUIRED: "각 항목을 하나씩 선택해주세요. 동의하지 않는 선택도 기록할 수 있습니다.",
  HQ_DOCUMENT_STALE: "새 문서 버전이 있습니다. 이 요청은 보류됐으며 최신 원문을 다시 확인해야 합니다.",
  HQ_DOCUMENT_RESPONSE_STALE: "다른 매장 관리자가 먼저 확인했습니다. 최신 확인 내역을 읽고 다시 선택해주세요.",
  HQ_DOCUMENT_PENDING: "전달 중인 요청의 결과부터 확인해주세요.",
  HQ_DOCUMENT_READ_REQUIRED: "해당 문서의 원문을 먼저 열어주세요.",
};
const errorText = error => errors[error?.code] ?? "연결 또는 처리 결과를 확인하지 못했습니다. 전달 대기 요청은 같은 요청으로 다시 확인할 수 있습니다.";
const actionName = request => request.action === "documents.publish" ? "문서 게시" : "매장 확인";
const decisionName = choice => choice.value === "accept" ? "동의" : "동의하지 않음";

export function HeadquartersDocumentsPanel({ api, onDirtyChange }) {
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), working = useRef(false);
  const [workspace, setWorkspace] = useState(null), [storeId, setStoreId] = useState("");
  const [items, setItems] = useState([]), [cursor, setCursor] = useState(null), [view, setView] = useState(null);
  const [history, setHistory] = useState(null), [historyCursor, setHistoryCursor] = useState(null);
  const [receipts, setReceipts] = useState([]), [receiptCursor, setReceiptCursor] = useState(null);
  const [employeeReads, setEmployeeReads] = useState(null), [employeeCursor, setEmployeeCursor] = useState(null);
  const [draft, setDraft] = useState(null), [ack, setAck] = useState(false), [choices, setChoices] = useState({});
  const [noticeAssistant, setNoticeAssistant] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const hq = workspace?.role === "hq", pending = workspace?.requests.filter(row => row.state === "pending") ?? [];
  const editing = !!draft || ack || Object.keys(choices).length > 0, locked = busy || editing || pending.length > 0;
  const name = workspace?.stores.find(store => store.id === storeId)?.name ?? "매장";
  const current = view?.publication.hash === view?.currentHash;
  const localActorLabel = hq ? "본사 관리자" : "매장 관리자";
  const request = (action, fields = {}, target = storeId) => ({ action, storeId: target, ...fields });
  const read = (client, action, fields, target = storeId, binding = workspace.binding) => client.read({ binding, request: request(action, fields, target) });
  async function reload(client, ticket, prefer = storeId) {
    setEmployeeReads(null); setEmployeeCursor(null);
    const loaded = await client.load(); if (ticket !== generation.current) return;
    setWorkspace(loaded);
    if (!loaded.available) { setItems([]); setView(null); return; }
    const target = loaded.stores.some(s => s.id === prefer) ? prefer : loaded.storeId ?? loaded.stores[0]?.id ?? "";
    setStoreId(target);
    if (!target) { setItems([]); return; }
    const page = await read(client, "documents.list", { afterId: null }, target, loaded.binding);
    if (ticket !== generation.current) return; setItems(page.items); setCursor(page.nextAfterId);
  }
  async function work(task) {
    if (working.current) return;
    working.current = true; setBusy(true); setError(""); setMessage(""); const ticket = generation.current, client = apiRef.current;
    try { await task(client, ticket); }
    catch (e) { if (ticket === generation.current) setError(errorText(e)); }
    finally { if (ticket === generation.current) { working.current = false; setBusy(false); } }
  }
  useEffect(() => {
    const identity = () => {
      generation.current++; working.current = false; setBusy(false); setWorkspace(null); setItems([]); setView(null);
      setHistory(null); setReceipts([]); setEmployeeReads(null); setEmployeeCursor(null); setDraft(null); setNoticeAssistant(false); setAck(false); setChoices({});
      setMessage("중앙 계정이 바뀌었습니다. 문서를 다시 불러온 뒤 확인해주세요. 확정한 전달 요청은 원래 계정에 보관됩니다.");
    };
    void work(reload);
    window.addEventListener("bc-business-identity-changed", identity);
    // Identity changes clear all old-account document content immediately.
    return () => { generation.current++; working.current = false; window.removeEventListener("bc-business-identity-changed", identity); };
  }, []);
  useEffect(() => { onDirtyChange?.(editing || busy); return () => onDirtyChange?.(false); }, [editing, busy, onDirtyChange]);
  async function open(client, ticket, row) {
    setEmployeeReads(null); setEmployeeCursor(null);
    const next = await read(client, "documents.get", { id: row.id, revision: row.revision, hash: row.hash });
    if (ticket !== generation.current) return; setView(next); setDraft(null); setAck(false); setChoices({}); setReceipts([]); setReceiptCursor(null);
  }
  async function refreshDelivery(client, ticket) {
    if (editing) return;
    const publication = view.publication;
    const next = await read(client, "documents.get", { id: publication.document.id, revision: publication.document.revision, hash: publication.hash });
    if (ticket !== generation.current) return;
    setView(next);
  }
  async function readEmployees(client, ticket, more = false) {
    if (!more) { setEmployeeReads(null); setEmployeeCursor(null); }
    const page = await read(client, "documents.employeeReads", { id: view.publication.document.id,
      revision: view.publication.document.revision, hash: view.publication.hash, afterAccountId: more ? employeeCursor : null });
    if (ticket !== generation.current) return;
    setEmployeeReads(old => more ? [...old, ...page.items] : page.items); setEmployeeCursor(page.nextAfterAccountId);
  }
  function reflectRequest(row, ticket) {
    if (ticket !== generation.current) return;
    setWorkspace(current => !current || ticket !== generation.current ? current : { ...current,
      requests: current.requests.some(item => item.id === row.id)
        ? current.requests.map(item => item.id === row.id ? row : item) : [...current.requests, row] });
  }
  async function settle(client, ticket, id, repeated = false) {
    // The exact request is already visible and durable. Surface an uncertain
    // response immediately; a separate list read must not delay its recovery.
    const row = await client.settle({ binding: workspace.binding, id });
    if (ticket !== generation.current) return;
    reflectRequest(row, ticket);
    if (row.state !== "acknowledged") {
      setError(errors[row.code] ?? "요청이 보류됐습니다. 원문과 확인 내역을 다시 확인해주세요."); return;
    }
    setMessage(repeated ? "같은 요청의 서버 등록 결과를 확인했습니다." : "요청의 서버 등록을 확인했습니다. 원문과 확인 이력은 그대로 보관됩니다.");
    setView(null); setHistory(null);
    // A read receipt does not change the document list. Its verified result is
    // committed locally; an unrelated reload must not hide that result.
    if (row.request.action === "documents.publish") {
      try { await reload(client, ticket); }
      catch { if (ticket === generation.current) setError("게시 등록은 확인됐지만 문서 목록은 갱신하지 못했습니다. 새로 확인을 눌러주세요."); }
    }
  }
  async function transmit(client, ticket, command) {
    const queued = await client.prepare({ binding: workspace.binding, request: command });
    if (ticket !== generation.current) return;
    reflectRequest(queued, ticket);
    setDraft(null); setNoticeAssistant(false); setAck(false); setChoices({});
    await settle(client, ticket, queued.id);
  }
  function startDraft(before = null, category = "notice") {
    setError(""); setMessage(""); setAck(false);
    setNoticeAssistant(!before && category === "employee_notice");
    setDraft(before ? { ...structuredClone(before.document), revision: before.document.revision + 1, previousHash: before.hash }
      : { schema: DOCUMENT_SCHEMA, id: createUuidV4(), revision: 1, previousHash: null, title: category === "employee_notice" ? "직원정보 처리 안내" : "", category, body: "", items: [] });
  }
  return <section className="hq-documents" aria-label="안내 문서·매장 확인" aria-busy={busy}>
    <header className="business-heading"><div><h2>안내 문서·매장 확인</h2><p>원문 버전과 매장·직원 확인 이력을 구분해 봅니다.</p></div>
      <button type="button" disabled={busy || editing} className="secondary-button" onClick={() => work(reload)}>새로 확인</button></header>
    {busy && <div className="hq-document-progress"><ConnectionProgress label="안내 문서와 처리 결과를 확인하는 중입니다." /></div>}
    <details><summary>이 기능의 확인 범위</summary><p>매장관리자는 매장을 대표해 안내를 읽고 약정 항목을 선택합니다. 직원·고객 개인의 동의가 아닙니다. 동의하지 않아도 이 화면에서 그 결과를 남길 수 있으며, 로컬 차팅을 차단하지 않습니다.</p>
      <p>문서 원문은 운영자가 별도로 준비·검토해야 합니다. 고객정보, PIN, 비밀번호를 문서에 적지 마세요. 법적 문구나 동의를 자동으로 완성하지 않습니다.</p></details>
    {error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    {!workspace ? !busy && <p>중앙 연결을 확인해주세요.</p> : !workspace.available ? <p>중앙 계정 연결 후 사용할 수 있습니다. 기존 매장 업무는 그대로 사용할 수 있습니다.</p> : <>
      <div className="business-actions"><label>확인할 매장<select value={storeId} disabled={locked || !hq} onChange={e => {
        const target = e.target.value; setView(null); setHistory(null); setReceipts([]); void work((client, ticket) => reload(client, ticket, target));
      }}>{workspace.stores.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label>
        {hq && <button type="button" disabled={locked || !storeId} className="primary-button" onClick={() => startDraft()}>새 문서 작성</button>}
        {hq && <button type="button" disabled={locked || !storeId} className="secondary-button" onClick={() => startDraft(null, "employee_notice")}>직원정보 안내 작성</button>}
      </div>
      {workspace.requests.length > 0 && <details open={pending.length > 0}><summary>전달 내역 · 대기 {pending.length}건</summary>
        <ul className="hq-doc-requests">{[...workspace.requests].reverse().map(row => <li key={row.id}><span>{actionName(row.request)} · {workspace.stores.find(s => s.id === row.targetStoreId)?.name ?? "매장"} · {row.request.document?.title ?? row.publication?.document.title} <small>{({ pending: "서버 등록 확인 대기", acknowledged: "서버 등록 확인됨", held: "보류 · 최신 원문 확인 필요" })[row.state]}</small></span>
          {row.state === "pending" && <button type="button" disabled={busy || editing} className="secondary-button" onClick={() => work((client, ticket) => settle(client, ticket, row.id, true))}>같은 요청 결과 확인</button>}</li>)}</ul>
        <small>서버 등록 결과와 매장관리자의 읽음 확인은 별개입니다. 확정한 요청은 연결이 끊겨도 남습니다. 내용을 바꾸어 재전송하지 않으며, 보류된 요청도 지우지 않습니다.</small></details>}
      {!draft && <div className="hq-doc-list">{items.map(item => <button key={item.id} type="button" className="secondary-button" disabled={busy || editing} onClick={() => { setHistory(null); void work((client, ticket) => open(client, ticket, item)); }}>
        <strong>{item.title}</strong><small>{DOCUMENT_CATEGORIES[item.category]} · {item.revision}판 · {date(item.publishedAt)}</small></button>)}
        {!busy && !error && !items.length && <p>이 매장에 게시된 문서가 없습니다. 미게시 상태를 동의 완료로 처리하지 않습니다.</p>}
        {cursor && <button type="button" disabled={locked} onClick={() => work(async (client, ticket) => {
          const page = await read(client, "documents.list", { afterId: cursor }); if (ticket === generation.current) { setItems([...items, ...page.items]); setCursor(page.nextAfterId); }
        })}>문서 더 보기</button>}</div>}
      {draft ? <form className="settings-card hq-doc-editor" onSubmit={e => { e.preventDefault(); void work(async (client, ticket) => {
        validateDocument(draft); if (!ack || noticeAssistant) return;
        await transmit(client, ticket, request("documents.publish", { operationId: createUuidV4(), confirmed: true, document: draft }));
      }); }}>
        <h3>{name}에 게시할 문서 · {draft.revision}판</h3>
        <label>제목<input required maxLength={120} value={draft.title} disabled={busy} onChange={e => { setAck(false); setDraft({ ...draft, title: e.target.value }); }} /></label>
        <label>문서 구분<select value={draft.category} disabled={busy || noticeAssistant} onChange={e => { setAck(false); setDraft({ ...draft, category: e.target.value }); }}>{Object.entries(DOCUMENT_CATEGORIES).map(([id, title]) => <option value={id} key={id}>{title}</option>)}</select></label>
        {draft.category === "employee_notice" && (noticeAssistant ? <EmployeeNoticeDraftAssistant key={`${draft.id}:${draft.revision}`} storeName={name} busy={busy} hasBody={!!draft.body}
          onClose={() => { setNoticeAssistant(false); setAck(false); }} onApply={body => {
            setDraft(old => ({ ...old, body })); setNoticeAssistant(false); setAck(false); setMessage("작성 중인 본문에 넣었습니다. 아직 게시하지 않았습니다. 전체 원문을 다시 확인해주세요.");
          }} /> : <button type="button" className="secondary-button" disabled={busy} onClick={() => { setAck(false); setNoticeAssistant(true); }}>직원정보 작성 도우미 열기</button>)}
        <label>문서 원문<textarea required rows={14} maxLength={48000} value={draft.body} disabled={busy} onChange={e => { setAck(false); setDraft({ ...draft, body: e.target.value }); }} /></label>
        <h4>매장 약정 항목</h4><p>안내 문서는 읽음 확인만 받습니다. 서비스·본사매장·구독 약정은 항목별 선택을 둘 수 있습니다.</p>
        {draft.items.map((item, i) => <fieldset key={item.id} disabled={busy}><legend>선택 항목 {i + 1}</legend>
          <label>항목 내용<textarea required maxLength={1000} rows={2} value={item.label} onChange={e => { setAck(false); setDraft({ ...draft, items: draft.items.map((v, j) => j === i ? { ...v, label: e.target.value } : v) }); }} /></label>
          <label><input type="checkbox" checked={item.required} onChange={e => { setAck(false); setDraft({ ...draft, items: draft.items.map((v, j) => j === i ? { ...v, required: e.target.checked } : v) }); }} />이 약정에서 필수로 안내할 항목</label>
          <button type="button" onClick={() => { setAck(false); setDraft({ ...draft, items: draft.items.filter((_, j) => j !== i) }); }}>항목 제거</button></fieldset>)}
        <button type="button" className="secondary-button" disabled={busy || draft.items.length >= 12 || !["terms", "store_processing", "subscription"].includes(draft.category)} onClick={() => { setAck(false); setDraft({ ...draft, items: [...draft.items, { id: createUuidV4(), label: "", required: false }] }); }}>약정 항목 추가</button>
        <label className="hq-doc-ack"><input type="checkbox" checked={ack} disabled={busy || noticeAssistant} onChange={e => setAck(e.target.checked)} />대상 매장·전체 원문·항목을 검토했으며 이 버전을 게시합니다.</label>
        <div className="business-actions"><button type="button" disabled={busy} className="secondary-button" onClick={() => { setDraft(null); setNoticeAssistant(false); setAck(false); }}>작성 취소</button><button disabled={busy || !ack || noticeAssistant} className="primary-button">이 버전 게시</button></div>
      </form> : view && <article className="settings-card hq-doc-reader">
        <header className="business-heading"><h3>{view.publication.document.title} · {view.publication.document.revision}판</h3><span>{current ? "현재 버전" : "이전 원문 · 읽기 전용"}</span></header>
        <small>{COMMUNICATION_KINDS[view.publication.document.communication?.kind] ?? DOCUMENT_CATEGORIES[view.publication.document.category]} · {view.publication.publishedBy.name} · 게시 {date(view.publication.publishedAt)}</small>
        {!hq && view.delivery && <section className="hq-doc-delivery" aria-label="이 PC 원문 보관과 본사 수신 확인">
          <div role="status"><strong>원문을 이 PC에 보관했습니다.</strong><p>{view.delivery.state === "acknowledged"
            ? `본사에서 수신 신고를 확인했습니다${view.delivery.receivedAt ? ` · ${date(view.delivery.receivedAt)}` : ""}`
            : view.delivery.state === "pending" ? "본사 수신 확인 대기"
              : view.delivery.state === "held" ? "본사 수신 신고 보류 · 확인 필요" : "본사 수신 결과 미확인"}</p></div>
          <small>PC의 원문 보관과 수신 신고 결과입니다. 원문을 읽었다는 확인이나 동의·설치 완료는 별도로 확인합니다.</small>
          {view.delivery.state !== "acknowledged" && <button type="button" className="secondary-button" disabled={busy || editing}
            onClick={() => { if (!busy && !editing) void work(refreshDelivery); }}>본사 수신 다시 확인</button>}
        </section>}
        <div className="hq-doc-body">{view.publication.document.body}</div>
        <CommunicationBasis basis={view.publication.document.communication?.basis} />
        <div className="business-actions"><button type="button" disabled={busy || editing} className="secondary-button" onClick={() => work(async (client, ticket) => {
          const page = await read(client, "documents.history", { id: view.publication.document.id, beforeRevision: null });
          if (ticket === generation.current) { setHistory(page.items); setHistoryCursor(page.nextBeforeRevision); }
        })}>이전 원문 보기</button>
          {hq && current && !view.publication.document.communication && <button type="button" disabled={locked} className="secondary-button" onClick={() => startDraft(view.publication)}>새 버전 작성</button>}</div>
        {hq && view.publication.document.communication && <p>이 안내의 개정은 ‘공지·실적 피드백’에서 원문과 당시 대상을 확인한 뒤 새 버전으로 작성해주세요.</p>}
        {history && <div className="hq-doc-history">{history.map(row => <button type="button" className="secondary-button" key={row.revision} disabled={busy || editing} onClick={() => work((client, ticket) => open(client, ticket, row))}>{row.revision}판 · {date(row.publishedAt)}</button>)}
          {historyCursor && <button type="button" disabled={locked} onClick={() => work(async (client, ticket) => {
            const page = await read(client, "documents.history", { id: view.publication.document.id, beforeRevision: historyCursor });
            if (ticket === generation.current) { setHistory([...history, ...page.items]); setHistoryCursor(page.nextBeforeRevision); }
          })}>이전 버전 더 보기</button>}</div>}
        {view.latestReceipt ? <p>최근 매장 확인: {view.latestReceipt.actor.name} · {date(view.latestReceipt.receivedAt)} · {view.latestReceipt.choices.some(c => c.value === "decline") ? "동의하지 않은 항목 있음" : "확인 기록 있음"}</p> : <p>이 버전은 아직 매장 확인 기록이 없습니다.</p>}
        {!hq && current ? <form onSubmit={e => { e.preventDefault(); void work(async (client, ticket) => {
          const selected = view.publication.document.items.map(item => ({ id: item.id, value: choices[item.id] }));
          validateDocumentChoices(view.publication.document, selected); if (!ack) return;
          await transmit(client, ticket, request("documents.respond", { operationId: createUuidV4(), id: view.publication.document.id,
            revision: view.publication.document.revision, hash: view.publication.hash, previousReceiptHash: view.latestReceipt?.hash ?? null,
            acknowledged: true, choices: selected }));
        }); }}>
          {view.publication.document.items.map(item => <label key={item.id}>{item.required ? "필수 안내" : "선택 안내"} · {item.label}<select required disabled={busy || pending.length > 0} value={choices[item.id] ?? ""} onChange={e => { setAck(false); setChoices({ ...choices, [item.id]: e.target.value }); }}>
            <option value="">직접 선택해주세요</option><option value="accept">동의</option><option value="decline">동의하지 않음</option></select></label>)}
          <label className="hq-doc-ack"><input type="checkbox" checked={ack} disabled={busy || pending.length > 0} onChange={e => setAck(e.target.checked)} />{localActorLabel}로서 이 원문을 읽고, 표시된 개별 선택을 확인했습니다.</label>
          <div className="business-actions"><button type="button" disabled={busy} className="secondary-button" onClick={() => { setAck(false); setChoices({}); }}>선택 지우기</button><button className="primary-button" disabled={busy || pending.length > 0 || !ack}>매장 확인 전달</button></div>
        </form> : view.publication.document.items.length > 0 && <ul>{view.publication.document.items.map(item => <li key={item.id}>{item.required ? "필수 안내" : "선택 안내"} · {item.label}</li>)}</ul>}
        <button type="button" className="secondary-button" disabled={busy || editing} onClick={() => work(async (client, ticket) => {
          const page = await read(client, "documents.responses", { id: view.publication.document.id, revision: view.publication.document.revision, hash: view.publication.hash, beforeSequence: null });
          if (ticket === generation.current) { setReceipts(page.items); setReceiptCursor(page.nextBeforeSequence); }
        })}>매장 확인 이력</button>
        {receipts.map(receipt => <section className="hq-doc-receipt" key={receipt.hash}><strong>{receipt.actor.name} · {date(receipt.receivedAt)}</strong><p>매장 대표 · {receipt.sequence}번째 확인 · 원문 {receipt.revision}판</p>
          {receipt.choices.length ? <ul>{receipt.choices.map(choice => <li key={choice.id}>{view.publication.document.items.find(item => item.id === choice.id)?.label} — {decisionName(choice)}</li>)}</ul> : <p>안내를 읽었다고 확인함</p>}</section>)}
        {receiptCursor && <button type="button" disabled={locked} onClick={() => work(async (client, ticket) => {
          const page = await read(client, "documents.responses", { id: view.publication.document.id, revision: view.publication.document.revision, hash: view.publication.hash, beforeSequence: receiptCursor });
          if (ticket === generation.current) { setReceipts([...receipts, ...page.items]); setReceiptCursor(page.nextBeforeSequence); }
        })}>이전 확인 더 보기</button>}
        {view.publication.document.category === "employee_notice" && <section className="hq-employee-reads" aria-labelledby="hq-employee-reads-heading">
          <div className="business-heading"><h4 id="hq-employee-reads-heading">직원별 읽음 확인</h4>
            <button type="button" className="secondary-button" disabled={busy || editing} onClick={() => work((client, ticket) => readEmployees(client, ticket))}>
              {employeeReads === null ? "직원 확인 내역 보기" : "직원 확인 다시 조회"}</button></div>
          <p className="hq-employee-reads-boundary">직원이 직접 남긴 읽음 기록이며, 개인정보 처리 동의나 매장 대표의 확인과 다릅니다.</p>
          {employeeReads !== null && <>
            <p role="status">{name} · 원문 {view.publication.document.revision}판 · 불러온 기록 {employeeReads.length}건{employeeCursor ? " · 더 있음" : ""}</p>
            {employeeReads.length === 0 ? <p>이 원문 버전에 도착한 직원 읽음 기록이 없습니다. 전 직원의 미확인 여부를 뜻하지는 않습니다.</p>
              : <ul className="hq-employee-reads-list">{employeeReads.map(receipt => <li key={receipt.hash}>
                <strong>{receipt.name}</strong><span>원문 {receipt.revision}판 읽음 확인</span><time dateTime={receipt.receivedAt}>{date(receipt.receivedAt)}</time>
              </li>)}</ul>}
            {employeeCursor && <button type="button" className="secondary-button" disabled={busy || editing} onClick={() => work((client, ticket) => readEmployees(client, ticket, true))}>직원 확인 더 보기</button>}
            <small>확인 당시 이름을 표시합니다. 새로 도착한 기록은 다시 조회하면 보입니다.</small>
          </>}
        </section>}
      </article>}
    </>}
  </section>;
}
