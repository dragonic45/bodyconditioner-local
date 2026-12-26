import { validateCustomerWorkspacePayload } from "./customerWorkspaceSync.js";

export function validateAuthorityReviewBoundary(boundary, state, operation) {
  if (!boundary) return null;
  const fail = () => { throw Object.assign(new Error("현재 PC의 이전 기록 검토 응답을 확인하지 못했습니다."), { code: "INVALID_ACK" }); };
  if (boundary.type !== "previous_pc_authority_unverified" || boundary.currentHeadKnown !== true
    || !state?.recoveryRegistrationId || !state?.authorityInstanceId
    || boundary.recoveryRegistrationId !== state.recoveryRegistrationId
    || boundary.authorityInstanceId !== state.authorityInstanceId
    || !Number.isSafeInteger(boundary.currentRecordRevision) || boundary.currentRecordRevision < 0
    || !Number.isSafeInteger(boundary.currentServerSeq) || boundary.currentServerSeq < 0
    || operation?.storeName !== "customerWorkspaces") fail();
  if (boundary.currentHeadAbsent === true) {
    if (boundary.currentRecordRevision !== 0 || boundary.currentServerSeq !== 0 || boundary.currentPayload !== null) fail();
  } else if (boundary.currentHeadAbsent !== false || boundary.currentRecordRevision < 1 || boundary.currentServerSeq < 1
    || boundary.currentPayload?.id !== operation.recordId
    || boundary.currentPayload?.storeId !== operation.payload?.storeId
    || !validateCustomerWorkspacePayload(boundary.currentPayload).valid) fail();
  return structuredClone(boundary);
}

export function recoveryReviewReference(operation) {
  return { operationId: operation.operationId, payloadHash: operation.payloadHash,
    actorId: operation.actorId, authGrantId: operation.authGrantId, createdAtClient: operation.createdAtClient,
    recoveryRegistrationId: operation.reviewBoundary.recoveryRegistrationId,
    authorityInstanceId: operation.reviewBoundary.authorityInstanceId,
    authorizationKind: String(operation.authGrantId).startsWith("offline_author_") ? "offline" : "online" };
}

// This is a display-only empty counterpart backed by a signed "absent" ACK.
// It must never be persisted as a received PC record or count as a PC ACK.
export function absentRecoveryWorkspace(local) {
  const { id, customerId, storeId, synthetic, syncScope, syncEnrollment } = local.customer;
  return { id: local.id, customerId: local.customerId, storeId: local.storeId, synthetic: true, schemaVersion: 1,
    customer: Object.fromEntries(Object.entries({ id, customerId, storeId, synthetic, syncScope, syncEnrollment }).filter(([, value]) => value !== undefined)),
    visits: [], intakes: [], careRecords: [], chartSessions: [], careEpisodes: [], careEpisodeEvents: [],
    returnCheckIns: [], sharedNotes: [], sharedNoteEvents: [], events: [], metadata: {} };
}
