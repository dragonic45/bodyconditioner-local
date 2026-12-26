import { useEffect, useRef, useState } from 'react';
import { themeVariables } from './domain/storePresentation.js';
import './storePresentation.css';

// Only authenticated store settings are read. No customer data or PIN is cached.
export function useStorePresentation(api, actor, enabled) {
  const current = useRef(api); current.current = api;
  const [settings, setSettings] = useState(null);
  const store = actor?.storeId;
  useEffect(() => { setSettings(null); }, [store]);
  useEffect(() => {
    if (!enabled || !actor?.authenticated || !store || !current.current) return;
    let live = true, sequence = 0;
    const refresh = async () => {
      const captured = ++sequence;
      try {
        const value = current.current.loadPresentation ? await current.current.loadPresentation() : (await current.current.load())?.settings;
        if (live && captured === sequence && value?.storeId === store) setSettings(value);
      } catch { /* Retain the last applied appearance offline; do not authorize anything. */ }
    };
    void refresh(); window.addEventListener('bc-appointments-updated', refresh); window.addEventListener('focus', refresh);
    return () => { live = false; window.removeEventListener('bc-appointments-updated', refresh); window.removeEventListener('focus', refresh); };
  }, [store, actor?.id, actor?.authGrantId, actor?.authenticated, enabled]);
  useEffect(() => {
    const root = document.documentElement;
    Object.entries(themeVariables(settings?.appearance)).forEach(([key, value]) => root.style.setProperty(key, value));
  }, [settings?.appearance?.accent, store]);
  return settings;
}
