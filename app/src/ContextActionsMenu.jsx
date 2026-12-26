import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './contextActionsMenu.css';

/** One menu per list. Actions use the same handlers and permission checks as buttons. */
export function useContextActions() {
  const [menu, setMenu] = useState(null);
  const open = (event, label, items) => {
    event.preventDefault();
    const focusedControl = event.target instanceof Element ? event.target.closest('button, a, [tabindex]') : null;
    const owner = focusedControl && event.currentTarget.contains(focusedControl) ? focusedControl : event.currentTarget;
    const box = owner.getBoundingClientRect();
    setMenu({ label, items, owner, x: event.clientX || box.left, y: event.clientY || box.bottom });
  };
  const keyboard = (event, label, items) => {
    if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) open(event, label, items);
  };
  const close = () => setMenu(null);
  return { open, keyboard, close, element: menu && <ContextActionsMenu {...menu} onClose={close} /> };
}

function ContextActionsMenu({ label, items, owner, x, y, onClose }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current, box = node.getBoundingClientRect();
    node.style.left = `${Math.max(8, Math.min(x, window.innerWidth - box.width - 8))}px`;
    node.style.top = `${Math.max(8, Math.min(y, window.innerHeight - box.height - 8))}px`;
    node.querySelector('button:not(:disabled)')?.focus();
  }, [x, y]);
  useEffect(() => {
    const outside = event => { if (!ref.current?.contains(event.target)) onClose(); };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);
  const keydown = event => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      onClose(); owner.focus?.({ preventScroll: true }); return;
    }
    const buttons = [...ref.current.querySelectorAll('button:not(:disabled)')];
    const at = buttons.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown' ? (at + 1) % buttons.length : event.key === 'ArrowUp' ? (at + buttons.length - 1) % buttons.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
    if (next >= 0) { event.preventDefault(); buttons[next]?.focus(); }
  };
  return createPortal(<div ref={ref} className="context-actions-menu" role="menu" aria-label={label} style={{ left: x, top: y }} onKeyDown={keydown}>
    <span className="context-actions-label">{label}</span>
    {items.map(item => <button key={item.label} type="button" role="menuitem" disabled={item.disabled} className={item.danger ? 'danger' : undefined}
      onClick={() => { onClose(); owner.focus?.({ preventScroll: true }); item.run(); }}>{item.label}</button>)}
  </div>, document.body);
}
