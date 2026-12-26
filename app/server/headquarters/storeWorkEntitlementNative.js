import { createHash, sign } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { STORE_WORK_ENTITLEMENT_SCHEMA, validateStoreWorkEntitlementRequest, storeWorkEntitlementEvidenceState, storeWorkEntitlementError as fail } from "../../src/domain/storeWorkEntitlement.js";
import { STORE_RELEASE_POLICY, STORE_ROLE_FEATURE_POLICY } from '../../src/domain/storeReleasePolicy.js';

const offline = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "HQ_CONNECTION_TIMEOUT", "HQ_SIGNED_PC_RESPONSE_UNCONFIRMED", "HQ_SUPABASE_COMMIT_UNCONFIRMED", "HQ_SUPABASE_UNAVAILABLE", "HQ_STORE_PAID_CONFIRMATION_PENDING"]);
const confirmedDenial = new Set(["HQ_FORBIDDEN", "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "HQ_SOURCE_AUTHORITY_CHANGED", "HQ_STORE_WORK_ENTITLEMENT_REVOKED", "HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED", "HQ_STORE_WORK_ENTITLEMENT_SIGNATURE_INVALID", "HQ_PC_REQUEST_NOT_REGISTERED", "HQ_PC_REQUEST_STORE_INACTIVE"]);

// A receipt can only cover the previous proof that the local DB actually returns.
// A missing or unreadable proof must never prevent a fresh online exchange.
function readPreviousApplied(securityStore, first, payload, at) {
  try {
    if (securityStore.readStoreWorkEntitlementDenial?.(first.args)?.code) return null;
    const saved = securityStore.readStoreWorkEntitlementProof({ ...first.args,
      supportsFreeLight: true, supportsMasterOverride: false });
    const p = saved?.payload;
    if (!p || p.masterOverride || !p.request.supportsFreeLight || p.organizationId !== payload.organizationId ||
        p.storeId !== payload.storeId || p.audienceId !== payload.audienceId || p.destinationId !== payload.destinationId ||
        p.linkRevision !== payload.linkRevision || canonicalizeJson(p.source) !== canonicalizeJson(payload.source) ||
        canonicalizeJson(p.issuedBy) !== canonicalizeJson(payload.author) ||
        storeWorkEntitlementEvidenceState(saved, at) !== "current") return null;
    first.connection.client.verifyStoreWorkEntitlementProof(saved);
    return { sequence: p.sequence, digest: createHash("sha256").update(canonicalizeJson(saved)).digest("hex") };
  } catch { return null; }
}

export async function exchangeStoreWorkEntitlement({ request, securityStore, identity, localStoreId, requesterDeviceId, getConnection, assertCurrent, now, runCentral = task => task(), preferCurrentProof = false, localWorkOnly = false }) {
  const input = structuredClone(validateStoreWorkEntitlementRequest(request));
  const capture = () => {
    const grant = assertCurrent(), local = { deviceId: identity.deviceId, requesterDeviceId, localStoreId, authGrantId: grant.authGrantId };
    if (!STORE_RELEASE_POLICY.featureTiersEnabled && input.supportsRoleFeatureAccess === true && !grant.masterStoreContext) {
      if (typeof securityStore.storeWorkEntitlementLocalOperation !== 'function') fail('HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN');
      securityStore.storeWorkEntitlementLocalOperation(local);
      assertCurrent();
      return { localOperation: true, view: { freshness: 'local_operation', evidenceState: 'local_operation', proof: null, featurePolicy: STORE_ROLE_FEATURE_POLICY } };
    }
    const binding = securityStore.directoryAuthorityFollowState(local);
    if (!binding) {
      securityStore.storeWorkEntitlementLocalOperation?.(local);
      return { localOperation: true, view: { freshness: "local_operation", evidenceState: "local_operation", proof: null } };
    }
    const args = { ...local, ...binding }, authority = securityStore.storeWorkEntitlementAuthority(args), connection = getConnection();
    if (!connection || connection.organizationId !== binding.organizationId || connection.destinationId !== binding.destinationId
      || connection.client.destinationId !== binding.destinationId || !connection.storeIds.includes(binding.centralStoreId)
      || typeof connection.client.storeWorkEntitlement !== "function" || typeof connection.client.verifyStoreWorkEntitlementProof !== "function") fail("HQ_STORE_WORK_ENTITLEMENT_TRUST_REQUIRED");
    return { args, authority, connection, scope: { organizationId: binding.organizationId, storeId: binding.centralStoreId, destinationId: binding.destinationId } };
  };
  const first = capture();
  if (first.localOperation) return first.view;
  const current = () => {
    const next = capture();
    if (next.localOperation || next.connection.client !== first.connection.client || canonicalizeJson(next.authority) !== canonicalizeJson(first.authority)
      || canonicalizeJson(next.scope) !== canonicalizeJson(first.scope)) fail("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED");
  };
  const view = (proof, freshness) => ({ freshness: proof ? freshness : "unavailable", proof,
    evidenceState: proof ? storeWorkEntitlementEvidenceState(proof, Number(now())) : "unavailable" });
  // Only an opted-in desktop save can reuse an unexpired, signed work proof.
  // Native scope/denial checks and the caller's device lease check still run.
  // Explicit refresh, expired proofs and new master sessions keep issuance.
  if ((preferCurrentProof || localWorkOnly) && requesterDeviceId === identity.deviceId) {
    current();
    const denial = securityStore.readStoreWorkEntitlementDenial?.(first.args);
    // A previous clock error could have been retained as SCOPE_CHANGED by an
    // older client. An explicit online save may revalidate it once. Only a
    // fresh signed proof clears it; offline and revoked denials stay blocked.
    if (denial?.code && (denial.code !== "HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED" || localWorkOnly)) {
      throw Object.assign(new Error(denial.code), { code: denial.code });
    }
    if (!denial?.code) {
      const saved = securityStore.readStoreWorkEntitlementProof({ ...first.args,
        supportsFreeLight: input.supportsFreeLight === true, supportsMasterOverride: input.supportsMasterOverride === true });
      const evidence = saved && storeWorkEntitlementEvidenceState(saved, Number(now()));
      if (saved && (evidence === "current" || localWorkOnly && evidence === "recheck_due")
        && !(saved.payload.request.supportsFreeLight === true && input.supportsFreeLight !== true)
        && !(saved.payload.masterOverride && input.supportsMasterOverride !== true)) {
        first.connection.client.verifyStoreWorkEntitlementProof(saved);
        current();
        return view(saved, "last_confirmed");
      }
    }
  }
  if (localWorkOnly) fail("HQ_STORE_WORK_ENTITLEMENT_REQUIRED");
  return runCentral(async () => {
    current();
    const payload = { schema: STORE_WORK_ENTITLEMENT_SCHEMA, audienceId: first.connection.client.audienceId, ...first.scope,
      ...first.authority, issuedAt: new Date(now()).toISOString(), input };
    if (process.env.BC_DESKTOP_CHANNEL === "public" && requesterDeviceId === identity.deviceId &&
        input.supportsFreeLight === true && !input.supportsRoleFeatureAccess &&
        ["director","therapist"].includes(payload.author?.role) && !payload.author.masterSessionId) {
      const previous = readPreviousApplied(securityStore, first, payload, Number(now()));
      if (previous) payload.previousApplied = previous;
      current();
    }
    try {
      const proof = await first.connection.client.storeWorkEntitlement({ schema: STORE_WORK_ENTITLEMENT_SCHEMA, organizationId: payload.organizationId, storeId: payload.storeId,
        proof: { payload, signature: sign("sha256", Buffer.from(canonicalizeJson(payload)), identity.privateKeyPem).toString("base64") } });
      current(); first.connection.client.verifyStoreWorkEntitlementProof(proof);
      const p = proof.payload;
      if (p.organizationId !== payload.organizationId || p.storeId !== payload.storeId || p.destinationId !== payload.destinationId
        || p.linkRevision !== payload.linkRevision || canonicalizeJson(p.source) !== canonicalizeJson(payload.source)
        || canonicalizeJson(p.request) !== canonicalizeJson(input)) fail("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED");
      const evidence = storeWorkEntitlementEvidenceState(proof, Number(now()));
      if (evidence === "clock_uncertain") fail("HQ_STORE_WORK_ENTITLEMENT_CLOCK_UNCERTAIN");
      if (evidence !== "current") fail("HQ_STORE_WORK_ENTITLEMENT_PROOF_EXPIRED");
      securityStore.saveStoreWorkEntitlementProof(first.args, proof); current();
      return view(proof, "current");
    } catch (error) {
      current();
      const code = error.code ?? error.message;
      if (confirmedDenial.has(code)) securityStore.saveStoreWorkEntitlementDenial?.(first.args, code);
      if (!offline.has(code)) throw error;
      const denial = securityStore.readStoreWorkEntitlementDenial?.(first.args);
      if (denial?.code) throw Object.assign(new Error(denial.code), { code: denial.code });
      const saved = securityStore.readStoreWorkEntitlementProof({ ...first.args, supportsFreeLight: input.supportsFreeLight === true,
        supportsMasterOverride: input.supportsMasterOverride === true });
      // Do not send an unsupported format even if a cache implementation ignores
      // the compatibility filter. The original signed proof must stay intact.
      if (saved?.payload.request.supportsFreeLight === true && input.supportsFreeLight !== true) throw error;
      if (saved?.payload.masterOverride && input.supportsMasterOverride !== true) throw error;
      if (saved) first.connection.client.verifyStoreWorkEntitlementProof(saved);
      return view(saved, "last_confirmed");
    }
  });
}
