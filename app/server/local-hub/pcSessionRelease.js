import { createHash } from 'node:crypto';
import { DIRECTORY_AUTH_SCHEMA } from '../../src/domain/headquartersAuthentication.js';
import { createPcEmailSessionStore } from './pcEmailSessionStore.js';

// Only the native PC's single encrypted current record is eligible. Never enumerate
// credentials on the peer (phones and temporary logins can share its certificate).
export function createPcSessionRelease({ realmId, deviceId, storeId, securityStore, protection,
  now, getConnection, getEpoch }) {
  const storage = securityStore.pcEmailSessionStorage;
  let held = null, last = null;
  function scope(row, connection, account) {
    const device = securityStore.getDeviceAuthorizationBinding(deviceId);
    const staff = securityStore.getStaffSecurityState(row.staffId);
    const link = securityStore.directoryAuthorityFollowState?.({ deviceId, localStoreId: storeId });
    const central = link?.centralStoreId ?? (connection?.storeIds?.length === 1 ? connection.storeIds[0] : null);
    if (!central || !connection.storeIds.includes(central) || !connection.organizationId
      || connection.organizationId !== row.organizationId || connection.destinationId !== row.destinationId
      || link && (link.destinationId !== connection.destinationId || link.organizationId !== connection.organizationId)
      || !['director', 'therapist'].includes(staff?.role) || staff.employmentState !== 'active'
      || staff.authVersion !== row.localAuthVersion || staff.staffId !== row.staffId
      || device?.deviceId !== deviceId || device.realmId !== realmId || device.storeId !== storeId
      || !['pc','windows'].includes(device.platform) || device.status !== 'active'
      || !device.publicKeyFingerprint || !device.authorityInstanceId
      || !Number.isSafeInteger(device.grantEpoch) || device.grantEpoch < 1
      || account && (account.storeId !== central || account.role !== staff.role)) return null;
    if (account) {
      const mapped = securityStore.centralLoginMappingContext(
        { deviceId, localStoreId: storeId, destinationId: row.destinationId }, account);
      if (mapped.staffId !== row.staffId || mapped.authVersion !== row.localAuthVersion) return null;
    }
    return createHash('sha256').update(JSON.stringify(['pc-login-v1', realmId, deviceId, storeId, central,
      device.publicKeyFingerprint, device.authorityInstanceId, device.grantEpoch, staff.role, staff.staffId,
      staff.authVersion, row.organizationId, row.destinationId, row.accountId, row.authorizationVersion,
      row.sessionToken, row.expiresAt])).digest('hex');
  }
  function stamp(row) {
    try { return { ...row, pcLoginScope: scope(row, getConnection()) }; }
    catch { return row; } // Missing scope disables disposal, not login.
  }
  // Hold ciphertext only across failed attempts on this process. No resume or
  // renderer entry point reads it. A new protected login consumes this snapshot.
  function capture() {
    try {
      const ciphertext = storage?.read();
      if (ciphertext) held = ciphertext;
      return ciphertext;
    } catch { held = null; return null; }
  }
  function take() { const encrypted = held; held = null; return encrypted; }
  async function release(encrypted, replacement, active) {
    const epoch = getEpoch();
    const connection = getConnection();
    if (!connection || !encrypted) return 'unverified';
    const saved = await createPcEmailSessionStore({ realmId, deviceId, now, ...protection,
      storage: { read: () => encrypted, clear() {} } }).load(() => {});
    const current = () => {
      const target = getConnection();
      return epoch === getEpoch() && target?.client === connection.client
        && !!saved?.pcLoginScope && saved.expiresAt > now() && scope(saved, target) === saved.pcLoginScope;
    };
    if (!current()) return 'unverified';
    if (replacement) {
      if (!replacement.pcLoginScope || replacement.sessionToken === saved.sessionToken
        || ['staffId','localAuthVersion','accountId','authorizationVersion','organizationId','destinationId']
          .some(key => replacement[key] !== saved[key])
        || replacement.expiresAt <= now() || scope(replacement, connection) !== replacement.pcLoginScope) return 'unverified';
    } else if (active && (active.sessionToken !== saved.sessionToken || active.account?.id !== saved.accountId
      || active.account.authorizationVersion !== saved.authorizationVersion || active.localBinding.actorId !== saved.staffId
      || active.expiresAt !== saved.expiresAt || active.client !== connection.client
      || scope(saved, connection, active.account) !== saved.pcLoginScope)) return 'unverified';
    const send = action => connection.client.authenticate({ schema: DIRECTORY_AUTH_SCHEMA,
      organizationId: saved.organizationId, action, sessionToken: saved.sessionToken });
    // A saved login is rechecked by the signed endpoint. This issues no new
    // token and does not install any returned account as the active user.
    if (!active) {
      const check = await send('auth.resume');
      if (!current() || check?.sessionToken !== saved.sessionToken || check.expiresAt !== saved.expiresAt
        || check.organizationId !== saved.organizationId || check.account?.organizationId !== saved.organizationId
        || check.account.id !== saved.accountId || check.account.authorizationVersion !== saved.authorizationVersion
        || scope(saved, connection, check.account) !== saved.pcLoginScope || check.account.employmentState !== 'active'
        || check.account.identityState !== 'ready' || !['director', 'therapist'].includes(check.account.role)) return 'unverified';
    }
    try {
      if ((await send('auth.logout'))?.signedOut === true) return 'confirmed';
    } catch { /* A lost acknowledgement may already have committed. Never replay. */ }
    if (!current()) return 'unconfirmed';
    try { await send('auth.resume'); }
    catch (error) { if (error?.code === 'HQ_AUTH_LOGIN_REQUIRED') return 'not-resumable'; }
    return 'unconfirmed';
  }
  return {
    stamp, capture, take,
    status() { return last && last.epoch === getEpoch() ? { pcSessionRelease: last.outcome } : {}; },
    async confirm(encrypted, { replacement = null, active = null } = {}) {
      if (!encrypted) return {};
      const entry = last = { epoch: getEpoch(), outcome: 'unconfirmed' };
      const result = release(encrypted, replacement, active).catch(() => 'unconfirmed');
      result.then(outcome => { entry.outcome = outcome; });
      // The signed transport owns the request deadline. Do not abort a sent
      // mutation or prolong a local logout while its receipt is outstanding.
      let timer;
      try {
        const outcome = await Promise.race([result, new Promise(resolve => {
          timer = setTimeout(() => resolve('unconfirmed'), 1500);
        })]);
        return { pcSessionRelease: outcome };
      } finally { clearTimeout(timer); }
    },
  };
}
