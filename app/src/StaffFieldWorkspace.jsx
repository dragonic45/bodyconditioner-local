import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ClipboardText, LockKey, WifiHigh } from '@phosphor-icons/react';
import { createStaffFieldSession, fieldNotice } from './staffFieldSession.js';
import AssignedChartPanel from './AssignedChartPanel.jsx';
import './staffField.css';

const IDLE = 10 * 60 * 1000;

export default function StaffFieldWorkspace({ terminal = false, prepare = false, onExit, invoke, member = null }) {
  const [session, show] = useState(null), [busy, wait] = useState(false);
  const [local, useLocal] = useState(!prepare), [error, warn] = useState('');
  const [name, identify] = useState(''), [pin, type] = useState('');
  const attempt = useRef(null), alive = useRef(false), lastUse = useRef(Date.now());
  const exitCallback = useRef(onExit);
  exitCallback.current = onExit;
  const exitLabel = member ? '회원 로그아웃' : terminal ? '설문·장부로' : '로그인 화면으로';
  const cancel = useCallback(() => {
    const previous = attempt.current;
    attempt.current = null;
    previous?.close();
  }, []);
  const reset = useCallback((code, prepare = false) => {
    cancel();
    if (!alive.current) return;
    wait(false); show(null); type(''); identify(''); warn(code ? fieldNotice(code) : ''); useLocal(!prepare);
  }, [cancel]);
  const exit = () => { cancel(); onExit(); };
  useEffect(() => {
    alive.current = true;
    const lock = () => {
      reset('FIELD_IDLE');
      // Remount the customer home so its native privacy cover is acknowledged only after safe paint.
      if (terminal) exitCallback.current();
    };
    const hidden = () => { if (document.hidden) lock(); };
    const touch = () => { lastUse.current = Date.now(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', lock);
    window.addEventListener('bodyconditioner:staff-field-closed', lock);
    for (const event of ['pointerdown','keydown','input','scroll']) document.addEventListener(event, touch, true);
    const idle = setInterval(() => {
      if (Date.now() - lastUse.current >= IDLE) { touch(); lock(); }
    }, 5000);
    return () => {
      alive.current = false;
      cancel(); clearInterval(idle);
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', lock);
      window.removeEventListener('bodyconditioner:staff-field-closed', lock);
      for (const event of ['pointerdown','keydown','input','scroll']) document.removeEventListener(event, touch, true);
    };
  }, [reset, cancel, terminal]);
  useEffect(() => {
    if (!session) return;
    const owner = attempt.current;
    let running = false;
    const expire = setTimeout(() => {
      if (owner === attempt.current) reset('FIELD_LOCAL_EXPIRED', true);
    }, Math.max(0, session.expiresAt - Date.now()));
    const monitor = setInterval(async () => {
      if (running || owner !== attempt.current) return;
      running = true;
      try {
        const end = await owner.inspect();
        if (owner === attempt.current && end < session.expiresAt) show({ ...session, expiresAt:end });
      } catch { /* A failed check already closed the matching session. */ }
      finally { running = false; }
    }, 10000);
    return () => { clearTimeout(expire); clearInterval(monitor); };
  }, [session, reset]);

  async function signIn(event) {
    event.preventDefault();
    if (attempt.current || !name.trim() || !/^[0-9]{6}$/.test(pin)) return;
    const owner = createStaffFieldSession({ invoke, onLock: code => {
      if (owner === attempt.current) reset(code);
    } });
    attempt.current = owner;
    wait(true); warn(''); type('');
    try {
      const current = await owner.enter({ staffId: name.trim(), pin, local, workspaceId:member?.workspaceId });
      if (attempt.current !== owner || !alive.current) return;
      if (document.hidden) { reset('FIELD_IDLE'); return; }
      identify(''); show(current);
    } catch (reason) {
      if (attempt.current !== owner) return;
      attempt.current = null;
      warn(fieldNotice(reason));
      if (['FIELD_NOT_PREPARED','FIELD_LOCAL_EXPIRED'].includes(reason.code)) useLocal(false);
    } finally {
      if (alive.current && (!attempt.current || attempt.current === owner)) wait(false);
    }
  }

  if (session) return <AssignedChartPanel {...session} exitLabel={exitLabel}
    onLogout={exit} onReconnect={() => reset('',true)} />;
  return <main className="sf-shell" aria-label="직원 차팅 로그인">
    <section className="sf-card" aria-labelledby="sf-title">
      <button className="sf-back" type="button" onClick={exit}>
        <ArrowLeft size={18} weight="bold" />{exitLabel}
      </button>
      <div className="sf-heading">
        <span><ClipboardText size={30} weight="duotone" aria-hidden="true"/></span>
        <div><p>BODY CONDITIONER</p><h1 id="sf-title">직원 차팅</h1></div>
      </div>
      {member && <p className="mm-hint">매장 소속을 확인했습니다. 같은 직원의 ID와 PIN으로 연결하면 이 기기의 개인 차트를 선택해 가져올 수 있습니다.</p>}
      {(!member || member.remote) && <div role="group" className="sf-options" aria-label="차트 열기 방식">
        <button type="button" aria-pressed={local} disabled={busy}
          onClick={() => { useLocal(true); warn(''); type(''); }}>{member ? '외부에서 PC 연결' : '기기에서 열기'}</button>
        <button type="button" aria-pressed={!local} disabled={busy}
          onClick={() => { useLocal(false); warn(''); type(''); }}>매장에서 준비</button>
      </div>}
      <p className="sf-help">{local && member ? '이 기기에서 PIN을 확인한 뒤 매장 PC의 담당 차트를 엽니다. 매장에서 먼저 준비한 직원만 연결됩니다.'
        : local ? '보관한 담당 차트와 내 초안을 PC 없이 엽니다. 처음이라면 매장에서 먼저 준비해 주세요.'
        : '매장 Wi-Fi에 연결하고 PC 앱을 열어 주세요. 내 담당 차트를 받아 최대 8시간 동안 이 기기에서 쓸 수 있습니다.'}</p>
      <form onSubmit={signIn} autoComplete="off">
        <label>직원 ID 또는 이름
          <input autoComplete="off" autoCapitalize="none" spellCheck={false} value={name} maxLength={160}
            disabled={busy} onChange={e => { identify(e.target.value); warn(''); }} required placeholder="매장에 등록한 직원 정보" />
        </label>
        <label>직원 PIN
          <input type="password" inputMode="numeric" maxLength={6} pattern="[0-9]{6}" value={pin}
            disabled={busy} onChange={e => { type(e.target.value.replace(/\D/g,'').slice(0,6)); warn(''); }}
            autoComplete="off" required placeholder="숫자 6자리" />
        </label>
        {error && <p role="alert" className="sf-error">{error}</p>}
        <button type="submit" className="sf-submit" disabled={busy || !name.trim() || pin.length !== 6}>
          {busy ? <span role="status">{local && !member ? '기기에서 확인 중…' : '매장 PC에서 확인 중…'}</span>
            : <>{local ? member ? '매장 PC에 연결' : '내 차트 열기' : '담당 차트 준비하고 열기'}<ArrowRight size={18} weight="bold"/></>}
        </button>
      </form>
      <p className="sf-caption">{local ? <><LockKey size={18}/>자리를 비우면 직원 화면이 잠깁니다.</>
        : <><WifiHigh size={19}/>준비할 때는 매장 PC에 직원 정보를 보냅니다.</>}</p>
    </section>
  </main>;
}
