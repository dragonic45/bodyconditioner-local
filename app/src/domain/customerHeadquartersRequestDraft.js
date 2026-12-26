import { HQ_CUSTOMER_PURPOSES, customerCopyId as id, customerCopyHash as hash,
  customerCopyExact as exact } from "./headquartersCustomerScope.js";

export const CUSTOMER_HEADQUARTERS_REQUEST_DRAFT_SCHEMA = "customer-headquarters-request-local-draft-v1";
export const CUSTOMER_HEADQUARTERS_REQUEST_DATA_CATEGORIES = Object.freeze(["care", "chart", "intake"]);
export const customerHeadquartersRequestDraftKey = (storeId, customerId) =>
  `customer-headquarters-request-draft:${JSON.stringify([storeId, customerId])}`;
export const customerHeadquartersRequestDraftFail = code => { throw Object.assign(new Error(code), { code }); };
export const CUSTOMER_HEADQUARTERS_REQUEST_NOTE_FIELD = "draft.note";
export function isCustomerHeadquartersRequestMemoTarget(target, { customerId, storeId } = {}) {
  if (target?.storeName !== "syncMeta" || target.field !== CUSTOMER_HEADQUARTERS_REQUEST_NOTE_FIELD) return false;
  const match = /^customer-headquarters-request-draft:(\[.*\]):revision:([1-9]\d*)$/u.exec(target.recordId ?? "");
  if (!match || !Number.isSafeInteger(Number(match[2]))) return false;
  try {
    const scope = JSON.parse(match[1]);
    return Array.isArray(scope) && scope.length === 2 && scope.every(id) && JSON.stringify(scope) === match[1]
      && (!storeId || scope[0] === storeId) && (!customerId || scope[1] === customerId);
  } catch { return false; }
}
export function isCustomerHeadquartersRequestRevision(row, scope = {}) {
  return row?.schema === CUSTOMER_HEADQUARTERS_REQUEST_DRAFT_SCHEMA && row.kind === "revision"
    && row.draft && Number.isSafeInteger(row.draft.revision) && row.draft.revision > 0
    && isCustomerHeadquartersRequestMemoTarget({ storeName: "syncMeta", recordId: row.id, field: CUSTOMER_HEADQUARTERS_REQUEST_NOTE_FIELD }, scope)
    && row.customerId === row.draft?.customerId && row.storeId === row.draft?.storeId
    && row.id === `${customerHeadquartersRequestDraftKey(row.storeId, row.customerId)}:revision:${row.draft.revision}`;
}
const fail = customerHeadquartersRequestDraftFail;
const keys = ["customerId", "storeId", "expectedRevision", "modelFingerprint", "intentId", "note", "purposes", "trigger"];
const sourceKeys = ["episodeIds", "visitIds", "independentChartIds", "dataCategories"];
const uniqueIds = values => {
  if (!Array.isArray(values) || values.length > 10000 || values.some(value => !id(value))) fail("CUSTOMER_HQ_REQUEST_INPUT_INVALID");
  return [...new Set(values)].sort();
};

/** New inquiries contain text only. Legacy source choices are read for local
 * protection/history; they cannot be supplied to create another source request. */
export function normalizeCustomerHeadquartersRequestDraftInput(input, { readLegacy = false } = {}) {
  if (!exact(input, [...keys, ...sourceKeys.filter(key => Object.hasOwn(input ?? {}, key))]) || ![input.customerId, input.storeId, input.intentId].every(id)
    || !hash(input.modelFingerprint) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0
    || typeof input.note !== "string" || !input.note.trim() || input.note.length > 20000
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(input.note)) fail("CUSTOMER_HQ_REQUEST_INPUT_INVALID");
  const purposes = uniqueIds(input.purposes), dataCategories = uniqueIds(input.dataCategories ?? []);
  const episodeIds = uniqueIds(input.episodeIds ?? []), visitIds = uniqueIds(input.visitIds ?? []), independentChartIds = uniqueIds(input.independentChartIds ?? []);
  if (!purposes.length || purposes.some(value => !HQ_CUSTOMER_PURPOSES.includes(value))
    || dataCategories.some(value => !CUSTOMER_HEADQUARTERS_REQUEST_DATA_CATEGORIES.includes(value)))
    fail("CUSTOMER_HQ_REQUEST_INPUT_INVALID");
  if (!readLegacy && sourceKeys.some(key => (input[key]?.length ?? 0) > 0)) fail("CUSTOMER_HQ_REQUEST_SOURCE_SHARING_DEFERRED");
  const direct = purposes.includes("direct_counseling"), trigger = input.trigger;
  if (direct ? !exact(trigger, ["type"])
    || !["customer_request", "store_handoff", "arranged_followup"].includes(trigger.type)
    : trigger !== null)
    fail("CUSTOMER_HQ_REQUEST_TRIGGER_INVALID");
  return { customerId: input.customerId, storeId: input.storeId, expectedRevision: input.expectedRevision,
    modelFingerprint: input.modelFingerprint, intentId: input.intentId, note: input.note, purposes,
    episodeIds, visitIds, independentChartIds, dataCategories, trigger: trigger ? { ...trigger } : null };
}
