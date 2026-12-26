import { isHeadquartersActor } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { validateMonthlyReport } from "../domain/monthlyReport.js";
import { monthlyReportData, validateRetainedMonthlyReportHash, retainedMonthlyReportBody } from "../domain/employeeMonthlyReportCleanup.js";
import { validateDailyClose } from "../domain/dailyCloseContract.js";
import { dailyCloseData, validateRetainedDailyCloseHash, retainedDailyCloseBody } from "../domain/employeeDailyCloseCleanup.js";
import { FINANCIAL_PROOF_ACTIONS, financialCopyFenceId, validateFinancialCleanupProof } from "../domain/financialCleanupProof.js";
import { businessBinding, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { cleanupExact, cleanupOpaque } from "../domain/employeeCleanupContract.js";
import { validDataCaseId, validDataCaseTime } from "../domain/employeeDataCases.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const fail = () => { throw Object.assign(new Error("실적 사본의 원본 출처나 정리 상태가 달라졌습니다. 본사 연결을 다시 확인해주세요."), { code: "FINANCIAL_COPY_SOURCE_UNVERIFIED" }); };
const kindOf = row => row.kind === "remote-report" ? "monthly" : row.kind === "remote-daily-close" ? "daily" : null;
const dataOf = row => kindOf(row) === "monthly" ? monthlyReportData(row) : dailyCloseData(row);
const periodOf = row => { const data = dataOf(row); return data?.month ?? data?.businessDate; };
const sourceRef = row => {
  if (row.retainedView) return row.retainedView.originalRef;
  if (kindOf(row) === "daily") return { id: row.close.id, hash: row.hash };
  try { return { id: row.originalId ?? JSON.parse(row.id.slice("hq-report:".length)).at(-1), hash: row.hash }; } catch { fail(); }
};
async function validCopy(row, org, storeId, sourceStoreId) {
  const kind = kindOf(row), data = dataOf(row), b = row.businessBinding, origin = row.origin;
  if (!kind || !data || b?.organizationId !== org || row.sourceStoreId !== storeId || data.storeId !== sourceStoreId
    || origin?.schema !== "BC-HQ-BUSINESS-ORIGIN-1" || origin.organizationId !== org || origin.storeId !== storeId || origin.sourceStoreId !== sourceStoreId || origin.hash !== row.hash) fail();
  const ref = sourceRef(row), suffix = kind === "monthly" ? ref.id : periodOf(row), prefix = kind === "monthly" ? "hq-report" : "hq-day-close";
  const expected = `${prefix}:${JSON.stringify([row.storeId, row.businessActorId, org, b.accountId, b.authorizationVersion, b.destinationId, storeId, suffix])}`;
  if (row.id !== expected) fail();
  if (row.retainedView) { if (kind === "monthly") await validateRetainedMonthlyReportHash(row.retainedView); else await validateRetainedDailyCloseHash(row.retainedView); }
  else { if (kind === "monthly") validateMonthlyReport(data); else validateDailyClose(data); if (await documentHash(data) !== row.hash) fail(); }
  return ref;
}
function copyWithView(row, view) {
  const { report, close, retainedView, ...rest } = row;
  const staff = view.report?.staff ?? view.snapshot.staff;
  return { ...rest, retainedView: view, variant: "retained", hash: view.hash,
    originalOrigin: row.originalOrigin ?? row.origin, origin: { ...row.origin, hash: view.hash },
    staffComparison: row.staffComparison ? { ...row.staffComparison, sourceHash: view.hash, eligibleStaffIds: row.staffComparison.eligibleStaffIds.filter(id => staff.some(p => p.staffId === id)) } : null };
}
export function financialIncomingFenceId(row) {
  const data = dataOf(row), kind = kindOf(row);
  if (!row.businessBinding || !row.origin || !data || !kind) return null;
  return financialCopyFenceId(row.storeId, row.businessBinding.organizationId, row.sourceStoreId, data.storeId, kind, periodOf(row));
}
export const financialCopyFenceFor = (row, records) => records.find(r => r.id === financialIncomingFenceId(row)) ?? null;
export const financialCopyResultId = (pc, org, store, kind) => `financial-copy-result:${JSON.stringify([pc, org, store, kind])}`;
// This selects background work only. It never grants access or validates a
// proof. Include old owners and retained copies; an unreadable source keeps the
// conservative all-pairs path instead of treating the PC as empty.
export function financialCopyBackgroundPairs(rows) {
  const pairs = new Set();
  for (const row of rows) {
    const copyKind = kindOf(row);
    if (!copyKind && row.kind !== "financial-copy-fence") continue;
    const kind = copyKind ?? row.financialKind;
    const organizationId = copyKind ? row.businessBinding?.organizationId : row.organizationId;
    if (!cleanupOpaque(organizationId) || !cleanupOpaque(row.sourceStoreId) || !["daily", "monthly"].includes(kind)) return null;
    pairs.add(JSON.stringify([organizationId, row.sourceStoreId, kind]));
  }
  return pairs;
}
export function financialCopyFailedWithoutStoredTarget(row, pairs) {
  return pairs !== null && row.kind === "financial-copy-result" && row.status === "failed"
    && cleanupExact(row, ["id", "kind", "storeId", "organizationId", "sourceStoreId", "financialKind", "checkedAt", "proofHashes", "updatedCopies", "unverified", "verifiedUnits", "status", "code"])
    && cleanupOpaque(row.storeId) && cleanupOpaque(row.organizationId) && cleanupOpaque(row.sourceStoreId)
    && ["daily", "monthly"].includes(row.financialKind)
    && row.id === financialCopyResultId(row.storeId, row.organizationId, row.sourceStoreId, row.financialKind)
    && row.updatedCopies === 0 && row.verifiedUnits === 0 && row.unverified === null
    && Array.isArray(row.proofHashes) && row.proofHashes.length === 0 && validDataCaseTime(row.checkedAt)
    && typeof row.code === "string" && /^[A-Z][A-Z0-9_]{1,159}$/.test(row.code)
    && !pairs.has(JSON.stringify([row.organizationId, row.sourceStoreId, row.financialKind]));
}
export function financialCopyReadable(row, records) {
  const fence = financialCopyFenceFor(row, records); if (!fence) return true;
  const view = row.retainedView, data = dataOf(row), staff = data?.staff ?? data?.snapshot?.staff;
  return !!view && view.cleanupRevision >= fence.cleanupRevision && staff && !staff.some(p => fence.targets.some(t => t.staffId === p.staffId))
    && (!view.confirmedBy || !fence.targets.some(t => [t.staffId, t.accountId].includes(view.confirmedBy.accountId)));
}
export async function validateFinancialCopyFences(rows) {
  for (const fence of rows.filter(r => r.kind === "financial-copy-fence")) {
    const { hash, ...body } = fence;
    if (!cleanupExact(fence, ["id", "kind", "storeId", "organizationId", "sourceStoreId", "originalStoreId", "financialKind", "period", "cleanupRevision", "targets", "originals", "operationId", "proofHash", "at", "hash"])
      || ![fence.storeId, fence.organizationId, fence.sourceStoreId, fence.originalStoreId].every(cleanupOpaque)
      || !["monthly", "daily"].includes(fence.financialKind) || fence.id !== financialCopyFenceId(fence.storeId, fence.organizationId, fence.sourceStoreId, fence.originalStoreId, fence.financialKind, fence.period)
      || !Number.isSafeInteger(fence.cleanupRevision) || fence.cleanupRevision < 1 || !validDataCaseId(fence.operationId) || !validDataCaseTime(fence.at)
      || !Array.isArray(fence.targets) || !fence.targets.length || fence.targets.some(t => !cleanupExact(t, ["staffId", "accountId"]) || ![t.staffId, t.accountId].every(cleanupOpaque))
      || !Array.isArray(fence.originals) || !fence.originals.length || fence.originals.some(p => !cleanupOpaque(p.id) || !/^[a-f0-9]{64}$/.test(p.hash) || !/^[a-f0-9]{64}$/.test(p.viewHash))
      || !/^[a-f0-9]{64}$/.test(fence.proofHash) || await documentHash(body) !== hash) fail();
  }
  return rows;
}
// Prepared outside the write transaction; callers compare this exact fence
// again in their atomic receipt write. Unknown late originals never reappear.
export async function protectFinancialIncoming(row, records) {
  const fenceId = financialIncomingFenceId(row), fence = financialCopyFenceFor(row, records); if (!fence) return { row, fence: null, fenceId };
  await validateFinancialCopyFences([fence]);
  if (row.retainedView) {
    await validCopy(row, fence.organizationId, fence.sourceStoreId, fence.originalStoreId);
    const ref = sourceRef(row), proof = fence.originals.find(p => p.id === ref.id);
    if (proof && proof.hash !== ref.hash) fail();
    if (proof && row.retainedView.cleanupRevision === fence.cleanupRevision && proof.viewHash !== row.hash) fail();
    return { row: financialCopyReadable(row, records) ? row : null, fence, fenceId };
  }
  const ref = await validCopy(row, fence.organizationId, fence.sourceStoreId, fence.originalStoreId);
  const proof = fence.originals.find(p => p.id === ref.id && p.hash === ref.hash);
  if (fence.originals.some(p => p.id === ref.id && p.hash !== ref.hash)) fail();
  if (!proof) return { row: null, fence, fenceId };
  const source = kindOf(row) === "monthly" ? { id: ref.id, report: row.report, hash: row.hash, receivedAt: row.receivedAt }
    : { close: row.close, hash: row.hash, receivedAt: row.receivedAt };
  const body = kindOf(row) === "monthly" ? retainedMonthlyReportBody(source, fence.cleanupRevision, fence.targets)
    : retainedDailyCloseBody(source, fence.cleanupRevision, fence.targets);
  const view = { ...body, hash: await documentHash(body) };
  if (view.hash !== proof.viewHash) fail(); return { row: copyWithView(row, view), fence, fenceId };
}
async function applyFinancialCleanupProof(db, storeId, context, exchange, kind) {
  const actor = assertBusinessActor(context, { hq: true }), binding = businessBinding(context);
  if (!binding || context.centralBusiness?.role !== "hq" || !context.centralBusiness.storeIds.includes(storeId) || !FINANCIAL_PROOF_ACTIONS[kind]) fail();
  const proofs = [], cursors = new Set(); let afterKey = null;
  do {
    const response = await exchange({ action: FINANCIAL_PROOF_ACTIONS[kind], storeId, afterKey }); context.assertCurrent?.();
    validateBusinessScope(response?.scope, context, storeId);
    await validateFinancialCleanupProof(response.proof, binding.organizationId, storeId, kind); proofs.push(response.proof);
    afterKey = response.proof.nextAfterKey; if (afterKey && cursors.has(afterKey)) fail(); if (afterKey) cursors.add(afterKey);
  } while (afterKey);
  if (!db) fail();
  const readTx = db.transaction(S.businessOperations, "readonly"), readDone = transactionDone(readTx);
  const rows = await requestToPromise(readTx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId)); await readDone; context.assertCurrent?.();
  await validateFinancialCopyFences(rows.filter(r => r.organizationId === binding.organizationId && r.sourceStoreId === storeId));
  const replacements = [], fences = []; let unverified = Math.max(0, ...proofs.map(p => p.unverified));
  const covered = new Set();
  for (const proof of proofs) for (const unit of proof.units) {
    const unitKey = JSON.stringify([unit.sourceStoreId, unit.period]); if (covered.has(unitKey)) fail(); covered.add(unitKey);
    const id = financialCopyFenceId(actor.storeId, binding.organizationId, storeId, unit.sourceStoreId, kind, unit.period), old = rows.find(r => r.id === id);
    if (old && old.cleanupRevision > unit.cleanupRevision) continue;
    const originals = unit.views.map(view => ({ ...view.originalRef, viewHash: view.hash }));
    const body = { id, kind: "financial-copy-fence", storeId: actor.storeId, organizationId: binding.organizationId, sourceStoreId: storeId,
      originalStoreId: unit.sourceStoreId, financialKind: kind, period: unit.period, cleanupRevision: unit.cleanupRevision,
      targets: unit.targets, originals, operationId: unit.operationId, proofHash: unit.hash, at: unit.at };
    const fence = { ...body, hash: await documentHash(body) };
    if (old && old.cleanupRevision === fence.cleanupRevision && old.proofHash !== fence.proofHash) {
      // Valid new corrected versions can extend a fence, never replace its refs.
      if (old.originals.some(p => !originals.some(n => n.id === p.id && n.hash === p.hash && n.viewHash === p.viewHash))) fail();
    }
    fences.push({ old, next: fence });
    for (const row of rows.filter(r => kindOf(r) === kind && r.sourceStoreId === storeId && periodOf(r) === unit.period)) {
      if (row.businessBinding?.organizationId !== binding.organizationId || dataOf(row)?.storeId !== unit.sourceStoreId) { unverified++; continue; }
      try {
        const ref = await validCopy(row, binding.organizationId, storeId, unit.sourceStoreId);
        const view = unit.views.find(v => v.originalRef.id === ref.id && v.originalRef.hash === ref.hash);
        if (!view) { unverified++; continue; }
        replacements.push({ old: row, next: copyWithView(row, view) });
      } catch { unverified++; }
    }
  }
  const tx = db.transaction(S.businessOperations, "readwrite"), done = transactionDone(tx); done.catch(() => {});
  try {
    const store = tx.objectStore(S.businessOperations);
    const candidates = records => records.filter(r => kindOf(r) === kind && r.sourceStoreId === storeId || r.kind === "financial-copy-fence" && r.sourceStoreId === storeId && r.financialKind === kind);
    if (canonicalizeJson(candidates(await requestToPromise(store.index("storeId").getAll(actor.storeId)))) !== canonicalizeJson(candidates(rows))) fail();
    for (const item of [...fences, ...replacements]) {
      const current = await requestToPromise(store.get(item.next.id));
      if (canonicalizeJson(current ?? null) !== canonicalizeJson(item.old ?? null)) fail(); store.put(item.next);
    }
    const receipt = { id: financialCopyResultId(actor.storeId, binding.organizationId, storeId, kind), kind: "financial-copy-result", storeId: actor.storeId,
      organizationId: binding.organizationId, sourceStoreId: storeId, financialKind: kind, checkedAt: new Date().toISOString(),
      proofHashes: proofs.map(p => p.hash), updatedCopies: replacements.length, unverified, verifiedUnits: fences.length, status: unverified ? "verification_warning" : "applied" };
    const previousReceipt = rows.find(row => row.id === receipt.id);
    const summary = value => { const { checkedAt, proofHashes, ...rest } = value ?? {}; return rest; };
    const displayChanged = [...fences, ...replacements].some(item => canonicalizeJson(item.old ?? null) !== canonicalizeJson(item.next))
      || canonicalizeJson(summary(previousReceipt)) !== canonicalizeJson(summary(receipt));
    store.put(receipt); context.assertCurrent?.(); await done; context.assertCurrent?.();
    // Transient result only; retain the existing persisted receipt contract.
    return { ...receipt, displayChanged };
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
const proofQueues = new WeakMap();
// Reserve all affected queues before reading a shared server snapshot. Holding
// them until the consumer has saved its closes prevents a later cleanup from
// overtaking a prefetched proof. Registration is synchronous (no nested locks).
export async function withFinancialCleanupProofs(db, storeIds, context, kind, task) {
  if (!db || typeof db.transaction !== "function") fail();
  const binding = businessBinding(context);
  if (!Array.isArray(storeIds) || !storeIds.length || storeIds.some(id => !cleanupOpaque(id))
    || new Set(storeIds).size !== storeIds.length || !FINANCIAL_PROOF_ACTIONS[kind]) fail();
  let queue = proofQueues.get(db); if (!queue) { queue = new Map(); proofQueues.set(db, queue); }
  const keys = storeIds.map(storeId => JSON.stringify([binding?.organizationId, storeId, kind])).sort();
  const previous = [...new Set(keys.map(key => queue.get(key)).filter(Boolean))];
  let active = true;
  const work = Promise.all(previous.map(p => p.catch(() => {}))).then(() => {
    context.assertCurrent?.();
    return task((storeId, exchange) => {
      if (!active || !storeIds.includes(storeId)) fail();
      context.assertCurrent?.();
      return receiveFinancialCleanupProofUnqueued(db, storeId, context, exchange, kind);
    });
  });
  for (const key of keys) queue.set(key, work);
  try { return await work; } finally {
    active = false;
    for (const key of keys) if (queue.get(key) === work) queue.delete(key);
  }
}
export async function receiveFinancialCleanupProof(db, storeId, context, exchange, kind) {
  return withFinancialCleanupProofs(db, [storeId], context, kind, receive => receive(storeId, exchange));
}
async function receiveFinancialCleanupProofUnqueued(db, storeId, context, exchange, kind) {
  const binding = businessBinding(context);
    try { return await applyFinancialCleanupProof(db, storeId, context, exchange, kind); }
    catch (error) {
      // Work which yielded before its next network request has not failed a
      // proof. Keep the prior receipt and let the next background pass resume.
      if (error.code === "HQ_BACKGROUND_DEFERRED") throw error;
      // A failed atomic replacement never becomes an applied result. This
      // separate minimal attempt receipt contains no cached original body.
      try {
        const actor = assertBusinessActor(context, { hq: true }); context.assertCurrent?.();
        if (!binding || context.centralBusiness?.role !== "hq" || !context.centralBusiness.storeIds.includes(storeId)) throw error;
        const tx = db.transaction(S.businessOperations, "readwrite"), done = transactionDone(tx); done.catch(() => {});
        const receipt = { id: financialCopyResultId(actor.storeId, binding.organizationId, storeId, kind), kind: "financial-copy-result", storeId: actor.storeId,
          organizationId: binding.organizationId, sourceStoreId: storeId, financialKind: kind, checkedAt: new Date().toISOString(), proofHashes: [],
          updatedCopies: 0, unverified: null, verifiedUnits: 0, status: "failed", code: error.code ?? "FINANCIAL_COPY_APPLY_FAILED" };
        try { tx.objectStore(S.businessOperations).put(receipt); context.assertCurrent?.(); await done; }
        catch (receiptError) { try { tx.abort(); } catch {} await done.catch(() => {}); throw receiptError; }
      } catch { /* If the PC cannot store even this receipt, caller keeps the error. */ }
      throw error;
    }
}
// Approved reflection is independent of optional news/report auto-receive.
// No reports are generated/sent, no case is concluded, no policy starts cleanup.
export async function reflectFinancialCopiesOnConnection(db, context, exchange, { storedCopiesOnly = false, shouldDefer } = {}) {
  const actor = assertBusinessActor(context);
  if (!isHeadquartersActor(context.actor) || context.centralBusiness?.role !== "hq" || !businessBinding(context)) return [];
  let pairs = null;
  if (storedCopiesOnly) {
    if (!db || typeof db.transaction !== "function") fail();
    const tx = db.transaction(S.businessOperations, "readonly"), done = transactionDone(tx); done.catch(() => {});
    const rows = await requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId));
    await done; context.assertCurrent?.(); pairs = financialCopyBackgroundPairs(rows);
  }
  const organizationId = businessBinding(context).organizationId;
  const receipts = []; let failure;
  proofs: for (const storeId of context.centralBusiness.storeIds) for (const kind of ["daily", "monthly"]) {
    if (pairs !== null && !pairs.has(JSON.stringify([organizationId, storeId, kind]))) continue;
    context.assertCurrent?.();
    // Yield only before a new proof. An in-flight proof must finish its
    // validation/save/ack so a manual request for the same kind cannot deadlock.
    if (shouldDefer?.()) break proofs;
    try { receipts.push(await receiveFinancialCleanupProof(db, storeId, context, exchange, kind)); }
    catch (error) {
      context.assertCurrent?.();
      if (error.code === "HQ_BACKGROUND_DEFERRED") break proofs;
      failure ??= error;
    }
  }
  if (failure) throw failure; return receipts;
}
