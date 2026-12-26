import { useEffect, useRef, useState } from 'react';
import { chartLiveClient } from '../native/chartLiveClient.js';
import { chartLiveDrafts } from '../domain/chartLive.js';
import { dirty } from './notebookModel.js';
export function useLiveChart({customerId, actorId, active, ready, records, client = chartLiveClient}) {
  const latest = useRef({records, ready}); latest.current = {records, ready};
  const [view, setView] = useState({previews:[], state:'connecting'});
  useEffect(() => {
    setView({previews:[], state:active ? 'connecting' : 'paused'});
    if (!active) return;
    const sessionId = crypto.randomUUID(); let sequence = 0, stopped = false, busy = false, timer, lastServerSeq = -1;
    let restricted = new Set();
    const input = rows => ({version:1, customerId, sessionId, sequence:++sequence, records:rows});
    async function exchange() {
      if (stopped || busy) return;
      clearTimeout(timer);
      // Keep the last durable local checkpoint authoritative. Do not transmit
      // until the local write finishes, and never persist a received preview.
      if (!latest.current.ready || document.visibilityState === 'hidden') { timer = setTimeout(exchange,1000); return; }
      busy = true; let delay = 1000;
      try {
        const result = await client.exchange(input(chartLiveDrafts(latest.current.records.filter(record => !restricted.has(record.id)), dirty)), actorId);
        if (stopped) return;
        restricted = new Set(result.restrictedRecordIds ?? []);
        setView({previews:result.previews, restrictedRecordIds:result.restrictedRecordIds ?? [], state:'live'});
        if (result.serverSeq !== lastServerSeq) {
          lastServerSeq = result.serverSeq;
          window.dispatchEvent(new CustomEvent('bc-chart-live-committed'));
        }
      } catch (error) {
        if (stopped) return;
        const unavailable = ['CHART_LIVE_UNAVAILABLE','UNKNOWN_COMMAND','NOT_FOUND'].includes(error?.code)
          || /hub_chart_live_exchange.*not found/i.test(String(error));
        const state = unavailable ? 'unavailable' : error?.code === 'INVALID_CHART_LIVE_REQUEST' ? 'too-large'
          : error?.code === 'CHART_LIVE_CUSTOMER_NOT_READY' ? 'customer-pending' : 'offline';
        setView(previous => ({previews:[], restrictedRecordIds:previous.restrictedRecordIds ?? [], state})); delay = unavailable ? 30000 : 3000;
      } finally { busy = false; if (!stopped) timer = setTimeout(exchange,delay); }
    }
    const wake = () => { if (!busy) { clearTimeout(timer); timer = setTimeout(exchange,250); } };
    void exchange(); window.addEventListener('online',wake); document.addEventListener('visibilitychange',wake);
    return () => {
      stopped = true; clearTimeout(timer);
      window.removeEventListener('online',wake); document.removeEventListener('visibilitychange',wake);
      // Monotonic sequence prevents an older in-flight preview resurrecting it.
      void client.exchange(input([]), actorId).catch(() => {});
    };
  }, [customerId, actorId, active, client]);
  return active ? view : {previews:[], state:'paused'};
}
export const liveChartMessage = state => ({
  live:'입력 중 공유 중 · 차트 저장과 별개', connecting:'입력 중 공유 연결 확인', paused:'잠금 중 · 입력 공유 중지',
  offline:'연결 대기 · 작성은 이 기기에 보관', unavailable:'입력 중 공유는 양쪽 업데이트 후 사용',
  'customer-pending':'고객 기본자료 전달 후 입력 공유 시작', 'too-large':'실시간 표시 범위를 초과했습니다 · 차트 저장은 가능합니다',
}[state]);
