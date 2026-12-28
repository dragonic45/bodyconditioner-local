import { randomBytes } from 'node:crypto';
import { exchangeAssignedCharts } from './assignedChartExport.js';

const SHIFT_MS = 8 * 60 * 60_000;
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 160
  && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const uniqueId = value => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value);
const baseKeys = ['contractVersion', 'realmId', 'storeId', 'deviceId', 'action', 'sessionId',
  'syntheticDataOnly', 'realCustomerDataAllowed'];
function fail(code = 'FIELD_ACCESS_DENIED', statusCode = 403) {
  throw Object.assign(new Error(code), { code, statusCode });
}

function requiredStaff(securityStore, storeId, input) {
  // A name is convenient on a shared tablet, but it is never enough to identify
  // two people with the same name. The device does not receive the roster.
  const matches = securityStore.listStaffDirectory().filter(row => row.storeId === storeId
    && !row.deletedAt && row.employmentState === 'active' && [row.id, row.displayName].includes(input));
  const row = matches[0];
  if (matches.length !== 1 || !id(row.id) || !id(row.displayName) || !['director', 'therapist'].includes(row.role)
    || !Number.isSafeInteger(row.authVersion) || row.authVersion < 1) fail('FIELD_LOGIN_FAILED', 401);
  return row;
}

// A signed, registered LAN device and an independent employee login are both
// required. The general request grant stays on the PC. The short-lived opaque
// ticket is valid only on this listener for the explicitly listed operations.
export function createStaffFieldAccess({ hub, securityStore, now = Date.now, isIdle, localAssigned = false }) {
  const fieldVersion = localAssigned ? 2 : 1;
  const policy = Object.freeze({syntheticDataOnly: !localAssigned, realCustomerDataAllowed: localAssigned});
  const sessions = new Map();
  const pending = new Map();
  let closed = false;

  function registration(body, expected) {
    const device = securityStore.getDeviceAuthorizationBinding(body.deviceId);
    if (closed || !device || device.customerOnly || device.status !== 'active' || device.deviceId !== body.deviceId ||
      device.realmId !== hub.realmId || device.storeId !== body.storeId ||
      !['android', 'foldable'].includes(device.platform) || !id(device.authorityInstanceId) ||
      !Number.isSafeInteger(device.grantEpoch) || (expected &&
        (device.grantEpoch !== expected.grantEpoch || device.authorityInstanceId !== expected.authorityInstanceId))) fail();
    if (isIdle(device) !== true) fail('FIELD_BUSY', 409);
    return device;
  }

  function membershipFor(bound, authGrantId) {
    try {
      const result = securityStore.fieldMembership({ authGrantId, deviceId: bound.deviceId,
        localStoreId: bound.storeId, sessionId: bound.sessionId });
      if (/^[a-f0-9]{64}$/.test(result)) return result;
    } catch { /* No active central mapping or this PC cannot currently attest it. */ }
    fail('FIELD_MEMBER_MISMATCH',403);
  }

  async function open(body, device, remote, provision) {
    const { deviceId, storeId, realmId, sessionId } = body;
    if (pending.has(deviceId)) fail('FIELD_BUSY', 409);
    if (!id(body.staffId) || typeof body.pin !== 'string' || !/^\d{6}$/.test(body.pin)) fail('FIELD_LOGIN_FAILED', 401);
    const attempt = {};
    pending.set(deviceId, attempt);
    try {
      const { id: staffId, displayName, role, authVersion } = requiredStaff(securityStore, storeId, body.staffId);
      const enrolled = () => securityStore.localFieldEnrollment?.(device, { id:staffId, role, authVersion }) === true;
      if (remote && !enrolled()) fail('FIELD_LOGIN_FAILED',401);
      const result = await securityStore.authenticateStaff({ deviceId, staffId, pin: body.pin });
      if (result?.errorCode === 'PIN_LOCKED') fail('PIN_LOCKED', 429);
      const login = result?.session;
      if (!result?.ok || login?.staffId !== staffId || login.deviceId !== deviceId || login.role !== role) {
        fail('FIELD_LOGIN_FAILED', 401);
      }
      if (pending.get(deviceId) !== attempt) fail();
      registration(body, device);
      const current = requiredStaff(securityStore, storeId, body.staffId);
      if (current.id !== staffId || current.authVersion !== authVersion || current.role !== role || (remote && !enrolled())) fail();
      const issued = securityStore.issueAuthGrant({ sessionId: login.sessionId, token: login.token,
        storeId, deviceId, kind: 'request', expiresInMs: SHIFT_MS });
      const grant = issued?.authGrant;
      const at = +now();
      if (!issued?.ok || grant?.kind !== 'request' || grant.role !== role || grant.staffId !== staffId
        || grant.realmId !== realmId || grant.storeId !== storeId || grant.deviceId !== deviceId
        || grant.grantEpoch !== device.grantEpoch || !(Date.parse(grant.issuedAt) <= at && at < Date.parse(grant.expiresAt))) fail();
      const bound = { realmId, storeId, deviceId, sessionId, staffId, displayName, role, authVersion,
        authorityInstanceId: device.authorityInstanceId, issuedAt: grant.issuedAt, expiresAt: grant.expiresAt };
      if (body.member === true) bound.membership = membershipFor(bound,grant.authGrantId);
      const ticket = randomBytes(32).toString('base64url');
      if (provision && securityStore.localFieldEnrollment?.(device, current, { enroll:true }) !== true) fail();
      sessions.set(deviceId, { ...bound, grantEpoch: device.grantEpoch, requestId: grant.authGrantId, ticket });
      return { ...bound, ok: true, fieldVersion, ticket, ...policy };
    } finally { if (pending.get(deviceId) === attempt) pending.delete(deviceId); }
  }

  async function exchange(body, state, remote) {
    const { realmId, storeId, deviceId, request } = body;
    if (!state || state.ticket !== body.ticket || state.sessionId !== body.sessionId ||
        state.realmId !== realmId || state.storeId !== storeId || pending.has(deviceId)) fail('ASSIGNED_CHART_DENIED');
    if (!['assigned-charts-v1', 'assigned-preview-v1', 'assigned-import-v1'].includes(request?.scope)) fail('INVALID_ASSIGNED_REQUEST', 400);
    function assertFieldCurrent() {
      if (sessions.get(deviceId) !== state || pending.has(deviceId)) fail();
      const device = registration(body, state);
      const member = requiredStaff(securityStore, storeId, state.staffId);
      if (remote && securityStore.localFieldEnrollment?.(device,member) !== true) fail();
      if (state.authVersion !== member.authVersion || state.role !== member.role ||
        !(Date.parse(state.issuedAt) <= +now() && +now() < Date.parse(state.expiresAt))) fail();
      const grant = securityStore.verifyAuthGrant({ authGrantId: state.requestId, deviceId, staffId: state.staffId, storeId });
      if (!grant?.ok) fail();
      if (state.membership && membershipFor(state,state.requestId) !== state.membership) fail();
      return grant;
    }
    try {
      const grant = assertFieldCurrent();
      return await exchangeAssignedCharts({ hub, securityStore, grant, now, allowAssignedImport:true, assertFieldCurrent, localAssigned, body: {
        contractVersion: fieldVersion, realmId, storeId, deviceId, request, requestActorId: state.staffId,
        requestAuthGrantId: state.requestId, ...policy,
      } });
    } catch (error) {
      if (['RESPONSE_TOO_LARGE', 'INVALID_ASSIGNED_REQUEST', 'INVALID_ASSIGNED_DRAWING',
        'ASSIGNED_IMPORT_TOO_LARGE', 'ASSIGNED_IMPORT_CONFLICT',
        'ASSIGNED_IMPORT_UNCONFIRMED'].includes(error?.code)) throw error;
      if (sessions.get(deviceId) === state) sessions.delete(deviceId);
      if (error?.code === 'FIELD_BUSY') throw error;
      fail('ASSIGNED_CHART_DENIED');
    }
  }

  return {
    async handle(body, signedDeviceId, {remote = false, provision = false} = {}) {
      if ((remote || provision) && (!localAssigned || (remote && provision))) fail();
      if (!body || closed || hub.boundary?.syntheticDataOnly !== true || !id(body.realmId)
        || body.realmId !== hub.realmId || body.realmId !== securityStore.realmId
        || body.contractVersion !== fieldVersion || body.syntheticDataOnly !== policy.syntheticDataOnly
        || body.realCustomerDataAllowed !== policy.realCustomerDataAllowed || (localAssigned && Object.hasOwn(body, 'member'))
        || !id(body.storeId) || !id(body.deviceId) || body.deviceId !== signedDeviceId || !uniqueId(body.sessionId)
        || !['open','exchange'].includes(body.action)) fail();
      const opening = body.action === 'open';
      const keys = baseKeys.concat(opening ? ['staffId', 'pin'] : ['ticket', 'request']);
      if (opening && body.member === true) keys.push('member');
      if (Object.keys(body).length !== keys.length || !keys.every(key => Object.hasOwn(body, key))) fail();
      for (const [key, row] of sessions) if (Date.parse(row.expiresAt) <= +now()) sessions.delete(key);
      if (opening) return open(body, registration(body), remote, provision);
      return exchange(body, sessions.get(body.deviceId), remote);
    },
    endDevice(deviceId) {
      pending.delete(deviceId);
      sessions.delete(deviceId);
    },
    close() { closed = true; pending.clear(); sessions.clear(); },
  };
}
