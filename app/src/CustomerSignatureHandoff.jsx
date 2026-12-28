import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createCustomerSignatureClient } from './native/customerSignatureClient.js';
import { pairedHubClient } from './native/pairedHubClient.js';
import { CustomerSignatureCustomerScreen } from './CustomerSignatureCustomerScreen.jsx';
import { ChartUtilityDialog } from './ChartUtilityDialog.jsx';
import { CustomerTerminalWorkspace, WaitingTabletHome } from './customer-terminal/CustomerTerminalWorkspace.jsx';
import { liveCaptionClient } from './native/liveCaptionClient.js';
import { createCustomerTerminalAdapter } from './customer-terminal/customerTerminalAdapter.js';
import { MobileDeviceSettings } from './MobileChartDemo.jsx';
import './customerSignatureHandoff.css';

export { WaitingTabletHome };

function isLobbyDevice(status) {
  return status?.localCustomerTablet === true && status.platform === 'android' && status.paired === true
    && status.nativeAvailable === true && status.realmId && status.storeId && status.deviceId
    && !status.customerHandoffActive && !status.authenticated && !status.localAuthenticated
    && !status.logoutPending && !status.networkCleanupPending && !status.identityRecoveryInProgress
    && !status.unpairConfirmationPending && !status.recoveryReviewRequired && !status.statusError
    && !status.authorityStoragePending && !status.directoryVerificationPending && !status.revoked
    && status.pairingState !== 'revoked';
}

// The native flag survives process death. React state is only a view of that flag;
// a timeout or an unpaired/stale status must never return the device to staff UI.
export function useCustomerSignatureHandoff({ status, staffReady, dirty, recording, onStatusChange, suspended = false, autoLobby = false,
  bridge = pairedHubClient, invoke } = {}) {
  const paused = useRef(suspended);
  paused.current = suspended;
  const latest = useRef({ status, staffReady, dirty, recording, onStatusChange });
  latest.current = { status, staffReady, dirty, recording, onStatusChange, autoLobby };
  const native = useRef(status), mounted = useRef(false), inFlight = useRef(false), activeRef = useRef(false);
  const reading = useRef(null), opening = useRef(false);
  const [active, setActive] = useState(status?.customerHandoffActive === true);
  const [handoff, setHandoff] = useState(null), [pending, setPending] = useState(null);
  const [customerOnly,setCustomerOnly]=useState(false),[customerHome,setCustomerHome]=useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [standbyError, setStandbyError] = useState('');
  const standbyRequest = useRef(null);
  const client = useMemo(() => createCustomerSignatureClient({ getStatus: () => native.current, ...(invoke ? { invoke } : {}) }), [invoke]);
  const enabled = status?.nativeAvailable === true && status.platform === 'android' && status.paired === true;
  const protect = useCallback((value, verifiedHome = false) => {
    const changed = activeRef.current !== value;
    activeRef.current = value;
    if (mounted.current) setActive(value);
    // A failed parent status read retains its customer gate. A later verified
    // end must refresh that parent again even when our local gate is false.
    const parentStillProtected = !value && latest.current.status?.customerHandoffActive === true;
    // Completing a restored survey changes the native home flag without changing handoffActive.
    // Re-read it from the registered device. A response from the PC cannot itself grant entry.
    const refreshHome = value && verifiedHome && latest.current.status?.staffFieldHome !== true;
    if (changed || parentStillProtected || refreshHome) void Promise.resolve(latest.current.onStatusChange?.()).catch(() => {});
  }, []);

  const receive = useCallback(data => {
    // Only a validated native response, after a successful signed PC exchange,
    // can clear the persisted handoff. Missing fields are not an end command.
    if (data.customerHandoffActive === true) {
      protect(true, data.customerOnly === true && data.customerHome === true);
      setHandoff(data.handoff); setPending(null);
      setCustomerOnly(data.customerOnly===true);setCustomerHome(data.customerHome===true);
    } else if (data.customerHandoffActive === false && data.handoff === null) {
      protect(false); setHandoff(null); setPending(data.pendingHandoff ?? null);
    }
    setError('');
  }, [protect]);

  const terminalController=useRef(null);
  terminalController.current={handoff,receiveTerminal:receive};
  const terminalApi=useMemo(()=>createCustomerTerminalAdapter({client,getController:()=>terminalController.current}),[client]);

  const refresh = useCallback(async () => {
    if (inFlight.current || paused.current || opening.current) return;
    inFlight.current = true;
    let settle;
    reading.current = new Promise(resolve => { settle = resolve; });
    try {
      native.current = await bridge.getStatus();
      if (native.current?.customerHandoffActive === true) protect(true);
      const data = await client.status();
      if (mounted.current) receive(data);
      settle(data);
      return data;
    } catch (failure) {
      if (mounted.current) setError(activeRef.current
        ? '매장 PC 연결을 확인하고 있습니다. 입력한 서명은 이 화면에 유지됩니다.'
        : '고객 서명 요청을 확인하지 못했습니다. 매장 PC 연결을 확인해 주세요.');
      throw failure;
    } finally {
      inFlight.current = false;
      reading.current = null;
      settle(null);
    }
  }, [bridge, client, protect, receive]);

  // Switch to the empty customer home. No document, submission, or receipt is created.
  const openHome = useCallback(async (lobby) => {
    if (opening.current || paused.current || activeRef.current || (inFlight.current && !reading.current)) return;
    const actor = latest.current.status;
    const same = value => ['realmId', 'storeId', 'deviceId', 'authorityInstanceId', 'actorId', 'localActorId', 'benefitSessionGeneration']
      .every(key => actor?.[key] === value?.[key]);
    let left = document.hidden;
    const visible = () => { if (document.hidden) left = true; };
    const ready = () => mounted.current && !paused.current && !activeRef.current && !left
      && (lobby ? latest.current.autoLobby && isLobbyDevice(latest.current.status) : latest.current.staffReady)
      && !latest.current.dirty && !latest.current.recording && same(latest.current.status);
    if (!ready() || pending?.id) {
      setStandbyError(pending?.id ? '이미 준비된 고객 요청을 먼저 확인해 주세요.' : '작성 중인 내용을 저장하고 녹음을 끝낸 뒤 다시 눌러 주세요.');
      return;
    }
    const poll = reading.current;
    let timer;
    document.addEventListener('visibilitychange', visible);
    opening.current = true; setBusy(true); setStandbyError('');
    try {
      if (poll) {
        const fresh = await Promise.race([poll, new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); })]);
        if (fresh?.customerHandoffActive !== false || fresh.pendingHandoff?.id) {
          if (mounted.current) setStandbyError('연결 상태와 고객 요청을 확인한 뒤 다시 눌러 주세요.');
          return;
        }
      }
      native.current = await bridge.getStatus();
      if (native.current?.customerHandoffActive === true) { protect(true); return; }
      if (!ready() || !same(native.current) || (lobby && !isLobbyDevice(native.current))) {
        if (mounted.current) setStandbyError('직원 계정과 작성 중인 내용을 확인한 뒤 다시 눌러 주세요.');
        return;
      }
      if (!standbyRequest.current || standbyRequest.current.lobby !== lobby || !same(standbyRequest.current.actor)) {
        standbyRequest.current = { actor, lobby, id: crypto.randomUUID() };
      }
      const data = await (lobby ? client.lobby : client.standby)(standbyRequest.current.id);
      standbyRequest.current = null;
      if (mounted.current) receive(data);
    } catch (failure) {
      // If the native gate persisted before the reply was lost, never show a staff screen on retry.
      try {
        native.current = await bridge.getStatus();
        if (native.current?.customerHandoffActive === true) { protect(true); return; }
      } catch { /* keep the current protection */ }
      const code = failure?.code ?? failure;
      if (lobby) {
        if (code === 'CUSTOMER_PORTAL_PC_ACCOUNT_CHANGED') standbyRequest.current = null;
        if (mounted.current) setStandbyError(code === 'CUSTOMER_PORTAL_DEVICE_BUSY' || code === 'FIELD_BUSY'
          ? '진행 중인 업무를 먼저 마쳐 주세요.'
          : '매장 PC에서 원장 로그인과 Wi-Fi 연결을 확인해 주세요.');
        return;
      }
      if (mounted.current) setStandbyError(code === 'FIELD_LOCK_REQUIRED'
        ? '안드로이드 설정에서 기기 화면 잠금을 확인해 주세요. 직원 PIN은 앱에서만 사용합니다.'
        : code === 'CUSTOMER_PORTAL_PC_ACCOUNT_CHANGED'
          ? '매장 PC와 태블릿 양쪽에 같은 원장 계정으로 로그인해 주세요.'
          : code === 'CUSTOMER_PORTAL_DEVICE_BUSY'
            ? '진행 중인 고객 업무를 마쳐 주세요.'
            : '고객 화면이 열리지 않았습니다. 기기를 건네지 말고 PC 버전과 원장 로그인, 매장 Wi-Fi를 확인해 주세요.');
    } finally {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
      opening.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [bridge, client, pending?.id, protect, receive]);

  const standby = useCallback(() => openHome(false), [openHome]);
  const startLobby = useCallback(() => openHome(true), [openHome]);
  const begin = useCallback(async () => {
    if (opening.current || !pending?.id || paused.current || (inFlight.current && !reading.current)) return;
    const actor = latest.current.status;
    const ready = () => mounted.current && !paused.current && !activeRef.current && !document.hidden
      && latest.current.staffReady && !latest.current.dirty && !latest.current.recording
      && ['realmId','storeId','deviceId','actorId','localActorId','benefitSessionGeneration']
        .every(key => actor?.[key] === latest.current.status?.[key]);
    if (!ready()) {
      setError('작성 중인 내용을 저장하고 녹음을 끝낸 뒤 고객 화면을 열어 주세요.'); return;
    }
    // A routine four-second poll may already own the bridge. Keep exactly one tap
    // for its result, never for a replacement request or a later screen.
    const poll = reading.current;
    let left = false, timer;
    const cancelIfHidden = () => { if (document.hidden) left = true; };
    document.addEventListener('visibilitychange', cancelIfHidden);
    opening.current = true; setBusy(true); setError('');
    try {
      if (poll) {
        const fresh = await Promise.race([poll, new Promise(resolve => {
          timer = setTimeout(() => resolve(null), 3000);
        })]);
        if (left || !ready() || fresh?.customerHandoffActive !== false ||
            fresh.pendingHandoff?.id !== pending.id || fresh.pendingHandoff?.state !== pending.state) {
          if (mounted.current) setError('고객 요청과 작성 상태를 다시 확인하고 화면을 열어 주세요.');
          return;
        }
      }
      native.current = await bridge.getStatus();
      if (left || !ready()) {
        if (mounted.current) setError('작성 중인 내용을 저장한 뒤 고객 화면을 다시 열어 주세요.');
        return;
      }
      const data = await client.begin({ id: pending.id });
      if (mounted.current) receive(data);
    } catch (failure) {
      // begin may have persisted protection before the network reply failed.
      try { native.current = await bridge.getStatus(); if (native.current?.customerHandoffActive === true) protect(true); } catch { /* keep the current protection */ }
      if (mounted.current) setError(failure?.message || '고객 화면을 열지 못했습니다. 매장 PC 연결을 확인해 주세요.');
    } finally {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', cancelIfHidden);
      opening.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [bridge, client, pending?.id, pending?.state, protect, receive]);

  useEffect(() => {
    mounted.current = true;
    const changed = event => {
      if (event.detail?.active === true) protect(true);
      // An event alone does not clear the React gate: first read the PC status.
      if (event.detail?.active === false) void refresh().catch(() => {});
    };
    window.addEventListener('bodyconditioner:customer-handoff', changed);
    return () => { mounted.current = false; window.removeEventListener('bodyconditioner:customer-handoff', changed); };
  }, [protect, refresh]);
  useEffect(() => { if (status?.customerHandoffActive === true) protect(true); }, [status?.customerHandoffActive, protect]);
  const waiting = !!(autoLobby && isLobbyDevice(status) && !active && !suspended && !dirty && !recording && !pending);
  useEffect(() => {
    if (!waiting) return;
    // Start once for this binding. Never retry on render, a staff login or a hidden WebView.
    const open = () => { if (!document.hidden) void startLobby(); };
    const first = setTimeout(open, 160);
    window.addEventListener('online', open);
    document.addEventListener('visibilitychange', open);
    return () => {
      clearTimeout(first);
      window.removeEventListener('online', open);
      document.removeEventListener('visibilitychange', open);
    };
  }, [waiting, status?.realmId, status?.storeId, status?.deviceId, status?.authorityInstanceId, startLobby]);
  useEffect(() => {
    if (suspended || !enabled || (!staffReady && !active && status?.customerHandoffActive !== true)) return;
    const check = () => { if (!document.hidden) void refresh().catch(() => {}); };
    check(); const timer = setInterval(check, 4000);
    window.addEventListener('online', check); document.addEventListener('visibilitychange', check);
    return () => { clearInterval(timer); window.removeEventListener('online', check); document.removeEventListener('visibilitychange', check); };
  }, [suspended, enabled, staffReady, active, status?.customerHandoffActive, refresh]);

  const saved = result => setHandoff(previous=>previous?.id===result.id?{id:result.id,state:result.status,document:null,receipt:result.receipt}:previous);
  const submit = useCallback(async fields => {
    native.current = await bridge.getStatus();
    const result = await client.submit(fields);
    saved(result);
    return result;
  }, [bridge, client]);
  const submitIntake=useCallback(async fields=>{native.current=await bridge.getStatus();const result=await client.submitIntake(fields);saved(result);return result;},[bridge,client]);
  const homeRequest=useRef(null),nextRequest=useRef(null);
  const returnToCustomerHome=useCallback(async()=>{
    if(inFlight.current||!handoff?.id)return;
    inFlight.current=true;setBusy(true);setError('');
    if(homeRequest.current?.id!==handoff.id)homeRequest.current={id:handoff.id,requestId:crypto.randomUUID()};
    try{native.current=await bridge.getStatus();receive(await client.customerHome(homeRequest.current));nextRequest.current=null;}
    catch{setError('매장 PC의 접수를 다시 확인해 주세요. 제출한 내용은 그대로 보관됩니다.');}
    finally{inFlight.current=false;setBusy(false);}
  },[bridge,client,handoff?.id,receive]);
  const startNext=async()=>{
    if(inFlight.current||!customerHome)return;
    inFlight.current=true;setBusy(true);setError('');
    nextRequest.current??={requestId:crypto.randomUUID()};
    try{native.current=await bridge.getStatus();receive(await client.customerNext(nextRequest.current));}
    catch{setError('새 설문을 준비하지 못했습니다. 매장 PC 연결을 확인하고 다시 눌러 주세요.');}
    finally{inFlight.current=false;setBusy(false);}
  };
  useEffect(()=>{
    // Let the open form confirm its own receipt before the native handoff closes.
    if(customerOnly&&['answered','signed','declined'].includes(handoff?.state)&&!terminalApi.ownsSurveySubmission(handoff.id))void returnToCustomerHome();
  },[customerOnly,handoff,returnToCustomerHome,terminalApi]);
  const returnRequest = useRef(null);
  const returnToStaff = async () => {
    if (inFlight.current || customerOnly || !handoff?.id) return;
    inFlight.current = true; setBusy(true); setError('');
    if (returnRequest.current?.id !== handoff.id) returnRequest.current = { id: handoff.id, requestId: crypto.randomUUID() };
    try { native.current = await bridge.getStatus(); receive(await client.returnToStaff(returnRequest.current)); }
    catch (failure) { setError(failure.message || '직원 확인 후 다시 시도해 주세요. 매장 PC에서도 고객 화면을 종료할 수 있습니다.'); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return { active: active || status?.customerHandoffActive === true, handoff, pending, busy, error, begin, standby, standbyError, waiting, startLobby, refresh, returnToStaff,
    customerOnly,customerHome,fieldHome:status?.staffFieldHome === true && status?.customerHandoffActive === true && !handoff,
    returnToCustomerHome,startNext,terminalClient:client,terminalApi,api: { submit,submitIntake } };
}

export function CustomerSignatureHandoffScreen({ controller, bridge = pairedHubClient, staffLedgerAvailable = false, onStaffField }) {
  const terminalApi=controller.terminalApi;
  const [returnConfirmation,setReturnConfirmation]=useState(null);
  const requestStaffReturn=()=> {
    if (controller.customerOnly || !controller.handoff?.id || controller.busy) return;
    if (controller.handoff.state === 'prepared') setReturnConfirmation(controller.handoff.id);
    else void controller.returnToStaff();
  };
  useEffect(() => {
    let alive = true;
    const ready = () => {
      if (document.hidden) return;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (alive) void bridge.customerSignatureUiReady().catch(() => {});
      }));
    };
    ready();
    window.addEventListener('bodyconditioner:shop-presence', ready);
    document.addEventListener('visibilitychange', ready);
    return () => { alive = false; window.removeEventListener('bodyconditioner:shop-presence', ready); document.removeEventListener('visibilitychange', ready); };
  }, [bridge, controller.handoff?.id]);
  return <>
    {controller.error && <p className="customer-signature-connection-note" role="status">{controller.fieldHome && !controller.customerOnly
      ? '설문·장부를 이용하려면 매장 Wi-Fi와 PC 연결을 확인해 주세요.' : controller.error}</p>}
    {(controller.customerOnly||controller.fieldHome)&&terminalApi&&(!controller.handoff?.document||['self_intake','ledger_ack'].includes(controller.handoff.document.kind))?<CustomerTerminalWorkspace api={terminalApi} restoredHandoff={controller.handoff} storeName={controller.handoff?.document?.storeName||'바디컨디셔너'} scopeKey="registered-customer-terminal"
      onStaffField={onStaffField && !controller.busy && (controller.customerHome || controller.fieldHome) ? onStaffField : undefined}
      deviceSettings={(controller.customerHome || controller.fieldHome) && !controller.busy
        ? enter => <MobileDeviceSettings onStaffField={enter} /> : null}
      tabletCaptionClient={controller.customerHome ? liveCaptionClient : null} staffLedgerClient={staffLedgerAvailable && controller.customerHome ? controller.terminalClient : null}/>:controller.customerHome?<main className="customer-terminal-home"><span className="customer-signature-status-mark" aria-hidden="true">BC</span><h1>상담 설문·서명</h1><p>새로 오신 고객님은 설문을 시작해 주세요.<br/>확인할 서명 문서는 직원이 준비하면 이 화면에 표시됩니다.</p><button type="button" className="primary-button" disabled={controller.busy} onClick={()=>void controller.startNext()}>{controller.busy?'설문 준비 중…':'새 설문 시작'}</button><p className="customer-terminal-home-note">작성하신 내용은 매장 PC에 보관됩니다.</p></main>:<CustomerSignatureCustomerScreen handoff={controller.handoff} api={controller.api} onRefresh={controller.refresh} />}
    {!controller.customerOnly && controller.handoff?.id && <div className="customer-portal-staff-return mobile-handoff-actions">
      {['answered','signed','declined'].includes(controller.handoff.state) && <button type="button" disabled={controller.busy} onClick={()=>void controller.returnToCustomerHome()}>고객용 대기 화면으로 · 설문·서명 전용</button>}
      <button type="button" disabled={controller.busy} onClick={requestStaffReturn}>직원 화면으로 · 기기 잠금 확인</button>
      <MobileDeviceSettings key={controller.handoff.id} disabled={controller.busy} onStaffReturn={requestStaffReturn} />
    </div>}
    {!controller.customerOnly && returnConfirmation && returnConfirmation===controller.handoff?.id && <ChartUtilityDialog title="고객 화면을 닫을까요?" onClose={()=>setReturnConfirmation(null)}><p>아직 보내지 않은 작성 내용과 서명은 보관되지 않습니다. 이미 매장 PC가 접수한 내용은 유지됩니다.</p><div className="customer-account-row-actions"><button type="button" onClick={()=>setReturnConfirmation(null)}>계속 작성</button><button type="button" disabled={controller.busy} onClick={()=>{setReturnConfirmation(null);void controller.returnToStaff();}}>닫고 직원 확인</button></div></ChartUtilityDialog>}
  </>;
}

export function CustomerSignaturePendingNotice({ controller }) {
  if (!controller.pending) return null;
  return <aside className="customer-signature-pending" aria-label="고객 서명 준비">
    <div><strong>{controller.pending.kind === 'self_intake' ? '고객이 직접 작성할 상담 차트가 준비됐습니다' : '고객 확인 문서가 준비됐습니다'}</strong><p>화면과 고객을 확인한 뒤 기기를 건네 주세요.</p></div>
    <button type="button" className="primary-button" disabled={controller.busy} onClick={() => void controller.begin()}>{controller.busy ? '고객 화면 여는 중…' : controller.pending.kind === 'self_intake' ? '고객 작성 화면 열기' : '고객 서명 화면 열기'}</button>
    {controller.error && <p role="alert">{controller.error}</p>}
  </aside>;
}
