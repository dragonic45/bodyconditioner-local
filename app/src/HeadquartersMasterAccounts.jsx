import { useEffect, useId, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { directoryId, directoryLogin, directoryName, normalizedDirectoryLogin } from "./domain/headquartersDirectory.js";
import { normalizePinInput } from "./staffIdentityUi.js";
import { ConnectionProgress } from "./ConnectionProgress.jsx";
import "./headquartersMasterAccounts.css";

const invalid = () => Object.assign(new Error("HQ_MASTER_INVALID_RESPONSE"), { code: "HQ_MASTER_INVALID_RESPONSE" });
const validAccount = value => value && directoryId(value.id) && directoryLogin(value.loginName) && directoryName(value.displayName)
  && ["active", "disabled"].includes(value.state) && Number.isSafeInteger(value.revision) && value.revision > 0
  && typeof value.createdAt === "string" && Number.isFinite(Date.parse(value.createdAt)) && directoryId(value.lastOperationId)
  && (value.disabledAt === null || typeof value.disabledAt === "string" && Number.isFinite(Date.parse(value.disabledAt)));
function readResult(value, organizationId, action, pending = null) {
  if (value?.schema !== "BC-HQ-MASTER-ACCOUNTS-1" || value.organizationId !== organizationId || value.action !== `master.${action}`) throw invalid();
  if (action === "accounts") {
    if (!Array.isArray(value.items) || value.items.some(item => !validAccount(item)) || new Set(value.items.map(item => item.id)).size !== value.items.length) throw invalid();
    return value.items;
  }
  if (!pending || value.operationId !== pending.operationId || !validAccount(value.account)
    || value.account.lastOperationId !== pending.operationId
    || (action === "create" ? value.account.loginName !== normalizedDirectoryLogin(pending.loginName) || value.account.displayName !== pending.displayName || value.account.state !== "active"
      : value.account.id !== pending.accountId || value.account.revision !== pending.expectedRevision + 1 || value.account.state !== "disabled")) throw invalid();
  return value.account;
}
function messageFor(error, unresolved) {
  if (/OWNER_REQUIRED|HEADQUARTERS_PC_REQUIRED/.test(error?.code ?? "")) return "최초 본사 대표 계정으로 중앙 로그인한 본사 PC에서만 마스터 계정을 관리할 수 있습니다.";
  if (/LOGIN_REQUIRED|OWNER_CHANGED|AUTHORIZATION_CHANGED|AUTH_CANCELLED|SESSION_CHANGED/.test(error?.code ?? "")) return "현재 로그인 또는 권한이 바뀌었습니다. 본사 연결을 확인한 뒤 계정 목록을 다시 확인해주세요.";
  if (error?.code === "HQ_DIRECTORY_LOGIN_ALREADY_USED") return "이미 사용 중인 계정명입니다. 계정 목록에서 기존 계정을 먼저 확인해주세요.";
  if (error?.code === "HQ_DIRECTORY_OPERATION_REUSED") return "원래 요청과 입력이 다릅니다. 같은 요청을 확인할 때에는 처음 입력한 이름과 PIN을 사용해주세요.";
  return unresolved ? "처리 결과를 확인하지 못했습니다. 새 요청을 만들지 말고 아래에서 기존 요청의 결과를 확인해주세요." : "마스터 계정 목록을 확인하지 못했습니다. 본사 연결을 확인한 뒤 다시 조회해주세요.";
}

export function HeadquartersMasterAccounts({ api, connection, disabled = false, onDirtyChange }) {
  const titleId = useId(), mounted = useRef(false), operation = useRef(null), phase = useRef("idle"), pendingRef = useRef(null);
  const apiRef = useRef(api), dirtyCallback = useRef(onDirtyChange); apiRef.current = api; dirtyCallback.current = onDirtyChange;
  const connected = connection?.configured === true && connection?.authenticated === true && connection.account?.role === "hq";
  const scopeKey = JSON.stringify([connected, connection?.organizationId, connection?.destinationId, connection?.account?.id, connection?.account?.authorizationVersion]);
  const identity = useRef(null); if (identity.current?.key !== scopeKey) identity.current = { key: scopeKey };
  const [stateScope, setStateScope] = useState(scopeKey), [items, setItems] = useState(null), [busy, setBusy] = useState(false);
  const [displayName, setDisplayName] = useState(""), [loginName, setLoginName] = useState(""), [pin, setPin] = useState(""), [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(null), [disabling, setDisabling] = useState(null), [error, setError] = useState(""), [message, setMessage] = useState("");
  const scoped = stateScope === scopeKey, currentItems = scoped ? items : null, currentPending = scoped ? pending : null;
  const dirty = scoped && (busy || !!pending || !!disabling || !!displayName || !!loginName || !!pin || !!confirmation);
  const pinsMatch = /^\d{6}$/.test(pin) && pin === confirmation;
  const canCreate = currentItems !== null && !disabled && !busy && !currentPending && !disabling
    && directoryName(displayName.trim()) && directoryLogin(loginName.trim()) && pinsMatch;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current = null; dirtyCallback.current?.(false); }; }, []);
  useEffect(() => {
    operation.current = null; phase.current = "idle"; pendingRef.current = null;
    setStateScope(scopeKey); setItems(null); setBusy(false); setPending(null); setDisabling(null);
    setDisplayName(""); setLoginName(""); setPin(""); setConfirmation(""); setError(""); setMessage("");
  }, [scopeKey]);
  useEffect(() => { dirtyCallback.current?.(dirty); }, [dirty, scopeKey]);
  useEffect(() => { if (connected && !disabled && phase.current === "idle") void work("accounts"); }, [scopeKey, disabled]);

  async function work(action, retry = false) {
    if (!connected || disabled || operation.current || action === "create" && !(retry ? currentPending?.action === action && pinsMatch : canCreate)
      || action === "disable" && !(retry ? currentPending?.action === action : disabling)) return;
    const currentIdentity = identity.current, token = {}; operation.current = token; phase.current = "working"; setBusy(true); setError(""); setMessage("");
    const current = () => mounted.current && identity.current === currentIdentity && operation.current === token;
    const record = action === "accounts" ? null : retry ? currentPending : action === "create"
      ? { action, operationId: createUuidV4(), loginName: normalizedDirectoryLogin(loginName.trim()), displayName: displayName.trim(), confirmed: true }
      : { action, operationId: createUuidV4(), accountId: disabling.id, expectedRevision: disabling.revision, confirmed: true };
    const request = record ? { ...record, ...(action === "create" ? { pin } : {}) } : null;
    if (record) { pendingRef.current = record; setPending(record); setPin(""); setConfirmation(""); }
    try {
      const response = await apiRef.current[action](request ? Object.fromEntries(Object.entries(request).filter(([key]) => key !== "action")) : undefined);
      if (!current()) return;
      const result = readResult(response, connection.organizationId, action, record);
      if (action === "accounts") {
        setItems(result);
        const original = pendingRef.current, found = original && result.find(item => item.lastOperationId === original.operationId);
        if (found) {
          readResult({ schema: response.schema, organizationId: response.organizationId, action: `master.${original.action}`, operationId: original.operationId, account: found }, connection.organizationId, original.action, original);
          clearRequest(); setMessage(original.action === "create" ? "마스터 계정 생성이 확인되었습니다." : "마스터 계정 비활성화가 확인되었습니다.");
        } else if (original) setMessage("아직 원래 요청의 완료를 확인하지 못했습니다. 같은 요청만 다시 확인할 수 있습니다.");
      } else {
        setItems(previous => [...(previous ?? []).filter(item => item.id !== result.id), result].sort((a, b) => a.loginName.localeCompare(b.loginName)));
        clearRequest(); setMessage(action === "create" ? "마스터 계정 생성이 확인되었습니다." : "마스터 계정 비활성화가 확인되었습니다.");
      }
      phase.current = "ready";
    } catch (caught) {
      if (!current()) return;
      if (caught?.code === "HQ_DIRECTORY_LOGIN_ALREADY_USED") { pendingRef.current = null; setPending(null); }
      phase.current = "error"; setError(messageFor(caught, !!pendingRef.current));
    } finally {
      if (request && action === "create") request.pin = "";
      if (operation.current === token) { operation.current = null; if (mounted.current) setBusy(false); }
    }
  }
  function clearRequest() {
    pendingRef.current = null; setPending(null); setDisabling(null); setDisplayName(""); setLoginName(""); setPin(""); setConfirmation("");
  }

  if (!connected) return null;
  return <section className="hq-master-accounts" aria-labelledby={titleId} aria-busy={scoped && busy}>
    <header><div><p className="eyebrow">본사 대표 · 별도 계정 관리</p><h3 id={titleId}>마스터 계정 관리</h3></div>
      <button type="button" className="secondary-button" disabled={disabled || busy} onClick={() => void work("accounts")}>{currentPending ? "기존 요청 결과 확인" : "마스터 목록 새로고침"}</button></header>
    <p>등록된 매장 PC에서 마스터로 로그인하면 해당 로그인에서는 모든 매장의 상품·기기 수 제한을 받지 않습니다. 다른 직원과 휴대폰의 기존 로그인은 매장 기준을 그대로 따릅니다.</p>
    {scoped && error && <p className="hq-master-accounts-alert" role="alert">{error}</p>}
    {scoped && message && <p className="hq-master-accounts-notice" role="status">{message}</p>}
    {scoped && busy && <ConnectionProgress label={currentPending ? "마스터 계정의 처리 결과를 확인하는 중입니다." : "마스터 계정 목록을 불러오는 중입니다."} />}
    {currentPending ? <div className="hq-master-accounts-pending"><h4>기존 요청 확인 필요</h4>
      <p>{currentPending.action === "create" ? `${currentPending.displayName} · ${currentPending.loginName} 계정 생성` : "선택한 마스터 계정 비활성화"} 결과를 확인하고 있습니다. 완료 전에는 새 요청을 만들지 않습니다.</p>
      {currentPending.action === "create" && <><label>처음 입력한 PIN · 6자리<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={scoped ? pin : ""} disabled={busy || disabled} onChange={event => setPin(normalizePinInput(event.target.value))} /></label>
        <label>PIN 다시 입력<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={scoped ? confirmation : ""} disabled={busy || disabled} onChange={event => setConfirmation(normalizePinInput(event.target.value))} /></label></>}
      <button type="button" className="secondary-button" disabled={busy || disabled || currentPending.action === "create" && !pinsMatch} onClick={() => void work(currentPending.action, true)}>같은 요청 다시 확인</button>
    </div> : currentItems !== null && <form onSubmit={event => { event.preventDefault(); void work("create"); }}>
      <h4>새 마스터 만들기</h4><div className="hq-master-accounts-fields">
        <label>표시 이름<input value={scoped ? displayName : ""} maxLength={80} disabled={busy || disabled || !!disabling} onChange={event => setDisplayName(event.target.value)} /></label>
        <label>마스터 계정명<input value={scoped ? loginName : ""} autoComplete="off" maxLength={64} disabled={busy || disabled || !!disabling} onChange={event => setLoginName(event.target.value)} /></label>
        <label>마스터 PIN · 6자리<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={scoped ? pin : ""} disabled={busy || disabled || !!disabling} onChange={event => setPin(normalizePinInput(event.target.value))} /></label>
        <label>마스터 PIN 다시 입력<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={scoped ? confirmation : ""} disabled={busy || disabled || !!disabling} onChange={event => setConfirmation(normalizePinInput(event.target.value))} /></label>
      </div><p>본사 앱과 승인된 각 매장 PC의 계정명 로그인에서 이 계정명과 PIN을 사용합니다.</p>
      <button type="submit" className="primary-button" disabled={!canCreate}>마스터 계정 만들기</button>
    </form>}
    {currentItems !== null && <div className="hq-master-accounts-list" aria-label="별도 마스터 계정 목록">{currentItems.length === 0 ? <p>아직 별도로 만든 마스터 계정이 없습니다. 대표의 기존 PIN 준비는 위의 별도 메뉴에서 유지됩니다.</p> : currentItems.map(item => <article key={item.id}>
      <div><strong>{item.displayName}</strong><span>{item.loginName}</span><small>{item.state === "active" ? "사용 가능" : "비활성화됨"}</small></div>
      {item.state === "active" && <button type="button" className="secondary-button" disabled={disabled || busy || !!currentPending || !!displayName || !!loginName || !!pin || !!confirmation || !!disabling} onClick={() => { setDisabling(item); setError(""); setMessage(""); }}>비활성화 검토 · {item.displayName}</button>}
      {scoped && disabling?.id === item.id && !currentPending && <div className="hq-master-accounts-disable"><p>{item.displayName}의 새 로그인은 차단됩니다. 이미 로그인한 PC는 서버 재확인이나 보관된 확인 정보의 만료 후 마스터 예외가 해제됩니다. 작업 기록은 보존됩니다.</p>
        <button type="button" className="primary-button" disabled={disabled || busy} onClick={() => void work("disable")}>이 마스터 비활성화</button>
        <button type="button" className="secondary-button" disabled={disabled || busy} onClick={() => setDisabling(null)}>돌아가기</button></div>}
    </article>)}</div>}
  </section>;
}
