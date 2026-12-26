import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export function useSurveyIntakeFeed(api, { active, scope, auto = false, customerId = null } = {}) {
  const context = useMemo(() => ({ api, active, scope, customerId }), [api, active, scope, customerId]);
  const live = useRef(context), owner = useRef(null);
  live.current = context;
  const [state, setState] = useState(null);
  const refresh = useCallback(async ({ quiet = false } = {}) => {
    if (!context.active || !context.api?.listIntakes) return false;
    if (quiet && owner.current?.context === context) return false;
    const request = { context };
    owner.current = request;
    const current = () => live.current === context && owner.current === request;
    if (!quiet) setState(previous => ({
      context, items: previous?.context === context ? previous.items : [], loading: true, error: '',
    }));
    try {
      const value = await (context.customerId ? context.api.listIntakes({ customerId: context.customerId }) : context.api.listIntakes());
      if (!current()) return false;
      if (!Array.isArray(value?.items)) throw Error('설문 목록을 다시 확인해 주세요.');
      const items = value.items.filter(item => item && typeof item.id === 'string' && item.id && (!context.customerId || item.customerId === context.customerId));
      setState({ context, items, loading: false, error: '' });
      return true;
    } catch (error) {
      if (current()) setState(previous => ({
        context, items: previous?.context === context ? previous.items : [], loading: false,
        error: error?.message || '설문 목록을 불러오지 못했습니다.',
      }));
      return false;
    } finally {
      if (owner.current === request) owner.current = null;
    }
  }, [context]);
  useEffect(() => {
    if (!context.active || !context.api?.listIntakes) return;
    void refresh();
    const background = () => {
      if (document.visibilityState !== 'hidden') void refresh({ quiet: true });
    };
    const timer = auto ? setInterval(background, 30_000) : null;
    if (auto) window.addEventListener('focus', background);
    return () => {
      owner.current = null;
      if (timer !== null) clearInterval(timer);
      if (auto) window.removeEventListener('focus', background);
    };
  }, [auto, context, refresh]);
  const value = state?.context === context ? state : null;
  return {
    items: value?.items ?? [],
    loading: !value ? Boolean(context.active && context.api?.listIntakes) : value.loading,
    error: value?.error ?? '',
    refresh,
  };
}
