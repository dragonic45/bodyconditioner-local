import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, pbkdf2, randomBytes, X509Certificate } from "node:crypto";
import { promisify } from "node:util";
import { isIP } from "node:net";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { directoryId } from "../../src/domain/headquartersDirectory.js";
import { verifyServerCertificateRenewal } from "./serverCertificateRenewal.js";

export const CONNECTION_PACKAGE_SCHEMA = "BC-HQ-CONNECTION-1";
export const DIRECTORY_CONNECTION_PACKAGE_SCHEMA = "BC-HQ-CONNECTION-2";
export const CLOUD_CONNECTION_PACKAGE_SCHEMA = "BC-HQ-CONNECTION-3";
export const SERVER_RENEWAL_CONNECTION_SCHEMA = "BC-HQ-CONNECTION-4";
export const SIGNED_PC_CONNECTION_PACKAGE_SCHEMA = "BC-HQ-CONNECTION-5";
export const SIGNED_PC_CONNECTION_TRANSPORT = "signed_pc";
export const CLOUD_CONNECTION_SCOPE = "public_https";
export const CONNECTION_PACKAGE_MAX_BYTES = 256 * 1024;
const derive = promisify(pbkdf2), iterations = 600000;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const exact = (value, fields) => value && !Array.isArray(value) && Object.keys(value).sort().join() === [...fields].sort().join();
const store = value => typeof value === "string" && /^[a-zA-Z0-9_:.-]{1,160}$/.test(value);
const fingerprint = value => /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value ?? "");
const checkedSignedPcIssuerFingerprints = value => {
  if (value === undefined) return null;
  if (!exact(value, ["storePlan", "storeWorkEntitlement"]) || !fingerprint(value.storePlan) || !fingerprint(value.storeWorkEntitlement)) fail("HQ_CONNECTION_PACKAGE_INVALID");
  return { storePlan: value.storePlan, storeWorkEntitlement: value.storeWorkEntitlement };
};
const localConfigPath = value => typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
const checkedPcEnrollmentIssuerConfig = value => {
  if (value === undefined) return null;
  if (!exact(value, ["issuerCertificatePath", "issuerKeyPath", "secretsVaultPath", "secretsScope", "expectedIssuerFingerprint256", "validDays"])
    || ![value.issuerCertificatePath, value.issuerKeyPath, value.secretsVaultPath, value.secretsScope].every(localConfigPath)
    || !fingerprint(value.expectedIssuerFingerprint256) || !Number.isInteger(value.validDays) || value.validDays < 1 || value.validDays > 365) fail("HQ_CONNECTION_PACKAGE_INVALID");
  return structuredClone(value);
};
const privateHost = host => isIP(host) === 4 && (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === "127.0.0.1");
const publicHost = host => {
  if (isIP(host) === 4) {
    const [a, b, c] = host.split(".").map(Number);
    return a > 0 && a < 224 && a !== 10 && a !== 127
      && !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254)
      && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2)))
      && !(a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) && !(a === 203 && b === 0 && c === 113);
  }
  // Syntax only, not a DNS/reachability claim. TLS still verifies the exact
  // reviewed hostname, CA and pinned leaf certificate before sending a login.
  return host.length <= 253 && host.includes(".") && !isIP(host)
    && host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    && !/(?:^|\.)(localhost|local|lan|internal|home|arpa)$/i.test(host);
};
export function validateSignedPcEndpoint(endpoint) {
  let url;
  try { url = new URL(endpoint); } catch { fail("HQ_CONNECTION_PUBLIC_ENDPOINT_INVALID"); }
  if (typeof endpoint !== "string" || /[\\\s?#]/.test(endpoint) || url.protocol !== "https:"
    || !publicHost(url.hostname) || url.pathname !== "/" || url.username || url.password
    || url.search || url.hash || url.port === "0") fail("HQ_CONNECTION_PUBLIC_ENDPOINT_INVALID");
  return url.origin;
}
export function validatePublicHeadquartersEndpoint(endpoint) {
  let url;
  try { url = new URL(endpoint); } catch { fail("HQ_CONNECTION_PUBLIC_ENDPOINT_INVALID"); }
  if (typeof endpoint !== "string" || /[\\\s?#]/.test(endpoint) || url.protocol !== "https:"
    || !publicHost(url.hostname) || url.pathname !== "/hq/v1/rpc" || url.username || url.password
    || url.search || url.hash || url.port === "0") fail("HQ_CONNECTION_PUBLIC_ENDPOINT_INVALID");
  return url.href;
}
export function validateDirectoryConnection(value, storeIds) {
  if (!exact(value, ["organizationId", "audienceId", "localStoreId", "loginScopes"])
    || !directoryId(value.organizationId) || !directoryId(value.audienceId) || !directoryId(value.localStoreId)
    || !Array.isArray(value.loginScopes) || !value.loginScopes.length || value.loginScopes.length > 100
    || value.loginScopes.some(scope => !exact(scope, ["storeId", "displayName"])
      || !(scope.storeId === null || directoryId(scope.storeId)) || typeof scope.displayName !== "string"
      || !scope.displayName.trim() || scope.displayName.length > 80)
    || new Set(value.loginScopes.map(scope => scope.storeId)).size !== value.loginScopes.length
    || JSON.stringify(value.loginScopes.map(scope => scope.storeId).filter(id => id !== null).sort()) !== JSON.stringify([...storeIds].sort())) fail("HQ_DIRECTORY_CONFIGURATION_REQUIRED");
  return structuredClone(value);
}
export function validateConnectionEndpoint(endpoint, serverFingerprint256, networkScope) {
  if (networkScope !== undefined) {
    if (networkScope !== CLOUD_CONNECTION_SCOPE) fail("HQ_CONNECTION_NETWORK_INVALID");
    if (!fingerprint(serverFingerprint256)) fail("HQ_CONNECTION_PACKAGE_INVALID");
    return validatePublicHeadquartersEndpoint(endpoint);
  }
  let url;
  try { url = new URL(endpoint); } catch { fail("HQ_CONNECTION_PACKAGE_INVALID"); }
  if (!fingerprint(serverFingerprint256) || url.protocol !== "https:" || !privateHost(url.hostname) || url.pathname !== "/hq/v1/rpc"
    || url.username || url.password || url.search || url.hash) fail("HQ_CONNECTION_LAN_REQUIRED");
  return url.href;
}
function passwordBytes(password) {
  if (typeof password !== "string" || password.length < 12 || password.length > 256) fail("HQ_CONNECTION_PASSWORD_REQUIRED");
  return Buffer.from(password, "utf8");
}

function validateSignedPcConnectionPackage(value, { now = Date.now() } = {}) {
  if (!exact(value, ["schema", "transport", "label", "endpoint", "organizationId", "audienceId", "clientCertificate", "clientKey", "storeIds", "roles", "expiresAt", "directory", ...(Object.hasOwn(value ?? {}, "clientCa") ? ["clientCa"] : []), ...(Object.hasOwn(value ?? {}, "issuerFingerprints") ? ["issuerFingerprints"] : []), ...(Object.hasOwn(value ?? {}, "pcEnrollmentIssuer") ? ["pcEnrollmentIssuer"] : [])])
    || value.schema !== SIGNED_PC_CONNECTION_PACKAGE_SCHEMA || value.transport !== SIGNED_PC_CONNECTION_TRANSPORT
    || typeof value.label !== "string" || !value.label.trim() || value.label.length > 120
    || !directoryId(value.organizationId) || !directoryId(value.audienceId)
    || !Array.isArray(value.storeIds) || value.storeIds.length > 100
    || value.storeIds.some(id => !store(id)) || new Set(value.storeIds).size !== value.storeIds.length
    || !Array.isArray(value.roles) || !value.roles.length || value.roles.some(role => !["director", "hq", "therapist"].includes(role))
    || !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= now) fail("HQ_CONNECTION_PACKAGE_INVALID");
  const endpoint = validateSignedPcEndpoint(value.endpoint);
  const directory = validateDirectoryConnection(value.directory, value.storeIds);
  // An approved HQ-only PC has a null central scope, never a synthetic store.
  // Empty store scopes remain invalid for every director/mixed-role package.
  if (!value.storeIds.length && (value.roles.length !== 1 || value.roles[0] !== 'hq'
    || directory.loginScopes.length !== 1 || directory.loginScopes[0].storeId !== null)) fail('HQ_CONNECTION_PACKAGE_INVALID');
  const issuerFingerprints = checkedSignedPcIssuerFingerprints(value.issuerFingerprints);
  const pcEnrollmentIssuer = checkedPcEnrollmentIssuerConfig(value.pcEnrollmentIssuer);
  if (value.roles.includes("therapist") && (value.roles.length !== 1 || value.storeIds.length !== 1
    || directory.loginScopes.length !== 1 || directory.loginScopes[0].storeId !== value.storeIds[0]
    || pcEnrollmentIssuer)) fail("HQ_CONNECTION_PACKAGE_INVALID");
  if (directory.organizationId !== value.organizationId || directory.audienceId !== value.audienceId) fail("HQ_DIRECTORY_CONFIGURATION_REQUIRED");
  if (directory.loginScopes.some(scope => scope.storeId === null) && !value.roles.includes("hq")) fail("HQ_DIRECTORY_CONFIGURATION_REQUIRED");
  if ([value.clientCertificate, value.clientKey, ...(Object.hasOwn(value, "clientCa") ? [value.clientCa] : [])].some(pem => typeof pem !== "string" || Buffer.byteLength(pem) > 65536)) fail("HQ_CONNECTION_PACKAGE_INVALID");
  try {
    const client = new X509Certificate(value.clientCertificate);
    const clientCa = Object.hasOwn(value, "clientCa") ? new X509Certificate(value.clientCa) : null;
    const key = createPublicKey(createPrivateKey(value.clientKey)).export({ format: "der", type: "spki" });
    if (!key.equals(client.publicKey.export({ format: "der", type: "spki" })) || client.ca
      || Date.parse(client.validFrom) > now || Date.parse(client.validTo) <= now
      || clientCa && (!clientCa.ca || Date.parse(clientCa.validFrom) > now || Date.parse(clientCa.validTo) <= now || !client.verify(clientCa.publicKey))
      || Date.parse(value.expiresAt) > Math.min(Date.parse(client.validTo), clientCa ? Date.parse(clientCa.validTo) : Infinity)) fail("HQ_CONNECTION_CERTIFICATE_INVALID");
    const clientFingerprint256 = client.fingerprint256;
    const issuerBinding = issuerFingerprints ? { issuerFingerprints } : {};
    const caBinding = clientCa ? { clientCaFingerprint256: clientCa.fingerprint256 } : {};
    const destinationId = createHash("sha256").update(canonicalizeJson({ transport: SIGNED_PC_CONNECTION_TRANSPORT, endpoint,
      organizationId: value.organizationId, audienceId: value.audienceId, clientFingerprint256, storeIds: [...value.storeIds].sort(), ...issuerBinding, ...caBinding })).digest("hex");
    const confirmationValue = createHash("sha256").update(canonicalizeJson({ transport: SIGNED_PC_CONNECTION_TRANSPORT, endpoint,
      organizationId: value.organizationId, audienceId: value.audienceId, clientFingerprint256, ...issuerBinding, ...caBinding })).digest("hex");
    return { ...value, endpoint, directory, ...(clientCa ? { clientCa: clientCa.toString(), clientCaFingerprint256: clientCa.fingerprint256 } : {}), ...(issuerFingerprints ? { issuerFingerprints } : {}), ...(pcEnrollmentIssuer ? { pcEnrollmentIssuer } : {}), clientFingerprint256, destinationId, confirmationValue };
  } catch (error) { fail(error.code === "HQ_CONNECTION_CERTIFICATE_INVALID" ? error.code : "HQ_CONNECTION_CERTIFICATE_INVALID"); }
}

export function validateConnectionPackage(value, { now = Date.now() } = {}) {
  if (value?.schema === SIGNED_PC_CONNECTION_PACKAGE_SCHEMA || value?.transport === SIGNED_PC_CONNECTION_TRANSPORT) return validateSignedPcConnectionPackage(value, { now });
  const renewal = value?.schema === SERVER_RENEWAL_CONNECTION_SCHEMA;
  const cloud = value?.schema === CLOUD_CONNECTION_PACKAGE_SCHEMA || renewal && Object.hasOwn(value, "networkScope");
  const central = renewal || cloud || value?.schema === DIRECTORY_CONNECTION_PACKAGE_SCHEMA;
  if (!exact(value, ["schema", "label", "endpoint", "serverFingerprint256", "clientCertificate", "clientKey", "ca", "storeIds", "roles", "expiresAt", ...(central ? ["directory"] : []), ...(cloud ? ["networkScope"] : []), ...(renewal ? ["serverRenewal"] : [])])
    || ![CONNECTION_PACKAGE_SCHEMA, DIRECTORY_CONNECTION_PACKAGE_SCHEMA, CLOUD_CONNECTION_PACKAGE_SCHEMA, SERVER_RENEWAL_CONNECTION_SCHEMA].includes(value.schema) || typeof value.label !== "string" || !value.label.trim() || value.label.length > 120
    || !fingerprint(value.serverFingerprint256) || !Array.isArray(value.storeIds) || !central && !value.storeIds.length || value.storeIds.length > 100
    || value.storeIds.some(id => !store(id)) || new Set(value.storeIds).size !== value.storeIds.length
    || !Array.isArray(value.roles) || !value.roles.length || value.roles.some(role => !["director", "hq"].includes(role))
    || !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= now) fail("HQ_CONNECTION_PACKAGE_INVALID");
  if (cloud && value.networkScope !== CLOUD_CONNECTION_SCOPE) fail("HQ_CONNECTION_NETWORK_INVALID");
  const endpoint = validateConnectionEndpoint(value.endpoint, value.serverFingerprint256, value.networkScope);
  if (central) {
    validateDirectoryConnection(value.directory, value.storeIds);
    if (value.directory.loginScopes.some(scope => scope.storeId === null) && !value.roles.includes("hq")) fail("HQ_DIRECTORY_CONFIGURATION_REQUIRED");
  }
  if ([value.clientCertificate, value.clientKey, value.ca].some(pem => typeof pem !== "string" || Buffer.byteLength(pem) > 65536)) fail("HQ_CONNECTION_PACKAGE_INVALID");
  if (renewal) {
    const proof = verifyServerCertificateRenewal(value.serverRenewal, { ca: value.ca, endpoint,
      organizationId: value.directory.organizationId, audienceId: value.directory.audienceId,
      fingerprint256: value.serverFingerprint256, now, requireFresh: true });
    if (Date.parse(value.expiresAt) > Date.parse(proof.expiresAt)) fail("HQ_CONNECTION_SERVER_RENEWAL_EXPIRED");
  }
  try {
    const client = new X509Certificate(value.clientCertificate), ca = new X509Certificate(value.ca);
    const key = createPublicKey(createPrivateKey(value.clientKey)).export({ format: "der", type: "spki" });
    if (!key.equals(client.publicKey.export({ format: "der", type: "spki" })) || client.ca || !ca.ca || !client.verify(ca.publicKey)
      || [client, ca].some(cert => Date.parse(cert.validFrom) > now || Date.parse(cert.validTo) <= now)
      || Date.parse(value.expiresAt) > Math.min(Date.parse(client.validTo), Date.parse(ca.validTo))) fail("HQ_CONNECTION_CERTIFICATE_INVALID");
    return { ...value, endpoint, clientFingerprint256: client.fingerprint256 };
  } catch (error) { fail(error.code === "HQ_CONNECTION_CERTIFICATE_INVALID" ? error.code : "HQ_CONNECTION_CERTIFICATE_INVALID"); }
}
export function connectionPackageSummary(value) {
  return { label: value.label, endpoint: value.endpoint, transport: value.transport ?? "mtls", serverFingerprint256: value.serverFingerprint256 ?? null, confirmationValue: value.confirmationValue ?? value.serverFingerprint256,
    clientFingerprint256: value.clientFingerprint256, storeIds: [...value.storeIds], roles: [...value.roles], expiresAt: value.expiresAt,
    ...(value.directory ? { directory: structuredClone(value.directory) } : {}),
    ...(value.transport === SIGNED_PC_CONNECTION_TRANSPORT ? { organizationId: value.organizationId, audienceId: value.audienceId, ...(value.clientCaFingerprint256 ? { clientCaFingerprint256: value.clientCaFingerprint256 } : {}), ...(value.issuerFingerprints ? { issuerFingerprints: value.issuerFingerprints } : {}), supportedRoutes: ["authentication", "directory", "staff-authority", "manager-password", "store-trial", "customer-paper-policy", "approved-close", "business:closes.list", "business:documents", "employee-documents", ...(value.issuerFingerprints ? ["store-plan", "store-work-entitlement"] : [])] } : {}),
    ...(value.serverRenewal ? { serverRenewal: { kind: "server", issuedAt: value.serverRenewal.payload.issuedAt,
      previousFingerprint256: new X509Certificate(value.serverRenewal.payload.previousCertificatePem).fingerprint256 } } : {}),
    ...(value.networkScope ? { networkScope: value.networkScope } : {}) };
}
export async function encryptConnectionPackage(value, password) {
  validateConnectionPackage(value);
  const secret = passwordBytes(password), salt = randomBytes(16), iv = randomBytes(12);
  const key = await derive(secret, salt, iterations, 32, "sha256"); secret.fill(0);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(Buffer.from(value.schema));
    const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    const serialized = JSON.stringify({ schema: value.schema, salt: salt.toString("base64"), iv: iv.toString("base64"), body: body.toString("base64"), tag: cipher.getAuthTag().toString("base64") });
    if (Buffer.byteLength(serialized) > CONNECTION_PACKAGE_MAX_BYTES) fail("HQ_CONNECTION_PACKAGE_INVALID");
    return serialized;
  } finally { key.fill(0); }
}
export async function decryptConnectionPackage(serialized, password, options) {
  if (typeof serialized !== "string" || Buffer.byteLength(serialized) > CONNECTION_PACKAGE_MAX_BYTES) fail("HQ_CONNECTION_PACKAGE_INVALID");
  const secret = passwordBytes(password); let key;
  try {
    const envelope = JSON.parse(serialized);
    if (!exact(envelope, ["schema", "salt", "iv", "body", "tag"]) || ![CONNECTION_PACKAGE_SCHEMA, DIRECTORY_CONNECTION_PACKAGE_SCHEMA, CLOUD_CONNECTION_PACKAGE_SCHEMA, SERVER_RENEWAL_CONNECTION_SCHEMA, SIGNED_PC_CONNECTION_PACKAGE_SCHEMA].includes(envelope.schema)) throw new Error();
    const decoded = {};
    for (const field of ["salt", "iv", "body", "tag"]) {
      if (typeof envelope[field] !== "string") throw new Error();
      decoded[field] = Buffer.from(envelope[field], "base64"); if (decoded[field].toString("base64") !== envelope[field]) throw new Error();
    }
    if (decoded.salt.length !== 16 || decoded.iv.length !== 12 || decoded.tag.length !== 16) throw new Error();
    key = await derive(secret, decoded.salt, iterations, 32, "sha256");
    const decipher = createDecipheriv("aes-256-gcm", key, decoded.iv); decipher.setAAD(Buffer.from(envelope.schema)); decipher.setAuthTag(decoded.tag);
    const plaintext = Buffer.concat([decipher.update(decoded.body), decipher.final()]);
    try { const value = JSON.parse(plaintext.toString("utf8")); if (value.schema !== envelope.schema) throw new Error(); return validateConnectionPackage(value, options); } finally { plaintext.fill(0); }
  } catch (error) { fail(error.code?.startsWith("HQ_CONNECTION_") ? error.code : "HQ_CONNECTION_PASSWORD_OR_FILE_INVALID"); }
  finally { secret.fill(0); key?.fill(0); }
}
