import { isStoreManagerActor } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { validateStaffComparison, newerStaffComparison } from "../domain/staffComparison.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { normalizeActor } from "../domain/returnCyclesBenefits.js";
import { buildDailyCloseSnapshot, dailyCloseLocalBasis, makeDailyClose, makeRetainedDailyClose,dailyCloseState } from "../domain/dailyClose.js";
import { businessDateValid, closeIdValid, validateDailyClose } from "../domain/dailyCloseContract.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { makeCloseRequestOperation } from "../domain/closeRequestProtocol.js";
import { businessBinding, businessCacheId, businessOwnership, validateBusinessOrigin } from "../domain/headquartersBusinessScope.js";
import { validateCloseDeliveryTarget, sameCloseDeliveryTarget, closeDeliveryPrevious, validateCloseDeliveryPrevious } from "../domain/dailyCloseDelivery.js";
import { validateRetainedDailyCloseHash, dailyCloseData, dailyCloseRevision, dailyCloseCleanupRevision } from "../domain/employeeDailyCloseCleanup.js";
import { protectFinancialIncoming } from "./financialCopiesCleanupDb.js";
import {dailyCloseBasisFingerprint} from "../domain/dailyCloseSourceBasis.js";
import {localDailyFence,assertLocalDailyReadable,localDailyCurrentView,localDailyHash} from "./dailyLocalProtection.js";
import { assertBusinessVerificationWriteAllowed } from "./businessVerificationWriteGuard.js";

const sources = [S.businessOperations, S.salesLedgerEntries, S.staffMembers, S.programs, S.localAppointments];
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const hashOf = async value => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalizeJson(value))))].map(n => n.toString(16).padStart(2, "0")).join("");

async function run(db, mode, names, context, work, { staffRequest = false } = {}) {
  const actor = staffRequest ? normalizeActor(context.actor) : assertBusinessActor(context);
  if (!actor.authenticated) fail("DAILY_CLOSE_AUTH_REQUIRED", "직원 잠금을 해제해주세요.");
  context.assertCurrent?.();
  if (!db) throw new Error("기록 저장소를 준비 중입니다.");
  const tx = db.transaction(names, mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx, actor); context.assertCurrent?.(); await done; return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

async function readDay(tx, storeId, businessDate,context=null,{confirmation=false}={}) {
  if (!businessDateValid(businessDate)) fail("DAILY_CLOSE_DATE_INVALID", "확인할 마감 날짜를 선택해주세요.");
  const [entries, sales, localStaff, programs, appointments] = await Promise.all(sources.map(name => requestToPromise(tx.objectStore(name).getAll())));
  const staff = context?.staffMembers ?? localStaff;
  const input = { storeId, businessDate, sales, staff, programs, appointments };
  const rawSnapshot = buildDailyCloseSnapshot(input),rawBasis=dailyCloseLocalBasis(input),fence=localDailyFence(entries,storeId,businessDate,context);
  if(fence?.state==="pending")fail("DAILY_LOCAL_CLEANUP_IN_PROGRESS","이 PC 마감 정리가 진행 중입니다. 직원자료 요청에서 같은 요청을 먼저 확인해주세요.");
  const snapshot=localDailyCurrentView(rawSnapshot,fence),sourceBasis=fence?dailyCloseBasisFingerprint(rawBasis):rawBasis;
  const mine = entries.filter(row => row.storeId === storeId && row.businessDate === businessDate);
  const history = mine.filter(row => row.kind === "daily-close").sort((a, b) => dailyCloseRevision(a)-dailyCloseRevision(b));
  for(const row of history)assertLocalDailyReadable(row,entries,context);
  const latest = history.at(-1) ?? null;
  const requests = mine.filter(row => row.kind === "daily-close-request").sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(row => ({ ...row, requestedByName: staff.find(s => s.id === row.requestedBy && s.storeId === storeId)?.displayName
      || staff.find(s => s.id === row.requestedBy && s.storeId === storeId)?.name || "직원" }));
  const openRequests = requests.filter(row => !row.reviewedByCloseId);
  // Older closes may predate the comparison basis. Keep them readable, but
  // require a fresh manager review instead of inventing evidence for the original.
  const sourceChanged = !!latest && (latest.sourceBasis == null || dailyCloseBasisFingerprint(sourceBasis)!==dailyCloseBasisFingerprint(latest.sourceBasis) || openRequests.length > 0);
  const state=latest?.retainedView?(sourceChanged||canonicalizeJson(snapshot)!==canonicalizeJson(latest.retainedView.snapshot)?"correction_needed":latest.state==="acknowledged"?"received":"pending_delivery")
    :dailyCloseState(rawSnapshot,latest?.close,{acknowledged:latest?.state==="acknowledged",sourceChanged});
  return { businessDate, snapshot, sourceBasis, latest, history, requests, openRequests, sourceChanged,
    state,...(confirmation?{rawSnapshot,fence}:{}) };
}

export function loadDailyClose(db, businessDate, context) {
  return run(db, "readonly", sources, context, (tx, actor) => readDay(tx, actor.storeId, businessDate,context));
}

export function confirmDailyClose(db, input, context, { now = new Date().toISOString() } = {}) {
  assertBusinessVerificationWriteAllowed(context, "daily-close");
  // The preview, all source stores, original close and queue share one commit.
  return run(db, "readwrite", sources, context, async (tx, actor) => {
    if (!isStoreManagerActor(actor)) fail("DAILY_CLOSE_MANAGER_REQUIRED", "매장관리자가 마감을 확정해주세요.");
    const deliveryMode = input.deliveryMode ?? "legacy", deliveryTarget = input.deliveryTarget ?? null;
    if (!["legacy", "central"].includes(deliveryMode) || deliveryMode === "legacy" && deliveryTarget) fail("HQ_CLOSE_DESTINATION_CHANGED", "마감 전달 대상을 다시 확인해주세요.");
    if (deliveryTarget) validateCloseDeliveryTarget(deliveryTarget);
    if (!closeIdValid(input.intentId) || typeof input.sourceBasis !== "string" || !input.preview
      || !Array.isArray(input.reviewedRequestIds) || input.reviewedRequestIds.some(id => !closeIdValid(id))
      || new Set(input.reviewedRequestIds).size !== input.reviewedRequestIds.length
      || input.confirmed !== true) fail("DAILY_CLOSE_CONFIRMATION_REQUIRED", "마감 내용을 확인한 뒤 확정해주세요.");
    const reviewedRequestIds = [...input.reviewedRequestIds].sort();
    const id = `day-close:${input.intentId}`, rows = tx.objectStore(S.businessOperations);
    const existing = await requestToPromise(rows.get(id));
    if (existing) {
      const all=await requestToPromise(rows.index("storeId").getAll(actor.storeId));assertLocalDailyReadable(existing,all,context);
      if (existing.kind !== "daily-close" || existing.storeId !== actor.storeId || existing.businessDate !== input.businessDate
        || (existing.retainedView?existing.confirmation?.actorId:existing.close.confirmedBy.accountId) !== actor.id || existing.sourceBasis !== input.sourceBasis
        || dailyCloseRevision(existing) !== input.expectedRevision + 1 || canonicalizeJson(dailyCloseData(existing).snapshot) !== canonicalizeJson(input.preview)
        || canonicalizeJson(existing.reviewedRequestIds) !== canonicalizeJson(reviewedRequestIds)
        || (existing.deliveryMode ?? "legacy") !== deliveryMode || !sameCloseDeliveryTarget(existing.deliveryTarget, deliveryTarget)) fail("DAILY_CLOSE_INTENT_REUSED", "같은 마감 요청의 내용이 다릅니다. 새로 확인해주세요.");
      return existing;
    }
    const day = await readDay(tx, actor.storeId, input.businessDate,context,{confirmation:true});
    if (day.sourceBasis !== input.sourceBasis || canonicalizeJson(day.snapshot) !== canonicalizeJson(input.preview)) fail("DAILY_CLOSE_PREVIEW_STALE", "확인 중 판매·예약 내용이 바뀌었습니다. 새 내용을 확인해주세요.");
    if (canonicalizeJson(day.openRequests.map(row => row.id).sort()) !== canonicalizeJson(reviewedRequestIds)) fail("DAILY_CLOSE_REQUESTS_CHANGED", "직원의 확인 요청이 바뀌었습니다. 새 요청까지 확인한 뒤 확정해주세요.");
    const close = day.fence?makeRetainedDailyClose({id,snapshot:day.rawSnapshot,previous:day.latest?.retainedView??null,expectedRevision:input.expectedRevision,confirmed:true,
      cleanupRevision:day.fence.cleanupRevision,targets:day.fence.targets},context,{now,sourceChanged:day.sourceChanged}):makeDailyClose({ id, snapshot: day.snapshot, previous: day.latest?.close ?? null,
      expectedRevision: input.expectedRevision, confirmed: true }, context, { now, sourceChanged: day.sourceChanged });
    const row = { id, storeId: actor.storeId, businessDate: close.businessDate, kind: "daily-close", ...(day.fence?{retainedView:close,variant:"retained",confirmation:{actorId:actor.id,hash:close.hash}}:{close}),
      sourceBasis: day.sourceBasis, reviewedRequestIds, deliveryMode, deliveryTarget: deliveryTarget ? structuredClone(deliveryTarget) : null,
      state: "pending", createdAt: now, receipt: null };
    context.assertCurrent?.(); rows.add(row);
    for (const request of day.openRequests) {
      const { requestedByName: _displayOnly, ...original } = request;
      if (request.operation) {
        if (request.operation.realmId !== context.realmId) fail("CLOSE_REQUEST_SCOPE_MISMATCH", "이전 PC의 확인 요청입니다. 연결 정보를 확인해주세요.");
        const operation = makeCloseRequestOperation("review", { id: `close-review:${crypto.randomUUID()}`,
          businessDate: input.businessDate, requestId: request.id, closeId: id, closeRevision: row.retainedView?.originalRef.revision??close.revision }, context, now);
        rows.add({ id: operation.id, kind: "daily-close-review", storeId: actor.storeId,
          businessDate: input.businessDate, operation, state: "pending", createdAt: now });
      }
      rows.put({ ...original, reviewedByCloseId: id, reviewedAt: now, reviewedBy: actor.id });
    }
    return row;
  });
}

export function requestDailyCloseCorrection(db, input, context, { now = new Date().toISOString() } = {}) {
  assertBusinessVerificationWriteAllowed(context, "daily-close-request");
  return run(db, "readwrite", [S.businessOperations], context, async (tx, actor) => {
    if (!businessDateValid(input.businessDate) || !closeIdValid(input.intentId) || typeof input.note !== "string" || input.note.length > 500) fail("DAILY_CLOSE_REQUEST_INVALID", "확인할 날짜와 메모를 확인해주세요.");
    const rows = tx.objectStore(S.businessOperations), id = `day-close-request:${input.intentId}`;
    const row = { id, kind: "daily-close-request", storeId: actor.storeId, businessDate: input.businessDate,
      requestedBy: actor.id, note: input.note.trim(), createdAt: now, reviewedByCloseId: null };
    const old = await requestToPromise(rows.get(id));
    if (old) {
      if (old.kind !== row.kind || old.storeId !== row.storeId || old.businessDate !== row.businessDate
        || old.requestedBy !== row.requestedBy || old.note !== row.note) fail("DAILY_CLOSE_INTENT_REUSED", "같은 확인 요청의 내용이 다릅니다.");
      return old;
    }
    if (context.realmId) {
      row.operation = makeCloseRequestOperation("request", { id, businessDate: input.businessDate, note: row.note }, context, now);
      row.state = "pending";
    }
    context.assertCurrent?.(); rows.add(row); return row;
  }, { staffRequest: true });
}

async function storeDelivery(db, row, context, custody, receipt = null) {
  return run(db, "readwrite", [S.businessOperations], context, async tx => {
    const records = tx.objectStore(S.businessOperations), old = await requestToPromise(records.get(row.id));
    const all=await requestToPromise(records.index("storeId").getAll(row.storeId));assertLocalDailyReadable(old,all,context);
    if (!old || old.storeId !== row.storeId || old.kind !== "daily-close" || canonicalizeJson(dailyCloseData(old)) !== canonicalizeJson(dailyCloseData(row))) fail("DAILY_CLOSE_ORIGINAL_CHANGED", "보관된 마감 원본이 다릅니다.");
    if (canonicalizeJson(closeDeliveryPrevious(old)) !== canonicalizeJson(closeDeliveryPrevious(row))) fail("HQ_CUSTODY_REVIEW_CHANGED", "마감 전달 승인이 바뀌었습니다. 새 승인으로 다시 확인합니다.");
    if (old.state === "acknowledged") return old;
    const next = { ...old, ...(custody ? { custody } : {}), ...(receipt ? { state: "acknowledged", receipt } : {}) };
    records.put(next); return next;
  });
}

// A native review is an explicit manager approval, not an inferred migration.
// Collect it after lost ACK/reload, preserving the previous local receipt and
// target separately. Only metadata changes; the confirmed close never does.
async function collectReviewedDelivery(db, row, item, context, target) {
  const review = item.review;
  if (!review || row.custodyReview?.operationId === review.operationId || !sameCloseDeliveryTarget(item.target, target)) return row;
  validateCloseDeliveryPrevious(review.previous);
  if (!closeIdValid(review.operationId) || !closeIdValid(review.approvedBy) || !Number.isFinite(Date.parse(review.approvedAt))
    || !/^[a-f0-9]{64}$/.test(item.approvalHash) || item.id !== row.id || item.revision !== dailyCloseRevision(row)
    || item.hash !== (row.retainedView?.originalRef.hash??await hashOf(row.close)) ||row.retainedView&&item.retainedHash!==row.retainedView.hash) fail("DAILY_CLOSE_RECEIPT_MISMATCH", "전환 승인 원문을 확인하지 못했습니다.");
  return run(db, "readwrite", [S.businessOperations], context, async tx => {
    const records = tx.objectStore(S.businessOperations), current = await requestToPromise(records.get(row.id));
    const all=await requestToPromise(records.index("storeId").getAll(row.storeId));assertLocalDailyReadable(current,all,context);
    if (!current || canonicalizeJson(dailyCloseData(current)) !== canonicalizeJson(dailyCloseData(row))) fail("DAILY_CLOSE_ORIGINAL_CHANGED", "마감 원본이 변경되었습니다.");
    if (current.custodyReview?.operationId === review.operationId) return current;
    if (canonicalizeJson(closeDeliveryPrevious(current)) !== canonicalizeJson(review.previous)) return current;
    const next = { ...current, deliveryMode: "central", deliveryTarget: target, state: "pending", receipt: null,
      custody: { state: "pending", acceptedAt: item.acceptedAt, target, code: null },
      custodyReview: { operationId: review.operationId, approvedBy: review.approvedBy, approvedAt: review.approvedAt, approvalHash: item.approvalHash },
      deliveryHistory: [...(current.deliveryHistory ?? []), { ...closeDeliveryPrevious(current), state: current.state,
        receipt: current.receipt ?? null, custody: current.custody ?? null, review: current.custodyReview ?? null,
        supersededBy: review.operationId, supersededAt: review.approvedAt }] };
    records.put(next); return next;
  });
}

async function syncCustody(db, pending, context, exchange, { central = false, target = null } = {}) {
  const actor = assertBusinessActor(context), storeId = actor.storeId;
  let delivered = 0, awaitingAuthority = 0, queued = 0, held = 0;
  for (let start = 0; start < pending.length; start += 100) {
    const batch = pending.slice(start, start + 100), ids = batch.map(row => row.id);
    const result = await exchange({ action: "close.custody.status", storeId, ids }); context.assertCurrent?.();
    if (!Array.isArray(result?.items) || result.items.length !== ids.length || new Set(result.items.map(item => item.id)).size !== ids.length
      || result.items.some(item => !ids.includes(item.id))) fail("DAILY_CLOSE_RECEIPT_MISMATCH", "PC 전달 대기함의 확인 결과가 다릅니다.");
    for (const original of batch) {
      let row = original, item = result.items.find(item => item.id === row.id);
      if (central && target && item.review) row = await collectReviewedDelivery(db, row, item, context, target);
      if (central && item.review && row.custodyReview?.operationId !== item.review.operationId) {
        held += 1; continue; // A stale local review cannot collect another approval's receipt.
      }
      if (row.state === "acknowledged") continue;
      // Both the original confirmation AND current native destination must
      // match. Old pending records are never silently reapproved or rerouted.
      const modeChanged = (row.deliveryMode === "central") !== central;
      if (modeChanged || central && (!target || !row.deliveryTarget || !sameCloseDeliveryTarget(row.deliveryTarget, target))) {
        held++;
        await storeDelivery(db, row, context, { ...row.custody, state: "held", code: modeChanged || !row.deliveryTarget
          ? "HQ_CUSTODY_CENTRAL_REVIEW_REQUIRED" : "HQ_CLOSE_DESTINATION_CHANGED" });
        continue;
      }
      if (item.state === "not_queued") {
        if (row.custody?.acceptedAt) {
          item = { id: row.id, state: "held", code: "HQ_CUSTODY_MISSING" };
        } else if (!isStoreManagerActor(actor) || (row.retainedView?row.confirmation?.actorId:row.close.confirmedBy.accountId) !== actor.id) {
          awaitingAuthority += 1; continue;
        } else {
          try { item = await exchange({ action:row.retainedView?"close.custody.retained.enqueue":"close.custody.enqueue", storeId, ...(row.retainedView?{retainedView:row.retainedView,confirmation:row.confirmation}:{close: row.close}),
            ...(central ? { target: row.deliveryTarget } : {}) }); context.assertCurrent?.(); }
          catch (error) {
            context.assertCurrent?.(); held += 1;
            await storeDelivery(db, row, context, { state: "held", code: error.code ?? "HQ_CUSTODY_UNAVAILABLE" }); continue;
          }
        }
      }
      if (item.state === "held") {
        held += 1; await storeDelivery(db, row, context, { ...row.custody, state: "held", code: item.code }); continue;
      }
      if(!row.retainedView)validateDailyClose(row.close);
      if (central && !sameCloseDeliveryTarget(item.target, row.deliveryTarget)) fail("DAILY_CLOSE_RECEIPT_MISMATCH", "승인한 마감의 전달 대상이 다릅니다.");
      const hash = row.retainedView?.originalRef.hash??await hashOf(row.close),revision=dailyCloseRevision(row); context.assertCurrent?.();
      if (!["pending", "acknowledged"].includes(item.state) || item.id !== row.id || item.hash !== hash || item.revision !== revision
        || !Number.isFinite(Date.parse(item.acceptedAt))) fail("DAILY_CLOSE_RECEIPT_MISMATCH", "전달 대기함의 원문이 확정한 마감과 다릅니다.");
      const receipt = item.receipt;
      const retainedAck=row.retainedView&&receipt?.variant;
      if (item.state === "acknowledged" && (receipt?.acknowledged !== true || receipt.id !== row.id || receipt.hash !== (retainedAck?row.retainedView.hash:hash)
        || retainedAck&&(!["retained","original-reference"].includes(receipt.variant)||receipt.originalHash!==hash||!Number.isSafeInteger(receipt.cleanupRevision)||!(/^[a-f0-9]{64}$/.test(receipt.storedHash)))
        || receipt.revision !== revision || !Number.isFinite(Date.parse(receipt.receivedAt)))) fail("DAILY_CLOSE_RECEIPT_MISMATCH", "본사 수신 확인이 확정한 마감과 다릅니다.");
      if (central && item.state === "acknowledged" && (receipt.delivery?.organizationId !== target.organizationId
        || receipt.delivery?.storeId !== target.storeId || receipt.delivery?.audienceId !== target.audienceId
        || !/^[a-f0-9]{64}$/.test(receipt.delivery?.approvalHash)
        || receipt.delivery.approvalHash !== item.approvalHash)) fail("DAILY_CLOSE_RECEIPT_MISMATCH", "본사 수신 대상이 승인한 대상과 다릅니다.");
      await storeDelivery(db, row, context, { state: item.state, acceptedAt: item.acceptedAt, code: item.code ?? null,
        ...(central ? { target: row.deliveryTarget } : {}) }, item.state === "acknowledged" ? receipt : null);
      if (item.state === "acknowledged") delivered += 1; else if (item.code) held += 1; else queued += 1;
    }
  }
  return { delivered, awaitingAuthority, queued, held };
}

// This is a local native-queue reconciliation, not a new automatic day close.
// It also runs when optional HQ news/analytics polling has been switched off.
export async function reconcileDailyCloseCustody(db, context, exchange) {
  const actor = assertBusinessActor(context);
  const status = await exchange({ action: "status", storeId: actor.storeId }); context.assertCurrent?.();
  if (!status.dailyCloseCustody) return null;
  return syncDailyCloses(db, context, exchange, { custody: true, central: !!status.directoryBusiness, target: status.dailyCloseTarget ?? null });
}

export async function syncDailyCloses(db, context, exchange, { custody = false, central = false, target = null } = {}) {
  const actor = assertBusinessActor(context), storeId = actor.storeId;
  const rows = await run(db, "readonly", [S.businessOperations], context, tx => requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(storeId)));
  const pending = rows.filter(row => row.kind === "daily-close" && (row.state === "pending" || custody && central && row.state === "acknowledged"))
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate) || dailyCloseRevision(a)-dailyCloseRevision(b));
  for(const row of pending)assertLocalDailyReadable(row,rows,context);
  if (custody) return syncCustody(db, pending, context, exchange, { central, target });
  let delivered = 0, awaitingAuthority = 0;
  const heldDays = new Set();
  for (const row of pending) {
    // Compatibility with a direct/test transport must never impersonate the
    // confirmer from a later employee's renderer session.
    if (row.retainedView||row.deliveryMode === "central" || heldDays.has(row.businessDate) || !isStoreManagerActor(actor) || row.close.confirmedBy.accountId !== actor.id) {
      awaitingAuthority += 1; heldDays.add(row.businessDate); continue;
    }
    validateDailyClose(row.close);
    const hash = await hashOf(row.close); context.assertCurrent?.();
    const receipt = await exchange({ action: "close.push", storeId, close: row.close }); context.assertCurrent?.();
    if (receipt?.acknowledged !== true || receipt.id !== row.close.id || receipt.revision !== row.close.revision || receipt.hash !== hash
      || !Number.isFinite(Date.parse(receipt.receivedAt))) fail("DAILY_CLOSE_RECEIPT_MISMATCH", "본사 수신 확인이 확정한 마감과 다릅니다. 원본을 보관하고 다시 확인합니다.");
    await storeDelivery(db, row, context, null, receipt);
    delivered += 1;
  }
  return { delivered, awaitingAuthority };
}

const reviewItems = day => day.history.map(row => ({ ...(row.retainedView?{retainedView:row.retainedView}:{close:row.close}), previous: closeDeliveryPrevious(row) }));
export async function prepareDailyCloseDeliveryReview(db, businessDate, context, exchange) {
  const actor = assertBusinessActor(context);
  if (!isStoreManagerActor(actor)) fail("DAILY_CLOSE_MANAGER_REQUIRED", "매장관리자가 전환할 마감을 확인해주세요.");
  await reconcileDailyCloseCustody(db, context, exchange);
  const status = await exchange({ action: "status", storeId: actor.storeId }); context.assertCurrent?.();
  if (!status.directoryBusiness || !status.dailyCloseCustody || !status.dailyCloseTarget) fail("HQ_AUTHORITY_LINK_REQUIRED", "현재 본사와 매장 연결을 먼저 확인해주세요.");
  const day = await loadDailyClose(db, businessDate, context);
  if (!day.history.length) fail("HQ_CUSTODY_REVIEW_INVALID", "먼저 확정된 마감이 있어야 합니다.");
  const retained=day.history.every(r=>r.retainedView);if(!retained&&day.history.some(r=>r.retainedView))fail("HQ_CUSTODY_REVIEW_CHAIN_REQUIRED","이 날짜의 정리 상태를 먼저 확인해주세요.");
  const request = { action: retained?"close.custody.retained.review.preview":"close.custody.review.preview", storeId: actor.storeId, operationId: crypto.randomUUID(),
    target: validateCloseDeliveryTarget(status.dailyCloseTarget), items: reviewItems(day) };
  const preview = await exchange(request); context.assertCurrent?.();
  if (!preview || preview.operationId !== request.operationId || !/^[a-f0-9]{64}$/.test(preview.reviewHash)
    || !sameCloseDeliveryTarget(preview.target, request.target) || !Array.isArray(preview.items) || preview.items.length !== request.items.length
    || preview.items.some((item, i) => item.id !== (request.items[i].retainedView?.originalRef.id??request.items[i].close.id) || item.revision !== (request.items[i].retainedView?.originalRef.revision??request.items[i].close.revision)
      || item.businessDate !== businessDate || item.amount !== (request.items[i].retainedView??request.items[i].close).snapshot.total.amount)) fail("DAILY_CLOSE_RECEIPT_MISMATCH", "전환할 마감의 비교 결과가 다릅니다.");
  return { request, preview, storeName: status.dailyCloseStoreName || "현재 연결된 매장" };
}
export async function applyDailyCloseDeliveryReview(db, prepared, context, exchange, { confirmed = false } = {}) {
  const actor = assertBusinessActor(context), { request, preview } = prepared ?? {};
  if (!isStoreManagerActor(actor) || confirmed !== true || !request?.items?.length || !preview) fail("DAILY_CLOSE_CONFIRMATION_REQUIRED", "비교 내용을 확인한 뒤 전환을 승인해주세요.");
  const day = await loadDailyClose(db, (request.items[0].retainedView??request.items[0].close).businessDate, context);
  if (canonicalizeJson(reviewItems(day)) !== canonicalizeJson(request.items) || request.storeId !== actor.storeId) fail("HQ_CUSTODY_REVIEW_CHANGED", "비교 중 마감 또는 전달 정보가 바뀌었습니다. 새로 확인해주세요.");
  const result = await exchange({ ...request, action: request.action.replace(/preview$/,"apply"), expectedReviewHash: preview.reviewHash, confirmed: true });
  context.assertCurrent?.();
  if (result?.applied !== true || result.operationId !== request.operationId || result.reviewHash !== preview.reviewHash
    || !sameCloseDeliveryTarget(result.target, request.target) || !Number.isFinite(Date.parse(result.acceptedAt))) fail("DAILY_CLOSE_RECEIPT_MISMATCH", "전환 승인 결과를 확인하지 못했습니다. 원문은 보관되어 있습니다.");
  await reconcileDailyCloseCustody(db, context, exchange);
  return result;
}

export async function receiveDailyCloses(db, sourceStoreId, context, exchange) {
  const actor = assertBusinessActor(context, { hq: true });
  const result = await exchange({ action: "closes.list", storeId: sourceStoreId }); context.assertCurrent?.();
  if (!Array.isArray(result?.days)) fail("DAILY_CLOSE_RESPONSE_INVALID", "본사 마감 목록을 확인하지 못했습니다.");
  // Validate every item before any local receipt is changed.
  const seen = new Set();
  for (const day of result.days) {
    const retained = day.variant === "retained";
    if (retained ? !day.retainedView || Object.hasOwn(day, "current")
      : day.variant !== undefined && day.variant !== "original" || Object.hasOwn(day, "retainedView"))
      fail("DAILY_CLOSE_RESPONSE_INVALID", "수신한 마감 원문과 정리본의 구분이 다릅니다.");
    const data = retained ? await validateRetainedDailyCloseHash(day.retainedView) : validateDailyClose(day.current);
    if (context.centralBusiness) {
      validateBusinessOrigin(day.origin, context, sourceStoreId, data.storeId, day.hash);
      if (day.staffComparison) validateStaffComparison(day.staffComparison, { organizationId: businessBinding(context).organizationId,
        storeId: sourceStoreId, sourceStoreId: data.storeId, hash: day.hash, staff: data.snapshot.staff });
    }
    if ((!context.centralBusiness && data.storeId !== sourceStoreId) || data.businessDate !== day.businessDate || seen.has(day.businessDate)
      || day.hash !== (retained ? data.hash : await hashOf(data)) || !Number.isFinite(Date.parse(day.receivedAt))
      || retained && day.receivedAt !== data.originalRef.receivedAt) fail("DAILY_CLOSE_RESPONSE_INVALID", "수신한 마감의 매장·원문을 확인해주세요.");
    seen.add(day.businessDate); context.assertCurrent?.();
  }
  const copies = await run(db, "readonly", [S.businessOperations], context, tx => requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId)));
  const prepared = [];
  for (const day of result.days) {
    const id = businessBinding(context) ? businessCacheId("hq-day-close", context, sourceStoreId, day.businessDate)
      : `hq-day-close:${JSON.stringify([actor.storeId, sourceStoreId, day.businessDate])}`;
    prepared.push(await protectFinancialIncoming({ id, kind: "remote-daily-close", storeId: actor.storeId, sourceStoreId, businessDate: day.businessDate,
      ...businessOwnership(context), ...(context.centralBusiness ? { origin: day.origin, staffComparison: day.staffComparison ?? null } : {}),
      variant: day.retainedView ? "retained" : "original", ...(day.retainedView ? { retainedView: day.retainedView } : { close: day.current }), hash: day.hash, receivedAt: day.receivedAt }, copies));
  }
  return run(db, "readwrite", [S.businessOperations], context, async tx => {
    const records = tx.objectStore(S.businessOperations);
    for (const { row: day, fence, fenceId } of prepared) {
      if (fenceId && canonicalizeJson((await requestToPromise(records.get(fenceId))) ?? null) !== canonicalizeJson(fence)) fail("DAILY_CLOSE_RESPONSE_INVALID", "사본 정리 증명이 바뀌었습니다. 다시 수신해주세요.");
      if (!day) continue;
      const id = day.id, old = await requestToPromise(records.get(id));
      const incoming = day.retainedView ? { retainedView: day.retainedView } : { close: day.close };
      const revision = dailyCloseRevision(incoming), cleanupRevision = dailyCloseCleanupRevision(incoming);
      if (old) {
        if (dailyCloseData(old).storeId !== dailyCloseData(incoming).storeId)
          fail("DAILY_CLOSE_RESPONSE_INVALID", "같은 날짜의 원래 매장 연결이 다릅니다.");
        const oldCleanup = dailyCloseCleanupRevision(old), oldRevision = dailyCloseRevision(old);
        if (oldCleanup > cleanupRevision || oldCleanup === cleanupRevision && oldRevision > revision) continue;
        if (oldRevision === revision) {
          const originalHash = old.retainedView?.originalRef.hash ?? old.hash;
          const incomingHash = day.retainedView?.originalRef.hash ?? day.hash;
          if (originalHash !== incomingHash || oldCleanup === cleanupRevision && old.hash !== day.hash)
            fail("DAILY_CLOSE_RESPONSE_INVALID", "같은 마감 버전의 원문이 다릅니다.");
        }
      }
      records.put({ ...day, ...(context.centralBusiness ? { staffComparison: newerStaffComparison(old?.staffComparison, day.staffComparison) } : {}) });
    }
    return result.days.length;
  });
}
