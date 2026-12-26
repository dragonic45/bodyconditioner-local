import { useEffect, useRef, useState } from "react";
import { DIRECTORY_SCHEMA } from "./domain/headquartersDirectory.js";

const labels = { none: "아직 요청하지 않았습니다.", pending: "다른 본사 관리자의 확인을 기다리고 있습니다.", approved: "승인되었습니다. 당사자가 이 PC의 본사 연결 준비를 마쳐주세요.",
  rejected: "승인되지 않았습니다.", cancelled: "요청을 취소했습니다.", completed: "중앙 처리 완료 · 이 PC의 연결 준비 결과를 확인해주세요.",
  retired: "이전 요청 이력은 보관 기준에 따라 정리됐습니다. 현재 비밀번호는 바뀌지 않았으며, 필요하면 새 승인 요청을 보낼 수 있습니다." };
const errors = {
  HQ_MANAGER_PASSWORD_FORBIDDEN: "이 소속의 관리자 계정인지, 본사에서 PC를 승인했는지 확인해주세요. 본인 요청은 직접 승인할 수 없습니다.",
  HQ_MANAGER_PASSWORD_PENDING: "이 계정의 다른 요청이 남아 있습니다. 요청한 PC에서 확인하거나 본사에 취소를 요청해주세요.",
  HQ_MANAGER_PASSWORD_PURPOSE: "처음 연결 준비인지, 기존 본사 연결 복구인지 확인해주세요.",
  HQ_MANAGER_PASSWORD_CHANGED: "계정·권한 또는 요청이 바뀌었습니다. 최신 요청을 확인해주세요.",
  HQ_MANAGER_PASSWORD_EXPIRED: "승인 시간이 지났습니다. 새 요청을 보내주세요.",
  HQ_MANAGER_PASSWORD_NOT_APPROVED: "본사 승인 후에 이 PC의 연결 정보를 준비할 수 있습니다.",
  HQ_MANAGER_PASSWORD_COMPARISON: "요청한 PC에 표시된 확인 숫자가 일치하지 않습니다.",
  HQ_MANAGER_PASSWORD_UNAVAILABLE: "이 PC의 중앙 관리 연결 준비가 필요합니다. 평소 PIN 업무는 그대로입니다.",
  HQ_MANAGER_PASSWORD_INVALID: "기존 중앙 아이디와 승인 요청을 확인해주세요.",
};
const errorText = e => errors[e?.code] ?? "결과를 확인하지 못했습니다. 같은 소속·아이디로 ‘요청 상태 확인’을 눌러주세요.";
function useWork(onDirtyChange, editing, scopeKey = "") {
  const generation = useRef(0), running = useRef(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const scope = useRef(scopeKey);
  if (scope.current !== scopeKey) { scope.current = scopeKey; generation.current++; running.current = false; }
  useEffect(() => { setBusy(false); setError(""); }, [scopeKey]);
  useEffect(() => { generation.current++; return () => { generation.current++; }; }, []);
  useEffect(() => { onDirtyChange?.(busy || editing); return () => onDirtyChange?.(false); }, [busy, editing, onDirtyChange]);
  async function work(fn) {
    if (running.current) return; running.current = true; setBusy(true); setError(""); const ticket = generation.current;
    const current = () => ticket === generation.current;
    try { await fn(current); } catch (e) { if (current()) setError(errorText(e)); }
    finally { if (current()) { running.current = false; setBusy(false); } }
  }
  return { busy, error, setError, work };
}
export function ManagerPasswordRequest({ api, scopes, disabled, onDirtyChange, manageAdministratorIdentity = null, administratorIdentityScope = "" }) {
  const [open, setOpen] = useState(false), [store, setStore] = useState(scopes[0]?.storeId ?? ""), [login, setLogin] = useState("");
  const [purpose, setPurpose] = useState("initial"), [row, setRow] = useState(null), [protectedResult, setProtectedResult] = useState(null);
  const scopeKey = JSON.stringify([scopes, administratorIdentityScope]);
  const { busy, error, setError, work } = useWork(onDirtyChange, open, JSON.stringify([scopeKey, store, login, purpose, open, disabled]));
  const apiRef = useRef(api); apiRef.current = api;
  const protectedAction = manageAdministratorIdentity ?? api.manageAdministratorIdentity;
  useEffect(() => { setRow(null); setStore(scopes[0]?.storeId ?? ""); setLogin(""); setProtectedResult(null); }, [scopeKey]);
  const input = action => ({ action, storeId: store || null, loginName: login.trim(), ...(action === "request" ? { purpose, previousRequestId: row?.id ?? null } : {}) });
  const run = action => void work(async current => {
    const result = await apiRef.current.managePassword({ ...input(action), ...(action === "cancel" ? { requestId: row.id } : {}) });
    if (current()) { setRow(result); if (action !== "status") setProtectedResult(null); }
  });
  const finish = () => void work(async current => {
    setProtectedResult("unknown");
    const result = await protectedAction({ action: "approved-credential-complete", requestId: row.id });
    if (!current()) return;
    if (result?.ok !== true || result.passwordRequest?.id !== row.id || result.passwordRequest?.state !== "completed") throw { code: "HQ_MANAGER_PASSWORD_UNAVAILABLE" };
    setRow(result.passwordRequest); setProtectedResult("completed");
  });
  return <section className="hq-directory-editor hq-password-request" aria-label="본사 도움으로 연결 준비·복구">
    <button type="button" className="secondary-button" disabled={disabled || busy} onClick={() => { setOpen(!open); setError(""); }}>본사 도움으로 연결 준비 · 복구{open ? " 닫기" : ""}</button>
    {open && <><p>평소 매장 PIN은 바뀌지 않습니다. 다른 본사 관리자가 요청자를 확인한 뒤 승인합니다.</p>
      <form onSubmit={e => { e.preventDefault(); run("request"); }}><fieldset disabled={busy || disabled} className="business-fields">
        <label>설정할 소속<select value={store} onChange={e => { setStore(e.target.value); setRow(null); setProtectedResult(null); }}>{scopes.map(s => <option key={s.storeId ?? "hq"} value={s.storeId ?? ""}>{s.displayName}</option>)}</select></label>
        <label>설정할 중앙 아이디<input required pattern="[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}" maxLength={64} autoComplete="username" value={login} onChange={e => { setLogin(e.target.value); setRow(null); setProtectedResult(null); }} /></label>
        <label>요청 종류<select value={purpose} onChange={e => { setPurpose(e.target.value); setRow(null); setProtectedResult(null); }}><option value="initial">추가 관리자 · 처음 연결 준비</option><option value="reset">본사 연결 분실 · 복구</option></select></label>
        <div className="business-actions"><button className="primary-button" type="submit" disabled={["pending", "approved", "completed"].includes(row?.state) && !row.expired}>본사에 승인 요청</button><button type="button" className="secondary-button" disabled={!login.trim()} onClick={() => run("status")}>요청 상태 확인</button></div>
      </fieldset></form>
      {error && <p role="alert">{error}</p>}
      {row && <div aria-live="polite"><p>{row.expired ? "요청 시간이 지났습니다. 새 요청을 보내주세요." : labels[row.state]}</p>
        {row.id && row.state !== "retired" && <p><strong>{row.displayName}</strong> · {row.pcName} · 확인 숫자 <strong className="hq-password-code">{row.comparisonCode}</strong></p>}
        {row.state === "pending" && <small>본사 관리자에게 요청 사실과 위 숫자를 알려주세요. 비밀번호는 전달하지 않습니다.</small>}
        {["pending", "approved"].includes(row.state) && <button className="secondary-button" disabled={busy || disabled} onClick={() => run("cancel")}>이 요청 취소</button>}
        {protectedResult === "completed" && <p role="status">본사 연결 정보와 이 PC의 보호 보관을 확인했습니다.</p>}
        {protectedResult === "completed" && <button className="primary-button" disabled={busy} onClick={() => setOpen(false)}>닫고 돌아가기</button>}
      </div>}
      {["approved", "completed"].includes(row?.state) && !row.expired && protectedResult !== "completed" && <div className="hq-directory-login" aria-label="승인된 본사 연결 준비">
        <p>프로그램이 본사 연결 정보를 준비해 이 Windows 사용자에게 안전하게 보관합니다. 평소 PIN은 바뀌지 않습니다.</p>
        {!protectedAction && <p>이 PC의 보호 보관 연결을 준비한 뒤 다시 확인해 주세요. 본사 승인과 이 PC 준비는 별도로 확인합니다.</p>}
        {protectedResult === "unknown" && <p role="status">같은 승인 요청의 결과와 PC 보관 상태를 먼저 확인합니다.</p>}
        <button type="button" className="primary-button" disabled={busy || disabled || !protectedAction} onClick={finish}>{protectedResult === "unknown" || row.state === "completed" ? "같은 요청의 PC 준비 확인" : "승인된 본사 연결 준비"}</button>
      </div>}
      <details><summary>본사 관리자가 한 명뿐이라면?</summary><p>본인이 본인 요청을 승인할 수 없습니다. 별도의 비상 복구 수단이 준비되기 전에는 첫 계정 설정을 다시 실행하거나 서버 자료를 초기화하지 마세요.</p></details>
    </>}
  </section>;
}

export function ManagerPasswordApproval({ api, connection, storeId, storeName, disabled, onDirtyChange }) {
  const [rows, setRows] = useState(null), [review, setReview] = useState(null), [confirmed, setConfirmed] = useState(false), [code, setCode] = useState("");
  const { busy, error, work } = useWork(onDirtyChange, !!review), apiRef = useRef(api); apiRef.current = api;
  const command = (action, fields) => ({ connection, request: { schema: DIRECTORY_SCHEMA, organizationId: connection.organizationId, action, storeId, ...fields } });
  async function load(current) {
    let afterId = null, directoryRevision = null; const items = [], seen = new Set();
    do {
      const result = await apiRef.current.read(command("directory.password.list", { afterId, directoryRevision }));
      if (!current()) return;
      if (!Array.isArray(result.items) || !Number.isSafeInteger(result.directoryRevision) || directoryRevision !== null && directoryRevision !== result.directoryRevision
        || result.nextAfterId && seen.has(result.nextAfterId)) throw new Error("list changed");
      items.push(...result.items); afterId = result.nextAfterId; directoryRevision = result.directoryRevision; if (afterId) seen.add(afterId);
    } while (afterId);
    setRows(items.sort((a, b) => b.requestedAt - a.requestedAt));
  }
  return <section className="hq-directory-editor" aria-label="중앙 비밀번호 승인 요청">
    <header className="business-heading"><div><h3>관리자 비밀번호 승인</h3><p>{storeName} · 처음 설정과 분실 복구</p></div><button className="secondary-button" disabled={disabled || busy || !!review} onClick={() => void work(load)}>승인 요청 확인</button></header>
    {error && <p role="alert">{error}</p>}{rows?.length === 0 && <p>승인할 다른 관리자의 요청이 없습니다.</p>}
    {rows?.map(row => <article key={row.id} className="hq-directory-recovery-row"><div><strong>{row.displayName} · {row.loginName}</strong><p>{row.pcName} · {row.purpose === "initial" ? "처음 설정" : "분실 복구"}</p><small>{row.expired ? "시간 만료" : labels[row.state]}</small></div>
      {activeRow(row) && <div className="business-actions">{row.state === "pending" && <button className="primary-button" disabled={disabled || busy || !!review} onClick={() => { setReview({ row, decision: "approve" }); setConfirmed(false); setCode(""); }}>요청 검토</button>}
        <button className="secondary-button" disabled={disabled || busy || !!review} onClick={() => { setReview({ row, decision: "reject" }); setConfirmed(false); setCode(""); }}>{row.state === "approved" ? "승인 해제" : "승인하지 않기"}</button></div>}</article>)}
    {review && <form aria-label="관리자 비밀번호 승인 확인" onSubmit={e => {
      e.preventDefault(); void work(async current => {
        await apiRef.current.read(command("directory.password.decide", { requestId: review.row.id, expectedRevision: review.row.revision,
          decision: review.decision, comparisonCode: review.decision === "approve" ? code : null, confirmed: true }));
        if (!current()) return; setReview(null); setConfirmed(false); setCode(""); await load(current);
      });
    }}><fieldset disabled={busy}><h4>{review.row.displayName} · {review.row.loginName}</h4><p>{storeName} / {review.row.pcName}</p>
      <p>{review.row.role === "hq" ? review.row.scope?.allStores ? "본사 전체 매장 권한" : "본사 지정 매장 권한" : "소속 매장 관리 권한"} · {review.row.purpose === "initial" ? "첫 비밀번호" : "비밀번호 복구"}</p>
      {review.decision === "approve" && <label>요청자 화면의 확인 숫자<input aria-label="요청자 확인 숫자" inputMode="numeric" pattern="[0-9]{8}" maxLength={8} required value={code} onChange={e => setCode(e.target.value)} /></label>}
      <p>승인 후 15분 안에 요청한 PC에서 당사자가 비밀번호를 정합니다. 승인자는 비밀번호를 알 수 없습니다.</p>
      <label className="hq-directory-scope"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />요청자 본인·소속·PC와 권한을 확인했습니다.</label>
      <div className="business-actions"><button type="button" className="secondary-button" onClick={() => setReview(null)}>돌아가기</button><button className="primary-button" disabled={!confirmed}>{review.decision === "approve" ? "확인하고 승인" : "확인하고 거절"}</button></div>
    </fieldset></form>}
  </section>;
}
const activeRow = row => ["pending", "approved"].includes(row.state) && !row.expired;
