import "./headquartersCustomerAccess.css";

const purposes = { quality_review: "관리 관련 문의 확인·답변", direct_counseling: "고객상담 도움 요청 확인·답변" };
const statusText = {
  representative_ready: "대표 계정은 운영 중인 매장의 고객 문의를 확인하고 답변할 수 있습니다.",
  active: "아래 현재 유효 권한으로 고객 문의를 확인하고 답변할 수 있습니다.",
  not_configured: "이 계정에는 고객 문의 권한을 아직 설정하지 않았습니다.",
  revoked: "이 계정의 고객 문의 권한을 해제했습니다.",
  account_unavailable: "현재 계정 상태에서는 고객 문의 권한이 적용되지 않습니다.",
  scope_unavailable: "저장한 설정에 현재 사용할 수 있는 매장이 없습니다.",
  account_changed: "계정의 역할·근무 상태·매장 범위가 바뀌었습니다. 기존 고객 문의 권한은 적용하지 않으며 대표가 다시 확인해 설정해야 합니다.",
  grant_superseded: "이후에 권한 설정이 바뀌었습니다. 현재 유효 권한을 다시 확인해 주세요.",
};
const normalized = value => value.map(row => ({ storeId: row.storeId, purposes: [...row.purposes].sort() }))
  .filter(row => row.purposes.length).sort((a, b) => a.storeId.localeCompare(b.storeId));
export const customerAccessChanged = (before, value) => JSON.stringify(normalized(before ?? [])) !== JSON.stringify(normalized(value ?? []));
export function changeCustomerAccess(value, storeId, purpose, checked) {
  const previous = value.find(row => row.storeId === storeId)?.purposes ?? [];
  return normalized([...value.filter(row => row.storeId !== storeId), { storeId,
    purposes: checked ? [...new Set([...previous, purpose])] : previous.filter(item => item !== purpose) }]);
}
function grantRows(value, storeName) {
  return value?.length ? <ul>{value.map(row => <li key={row.storeId}><strong>{storeName(row.storeId)}</strong>
    <span>{row.purposes.map(purpose => purposes[purpose]).join(" · ")}</span></li>)}</ul> : <p>허용하는 고객 문의 업무 없음</p>;
}

export function HeadquartersCustomerAccessEditor({ account, before, stores, values, onChange }) {
  const storeName = id => stores.find(store => store.id === id)?.displayName ?? `현재 목록에 없는 매장 (${id})`;
  const rowIds = [...new Set([...before.eligibleStoreIds, ...values.map(row => row.storeId), ...before.storeGrants.map(row => row.storeId)])];
  return <section className="hq-customer-access" aria-label="본사 계정 고객 문의 권한">
    <h3 tabIndex={-1}>{account.displayName} · 고객 문의 권한</h3>
    <p>매장별로 확인·답변할 업무를 한 번 설정합니다. 요청마다 상담사를 고르는 절차는 없습니다. 고객 문진·차트·상담 원문 연결은 보류 중입니다.</p>
    <p className="hq-directory-notice">{statusText[before.status] ?? "현재 권한 상태를 다시 확인해 주세요."}</p>
    <details><summary>현재 유효 권한 보기</summary>{grantRows(before.effectiveStoreGrants, storeName)}</details>
    {before.isRepresentative ? <p>대표 계정의 기본 권한은 이 화면에서 바꾸지 않습니다.</p>
      : !before.canManage ? <p>고객 문의 권한의 변경은 대표 본사 계정에서 할 수 있습니다.</p>
        : <><div className="hq-customer-access-grid">{rowIds.map(storeId => {
          const eligible = before.eligibleStoreIds.includes(storeId), selected = values.find(row => row.storeId === storeId)?.purposes ?? [];
          return <fieldset key={storeId}><legend>{storeName(storeId)}</legend>
            {!eligible && <p>현재 계정·매장 상태에서는 적용되지 않습니다. 남아 있는 설정을 해제할 수 있습니다.</p>}
            {Object.entries(purposes).map(([purpose, label]) => <label key={purpose}><input type="checkbox"
              aria-label={`${storeName(storeId)} · ${label}`} checked={selected.includes(purpose)} disabled={!eligible && !selected.includes(purpose)}
              onChange={event => onChange(changeCustomerAccess(values, storeId, purpose, event.target.checked))} />{label}</label>)}
          </fieldset>;
        })}</div>{!rowIds.length && <p>현재 선택할 수 있는 매장이 없습니다. 계정의 근무 상태·활성화와 관리할 매장을 먼저 확인해 주세요.</p>}
        <p>모든 선택을 해제해 저장하면 이 직원의 고객 문의 권한을 해제합니다. 매출·운영 권한과 기존 문의 내용은 유지됩니다.</p></>}
  </section>;
}

export function HeadquartersCustomerAccessReview({ before, after, accountName, storeName }) {
  const next = after?.storeGrants ?? [];
  return <section className="hq-customer-access" aria-label="고객 문의 권한 변경 요약">
    {accountName && <p><strong>{accountName}</strong>의 고객 문의 권한을 변경합니다.</p>}
    <div className="hq-customer-access-comparison"><section><h4>이전 설정</h4>{grantRows(before?.storeGrants ?? [], storeName)}</section>
      <section><h4>저장할 설정</h4>{grantRows(next, storeName)}</section></div>
    <p>{next.length ? "현재 계정과 매장 범위에서만 적용하며, 새 매장을 자동으로 추가하지 않습니다." : "이 계정에서 고객 문의를 확인·답변할 권한을 해제합니다."} 매출·운영 권한, 기존 고객 기록과 PIN은 바꾸지 않습니다.</p>
  </section>;
}
