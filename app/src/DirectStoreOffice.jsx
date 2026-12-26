import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowsClockwise, CaretDown, CheckCircle, SealCheck, Storefront, WarningCircle } from '@phosphor-icons/react';
import { ChartUtilityDialog } from './ChartUtilityDialog.jsx';
import { pairedActorMatchesStatus } from './domain/offlineAuthorization.js';
import { benefitBindingFromStatus } from './native/benefitNativeClient.js';
import { invokePairedStoreWorkEntitlementStatus } from './native/pairedHubClient.js';
import './directStoreOffice.css';

const checkedTime = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const features = [['brief', '간략 정리'], ['standard', '기본 분석'], ['deep', '심층 분석']];

function bindingFor(actor, status) {
  if (status?.platform !== 'windows' || !status.networkConnected || status.connectionError || status.reauthRequired
    || actor?.authenticated !== true || actor.role !== 'director' || !pairedActorMatchesStatus(actor, status)) return null;
  try {
    const expected = benefitBindingFromStatus(status);
    if (expected.actorId !== actor.id || expected.authorizationId !== actor.authGrantId || expected.storeId !== actor.storeId
      || (actor.realmId && actor.realmId !== expected.realmId) || (actor.deviceId && actor.deviceId !== expected.deviceId)) return null;
    return expected;
  } catch { return null; }
}

// The desktop bridge is the authority. No local plan, role or previous result
// is enough to present the office as a currently designated store.
function checkedResult(response, expected, action) {
  const data = response?.data;
  if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId
    || response.storeId !== expected.storeId || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false
    || typeof data?.active !== 'boolean' || typeof data.verified !== 'boolean'
    || !Number.isSafeInteger(data.revision) || data.revision < 0
    || typeof data.checkedAt !== 'string' || !Number.isFinite(Date.parse(data.checkedAt))
    || typeof data.operations?.appointments !== 'boolean' || typeof data.operations?.surveys !== 'boolean'
    || (data.active ? !features.every(([key]) => data.credits?.[key] === 0) : data.credits !== null)
    || (data.verified && (action !== 'verify' || !data.active))) return null;
  return data;
}

export default function DirectStoreOffice({ actor, status, onAppointments, onSurveys }) {
  const expected = bindingFor(actor, status);
  // Changing account, session generation or connectivity discards the entire
  // previous view, including an open modal and any late asynchronous answer.
  return <OfficeStatus key={JSON.stringify(expected)} expected={expected} onAppointments={onAppointments} onSurveys={onSurveys} />;
}

function OfficeStatus({ expected, onAppointments, onSurveys }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ busy: null, result: null });
  const poll = useRef(null);
  const key = JSON.stringify(expected);
  useEffect(() => {
    const binding = JSON.parse(key);
    if (!binding) return;
    let pending = false, closed = false, timeout;
    async function refresh(action = 'status') {
      if (closed || pending || document.hidden) return;
      pending = true;
      setState(previous => ({ busy: action, result: action === 'verify' ? previous.result : null }));
      let result = null;
      try {
        const answer = await Promise.race([
          invokePairedStoreWorkEntitlementStatus({ expected: binding, directOffice: { action, requestId: crypto.randomUUID() } }),
          new Promise(resolve => { timeout = setTimeout(() => resolve(null), 15000); }),
        ]);
        result = checkedResult(answer, binding, action);
      } catch { /* Only show a local, non-sensitive recovery message. */ }
      clearTimeout(timeout);
      pending = false;
      if (!closed) setState({ busy: null, result, action });
    }
    poll.current = refresh;
    const visible = () => { if (!document.hidden) void refresh(); };
    const interval = setInterval(() => { if (document.hasFocus()) visible(); }, 60000);
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    visible();
    return () => {
      closed = true;
      poll.current = null;
      clearTimeout(timeout);
      clearInterval(interval);
      window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [key]);

  const { busy, result, action } = state;
  const active = result?.active === true;
  const title = active ? '직영 매장' : busy ? '확인 중' : result ? '본사 이용권' : '확인 필요';
  const Icon = active ? SealCheck : busy || result ? Storefront : WarningCircle;
  const checked = action === 'verify' && result?.verified;
  const availability = value => !result ? '확인 전' : value ? '사용 가능' : '미적용';
  const shortcut = (enabled, navigate, title) => active && enabled && navigate &&
    <button type="button" disabled={!!busy} onClick={() => { setOpen(false); navigate(); }}>{title}</button>;
  return <>
    <button type="button" className="direct-office-trigger" data-office={active ? 'active' : busy || result ? 'normal' : 'unknown'}
      aria-label={`본사 이용권 상태 · ${title}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Icon size={17} weight="bold" aria-hidden="true" />{title}<CaretDown size={12} weight="bold" aria-hidden="true" />
    </button>
    {open && createPortal(<ChartUtilityDialog title="본사 이용권" onClose={() => setOpen(false)}>
      <section className="direct-office-details">
        <div className="direct-office-summary" role="status">
          <Icon size={26} aria-hidden="true" weight="duotone" />
          <div><strong>{active ? '직영 매장 이용 중' : result ? '직영 이용권 미적용' : busy ? '본사에 확인하고 있습니다' : '본사 연결을 확인해 주세요'}</strong>
            {result && <time dateTime={result.checkedAt}>{checkedTime.format(new Date(result.checkedAt))} 확인</time>}
          </div>
          <button type="button" disabled={!expected || !!busy} onClick={() => poll.current?.()}>
            <ArrowsClockwise size={16} aria-hidden="true" />새로고침
          </button>
        </div>
        <p>본사 이용권 상태와 관계없이 개발판의 기존 업무 기능은 그대로 사용할 수 있습니다.</p>
        <dl className="direct-office-access">
          <div><dt>예약</dt><dd>{availability(result?.operations.appointments)}
            {shortcut(result?.operations.appointments, onAppointments, '예약 열기')}</dd></div>
          <div><dt>설문</dt><dd>{availability(result?.operations.surveys)}
            {shortcut(result?.operations.surveys, onSurveys, '설문 열기')}</dd></div>
          <div><dt>AI 분석</dt><dd>{availability(active)}</dd></div>
        </dl>
        <h3>AI 차감 기준</h3>
        <dl className="direct-office-credits">
          {features.map(([id, label]) => <div key={id}><dt>{label}</dt>
            <dd>{active ? `${result.credits[id]}크레딧` : availability(false)}</dd></div>)}
        </dl>
        <div className="direct-office-verification">
          <p id="direct-office-help">외부 AI 호출 없이 이 매장의 차감 기준을 확인합니다.</p>
          <button type="button" aria-describedby="direct-office-help" disabled={!active || !!busy}
            onClick={() => poll.current?.('verify')}>{busy === 'verify' ? '점검 중…' : 'AI 차감 점검'}</button>
        </div>
        <div role="status" className="direct-office-outcome">
          {checked ? <><CheckCircle size={18} weight="fill" aria-hidden="true" />점검 완료 · 세 분석 모두 0크레딧입니다.</>
            : action === 'verify' ? '차감 기준을 확인하지 못했습니다. 이용권 상태를 다시 확인해 주세요.' : null}
        </div>
      </section>
    </ChartUtilityDialog>, document.body)}
  </>;
}
