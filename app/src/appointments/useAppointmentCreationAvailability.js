import { useCallback, useEffect, useRef, useState } from "react";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { STORE_RELEASE_POLICY } from '../domain/storeReleasePolicy.js';
import { assertStoreWorkEntitlementForOperation, storeWorkEntitlementEvidenceState, validateStoreWorkEntitlementView } from "../domain/storeWorkEntitlement.js";

const failureCodes = {
  session: ["AUTH", "AUTH_REQUIRED", "AUTH_SUPERSEDED", "BENEFIT_SESSION_CHANGED", "BENEFIT_CURRENT_SESSION_REQUIRED", "HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED"],
  connection: ["NATIVE_UNAVAILABLE", "HQ_CONNECTION_FAILED", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "HQ_AUTH_LOGIN_REQUIRED", "HQ_MASTER_LOGIN_REQUIRED", "HQ_STORE_WORK_ENTITLEMENT_TRUST_REQUIRED", "HQ_STORE_WORK_ENTITLEMENT_ISSUER_REQUIRED", "BENEFIT_AUTHORITY_REVIEW_REQUIRED"],
  delayed: ["ETIMEDOUT", "HQ_CONNECTION_TIMEOUT", "HQ_SIGNED_PC_RESPONSE_UNCONFIRMED", "HQ_SUPABASE_COMMIT_UNCONFIRMED"],
  permission: ["HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "HQ_STORE_WORK_ENTITLEMENT_DENIED", "HQ_STORE_WORK_ENTITLEMENT_REVOKED"],
  response: ["HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE", "HQ_STORE_WORK_ENTITLEMENT_SIGNATURE_INVALID", "HQ_STORE_WORK_ENTITLEMENT_STALE", "BENEFIT_NATIVE_UPGRADE_REQUIRED"],
};
export function appointmentAvailabilityFailure(error) {
  const publicCode = typeof error?.code === "string" ? error.code : null;
  const reason = Object.keys(failureCodes).find(kind => failureCodes[kind].includes(publicCode));
  return reason ? { reason, publicCode } : { reason: "unknown" };
}
const planLabels = { free: "무료 기본형", light: "라이트", middle1: "미들1", middle2: "미들2", middle3: "미들3", hard: "하드", trial: "체험" };
function lastConfirmed(view, actor) {
  try {
    const p = validateStoreWorkEntitlementView(view).proof?.payload;
    if (!p || p.source.localStoreId !== actor?.storeId) return null;
    const planLabel = planLabels[p.decision.planId] ?? (["development", "internal_operation"].includes(p.decision.mode) ? "내부 운영" : null);
    return planLabel ? { planLabel, checkedAt: p.issuedAt } : null;
  } catch { return null; }
}

// A presentation of a native-verified result, never an authorization for saving.
export function appointmentCreationAvailability(view, actor, at = Date.now()) {
  if (view === null) return { kind: "not_required", blocked: false };
  try {
    validateStoreWorkEntitlementView(view);
    if (view.freshness === "local_operation") return { kind: "allowed", blocked: false };
    if (!view.proof) return { kind: "unknown", blocked: false, reason: "unavailable" };
    const proof = view.proof, decision = proof.payload.decision;
    // Do not describe an unrelated proof as a restriction of this store's plan.
    if (proof.payload.source.localStoreId !== actor?.storeId) return { kind: "unknown", blocked: false, reason: "session" };
    const evidence = storeWorkEntitlementEvidenceState(proof, at);
    if (view.evidenceState === "clock_uncertain" || evidence === "clock_uncertain") return { kind: "unknown", blocked: false, reason: "clock" };
    if (view.evidenceState === "recheck_due" || evidence === "recheck_due")
      return { kind: "unknown", blocked: false, reason: "expired", lastConfirmed: lastConfirmed(view, actor) };
    try {
      assertStoreWorkEntitlementForOperation(proof, { actor, role: getStaffWorkRole(actor), localStoreId: actor.storeId, operation: "appointment-create" });
      return { kind: "allowed", blocked: false, expiresAt: proof.payload.expiresAt };
    } catch {
      const planLimited = STORE_RELEASE_POLICY.featureTiersEnabled && decision.allowed && ["free", "paid"].includes(decision.mode)
        && ["free", "light"].includes(decision.planId) && !decision.allowedOperations.includes("appointment-create");
      return { kind: planLimited ? "plan_limited" : "restricted", blocked: true, planId: decision.planId, expiresAt: proof.payload.expiresAt };
    }
  } catch { return { kind: "unknown", blocked: false, reason: view === undefined ? "unknown" : "response" }; }
}

export function useAppointmentCreationAvailability(api, actor, enabled) {
  const scope = JSON.stringify([actor?.storeId, actor?.id, actor?.authGrantId, actor?.role, actor?.authenticated,
    actor?.authorizationSource, actor?.realmId, actor?.deviceId, actor?.masterStoreContext]);
  const current = useRef(); current.current = { api, actor, scope, enabled };
  const generation = useRef(0), mounted = useRef(false), flight = useRef(null);
  const [result, setResult] = useState(null);
  const supported = typeof api?.loadCreationEntitlement === "function";
  const refresh = useCallback(async (explicit = false) => {
    const context = current.current;
    if (!mounted.current || !context.enabled || !context.api?.loadCreationEntitlement) return;
    if (flight.current?.scope === context.scope) return;
    const ticket = ++generation.current;
    flight.current = { scope: context.scope, ticket };
    const valid = () => mounted.current && current.current.enabled && current.current.scope === context.scope && generation.current === ticket;
    setResult(old => ({ scope: context.scope, view: old?.scope === context.scope ? old.view : undefined, checking: true, ticket }));
    try {
      const view = await context.api.loadCreationEntitlement({ refresh: explicit === true });
      if (valid()) setResult({ scope: context.scope, view, checking: false });
    } catch (error) {
      if (valid()) setResult(old => ({ scope: context.scope, view: old?.scope === context.scope ? old.view : undefined,
        checking: false, failure: appointmentAvailabilityFailure(error) }));
    } finally {
      if (flight.current?.ticket === ticket) flight.current = null;
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    if (enabled && supported) void refresh();
    const readCurrent = () => { if (document.visibilityState !== "hidden") void refresh(); };
    window.addEventListener("focus", readCurrent);
    document.addEventListener("visibilitychange", readCurrent);
    return () => {
      mounted.current = false; ++generation.current; flight.current = null;
      window.removeEventListener("focus", readCurrent); document.removeEventListener("visibilitychange", readCurrent);
    };
  }, [scope, enabled, supported, refresh]);
  const currentResult = result?.scope === scope ? result : null;
  const availability = currentResult?.failure ? { kind: "unknown", blocked: false, ...currentResult.failure,
    lastConfirmed: lastConfirmed(currentResult.view, actor) } : appointmentCreationAvailability(currentResult?.view, actor);
  useEffect(() => {
    if (!currentResult?.checking) return undefined;
    const ticket = currentResult.ticket;
    const timer = window.setTimeout(() => setResult(old => old?.ticket === ticket && old.checking ? { ...old, slow: true } : old), 7000);
    return () => window.clearTimeout(timer);
  }, [currentResult?.checking, currentResult?.ticket]);
  useEffect(() => {
    if (!availability.expiresAt) return undefined;
    const timer = window.setTimeout(() => void refresh(), Math.max(1, Date.parse(availability.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [availability.expiresAt, refresh]);
  return { ...availability, slow: currentResult?.slow === true, visible: supported && availability.kind !== "not_required", checking: enabled && supported && (!currentResult || currentResult.checking), refresh };
}
