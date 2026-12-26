import { useCallback, useSyncExternalStore } from 'react';
import { STORE_DEVELOPMENT_DISTRIBUTION } from './domain/appEdition.js';

// Preferences only. Microphone permission, visit, recording consent and staff
// authorization are checked separately when a session starts.
const defaults = Object.freeze({ recording: true, transcription: true, assistance: true });
const disabled = Object.freeze({ recording: false, transcription: false, assistance: false });
const fields = Object.keys(defaults);
const changed = 'bc-consultation-options-changed';
const unreadable = Symbol('unreadable');

export function consultationKey(actor) {
  if (!actor?.storeId || !actor.id) return null;
  return 'bc.consultation.v1.' + JSON.stringify([actor.storeId, actor.id]);
}

export function consultationOptions(value) {
  if (value === null) return defaults;
  try {
    const data = JSON.parse(value);
    if (Object.keys(data).length !== fields.length || !fields.every(key => typeof data[key] === 'boolean')) return disabled;
    return { ...data, transcription: data.recording && data.transcription };
  } catch { return disabled; }
}

function snapshot(key) {
  if (!key) return null;
  try { return window.localStorage.getItem(key); }
  catch { return unreadable; }
}

export function useConsultationOptions(actor, windows) {
  const enabled = STORE_DEVELOPMENT_DISTRIBUTION && windows;
  const key = enabled ? consultationKey(actor) : null;
  const subscribe = useCallback(refresh => {
    if (!key) return () => {};
    const update = event => {
      if (event.key === null || event.key === key || event.detail === key) refresh();
    };
    window.addEventListener('storage', update);
    window.addEventListener(changed, update);
    return () => {
      window.removeEventListener('storage', update);
      window.removeEventListener(changed, update);
    };
  }, [key]);
  const raw = useSyncExternalStore(subscribe, () => snapshot(key), () => null);

  function change(field, checked) {
    if (!key || !fields.includes(field) || typeof checked !== 'boolean') return false;
    const previous = snapshot(key);
    if (previous === unreadable) return false;
    const next = { ...consultationOptions(previous), [field]: checked };
    if (!next.recording) next.transcription = false;
    const value = JSON.stringify(next);
    try {
      window.localStorage.setItem(key, value);
      window.dispatchEvent(new CustomEvent(changed, { detail: key }));
      return snapshot(key) === value;
    } catch { return false; }
  }

  const unavailable = enabled && (!key || raw === unreadable);
  return { ...(unavailable ? disabled : consultationOptions(raw)), unavailable, change };
}
