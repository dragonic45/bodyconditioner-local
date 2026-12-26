import { createHash } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";

export const retirementHash = value => createHash("sha256").update(canonicalizeJson(value)).digest("hex");
export const retiredHistoryKey = (kind, org, id) => `directory-${kind}-retired:${JSON.stringify([org, id])}`;
export const passwordRequestOwnerHash = (storeId, pcId, requesterId, loginName) => retirementHash([storeId, pcId, requesterId, loginName]);
export const directorRecoveryContextHash = v => retirementHash({ organizationId: v.organizationId, storeId: v.storeId, staffId: v.staffId,
  accountId: v.accountId, localAuthVersion: v.localAuthVersion, accountRevision: v.accountRevision,
  authorizationVersion: v.authorizationVersion, linkRevision: v.linkRevision, source: v.source });

// Minimal replay fences, not backup copies or anonymization. No historical
// names, login names, approval codes, account snapshots or password material.
export function accountHistoryMarker(row, org, storeId, at, cleanupId) {
  const v = row.value;
  let kind, id, value;
  if (row.kind === "directory-operation") {
    kind = "directory-operation-retired"; id = retiredHistoryKey("operation", org, v.result.operationId);
    value = { actorId: v.actorId, hash: v.hash, storeId, targetId: v.result.entity.id, at, cleanupId };
  } else if (row.kind === "directory-director-recovery") {
    kind = "directory-director-recovery-retired"; id = retiredHistoryKey("director-recovery", org, v.id);
    value = { id: v.id, organizationId: org, storeId, deviceId: v.deviceId, pcId: v.pcId, peerAuthorizationVersion: v.peerAuthorizationVersion,
      requestHash: v.requestHash, contextHash: directorRecoveryContextHash(v), revision: v.revision + 1, at, cleanupId };
  } else if (row.kind === "directory-manager-password") {
    kind = "directory-manager-password-retired"; id = retiredHistoryKey("manager-password", org, v.id);
    value = { id: v.id, storeId, ownerHash: passwordRequestOwnerHash(storeId, v.pcId, v.requesterId, v.loginName),
      peerAuthorizationVersion: v.peerAuthorizationVersion, requestedAt: v.requestedAt, sequence: v.sequence, at, cleanupId };
  } else {
    kind = "directory-account-audit-retired"; id = retiredHistoryKey("account-audit", org, retirementHash(row.id));
    value = { storeId, sourceKeyHash: retirementHash(row.id), at, cleanupId };
  }
  return { id, kind, storeId: org, revision: 1, value };
}
