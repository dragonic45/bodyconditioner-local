import { useEffect, useRef, useState } from "react";
import { authenticatePcLocalWork, configurePcLocalWork, getPcLocalWorkStatus } from "./native/pairedHubClient.js";
import { normalizePcSessionHours } from "./domain/centralSessionPolicy.js";

const messages = {
  PC_LOCAL_WORK_PASSWORD_INVALID: "이 PC에 설정한 업무용 비밀번호를 확인해 주세요.",
  PC_LOCAL_WORK_TRY_LATER: "비밀번호 오류가 여러 번 발생했습니다. 30초 후 다시 입력해 주세요.",
  PC_LOCAL_WORK_CREDENTIAL_CHANGED: "이 PC의 직원 권한이나 기기 연결이 바뀌었습니다. 온라인 로그인 후 로컬 사용을 다시 준비해 주세요.",
  PC_LOCAL_WORK_SETUP_LOGIN_REQUIRED: "현재 계정으로 온라인 로그인한 뒤 이 PC의 업무용 비밀번호를 정해 주세요.",
  HQ_STORE_WORK_ENTITLEMENT_REQUIRED: "이 PC의 매장 이용권을 한 번 확인한 뒤 업무 로그인을 준비해 주세요.",
  HQ_AUTH_BUSY: "다른 로그인 확인이 끝난 뒤 다시 시도해 주세요.",
};
const message = error => messages[error?.code] ?? "이 PC의 업무 로그인을 확인하지 못했습니다. 기존 자료는 보관돼 있습니다.";

export function PcLocalWorkLogin({ accounts, preferredStaffId, sessionHours, disabled, onAuthenticated, onBusyChange, onUseStaffPin, onShowOnline }) {
  const [staffId, setStaffId] = useState(() => accounts.find(row => row.id === preferredStaffId)?.id ?? accounts[0]?.id);
  const [password, setPassword] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const pending = useRef(false);
  async function submit(event) {
    event.preventDefault();
    if (!staffId || password.length < 8 || disabled || pending.current) return;
    pending.current = true; setBusy(true); onBusyChange?.(true); setError("");
    try {
      const actor = await authenticatePcLocalWork({ staffId, password, centralSessionHours: normalizePcSessionHours(sessionHours) });
      if (await onAuthenticated(actor) === false) throw Object.assign(new Error("AUTH_RESULT_INVALID"), { code: "AUTH_RESULT_INVALID" });
    } catch (error) { setError(message(error)); }
    finally { pending.current = false; setBusy(false); setPassword(""); onBusyChange?.(false); }
  }
  return <section className="email-login-method" aria-label="이 PC에서 업무 시작">
    <header className="login-method-heading"><div><h2>이 PC에서 업무 시작</h2><p>매장 자료와 기존 직원 권한으로 바로 시작합니다.</p></div></header>
    <form className="email-login-form" onSubmit={submit}>
      <label>직원<select value={staffId} disabled={disabled || busy} onChange={event => { setStaffId(event.target.value); setPassword(""); setError(""); }}>
        {accounts.map(row => <option key={row.id} value={row.id}>{row.displayName}</option>)}</select></label>
      <label>이 PC의 업무용 비밀번호<input type="password" autoComplete="off" value={password} minLength={8} maxLength={128}
        disabled={disabled || busy} onChange={event => setPassword(event.target.value)} required /></label>
      {error && <p className="staff-login-error" role="alert">{error}</p>}
      <button type="submit" className="primary-button" disabled={disabled || busy || password.length < 8}>{busy ? "이 PC에서 확인 중…" : "업무 시작"}</button>
    </form>
    {onUseStaffPin && <button type="button" className="secondary-button" disabled={disabled || busy}
      onClick={() => onUseStaffPin(staffId)}>이 PC에서 PIN으로 로그인</button>}
    <button type="button" className="secondary-button" onClick={onShowOnline} disabled={busy}>온라인 로그인 옵션</button>
  </section>;
}

export function PcLocalWorkSettings({ actor, onDirtyChange }) {
  const [status, setStatus] = useState(null), [password, setPassword] = useState(""), [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false), [note, setNote] = useState(""), [error, setError] = useState("");
  const pending = useRef(false);
  useEffect(() => {
    let live = true;
    getPcLocalWorkStatus().then(value => { if (live) setStatus(value); }).catch(error => { if (live) setError(message(error)); });
    return () => { live = false; };
  }, [actor?.id, actor?.authGrantId]);
  useEffect(() => { onDirtyChange?.(busy || !!password || !!confirmation); }, [busy, password, confirmation, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  async function save(event) {
    event.preventDefault();
    if (pending.current || !status?.canSetUp || password.length < 8 || password !== confirmation) return;
    pending.current = true; setBusy(true); setNote(""); setError("");
    try {
      await configurePcLocalWork({ staffId: actor.id, expectedGrantId: actor.authGrantId, password });
      setStatus(await getPcLocalWorkStatus());
      setNote("준비됐습니다. 다음 로그인 화면에서 이 PC의 업무용 비밀번호로 업무를 열 수 있습니다.");
    } catch (error) { setError(message(error)); }
    finally { pending.current = false; setBusy(false); setPassword(""); setConfirmation(""); }
  }
  const configured = status?.accounts?.some(row => row.id === actor?.id);
  return <section className="settings-card">
    <h2>이 PC에서만 업무 시작</h2>
    <p>이 PC에 보관된 고객·차팅·프로그램을 열 때 사용할 비밀번호를 정합니다. 현재 직원과 권한에 연결됩니다.</p>
    {status?.canSetUp && <form className="email-login-form" onSubmit={save}>
      <label>업무용 비밀번호<input type="password" autoComplete="new-password" minLength={8} maxLength={128} value={password}
        onChange={event => setPassword(event.target.value)} disabled={busy} required /></label>
      <label>비밀번호 다시 입력<input type="password" autoComplete="new-password" minLength={8} maxLength={128} value={confirmation}
        onChange={event => setConfirmation(event.target.value)} disabled={busy} required /></label>
      <button type="submit" className="primary-button" disabled={busy || password.length < 8 || password !== confirmation}>{configured ? "업무용 비밀번호 변경" : "이 PC의 업무 로그인 준비"}</button>
    </form>}
    {status && !status.canSetUp && <p>{configured ? "이 PC의 업무 로그인이 준비돼 있습니다." : "현재 계정을 온라인에서 한 번 확인한 뒤 준비할 수 있습니다."}</p>}
    {note && <p role="status">{note}</p>}
    {error && <p className="staff-login-error" role="alert">{error}</p>}
  </section>;
}
