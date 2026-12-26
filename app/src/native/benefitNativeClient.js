import { failBenefitNative as fail, validBenefitBinding, requireBenefitBinding, validateBenefitNativeInput, validateBenefitNativeResponse } from "../domain/benefitNativeProtocol.js";
import { invokePairedBenefitExchange, invokePairedBenefitEnqueue, invokePairedBenefitQueue } from "./pairedHubClient.js";
import { canonicalizeJson, sha256Base64Url } from "../domain/deviceSync.js";

export function benefitBindingFromStatus(status) {
  if (!status?.nativeAvailable || status.paired !== true || status.statusError || status.logoutPending || status.unpairConfirmationPending
    || status.networkCleanupPending || status.directoryVerificationPending) fail("BENEFIT_CURRENT_SESSION_REQUIRED");
  // Historical originals still need review, but must not permanently lock a
  // separately verified current-PC credential. Native rechecks this proof.
  if (status.recoveryReviewRequired && status.benefitCurrentAuthorityVerified !== true) fail("BENEFIT_AUTHORITY_REVIEW_REQUIRED");
  const local = status.localAuthenticated === true;
  if (!local && status.authenticated !== true) fail("BENEFIT_CURRENT_SESSION_REQUIRED");
  const binding = { realmId: status.realmId, storeId: status.storeId, deviceId: status.deviceId,
    actorId: local ? status.localActorId : status.actorId,
    authorizationId: local ? status.localAuthorizationId : status.attributionAuthGrantId,
    generation: status.benefitSessionGeneration };
  if (!validBenefitBinding(binding)) fail("BENEFIT_NATIVE_UPGRADE_REQUIRED");
  return binding;
}

export function createBenefitNativeQueue({ getStatus, enqueue = invokePairedBenefitEnqueue, invoke = invokePairedBenefitQueue }) {
  const digest = async value => `sha256:${await sha256Base64Url(canonicalizeJson(value))}`;
  async function command(action, ack) {
    const expected = benefitBindingFromStatus(getStatus());
    const result = await invoke({ action, expected, ...(ack ? { ack } : {}) });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    return result;
  }
  return Object.freeze({
    async enqueue(action, request) {
      const expected = benefitBindingFromStatus(getStatus());
      const input = validateBenefitNativeInput({ action, request, expected });
      const result = await enqueue(input);
      requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
      if (result?.durableReplica !== true || result.pcAcknowledged !== false || result.requestHash !== await digest(input.request)) fail("BENEFIT_QUEUE_RESPONSE_INVALID");
      return result;
    },
    status: () => command("status"), retry: () => command("retry"),
    async collect(commit) {
      // Native results survive WebView death; acknowledgement follows IDB commit.
      for (let count = 0; count < 256; count += 1) {
        const expected = benefitBindingFromStatus(getStatus()), page = await command("results");
        if (!page?.scope || ["realmId", "deviceId", "storeId"].some(k => page.scope[k] !== expected[k])
          || !Array.isArray(page.results) || page.results.length > 1) fail("BENEFIT_QUEUE_RESPONSE_INVALID");
        if (!page.results.length) break;
        const row = page.results[0];
        const input = validateBenefitNativeInput({ action: row.action, request: row.request, expected });
        if (["realmId", "deviceId", "storeId"].some(k => row.scope?.[k] !== expected[k])
          || row.requestHash !== await digest(input.request) || row.responseHash !== await digest(row.response)) fail("BENEFIT_QUEUE_RESPONSE_INVALID");
        validateBenefitNativeResponse(input, row.response);
        await commit(row.action, input.request, row.response);
        requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
        await command("acknowledge", Object.fromEntries(["receiptId", "queueId", "requestHash", "responseHash"].map(k => [k, row[k]])));
        if (!page.hasMore) break;
      }
    },
  });
}

/** Native-only exchange used by the durable replica/coordinator. No browser
 * fetch fallback and no receipt manufactured from enqueue acceptance. */
export function createBenefitNativeExchange({ getStatus, invoke = invokePairedBenefitExchange }) {
  if (typeof getStatus !== "function" || typeof invoke !== "function") fail("BENEFIT_NATIVE_TRANSPORT_REQUIRED");
  return async (action, request, identity) => {
    const expected = benefitBindingFromStatus(getStatus());
    if (!identity || ["realmId", "storeId", "deviceId"].some(k => expected[k] !== identity[k])) fail("BENEFIT_REPLICA_PROFILE_CHANGED");
    const input = validateBenefitNativeInput({ action, request, expected });
    const response = await invoke(input);
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    // The receiver checks exact originals/hashes/projections before committing.
    return validateBenefitNativeResponse(input, response);
  };
}
