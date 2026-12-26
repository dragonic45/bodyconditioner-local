import { useCallback, useSyncExternalStore } from 'react';
import { LOCAL_DISTRIBUTION } from './appEdition.js';
import { consultationKey, useConsultationOptions as useLegacyOptions } from '../consultationOptions.js';

const changed = 'bc-local-recording-changed';
const unavailable = Symbol('unavailable');

function readRecording(key) {
  if (!key) return unavailable;
  try {
    const value = window.localStorage.getItem(key);
    if (value === null || value === 'on') return true;
    return value === 'off' ? false : unavailable;
  } catch { return unavailable; }
}

function useLocalOptions(actor, windows) {
  const identity = windows && consultationKey(actor);
  const key = identity ? 'bc.local-recording.v1.' + identity : null;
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
  const recording = useSyncExternalStore(subscribe, () => readRecording(key), () => unavailable);
  function change(field, checked) {
    if (field !== 'recording' || typeof checked !== 'boolean' || readRecording(key) === unavailable) return false;
    try {
      window.localStorage.setItem(key, checked ? 'on' : 'off');
      window.dispatchEvent(new CustomEvent(changed, { detail: key }));
      return readRecording(key) === checked;
    } catch { return false; }
  }
  return { recording: recording === true, transcription: false, assistance: false,
    unavailable: recording === unavailable, change };
}

export const useConsultationOptions = LOCAL_DISTRIBUTION ? useLocalOptions : useLegacyOptions;
