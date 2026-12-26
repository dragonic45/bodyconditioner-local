import { isStoreManagerActor, isMasterStoreActor } from "./masterStoreAccess.js";
import { assertBusinessActor, buildStoreBusinessReport } from "./businessOperations.js";
import { getSaleBusinessDate } from "./salesAnalytics.js";
import { canonicalizeJson } from "./deviceSync.js";
import { shopDateKey } from "../shopDate.js";
import { businessDateValid, closeIdValid, validateDailyClose, validateDailyCloseSnapshot } from "./dailyCloseContract.js";
import {validateRetainedDailyClose,retainedDailyCloseBody} from "./employeeDailyCloseCleanup.js";
import {dailyCloseTextHash} from "./dailyCloseSourceBasis.js";

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const confirmingActor = actor => ({ accountId: actor.id, role: actor.role, ...(isMasterStoreActor(actor) ? { capacity: "hq_master" } : {}) });

export function buildDailyCloseSnapshot({ storeId, businessDate, sales = [], programs = [], staff = [], appointments = [] }) {
  if (!closeIdValid(storeId) || !businessDateValid(businessDate)) fail("DAILY_CLOSE_DATE_INVALID", "마감할 매장과 날짜를 확인해주세요.");
  const storeSales = sales.filter(row => row.storeId === storeId);
  // Keep the complete correction chain for the original business day, even if
  // a correction was written in a different month. Never re-date revenue.
  const dailySales = storeSales.filter(row => getSaleBusinessDate(row, storeSales) === businessDate);
  const report = buildStoreBusinessReport({ storeId, month: businessDate.slice(0, 7), sales: dailySales, programs: programs.filter(row => row.storeId === storeId),
    staff: staff.filter(row => row.storeId === storeId), appointments: appointments.filter(row => !row.deletedAt && row.date === businessDate), now: `${businessDate}T00:00:00.000Z` });
  const snapshot = {
    schema: "BC-DAILY-CLOSE-SNAPSHOT-1", storeId, businessDate, basis: report.basis, scope: report.scope,
    // A manager-confirmed empty day is 0, while an absent close remains absent.
    total: { ...report.total, amount: report.total.amount ?? 0, discount: report.total.discount ?? 0 },
    programs: report.programs.sort((a, b) => a.programId.localeCompare(b.programId)),
    staff: report.staff.sort((a, b) => a.staffId.localeCompare(b.staffId)), reservations: report.reservations,
  };
  return validateDailyCloseSnapshot(snapshot);
}

export function makeDailyClose({ id, snapshot, previous = null, expectedRevision, confirmed }, context, { now = new Date().toISOString(), sourceChanged = false } = {}) {
  const actor = assertBusinessActor(context);
  if (!isStoreManagerActor(actor)) fail("DAILY_CLOSE_MANAGER_REQUIRED", "일별 마감은 해당 매장의 매장관리자가 확정해주세요.");
  validateDailyCloseSnapshot(snapshot);
  if (snapshot.storeId !== actor.storeId) fail("DAILY_CLOSE_SCOPE_MISMATCH", "현재 매장의 마감만 확정할 수 있습니다.");
  if (confirmed !== true) fail("DAILY_CLOSE_CONFIRMATION_REQUIRED", "마감 내용을 확인한 뒤 확정해주세요.");
  if (snapshot.businessDate > shopDateKey(now)) fail("DAILY_CLOSE_DATE_INVALID", "미래 날짜는 마감할 수 없습니다.");
  if (previous) {
    validateDailyClose(previous);
    if (previous.storeId !== snapshot.storeId || previous.businessDate !== snapshot.businessDate) fail("DAILY_CLOSE_SCOPE_MISMATCH", "이전 마감의 매장과 날짜가 다릅니다.");
  }
  if (expectedRevision !== (previous?.revision ?? 0)) fail("DAILY_CLOSE_STALE", "마감 내용이 바뀌었습니다. 최신 마감을 확인해주세요.");
  if (previous && !sourceChanged && canonicalizeJson(snapshot) === canonicalizeJson(previous.snapshot)) fail("DAILY_CLOSE_UNCHANGED", "이전 마감과 같은 집계입니다.");
  context.assertCurrent?.();
  return validateDailyClose({ schema: "BC-HQ-DAILY-CLOSE-1", id, storeId: actor.storeId, businessDate: snapshot.businessDate,
    revision: (previous?.revision ?? 0) + 1, previousCloseId: previous?.id ?? null,
    confirmedAt: now, confirmedBy: confirmingActor(actor), snapshot: structuredClone(snapshot) });
}

export function dailyCloseState(snapshot, latest, { acknowledged = false, sourceChanged = false } = {}) {
  validateDailyCloseSnapshot(snapshot);
  if (!latest) return "unclosed";
  validateDailyClose(latest);
  if (latest.storeId !== snapshot.storeId || latest.businessDate !== snapshot.businessDate) fail("DAILY_CLOSE_SCOPE_MISMATCH", "해당 날짜의 마감을 확인해주세요.");
  if (sourceChanged || canonicalizeJson(snapshot) !== canonicalizeJson(latest.snapshot)) return "correction_needed";
  return acknowledged ? "received" : "pending_delivery";
}

// A new correction still validates a full raw aggregate TRANSIENTLY. The PC
// persists only its distinct retained view; no old signature is reconstructed.
export function makeRetainedDailyClose({id,snapshot,previous=null,expectedRevision,confirmed,cleanupRevision,targets},context,{now=new Date().toISOString(),sourceChanged=false}={}) {
  const actor=assertBusinessActor(context);validateDailyCloseSnapshot(snapshot);
  if(!isStoreManagerActor(actor))fail("DAILY_CLOSE_MANAGER_REQUIRED","매장관리자가 마감을 확정해주세요.");
  if(snapshot.storeId!==actor.storeId||snapshot.businessDate>shopDateKey(now)||confirmed!==true)fail("DAILY_CLOSE_CONFIRMATION_REQUIRED","현재 날짜와 마감 확인을 다시 살펴봐주세요.");
  let ref=null;if(previous){validateRetainedDailyClose(previous);ref=previous.originalRef;
    if(previous.storeId!==actor.storeId||previous.businessDate!==snapshot.businessDate)fail("DAILY_CLOSE_SCOPE_MISMATCH","이전 정리본의 매장·날짜가 다릅니다.");}
  if(expectedRevision!==(ref?.revision??0))fail("DAILY_CLOSE_STALE","최신 마감 내용을 확인해주세요.");
  const visible={...snapshot,schema:"BC-DAILY-CLOSE-RETAINED-SNAPSHOT-1",staff:snapshot.staff.filter(s=>!targets.some(t=>t.staffId===s.staffId))};
  if(previous&&!sourceChanged&&canonicalizeJson(visible)===canonicalizeJson(previous.snapshot))fail("DAILY_CLOSE_UNCHANGED","이전 마감과 같은 집계입니다.");
  const raw=validateDailyClose({schema:"BC-HQ-DAILY-CLOSE-1",id,storeId:actor.storeId,businessDate:snapshot.businessDate,revision:(ref?.revision??0)+1,
    previousCloseId:ref?.id??null,confirmedAt:now,confirmedBy:confirmingActor(actor),snapshot:structuredClone(snapshot)});
  const originalHash=dailyCloseTextHash(canonicalizeJson(raw)),body=retainedDailyCloseBody({close:raw,hash:originalHash,receivedAt:now},cleanupRevision,targets);
  context.assertCurrent?.();return validateRetainedDailyClose({...body,hash:dailyCloseTextHash(canonicalizeJson(body))});
}

// Kept only on the store PC. Equal aggregates can conceal different source
// entries; this read basis is never a field of the headquarters wire contract.
export function dailyCloseLocalBasis({ storeId, businessDate, sales = [], appointments = [] }) {
  const storeSales = sales.filter(row => row.storeId === storeId);
  const select = (row, fields) => Object.fromEntries(fields.map(field => [field, row[field] ?? null]));
  const ordered = rows => rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return canonicalizeJson({
    sales: ordered(storeSales.filter(row => getSaleBusinessDate(row, storeSales) === businessDate).map(row => select(row,
      ["id", "revision", "customerId", "originalEntryId", "originalRecordId", "action", "status", "responsibleStaffId", "salesStaffId", "occurredAt", "updatedAt", "deletedAt", "lines", "totals"]))),
    appointments: ordered(appointments.filter(row => row.storeId === storeId && row.date === businessDate).map(row => select(row,
      ["id", "revision", "customerId", "status", "date", "start", "segments", "updatedAt", "deletedAt"]))),
  });
}
