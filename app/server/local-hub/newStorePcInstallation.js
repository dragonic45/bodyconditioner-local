import { createPublicKey, randomBytes, X509Certificate } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalizeJson } from '../../src/domain/deviceSync.js';
import { SIGNED_PC_CONNECTION_PACKAGE_SCHEMA, encryptConnectionPackage, validateConnectionPackage } from '../headquarters/connectionPackage.js';
import { verifyHeadquartersPcCertificate } from "./offlineOnly.js";
import { loadHeadquartersConnection } from "./offlineOnly.js";
import { registeredPcInstallationContext } from "./offlineOnly.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const present = path => { try { lstatSync(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
// A validated central new-store result supplies authority, never an arbitrary
// renderer actor or connection file. Existing installations are not replaced.
export function createNewStorePcInstallation({ directory, identity, storeId, current, readRemote, connectionSetup, now }) {
  const filename = join(directory, 'headquarters-uplink.json');
  async function connectionValue(record, result) {
    const c = current(record), p = result.pcConnection, r = result.result;
    if (!r?.account || !(r.existingAccount === true && r.accountRegistered === false
      ? ['director', 'therapist'].includes(r.account.role) : r.accountRegistered === true && r.account.role === 'director')) fail('HQ_SELF_REGISTRATION_RESPONSE_INVALID');
    if (p?.state !== 'connected') fail('HQ_SELF_REGISTRATION_PC_PENDING');
    const cert = await verifyHeadquartersPcCertificate(p.certificatePem, c.clientCaPem, { now, renewal: true }); current(record);
    if (cert.fingerprint256 !== p.pc.fingerprint256 || !new X509Certificate(cert.certificatePem).publicKey.export({ type: 'spki', format: 'der' })
      .equals(createPublicKey(identity.publicKeyPem).export({ type: 'spki', format: 'der' }))) fail('HQ_SELF_REGISTRATION_SOURCE_CHANGED');
    const value = { schema: SIGNED_PC_CONNECTION_PACKAGE_SCHEMA, transport: 'signed_pc', label: `${record.begin.input.storeName} 본사 연결`,
      endpoint: c.endpoint, organizationId: c.organizationId, audienceId: c.audienceId, clientCertificate: cert.certificatePem,
      clientKey: identity.privateKeyPem, clientCa: c.clientCaPem, storeIds: [r.store.id], roles: [r.account.role], expiresAt: cert.validTo,
      directory: { organizationId: c.organizationId, audienceId: c.audienceId, localStoreId: storeId,
        loginScopes: [{ storeId: r.store.id, displayName: r.store.displayName }] }, issuerFingerprints: c.issuerFingerprints };
    return { value, checked: validateConnectionPackage(value, { now: now() }) };
  }
  function installed(record, checked) {
    current(record); if (!present(filename)) return false;
    const loaded = loadHeadquartersConnection({ filename, storeId, now });
    if (loaded.code || !loaded.centralConfigured || loaded.credentials?.authorityConnection()?.destinationId !== checked.destinationId)
      fail('HQ_SELF_REGISTRATION_CONNECTION_EXISTS');
    return true;
  }
  async function install(record, result) {
    const { value, checked } = await connectionValue(record, result);
    if (installed(record, checked)) return result;
    const assertCurrent = () => { current(record); if (present(filename)) fail('HQ_SELF_REGISTRATION_CONNECTION_EXISTS'); };
    const context = registeredPcInstallationContext({ actor: { id: result.result.account.id, role: result.result.account.role, authenticated: true, storeId },
      binding: { actorId: result.result.account.id, storeId, requestId: record.requestId, requestHash: record.requestHash }, assertCurrent },
    { destinationId: checked.destinationId, organizationId: checked.organizationId,
      centralStoreId: result.result.store.id, clientFingerprint256: checked.clientFingerprint256 });
    let password = randomBytes(32).toString('base64url');
    try {
      const serialized = await encryptConnectionPackage(value, password); assertCurrent();
      const preview = await connectionSetup.handle({ action: 'connection.inspect', storeId, serialized, password }, context); assertCurrent();
      if (preview.replacing || preview.confirmationValue !== checked.confirmationValue) fail('HQ_SELF_REGISTRATION_CONNECTION_EXISTS');
      if (canonicalizeJson(await readRemote(record)) !== canonicalizeJson(result)) fail('HQ_SELF_REGISTRATION_RESPONSE_CHANGED');
      await connectionSetup.handle({ action: 'connection.apply', storeId, jobId: preview.jobId, confirmationValue: preview.confirmationValue, confirmed: true }, context);
      return result;
    } finally { password = ''; value.clientKey = ''; }
  }
  return { connectionValue, installed, install };
}
