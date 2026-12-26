import { useLayoutEffect, useMemo, useRef } from "react";
import { STORE_DEVELOPMENT_DISTRIBUTION } from "../domain/appEdition.js";
import { isStoreManagerActor } from "../domain/masterStoreAccess.js";

// Only the main PC window runs periodic reads. Opening another appointment
// window still permits a deliberate refresh with the exact same login proof.
export function useBookingInbox({enabled,actor,status,open,background}) {
  const available = STORE_DEVELOPMENT_DISTRIBUTION && enabled && status?.platform === "windows" &&
    actor?.authenticated === true && isStoreManagerActor(actor) && !actor.masterStoreContext;
  const session = available ? JSON.stringify([actor.storeId,actor.id,actor.role,actor.authGrantId,
    status.realmId,status.deviceId,status.attributionAuthGrantId,status.localAuthorizationId,status.benefitSessionGeneration]) : null;
  const current = useRef(null);
  current.current = {open,actor};
  const client = useMemo(() => session ? current.current.open?.(current.current.actor) : null, [session]);
  useLayoutEffect(() => {
    if (!client) return;
    client.activate();
    const tick = () => {void client.auto().catch(()=>{});};
    const first = background ? window.setTimeout(tick,3000) : null;
    const periodic = background ? window.setInterval(tick,90000) : null;
    return () => {
      window.clearTimeout(first);
      window.clearInterval(periodic);
      client.deactivate();
    };
  },[client,background]);
  return client;
}
