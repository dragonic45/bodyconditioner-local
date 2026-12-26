import { useLayoutEffect, useRef, useState } from 'react';
import { PUBLIC_DISTRIBUTION } from './domain/appEdition.js';
import { publicDesktopPlan } from './domain/publicDesktopSubscription.js';
import { benefitBindingFromStatus } from './native/benefitNativeClient.js';
import { createStoreWorkEntitlementNativeExchange } from './native/storeWorkEntitlementNativeClient.js';

export function usePublicDesktopPlan(status, actor, active) {
  const statusRef = useRef(status);
  statusRef.current = status;
  const [confirmed, setConfirmed] = useState(null);
  let scope = null;
  if (PUBLIC_DISTRIBUTION && active && status.platform === 'windows' && actor?.authenticated
    && ['director', 'therapist'].includes(actor.role)) {
    try {
      const binding = benefitBindingFromStatus(status);
      if (binding.actorId === actor.id && binding.storeId === actor.storeId && binding.authorizationId === actor.authGrantId) {
        scope = JSON.stringify([binding, actor.role]);
      }
    } catch { /* An incomplete native session starts with basic access. */ }
  }

  useLayoutEffect(() => {
    setConfirmed(null);
    if (!scope) return;
    let current = true, epoch = 0, flight = null, expiry;
    const valid = ticket => current && ticket === epoch && document.visibilityState === 'visible';
    const exchange = createStoreWorkEntitlementNativeExchange(() => statusRef.current, undefined,
      { supportsRoleFeatureAccess: false });
    const wake = () => {
      if (!current) return;
      ++epoch;
      // Re-evaluate the signed period immediately after sleep, even when
      // the previous request is still waiting for the network.
      setConfirmed(last => last?.scope === scope ? { ...last, revalidating: true } : last);
      if (valid(epoch)) void refresh();
    };
    const scheduleBoundary = view => {
      if (!view.proof) return;
      const { expiresAt, decision } = view.proof.payload;
      const end = decision.paid?.state === 'paid' ? Date.parse(decision.paid.endsAt) : Infinity;
      const deadline = Math.min(view.freshness === 'current' ? Date.parse(expiresAt) : Infinity, end);
      if (!Number.isFinite(deadline) || deadline <= Date.now()) return;
      const tick = () => {
        if (!current) return;
        const remaining = deadline - Date.now();
        // A monthly period can outlast the browser's maximum timer delay.
        if (remaining > 0) expiry = setTimeout(tick, Math.min(remaining, 2_147_483_647));
        else wake();
      };
      tick();
    };
    // Keep native issuance serial. A request from before a wake or an entry
    // may finish, but cannot publish its result or authorize that entry.
    const refresh = async () => {
      const ticket = epoch;
      if (!valid(ticket)) return false;
      if (flight) {
        if (flight.ticket === ticket) return flight.result;
        await flight.result;
        if (!valid(ticket)) return false;
        if (flight) return flight.result;
      }
      const result = exchange({ action: 'issue', requestId: crypto.randomUUID() })
        .catch(() => null)
        .then(view => {
          if (!valid(ticket)) return false;
          clearTimeout(expiry);
          setConfirmed({ scope, view, recheck });
          if (view) scheduleBoundary(view);
          return publicDesktopPlan(view).subscribed;
        }).finally(() => { flight = null; });
      flight = { ticket, result };
      return result;
    };
    const recheck = async () => {
      if (!valid(epoch)) return false;
      const ticket = ++epoch;
      return await refresh() && valid(ticket);
    };
    void refresh();
    const timer = setInterval(refresh, 60_000);
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      current = false;
      clearTimeout(expiry);
      clearInterval(timer);
      window.removeEventListener('focus', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [scope]);

  if (!scope) return null;
  if (confirmed?.scope !== scope) return { kind: 'checking', subscribed: false };
  return { ...publicDesktopPlan(confirmed.view), recheck: confirmed.recheck, revalidating: !!confirmed.revalidating };
}
