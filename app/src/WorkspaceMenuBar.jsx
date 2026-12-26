import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './workspaceMenuBar.css';

function matches(event, shortcut) {
  if (!shortcut || event.isComposing || event.keyCode === 229) return false;
  const keys = shortcut.toLowerCase().split('+');
  return (event.ctrlKey || event.metaKey) === keys.includes('ctrl')
    && event.altKey === keys.includes('alt') && event.shiftKey === keys.includes('shift')
    && event.key.toLowerCase() === keys.at(-1);
}

// Only existing actions are supplied by each workspace. Menus never bypass
// their disabled state, owner window, modal dialog, or original permission check.
export function WorkspaceMenuBar({ label, groups, enabled = true, shortcutScopeRef = null }) {
  const root = useRef(null), popup = useRef(null), triggers = useRef([]);
  const [open, setOpen] = useState(-1), [tab, setTab] = useState(0), [position, setPosition] = useState({});
  const menuGroups = groups.filter(group => group.items?.some(item => typeof item.run === 'function'));
  const current = useRef(); current.current = { menuGroups, enabled, shortcutScopeRef };
  const available = (scope = root.current) => current.current.enabled && scope?.getClientRects().length
    && !scope.closest('[inert],[hidden]') && !document.querySelector('dialog[open],[aria-modal=true]');
  const close = (restore = false) => { setOpen(-1); if (restore) triggers.current[open]?.focus(); };
  const run = item => { if (!available() || item.disabled) return; setOpen(-1); item.run(); };
  useEffect(() => {
    const key = event => {
      if (event.defaultPrevented || !available(current.current.shortcutScopeRef?.current ?? root.current)) return;
      const typing = event.target.closest?.('input,textarea,select,[contenteditable=true]');
      for (const item of current.current.menuGroups.flatMap(group => group.items)) {
        if (!item.disabled && (!typing || item.allowInInput) && matches(event, item.shortcut)) {
          event.preventDefault(); setOpen(-1); item.run(); return;
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useLayoutEffect(() => {
    if (open < 0) return;
    if (!enabled || !menuGroups[open]) { setOpen(-1); return; }
    const positionPopup = () => {
      const rect = triggers.current[open]?.getBoundingClientRect();
      if (rect) setPosition({ left: Math.max(4, Math.min(rect.left, innerWidth - 294)), top: rect.bottom + 1 });
    };
    positionPopup();
    const outside = event => {
      if (!root.current?.contains(event.target) && !popup.current?.contains(event.target)) setOpen(-1);
    };
    // Mouse menus retain the editor/selector focus so formatting keeps its caret.
    // Escape must still close the visible menu when that retained focus is outside it.
    const dismiss = event => {
      if (event.key !== 'Escape' || event.isComposing || !available()) return;
      event.preventDefault(); setOpen(-1); triggers.current[open]?.focus();
    };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', dismiss, true);
    window.addEventListener('resize', positionPopup);
    window.addEventListener('scroll', positionPopup, true);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', dismiss, true);
      window.removeEventListener('resize', positionPopup);
      window.removeEventListener('scroll', positionPopup, true);
    };
  }, [open, enabled]);
  const focusItem = last => requestAnimationFrame(() => {
    const items = popup.current?.querySelectorAll('[role=menuitem]:not(:disabled)');
    (last ? items?.[items.length - 1] : items?.[0])?.focus();
  });
  const changeMenu = direction => {
    const next = (open + direction + menuGroups.length) % menuGroups.length;
    setTab(next); setOpen(next); triggers.current[next]?.focus(); focusItem(false);
  };
  return <div ref={root} className="workspace-menu-bar" role="menubar" aria-label={label}>
    {menuGroups.map((group, index) => <button key={group.label} type="button" role="menuitem"
      tabIndex={index === tab ? 0 : -1} ref={node => { triggers.current[index] = node; }}
      aria-haspopup="menu" aria-expanded={open === index} disabled={!enabled}
      aria-label={group.icon ? group.label : undefined} title={group.icon ? group.label : undefined}
      onMouseDown={event => event.preventDefault()}
      onClick={() => { setTab(index); setOpen(value => value === index ? -1 : index); }}
      onKeyDown={event => {
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setOpen(index); focusItem(event.key === 'ArrowUp'); }
        if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
          event.preventDefault(); const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + menuGroups.length) % menuGroups.length;
          setTab(next); triggers.current[next]?.focus(); if (open >= 0) setOpen(next);
        }
        if (event.key === 'Escape') { event.preventDefault(); close(true); }
      }}>{group.icon ? <group.icon size={23} aria-hidden="true" /> : group.label}</button>)}
    {open >= 0 && menuGroups[open] && createPortal(<div ref={popup} role="menu" aria-label={`${menuGroups[open].label} 메뉴`}
      className="workspace-menu-popup" style={position} onKeyDown={event => {
        const items = [...popup.current.querySelectorAll('[role=menuitem]:not(:disabled)')], at = items.indexOf(document.activeElement);
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[index]?.focus();
        } else if (event.key === 'Escape') { event.preventDefault(); close(true); }
        else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); changeMenu(event.key === 'ArrowRight' ? 1 : -1); }
        else if (event.key === 'Tab') close();
      }}>
      {menuGroups[open].items.filter(item => typeof item.run === 'function').map(item => <button key={item.label}
        type="button" role="menuitem" tabIndex={-1} disabled={item.disabled} onMouseDown={event => event.preventDefault()}
        onClick={() => run(item)}><span>{item.label}</span>{item.shortcut && <kbd>{item.shortcut}</kbd>}</button>)}
    </div>, document.body)}
  </div>;
}
