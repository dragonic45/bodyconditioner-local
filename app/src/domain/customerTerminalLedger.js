import { validateCustomerAccountPage } from './customerAccountOverview.js';
const fail=()=>{throw Object.assign(new Error('선택한 고객의 장부와 금액을 다시 확인해 주세요.'),{code:'CUSTOMER_TERMINAL_LEDGER_INVALID'});};
const money=v=>v===null||Number.isSafeInteger(v)&&v>=0;
// Additional credits come from explicit ledger records. Do not infer bonuses
// from a balance difference or add point-denominated rewards to won balances.
export function customerTerminalLedgerView({overview,credits,rowBalances=[]}, {customerId,storeId}={}) {
  const checked=validateCustomerAccountPage(overview,customerId,storeId);
  if(!Array.isArray(credits)||!Array.isArray(rowBalances))fail();
  const own=credits.filter(row=>row.customerId===customerId&&row.storeId===storeId);
  if(own.length>1000)fail();const ids=new Set();
  for(const row of own){if(typeof row.id!=='string'||!row.id||row.id.length>512||ids.has(row.id)||row.date!==null&&(!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||!Number.isFinite(Date.parse(row.date))||new Date(row.date).toISOString().slice(0,10)!==row.date)
    ||!money(row.paid)||!money(row.bonus)||!['amount','point'].includes(row.unit))fail();ids.add(row.id);}
  const add=(rows,key)=>rows.some(row=>row[key]===null)?null:rows.reduce((sum,row)=>{const value=sum+row[key];if(!Number.isSafeInteger(value))fail();return value;},0);
  const amounts=own.filter(row=>row.unit==='amount'),points=own.filter(row=>row.unit==='point');
  const balances=new Map();for(const row of rowBalances){if(row.customerId!==customerId||row.storeId!==storeId)continue;
    if(balances.has(row.rowId)||!checked.history.some(item=>item.id===row.rowId)||!money(row.remainingBalance))fail();balances.set(row.rowId,row.remainingBalance);}
  return {...checked,creditSummary:{paidTopups:add(amounts,'paid'),bonusAmount:add(amounts,'bonus'),bonusPoints:add(points,'bonus')},
    credits:own.map(({id,date,paid,bonus,unit})=>({id,date,paid,bonus,unit})),
    history:checked.history.map(row=>({...row,remainingAfter:balances.get(row.id)??null}))};
}
