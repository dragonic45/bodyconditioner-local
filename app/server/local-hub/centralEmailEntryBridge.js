import { createHash, randomBytes, sign } from 'node:crypto';
import { validatePcSignupConsent } from '../../src/domain/pcAccountLifecycle.js';
import { closeSync, fsyncSync, lstatSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { canonicalizeJson } from '../../src/domain/deviceSync.js';
import { directoryId, directoryName, directoryLogin } from '../../src/domain/headquartersDirectory.js';
import { centralPasswordValid } from '../../src/domain/headquartersAuthentication.js';
import { CENTRAL_EMAIL_ENTRY_SCHEMA, validateCentralEmailEntryRequest } from "./offlineOnly.js";
import { recoveryEmailAddress } from "./offlineOnly.js";
import { directorySourceKeyFingerprint } from "./offlineOnly.js";
import { validateSignedPcEndpoint } from '../headquarters/connectionPackage.js';
import { inspectEmployeeBackupPrivatePath, openEmployeeBackupExactFile } from '../headquarters/employeeBackupPrivateStorage.js';
import { checkedResult, readStoreSelfRegistrationConfig } from './storeSelfRegistrationBridge.js';
import { createNewStorePcInstallation } from './newStorePcInstallation.js';
import { DESKTOP_SIGNED_PC_PUBLIC_PREFIX } from './desktopSignedPcRoutes.js';
import { createCentralEmailEntryStorage } from './centralEmailEntryStorage.js';

export const CENTRAL_EMAIL_CONFIG = 'central-email-entry.config.json';
const CONFIG_SCHEMA = 'BC-CENTRAL-EMAIL-CONFIG-1', LOCAL_SCHEMA = 'BC-LOCAL-CENTRAL-EMAIL-ENTRY-1';
const fail = suffix => { const code = suffix.startsWith('HQ_') ? suffix : `HQ_CENTRAL_EMAIL_${suffix}`; throw Object.assign(new Error(code), { code, statusCode: 409 }); };
const safeCode = code => /^HQ_(?:CENTRAL_EMAIL|SELF_REGISTRATION|PC_CERTIFICATE|LOCAL_PC_KEY|CONNECTION|DIRECTORY|AUTH)_[A-Z0-9_]{1,96}$/.test(code ?? '') ? code : 'HQ_CENTRAL_EMAIL_UNCONFIRMED';
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const hash = v => createHash('sha256').update(canonicalizeJson(v)).digest('hex');
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const present = path => { try { lstatSync(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
export const readCentralEmailConfig = (directory, options = {}) => readStoreSelfRegistrationConfig(directory, { ...options, filename: CENTRAL_EMAIL_CONFIG, schema: CONFIG_SCHEMA });

export async function exchangeCentralEmail(endpoint, body, { fetchImpl = globalThis.fetch,
  timeoutMs = ['status', 'signup', 'connect', 'recover'].includes(body?.action) ? 60000 : 30000 } = {}) {
  const origin = validateSignedPcEndpoint(endpoint);
  // Enrollment/receipt reads include current account and PC checks. Observe
  // their one in-flight request; a lost response must never resubmit a write.
  if (typeof fetchImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) fail('CONFIGURATION_REQUIRED');
  const controller = new AbortController(); let timer, reader;
  const work = (async () => {
    const response = await fetchImpl(`${origin}${DESKTOP_SIGNED_PC_PUBLIC_PREFIX}/hq/v1/email-account`, {
      method: 'POST', redirect: 'error', signal: controller.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body }),
    });
    if (controller.signal.aborted) fail('UNCONFIRMED');
    reader = response.body?.getReader(); if (!reader) fail('RESPONSE_INVALID');
    let size = 0; const chunks = [];
    for (;;) { const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 131072) fail('RESPONSE_INVALID'); chunks.push(value); }
    if (controller.signal.aborted) fail('UNCONFIRMED');
    let data; try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { fail('RESPONSE_INVALID'); }
    if (!response.ok || data?.ok !== true || !Object.hasOwn(data, 'data')) fail(safeCode(data?.code));
    return data.data;
  })();
  try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => {
    controller.abort(); Promise.resolve(reader?.cancel()).catch(() => {}); reject(Object.assign(new Error('unconfirmed'), { code: 'HQ_CENTRAL_EMAIL_UNCONFIRMED' }));
  }, timeoutMs); })]); }
  catch (error) { controller.abort(); Promise.resolve(reader?.cancel()).catch(() => {}); fail(safeCode(error?.code)); }
  finally { clearTimeout(timer); }
}

// Passwords, OTPs and connection keys never enter durable records or renderer
// responses. The immutable signed request is saved before its first send.
export function createCentralEmailEntryBridge({ directory, identity, securityStore, storeId, connectionSetup,
  assertNewStore = () => {}, assertAvailable = () => {}, now = Date.now, getGeneration = () => 0, isRestartRequired = () => false,
  loadConfig = () => readCentralEmailConfig(directory), exchange = exchangeCentralEmail,
  requestStorage = createCentralEmailEntryStorage(directory) } = {}) {
  const root = resolve(directory), custody = requestStorage.directory, filename = join(custody, 'current.json');
  let busy = false, generation = null;
  const config = () => { const c = loadConfig(); if (c?.enabled !== true) fail('UNAVAILABLE'); return c; };
  const source = () => {
    assertAvailable(); if (generation !== null && generation !== getGeneration()) fail('SOURCE_CHANGED');
    const device = securityStore.getDeviceAuthorizationBinding(identity.deviceId);
    if (!device || device.status !== 'active' || device.platform !== 'pc' || device.storeId !== storeId || device.realmId !== securityStore.realmId
      || device.publicKeyFingerprint !== directorySourceKeyFingerprint(identity.publicKeyPem)) fail('SOURCE_CHANGED');
    return { realmId: device.realmId, localStoreId: storeId, authorityInstanceId: device.authorityInstanceId,
      deviceId: identity.deviceId, grantEpoch: device.grantEpoch, publicKeyPem: identity.publicKeyPem, localStaffId: null };
  };
  const signed = body => ({ ...body, signature: sign('sha256', Buffer.from(canonicalizeJson(body)), { key: identity.privateKeyPem, dsaEncoding: 'ieee-p1363' }).toString('base64url') });
  function read() {
    requestStorage.assertCurrent();
    const journal = requestStorage.journal;
    if (!journal && !present(filename)) return null;
    const file = journal ? null : openEmployeeBackupExactFile(filename, { maxBytes: 24576 });
    try {
      const v = journal ? journal.read('email-entry') : JSON.parse(file.read().toString('utf8'));
      if (journal && v === null) return null;
      file?.assertCurrent();
      if (!exact(v, ['schema', 'requestId', 'requestHash', 'configHash', 'begin', 'terminal']) || v.schema !== LOCAL_SCHEMA
        || !/^EMAIL-[a-f0-9]{48}$/.test(v.requestId) || v.begin?.operationId !== v.requestId || v.begin.action !== 'begin'
        || hash(v.begin) !== v.requestHash || !/^[a-f0-9]{64}$/.test(v.configHash) || ![null, 'cancelled', 'completed', 'not_started'].includes(v.terminal)) fail('LOCAL_INVALID');
      validateCentralEmailEntryRequest(signed(v.begin)); return v;
    } catch { fail('LOCAL_INVALID'); } finally { file?.close(); }
  }
  async function write(v, immutable = false, restore = false) {
    await requestStorage.prepare();
    if (requestStorage.journal) {
      return requestStorage.journal.write('email-entry', v, { first: immutable, restore, guard: () => {
        if (hash(config()) !== v.configHash || !same(source(), v.begin.source)) fail('SOURCE_CHANGED');
      } });
    }
    const parent = inspectEmployeeBackupPrivatePath(custody, { directory: true }); parent.assertCurrent();
    const path = immutable ? join(custody, `${v.requestId}.json`) : filename;
    const staging = join(custody, `write-${randomBytes(16).toString('hex')}.tmp`), fd = openSync(staging, 'wx', 0o600);
    try { writeFileSync(fd, JSON.stringify(v)); fsyncSync(fd); } finally { closeSync(fd); }
    parent.assertCurrent(); if (immutable && present(path)) fail('LOCAL_CHANGED'); renameSync(staging, path);
  }
  const receipt = record => record?.begin.purpose === 'signup' ? securityStore.storeSelfRegistrationReceipt({ requestId: record.requestId, requestHash: record.requestHash }) : null;
  function current(record) {
    const c = config(); if (hash(c) !== record.configHash || !same(source(), record.begin.source)) fail('SOURCE_CHANGED');
    const latest = read(); if (!latest || latest.requestHash !== record.requestHash || latest.terminal === 'cancelled' || latest.terminal === 'not_started') fail('LOCAL_CHANGED');
    if (record.begin.purpose === 'signup' && !receipt(record)) {
      if (!securityStore.getFirstOwnerStatus().available) fail('NEW_PC_REQUIRED'); assertNewStore();
    }
    return c;
  }
  async function remote(record, action, fields = {}) {
    const c = current(record), body = action === 'begin' ? record.begin : { schema: CENTRAL_EMAIL_ENTRY_SCHEMA,
      organizationId: c.organizationId, audienceId: c.audienceId, operationId: record.requestId, action, ...fields };
    validateCentralEmailEntryRequest(signed(body));
    try { const result = await exchange(c.endpoint, signed(body)); current(record); return result; }
    finally { for (const field of ['password', 'newPassword', 'code']) if (Object.hasOwn(body, field)) body[field] = ''; }
  }
  function normalizeSignup(record, response) {
    const c = current(record), r = response.result;
    if (r?.schema !== 'BC-CENTRAL-EMAIL-SIGNUP-1' || r.operationId !== record.requestId || r.emailVerified !== true
      || !Number.isSafeInteger(r.emailRevision) || r.emailRevision < 1) fail('RESPONSE_INVALID');
    return checkedResult({ schema: 'BC-HQ-STORE-SELF-REGISTRATION-RESULT-1', requestId: record.requestId,
      requestHash: record.requestHash, state: 'registered', result: { ...r, organizationId: c.organizationId, audienceId: c.audienceId, accountRegistered: true },
      pcConnection: response.pcConnection }, record);
  }
  const installer = createNewStorePcInstallation({ directory: root, identity, storeId, connectionSetup, current, now,
    readRemote: async record => normalizeSignup(record, await remote(record, 'status')) });
  function checkedVerification(value, record) {
    if (!exact(value, ['operationId', 'maskedEmail', 'state', 'expiresAt', 'retryAt']) || value.operationId !== record.requestId
      || typeof value.maskedEmail !== 'string' || value.maskedEmail.length > 320
      || !['sending', 'sent', 'verified', 'consumed', 'failed', 'superseded', 'exhausted', 'expired', 'cancelled'].includes(value.state)
      || !Number.isSafeInteger(value.expiresAt) || !Number.isSafeInteger(value.retryAt)) fail('RESPONSE_INVALID'); return value;
  }
  function checkedStatus(status, record) {
    const v = checkedVerification(status?.verification, record), r = status.result;
    if (!r) return v;
    if (r.operationId !== record.requestId) fail('RESPONSE_INVALID');
    if (record.begin.purpose === 'signup') {
      if (v.state !== 'consumed') fail('RESPONSE_INVALID');
    } else if (r.schema === 'BC-CENTRAL-EMAIL-ACCOUNTS-1') {
      if (!exact(r, ['schema', 'operationId', 'accounts']) || !Array.isArray(r.accounts)
        || !(record.begin.purpose === 'find' && v.state === 'consumed' || record.begin.purpose === 'recover' && v.state === 'verified')) fail('RESPONSE_INVALID');
      for (const a of r.accounts) if (!exact(a, ['accountId', 'loginName', 'displayName', 'role', 'storeId', 'storeName', 'authorizationVersion', 'emailRevision'])
        || !directoryId(a.accountId) || !directoryLogin(a.loginName) || !directoryName(a.displayName) || !directoryName(a.storeName)
        || !(a.role === 'hq' && a.storeId === null || a.role === 'director' && directoryId(a.storeId))
        || !Number.isSafeInteger(a.authorizationVersion) || a.authorizationVersion < 1 || !Number.isSafeInteger(a.emailRevision) || a.emailRevision < 1) fail('RESPONSE_INVALID');
      if (new Set(r.accounts.map(a => a.accountId)).size !== r.accounts.length) fail('RESPONSE_INVALID');
    } else if (r.schema === 'BC-CENTRAL-EMAIL-RECOVERY-1') {
      if (!exact(r, ['schema', 'operationId', 'accountId', 'emailRevision', 'credentialVersion', 'authorizationVersion'])
        || record.begin.purpose !== 'recover' || v.state !== 'consumed' || !directoryId(r.accountId)
        || ['emailRevision', 'credentialVersion', 'authorizationVersion'].some(k => !Number.isSafeInteger(r[k]) || r[k] < 1)) fail('RESPONSE_INVALID');
    } else fail('RESPONSE_INVALID');
    return v;
  }
  async function view(record, status) {
    const verification = checkedStatus(status, record);
    const dto = { available: true, purpose: record.begin.purpose, input: record.begin.input, email: record.begin.email,
      requestId: record.requestId, verification, state: verification.state, result: null, pcConnected: false, localPinConfigured: false };
    if (record.begin.purpose !== 'signup') {
      if (status.result) dto.result = status.result; return dto;
    }
    if (!status.result) return dto;
    const result = normalizeSignup(record, status); dto.result = { account: result.result.account, store: result.result.store };
    dto.state = 'connection_pending';
    if (result.pcConnection.state !== 'connected') { dto.code = result.pcConnection.code; return dto; }
    const { checked } = await installer.connectionValue(record, result);
    if (!installer.installed(record, checked)) return dto;
    const saved = receipt(record); if (saved && (saved.accountId !== result.result.account.id || saved.destinationId !== checked.destinationId)) fail('LOCAL_CHANGED');
    return { ...dto, state: saved ? 'completed' : 'pin_required', pcConnected: true, localPinConfigured: !!saved, restartRequired: isRestartRequired() };
  }
  const status = async record => {
    const result = await remote(record, 'status');
    const verification = checkedStatus(result, record);
    if (verification.state === 'cancelled') await write({ ...record, terminal: 'cancelled' });
    else if (verification.state === 'consumed' && result.result && (record.begin.purpose !== 'signup' || receipt(record)))
      await write({ ...record, terminal: 'completed' });
    return view(record, result);
  };
  return {
    availability() {
      try { const record = read(); return { enabled: loadConfig()?.enabled === true,
        pending: !!record && record.begin.purpose === 'signup' && !record.terminal && !receipt(record) }; }
      catch (e) { return { enabled: false, pending: requestStorage.failClosed === true || present(filename), code: safeCode(e.code) }; }
    },
    assertNoPending() { if (busy || this.availability().pending) fail('IN_PROGRESS'); },
    async handle(input) {
      const fields = { status: [], begin: ['purpose', 'email', 'input', 'confirmed'], confirm: ['code'], signup: ['password', ...(Object.hasOwn(input ?? {}, 'consent') ? ['consent'] : [])], connect: [],
        cancel: ['confirmed'], resend: ['requestId', 'confirmed'], find: [], recoveryOptions: [], recover: ['accountId', 'expectedEmailRevision', 'expectedAuthorizationVersion', 'newPassword'], 'set-pin': ['pin'] };
      if (!Object.hasOwn(fields, input?.action) || !exact(input, ['action', ...fields[input.action]])
        || ['begin', 'cancel', 'resend'].includes(input.action) && input.confirmed !== true) fail('INPUT_INVALID');
      if (busy) fail('BUSY'); busy = true; generation = getGeneration();
      try {
        let record = read();
        if (input.action === 'status' && (!record || ['cancelled', 'not_started'].includes(record.terminal))) return { available: loadConfig()?.enabled === true, state: 'ready' };
        const c = config();
        let previousForResend = null;
        if (input.action === 'resend') {
          // Bind the click to the request actually shown. A delayed/repeated
          // click must not replace a newer request or send another message.
          if (!record || record.requestId !== input.requestId || record.terminal) fail('LOCAL_CHANGED');
          const latest = await status(record);
          if (!['sent', 'failed', 'expired', 'exhausted', 'superseded'].includes(latest.state)) return latest;
          if (now() < latest.verification.retryAt) fail('TRY_LATER');
          previousForResend = record;
          input = { action: 'begin', purpose: record.begin.purpose, email: record.begin.email, input: record.begin.input, confirmed: true };
        }
        if (input.action === 'begin') {
          if (record && !record.terminal && receipt(record)) { record = { ...record, terminal: 'completed' }; await write(record); }
          if (record && !record.terminal && !previousForResend) fail('IN_PROGRESS');
          if (!['signup', 'find', 'recover'].includes(input.purpose)) fail('INPUT_INVALID');
          if (input.purpose === 'signup') {
            if (!securityStore.getFirstOwnerStatus().available || present(join(root, 'headquarters-uplink.json'))) fail('NEW_PC_REQUIRED'); assertNewStore();
          }
          const begin = { schema: CENTRAL_EMAIL_ENTRY_SCHEMA, organizationId: c.organizationId, audienceId: c.audienceId,
            operationId: `EMAIL-${randomBytes(24).toString('hex')}`, action: 'begin', purpose: input.purpose,
            email: recoveryEmailAddress(input.email), source: source(), input: input.input };
          validateCentralEmailEntryRequest(signed(begin));
          record = { schema: LOCAL_SCHEMA, requestId: begin.operationId, requestHash: hash(begin), configHash: hash(c), begin, terminal: null };
          await write(record, true);
          if (!requestStorage.journal) await write(record);
          try { await remote(record, 'begin'); }
          catch (e) {
            if (['HQ_CENTRAL_EMAIL_TRY_LATER', 'HQ_CENTRAL_EMAIL_DAILY_LIMIT', 'HQ_CENTRAL_EMAIL_MONTHLY_LIMIT', 'HQ_CENTRAL_EMAIL_UNAVAILABLE', 'HQ_CENTRAL_EMAIL_CONFIGURATION_REQUIRED', 'HQ_SELF_REGISTRATION_SOURCE_IN_USE'].includes(e.code))
              await write(previousForResend ?? { ...record, terminal: 'not_started' }, false, !!previousForResend);
            throw e;
          }
          return status(record);
        }
        if (!record || record.terminal && !(input.action === 'status' && record.terminal === 'completed')) fail('NOT_FOUND'); current(record);
        if (input.action === 'status') {
          try { return await status(record); } catch (e) {
            if (e.code !== 'HQ_CENTRAL_EMAIL_NOT_FOUND') throw e;
            try { await remote(record, 'begin'); }
            catch (retryError) {
              if (['HQ_CENTRAL_EMAIL_TRY_LATER', 'HQ_CENTRAL_EMAIL_DAILY_LIMIT', 'HQ_CENTRAL_EMAIL_MONTHLY_LIMIT', 'HQ_CENTRAL_EMAIL_UNAVAILABLE', 'HQ_CENTRAL_EMAIL_CONFIGURATION_REQUIRED', 'HQ_SELF_REGISTRATION_SOURCE_IN_USE'].includes(retryError.code)) {
                // A disconnected resend can be rejected *after* restart.
                // Reinstate only its recorded predecessor, just like an
                // immediate refusal. Never start a different request here.
                const previous = requestStorage.journal?.previousEmail?.(record);
                await write(previous ?? { ...record, terminal: 'not_started' }, false, !!previous);
              }
              throw retryError;
            }
            return status(record);
          }
        }
        if (input.action === 'cancel') {
          if (checkedVerification(await remote(record, 'cancel'), record).state !== 'cancelled') fail('UNCONFIRMED');
          await write({ ...record, terminal: 'cancelled' }); return { available: true, state: 'cancelled' };
        }
        if (['recover', 'connect', 'set-pin', 'signup'].includes(input.action)) requestStorage.verifyAccess?.();
        if (input.action === 'confirm') { checkedVerification(await remote(record, 'confirm', { code: input.code }), record); return status(record); }
        if (input.action === 'signup') { if (!centralPasswordValid(input.password)) fail('INPUT_INVALID');
          if (Object.hasOwn(input, 'consent')) validatePcSignupConsent(input.consent);
          await remote(record, 'signup', { password: input.password, ...(Object.hasOwn(input, 'consent') ? { consent: input.consent } : {}) }); return status(record); }
        if (input.action === 'connect') {
          if (record.begin.purpose !== 'signup') fail('BINDING_MISMATCH');
          const response = await remote(record, 'connect'), result = normalizeSignup(record, response);
          checkedVerification(response.verification, record);
          if (result.pcConnection.state === 'connected') await installer.install(record, result);
          return view(record, response);
        }
        if (input.action === 'set-pin') {
          if (record.begin.purpose !== 'signup' || !/^\d{6}$/.test(input.pin ?? '')) fail('INPUT_INVALID');
          const response = await remote(record, 'status'), result = normalizeSignup(record, response), { checked } = await installer.connectionValue(record, result);
          if (!installer.installed(record, checked)) fail('HQ_SELF_REGISTRATION_PC_PENDING');
          const { localStaffId: _, ...localSource } = record.begin.source;
          await securityStore.completeStoreSelfRegistration({ requestId: record.requestId, requestHash: record.requestHash, result: result.result,
            source: localSource, authority: result.pcConnection.authority, destinationId: checked.destinationId, pin: input.pin,
            assertCurrent: () => { current(record); if (!installer.installed(record, checked)) fail('HQ_SELF_REGISTRATION_PC_PENDING'); } });
          await write({ ...record, terminal: 'completed' });
          return view(record, response);
        }
        const { action, ...values } = input, result = await remote(record, action, values);
        if (action === 'find' || action === 'recover') await write({ ...record, terminal: 'completed' });
        return { ...await view(record, { verification: await remote(record, 'status').then(v => v.verification), result }), result };
      } catch (e) { fail(safeCode(e.code)); }
      finally { for (const field of ['password', 'newPassword', 'code', 'pin']) if (Object.hasOwn(input, field)) input[field] = ''; busy = false; generation = null; }
    },
  };
}
