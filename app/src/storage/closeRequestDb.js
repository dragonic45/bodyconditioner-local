import { isStoreManagerActor } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { normalizeActor } from "../domain/returnCyclesBenefits.js";
import { canonicalizeJson, sha256Base64Url } from "../domain/deviceSync.js";
import { validCloseRequestOperation, validCloseRequestPage } from "../domain/closeRequestProtocol.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const fail = code => { throw Object.assign(new Error("마감 확인 요청을 전달하지 못했습니다. 저장된 요청은 유지됩니다."), { code }); };
const hashOf = async op => `sha256:${await sha256Base64Url(canonicalizeJson(op))}`;
const manager = context => isStoreManagerActor(context.actor) && ["desktop_client", "windows_tablet"].includes(context.deviceKind);
const visible = (row, context) => row.kind === "daily-close-request" && row.storeId === context.actor.storeId
  && (manager(context) || row.requestedBy === context.actor.id);
async function run(db, mode, context, work) {
  const actor = normalizeActor(context.actor);
  if (!actor.authenticated) fail("CLOSE_REQUEST_AUTH_REQUIRED");
  context.assertCurrent?.();
  const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx.objectStore(S.businessOperations)); context.assertCurrent?.(); await done; return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

export function loadCloseRequests(db, context, { ownOnly = false } = {}) {
  return run(db, "readonly", context, async records => {
    const all = await requestToPromise(records.getAll());
    const requests = all.filter(row => visible(row, context) && (!ownOnly || row.requestedBy === context.actor.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const days = new Map();
    for (const row of requests.filter(r => !r.reviewedByCloseId)) days.set(row.businessDate, (days.get(row.businessDate) ?? 0) + 1);
    // Do not return businessOperations wholesale: it also contains store totals.
    return { requests, days: [...days].sort(([a], [b]) => b.localeCompare(a)).map(([date, count]) => ({ date, count })) };
  });
}

const active = new WeakMap();
export function syncCloseRequests(db, context, exchange) {
  // One DB/actor exchange at a time; a different session may not inherit its result.
  if (active.has(db)) return Promise.resolve({ busy: true });
  const job = exchangeAll(db, context, exchange).finally(() => { if (active.get(db) === job) active.delete(db); });
  active.set(db, job); return job;
}
async function exchangeAll(db, context, exchange) {
  if (!context.realmId || !context.deviceId) fail("CLOSE_REQUEST_AUTHOR_REQUIRED");
  const scope = `${context.realmId}:${context.actor.storeId}:${context.actor.id}:${manager(context) ? "manager" : "own"}`;
  const cursorId = `close-request-cursor:${scope}`, attempted = new Set();
  let sent = 0, held = 0, received = 0;
  for (let step = 0; step < 256; step++) {
    const prepared = await run(db, "readonly", context, async records => {
      const all = await requestToPromise(records.getAll()), saved = all.find(r => r.id === cursorId);
      const pending = all.filter(r => ["daily-close-request", "daily-close-review"].includes(r.kind)
        && r.operation?.realmId === context.realmId && r.storeId === context.actor.storeId
        && r.operation.deviceId === context.deviceId && r.state !== "acknowledged" && !attempted.has(r.id))
        .sort((a, b) => (a.kind === "daily-close-request" ? 0 : 1) - (b.kind === "daily-close-request" ? 0 : 1) || a.createdAt.localeCompare(b.createdAt));
      if (pending.some(r => !validCloseRequestOperation(r.operation))) fail("INVALID_CLOSE_REQUEST");
      return { request: { storeId: context.actor.storeId, cursor: saved?.cursor ?? 0, operations: pending.slice(0, 25).map(r => r.operation) }, more: pending.length > 25 };
    });
    const request = prepared.request, page = await exchange(request); context.assertCurrent?.();
    if (!validCloseRequestPage(page, request, context.realmId)) fail("INVALID_CLOSE_REQUEST_RESPONSE");
    for (const receipt of page.receipts) if (receipt.hash !== await hashOf(request.operations.find(op => op.id === receipt.id))) fail("CLOSE_REQUEST_HASH_MISMATCH");
    for (const event of page.events) if (event.hash !== await hashOf(event.operation)) fail("CLOSE_REQUEST_HASH_MISMATCH");
    context.assertCurrent?.();
    await run(db, "readwrite", context, async records => {
      const cursor = await requestToPromise(records.get(cursorId));
      if ((cursor?.cursor ?? 0) !== request.cursor) fail("CLOSE_REQUEST_CURSOR_CHANGED");
      for (const event of page.events) {
        const op = event.operation, old = await requestToPromise(records.get(op.id));
        if (old && canonicalizeJson(old.operation) !== canonicalizeJson(op)) fail("CLOSE_REQUEST_ID_REUSED");
        if (op.kind === "request") {
          if (!manager(context) && op.author.id !== context.actor.id) fail("CLOSE_REQUEST_SCOPE_MISMATCH");
          records.put({ ...old, id: op.id, kind: "daily-close-request", storeId: op.storeId, businessDate: op.businessDate,
            requestedBy: op.author.id, note: op.note, createdAt: op.authoredAt, operation: op,
            reviewedByCloseId: old?.reviewedByCloseId ?? null, state: "acknowledged", receipt: { ...event, operation: undefined } });
        } else {
          const original = await requestToPromise(records.get(op.requestId));
          if (!original || !visible(original, context) || original.businessDate !== op.businessDate
            || (original.reviewedByCloseId && original.reviewedByCloseId !== op.closeId)) fail("CLOSE_REQUEST_SCOPE_MISMATCH");
          records.put({ ...original, reviewedByCloseId: op.closeId, reviewedAt: op.authoredAt, reviewedBy: op.author.id });
          records.put({ ...old, id: op.id, kind: "daily-close-review", storeId: op.storeId, businessDate: op.businessDate,
            createdAt: op.authoredAt, operation: op, state: "acknowledged", receipt: { ...event, operation: undefined } });
        }
      }
      for (const receipt of page.receipts) {
        const old = await requestToPromise(records.get(receipt.id));
        const op = request.operations.find(item => item.id === receipt.id);
        if (!old || canonicalizeJson(old.operation) !== canonicalizeJson(op)) fail("CLOSE_REQUEST_ID_REUSED");
        // A later page must not demote a previously verified acknowledgement.
        if (old.state !== "acknowledged") records.put({ ...old, state: receipt.state === "accepted" ? "acknowledged" : "held", receipt });
      }
      records.put({ id: cursorId, kind: "daily-close-request-cursor", storeId: context.actor.storeId, cursor: page.cursor });
    });
    for (const receipt of page.receipts) { attempted.add(receipt.id); if (receipt.state === "accepted") sent++; else held++; }
    received += page.events.length;
    if (!page.hasMore && !prepared.more) return { sent, held, received };
  }
  return { sent, held, received, remaining: true };
}
