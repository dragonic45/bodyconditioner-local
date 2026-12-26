import { useCallback, useEffect, useRef, useState } from 'react';

// Android's safe-area parent resizes the actual WebView for the IME. Browsers
// may resize only visualViewport instead. Never subtract either inset again.
const viewport = () => ({ width: window.innerWidth, height: Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight) });
export function useMobileChartWriting({ enabled, suspended, editor, scroller }) {
  const [writing, setWriting] = useState(false);
  const bounds = useRef(null), held = useRef(suspended), enabledRef = useRef(enabled);
  held.current = suspended; enabledRef.current = enabled;
  const enter = useCallback(() => {
    if (!enabledRef.current) return;
    bounds.current ??= { ...viewport(), shrunk: false };
    setWriting(true);
  }, []);
  const leave = useCallback(() => {
    const input = scroller.current?.querySelector('.tl-editor');
    editor.current?.capture();
    if (input === document.activeElement) input.blur();
    bounds.current = null; setWriting(false);
  }, [editor, scroller]);
  useEffect(() => { if (!enabled) { bounds.current = null; setWriting(false); } }, [enabled]);
  useEffect(() => {
    if (!writing) return;
    const resized = () => {
      const before = bounds.current, next = viewport();
      if (!before || window.visualViewport?.scale > 1.05) return;
      // Fold/rotation is a layout change, not proof that a keyboard was hidden.
      if (Math.abs(next.width - before.width) > 40 || held.current || document.activeElement?.matches('input,select,textarea')) {
        bounds.current = { ...next, shrunk: false }; return;
      }
      if (before.height - next.height > 100) before.shrunk = true;
      if (before.shrunk && next.height >= before.height - 60) leave();
    };
    window.addEventListener('resize', resized);
    window.visualViewport?.addEventListener('resize', resized);
    return () => { window.removeEventListener('resize', resized); window.visualViewport?.removeEventListener('resize', resized); };
  }, [writing, leave]);
  return { writing: enabled && writing, enter, leave };
}
