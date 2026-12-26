import { createHash, createPrivateKey, randomUUID, sign, verify, X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { directoryId } from "../../src/domain/headquartersDirectory.js";

export const SERVER_RENEWAL_SCHEMA = "BC-HQ-SERVER-RENEWAL-1";
const fail = code => { throw Object.assign(new Error(code), { code }); };
const exact = (v, fields) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...fields].sort().join();
const bytes = payload => Buffer.from(`BC-HQ-SERVER-RENEWAL\n${canonicalizeJson(payload)}`);
const hash = value => createHash("sha256").update(canonicalizeJson(value)).digest("hex");
const date = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const signature = v => typeof v === "string" && /^[A-Za-z0-9_-]{64,2048}$/.test(v) && Buffer.from(v, "base64url").toString("base64url") === v;

function certificate(pem, ca, endpoint, at) {
  try {
    if (typeof pem !== "string" || Buffer.byteLength(pem) > 65536) throw new Error();
    const cert = new X509Certificate(pem), root = new X509Certificate(ca), key = cert.publicKey;
    const strong = key.asymmetricKeyType === "rsa" && key.asymmetricKeyDetails.modulusLength >= 2048
      || key.asymmetricKeyType === "ec" && ["prime256v1", "secp384r1", "secp521r1"].includes(key.asymmetricKeyDetails.namedCurve);
    const host = new URL(endpoint).hostname;
    if (!strong || cert.ca || !root.ca || cert.keyUsage?.length !== 1 || cert.keyUsage[0] !== "1.3.6.1.5.5.7.3.1"
      || !cert.checkIssued(root) || !cert.verify(root.publicKey)
      || [cert, root].some(c => at < Date.parse(c.validFrom) || at >= Date.parse(c.validTo))
      || Date.parse(cert.validTo) > Date.parse(root.validTo)
      || !(isIP(host) ? cert.checkIP(host) : cert.checkHost(host, { subject: "never", partialWildcards: false }))) throw new Error();
    return cert;
  } catch { fail("HQ_CONNECTION_SERVER_RENEWAL_CERTIFICATE_INVALID"); }
}

// Public, dual-signed declaration. It authorizes ONE leaf-key replacement, not
// a changed CA/endpoint/organization, additional stores, or client credentials.
export function verifyServerCertificateRenewal(value, { ca, endpoint, organizationId, audienceId, previousFingerprint256,
  fingerprint256, now = Date.now(), requireFresh = false } = {}) {
  const p = value?.payload;
  if (!exact(value, ["payload", "oldSignature", "newSignature"])
    || !exact(p, ["schema", "operationId", "organizationId", "audienceId", "endpoint", "previousCertificatePem", "certificatePem", "issuedAt", "expiresAt"])
    || p.schema !== SERVER_RENEWAL_SCHEMA || ![p.operationId, p.organizationId, p.audienceId].every(directoryId)
    || !date(p.issuedAt) || !date(p.expiresAt) || !signature(value.oldSignature) || !signature(value.newSignature)
    || typeof p.endpoint !== "string" || p.endpoint !== endpoint || p.organizationId !== organizationId || p.audienceId !== audienceId
    || !Number.isSafeInteger(now)) fail("HQ_CONNECTION_SERVER_RENEWAL_INVALID");
  const issued = Date.parse(p.issuedAt), expires = Date.parse(p.expiresAt);
  if (expires <= issued || expires - issued > 7 * 86400000) fail("HQ_CONNECTION_SERVER_RENEWAL_INVALID");
  if (requireFresh && (now < issued || now >= expires)) fail("HQ_CONNECTION_SERVER_RENEWAL_EXPIRED");
  // Persisted evidence remains verifiable after its import window. Actual TLS
  // still checks the NEW certificate's current validity on every exchange.
  const old = certificate(p.previousCertificatePem, ca, endpoint, issued), next = certificate(p.certificatePem, ca, endpoint, issued);
  if (old.fingerprint256 === next.fingerprint256 || previousFingerprint256 && old.fingerprint256 !== previousFingerprint256
    || fingerprint256 && next.fingerprint256 !== fingerprint256
    || expires > Math.min(Date.parse(old.validTo), Date.parse(next.validTo))
    || !verify("sha256", bytes(p), old.publicKey, Buffer.from(value.oldSignature, "base64url"))
    || !verify("sha256", bytes(p), next.publicKey, Buffer.from(value.newSignature, "base64url"))) fail("HQ_CONNECTION_SERVER_RENEWAL_INVALID");
  return { operationId: p.operationId, previousFingerprint256: old.fingerprint256, fingerprint256: next.fingerprint256,
    issuedAt: p.issuedAt, expiresAt: p.expiresAt, renewalRequestHash: hash(value) };
}

export function prepareServerCertificateRenewal({ endpoint, organizationId, audienceId, previousCertificatePem, previousKeyPem,
  certificatePem, keyPem, ca, expiresAt, now = Date.now(), operationId = `SERVER-RENEW-${randomUUID()}` }) {
  const old = certificate(previousCertificatePem, ca, endpoint, now), next = certificate(certificatePem, ca, endpoint, now);
  let oldKey, nextKey;
  try {
    oldKey = createPrivateKey(previousKeyPem); nextKey = createPrivateKey(keyPem);
    if (!old.checkPrivateKey(oldKey) || !next.checkPrivateKey(nextKey)) throw new Error();
  } catch { fail("HQ_CONNECTION_SERVER_RENEWAL_KEY_INVALID"); }
  const payload = { schema: SERVER_RENEWAL_SCHEMA, operationId, organizationId, audienceId, endpoint,
    previousCertificatePem: old.toString(), certificatePem: next.toString(), issuedAt: new Date(now).toISOString(), expiresAt };
  const declaration = { payload, oldSignature: sign("sha256", bytes(payload), oldKey).toString("base64url"),
    newSignature: sign("sha256", bytes(payload), nextKey).toString("base64url") };
  return { declaration, ...verifyServerCertificateRenewal(declaration, { ca, endpoint, organizationId, audienceId, now, requireFresh: true }) };
}

export function assertServerRenewalReplacement(value, previous, { certificatePem, ca, now = Date.now() } = {}) {
  try {
    if (!previous?.directory || value.endpoint !== previous.endpoint || value.networkScope !== previous.networkScope
      || canonicalizeJson(value.directory) !== canonicalizeJson(previous.directory)
      || canonicalizeJson([...value.storeIds].sort()) !== canonicalizeJson([...previous.storeIds].sort())
      || canonicalizeJson([...value.roles].sort()) !== canonicalizeJson([...previous.connectionSummary.roles].sort())
      || new X509Certificate(value.clientCertificate).fingerprint256 !== new X509Certificate(certificatePem).fingerprint256
      || new X509Certificate(value.ca).fingerprint256 !== new X509Certificate(ca).fingerprint256) throw new Error();
  } catch { fail("HQ_CONNECTION_SERVER_RENEWAL_BASE_REQUIRED"); }
  return verifyServerCertificateRenewal(value.serverRenewal, { ca, endpoint: previous.endpoint,
    organizationId: previous.directory.organizationId, audienceId: previous.directory.audienceId,
    previousFingerprint256: previous.serverFingerprint256, fingerprint256: value.serverFingerprint256, now, requireFresh: true });
}
