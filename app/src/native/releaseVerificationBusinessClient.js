import { assertBusinessActor } from "../domain/businessOperations.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { businessBinding, requireBusinessBinding } from "../domain/headquartersBusinessScope.js";
import { createReleaseVerificationNativeClient } from "./releaseVerificationNativeClient.js";

const fail = code => { throw Object.assign(new Error("본사 계정과 이 PC의 연결을 다시 확인해주세요."), { code }); };

// Central account scope and the local PC session are both checked. A queued
// verification response must never be accepted after either identity changes.
export function createReleaseVerificationBusinessClient(getStatus, context) {
  const actor = assertBusinessActor(context, { hq: true });
  const actorId = actor.id, localStoreId = actor.storeId;
  const binding = structuredClone(businessBinding(context));
  if (!binding) fail("HQ_RELEASE_REGISTRATION_CENTRAL_REQUIRED");
  const current = () => {
    const latest = assertBusinessActor(context, { hq: true });
    if (latest.id !== actorId || latest.storeId !== localStoreId) fail("HQ_BUSINESS_SCOPE_CHANGED");
    if (getStaffWorkRole(latest) !== "hq" || context.centralBusiness?.role !== "hq") fail("HQ_FORBIDDEN");
    requireBusinessBinding(binding, context);
  };
  current();
  const native = createReleaseVerificationNativeClient(getStatus);
  return Object.freeze(Object.fromEntries(["candidates", "start", "status", "result"].map(method => [method,
    async input => {
      current();
      const request = { ...structuredClone(input), storeId: localStoreId, expectedDirectory: structuredClone(binding) };
      try { return await native[method](request); } finally { current(); }
    }])));
}
