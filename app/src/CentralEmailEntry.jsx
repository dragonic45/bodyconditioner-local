import { useEffect, useRef, useState } from 'react';
import { PcSignupConsent } from './PcSignupConsent.jsx';
import { pcSignupConsent } from './domain/pcAccountLifecycle.js';
import { centralLoginEmail, centralPasswordValid } from './domain/headquartersAuthentication.js';
import { directoryId, directoryLogin, directoryName } from './domain/headquartersDirectory.js';
import './storeSelfRegistration.css';
import './centralEmailEntry.css';

export async function desktopEmailEntry(action, input = {}) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('desktop_first_run', { action: 'email-entry', input: { action, ...input } });
}
const titles = { signup: '이메일로 새 매장 가입', find: '가입 계정 찾기', recover: '이메일 로그인 비밀번호 재설정' };
const text = (error, purpose) => {
  const code = error?.code ?? '';
  if (code === 'HQ_CENTRAL_EMAIL_LOCAL_STORAGE_UNAVAILABLE') return '이 PC의 이메일 인증 요청 저장소를 준비하지 못했습니다. Windows 사용자 폴더의 여유 공간과 접근 권한을 확인한 뒤 ‘같은 요청의 결과 다시 확인’을 눌러 주세요. 계속되면 고객지원에 ‘인증 저장소 오류’로 문의해 주세요. 기존 매장 자료와 직원 PIN은 유지됩니다.';
  if (/CODE_INVALID/.test(code)) return '인증번호가 맞지 않습니다. 메일에 표시된 여섯 자리 번호를 확인하세요.';
  if (/EMAIL_DAILY_LIMIT/.test(code)) return '오늘의 메일 발송 한도에 도달했습니다. 한국 시간 다음 오전 9시 이후 다시 시도해 주세요. 다른 로그인 방법이 있다면 이용할 수 있습니다.';
  if (/EMAIL_MONTHLY_LIMIT/.test(code)) return '최근 31일의 메일 발송 한도에 도달했습니다. 시간이 지나 이전 발송분이 한도에서 빠지면 다시 보낼 수 있습니다. 다른 로그인 방법이 있다면 이용해 주세요.';
  if (/TRY_LATER/.test(code)) return '메일을 다시 보내기까지 잠시 기다려 주세요. 1분 간격과 시간당 발송 한도를 적용합니다.';
  if (/EXHAUSTED/.test(code)) return '인증번호 입력 시도 횟수를 모두 사용했습니다. 요청 상태를 확인한 뒤 새 번호를 받으세요.';
  if (/EXPIRED/.test(code)) return '인증 유효시간이 지났습니다. 현재 요청의 상태를 다시 확인하세요.';
  if (/SUPERSEDED/.test(code)) return '새 요청으로 바뀌어 이전 번호를 사용할 수 없습니다. 현재 요청을 확인하세요.';
  if (/BINDING_MISMATCH/.test(code)) return '이 PC의 요청이 화면과 일치하지 않습니다. 이전 화면으로 돌아가 현재 진행 중인 요청을 확인하세요.';
  if (/RESPONSE_INVALID|NOT_READY/.test(code)) return '인증 상태를 확인할 수 없습니다. 번호를 입력하거나 메일을 다시 요청하기 전에 결과를 확인하세요.';
  if (/EMAIL_IN_USE/.test(code)) return '매장 등록 결과를 확인한 뒤 가입 계정 찾기에서 기존 업무 계정을 확인하세요.';
  if (/CONFIGURATION|UNAVAILABLE|ISSUER/.test(code)) return '인증 또는 PC 등록 서비스의 준비를 확인하지 못했습니다. 같은 요청의 결과를 다시 확인해 주세요.';
  if (/SOURCE|LOCAL|AUTHORITY|NEW_PC|NOT_EMPTY|EMAIL_CHANGED/.test(code)) return '계정 또는 PC 연결 상태가 바뀌었습니다. 결과를 다시 확인하세요. 기존 자료와 권한은 유지됩니다.';
  if (/DELIVERY_FAILED/.test(code)) return '메일 발송을 확인하지 못했습니다. 같은 요청의 결과를 먼저 확인하세요. 이전 번호는 사용하지 마세요.';
  if (/INPUT_INVALID/.test(code)) return '입력한 이메일·계정명과 비밀번호 조건을 확인해 주세요.';
  const requestName = { signup: '가입', find: '계정 찾기', recover: '비밀번호 재설정' }[purpose] ?? '인증';
  return `${requestName} 처리 결과를 확인하지 못했습니다. 메일을 다시 보내기 전에 같은 요청의 결과를 다시 확인해 주세요.`;
};
const verificationStates = new Set(['sending', 'sent', 'verified', 'consumed', 'failed', 'superseded', 'exhausted', 'expired']);
const pcStages = new Set(['connection_pending', 'pin_required', 'completed']);
const resendStates = new Set(['sent', 'failed', 'superseded', 'exhausted', 'expired']);
const emptyFields = { storeName: '', displayName: '', loginName: '' };
const initial = value => value?.state === 'ready' || value?.state === 'cancelled';
const validEmail = value => centralLoginEmail(value) && value.split('@')[1].split('.').every(label => label.length <= 63);
const normalizedEmail = value => value?.replace(/@.*$/, domain => domain.toLowerCase());
const timeLabel = at => new Date(at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const statusMessage = {
  sending: '인증메일 발송 중입니다. 잠시 후 같은 요청의 결과를 다시 확인하세요.',
  sent: '메일 발송이 접수됐습니다. 아직 도착하지 않았다면 주소와 스팸함을 확인하세요.',
  failed: '메일 발송을 확인하지 못했습니다. 이 요청의 번호는 사용할 수 없습니다.',
  exhausted: '인증번호 입력 시도 횟수를 모두 사용했습니다. 새 번호가 필요합니다.',
  superseded: '새 요청으로 바뀌어 이 번호는 사용할 수 없습니다. 다른 PC에서 진행 중인지 먼저 확인하세요.',
  expired: '인증번호의 유효시간이 지났습니다. 아래에서 인증메일을 다시 받아 주세요.',
  verified: '업무 이메일을 확인했습니다.',
};

// The bridge binds ordinary actions to its current PC record. Only an explicit
// resend may replace that record, and it keeps the original purpose and input.
function validateSnapshot(next, expected, allowReplacement = false) {
  const invalid = () => { throw { code: 'HQ_CENTRAL_EMAIL_RESPONSE_INVALID' }; };
  const mismatch = () => { throw { code: 'HQ_CENTRAL_EMAIL_BINDING_MISMATCH' }; };
  if (initial(next)) {
    if (typeof next.available !== 'boolean') invalid();
    if (expected?.requestId && next.state !== 'cancelled') mismatch();
    if (next.requestId && expected?.requestId && next.requestId !== expected.requestId) mismatch();
    return;
  }
  const v = next?.verification, result = next?.result;
  if (!next || next.available !== true || !Object.hasOwn(titles, next.purpose) || !directoryId(next.requestId)
    || !validEmail(next.email) || !v || v.operationId !== next.requestId || !Number.isSafeInteger(v.expiresAt)
    || !Number.isSafeInteger(v.retryAt) || v.retryAt <= 0 || v.expiresAt <= 0
    || v.maskedEmail !== next.email[0] + '***@' + next.email.split('@')[1]) invalid();
  if (expected && (expected.purpose !== next.purpose || normalizedEmail(expected.email) !== normalizedEmail(next.email)
    || expected.requestId && !allowReplacement && expected.requestId !== next.requestId
    || Object.keys(emptyFields).some(key => expected.input?.[key] !== next.input?.[key]))) mismatch();
  if (pcStages.has(next.state)) {
    if (next.purpose !== 'signup' || !['consumed', next.state].includes(v.state)) invalid();
    return;
  }
  if (!verificationStates.has(next.state) || v.state !== next.state) invalid();
  if (next.state === 'consumed' && !result) invalid();
  if (!result) return;
  if (result.operationId !== next.requestId) mismatch();
  if (result.schema === 'BC-CENTRAL-EMAIL-RECOVERY-1') {
    if (next.purpose !== 'recover' || next.state !== 'consumed' || !directoryId(result.accountId)) invalid();
  } else if (result.schema !== 'BC-CENTRAL-EMAIL-ACCOUNTS-1' || !Array.isArray(result.accounts)
    || !(next.purpose === 'find' && next.state === 'consumed' || next.purpose === 'recover' && next.state === 'verified')
    || !result.accounts.every(a => directoryId(a?.accountId) && ['director', 'hq'].includes(a.role)
      && Number.isSafeInteger(a.emailRevision) && a.emailRevision > 0
      && Number.isSafeInteger(a.authorizationVersion) && a.authorizationVersion > 0)) invalid();
}

export function CentralEmailEntry({ purpose = 'signup', api = desktopEmailEntry, onBack, onConfigured, onReturnToLogin }) {
  const [snapshot, setSnapshot] = useState(null), [email, setEmail] = useState('');
  const [fields, setFields] = useState(emptyFields);
  const [code, setCode] = useState(''), [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState('');
  const [pin, setPin] = useState(''), [pinAgain, setPinAgain] = useState(''), [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [consent, setConsent] = useState({ privacy: false, terms: false });
  const [clock, setClock] = useState(Date.now), [needsStatus, setNeedsStatus] = useState(false);
  const [cancelPrompt, setCancelPrompt] = useState(false);
  const current = useRef(null), submittedRecovery = useRef(null), pending = useRef(null);
  const ready = initial(snapshot);
  const actualPurpose = ready ? purpose : snapshot?.purpose ?? purpose, title = titles[actualPurpose];
  const v = !ready && snapshot?.verification;
  const expiredAt = now => !!v && ['sent', 'verified', 'sending'].includes(snapshot.state) && now >= v.expiresAt;
  const state = expiredAt(clock) ? 'expired' : snapshot?.state;
  const canResend = !!v && resendStates.has(state) && snapshot.state !== 'sending';
  const retrySeconds = v ? Math.max(0, Math.ceil((v.retryAt - clock) / 1000)) : 0;
  const emailOk = validEmail(email.trim());
  const newInputValid = directoryName(fields.storeName.trim()) && directoryName(fields.displayName.trim()) && directoryLogin(fields.loginName.trim());
  const canBegin = ready && snapshot.available === true && emailOk && (purpose !== 'signup' || newInputValid);
  const verified = state === 'verified' && !needsStatus;
  const accounts = !needsStatus && (verified || state === 'consumed') ? snapshot.result?.accounts : null;
  const choice = accounts?.find(a => a.accountId === selected);
  const passwordOk = centralPasswordValid(password) && password === confirmation;
  const pinOk = /^\d{6}$/.test(pin) && pin === pinAgain;
  const canCancel = !!v && !needsStatus && state !== 'consumed' && !pcStages.has(state);
  const clearSecrets = () => {
    setCode(''); setPassword(''); setConfirmation(''); setPin(''); setPinAgain('');
  };
  const accept = next => {
    pending.current = null;
    setSnapshot(next); setNeedsStatus(false); setClock(Date.now());
    if (next.state === 'cancelled') { setEmail(''); setFields(emptyFields); }
    if (next.requestId !== snapshot?.requestId || initial(next)) setConsent({ privacy: false, terms: false });
    setSelected(next.result?.accounts?.length === 1 ? next.result.accounts[0].accountId : '');
  };
  async function run(action, input = {}, opening = false) {
    if (current.current || (needsStatus && action !== 'status')) return;
    if (action === 'begin' && !canBegin || action === 'cancel' && (!canCancel || !cancelPrompt)
      || action === 'resend' && (!canResend || Date.now() < v.retryAt)
      || action === 'confirm' && (state !== 'sent' || !/^\d{6}$/.test(code))
      || action === 'signup' && (!verified || actualPurpose !== 'signup' || !passwordOk || !consent.privacy || !consent.terms)
      || action === 'recover' && (!verified || actualPurpose !== 'recover' || !choice || !passwordOk)
      || action === 'connect' && state !== 'connection_pending'
      || action === 'find' && (!verified || actualPurpose !== 'find')
      || action === 'recoveryOptions' && (!verified || actualPurpose !== 'recover')
      || action === 'set-pin' && (!pinOk || state !== 'pin_required')) return;
    if (['confirm', 'find', 'recoveryOptions', 'signup', 'recover'].includes(action) && expiredAt(Date.now())) {
      setClock(Date.now()); clearSecrets(); return;
    }
    if (action === 'recover') submittedRecovery.current = { requestId: snapshot.requestId, accountId: input.accountId };
    const ticket = {}; current.current = ticket; setBusy(true); setCancelPrompt(false);
    clearSecrets();
    const previous = !opening && !ready ? snapshot : null;
    if (action !== 'status') pending.current = { expected: action === 'begin' ? input : previous, action };
    const { expected, action: original, reason } = pending.current ?? { expected: previous };
    try {
      let next = await api(action, input);
      if (current.current !== ticket) return;
      // A cancelled record is returned as ready when rechecking a lost reply.
      if (original === 'cancel' && next?.state === 'ready') next = { ...next, state: 'cancelled' };
      validateSnapshot(next, expected, original === 'resend');
      // find consumes the proof. Status on mount or after a lost response must
      // never make that decision for the user.
      if (action === 'confirm' && next.state === 'verified' && next.verification.expiresAt > Date.now()
        && next.purpose !== 'signup' && !next.result) {
        next = await api(next.purpose === 'find' ? 'find' : 'recoveryOptions');
        if (current.current !== ticket) return;
        validateSnapshot(next, expected);
      }
      if (action === 'cancel' && !initial(next)) throw { code: 'HQ_CENTRAL_EMAIL_UNCONFIRMED' };
      const unchanged = initial(next) || previous?.requestId === next.requestId && previous?.state === next.state;
      accept(next);
      if (action === 'status' && reason && unchanged) {
        setError(reason);
        pending.current = { expected: initial(next) ? null : next, reason };
      } else setError('');
    } catch (e) {
      if (current.current !== ticket) return;
      const message = text(e, actualPurpose);
      const wrongCode = action === 'confirm' && e?.code === 'HQ_CENTRAL_EMAIL_CODE_INVALID';
      if (/EMAIL_(DAILY_LIMIT|MONTHLY_LIMIT|TRY_LATER|UNAVAILABLE|CONFIGURATION_REQUIRED)$/.test(e?.code)) {
        pending.current = { expected, action: original, reason: message };
      }
      if (wrongCode) pending.current = null;
      setError(message); setNeedsStatus(!wrongCode);
    } finally {
      if (current.current === ticket) { current.current = null; setBusy(false); }
    }
  }
  useEffect(() => {
    let active = true;
    submittedRecovery.current = null; pending.current = null;
    setSnapshot(null); setEmail(''); setFields(emptyFields); setError(''); clearSecrets(); setNeedsStatus(false);
    setConsent({ privacy: false, terms: false }); setCancelPrompt(false);
    // Defer the first lookup so a discarded StrictMode mount cannot repeat it.
    queueMicrotask(() => { if (active) void run('status', {}, true); });
    return () => { active = false; current.current = null; };
  }, [api, purpose]);
  useEffect(() => {
    if (!v || !statusMessage[state] || !['sent', 'verified', 'sending'].includes(state) && v.retryAt <= clock) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setClock(now);
      if (now >= v.expiresAt) clearSecrets();
    }, 1000);
    return () => clearInterval(timer);
  }, [v, state, retrySeconds > 0]);
  const passwordLabel = actualPurpose === 'signup' ? '새 중앙 비밀번호' : '새 이메일 로그인 비밀번호';
  const recovered = state === 'consumed' && snapshot.result?.schema === 'BC-CENTRAL-EMAIL-RECOVERY-1';
  // The PC also returns its last receipt on a fresh visit to this screen.
  const priorRecovery = recovered && (!submittedRecovery.current || submittedRecovery.current.requestId !== snapshot.requestId
    || submittedRecovery.current.accountId !== snapshot.result.accountId);
  function newRequest() {
    submittedRecovery.current = null; clearSecrets(); setCancelPrompt(false);
    accept({ available: true, state: 'ready' }); setEmail(''); setFields(emptyFields); setError('');
  }
  function returnToLogin() {
    if (onReturnToLogin?.() === false) {
      setError('간편로그인 등 다른 로그인이 진행 중입니다. 먼저 완료하거나 취소한 뒤 다시 눌러 주세요.');
      return;
    }
    onBack();
  }
  return <section className="store-self-registration central-email-entry" aria-label={title} aria-busy={busy}>
    <h3>{title}</h3>
    {priorRecovery ? <>
      <p role="status"><strong>이전 요청에서 비밀번호를 변경했습니다.</strong> 이번에는 새 요청을 시작하지 않았습니다.</p>
      <button type="button" className="primary-button" disabled={busy} onClick={newRequest}>{titles[purpose]} 새 요청 시작</button>
    </> : <p>{actualPurpose === 'signup' ? '이전 방식으로 새 매장과 관리자 계정을 등록하고 이 PC를 연결합니다. 사이트 회원가입은 처음 선택에서 진행하세요.'
      : actualPurpose === 'recover' ? '이전에 등록한 업무 이메일의 PC 로그인 비밀번호를 바꿉니다. 사이트 비밀번호와 직원 PIN은 바뀌지 않습니다.'
        : '이전에 등록한 업무 이메일로 매장 또는 본사 계정을 찾습니다. 사이트 회원가입과 비밀번호 변경은 진행하지 않습니다.'}</p>}
    {v && actualPurpose !== purpose && !['consumed', 'completed'].includes(state) && <p className="central-email-notice">
      이 PC에서 진행 중인 ‘{title}’ 요청을 이어갑니다. ‘{titles[purpose]}’ 요청은 시작하지 않았습니다.
    </p>}
    {busy && <p role="status"><progress aria-label="가입·복구 처리 중" /> 요청을 처리 중입니다. 결과가 나올 때까지 기다려 주세요.</p>}
    {error && <p role="alert">{error}</p>}
    {needsStatus && <p>같은 요청부터 확인하세요. 본사에 접수 기록이 없으면 이 PC가 저장한 신청을 다시 접수할 수 있습니다.</p>}
    {cancelPrompt ? <div className="central-email-notice">
      <p role="status">‘{title}’ 인증을 중단하면 이 번호와 확인 결과를 더 사용할 수 없습니다. 중단하시겠습니까?</p>
      <button type="button" autoFocus disabled={busy} onClick={() => setCancelPrompt(false)}>인증 계속하기</button>
      <button type="button" disabled={busy} onClick={() => run('cancel', { confirmed: true })}>인증 중단 확인</button>
    </div> : <>
    {ready && snapshot.available === true && <form onSubmit={e => { e.preventDefault(); void run('begin', {
      purpose, email: email.trim(), input: purpose === 'signup' ? Object.fromEntries(Object.entries(fields).map(([k, val]) => [k, val.trim()])) : null, confirmed: true,
    }); }}>
      {email && !emailOk && <p className="central-email-hint">이메일 주소의 @ 앞뒤와 도메인의 점을 확인하세요.</p>}
      <label>이메일<input type="email" value={email} required maxLength={254} autoComplete="email" aria-invalid={!!email && !emailOk} readOnly={needsStatus} disabled={busy} onChange={e => setEmail(e.target.value)} /></label>
      {purpose === 'signup' && <>
        <label>매장 이름<input value={fields.storeName} required maxLength={80} disabled={busy || needsStatus} onChange={e => setFields({ ...fields, storeName: e.target.value })} /></label>
        <label>관리자 이름<input value={fields.displayName} required maxLength={80} autoComplete="name" disabled={busy || needsStatus} onChange={e => setFields({ ...fields, displayName: e.target.value })} /></label>
        <label>중앙 계정명<input value={fields.loginName} required maxLength={64} autoComplete="username" disabled={busy || needsStatus} onChange={e => setFields({ ...fields, loginName: e.target.value })} /></label>
        {fields.loginName && !directoryLogin(fields.loginName.trim()) && <p className="central-email-hint">계정명은 영문이나 숫자로 시작하는 3~64자로 입력하세요. 점, 밑줄, 붙임표도 쓸 수 있습니다.</p>}
      </>}
      <button className="primary-button" disabled={busy || needsStatus || !canBegin}>인증메일 받기</button>
    </form>}
    {snapshot?.available === false && <p role="status">이 PC의 이메일 가입·복구 연결이 아직 준비되지 않았습니다. 기존 로그인과 PC 자료는 그대로 사용할 수 있습니다.</p>}
    {v && !needsStatus && statusMessage[state] && <div className="central-email-notice">
      <p role="status">{snapshot.state === 'sending' && state === 'expired'
        ? '표시된 유효시간이 지났습니다. 발송 결과를 다시 확인하세요.' : statusMessage[state]}</p>
      <p>{v.maskedEmail}{['sent', 'verified'].includes(state) && <> · {timeLabel(v.expiresAt)}까지 유효</>}</p>
    </div>}
    {state === 'sent' && !needsStatus && <form onSubmit={e => { e.preventDefault(); void run('confirm', { code }); }}>
      <label>메일의 6자리 인증번호<input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} disabled={busy} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} /></label>
      <button className="primary-button" disabled={busy || !/^\d{6}$/.test(code)}>인증번호 확인</button>
    </form>}
    {canResend && <div className="central-email-resend">
      <button type="button" disabled={busy || needsStatus || retrySeconds > 0}
        onClick={() => run('resend', { requestId: snapshot.requestId, confirmed: true })}>인증메일 다시 받기</button>
      <p>{needsStatus ? '발송 결과를 먼저 ‘같은 요청의 결과 다시 확인’으로 확인해 주세요.'
        : retrySeconds > 0 ? `${timeLabel(v.retryAt)}부터 재요청 가능 · ${retrySeconds}초 남음`
          : '같은 주소로 새 번호를 요청합니다. 새 요청이 접수되면 이전 번호는 사용할 수 없습니다.'}</p>
    </div>}
    {verified && !accounts && actualPurpose !== 'signup' && <button type="button" className="primary-button" disabled={busy}
      onClick={() => run(actualPurpose === 'find' ? 'find' : 'recoveryOptions')}>
      {actualPurpose === 'find' ? '인증한 이메일로 계정 찾기' : '비밀번호를 변경할 계정 확인'}
    </button>}
    {accounts && <div className="central-email-accounts"><h4>{accounts.length ? '확인된 계정' : '이 이메일에 연결된 계정이 없습니다'}</h4>
      {actualPurpose === 'recover' && accounts.length > 1 && <p>비밀번호를 바꿀 계정 하나를 선택해 주세요.</p>}
      {accounts.map(a => <label key={a.accountId}>{actualPurpose === 'recover' && <input type="radio" name="recover-account" checked={a.accountId === selected} disabled={busy} onChange={() => {
        setPassword(''); setConfirmation(''); setSelected(a.accountId);
      }} />}
        {a.storeName} · {a.role === 'director' ? '매장관리자' : '본사 관리자'} · {a.displayName} · 계정명 <strong>{a.loginName}</strong></label>)}
      {actualPurpose === 'find' && accounts.length > 0 && <p>PC 이메일 로그인에는 인증한 이메일과 비밀번호를 사용하세요. 위 계정명은 기존 계정 연결·이전에 사용합니다. 새 PC를 쓰려면 해당 매장의 PC 등록도 필요합니다.</p>}
      {!accounts.length && <p>업무에 쓰던 다른 이메일을 확인하거나 매장관리자에게 등록 상태를 문의하세요.</p>}
    </div>}
    {verified && (actualPurpose === 'signup' || actualPurpose === 'recover' && choice) && <form onSubmit={e => { e.preventDefault(); if (actualPurpose === 'signup' && (!consent.privacy || !consent.terms)) return; void run(actualPurpose === 'signup' ? 'signup' : 'recover', actualPurpose === 'signup' ? { password, consent: pcSignupConsent() } : {
      accountId: choice.accountId, expectedEmailRevision: choice.emailRevision, expectedAuthorizationVersion: choice.authorizationVersion, newPassword: password,
    }); }}>
      <p>{actualPurpose === 'signup' ? '중앙 로그인 비밀번호는 8자 이상, 최대 128자입니다. 기존에 사용하던 긴 비밀번호도 쓸 수 있습니다. 매장 직원의 6자리 PIN과 별개입니다.'
        : 'PC 이메일 로그인 비밀번호는 8자 이상, 최대 128자입니다. 기존에 사용하던 긴 비밀번호도 쓸 수 있습니다. 직원 PIN은 6자리이며 이 화면에서 바뀌지 않습니다.'}</p>
      <label>{passwordLabel}<input type="password" autoComplete="new-password" maxLength={128} value={password} disabled={busy} onChange={e => setPassword(e.target.value)} /></label>
      <label>{passwordLabel} 확인<input type="password" autoComplete="new-password" maxLength={128} value={confirmation} disabled={busy} onChange={e => setConfirmation(e.target.value)} /></label>
      {confirmation && password !== confirmation && <p className="central-email-hint">새 비밀번호가 일치하지 않습니다.</p>}
      {actualPurpose === 'signup' && <PcSignupConsent value={consent} onChange={setConsent} disabled={busy} />}
      <button className="primary-button" disabled={busy || !passwordOk || actualPurpose === 'signup' && (!consent.privacy || !consent.terms)}>{actualPurpose === 'signup' ? '매장·관리자 등록' : '선택 계정의 비밀번호 변경'}</button>
    </form>}
    {!needsStatus && state === 'connection_pending' && <><p>중앙 매장·관리자는 등록됐습니다. 같은 요청으로 이 PC의 연결을 마칩니다.</p>
      <button disabled={busy} onClick={() => run('connect')}>이 PC 등록 이어가기</button></>}
    {!needsStatus && state === 'pin_required' && <form onSubmit={e => { e.preventDefault(); void run('set-pin', { pin }); }}>
      <p>PC 연결이 확인됐습니다. 이 PC에서 평소 업무를 시작할 직원 PIN을 정하세요.</p>
      <label>새 직원 PIN<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={pin} disabled={busy} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} /></label>
      <label>새 직원 PIN 확인<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={pinAgain} disabled={busy} onChange={e => setPinAgain(e.target.value.replace(/\D/g, ''))} /></label>
      <button disabled={busy || !pinOk}>직원 PIN 설정 완료</button>
    </form>}
    {snapshot?.state === 'completed' && <><p role="status">중앙 가입·PC 등록·직원 PIN 설정이 완료됐습니다.{snapshot.restartRequired ? ' 프로그램을 정상 종료하고 다시 실행한 뒤 사용하세요.' : ''}</p>
      <p>다음 본사 연결에는 가입할 때 정한 중앙 계정명과 비밀번호를 사용합니다.</p>{onConfigured && <button disabled={busy} onClick={onConfigured}>PIN 로그인으로 돌아가기</button>}</>}
    {recovered && !priorRecovery && <p role="status">비밀번호 변경을 확인했습니다. 이메일 로그인 화면으로 돌아가 인증한 이메일과 새 비밀번호로 로그인하세요. 기존 로그인 세션은 종료되며 매장 자료·직원 PIN은 유지됩니다.</p>}
    {!recovered && (error || !ready && snapshot && !['completed', 'consumed'].includes(state)) &&
      <button type="button" disabled={busy} onClick={() => run('status')}>같은 요청의 결과 다시 확인</button>}
    {canCancel && <button type="button" disabled={busy} onClick={() => { clearSecrets(); setCancelPrompt(true); }}>현재 인증 요청 중단</button>}
    {canCancel && <p className="central-email-back-hint">돌아가도 요청은 취소되지 않습니다. 주소나 용도를 바꾸려면 현재 인증 요청을 중단하세요.</p>}
    {(recovered && !onConfigured || onReturnToLogin && actualPurpose === 'find' && accounts?.length > 0)
      ? <button type="button" className={priorRecovery ? undefined : 'primary-button'} disabled={busy} onClick={returnToLogin}>이메일 로그인으로 돌아가기</button>
      : <button type="button" disabled={busy} onClick={onBack}>{onConfigured ? '처음 선택으로' : '이전 화면'}</button>}
    {!priorRecovery && !needsStatus && (state === 'consumed' && actualPurpose !== 'signup' || state === 'completed' && purpose !== 'signup') && <button disabled={busy}
      onClick={newRequest}>{titles[purpose]} 새 요청 시작</button>}
    </>}
  </section>;
}

export function CentralEmailRecoveryEntry({ disabled = false, onReturnToLogin }) {
  const [available, setAvailable] = useState(false), [purpose, setPurpose] = useState(null);
  useEffect(() => {
    let active = true;
    import('@tauri-apps/api/core').then(({ invoke }) => invoke('desktop_first_run', { action: 'status' }))
      .then(value => { if (active) setAvailable(value.emailEntry?.enabled === true); }).catch(() => {});
    return () => { active = false; };
  }, []);
  if (!available) return null;
  if (purpose) return <CentralEmailEntry key={purpose} purpose={purpose} onBack={() => setPurpose(null)} onReturnToLogin={onReturnToLogin} />;
  return <div className="central-email-recovery"><button type="button" disabled={disabled} onClick={() => setPurpose('find')}>중앙 가입 계정 찾기</button>
    <button type="button" disabled={disabled} onClick={() => setPurpose('recover')}>이메일 로그인 비밀번호 재설정</button></div>;
}
