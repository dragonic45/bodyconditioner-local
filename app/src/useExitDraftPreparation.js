import { useLayoutEffect, useRef } from 'react';

// This observes local recovery writes only. It must never save a clinical
// record, authenticate an employee, or clear a draft to make exit succeed.
export function useExitDraftPreparation(onPrepareExitChange, prepare) {
  const current = useRef(prepare);
  current.current = prepare;
  useLayoutEffect(() => {
    onPrepareExitChange?.(() => current.current());
    return () => onPrepareExitChange?.(null);
  }, [onPrepareExitChange]);
}
