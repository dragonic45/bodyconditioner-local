import { useEffect, useMemo, useRef } from 'react';
import logo from '../../public/assets/site-renewal-20261121/bodyconditioner-blue.webp';
import { buildServiceFeedbackPaperModel } from './serviceFeedbackPaperModel.js';
import './ServiceFeedbackPaper.css';

function Header({ model }) {
  return <header className="service-feedback-paper-header"><div className="service-feedback-paper-brand"><img src={logo} alt="바디컨디셔너"/><div><strong>바디컨디셔너</strong><span>{model.storeName || model.caption}</span></div><span>{model.website ? '웹 접수 답변' : ({blank:'직접 작성용',draft:'작성 중 초안',saved:'매장 보관 답변'})[model.mode]}</span></div>
    <h1>{model.title}</h1><p className="service-feedback-paper-caption">답변은 매장에서 확인하고 서비스 개선을 위해 보관합니다.</p>
    {model.website
      ? <dl className="service-feedback-paper-meta"><div><dt>웹 접수 시각</dt><dd>{model.savedAt}</dd></div></dl>
      : <dl className="service-feedback-paper-meta"><div><dt>작성 시각</dt><dd>{model.answeredAt || (model.mode === 'blank' ? '\u00a0' : '확인 필요')}</dd></div><div><dt>보관 시각</dt><dd>{model.savedAt || (model.mode === 'blank' ? '\u00a0' : '아직 확정하지 않음')}</dd></div><div><dt>입력·보관 담당</dt><dd>{model.operatorName || (model.mode === 'blank' ? '\u00a0' : '확인 필요')}</dd></div></dl>}
  </header>;
}
function Question({ row, index, blank }) {
  return <section className={`service-feedback-paper-question${row.kind === 'text' ? ' is-text' : ''}`}><h2><span>{String(index+1).padStart(2,'0')}</span>{row.label}</h2>
    {row.options.length > 0 ? <><div className="service-feedback-paper-options">{row.options.map((option,n) => <span className={option.selected ? 'is-selected' : ''} key={n}><span aria-hidden="true">{option.selected ? '☑' : '□'}</span>{option.label}</span>)}</div>{!blank && row.unanswered && <p className="service-feedback-paper-empty">선택 없음</p>}{!blank && row.unlistedAnswer && <p className="service-feedback-paper-answer">{row.unlistedAnswer}</p>}</>
      : blank ? <div className="service-feedback-paper-writing" aria-label={`${row.label} 기입란`}/>
        : <p className={`service-feedback-paper-answer${row.unanswered ? ' service-feedback-paper-empty' : ''}`}>{row.answer}</p>}
  </section>;
}
export function ServiceFeedbackPaper({ value = null, blank = false, onReady }) {
  const model = useMemo(() => buildServiceFeedbackPaperModel({ value, blank }), [value,blank]);
  const key = JSON.stringify(model), root = useRef(null), notify = useRef(onReady);notify.current = onReady;
  useEffect(() => {
    let alive = true;notify.current?.(false);
    if (!model.rows.length) return;
    (async () => {try {
      await document.fonts.ready;
      await Promise.all([...root.current.querySelectorAll('img')].map(image => image.decode()));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (alive) {root.current.dataset.ready='true';notify.current?.(true);}
    } catch {if (alive) {root.current.dataset.ready='false';notify.current?.(false);}}})();
    return () => {alive=false;notify.current?.(false);};
  }, [key]);
  return <article ref={root} className={`service-feedback-paper is-${model.mode}`} aria-label={model.mode === 'blank' ? '빈 관리 이용 후기 설문' : '관리 이용 후기 인쇄 원문'}>
    {!model.rows.length ? <p>출력할 후기 양식의 질문을 먼저 확인해 주세요.</p> : <table className="service-feedback-paper-flow"><thead><tr><td><Header model={model}/></td></tr></thead><tbody>{model.rows.map((row,index) => <tr key={row.id || index} className={row.kind==='text'&&!blank?'can-flow':''}><td><Question row={row} index={index} blank={blank}/></td></tr>)}</tbody></table>}
  </article>;
}
