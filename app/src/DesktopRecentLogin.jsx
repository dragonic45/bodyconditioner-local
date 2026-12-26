import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CaretRight, CaretDown, CheckCircle, Question, Power, ArrowLeft, Numpad, UserCircle, UserSwitch } from '@phosphor-icons/react';
import { STORE_DEVELOPMENT_DISTRIBUTION } from './domain/appEdition.js';
import { PC_IN_USE_MESSAGE } from './domain/accountLoginPresentation.js';
import { EmailLoginMode } from './EmailLoginMode.jsx';
import { AppVersionBadge } from './AppVersion.jsx';
import { getStaffRoleLabel, isActiveStaff } from './staffIdentityUi.js';
import { authenticatePcLocalWork, forgetPcLocalWorkPassword, getPairedEmailLoginStatus, pcAutomaticLogin } from './native/pairedHubClient.js';
import './desktopRecentLogin.css';

const automaticMessage = '자동 로그인을 이어갈 수 없습니다. 이 PC의 업무용 비밀번호나 사이트 계정으로 다시 확인해 주세요.';
const preferenceWarning = '이번 로그인은 완료됐지만 자동 로그인 설정을 저장하지 못했습니다. 다음 실행에서는 다시 확인해 주세요.';
const passwordPreferenceWarning = '이번 로그인은 완료됐지만 이 PC의 비밀번호 저장 설정을 반영하지 못했습니다.';

export function DesktopRecentLogin({ localStatus, preferredStaffId, sessionKey, storeLabel, headquarters = false,
  lockReason = 'startup', sessionHours = 8, disabled = false, recoveryNotice, help, onRequestHostExit, onUseStaffPin,
  onUseMaster, onChoosePcStaff, staffMembers = [], returning = false, returnStaffId,
  authenticateEmail, socialApi, readEmailStatus = getPairedEmailLoginStatus, automaticApi = pcAutomaticLogin,
  prepareSocialActor, onAuthenticated, onBusyChange, onInteractionChange, onOpenStoreWorkspace, onConnected,
  authenticateLocal = authenticatePcLocalWork, forgetWorkPassword = forgetPcLocalWorkPassword }) {
  const [saved, setSaved] = useState(null), [emailStatus, setEmailStatus] = useState(null);
  const [checking, setChecking] = useState(true), [busy, setBusy] = useState(false), [other, setOther] = useState(false);
  const [automaticClearedForOther, setAutomaticClearedForOther] = useState(false);
  const choiceId = useId();
  const [onlineActive, setOnlineActive] = useState(false), [onlineStep, setOnlineStep] = useState('entry');
  const [ownerLookup, setOwnerLookup] = useState(false);
  const ownerLookupRef = useRef(false);
  const [remember, setRemember] = useState(false), [password, setPassword] = useState(''), [selectedId, setSelectedId] = useState('');
  const [rememberWorkPassword, setRememberWorkPassword] = useState(false);
  const [enterWorkPassword, setEnterWorkPassword] = useState(false), [forgotWorkPassword, setForgotWorkPassword] = useState(false);
  const [error, setError] = useState(''), [automaticFailed, setAutomaticFailed] = useState(false);
  const epoch = useRef(0), live = useRef(false), gate = useRef(false), attempted = useRef(false), touched = useRef(false);
  const callbacks = useRef({}); callbacks.current = { onAuthenticated, onBusyChange, onInteractionChange, prepareSocialActor, disabled, remember };
  const external = useRef(false), editing = useRef(false), loginHeading = useRef(null), previousStep = useRef('entry');
  const helpDetails = useRef(null), emailForm = useRef(null);
  useEffect(() => {
    if (onlineStep !== 'account' && previousStep.current !== onlineStep) loginHeading.current?.focus();
    previousStep.current = onlineStep;
  }, [onlineStep]);
  const publish = useCallback(() => {
    // The parent fences credential changes while committing. A read-only
    // startup check still blocks all online controls, but not a local picker.
    callbacks.current.onBusyChange?.(gate.current || (external.current && !ownerLookupRef.current));
    callbacks.current.onInteractionChange?.(gate.current || external.current || editing.current);
  }, []);
  const ownerLookupChanged = useCallback(value => {
    ownerLookupRef.current = value; setOwnerLookup(value); publish();
  }, [publish]);
  useEffect(() => {
    const ticket = ++epoch.current;
    live.current = true; attempted.current = false; touched.current = returning;
    gate.current = false; editing.current = false;
    setBusy(false); setChecking(true); setRemember(false); setSaved(null); setEmailStatus(null); setPassword(''); setError(''); setOther(false); setAutomaticFailed(returning && !returnStaffId); setOnlineStep('entry');
    setAutomaticClearedForOther(false);
    setSelectedId(returnStaffId || ''); setRememberWorkPassword(false); setEnterWorkPassword(false); setForgotWorkPassword(false);
    Promise.allSettled([automaticApi.status(), readEmailStatus()]).then(([automatic, central]) => {
      if (!live.current || ticket !== epoch.current) return;
      if (automatic.status === 'fulfilled') {
        const status = automatic.value;
        const verify = (returning && !returnStaffId) || !!status.requiresVerification || !!status.enabled && (!status.current
          || !!returnStaffId && status.current.staffId !== returnStaffId);
        setSaved(status); setRemember(status.enabled === true && !verify);
        setAutomaticFailed(verify);
      } else setError('자동 로그인 설정을 확인하지 못했습니다. 직접 로그인할 수 있습니다.');
      if (central.status === 'fulfilled') setEmailStatus(central.value);
      setChecking(false);
    });
    return () => { epoch.current += 1; live.current = false; callbacks.current.onBusyChange?.(false); callbacks.current.onInteractionChange?.(false); };
  }, [sessionKey, automaticApi, readEmailStatus, returning, returnStaffId]);
  const localAccounts = localStatus?.accounts ?? [];
  const passwordSavingAvailable = !headquarters && localStatus?.canRememberWorkPassword === true;
  const rememberedStaffId = passwordSavingAvailable && !forgotWorkPassword && lockReason === 'startup' ? localStatus?.rememberedStaffId : null;
  // Never choose the first local staff member on behalf of an account whose session failed.
  const requestedId = selectedId || (!automaticFailed && (saved?.current?.staffId || rememberedStaffId || preferredStaffId));
  const onlyManualAccount = !returning && saved?.requiresVerification && !emailStatus?.current && !rememberedStaffId && localAccounts.length === 1;
  const local = localAccounts.find(row => row.id === requestedId)
    ?? (!selectedId && (!automaticFailed || onlyManualAccount) ? localAccounts[0] : null);
  const automaticCurrent = saved?.enabled && !automaticFailed ? saved.current : null;
  // Do not offer a different central identity while the PC's account list is still loading.
  const localPending = !headquarters && localStatus === null;
  const recent = automaticCurrent ?? local ?? (localPending || automaticFailed || selectedId ? null : emailStatus?.current);
  const pickLocal = !automaticCurrent && localAccounts.length > 0 && (!local || localAccounts.length > 1);
  const central = automaticCurrent ? automaticCurrent.mode === 'central' : !local && !!recent;
  const staffId = recent?.staffId ?? local?.id;
  const role = recent?.role ?? staffMembers.find(row => row.id === staffId)?.role;
  const name = recent?.displayName || '사용할 계정을 선택하세요';
  const hasRememberedPassword = !!local && !automaticCurrent && !central && local.id === rememberedStaffId;
  const useRememberedPassword = hasRememberedPassword && !enterWorkPassword;
  const canResume = !!automaticCurrent || central || useRememberedPassword;
  function resetAccountChoice() {
    setRemember(false); setRememberWorkPassword(false);
    setPassword(''); setError(''); editing.current = false; publish();
    emailForm.current?.resetForSwitch();
  }
  function selectStaff(id, requirePassword = false) {
    touched.current = true; editing.current = false; publish();
    setSelectedId(id); setPassword(''); setEnterWorkPassword(requirePassword);
    setRememberWorkPassword(false); setRemember(false); setError('');
  }
  function discardResume() {
    // The broker invalidates the previous central session on a failed replacement.
    // Keep PIN and manual sign-in available, without revoking a different PC's login.
    setAutomaticFailed(true); setEmailStatus(null);
    selectStaff(automaticCurrent?.mode === 'local-work' ? automaticCurrent.staffId : '', true);
  }
  async function finish(actor, alreadyRemembered = false) {
    if (!live.current) return false;
    let next = actor;
    if (actor.automaticLoginPreference === 'not-saved') {
      next = { ...actor, automaticLoginWarning: preferenceWarning };
    } else if (!alreadyRemembered && actor.automaticLoginPreference === undefined) {
      // A pre-checked preference belongs to the displayed account, not a new browser identity.
      const sameStaff = other || !recent || (staffId ? staffId === actor.id : !saved?.enabled);
      try { await automaticApi.set({ enabled: callbacks.current.remember && sameStaff, expectedGrantId: actor.authGrantId }); }
      catch { next = { ...actor, automaticLoginWarning: preferenceWarning }; }
    }
    if (actor.rememberedPasswordPreference === 'not-saved') {
      next = { ...next, automaticLoginWarning: [next.automaticLoginWarning, passwordPreferenceWarning].filter(Boolean).join(' ') };
    }
    const prepared = callbacks.current.prepareSocialActor ? await callbacks.current.prepareSocialActor(next) : next;
    return callbacks.current.onAuthenticated(next.automaticLoginWarning ? { ...prepared, automaticLoginWarning: next.automaticLoginWarning } : prepared);
  }
  async function start(event, automatic = false) {
    event?.preventDefault();
    if (callbacks.current.disabled || gate.current || !recent || !canResume && password.length < 8) return;
    const ticket = epoch.current;
    gate.current = true; setBusy(true); setError(''); publish();
    try {
      const actor = automaticCurrent ? await automaticApi.resume() : central ? await authenticateEmail({ resume: true })
        : await authenticateLocal({ staffId: local.id, centralSessionHours: sessionHours, rememberOnPc: callbacks.current.remember,
          ...(useRememberedPassword ? { useRememberedPassword: true } : {
            password, ...(passwordSavingAvailable ? { rememberWorkPassword } : {}),
          }) });
      if (ticket !== epoch.current || !live.current) return;
      if (await finish(actor, !!automaticCurrent) === false) throw { code: 'AUTH_RESULT_INVALID' };
    } catch (failure) {
      if (live.current && ticket === epoch.current) {
        if (automaticCurrent || central) discardResume();
        if (useRememberedPassword) setEnterWorkPassword(true);
        setError(failure?.code === 'HQ_AUTH_PC_IN_USE' ? PC_IN_USE_MESSAGE
          : central ? '이전 로그인을 이어갈 수 없습니다. 아래에서 사이트 회원 또는 이전 업무계정으로 다시 로그인해 주세요.'
          : useRememberedPassword ? '저장한 비밀번호를 사용할 수 없습니다. 업무용 비밀번호를 직접 입력해 주세요.'
          : automatic || canResume ? automaticMessage : failure?.code === 'PC_LOCAL_WORK_TRY_LATER'
          ? '비밀번호 오류가 여러 번 발생했습니다. 30초 후 다시 입력해 주세요.' : '이 PC의 업무용 비밀번호와 직원 계정을 확인해 주세요.');
      }
    } finally {
      if (live.current && ticket === epoch.current) {
        gate.current = false; setBusy(false); setPassword(''); editing.current = false; publish();
      }
    }
  }
  useEffect(() => {
    if (!checking && saved?.enabled && !automaticFailed && !attempted.current && !touched.current && !disabled && !recoveryNotice && lockReason === 'startup') {
      attempted.current = true; void start(null, true);
    }
  }, [checking, saved, automaticFailed, disabled, recoveryNotice, lockReason]);
  async function changeRemember(value) {
    touched.current = true;
    if (saved?.enabled && !value) {
      gate.current = true; setBusy(true); publish();
      try { await automaticApi.clear(); if (live.current) { setSaved({ available: true, enabled: false, current: null }); setRemember(false); } }
      catch { if (live.current) setError('자동 로그인 해제를 저장하지 못했습니다. 다시 시도해 주세요.'); }
      finally { gate.current = false; if (live.current) { setBusy(false); publish(); } }
    } else setRemember(value);
  }
  async function forgetRememberedPassword() {
    if (gate.current || callbacks.current.disabled) return;
    touched.current = true;
    gate.current = true; setBusy(true); setError(''); publish();
    try {
      await forgetWorkPassword();
      if (live.current) { setForgotWorkPassword(true); setRememberWorkPassword(false); setEnterWorkPassword(true); }
    } catch { if (live.current) setError('비밀번호 저장 정보를 지우지 못했습니다. 다시 시도해 주세요.'); }
    finally { gate.current = false; if (live.current) { setBusy(false); publish(); } }
  }
  async function chooseOther() {
    touched.current = true; attempted.current = true;
    if (saved?.enabled) {
      const ticket = epoch.current;
      gate.current = true; setBusy(true); publish();
      try {
        await automaticApi.clear();
        if (!live.current || ticket !== epoch.current) return;
        setSaved({ available: true, enabled: false, current: null });
        setAutomaticClearedForOther(true);
      } catch {
        if (live.current && ticket === epoch.current) setError('이전 계정의 자동 로그인을 해제하지 못했습니다. 다시 시도해 주세요.');
        return;
      } finally {
        gate.current = false;
        if (live.current) { setBusy(false); publish(); }
      }
    }
    resetAccountChoice(); setOther(true);
  }
  const blocked = disabled || busy || checking || onlineActive;
  const focusedOnline = onlineStep !== 'entry';
  const quick = STORE_DEVELOPMENT_DISTRIBUTION && !headquarters;
  function returnToEmailLogin() {
    if (blocked || focusedOnline || gate.current || external.current || !emailForm.current?.openAfterRecovery()) return false;
    touched.current = true; attempted.current = true;
    setPassword(''); setRemember(false); setRememberWorkPassword(false);
    editing.current = false; setError(''); publish();
    helpDetails.current.open = false;
    return true;
  }
  const automaticChoice = <label className="recent-login-remember">
    <input type="checkbox" checked={remember} disabled={blocked || other && external.current} onChange={event => changeRemember(event.target.checked)}
      aria-labelledby={choiceId + '-auto'} aria-describedby={choiceId + '-auto-help'} />
    <span><strong id={choiceId + '-auto'}>이 PC에서 자동 로그인</strong><small id={choiceId + '-auto-help'}>앱을 열면 이 계정으로 바로 시작합니다.</small></span>
  </label>;
  // StaffLoginScreen supplies the registered desktop callback. Mobile credential
  // flags do not tell us whether the Windows service can verify a PIN.
  const canOfferPin = !quick || staffMembers.some(staff => staff.id && isActiveStaff(staff) && staff.pcPinAvailable !== false
    && ['director', 'therapist'].includes(staff.role) && (other || !staffId || staff.id === staffId));
  // This opens the local picker, never the last website member's credentials.
  const employeeEntry = quick && onChoosePcStaff && !focusedOnline;
  const pinButton = onUseStaffPin && !focusedOnline && !headquarters && canOfferPin &&
    <button type="button" className="recent-login-pin" onClick={() => onUseStaffPin(other ? null : staffId)} disabled={disabled || busy || onlineActive}>
      {quick && <Numpad size={22} aria-hidden="true" />}이 PC에서 PIN으로 로그인{quick && <CaretRight size={18} aria-hidden="true" />}
    </button>;
  const switchButton = !other && recent && !focusedOnline && <button type="button" className="recent-login-other" onClick={chooseOther} disabled={blocked}
    aria-describedby={saved?.enabled ? choiceId + '-switch-help' : undefined}>
    {quick && <UserSwitch size={18} aria-hidden="true" />}다른 계정으로 로그인</button>;
  const backButton = other && <button className="recent-login-back" type="button" disabled={blocked} onClick={() => { resetAccountChoice(); setOther(false); }}>
    <ArrowLeft aria-hidden="true" />최근 계정으로 돌아가기</button>;
  const switchNote = saved?.enabled && switchButton && <p className="recent-login-choice-note" id={choiceId + '-switch-help'}>다른 계정을 열면 현재 계정의 자동 로그인이 꺼집니다.</p>;
  const pickerLabel = employeeEntry ? '저장 계정 변경' : '직원 변경';
  const staffPicker = pickLocal && <div className={`recent-login-credentials${quick && recent ? ' recent-login-picker' : ''}`}>
    <label>{quick && recent ? <span aria-hidden="true">{pickerLabel}<CaretDown size={16} /></span> : employeeEntry ? '저장된 업무 계정' : '직원'}
      <select aria-label={quick && recent ? pickerLabel : undefined} value={local?.id ?? ''} disabled={blocked}
        onChange={event => { emailForm.current?.resetForSwitch(); selectStaff(event.target.value); }}>
        {!local && <option value="" disabled>{employeeEntry ? '저장한 계정을 선택해 주세요' : '로그인할 직원을 선택해 주세요'}</option>}
        {localAccounts.map(row => <option key={row.id} value={row.id}>{row.displayName}</option>)}</select></label>
  </div>;
  return <main className={`recent-login${quick ? ' recent-login--quick' : ''}${onlineStep === 'account' ? ' is-account-choice' : ''}`} data-login-step={onlineStep} aria-busy={busy}>
    {!quick && <aside className="recent-login-brand" aria-label="바디컨디셔너">
      <div><img src="/assets/site-renewal-20261121/bodyconditioner-blue.png" alt="Body Conditioner" />
        <strong>바디컨디셔너</strong><p>{headquarters ? '본사 관리 프로그램' : '차팅 프로그램'}</p></div>
    </aside>}
    <section className="recent-login-content" aria-labelledby="recent-login-title">
      <div className="recent-login-flow">
        <header hidden={onlineStep === 'account'}>
          <h1 id="recent-login-title" ref={loginHeading} tabIndex={-1}>{focusedOnline ? '로그인 확인을 이어가세요' : other ? '다른 계정으로 로그인' : quick ? '업무 로그인' : recent ? '업무를 이어가세요' : headquarters ? '본사 계정으로 로그인' : '업무 로그인'}</h1>
          {quick && !focusedOnline && (other ? backButton : switchButton)}
        </header>
        {employeeEntry ? <button type="button" className="recent-login-pin recent-login-employee"
          aria-labelledby={choiceId + '-staff'} aria-describedby={choiceId + '-staff-help'}
          disabled={disabled || busy || (onlineActive && !ownerLookup)} onClick={onChoosePcStaff}>
          <Numpad size={24} aria-hidden="true" />
          <span><strong id={choiceId + '-staff'}>직원 로그인</strong>
            <small id={choiceId + '-staff-help'}>이메일 없이 이름과 PIN 6자리로 시작</small></span>
          <CaretRight size={18} aria-hidden="true" />
        </button> : quick && pinButton}
        {quick && switchNote}
        {recoveryNotice}
        {!other && <form onSubmit={start} className="recent-login-form" hidden={focusedOnline}>
          {recent && <div className="recent-login-account">
            {quick && <UserCircle className="recent-login-avatar" weight="duotone" size={42} aria-hidden="true" />}
            <div className="recent-login-identity"><strong>{name}</strong><p>{storeLabel || (headquarters ? '본사' : '현재 매장')}{role ? ` · ${getStaffRoleLabel(role, { short: true })}` : ''}</p></div>
            {quick && staffPicker}
            <span className="recent-login-valid"><CheckCircle aria-hidden="true" />{useRememberedPassword ? '업무용 비밀번호 저장됨' : canResume ? '로그인 유지 중' : '본인 확인 필요'}</span>
          </div>}
          {(checking || localPending && !automaticCurrent) && <p className="recent-login-status" role="status">이 PC의 계정을 확인하고 있습니다…</p>}
          {localStatus?.checkFailed && <p className="recent-login-error" role="status">이 PC의 업무계정을 확인하지 못했습니다. {onUseStaffPin && canOfferPin ? '직원 PIN이나 온라인 로그인을 이용하세요.' : '온라인 로그인을 이용하세요.'}</p>}
          {error && <p className="recent-login-error" role="alert">{error}</p>}
          {(!quick || !recent) && staffPicker}
          {local && !automaticCurrent && !central && <div className="recent-login-credentials">
            {!useRememberedPassword && <>
              <label>이 PC의 업무용 비밀번호<input type="password" autoComplete="off" minLength={8} maxLength={128} value={password} disabled={blocked}
                onChange={event => { touched.current = true; setPassword(event.target.value); editing.current = !!event.target.value; publish(); setError(''); }} required /></label>
              {passwordSavingAvailable && <label className="recent-login-remember">
                <input type="checkbox" checked={rememberWorkPassword} disabled={blocked} aria-labelledby={choiceId + '-work'} aria-describedby={choiceId + '-work-help'}
                  onChange={event => { touched.current = true; setRememberWorkPassword(event.target.checked); }} />
                <span><strong id={choiceId + '-work'}>이 PC에 업무 계정과 비밀번호 저장</strong><small id={choiceId + '-work-help'}>{quick ? '다음에는 비밀번호 입력을 건너뜁니다.' : '자동 로그인이 꺼져 있으면 다음에 ‘이 계정으로 시작’을 눌러 로그인합니다.'}</small></span>
              </label>}
            </>}
            {hasRememberedPassword && <div className="recent-login-alternate">
              {useRememberedPassword && <button className="recent-login-other" type="button" disabled={blocked}
                onClick={() => { touched.current = true; setEnterWorkPassword(true); }}>비밀번호 직접 입력</button>}
              <button className="recent-login-other" type="button" disabled={blocked} onClick={forgetRememberedPassword}>저장 정보 지우기</button>
            </div>}
          </div>}
          {recent && automaticChoice}
          {recent && <button type="submit" className="recent-login-primary" disabled={blocked || !canResume && password.length < 8}>
            <span>{busy ? '이 PC에서 확인 중…' : '이 계정으로 시작'}</span><CaretRight aria-hidden="true" /></button>}
        </form>}
        {!quick && switchButton && <>
          <div className="recent-login-divider">{switchButton}</div>
          {switchNote}
        </>}
        {!quick && other && <div className="recent-login-alternate" hidden={focusedOnline}>{backButton}</div>}
        {automaticClearedForOther && !focusedOnline && <p className="recent-login-choice-note" role="status">이전 계정의 자동 로그인을 껐습니다.</p>}
        {other && error && <p className="recent-login-error" role="alert">{error}</p>}
        {!quick && pinButton}
        {!focusedOnline && <>
          {(!quick || recent && !other || employeeEntry) && <h2 className="recent-login-method">온라인 로그인</h2>}
          {(other || !recent) && automaticChoice}
        </>}
        <div className={`recent-login-online${other ? ' is-expanded' : ''}`}>
          <EmailLoginMode emailFormRef={emailForm} authenticateEmail={authenticateEmail} readStatus={readEmailStatus} socialApi={socialApi}
            onAuthenticated={finish} onIdentityEdit={() => setRemember(false)}
            onEmailRejected={() => { if (central) discardResume(); else setRemember(false); }}
            onStepChange={setOnlineStep} showResume={false} initiallyExpanded={false} compact={!other} accountEntry
            onOwnerLookupChange={quick && onChoosePcStaff ? ownerLookupChanged : undefined}
            sessionKey={sessionKey} disabled={disabled || busy || checking} onConnected={onConnected} onOpenStoreWorkspace={onOpenStoreWorkspace}
            onBusyChange={value => { external.current = value; setOnlineActive(value); publish(); }}
            onInteractionChange={value => { external.current = value; setOnlineActive(value); if (value) { touched.current = true; attempted.current = true; } publish(); }} />
        </div>
      </div>
      <footer className="recent-login-footer"><details ref={helpDetails}><summary><Question aria-hidden="true" />도움말</summary>
        <div className="recent-login-help">
          <p>공용 PC에서는 비밀번호 저장과 자동 로그인을 끄고 사용 후 프로그램과 브라우저에서 로그아웃해 주세요.</p>
          {onUseStaffPin && !headquarters && <p>업무용 비밀번호를 잊었다면 온라인으로 로그인한 뒤 이 PC의 업무용 비밀번호를 다시 설정하세요.{canOfferPin && ' PIN은 직원 선택 후 복구할 수 있습니다.'}</p>}
          {typeof help === 'function' ? help(returnToEmailLogin) : help}
          {headquarters && onUseStaffPin && <button type="button" className="secondary-button" disabled={blocked}
            onClick={() => onUseStaffPin(staffId)}>본사 PC PIN으로 로그인</button>}
          {onUseMaster && <button type="button" className="secondary-button" disabled={blocked}
            onClick={() => onUseMaster(staffId)}>본사 마스터 계정으로 로그인</button>}
          <AppVersionBadge />
        </div>
      </details>{onRequestHostExit && <button type="button" disabled={blocked || external.current} onClick={onRequestHostExit}><Power aria-hidden="true" />프로그램 종료</button>}</footer>
    </section>
  </main>;
}
