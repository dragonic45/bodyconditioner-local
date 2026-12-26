import { copyWebsiteMemberProfile } from '../../src/domain/websiteMemberProfile.js';
import { createHash } from 'node:crypto';
import { WEBSITE_ACCOUNT_PROVIDER, WEBSITE_AUTH_ORIGIN, WEBSITE_ACCOUNT_SCOPE, centralLoginProvider } from '../../src/domain/websiteAccount.js';
import { checkedSocialMemberships } from '../../src/domain/centralSocialMembership.js';
import { centralSessionHoursValid } from '../../src/domain/centralSessionPolicy.js';
import { centralLoginEmail } from '../../src/domain/headquartersAuthentication.js';
import { validatePcSignupConsent } from '../../src/domain/pcAccountLifecycle.js';
import { directoryId, directoryName } from '../../src/domain/headquartersDirectory.js';
import { createCentralSocialLoginStorage } from './centralSocialLoginStorage.js';
import { DESKTOP_SIGNED_PC_PUBLIC_PREFIX } from './desktopSignedPcRoutes.js';

const SCHEMA = 'BC-CENTRAL-SOCIAL-LOGIN-1', LOCAL_SCHEMA = 'BC-PC-SOCIAL-LOGIN-1';
const fail = suffix => { const code = `HQ_CENTRAL_SOCIAL_${suffix}`; throw Object.assign(new Error(code), { code, statusCode: 409 }); };
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const providerValid = centralLoginProvider;
const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const states = new Set(['pending', 'exchanging', 'email-required', 'email-sent', 'ready', 'signup-email-sent', 'signup-ready', 'signup-completed', 'completed', 'failed', 'cancelled', 'expired', 'login-required']);
const terminal = new Set(['signup-completed', 'completed', 'failed', 'cancelled', 'expired', 'login-required']);
const safeCode = value => typeof value === 'string' && /^(?:HQ_|SOCIAL_LOGIN_)[A-Z0-9_]{1,100}$/.test(value) ? value : undefined;
const nullableId = value => value === null || directoryId(value);
const storeLabel = value => typeof value === 'string' && value.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value);

export function validateSocialAuthorizationUrl(value, provider, callbackOrigin = null) {
  try {
    if (typeof value !== 'string' || value.length > 4096 || !providerValid(provider)) fail('BROWSER_INVALID');
    const url = new URL(value), common=provider===WEBSITE_ACCOUNT_PROVIDER, expected = common ? [WEBSITE_AUTH_ORIGIN,'/auth/v1/oauth/authorize'] : provider === 'google'
      ? ['https://accounts.google.com', '/o/oauth2/v2/auth'] : ['https://nid.naver.com', '/oauth2/authorize'];
    if (url.origin !== expected[0] || url.pathname !== expected[1] || url.username || url.password || url.hash) fail('BROWSER_INVALID');
    const keys = [...url.searchParams.keys()];
    const allowed = new Set(['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'prompt', 'auth_type', 'access_type']);
    if (keys.length !== new Set(keys).size || keys.some(key => !allowed.has(key))
      || url.searchParams.get('response_type') !== 'code' || url.searchParams.get('code_challenge_method') !== 'S256'
      || !url.searchParams.get('client_id') || !['state', 'nonce', 'code_challenge'].every(key => token(url.searchParams.get(key)))
      || url.searchParams.get('scope') !== (common ? WEBSITE_ACCOUNT_SCOPE : provider === 'google' ? 'openid email' : 'openid')
      || provider === 'google' && (url.searchParams.get('prompt') !== 'select_account' || url.searchParams.get('access_type') !== 'online' || url.searchParams.has('auth_type'))
      || provider === 'naver' && (url.searchParams.get('auth_type') !== 'reauthenticate' || url.searchParams.has('prompt') || url.searchParams.has('access_type'))
      || common && ['auth_type','prompt','access_type'].some(key=>url.searchParams.has(key))) fail('BROWSER_INVALID');
    const redirect = new URL(url.searchParams.get('redirect_uri'));
    if (redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.search || redirect.hash
      || redirect.pathname !== `${DESKTOP_SIGNED_PC_PUBLIC_PREFIX}/hq/v1/social-login/callback/${provider}`
      || callbackOrigin !== null && redirect.origin !== callbackOrigin) fail('BROWSER_INVALID');
    return url.href;
  } catch { fail('BROWSER_INVALID'); }
}

// Only this native broker owns operation/poll secrets. The renderer can ask for
// progress and submit its email/code, never choose a server, PC, store or token.
export function createCentralSocialLoginBridge({ directory, realmId, deviceId, getScope, getGeneration = () => 0, cancellation,
  now = Date.now, storage = createCentralSocialLoginStorage({ directory, realmId, deviceId }), runCentral = work => work() } = {}) {
  let busy = false, loaded = false, loading = null, record = null, localGeneration = 0, locallyCancelled = false, activeScope = null, cancelActiveBegin = null;
  const cleanupRequests = new Map();
  function cancellationGeneration() {
    const value = cancellation?.read();
    if (!Number.isSafeInteger(value) || value < 0 || typeof cancellation?.advance !== 'function') fail('LOCAL_STORAGE_UNAVAILABLE');
    return value;
  }
  async function load() {
    if (loaded) return;
    if (loading) return loading;
    loading = (async () => {
      const saved = await storage.read();
      const keys = ['schema', 'scopeHash', 'provider', 'sessionHours', 'operationId', 'pollSecret', 'authorizationUrl', 'expiresAt', 'terminal'];
      if (saved !== null && ((!exact(saved, keys) && !exact(saved, [...keys, 'cancellationGeneration']))
        || Object.hasOwn(saved, 'cancellationGeneration') && (!Number.isSafeInteger(saved.cancellationGeneration) || saved.cancellationGeneration < 0)
        || saved.schema !== LOCAL_SCHEMA || !/^[a-f0-9]{64}$/.test(saved.scopeHash ?? '') || !providerValid(saved.provider)
        || !centralSessionHoursValid(saved.sessionHours) || !directoryId(saved.operationId) || !token(saved.pollSecret)
        || typeof saved.authorizationUrl !== 'string' || saved.authorizationUrl.length > 4096
        || !Number.isSafeInteger(saved.expiresAt) || ![null, ...terminal].includes(saved.terminal))) fail('LOCAL_INVALID');
      // Restoring a closed/expired operation does not open its browser URL.
      // Older releases may have used different provider parameters. Validate
      // the current URL policy only at begin/open-browser, before any launch.
      // Records created before the durable fence belong to its initial generation.
      record = saved ? { ...saved, cancellationGeneration: saved.cancellationGeneration ?? 0 } : null; loaded = true;
    })();
    try { await loading; } finally { loading = null; }
  }
  function scope() {
    const value = getScope();
    if (!value?.connection?.client?.socialLogin || !/^[a-f0-9]{64}$/.test(value.connection.destinationId ?? '')
      || !directoryId(value.connection.organizationId) || !(value.centralStoreId === null || directoryId(value.centralStoreId))) fail('UNAVAILABLE');
    return { ...value, scopeHash: hash([realmId, deviceId, value.connection.organizationId, value.connection.destinationId,
      value.centralStoreId, value.binding]) };
  }
  function cleanupOperation(selected, operation) {
    if (!selected || operation?.scopeHash !== selected.scopeHash || !directoryId(operation.operationId) || !token(operation.pollSecret)) return;
    const key = hash([selected.scopeHash, operation.operationId]);
    if (cleanupRequests.has(key)) return;
    const pending = Promise.resolve().then(() => selected.connection.client.socialLogin({ action: 'cancel', request: {
      schema: SCHEMA, operationId: operation.operationId, pollSecret: operation.pollSecret,
    } })).catch(() => {}).finally(() => { if (cleanupRequests.get(key) === pending) cleanupRequests.delete(key); });
    cleanupRequests.set(key, pending);
  }
  const cancelledView = () => ({ available: true, state: 'cancelled',
    ...(record ? { provider: record.provider, expiresAt: record.expiresAt } : {}) });
  function localCancel() {
    const ticket = ++localGeneration; locallyCancelled = true;
    cancellationGeneration(); cancellation.advance();
    let selected = activeScope;
    if (!selected) { try { selected = scope(); } catch { /* Local cancellation does not require a live central connection. */ } }
    const cancelLoaded = () => {
      if (ticket !== localGeneration) return;
      if (cancelActiveBegin) cancelActiveBegin();
      else if (record && !record.terminal) cleanupOperation(selected, record);
      if (record && !record.terminal) record = { ...record, terminal: 'cancelled' };
    };
    if (loaded) cancelLoaded();
    else void load().then(cancelLoaded).catch(() => {});
    // The durable SQLite fence is sufficient. Never wait for a provider,
    // in-flight poll, or a redundant encrypted-file rewrite to unlock the UI.
    return cancelledView();
  }
  function view(status, current) {
    if (!status || !states.has(status.state) || !Number.isSafeInteger(status.expiresAt)) fail('RESPONSE_INVALID');
    const result = { available: true, state: status.state, provider: current.provider, expiresAt: status.expiresAt };
    const websiteMemberProfile = current.provider === 'bodyconditioner' && ['email-required','email-sent','ready'].includes(status.state)
      ? copyWebsiteMemberProfile(status.websiteMemberProfile) : null;
    if (websiteMemberProfile) result.websiteMemberProfile = websiteMemberProfile;
    if (safeCode(status.code)) result.code = status.code;
    if (status.verification !== undefined) {
      const v = status.verification;
      if (!exact(v, ['operationId', 'maskedEmail', 'state', 'expiresAt', 'retryAt']) || !directoryId(v.operationId)
        || typeof v.maskedEmail !== 'string' || v.maskedEmail.length > 320 || typeof v.state !== 'string'
        || !Number.isSafeInteger(v.expiresAt) || !Number.isSafeInteger(v.retryAt)) fail('RESPONSE_INVALID');
      result.verification = structuredClone(v);
    }
    if (status.accounts !== undefined) {
      if (!Array.isArray(status.accounts) || status.accounts.length > 30) fail('RESPONSE_INVALID');
      result.accounts = status.accounts.map(a => {
        if (!directoryId(a.accountId) || !directoryName(a.displayName)
          || !['hq', 'director', 'therapist'].includes(a.role) || !nullableId(a.storeId)
          || a.storeName !== undefined && !storeLabel(a.storeName)) fail('RESPONSE_INVALID');
        return { accountId: a.accountId, displayName: a.displayName, role: a.role, storeId: a.storeId,
          ...(a.storeName === undefined ? {} : { storeName: a.storeName }) };
      });
    }
    if (status.memberships !== undefined) {
      result.memberships = checkedSocialMemberships(status.memberships, () => fail('RESPONSE_INVALID'));
    }
    if (status.selectionRequired !== undefined) {
      if (typeof status.selectionRequired !== 'boolean') fail('RESPONSE_INVALID');
      result.selectionRequired = status.selectionRequired;
    }
    if (status.accountScope !== undefined) {
      const scope = status.accountScope;
      if (!exact(scope, ['state', 'currentStoreName', 'accounts']) || scope.state !== 'different-store'
        || !storeLabel(scope.currentStoreName) || !Array.isArray(scope.accounts) || !scope.accounts.length || scope.accounts.length > 30
        || scope.accounts.some(a => !exact(a, ['accountId', 'displayName', 'role', 'storeId', 'storeName'])
          || !directoryId(a.accountId) || !directoryName(a.displayName) || !['director', 'therapist'].includes(a.role)
          || !directoryId(a.storeId) || !directoryName(a.storeName))
        || new Set(scope.accounts.map(a => a.accountId)).size !== scope.accounts.length) fail('RESPONSE_INVALID');
      // These are the authenticated person's accounts at other stores, not
      // login grants for the current PC's local customer records.
      result.accountScope = structuredClone(scope);
    }
    if (status.signupOptions !== undefined) {
      const options = status.signupOptions;
      if (!exact(options, ['newStore', 'joinStore', 'storeId', 'storeName']) || typeof options.newStore !== 'boolean'
        || typeof options.joinStore !== 'boolean' || !nullableId(options.storeId) || !storeLabel(options.storeName)) fail('RESPONSE_INVALID');
      result.signupOptions = structuredClone(options);
    }
    if (status.signup !== undefined) {
      const signup = status.signup;
      if (!exact(signup, ['kind', 'displayName', ...(Object.hasOwn(signup ?? {}, 'storeName') ? ['storeName'] : [])])
        || !['new-store', 'join-store'].includes(signup.kind) || !directoryName(signup.displayName)
        || signup.kind === 'new-store' && !directoryName(signup.storeName)
        || signup.storeName !== undefined && !directoryName(signup.storeName)) fail('RESPONSE_INVALID');
      result.signup = structuredClone(signup);
    }
    if (status.signupResult !== undefined) {
      const signup = status.signupResult;
      if (!exact(signup, ['state', 'accountId', 'storeId', 'requestId', 'displayName', 'storeName'])
        || !['created', 'approval-required'].includes(signup.state) || !nullableId(signup.accountId)
        || !directoryId(signup.storeId) || !nullableId(signup.requestId)
        || (signup.state === 'created' ? !directoryId(signup.accountId) || signup.requestId !== null : signup.accountId !== null || !directoryId(signup.requestId))
        || !directoryName(signup.displayName) || !directoryName(signup.storeName)) fail('RESPONSE_INVALID');
      result.signupResult = structuredClone(signup);
    }
    if (status.signupRequest !== undefined) {
      const signup = status.signupRequest;
      if (!exact(signup, ['requestId', 'state', 'revision', 'storeId', 'storeName', 'displayName', 'provider', 'maskedEmail', 'requestedAt', 'updatedAt', 'accountId'])
        || !directoryId(signup.requestId) || !['pending', 'approved', 'rejected', 'withdrawn'].includes(signup.state)
        || !Number.isSafeInteger(signup.revision) || signup.revision < 1 || !directoryId(signup.storeId)
        || !directoryName(signup.storeName) || !directoryName(signup.displayName) || !providerValid(signup.provider)
        || typeof signup.maskedEmail !== 'string' || signup.maskedEmail.length > 320
        || !Number.isSafeInteger(signup.requestedAt) || signup.requestedAt < 1
        || !Number.isSafeInteger(signup.updatedAt) || signup.updatedAt < signup.requestedAt || !nullableId(signup.accountId)) fail('RESPONSE_INVALID');
      result.signupRequest = structuredClone(signup);
    }
    return result;
  }
  return {
    getCancellationGeneration: () => localGeneration,
    localCancel,
    async invalidate() {
      const ticket = ++localGeneration; locallyCancelled = true;
      // Commit the fence before decryption/encryption or file replacement can
      // fail. The independent security SQLite state survives an app restart.
      cancellationGeneration(); cancellation.advance();
      await load();
      if (ticket !== localGeneration || !record || record.terminal && record.terminal !== 'cancelled') return;
      record = { ...record, terminal: 'cancelled' };
      await storage.write(record, () => { if (ticket !== localGeneration) fail('SOURCE_CHANGED'); });
    },
    async handle(input, { completeSession } = {}) {
      const action = input?.action;
      if (action === 'cancel') {
        if (!exact(input, ['action'])) fail('REQUEST_INVALID');
        return localCancel();
      }
      if (busy) {
        if (locallyCancelled && action === 'status' && exact(input, ['action'])) return cancelledView();
        fail('BUSY');
      }
      const fields = { providers: [], status: [], begin: ['provider', 'centralSessionHours'], 'open-browser': [],
        beginEmailLink: ['email'], confirmEmailLink: ['code'], resendEmailLink: ['emailOperationId'], finish: [], cancel: [],
        beginSignup: ['kind', 'displayName', 'storeName', ...(Object.hasOwn(input ?? {}, 'email') ? ['email'] : [])],
        confirmSignup: ['code'], resendSignup: ['emailOperationId'], finishSignup: Object.hasOwn(input ?? {}, 'consent') ? ['consent'] : [], withdrawSignup: ['requestId'] };
      if (!Object.hasOwn(fields, action)) fail('REQUEST_INVALID');
      if (action === 'finishSignup' && Object.hasOwn(input, 'consent')) validatePcSignupConsent(input.consent);
      const allowed = ['action', ...fields[action], ...(action === 'finish' && Object.hasOwn(input, 'accountId') ? ['accountId'] : [])];
      if (!exact(input, allowed) || action === 'begin' && (!providerValid(input.provider) || !centralSessionHoursValid(input.centralSessionHours))
        || (action === 'beginEmailLink' || action === 'beginSignup' && Object.hasOwn(input, 'email')) && !centralLoginEmail(input.email)
        || action === 'beginSignup' && (input.kind !== 'new-store' || !directoryName(input.displayName) || !directoryName(input.storeName))
        || ['confirmEmailLink', 'confirmSignup'].includes(action) && !/^\d{6}$/.test(input.code ?? '')
        || ['resendEmailLink', 'resendSignup'].includes(action) && !directoryId(input.emailOperationId)
        || action === 'withdrawSignup' && !directoryId(input.requestId)
        || Object.hasOwn(input, 'accountId') && !directoryId(input.accountId)) fail('REQUEST_INVALID');
      busy = true; const epoch = localGeneration, generation = getGeneration();
      try {
        const selected = scope(), cancelledAt = cancellationGeneration();
        activeScope = selected;
        const assertCurrent = () => { if (epoch !== localGeneration || generation !== getGeneration()
          || cancelledAt !== cancellationGeneration() || scope().scopeHash !== selected.scopeHash) fail('SOURCE_CHANGED'); };
        // A cached request may outlive its storage selection. Public discovery
        // and local cancellation must remain independent of that selection.
        const assertStoredCurrent = () => { assertCurrent(); storage.assertCurrent?.(); };
        const remote = (remoteAction, request, beforeSend = assertCurrent) => runCentral(async () => {
          beforeSend(); const response = await selected.connection.client.socialLogin({ action: remoteAction, request });
          // The session custodian must see a late issued session so it can
          // revoke it. Its supplied guard runs before any local authority.
          if (remoteAction === 'finish') return response;
          try { assertCurrent(); }
          catch (error) {
            if (remoteAction === 'begin') cleanupOperation(selected, { ...response, scopeHash: selected.scopeHash });
            throw error;
          }
          return response;
        });
        if (action === 'providers') {
          const value = await remote('providers', {}), list = Array.isArray(value) ? value : value?.providers;
          if (!Array.isArray(list) || list.length > 3 || list.some(p => !providerValid(p.provider) || typeof p.enabled !== 'boolean')
            || new Set(list.map(p => p.provider)).size !== list.length) fail('RESPONSE_INVALID');
          return { available: true, providers: list.map(p => ({ provider: p.provider, enabled: p.enabled })) };
        }
        // Public provider availability is independent from a previous local
        // login journal. It must remain readable while that request is stale.
        await load(); assertCurrent();
        if (record && (locallyCancelled || record.cancellationGeneration !== cancelledAt)) record = { ...record, terminal: 'cancelled' };
        if (action === 'begin') {
          if (record && !record.terminal && record.expiresAt > now()) fail('PENDING');
          await storage.prepareForBegin?.();
          assertCurrent();
          const response = await remote('begin', { schema: SCHEMA, provider: input.provider, storeId: selected.centralStoreId, sessionHours: input.centralSessionHours });
          if (!directoryId(response?.operationId) || !token(response.pollSecret) || !Number.isSafeInteger(response.expiresAt)
            || response.expiresAt <= now() || response.expiresAt > now() + 900000) fail('RESPONSE_INVALID');
          const authorizationUrl = validateSocialAuthorizationUrl(response.authorizationUrl, input.provider, selected.connection.client.socialCallbackOrigin ?? null);
          const next = { schema: LOCAL_SCHEMA, scopeHash: selected.scopeHash, provider: input.provider, sessionHours: input.centralSessionHours,
            operationId: response.operationId, pollSecret: response.pollSecret, authorizationUrl, expiresAt: response.expiresAt, terminal: null,
            cancellationGeneration: cancelledAt };
          // A user cancellation can finish before the protected write rejects.
          // Share one cleanup attempt for this issuance even after the network call settles.
          let cleanupStarted = false;
          cancelActiveBegin = () => {
            if (cleanupStarted) return;
            cleanupStarted = true;
            cleanupOperation(selected, next);
          };
          try {
            await storage.write(next, assertCurrent); assertCurrent();
          } catch (error) {
            cancelActiveBegin();
            throw error;
          }
          record = next; locallyCancelled = false;
          return { available: true, state: 'pending', provider: next.provider, expiresAt: next.expiresAt, nativeOpenUrl: authorizationUrl };
        }
        if (!record) return { available: true, state: 'idle' };
        if (record.scopeHash !== selected.scopeHash) {
          // Upgrade history can retain an older PC binding. Observing a closed
          // login or an unquestionably expired request carries no authority;
          // do not reuse its receipt, polling capability or account selection.
          // Signup receipts still require their original scope for observation
          // and withdrawal, even after the browser proof has expired.
          if (action === 'status' && record.terminal !== 'signup-completed'
            && (record.terminal || record.expiresAt + 600000 <= now())) {
            return { available: true, state: 'expired', provider: record.provider, expiresAt: record.expiresAt };
          }
          fail('SOURCE_CHANGED');
        }
        // A completed signup is not a PC login. Its receipt/membership decision
        // remains a central read after restart; logout still fences it above.
        if (record.terminal && !(record.terminal === 'signup-completed' && ['status', 'withdrawSignup'].includes(action))) {
          return { available: true, state: record.terminal, provider: record.provider, expiresAt: record.expiresAt };
        }
        // A callback may extend a first-link operation by up to ten minutes
        // before this PC has observed it. Only discard an unquestionably old
        // request locally; near-expiry requests still read the central state.
        if (action === 'status' && !record.terminal && record.expiresAt + 600000 <= now()) {
          return { available: true, state: 'expired', provider: record.provider, expiresAt: record.expiresAt };
        }
        if (action === 'open-browser') {
          if (record.expiresAt <= now()) return { available: true, state: 'expired', provider: record.provider, expiresAt: record.expiresAt };
          storage.verifyAccess?.(); assertStoredCurrent();
          return { available: true, state: 'pending', provider: record.provider, expiresAt: record.expiresAt,
            nativeOpenUrl: validateSocialAuthorizationUrl(record.authorizationUrl, record.provider, selected.connection.client.socialCallbackOrigin ?? null) };
        }
        const request = { schema: SCHEMA, operationId: record.operationId, pollSecret: record.pollSecret };
        for (const key of allowed) if (key !== 'action') request[key] = input[key];
        if (action === 'finish') {
          if (typeof completeSession !== 'function') fail('UNAVAILABLE');
          storage.verifyAccess?.(); assertStoredCurrent();
          const result = await completeSession(() => remote(action, request, assertStoredCurrent),
            { sessionHours: record.sessionHours, assertCurrent: assertStoredCurrent });
          assertStoredCurrent(); const next = { ...record, terminal: 'completed' };
          await storage.write(next, assertCurrent); assertCurrent(); record = next; return result;
        }
        const response = view(await remote(action, request, assertStoredCurrent), record); assertStoredCurrent();
        const nextTerminal = terminal.has(response.state) ? response.state : null;
        if (response.expiresAt !== record.expiresAt || nextTerminal !== record.terminal) {
          const next = { ...record, expiresAt: response.expiresAt, terminal: nextTerminal };
          await storage.write(next, assertCurrent); assertCurrent(); record = next;
        }
        return response;
      } finally { busy = false; activeScope = null; cancelActiveBegin = null; if (typeof input?.code === 'string') input.code = ''; }
    },
  };
}
