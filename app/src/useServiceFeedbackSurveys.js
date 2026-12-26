import { useLayoutEffect, useRef, useState } from 'react';

// Each operation owns its lock. An old completion/finally cannot change a
// replacement API, employee/store scope or the next request's busy state.
export function useServiceFeedbackSurveys({ api, active, scopeKey }) {
  const live = useRef(null), locks = useRef(new Map());
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  live.current = { api, active, scopeKey };
  useLayoutEffect(() => { locks.current.clear(); setBusy(false); setError(''); return () => locks.current.clear(); }, [api, active, scopeKey]);
  const current = token => live.current.active && live.current.api === token.api && live.current.scopeKey === token.scopeKey && locks.current.get(token.kind) === token;
  async function run(kind, work) {
    if (!live.current.active || !live.current.api || locks.current.has(kind)) return { current: false };
    const token = { ...live.current, kind }; locks.current.set(kind, token); setBusy(true); setError('');
    try { const value = await work(token.api, () => current(token)); return current(token) ? { current: true, value } : { current: false }; }
    catch (failure) { if (!current(token)) return { current: false }; setError(failure.message || '후기 보관 상태를 확인하지 못했습니다. 입력 내용은 유지됩니다.'); return { current: true, error: failure }; }
    finally { if (current(token)) { locks.current.delete(kind); setBusy(locks.current.size > 0); } }
  }
  return { run, busy, error, setError };
}
