import { useEffect, useRef, useState } from "react";
import { DIRECTORY_SCHEMA } from "./domain/headquartersDirectory.js";
import { directorRecoveryError } from "./DirectorPinRecovery.jsx";

const labels = { pending: "본사 확인 대기", approved: "승인 · 새 PIN 입력 대기", rejected: "승인하지 않음", cancelled: "매장에서 취소", completed: "새 PIN 적용 완료" };
export function HeadquartersPinRecoveryPanel({ api, connection, storeId, storeName, disabled, onDirtyChange }) {
  const [rows, setRows] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [review, setReview] = useState(null), [confirmed, setConfirmed] = useState(false);
  const generation = useRef(0), running = useRef(false);
  const apiRef = useRef(api); apiRef.current = api;
  const request = (action, fields) => ({ schema: DIRECTORY_SCHEMA, organizationId: connection.organizationId, action, storeId, ...fields });
  useEffect(() => { generation.current++; return () => { generation.current++; }; }, [connection.account.id, connection.account.authorizationVersion, storeId]);
  useEffect(() => { onDirtyChange?.(busy || !!review); return () => onDirtyChange?.(false); }, [busy, review, onDirtyChange]);
  async function load(ticket) {
    let afterId = null, directoryRevision = null; const items = [], seen = new Set();
    do {
      const page = await apiRef.current.read({ connection, request: request("directory.recovery.list", { afterId, directoryRevision }) });
      if (ticket !== generation.current) return;
      if (!Array.isArray(page.items) || seen.has(page.nextAfterId) || !Number.isSafeInteger(page.directoryRevision)
        || directoryRevision !== null && directoryRevision !== page.directoryRevision) throw new Error("changed recovery list");
      items.push(...page.items); afterId = page.nextAfterId; directoryRevision = page.directoryRevision; if (afterId) seen.add(afterId);
    } while (afterId);
    setRows(items.sort((a, b) => b.requestedAt - a.requestedAt));
  }
  async function work(task) {
    if (running.current) return;
    const ticket = generation.current; running.current = true; setBusy(true); setError("");
    try { await task(ticket); }
    catch (failure) { if (ticket === generation.current) setError(directorRecoveryError(failure)); }
    finally { if (ticket === generation.current) { running.current = false; setBusy(false); } }
  }
  return <section className="hq-directory-editor" aria-label="매장관리자 PIN 복구 요청">
    <header className="business-heading"><div><h3>매장관리자 PIN 복구</h3><p>{storeName} · 본사가 요청자를 확인한 뒤 승인합니다.</p></div>
      <button className="secondary-button" disabled={disabled || busy || !!review} onClick={() => void work(load)}>복구 요청 확인</button></header>
    {error && <p role="alert">{error}</p>}
    {rows && !rows.length && <p>이 매장에서 보낸 복구 요청이 없습니다.</p>}
    {rows?.map(row => <article key={row.id} className="hq-directory-recovery-row">
      <div><strong>{row.displayName}</strong><span> · {row.pcName}</span><p>{new Date(row.requestedAt).toLocaleString("ko-KR")} · {row.expired ? "유효 시간 지남" : labels[row.state]}</p></div>
      {["pending", "approved"].includes(row.state) && !row.expired && <div className="business-actions">
        {row.state === "pending" && <button className="primary-button" disabled={disabled || busy || !!review}
          onClick={() => { setReview({ row, decision: "approve" }); setConfirmed(false); }}>본사 승인 검토</button>}
        <button className="secondary-button" disabled={disabled || busy || !!review}
          onClick={() => { setReview({ row, decision: "reject" }); setConfirmed(false); }}>{row.state === "approved" ? "승인 해제 검토" : "승인하지 않기"}</button>
      </div>}
    </article>)}
    {review && <div role="group" aria-label="PIN 복구 승인 확인">
      <h4>{review.row.displayName} · {review.decision === "approve" ? "복구 승인" : "승인하지 않음"}</h4>
      <p>대상: {storeName} / {review.row.pcName}</p>
      <p>기존 PIN을 조회하거나 본사가 새 PIN을 정하지 않습니다. 승인 후 15분 동안 해당 PC에서 당사자가 새 PIN을 정할 수 있습니다.</p>
      <label className="hq-directory-scope"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />요청자와 대상 매장을 확인했습니다.</label>
      <div className="business-actions"><button className="secondary-button" disabled={busy} onClick={() => { setReview(null); setConfirmed(false); }}>돌아가기</button>
        <button className="primary-button" disabled={busy || !confirmed} onClick={() => void work(async ticket => {
          await apiRef.current.read({ connection, request: request("directory.recovery.decide", { requestId: review.row.id,
            expectedRevision: review.row.revision, decision: review.decision, confirmed: true }) });
          if (ticket !== generation.current) return; setReview(null); setConfirmed(false); await load(ticket);
        })}>{busy ? "결과 확인 중…" : review.decision === "approve" ? "확인하고 복구 승인" : "확인하고 승인하지 않음"}</button></div>
    </div>}
  </section>;
}
