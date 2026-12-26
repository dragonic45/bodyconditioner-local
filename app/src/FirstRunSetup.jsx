import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Archive, Storefront, Plus } from '@phosphor-icons/react';
import { getOperatorConnectionMessage } from "./operatorConnectionHelp.js";
import "./firstRunSetup.css";
import './firstRunCommonAccount.css';
import { APP_EDITION, PUBLIC_DISTRIBUTION, STORE_DEVELOPMENT_DISTRIBUTION } from "./domain/appEdition.js";
import { ClinicArchivePanel } from "./ClinicArchivePanel.jsx";
import { createFirstRunArchiveApi } from "./storage/clinicArchiveWorkspace.js";
import { StoreSelfRegistration } from "./StoreSelfRegistration.jsx";
import { CentralEmailEntry } from "./CentralEmailEntry.jsx";
import { SocialLoginOptions } from "./SocialLoginOptions.jsx";
import { desktopStoreWorkspace } from './StoreWorkspaceChooser.jsx';

async function nativeRequest(action, input) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke("desktop_first_run", { action, input });
}

// Only the local first-owner-status query can be retried. An unknown
// response, storage error, permission refusal or sign-in action cannot.
function pcReadinessDelay(error) {
  if (error?.code === 'DESKTOP_BRIDGE_READ_FAILED') return '126';
  if (error?.code === 'HUB_READINESS_TIMEOUT' || error?.code === 'HUB_RESPONSE_UNCONFIRMED') return '127';
  if (error?.code === 'DESKTOP_BRIDGE_UNAVAILABLE' &&
      ['DESKTOP_BRIDGE_CONNECT_TIMEOUT', 'DESKTOP_BRIDGE_CONNECT_REFUSED'].includes(error.reasonCode)) return '128';
  return null;
}

export function FirstRunSetup({ ready, hasRoster = false, onAvailability, onConfigured, onBusyChange, onRequestHostExit, onAuthenticated,api: firstRunApi=nativeRequest }) {
  const headquarters = APP_EDITION === "headquarters";
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [connectionReady, setConnectionReady] = useState(null);
  const [pendingRequests, setPendingRequests] = useState(0);
  const request = useCallback(async (action, input) => {
    setPendingRequests(count => count + 1);
    try { return await firstRunApi(action, input); }
    finally { setPendingRequests(count => count - 1); }
  }, [firstRunApi]);
  const emailRequest = useCallback((action, input = {}) => request("email-entry", { action, ...input }), [request]);
  const socialRequest = useCallback((action, input = {}) => firstRunApi(action === 'resume-entry' ? 'social-login' : 'social-entry', { action, ...input }), [firstRunApi]);
  const openSiteSignup = useCallback(() => firstRunApi('pc-site-signup', {}), [firstRunApi]);
  const [purpose, setPurpose] = useState(null);
  const [socialBusy, setSocialBusy] = useState(false), [socialInteraction, setSocialInteraction] = useState(false);
  const registrationRequest = useCallback((action, input = {}) => request("self-registration", { action, ...input }), [request]);
  const inFlight = useRef(false);
  const statusRequest = useRef(0);
  const [rechecking, setRechecking] = useState(false);
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [existingConnection, setExistingConnection] = useState(false);
  const [mode, setMode] = useState("choose"), [restoreBusy, setRestoreBusy] = useState(false), [restoreScheduled, setRestoreScheduled] = useState(false);
  const working = busy || restoreBusy || pendingRequests > 0 || socialBusy || rechecking;
  useEffect(() => { onBusyChange?.(working); }, [working, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const archiveApi = useRef(null);
  if (!archiveApi.current) archiveApi.current = createFirstRunArchiveApi(request, APP_EDITION, () => setRestoreScheduled(true));
  useEffect(() => () => { void archiveApi.current?.dispose(); }, []);
  const callback = useRef(onConfigured);
  callback.current = onConfigured;
  const signupAvailable = status?.selfRegistration?.enabled === true;
  const emailAvailable = status?.emailEntry?.enabled === true;
  const socialAvailable = status?.socialEntry?.enabled === true;
  const registrationPending = status?.selfRegistration?.pending === true || status?.emailEntry?.pending === true;
  const signInPending = status?.socialEntry?.pending === true;
  const signupPending = registrationPending || signInPending;
  const directPc = STORE_DEVELOPMENT_DISTRIBUTION && /Windows/i.test(globalThis.navigator?.userAgent);
  const direct = directPc && mode === 'choose' && socialAvailable && !signupPending && !hasRoster;
  // The persisted sign-in can belong to either route. Only restore the existing
  // transaction here. Creating a PIN or importing a backup stays blocked.
  const resumeSignIn = signInPending && socialAvailable && !registrationPending;
  const setup = useRef(null);
  const previousMode = useRef(mode);
  useLayoutEffect(() => {
    const previous = previousMode.current;
    // Returning remounts provider discovery. Wait for its temporary controls to
    // settle before restoring focus to a real button inside the disclosure.
    if (direct && previous !== mode && (socialInteraction || working ||
      setup.current?.querySelector('.social-login-provider-status[role="status"]'))) return;
    previousMode.current = mode;
    if (headquarters || previous === mode || !setup.current) return;
    // A switch inside an active sign-in keeps the child and its own focus.
    if (mode !== 'choose' && setup.current.contains(document.activeElement)) return;
    const trigger = mode === 'choose' && setup.current.querySelector(`[data-start-route~="${previous}"]:not(:disabled)`);
    if (direct && trigger) {
      const group = trigger.closest('details');
      if (group) group.open = true;
    }
    (trigger || setup.current.querySelector('h2') || setup.current).focus();
  }, [mode, headquarters, direct, socialInteraction, working]);
  async function load(onLocalDelay) {
    const requestId = ++statusRequest.current;
    if (!status) setError(null);
    try {
      const next = await request("status");
      if (statusRequest.current !== requestId) return;
      if (next.requiredRole !== (headquarters ? "hq" : "director")) throw { code: "EDITION_MISMATCH" };
      const needsSetup = next.available === true || next.recoveryPending === true;
      setStatus(next); setError(null);
      onAvailability(needsSetup ? true : headquarters || next.configured === true ? false : null);
    } catch (next) {
      if (statusRequest.current !== requestId) return;
      if (!status && directPc && typeof onLocalDelay === 'function' && pcReadinessDelay(next)) {
        onLocalDelay(requestId);
      } else setError(next);
    }
  }
  const emailSignupOpen = mode === "email-signup";
  useEffect(() => {
    // Keep the signup receipt until the new administrator chooses to continue.
    let retry;
    setRechecking(false);
    if (ready && !emailSignupOpen) void load(requestId => {
      setRechecking(true);
      retry = window.setTimeout(() => {
        if (statusRequest.current !== requestId) return;
        setRechecking(false);
        void load();
      }, 800);
    });
    return () => { window.clearTimeout(retry); statusRequest.current += 1; };
  }, [ready, hasRoster, emailSignupOpen]);
  async function create(event) {
    event.preventDefault();
    if (!status?.available || inFlight.current || !name.trim() || !/^\d{6}$/.test(pin) || pin !== confirmation || !confirmed) return;
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const result = await request("create", { displayName: name.trim(), pin });
      if (result.created !== true) throw { code: "FIRST_OWNER_CREATE_FAILED" };
      setPin(""); setConfirmation(""); setConfirmed(false);
      await load();
      await callback.current?.();
    } catch (next) {
      setError(next);
      if (next?.code === "FIRST_OWNER_ALREADY_CONFIGURED") await load();
    } finally { inFlight.current = false; setBusy(false); }
  }
  if (connectionReady) return <section className="first-run-setup" aria-label="기존 매장 PC 연결 완료">
    <h2>매장 연결을 마쳤습니다</h2>
    {connectionReady.selectedAccount && <p>{connectionReady.selectedAccount.storeName} · {connectionReady.selectedAccount.displayName}</p>}
    <p>프로그램을 다시 열면 이 업무 공간에서 기존 계정으로 로그인할 수 있습니다. 다른 업무 공간의 자료는 그대로 보관됩니다.</p>
    {typeof onRequestHostExit === 'function' ? <button type="button" className="primary-button" disabled={busy} onClick={async () => {
      if (inFlight.current) return; inFlight.current = true; setBusy(true); setError(null);
      try { await desktopStoreWorkspace('prepare-reopen'); await onRequestHostExit(); }
      catch (failure) { setError(failure); }
      finally { inFlight.current = false; setBusy(false); }
    }}>프로그램 다시 열기</button> : <p>프로그램 전체 종료 후 기존 바로가기로 다시 실행해주세요.</p>}
    {error && <p role="alert">프로그램을 다시 열 준비를 마치지 못했습니다. 연결한 매장과 기존 자료는 유지됩니다. 다시 시도해주세요.</p>}
  </section>;
  if (status?.configured) return null;
  if (restoreScheduled || status?.recoveryPending) return <section className="first-run-setup" aria-label="PC 교체 복구 준비 완료">
    <h2>기존 자료로 시작할 준비가 됐습니다</h2><p>프로그램의 모든 창을 종료한 뒤 다시 실행해주세요. 보관 파일에 있던 관리자 PIN으로 확인하면 됩니다.</p>
    <p>이전 PC는 종료한 상태로 두세요. 원본은 삭제하지 않았으며 확인 전에는 휴대폰과 연결하지 않습니다.</p>
  </section>;
  const openInvite = () => { setExistingConnection(true); setMode("local"); };
  const openLocalSetup = () => { setExistingConnection(false); setMode("local"); };
  const pcSetupBlocked = signupPending || socialInteraction || working;
  const inviteChoice = <button type="button" className="secondary-button" disabled={pcSetupBlocked} onClick={openInvite}>
    <strong>{headquarters ? "기존 본사 초대로 이 PC 연결" : "등록 초대로 이 PC 추가"}</strong>
    <span>{headquarters ? "이 PC의 PIN을 준비한 뒤 등록 초대를 확인합니다." : "본사에서 PC 등록 초대를 받은 원장님만 사용하세요. 직원은 원장님께 소속 등록을 요청하세요."}</span>
  </button>;
  const localPinChoice = <button type="button" className="secondary-button" disabled={pcSetupBlocked} onClick={openLocalSetup}>
    <strong>이 PC의 운영자·PIN 준비</strong>
    <span>이 PC에서 사용할 운영자와 6자리 PIN을 만듭니다.</span>
  </button>;
  const restorePcChoice = <div className="first-run-choice">
    <button type="button" data-start-route="restore" className="secondary-button" disabled={!status?.recoveryAvailable || pcSetupBlocked} onClick={() => setMode("restore")}
      aria-labelledby={direct ? 'first-run-restore-title' : undefined} aria-describedby={direct ? 'first-run-restore-needs' : undefined}>
      {direct ? <>
        <Archive size={19} aria-hidden="true" />
        <strong id="first-run-restore-title">이전 PC 자료 가져오기</strong>
        <ArrowRight size={17} aria-hidden="true" />
        <span id="first-run-restore-needs">보관 파일과 보관 비밀번호가 필요합니다.</span>
      </> : <>
        <strong>{headquarters ? "기존 PC 교체 · 보관 파일 가져오기" : "이전 PC 자료 가져오기"}</strong>
        <span>{headquarters ? "기존 본사 PC의 계정과 기록을 복원합니다." : "이전 PC의 보관 파일과 보관 비밀번호를 사용합니다."}</span>
      </>}
    </button>
    {!status?.recoveryAvailable && <p>현재 이 PC의 보관 파일 복원 준비를 확인하지 못했습니다. PC 준비를 다시 확인해 주세요.</p>}
  </div>;
  const checking = !headquarters && (!status || status.available !== true && status.configured !== true && status.recoveryPending !== true
    || directPc && mode === 'choose' && (error || !ready || status?.recoveryInProgress));
  const readinessIssue = directPc && !status && pcReadinessDelay(error);
  if (checking) return <section className="first-run-setup" aria-label="이 PC의 매장 등록 확인">
    <h2>이 PC의 매장 등록 확인</h2>
    {rechecking ? <p role="status">PC 연결을 준비하고 있습니다. 저장된 로그인 상태를 다시 확인합니다.</p>
      : error || status ? <div role="alert"><p>{readinessIssue
      ? `이 PC에서 로그인 준비 상태를 확인하지 못했습니다. ‘PC 준비 다시 확인’을 눌러 주세요. 같은 문제가 계속되면 문제번호 ${readinessIssue}을 알려 주세요.`
      : error
      ? getOperatorConnectionMessage(error, { context: "setup", platform: "windows" })
      : "이 PC의 매장 등록 결과를 아직 확인하지 못했습니다."}</p>
      <button type="button" className="secondary-button" disabled={!ready || working} onClick={load}>PC 준비 다시 확인</button></div>
      : <p role="status">이 PC의 매장 등록 상태를 확인하고 있습니다.</p>}
  </section>;
  const resuming = mode === "resume";
  const storeEntry = direct || mode === "start" || mode === "existing" || resuming;
  const newStore = direct ? purpose === 'new-store' : mode === "start";
  const entryTitle = resuming ? "하던 로그인 이어가기" : newStore ? "새 매장 시작" : "기존 매장 연결";
  const setupTitle = headquarters ? "새 본사 PC 준비" : direct ? socialInteraction ? "로그인" : "매장 PC 첫 설정" : storeEntry ? entryTitle
    : directPc && signInPending ? "로그인 이어가기" : "새 매장 PC 준비";
  const accountRecovery = emailAvailable && !pcSetupBlocked && <>
    <p>이전에 이메일로 만든 업무계정에 사용하세요. 사이트 비밀번호는 사이트 로그인 화면에서, 직원 PIN은 등록한 PC에서 복구하세요.</p>
    <div className="first-run-choices">
      <button type="button" data-start-route={direct ? 'email-find' : undefined} className="secondary-button" onClick={() => setMode('email-find')}>가입 계정 찾기</button>
      <button type="button" data-start-route={direct ? 'email-recover' : undefined} className="secondary-button" onClick={() => setMode('email-recover')}>업무계정 비밀번호 재설정</button>
    </div>
  </>;
  const accountHelp = accountRecovery && <details className="first-run-account-help">
    <summary data-start-route="email-find email-recover">업무계정 찾기 · 비밀번호 재설정</summary>
    {accountRecovery}
  </details>;
  return <section ref={setup} tabIndex={-1} className={headquarters ? "first-run-setup"
    : `first-run-setup first-run-store${directPc ? ' first-run-access' : ''}${direct ? ' first-run-direct' : ''}`} aria-label={setupTitle}>
    {(headquarters || mode === 'choose') && <h2 tabIndex={-1}>{setupTitle}</h2>}
    {!headquarters && mode === 'restore' && <h2 tabIndex={-1}>이전 PC 자료 가져오기</h2>}
    {status?.available && mode === "choose" && !direct ? <>
      {headquarters ? <>
        <p>이 PC의 PIN 준비와 본사 서버의 접근 승인은 각각 진행합니다.</p>
        <details className="first-run-other-options" open><summary>기존 본사 준비 방법</summary>
          <div className="first-run-choices">{inviteChoice}{restorePcChoice}{localPinChoice}</div>
        </details>
        <p>본사 서버에 접근하려면 기존 본사 계정과 승인된 PC가 필요합니다.</p>
        <button type="button" className="secondary-button" disabled={working} onClick={load}>PC 준비 다시 확인</button>
      </> : signInPending ? <>
        {resumeSignIn ? <>
          <p role="status">이 PC에서 진행 중인 로그인이 있습니다. 마지막으로 확인한 단계부터 이어가세요.</p>
          <button type="button" data-start-route="resume" className="primary-button first-run-resume" disabled={working} onClick={() => setMode('resume')}>하던 로그인 이어가기</button>
        </> : <div role="alert">
          <p>진행 중인 로그인 상태를 확인할 수 없습니다. 새로 시작하기 전에 이 PC의 상태를 다시 확인하세요.</p>
          {!error && <button type="button" className="secondary-button" disabled={working} onClick={load}>PC 준비 다시 확인</button>}
        </div>}
      </> : <>
        {registrationPending && <p role="status">‘새 매장 시작’에서 진행 중인 가입을 이어가세요.</p>}
        <div className="first-run-choices first-run-entry-choices" role="group" aria-label="차팅 시작 방법">
          <button type="button" className="secondary-button" data-start-route="start email-signup new" disabled={working || socialInteraction} onClick={() => setMode("start")}>
            <strong>새 매장 시작</strong><span>처음 여는 매장과 원장 계정을 등록합니다.</span>
          </button>
          <button type="button" className="secondary-button" data-start-route="existing" disabled={pcSetupBlocked} onClick={() => setMode("existing")}>
            <strong>기존 매장 연결</strong><span>이미 등록한 매장에서 이 PC도 사용합니다.</span>
          </button>
          {restorePcChoice}
        </div>
        {accountHelp}
        {!status.recoveryAvailable && !error && <button type="button" className="secondary-button" disabled={working} onClick={load}>PC 준비 다시 확인</button>}
      </>}
    </> : status?.available && !headquarters && storeEntry ? <>
      {!direct && <div className="first-run-navigation">
        <h2 tabIndex={-1}>{entryTitle}</h2>
        <button type="button" className="secondary-button first-run-back" disabled={working || socialInteraction} onClick={async () => {
          if (signInPending) await load();
          setMode("choose");
        }}>처음 선택으로</button>
      </div>}
      {socialAvailable && !registrationPending && <div className="first-run-common-account">
        {!direct && <p hidden={socialInteraction || resuming}>{newStore
          ? "처음이라도 등록된 매장이 있는지 먼저 확인합니다."
          : "로그인한 뒤 이름·매장·역할을 확인하세요. 다른 PC의 자료는 자동으로 복사되지 않습니다."}</p>}
        <SocialLoginOptions entry accountEntry entryPurpose={direct ? purpose ?? 'resume' : resuming ? 'resume' : newStore ? 'new-store' : 'existing-store'}
          key={directPc && signInPending ? 'saved-sign-in' : 'entry'}
          onResumeCancelled={directPc && signInPending ? async () => {
            // Re-read PC state before offering any new sign-in or recovery.
            await load();
            setPurpose(null);
            setMode('choose');
          } : undefined}
          api={socialRequest} onSiteSignup={direct ? openSiteSignup : undefined}
          disabled={direct && pendingRequests > 0}
          onBusyChange={setSocialBusy} onInteractionChange={setSocialInteraction}
          onChooseEntryPurpose={direct ? setPurpose : purpose => setMode(purpose === 'new-store' ? 'start' : 'existing')}
          onAlternativeEntry={resuming || direct && !purpose ? undefined : newStore ? emailAvailable ? () => setMode('email-signup') : undefined : openInvite}
          onAuthenticated={async actor => {
            const accepted = await onAuthenticated?.(actor);
            if (accepted === false) return false;
            await callback.current?.();
            return accepted;
          }}
          onConnected={value => { if (value.restartRequired) setConnectionReady(value); }} />
      </div>}
      {direct && !socialInteraction && <>
        <div className="first-run-purposes" role="group" aria-label="매장 선택">
          <p aria-live="polite">{newStore ? "로그인 후 등록된 매장을 먼저 확인합니다."
            : purpose ? "이전 PC의 자료는 따로 가져와야 합니다." : "매장 연결은 로그인 후에도 선택할 수 있습니다."}</p>
          <button type="button" aria-pressed={newStore} disabled={pcSetupBlocked}
            onClick={() => setPurpose(newStore ? null : 'new-store')}><Plus size={18} aria-hidden="true"/>새 매장 시작</button>
          <button type="button" aria-pressed={purpose === 'existing-store'} disabled={pcSetupBlocked}
            onClick={() => setPurpose(purpose === 'existing-store' ? null : 'existing-store')}><Storefront size={18} aria-hidden="true"/>기존 매장 연결</button>
        </div>
        <div className="first-run-choices">{restorePcChoice}</div>
      </>}
      {mode === 'existing' && !socialInteraction && !signInPending && <div className="first-run-choices">{inviteChoice}</div>}
      {(newStore || direct) && !socialInteraction && !signInPending && <details className="first-run-other-options" open={!socialAvailable || registrationPending || undefined}>
        <summary data-start-route={direct ? 'email-signup new local' : undefined}>{direct ? '다른 방법 및 계정 찾기' : '다른 가입·로그인 방법'}</summary>
        {direct && <>
          <p><strong>공용 PC 사용 안내</strong> · 사용 후 프로그램과 브라우저의 사이트·Google·네이버 계정에서 모두 로그아웃하세요.</p>
          {accountRecovery && <div className="first-run-recovery"><strong>업무계정 찾기 · 비밀번호 재설정</strong>{accountRecovery}</div>}
        </>}
        <div className="first-run-choices">
        {direct && inviteChoice}
        {emailAvailable && <button type="button" className="secondary-button" disabled={working || status.selfRegistration?.pending === true} onClick={() => setMode('email-signup')}>
          <strong>이메일로 새 매장 가입</strong><span>{status.emailEntry?.pending
            ? "진행 중인 업무 이메일 요청을 확인하고 이어갑니다."
            : "사이트 회원가입과 별도로 업무계정을 만들어 이 PC를 연결하고 직원 PIN을 설정합니다."}</span></button>}
        <div className="first-run-choice">
          <button type="button" className="secondary-button" disabled={working || !signupAvailable || status.emailEntry?.pending === true} aria-describedby="first-run-signup-status" onClick={() => setMode("new")}><strong>새 중앙 매장 가입</strong><span>휴대전화 본인확인 → 중앙 매장·관리자 등록 → 이 PC 연결·PIN 설정</span></button>
          <p id="first-run-signup-status" role="status">{status.emailEntry?.pending ? "먼저 위의 이메일 가입에서 진행 중인 요청을 확인하세요."
            : status.selfRegistration?.cancelled ? "이 PC의 새 매장 가입을 중단했습니다. 기존 자료 복원 또는 로컬 PIN 준비 후 기존 계정을 연결하세요." : signupAvailable ? signupPending ? "진행 중인 가입이 있습니다. 새 계정을 만들지 않고 같은 가입을 이어갑니다." : "이 PC에 중앙 가입 연결이 준비되어 있습니다. 서버의 본인확인·등록 결과를 확인한 뒤 완료합니다."
            : status.selfRegistration?.code ? "이 PC의 중앙 가입 연결 설정을 확인하지 못했습니다. PC 준비를 다시 확인하거나 설치 담당자에게 연결 준비를 요청하세요."
              : "현재 이 PC에는 중앙 가입 연결이 준비되지 않았습니다. 아래 로컬 운영자 준비로 PC 사용을 시작할 수 있지만 중앙 회원·매장이 등록되지는 않습니다."}</p>
        </div>
        {localPinChoice}
      </div>
      </details>}
      {(direct ? !status.recoveryAvailable : newStore) && !socialInteraction && !error && <button type="button" className="secondary-button first-run-check" disabled={working} onClick={load}>PC 준비 다시 확인</button>}
    </> : status?.available && mode.startsWith('email-') && emailAvailable ? <CentralEmailEntry purpose={mode.slice(6)} api={emailRequest}
      onBack={async () => { await load(); setMode('choose'); }} onConfigured={async () => { await load(); await callback.current?.(); }} />
    : status?.available && mode === "restore" ? <>
      <ClinicArchivePanel api={archiveApi.current} restoreOnly onBusyChange={setRestoreBusy} />
      {!headquarters && !PUBLIC_DISTRIBUTION && <p>무료판 자료를 구독판으로 옮길 때는 매장 관리자로 로그인한 뒤 설정 → 자료 보관·복구 → 무료판 자료 가져오기를 이용하세요.</p>}
      <p>복구 사본은 이 PC의 현재 자료 위치에 준비합니다. DAS를 사용할 때는 관리자 확인 후 설정의 ‘업무 자료 위치’에서 보호된 DAS로 옮겨주세요. 원본 DAS 폴더를 덮어쓰지 않습니다.</p>
      <button type="button" className="secondary-button" disabled={restoreBusy} onClick={async () => { setRestoreBusy(true); await archiveApi.current.dispose(); setMode("choose"); setRestoreBusy(false); }}>처음 선택으로</button>
    </> : status?.available && !headquarters && mode === "new" ? signupAvailable ? <StoreSelfRegistration api={registrationRequest} onBack={async () => { await load(); setMode("choose"); }} onConfigured={async () => { await load(); await callback.current?.(); }} /> : <>
      <p role="status">이 PC의 중앙 가입 연결을 확인하지 못했습니다. 로컬 계정으로 대신 가입하지 않습니다. 처음 선택으로 돌아가 PC 준비를 다시 확인하세요.</p>
      <button type="button" className="secondary-button" onClick={() => setMode("choose")}>처음 선택으로</button>
    </> : status?.available && mode === "local" ? <>
      <h3>{existingConnection ? headquarters ? '기존 본사 연결을 위한 이 PC의 PIN 준비' : '기존 매장 연결을 위한 이 PC의 PIN 준비' : '이 PC의 운영자·PIN 준비'}</h3>
      {existingConnection && <div role="note"><p>기존 중앙 계정을 새로 가입하지 않습니다. 아래에서 정하는 이름과 PIN은 이 PC의 잠금용입니다.</p>
        <ol><li>이 PC의 PIN을 준비하고 로그인합니다.</li><li>‘본사·매장 연결’ → ‘이 PC 등록 준비’에서 기존 본사가 만든 등록 초대 내용을 붙여넣습니다.</li>
          <li>본사에서 PC를 승인한 뒤 프로그램을 다시 열고 기존 중앙 계정으로 로그인합니다.</li></ol>
        <p>고객 차트 원문을 옮기려면 {headquarters ? "보관 파일 가져오기" : "‘이전 PC 자료 가져오기’"}를 선택하세요.</p></div>}
      <p>{headquarters ? "본사 PC의 잠금을 풀 이름과 PIN을 정합니다. 중앙 본사 계정이나 최고관리 권한을 발급하지 않습니다." : "이 PC에서 사용할 원장의 이름과 PIN을 정합니다. 중앙 회원·매장 가입은 하지 않으며, 기존 매장의 계정을 바꾸지 않습니다."}</p>
      <p>이름은 화면에 표시하는 이름입니다. 같은 이름을 써도 다른 PC의 계정·기록과 자동으로 합쳐지지 않습니다.</p>
      <form onSubmit={create}>
        <label>운영자 이름<input value={name} maxLength={80} disabled={busy} onChange={event => setName(event.target.value)} autoComplete="name" /></label>
        <label>새 6자리 PIN<input type="password" inputMode="numeric" maxLength={6} value={pin} disabled={busy} onChange={event => setPin(event.target.value.replace(/\D/g, ""))} autoComplete="new-password" /></label>
        <label>새 PIN 다시 입력<input type="password" inputMode="numeric" maxLength={6} value={confirmation} disabled={busy} onChange={event => setConfirmation(event.target.value.replace(/\D/g, ""))} autoComplete="new-password" /></label>
        <label className="first-run-confirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />이 PC의 로컬 운영자만 만듭니다. 중앙 계정·권한 발급이나 기존 자료 복원이 아님을 확인했습니다.</label>
        <button className="primary-button" disabled={busy || !name.trim() || !/^\d{6}$/.test(pin) || pin !== confirmation || !confirmed}>{busy ? "준비 중" : "운영자 만들기"}</button>
      </form>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => { setPin(""); setConfirmation(""); setConfirmed(false); setMode("choose"); }}>처음 선택으로</button>
      <p>{headquarters ? "다음: 만든 PIN으로 로그인 → 본사 연결 시작 안내. 기존 중앙 계정과 승인된 PC 연결을 확인한 뒤 본사 업무를 사용할 수 있습니다." : "다음: 만든 PIN으로 로그인해 이 PC에서 사용합니다. 본사 연결·기존 매장 직원 연결은 승인된 등록 절차를 별도로 진행합니다. 휴대폰 연결은 설정 → 기기 연결·설치 → ‘새 PC·휴대폰 연결 준비’에서 확인합니다."}</p>
    </> : <p>PC의 기존 계정과 연결 서비스를 확인하고 있습니다. 기존 계정·기록은 변경하지 않습니다.</p>}
    {error && <div role="alert"><p>{getOperatorConnectionMessage(error, { context: "setup", platform: "windows" })}</p><button type="button" className="secondary-button" disabled={busy} onClick={load}>PC 준비 다시 확인</button></div>}
  </section>;
}
