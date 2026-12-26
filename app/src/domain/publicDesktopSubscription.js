import { storeWorkEntitlementEvidenceState } from './storeWorkEntitlement.js';

// Callers supply evidence from the authenticated native exchange. A remembered
// UI setting or an ordinary local-work response never enables paid commands.
export function publicDesktopSubscriptionActive(view, at = Date.now()) {
  const proof = view?.proof;
  if (!proof || !['current', 'last_confirmed'].includes(view.freshness)) return false;
  const evidence = storeWorkEntitlementEvidenceState(proof, at);
  if (evidence === 'clock_uncertain' || (view.freshness === 'current' && evidence !== 'current')) return false;
  const decision = proof.payload.decision;
  // A designation has no purchased offline period. Only a live confirmation
  // for this signed window can open the paid desktop commands.
  if (decision.mode === 'sponsored') return view.freshness === 'current' && view.evidenceState === 'current'
    && evidence === 'current' && !proof.payload.masterOverride && decision.allowed && at >= Date.parse(proof.payload.issuedAt);
  return !proof.payload.masterOverride && decision.allowed && decision.mode === 'paid'
    && decision.paid?.state === 'paid' && at >= Date.parse(decision.paid.startsAt)
    // The last confirmation can cover a failed refresh, never a new period.
    && at < Date.parse(decision.paid.endsAt);
}

// Display and unlock use the same native response. The store, not a website
// profile, owns this plan. No notice, query parameter or local preference can
// be used as a replacement for the current store's evidence.
// The native exchange binds the local workspace to its registered central
// store. The proof carries the central ID, which can differ from the PC ID.
export function publicDesktopPlan(view, at = Date.now()) {
  const basic = kind => ({ kind, subscribed: false, previous: false });
  const proof = view?.proof;
  if (!proof?.payload || proof.payload.masterOverride
    || !['current', 'last_confirmed'].includes(view.freshness)) return basic('unknown');
  let state;
  try { state = storeWorkEntitlementEvidenceState(proof, at); }
  catch { return basic('unknown'); }
  const previous = view.freshness === 'last_confirmed';
  if (state === 'clock_uncertain') return basic('unknown');
  const { decision } = proof.payload;
  if (decision.businessVerification?.restricted) return basic('restricted');
  if (decision.mode === 'paid' && decision.paid?.state === 'paid'
    && at >= Date.parse(decision.paid.endsAt)) return basic('renewal');
  if (!previous && state !== 'current') return basic('unknown');
  if (decision.mode === 'confirmation_pending') return basic('pending');
  if (decision.mode === 'paid' && decision.paid?.state === 'grace') return basic('renewal');
  if (publicDesktopSubscriptionActive(view, at)) {
    return { kind: decision.mode === 'sponsored' ? 'sponsored' : 'paid', subscribed: true, previous };
  }
  if (decision.allowed && decision.mode === 'free') return { ...basic('free'), previous };
  return basic('unknown');
}
