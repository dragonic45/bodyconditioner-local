import { useEffect, useRef, useState } from 'react';

const COMPACT_KEY = 'bc.staff.navigation.compact.v1';

// Device display preference only: no employee, route or customer is persisted.
export function useStaffNavigation(open, setOpen, { desktop = false } = {}) {
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem(COMPACT_KEY) === '1'; } catch { return false; }
  });
  const [drawer, setDrawer] = useState(() => !desktop || matchMedia('(max-width: 839px)').matches);
  const [wide, setWide] = useState(() => matchMedia('(min-width: 840px)').matches);
  const [preview, setPreview] = useState(false);
  const sidebar = useRef(null), opener = useRef(null);
  const timers = useRef({ enter: null, leave: null });
  const pointerInside = useRef(false), previewDismissed = useRef(false);
  const clearTimers = () => {
    clearTimeout(timers.current.enter); clearTimeout(timers.current.leave);
  };
  const dismissPreview = () => { clearTimers(); setPreview(false); };
  useEffect(() => {
    const query = matchMedia('(min-width: 840px)');
    const resize = () => { setWide(query.matches); clearTimers(); setPreview(false); };
    query.addEventListener('change', resize);
    return () => { query.removeEventListener('change', resize); clearTimers(); };
  }, []);
  useEffect(() => {
    const query = matchMedia('(max-width: 839px)');
    const resize = () => { const useDrawer = !desktop || query.matches; setDrawer(useDrawer); if (!useDrawer) setOpen(false); };
    resize();
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, [desktop, setOpen]);
  useEffect(() => {
    if (!drawer || !open) return;
    const root = sidebar.current;
    root?.querySelector('.mobile-nav-close')?.focus();
    if (!root) return;
    const keys = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); return; }
      if (event.key !== 'Tab') return;
      const items = [...root.querySelectorAll('button:not(:disabled), summary, a[href], [tabindex="0"]')]
        .filter((node) => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
      const first = items[0], last = items.at(-1);
      if (!first) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    root.addEventListener('keydown', keys);
    return () => { root.removeEventListener('keydown', keys); opener.current?.focus({ preventScroll: true }); };
  }, [drawer, open, setOpen]);
  function toggleCompact() {
    dismissPreview();
    setCompact((previous) => {
      const next = !previous;
      try { localStorage.setItem(COMPACT_KEY, next ? '1' : '0'); } catch { /* In-memory preference still works. */ }
      return next;
    });
  }
  const canPreview = desktop && wide && compact;
  const interactions = {
    onPointerEnter(event) {
      if (event.pointerType !== 'mouse') return;
      pointerInside.current = true;
      clearTimeout(timers.current.leave);
      if (!canPreview || previewDismissed.current) return;
      clearTimeout(timers.current.enter);
      timers.current.enter = setTimeout(() => setPreview(true), 450);
    },
    onPointerLeave() {
      pointerInside.current = false;
      previewDismissed.current = false;
      clearTimeout(timers.current.enter);
      if (sidebar.current?.querySelector(':focus-visible')) return;
      clearTimeout(timers.current.leave);
      timers.current.leave = setTimeout(() => setPreview(false), 320);
    },
    onFocusCapture(event) {
      if (canPreview && event.target.matches(':focus-visible')) { clearTimers(); setPreview(true); }
    },
    onBlurCapture(event) {
      if (!event.currentTarget.contains(event.relatedTarget) && !pointerInside.current) dismissPreview();
    },
    onKeyDown(event) {
      if (event.key !== 'Escape' || drawer) return;
      sidebar.current?.querySelectorAll('details[open]').forEach(node => { node.open = false; });
      previewDismissed.current = true;
      dismissPreview();
    },
  };
  return { compact, toggleCompact, preview: canPreview && preview, dismissPreview, interactions, drawer, sidebar, opener };
}
