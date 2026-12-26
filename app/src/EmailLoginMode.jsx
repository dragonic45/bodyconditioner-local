import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { getPairedEmailLoginStatus } from "./native/pairedHubClient.js";
import { centralLoginEmail } from "./domain/headquartersAuthentication.js";
import { PC_IN_USE_MESSAGE } from "./domain/accountLoginPresentation.js";
import { SocialLoginOptions } from "./SocialLoginOptions.jsx";

export function EmailLoginMode({ authenticateEmail, onAuthenticated, onEmailRejected, onIdentityEdit, disabled, sessionKey, onBusyChange, onInteractionChange, onStepChange, onOwnerLookupChange, emailFormRef,
  readStatus = getPairedEmailLoginStatus, socialApi, prepareSocialActor, mobile = false, onOpenStoreWorkspace, onConnected, showResume = true, initiallyExpanded = true, compact = false, accountEntry = false }) {
  const [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const [status, setStatus] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [socialStep, setSocialStep] = useState('entry');
  const [socialBusy, setSocialBusy] = useState(false), [emailExpanded, setEmailExpanded] = useState(initiallyExpanded);
  const gate = useRef(false), socialGate = useRef(false), socialCommit = useRef(false), generation = useRef(0);
  const emailInput = useRef(null), manualEmail = useRef(false);
  const addressBlurred = useRef(false);
  function editAddress(event) {
    const value = event.target.value;
    // An opt-in made before typing covers the initial address only.
    if (email && value !== email && (addressBlurred.current || password || !value || !value.startsWith(email))) {
      onIdentityEdit?.();
      addressBlurred.current = false;
    }
    manualEmail.current = true; setEmail(value); setPassword(""); setError("");
  }
  useImperativeHandle(emailFormRef, () => ({
    resetForSwitch() {
      manualEmail.current = true; addressBlurred.current = false;
      setEmail(''); setPassword(''); setError(''); setEmailExpanded(false);
    },
    openAfterRecovery() {
      if (disabled || gate.current || socialGate.current || socialCommit.current || socialStep !== 'entry') return false;
      manualEmail.current = true; addressBlurred.current = false;
      setEmail(''); setPassword(''); setError(''); setEmailExpanded(true);
      // Scroll only for the explicit return click. A later status response never moves focus.
      const field = emailInput.current, opener = document.activeElement;
      requestAnimationFrame(() => {
        if (field?.isConnected && !field.disabled && (document.activeElement === document.body || document.activeElement === opener))
          field.scrollIntoView({ block: 'center' });
      });
      return true;
    },
  }));
  const callbacks = useRef({}); callbacks.current = { onBusyChange, onInteractionChange, onStepChange };
  const publishActivity = () => {
    callbacks.current.onBusyChange?.(gate.current || socialCommit.current);
    callbacks.current.onInteractionChange?.(gate.current || socialGate.current);
  };
  const socialInteractionChanged = value => {
    socialGate.current = value; setSocialBusy(value); if (value) setPassword(''); publishActivity();
  };
  const socialBusyChanged = value => { socialCommit.current = value; publishActivity(); };
  const socialStepChanged = value => { setSocialStep(value); callbacks.current.onStepChange?.(value); };
  useEffect(() => {
    const ticket = ++generation.current; gate.current = false; manualEmail.current = false; addressBlurred.current = false; setBusy(false); publishActivity();
    setPassword(""); setError(""); setStatus(null);
    Promise.resolve(readStatus()).then(value => { if (ticket === generation.current) {
      setStatus(value);
      if (!manualEmail.current) setEmail(value.current ? value.current.email ?? "" : value.accounts?.[0]?.email ?? "");
    } }).catch(() => { if (ticket === generation.current) setError("이 기기의 계정 연결 상태를 확인하지 못했습니다. 잠시 후 다시 확인해주세요."); });
    return () => { generation.current += 1; callbacks.current.onBusyChange?.(false); callbacks.current.onInteractionChange?.(false); };
  }, [sessionKey, readStatus]);
  async function submit(event, resume = false) {
    event?.preventDefault(); if (disabled || gate.current || socialGate.current || !resume && (!centralLoginEmail(email) || !password)) return;
    gate.current = true; setBusy(true); publishActivity(); setError("");
    const ticket = generation.current, request = resume ? { resume: true } : { email: email.trim(), password };
    setPassword("");
    try {
      const actor = await authenticateEmail(request);
      if (ticket === generation.current && await onAuthenticated(actor) === false) {
        throw Object.assign(new Error('현재 계정의 업무 화면을 열지 못했습니다.'), { code: 'AUTH_RESULT_INVALID' });
      }
    }
    catch (failure) { if (ticket === generation.current) {
      onEmailRejected?.();
      const messages = {
        HQ_EMAIL_STAFF_LINK_REQUIRED: "이 이메일의 매장 소속과 현재 PC의 직원 연결을 확인해야 합니다. 기존 자료는 유지됩니다.",
        HQ_AUTH_INVALID_CREDENTIALS: "이메일과 비밀번호를 확인해주세요.",
        HQ_AUTH_LOGIN_REQUIRED: "로그인 유지시간이 끝났거나 비밀번호가 변경됐습니다. 다시 로그인해주세요.",
        HQ_EMAIL_SESSION_CHANGED: "저장된 로그인 상태를 사용할 수 없습니다. 이메일과 비밀번호로 다시 로그인해주세요.",
        HQ_AUTH_TRY_LATER: "로그인 시도가 많아 잠시 기다려야 합니다. 30초 뒤 다시 시도해주세요.",
        HQ_AUTH_PC_IN_USE: PC_IN_USE_MESSAGE,
        HQ_AUTH_BUSY: "이전 로그인 확인이 진행 중입니다. 잠시 기다려주세요.",
        HQ_MOBILE_PC_UPDATE_REQUIRED: "매장 PC를 최신 버전으로 업데이트한 뒤 다시 로그인해주세요. 휴대폰 기록은 유지됩니다.",
        HUB_UNREACHABLE: mobile ? "처음 로그인하거나 다른 계정으로 바꾸려면 매장 PC와 같은 Wi-Fi에 연결해주세요."
          : "이 PC의 차팅 서비스에 연결하지 못했습니다. 프로그램을 다시 열어 로그인해 주세요.",
        MOBILE_CENTRAL_SESSION_EXPIRED: "로그인 유지시간이 끝났습니다. 이메일 또는 간편로그인으로 다시 확인해주세요.",
        AUTH_RESULT_INVALID: "현재 계정의 업무 화면을 열지 못했습니다. 작성 내용은 유지됩니다. 다시 로그인해주세요.",
      };
      setError(resume && !status?.current?.email && ["HQ_AUTH_INVALID_CREDENTIALS", "HQ_AUTH_LOGIN_REQUIRED", "HQ_EMAIL_SESSION_CHANGED"].includes(failure.code)
        ? "저장된 간편로그인 상태를 사용할 수 없습니다. 위의 Google·네이버 버튼으로 다시 로그인해주세요."
        : messages[failure.code] ?? "중앙 계정에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해주세요.");
      if (resume) setStatus(value => value ? { ...value, current: null } : value);
    } } finally { request.password = ""; if (ticket === generation.current) { gate.current = false; setBusy(false); publishActivity(); } }
  }
  return <section className={`email-login-panel${compact ? " is-recent-compact" : ""}`} aria-label="로그인 방법">
    {showResume && status?.current && <div className="email-login-resume">
      <strong>{status.current.displayName || status.current.email || '간편로그인 계정'}</strong><span>{status.current.email || '간편로그인 계정'}</span>
      <button type="button" className="primary-button" disabled={disabled || busy || socialBusy} onClick={() => submit(null, true)}>현재 계정으로 이어서 사용</button>
      {mobile && <small>PC 연결이 끊겨도 작성할 수 있습니다. PC에 전달됐는지는 화면에 표시합니다.</small>}
    </div>}
    <SocialLoginOptions compact={compact} accountEntry={accountEntry} api={socialApi} onConnected={onConnected} onOpenStoreWorkspace={onOpenStoreWorkspace} onAuthenticated={async actor => onAuthenticated(prepareSocialActor ? await prepareSocialActor(actor) : actor)} onBusyChange={socialBusyChanged}
      onInteractionChange={socialInteractionChanged} onStepChange={socialStepChanged} onOwnerLookupChange={onOwnerLookupChange} disabled={disabled || busy} sessionKey={sessionKey} mobile={mobile} />
    <section className="email-login-method" aria-label={accountEntry&&!mobile?'이전 업무계정 이메일 로그인':'이메일·비밀번호 로그인'} hidden={accountEntry && socialStep !== 'entry'}>
      <header className="login-method-heading"><div><h2>{accountEntry&&!mobile?'이전 업무계정 이메일 로그인':'이메일 로그인'}</h2></div>
        <button type="button" className="email-login-toggle" aria-expanded={!socialBusy && emailExpanded} disabled={socialBusy}
          onClick={() => setEmailExpanded(value => !value)}>{emailExpanded && !socialBusy ? '접기' : '열기'}</button></header>
      {socialBusy && !(onOwnerLookupChange && socialStep === 'entry') &&
        <p className="email-login-paused">간편로그인 진행 중입니다. 취소하면 이메일 로그인을 사용할 수 있습니다.</p>}
      <div hidden={socialBusy || !emailExpanded}>
    <form onSubmit={submit} className="email-login-form">
      <label>이메일<input ref={emailInput} type="email" autoComplete="username" maxLength={254} list="remembered-pc-emails" value={email}
        disabled={disabled || busy || socialBusy} onBlur={() => { addressBlurred.current = !!email; }} onChange={editAddress} required /></label>
      <datalist id="remembered-pc-emails">{(status?.accounts ?? []).map(item => <option key={item.email} value={item.email}>{item.displayName}</option>)}</datalist>
      <label>비밀번호<input type="password" autoComplete="current-password" maxLength={128} value={password}
        disabled={disabled || busy || socialBusy} onChange={event => setPassword(event.target.value)} required /></label>
      <p>현재 계정은 설정한 8~24시간 동안 유지됩니다. 다른 계정은 해당 계정의 비밀번호 또는 연결된 간편로그인으로 확인합니다.</p>
      {error && <div className="staff-login-error" role="alert">{error}</div>}
      <button className="primary-button" disabled={disabled || busy || socialBusy || !centralLoginEmail(email) || !password}>{busy ? "로그인 확인 중…" : accountEntry&&!mobile ? "이전 업무계정으로 로그인" : "이메일로 로그인"}</button>
    </form>
      </div>
    </section>
  </section>;
}
