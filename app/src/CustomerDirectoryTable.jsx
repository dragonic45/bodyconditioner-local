export function CustomerDirectoryTable({ rows, group, hasFilters, selectedId, onSelect, onContextMenu, compact = false }) {
  return <div className="customer-table-wrap">
    <table className={`data-table customer-list-table customer-directory-table${compact ? ' customer-directory-compact' : ''}`} aria-label={group === 'test' ? '검수 고객 목록' : '일반 고객 목록'}>
      <thead><tr>
        <th scope="col">이름</th><th scope="col">전화번호</th><th scope="col">마지막 방문</th>{!compact && <><th scope="col">주요 고민</th><th scope="col">상태</th></>}
      </tr></thead>
      <tbody>{rows.map(customer => {
        const selected = selectedId === customer.id;
        const birth = customer.birth || customer.birthDate || customer.birthdate;
        return <tr key={customer.id} className={selected ? 'selected' : undefined} onClick={() => onSelect(customer)}
          onContextMenu={onContextMenu ? event => onContextMenu(event, customer) : undefined}>
          <td className="customer-directory-name">
            <button type="button" aria-pressed={selected} onClick={event => {
              event.stopPropagation();
              onSelect(customer, true);
            }}>{customer.name || '이름 미입력'}</button>
            {!compact && birth && <small>{birth}</small>}
          </td>
          <td className="customer-directory-phone">
            <span className="customer-directory-mobile-label" aria-hidden="true">전화번호</span> {customer.phoneDisplay}
          </td>
          <td className="customer-directory-visit">
            <span className="customer-directory-mobile-label" aria-hidden="true">마지막 방문</span>
            {customer.visitDates.length
              ? <time dateTime={customer.visitDates[0]}>{customer.lastVisitDisplay}</time>
              : <span>{customer.lastVisitDisplay}</span>}
            {customer.visitCount > 0 && <small>{customer.visitDisplay}</small>}
          </td>
          {!compact && <><td className="customer-directory-concern">
            <span className="customer-directory-mobile-label" aria-hidden="true">주요 고민</span> {customer.concern || '미입력'}
          </td>
          <td className="customer-directory-status"><span className={`status-badge ${String(customer.status ?? '확인 필요').replaceAll(' ', '-')}`}>{customer.status ?? '확인 필요'}</span></td></>}
        </tr>;
      })}</tbody>
    </table>
    {!rows.length && <div className="customer-list-empty">
      {hasFilters ? <><strong>조건에 맞는 고객이 없습니다.</strong><span>검색어나 방문 날짜를 바꿔보세요.</span></>
        : <strong>{group === 'test' ? '표시할 검수 고객이 없습니다.' : '등록된 일반 고객이 없습니다.'}</strong>}
    </div>}
  </div>;
}
