import { createHash, createPublicKey } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { directoryId, directoryName, directoryError as fail } from "../../src/domain/headquartersDirectory.js";
import { resolveDirectoryIdentityLink } from "./directoryIdentityLinkSource.js";

export const AUTHORITY_SCHEMA = "BC-HQ-LOCAL-AUTHORITY-1";
export const AUTHORITY_PULL_SCHEMA = "BC-HQ-AUTHORITY-PULL-1";
export const AUTHORITY_RENEWAL_SCHEMA = "BC-HQ-AUTHORITY-RENEWAL-1";
export const SERVER_AUTHORITY_RENEWAL_SCHEMA = "BC-HQ-SERVER-AUTHORITY-RENEWAL-1";
export const authorityHash = value => createHash("sha256").update(canonicalizeJson(value)).digest("hex");
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const opaqueId = v => typeof v === "string" && v === v.trim() && v.length > 0 && v.length <= 256 && !/[\u0000-\u001f\u007f]/.test(v);
const revision = v => Number.isSafeInteger(v) && v >= 1;
const read = (tx, kind, org, id) => tx.get(`directory-${kind}:${JSON.stringify([org, id])}`)?.value ?? null;

// Fresh pinned server response only. This is not an offline bearer approval.
export function validateAuthorityRenewal(v) {
  const fingerprint = value => typeof value === "string" && /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(value);
  const server = v?.schema === SERVER_AUTHORITY_RENEWAL_SCHEMA;
  if (!exact(v, ["schema", ...(!server ? ["pcId", "pcName", "pcRevision"] : []), "previousFingerprint256", "fingerprint256", "renewalRequestHash", "approvedAt", "snapshot"])
    || !server && (v.schema !== AUTHORITY_RENEWAL_SCHEMA || !directoryId(v.pcId) || !directoryName(v.pcName) || !revision(v.pcRevision) || v.pcRevision < 2)
    || !fingerprint(v.previousFingerprint256) || !fingerprint(v.fingerprint256) || v.previousFingerprint256 === v.fingerprint256
    || !/^[a-f0-9]{64}$/.test(v.renewalRequestHash) || typeof v.approvedAt !== "string" || !Number.isFinite(Date.parse(v.approvedAt))) fail("HQ_AUTHORITY_RENEWAL_INVALID");
  validateAuthoritySnapshot(v.snapshot);
  return v;
}

export function validateAuthorityPull(request) {
  if (!exact(request, ["schema", "organizationId", "storeId", "deviceId"]) || request.schema !== AUTHORITY_PULL_SCHEMA
    || !directoryId(request.organizationId) || !directoryId(request.storeId) || !opaqueId(request.deviceId)) fail("HQ_AUTHORITY_REQUEST_INVALID");
  return request;
}

// A registered store PC may read ONLY its linked staff projection without a
// human session. The peer is derived from mTLS, never a caller-supplied role.
export function createDirectoryAuthorityFeed({ repository, pcRegistry }) {
  if (!pcRegistry?.authorityPeer || !pcRegistry?.resolveAuthority) throw new TypeError("HQ_SOURCE_REGISTRY_REQUIRED");
  return (request, evidence) => {
    validateAuthorityPull(request);
    return repository.transaction(tx => {
      const pc = pcRegistry.authorityPeer(tx, { ...request, fingerprint: evidence?.peerFingerprint256 });
      const snapshot = projectDirectoryAuthority({ tx, organizationId: request.organizationId, storeId: request.storeId, source: pc.source, resolveAuthority: pcRegistry.resolveAuthority });
      if (snapshot.source.deviceId !== request.deviceId) fail("HQ_SOURCE_DEVICE_CHANGED");
      return snapshot;
    });
  };
}

// This is a credential-free projection, not a signed offline login grant.
// Only a native, pinned, authenticated exchange may supply it for local apply.
export function validateAuthoritySnapshot(v) {
  if (!exact(v, ["schema", "organizationId", "storeId", "storeState", "storeRevision", "linkRevision", "source", "staff"])
    || v.schema !== AUTHORITY_SCHEMA || !directoryId(v.organizationId) || !directoryId(v.storeId)
    || !["active", "inactive"].includes(v.storeState) || !revision(v.storeRevision) || !revision(v.linkRevision)
    || !exact(v.source, ["realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"])
    || ![v.source.realmId, v.source.authorityInstanceId, v.source.localStoreId, v.source.deviceId].every(opaqueId)
    || !revision(v.source.grantEpoch) || !/^sha256:[A-Za-z0-9_-]{43}$/.test(v.source.keyFingerprint)
    || !Array.isArray(v.staff) || v.staff.length > 1000 || v.staff.some(s => !exact(s,
      ["staffId", "accountId", "displayName", "role", "employmentState", "identityState", "accountRevision", "authorizationVersion", "scopeAllowed"])
      || !opaqueId(s.staffId) || !directoryId(s.accountId) || !directoryName(s.displayName)
      || !["hq", "director", "therapist"].includes(s.role) || !["active", "leave", "departed"].includes(s.employmentState)
      || !["ready", "pending_activation"].includes(s.identityState) || !revision(s.accountRevision)
      || !revision(s.authorizationVersion) || typeof s.scopeAllowed !== "boolean")
    || new Set(v.staff.map(s => s.staffId)).size !== v.staff.length
    || new Set(v.staff.map(s => s.accountId)).size !== v.staff.length) fail("HQ_AUTHORITY_SNAPSHOT_INVALID");
  return v;
}

export function projectDirectoryAuthority({ tx, organizationId, storeId, resolveAuthority, source: selectedSource = null, peerFingerprint256 = null }) {
  if (typeof resolveAuthority !== "function") fail("HQ_SOURCE_REGISTRY_REQUIRED");
  if (peerFingerprint256 !== null) {
    const peerSource = resolveAuthority({ tx, organizationId, storeId, peerFingerprint256 });
    if (peerSource?.then) { Promise.resolve(peerSource).catch(() => {}); fail("HQ_SOURCE_AUTHORITY_CHANGED"); }
    if (peerSource?.enabled !== true || peerSource.organizationId !== organizationId || peerSource.storeId !== storeId
      || selectedSource && ["realmId", "authorityInstanceId", "localStoreId", "deviceId"].some(k => selectedSource[k] !== peerSource[k])) fail("HQ_SOURCE_AUTHORITY_CHANGED");
    selectedSource = peerSource;
  }
  const store = read(tx, "store", organizationId, storeId), link = resolveDirectoryIdentityLink(tx, { organizationId, storeId, source: selectedSource });
  if (!store || !link) fail("HQ_AUTHORITY_LINK_REQUIRED");
  const source = link.source, authority = resolveAuthority({ tx, organizationId, storeId, deviceId: source.deviceId });
  if (authority?.then) { Promise.resolve(authority).catch(() => {}); fail("HQ_SOURCE_AUTHORITY_CHANGED"); }
  if (authority?.enabled !== true || authority.organizationId !== organizationId || authority.storeId !== storeId
    || ["realmId", "authorityInstanceId", "localStoreId", "deviceId"].some(k => authority[k] !== source[k])) fail("HQ_SOURCE_AUTHORITY_CHANGED");
  const key = createPublicKey(authority.publicKeyPem);
  const keyFingerprint = `sha256:${createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("base64url")}`;
  // An old identity link cannot silently become valid for a replacement PC/key.
  if (link.approvalReference?.keyFingerprint !== keyFingerprint || link.approvalReference.grantEpoch !== authority.grantEpoch) fail("HQ_SOURCE_AUTHORITY_CHANGED");
  return validateAuthoritySnapshot({ schema: AUTHORITY_SCHEMA, organizationId, storeId, storeState: store.state,
    storeRevision: store.revision, linkRevision: link.revision,
    source: { realmId: source.realmId, authorityInstanceId: source.authorityInstanceId, localStoreId: source.localStoreId,
      deviceId: source.deviceId, grantEpoch: authority.grantEpoch, keyFingerprint },
    staff: link.pairs.map(pair => {
      const account = read(tx, "account", organizationId, pair.accountId);
      if (!account) fail("HQ_AUTHORITY_ACCOUNT_MISSING");
      return { staffId: pair.staffId, accountId: account.id, displayName: account.displayName, role: account.role,
        employmentState: account.employmentState, identityState: account.identityState, accountRevision: account.revision,
        authorizationVersion: account.authorizationVersion,
        scopeAllowed: account.role === "hq" ? account.scope.allStores || account.scope.storeIds.includes(storeId) : account.storeId === storeId };
    }).sort((a, b) => a.staffId < b.staffId ? -1 : a.staffId > b.staffId ? 1 : 0) });
}
