import { getIncludedStorePlans, STORE_COMMON_PROTECTIONS } from "./domain/storePlans.js";
import { STORE_RELEASE_POLICY } from './domain/storeReleasePolicy.js';

export function FreeLightStoreGuide({ status, internal, fresh, busy, canRefresh, message, onRefresh, onReturn, returnLabel, children }) {
  const allFeatures = !STORE_RELEASE_POLICY.featureTiersEnabled;
  return <>
    <header className="store-trial-heading"><p className="eyebrow">매장 이용 안내</p><h1>{allFeatures ? '등급 제한 없이 이용' : '라이트 무료 이용'}</h1>
      <p>{allFeatures ? '매장관리자는 자기 매장의 모든 기능을 사용할 수 있습니다.' : '고객 관리와 차팅, 급여·세금·보험·명세서 기능을 무료로 제공합니다.'}</p></header>
    <div className="store-trial-toolbar"><p>{allFeatures ? '구독 등급 미적용 · 현재 직원의 역할과 매장 범위 적용' : status ? <><strong>{status.storeName}</strong> · {fresh ? "연결 확인됨" : "마지막 확인 상태"}</> : "매장 연결 상태를 확인해 주세요."}</p>
      {!allFeatures && <button type="button" className="secondary-button" disabled={!canRefresh || busy} onClick={onRefresh}>{busy ? "확인 중…" : "상태 다시 확인"}</button>}</div>
    {message && <p className="store-trial-message" role="status">{message}</p>}
    <section className="store-trial-compact" style={{ display: "block" }} aria-labelledby="free-light-features"><h2 id="free-light-features">현재 무료로 제공하는 기능</h2>
      <p className="trial-no-charge">이용료 0원 · 카드 등록 없음 · 30일 체험 신청 없음</p>
      <ul className="trial-feature-list">{getIncludedStorePlans(allFeatures ? 'hard' : 'light').flatMap(plan => plan.items).map(item => <li key={item}>{item}</li>)}</ul>
      <p>직원별 권한과 연결된 기기 기준은 그대로 적용합니다. 급여·세무 원문은 PC에서 다룹니다.</p>
      {internal && <p>이 매장의 기존 내부 운영 기능은 유지합니다.</p>}
      {!fresh && !allFeatures && <p>연결을 확인하지 못해도 저장된 기록은 유지됩니다. 마지막으로 확인한 이용 상태를 기준으로 업무를 이어갑니다.</p>}
      {allFeatures && <p>직원의 역할·담당 매장·고객 전용 태블릿 구분은 유지합니다. 외부 AI·자료 서비스는 공급 설정과 실제 호출 비용을 별도로 확인합니다.</p>}
      <p>유료 서비스의 시작 시점과 조건은 추후 안내합니다. 무료 이용만으로 유료 구독이나 자동결제가 시작되지 않습니다.</p>
    </section>
    {children}
    <section className="store-trial-common"><div><h2>기록과 업무 보호</h2><p>기존 기록과 매장별 권한을 유지합니다.</p></div><ul>{STORE_COMMON_PROTECTIONS.map(item => <li key={item.id}>{item.text}</li>)}</ul></section>
    <div className="store-trial-actions"><button type="button" className="primary-button" onClick={onReturn}>{returnLabel}</button></div>
  </>;
}
