import { useEffect, useRef } from 'react';
import { createCustomerPortalProcessor } from './customerPortalProcessor.js';

// Background local work never joins login, route entry, or a user's save.
export function useCustomerPortalProcessor({ enabled, scopeKey, api, getRuntime }) {
  const latest = useRef(getRuntime); latest.current = getRuntime;
  useEffect(() => {
    if (!enabled) return;
    let stopped = false, timer;
    const process = createCustomerPortalProcessor({ client: api, getRuntime: () => latest.current() });
    const tick = async () => {
      try {
        const response = await api.portalPoll();
        for (const job of response.requests ?? []) {
          if (stopped) break;
          let result;
          try { result = { requestId: job.requestId, result: await process(job) }; }
          catch (error) { result = { requestId: job.requestId, error: { code: error.code ?? 'CUSTOMER_PORTAL_FAILED', message: error.message || '고객 작업을 마치지 못했습니다.' } }; }
          if (!stopped) await api.portalComplete(result);
        }
      } catch { /* The phone retains its request and displays the connection failure. */ }
      finally { if (!stopped) timer = setTimeout(tick, 1500); }
    };
    timer = setTimeout(tick, 500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [enabled, scopeKey, api]);
  useEffect(()=>{
    if(!enabled||!api.surveyRelayPoll)return;
    let stopped=false,timer;
    const tick=async()=>{
      try{await api.surveyRelayPoll();}catch{/* Encrypted submissions remain pending; inbox offers an explicit status check. */}
      finally{if(!stopped)timer=setTimeout(tick,30000);}
    };
    timer=setTimeout(tick,4000);
    return()=>{stopped=true;clearTimeout(timer);};
  },[enabled,scopeKey,api]);
}
