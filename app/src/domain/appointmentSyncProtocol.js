export const APPOINTMENT_SYNC_PATH = "/appointments/v1/exchange";
export const APPOINTMENT_REQUEST_MAX_BYTES = 1024 * 1024;
export const APPOINTMENT_RESPONSE_MAX_BYTES = 8 * 1024 * 1024;
const id = v => typeof v === "string" && /^[a-zA-Z0-9_:.-]{1,160}$/.test(v);
export function validAppointmentRequest(request) {
  return request && Object.keys(request).every(k => ["storeId", "cursor", "operations", "page", "widget"].includes(k))
    && id(request.storeId) && Number.isSafeInteger(request.cursor) && request.cursor >= 0
    && Array.isArray(request.operations) && request.operations.length <= 100
    && (request.widget === undefined || (request.widget === true && !request.operations.length && request.page === undefined))
    && (request.page === undefined || (request.operations.length === 0 && request.widget === undefined && request.page
      && Object.keys(request.page).sort().join() === "decisionOffset,id,recordOffset" && id(request.page.id)
      && [request.page.recordOffset, request.page.decisionOffset].every(value => Number.isSafeInteger(value) && value >= 0)))
    && request.operations.every(op => op?.schema === "BC-APPOINTMENT-1" && id(op.id) && id(op.deviceId)
      && op.storeId === request.storeId && ["appointment", "settings", "baseline", "review", "legacy"].includes(op.kind));
}
