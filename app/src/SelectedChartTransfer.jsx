import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowsClockwise, CaretRight, CheckCircle, Desktop, FilePlus } from '@phosphor-icons/react';
import { fieldNotice } from './staffFieldSession.js';
import PersonalChartPanel from './PersonalChartPanel.jsx';
import './mobileMember.css';

// Review has no network effect. Only Commit can add one new record. An
// interrupted Commit moves to a read-only status check, never an automatic retry.
export default function SelectedChartTransfer({ transfers, api, rows, draft, onBack, volatileOnly = false }) {
  const [source, select] = useState(draft);
  const [review, show] = useState(null);
  const [phase, change] = useState('choose');
  const [error, warn] = useState('');
  const [busy, wait] = useState(false);
  const active = useRef(null), title = useRef(null), panel = useRef(null);
  useEffect(() => () => { active.current = null; }, []);
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
    title.current?.focus({preventScroll:true});
  },[phase,source]);
  function back() {
    if (active.current) return;
    warn('');
    if (phase === 'done' || draft || phase === 'choose') { onBack(phase === 'done'); return; }
    show(null); change('choose');
  }
  async function run(action, row) {
    if (active.current) return;
    const token = {};
    active.current = token;
    wait(true); warn('');
    try {
      if (action === 'review') {
        const customer = await api.open(row.id);
        if (active.current !== token) return;
        if (!customer?.assigned || customer.id !== row.id || customer.name !== row.name || !customer.visitId
          || !customer.visitIds.includes(customer.visitId) || (draft && draft.visitId !== customer.visitId)) {
          throw Object.assign(new Error(), {code:'FIELD_TARGET_CHANGED'});
        }
        const result = await transfers.review({source: draft ? 'draft' : 'personal', id:source.id,
          revision:source.revision, customerId:row.id, visitId:customer.visitId});
        if (active.current !== token) return;
        if (!result || result.name !== row.name || result.date !== source.date) throw Object.assign(new Error(),{code:'FIELD_SOURCE_CHANGED'});
        show(result);
        change(result.state === 'check' ? 'check' : 'ready');
        return;
      }
      if (!review || (action === 'commit' && phase !== 'ready') || (action === 'status' && phase !== 'check')) return;
      const result = await transfers[action](review.reviewId);
      if (active.current !== token) return;
      if (result.state === 'committed') {
        change('done');
        show({...review, already:result.alreadyAdded === true});
      } else if (result.state === 'absent' && action === 'status') change('ready');
      else throw new Error();
    } catch (reason) {
      if (active.current !== token) return;
      if (action === 'commit' || action === 'status') change('check');
      warn(reason?.code ? fieldNotice(reason) : action === 'review'
        ? '담당 차트를 다시 받고 고객과 방문을 확인해 주세요.' : fieldNotice('FIELD_IMPORT_UNCONFIRMED'));
    } finally {
      if (active.current === token) { wait(false); active.current = null; }
    }
  }

  if (!source) return <PersonalChartPanel api={transfers.archive} readOnly onExit={() => onBack(false)}
    exitLabel="담당 목록" onPick={chosen => select(chosen)} />;

  return <main className="sf-shell" ref={panel} aria-label="선택한 차트 PC 반영">
    <section className="sf-card mm-transfer">
      <button type="button" className="sf-back" disabled={busy} onClick={back}>
        <ArrowLeft size={18} aria-hidden="true"/>{phase === 'done' ? '담당 목록' : draft ? '내 초안으로' : phase === 'choose' ? '담당 목록' : '대상 다시 선택'}
      </button>
      <div className="sf-heading">
        <span>{phase === 'done' ? <CheckCircle size={29} weight="duotone"/> : <FilePlus size={29} weight="duotone"/>}</span>
        <div><p>{draft ? '이 기기의 내 초안' : '이 기기의 개인 차트'}</p>
          <h1 tabIndex={-1} ref={title}>{phase === 'done' ? review.already ? '이미 추가된 차트입니다' : 'PC에 추가했습니다'
            : review ? phase === 'check' ? '저장 결과 확인' : '추가할 기록 확인' : '담당 고객 선택'}</h1>
        </div>
      </div>
      <p className="mm-file">{source.title?.trim() || (draft ? '내 차트 초안' : '제목 없는 차트')} <span>{source.date}</span></p>
      {review ? <>
        <dl><div><dt>담당 고객</dt><dd>{review.name}</dd></div>
          <div><dt>최근 방문 번호</dt><dd>{review.visitId}</dd></div>
          <div><dt>저장 방식</dt><dd>새 차트 1건 추가</dd></div>
          <div><dt>그림 표시</dt><dd>{review.marks}개</dd></div>
        </dl>
        {review.sample && <p className="mm-sample">{review.sample}</p>}
        {review.unplaced && <p className="mm-caution">{volatileOnly ? '그림에 놓지 않은 메모는 저장되지 않습니다. 돌아가서 위치를 지정해 주세요.' : '그림에 놓지 않은 메모는 기기에만 남습니다.'}</p>}
        <p className="sf-help">{phase === 'done' ? volatileOnly ? '매장 PC에 새 기록이 저장됐습니다. 기존 기록은 그대로 유지됩니다.' : '기존 PC 차트와 기기 원본은 그대로 보관됩니다.'
          : phase === 'check' ? '같은 요청으로 저장된 차트가 있는지 먼저 확인합니다. 이 단계에서는 저장하지 않습니다.'
          : '고객과 방문이 맞는지 확인하세요. 선택한 글과 그림만 추가하고 기존 기록은 유지합니다.'}</p>
      </> : <>
        <p className="sf-help">{draft ? '이 초안의 담당 고객과 최근 방문을 확인합니다.' : '선택한 고객의 최근 방문에 추가합니다. 다음 화면에서 방문을 확인하세요.'}</p>
        {!draft && <button type="button" className="mm-inline" onClick={() => { select(null); warn(''); }} disabled={busy}>다른 개인 차트 선택</button>}
      </>}
      {error && <p role="alert" className="sf-error">{error}</p>}
      {busy && <p role="status" className="sf-help">확인하고 있습니다…</p>}
      {review ? <button type="button" disabled={busy} className="sf-submit"
        onClick={() => phase === 'done' ? back() : run(phase === 'check' ? 'status' : 'commit')}>
        {phase === 'check' ? <><ArrowsClockwise size={20}/>같은 요청 결과 확인</> : phase === 'done' ? '담당 목록으로'
          : <><Desktop size={20}/>확인하고 PC에 추가</>}
      </button> : <div className="mm-targets">
        {rows.length ? rows.map(row => <button type="button" key={row.id} disabled={busy} onClick={() => run('review',row)}>
          <span>{row.name}<small>{row.id}</small></span><CaretRight size={18}/></button>)
          : <p>담당 고객이 없습니다. 매장에서 담당 고객과 방문을 먼저 확인해 주세요.</p>}
      </div>}
    </section>
  </main>;
}
