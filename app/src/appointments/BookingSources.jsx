import { useId, useLayoutEffect, useRef, useState } from 'react';
import './bookingSources.css';
import BookingCalendarExport from './BookingCalendarExport.jsx';

const names = { naver: '네이버 메일', gmail: 'Gmail', calendar: 'Google 캘린더' };
const accountHelp = {
  naver: '네이버 ID 보안설정에서 2단계 인증 관리로 들어가 이 PC용 애플리케이션 비밀번호를 삭제하세요.',
  google: 'Google 계정의 서드 파티 연결에서 해당 앱의 액세스 권한을 삭제하세요. 같은 앱의 다른 연결도 영향을 받을 수 있습니다.'
};
const errors = {
  BOOKING_AUTH: '계정 인증을 확인한 뒤 다시 연결해 주세요.',
  BOOKING_OFFLINE: '인터넷 연결을 확인한 뒤 다시 시도해 주세요.',
  BOOKING_TIMEOUT: '응답이 늦습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.',
  BOOKING_CONFIGURATION: '연결 대상과 인증 설정을 확인해 주세요.',
  BOOKING_READ_FAILED: '알림을 읽지 못했습니다. 연결 상태와 읽기 권한을 확인해 주세요.',
  BOOKING_BUSY: '다른 작업이 끝난 뒤 다시 확인해 주세요.',
  BOOKING_LIMIT: '읽기 한도에 도달했습니다. 잠시 뒤 다시 확인해 주세요.'
};

const timeFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short'
});
function checkedTime(value) {
  return value && Number.isFinite(Date.parse(value)) ? timeFormat.format(new Date(value)) : '아직 확인 전';
}
function address(value) {
  return value.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value);
}
// Keep the label compatible with bookingNotice. Matching against the message belongs to the reader.
function businessLabel(input) {
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(input)) return '';
  const name = input.trim();
  if (!name || name.length > 80) return '';
  const label = name.replace(/\p{Zs}+/gu, ' ');
  if (!/^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ()&+,·_-]*$/.test(label)
      || /https?|www|mailto|token|password|비밀번호|인증번호/i.test(label)
      || /\d(?:[ ()+-]*\d){6}/.test(label)
      || /[가-힣0-9](?:로|길|동|리) *\d+(?:-\d+)?(?:번지| |$)|\d+번지/.test(label)) return '';
  return label;
}
function desktopClient(id, secret) {
  return typeof id === 'string' && id.length <= 256 && /^[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(id)
    && typeof secret === 'string' && /^[a-z0-9_-]{1,256}$/i.test(secret);
}

// Credentials stay only in uncontrolled inputs until the explicit connection request.
function clearFields(root) {
  root?.querySelectorAll('input').forEach(input => {
    if (input.type === 'checkbox') input.checked = false;
    else input.value = '';
  });
}

function ConnectionEditor({ source, connected, locked, onCancel, onChange, onConnect }) {
  const naver = source === 'naver', calendar = source === 'calendar';
  const form = useRef(null), submitting = useRef(false);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState('');
  const [loaded, setLoaded] = useState(false);
  const field = key => form.current.querySelector('[data-field="' + key + '"]');
  useLayoutEffect(() => {
    const root = form.current;
    root.querySelector('input')?.focus();
    return () => clearFields(root);
  }, []);

  function changed(event) {
    setProblem('');
    const key = event.target.dataset.field;
    if (key === 'clientId' || key === 'clientSecret') setLoaded(false);
    if (key !== 'confirm' && key !== 'enabled') field('confirm').checked = false;
    onChange(true);
  }

  async function importClient(event) {
    const input = event.currentTarget, file = input.files?.[0];
    input.value = '';
    if (!file || locked || reading) return;
    setReading(true);
    setLoaded(false);
    field('clientId').value = field('clientSecret').value = '';
    try {
      if (file.size > 65536 || !/\.json$/i.test(file.name)) throw new Error();
      const data = JSON.parse(await file.text());
      const { client_id: id, client_secret: secret } = data?.installed ?? {};
      if (data?.web || data?.type || !desktopClient(id, secret)) throw new Error();
      if (!form.current) return;
      field('clientId').value = id;
      field('clientSecret').value = secret;
      setLoaded(true);
    } catch {
      setProblem('데스크톱 앱용 OAuth JSON 파일(64KB 이하)을 선택하거나 두 값을 직접 입력해 주세요.');
    } finally {
      setReading(false);
    }
  }

  async function submit() {
    if (reading || locked || submitting.current) return;
    const value = key => field(key).value.trim();
    const fail = (key, message) => { setProblem(message); field(key).focus(); };
    const folder = value('folder') || (calendar ? '' : 'INBOX');
    const payload = { source, folder, enabled: field('enabled').checked };
    if (calendar) {
      if (!/^[a-z0-9_-]+@group\.calendar\.google\.com$/i.test(folder) || folder.length > 255)
        return fail('folder', '직접 만든 매장 전용 보조 캘린더 ID를 입력하세요. 기본 캘린더, 이메일 주소, 공유 링크는 사용할 수 없습니다.');
    } else {
      if (folder.length > 255 || (naver ? /[\x00-\x1f\x7f*%]/ : /[^a-z0-9_-]/i).test(folder))
        return fail('folder', naver ? '메일함 이름 하나를 확인해 주세요.' : 'Gmail 라벨 ID 하나를 입력하세요.');
      payload.sender = value('sender').toLowerCase();
      if (!address(payload.sender) || (!naver && !/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@/.test(payload.sender))) return fail('sender', '예약 알림을 보내는 이메일 주소 한 개만 입력하세요.');
      payload.businessName = businessLabel(field('businessName').value);
      if (!payload.businessName) return fail('businessName', '예약 알림에 적힌 업체명만 1~80자로 입력하세요. 연락처, 주소, 링크와 태그는 빼 주세요.');
    }
    if (naver) {
      payload.email = value('email').toLowerCase();
      if (!address(payload.email) || !payload.email.endsWith('@naver.com'))
        return fail('email', '받는 계정은 @naver.com 주소만 연결할 수 있습니다.');
      payload.appPassword = field('appPassword').value;
      if (!payload.appPassword || payload.appPassword.length > 256 || /[\x00-\x20\x7f]/.test(payload.appPassword))
        return fail('appPassword', '2단계 인증에서 발급한 애플리케이션 비밀번호를 공백 없이 입력하세요.');
    } else {
      payload.clientId = value('clientId');
      payload.clientSecret = value('clientSecret');
      if (!desktopClient(payload.clientId, payload.clientSecret))
        return fail('clientId', '데스크톱 앱의 클라이언트 ID와 보안 비밀을 모두 확인하세요.');
    }
    if (!field('confirm').checked) return fail('confirm', '연결 대상과 권한 범위를 확인하고 동의해 주세요.');
    submitting.current = true;
    clearFields(form.current);
    setLoaded(false);
    onChange(false);
    try { await onConnect(payload); }
    finally { submitting.current = false; }
  }

  return <fieldset ref={form} className="bs-editor" disabled={locked || reading} onChange={changed}>
    <legend>{names[source]} {connected ? '다시 연결' : '연결 준비'}</legend>
    {connected && <p>이 PC의 기존 연결을 바꿉니다. 대상과 인증 정보를 다시 입력하세요. 자동 확인을 계속하려면 아래에서 다시 켜세요.</p>}
    {!calendar && <label>예약 알림에 적힌 업체명
      <input data-field="businessName" type="text" autoComplete="off" spellCheck={false} required />
      <small>본문에 적힌 이름을 지점명까지 입력하세요. 띄어쓰기를 제외하고 업체명이 다르면 알림을 제외합니다. 업체명을 읽지 못한 알림은 직접 검토해야 합니다.</small>
    </label>}
    {calendar ? <label>매장 전용 보조 캘린더 ID
      <input data-field="folder" type="text" autoComplete="off" spellCheck={false} required />
      <small>Google 캘린더 설정에서 직접 만든 매장 예약용 캘린더를 선택하세요. ‘캘린더 통합’에서 @group.calendar.google.com으로 끝나는 ID를 복사하세요. 기본 캘린더나 다른 사람이 만든 캘린더는 제외하세요.</small>
    </label> : <div className="bs-fields">
      <label>예약 알림 발신 주소
        <input type="email" data-field="sender" required autoComplete="off" spellCheck={false} />
        <small>신뢰할 수 있는 알림 메일의 보낸 사람 주소 한 개</small>
      </label>
      <label>{naver ? '받을 메일함 이름' : '받을 Gmail 라벨 ID'}
        <input type="text" data-field="folder" autoComplete="off" spellCheck={false} placeholder="INBOX" />
        <small>비워 두면 받은편지함(INBOX)</small>
      </label>
    </div>}
    {naver ? <>
      <p>네이버 메일 환경설정에서 IMAP을 켜고 네이버 ID 보안설정에서 2단계 인증 후 이 PC용 비밀번호를 발급하세요. 로그인 비밀번호는 입력하지 마세요.</p>
      <div className="bs-fields">
        <label>받는 네이버 계정<input data-field="email" type="email" required autoComplete="off" spellCheck={false} placeholder="…@naver.com" /></label>
        <label>애플리케이션 비밀번호<input data-field="appPassword" type="password" required autoComplete="new-password" /></label>
      </div>
    </> : <>
      <p>Google Cloud에서 {calendar ? 'Google Calendar' : 'Gmail'} API를 사용 설정하고 데스크톱 앱용 OAuth 클라이언트를 준비하세요. 연결 시 브라우저에서 본인 계정을 선택해 승인합니다.</p>
      <label className="bs-file">PC용 OAuth JSON 선택
        <input type="file" accept=".json,application/json" onChange={importClient} className="sr-only" />
      </label>
      <small role="status">{reading ? '파일 확인 중…' : loaded ? '클라이언트 ID와 보안 비밀만 채웠습니다.' : '파일을 선택하거나 아래 두 값을 직접 입력하세요. 파일은 공유하지 마세요.'}</small>
      <div className="bs-fields">
        <label>클라이언트 ID<input data-field="clientId" type="text" required autoComplete="off" spellCheck={false} /></label>
        <label>클라이언트 보안 비밀<input data-field="clientSecret" type="password" required autoComplete="new-password" /></label>
      </div>
    </>}
    <div className="bs-permission">
      <strong>연결 권한과 실제 사용 범위</strong>
      {calendar ? <p>Google에 요청하는 일정 읽기 권한은 기본 캘린더를 포함해 본인이 소유한 캘린더에만 적용됩니다. 이 프로그램은 지정한 예약 전용 보조 캘린더에서 일정 제목·설명·시간·상태 등을 읽습니다.</p>
        : <p>{naver ? 'IMAP 권한은 다른 메일함까지 열 수 있으며 읽기 전용으로 제한되지 않습니다.'
          : 'Gmail 읽기 권한은 메일함 전체에 적용됩니다.'} 예약 알림을 찾기 위해 선택한 메일함에서 다른 발신자의 메일도 발신 주소와 제목 등을 확인할 수 있습니다. 지정한 발신자 등 조건에 맞는 메일만 본문을 읽습니다.</p>}
      <p>외부로 메일을 발송하거나 예약을 자동으로 변경하지 않습니다.</p>
      <p>검토 전부터 예약번호와 고객 이름, 전화번호 끝 4자리 등을 이 PC에 저장합니다. 보관이 허용된 자료만 연결하세요.</p>
      <details>
        <summary>검토 정보와 예약번호는 언제 지워지나요?</summary>
        <p>예약을 반영하거나 검토에서 제외하면 고객 이름·전화번호 끝 4자리·담당자명·서비스명·업체명을 즉시 지웁니다. 미결 알림은 마지막 갱신 후 7일이 지난 뒤 다음 정리 때 이 항목을 지웁니다.</p>
        <p>암호화한 예약번호와 대조값·연결 정보는 남을 수 있습니다. 마지막 갱신 또는 결정 시각과 방문일 중 늦은 시점에서 45일이 지난 뒤 다음 정리 때 알림 기록을 지웁니다. 프로그램에 등록한 예약은 별도로 관리합니다.</p>
      </details>
      <label className="bs-check"><input type="checkbox" data-field="confirm" required />
        이 매장의 예약 이행을 위해 {calendar ? '제가 만든 예약 전용 보조 캘린더' : '이 메일함'}에 접근할 권한이 있으며 위 범위에 동의합니다.
        이 프로그램에서 예약 알림을 읽고 보관할 수 있는 자료인지 확인했습니다.
        {naver && ' 2단계 인증에서 발급한 앱 비밀번호를 사용했습니다.'}
      </label>
    </div>
    <label className="bs-check"><input type="checkbox" data-field="enabled" />원장 로그인 중 약 90초마다 자동 확인</label>
    <small>연결을 요청하면 성공 여부와 관계없이 입력란을 비웁니다.</small>
    {problem && <p className="bs-error" role="alert">{problem}</p>}
    <div className="bs-actions">
      <button type="button" className="secondary-button" onClick={onCancel}>입력 취소</button>
      <button type="button" className="primary-button" onClick={submit}>{naver ? '네이버 메일 연결' : 'Google 승인으로 이동'}</button>
    </div>
  </fieldset>;
}

export default function BookingSources({ sources = [], busy, onConfigure, onDisconnect, onPoll, onDirtyChange,
  calendarExport, onCalendar }) {
  const [active, setActive] = useState(null);
  const [pending, setPending] = useState('');
  const [feedback, setFeedback] = useState(null);
  const inFlight = useRef(false), returnTo = useRef(null);
  const edits = useRef({sources:false,calendar:false});
  const [editingCalendar,setEditingCalendar] = useState(false);
  function dirty(form,value) {
    edits.current[form] = value;
    if (form === 'calendar') setEditingCalendar(value);
    onDirtyChange?.(edits.current.sources || edits.current.calendar);
  }
  const id = useId();

  function open(source, mode, button) {
    setFeedback(null);
    returnTo.current = button;
    setActive({ source, mode });
  }
  function close() {
    setActive(null);
    dirty('sources',false);
  }
  useLayoutEffect(() => {
    if (!active && !busy && !pending && returnTo.current) {
      returnTo.current.focus();
      returnTo.current = null;
    }
  }, [active, busy, pending]);

  async function run(callback, payload, success) {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    const { source } = payload;
    setPending(source);
    setFeedback(null);
    try {
      await callback(payload);
      if (active) close();
      setFeedback({ source, message: success });
    } catch (error) {
      const code = error?.code;
      const message = typeof code === 'string' && Object.hasOwn(errors, code)
        ? errors[code] : '작업 결과를 확인하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.';
      setFeedback({ source, message, failed: true });
    } finally {
      inFlight.current = false;
      setPending('');
    }
  }

  return <div className="booking-sources">
    <p>원장만 이 PC에서 연결할 수 있습니다. 자동 확인을 켜면 원장 로그인 중 약 90초마다 읽습니다. 메일과 기존 캘린더 연결은 읽기 전용입니다.</p>
    <p><strong>네이버 예약 고객정보는 다른 고객관리 프로그램에 보관하는 데 제한이 있습니다.</strong> 보관 허용 근거를 확인하기 전에는 실제 메일이나 캘린더를 연결하지 마세요. ‘알림 붙여넣기’에도 같은 제한이 적용됩니다.</p>
    {onCalendar && <BookingCalendarExport gmail={sources.find(item=>item.source === 'gmail')}
      state={calendarExport} busy={Boolean(busy || pending || active)} onAction={onCalendar}
      onDirtyChange={value=>dirty('calendar',value)} />}
    {Object.entries(names).map(([source, name]) => {
      const status = sources.find(item => item.source === source);
      const connected = status?.connected === true, enabled = connected && status.enabled === true;
      const current = active?.source === source;
      const locked = Boolean(busy || pending || editingCalendar || (active && !current));
      const help = accountHelp[source === 'naver' ? 'naver' : 'google'];
      const heading = id + source;
      return <section key={source} className="bs-card" aria-labelledby={heading}>
        <div className="bs-top">
          <div>
            <h3 id={heading}>{name}</h3>
            <span className="bs-state" data-connected={connected}>{connected ? (enabled ? '연결됨 · 자동 확인 켜짐' : '연결됨 · 수동 확인') : '연결 안 됨'}</span>
          </div>
          <button type="button" className="secondary-button" disabled={locked || current || !onConfigure}
            onClick={event => open(source, 'edit', event.currentTarget)}>{connected ? '다시 연결' : '연결 설정'}</button>
        </div>
        {source === 'gmail' && <p>캘린더에 일정이 자동으로 생성되지 않아도 예약 메일을 직접 읽습니다.</p>}
        {source === 'gmail' && calendarExport?.connected && <p>Gmail 연결을 교체하거나 해제하면 자동 등록 연결도 해제됩니다. 이미 만든 일정은 남습니다.</p>}
        {source === 'calendar' && <p>매장 전용 보조 캘린더의 일정만 읽기 전용으로 연결합니다. Gmail은 별도로 연결할 수 있습니다.</p>}
        {connected && <>
          <div>
            {[status.accountLabel, status.folderLabel].filter(Boolean).join(' · ')}
            <p>{status.lastCheckedAt ? '마지막 읽기 ' + checkedTime(status.lastCheckedAt) + ' (한국 시간)' : '아직 읽은 적이 없습니다.'}</p>
            {status.more && <strong>읽을 알림이 더 있습니다. 한 번 더 확인하세요.</strong>}
          </div>
          <div className="bs-actions">
            <button type="button" className="primary-button" disabled={locked || current || !onPoll}
              onClick={() => run(onPoll, { source }, '알림 확인을 마쳤습니다.')}>한 번 확인</button>
            <button type="button" className="secondary-button" disabled={locked || current || !onConfigure}
              onClick={() => run(onConfigure, { source, enabled: !enabled }, enabled ? '자동 확인을 껐습니다.' : '자동 확인을 켰습니다.')}>
              {enabled ? '자동 확인 끄기' : '자동 확인 켜기'}</button>
            <button type="button" className="secondary-button" disabled={locked || current || !onDisconnect}
              onClick={event => open(source, 'remove', event.currentTarget)}>연결 해제</button>
          </div>
        </>}
        {status?.message && <p>{status.message}</p>}
        {current && active.mode === 'edit' && <ConnectionEditor source={source} connected={connected}
          locked={locked} onChange={value => { setFeedback(null); dirty('sources',value); }} onCancel={close}
          onConnect={payload => run(onConfigure, payload, '연결 설정을 마쳤습니다. 한 번 확인으로 수신 상태를 확인하세요.')} />}
        {current && active.mode === 'remove' && <div className="bs-permission">
          <strong>이 PC에서 {name} 연결을 해제할까요?</strong>
          <p>이 연결로만 받은 미결 알림은 검토에서 제외합니다. 다른 출처와 합쳐진 알림과 이미 등록한 예약은 남습니다. 연결 해제로 모든 기록이 삭제되지는 않습니다.</p>
          <p>외부 계정의 권한은 별도로 해제해야 합니다. {help}</p>
          <div className="bs-actions">
            <button type="button" className="secondary-button" disabled={locked} onClick={close}>연결 유지</button>
            <button type="button" className="secondary-button bs-remove" disabled={locked || !connected}
              onClick={() => run(onDisconnect, { source }, '이 PC의 연결을 해제했습니다. ' + help)}>이 PC에서 해제</button>
          </div>
        </div>}
        {pending === source && <p role="status">처리 중입니다…</p>}
        {feedback?.source === source && <p role={feedback.failed ? 'alert' : 'status'} className={feedback.failed ? 'bs-error' : 'bs-result'}>{feedback.message}</p>}
      </section>;
    })}
  </div>;
}
