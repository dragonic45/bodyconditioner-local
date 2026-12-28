import { ReleaseButton } from './LocalRelease.jsx';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, CaretDown, Check, WifiHigh } from '@phosphor-icons/react';
import { StoreLoginFrame } from './StoreLoginFrame.jsx';
import { getActiveLoginStaffMembers, getRetryCountdownSeconds, getStaffRoleLabel, normalizePinInput } from './staffIdentityUi.js';
import { entryMode } from './localStoreEntry.js';
import { DeviceAccountEntry } from './DeviceAccountEntry.jsx';
import { discoveryNotice, projectLanApprovalResult } from './lanApprovalUi.js';
import './localLanLogin.css';

async function ownerRequest(action, input = {}) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('desktop_first_run', { action, input });
}

function PinInput({ label, value, change, disabled, setup = false }) {
  return <label>{label}
    <input type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required
      autoComplete={setup ? 'new-password' : 'off'} disabled={disabled} value={value}
      onChange={event => change(normalizePinInput(event.target.value))} />
  </label>;
}

function Exit({ onRequestHostExit, busy }) {
  return onRequestHostExit ? <button type="button" className="lan-exit" disabled={busy}
    onClick={() => onRequestHostExit()}>프로그램 종료</button> : null;
}

function NewStore({ create, busy }) {
  const [name, setName] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [pin, setPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const invalidName = /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name);
  const valid = name.trim() && (!ownerId || /^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/.test(ownerId)) && !invalidName && pin.length === 6 && pin === repeat && !busy;
  return <form className="lan-new-store" onSubmit={event => {
    event.preventDefault();
    if (valid) create({ storeName: name.trim(), displayName: ownerId || '원장', pin, ...(ownerId ? {ownerId} : {}) });
  }}>
    <header><h1>매장 처음 설정</h1><p>이 PC에서 사용할 매장 이름과 원장 PIN을 정하세요.</p></header>
    <ReleaseButton blocked={!!(busy || name || ownerId || pin || repeat)} />
    <label>매장 이름<input required maxLength={80} value={name} disabled={busy} autoComplete="off"
      onChange={event => setName(event.target.value)} /></label>
    {invalidName && <p role="alert">매장 이름에서 줄바꿈이나 탭을 지워 주세요.</p>}
    <label>원장 ID (선택)<input autoComplete="off" maxLength={32} value={ownerId} disabled={busy}
      onChange={event=>setOwnerId(event.target.value.trim())} placeholder="비워 두면 자동 생성" /></label>
    {ownerId && !/^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/.test(ownerId) && <p role="alert">영문·숫자로 시작하는 2~32자 ID를 입력하세요. 밑줄과 붙임표도 가능합니다.</p>}
    <PinInput label="원장 PIN 6자리" setup value={pin} change={setPin} disabled={busy} />
    <PinInput label="PIN 다시 입력" setup value={repeat} change={setRepeat} disabled={busy} />
    {repeat.length === 6 && pin !== repeat && <p role="alert">두 PIN이 다릅니다. 다시 입력해 주세요.</p>}
    <button className="lan-primary" type="submit" disabled={!valid}>{busy ? '설정 중…' : '매장 설정 완료'}</button>
  </form>;
}

function PcEntry(props) {
  const [step, setStep] = useState('check');
  const [storeName, setStoreName] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const alive = useRef(false);
  const refresh = useRef(props.refreshStaffDirectory);
  refresh.current = props.refreshStaffDirectory;
  const rosterConflict = Boolean(props.staffMembers?.length || props.staffDirectoryError);
  // A stale "empty" reply is no longer enough after a conflicting directory.
  useEffect(() => {
    if (step === 'setup' && rosterConflict && !busy) setStep('error');
  }, [step, rosterConflict, busy]);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  function check() {
    setStep('check');
    if (rosterConflict) void Promise.resolve(refresh.current?.({ source: 'hub' })).catch(() => {});
    setAttempt(n => n + 1);
  }
  useEffect(() => {
    let cancelled = false;
    ownerRequest('status').then(result => {
      if (cancelled) return;
      if (result?.ok !== true || result.requiredRole !== 'director' || (result.installationKind && result.installationKind !== 'store')) {
        setStep('error');
      } else if (result.recoveryPending) {
        setStep('recovery');
      } else if (result.configured === true && result.available === false) {
        setStoreName(result.storeName || '');
        setStep('login');
        void Promise.resolve(refresh.current?.({ source: 'hub' })).catch(() => {});
      } else if (result.configured === false && result.available === true &&
        !result.socialEntry?.pending && !result.emailEntry?.pending && !result.selfRegistration?.pending) {
        setStep('setup');
      } else setStep('error');
    }).catch(() => { if (!cancelled) setStep('error'); });
    return () => { cancelled = true; };
  }, [attempt]);
  async function create(input) {
    if (submitting.current || step !== 'setup') return;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await ownerRequest('create', input);
      if (!alive.current) return;
      if (result?.created === true) check();
      else setStep('error');
    } catch {
      // A lost response can mean the owner already exists. Only retry status.
      if (alive.current) setStep('error');
    } finally {
      submitting.current = false;
      if (alive.current) setBusy(false);
    }
  }
  if (step === 'check') return <p role="status">이 PC의 매장 설정을 확인하고 있습니다.</p>;
  if (step === 'recovery') return <><p role="alert">자료 복구를 준비했습니다. 프로그램을 모두 닫고 다시 열어 주세요.</p><Exit {...props}/></>;
  if (step === 'login') return <StaffPin {...props} storeLabel={storeName || props.storeLabel} />;
  if (step === 'error' || (rosterConflict && !busy)) return <>
    <p role="alert">이 PC의 등록 상태를 확인하지 못했습니다. 기존 자료와 직원 명단을 먼저 확인해 주세요.</p>
    <button type="button" onClick={check}>등록 상태 확인</button>
    <Exit {...props} />
  </>;
  return <><NewStore busy={busy} create={create} /><DeviceAccountEntry pc disabled={busy} label="매장 없이 이 PC에서만 사용"/><Exit {...props} busy={busy}/></>;
}

// Keep the Android roster in the WebView. A native select opens a separate
// platform window on some tablets. Moving focus must never choose an actor.
export function MobileStaffPicker({ roster, selected, busy, choose }) {
  const listId = useId();
  const trigger = useRef(null);
  const list = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const disabled = busy || !roster.length;
  const open = expanded && !disabled;
  useEffect(() => { if (disabled) setExpanded(false); }, [disabled]);

  function close() {
    setExpanded(false);
    trigger.current?.focus();
  }
  function navigate(event) {
    if (!open || event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = Array.from(list.current.children);
    const index = buttons.indexOf(event.target);
    let next;
    switch (event.key) {
      case 'Escape': event.preventDefault(); event.stopPropagation(); close(); return;
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      case 'ArrowDown': next = Math.min(index + 1, buttons.length - 1); break;
      case 'ArrowUp': next = index < 0 ? buttons.length - 1 : index - 1; break;
      default: return;
    }
    event.preventDefault();
    (buttons[next] ?? trigger.current)?.focus();
  }

  return <div className="lan-staff-picker" onKeyDown={navigate}
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
    }}>
    <span id={listId + '-label'}>직원 선택</span>
    <button ref={trigger} type="button" aria-expanded={open} aria-controls={listId}
      aria-labelledby={listId + '-label ' + listId + '-value'} disabled={disabled}
      onClick={() => setExpanded(value => !value)}>
      <span id={listId + '-value'}>{selected ? selected.name + ' · ' + getStaffRoleLabel(selected.role) : '본인을 선택하세요'}</span>
      <CaretDown aria-hidden="true"/>
    </button>
    <div id={listId} className="lan-staff-list" role="group" aria-label="직원 명단" hidden={!open} ref={list}>
      {open && roster.map(row => <button key={row.id} type="button" aria-pressed={row.id === selected?.id}
        onClick={() => { if (row.id !== selected?.id) choose(row.id); close(); }}>
        <span>{row.name} · {getStaffRoleLabel(row.role)}</span>
        {row.id === selected?.id && <Check aria-hidden="true" weight="bold"/>}
      </button>)}
    </div>
  </div>;
}

export function mobileLoginRoster(staffMembers, storeId, currentDeviceId = '') {
  return getActiveLoginStaffMembers(staffMembers.filter(row =>
    ['therapist', 'director'].includes(row.role) && !row.deletedAt &&
    storeId && (row.storeId ?? row.defaultStoreId) === storeId),
    '', currentDeviceId, { pairedMode: true });
}

function StaffPin({ pairedHubStatus: device, staffMembers = [], currentDeviceId, staffDirectoryError,
  refreshStaffDirectory, authenticateStaff, onAuthenticated, onLoginInteractionChange, previousStaffId,
  storeLabel, blocked = false, onRequestHostExit, updateBlocked, pullFailed, onPullFailure }) {
  const mobile = device.platform === 'android';
  const [id, select] = useState('');
  const [pin, setPin] = useState('');
  const [accountOpen, showAccount] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, notify] = useState('');
  const [lockedUntil, lock] = useState(null);
  const [now, tick] = useState(() => new Date());
  const remaining = getRetryCountdownSeconds(lockedUntil, now);
  const inflight = useRef(false);
  const roster = mobileLoginRoster(mobile ? staffMembers : staffMembers.filter(row => row.pcPinAvailable !== false),
    device.storeId, currentDeviceId);
  const selected = roster.find(row => row.id === id);
  const available = !!selected && (mobile || !staffDirectoryError);
  const identity = available ? JSON.stringify([id, selected.role, selected.authVersion]) : null;
  const loginMode = entryMode(device, selected);
  const current = useRef(null);
  useLayoutEffect(() => {
    current.current = identity;
    setPin('');
    return () => { current.current = null; };
  }, [identity]);
  useEffect(() => {
    if (!remaining) return;
    const timer = setInterval(() => tick(new Date()), 1000);
    return () => clearInterval(timer);
  }, [remaining > 0]);
  useEffect(() => {
    if (id && !available) choose('');
  }, [id, available]);
  const interacting = busy || accountOpen || pin.length > 0;
  useEffect(() => { onLoginInteractionChange?.(interacting); }, [interacting, onLoginInteractionChange]);
  useEffect(() => () => onLoginInteractionChange?.(false), [onLoginInteractionChange]);
  useEffect(() => {
    if (!mobile || !refreshStaffDirectory) return;
    let live = true;
    void (async () => {
      await refreshStaffDirectory();
      if (live && device.networkConnected) await refreshStaffDirectory({ source: 'hub' });
    })().catch(() => {});
    return () => { live = false; };
  }, [mobile, refreshStaffDirectory, device.networkConnected]);
  function choose(next) {
    select(next); setPin(''); notify(''); onPullFailure?.(false);
  }
  async function refresh() {
    if (inflight.current || !refreshStaffDirectory) return;
    inflight.current = true; setBusy(true); notify(''); setPin('');
    try { await refreshStaffDirectory({ source: 'hub', throwOnError: true }); }
    catch { notify('매장 PC와 같은 네트워크인지 확인해 주세요.'); }
    finally { inflight.current = false; setBusy(false); }
  }
  const valid = !blocked && !accountOpen && available && pin.length === 6 && !remaining && !busy && authenticateStaff && onAuthenticated;
  async function submit(event) {
    event.preventDefault();
    if (!valid || inflight.current) return;
    inflight.current = true; setBusy(true); notify(''); onPullFailure?.(false);
    try {
      const actor = await authenticateStaff({ staffId: selected.id, pin, previousStaffId: previousStaffId || device.lastActorId || '', mode: loginMode });
      if (current.current !== identity) return;
      if (actor === false) { notify('PIN을 다시 확인해 주세요.'); return; }
      if (actor?.authenticated !== true || !actor.authGrantId || actor.id !== id || actor.role !== selected.role || actor.storeId !== selected.storeId ||
          (actor.realmId && actor.realmId !== device.realmId) || (actor.deviceId && actor.deviceId !== device.deviceId)) {
        notify('직원 정보를 다시 확인해 주세요.'); return;
      }
      if (await onAuthenticated(actor) === false) notify('화면을 전환하지 못했습니다. 작성 중인 내용을 확인해 주세요.');
    } catch (e) {
      // Native logout can unmount this form. Only the parent keeps a
      // device-scoped retry notice, never the selected user or PIN.
      if (mobile && e?.code === 'STORE_PULL_REQUIRED') { onPullFailure?.(true); return; }
      if (current.current !== identity) return;
      tick(new Date()); lock(e?.lockedUntil ?? e?.details?.lockedUntil);
      notify(['PIN_INVALID','INVALID_PIN','LOCAL_PIN_INVALID'].includes(e?.code)
        ? '본인 이름과 PIN을 확인해 주세요.' : '로그인하지 못했습니다. 매장 PC 연결과 직원 등록 상태를 확인해 주세요.');
    } finally {
      inflight.current = false;
      setBusy(false); setPin('');
    }
  }
  return <>
    <header><h1>직원 로그인</h1><p>{storeLabel ? storeLabel + ' · ' : ''}직원을 선택하고 매장 PIN을 입력하세요.</p></header>
    <ReleaseButton blocked={updateBlocked || interacting} />
    <form onSubmit={submit}>
      {mobile ? <MobileStaffPicker roster={roster} selected={selected} busy={busy || blocked} choose={choose} />
        : <label>직원 선택<select value={available ? id : ''} disabled={busy || !roster.length || !!staffDirectoryError}
        onChange={event => choose(event.target.value)}>
        <option value="">본인을 선택하세요</option>
        {roster.map(row => <option key={row.id} value={row.id}>{row.name} · {getStaffRoleLabel(row.role)}</option>)}
      </select></label>}
      {(!roster.length || staffDirectoryError) && <p role="status">{mobile && roster.length ? '기기에 보관된 명단입니다.' : '직원 명단을 다시 확인해 주세요.'}</p>}
      {mobile && <p>매장 PC에서 고객·설문·장부를 불러옵니다.</p>}
      <PinInput label="내 PIN 6자리" value={pin} change={setPin} disabled={blocked || !available || !!remaining || busy}/>
      {remaining ? <p role="alert">PIN 입력이 잠겼습니다. {remaining}초 뒤에 다시 입력하세요.</p>
        : message ? <p role="alert">{message}</p>
        : pullFailed && <p role="alert">PC 자료 수신을 확인하지 못했습니다. 기존 자료는 유지됩니다. PC 연결을 확인한 뒤 다시 시작하세요.</p>}
      <button type="submit" className="lan-primary" disabled={!valid}>{busy ? mobile ? 'PC 자료 확인 중…' : '확인 중…' : '업무 시작'} <ArrowRight aria-hidden="true"/></button>
    </form>
    <DeviceAccountEntry pc={!mobile} onChange={showAccount} disabled={blocked||busy||!!pin}
      label="기기 전용 로그인 · 회원가입" />
    <small className="lan-account-help">매장 연동 ID는 원장이 PC의 설정 → 직원·권한 → 직원 추가에서 만듭니다.</small>
    <div className="lan-actions">
      {refreshStaffDirectory && <button type="button" disabled={busy} onClick={refresh}>직원 명단 새로고침</button>}
      {!mobile && <Exit onRequestHostExit={onRequestHostExit} busy={busy}/>}
    </div>
  </>;
}

// A registered phone may check discovery without creating a pairing session.
// Do not keep candidate identifiers, addresses or the native response in React state.
function PhoneDiscoveryCheck({ discover, onChecking }) {
  const panelId = useId();
  const [expanded, expand] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, describe] = useState('');
  const flight = useRef(null);
  const alive = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; flight.current = null; onChecking(false); };
  }, [onChecking]);

  function close() {
    // Only dismiss the check. Never send a cancel to an existing pairing.
    if (flight.current) flight.current.dismissed = true;
    onChecking(false);
    expand(false);
    describe('');
  }
  useEffect(() => {
    const hide = () => { if (document.hidden) close(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', close);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', close);
    };
  }, [onChecking]);

  async function check() {
    if (!expanded || flight.current || document.hidden) return;
    const request = { dismissed:false };
    flight.current = request;
    setPending(true);
    onChecking(true);
    describe('');
    let result = '검색 결과를 확인하지 못했습니다. 매장 Wi-Fi와 PC의 승인 대기 상태를 확인해 주세요.';
    try {
      const response = await discover('discover', { checkOnly: true });
      // A registration search can return candidates. Never treat it as a check.
      if (response?.state === 'discovered' && Array.isArray(response.candidates) && response.candidates.length === 0) {
        const { discovery } = projectLanApprovalResult(response);
        if (discovery) {
          result = discovery.verified > 0
            ? '등록한 매장 PC를 찾았습니다. 기존 등록은 변경되지 않았습니다.'
            : discoveryNotice(discovery);
        }
      }
    } catch {
      // Do not display native errors, account data or connection details here.
    } finally {
      if (alive.current && flight.current === request) {
        flight.current = null;
        setPending(false);
        onChecking(false);
        if (!request.dismissed && !document.hidden) describe(result);
      }
    }
  }

  return <div style={{display:'grid', gap:10, minWidth:0}}>
    <button type="button" aria-expanded={expanded} aria-controls={panelId}
      onClick={expanded ? close : () => expand(true)}>
      PC 자동 찾기 점검 <CaretDown aria-hidden="true" style={{transform: expanded ? 'rotate(180deg)' : undefined}}/>
    </button>
    <div id={panelId} hidden={!expanded}>
      {expanded && <div style={{display:'grid', gap:10, wordBreak:'keep-all', overflowWrap:'anywhere'}}>
        <p>매장 Wi-Fi에 연결하고 PC의 기기 연결·설치에서 ‘새 기기 승인 시작’을 누르세요. 이 점검은 검색만 하며 기존 등록은 그대로 유지합니다.</p>
        <button type="button" disabled={pending} onClick={check}><WifiHigh aria-hidden="true"/>PC 자동 찾기</button>
        <p role="status">{pending ? 'PC를 찾고 있습니다. 점검을 접으면 업무를 시작할 수 있습니다.' : message}</p>
      </div>}
    </div>
  </div>;
}

function MobileEntry(props) {
  const [checking, setChecking] = useState(false);
  const { onLoginInteractionChange, onStaffField, pairedHubStatus, lanPairedHubAction } = props;
  const [entering, setEntering] = useState(false);
  const limited = !!onStaffField && pairedHubStatus?.staffDeviceSecure === false;
  useEffect(() => {
    onLoginInteractionChange?.(checking || entering);
    return () => onLoginInteractionChange?.(false);
  }, [checking, entering, onLoginInteractionChange]);
  return <>
    {limited ? <>
      <header><h1>직원 로그인</h1><p>PC에 연결해 담당 차트를 엽니다. 매장 자료는 기기에 보관하지 않습니다.</p></header>
      <ReleaseButton blocked={checking || entering || props.updateBlocked} />
      <button className="lan-primary" disabled={checking || entering} onClick={()=>onStaffField('prepare')}>직원 선택</button>
    </> : <StaffPin {...props} blocked={checking} onLoginInteractionChange={setEntering}/>}
    {onStaffField && !limited && <details className="lan-field-tools">
      <summary>외부·오프라인 담당 차트</summary>
      <p>매장 전체 업무와 별도로 내 담당 차트와 초안만 엽니다.</p>
      <button type="button" disabled={checking||entering} onClick={()=>onStaffField('prepare')}>PC에서 담당 차트 받기</button>
      <button type="button" disabled={checking||entering} onClick={()=>onStaffField('local')}>보관한 담당 차트 열기</button>
    </details>}
    {limited && <DeviceAccountEntry onChange={setEntering} disabled={checking}/>}
    {!entering && typeof lanPairedHubAction==='function' &&
      <PhoneDiscoveryCheck discover={lanPairedHubAction} onChecking={setChecking}/>}
  </>;
}

export function LocalLanLogin(props) {
  const { pairedHubStatus: d = {}, storageReady, storageError, recoveryNotice, pairedMode, onRequestHostExit } = props;
  const mobile = d?.platform === 'android';
  const [failedScope,setFailedScope] = useState(null);
  const scope = JSON.stringify([d?.platform,d?.realmId,d?.storeId,d?.deviceId,d?.authorityInstanceId,props.currentDeviceId]);
  const blocked = !pairedMode || !d?.nativeAvailable || !d.paired || (!mobile && d.platform !== 'windows')
    || d.customerOnly || d.customerHandoffActive || d.logoutPending || d.statusError || d.revoked || d.pairingState === 'revoked'
    || d.networkCleanupPending || d.unpairConfirmationPending || d.identityRecoveryInProgress || d.authorityStoragePending || d.recoveryReviewRequired;
  return <StoreLoginFrame enabled mode="local" storeLabel={mobile ? '매장 기기' : '매장 PC'}>
    <main key={scope} className="lan-signin">
      {recoveryNotice || (storageError ? <p role="alert">저장소가 준비되지 않았습니다. 기존 자료를 유지하고 기기 상태를 확인해 주세요.</p>
        : !storageReady ? <p role="status">기기 저장소를 준비하고 있습니다.</p>
        : blocked ? <p role="status">{d?.logoutPending ? '이전 직원의 로그아웃을 확인하고 있습니다.' : '기기 등록과 매장 PC 연결 상태를 확인해 주세요.'}</p>
        : mobile ? <MobileEntry {...props} pullFailed={failedScope===scope}
          onPullFailure={failed=>setFailedScope(failed?scope:null)}/> : <PcEntry {...props} />)}
      {!mobile && (storageError || blocked || recoveryNotice) && <Exit onRequestHostExit={onRequestHostExit}/>}
    </main>
  </StoreLoginFrame>;
}

