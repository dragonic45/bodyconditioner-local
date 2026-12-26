import { useEffect, useRef, useState } from "react";
import { X } from "@phosphor-icons/react";
import { shopDateKey } from "./shopDate.js";
import "./closeRequests.css";

const stamp = value => new Date(value).toLocaleString("ko-KR");
export const closeRequestLabel = row => row.reviewedByCloseId ? "관리자 확인 완료"
  : row.state === "acknowledged" ? "PC 전달됨 · 확인 대기" : row.state === "held" ? "전달 확인 필요"
    : row.operation ? "이 기기에 저장 · 전달 대기" : "이 기기에 저장";

export function CloseRequestPanel({ api, active = true, onClose, onDirtyChange }) {
  const [date, setDate] = useState(shopDateKey()), [note, setNote] = useState("");
  const [rows, setRows] = useState([]), [limit, setLimit] = useState(20), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), submitting = useRef(false), dialog = useRef(null), intent = useRef(crypto.randomUUID());
  const dirty = Boolean(note.trim()) || busy;
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  async function reload(token = generation.current) {
    const result = await apiRef.current.load();
    if (token === generation.current) setRows(result.requests);
  }
  useEffect(() => {
    const token = ++generation.current;
    if (!active) return;
    const opener = document.activeElement;
    dialog.current?.querySelector("input")?.focus();
    const refresh = () => reload(token).catch(() => { if (token === generation.current) setError("확인 요청을 불러오지 못했습니다. 다시 확인해주세요."); });
    refresh(); window.addEventListener("bc-close-requests-updated", refresh);
    return () => { generation.current++; window.removeEventListener("bc-close-requests-updated", refresh); if (opener?.isConnected) opener.focus(); };
  }, [active]);
  function close() {
    if (submitting.current || (note.trim() && !window.confirm("작성 중인 확인 요청을 저장하지 않고 닫을까요?"))) return;
    onClose();
  }
  async function send(event) {
    event.preventDefault();
    if (!active || submitting.current || !date || date > shopDateKey()) return;
    const token = generation.current; submitting.current = true; setBusy(true); setError(""); setMessage("");
    try {
      await apiRef.current.send({ intentId: intent.current, businessDate: date, note });
      if (token === generation.current) { setNote(""); intent.current = crypto.randomUUID(); setMessage("요청을 이 기기에 저장했습니다. PC 전달 상태는 아래에서 확인할 수 있습니다."); await reload(token); }
    } catch (e) { if (token === generation.current) setError(e.message || "요청을 저장하지 못했습니다. 입력 내용을 확인해주세요."); }
    finally { submitting.current = false; setBusy(false); }
  }
  async function retry() {
    if (!active || submitting.current) return;
    const token = generation.current; submitting.current = true; setBusy(true); setError(""); setMessage("");
    try {
      const result = await apiRef.current.sync();
      if (token === generation.current) { setMessage(result?.available === false ? "PC 연결 후 앱을 열면 전달을 다시 시도합니다. 저장된 요청은 유지됩니다."
        : result?.held ? "일부 요청의 전달 확인이 필요합니다. 원본 요청은 그대로 남아 있습니다." : "전달 상태를 확인했습니다."); await reload(token); }
    } catch { if (token === generation.current) setError("PC에 연결하지 못했습니다. 요청은 보관되어 있으며, 매장 연결 후 앱을 열면 다시 전달합니다."); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <div className="close-request-overlay" hidden={!active}><section className="close-request-dialog" role="dialog" aria-modal="true" aria-labelledby="close-request-title" ref={dialog} onKeyDown={e => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    if (e.key !== "Tab") return;
    const controls = [...dialog.current.querySelectorAll("button,input,textarea")].filter(n => !n.disabled && n.getClientRects().length);
    if (e.shiftKey && document.activeElement === controls[0]) { e.preventDefault(); controls.at(-1)?.focus(); }
    else if (!e.shiftKey && document.activeElement === controls.at(-1)) { e.preventDefault(); controls[0]?.focus(); }
  }}>
    <header><div><h2 id="close-request-title">마감 확인 요청</h2><p>수정이 필요한 날짜를 매장관리자에게 알립니다.</p></div><button className="icon-button" type="button" onClick={close} disabled={busy} aria-label="확인 요청 닫기"><X size={22} /></button></header>
    <div className="close-request-content"><form onSubmit={send}>
      <label>확인할 날짜<input type="date" required max={shopDateKey()} value={date} disabled={busy} onChange={e => { setDate(e.target.value); intent.current = crypto.randomUUID(); }} /></label>
      <label>확인할 내용 <small>선택 · 고객 이름·연락처는 적지 마세요</small><textarea value={note} maxLength={500} rows={3} disabled={busy} placeholder="예: 오후에 휴대폰에 저장한 이용 내역 확인 부탁드립니다." onChange={e => { setNote(e.target.value); intent.current = crypto.randomUUID(); }} /></label>
      <small>매출은 자동으로 수정되지 않습니다. 메모는 매장 안에서만 전달하며 본사에는 보내지 않습니다.</small>
      <div className="close-request-actions"><span>{note.length}/500</span><button className="primary-button" type="submit" disabled={busy || !date || date > shopDateKey()}>{busy ? "확인 중…" : "관리자에게 확인 요청"}</button></div>
    </form>
    {error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    <header className="close-request-list-heading"><h3>내 확인 요청</h3><button type="button" className="secondary-button" disabled={busy} onClick={retry}>전달 상태 확인</button></header>
    {!rows.length && <p>아직 보낸 요청이 없습니다.</p>}
    <ul className="close-request-list">{rows.slice(0, limit).map(row => <li key={row.id}><div><strong>{row.businessDate}</strong><span className={row.reviewedByCloseId ? "reviewed" : "pending"}>{closeRequestLabel(row)}</span></div>
      <p>{row.note || "해당 날짜의 내역 재확인 요청"}</p><small>{stamp(row.createdAt)}{row.reviewedAt && ` · 처리 ${stamp(row.reviewedAt)}`}</small></li>)}</ul>
    {rows.length > limit && <button className="secondary-button" type="button" onClick={() => setLimit(v => v + 20)}>이전 요청 더 보기</button>}
    </div>
  </section></div>;
}
