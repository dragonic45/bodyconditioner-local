import { useEffect, useId, useRef, useState } from 'react';
import { isTossConnectionSettingsUnsupported, tossConnectionBusinessNumber, tossConnectionErrorMessage, validateTossConnectionSettings } from './domain/tossConnectionSettings.js';
import './tossConnectionSettings.css';

const stateNames = { unconfigured: '연결 안 됨', connected: '연결됨', stopped: '조회 중지됨', revoked: '연결 확인 필요' };
const time = value => value ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : null;
const actionNames = { status: '연결 상태를 확인하고 있습니다…', start: '확인 문구를 준비하고 있습니다…', verify: '토스에 저장된 확인용 상품을 확인하고 있습니다…', cancel: '확인 요청을 취소하고 있습니다…', stop: '조회 연결을 중지하고 있습니다…' };

export function TossConnectionHeadquartersStatus(props) { return <TossConnectionSettings {...props} readOnly />; }

export function TossConnectionSettings({ api, actor, storeId = null, active = true, readOnly = false, onBusyChange, onAvailabilityChange }) {
  const controlId = useId();
  const supported = ['status', ...(readOnly ? [] : ['start', 'verify', 'cancel', 'stop'])].every(name => typeof api?.[name] === 'function');
  const permitted = ['director', 'hq'].includes(actor?.role);
  const actorScope = JSON.stringify([actor?.id ?? actor?.accountId, actor?.role, actor?.storeId, actor?.authGrantId, actor?.authorizationVersion, storeId, readOnly]);
  const [identityRevision, setIdentityRevision] = useState(0), [report, setReport] = useState(null);
  const [businessNumber, setBusinessNumber] = useState(''), [busy, setBusy] = useState(null), [copying, setCopying] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [uncertain, setUncertain] = useState(false);
  const [unsupportedScope, setUnsupportedScope] = useState(null);
  const [stopConfirmation, setStopConfirmation] = useState(false), [automatic, setAutomatic] = useState(false), [now, setNow] = useState(Date.now());
  const mounted = useRef(false), pending = useRef(null), current = useRef(), reloadQueued = useRef(false), identity = useRef(0), copyingRef = useRef(false);
  const scope = `${actorScope}:${identityRevision}`;
  current.current = { scope, actorScope, identity: identity.current, api, actor, storeId, active, supported, permitted, readOnly, onBusyChange, onAvailabilityChange };
  const data = active && report?.scope === scope ? report.data : null;
  const request = data?.request;
  const connected = data?.connection.state === 'connected';
  const pendingRequest = request && ['pending', 'checking'].includes(request.state);
  const expired = request?.state === 'expired' || pendingRequest && Date.parse(request.expiresAt) <= now;
  const ownsProof = pendingRequest && !!request.challengeTitle;
  const locked = !active || !!busy || copying || uncertain;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; current.current.onBusyChange?.(false); }; }, []);
  useEffect(() => { current.current.onBusyChange?.(!!busy || stopConfirmation); }, [busy, stopConfirmation, scope]);
  useEffect(() => {
    const changed = () => {
      identity.current += 1; reloadQueued.current = false;
      setIdentityRevision(value => value + 1); setReport(null); setBusinessNumber(''); setStopConfirmation(false); setAutomatic(false); setNotice(''); setUncertain(false); setUnsupportedScope(null);
      setError('중앙 연결이 바뀌었습니다. 새 연결을 마친 뒤 상태를 다시 확인해 주세요.');
    };
    window.addEventListener('bc-business-identity-changed', changed);
    return () => window.removeEventListener('bc-business-identity-changed', changed);
  }, []);
  useEffect(() => {
    setReport(null); setBusinessNumber(''); setNotice(''); setError(''); setUncertain(false); setStopConfirmation(false); setAutomatic(false); setUnsupportedScope(null);
  }, [actorScope]);
  useEffect(() => {
    if (!active || !supported || !permitted) return;
    if (pending.current) reloadQueued.current = true;
    else void run('status');
  }, [actorScope, active, supported, permitted]);
  useEffect(() => {
    if (!pendingRequest || !active) return;
    setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pendingRequest, request?.id, active]);
  useEffect(() => {
    if (!active || !automatic || busy || uncertain || readOnly || !ownsProof || expired || request?.state !== 'checking') return;
    const timer = setTimeout(() => void run('verify', { requestId: request.id, requestRevision: request.revision }), 1500);
    return () => clearTimeout(timer);
  }, [active, automatic, busy, uncertain, readOnly, ownsProof, expired, request?.state, request?.id, request?.revision, scope]);

  async function run(action, input = {}) {
    const selected = current.current;
    if (!mounted.current || !selected.active || !selected.supported || !selected.permitted || selected.identity !== identity.current || pending.current) return;
    if (selected.readOnly && action !== 'status') return;
    const token = { scope: selected.scope, identity: selected.identity };
    pending.current = token; setBusy(action); setError(''); setNotice('');
    const valid = () => mounted.current && current.current.active && current.current.scope === token.scope
      && identity.current === token.identity && pending.current === token;
    try {
      const payload = action === 'status' ? selected.readOnly && selected.storeId ? { storeId: selected.storeId } : undefined
        : { ...input, operationId: crypto.randomUUID(), confirmed: true };
      const reply = action === 'status' ? await selected.api.status(payload) : await selected.api[action](payload);
      if (!valid()) return;
      const result = validateTossConnectionSettings(reply, selected.readOnly ? { storeId: selected.storeId ?? undefined } : { sourceStoreId: selected.actor?.storeId });
      setReport({ scope: selected.scope, data: result }); setUnsupportedScope(null); setUncertain(false); setStopConfirmation(false); setNow(Date.now());
      current.current.onAvailabilityChange?.(result.available);
      if (action === 'start' || result.request || result.connection.state === 'connected') setBusinessNumber('');
      if (result.connection.state === 'connected') {
        setAutomatic(false);
        if (action === 'verify') setNotice('토스 연결을 확인했습니다. 확인용 상품은 POS에서 정리해도 됩니다. 실제 결제나 취소를 실행한 것은 아닙니다.');
      } else if (action === 'cancel') { setAutomatic(false); setNotice('확인 요청을 취소했습니다. 기존 자료는 유지합니다.'); }
      else if (action === 'stop') { setAutomatic(false); setNotice('차팅 프로그램의 토스 조회를 중지했습니다. 이미 받은 내역과 수납 장부는 유지합니다.'); }
      else if (action === 'verify' && result.request?.state !== 'checking') { setAutomatic(false); setNotice('저장된 상품을 아직 확인하지 못했습니다. POS의 비판매 설정·문구·저장 여부를 확인한 뒤 다시 확인할 수 있습니다.'); }
    } catch (failure) {
      if (valid()) {
        if (action === 'status' && isTossConnectionSettingsUnsupported(failure)) {
          setUnsupportedScope(selected.scope); setAutomatic(false); current.current.onAvailabilityChange?.(false); return;
        }
        setError(tossConnectionErrorMessage(failure)); setAutomatic(false);
        if (action !== 'status') setUncertain(true);
      }
    } finally {
      if (pending.current === token) pending.current = null;
      if (mounted.current) {
        setBusy(null);
        if (reloadQueued.current && current.current.active) { reloadQueued.current = false; void run('status'); }
      }
    }
  }
  function start(event) {
    event.preventDefault(); if (locked || pending.current) return;
    try { const digits = tossConnectionBusinessNumber(businessNumber); setAutomatic(false); void run('start', { businessNumber: digits }); }
    catch (failure) { setError(tossConnectionErrorMessage(failure)); }
  }
  function verify() {
    if (locked || !ownsProof || expired) return;
    setAutomatic(true); void run('verify', { requestId: request.id, requestRevision: request.revision });
  }
  async function copy(value) {
    if (!value || locked || copyingRef.current || current.current.identity !== identity.current) return;
    const token = { scope: current.current.scope, identity: identity.current };
    copyingRef.current = true; setCopying(true); setNotice('');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(value);
      if (mounted.current && current.current.scope === token.scope && identity.current === token.identity) setNotice('복사했습니다. 토스 POS의 해당 입력란에 붙여넣어 주세요.');
    } catch {
      if (mounted.current && current.current.scope === token.scope && identity.current === token.identity) setError('자동 복사를 완료하지 못했습니다. 아래 코드나 문구를 선택한 뒤 Ctrl+C로 복사해 주세요.');
    } finally { copyingRef.current = false; if (mounted.current) setCopying(false); }
  }

  if (!supported || !permitted || unsupportedScope === scope || data?.available === false) return null;
  const service = data?.serviceCode && <div className="toss-connection-service"><span>서비스 코드</span><code tabIndex={0}>{data.serviceCode}</code><button type="button" disabled={locked} onClick={() => void copy(data.serviceCode)}>서비스 코드 복사</button></div>;
  return <section className="toss-connection-settings" aria-label={readOnly ? '매장 토스 연결 상태' : '토스 POS 연결 설정'} aria-busy={!!busy}>
    <div className="toss-connection-heading"><h2>{readOnly ? '토스 연결 상태' : '토스 POS 연결'}</h2>
      <button type="button" disabled={!active || !!busy || copying} onClick={() => void run('status')}>{uncertain ? '요청 결과 다시 확인' : '연결 상태 다시 확인'}</button></div>
    <div className="toss-connection-feedback">{busy && <p role="status">{actionNames[busy]}</p>}{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}</div>
    {data && <>
      <dl className="toss-connection-overview"><div><dt>연결 상태</dt><dd className="toss-connection-state">{stateNames[data.connection.state]}</dd></div>
        <div><dt>연결 매장</dt><dd>{data.connection.merchantName || (connected ? '연결된 토스 매장' : '매장 확인 후 표시')}</dd></div>
        <div><dt>연결 확인</dt><dd>{time(data.connection.lastConfirmedAt) || '아직 확인하지 않음'}</dd></div>
        <div><dt>마지막 수신</dt><dd>{time(data.connection.lastReceivedAt) || '아직 수신한 내역 없음'}</dd></div></dl>
      {readOnly ? <p>{pendingRequest ? '매장 PC에서 토스 연결 확인을 진행하고 있습니다.' : '연결 확인과 조회 중지는 해당 매장 PC에서 진행할 수 있습니다.'}</p> : <>
        {!connected && <><h3>1. 토스 POS에 서비스 코드 연결</h3>{service}<p>토스 POS → 설정 → 기타설정 → 서비스 연동 → 서비스 코드로 연결에 붙여넣으세요.</p></>}
        {connected && <><p>토스 POS의 주문·결제 내역을 읽어 올 수 있습니다. 실제 수납·환급 장부 반영은 내역을 확인한 뒤 진행합니다.</p><details><summary>서비스 코드와 POS 연결 위치</summary>{service}<p>토스 POS → 설정 → 기타설정 → 서비스 연동 → 서비스 코드로 연결</p></details></>}
        {!connected && pendingRequest && !ownsProof && <p>다른 계정 또는 PC에서 진행 중인 확인이 있습니다. 연결을 시작한 계정·PC에서 이어가세요. 이 요청을 덮어쓰지 않습니다.</p>}
        {!connected && ownsProof && !expired && <div className="toss-connection-proof"><h3>2. 확인용 상품 이름 붙여넣기</h3>
          <p>토스 POS에서 <strong>판매하지 않는 확인용 상품 1개</strong>를 만들고 ‘고객용 채널 노출’을 끈 뒤, 상품 이름에 아래 문구를 붙여넣어 저장하세요. 결제할 필요는 없습니다.</p>
          <p>등록된 확인용 상품으로 매장 관리권한을 확인합니다. 고객에게 보이는지는 토스 POS 설정을 따르며, 이 프로그램의 조회로는 확인할 수 없습니다.</p>
          <label htmlFor={`${controlId}-proof`}>확인용 상품 이름</label><textarea id={`${controlId}-proof`} readOnly spellCheck={false} value={request.challengeTitle} onFocus={event => event.currentTarget.select()} />
          <p>문구 유효 시각: {time(request.expiresAt)} · 연결 확인 뒤 상품을 정리할 수 있습니다.</p>
          <div className="toss-connection-actions"><button type="button" disabled={locked} onClick={() => void copy(request.challengeTitle)}>확인 문구 복사</button>
            <button type="button" className="toss-connection-primary" disabled={locked} onClick={verify}>{request.state === 'checking' ? '확인 이어가기' : 'POS에 저장한 상품 확인'}</button>
            {automatic && <button type="button" disabled={!!busy} onClick={() => setAutomatic(false)}>자동 확인 잠시 멈추기</button>}
            <button type="button" disabled={locked} onClick={() => { setAutomatic(false); void run('cancel', { requestId: request.id, requestRevision: request.revision }); }}>확인 요청 취소</button></div>
          {automatic && request.state === 'checking' && !busy && <p role="status">저장된 상품을 순서대로 확인하고 있습니다. 다음 확인을 이어갑니다…</p>}
        </div>}
        {!connected && expired && <p>이 확인 문구는 만료됐습니다. 기존 상품 이름을 다시 쓰지 말고 상태를 확인한 뒤 새 문구로 시작하세요.</p>}
        {!connected && (!pendingRequest || expired && request?.state === 'expired') && <form className="toss-connection-form" onSubmit={start}>
          <label>토스 POS 매장의 사업자등록번호<input inputMode="numeric" autoComplete="off" value={businessNumber} maxLength={14} placeholder="000-00-00000" disabled={locked} onChange={event => setBusinessNumber(event.target.value)} /></label>
          <button type="submit" className="toss-connection-primary" disabled={locked || !data.serviceCode}>{request ? '새 확인 문구 만들기' : '연결 확인 시작'}</button>
        </form>}
        {connected && <div className="toss-connection-stop">{stopConfirmation ? <><h3>토스 조회 연결을 중지할까요?</h3><p>차팅 프로그램의 조회만 중지합니다. 받은 내역·수납 장부와 토스 POS의 결제 기능은 유지됩니다. POS에서 서비스 자체를 해제하는 조작은 별도입니다.</p><div className="toss-connection-actions"><button type="button" className="toss-connection-danger" disabled={locked} onClick={() => void run('stop', { connectionRevision: data.connection.revision })}>조회 중지하기</button><button type="button" disabled={!!busy} onClick={() => setStopConfirmation(false)}>돌아가기</button></div></>
          : <button type="button" disabled={locked} onClick={() => setStopConfirmation(true)}>토스 조회 연결 중지</button>}</div>}
        <details><summary>연결 범위·문제가 생겼을 때</summary><p>POS에서 만든 주문과 그 주문의 결제를 조회합니다. 단말기에서만 독립적으로 처리한 거래는 포함되지 않습니다. 계정·PC가 바뀌거나 응답이 끊기면 먼저 ‘연결 상태 다시 확인’으로 기존 요청을 이어가세요. 서비스 코드와 확인용 상품을 이용해 이 PC에서 연결을 마칠 수 있습니다.</p></details>
      </>}
    </>}
  </section>;
}
