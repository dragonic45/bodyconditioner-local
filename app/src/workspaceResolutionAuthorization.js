import { editFenceFromLease } from "./recordEditSession.js";

const resolutionError = (code, message) => Object.assign(new Error(message), { code });
const keyOf = ({ customerId, recordKind, recordId }) => `${customerId}:${recordKind}:${recordId}`;
const validHead = (head) => Number.isSafeInteger(head?.recordRevision) && head.recordRevision >= 0
  && Number.isSafeInteger(head?.serverSeq) && head.serverSeq >= 0;

// The request adapter uses the already authenticated, pinned PC connection.
// No local author ID or previous edit fence is reinterpreted as an online lease.
export async function authorizeWorkspaceResolutionEdits(input, { request, assertCurrentSession }) {
  const { resources, expectedHead, deviceId, staffId } = input;
  if (!Array.isArray(resources) || !validHead(expectedHead) || !deviceId || !staffId
    || resources.some((resource) => !resource?.customerId || !resource.recordId
      || !["careRecord", "chartSession"].includes(resource.recordKind))
    || new Set(resources.map(keyOf)).size !== resources.length) {
    throw resolutionError("WORKSPACE_RESOLUTION_INVALID_RESOURCE", "비교할 기록을 다시 확인해주세요. 양쪽 원본은 보관됩니다.");
  }
  const checkHead = (snapshot) => {
    if (!validHead(snapshot?.head) || snapshot.head.recordRevision !== expectedHead.recordRevision
      || snapshot.head.serverSeq !== expectedHead.serverSeq) {
      throw resolutionError("WORKSPACE_COMPARISON_STALE", "PC 기록이 다시 바뀌었습니다. 기록 맞추기 후 새 내용을 비교해주세요. 양쪽 원본은 보관됩니다.");
    }
  };
  const send = async (resource, action, extra = {}) => {
    assertCurrentSession();
    const snapshot = await request({ ...resource, action, ...extra });
    assertCurrentSession();
    checkHead(snapshot);
    return snapshot;
  };
  const checkOwned = (snapshot, resource, expectedFence = null) => {
    const fence = editFenceFromLease(snapshot?.lease);
    if (snapshot?.state !== "owned" || !fence || fence.generation < 1
      || fence.resourceKey !== keyOf(resource) || fence.deviceId !== deviceId || fence.staffId !== staffId
      || snapshot.lease.expired === true || snapshot.lease.released === true
      || (expectedFence && (fence.leaseId !== expectedFence.leaseId || fence.generation !== expectedFence.generation))) {
      throw resolutionError("EDIT_LEASE_HELD", "다른 기기의 수정 상태를 확인해야 합니다. 그 기기에서 저장을 마친 뒤 다시 시도해주세요. 양쪽 원본은 보관됩니다.");
    }
    return fence;
  };

  // Observe every resource first, so a known competing editor does not create
  // unnecessary partial acquisitions. The server still checks races on acquire.
  for (const resource of resources) {
    const snapshot = await send(resource, "presence");
    if (!["available", "owned"].includes(snapshot?.state)) {
      throw resolutionError("EDIT_LEASE_HELD", "다른 기기에서 이 기록을 수정 중입니다. 저장을 마친 뒤 다시 시도해주세요. 양쪽 원본은 보관됩니다.");
    }
  }
  const authorizations = [];
  for (const resource of resources) {
    const snapshot = await send(resource, "acquire");
    authorizations.push({ ...resource, editFence: checkOwned(snapshot, resource) });
  }
  for (const item of authorizations) {
    const { editFence, ...resource } = item;
    const snapshot = await send(resource, "heartbeat", { leaseId: editFence.leaseId, generation: editFence.generation });
    checkOwned(snapshot, resource, editFence);
  }
  assertCurrentSession();
  // On failure, stop renewing. Normal server leases expire within 120 seconds.
  // A release must never invent the acknowledgement of an unsent resolution.
  return { head: { ...expectedHead }, authorizations };
}
