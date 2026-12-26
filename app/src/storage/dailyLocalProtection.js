import { canonicalizeJson } from "../domain/deviceSync.js";
import { dailyCloseTextHash, dailyCloseBasisFingerprintValid } from "../domain/dailyCloseSourceBasis.js";
import { dailyLocalFenceId } from "../domain/employeeDailyLocalCleanup.js";
import { cleanupExact, cleanupRevision } from "../domain/employeeCleanupContract.js";
import { directoryId } from "../domain/headquartersDirectory.js";
import { businessDateValid, closeIdValid } from "../domain/dailyCloseContract.js";
import { validateDailyCloseData, dailyCloseData } from "../domain/employeeDailyCloseCleanup.js";
import { validDataCaseId, validDataCaseTime } from "../domain/employeeDataCases.js";
import { businessBinding } from "../domain/headquartersBusinessScope.js";

// Synchronous hashes keep the existing IDB read/compare/write transaction
// alive. These local integrity markers do NOT grant cleanup or delivery.
export const localDailyHash = value => dailyCloseTextHash(canonicalizeJson(value));
export const dailyLocalFail = (code="DAILY_LOCAL_CLEANUP_CHANGED") => { throw Object.assign(new Error("이 PC의 마감·직원 연결 또는 정리 요청이 바뀌었습니다. 다시 확인해주세요."),{code}); };
export function validateLocalDailyFence(row) {
  const {hash,...body}=row;
  if (!cleanupExact(row,["id","kind","storeId","businessDate","organizationId","sourceStoreId","targets","cleanupRevision","state","operationId","at","hash"])
    || row.kind!=="daily-local-cleanup-fence" || !closeIdValid(row.storeId) || !businessDateValid(row.businessDate) || row.id!==dailyLocalFenceId(row.storeId,row.businessDate)
    || !directoryId(row.organizationId) || !directoryId(row.sourceStoreId) || !["pending","applied"].includes(row.state)
    || !validDataCaseId(row.operationId) || !validDataCaseTime(row.at) || !Number.isSafeInteger(row.cleanupRevision) || row.cleanupRevision<0
    || row.state==="applied"&&!cleanupRevision(row.cleanupRevision) || !Array.isArray(row.targets)
    || row.targets.some(t=>!cleanupExact(t,["staffId","accountId"])||!closeIdValid(t.staffId)||!directoryId(t.accountId))
    || new Set(row.targets.map(t=>t.staffId)).size!==row.targets.length || hash!==localDailyHash(body)) dailyLocalFail("DAILY_LOCAL_CLEANUP_SOURCE_INVALID");
  return row;
}
export function localDailyFence(rows,storeId,date,context=null) {
  const row=rows.find(r=>r.id===dailyLocalFenceId(storeId,date)); if(!row) return null;
  validateLocalDailyFence(row);
  const binding=context&&businessBinding(context);
  if(binding&&(row.organizationId!==binding.organizationId||row.sourceStoreId!==context.centralBusiness.storeId)) dailyLocalFail();
  return row;
}
export function assertLocalDailyReadable(row,rows,context=null,{allowPending=false}={}) {
  const data=validateDailyCloseData(row), f=localDailyFence(rows,row.storeId,row.businessDate,context);
  if(row.retainedView&&row.retainedView.hash!==localDailyHash((({hash,...body})=>body)(row.retainedView))) dailyLocalFail("DAILY_LOCAL_CLEANUP_SOURCE_INVALID");
  if(f&&(f.state!=="applied"&&!allowPending || f.cleanupRevision>0&&(!row.retainedView||row.retainedView.cleanupRevision<f.cleanupRevision
    || data.snapshot.staff.some(p=>f.targets.some(t=>t.staffId===p.staffId)) || data.confirmedBy&&f.targets.some(t=>[t.staffId,t.accountId].includes(data.confirmedBy.accountId))
    || !dailyCloseBasisFingerprintValid(row.sourceBasis)))) dailyLocalFail(f.state==="pending"?"DAILY_LOCAL_CLEANUP_IN_PROGRESS":"DAILY_LOCAL_CLEANUP_REAPPEARED");
  if(row.storeId!==data.storeId || row.businessDate!==data.businessDate || row.id!==(row.retainedView?.originalRef.id??row.close.id)) dailyLocalFail("DAILY_LOCAL_CLEANUP_SOURCE_INVALID");
  return data;
}
export function localDailySourceHash(rows,fence=null) {
  const protection=fence?.cleanupRevision?{organizationId:fence.organizationId,sourceStoreId:fence.sourceStoreId,targets:fence.targets,cleanupRevision:fence.cleanupRevision}:null;
  return localDailyHash({protection,rows:[...rows].sort((a,b)=>a.id.localeCompare(b.id))});
}
export function localDailyCurrentView(snapshot,fence) {
  if(!fence) return snapshot;
  const ids=new Set(fence.targets.map(t=>t.staffId));
  return {...snapshot,schema:"BC-DAILY-CLOSE-RETAINED-SNAPSHOT-1",staff:snapshot.staff.filter(p=>!ids.has(p.staffId))};
}
