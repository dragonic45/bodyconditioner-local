import { useEffect, useRef, useState } from "react";
import "./employeeDocuments.css";

const message = error => ({
  HQ_AUTHORITY_LINK_REQUIRED: "아직 본사 직원 연결이 준비되지 않았습니다. 매장관리자에게 확인해주세요.",
  HQ_DIRECTORY_NOT_CONFIGURED: "본사 서버 연결이 준비되지 않았습니다. 기존 업무는 계속할 수 있습니다.",
  HQ_CONNECTION_RESTART_REQUIRED: "새 본사 연결을 적용하려면 작성 내용을 저장한 뒤 프로그램을 전체 종료하고 다시 열어주세요.",
  HQ_EMPLOYEE_AUTHORITY_CHANGED: "직원 권한이 변경되었습니다. 다시 로그인한 뒤 확인해주세요.",
  HQ_DOCUMENT_STALE: "안내문이 개정되었습니다. 목록을 새로 열어 최신 원문을 확인해주세요.",
  HQ_EMPLOYEE_RECEIPT_RETIRED: "이 버전의 읽음 기록은 보관 기준에 따라 정리되었습니다. 다시 생성하지 않습니다.",
  HQ_EMPLOYEE_PROOF_EXPIRED: "PC와 서버의 시간을 확인한 뒤 다시 시도해주세요.",
}[error?.code] ?? "본사 확인 결과를 받지 못했습니다. 새로고침으로 확인 상태를 먼저 조회해주세요. 기존 업무는 계속할 수 있습니다.");
const date = v => new Date(v).toLocaleString("ko-KR");
const refOf = item => ({ id: item.id, revision: item.revision, hash: item.hash });

export function EmployeeDocumentHistory({ history, selectedHash, busy, onOpen, onMore, onClose }) {
  return <section className="employee-document-history" aria-label="안내문 버전과 내 읽음 확인">
    <div className="employee-documents-heading"><h4>버전별 원문 · 내 읽음 확인</h4>
      <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>이력 닫기</button></div>
    <p>원문을 선택하면 당시 내용을 다시 볼 수 있습니다. 다른 직원의 확인 내역은 표시하지 않습니다.</p>
    <ul className="employee-documents-list">{history.items.map(item => <li key={item.revision}>
      <button type="button" disabled={busy} aria-pressed={selectedHash === item.hash} onClick={() => onOpen(item)}>
        <span><strong>버전 {item.revision} · {item.title}</strong><small>게시 {date(item.publishedAt)}</small></span>
        <span className={item.readAt ? "employee-document-read" : "employee-document-unread"}>{item.retiredAt ? "읽음 기록 정리됨" : item.readAt ? <>내 읽음 확인<small>{date(item.readAt)}</small></> : "내 확인 기록 없음"}</span>
      </button></li>)}</ul>
    {history.cursor && <button type="button" className="secondary-button" disabled={busy} onClick={onMore}>이전 버전 더 보기</button>}
  </section>;
}

// No persistent personal-document cache, automatic acknowledgement, scroll-as-
// consent, or workflow lock. Parent remounts this panel at a PIN session boundary.
export function EmployeeDocumentsPanel({ api }) {
  const [items, setItems] = useState(null), [cursor, setCursor] = useState(null), [selected, setSelected] = useState(null);
  const [history, setHistory] = useState(null);
  const [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const current = useRef(api); current.current = api;
  const epoch = useRef(0), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; epoch.current++; }; }, []);
  async function run(input, accept) {
    const ticket = ++epoch.current;
    setBusy(true); setError("");
    try { const value = await current.current(input); if (mounted.current && ticket === epoch.current) accept(value); }
    catch (e) { if (mounted.current && ticket === epoch.current) { setChecked(false); setError(message(e)); } }
    finally { if (mounted.current && ticket === epoch.current) setBusy(false); }
  }
  function list(more = false) {
    setSelected(null); setChecked(false); setHistory(null);
    void run({ action: "list", afterId: more ? cursor : null }, value => {
      setItems(old => more ? [...old, ...value.items] : value.items); setCursor(value.nextAfterId);
    });
  }
  function open(item) {
    setSelected(null); setChecked(false);
    setHistory(old => old?.id === item.id ? old : null);
    void run({ action: "get", ...refOf(item) }, value => setSelected({ ...value, reference: refOf(item) }));
  }
  function loadHistory(more = false) {
    const id = more ? history?.id : selected?.reference.id;
    if (!id || more && !history?.cursor) return;
    if (!more) setHistory(null);
    void run({ action: "history", id, beforeRevision: more ? history.cursor : null }, value => {
      setHistory(old => ({ id, items: more && old?.id === id ? [...old.items, ...value.items] : value.items, cursor: value.nextBeforeRevision }));
    });
  }
  function acknowledge() {
    if (!checked || !selected || selected.receipt || selected.retirement || selected.currentHash !== selected.reference.hash) return;
    const reference = selected.reference;
    void run({ action: "acknowledge", ...reference, readConfirmed: true }, value => {
      setSelected(old => ({ ...old, receipt: value.receipt })); setChecked(false);
      setItems(old => old.map(item => item.id === reference.id && item.hash === reference.hash ? { ...item, readAt: value.receipt.receivedAt } : item));
      setHistory(old => old?.id === reference.id ? { ...old, items: old.items.map(item => item.hash === reference.hash ? { ...item, readAt: value.receipt.receivedAt } : item) } : old);
    });
  }
  return <section className="settings-card employee-documents" aria-labelledby="employee-documents-heading">
    <div className="employee-documents-heading"><div><h2 id="employee-documents-heading">내 정보 안내</h2><p>현재 로그인한 직원의 안내문과 읽음 확인입니다.</p></div>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => list(false)}>{items === null ? "안내문 불러오기" : "새로고침"}</button></div>
    <p className="employee-documents-boundary">읽음 확인은 개인정보 처리에 대한 동의가 아닙니다. 확인하지 않아도 차팅 업무는 계속할 수 있습니다.</p>
    {busy && <p role="status">본사에서 확인 중…</p>}
    {error && <p role="alert" className="employee-documents-error">{error}</p>}
    {items?.length === 0 && <p>이 매장에 게시된 직원 안내문이 없습니다. 문서가 준비되면 이곳에서 확인할 수 있습니다.</p>}
    {!!items?.length && <ul className="employee-documents-list">{items.map(item => <li key={item.id}>
      <button type="button" disabled={busy} aria-pressed={selected?.reference.hash === item.hash} onClick={() => open(item)}>
        <span><strong>{item.title}</strong><small>{date(item.publishedAt)} · 버전 {item.revision}</small></span>
        <span className={item.readAt ? "employee-document-read" : "employee-document-unread"}>{item.retiredAt ? "읽음 기록 정리됨" : item.readAt ? "읽음 확인됨" : "미확인"}</span>
      </button></li>)}</ul>}
    {cursor && <button type="button" className="secondary-button" disabled={busy} onClick={() => list(true)}>안내문 더 보기</button>}
    {history && <EmployeeDocumentHistory history={history} selectedHash={selected?.reference.hash} busy={busy}
      onOpen={open} onMore={() => loadHistory(true)} onClose={() => setHistory(null)} />}
    {selected && <article className="employee-document-original" aria-label="직원 안내문 원문">
      <header><h3>{selected.publication.document.title}</h3><span>버전 {selected.publication.document.revision} · 게시 {date(selected.publication.publishedAt)}</span></header>
      {!history && <button type="button" className="secondary-button employee-document-history-toggle" disabled={busy} onClick={() => loadHistory(false)}>이전 버전·내 확인 보기</button>}
      {selected.currentHash !== selected.reference.hash && <p className="employee-documents-boundary">이전 버전의 원문입니다. 최신 안내는 위 문서 목록에서 확인해주세요.</p>}
      <div className="employee-document-body">{selected.publication.document.body}</div>
      {selected.retirement ? <p role="status">{date(selected.retirement.at)} · 보관 기준에 따라 이 버전의 읽음 기록을 정리했습니다. 미확인 상태로 되돌리거나 같은 기록을 다시 만들지 않습니다.</p>
        : selected.receipt ? <p role="status" className="employee-document-read">{selected.receipt.name} · {date(selected.receipt.receivedAt)} 읽음 확인됨</p>
        : selected.currentHash !== selected.reference.hash ? <p>새 버전이 게시되어 이 원문에는 확인을 남길 수 없습니다. 새로고침해주세요.</p>
          : <div className="employee-document-confirm"><label><input type="checkbox" checked={checked} disabled={busy} onChange={e => setChecked(e.target.checked)} />이 원문을 읽었습니다.</label>
            <button type="button" className="primary-button" disabled={busy || !checked} onClick={acknowledge}>읽음 확인 기록</button></div>}
    </article>}
  </section>;
}
