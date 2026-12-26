import { useEffect, useRef, useState } from 'react';
import { moveProgramOrder, sortProgramCatalog } from './programUi.js';

const empty = () => ({ sort: 'manual', ids: [] });
function read(key) {
  if (!key) return empty();
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    return saved && ['manual', 'name', 'price', 'duration'].includes(saved.sort) && Array.isArray(saved.ids)
      ? { sort: saved.sort, ids: saved.ids.filter(id => typeof id === 'string') } : empty();
  } catch { return empty(); }
}
export function useProgramCatalogOrder(programs, storeId, notify) {
  const key = storeId ? `bc:program-catalog-view:v1:${storeId}` : '';
  const [state, setState] = useState(() => ({ key, value: read(key) }));
  const dragging = useRef(null);
  useEffect(() => { setState({ key, value: read(key) }); dragging.current = null; }, [key]);
  const value = state.key === key ? state.value : read(key);
  const ordered = sortProgramCatalog(programs, value);
  const persist = next => {
    try { if (key) localStorage.setItem(key, JSON.stringify(next)); }
    catch { notify?.('목록 순서를 저장하지 못했습니다. 저장 공간을 확인해주세요.'); return false; }
    setState({ key, value: next }); return true;
  };
  const move = (source, target) => {
    if (source === target) return;
    const ids = moveProgramOrder(ordered.map(row => row.id), source, target);
    if (persist({ sort: 'manual', ids })) notify?.('프로그램 표시 순서를 저장했습니다.');
  };
  return { ordered, sort: value.sort, setSort: sort => persist({ ...value, sort }), move, dragging };
}

export function ProgramOrderControl({ order, disabled }) {
  return <label className="program-order-control">정렬<select aria-label="프로그램 정렬" value={order.sort} disabled={disabled} onChange={event => order.setSort(event.target.value)}>
    <option value="manual">직접 정한 순서</option><option value="name">이름순</option><option value="price">가격 낮은순</option><option value="duration">시간 짧은순</option>
  </select></label>;
}
