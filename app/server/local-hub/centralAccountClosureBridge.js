import { createHash } from 'node:crypto';
import { DIRECTORY_AUTH_SCHEMA, centralTokenValid, validateDirectoryAuthRequest } from '../../src/domain/headquartersAuthentication.js';
import { directoryId } from '../../src/domain/headquartersDirectory.js';
import { validatePcAccountClosureResult } from '../../src/domain/pcAccountLifecycle.js';
import { createCentralSocialLoginStorage } from './centralSocialLoginStorage.js';

const SCHEMA = 'BC-PC-ACCOUNT-CLOSURE-1';
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = suffix => { const code = `HQ_ACCOUNT_CLOSURE_${suffix}`; throw Object.assign(new Error(code), { code }); };

// This protected journal is separate from customer/work records and login
// resume storage. A retained token can only reach closure/status requests.
export function createCentralAccountClosureBridge({ directory, realmId, deviceId, getContext, getConnection, stopSession,
  storage = createCentralSocialLoginStorage({ directory, realmId, deviceId, purpose: 'account-closure' }), now = Date.now }) {
  let busy = false, prepared = null;
  const empty = () => ({ schema: SCHEMA, realmId, deviceId, records: [] });
  async function read() {
    const value = await storage.read(); if (value === null) return empty();
    if (!exact(value, ['schema', 'realmId', 'deviceId', 'records']) || value.schema !== SCHEMA || value.realmId !== realmId || value.deviceId !== deviceId
      || !Array.isArray(value.records) || value.records.length > 100 || new Set(value.records.map(r => r.operationId)).size !== value.records.length) fail('STORAGE_INVALID');
    for (const r of value.records) {
      if (!exact(r, ['operationId', 'organizationId', 'destinationId', 'staffId', 'accountId', 'request', 'prepared', 'result', 'notified', 'rejected', 'createdAt'])
        || ![r.operationId, r.organizationId, r.staffId, r.accountId].every(directoryId) || !/^[a-f0-9]{64}$/.test(r.destinationId)
        || typeof r.notified !== 'boolean' || typeof r.rejected !== 'boolean' || !Number.isSafeInteger(r.createdAt) || r.createdAt < 0
        || r.notified && !r.result && !r.rejected) fail('STORAGE_INVALID');
      validatePcAccountClosureResult(r.prepared);
      if (r.prepared.state !== 'prepared' || r.prepared.account.accountId !== r.accountId) fail('STORAGE_INVALID');
      if (r.result) {
        validatePcAccountClosureResult(r.result);
        if (r.result.state !== 'completed' || r.result.operationId !== r.operationId || r.result.account.accountId !== r.accountId
          || r.result.account.storeId !== r.prepared.account.storeId || r.result.account.role !== r.prepared.account.role || r.request !== null || r.rejected) fail('STORAGE_INVALID');
      } else if (!r.rejected) {
        validateDirectoryAuthRequest(r.request);
        if (r.request.action !== 'auth.account.close' || r.request.operationId !== r.operationId || r.request.organizationId !== r.organizationId
          || r.request.expectedAccountRevision !== r.prepared.account.revision || r.prepared.lastDirector && !r.request.lastDirectorAcknowledged) fail('STORAGE_INVALID');
      } else if (r.request !== null) fail('STORAGE_INVALID');
    }
    return value;
  }
  const contextKey = context => digest([context.organizationId, context.destinationId, context.staffId, context.accountId, context.sessionToken, context.binding]);
  function connection(record) {
    const value = getConnection();
    if (!value || value.organizationId !== record.organizationId || value.destinationId !== record.destinationId || typeof value.client?.authenticate !== 'function') fail('CHANGED');
    return value;
  }
  async function write(record, previous, guard = () => {}) {
    guard(); const all = await read(); guard();
    const index = all.records.findIndex(r => r.operationId === record.operationId);
    if (!same(index < 0 ? null : all.records[index], previous)) fail('CHANGED');
    if (index < 0) { if (all.records.length >= 100) fail('STORAGE_INVALID'); all.records.push(record); }
    else all.records[index] = record;
    if (Buffer.byteLength(JSON.stringify(all), 'utf8') > 160000) fail('STORAGE_INVALID');
    await storage.write(all, guard); guard();
  }
  const view = record => record.result ?? { schema: SCHEMA, state: record.rejected ? 'rejected' : 'pending', operationId: record.operationId,
    account: record.prepared.account, lastDirector: record.prepared.lastDirector, preservesBusinessRecords: true };
  async function remote(record, retry = false) {
    const selected = connection(record), request = retry ? structuredClone(record.request)
      : { schema: DIRECTORY_AUTH_SCHEMA, action: 'auth.account.status', organizationId: record.organizationId, sessionToken: record.request.sessionToken, operationId: record.operationId };
    try {
      const result = validatePcAccountClosureResult(await selected.client.authenticate(request));
      connection(record);
      if (result.state !== 'completed' || result.operationId !== record.operationId || result.account.accountId !== record.accountId
        || result.account.storeId !== record.prepared.account.storeId || result.account.role !== record.prepared.account.role) fail('RESPONSE_INVALID');
      const next = { ...record, request: null, result }; await write(next, record, () => connection(record)); return view(next);
    } catch (error) {
      if (!retry && error?.code === 'HQ_ACCOUNT_CLOSURE_NOT_FOUND') return view(record);
      // The server persists this rejection under the same PC/token/operation
      // and prevents any delayed close from committing. NOT_FOUND, expired
      // auth and ordinary validation errors alone cannot prove non-acceptance.
      if (error?.code === 'HQ_ACCOUNT_CLOSURE_NOT_ACCEPTED') {
        const next = { ...record, request: null, rejected: true }; await write(next, record, () => connection(record)); return view(next);
      }
      throw error;
    } finally { if (request) request.sessionToken = ''; }
  }
  return {
    async assertStaffAllowed(staffId) {
      if (typeof staffId !== 'string' || !staffId) fail('INPUT_INVALID');
      if ((await read()).records.some(r => r.staffId === staffId && !r.rejected)) fail('LOGIN_STOPPED');
    },
    async handle(input) {
      const keys = { prepare: [], close: ['operationId', 'expectedAccountRevision', 'confirmed', 'lastDirectorAcknowledged'],
        status: Object.hasOwn(input ?? {}, 'operationId') ? ['operationId'] : [], retry: ['operationId'], acknowledge: ['operationId'] }[input?.action];
      if (!keys || !exact(input, ['action', ...keys]) || Object.hasOwn(input, 'operationId') && !directoryId(input.operationId)) fail('INPUT_INVALID');
      if (busy) fail('BUSY'); busy = true;
      try {
        if (input.action === 'prepare') {
          const context = await getContext();
          if (!context || !centralTokenValid(context.sessionToken) || ![context.organizationId, context.staffId, context.accountId].every(directoryId)) fail('FORBIDDEN');
          context.assertCurrent();
          const request = { schema: DIRECTORY_AUTH_SCHEMA, action: 'auth.account.prepare', organizationId: context.organizationId, sessionToken: context.sessionToken };
          let result; try { result = validatePcAccountClosureResult(await context.client.authenticate(request)); } finally { request.sessionToken = ''; }
          context.assertCurrent();
          if (result.state !== 'prepared' || result.account.accountId !== context.accountId) fail('CHANGED');
          prepared = { key: contextKey(context), result }; return result;
        }
        const all = await read();
        let record = input.operationId ? all.records.find(r => r.operationId === input.operationId) : [...all.records].reverse().find(r => !r.notified);
        if (input.action === 'close' && !record) {
          const context = await getContext(); context.assertCurrent();
          if (!prepared || prepared.key !== contextKey(context) || prepared.result.account.revision !== input.expectedAccountRevision) fail('CHANGED');
          if (prepared.result.lastDirector && input.lastDirectorAcknowledged !== true) fail('LAST_DIRECTOR_ACK_REQUIRED');
          const { action: _, ...fields } = input;
          const request = structuredClone(validateDirectoryAuthRequest({ schema: DIRECTORY_AUTH_SCHEMA, action: 'auth.account.close', organizationId: context.organizationId,
            sessionToken: context.sessionToken, ...fields }));
          record = { operationId: input.operationId, organizationId: context.organizationId, destinationId: context.destinationId,
            staffId: context.staffId, accountId: context.accountId, request, prepared: prepared.result, result: null, notified: false, rejected: false, createdAt: now() };
          await write(record, null, context.assertCurrent);
          // A persisted confirmed request owns the closure even if the browser
          // disappears. Clear only this captured local session, never a later one.
          context.assertCurrent(); await stopSession(context); prepared = null;
          return remote(record, true);
        }
        if (!record) return { schema: SCHEMA, state: 'idle' };
        connection(record);
        if (input.action === 'acknowledge') {
          if (!record.result && !record.rejected) fail('INPUT_INVALID');
          await write({ ...record, notified: true }, record, () => connection(record)); return { schema: SCHEMA, state: 'idle' };
        }
        if (record.result || record.rejected) return view(record);
        if (input.action === 'close' && (!same(record.request.operationId, input.operationId) || record.request.expectedAccountRevision !== input.expectedAccountRevision
          || record.request.confirmed !== input.confirmed || record.request.lastDirectorAcknowledged !== input.lastDirectorAcknowledged)) fail('INPUT_INVALID');
        return remote(record, input.action === 'close' || input.action === 'retry');
      } finally { busy = false; }
    },
  };
}
