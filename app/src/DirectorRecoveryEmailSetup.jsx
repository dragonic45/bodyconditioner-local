import { useEffect, useId, useRef, useState } from "react";
import { normalizePinInput } from "./staffIdentityUi.js";
import { directorRecoveryError } from "./DirectorPinRecovery.jsx";
import { AdministratorIdentityRecovery } from "./AdministratorIdentityRecovery.jsx";
import "./managerPinRecovery.css";

const recoverable = new Set(["HQ_ADMIN_CREDENTIAL_UNAVAILABLE", "HQ_AUTH_INVALID_CREDENTIALS"]);
const accountChanged = "매장이나 관리자 연결이 바뀌었습니다. 창을 닫고 본인 계정과 매장을 확인해 주세요.";
const setupRequired = "이 PC의 본사 연결 설정을 확인해 주세요. 기존 PIN으로 업무를 계속할 수 있습니다.";
const errorText = error => ({
  HQ_DIRECTORY_NOT_CONFIGURED: "중앙 서버 연결을 준비한 뒤 이메일을 등록할 수 있습니다. 지금은 업무를 계속해 주세요.",
  HQ_CONNECTION_RESTART_REQUIRED: "작업을 저장하고 ‘프로그램 전체 종료’ 후 다시 실행해 주세요. 새 본사 연결 설정이 적용됩니다.",
  HQ_CONNECTION_FAILED: "본사 서버와 연결이 끊겼습니다. 인터넷 연결을 확인한 뒤 등록 상태를 다시 확인해 주세요.",
  HQ_CONFIGURATION_INVALID: setupRequired,
  HQ_NOT_CONFIGURED: setupRequired,
  HQ_DIRECTORY_CONFIGURATION_REQUIRED: setupRequired,
  HQ_ADMIN_IDENTITY_CONFIGURATION_REQUIRED: setupRequired,
  HQ_ADMIN_IDENTITY_UNAVAILABLE: setupRequired,
  HQ_ADMIN_IDENTITY_BUSY: "본인확인이 진행 중입니다. 완료 후 등록 상태를 다시 확인해 주세요.",
  HQ_ADMIN_IDENTITY_PC_REQUIRED: "이 매장에 등록된 PC에서 관리자 본인으로 로그인해 주세요.",
  HQ_ADMIN_IDENTITY_LOCAL_LOGIN_REQUIRED: "매장관리자 본인의 업무 계정으로 다시 로그인해 주세요.",
  HQ_ADMIN_IDENTITY_BINDING_REQUIRED: "이 매장의 관리자 계정과 PC가 연결되지 않았습니다. 본사에 매장과 계정 연결을 요청해 주세요.",
  HQ_ADMIN_IDENTITY_BINDING_CHANGED: accountChanged,
  HQ_ADMIN_IDENTITY_TARGET_CHANGED: accountChanged,
  HQ_ADMIN_CREDENTIAL_BINDING_CHANGED: accountChanged,
  HQ_ADMIN_CREDENTIAL_UNAVAILABLE: "이 PC에 현재 관리자의 본사 연결 정보가 없습니다. 본인확인 후 연결을 복구해 주세요.",
  HQ_DIRECTORY_LOGIN_REQUIRED: "관리자 본인의 본사 연결을 다시 확인해 주세요.",
  HQ_AUTH_LOGIN_REQUIRED: "본사 연결 확인이 끝났습니다. 관리자 본인의 연결을 다시 확인해 주세요.",
  HQ_AUTH_INVALID_CREDENTIALS: "저장한 본사 연결 정보로 로그인할 수 없습니다. 본인확인 후 연결을 복구해 주세요.",
  HQ_AUTH_TRY_LATER: "로그인 시도가 많습니다. 잠시 뒤 다시 시도해 주세요.",
  HQ_DIRECTORY_SESSION_CHANGED: "중앙 계정이나 연결이 바뀌었습니다. 창을 닫고 다시 열어 주세요.",
  HQ_DIRECTORY_AUTHORIZATION_CHANGED: "중앙 계정의 권한이 바뀌었습니다. 창을 닫고 다시 확인해 주세요.",
  HQ_RECOVERY_EMAIL_RESPONSE_INVALID: "인증된 이메일을 확인하지 못했습니다. 새 주소를 등록하기 전에 로그인 상태를 다시 확인해 주세요.",
  HQ_AUTH_FORBIDDEN: accountChanged,
  HQ_DIRECTORY_FORBIDDEN: accountChanged,
  BENEFIT_SESSION_CHANGED: accountChanged,
  HQ_RECOVERY_EMAIL_INVALID: "이메일 주소를 다시 확인해 주세요.",
  HQ_RECOVERY_EMAIL_UNAVAILABLE: "이메일 발송 서비스가 아직 준비되지 않았습니다. 지금은 업무를 계속하고 나중에 등록해 주세요.",
  HQ_PIN_RECOVERY_LINK_REQUIRED: "관리자 본인 계정과 이 매장 PC의 연결을 먼저 완료해 주세요. 기존 PIN으로 업무를 계속할 수 있습니다.",
  HQ_PIN_RECOVERY_FORBIDDEN: "로그인한 매장관리자 본인의 중앙 계정인지 확인해 주세요.",
})[error?.code] ?? directorRecoveryError(error);

function wasDismissed(key) {
  try { return localStorage.getItem(key) === "dismissed"; } catch { return false; }
}

// This preference contains only a notice acknowledgement, never an email or credential.
export function DirectorRecoveryEmailSetup({ actor, api, preferenceKey, settingsVisible = false }) {
  const eligible = actor?.role === "director" && (actor.employmentState ?? "active") === "active" && !!api;
  const [dismissed, setDismissed] = useState(() => wasDismissed(preferenceKey));
  const [open, setOpen] = useState(false);
  function dismiss() {
    setDismissed(true);
    try { localStorage.setItem(preferenceKey, "dismissed"); } catch { /* Keep the in-memory choice if preferences are unavailable. */ }
  }
  if (!eligible) return null;
  return <>
    {(!dismissed || settingsVisible) && <section className="director-email-setup-card" aria-label="내 계정 관리 · PIN 복구 이메일">
      <div><span className="eyebrow">{settingsVisible ? "내 계정 관리" : "관리자 첫 사용 안내"} · {actor.name ?? actor.displayName}</span>
        <h2>{settingsVisible ? "PIN 복구 이메일" : "PIN을 잊어도 직접 복구할 수 있도록"}</h2>
        <p>매장 업무 계정에 인증한 이메일을 PIN 복구에도 사용합니다. 이미 인증했다면 다시 등록할 필요가 없습니다.</p></div>
      <div className="director-email-setup-actions"><button type="button" className="primary-button" onClick={() => setOpen(true)}>
        {settingsVisible ? "복구 이메일 확인·등록" : "복구 이메일 확인"}</button>
        {!dismissed && <button type="button" className="secondary-button" onClick={dismiss}>나중에 설정</button>}</div>
      {!dismissed && <small>지금 업무를 계속해도 됩니다. 나중에는 ‘화면·운영 설정’의 ‘내 계정 관리’에서 열 수 있습니다.</small>}
    </section>}
    {open && <DirectorRecoveryEmailDialog actor={actor} api={api} onClose={() => setOpen(false)} onVerified={dismiss} />}
  </>;
}

export function DirectorRecoveryEmailDialog({ actor, api, onClose, onVerified }) {
  const eligible = actor?.role === "director" && (actor.employmentState ?? "active") === "active" && !!api;
  const titleId = useId(), dialog = useRef(null), heading = useRef(null);
  const alive = useRef(0), working = useRef(false), apiRef = useRef(api), verifiedRef = useRef(onVerified);
  apiRef.current = api; verifiedRef.current = onVerified;
  const [connection, setConnection] = useState(null), [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [needsRecovery, setNeedsRecovery] = useState(false);
  const completedRecovery = useRef(false);
  const [challenge, setChallenge] = useState(null), [code, setCode] = useState("");
  const [now, setNow] = useState(Date.now);
  const scopeKey = JSON.stringify([actor?.id, actor?.authGrantId, actor?.authorizationVersion, api?.administratorIdentityScope, eligible]);
  const currentScope = useRef(scopeKey);
  if (currentScope.current !== scopeKey) { currentScope.current = scopeKey; alive.current++; working.current = false; }
  const protectedAction = api?.manageAdministratorIdentity;
  function accept(value) {
    setStatus(value);
    setChallenge(value.enrollmentChallenge ?? null); setCode("");
    if (value.verified && !value.enrollmentChallenge) verifiedRef.current?.();
  }
  async function reload(client, ticket, confirmedConnection = null) {
    const loaded = await client.load({ includeStores: false, confirmedConnection, ...(!confirmedConnection && { includeRecoveryContact: true }) });
    if (ticket !== alive.current) return;
    const code = loaded.connection?.code;
    if (!loaded.connection?.configured || (code && !["HQ_DIRECTORY_LOGIN_REQUIRED", "HQ_AUTH_LOGIN_REQUIRED"].includes(code))) {
      throw { code: code ?? "HQ_DIRECTORY_NOT_CONFIGURED" };
    }
    setConnection(loaded.connection); setStatus(null); setChallenge(null); setCode("");
    if (!loaded.connection.authenticated) return;
    if (loaded.connection.account?.role !== "director") throw { code: "HQ_PIN_RECOVERY_FORBIDDEN" };
    if (Object.hasOwn(loaded.connection, "loginRecoveryEmail")) {
      const maskedEmail = loaded.connection.loginRecoveryEmail;
      if (typeof maskedEmail !== "string" || maskedEmail.length > 254 || !/^[^\s@]\*{3}@[^\s@]+\.[^\s@]+$/.test(maskedEmail))
        throw { code: "HQ_RECOVERY_EMAIL_RESPONSE_INVALID" };
      // The signed login read is separate from an enrollment receipt. Never
      // derive this from a browser profile, recent-account list or input box.
      accept({ verified: true, source: "central-email", maskedEmail });
      return;
    }
    const value = await client.manage({ connection: loaded.connection, request: { action: "status" } });
    if (ticket === alive.current) accept(value);
  }
  async function work(task) {
    if (working.current || !eligible) return;
    const ticket = alive.current, client = apiRef.current;
    working.current = true; setBusy(true); setError(""); setNeedsRecovery(false);
    try { await task(client, ticket); }
    catch (failure) { if (ticket === alive.current) {
      setError(errorText(failure));
      const recover = recoverable.has(failure?.code);
      setNeedsRecovery(recover);
      if (task === reload || recover || ["HQ_DIRECTORY_LOGIN_REQUIRED", "HQ_AUTH_LOGIN_REQUIRED", "HQ_DIRECTORY_SESSION_CHANGED",
        "HQ_DIRECTORY_AUTHORIZATION_CHANGED", "HQ_PIN_RECOVERY_CHANGED", "HQ_PIN_RECOVERY_LINK_REQUIRED", "HQ_PIN_RECOVERY_FORBIDDEN",
        "HQ_ADMIN_IDENTITY_BINDING_REQUIRED", "HQ_ADMIN_IDENTITY_BINDING_CHANGED", "HQ_ADMIN_IDENTITY_TARGET_CHANGED",
        "HQ_ADMIN_CREDENTIAL_BINDING_CHANGED", "HQ_ADMIN_IDENTITY_LOCAL_LOGIN_REQUIRED", "HQ_ADMIN_IDENTITY_PC_REQUIRED",
        "HQ_CONNECTION_RESTART_REQUIRED", "HQ_ADMIN_IDENTITY_CONFIGURATION_REQUIRED", "HQ_ADMIN_IDENTITY_UNAVAILABLE"].includes(failure?.code)) {
        setConnection(null); setStatus(null); setChallenge(null); setCode("");
      }
      if (["HQ_RECOVERY_EMAIL_EXPIRED", "HQ_RECOVERY_EMAIL_CHANGED"].includes(failure?.code)) { setChallenge(null); setCode(""); }
    } }
    finally { if (ticket === alive.current) { working.current = false; setBusy(false); setNow(Date.now()); } }
  }
  useEffect(() => {
    alive.current++;
    if (!eligible) return;
    setConnection(null); setStatus(null); setChallenge(null); setCode(""); setBusy(false); setError("");
    const node = dialog.current, opener = document.activeElement;
    node.showModal(); heading.current?.focus();
    void work(reload);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => { alive.current++; working.current = false; clearInterval(timer); node.close(); if (opener?.isConnected) opener.focus(); };
  }, [scopeKey]);
  if (!eligible) return null;
  const loginRequired = connection?.configured && !connection.authenticated;
  const seconds = challenge ? Math.max(0, Math.ceil((challenge.expiresAt - now) / 1000)) : 0;
  function login() {
    void work(async (client, ticket) => {
      const result = await client.manageAdministratorIdentity({ action: "protected-login", staffId: actor.id });
      if (ticket !== alive.current) return;
      if (result?.ok !== true) throw { code: "HQ_DIRECTORY_LOGIN_REQUIRED" };
      await reload(client, ticket, result.connection?.authenticated === true ? result.connection : null);
    });
  }
  function enroll(event) {
    event.preventDefault();
    const form = event.currentTarget, data = new FormData(form);
    const request = { action: "email-enroll", staffId: actor.id, email: String(data.get("email") ?? "").trim() };
    void work(async (client, ticket) => {
      try {
        const result = await client.manageAdministratorIdentity(request);
        if (ticket !== alive.current) return;
        if (result?.ok !== true || !result.emailRecovery?.challengeId) throw { code: "HQ_PIN_RECOVERY_UNAVAILABLE" };
        setChallenge(result.emailRecovery); setCode("");
      } finally { request.email = ""; }
    });
  }
  function confirm(event) {
    event.preventDefault();
    const request = { action: "confirm", challengeId: challenge.challengeId, code };
    setCode("");
    void work(async (client, ticket) => {
      try { const value = await client.manage({ connection, request }); if (ticket === alive.current) accept(value); }
      finally { request.code = ""; }
    });
  }
  return <dialog ref={dialog} className="director-pin-dialog" aria-labelledby={titleId} onCancel={event => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault(); onClose();
  }}>
    <section className="manager-pin-recovery">
      <header><div><span className="eyebrow">내 계정 관리 · {actor.name ?? actor.displayName}</span>
        <h2 id={titleId} ref={heading} tabIndex={-1}>{status?.verified && !challenge ? "PIN 복구 이메일" : "복구 이메일 등록"}</h2></div>
        <button type="button" className="secondary-button compact" onClick={onClose}>닫기</button></header>
      {error && <p role="alert" className="staff-login-error">{error}</p>}
      {busy && <p role="status">확인 중…</p>}
      {needsRecovery && protectedAction ? <>
        <AdministratorIdentityRecovery onAction={protectedAction} purpose="reset_central_password" staffId={actor.id}
          targetLabel={actor.name ?? actor.displayName} scopeKey={scopeKey} triggerLabel="본사 연결 복구"
          onOpen={() => { completedRecovery.current = false; }}
          onCompleted={() => { completedRecovery.current = true; }}
          onClose={() => { if (completedRecovery.current) void work(reload); }} />
        <small>매장 PIN은 그대로 유지됩니다. 휴대전화 본인확인을 연결한 적이 없으면 본사에 연결 복구를 요청해 주세요.</small>
      </> : status?.verified && !challenge ? <div role="status"><h3>복구 이메일을 준비했습니다</h3><p>{status.maskedEmail}</p>
        {status.source === "central-email" && <p>현재 매장관리자의 중앙 계정에서 인증한 이메일을 사용합니다. 따로 PIN 복구 이메일을 등록할 필요가 없습니다.</p>}
        <p>PIN을 잊으면 이 이메일로 인증번호를 받아 새 PIN을 정할 수 있습니다.</p>
        <p>숫자 6자리 매장 PIN과 중앙 계정 비밀번호는 서로 다릅니다.</p>
        <button type="button" className="primary-button" onClick={onClose}>완료</button></div>
      : challenge ? <>
        <p><strong>{challenge.maskedEmail}</strong>로 받은 인증번호를 입력해 주세요.</p>
        <p role="status">{seconds > 0 ? `남은 시간 ${Math.floor(seconds / 60)}분 ${seconds % 60}초` : "인증 시간이 지났습니다. 새 인증번호를 받아 주세요."}</p>
        <form onSubmit={confirm}><label>인증번호<input autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
          disabled={busy || !seconds} onChange={event => setCode(normalizePinInput(event.target.value))} /></label>
          <button type="submit" className="primary-button" disabled={busy || !seconds || code.length !== 6}>이메일 확인 완료</button></form>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => { setChallenge(null); setCode(""); setError(""); }}>이메일 다시 입력·인증번호 받기</button>
      </> : status?.verified === false ? <>
        <p>본인이 계속 확인할 수 있는 이메일을 등록해 주세요. 프로그램이 보관한 본인 연결 정보를 확인합니다.</p>
        {!protectedAction && <p>이 PC의 본사 연결 정보가 준비된 뒤 등록할 수 있습니다. 창을 닫고 내 계정의 본인확인 연결이나 기존 본사 도움 경로를 확인해 주세요.</p>}
        <form onSubmit={enroll}><label>개인 이메일<input name="email" type="email" autoComplete="email" required maxLength={254} disabled={busy || !protectedAction} /></label>
          <small>인증번호 확인까지 마쳐야 복구 이메일로 사용할 수 있습니다.</small>
          <button type="submit" className="primary-button" disabled={busy || !protectedAction}>본인 연결 확인 · 인증번호 받기</button></form>
      </> : loginRequired ? <>
        <p>이 PC에서만 로그인한 경우 매장관리자 본인의 업무 계정으로 온라인 로그인하면 인증한 이메일을 확인할 수 있습니다.</p>
        <p>이 PC에 본사 연결 정보를 보관했다면 아래 버튼으로 확인하세요.</p>
        {!protectedAction && <p>이 PC의 본사 연결 준비가 필요합니다. 기존 PIN 업무는 계속 사용할 수 있습니다.</p>}
        <button type="button" className="primary-button" disabled={busy || !protectedAction} onClick={login}>내 본사 연결 확인</button>
      </> : !busy && !error && <p>연결 준비가 끝나면 다시 확인해 주세요. 이 창을 닫고 기존 PIN으로 업무를 계속할 수 있습니다.</p>}
      {(!status?.verified || challenge) && <div className="director-pin-status">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void work(reload)}>등록 상태 다시 확인</button>
        {connection?.authenticated && <button type="button" className="secondary-button" disabled={busy} onClick={() => void work(async (client, ticket) => {
          await client.authenticate({ mode: "logout" }); if (ticket !== alive.current) return;
          setChallenge(null); setCode(""); await reload(client, ticket);
        })}>본사 연결 다시 확인</button>}
      </div>}
    </section>
  </dialog>;
}
