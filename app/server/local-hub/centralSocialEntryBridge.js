import { copyWebsiteMemberProfile } from '../../src/domain/websiteMemberProfile.js';
import { createHash, randomBytes, sign } from 'node:crypto';
import { WEBSITE_ACCOUNT_CAPABILITY_HEADER, WEBSITE_ACCOUNT_CAPABILITY, WEBSITE_ACCOUNT_PROVIDER } from '../../src/domain/websiteAccount.js';
import { closeSync, fsyncSync, lstatSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { canonicalizeJson } from '../../src/domain/deviceSync.js';
import { directoryId, directoryName } from '../../src/domain/headquartersDirectory.js';
import { checkedSocialMemberships } from '../../src/domain/centralSocialMembership.js';
import { centralLoginEmail } from '../../src/domain/headquartersAuthentication.js';
import { pcSessionHoursValid } from '../../src/domain/centralSessionPolicy.js';
import { validatePcSignupConsent } from '../../src/domain/pcAccountLifecycle.js';
import { CENTRAL_SOCIAL_ENTRY_SCHEMA, validateCentralSocialEntryRequest } from "./offlineOnly.js";
import { recoveryEmailAddress } from "./offlineOnly.js";
import { directorySourceKeyFingerprint } from "./offlineOnly.js";
import { validateSignedPcEndpoint } from '../headquarters/connectionPackage.js';
import { inspectEmployeeBackupPrivatePath, openEmployeeBackupExactFile } from '../headquarters/employeeBackupPrivateStorage.js';
import { checkedResult } from './storeSelfRegistrationBridge.js';
import { createNewStorePcInstallation } from './newStorePcInstallation.js';
import { DESKTOP_SIGNED_PC_PUBLIC_PREFIX } from './desktopSignedPcRoutes.js';
import { createCentralEmailEntryStorage } from './centralEmailEntryStorage.js';
import { readCentralEmailConfig } from './centralEmailEntryBridge.js';
import { validateSocialAuthorizationUrl } from './centralSocialLoginBridge.js';

const LOCAL_SCHEMA = 'BC-LOCAL-CENTRAL-SOCIAL-ENTRY-1';
const fail = suffix => { const code = suffix.startsWith('HQ_') ? suffix : `HQ_CENTRAL_SOCIAL_ENTRY_${suffix}`; throw Object.assign(new Error(code), { code, statusCode: 409 }); };
const safeCode = code => /^HQ_(?:CENTRAL_EMAIL|CENTRAL_SOCIAL|CENTRAL_SOCIAL_ENTRY|SELF_REGISTRATION|PC_CERTIFICATE|LOCAL_PC_KEY|CONNECTION|DIRECTORY|AUTH)_[A-Z0-9_]{1,96}$/.test(code ?? '') ? code : 'HQ_CENTRAL_SOCIAL_ENTRY_UNCONFIRMED';
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const hash = v => createHash('sha256').update(canonicalizeJson(v)).digest('hex');
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const present = path => { try { lstatSync(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
const providers = ['google', 'naver', 'bodyconditioner'];
const closed = ['cancelled', 'expired', 'failed', 'login-required'];
const interruptible = new Set(['begin', 'status', 'open-browser', 'beginEmailLink', 'confirmEmailLink', 'resendEmailLink',
  'beginSignup', 'confirmSignup', 'resendSignup']);
const states = ['pending', 'exchanging', 'email-required', 'email-sent', 'ready', 'account-selected', 'signup-email-sent', 'signup-ready', 'signup-completed', ...closed];
const accountViewValid = account => exact(account, ['accountId', 'displayName', 'role', 'storeId', 'storeName'])
  && directoryId(account.accountId) && directoryName(account.displayName) && ['director', 'therapist'].includes(account.role)
  && directoryId(account.storeId) && directoryName(account.storeName);

export async function exchangeCentralSocialEntry(endpoint, body, { fetchImpl = globalThis.fetch, timeoutMs = 60000 } = {}) {
  const origin = validateSignedPcEndpoint(endpoint);
  if (typeof fetchImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) fail('CONFIGURATION_REQUIRED');
  const controller = new AbortController(); let timer, reader;
  const work = (async () => {
    const response = await fetchImpl(`${origin}${DESKTOP_SIGNED_PC_PUBLIC_PREFIX}/hq/v1/social-entry`, {
      method: 'POST', redirect: 'error', signal: controller.signal, headers: { 'content-type': 'application/json', [WEBSITE_ACCOUNT_CAPABILITY_HEADER]: WEBSITE_ACCOUNT_CAPABILITY }, body: JSON.stringify({ body }),
    });
    if (controller.signal.aborted) fail('UNCONFIRMED');
    reader = response.body?.getReader(); if (!reader) fail('RESPONSE_INVALID');
    let size = 0; const chunks = [];
    for (;;) { const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 131072) fail('RESPONSE_INVALID'); chunks.push(value); }
    if (controller.signal.aborted) fail('UNCONFIRMED');
    let result; try { result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { fail('RESPONSE_INVALID'); }
    if (!response.ok || result?.ok !== true || !Object.hasOwn(result, 'data')) fail(safeCode(result?.code));
    return result.data;
  })();
  try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => {
    controller.abort(); Promise.resolve(reader?.cancel()).catch(() => {});
    reject(Object.assign(new Error('unconfirmed'), { code: 'HQ_CENTRAL_SOCIAL_ENTRY_UNCONFIRMED' }));
  }, timeoutMs); })]); }
  catch (error) { controller.abort(); Promise.resolve(reader?.cancel()).catch(() => {}); fail(safeCode(error?.code)); }
  finally { clearTimeout(timer); }
}

// New installations sign one durable operation with their existing source key.
// It never grants a login session, persists an OTP, or accepts renderer authority.
export function createCentralSocialEntryBridge({ directory, identity, securityStore, storeId, connectionSetup,
  assertNewStore = () => {}, assertAvailable = () => {}, now = Date.now, getGeneration = () => 0, isRestartRequired = () => false,
  loadConfig = () => readCentralEmailConfig(directory), exchange = exchangeCentralSocialEntry,
  requestStorage = createCentralEmailEntryStorage(directory) } = {}) {
  const root = resolve(directory), custody = requestStorage.directory, filename = join(custody, 'social-current.json');
  let busy = false, generation = null, setupFlight = null;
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
      const v = journal ? journal.read('social-entry') : JSON.parse(file.read().toString('utf8'));
      if (journal && v === null) return null;
      file?.assertCurrent();
      if (!exact(v, ['schema', 'requestId', 'requestHash', 'configHash', 'begin', 'authorization', 'signup', 'terminal',
        ...(Object.hasOwn(v, 'existingAccountId') ? ['existingAccountId'] : []),
        ...(Object.hasOwn(v, 'loginCompleted') ? ['loginCompleted'] : [])]) || v.schema !== LOCAL_SCHEMA
        || !/^SOCIALENTRY-[a-f0-9]{48}$/.test(v.requestId) || v.begin?.operationId !== v.requestId || v.begin.action !== 'begin'
        || hash(v.begin) !== v.requestHash || !/^[a-f0-9]{64}$/.test(v.configHash) || ![null, 'completed', ...closed].includes(v.terminal)) fail('LOCAL_INVALID');
      validateCentralSocialEntryRequest(signed(v.begin));
      if (v.authorization !== null && (!exact(v.authorization, ['authorizationUrl', 'expiresAt']) || !Number.isSafeInteger(v.authorization.expiresAt))) fail('LOCAL_INVALID');
      if (v.authorization) validateSocialAuthorizationUrl(v.authorization.authorizationUrl, v.begin.provider);
      if (v.signup !== null && (!exact(v.signup, ['displayName', 'storeName', ...(Object.hasOwn(v.signup ?? {}, 'email') ? ['email'] : [])])
        || !directoryName(v.signup.displayName) || !directoryName(v.signup.storeName)
        || Object.hasOwn(v.signup, 'email') && recoveryEmailAddress(v.signup.email) !== v.signup.email)) fail('LOCAL_INVALID');
      if (Object.hasOwn(v, 'existingAccountId') && (!directoryId(v.existingAccountId) || v.signup !== null)) fail('LOCAL_INVALID');
      if (Object.hasOwn(v, 'loginCompleted') && v.loginCompleted !== true) fail('LOCAL_INVALID');
      return v;
    } catch { fail('LOCAL_INVALID'); } finally { file?.close(); }
  }
  const receipt = record => securityStore.storeSelfRegistrationReceipt({ requestId: record.requestId, requestHash: record.requestHash });
  // Only an unchanged initial request may need its first begin reply recovered.
  const canRecoverBegin = record => record.authorization === null && record.terminal === null && record.signup === null
    && !record.existingAccountId && !record.loginCompleted && !receipt(record) && same(read(), record);
  const canResumeLogin = record => !!record && record.terminal === 'completed' && record.loginCompleted !== true
    && record.authorization?.expiresAt > now() && !!receipt(record);
  function current(record) {
    const c = config(); if (hash(c) !== record.configHash || !same(source(), record.begin.source)) fail('SOURCE_CHANGED');
    const latest = read();
    if (!latest || latest.requestHash !== record.requestHash || closed.includes(latest.terminal) || !same(latest.signup, record.signup)
      || (latest.existingAccountId ?? null) !== (record.existingAccountId ?? null)) fail('LOCAL_CHANGED');
    if (!receipt(record)) {
      if (!securityStore.getFirstOwnerStatus().available) fail('NEW_PC_REQUIRED'); assertNewStore();
    }
    return c;
  }
  async function write(value, previous, immutable = false) {
    await requestStorage.prepare();
    if (hash(config()) !== value.configHash || !same(source(), value.begin.source)) fail('SOURCE_CHANGED');
    if (!same(read(), previous)) fail('LOCAL_CHANGED');
    if (requestStorage.journal) {
      return requestStorage.journal.write('social-entry', value, { first: immutable, guard: () => {
        if (hash(config()) !== value.configHash || !same(source(), value.begin.source)) fail('SOURCE_CHANGED');
      } });
    }
    const parent = inspectEmployeeBackupPrivatePath(custody, { directory: true }); parent.assertCurrent();
    const path = immutable ? join(custody, `${value.requestId}.json`) : filename;
    const staging = join(custody, `write-${randomBytes(16).toString('hex')}.tmp`), fd = openSync(staging, 'wx', 0o600);
    try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
    parent.assertCurrent(); if (immutable && present(path)) fail('LOCAL_CHANGED'); renameSync(staging, path);
  }
  async function remote(record, action, fields = {}) {
    const c = current(record), body = action === 'begin' ? record.begin : { schema: CENTRAL_SOCIAL_ENTRY_SCHEMA,
      organizationId: c.organizationId, audienceId: c.audienceId, operationId: record.requestId, action, ...fields };
    validateCentralSocialEntryRequest(signed(body));
    try { const response = await exchange(c.endpoint, signed(body)); current(record); return response; }
    finally { if (Object.hasOwn(body, 'code')) body.code = ''; }
  }
  function normalize(record, response) {
    const r = response?.registration, s = response?.social;
    if (record.existingAccountId) {
      if (record.signup !== null || s?.state !== 'account-selected' || s.existingAccount !== true || !accountViewValid(s.selectedAccount)
        || s.selectedAccount.accountId !== record.existingAccountId || s.selectedAccount.accountId !== r?.account?.id
        || s.selectedAccount.storeId !== r.store?.id || s.selectedAccount.displayName !== r.account.displayName
        || s.selectedAccount.storeName !== r.store.displayName || s.selectedAccount.role !== r.account.role) fail('RESPONSE_INVALID');
      const adapted = { ...record, begin: { ...record.begin, input: { displayName: r.account.displayName,
        storeName: r.store.displayName, loginName: r.account.loginName } } };
      const result = checkedResult({ schema: 'BC-HQ-STORE-SELF-REGISTRATION-RESULT-1', requestId: record.requestId,
        requestHash: record.requestHash, state: 'registered', result: r, pcConnection: response.pcConnection }, adapted, { existingAccount: true });
      return { adapted, result };
    }
    if (!record.signup || s?.state !== 'signup-completed' || r?.organizationId !== record.begin.organizationId || r.audienceId !== record.begin.audienceId
      || s.signupResult?.state !== 'created' || s.signupResult.accountId !== r.account?.id || s.signupResult.storeId !== r.store?.id
      || s.signupResult.requestId !== null || s.signupResult.displayName !== record.signup.displayName || s.signupResult.storeName !== record.signup.storeName) fail('RESPONSE_INVALID');
    const adapted = { ...record, begin: { ...record.begin, input: { ...record.signup, loginName: r.account.loginName } } };
    const result = checkedResult({ schema: 'BC-HQ-STORE-SELF-REGISTRATION-RESULT-1', requestId: record.requestId,
      requestHash: record.requestHash, state: 'registered', result: r, pcConnection: response.pcConnection }, adapted);
    return { adapted, result };
  }
  const installer = createNewStorePcInstallation({ directory: root, identity, storeId, connectionSetup, current, now,
    readRemote: async record => normalize(record, await remote(record, 'status')).result });
  function socialView(record, response) {
    const s = response?.social;
    if (!s || !states.includes(s.state) || !Number.isSafeInteger(s.expiresAt)
      || (['signup-completed', 'account-selected'].includes(s.state) ? !response.registration || !response.pcConnection
        : response.registration !== null || response.pcConnection !== null)) fail('RESPONSE_INVALID');
    const dto = { available: true, entry: true, state: s.state, provider: record.begin.provider, expiresAt: s.expiresAt, pcConnected: false };
    const website = record.begin.provider === WEBSITE_ACCOUNT_PROVIDER;
    const websiteMemberProfile = website && ['email-required','email-sent','ready','account-selected'].includes(s.state)
      ? copyWebsiteMemberProfile(s.websiteMemberProfile) : null;
    if (websiteMemberProfile) dto.websiteMemberProfile = websiteMemberProfile;
    if (s.memberships !== undefined) dto.memberships = checkedSocialMemberships(s.memberships, () => fail('RESPONSE_INVALID'));
    // A verified inbox need not belong to an active store account. Older
    // directories omit the selection entirely in that case. The verification
    // itself is still checked below. A malformed selection must stay invalid.
    const noStore = s.state === 'ready' && s.verification?.state === 'verified'
      && Object.keys(s).every(key => ['state', 'expiresAt', 'verification', 'websiteMemberProfile', 'memberships', 'signupOptions'].includes(key))
      && (dto.memberships ?? []).every(item => item.role === 'hq' && item.scope === 'unregistered-source');
    if (noStore) {
      // This PC cannot select a headquarters identity or submit another email
      // on the same operation. A fresh attempt requires cancelling this one.
      delete dto.memberships;
      Object.assign(dto, { accountMatch: 'no-store', accounts: [], emailLinkSupported: false });
    } else if (s.state === 'ready') {
      if (s.existingAccount !== true || s.selectionRequired !== true || !Array.isArray(s.accounts) || s.accounts.length < 1 || s.accounts.length > 20
        || !s.accounts.every(accountViewValid) || new Set(s.accounts.map(a => a.accountId)).size !== s.accounts.length) fail('RESPONSE_INVALID');
      Object.assign(dto, { existingAccount: true, selectionRequired: true, accounts: structuredClone(s.accounts) });
    }
    if (s.state === 'account-selected') {
      normalize(record, response);
      Object.assign(dto, { existingAccount: true, selectedAccount: structuredClone(s.selectedAccount) });
      if (response.pcConnection.state === 'pending') dto.code = response.pcConnection.code;
    }
    if (s.code !== undefined) {
      if (typeof s.code !== 'string' || !/^(?:HQ_|SOCIAL_LOGIN_)[A-Z0-9_]{1,100}$/.test(s.code)) fail('RESPONSE_INVALID'); dto.code = s.code;
    }
    if (s.verification !== undefined) {
      const v = s.verification;
      if (!exact(v, ['operationId', 'maskedEmail', 'state', 'expiresAt', 'retryAt']) || !directoryId(v.operationId)
        || typeof v.maskedEmail !== 'string' || v.maskedEmail.length > 320
        || website && !/^[^@\s]\*{3}@[^@\s]+$/u.test(v.maskedEmail)
        || !['sending', 'sent', 'verified', 'consumed', 'failed', 'superseded', 'exhausted', 'expired', 'cancelled'].includes(v.state)
        || !Number.isSafeInteger(v.expiresAt) || !Number.isSafeInteger(v.retryAt)) fail('RESPONSE_INVALID');
      dto.verification = structuredClone(v);
    }
    if (s.signupOptions !== undefined) {
      if (!exact(s.signupOptions, ['newStore', 'joinStore', 'storeId', 'storeName']) || s.signupOptions.newStore !== true
        || s.signupOptions.joinStore !== false || s.signupOptions.storeId !== null || typeof s.signupOptions.storeName !== 'string'
        || s.signupOptions.storeName.length > 80 || /[\u0000-\u001f\u007f]/.test(s.signupOptions.storeName)) fail('RESPONSE_INVALID');
      // A website session or an empty discovery alone is not an offer. Older
      // servers omit this field; their existing-account flow remains usable.
      if (!website || (noStore && !s.memberships?.length && !record.existingAccountId
        && now() < Math.min(s.expiresAt, s.verification.expiresAt))) dto.signupOptions = structuredClone(s.signupOptions);
    }
    // A support lookup hint for this signed operation only. Never accept it as
    // input, store it with the request, or use it to decide eligibility.
    if (website && !record.terminal && !record.signup && !record.existingAccountId
      && !s.existingAccount && !s.accounts?.length && !s.memberships?.length && !s.signupOptions
      && (s.state === 'email-required' || (s.state === 'email-sent' && s.verification?.state === 'sent') || noStore)
      && now() < Math.min(s.expiresAt, s.verification?.expiresAt ?? s.expiresAt) && !receipt(record)) {
      dto.ownerReference = createHash('sha256').update('bc-owner-help-v1:' + record.requestId, 'utf8').digest('hex').slice(0, 16);
    }
    if (s.signup !== undefined) {
      if (!exact(s.signup, ['kind', 'displayName', 'storeName']) || s.signup.kind !== 'new-store' || !record.signup
        || s.signup.displayName !== record.signup.displayName || s.signup.storeName !== record.signup.storeName) fail('RESPONSE_INVALID');
      dto.signup = structuredClone(s.signup);
    }
    if (website && (s.state === 'signup-email-sent' || s.state === 'signup-ready')
      && (!dto.signup || !dto.verification || s.state === 'signup-ready' && dto.verification.state !== 'verified')) fail('RESPONSE_INVALID');
    if (s.state === 'signup-completed') {
      normalize(record, response);
      dto.signupResult = { state: 'created', accountId: s.signupResult.accountId, storeId: s.signupResult.storeId,
        requestId: null, displayName: s.signupResult.displayName, storeName: s.signupResult.storeName };
      if (response.pcConnection.state === 'pending') dto.code = response.pcConnection.code;
    }
    return dto;
  }
  async function view(record, response) {
    const dto = socialView(record, response);
    if (!['signup-completed', 'account-selected'].includes(dto.state) || response.pcConnection.state !== 'connected') return dto;
    const { adapted, result } = normalize(record, response), { checked } = await installer.connectionValue(adapted, result);
    if (!installer.installed(adapted, checked)) return dto;
    const saved = receipt(record);
    if (!saved) return dto;
    if (saved.accountId !== result.result.account.id || saved.destinationId !== checked.destinationId) fail('LOCAL_CHANGED');
    return { ...dto, state: 'completed', pcConnected: true, restartRequired: isRestartRequired(),
      ...(record.loginCompleted !== true && dto.expiresAt > now() ? { entryResumeAvailable: true } : {}) };
  }
  async function status(record) {
    const response = await remote(record, 'status'), dto = await view(record, response);
    const terminal = closed.includes(dto.state) ? dto.state : dto.state === 'completed' ? 'completed' : null;
    // A verified provider/email step can extend the server operation deadline.
    // Keep that validated deadline rather than the initial browser-open TTL.
    const next = { ...record, terminal, ...(record.authorization ? {
      authorization: { ...record.authorization, expiresAt: dto.expiresAt },
    } : {}) };
    if (!same(next, record)) await write(next, record);
    return dto;
  }
  async function authorization(record) {
    const response = await remote(record, 'begin');
    if (!exact(response, ['operationId', 'provider', 'authorizationUrl', 'expiresAt']) || response.operationId !== record.requestId
      || response.provider !== record.begin.provider || !Number.isSafeInteger(response.expiresAt) || response.expiresAt < 1) fail('RESPONSE_INVALID');
    const authorizationUrl = validateSocialAuthorizationUrl(response.authorizationUrl, response.provider, new URL(config().endpoint).origin);
    const next = { ...record, authorization: { authorizationUrl, expiresAt: response.expiresAt } };
    if (!same(record.authorization, next.authorization)) await write(next, record);
    return next;
  }
  return {
    availability() {
      try { const record = read(); return { enabled: loadConfig()?.enabled === true, pending: !!record && !record.terminal && !receipt(record),
        ...(canResumeLogin(record) ? { entryResumeAvailable: true, provider: record.begin.provider } : {}) }; }
      catch (e) { return { enabled: false, pending: requestStorage.failClosed === true || present(filename), code: safeCode(e.code) }; }
    },
    assertNoPending() { if (busy || this.availability().pending) fail('IN_PROGRESS'); },
    async resumeLogin(completeSession) {
      if (busy) fail('BUSY');
      if (typeof completeSession !== 'function') fail('LOGIN_REQUIRED');
      busy = true; generation = getGeneration();
      try {
        const record = read();
        if (!canResumeLogin(record)) fail('LOGIN_REQUIRED');
        requestStorage.verifyAccess?.();
        current(record);
        if (isRestartRequired()) fail('HQ_CONNECTION_RESTART_REQUIRED');
        const currentView = await view(record, await remote(record, 'status'));
        if (currentView.pcConnected !== true) fail('LOGIN_REQUIRED');
        const result = await completeSession(() => remote(record, 'login'), {
          sessionHours: record.begin.sessionHours, assertCurrent: () => current(record),
        });
        current(record);
        await write({ ...record, loginCompleted: true }, record);
        return result;
      } catch (error) { fail(safeCode(error?.code)); }
      finally { busy = false; generation = null; }
    },
    // The desktop can cancel while an automatic poll still owns the recovery
    // lock. Queue only cancellation, never another signup, email or attachment.
    async handleSetup(input, recovery) {
      const guarded = async run => {
        try { return await recovery.createOwner(run); }
        catch (error) { if (error?.code === 'FIRST_RECOVERY_BUSY') fail('BUSY'); throw error; }
      };
      const active = setupFlight;
      if (active) {
        if (input?.action !== 'cancel') fail('BUSY');
        if (!exact(input, ['action'])) fail('INPUT_INVALID');
        if (active.generation !== getGeneration()) fail('SOURCE_CHANGED');
        if (!active.cancel) {
          active.cancel = active.result.then(value => {
            if (active.generation !== getGeneration()) fail('SOURCE_CHANGED');
            if (closed.includes(value.state)) return value;
            if (!active.key || value.pcConnected || value.state === 'completed') fail('LOCAL_CHANGED');
            // Reacquire the ordinary lock and revalidate the original request
            // under it. Never transfer a late click to a newer login.
            return guarded(() => this.handle({ action: 'cancel' }, { expected: active }));
          }).finally(() => { if (setupFlight === active) setupFlight = null; });
        }
        return active.cancel;
      }
      if (!interruptible.has(input?.action)) return guarded(() => this.handle(input));
      const flight = { generation: getGeneration(), key: null };
      setupFlight = flight;
      flight.result = guarded(() => this.handle(input, { capture: flight }));
      try {
        const value = await flight.result;
        // A cancelled begin must not hand a stale URL to the native opener.
        return flight.cancel ?? value;
      } finally {
        if (!flight.cancel && setupFlight === flight) setupFlight = null;
      }
    },
    async handle(input, { capture, expected } = {}) {
      const fields = { providers: [], status: [], begin: ['provider', 'centralSessionHours'], 'open-browser': [], cancel: [],
        beginSignup: ['kind', 'displayName', 'storeName', ...(Object.hasOwn(input ?? {}, 'email') ? ['email'] : [])],
        confirmSignup: ['code'], resendSignup: ['emailOperationId'], finishSignup: Object.hasOwn(input ?? {}, 'consent') ? ['consent'] : [],
        selectExisting: ['accountId'], connect: [], beginEmailLink: ['email'], confirmEmailLink: ['code'], resendEmailLink: ['emailOperationId'] };
      if (input?.action === 'finishSignup' && Object.hasOwn(input, 'consent')) validatePcSignupConsent(input.consent);
      if (!Object.hasOwn(fields, input?.action) || !exact(input, ['action', ...fields[input.action]])
        || input.action === 'begin' && (!providers.includes(input.provider) || !pcSessionHoursValid(input.centralSessionHours))
        || input.action === 'beginSignup' && (input.kind !== 'new-store' || !directoryName(input.displayName) || !directoryName(input.storeName)
          || Object.hasOwn(input, 'email') && !centralLoginEmail(input.email))
        || input.action === 'selectExisting' && !directoryId(input.accountId)
        || input.action === 'beginEmailLink' && !centralLoginEmail(input.email)) fail('INPUT_INVALID');
      if (busy) fail('BUSY'); busy = true; generation = getGeneration();
      try {
        if ((capture ?? expected) && (capture ?? expected).generation !== generation) fail('SOURCE_CHANGED');
        let record = read(); const action = input.action;
        if (expected && (!record || record.requestHash !== expected.key || record.terminal || receipt(record))) fail('LOCAL_CHANGED');
        if (capture && action !== 'begin') capture.key = record?.requestHash;
        if (action === 'status' && (!record || closed.includes(record.terminal))) return { available: loadConfig()?.enabled === true, entry: true,
          state: record?.terminal ?? 'idle', ...(record ? { provider: record.begin.provider } : {}) };
        const c = config();
        if (action === 'providers' || action === 'begin') {
          if (!securityStore.getFirstOwnerStatus().available || present(join(root, 'headquarters-uplink.json'))) fail('NEW_PC_REQUIRED'); assertNewStore();
          const body = { schema: CENTRAL_SOCIAL_ENTRY_SCHEMA, organizationId: c.organizationId, audienceId: c.audienceId,
            operationId: `SOCIALENTRY-${randomBytes(24).toString('hex')}`, action, source: source() };
          if (action === 'providers') {
            validateCentralSocialEntryRequest(signed(body));
            const values = await exchange(c.endpoint, signed(body)); source();
            if (hash(config()) !== hash(c) || !same(body.source, source()) || !Array.isArray(values?.providers) || values.providers.length > 3
              || values.providers.some(p => !providers.includes(p.provider) || typeof p.enabled !== 'boolean')
              || new Set(values.providers.map(p => p.provider)).size !== values.providers.length) fail('RESPONSE_INVALID');
            const dto = { available: true, entry: true, providers: values.providers.map(p => ({ provider: p.provider, enabled: p.enabled })) };
            if (!record && requestStorage.localReadiness?.() === 'storage-unavailable') dto.localReadiness = 'storage-unavailable';
            return dto;
          }
          if (record && !record.terminal) fail('IN_PROGRESS');
          Object.assign(body, { provider: input.provider, sessionHours: input.centralSessionHours });
          validateCentralSocialEntryRequest(signed(body));
          const next = { schema: LOCAL_SCHEMA, requestId: body.operationId, requestHash: hash(body), configHash: hash(c), begin: body,
            authorization: null, signup: null, terminal: null };
          if (capture) capture.key = next.requestHash;
          await write(next, record, true);
          if (!requestStorage.journal) await write(next, record);
          record = await authorization(next);
          return { available: true, entry: true, state: 'pending', provider: body.provider, expiresAt: record.authorization.expiresAt, nativeOpenUrl: record.authorization.authorizationUrl };
        }
        if (!record || closed.includes(record.terminal)) fail('NOT_FOUND'); current(record);
        if (action === 'status') {
          try { return await status(record); }
          catch (error) {
            if (error.code !== 'HQ_CENTRAL_SOCIAL_ENTRY_NOT_FOUND' || !canRecoverBegin(record)) throw error;
            return status(await authorization(record));
          }
        }
        if (record.terminal === 'completed' && !['connect', 'cancel'].includes(action)) fail('LOCAL_CHANGED');
        if (['open-browser', 'connect', 'finishSignup'].includes(action)) requestStorage.verifyAccess?.();
        if (action === 'open-browser') {
          if (!record.authorization) {
            if (!canRecoverBegin(record)) fail('NOT_FOUND');
            record = await authorization(record);
          }
          const latest = await status(record);
          if (latest.state !== 'pending' || latest.expiresAt <= now()) return latest;
          return { ...latest, nativeOpenUrl: validateSocialAuthorizationUrl(record.authorization.authorizationUrl, record.begin.provider, new URL(c.endpoint).origin) };
        }
        if (action === 'beginSignup') {
          if (record.existingAccountId) fail('IN_PROGRESS');
          const website = record.begin.provider === WEBSITE_ACCOUNT_PROVIDER;
          if (website && Object.hasOwn(input, 'email')) fail('INPUT_INVALID');
          const next = { ...record, signup: { displayName: input.displayName, storeName: input.storeName,
            ...(Object.hasOwn(input, 'email') ? { email: recoveryEmailAddress(input.email) } : {}) } };
          if (record.signup && !same(record.signup, next.signup)) fail('IN_PROGRESS');
          if (website) {
            // Recheck the signed operation before reserving names locally.
            // A lost reply may already have started the separate signup proof.
            const latest = await view(record, await remote(record, 'status'));
            if (record.signup && ['signup-email-sent', 'signup-ready', 'signup-completed', 'completed'].includes(latest.state)) return latest;
            if (latest.signupOptions?.newStore !== true) fail('HQ_CENTRAL_SOCIAL_EXISTING_ACCOUNT_REQUIRED');
            // Discovery and signup share the server's mail cooldown. Keep
            // names editable until a signup request can actually be sent.
            if (now() < latest.verification.retryAt) fail('HQ_CENTRAL_EMAIL_TRY_LATER');
          }
          await write(next, record); record = next;
          return view(record, await remote(record, action, record.signup));
        }
        if (record.begin.provider === WEBSITE_ACCOUNT_PROVIDER && action === 'finishSignup'
          && (!record.signup || !Object.hasOwn(input, 'consent'))) fail('INPUT_INVALID');
        if (action === 'selectExisting') {
          if (record.signup || record.existingAccountId && record.existingAccountId !== input.accountId) fail('IN_PROGRESS');
          const next = { ...record, existingAccountId: input.accountId };
          await write(next, record); record = next;
          return view(record, await remote(record, action, { accountId: input.accountId }));
        }
        if (action === 'connect') {
          const response = await remote(record, action), { adapted, result } = normalize(record, response);
          socialView(record, response);
          if (result.pcConnection.state !== 'connected') return view(record, response);
          await installer.install(adapted, result);
          const { checked } = await installer.connectionValue(adapted, result);
          if (!installer.installed(adapted, checked)) fail('HQ_SELF_REGISTRATION_PC_PENDING');
          const { localStaffId: _, ...localSource } = record.begin.source;
          const complete = record.existingAccountId ? securityStore.completeExistingStorePcRegistration : securityStore.completeSocialStoreSelfRegistration;
          await complete({ requestId: record.requestId, requestHash: record.requestHash, result: result.result,
            source: localSource, authority: result.pcConnection.authority, destinationId: checked.destinationId,
            assertCurrent: () => { current(record); if (!installer.installed(adapted, checked)) fail('HQ_SELF_REGISTRATION_PC_PENDING'); } });
          await write({ ...record, terminal: 'completed', authorization: {
            ...record.authorization, expiresAt: response.social.expiresAt,
          } }, record); return view(record, response);
        }
        const { action: _, ...values } = input;
        let response;
        try { response = await remote(record, action, values); }
        catch (error) {
          if (action !== 'cancel' || error.code !== 'HQ_CENTRAL_SOCIAL_ENTRY_NOT_FOUND' || !canRecoverBegin(record)) throw error;
          record = await authorization(record); response = await remote(record, action, values);
        }
        const dto = await view(record, response);
        if (closed.includes(dto.state)) await write({ ...record, terminal: dto.state }, record);
        return dto;
      } catch (error) { fail(safeCode(error?.code)); }
      finally { if (typeof input?.code === 'string') input.code = ''; busy = false; generation = null; }
    },
  };
}
