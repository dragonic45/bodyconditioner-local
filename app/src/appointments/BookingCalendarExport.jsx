import { useId, useLayoutEffect, useRef, useState } from 'react';
import { CaretDown, CalendarPlus, CalendarCheck } from '@phosphor-icons/react';
import { createBookingCalendarPreview } from './bookingCalendarPreview.js';
import './bookingCalendarExport.css';

const messages = {
  BOOKING_UNCERTAIN: '결과를 확인하지 못했습니다. 같은 작업을 다시 요청하기 전에 전용 캘린더와 연결 상태를 확인하세요.',
  BOOKING_ROLE: '현재 매장 PC에서 원장으로 로그인했는지 확인하세요.',
  BOOKING_AUTH: 'Google 권한을 확인해 주세요.',
  BOOKING_OFFLINE: '인터넷 연결을 확인해 주세요.',
  BOOKING_BUSY: '다른 작업이 끝난 뒤 다시 확인해 주세요.',
  BOOKING_CONFIGURATION: '데스크톱 앱용 연결 정보와 쓰기 권한을 확인해 주세요.',
  BOOKING_TIMEOUT: '응답이 늦습니다. 다시 요청하기 전에 연결과 일정을 확인해 주세요.'
};
const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' });
const count = value => Number.isSafeInteger(value) && value >= 0 ? value + '건' : '미확인';

function LinkEditor({ locked, inFlight, onDirtyChange, run, clearFeedback }) {
  const id = useRef(null), secret = useRef(null), consent = useRef(null);
  const [error, setError] = useState('');
  const dirty = useRef(false);
  const notify = useRef(onDirtyChange);
  useLayoutEffect(() => { notify.current = onDirtyChange; });
  useLayoutEffect(() => {
    const fields = [id.current, secret.current, consent.current];
    return () => {
      fields[0].value = fields[1].value = '';
      fields[2].checked = false;
      if (dirty.current) notify.current?.(false);
    };
  }, []);

  function changed(event) {
    clearFeedback();
    setError('');
    if (event.target !== consent.current) consent.current.checked = false;
    dirty.current = !!(id.current.value || secret.current.value || consent.current.checked);
    notify.current?.(dirty.current);
  }

  function clear() {
    id.current.value = secret.current.value = '';
    consent.current.checked = false;
    dirty.current = false;
    notify.current?.(false);
    setError('');
  }

  function connect() {
    if (locked || inFlight.current) return;
    clearFeedback();
    const clientId = id.current.value.trim(), clientSecret = secret.current.value.trim();
    function fail(field, text) {
      setError(text);
      field.current.focus();
    }
    if (clientId.length > 256 || !/^[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(clientId))
      return fail(id, '데스크톱 앱용 클라이언트 ID를 확인해 주세요.');
    if (!/^[a-z0-9_-]{1,256}$/i.test(clientSecret))
      return fail(secret, '클라이언트 보안 비밀을 확인해 주세요.');
    if (!consent.current.checked) return fail(consent, '시험용 자료와 추가 권한을 먼저 확인해 주세요.');
    clear();
    run({ action: 'calendar-link', clientId, clientSecret, accepted: true });
  }

  return <fieldset disabled={locked} className="bce-editor" onChange={changed}>
    <legend>Google 쓰기 권한 연결</legend>
    <p>Gmail 읽기와 별도로 Google에서 권한을 허용하면 앱이 전용 캘린더 한 개를 만듭니다. 네이버 예약은 바뀌지 않습니다.</p>
    <div className="bce-fields">
      <label>클라이언트 ID<input ref={id} type="text" autoComplete="off" spellCheck={false} required /></label>
      <label>클라이언트 보안 비밀<input ref={secret} type="password" autoComplete="off" required /></label>
    </div>
    <label className="bce-consent"><input type="checkbox" ref={consent} required />
      시험용 자료만 사용하며 전용 캘린더 생성과 일정 쓰기 권한을 확인했습니다.</label>
    {error && <p role="alert">{error}</p>}
    <div className="bce-actions">
      <button type="button" className="bce-primary" onClick={connect}>Google 권한 확인하고 전용 캘린더 만들기</button>
      <button type="button" onClick={() => { clear(); id.current.focus(); }}>입력 지우기</button>
    </div>
  </fieldset>;
}

// The demonstration never receives account settings, real notices or connection callbacks.
function CalendarPreview() {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState(null);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);

  async function load() {
    if (running.current) return;
    running.current = true;
    setFailed(false);
    setSteps(null);
    try {
      const result = await createBookingCalendarPreview();
      if (!Array.isArray(result) || !result.length) throw new Error();
      setSteps(result);
    } catch {
      setFailed(true);
    } finally {
      running.current = false;
    }
  }

  return <section className="bce-preview">
    <h3><button type="button" className="bce-preview-toggle" aria-expanded={open} aria-controls={id}
      onClick={() => { setOpen(!open); if (!open) load(); }}>
      <CalendarCheck size={24} aria-hidden="true" />
      <span>가상 예약으로 미리 보기<small>로그인·계정 연결·실제 이메일 없이 체험</small></span>
      <CaretDown size={18} aria-hidden="true" />
    </button></h3>
    <div id={id} hidden={!open} className="bce-preview-body">
      <p>이 PC에서만 보여 주는 예시입니다. 실제 예약과 Google 캘린더는 바뀌지 않습니다.</p>
      {failed ? <div role="alert">예시를 불러오지 못했습니다.
        <button type="button" onClick={load}>다시 보기</button>
      </div> : !steps ? <p role="status">가상 예약을 준비하고 있습니다…</p> :
        <ol aria-label="가상 예약의 단계별 달력 상태">
          {steps.map((step, index) => <li key={index}>
            <span className="bce-order" aria-hidden="true">{index + 1}</span>
            <div>
              <div className="bce-preview-title">
                <strong>{step.label}</strong>
                <span>일정 {count(step.count)}</span>
              </div>
              <p>{step.message}</p>
              {step.count > 0 && <div className="bce-slot"><span>{step.date}</span><span>{step.start} – {step.end}</span></div>}
            </div>
          </li>)}
        </ol>}
    </div>
  </section>;
}

export default function BookingCalendarExport({ gmail, state, busy, onAction, onDirtyChange }) {
  return <>
    <CalendarPreview />
    <CalendarSettings gmail={gmail} state={state} busy={busy} onAction={onAction} onDirtyChange={onDirtyChange} />
  </>;
}

function CalendarSettings({ gmail, state, busy, onAction, onDirtyChange }) {
  const [expanded, setExpanded] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const inFlight = useRef(false), summary = useRef(null), keep = useRef(null), unlink = useRef(null);
  const panelId = useId();
  const hasMail = gmail?.connected === true;
  const known = typeof state?.connected === 'boolean';
  const connected = state?.connected === true;
  const enabled = connected && state.enabled === true;
  const blocked = state?.blocked === true;
  const previewOnly = blocked && !connected;
  const locked = busy || pending || typeof onAction !== 'function';
  const ready = hasMail && gmail.enabled === true;
  const checked = state?.lastSyncedAt && Date.parse(state.lastSyncedAt);
  const status = previewOnly ? '실제 자동 등록 꺼짐' : !known ? '연결 상태 확인 필요' : blocked ? '등록 보류' : !hasMail ? 'Gmail 연결 필요' : !connected ? '쓰기 권한 미연결'
    : !enabled ? '자동 등록 꺼짐' : !ready ? 'Gmail 자동 확인 필요' : '자동 등록 켜짐';

  useLayoutEffect(() => {
    if (!connected) setRemoving(false);
    else if (removing) keep.current?.focus();
  }, [connected, removing]);

  async function run(command) {
    if (locked || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFeedback(null);
    try {
      const result = await onAction(command);
      if (result === false || result?.ok === false) throw result;
      setRemoving(false);
      setFeedback({ text: command.action === 'calendar-sync'
        ? '확인을 마쳤습니다. 대기와 보류 건수를 확인하세요.' : '요청을 마쳤습니다. 현재 연결 상태를 확인하세요.' });
    } catch (error) {
      const code = error?.code;
      const text = typeof code === 'string' && Object.hasOwn(messages, code) ? messages[code]
        : '결과를 확인하지 못했습니다. 다시 요청하기 전에 연결 상태와 전용 캘린더를 확인하세요.';
      setFeedback({ failed: true, text });
    } finally {
      inFlight.current = false;
      setPending(false);
      const button = summary.current;
      if (button && (document.activeElement === document.body || button.closest('section').contains(document.activeElement))) {
        button.focus();
      }
    }
  }

  return <section className="booking-calendar-export">
    <h3><button type="button" className="bce-summary" ref={summary} aria-expanded={expanded} aria-controls={panelId}
      onClick={() => setExpanded(!expanded)}>
      <CalendarPlus size={24} aria-hidden="true" />
      <span>Google 캘린더 자동 등록<small>{status}{connected && state.held > 0 && ' · 보류 ' + count(state.held)}</small></span>
      <CaretDown size={18} aria-hidden="true" />
    </button></h3>
    {pending && <p role="status">요청을 처리하고 있습니다…</p>}
    {!previewOnly && feedback && <p role={feedback.failed ? 'alert' : 'status'}>{feedback.text}</p>}
    {previewOnly ? <div hidden={!expanded} id={panelId} className="bce-body">
      <p className="bce-callout">예약 정보 이용 범위를 확인할 때까지 실제 자동 등록은 꺼져 있습니다. 위의 ‘가상 예약으로 미리 보기’에서 동작을 확인하세요.</p>
    </div> : <div hidden={!expanded} id={panelId} className="bce-body">
      <p>Gmail에서 확인한 확정 시간만 전용 캘린더에 <strong>‘예약’</strong>으로 추가합니다. 변경·취소는 이 앱이 만든 일정에만 반영합니다.</p>
      <p className="bce-warning">시험용 자료만 사용하세요. 실제 메일은 연결하지 마세요. 실제 네이버 예약 자료는 별도 허용이 필요합니다.</p>
      {!known && <p className="bce-callout">‘새로 확인’에서 연결 상태를 확인해 주세요.</p>}
      {!hasMail && <p className="bce-callout">아래 Gmail의 ‘연결 설정’에서 먼저 연결해 주세요.</p>}
      {hasMail && !ready && <p className="bce-callout">아래 Gmail에서 ‘자동 확인 켜기’를 눌러 주세요.</p>}
      {blocked && <p className="bce-warning">자동 등록이 보류됐습니다. 권한과 전용 캘린더 상태를 확인하세요.</p>}
      {!blocked && state?.message && <p className="bce-callout">{typeof state.message === 'string' && Object.hasOwn(messages, state.message)
        ? messages[state.message] : '연결 상태와 전용 캘린더를 확인해 주세요.'}</p>}
      {connected && <>
        <dl>{[['등록 대기', state.pending], ['보류', state.held], ['반영', state.written]].map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{count(value)}</dd></div>)}</dl>
        <p className="bce-time">{Number.isFinite(checked) ? '마지막 확인 ' + time.format(checked) + ' (한국 시간)' : '아직 확인 전'}</p>
        {state.held > 0 && <p>보류된 예약은 원래 알림과 일정을 대조하세요.</p>}
        {state.unresolved > 0 && <p>결과 미확인 {count(state.unresolved)}. 반영 건수는 이 PC에서 확인한 수치입니다. 자동 등록을 켠 뒤 ‘미결 작업 확인’으로 기존 일정을 조회하세요. 보류된 변경은 다시 보내지 않습니다.</p>}
        {!removing ? <div className="bce-actions">
          <button type="button" className="bce-primary" disabled={locked || (!enabled && (blocked || !ready))}
            onClick={() => run({ action: 'calendar-switch', enabled: !enabled })}>{enabled ? '자동 등록 끄기' : '자동 등록 켜기'}</button>
          <button type="button" disabled={locked || !hasMail || blocked || !enabled}
            onClick={() => run({ action: 'calendar-sync' })}>미결 작업 확인</button>
          <button type="button" ref={unlink} disabled={locked} onClick={() => { setFeedback(null); setRemoving(true); }}>자동 등록 연결 해제</button>
        </div> : <div className="bce-callout">
          <strong>전용 캘린더 연결을 해제할까요?</strong>
          <p>이미 등록한 일정과 전용 캘린더는 남습니다. 이후 변경·취소는 자동으로 반영되지 않습니다.</p>
          <div className="bce-actions">
            <button type="button" ref={keep} disabled={locked} onClick={() => { setRemoving(false); requestAnimationFrame(() => unlink.current?.focus()); }}>연결 유지</button>
            <button type="button" className="bce-danger" disabled={locked}
              onClick={() => run({ action: 'calendar-unlink', accepted: true })}>연결 해제하기</button>
          </div>
        </div>}
      </>}
      <p>이름·전화번호·매장명·예약번호·메일 원문은 보내지 않습니다. 달력을 공유하면 다른 사람에게도 예약 시간이 보입니다.</p>
      <p>기존 캘린더 읽기와 별개이며 설정 전 알림은 등록하지 않습니다. 원장 PC를 켜고 원장으로 로그인한 상태에서 Gmail 자동 확인을 켜 두세요.</p>
      {known && !connected && hasMail && !blocked && <LinkEditor locked={locked} inFlight={inFlight}
        clearFeedback={() => setFeedback(null)} onDirtyChange={onDirtyChange} run={run} />}
    </div>}
  </section>;
}
