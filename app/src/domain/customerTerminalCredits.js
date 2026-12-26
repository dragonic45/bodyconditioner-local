import {shopDateKey} from '../shopDate.js';
import {customerTerminalLedgerView} from './customerTerminalLedger.js';
import {customerAccountPage} from './customerAccountOverview.js';

// Use an explicit top-up/credit pair, never a difference in today's balance.
// Older grants without a paid/bonus source stay unknown instead of becoming 0.
export function customerTerminalCreditBasis({customer,overview,accounts=[],entries=[],ledger}) {
 const own=rows=>rows.filter(row=>row.storeId===customer.storeId&&row.customerId===customer.id&&!row.deletedAt);
 const local=own(entries),balances=own(accounts).filter(row=>row.type==='balance');
 const credits=[];
 for(const entry of local.filter(row=>['register','grant'].includes(row.action)&&row.delta>0&&['amount','point'].includes(row.unit))){
  const receipt=ledger.ledgerTopups?.find(row=>row.benefitEntryId===entry.id&&row.accountId===entry.accountId&&row.date===shopDateKey(entry.occurredAt??entry.createdAt)
   && ledger.prepaidEntries?.some(source=>source.id===entry.id)&&entry.reasonCode==='ledger-topup');
  // A receipt must identify this exact credited entry. Amount/date matches alone
  // cannot distinguish two top-ups made on the same day.
  const exact=receipt&&receipt.benefitEntryId===entry.id;
  credits.push({id:entry.id,customerId:customer.id,storeId:customer.storeId,date:shopDateKey(entry.occurredAt??entry.createdAt)??null,unit:entry.unit,
   paid:entry.unit==='point'?0:exact&&Number.isSafeInteger(receipt.amount)&&receipt.amount<=entry.delta?receipt.amount:null,
   bonus:entry.unit==='point'?entry.delta:exact&&Number.isSafeInteger(receipt.amount)&&receipt.amount<=entry.delta?entry.delta-receipt.amount:null});
 }
 if(!credits.length&&balances.some(row=>row.currentValue>0))credits.push({id:'unknown-opening',customerId:customer.id,storeId:customer.storeId,date:null,unit:'amount',paid:null,bonus:null});
 const rowBalances=overview.history.map(row=>{
  const use=local.filter(entry=>entry.ledgerChargeId===row.chargeId&&entry.action==='consume'&&entry.unit==='amount');
  return {rowId:row.id,customerId:customer.id,storeId:customer.storeId,remainingBalance:balances.length===1&&use.length===1&&use[0].accountId===balances[0].id&&Number.isSafeInteger(use[0].balanceAfter)&&use[0].balanceAfter>=0?use[0].balanceAfter:null};
 });
 const page=customerAccountPage(overview),view=customerTerminalLedgerView({overview:page,credits,rowBalances:rowBalances.filter(row=>page.history.some(item=>item.id===row.rowId))},{customerId:customer.id,storeId:customer.storeId});
 return {credits,rowBalances,creditSummary:view.creditSummary,statementCredits:view.credits};
}
