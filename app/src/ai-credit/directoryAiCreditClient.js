import { DIRECTORY_SCHEMA } from "../domain/headquartersDirectory.js";
import { validateAiCreditView } from "../domain/aiCreditView.js";

// Uses the existing authenticated PC directory exchange. There is no offline
// spending queue. Only a non-secret unresolved request ID survives a reload.
export function createDirectoryAiCreditClient({ api, connection, storeId, storage = globalThis.sessionStorage,
  online = () => globalThis.navigator?.onLine !== false, initialStatus = null }) {
  const prefix = JSON.stringify(["ai-credit-pending", connection.destinationId, connection.organizationId,
    connection.account.id, connection.account.authorizationVersion, storeId]);
  let pending = null;
  let trialId = null, scopeKnown = false, tariffVersion;
  let scopeVersion = 0, exchangeVersion = 0, acceptedVersion = 0, mutation = null;
  const reads = new Map();
  try { pending = JSON.parse(storage?.getItem(prefix) ?? "null"); } catch { /* Server history remains authoritative. */ }
  const remember = value => {
    scopeVersion++;
    pending = value;
    try { value ? storage?.setItem(prefix, JSON.stringify(value)) : storage?.removeItem(prefix); } catch { /* Memory + server recovery. */ }
  };
  const exchange = (action, fields = {}) => {
    const key = JSON.stringify([action, fields, scopeVersion]);
    if (action !== 'directory.aiCredits.execute' && reads.has(key)) return reads.get(key);
    const version = ++exchangeVersion, capturedScope = scopeVersion;
    const promise = (async () => {
      if (!online()) throw Object.assign(new Error("AI_CREDIT_ONLINE_REQUIRED"), { code: "AI_CREDIT_ONLINE_REQUIRED" });
      const request = { schema: DIRECTORY_SCHEMA, organizationId: connection.organizationId, storeId, action, ...fields };
      const result = validateAiCreditView(await api.read({ connection, request }), { organizationId: connection.organizationId,
        storeId, accountId: fields.accountId ?? null, report: action === "directory.aiCredits.report" });
      if (action !== 'directory.aiCredits.report' && Object.hasOwn(fields, 'trialId') && (result.trialId ?? null) !== fields.trialId)
        throw Object.assign(new Error('AI_CREDIT_SCOPE_CHANGED'), { code: 'AI_CREDIT_SCOPE_CHANGED' });
      if (action !== "directory.aiCredits.report" && capturedScope === scopeVersion && version >= acceptedVersion) {
        trialId = result.trialId ?? null; scopeKnown = true; tariffVersion = result.tariffVersion; acceptedVersion = version;
      }
      return result;
    })();
    if (action !== 'directory.aiCredits.execute') {
      reads.set(key, promise);
      const clear = () => { if (reads.get(key) === promise) reads.delete(key); };
      promise.then(clear, clear);
    }
    return promise;
  };
  const operate = (kind, requestId, fields, operation) => {
    const signature = JSON.stringify(fields);
    if (mutation) {
      if (mutation.requestId === requestId && (kind === 'reconcile' || mutation.kind === kind && mutation.signature === signature)) return mutation.promise;
      return Promise.reject(Object.assign(new Error('AI_CREDIT_ALREADY_STARTED'), {
        code: 'AI_CREDIT_ALREADY_STARTED', ...(kind === 'execute' ? { requestAccepted: false } : {}),
      }));
    }
    const promise = Promise.resolve().then(operation);
    mutation = { kind, requestId, signature, promise };
    const clear = () => { if (mutation?.promise === promise) mutation = null; };
    promise.then(clear, clear);
    return promise;
  };
  const boundScope = async requestId => {
    if (!scopeKnown) await exchange("directory.aiCredits.status", pending?.requestId === requestId ? { trialId: pending.trialId ?? null } : {});
    if (pending?.requestId === requestId && (pending.trialId ?? null) !== trialId)
      throw Object.assign(new Error("AI_CREDIT_SCOPE_CHANGED"), { code: "AI_CREDIT_SCOPE_CHANGED" });
    return { trialId };
  };
  const readScope = () => pending ? { trialId: pending.trialId ?? null } : {};
  // Consume only the immediately preceding, authenticated native open result.
  // Subsequent refreshes always read the server; unresolved IDs retain their
  // original trial scope even when the configured trial changed meanwhile.
  let firstStatus = initialStatus == null ? null : structuredClone(initialStatus);
  const status = async () => {
    const initial = firstStatus; firstStatus = null;
    if (!initial) return exchange("directory.aiCredits.status", readScope());
    if (!online()) throw Object.assign(new Error("AI_CREDIT_ONLINE_REQUIRED"), { code: "AI_CREDIT_ONLINE_REQUIRED" });
    const value = validateAiCreditView(initial, { organizationId: connection.organizationId, storeId });
    if (value.actorId !== connection.account.id) throw Object.assign(new Error("AI_CREDIT_RESPONSE_INVALID"), { code: "AI_CREDIT_RESPONSE_INVALID" });
    if (pending && (pending.trialId ?? null) !== (value.trialId ?? null))
      throw Object.assign(new Error("AI_CREDIT_SCOPE_CHANGED"), { code: "AI_CREDIT_SCOPE_CHANGED" });
    trialId = value.trialId ?? null; scopeKnown = true; tariffVersion = value.tariffVersion;
    return value;
  };
  return {
    status,
    report: accountId => exchange("directory.aiCredits.report", { accountId }),
    execute({ requestId, feature, priceVersion, input, snapshotId, adviceReference }) {
      return operate('execute', requestId, { requestId, feature, priceVersion, input, snapshotId, adviceReference }, async () => {
        if (!online()) throw Object.assign(new Error("AI_CREDIT_ONLINE_REQUIRED"),
          { code: "AI_CREDIT_ONLINE_REQUIRED", ...(pending ? {} : { requestAccepted: false }) });
        if (pending && pending.requestId !== requestId) throw Object.assign(new Error('AI_CREDIT_ALREADY_STARTED'), {
          code: 'AI_CREDIT_ALREADY_STARTED', requestAccepted: false,
        });
        let scope;
        try { scope = await boundScope(requestId); }
        catch (error) {
          if (pending?.requestId !== requestId) error.requestAccepted = false;
          throw error;
        }
        const copy = feature === 'program_copy' ? { input, snapshotId } : adviceReference ? { adviceReference } : {};
        remember({ requestId, feature, priceVersion, ...(feature === 'program_copy' ? { snapshotId } : { adviceReferencePresent: Boolean(adviceReference) }), trialId: scope.trialId });
        try { return await exchange("directory.aiCredits.execute", { requestId, feature, priceVersion, ...copy, ...scope }); }
        catch (error) {
          if (["AI_CREDIT_PRICE_CHANGED", "AI_CREDIT_INSUFFICIENT", "AI_CREDIT_FORBIDDEN", "AI_CREDIT_TRIAL_NOT_ENABLED",
            "AI_CREDIT_ALREADY_STARTED", "AI_CREDIT_REQUEST_INVALID", "HQ_DIRECTORY_REQUEST_INVALID", "ADVICE_INPUT_INVALID", "ADVICE_SNAPSHOT_MISMATCH", "ADVICE_TRIAL_CASE_REQUIRED",
            "ADVICE_PROGRAM_PRIVACY_REQUIRED", "ADVICE_BUDGET_EXCEEDED", "ADVICE_REFERENCE_INVALID", "ADVICE_REFERENCE_PRIVACY_REQUIRED"].includes(error.code)) {
            // Only a definite rejection AND an authenticated absent-request read
            // prove non-acceptance. Timeouts and failed reads keep the pending ID.
            try {
              const status = await exchange("directory.aiCredits.status", scope);
              if (!status.requests.some(job => job.id === requestId)) {
                if (pending?.requestId === requestId && (pending.trialId ?? null) === scope.trialId) remember(null);
                error.requestAccepted = false;
              }
            } catch { /* Unknown outcome: retain the original ID. */ }
          }
          throw error;
        }
      });
    },
    reconcile: requestId => operate('reconcile', requestId, { requestId }, async () => exchange("directory.aiCredits.reconcile", { requestId, ...await boundScope(requestId) })),
    cancel: requestId => operate('cancel', requestId, { requestId }, async () => exchange("directory.aiCredits.cancel", { requestId, ...await boundScope(requestId) })),
    getPendingRequest: () => pending,
    getTariffVersion: () => tariffVersion,
    forgetPendingRequest: id => { if (pending?.requestId === id) { remember(null); scopeKnown = false; trialId = null; } },
  };
}
