import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ChartUtilityDialog } from '../ChartUtilityDialog.jsx';
import { ChartRecordPaper } from './ChartRecordPaper.jsx';
import { buildChartRecordPaperModel } from './chartRecordPaperModel.js';

/** An immutable display snapshot. Nothing here saves or changes a chart. */
export function ChartRecordPrintPreview({ snapshot, active, isCurrent, onClose, onBlank, print = () => window.print() }) {
  const [ready, setReady] = useState(false), [blocked, setBlocked] = useState(false), [error, setError] = useState('');
  const current = useRef(null), flight = useRef(null);
  current.current = { snapshot, active, isCurrent, ready };
  const valid = () => current.current.active && current.current.snapshot && current.current.isCurrent?.() === true;
  const show = active && !!snapshot && isCurrent?.() === true;
  const onReady = useCallback(value => { setReady(value === true); if (value === true) setError(''); }, []);
  const model = useMemo(() => snapshot ? buildChartRecordPaperModel({ ...snapshot, customer: snapshot.customer ?? {} }) : null, [snapshot]);
  useLayoutEffect(() => { setReady(false); setBlocked(false); setError(''); flight.current = null; }, [snapshot]);
  useEffect(() => {
    const before = () => {
      if (!valid() || !current.current.ready) {
        document.body.dataset.chartPrintGuard = 'blocked';
        flushSync(() => { setBlocked(true); setError('현재 기록과 출력 준비를 확인한 뒤 인쇄 버튼을 다시 눌러 주세요.'); });
      }
    };
    const after = () => {
      delete document.body.dataset.chartPrintGuard;
      // Cancelled early printing may have removed the only readiness portal.
      // Re-prepare only the still-current snapshot, never a revoked one.
      if (valid()) setBlocked(false);
    };
    window.addEventListener('beforeprint', before); window.addEventListener('afterprint', after);
    return () => { flight.current = null; window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); delete document.body.dataset.chartPrintGuard; };
  }, []);
  async function requestPrint() {
    if (!valid() || !ready || flight.current) return;
    const owner = { snapshot }; flight.current = owner;
    setError(''); flushSync(() => setBlocked(false));
    try {
      await document.fonts?.ready;
      if (flight.current !== owner || current.current.snapshot !== owner.snapshot || !valid() || !current.current.ready) return;
      delete document.body.dataset.chartPrintGuard;
      print();
    } catch { if (flight.current === owner) setError('출력 준비를 확인하지 못했습니다. 작성 내용은 변경하지 않았습니다.'); }
    finally { if (flight.current === owner) flight.current = null; }
  }
  return <><style>{'@media screen{.chart-utility-dialog[aria-label="차팅 A4 출력"]{width:min(1080px,calc(100vw - 32px));max-width:calc(100vw - 32px)}}@media print{body[data-chart-print-guard="blocked"]>*{display:none!important}.dn-chart-pane[hidden]{display:none!important}}'}</style>
    <ChartUtilityDialog title="차팅 A4 출력" onClose={onClose}>
      <div className="self-intake-report-actions"><span>{model?.state === 'blank' ? '빈 A4 양식' : model?.state === 'draft' ? '저장 전 초안 · A4' : '저장된 기록 · A4'}</span>
        {onBlank && <button type="button" disabled={!show} onClick={onBlank}>공용 빈 양식</button>}
        <button type="button" className="primary-button" disabled={!show || !ready} onClick={() => void requestPrint()}>인쇄·PDF 저장</button></div>
      {error && <p role="alert">{error}</p>}
      {!show ? <p role="status">현재 고객이나 작성 기록이 바뀌었습니다. 내용을 확인한 뒤 출력을 다시 열어 주세요.</p>
        : <div style={{ overflowX: 'auto' }}><ChartRecordPaper {...snapshot} customer={snapshot.customer ?? {}} /></div>}
    </ChartUtilityDialog>
    {show && !blocked && createPortal(<div id="chart-record-print-document"><ChartRecordPaper {...snapshot} customer={snapshot.customer ?? {}} onReady={onReady}/></div>, document.body)}
  </>;
}
