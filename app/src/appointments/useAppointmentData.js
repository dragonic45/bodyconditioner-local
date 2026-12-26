import { useCallback, useEffect, useRef, useState } from "react";

export function useAppointmentData(api, scopeKey, enabled) {
  const current = useRef(api); current.current = api;
  const scope = useRef(scopeKey); scope.current = scopeKey;
  const generation = useRef(0);
  const flight = useRef(null);
  const active = useRef(enabled); active.current = enabled;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const refresh = useCallback((afterChange = false) => {
    if (!active.current || !current.current?.load) return Promise.resolve(null);
    const previous = flight.current;
    if (previous && previous.scope === scope.current) {
      if (afterChange === true) { previous.again = true; ++generation.current; }
      return previous.promise;
    }
    const request = { scope: scope.current, token: ++generation.current, again: false, promise: null };
    flight.current = request;
    const api = current.current;
    setLoading(true);
    request.promise = (async () => {
      try {
        const result = await api.load();
        if (request.token !== generation.current || request.scope !== scope.current || !active.current) return null;
        setData(result); setError(null); return result;
      } catch (failure) {
        if (request.token === generation.current && request.scope === scope.current && active.current) setError(failure);
        return null;
      } finally {
        if (flight.current === request) {
          flight.current = null;
          if (request.again && request.scope === scope.current && active.current) await refresh();
          else setLoading(false);
        }
      }
    })();
    return request.promise;
  }, []);
  useEffect(() => {
    active.current = enabled;
    flight.current = null; ++generation.current; setLoading(false);
    setData(null); setError(null);
    if (!enabled || !current.current?.load) return undefined;
    refresh();
    const onFocus = () => refresh();
    const onUpdated = () => refresh(true);
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("bc-appointments-updated", onUpdated);
    document.addEventListener("visibilitychange", onVisible);
    return () => { active.current = false; flight.current = null; ++generation.current; window.removeEventListener("focus", onFocus); window.removeEventListener("bc-appointments-updated", onUpdated); document.removeEventListener("visibilitychange", onVisible); };
  }, [scopeKey, enabled, refresh]);
  const commit = useCallback(async (input, settings = false) => {
    const capturedScope = scope.current;
    const saved = await (settings ? current.current.saveSettings(input) : current.current.save(input));
    if (capturedScope !== scope.current || !active.current) return saved;
    // Commit success remains success even if the subsequent list refresh fails.
    setData((old) => !old ? old : settings ? { ...old, settings: saved } : {
      ...old, records: [...old.records.filter((r) => !saved.records.some((next) => next.id === r.id)), ...saved.records], events: [...old.events, saved.event],
    });
    // The canonical write/receipt is already committed. List/replica reads do
    // not prolong 'saving'; invalidate older reads before the background read.
    void refresh(true);
    return saved;
  }, [refresh]);
  const sync = useCallback(async () => { await current.current?.sync?.(); return refresh(true); }, [refresh]);
  const adoptBaseline = useCallback(async input => { const saved = await current.current.adoptBaseline(input); await refresh(true); return saved; }, [refresh]);
  const review = useCallback(async input => { const saved = await current.current.review(input); await refresh(true); return saved; }, [refresh]);
  const adoptLegacy = useCallback(async input => { const saved = await current.current.adoptLegacy(input); await refresh(true); return saved; }, [refresh]);
  return { data, error, loading, refresh, sync, commit, adoptBaseline, review, adoptLegacy };
}
