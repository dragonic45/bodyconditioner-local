import { businessDateValid, closeIdValid as id } from "./dailyCloseContract.js";
import { isMasterStoreActor } from "./masterStoreAccess.js";

// Store-LAN only. This is deliberately separate from the customer-free HQ API.
export const CLOSE_REQUEST_PATH = "/store-close-requests/v1/exchange";
export const CLOSE_REQUEST_MAX_BYTES = 128 * 1024;
export const CLOSE_REQUEST_PAGE_SIZE = 100;
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v)
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const time = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v));
const positive = v => Number.isSafeInteger(v) && v > 0;
export const closeRequestHashValid = v => typeof v === "string" && /^sha256:[A-Za-z0-9_-]{43}$/.test(v);

export function validCloseRequestOperation(op) {
  const common = ["schema", "id", "kind", "realmId", "storeId", "businessDate", "deviceId", "author", "authoredAt"];
  return exact(op, [...common, ...(op?.kind === "request" ? ["note"] : ["requestId", "closeId", "closeRevision"])])
    && op.schema === "BC-CLOSE-REQUEST-1" && ["request", "review"].includes(op.kind)
    && [op.id, op.realmId, op.storeId, op.deviceId].every(id) && businessDateValid(op.businessDate) && time(op.authoredAt)
    && (exact(op.author, ["id", "role", "authorizationId"])
      || exact(op.author, ["id", "role", "authorizationId", "capacity"]) && op.author.role === "hq" && op.author.capacity === "hq_master")
    && id(op.author.id) && id(op.author.authorizationId)
    && ["therapist", "director", "hq"].includes(op.author.role)
    && (op.kind === "request" ? typeof op.note === "string" && op.note.length <= 500 && op.note === op.note.trim()
      : (op.author.role === "director" || op.author.role === "hq" && op.author.capacity === "hq_master")
        && id(op.requestId) && id(op.closeId) && positive(op.closeRevision));
}

export function validCloseRequestExchange(request) {
  return exact(request, ["storeId", "cursor", "operations"]) && id(request.storeId)
    && Number.isSafeInteger(request.cursor) && request.cursor >= 0
    && Array.isArray(request.operations) && request.operations.length <= 25
    && new Set(request.operations.map(op => op?.id)).size === request.operations.length
    && request.operations.every(op => validCloseRequestOperation(op) && op.storeId === request.storeId);
}

export function validCloseRequestPage(page, request, realmId) {
  return exact(page, ["storeId", "cursor", "hasMore", "receipts", "events"]) && page.storeId === request.storeId
    && Number.isSafeInteger(page.cursor) && page.cursor >= request.cursor && typeof page.hasMore === "boolean"
    && Array.isArray(page.receipts) && page.receipts.length === request.operations.length
    && new Set(page.receipts.map(r => r?.id)).size === page.receipts.length
    && page.receipts.every(r => request.operations.some(op => op.id === r?.id)
      && closeRequestHashValid(r.hash) && (r.state === "accepted"
        ? exact(r, ["id", "hash", "state", "sequence", "receivedAt"]) && positive(r.sequence) && time(r.receivedAt)
        : exact(r, ["id", "hash", "state", "code"]) && r.state === "held" && typeof r.code === "string" && /^[A-Z0-9_]{1,80}$/.test(r.code)))
    && Array.isArray(page.events) && page.events.length <= CLOSE_REQUEST_PAGE_SIZE
    && new Set(page.events.map(e => e?.operation?.id)).size === page.events.length
    && page.events.every((e, index) => exact(e, ["operation", "sequence", "hash", "receivedAt"])
      && validCloseRequestOperation(e.operation) && e.operation.storeId === request.storeId && e.operation.realmId === realmId
      && positive(e.sequence) && e.sequence > (index ? page.events[index - 1].sequence : request.cursor)
      && e.sequence <= page.cursor && closeRequestHashValid(e.hash) && time(e.receivedAt))
    && (!page.hasMore || (page.events.length > 0 && page.cursor === page.events.at(-1).sequence));
}

export function makeCloseRequestOperation(kind, fields, context, now) {
  const op = { schema: "BC-CLOSE-REQUEST-1", kind, ...fields, realmId: context.realmId,
    storeId: context.actor.storeId, deviceId: context.deviceId,
    author: { id: context.actor.id, role: context.actor.role, authorizationId: context.actor.authGrantId,
      ...(isMasterStoreActor(context.actor) ? { capacity: "hq_master" } : {}) }, authoredAt: now };
  if (!validCloseRequestOperation(op)) throw Object.assign(new Error("현재 직원의 연결 정보를 확인해주세요. 입력 내용은 그대로 유지됩니다."), { code: "CLOSE_REQUEST_AUTHOR_REQUIRED" });
  return op;
}
