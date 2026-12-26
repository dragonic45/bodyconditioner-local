import { useEffect, useState } from 'react';
import { createDesktopHostExitController } from './desktopHostExit.js';

export function useDesktopHostExit({ enabled }) {
  const [exiting, setExiting] = useState(false);
  const [requestExit, setRequestExit] = useState(null);
  useEffect(() => {
    setRequestExit(null);
    if (!enabled) return undefined;
    let stopped = false;
    let requesting = false;
    let unlisten;
    let controller;
    const notify = message => { if (!stopped) window.alert?.(message); };
    Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')]).then(async ([events, core]) => {
      if (stopped) return;
      controller = createDesktopHostExitController({
        confirmExit: message => window.confirm?.(message) === true,
        notify,
        onExiting: value => { if (!stopped) setExiting(value); },
        respond: input => core.invoke('desktop_host_exit_respond', input),
      });
      const release = await events.listen('desktop-host-exit-requested', event => { void controller.request(event.payload); });
      if (stopped) { release(); return; }
      unlisten = release;
      // Ask the host to issue the same guarded request as the tray menu. The
      // button never invents a request ID or approves shutdown on its own.
      setRequestExit(() => async () => {
        if (stopped || requesting) return;
        requesting = true;
        try {
          await core.invoke('desktop_host_exit_request');
        } catch {
          notify('종료 확인을 열지 못했습니다. 프로그램은 계속 실행 중입니다. 잠시 뒤 전체 종료를 다시 눌러 주세요.');
        } finally {
          requesting = false;
        }
      });
    }).catch(() => {
      // No destructive fallback if the native event channel is unavailable.
      // The host retains its request/timeout boundary and keeps services alive.
    });
    return () => { stopped = true; controller?.dispose(); unlisten?.(); };
  }, [enabled]);
  return { exiting, requestExit: enabled ? requestExit : null };
}
