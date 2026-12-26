import { STORE_NAMES as S } from "../domain/clinic.js";
import { createEmployeeCentralCleanupStorage } from "./employeeCentralCleanupDb.js";
import { dailyLocalCleanupContract as contract, NATIVE_DAILY_CLEANUP, dailyLocalTargetPresent, dailyLocalFenceId, validateNativeDailyCleanupPlan } from "../domain/employeeDailyLocalCleanup.js";
import { dailyCloseCleanupContract as centralContract, dailyCloseData, dailyCloseRevision, retainedDailyCloseBody, validateDailyCloseCleanupVerification } from "../domain/employeeDailyCloseCleanup.js";
import { businessBinding, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { retentionEqual, validateRetentionPolicy } from "../domain/employeeRetention.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { cleanupExact, cleanupRevision, cleanupOpaque } from "../domain/employeeCleanupContract.js";
import { directoryId } from "../domain/headquartersDirectory.js";
import { validDataCaseId, validDataCaseTime } from "../domain/employeeDataCases.js";
import { dailyCloseBasisFingerprint } from "../domain/dailyCloseSourceBasis.js";
import { localDailyHash, localDailyFence, localDailySourceHash, assertLocalDailyReadable, dailyLocalFail as fail } from "./dailyLocalProtection.js";
import { shopDateKey } from "../shopDate.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const pendingKinds=[contract.rowKind,centralContract.rowKind,"employee-monthly-report-cleanup","employee-monthly-copies-cleanup"];
const storage=createEmployeeCentralCleanupStorage(contract,{validateVerification:validateDailyCloseCleanupVerification,pendingKinds});
const operationId=(context,id)=>`daily-local-cleanup-operation:${JSON.stringify([context.actor.storeId,businessBinding(context).organizationId,context.centralBusiness.storeId,id])}`;
const caseKey=(store,id)=>`employee-data-case:${JSON.stringify([store,id])}`;
const scope=(response,context,storeId)=>{
  if(validateBusinessScope(response?.scope,context,storeId).sourceStoreId!==context.actor.storeId) fail(); context.assertCurrent?.(); return response;
};
async function rows(db,context) {
  const tx=db.transaction(S.businessOperations,"readonly"),done=transactionDone(tx);
  const result=await requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(context.actor.storeId)); await done; context.assertCurrent?.(); return result;
}
function targetValid(target,request) {
  if(!cleanupExact(target,["localStoreId","staffId","accountId","linkRevision","accountRevision","authorizationVersion"])
    || target.localStoreId!==request.localStoreId || target.staffId!==request.staffId || ![target.localStoreId,target.staffId].every(cleanupOpaque)
    || !directoryId(target.accountId) || ![target.linkRevision,target.accountRevision,target.authorizationVersion].every(cleanupRevision)) fail("DAILY_LOCAL_CLEANUP_LINK_CHANGED");
  return target;
}
const selectionOf=(plan,context)=>({organizationId:plan.organizationId,centralStoreId:plan.storeId,binding:structuredClone(businessBinding(context)),target:plan.target,
  fromMonth:plan.fromMonth,toMonth:plan.toMonth,anchorDate:plan.anchorDate,policyHash:plan.policyHash});
function capture(source,plan,context,{pending=false}={}) {
  const groups=new Map();
  for(const row of source.filter(r=>r.kind==="daily-close")) {
    const data=assertLocalDailyReadable(row,source,context,{allowPending:pending});
    if(data.businessDate.slice(0,7)<plan.fromMonth||data.businessDate.slice(0,7)>plan.toMonth) continue;
    const unit=groups.get(data.businessDate)??{businessDate:data.businessDate,fence:localDailyFence(source,row.storeId,data.businessDate,context),records:[]};
    unit.records.push(row); groups.set(data.businessDate,unit);
  }
  return groups;
}
function makePlan(source,remote,nativePlan,context) {
  validateNativeDailyCleanupPlan(nativePlan,context.actor.storeId);
  if(nativePlan.hash!==localDailyHash((({hash,...body})=>body)(nativePlan))) fail("DAILY_LOCAL_CLEANUP_SOURCE_INVALID");
  const groups=capture(source,remote.plan,context),dates=new Set([...groups].filter(([,u])=>u.records.some(r=>dailyLocalTargetPresent(r,remote.plan.target))).map(([d])=>d));
  for(const unit of nativePlan.units) if(unit.eligible) dates.add(unit.businessDate);
  const items=[...dates].sort().filter(date=>{
    const unit=groups.get(date),native=nativePlan.units.find(u=>u.businessDate===date),times=[...(unit?.records??[]).map(r=>dailyCloseData(r).originalRef?.confirmedAt??r.close.confirmedAt),...(native?[native.at]:[])];
    if(times.some(at=>shopDateKey(at)>remote.plan.anchorDate)) fail("DAILY_LOCAL_CLEANUP_ANCHOR_INVALID");
    return times.every(at=>shopDateKey(at)<=remote.plan.deadline);
  }).map(date=>{
    const unit=groups.get(date),native=nativePlan.units.find(u=>u.businessDate===date),records=unit?.records??[];
    return {businessDate:date,sourceHash:localDailySourceHash(records,unit?.fence),nativeSourceHash:localDailyHash({planHash:nativePlan.hash,unitHash:native?.sourceHash??null}),
      versions:records.length,revision:Math.max(native?.revision??0,...records.map(dailyCloseRevision)),cleanupRevision:unit?.fence?.cleanupRevision??0,
      at:new Date([...records.map(r=>dailyCloseData(r).originalRef?.confirmedAt??r.close.confirmedAt),...(native?[native.at]:[])].sort().at(-1)).toISOString()};
  });
  const {hash,...body}={...remote.plan,schema:contract.schema,total:items.length,items:items.slice(0,100)};
  return {plan:{...body,hash:localDailyHash(body)},nativePreview:{copies:items.slice(0,100).reduce((n,i)=>n+(nativePlan.units.find(u=>u.businessDate===i.businessDate)?.copies??0),0),
    approvals:items.slice(0,100).reduce((n,i)=>n+(nativePlan.units.find(u=>u.businessDate===i.businessDate)?.approvals??0),0),unverified:nativePlan.unverified}};
}
function validOperation(operation) {
  if(!operation) return null;
  const {hash,...body}=operation;
  if(hash!==localDailyHash(body)||operation.kind!=="daily-local-cleanup-operation"||!contract.validateRequest(operation.query)) fail("DAILY_LOCAL_CLEANUP_SOURCE_INVALID");
  return operation;
}
async function commit(db,context,work) {
  const tx=db.transaction(S.businessOperations,"readwrite"),done=transactionDone(tx); done.catch(()=>{});
  try {const store=tx.objectStore(S.businessOperations),source=await requestToPromise(store.index("storeId").getAll(context.actor.storeId)),result=work(store,source);
    context.assertCurrent?.();await done;context.assertCurrent?.();return result;
  } catch(error){try{tx.abort();}catch{}await done.catch(()=>{});throw error;}
}
const sealed=body=>({...body,hash:localDailyHash(body)});
function assertReview(source,request,context) {
  const pending=source.find(r=>r.kind===contract.rowKind&&r.state==="pending"&&r.request?.operationId===request.operationId);
  const row=source.find(r=>r.id===caseKey(context.actor.storeId,pending?.caseId))?.value;
  if(!pending||!retentionEqual(pending.request,request)||!row||localDailyHash(row)!==pending.caseProof||row.revision!==pending.caseRevision
    ||row.state!=="reviewed"||row.review?.decision!=="proceed"||row.staffId!==request.staffId) fail();
}
function verifyApp(source,operation,target,context) {
  let reappeared=0,markersMissing=0,remaining=null;
  for(const day of operation.dayProofs??[]) {
    try {const f=localDailyFence(source,context.actor.storeId,day.businessDate,context);
      if(!f||f.state!=="applied"||f.cleanupRevision<day.cleanupRevision||!f.targets.some(t=>t.staffId===target.staffId&&t.accountId===target.accountId)) markersMissing++;
    } catch{markersMissing++;}
    for(const ref of day.originals) try {
      const row=source.find(r=>r.id===ref.id);assertLocalDailyReadable(row,source,context);
      if(!row.retainedView||row.retainedView.originalRef.hash!==ref.hash||dailyLocalTargetPresent(row,target)) reappeared++;
    } catch{reappeared++;}
  }
  try{remaining=[...capture(source,{...operation.selection,target},context)].filter(([,u])=>u.records.some(r=>dailyLocalTargetPresent(r,target))).length;}catch{}
  return {checkedAt:new Date().toISOString(),absent:reappeared===0&&markersMissing===0&&remaining!==null,reappeared,markersMissing,remaining};
}
function fullVerification(native,app) {
  validateDailyCloseCleanupVerification(native);validateDailyCloseCleanupVerification(app);
  const reappeared=native.reappeared+app.reappeared,markersMissing=native.markersMissing+app.markersMissing;
  // Counts from independent stores cannot prove their business-day union when
  // both still contain a subject. Do not count an overlapping day twice.
  const remaining=native.remaining===null||app.remaining===null||native.remaining>0&&app.remaining>0?null:native.remaining+app.remaining;
  return {checkedAt:new Date().toISOString(),absent:reappeared===0&&markersMissing===0&&remaining!==null,reappeared,markersMissing,remaining};
}
function checkedNative(response,operation) {
  if(!cleanupExact(response,["result","verification","pending"])||typeof response.pending!=="boolean")fail("DAILY_LOCAL_CLEANUP_SOURCE_INVALID");
  if(response.result===null){if(response.verification!==null)fail("DAILY_LOCAL_CLEANUP_SOURCE_INVALID");return response;}
  const r=response.result,expectedDays=operation.nativeRequest?.businessDates.length??operation.dayProofs?.length,
    expectedCopies=operation.nativeRequest?operation.nativeRequest.nativePlan.units.filter(u=>operation.nativeRequest.businessDates.includes(u.businessDate)).reduce((n,u)=>n+u.copies,0):operation.pcStatus.native.copies;
  if(response.pending||!cleanupExact(r,["operationId","requestHash","copies","days","at"])||r.operationId!==operation.query.operationId||r.requestHash!==operation.requestHash
    ||!Number.isSafeInteger(r.copies)||r.copies<0||r.copies!==expectedCopies||r.days!==expectedDays||!validDataCaseTime(r.at))fail("DAILY_LOCAL_CLEANUP_SOURCE_INVALID");
  validateDailyCloseCleanupVerification(response.verification);return response;
}
function controller(db,context,exchange) {
  return async request=>{
    contract.validateRequest(request);
    const key=operationId(context,request.operationId),stored=request.operationId?validOperation((await rows(db,context)).find(r=>r.id===key)):null;
    if(request.action.endsWith("status")) {
      const remote=scope(await exchange({...request,action:`${centralContract.prefix}status`}),context,request.storeId),target=targetValid(remote.target,request);
      if(!stored) return {result:null,verification:null,scope:remote.scope};
      if(!retentionEqual(target,stored.selection.target)) fail("DAILY_LOCAL_CLEANUP_LINK_CHANGED");
      const native=checkedNative(await exchange({action:`${NATIVE_DAILY_CLEANUP}status`,storeId:context.actor.storeId,selection:stored.selection,operationId:request.operationId}),stored);context.assertCurrent?.();
      const source=await rows(db,context),app=stored.state==="applied"?verifyApp(source,stored,target,context):null;
      const pcStatus={phase:stored.state==="applied"?"app_applied":native.result?"native_applied":"pending",
        native:{applied:!!native.result,copies:native.result?.copies??null,verification:native.verification??null},
        app:{applied:stored.state==="applied",versions:stored.state==="applied"?stored.versions:null,verification:app}};
      if(stored.result&&native.result){pcStatus.phase="verified";const verification=fullVerification(native.verification,app);
        await commit(db,context,(store,current)=>{const old=validOperation(current.find(r=>r.id===key));if(old.requestHash!==stored.requestHash)fail();store.put(sealed({...((({hash,...b})=>b)(old)),pcStatus}));});
        return {result:stored.result,verification,scope:remote.scope};}
      await commit(db,context,(store,current)=>{const old=validOperation(current.find(r=>r.id===key));if(old.requestHash!==stored.requestHash)fail();store.put(sealed({...((({hash,...b})=>b)(old)),pcStatus}));});
      return {result:null,verification:null,scope:remote.scope};
    }
    const wanted=request.plan??request;
    const remote=scope(await exchange({action:`${centralContract.prefix}preview`,storeId:request.storeId,localStoreId:request.localStoreId,staffId:request.staffId,
      fromMonth:wanted.fromMonth,toMonth:wanted.toMonth,anchorDate:wanted.anchorDate}),context,request.storeId);
    await centralContract.validatePlan(remote.plan);await validateRetentionPolicy(remote.policy,businessBinding(context).organizationId,"daily_close");targetValid(remote.plan.target,request);
    if(remote.plan.policyHash!==remote.policy.hash||["fromMonth","toMonth","anchorDate"].some(k=>remote.plan[k]!==wanted[k])) fail();
    const selection=selectionOf(remote.plan,context);
    if(stored&&(!retentionEqual(stored.selection,selection)||stored.requestHash!==localDailyHash(request))) fail("DAILY_LOCAL_CLEANUP_IN_PROGRESS");
    let operation=stored;
    if(!operation){
      const native=await exchange({action:`${NATIVE_DAILY_CLEANUP}preview`,storeId:context.actor.storeId,selection});context.assertCurrent?.();
      const source=await rows(db,context),prepared=makePlan(source,remote,native.nativePlan,context);await contract.validatePlan(prepared.plan);
      if(request.action.endsWith("preview")) return {...prepared,policy:remote.policy,scope:remote.scope};
      if(!retentionEqual(prepared.plan,request.plan)) fail();
      operation=await commit(db,context,(store,current)=>{
        assertReview(current,request,context);
        const groups=capture(current,request.plan,context);
        for(const item of request.plan.items){const unit=groups.get(item.businessDate);if(localDailySourceHash(unit?.records??[],unit?.fence)!==item.sourceHash)fail();
          const old=unit?.fence??localDailyFence(current,context.actor.storeId,item.businessDate,context);
          if(old?.state==="pending")fail("DAILY_LOCAL_CLEANUP_IN_PROGRESS");
          store.put(sealed({id:dailyLocalFenceId(context.actor.storeId,item.businessDate),kind:"daily-local-cleanup-fence",storeId:context.actor.storeId,businessDate:item.businessDate,
            organizationId:request.plan.organizationId,sourceStoreId:request.storeId,targets:old?.targets??[],cleanupRevision:old?.cleanupRevision??0,state:"pending",operationId:request.operationId,at:new Date().toISOString()}));}
        const body={id:key,kind:"daily-local-cleanup-operation",storeId:context.actor.storeId,state:"pending",requestHash:localDailyHash(request),selection,
          query:{action:`${contract.prefix}status`,storeId:request.storeId,localStoreId:request.localStoreId,staffId:request.staffId,operationId:request.operationId},
          nativeRequest:{action:`${NATIVE_DAILY_CLEANUP}execute`,storeId:context.actor.storeId,selection,operationId:request.operationId,nativePlan:native.nativePlan,
            businessDates:request.plan.items.map(i=>i.businessDate),requestHash:localDailyHash(request),confirmed:true},pcStatus:{phase:"pending",native:{applied:false,copies:null,verification:null},app:{applied:false,versions:null,verification:null}}};
        const next=sealed(body);store.add(next);return next;
      });
    }
    try {
      // Each boundary is independently durable. A failure after the send fence
      // is NEVER a definite non-execution rejection of the whole request.
      const native=checkedNative(await exchange(operation.nativeRequest),operation);context.assertCurrent?.();
      if(!native.result||native.result.operationId!==request.operationId||native.result.requestHash!==operation.requestHash)fail("DAILY_LOCAL_CLEANUP_IN_PROGRESS");
      validateDailyCloseCleanupVerification(native.verification);
      await commit(db,context,(store,current)=>{assertReview(current,request,context);const old=validOperation(current.find(r=>r.id===key));
        store.put(sealed({...((({hash,...b})=>b)(old)),pcStatus:{...old.pcStatus,phase:"native_applied",native:{applied:true,copies:native.result.copies,verification:native.verification}}}));});
      const check=scope(await exchange({action:`${centralContract.prefix}preview`,storeId:request.storeId,localStoreId:request.localStoreId,staffId:request.staffId,
        fromMonth:wanted.fromMonth,toMonth:wanted.toMonth,anchorDate:wanted.anchorDate}),context,request.storeId);
      await centralContract.validatePlan(check.plan);await validateRetentionPolicy(check.policy,businessBinding(context).organizationId,"daily_close");
      if(!retentionEqual(check.plan.target,request.plan.target)||check.policy.hash!==request.plan.policyHash||check.plan.deadline!==request.plan.deadline)fail("DAILY_LOCAL_CLEANUP_IN_PROGRESS");
      await commit(db,context,(store,current)=>{
        assertReview(current,request,context);const old=validOperation(current.find(r=>r.id===key));if(old.state==="applied")return;
        const groups=capture(current,request.plan,context,{pending:true}),dayProofs=[];let versions=0;
        for(const item of request.plan.items){const unit=groups.get(item.businessDate),f=localDailyFence(current,context.actor.storeId,item.businessDate,context);
          if(!f||f.state!=="pending"||f.operationId!==request.operationId||localDailySourceHash(unit?.records??[],f)!==item.sourceHash)fail("DAILY_LOCAL_CLEANUP_IN_PROGRESS");
          const targets=[...f.targets];if(!targets.some(t=>t.staffId===request.staffId))targets.push({staffId:request.staffId,accountId:request.plan.target.accountId});
          const cleanupRevision=Math.max(f.cleanupRevision,...(unit?.records??[]).map(r=>r.retainedView?.cleanupRevision??0))+1,originals=[];
          for(const row of unit?.records??[]){const raw=row.retainedView?row:{close:row.close,hash:localDailyHash(row.close),receivedAt:row.custody?.acceptedAt??row.createdAt};
            const body=retainedDailyCloseBody(raw,cleanupRevision,targets),view={...body,hash:localDailyHash(body)};
            const {close,retainedView,confirmation,...rest}=row;store.put({...rest,retainedView:view,variant:"retained",sourceBasis:dailyCloseBasisFingerprint(row.sourceBasis)});
            originals.push({id:row.id,hash:view.originalRef.hash});versions++;}
          store.put(sealed({...((({hash,...b})=>b)(f)),targets,cleanupRevision,state:"applied"}));dayProofs.push({businessDate:item.businessDate,cleanupRevision,originals});}
        const p=request.plan,resultBody={schema:contract.schema,operationId:request.operationId,organizationId:p.organizationId,storeId:p.storeId,localStoreId:p.target.localStoreId,
          staffId:p.target.staffId,accountId:p.target.accountId,planHash:p.hash,policyHash:p.policyHash,policyRevision:p.policyRevision,fromMonth:p.fromMonth,toMonth:p.toMonth,
          anchorDate:p.anchorDate,deadline:p.deadline,removed:p.items.length,remainingAtExecution:p.total-p.items.length,at:new Date().toISOString()};
        const {nativeRequest,...minimal}=((({hash,...b})=>b)(old));
        store.put(sealed({...minimal,state:"applied",dayProofs,versions,result:sealed(resultBody),pcStatus:{...old.pcStatus,phase:"app_applied",app:{applied:true,versions,verification:null}}}));
      });
      return controller(db,context,exchange)({action:`${contract.prefix}status`,storeId:request.storeId,localStoreId:request.localStoreId,staffId:request.staffId,operationId:request.operationId});
    }catch(error){if(error.code?.startsWith("DAILY_LOCAL_CLEANUP_"))error.code="DAILY_LOCAL_CLEANUP_IN_PROGRESS";throw error;}
  };
}
async function enrich(db,entry,context){if(!entry)return entry;const operation=validOperation((await rows(db,context)).find(r=>r.id===operationId(context,entry.request.operationId)));
  return {...entry,pcStatus:operation?.pcStatus??{phase:"pending",native:{applied:false,copies:null,verification:null},app:{applied:false,versions:null,verification:null}}};}
export async function loadEmployeeDailyLocalCleanup(db,caseId,context){return Promise.all((await storage.load(db,caseId,context)).map(r=>enrich(db,r,context)));}
export const prepareEmployeeDailyLocalCleanup=(db,input,context,exchange)=>storage.prepare(db,input,context,controller(db,context,exchange));
export async function executeEmployeeDailyLocalCleanup(db,input,context,exchange){return enrich(db,await storage.execute(db,input,context,controller(db,context,exchange)),context);}
export async function confirmEmployeeDailyLocalCleanup(db,id,context,exchange,retry=false){return enrich(db,await storage.confirm(db,id,context,controller(db,context,exchange),retry),context);}
export async function hasPendingEmployeeDailyLocalCleanup(db,caseId,context){assertSettlementActor(context);if(!db||!validDataCaseId(caseId))fail();
  return (await rows(db,context)).some(r=>pendingKinds.includes(r.kind)&&r.caseId===caseId&&r.state==="pending");}
