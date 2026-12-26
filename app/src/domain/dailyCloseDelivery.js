import { directoryId } from "./headquartersDirectory.js";
import { canonicalizeJson } from "./deviceSync.js";

// This is a destination approved with a close, never a credential or a URL.
export function validateCloseDeliveryTarget(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).sort().join() !== "audienceId,destinationId,mode,organizationId,storeId"
    || value.mode !== "central" || ![value.audienceId, value.organizationId, value.storeId].every(directoryId)
    || !/^[a-f0-9]{64}$/.test(value.destinationId)) {
    throw Object.assign(new Error("마감 전달 대상이 변경되었습니다. 연결 정보를 확인해주세요."), { code: "HQ_CLOSE_DESTINATION_CHANGED" });
  }
  return value;
}
export const sameCloseDeliveryTarget = (a, b) => canonicalizeJson(a ?? null) === canonicalizeJson(b ?? null);

export function validateCloseDeliveryPrevious(value) {
  if (!value || Object.keys(value).sort().join() !== "mode,reviewId,target" || !["legacy", "central"].includes(value.mode)
    || !(value.reviewId === null || directoryId(value.reviewId)) || value.mode === "legacy" && value.target !== null) {
    throw Object.assign(new Error("이전 마감 연결 정보를 다시 확인해주세요."), { code: "HQ_CUSTODY_REVIEW_INVALID" });
  }
  if (value.target !== null) validateCloseDeliveryTarget(value.target);
  return value;
}
export const closeDeliveryPrevious = row => ({ mode: row.deliveryMode ?? "legacy", target: row.deliveryTarget ?? null, reviewId: row.custodyReview?.operationId ?? null });
