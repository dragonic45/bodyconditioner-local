import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { validAppointmentRequest } from "../domain/appointmentSyncProtocol.js";
import { invokePairedAppointmentExchange, invokePairedAppointmentEnqueue, invokePairedAppointmentQueue } from "./pairedHubClient.js";
import { canonicalizeJson, sha256Base64Url } from "../domain/deviceSync.js";

const hash = async value => `sha256:${await sha256Base64Url(canonicalizeJson(value))}`;
function checkedResponse(response, expected) {
  if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId || response.storeId !== expected.storeId
    || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false || response.data?.storeId !== expected.storeId) throw new Error("INVALID_APPOINTMENT_RESPONSE");
  return response.data;
}

function createAppointmentQueue(getStatus) {
  const command = async (action, ack) => {
    const expected = benefitBindingFromStatus(getStatus());
    const result = await invokePairedAppointmentQueue({ action, expected, ...(ack ? { ack } : {}) });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus())); return result;
  };
  return Object.freeze({
    async enqueue(request) {
      const expected = benefitBindingFromStatus(getStatus());
      if (!validAppointmentRequest(request) || request.storeId !== expected.storeId) throw new Error("INVALID_APPOINTMENT_REQUEST");
      const result = await invokePairedAppointmentEnqueue({ action: "exchange", expected, request });
      requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
      if (result?.durableReplica !== true || result.pcAcknowledged !== false || result.requestHash !== await hash(request)) throw new Error("INVALID_APPOINTMENT_RESPONSE");
      return result;
    },
    async collect(commit) {
      for (let count = 0; count < 256; count++) {
        const expected = benefitBindingFromStatus(getStatus()), page = await command("results");
        if (["realmId", "storeId", "deviceId"].some(k => page?.scope?.[k] !== expected[k]) || !Array.isArray(page.results) || page.results.length > 1) throw new Error("INVALID_APPOINTMENT_RESPONSE");
        if (!page.results.length) return;
        const row = page.results[0];
        if (row.action !== "exchange" || !validAppointmentRequest(row.request) || row.request.storeId !== expected.storeId
          || ["realmId", "storeId", "deviceId"].some(k => row.scope?.[k] !== expected[k])
          || row.requestHash !== await hash(row.request) || row.responseHash !== await hash(row.response)) throw new Error("INVALID_APPOINTMENT_RESPONSE");
        let data = checkedResponse(row.response, expected);
        if (data.page) {
          // Native results can outlive the server's short-lived read snapshot.
          // Repeat only the exact idempotent originals, never a rewritten edit.
          data = checkedResponse(await invokePairedAppointmentExchange({ expected, request: row.request }), expected);
          requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
        }
        await commit(data);
        // Stage the exact page before acknowledging its native receipt. A
        // resumed UI can fetch the next pinned page without replaying writes.
        if (data.page?.next) {
          let next = data;
          for (let index = 0; next.page?.next; index++) {
            if (index >= 256) throw new Error("APPOINTMENT_PAGE_INVALID");
            requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
            next = checkedResponse(await invokePairedAppointmentExchange({ expected, request: { storeId: expected.storeId, cursor: next.cursor, operations: [], page: next.page.next } }), expected);
            requireBenefitBinding(expected, benefitBindingFromStatus(getStatus())); await commit(next);
          }
        }
        requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
        await command("acknowledge", Object.fromEntries(["receiptId", "queueId", "requestHash", "responseHash"].map(k => [k, row[k]])));
        if (!page.hasMore) return;
      }
    },
    status: () => command("status"),
  });
}

export function createAppointmentNativeExchange(getStatus) {
  const exchange = async request => {
    const expected = benefitBindingFromStatus(getStatus());
    if (!validAppointmentRequest(request) || request.storeId !== expected.storeId) throw new Error("INVALID_APPOINTMENT_REQUEST");
    const response = await invokePairedAppointmentExchange({ expected, request });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    return checkedResponse(response, expected);
  };
  if (getStatus().platform === "android") exchange.queue = createAppointmentQueue(getStatus);
  return exchange;
}
