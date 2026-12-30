import { useCallback, useSyncExternalStore } from 'react';
import { PC_STT_PREVIEW } from './localRuntime.js';
import { LOCAL_DISTRIBUTION } from './appEdition.js';
import { consultationKey, useConsultationOptions as useLegacyOptions } from '../consultationOptions.js';

const changed = 'bc-local-recording-changed';
const unavailable = Symbol('unavailable');
const inputTypes = ['auto', 'tablet', 'pc'];
function readMicrophone(key) {
  if (!key || PC_STT_PREVIEW) return 'pc';
  try {
    const input = window.localStorage.getItem(key + '.microphone') ?? 'auto';
    return inputTypes.includes(input) ? input : 'choose';
  } catch { return 'choose'; }
}

function readRecording(key) {
  if (!key) return unavailable;
  try {
    const value = window.localStorage.getItem(key);
    if (value === null || value === 'on') return true;
    return value === 'off' ? false : unavailable;
  } catch { return unavailable; }
}

// Preview-only choices have their own namespace. Never inherit a legacy
// development preference or assume an unknown setting means consent.
function readOptions(key) {
  const audio = readRecording(key);
  if (audio === unavailable || !PC_STT_PREVIEW) return audio;
  try {
    const value = window.localStorage.getItem(key + '.pc-stt');
    if (value !== null && !['0','1','3'].includes(value)) return unavailable;
    return audio ? 4 + Number(value ?? 0) : 0;
  } catch { return unavailable; }
}

function useLocalOptions(actor, windows) {
  const identity = windows && consultationKey(actor);
  const key = identity ? 'bc.local-recording.v1.' + identity : null;
  const subscribe = useCallback(refresh => {
    if (!key) return () => {};
    const update = event => {
      if (event.key === null || event.key === key || event.key === key + '.microphone' || (PC_STT_PREVIEW && event.key === key + '.pc-stt') || event.detail === key) refresh();
    };
    window.addEventListener('storage', update);
    window.addEventListener(changed, update);
    return () => {
      window.removeEventListener('storage', update);
      window.removeEventListener(changed, update);
    };
  }, [key]);
  const current = useSyncExternalStore(subscribe, () => readOptions(key), () => unavailable);
  const microphone = useSyncExternalStore(subscribe, () => readMicrophone(key), () => 'pc');
  const recording = PC_STT_PREVIEW ? current !== unavailable && current >= 4 : current === true;
  function change(field, checked) {
    if (field === 'microphone' && !PC_STT_PREVIEW && key && inputTypes.includes(checked)) {
      try {
        window.localStorage.setItem(key + '.microphone', checked);
        window.dispatchEvent(new CustomEvent(changed, { detail: key }));
        return readMicrophone(key) === checked;
      } catch { return false; }
    }
    if (PC_STT_PREVIEW && (field === 'transcription' || field === 'assistance')) {
      const value = readOptions(key);
      if (typeof checked !== 'boolean' || value === unavailable || value < 4 || (field === 'assistance' && !(value & 1))) return false;
      const next = field === 'transcription' ? (checked ? 1 : 0) : (checked ? 3 : 1);
      try {
        window.localStorage.setItem(key + '.pc-stt', String(next));
        window.dispatchEvent(new CustomEvent(changed, { detail:key }));
        return readOptions(key) === 4 + next;
      } catch { return false; }
    }
    if (field !== 'recording' || typeof checked !== 'boolean' || readRecording(key) === unavailable) return false;
    try {
      if (PC_STT_PREVIEW && !checked) window.localStorage.removeItem(key + '.pc-stt');
      window.localStorage.setItem(key, checked ? 'on' : 'off');
      window.dispatchEvent(new CustomEvent(changed, { detail: key }));
      return readRecording(key) === checked;
    } catch { return false; }
  }
  return { recording, microphone, transcription: PC_STT_PREVIEW && recording && Boolean(current & 1),
    assistance: PC_STT_PREVIEW && recording && Boolean(current & 2), unavailable: current === unavailable, change };
}

export const useConsultationOptions = LOCAL_DISTRIBUTION ? useLocalOptions : useLegacyOptions;
