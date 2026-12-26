import { useCallback, useEffect, useRef, useState } from 'react';

// Local observation only. It neither requests installation nor contacts the PC
// or headquarters, and waits for the already-open application database.
export function useAndroidInstallStartup({ enabled, ready, error, recoveryBlocked, scope, observe }) {
  const current = useRef(null), generation = useRef(0), inFlight = useRef(null);
  const [view, setView] = useState(null);
  const available = enabled && ready && !error && !recoveryBlocked;
  current.current = { available, scope, observe };
  const refresh = useCallback(async () => {
    const context = current.current;
    if (!context.available || typeof context.observe !== 'function') return;
    const key = generation.current;
    if (inFlight.current?.key === key) return inFlight.current.promise;
    const valid = () => generation.current === key && current.current.available && current.current.scope === context.scope;
    setView({ scope: context.scope, checking: true, result: null, error: false });
    const request = { key, promise: null }; inFlight.current = request;
    request.promise = Promise.resolve().then(() => valid() ? context.observe() : null).then(result => {
      if (valid()) setView({ scope: context.scope, checking: false, result, error: false });
    }, () => {
      if (valid()) setView({ scope: context.scope, checking: false, result: null, error: true });
    }).finally(() => { if (inFlight.current === request) inFlight.current = null; });
    return request.promise;
  }, []);
  useEffect(() => {
    generation.current++;
    setView(null);
    if (available) void refresh();
    return () => { generation.current++; };
  }, [available, scope, refresh]);
  return { ...(available && view?.scope === scope ? view : { checking: false, result: null, error: false }), refresh, available };
}
