import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChartUtilityDialog } from './ChartUtilityDialog.jsx';
import { waitForSurveyPrintAssets } from './surveyPrintAssets.js';
import logo from '../public/assets/site-renewal-20261121/bodyconditioner-blue.webp';
import './ledgerPrint.css';

function LedgerPaper({ report }) {
  return <article className="ledger-paper" aria-label={`${report.title} 출력용`}>
    <header className="ledger-paper-header">
      <div className="ledger-paper-brand"><img src={logo} alt=""/><span>바디컨디셔너</span></div>
      <h2>{report.title}</h2>
      <dl className="ledger-paper-meta">
        {report.storeName && <div><dt>매장</dt><dd>{report.storeName}</dd></div>}
        <div><dt>조회 대상</dt><dd>{report.scope}</dd></div>
        <div><dt>조회 기간</dt><dd>{report.period}</dd></div>
        <div><dt>조회 일시</dt><dd>{report.printedAt}</dd></div>
      </dl>
    </header>
    <dl className="ledger-paper-summary" aria-label="장부 합계">
      {report.summary.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    <p className="ledger-paper-note">{report.note}</p>
    {report.sections.map(section => <table key={section.title}>
      <caption>{section.title} <span>{section.rows.length}건</span></caption>
      <colgroup>{section.columns.map((col, index) => <col key={index} style={{ width:`${col.width}%` }}/>)}</colgroup>
      <thead><tr>{section.columns.map(col => <th key={col.label} scope="col" className={col.numeric ? 'number' : undefined}>{col.label}</th>)}</tr></thead>
      <tbody>{section.rows.length ? section.rows.map(row => <tr key={row.id}>{row.cells.map((value, index) =>
        <td key={index} className={section.columns[index].numeric ? 'number' : undefined}>{value}</td>)}</tr>) : <tr>
        <td colSpan={section.columns.length}>조회 범위에 저장된 기록이 없습니다.</td>
      </tr>}</tbody>
    </table>)}
  </article>;
}

function LedgerPrintPreview({ report, isCurrent, onClose }) {
  const root = useRef(null), busy = useRef(false), current = useRef(null), mounted = useRef(false);
  const [ready, setReady] = useState(false), [error, setError] = useState('');
  current.current = { isCurrent, ready };
  useEffect(() => {
    let preparing = true;
    mounted.current = true;
    const before = () => {
      if (!current.current?.isCurrent() || !current.current.ready) document.body.dataset.ledgerPrint = 'blocked';
    };
    const after = () => { delete document.body.dataset.ledgerPrint; };
    window.addEventListener('beforeprint',before);
    window.addEventListener('afterprint',after);
    waitForSurveyPrintAssets(root.current).then(() => {
      if (preparing && current.current.isCurrent()) setReady(true);
    }).catch(() => {
      if (preparing) setError('인쇄에 필요한 글꼴과 이미지가 준비되지 않았습니다. 미리보기를 다시 열어 주세요.');
    });
    return () => {
      preparing = false;
      mounted.current = false;
      window.removeEventListener('beforeprint',before);
      window.removeEventListener('afterprint',after);
      after();
    };
  }, []);
  async function requestPrint() {
    if (!ready || busy.current || !isCurrent()) return;
    busy.current = true;
    try {
      await waitForSurveyPrintAssets(root.current);
      if (mounted.current && current.current.ready && current.current.isCurrent()) {
        delete document.body.dataset.ledgerPrint;
        window.print();
      }
    } catch {
      if (mounted.current && current.current.isCurrent()) setError('인쇄 준비를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally { busy.current = false; }
  }
  return <>
    <ChartUtilityDialog title="장부 A4 출력" onClose={onClose}>
      <div className="ledger-print-toolbar"><span>{report.title} · {report.scope}</span>
        <button type="button" className="primary-button" disabled={!ready} onClick={() => void requestPrint()}>인쇄·PDF 저장</button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="ledger-print-preview"><LedgerPaper report={report}/></div>
    </ChartUtilityDialog>
    {createPortal(<div id="ledger-print-document" ref={root} aria-hidden="true"><LedgerPaper report={report}/></div>,document.body)}
  </>;
}

export function LedgerPrintButton({ available, scope, revision, build }) {
  const [preview, setPreview] = useState(null);
  const isOpen = !!preview && available && preview.scope === scope && preview.revision === revision;
  const current = useRef(false);
  current.current = isOpen;
  useEffect(() => { if (preview && !isOpen) setPreview(null); },[preview,isOpen]);
  const open = () => {
    if (!available) return;
    const printedAt = new Intl.DateTimeFormat('ko-KR',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Seoul'}).format(new Date());
    setPreview({ scope, revision, report:{ ...build(), printedAt } });
  };
  return <>
    <button type="button" disabled={!available} onClick={open}>A4 출력</button>
    {isOpen && <LedgerPrintPreview report={preview.report} isCurrent={() => current.current} onClose={() => setPreview(null)}/>}
  </>;
}
