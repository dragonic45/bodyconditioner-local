import { canonicalizeJson } from "./deviceSync.js";
import { directoryId } from "./headquartersDirectory.js";
import { businessDateValid, closeIdValid } from "./dailyCloseContract.js";

export const COMMUNICATION_SCHEMA = "BC-HQ-COMMUNICATION-1";
export const COMMUNICATION_BASIS_SCHEMA = "BC-HQ-COMMUNICATION-BASIS-1";
export const COMMUNICATION_KINDS = Object.freeze({ notice: "일반 운영 공지", update: "업데이트 안내", marketing: "마케팅 제안", feedback: "매장 실적 피드백" });
export const communicationError = (code = "HQ_COMMUNICATION_INVALID") => { throw Object.assign(new Error(code), { code }); };
export const communicationExact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export const communicationSame = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const positive = value => Number.isSafeInteger(value) && value > 0;
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const text = (value, length, empty = false) => typeof value === "string" && value.length <= length
  && (empty || value.trim().length > 0) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const monthValid = value => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && businessDateValid(`${value}-01`);
export const communicationToday = (at = new Date().toISOString()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date(at));
export function communicationDates(month, throughDate) {
  if (!monthValid(month) || !businessDateValid(throughDate) || throughDate.slice(0, 7) !== month) communicationError();
  return Array.from({ length: Number(throughDate.slice(8)) }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}
export function communicationThroughDate(month, at) {
  if (!monthValid(month)) communicationError();
  const [year, part] = month.split("-").map(Number), last = new Date(Date.UTC(year, part, 0)).toISOString().slice(0, 10);
  const today = communicationToday(at);
  if (`${month}-01` > today) communicationError("HQ_COMMUNICATION_BASIS_REQUIRED");
  return last < today ? last : today;
}
export async function communicationHash(value) {
  const bytes = new TextEncoder().encode(canonicalizeJson(value));
  return [...new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("");
}
export function validateCommunicationBasis(basis) {
  if (!communicationExact(basis, ["schema", "storeId", "month", "throughDate", "observedAt", "days"])
    || basis.schema !== COMMUNICATION_BASIS_SCHEMA || !directoryId(basis.storeId) || !stamp(basis.observedAt)
    || !Array.isArray(basis.days) || !basis.days.length || basis.days.length > 31) communicationError("HQ_COMMUNICATION_BASIS_REQUIRED");
  const dates = communicationDates(basis.month, basis.throughDate);
  if (basis.throughDate !== communicationThroughDate(basis.month, basis.observedAt)) communicationError();
  let previous = "";
  for (const day of basis.days) {
    if (!communicationExact(day, ["sourceStoreId", "closeId", "businessDate", "revision", "originalHash", "viewHash", "variant", "cleanupRevision", "confirmedAt", "receivedAt", "amount", "booked", "cancelled"])
      || !closeIdValid(day.sourceStoreId) || !closeIdValid(day.closeId) || !dates.includes(day.businessDate) || day.businessDate <= previous
      || !positive(day.revision) || !hash(day.originalHash) || !hash(day.viewHash) || !stamp(day.confirmedAt) || !stamp(day.receivedAt)
      || !["original", "retained"].includes(day.variant) || !Number.isSafeInteger(day.cleanupRevision)
      || (day.variant === "original" ? day.cleanupRevision !== 0 || day.originalHash !== day.viewHash : day.cleanupRevision < 1)
      || [day.amount, day.booked, day.cancelled].some(value => !Number.isSafeInteger(value) || value < 0 || value > 1e12)) communicationError();
    previous = day.businessDate;
  }
  return basis;
}
// Only store totals and immutable references are retained here, never staff or customer rows.
export function communicationCloseReference(version) {
  const data = version.retainedView ?? version.close, ref = version.retainedView?.originalRef ?? {
    id: data.id, revision: data.revision, hash: version.hash, confirmedAt: data.confirmedAt, receivedAt: version.receivedAt,
  };
  return { sourceStoreId: data.storeId, closeId: ref.id, businessDate: data.businessDate, revision: ref.revision,
    originalHash: ref.hash, viewHash: version.retainedView?.hash ?? version.hash, variant: version.retainedView ? "retained" : "original",
    cleanupRevision: version.retainedView?.cleanupRevision ?? 0, confirmedAt: ref.confirmedAt, receivedAt: ref.receivedAt,
    amount: data.snapshot.total.amount, booked: data.snapshot.reservations.booked, cancelled: data.snapshot.reservations.cancelled };
}
export function communicationBasisSummary(basis) {
  validateCommunicationBasis(basis);
  const dates = communicationDates(basis.month, basis.throughDate), received = new Set(basis.days.map(day => day.businessDate));
  return { received: received.size, expected: dates.length, missingDates: dates.filter(date => !received.has(date)),
    observedAmount: basis.days.reduce((sum, day) => sum + day.amount, 0), complete: received.size === dates.length };
}
export function validateCommunication(value) {
  if (!communicationExact(value, ["schema", "kind", "batchId", "batchRevision", "basis"]) || value.schema !== COMMUNICATION_SCHEMA
    || !Object.hasOwn(COMMUNICATION_KINDS, value.kind) || !directoryId(value.batchId) || !positive(value.batchRevision)) communicationError();
  if (value.kind === "feedback") validateCommunicationBasis(value.basis);
  else if (value.basis !== null) communicationError();
  return value;
}
export function validateCommunicationDraft(draft, { complete = false } = {}) {
  if (!communicationExact(draft, ["id", "kind", "title", "body", "targetStoreIds", "month", "previousBatchId",
    ...(Object.hasOwn(draft ?? {}, "publishAt") ? ["publishAt"] : [])])
    || !directoryId(draft.id) || !Object.hasOwn(COMMUNICATION_KINDS, draft.kind)
    || !text(draft.title, 120, !complete) || !text(draft.body, 48000, !complete)
    || !Array.isArray(draft.targetStoreIds) || draft.targetStoreIds.some(id => !directoryId(id))
    || new Set(draft.targetStoreIds).size !== draft.targetStoreIds.length || complete && !draft.targetStoreIds.length
    || draft.targetStoreIds.some((id, index) => index && id <= draft.targetStoreIds[index - 1])
    || !(draft.previousBatchId === null || directoryId(draft.previousBatchId))
    || Object.hasOwn(draft, "publishAt") && draft.publishAt !== null && !stamp(draft.publishAt)) communicationError();
  if (draft.kind === "feedback") {
    if (!monthValid(draft.month) || draft.targetStoreIds.length > 1 || complete && draft.targetStoreIds.length !== 1) communicationError();
  } else if (draft.month !== null) communicationError();
  return draft;
}
