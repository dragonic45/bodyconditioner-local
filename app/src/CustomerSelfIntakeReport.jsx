import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal,flushSync} from 'react-dom';
import {ChartUtilityDialog} from './ChartUtilityDialog.jsx';
import {customerSelfIntakeReport,customerSelfIntakeReportCsv,readCurrentSelfIntakeReport} from './domain/customerSelfIntakeReport.js';
import {CustomerSelfIntakePaper} from './CustomerSelfIntakePaper.jsx';
import {waitForSurveyPrintAssets} from './surveyPrintAssets.js';
import './customerSelfIntakeReport.css';

export function CustomerSelfIntakeDocument({value}) {return <CustomerSelfIntakePaper value={value}/>;}

export function CustomerSelfIntakeReportPreview({record,api,active,storeId,storeName,onClose,print,windowMode=false,ownerDocument=document}) {
  const target = useMemo(() => ({ record, api, active, storeId, storeName, ownerDocument }),
    [record, api, active, storeId, storeName, ownerDocument]);
  const initial = useMemo(() => {
    try { return { target, value: active ? customerSelfIntakeReport(record, { storeName }) : null }; }
    catch (failure) { return { target, value: null, error: failure.message }; }
  }, [target, record, storeName, active]);
  const [result, setResult] = useState(null);
  const { value, busy, error, notice, printValue } = result?.target === target ? result : initial;
  const live = useRef(null), flight = useRef(null), printing = useRef(null), printRoot = useRef(null);

  useLayoutEffect(() => {
    live.current = target;
    return () => {
      live.current = null;
      if (flight.current?.target === target) flight.current = null;
      if (printing.current?.target === target) printing.current = null;
    };
  }, [target]);

  useEffect(() => {
    const view = ownerDocument.defaultView;
    const done = () => {
      const request = printing.current;
      printing.current = null;
      if (request) setResult(previous => previous?.target === request.target ? { ...previous, printValue: null } : previous);
    };
    view?.addEventListener('afterprint', done);
    return () => view?.removeEventListener('afterprint', done);
  }, [ownerDocument]);

  async function exportDocument(kind) {
    if (!active || !value || live.current !== target || flight.current) return;
    const request = { target };
    flight.current = request;
    const owns = () => live.current === target && flight.current === request;
    const revise = update => {
      if (owns()) setResult(previous => ({ ...(previous?.target === target ? previous : initial), ...update }));
    };
    revise({ busy: true, error: '', notice: '', printValue: null });
    let authorized = false;
    try {
      const report = await readCurrentSelfIntakeReport(api, record, { storeId, storeName });
      if (!owns()) return;
      authorized = true;
      if (JSON.stringify(report) !== JSON.stringify(value)) {
        revise({ value: report, notice: '설문 내용이 갱신되었습니다. 확인한 뒤 다시 출력해 주세요.' });
        return;
      }
      if (kind === 'csv') {
        const url = URL.createObjectURL(new Blob([customerSelfIntakeReportCsv(report)], { type: 'text/csv;charset=utf-8' }));
        const link = ownerDocument.createElement('a');
        try { link.href = url; link.download = '바디컨디셔너_상담설문.csv'; ownerDocument.body.append(link); link.click(); }
        finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
        revise({ notice: '현재 설문 한 건의 CSV 내려받기를 요청했습니다.' });
      } else {
        flushSync(() => revise({ printValue: report }));
        await waitForSurveyPrintAssets(printRoot.current);
        if (!owns()) return;
        printing.current = request;
        if (print) print();
        else ownerDocument.defaultView.print();
        revise({ notice: '인쇄 화면에서 A4와 프린터 또는 PDF 저장을 선택해 주세요. 내용이 길면 추가 쪽으로 이어집니다.' });
      }
    } catch (failure) {
      if (printing.current === request) printing.current = null;
      revise({ printValue: null, ...(!authorized ? { value: null } : {}),
        error: failure.message || '설문 원문과 권한을 다시 확인해 주세요.' });
    } finally {
      if (owns()) {
        revise({ busy: false });
        flight.current = null;
      }
    }
  }
  const content=<><div className="self-intake-report-actions"><span>A4 · 작성 당시 원문</span><button type="button" disabled={!active||busy||!value} onClick={()=>void exportDocument('csv')}>CSV 내려받기</button><button type="button" className="primary-button" disabled={!active||busy||!value} onClick={()=>void exportDocument('print')}>인쇄·PDF 저장</button></div>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{active&&value&&<CustomerSelfIntakeDocument value={value}/>}</>;
  return <>{windowMode?<section aria-label="설문 원문과 출력">{content}</section>:<ChartUtilityDialog title="설문 인쇄 미리보기" onClose={onClose}>{content}</ChartUtilityDialog>}
    {active&&printValue&&createPortal(<div ref={printRoot} id="customer-self-intake-print-document" className="self-intake-print-root"><CustomerSelfIntakeDocument value={printValue}/></div>,ownerDocument.body)}</>;
}
