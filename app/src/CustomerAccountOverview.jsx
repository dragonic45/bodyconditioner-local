import { useState } from 'react';
import './customerPortal.css';

const quantity=(value,unit)=>typeof value==='number'&&Number.isFinite(value)?`${value.toLocaleString('ko-KR')}${['count','session','회'].includes(unit)?'회':['point','points','점'].includes(unit)?'점':unit==='amount'||unit==='원'?'원':''}`:'확인 필요';
export function CustomerAccountOverview({overview,onSign,onReadSignature,onLoadMore,busy=false,selectedId=null}){
  const [expanded,setExpanded]=useState(null);
  if(!overview)return null;
  const history=overview.history??[];
  return <section className="customer-account-overview" aria-label="전체 이용 내역">
    <header><h2>{overview.customer?.name?`${overview.customer.name} 고객님 이용 내역`:'고객 이용 내역'}</h2><p>이용 {overview.visitCount}회 · 전체 내역 {overview.historyTotal??history.length}건</p></header>
    <div className="customer-account-summary"><article><span>남은 충전 잔금</span><strong>{quantity(overview.remainingBalance,'amount')}</strong></article><article><span>미수금</span><strong>{quantity(overview.outstanding,'amount')}</strong></article></div>
    {overview.creditSummary&&<section aria-label="충전금·추가 마일리지 확인"><div className="customer-account-summary"><article><span>충전금</span><strong>{quantity(overview.creditSummary.paidTopups,'amount')}</strong></article><article><span>추가 마일리지</span><strong>{quantity(overview.creditSummary.bonusAmount,'amount')}</strong></article><article><span>별도 포인트</span><strong>{quantity(overview.creditSummary.bonusPoints,'point')}</strong></article></div><details><summary>충전·마일리지 내역</summary>{overview.credits.map(row=><p key={row.id}>{row.date||'날짜 확인 필요'} · 충전 {quantity(row.paid,row.unit)} · 추가 {quantity(row.bonus,row.unit)}</p>)}</details></section>}
    {!!overview.accounts?.length&&<div className="customer-account-cards">{overview.accounts.map(account=><article key={account.id}>
      <h3>{account.name}</h3><strong>남음 {quantity(account.currentValue,account.unit)}</strong>
      <p>총 {quantity(account.totalValue,account.unit)} · 사용 {quantity(account.used,account.unit)}</p>
      {account.validUntil&&<small>이용기한 {account.validUntil}</small>}
    </article>)}</div>}
    <div className="customer-account-history" role="list" aria-label="날짜별 차감과 서명 내역">
      {history.length===0?<p>아직 이용 내역이 없습니다.</p>:history.map(row=><article key={row.id} role="listitem" className={row.id===selectedId?'current':''}>
        <div className="customer-account-history-title"><strong>{row.sequence?`${row.sequence}회차`:'취소된 이용'} · {row.date}</strong><span className={row.signature?.state==='signed'?'signed':'unsigned'}>{row.signature?.state==='signed'?'서명 확인':'서명 전'}</span></div>
        <h3>{row.label}</h3>
        {row.managementAmount!==null&&<p>관리금 {quantity(row.managementAmount,'amount')}{row.outstanding?` · 미수금 ${quantity(row.outstanding,'amount')}`:''}</p>}
        {row.uses.map((use,index)=><p key={`${use.accountId}-${index}`}>{use.name||'이용권'} {quantity(use.quantity,use.unit)} 차감 · {quantity(use.before,use.unit)} → {quantity(use.after,use.unit)}{use.cancelled?' · 취소됨':''}</p>)}
        {row.signature?.signedAt&&<small>확인 서명 {new Date(row.signature.signedAt).toLocaleString('ko-KR')}</small>}
        <div className="customer-account-row-actions">
          {row.chargeId&&<button type="button" onClick={()=>setExpanded(expanded===row.id?null:row.id)} aria-expanded={expanded===row.id}>금액 자세히</button>}
          {onSign&&row.state==='active'&&<button type="button" className="primary-button" disabled={busy} onClick={()=>onSign(row)}>{row.signature?.state==='signed'?'다시 확인받기':'이 내역 확인·서명'}</button>}
          {onReadSignature&&row.signature?.state==='signed'&&<button type="button" disabled={busy} onClick={()=>onReadSignature(row)}>기존 확인 서명 보기</button>}
        </div>
        {expanded===row.id&&<dl className="customer-account-money"><div><dt>충전금·이용권 사용</dt><dd>{quantity(row.prepaidApplied,'amount')}</dd></div><div><dt>별도로 받은 돈</dt><dd>{quantity(row.cashPaid,'amount')}</dd></div><div><dt>미수금</dt><dd>{quantity(row.outstanding,'amount')}</dd></div></dl>}
      </article>)}
    </div>
    {(overview.historyTotal??history.length)>history.length&&!onLoadMore&&<p className="customer-account-notice">전체 {overview.historyTotal}건 중 {history.length}건을 표시합니다. 전체 목록은 직원의 고객 장부에서 이어서 확인할 수 있습니다.</p>}
    {overview.nextOffset!==null&&overview.nextOffset!==undefined&&onLoadMore&&<button type="button" disabled={busy} onClick={onLoadMore}>이전 내역 더 보기 · {history.length}/{overview.historyTotal}건</button>}
    <p className="customer-account-notice">{overview.notice}</p>
  </section>;
}
