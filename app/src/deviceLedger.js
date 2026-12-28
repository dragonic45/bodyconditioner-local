// A device-only journal never calls shop payment, sync or revenue services.
export const ledgerTypes = {care:'관리금', topup:'충전금', collect:'미수금 받기', refund:'충전금 반환'};
export function totals(entries) {
  let remaining=0, due=0;
  for(const row of entries){
    remaining+=row.creditDelta;
    due+=row.dueDelta;
    if(!Number.isSafeInteger(remaining)||!Number.isSafeInteger(due)||remaining<0||due<0) throw Error('장부 잔액을 확인해 주세요.');
  }
  return {remaining,due};
}
export function ledgerLine(entries, {id,date,type,label,amount,credit='0',cash='0',confirmDue=false}){
  if(!Object.hasOwn(ledgerTypes,type)||!id||entries.some(e=>e.id===id)) throw Error('이미 처리한 요청인지 목록을 확인하세요.');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date) throw Error('날짜를 확인하세요.');
  if(!label.trim()||label.length>120)throw Error('관리 내용 또는 사유를 입력하세요.');
  const won=v=>{if(!/^\d{1,10}$/.test(v))throw Error('원 단위 숫자를 입력하세요.');return Number(v);};
  const value=won(amount),{remaining,due}=totals(entries);
  const used=type==='care'?won(credit||'0'):0;
  const received=type==='care'?won(cash||'0'):type==='refund'?-value:value;
  if(!value&&type!=='care')throw Error('금액은 1원 이상이어야 합니다.');
  if(used>remaining||type==='refund'&&value>remaining)throw Error('충전 잔액을 초과했습니다.');
  if(type==='care'&&used+received>value)throw Error('받은 돈과 차감액이 관리금보다 많습니다.');
  if(type==='collect'&&value>due)throw Error('미수금보다 많이 입력했습니다.');
  const dueDelta=type==='care'?value-used-received:type==='collect'?-value:0;
  const creditDelta=type==='topup'?value:type==='refund'?-value:-used;
  if(dueDelta>0&&!confirmDue)throw Error('미수금으로 기록할 금액을 확인해 주세요.');
  const row={id,date,type,label:label.trim(),amount:value,received,creditDelta,dueDelta,at:new Date().toISOString()};
  totals([...entries,row]);
  return row;
}
