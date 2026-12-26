import { STORE_NAMES as S } from '../domain/clinic.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import { customerDataRequestReplayFingerprint } from '../domain/customerDataRequestFingerprint.js';
import { buildCustomerSettlement, CUSTOMER_SETTLEMENT_SCHEMA, settlementEntryId, settlementBenefitBasis, settlementCashBasis } from '../domain/customerSettlement.js';
import { ledgerFailure, validateLedgerEvent, spendableLedgerBalance } from '../domain/customerLedger.js';
import { activeCashEntries, refundableCashAmount } from '../domain/cashLedger.js';
import { normalizeActor, makeBenefitAccount, applyBenefitDelta, makeBenefitLedgerEntry, makeBenefitLedgerEntryId, validateBenefitConsumption } from '../domain/returnCyclesBenefits.js';
import { customerSettlementAuthority, readCustomerSettlementData } from './customerSettlementDb.js';
import { requestToPromise as request, transactionDone, enqueue } from './clinicDb.js';
import { assertStrictTransaction } from './durableTransactions.js';
import { assertCustomerDataRequestWriteAllowed } from './customerDataRequestWriteGuard.js';
import { assertBusinessVerificationWriteAllowed } from './businessVerificationWriteGuard.js';
import { assertBusinessWorkEntitlement } from './businessWorkEntitlementGate.js';
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { appendBenefitTransaction } from './benefitTransactionsDb.js';
import { benefitWriteStores, beginBenefitWrite, guardBenefitWrite } from './benefitWriteDb.js';

const fail = (code, message) => { throw ledgerFailure(code, message); };
const add = (a,b) => { const total=a+b; if(!Number.isSafeInteger(total))fail('AMOUNT','금액의 계산 범위를 확인해 주세요.'); return total; };
const same = (a,b) => canonicalizeJson(a)===canonicalizeJson(b);
async function derivedUuid(seed, part) {
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${seed}\0${part}`))).slice(0,16);
  bytes[6]=(bytes[6]&15)|64; bytes[8]=(bytes[8]&63)|128;
  const hex=[...bytes].map(n=>n.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
function settlementRow(command,basis,context,stamp) {
  const row={schema:CUSTOMER_SETTLEMENT_SCHEMA,id:settlementEntryId(command.storeId,command.requestId),requestId:command.requestId,
    storeId:command.storeId,customerId:command.customerId,kind:command.kind,command,original:canonicalizeJson(command),basis,
    immutable:true,revision:1,actorId:context.actor.id,deviceId:context.deviceId,createdAt:stamp};
  row.fingerprint=canonicalizeJson(row); return row;
}

// One local transaction owns the cash, balance-use, charge, allocation and
// durable receipt. No payment API, HQ request, implicit visit or legacy rewrite.
export async function saveCustomerLedgerEvent(db, untrusted, context) {
  const check=customerSettlementAuthority(context); check(); validateLedgerEvent(untrusted);
  assertBusinessVerificationWriteAllowed(context,'customer-settlement');
  assertBusinessWorkEntitlement(context,'customer-settlement',context.actor);
  const input=structuredClone(untrusted),storeId=context.actor.storeId;
  if(input.storeId!==storeId)fail('AUTH','현재 매장의 장부만 기록할 수 있습니다.');
  const original=canonicalizeJson(input),key=`customer-ledger:${storeId}:${input.requestId}`,rejectionKey=`${key}:rejected`;
  const cashRequest=await derivedUuid(input.requestId,'cash'),allocationIds=new Map();
  for(const source of input.sources??[])allocationIds.set(source.accountId,await derivedUuid(input.requestId,`prepaid:${source.accountId}`));
  const cashAllocationId=await derivedUuid(input.requestId,'cash-allocation'); check();
  const stores=[S.customers,S.visits,S.salesLedgerEntries,S.cashLedgerEntries,S.benefitAccounts,S.benefitLedgerEntries,S.benefitTransactions,S.customerSettlementEntries,S.syncMeta,S.syncOutbox,...benefitWriteStores(context.benefitWrite)];
  const tx=db.transaction([...new Set(stores)],'readwrite',{durability:'strict'}),done=transactionDone(tx);done.catch(()=>{});
  let committed=false;
  try {
    assertStrictTransaction(tx);
    const data=await readCustomerSettlementData(tx,storeId,input.customerId),meta=tx.objectStore(S.syncMeta);
    const [previous,rejected,editReceipt]=await Promise.all([request(meta.get(key)),request(meta.get(rejectionKey)),readEditReceipt(tx,context.storageReceipt)]);
    if(previous||rejected){
      const receipt=previous??rejected;
      if(receipt.actorId!==context.actor.id||receipt.original!==original)fail('DUPLICATE','같은 저장 요청의 고객·금액이 달라졌습니다. 기존 내역을 확인해 주세요.');
      if(rejected)throw Object.assign(new Error(rejected.message), { code: rejected.code.startsWith('CUSTOMER_LEDGER_') ? rejected.code : `CUSTOMER_LEDGER_${rejected.code}`, ledgerRejected: true });
      if(editReceipt&&editReceipt.result?.id!==previous.result.id)fail('RECEIPT','저장 확인 내역이 다릅니다.');
      check();writeEditReceipt(tx,context.storageReceipt,previous.result);await done;committed=true;check();
      return {...buildCustomerSettlement(data),entry:previous.result,ledgerEvent:previous.result,idempotent:true};
    }
    const workspace=buildCustomerSettlement(data);
    if(workspace.customer.revision!==input.customerRevision||workspace.revision!==input.expectedRevision)fail('STALE','다른 창에서 고객·장부가 바뀌었습니다. 최신 내역을 확인해 주세요.');
    await assertCustomerDataRequestWriteAllowed(tx,{storeName:S.customers,recordId:input.customerId,customerId:input.customerId,storeId,baseRevision:input.customerRevision});
    const writing=context.benefitWrite?await beginBenefitWrite(tx,context.benefitWrite,{db,customerId:input.customerId,deviceId:context.deviceId,actor:context.actor}):null;
    const stamp=new Date(context.now??Date.now()).toISOString(),occurredAt=`${input.date}T12:00:00+09:00`;
    const actor=normalizeActor(context.actor),intentId=`ledger-${input.requestId}`,requestFingerprint=customerDataRequestReplayFingerprint(original);
    const entries=[],accounts=[],beforeAccounts=[],settlements=[];
    const owned=id=>{
      const row=writing?writing.account(id):data.benefitAccounts.find(row=>row.id===id);
      if(!row||row.storeId!==storeId||row.customerId!==input.customerId||row.deletedAt||row.type!=='balance'||row.unit!=='amount'||!Number.isSafeInteger(row.currentValue)||row.currentValue<0)fail('BALANCE','현재 고객의 충전 잔금을 다시 확인해 주세요.');
      return row;
    };
    const commandBase={storeId,customerId:input.customerId,customerRevision:input.customerRevision,expectedRevision:input.expectedRevision,confirmed:true};
    let chargeId=null,cashEntry=null,refundSource=null;
    if(input.operation==='refund-topup'){
      refundSource=activeCashEntries(data.cashEntries).find(row=>row.id===input.receiptId&&row.kind==='receipt'&&row.ledgerPurpose==='prepaid-topup');
      if(!refundSource||input.date<refundSource.date||input.amount>refundableCashAmount(data.cashEntries,refundSource.id))fail('REFUND','충전 원기록과 반환 가능한 금액·날짜를 확인해 주세요.');
      const before=owned(refundSource.benefitAccountId);
      if(before.revision!==input.expectedAccountRevision)fail('STALE','충전 잔금이 바뀌었습니다. 다시 확인해 주세요.');
      if(input.amount>before.currentValue)fail('BALANCE','이미 사용한 충전금을 포함해 반환할 수 없습니다. 남은 잔금을 확인해 주세요.');
      const datedAvailable=spendableLedgerBalance(before,data.benefitEntries,input.date);
      if(datedAvailable===null||input.amount>datedAvailable)fail('BALANCE','이 반환 날짜에 사용할 수 있는 잔금이 부족합니다. 충전·관리 날짜를 확인해 주세요.');
      const change=applyBenefitDelta(before,-input.amount,{intentId,actor,expectedRevision:input.expectedAccountRevision},{deviceId:context.deviceId,now:stamp});
      beforeAccounts.push(before);accounts.push(change.account);
      entries.push(makeBenefitLedgerEntry({id:makeBenefitLedgerEntryId(intentId,before.id,'adjust'),intentId,groupId:`BENEFIT-GROUP-${intentId}`,customerId:input.customerId,account:change.account,action:'adjust',delta:-input.amount,
        balanceBefore:change.before,balanceAfter:change.after,actor,reasonCode:'ledger-topup-refund',reasonNote:input.reason.trim(),requestFingerprint,occurredAt},{deviceId:context.deviceId,now:stamp}));
    }else if(input.operation==='topup'){
      const before=input.accountId===null?null:owned(input.accountId);
      if(before&&(before.revision!==input.expectedAccountRevision||before.status!=='active'))fail('STALE','충전 잔금이 바뀌었거나 사용 중인 충전금이 아닙니다.');
      if(before)validateBenefitConsumption(before,{quantity:input.amount,occurredAt});
      const changed=before?applyBenefitDelta(before,input.amount,{intentId,actor,expectedRevision:input.expectedAccountRevision},{deviceId:context.deviceId,now:stamp}):null;
      const account=changed?.account??makeBenefitAccount({customerId:input.customerId,type:'balance',name:'충전금',initialValue:input.amount,validFrom:input.date,intentId,actor},{deviceId:context.deviceId,now:stamp});
      if(!Number.isSafeInteger(account.currentValue))fail('AMOUNT','충전 후 잔금의 범위를 확인해 주세요.');
      if(before)beforeAccounts.push(before); accounts.push(account);
      const action=before?'grant':'register';
      entries.push(makeBenefitLedgerEntry({id:makeBenefitLedgerEntryId(intentId,account.id,action),intentId,groupId:`BENEFIT-GROUP-${intentId}`,customerId:input.customerId,account,action,delta:input.amount,
        balanceBefore:before?.currentValue??0,balanceAfter:account.currentValue,actor,reasonCode:input.openingBalance?'ledger-opening-balance':'ledger-topup',reasonNote:input.openingBalance?'이전 잔금 이관':'충전금 받음',requestFingerprint,occurredAt},{deviceId:context.deviceId,now:stamp}));
    }else{
      let amount,label,visitId;
      if(input.operation==='management'){
        amount=input.amount;label=input.label.trim();visitId=input.visitId;
        const visit=visitId?data.visits.find(row=>row.id===visitId&&row.storeId===storeId&&row.customerId===input.customerId&&!row.deletedAt):null;
        if(visitId&&!visit)fail('VISIT','현재 고객의 방문을 선택하거나 방문 연결을 비워 주세요.');
        if(visitId&&workspace.charges.some(row=>row.status!=='void'&&row.visitId===visitId))fail('DUPLICATE','이 방문의 관리금이 이미 있습니다. 기존 내역에서 확인해 주세요.');
        if(visit)await assertCustomerDataRequestWriteAllowed(tx,{storeName:S.visits,recordId:visit.id,customerId:input.customerId,storeId});
        const command={...commandBase,requestId:input.requestId,kind:'charge',visitId,saleEntryId:null,date:input.date,amount,label};
        const row=settlementRow(command,{visitId,sale:null,saleRootId:null,...(visitId?{}:{manual:true})},context,stamp);chargeId=row.id;settlements.push(row);
      }else{
        const charge=workspace.charges.find(row=>row.id===input.chargeId&&row.status!=='void');
        if(!charge||charge.outstanding===null||charge.outstanding<=0)fail('SOURCE','미수금이 남은 관리 내역을 확인해 주세요.');
        chargeId=charge.id;amount=charge.outstanding;label=charge.label;visitId=charge.visitId;
        if(input.date<charge.date)fail('DATE','관리일보다 앞선 날짜로 미수금을 받을 수 없습니다.');
      }
      const used=input.sources.reduce((sum,row)=>add(sum,row.amount),0);
      if(add(used,input.cashAmount)>amount)fail('EXCESS','충전금 사용과 받은 돈의 합계가 남은 관리금보다 큽니다.');
      for(const source of input.sources){
        const before=owned(source.accountId),history=writing?writing.history(before.id):data.benefitEntries;
        if(before.revision!==source.expectedRevision)fail('STALE','충전 잔금이 바뀌었습니다. 다시 확인해 주세요.');
        validateBenefitConsumption(before,{quantity:source.amount,occurredAt});
        const available=spendableLedgerBalance(before,history,input.date);
        if(available===null||source.amount>available)fail('BALANCE','그 날짜에 사용할 수 있는 잔금이 부족합니다. 이후 충전금은 이전 날짜에 사용하지 않습니다.');
        const change=applyBenefitDelta(before,-source.amount,{intentId,actor,expectedRevision:source.expectedRevision},{deviceId:context.deviceId,now:stamp});
        const entry=makeBenefitLedgerEntry({id:makeBenefitLedgerEntryId(intentId,before.id,'consume'),intentId,groupId:`BENEFIT-GROUP-${intentId}`,customerId:input.customerId,account:change.account,action:'consume',delta:-source.amount,usageDelta:source.amount,
          balanceBefore:change.before,balanceAfter:change.after,actor,reasonCode:'ledger-charge-use',visitId,programNameSnapshot:label,ledgerChargeId:chargeId,requestFingerprint,occurredAt},{deviceId:context.deviceId,now:stamp});
        beforeAccounts.push(before);accounts.push(change.account);entries.push(entry);
        const command={...commandBase,requestId:allocationIds.get(before.id),kind:'benefit',chargeId,benefitEntryId:entry.id,amount:source.amount};
        settlements.push(settlementRow(command,{source:settlementBenefitBasis(entry)},context,stamp));
      }
    }
    const cashAmount=input.operation==='topup'?(input.openingBalance?0:input.amount):input.operation==='refund-topup'?input.amount:input.cashAmount;
    if(cashAmount){
      const command={requestId:cashRequest,storeId,kind:refundSource?'refund':'receipt',customerId:input.customerId,date:input.date,method:input.method,amount:cashAmount,
        ...(refundSource?{referenceId:refundSource.id}:{}),memo:input.operation==='topup'?'충전금':refundSource?`충전금 반환: ${input.reason.trim()}`:input.operation==='management'?'관리금 수납':'미수금 받음'};
      cashEntry={...command,id:`cash:${storeId}:${cashRequest}`,original:canonicalizeJson(command),actorId:context.actor.id,deviceId:context.deviceId,createdAt:stamp,immutable:true};
      if(input.operation==='topup')Object.assign(cashEntry,{ledgerPurpose:'prepaid-topup',benefitAccountId:accounts[0].id,benefitEntryId:entries[0].id});
      if(refundSource)Object.assign(cashEntry,{ledgerPurpose:'prepaid-refund',benefitAccountId:refundSource.benefitAccountId,benefitEntryId:entries[0].id});
      if(chargeId){const allocation={...commandBase,requestId:cashAllocationId,kind:'cash',chargeId,cashEntryId:cashEntry.id,amount:cashAmount};settlements.push(settlementRow(allocation,{source:settlementCashBasis(cashEntry)},context,stamp));}
    }
    for(const [storeName,rows] of [[S.benefitAccounts,accounts],[S.benefitLedgerEntries,entries],[S.customerSettlementEntries,settlements],[S.cashLedgerEntries,cashEntry?[cashEntry]:[]]])for(const row of rows){
      await assertCustomerDataRequestWriteAllowed(tx,{storeName,recordId:row.id,customerId:input.customerId,storeId});
    }
    guardBenefitWrite(context.benefitWrite,check)();
    if(entries.length)await appendBenefitTransaction(tx,{customer:data.customer,intentId,beforeAccounts,accounts,entries,...(writing?{writeBases:writing.bases(beforeAccounts)}:{})},{actor:context.actor,deviceId:context.deviceId,now:stamp});
    for(const account of accounts){
      tx.objectStore(S.benefitAccounts).put(account);
      await enqueue(tx,{storeName:S.benefitAccounts,record:account,operation:beforeAccounts.some(row=>row.id===account.id)?'update':'create',now:stamp,deviceId:context.deviceId});
    }
    for(const entry of entries){tx.objectStore(S.benefitLedgerEntries).add(entry);await enqueue(tx,{storeName:S.benefitLedgerEntries,record:entry,operation:'create',now:stamp,deviceId:context.deviceId});}
    for(const row of settlements)tx.objectStore(S.customerSettlementEntries).add(row);
    if(cashEntry)tx.objectStore(S.cashLedgerEntries).add(cashEntry);
    const after={...data,benefitAccounts:[...data.benefitAccounts.filter(row=>!accounts.some(a=>a.id===row.id)),...accounts],benefitEntries:[...data.benefitEntries,...entries],entries:[...data.entries,...settlements],cashEntries:cashEntry?[...data.cashEntries,cashEntry]:data.cashEntries};
    const next=buildCustomerSettlement(after),result={id:key,requestId:input.requestId,storeId,customerId:input.customerId,operation:input.operation,date:input.date,
      amount:['management','topup','refund-topup'].includes(input.operation)?input.amount:null,chargeId,cashEntryId:cashEntry?.id??null,benefitEntryIds:entries.map(row=>row.id)};
    check();meta.add({id:key,actorId:context.actor.id,original,result});writeEditReceipt(tx,context.storageReceipt,result);await done;committed=true;check();
    return {...next,entry:result,ledgerEvent:result,idempotent:false};
  }catch(error){
    let aborted=false;try{tx.abort();aborted=true;}catch{}await done.catch(()=>{});
    if(committed||!aborted)throw Object.assign(new Error('장부 저장 결과를 확인하지 못했습니다. 같은 요청으로 결과를 확인해 주세요.'),{code:'CUSTOMER_LEDGER_UNCONFIRMED',cause:error});
    if(error.ledgerRejected||/^CUSTOMER_SETTLEMENT_|^BC_DATA_|^BENEFIT_/.test(error.code??'')){
      try{check();const rejected=db.transaction(S.syncMeta,'readwrite',{durability:'strict'}),finished=transactionDone(rejected);
        rejected.objectStore(S.syncMeta).put({id:rejectionKey,actorId:context.actor.id,original,code:String(error.code??'INPUT').replace(/^CUSTOMER_LEDGER_/,''),message:error.message});await finished;check();}
      catch(cause){throw Object.assign(new Error('장부 요청의 결과를 다시 확인해 주세요.'),{code:'CUSTOMER_LEDGER_UNCONFIRMED',cause});}
      error.ledgerRejected=true;
    }
    throw error;
  }
}
