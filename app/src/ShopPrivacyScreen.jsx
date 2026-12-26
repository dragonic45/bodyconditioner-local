import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { shopPrivacy } from './shopPrivacy.js';
import { shopDateKey } from './shopDate.js';
import './shopPrivacy.css';

export function useShopPrivacy({ store = shopPrivacy, onRestored, androidReady = false } = {}) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const callback = useRef(onRestored); callback.current = onRestored;
  const prior = useRef(state.protected);
  useEffect(() => {
    document.documentElement.dataset.shopProtected = state.protected ? 'true' : 'false';
    if (prior.current && !state.protected) void Promise.resolve(callback.current?.()).catch(() => {});
    prior.current = state.protected;
    if (!state.available || state.mode === 'unavailable') return;
    let active = true;
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => {
      if (active && store.getSnapshot() === state) void store.rendered(state.revision).catch(() => {});
    }));
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [state, store]);
  // On a new Android install the first native event can precede React or the
  // bridge. Re-read local status and let the normal two-frame handshake paint
  // the current revision. A timer can never dismiss the native cover itself.
  useEffect(() => {
    if (!androidReady) return;
    const recheckSetup = () => {
      const current = store.getSnapshot();
      if (!document.hidden && (!current.available || current.mode === 'unavailable' || current.mode === 'setup')) {
        void store.refresh();
      }
    };
    recheckSetup();
    const timers = [750, 2200].map(delay => setTimeout(recheckSetup, delay));
    return () => timers.forEach(clearTimeout);
  }, [androidReady, store]);
  useEffect(() => {
    const listening = state.available || androidReady;
    if (!listening && !/Android/i.test(globalThis.navigator?.userAgent ?? '')) return;
    const changed = event => {
      // The customer handoff screen acknowledges its own paint on this event.
      // A cover retry only reads local state, never the PC directory.
      if (event.detail?.recheck === true) {
        if (!document.hidden && !event.detail.customerHandoff) void store.refresh();
      } else if (listening) store.nativeChanged(event.detail);
    };
    window.addEventListener('bodyconditioner:shop-presence', changed);
    // A native retry can be the first signal if initial bridge discovery failed.
    if (!listening) return () => window.removeEventListener('bodyconditioner:shop-presence', changed);
    const foreground = () => { if (!document.hidden) void store.refresh().then(next => { if (next.protected) void store.checkConnection().catch(() => {}); }); };
    document.addEventListener('visibilitychange', foreground);
    window.addEventListener('online', foreground);
    const timer = setInterval(() => { if (!document.hidden) void store.refresh(); }, 15000);
    return () => { clearInterval(timer); window.removeEventListener('bodyconditioner:shop-presence', changed); document.removeEventListener('visibilitychange', foreground); window.removeEventListener('online', foreground); };
  }, [state.available, androidReady, store]);
  return state;
}

export function ShopPrivacyScreen({ state, store = shopPrivacy }) {
  const [date, setDate] = useState(shopDateKey), [busy, setBusy] = useState(false), [error, setError] = useState(''), [emergency, setEmergency] = useState(false), [pin, setPin] = useState('');
  async function run(action) {
    if (busy) return; setBusy(true); setError('');
    try { await action(); if (store.getSnapshot().protected) setError('매장 연결을 아직 확인하지 못했습니다. PC와 공유기 상태를 확인해주세요.'); }
    catch { setError(emergency ? '지정 관리자와 PIN을 확인해주세요. 계속되면 문제번호 931을 알려주세요.' : '매장 PC를 확인하지 못했습니다. 고객자료는 지우지 않고 보호 중입니다.'); }
    finally { setBusy(false); setPin(''); }
  }
  if (!state.available) return null;
  if (!state.protected) {
    if (state.mode === 'local') return <aside className="shop-offline-work-banner" role="status">PC 미연결 · 이 기기에 보관된 자료로 업무 중 · 변경분은 매장 PC 연결 후 전송됩니다.</aside>;
    return state.mode === 'emergency' ? <aside className="shop-emergency-banner" role="status">관리자 비상 업무 · 이 기기 보관 자료 <button type="button" onClick={() => run(() => store.endEmergency())}>비상 업무 종료</button></aside> : null;
  }
  const blocks = state.calendar?.blocks?.filter(block => block.date === date) ?? [];
  return <main className="shop-privacy-screen" aria-label="고객정보 보호">
    <section className="shop-privacy-card">
      <header><span className="shop-privacy-brand">BC</span><div><h1>고객정보 보호 중</h1><p>매장 연결이 확인되면 기존 화면으로 돌아갑니다.</p></div></header>
      <button className="primary-button" type="button" disabled={busy} onClick={() => run(() => store.checkConnection())}>{busy ? '확인 중…' : '매장 PC 연결 확인'}</button>
      {error && <p role="alert">{error}</p>}
      <section aria-label="예약 시간대" className="shop-busy-calendar">
        <h2>예약 시간대</h2><label>날짜 <input type="date" value={date} onChange={event => setDate(event.target.value)} /></label>
        <p className="muted">마지막 받은 시간대만 표시 · 고객명과 관리 내용은 숨김</p>
        {state.calendar?.savedAt ? <small>받은 시각 {new Date(state.calendar.savedAt).toLocaleString('ko-KR')}</small> : <small>아직 받은 시간대가 없습니다.</small>}
        <ol>{blocks.map((block, index) => <li key={`${block.start}-${index}`}><time>{block.start}–{block.end}</time><span>예약 있음</span></li>)}</ol>
        {state.calendar?.savedAt && !blocks.length && <p>받아둔 자료에 이 날짜의 예약이 없습니다.</p>}
      </section>
      {state.emergencyReady && <details onToggle={event => { setEmergency(event.currentTarget.open); if (!event.currentTarget.open) setPin(''); }}>
        <summary>사전 지정 관리자 비상 업무</summary><p>매장 통신 장애 때, {state.approverName || '지정 관리자'}의 기존 권한으로 보관된 자료를 엽니다. 시작·종료는 기록됩니다.</p>
        <form onSubmit={event => { event.preventDefault(); void run(() => store.startEmergency(pin)); }}>
          <label>관리자 PIN<input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, ''))} /></label>
          <button className="secondary-button" disabled={busy || pin.length !== 6}>확인 · 비상 업무 시작</button>
        </form>
      </details>}
      <p className="shop-preserved-note">작성 중이던 내용과 기존 기록은 삭제하지 않습니다.</p>
    </section>
  </main>;
}
