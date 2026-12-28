import { ReleaseButton } from './LocalRelease.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ClipboardText, LockKey, WifiHigh } from '@phosphor-icons/react';
import { createStaffFieldSession, fieldNotice, requestTabletRoster } from './staffFieldSession.js';
import AssignedChartPanel from './AssignedChartPanel.jsx';
import { MobileStaffPicker, mobileLoginRoster } from './LocalLanLogin.jsx';
import './staffField.css';

const IDLE = 10 * 60 * 1000;

export default function StaffFieldWorkspace({ terminal = false, prepare = false, onExit, invoke, member = null, localStoreId, refreshStaffDirectory, deviceSecure, volatileOnly = false, relayReady = false }) {
  const [session, show] = useState(null), [busy, wait] = useState(false);
  const [local, useLocal] = useState(!prepare && !volatileOnly), [error, warn] = useState('');
  const [name, identify] = useState(''), [pin, type] = useState('');
  const attempt = useRef(null), alive = useRef(false), lastUse = useRef(Date.now());
  const [manual, setManual] = useState(false);
  const [external, setExternal] = useState(false);
  const allowRelay = relayReady && !!localStoreId && !local && !member;
  const viaRelay = allowRelay && external;
  const [roster, setRoster] = useState(null);
  const tabletPicker = !!localStoreId && terminal && volatileOnly && !member;
  const canChoose = !!localStoreId && !member && !local && !viaRelay &&
    (tabletPicker || (!terminal && !!refreshStaffDirectory));
  const picking = canChoose && !manual;
  const selected = picking && roster?.find(row => row.id === name);
  const ready = picking ? !!selected : !!name.trim();
  function changeEntry(nextLocal, direct = false) {
    setExternal(false); useLocal(nextLocal && !volatileOnly); setManual(direct); type(''); warn('');
    if (localStoreId) identify('');
    if (tabletPicker) setRoster(null);
  }
  useEffect(() => {
    if (!picking || session) return;
    let current = true;
    setRoster(null);
    const timeout = tabletPicker && setTimeout(() => {
      if (current) { current = false; setRoster([]); setManual(true); }
    }, 6000);
    void (async () => {
      let rows = [];
      try {
        const directory = tabletPicker
          ? await requestTabletRoster(invoke)
          : await refreshStaffDirectory({ source: 'hub', throwOnError: true });
        rows = mobileLoginRoster(tabletPicker
          ? directory.filter(row => row?.employmentState === 'active' && row.storeId === localStoreId &&
            typeof row.id === 'string' && row.id.trim() && typeof row.name === 'string' && row.name.trim())
          : directory, localStoreId);
        if (tabletPicker) {
          const names = new Set(), duplicates = new Set();
          for (const row of rows) {
            if (names.has(row.name)) duplicates.add(row.name);
            names.add(row.name);
          }
          rows = rows.map(row => duplicates.has(row.name) ? {...row, name:row.name + ' (' + row.id + ')'} : row);
        }
      } catch { /* Direct ID entry still requires the same PC verification. */ }
      if (!current) return;
      if (timeout) clearTimeout(timeout);
      setRoster(rows);
      if (!rows.length) setManual(true);
    })();
    return () => { current = false; if (timeout) clearTimeout(timeout); };
  }, [picking, session, localStoreId, refreshStaffDirectory, invoke, tabletPicker]);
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
    wait(false); show(null); setManual(false); setRoster(null); type(''); identify(''); warn(code ? fieldNotice(code) : ''); useLocal(!prepare && !volatileOnly);
  }, [cancel, volatileOnly]);
  const exit = () => { cancel(); onExit(); };
  useEffect(() => {
    alive.current = true;
    const lock = () => {
      reset('FIELD_IDLE');
      // Remount the customer home so its native privacy cover is acknowledged only after safe paint.
      if (terminal || volatileOnly) exitCallback.current();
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
  }, [reset, cancel, terminal, volatileOnly]);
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
    if (attempt.current || !ready || !/^[0-9]{6}$/.test(pin)) return;
    const owner = createStaffFieldSession({ invoke, onLock: code => {
      if (owner === attempt.current) reset(code);
    } });
    attempt.current = owner;
    wait(true); warn(''); type('');
    try {
      const current = await owner.enter({ staffId: name.trim(), pin, local, workspaceId:member?.workspaceId, viaRelay });
      if (attempt.current !== owner || !alive.current) return;
      if (document.hidden) { reset('FIELD_IDLE'); return; }
      if (selected && (current.actor.id !== selected.id || current.actor.storeId !== localStoreId)) {
        owner.close(); attempt.current = null; type(''); identify(''); warn(fieldNotice('FIELD_ACCESS_DENIED'));
        return;
      }
      identify(''); setRoster(null); show(current);
    } catch (reason) {
      if (attempt.current !== owner) return;
      attempt.current = null;
      warn(volatileOnly && reason?.code === 'FIELD_STORE_UNAVAILABLE'
        ? '매장 PC에 연결할 수 없습니다. PC 앱과 네트워크를 확인해 주세요.' : fieldNotice(reason));
      if (['FIELD_NOT_PREPARED','FIELD_LOCAL_EXPIRED'].includes(reason.code)) {
        if (localStoreId) { identify(''); setManual(false); }
        useLocal(false);
      }
    } finally {
      if (alive.current && (!attempt.current || attempt.current === owner)) wait(false);
    }
  }

  if (session) return <AssignedChartPanel {...session} exitLabel={exitLabel} volatileOnly={volatileOnly} autoPreview={!!localStoreId && session.online}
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
      <ReleaseButton blocked={busy || !!pin} />
      {member && <p className="mm-hint">매장 소속을 확인했습니다. 같은 직원의 ID와 PIN으로 연결하면 이 기기의 개인 차트를 선택해 가져올 수 있습니다.</p>}
      {!volatileOnly && (!member || member.remote) && <div role="group" className="sf-options" aria-label="차트 열기 방식">
        <button type="button" aria-pressed={local} disabled={busy}
          onClick={() => changeEntry(true)}>{member ? '외부에서 PC 연결' : '기기에서 열기'}</button>
        <button type="button" aria-pressed={!local} disabled={busy}
          onClick={() => changeEntry(false)}>매장에서 준비</button>
      </div>}
      <p className="sf-help">{tabletPicker && picking
        ? '매장 직원 명단에서 본인을 선택하고 직원 PIN을 입력하세요. 차트는 이 기기에 보관하지 않습니다.'
        : volatileOnly
        ? '이름 또는 직원 ID와 PIN으로 매장 PC에 연결합니다. 차트는 이 기기에 보관하지 않습니다.'
        : !local && relayReady ? '매장 PC가 켜져 있으면 외부에서도 직원 PIN으로 연결할 수 있습니다.'
        : local && member ? '이 기기에서 PIN을 확인한 뒤 매장 PC의 담당 차트를 엽니다. 매장에서 먼저 준비한 직원만 연결됩니다.'
        : localStoreId ? local ? '기기 보관함에서 담당 차트와 내 초안을 엽니다. 준비할 때 쓴 직원 ID 또는 이름과 PIN을 입력하세요.'
          : '매장 Wi-Fi에 연결하고 PC 앱을 열어 주세요. 담당 차트와 내 초안만 최대 8시간 보호 보관합니다.'
        : local ? '보관한 담당 차트와 내 초안을 PC 없이 엽니다. 처음이라면 매장에서 먼저 준비해 주세요.'
        : '매장 Wi-Fi에 연결하고 PC 앱을 열어 주세요. 내 담당 차트를 받아 최대 8시간 동안 이 기기에서 쓸 수 있습니다.'}</p>
      <form onSubmit={signIn} autoComplete="off">
        {allowRelay && <label className="sf-external">
          <input type="checkbox" checked={viaRelay} disabled={busy} onChange={e => {
            setExternal(e.target.checked); identify(''); type(''); warn(''); setManual(false); setRoster(null);
          }}/>
          <span>외부 Wi-Fi·핫스팟으로 연결<small>5G·LTE로 접속할 때는 자동으로 연결됩니다.</small></span>
        </label>}
        {picking ? <div className="sf-staff-choice">
          {roster ? <MobileStaffPicker roster={roster} selected={selected} busy={busy}
            choose={id => { identify(id); type(''); warn(''); }} />
            : <span role="status">매장 직원 명단을 확인하고 있습니다.</span>}
          <button type="button" disabled={busy} onClick={() => changeEntry(false, true)}>직원 ID 또는 이름 직접 입력</button>
        </div> : <>
        {canChoose && roster?.length === 0 && <span role="status">명단을 불러오지 못했습니다. 직원 ID 또는 이름을 입력하세요.</span>}
        <label>직원 ID 또는 이름
          <input autoComplete="off" autoCapitalize="none" spellCheck={false} value={name} maxLength={160}
            disabled={busy} onChange={e => { identify(e.target.value); if (localStoreId) type(''); warn(''); }} required placeholder="매장에 등록한 직원 정보" />
        </label>
        {canChoose && <button className="sf-choose-staff" type="button" disabled={busy}
          onClick={() => changeEntry(false)}>직원 명단 다시 보기</button>}
        </>}
        <label>직원 PIN
          <input type="password" inputMode="numeric" maxLength={6} pattern="[0-9]{6}" value={pin}
            disabled={busy || (picking && !selected)} onChange={e => { type(e.target.value.replace(/\D/g,'').slice(0,6)); warn(''); }}
            autoComplete="off" required placeholder="숫자 6자리" />
        </label>
        {error && <p role="alert" className="sf-error">{error}</p>}
        <button type="submit" className="sf-submit" disabled={busy || !ready || pin.length !== 6}>
          {busy ? <span role="status">{local && !member ? '기기에서 확인 중…' : '매장 PC에서 확인 중…'}</span>
            : <>{local ? member ? '매장 PC에 연결' : '내 차트 열기' : volatileOnly ? '담당 차트 열기' : '담당 차트 준비하고 열기'}<ArrowRight size={18} weight="bold"/></>}
        </button>
      </form>
      <p className="sf-caption">{volatileOnly ? <><LockKey size={18}/>앱을 나가거나 10분간 사용하지 않으면 직원 화면이 닫힙니다. 나가기 전에 PC 저장을 확인하세요.</> : localStoreId ? <><LockKey size={18}/>{deviceSecure === true ? '기기 화면 잠금 확인됨.' : deviceSecure === false
        ? '기기 화면 잠금 미설정. 안드로이드 설정에서 PIN·패턴·비밀번호 중 하나를 설정해 주세요.'
        : '기기 화면 잠금이 필요합니다.'} 앱을 나가거나 10분간 사용하지 않으면 보관함이 잠깁니다.</> : local ? <><LockKey size={18}/>자리를 비우면 직원 화면이 잠깁니다.</>
        : <><WifiHigh size={19}/>준비할 때는 매장 PC에 직원 정보를 보냅니다.</>}</p>
    </section>
  </main>;
}
