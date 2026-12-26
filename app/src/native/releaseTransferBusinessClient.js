import { assertBusinessActor } from "../domain/businessOperations.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { businessBinding, requireBusinessBinding } from "../domain/headquartersBusinessScope.js";
import { createReleaseTransferNativeClient } from "./releaseTransferNativeClient.js";

const fail = code => { throw Object.assign(new Error("현재 담당자와 이 PC의 본사 연결을 다시 확인해주세요."), { code }); };

export function createReleaseTransferBusinessClient(getStatus, context) {
  const actor = assertBusinessActor(context), actorId = actor.id, storeId = actor.storeId;
  const binding = structuredClone(businessBinding(context));
  if (!binding) fail("HQ_DIRECTORY_LOGIN_REQUIRED");
  const current = () => {
    const latest = assertBusinessActor(context), role = getStaffWorkRole(latest);
    if (latest.id !== actorId || latest.storeId !== storeId) fail("HQ_BUSINESS_SCOPE_CHANGED");
    if (!["hq", "director"].includes(role) || context.centralBusiness?.role !== role) fail("HQ_FORBIDDEN");
    requireBusinessBinding(binding, context);
  };
  current(); const native = createReleaseTransferNativeClient(getStatus);
  const client = Object.fromEntries(["upload", "receive", "resume", "status", "result", "cancel", "verifyReceived", "fileVerificationStatus", "fileVerificationResult", "installEvidence", "androidInstallEvidence", "installationStatus"].map(method => [method, async input => {
    current(); requireBusinessBinding(input?.binding, context);
    const { binding: _binding, ...request } = structuredClone(input);
    try { return await native[method]({ ...request, storeId, expectedDirectory: structuredClone(binding) }); }
    finally { current(); }
  }]));
  client.install = async input => {
    current(); requireBusinessBinding(input?.binding, context);
    if (getStaffWorkRole(assertBusinessActor(context)) !== "director") fail("HQ_FORBIDDEN");
    if (!input || Object.keys(input).sort().join() !== "binding,confirmed,jobId,operationId" || input.confirmed !== true
      || !/^[a-f0-9]{64}$/.test(input.jobId ?? "") || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(input.operationId ?? "")) {
      throw Object.assign(new Error("확인한 설치 요청을 다시 선택해주세요."), { code: "WINDOWS_INSTALL_REQUEST_INVALID", installation: "not_started" });
    }
    try { return await native.install({ confirmed: true, jobId: input.jobId, operationId: input.operationId,
      storeId, expectedDirectory: structuredClone(binding) }); }
    finally { current(); }
  };
  return Object.freeze(client);
}
