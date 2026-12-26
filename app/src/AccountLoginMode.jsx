import { useEffect, useId, useRef, useState } from "react";
import { directoryLogin } from "./domain/headquartersDirectory.js";
import { getRetryCountdownSeconds, getStaffAuthErrorMessage, normalizePinInput } from "./staffIdentityUi.js";
import { getStaffWorkRole, isMasterHeadquartersActor, isMasterStoreActor } from "./domain/masterStoreAccess.js";
import { AdministratorIdentityRecovery } from "./AdministratorIdentityRecovery.jsx";
import "./accountLoginMode.css";

export function LoginMethodTabs({ mode = "staff", onChange, disabled = false }) {
  return <div className="account-login-methods" role="group" aria-label="로그인 방식">
    <button type="button" aria-pressed={mode === "staff"} disabled={disabled} onClick={() => onChange?.("staff")}>직원 선택</button>
    <button type="button" aria-label="본사 마스터 계정명 입력" aria-pressed={mode === "account"} disabled={disabled} onClick={() => onChange?.("account")}>본사 마스터</button>
  </div>;
}

const verifiedActor = (actor, headquarters) => !!actor && actor.authenticated === true
  && [actor.id, actor.storeId, actor.authGrantId].every(value => typeof value === "string" && value.length > 0)
  && (headquarters ? isMasterHeadquartersActor(actor) : actor.role === "hq" ? isMasterStoreActor(actor)
    : ["director", "therapist"].includes(actor.role) && getStaffWorkRole(actor) === actor.role);

function accountErrorText(error, now) {
  const code = error?.code ?? "";
  if (["PIN_INVALID", "INVALID_PIN", "ACCOUNT_NOT_FOUND", "ACCOUNT_LOGIN_INVALID", "HQ_AUTH_INVALID_CREDENTIALS"].includes(code)) {
    return "계정명 또는 PIN이 맞지 않습니다. 표시 이름이 아닌 등록된 계정명과 6자리 PIN을 확인해주세요.";
  }
  if (["PIN_LOCKED", "PIN_RATE_LIMITED"].includes(code)) return getStaffAuthErrorMessage(error, now);
  if (/AUTH_CANCELLED|AUTH_SUPERSEDED|AUTH_SESSION_SUPERSEDED|SESSION_CHANGED|SCOPE_CHANGED/.test(code)) return "로그인 중 기기 또는 매장 상태가 바뀌었습니다. 현재 화면에서 계정명과 PIN을 다시 입력해주세요.";
  if (/STAFF_INACTIVE|ACCOUNT_INACTIVE|ROLE_NOT_ALLOWED|SCOPE_DENIED|FORBIDDEN/.test(code)) return "이 계정으로 현재 매장에 로그인할 수 없습니다. 계정의 재직 상태와 매장 권한을 확인해주세요.";
  if (/HUB_UNREACHABLE|HUB_START_FAILED|HUB_READINESS_TIMEOUT|CONNECTION|NETWORK|UNAVAILABLE/.test(code)) return "연결을 확인하지 못해 로그인을 마치지 못했습니다. PC와 본사 연결을 확인한 뒤 다시 시도해주세요.";
  return "계정 로그인을 확인하지 못했습니다. 계정명과 PIN을 확인한 뒤 다시 시도해주세요.";
}

// Credentials exist only in this mounted form and the explicit authentication call.
// The caller must return the verified actor; a roster entry is never a substitute.
export function AccountLoginMode({ authenticateAccount, onAuthenticated, onChooseStaff, onBusyChange,
  manageAdministratorIdentity = null, administratorIdentityScope = "",
  registeredPc = false, active = true, disabled = false, sessionKey = "", headquarters = false }) {
  const id = useId(), accountInput = useRef(null), pinInput = useRef(null);
  const [loginName, setLoginName] = useState(""), [pin, setPin] = useState("");
  const [error, setError] = useState(null), [busy, setBusy] = useState(false), [now, setNow] = useState(() => new Date());
  const mounted = useRef(false), operation = useRef(null), busyCallback = useRef(onBusyChange);
  const authCallback = useRef(authenticateAccount), handoffCallback = useRef(onAuthenticated);
  busyCallback.current = onBusyChange; authCallback.current = authenticateAccount; handoffCallback.current = onAuthenticated;
  const boundary = JSON.stringify([sessionKey, active, disabled]), identity = useRef(null);
  if (identity.current?.key !== boundary) identity.current = { key: boundary };
  const lockedSeconds = getRetryCountdownSeconds(error?.lockedUntil ?? error?.details?.lockedUntil, now);
  const blocked = disabled || !active || busy || lockedSeconds > 0;
  const canSubmit = !blocked && typeof authenticateAccount === "function" && directoryLogin(loginName.trim()) && /^\d{6}$/.test(pin);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; operation.current = null; busyCallback.current?.(false); };
  }, []);
  useEffect(() => {
    operation.current = null; setLoginName(""); setPin(""); setError(null); setBusy(false); busyCallback.current?.(false);
    if (active && !disabled) accountInput.current?.focus({ preventScroll: true });
  }, [sessionKey, active, disabled]);
  useEffect(() => {
    if (!lockedSeconds) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [lockedSeconds]);

  async function submit(event) {
    event.preventDefault();
    if (!canSubmit || operation.current) return;
    const currentIdentity = identity.current, request = { loginName: loginName.trim(), pin, mode: "online" };
    const token = {}; operation.current = token; setBusy(true); busyCallback.current?.(true); setError(null); setPin("");
    const current = () => mounted.current && identity.current === currentIdentity && operation.current === token;
    try {
      const actor = await authCallback.current(request);
      if (!current()) return;
      if (!verifiedActor(actor, headquarters)) throw Object.assign(new Error("ACCOUNT_LOGIN_INVALID_RESPONSE"), { code: "ACCOUNT_LOGIN_INVALID_RESPONSE" });
      const handedOff = await handoffCallback.current?.(actor);
      if (!current()) return;
      if (handedOff === false) throw Object.assign(new Error("ACCOUNT_LOGIN_HANDOFF_FAILED"), { code: "ACCOUNT_LOGIN_HANDOFF_FAILED" });
      setLoginName("");
    } catch (failure) {
      if (!current()) return;
      setNow(new Date());
      setError({ code: failure?.code ?? "ACCOUNT_LOGIN_FAILED", lockedUntil: failure?.lockedUntil ?? failure?.details?.lockedUntil ?? null });
      pinInput.current?.focus({ preventScroll: true });
    } finally {
      request.pin = "";
      if (operation.current === token) {
        operation.current = null;
        if (mounted.current) { setBusy(false); busyCallback.current?.(false); }
      }
    }
  }

  if (!active) return null;
  const recovery = <>
      {!headquarters && onChooseStaff && <div className="account-login-recovery"><p>매장 직원의 PIN을 잊었다면 직원 선택에서 본인을 선택해주세요. 관리자는 본인확인·이메일로, 관리사는 매장관리자 승인으로 복구합니다.</p>
        <button type="button" disabled={blocked} onClick={onChooseStaff}>직원 선택에서 PIN 복구</button></div>}
      {manageAdministratorIdentity && <div className="account-login-recovery">
        <AdministratorIdentityRecovery onAction={manageAdministratorIdentity} purpose="find_login" triggerLabel="아이디 찾기"
          scopeKey={JSON.stringify([administratorIdentityScope, sessionKey])} disabled={blocked} onOpen={() => setPin("")} />
        <AdministratorIdentityRecovery onAction={manageAdministratorIdentity} purpose="reset_master_pin" triggerLabel="본사 마스터 PIN 복구"
          scopeKey={JSON.stringify([administratorIdentityScope, sessionKey])} disabled={blocked} onOpen={() => setPin("")} />
      </div>}
  </>;
  return <section className="staff-login-form account-login-form" aria-label="본사 마스터 계정명 입력 로그인">
    <div className="staff-login-selection account-login-explainer">
      {registeredPc ? <>
        <p>본사 계정명과 공통 6자리 PIN을 입력하세요. <strong>표시 이름과 계정명은 다릅니다.</strong></p>
        {!headquarters && <p>이 매장에서 한 작업은 본사 마스터 계정으로 기록됩니다.</p>}
      </> : <>
        <h2>본사 마스터 계정으로 시작</h2>
        <p>지정된 본사 마스터의 계정명과 공통 6자리 PIN을 입력하세요. 직원 명단에 보이는 <strong>표시 이름과 계정명은 다릅니다.</strong></p>
        <p>일반 매장 직원과 이 PC의 로컬 운영자는 ‘직원 선택’에서 본인의 PIN으로 로그인합니다. 중앙 연결용 비밀번호를 입력하는 화면은 아닙니다.</p>
        <div className="account-login-master-note"><strong>본사 마스터</strong><p>{headquarters ? "매장 PC에서 사용하는 것과 같은 본사 계정명·PIN으로 로그인합니다." : "본사 앱과 같은 계정명·PIN을 사용합니다. 이 매장에서 한 작업은 본사 마스터 계정으로 기록됩니다."}</p></div>
        {recovery}
      </>}
    </div>
    <form className="staff-login-unlock account-login-credentials" onSubmit={submit} autoComplete="off" aria-busy={busy}>
      <label className="account-login-name-field" htmlFor={`${id}-name`}><span>계정명</span>
        <input id={`${id}-name`} ref={accountInput} name="loginName" type="text" inputMode="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          maxLength={64} value={loginName} placeholder="등록한 계정명 입력" disabled={blocked} aria-describedby={`${id}-name-help`}
          onChange={event => { setLoginName(event.target.value); setPin(""); setError(null); }} />
      </label>
      <p id={`${id}-name-help`} className="account-login-field-hint">로그인에 사용하는 계정명을 입력하세요.</p>
      <label className="staff-pin-field" htmlFor={`${id}-pin`}><span>6자리 PIN</span>
        <input id={`${id}-pin`} ref={pinInput} name="accountPin" type="password" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="one-time-code"
          value={pin} placeholder="••••••" disabled={blocked} onChange={event => { setPin(normalizePinInput(event.target.value)); setError(null); }} />
      </label>
      <p className="account-login-field-hint">Enter로 로그인 · PIN은 저장하지 않습니다.</p>
      {error && <p className="staff-login-error" role="alert">{accountErrorText(error, now)}</p>}
      {lockedSeconds > 0 && <p className="staff-login-countdown" role="status">{lockedSeconds}초 후 다시 시도할 수 있습니다.</p>}
      <button type="submit" className="primary-button staff-login-submit" disabled={!canSubmit}>{busy ? "계정 확인 중…" : "계정으로 로그인"}</button>
    </form>
    {registeredPc && recovery}
  </section>;
}
