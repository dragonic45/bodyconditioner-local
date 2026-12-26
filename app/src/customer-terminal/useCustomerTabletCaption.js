import {useEffect, useRef, useState} from 'react';
import {liveCaptionError} from '../native/liveCaptionClient.js';

const idle = {capturing: false, closing: false};

export function useCustomerTabletCaption(receiptId, client) {
  const [status, setStatus] = useState(idle);
  const owner = useRef(null);

  useEffect(() => {
    if (!receiptId || !client) { setStatus(idle); return; }
    const wait = {activationId: null, busy: false, suspended: false, disposed: false, status: idle, confirmed: false};
    owner.current = wait;
    function show(next) {
      wait.status = next;
      if (!wait.disposed && owner.current === wait) setStatus(next);
    }
    wait.leave = async abort => {
      const activationId = wait.activationId;
      wait.suspended = true;
      if (!activationId) return;
      let result;
      try { result = await client.mobile({action: 'tablet-leave', activationId, abort}); }
      catch (error) {
        if (!abort && (wait.confirmed || wait.status.capturing || wait.status.closing)) {
          wait.suspended = false;
          throw new Error(liveCaptionError(error));
        }
      }
      if (wait.activationId === activationId) wait.activationId = null;
      wait.confirmed = false;
      show(result ?? idle);
    };
    async function poll() {
      if (wait.disposed || wait.busy || wait.suspended || document.hidden) return;
      wait.busy = true;
      const activationId = wait.activationId ?? crypto.randomUUID();
      try {
        if (!wait.activationId) {
          wait.activationId = activationId;
          await client.mobile({action: 'tablet-arm', receiptId, activationId});
        }
        if (wait.disposed || wait.suspended || wait.activationId !== activationId) {
          // The cancellation may have reached native before the arm call.
          await client.mobile({action: 'tablet-leave', activationId, abort: true}).catch(() => {});
          return;
        }
        const next = await client.mobile({action: 'tablet-wait', activationId});
        if (!wait.suspended && wait.activationId === activationId) {
          wait.confirmed = true;
          show(next);
        }
      } catch (error) {
        if ((error?.code ?? error) === 'LIVE_CAPTION_TABLET_WAIT_EXPIRED') {
          wait.activationId = null;
          wait.suspended = true;
          show(idle);
          return;
        }
        // A reconnect advertises a new activation and cannot accept the old PC request.
        const visible = !wait.disposed && !document.hidden;
        if (wait.activationId === activationId && !wait.suspended) {
          const native = await client.mobile({action: 'status'}).catch(() => wait.status);
          if (wait.activationId === activationId && !wait.suspended) {
            show(native);
            if (!native.capturing && !native.closing) {
              await wait.leave(true);
              if (visible && !wait.disposed && !document.hidden) wait.suspended = false;
            }
          }
        }
      } finally { wait.busy = false; }
    }
    function visibility() {
      if (document.hidden) void wait.leave(true);
      else {
        wait.suspended = false;
        void poll();
      }
    }
    const timer = setInterval(() => void poll(), 900);
    document.addEventListener('visibilitychange', visibility);
    void poll();
    return () => {
      wait.disposed = true;
      if (owner.current === wait) owner.current = null;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      void wait.leave(true);
    };
  }, [receiptId, client]);

  return {status, leave: async () => { await owner.current?.leave(false); }};
}
