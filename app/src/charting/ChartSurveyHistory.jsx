import { useEffect, useRef, useState } from 'react';
import { CustomerSelfIntakeViewer } from '../CustomerSelfIntakeViewer.jsx';
import { SurveyIntakeList } from '../SurveyIntakeList.jsx';

/** Customer-bound reference only. Unlinked records stay in the separate inbox. */
export function ChartSurveyHistory({ customer, api, active, scopeKey, storeId, storeName = '' }) {
  const [state, setState] = useState(null), [error, setError] = useState(''), [reload, setReload] = useState(0);
  const owner = useRef(null), buttons = useRef(new Map());
  const [selected, setSelected] = useState(null);
  const [category, setCategory] = useState('');
  const key = JSON.stringify([scopeKey, customer?.id, storeId]);
  const live = useRef(null); live.current = { key, api, active };
  const selection = active && selected?.key === key && selected.api === api ? selected.selection : null;
  useEffect(() => {
    setState(null); setError('');
    if (!active || !api?.listIntakes || !customer?.id || customer.storeId && customer.storeId !== storeId) return;
    let alive = true; const request = { key, api }; owner.current = request;
    Promise.resolve().then(() => api.listIntakes({ customerId: customer.id })).then(value => {
      if (!alive || owner.current !== request || !live.current.active || live.current.key !== key || live.current.api !== api) return;
      if (!Array.isArray(value?.items)) throw Error('이 고객의 설문 목록을 다시 확인해 주세요.');
      setState({ key, api, items: value.items.filter(row => row.customerId === customer.id) });
    }).catch(failure => { if (alive && owner.current === request && live.current.key === key && live.current.active && live.current.api === api) setError(failure.message); });
    return () => { alive = false; if (owner.current === request) owner.current = null; };
  }, [key, api, active, reload]);
  const items = active && state?.key === key && state.api === api ? state.items : null;
  function returnToList() {
    const id = selection?.intakeId; setSelected(null);
    requestAnimationFrame(() => { if (live.current.active && live.current.key === key) buttons.current.get(id)?.focus(); });
  }
  return <>
    <section className="chart-survey-history" aria-label="현재 고객 설문내역" hidden={!!selection} style={{ padding: 'clamp(12px, 3vw, 24px)' }}>
      <header><h2>{customer?.name || '선택 고객'}의 설문내역</h2><p>이 고객에게 연결된 작성 당시 원문을 확인합니다. 글·그림의 작성 중 내용은 유지됩니다.</p>
        <button type="button" disabled={!active} onClick={() => setReload(value => value + 1)}>목록 새로 확인</button></header>
      {error && <p role="alert">{error}</p>}
      {!active ? <p role="status">직원과 고객 범위를 확인한 뒤 다시 열어 주세요.</p>
        : items === null && !error ? <p role="status">이 고객의 설문을 확인하고 있습니다.</p> : null}
      {active && !error && <SurveyIntakeList key={key} items={(items ?? []).filter(item => !category || item.category === category)}
        active={active && items !== null} category={category} onCategoryChange={setCategory}
        emptyText={items && (category && items.length ? '선택한 유형의 설문이 없습니다.'
          : '이 고객에게 연결된 설문이 없습니다. 미연결 설문은 별도 설문 목록에서 확인할 수 있습니다.')}
        renderRow={(item, writtenLabel) => <button type="button" key={item.id}
          ref={node => { if (node) buttons.current.set(item.id, node); else buttons.current.delete(item.id); }}
          onClick={() => setSelected({ key, api, selection: { intakeId: item.id, customerId: customer.id, requestId: crypto.randomUUID() } })}>
          <strong>{item.category === 'skin' ? '피부관리' : '체형관리'} 설문</strong>
          <span>{writtenLabel} · {{ ko: '한국어', en: 'English', ja: '日本語' }[item.language ?? 'ko'] ?? '작성 언어 확인'}</span>
        </button>} />}
    </section>
    {selection && <CustomerSelfIntakeViewer inline selection={selection} api={api} active={active} scopeKey={key}
      storeId={storeId} storeName={storeName} customers={[customer]} onClose={returnToList} />}
  </>;
}
