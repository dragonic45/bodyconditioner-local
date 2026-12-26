import { createHash } from 'node:crypto';
import { createDirectoryCredentials } from "./offlineOnly.js";
import { centralSessionHoursValid } from '../../src/domain/centralSessionPolicy.js';
import { createCentralSocialLoginBridge } from './centralSocialLoginBridge.js';
import { AUTHORITY_PULL_SCHEMA } from '../headquarters/directoryAuthorityProjection.js';

const fail = code => { throw Object.assign(new Error(code), { code, statusCode: 409 }); };
const exact = (input, keys) => input && typeof input === 'object' && !Array.isArray(input)
  && Object.keys(input).sort().join() === [...keys].sort().join();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const assertOk = result => { if (result?.ok !== true) fail(result?.errorCode ?? 'HQ_AUTH_FORBIDDEN'); return result; };
const SOCIAL_ACTIONS = new Set(['providers', 'begin', 'status', 'finish', 'cancel', 'open-browser',
  'beginEmailLink', 'confirmEmailLink', 'resendEmailLink']);

// A paired phone owns its own central credential and OAuth operation. In
// particular, never reuse the PC's human-login credential or DPAPI session.
export function createMobileCentralLoginBridge({ realmId, sourceDeviceId, localStoreId, securityStore,
  getConnection, assertStaffAllowed = async () => {}, now = Date.now } = {}) {
  const devices = new Map();
  let closed = false;

  function scope(deviceId) {
    if (closed) fail('HQ_CENTRAL_SOCIAL_UNAVAILABLE');
    const mobile = securityStore.getDeviceAuthorizationBinding(deviceId);
    const source = securityStore.getDeviceAuthorizationBinding(sourceDeviceId);
    const connection = getConnection();
    const followed = securityStore.directoryAuthorityFollowState({ deviceId: sourceDeviceId, localStoreId });
    const centralStoreId = followed?.centralStoreId ?? (connection?.stores?.length === 1 ? connection.stores[0].id : null);
    if (!connection || !centralStoreId || mobile?.status !== 'active' || mobile.platform !== 'android'
      || mobile.storeId !== localStoreId || source?.status !== 'active'
      || !['pc', 'windows'].includes(source.platform) || source.storeId !== localStoreId
      || followed && (followed.organizationId !== connection.organizationId || followed.destinationId !== connection.destinationId)
      || !connection.stores?.some(store => store.id === centralStoreId)) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
    const binding = { mobile, source, organizationId: connection.organizationId,
      destinationId: connection.destinationId, centralStoreId };
    return { connection, centralStoreId, binding, hash: hash(binding) };
  }

  function stop(deviceId, cell, endSession = true) {
    cell.generation++;
    cell.currentOfflineId = null;
    cell.social.localCancel();
    cell.credentials.invalidate();
    if (endSession) securityStore.endMobileCentralSession({ deviceId });
  }

  function deviceCell(deviceId, selected) {
    let cell = devices.get(deviceId);
    if (cell && cell.scopeHash !== selected.hash) {
      stop(deviceId, cell); devices.delete(deviceId); cell = null;
    }
    if (cell) return cell;
    let saved = null, cancellation = 0;
    cell = { generation: 0, busy: false, currentOfflineId: null, scopeHash: selected.hash,
      credentials: createDirectoryCredentials({ client: selected.connection.client,
        organizationId: selected.connection.organizationId,
        loginScopes: selected.connection.stores.map(store => ({ storeId: store.id, displayName: store.name })), now }) };
    cell.social = createCentralSocialLoginBridge({ realmId, deviceId, now, getScope: () => scope(deviceId),
      getGeneration: () => cell.generation,
      cancellation: { read: () => cancellation, advance: () => ++cancellation },
      storage: { read: async () => saved === null ? null : structuredClone(saved),
        write: async (record, assertCurrent) => { assertCurrent(); saved = structuredClone(record); } } });
    devices.set(deviceId, cell);
    return cell;
  }

  return {
    async handle(body, requesterDeviceId, assertTransportCurrent = () => {}) {
      if (!exact(body, ['realmId', 'deviceId', 'action', 'input', 'syntheticDataOnly'])
        || body.realmId !== realmId || body.deviceId !== requesterDeviceId || body.syntheticDataOnly !== true
        || !['email', 'social', 'pc-current'].includes(body.action)) fail('HQ_AUTH_REQUEST_INVALID');
      const input = structuredClone(body.input);
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail('HQ_AUTH_REQUEST_INVALID');
      if (body.action === 'pc-current') {
        if (closed || !['status', 'adopt'].includes(input.action)
          || !exact(input, input.action === 'status' ? ['action'] : ['action', 'expectedRevision'])
          || input.action === 'adopt' && !/^[a-f0-9]{64}$/.test(input.expectedRevision ?? '')) fail('HQ_AUTH_REQUEST_INVALID');
        const device = securityStore.getDeviceAuthorizationBinding(requesterDeviceId);
        if (device?.status !== 'active' || device.platform !== 'android' || device.storeId !== localStoreId) fail('HQ_AUTH_FORBIDDEN');
        assertTransportCurrent();
        // A legacy phone can resume a cached actor on transport failure. Return a
        // successful empty status; registration never grants the PC's identity.
        if (input.action === 'status') return { available: true, current: null };
        fail('HQ_PC_CURRENT_SESSION_CHANGED');
      }
      if (body.action === 'social' && !SOCIAL_ACTIONS.has(input.action)) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
      if (body.action === 'email' && !['login', 'status', 'logout'].includes(input.action)) fail('HQ_AUTH_REQUEST_INVALID');
      if (body.action === 'email' && input.action === 'logout') {
        if (closed || !exact(input, ['action', 'offlineAuthorizationId'])) fail('HQ_AUTH_REQUEST_INVALID');
        const device = securityStore.getDeviceAuthorizationBinding(requesterDeviceId);
        if (device?.status !== 'active' || device.platform !== 'android' || device.storeId !== localStoreId) fail('HQ_AUTH_FORBIDDEN');
        assertTransportCurrent();
        assertOk(securityStore.endMobileCentralOfflineSession({ deviceId: requesterDeviceId, offlineAuthorizationId: input.offlineAuthorizationId }));
        const cell = devices.get(requesterDeviceId);
        // A delayed offline logout belongs to its original session. It cannot
        // fence a more recent login operation or clear another saved account.
        if (cell?.currentOfflineId === input.offlineAuthorizationId) stop(requesterDeviceId, cell, false);
        return { available: true, state: 'idle', authenticated: false };
      }
      const selected = scope(requesterDeviceId), cell = deviceCell(requesterDeviceId, selected);
      assertTransportCurrent();
      if (input.action === 'cancel') {
        if (!exact(input, ['action'])) fail('HQ_AUTH_REQUEST_INVALID');
        stop(requesterDeviceId, cell);
        return { available: true, state: 'cancelled', authenticated: false };
      }
      if (body.action === 'email' && input.action === 'status') {
        if (!exact(input, ['action'])) fail('HQ_AUTH_REQUEST_INVALID');
        return { available: true, authenticated: false, accounts: [] };
      }
      if (cell.busy) fail('HQ_AUTH_BUSY');
      if (body.action === 'email' && (!exact(input, ['action', 'email', 'password', 'centralSessionHours'])
        || !centralSessionHoursValid(input.centralSessionHours))) fail('HQ_AUTH_REQUEST_INVALID');
      if (input.action === 'login' || input.action === 'begin') {
        stop(requesterDeviceId, cell);
      }
      const generation = cell.generation;
      const assertCurrent = () => {
        assertTransportCurrent();
        if (closed || cell.generation !== generation || scope(requesterDeviceId).hash !== selected.hash) fail('HQ_DIRECTORY_SESSION_CHANGED');
      };
      const context = {
        local: { headquarters: false, centralStoreId: selected.centralStoreId }, assertCurrent,
        async establish({ account, expiresAt, staffInstallation }) {
          assertCurrent();
          // Enrollment and PIN changes remain a PC administrator workflow.
          if (staffInstallation) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
          const mapping = { destinationId: selected.connection.destinationId, deviceId: sourceDeviceId, localStoreId };
          try { securityStore.centralLoginMappingContext(mapping, account); }
          catch (error) {
            if (error?.code !== 'HQ_EMAIL_STAFF_LINK_REQUIRED') throw error;
            let snapshot;
            try {
              snapshot = await selected.connection.client.pullAuthority({ schema: AUTHORITY_PULL_SCHEMA,
                organizationId: selected.connection.organizationId, storeId: account.storeId, deviceId: sourceDeviceId });
            } catch (pullError) {
              if (pullError?.code === 'HQ_CONNECTION_FAILED') throw error;
              throw pullError;
            }
            assertCurrent();
            securityStore.recoverCentralLoginMapping({ ...mapping, account, snapshot, assertCurrent });
          }
          const login = assertOk(securityStore.authenticateCentralMobile({ account, expiresAt,
            destinationId: selected.connection.destinationId, sourceDeviceId,
            deviceId: requesterDeviceId, localStoreId }));
          try {
            await assertStaffAllowed(login.session.staffId); assertCurrent();
            const session = { sessionId: login.session.sessionId, token: login.session.token,
              deviceId: requesterDeviceId, storeId: localStoreId };
            const grants = assertOk(securityStore.issueSyncGrantPair(session));
            const offline = assertOk(securityStore.issueOfflineAuthorEntitlement(session));
            assertCurrent();
            const accountApproval = securityStore.approveSignedInMobileAccount?.({
              deviceId: requesterDeviceId, sessionId: login.session.sessionId,
            });
            cell.currentOfflineId = offline.offlineAuthorization.id;
            return { binding: { realmId, deviceId: requesterDeviceId, storeId: localStoreId,
              actorId: grants.requestGrant.staffId, authorizationId: grants.attributionGrant.authGrantId, generation },
              result: { ok: true, requestGrant: grants.requestGrant, attributionGrant: grants.attributionGrant,
                offlineAuthorization: offline.offlineAuthorization, centralSessionExpiresAt: new Date(expiresAt).toISOString(),
                ...(accountApproval ? { accountApproval } : {}), syntheticDataOnly: true } };
          } catch (error) {
            securityStore.endMobileCentralSession({ deviceId: requesterDeviceId, sessionId: login.session.sessionId });
            throw error;
          }
        },
      };
      cell.busy = true;
      try {
        let result;
        if (body.action === 'email') {
          cell.credentials.setSessionHours(input.centralSessionHours);
          result = await cell.credentials.loginEmail({ email: input.email, password: input.password }, context);
        } else {
          result = await cell.social.handle(input, { completeSession: (exchange, control) => {
            cell.credentials.setSessionHours(control.sessionHours);
            return cell.credentials.loginSocial(exchange, { ...context,
              assertCurrent: () => { assertCurrent(); control.assertCurrent(); } });
          } });
        }
        assertCurrent();
        // A mobile may select only a member of this already linked store. The
        // selected account's exact role/version is verified again on finish.
        if (result.accounts) result.accounts = result.accounts.filter(account => account.storeId === selected.centralStoreId
          && ['director', 'therapist'].includes(account.role));
        if (result.signupOptions) result.signupOptions = { ...result.signupOptions, newStore: false, joinStore: false };
        return result;
      } catch (error) {
        if (input.action === 'login' || input.action === 'finish') {
          cell.credentials.invalidate(); securityStore.endMobileCentralSession({ deviceId: requesterDeviceId });
        }
        throw error;
      } finally { cell.busy = false; if (input.password) input.password = ''; if (input.code) input.code = ''; }
    },
    close() {
      closed = true;
      for (const cell of devices.values()) {
        // Pending OAuth is cancelled, but an already issued phone login keeps
        // its fixed expiry over a normal PC restart.
        cell.generation++;
        cell.social.localCancel();
        cell.credentials.forgetForExit();
      }
      devices.clear();
    },
  };
}
