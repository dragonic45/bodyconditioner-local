import { useEffect, useId, useRef, useState } from "react";
import { directoryLogin, normalizedDirectoryLogin } from "./domain/headquartersDirectory.js";
import { normalizePinInput } from "./staffIdentityUi.js";
import "./headquartersMasterSetup.css";

const failure = code => Object.assign(new Error(code), { code });
function readStatus(value, connection) {
  if (!value || typeof value.eligible !== "boolean" || typeof value.configured !== "boolean") throw failure("HQ_MASTER_INVALID_RESPONSE");
  const account = value.account;
  if (value.eligible || value.configured || account) {
    if (!account || account.id !== connection.account.id || !directoryLogin(account.loginName)
      || connection.account.loginName && normalizedDirectoryLogin(account.loginName) !== normalizedDirectoryLogin(connection.account.loginName)) throw failure("HQ_MASTER_INVALID_RESPONSE");
  }
  return value;
}
function messageFor(error, uncertain) {
  const code = error?.code ?? "";
  if (/LOGIN_REQUIRED|SESSION_CHANGED|AUTHORIZATION_CHANGED|OWNER_CHANGED/.test(code)) return "현재 본사 계정 또는 연결 상태가 바뀌었습니다. 본사 연결을 확인한 뒤 준비 상태를 다시 확인해주세요.";
  if (/FORBIDDEN|NOT_ELIGIBLE|OWNER_REQUIRED/.test(code)) return "현재 계정에는 본사 마스터 PIN을 처음 준비할 권한이 없습니다.";
  if (/ALREADY_CONFIGURED|ALREADY_READY|ALREADY_EXISTS/.test(code)) return "이미 PIN 준비가 처리됐을 수 있습니다. 준비 상태를 다시 확인해주세요.";
  return uncertain ? "PIN 준비 결과를 받지 못했습니다. 다시 설정하지 말고 아래에서 준비 상태를 확인해주세요." : "본사 마스터 준비 상태를 확인하지 못했습니다. 연결을 확인한 뒤 다시 조회해주세요.";
}

export function HeadquartersMasterSetup({ api, connection, disabled = false, onDirtyChange, onStatusChecked }) {
  const titleId = useId(), pinRef = useRef(null), mounted = useRef(false), operation = useRef(null);
  const apiRef = useRef(api), dirtyCallback = useRef(onDirtyChange); apiRef.current = api; dirtyCallback.current = onDirtyChange;
  const statusCallback = useRef(onStatusChecked); statusCallback.current = onStatusChecked;
  const connected = connection?.configured === true && connection?.authenticated === true && connection.account?.role === "hq";
  const scopeKey = JSON.stringify([connected, connection?.organizationId, connection?.destinationId, connection?.account?.id,
    connection?.account?.loginName, connection?.account?.authorizationVersion]);
  const identity = useRef(null); if (identity.current?.key !== scopeKey) identity.current = { key: scopeKey };
  const [status, setStatus] = useState(null), [pin, setPin] = useState(""), [confirmation, setConfirmation] = useState("");
  const [stateScope, setStateScope] = useState(scopeKey);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [uncertain, setUncertain] = useState(false);
  const phase = useRef("idle"), uncertainRef = useRef(false);
  const scoped = stateScope === scopeKey, currentStatus = scoped ? status : null, currentUncertain = scoped && uncertain;
  const dirty = scoped && (busy || uncertain || pin.length > 0 || confirmation.length > 0);
  const ready = currentStatus?.eligible === true && currentStatus.configured === false && !currentUncertain;
  const mismatch = pin.length === 6 && confirmation.length === 6 && pin !== confirmation;
  const canPrepare = connected && ready && !disabled && !busy && /^\d{6}$/.test(pin) && pin === confirmation && typeof api?.setup === "function";

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current = null; dirtyCallback.current?.(false); }; }, []);
  useEffect(() => {
    operation.current = null; phase.current = "idle"; uncertainRef.current = false;
    setStateScope(scopeKey); setStatus(null); setPin(""); setConfirmation(""); setBusy(false); setError(""); setUncertain(false);
    statusCallback.current?.(null);
  }, [scopeKey]);
  useEffect(() => { dirtyCallback.current?.(dirty); }, [dirty, scopeKey]);
  useEffect(() => {
    if (connected && !disabled && phase.current === "idle" && typeof apiRef.current?.status === "function") void work("status");
  }, [scopeKey, disabled, api?.status]);

  async function work(mode) {
    if (!connected || disabled || operation.current || (mode === "setup" && !canPrepare)) return;
    const currentIdentity = identity.current, token = {}; operation.current = token; setBusy(true); setError("");
    const request = mode === "setup" ? { loginName: currentStatus.account.loginName, pin, confirmed: true } : null;
    const current = () => mounted.current && identity.current === currentIdentity && operation.current === token;
    phase.current = mode === "setup" ? "saving" : "loading";
    if (mode === "setup") { uncertainRef.current = true; setUncertain(true); setPin(""); setConfirmation(""); }
    try {
      const result = mode === "setup" ? await apiRef.current.setup(request) : await apiRef.current.status();
      if (!current()) return;
      const next = readStatus(result, connection);
      if (mode === "setup" && (next.eligible !== true || next.configured !== true)) throw failure("HQ_MASTER_INVALID_RESPONSE");
      setStatus(next); setPin(""); setConfirmation(""); uncertainRef.current = false; setUncertain(false); phase.current = "ready";
      if (mode === "status") statusCallback.current?.({ organizationId: connection.organizationId, destinationId: connection.destinationId,
        accountId: connection.account.id, authorizationVersion: connection.account.authorizationVersion,
        supportsAccountManagement: next.supportsAccountManagement === true });
    } catch (caught) {
      if (!current()) return;
      phase.current = "error"; setError(messageFor(caught, uncertainRef.current));
    } finally {
      if (request) request.pin = "";
      if (operation.current === token) { operation.current = null; if (mounted.current) setBusy(false); }
    }
  }

  if (!connected) return null;
  const account = currentStatus?.account ?? connection.account;
  return <section className="hq-master-setup" aria-labelledby={titleId} aria-busy={busy}>
    <header><div><p className="eyebrow">내 본사 계정 · 최초 PIN 준비</p><h3 id={titleId}>본사 마스터 공통 PIN</h3></div>
      <span className={`hq-master-setup-state${currentStatus?.eligible && currentStatus.configured ? " is-ready" : ""}`}>{currentStatus?.eligible && currentStatus.configured ? "준비됨" : currentUncertain ? "결과 확인 필요" : "준비 상태 확인"}</span></header>
    <p>같은 계정명과 6자리 PIN으로 본사 앱과 각 매장에 설치된 PC에서 로그인합니다. 매장에서 한 작업도 본사 마스터 계정으로 기록됩니다.</p>
    <dl className="hq-master-setup-account"><div><dt>계정명</dt><dd>{account.loginName || "상태 확인 후 표시"}</dd></div><div><dt>표시 이름</dt><dd>{account.displayName || "상태 확인 후 표시"}</dd></div></dl>
    {currentStatus?.eligible === false ? <p className="hq-master-setup-notice" role="status">현재 계정에는 본사 마스터 PIN을 처음 준비할 권한이 없습니다. 다른 계정이나 기존 직원의 PIN을 변경하지 않습니다.</p>
      : currentStatus?.configured === true ? <div className="hq-master-setup-notice is-ready" role="status"><strong>본사 마스터 PIN 준비가 확인되었습니다.</strong>
        {currentStatus.alreadyConfigured === true && <p>앞서 준비된 PIN을 유지했습니다. 방금 입력한 PIN으로 변경하지 않았습니다.</p>}
        <p>로그인 화면에서 ‘계정명 입력’을 선택하고 위 계정명과 준비된 PIN을 입력하세요. 이 화면은 현재 준비 상태만 확인합니다.</p></div>
        : currentUncertain ? <p className="hq-master-setup-notice" role="status">설정 결과를 확인하고 있습니다. PIN을 다시 보내지 않고 준비 상태부터 확인합니다.</p>
          : ready ? <form onSubmit={event => { event.preventDefault(); void work("setup"); }} autoComplete="off">
            <div className="hq-master-setup-fields"><label>공통 PIN · 6자리<input ref={pinRef} type="password" name="masterSetupPin" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="one-time-code" value={pin}
              disabled={disabled || busy} onChange={event => { setPin(normalizePinInput(event.target.value)); setError(""); }} /></label>
              <label>공통 PIN 다시 입력<input type="password" name="masterSetupConfirmation" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="one-time-code" value={confirmation}
                disabled={disabled || busy} aria-invalid={mismatch || undefined} onChange={event => { setConfirmation(normalizePinInput(event.target.value)); setError(""); }} /></label></div>
            {mismatch && <p className="hq-master-setup-error" role="alert">두 칸에 같은 6자리 PIN을 입력해주세요.</p>}
            <p className="hq-master-setup-hint">기존 매장·직원의 PIN은 바뀌지 않습니다. 입력한 PIN은 이 화면에 저장하지 않습니다.</p>
            <button type="submit" className="primary-button" disabled={!canPrepare}>본사 마스터 PIN 준비</button>
          </form> : <p role="status">{busy ? "현재 본사 계정의 준비 권한과 상태를 확인하고 있습니다." : "먼저 본사에서 현재 계정의 준비 상태를 확인해주세요."}</p>}
    {scoped && error && <p className="hq-master-setup-error" role="alert">{error}</p>}
    <div className="hq-master-setup-actions"><button type="button" className="secondary-button" disabled={disabled || busy || typeof api?.status !== "function"} onClick={() => work("status")}>{busy ? phase.current === "saving" ? "PIN 준비 확인 중…" : "상태 확인 중…" : currentUncertain ? "PIN 준비 결과 확인" : "PIN 준비 상태 다시 확인"}</button></div>
  </section>;
}
