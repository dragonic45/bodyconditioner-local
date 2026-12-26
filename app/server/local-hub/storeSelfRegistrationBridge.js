import { createHash, createPublicKey, randomBytes, sign, X509Certificate } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, openSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { directoryId, directoryLogin, directoryName } from "../../src/domain/headquartersDirectory.js";
import { validateAuthoritySnapshot } from "../headquarters/directoryAuthorityProjection.js";
import { directorySourceKeyFingerprint } from "./offlineOnly.js";
import { SIGNED_PC_CONNECTION_PACKAGE_SCHEMA, encryptConnectionPackage, validateConnectionPackage, validateSignedPcEndpoint } from "../headquarters/connectionPackage.js";
import { loadHeadquartersConnection } from "./offlineOnly.js";
import { verifyHeadquartersPcCertificate } from "./offlineOnly.js";
import { createEmployeeBackupPrivateDirectory, inspectEmployeeBackupPrivatePath, openEmployeeBackupExactFile } from "../headquarters/employeeBackupPrivateStorage.js";
import { createHeadquartersFirstConnectionSecrets, readHeadquartersFirstConnectionSecrets } from "../../scripts/lib/headquartersFirstConnectionSecrets.mjs";
import { DESKTOP_SIGNED_PC_PUBLIC_PREFIX } from "./desktopSignedPcRoutes.js";
import { packagedDesktopEntryDirectory, readPackagedDesktopEntryFile } from "./desktopEntryConfiguration.js";

export const STORE_SELF_REGISTRATION_CONFIG = "store-self-registration.config.json";
export const STORE_SELF_REGISTRATION_PATH = "/hq/v1/store-self-registration";
export const STORE_SELF_REGISTRATION_BROWSER_PATH = "/desktop/v1/store-self-registration/identity";
const SCHEMA = "BC-HQ-STORE-SELF-REGISTRATION-1";
const RESULT_SCHEMA = "BC-HQ-STORE-SELF-REGISTRATION-RESULT-1";
const LOCAL_SCHEMA = "BC-LOCAL-STORE-SELF-REGISTRATION-1";
const CONFIG_SCHEMA = "BC-STORE-SELF-REGISTRATION-CONFIG-1";
const fail = code => { throw Object.assign(new Error(code), { code, statusCode: 409 }); };
const exact = (v, fields) => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...fields].sort().join();
const hash = v => createHash("sha256").update(typeof v === "string" ? v : canonicalizeJson(v)).digest("hex");
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const safeCode = code => /^HQ_(?:SELF_REGISTRATION|ADMIN_IDENTITY|PC_CERTIFICATE|LOCAL_PC_KEY|FIRST_CONNECTION|CONNECTION|DIRECTORY|AUTH)_[A-Z0-9_]{1,90}$/.test(code ?? "") ? code : "HQ_SELF_REGISTRATION_UNCONFIRMED";
const fingerprint = v => /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(v ?? "");
const opaque = (v, max = 256) => typeof v === "string" && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const present = path => { try { lstatSync(path); return true; } catch (e) { if (e.code === "ENOENT") return false; throw e; } };

// Deployment-owned public configuration only. No renderer-selected URL, CA,
// organization, key, path or override is accepted by the first-run command.
export function validateStoreSelfRegistrationConfig(value, { schema = CONFIG_SCHEMA } = {}) {
  if (!exact(value, ["schema", "enabled", "endpoint", "organizationId", "audienceId", "clientCaPem", "issuerFingerprints"])
    || value.schema !== schema || typeof value.enabled !== "boolean" || !directoryId(value.organizationId) || !directoryId(value.audienceId)
    || value.endpoint !== validateSignedPcEndpoint(value.endpoint) || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(value.endpoint)
    || !exact(value.issuerFingerprints, ["storePlan", "storeWorkEntitlement"]) || !Object.values(value.issuerFingerprints).every(fingerprint)
    || typeof value.clientCaPem !== "string" || value.clientCaPem.length > 8192
    || !new X509Certificate(value.clientCaPem).ca) fail("HQ_SELF_REGISTRATION_CONFIGURATION_INVALID");
  return value;
}

export function readStoreSelfRegistrationConfig(directory, { filename = STORE_SELF_REGISTRATION_CONFIG, schema = CONFIG_SCHEMA,
  packagedDirectory = packagedDesktopEntryDirectory() } = {}) {
  const path = join(resolve(directory), filename);
  if (!present(path)) {
    const value = packagedDirectory ? readPackagedDesktopEntryFile(packagedDirectory, filename) : null;
    if (value === null) return null;
    try { return validateStoreSelfRegistrationConfig(value, { schema }); }
    catch { fail("HQ_SELF_REGISTRATION_CONFIGURATION_INVALID"); }
  }
  const file = openEmployeeBackupExactFile(path, { maxBytes: 16384 });
  try {
    const value = validateStoreSelfRegistrationConfig(JSON.parse(file.read().toString("utf8")), { schema });
    file.assertCurrent(); return value;
  } catch { fail("HQ_SELF_REGISTRATION_CONFIGURATION_INVALID"); }
  finally { file.close(); }
}

export async function exchangeStoreSelfRegistration(endpoint, body, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const origin = validateSignedPcEndpoint(endpoint);
  if (typeof fetchImpl !== "function" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) fail("HQ_SELF_REGISTRATION_CONFIGURATION_INVALID");
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${origin}${DESKTOP_SIGNED_PC_PUBLIC_PREFIX}${STORE_SELF_REGISTRATION_PATH}`, {
      method: "POST", redirect: "error", signal: controller.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ body }),
    });
    const reader = response.body?.getReader(); if (!reader) fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID");
    const chunks = []; let size = 0;
    try { for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 131072) { await reader.cancel(); fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID"); }
      chunks.push(value);
    } } finally { reader.releaseLock(); }
    let result; try { result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
    catch { fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID"); }
    if (!response.ok || result?.ok !== true || !Object.hasOwn(result, "data")) fail(safeCode(result?.code));
    return result.data;
  } catch (error) { fail(safeCode(error?.code)); }
  finally { clearTimeout(timer); }
}

function inputValue(value) {
  if (!exact(value, ["storeName", "loginName", "displayName"]) || !directoryName(value.storeName) || !directoryName(value.displayName) || !directoryLogin(value.loginName)) fail("HQ_SELF_REGISTRATION_INPUT_INVALID");
  return structuredClone(value);
}
function checkedPending(value) {
  if (!exact(value, ["identityVerificationId", "storeId", "channelKey", "customData", "expiresAt"])
    || !/^[A-Za-z0-9]{1,40}$/.test(value.identityVerificationId ?? "") || !opaque(value.storeId) || !opaque(value.channelKey)
    || !opaque(value.customData, 4096) || !Number.isFinite(Date.parse(value.expiresAt))) fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID");
  return value;
}
export function checkedResult(value, record, { existingAccount = false } = {}) {
  const hasPending = value?.state === "pending" || value?.state === "verified" && value.canRestartIdentity === true;
  const keys = ["schema", "requestId", "requestHash", "state", ...(hasPending ? ["pending"] : []),
    ...(value?.state === "verified" && Object.hasOwn(value, "existingAccounts") ? ["existingAccounts", "additionalStoreConfirmation"] : []),
    ...(value?.state === "registered" ? ["result", "pcConnection"] : []), ...(Object.hasOwn(value ?? {}, "canRestartIdentity") ? ["canRestartIdentity"] : [])];
  if (!exact(value, keys) || value.schema !== RESULT_SCHEMA || value.requestId !== record.requestId || value.requestHash !== record.requestHash
    || !["pending", "verified", "registered", "cancelled"].includes(value.state)
    || Object.hasOwn(value, "canRestartIdentity") && (typeof value.canRestartIdentity !== "boolean" || value.state === "registered" && value.canRestartIdentity)) fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID");
  if (hasPending) checkedPending(value.pending);
  if (Object.hasOwn(value, "existingAccounts") && (!Array.isArray(value.existingAccounts) || value.existingAccounts.length === 0
    || hash(value.existingAccounts) !== value.additionalStoreConfirmation
    || value.existingAccounts.some(account => !exact(account, ["accountId", "loginName", "displayName", "role", "storeId", "authorizationVersion"])
      || !directoryId(account.accountId) || !directoryLogin(account.loginName) || !directoryName(account.displayName)
      || !["director", "hq"].includes(account.role) || (account.role === "hq" ? account.storeId !== null : !directoryId(account.storeId))
      || !Number.isSafeInteger(account.authorizationVersion) || account.authorizationVersion < 1))) fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID");
  if (value.state === "registered") {
    const r = value.result, a = r?.account;
    if (r?.organizationId !== record.begin.organizationId || r?.audienceId !== record.begin.audienceId
      || (existingAccount ? !exact(r, ["organizationId", "audienceId", "accountRegistered", "existingAccount", "account", "store"])
        || r.accountRegistered !== false || r.existingAccount !== true || a?.id !== record.existingAccountId
        || a.organizationId !== r.organizationId || !directoryName(a.displayName) || !directoryName(r.store?.displayName)
        || !Number.isSafeInteger(a.revision) || a.revision < 1 : r.accountRegistered !== true)
      || !directoryId(r.store?.id) || r.store.state !== "active" || r.store.displayName !== record.begin.input.storeName
      || !directoryId(a?.id) || a.storeId !== r.store.id || !(existingAccount ? ["director", "therapist"].includes(a.role) : a.role === "director") || a.identityState !== "ready"
      || !directoryLogin(a.loginName) || a.loginName.toLowerCase() !== record.begin.input.loginName.toLowerCase() || a.displayName !== record.begin.input.displayName
      || a.employmentState !== "active" || !Number.isSafeInteger(a.authorizationVersion) || a.authorizationVersion < 1
      || !["pending", "connected"].includes(value.pcConnection?.state)) fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID");
    if (value.pcConnection.state === "pending") {
      if (!exact(value.pcConnection, ["state", "code"]) || safeCode(value.pcConnection.code) !== value.pcConnection.code) fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID");
    } else {
      const p = value.pcConnection, s = record.begin.source;
      validateAuthoritySnapshot(p.authority);
      if (!exact(p, ["state", "certificatePem", "pc", "authority"]) || typeof p.certificatePem !== "string" || p.certificatePem.length > 8192
        || !exact(p.pc, ["id", "fingerprint256", "revision", "authorizationVersion"]) || !directoryId(p.pc.id) || !fingerprint(p.pc.fingerprint256)
        || ![p.pc.revision, p.pc.authorizationVersion].every(v => Number.isSafeInteger(v) && v > 0)
        || p.authority.organizationId !== r.organizationId || p.authority.storeId !== r.store.id || p.authority.storeState !== "active"
        || !same(p.authority.source, { realmId: s.realmId, authorityInstanceId: s.authorityInstanceId, localStoreId: s.localStoreId,
          deviceId: s.deviceId, grantEpoch: s.grantEpoch, keyFingerprint: directorySourceKeyFingerprint(s.publicKeyPem) })
        || p.authority.staff.length !== 1 || p.authority.staff[0].staffId !== a.id || p.authority.staff[0].accountId !== a.id
        || p.authority.staff[0].role !== a.role || p.authority.staff[0].employmentState !== "active"
        || p.authority.staff[0].identityState !== "ready" || p.authority.staff[0].scopeAllowed !== true
        || existingAccount && p.authority.staff[0].accountRevision !== a.revision
        || p.authority.staff[0].authorizationVersion !== a.authorizationVersion) fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID");
    }
  }
  return structuredClone(value);
}

function page(pending, nonce) {
  const json = JSON.stringify({ storeId: pending.storeId, channelKey: pending.channelKey, identityVerificationId: pending.identityVerificationId, customData: pending.customData })
    .replace(/[<>&\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>새 매장 관리자 본인확인</title><style nonce="${nonce}">body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.7}main{max-width:36rem;margin:auto}button{font:inherit;padding:.8rem 1.2rem}p{overflow-wrap:anywhere}</style></head><body><main><h1>새 매장 관리자 본인확인</h1><p>본인 명의 휴대전화로 확인합니다. 창을 닫아도 차팅 프로그램에서 같은 가입 요청의 결과를 다시 확인할 수 있습니다.</p><button id="start" type="button">휴대전화 본인확인 시작</button><p id="status" role="status">본인확인 뒤 차팅 프로그램으로 돌아가 결과 확인을 눌러주세요.</p></main><script src="https://cdn.portone.io/v2/browser-sdk.js"></script><script nonce="${nonce}">
document.getElementById('start').addEventListener('click',async()=>{const button=document.getElementById('start'),status=document.getElementById('status');if(button.disabled)return;button.disabled=true;let waiting=true;const waitTimer=setTimeout(()=>{if(waiting)status.textContent='인증 결과를 기다리고 있습니다. 인증창이 보이지 않으면 차팅 프로그램으로 돌아가 같은 요청의 결과를 확인해주세요.';},20000);try{const result=await PortOne.requestIdentityVerification(${json});status.textContent=result?.code?'본인확인이 완료되지 않았습니다. 같은 요청으로 다시 시도하거나 차팅 프로그램에서 결과를 확인해주세요.':'차팅 프로그램으로 돌아가 본인확인 결과 확인을 눌러주세요. 서버 확인 후 가입을 계속합니다.';}catch{status.textContent='본인확인 창을 열지 못했습니다. 차팅 프로그램에서 같은 요청의 결과를 확인해주세요.';}finally{waiting=false;clearTimeout(waitTimer);button.disabled=false;}});
</script></body></html>`;
}

// Durable native custody. The immutable begin request and CurrentUser vault
// are written before the first network call. All later calls use this request.
export function createStoreSelfRegistrationBridge({ directory, identity, securityStore, storeId, getPort, connectionSetup,
  assertEmpty = () => {}, assertAvailable = () => {}, now = Date.now, exchange = exchangeStoreSelfRegistration,
  loadConfig = () => readStoreSelfRegistrationConfig(directory), isRestartRequired = () => false, getGeneration = () => 0 } = {}) {
  const root = resolve(directory), custodyRoot = join(root, "store-self-registration"), recordPath = join(custodyRoot, "request.json");
  const cancelledPath = join(custodyRoot, "cancelled.json");
  const configPath = join(root, "headquarters-uplink.json");
  let busy = false, browserSession = null, activeGeneration = null;
  const config = () => { const value = loadConfig(); if (!value?.enabled) fail("HQ_SELF_REGISTRATION_UNAVAILABLE"); return value; };
  const source = () => {
    assertAvailable();
    if (activeGeneration !== null && activeGeneration !== getGeneration()) fail("HQ_SELF_REGISTRATION_SOURCE_CHANGED");
    const device = securityStore.getDeviceAuthorizationBinding(identity.deviceId);
    if (!device || device.realmId !== securityStore.realmId || device.storeId !== storeId || device.platform !== "pc" || device.status !== "active"
      || device.publicKeyFingerprint !== directorySourceKeyFingerprint(identity.publicKeyPem)) fail("HQ_SELF_REGISTRATION_SOURCE_CHANGED");
    return { realmId: device.realmId, localStoreId: storeId, authorityInstanceId: device.authorityInstanceId,
      deviceId: identity.deviceId, grantEpoch: device.grantEpoch, publicKeyPem: identity.publicKeyPem };
  };
  const read = () => {
    if (!present(recordPath)) return null;
    const file = openEmployeeBackupExactFile(recordPath, { maxBytes: 16384 });
    try {
      const record = JSON.parse(file.read().toString("utf8")); file.assertCurrent();
      if (!exact(record, ["schema", "requestId", "requestHash", "configHash", "begin"]) || record.schema !== LOCAL_SCHEMA
        || !exact(record.begin, ["schema", "organizationId", "audienceId", "action", "requestId", "input", "source", "credentialHash"])
        || record.begin.schema !== SCHEMA || record.begin.action !== "selfRegistration.begin" || record.begin.requestId !== record.requestId
        || !directoryId(record.requestId) || hash(record.begin) !== record.requestHash || !/^[a-f0-9]{64}$/.test(record.configHash)
        || !/^[a-f0-9]{64}$/.test(record.begin.credentialHash)) fail("HQ_SELF_REGISTRATION_LOCAL_INVALID");
      inputValue(record.begin.input); return record;
    } catch (e) { fail(safeCode(e.code)); } finally { file.close(); }
  };
  const receipt = record => securityStore.storeSelfRegistrationReceipt?.({ requestId: record.requestId, requestHash: record.requestHash }) ?? null;
  const cancellation = record => ({ schema: "BC-LOCAL-STORE-REGISTRATION-CANCEL-1", requestId: record.requestId,
    requestHash: record.requestHash, configHash: record.configHash });
  const wasCancelled = record => {
    if (!present(cancelledPath)) return false;
    const file = openEmployeeBackupExactFile(cancelledPath, { maxBytes: 4096 });
    try { const saved = JSON.parse(file.read().toString("utf8")); file.assertCurrent();
      if (!record || !same(saved, cancellation(record))) fail("HQ_SELF_REGISTRATION_LOCAL_INVALID"); return true;
    } finally { file.close(); }
  };
  const saveCancellation = record => {
    if (wasCancelled(record)) return;
    const parent = inspectEmployeeBackupPrivatePath(custodyRoot, { directory: true }); parent.assertCurrent();
    // An interrupted write can leave only an ignored staging file. Never
    // expose a partially written final marker as the durable cancellation.
    const temporary = join(custodyRoot, `cancelled-${randomBytes(16).toString("hex")}.tmp`);
    const fd = openSync(temporary, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify(cancellation(record))); fsyncSync(fd); } finally { closeSync(fd); }
    parent.assertCurrent();
    if (wasCancelled(record)) return;
    renameSync(temporary, cancelledPath);
    if (!wasCancelled(record)) fail("HQ_SELF_REGISTRATION_LOCAL_INVALID");
  };
  const current = record => {
    if (wasCancelled(record)) fail("HQ_SELF_REGISTRATION_CANCELLED");
    const c = config();
    if (hash(c) !== record.configHash || !same(source(), record.begin.source)) fail("HQ_SELF_REGISTRATION_SOURCE_CHANGED");
    const completed = receipt(record);
    if (!completed) {
      if (securityStore.getFirstOwnerStatus().available !== true) fail("HQ_SELF_REGISTRATION_NOT_EMPTY");
      assertEmpty();
    }
    if (!same(read(), record)) fail("HQ_SELF_REGISTRATION_LOCAL_CHANGED");
    return c;
  };
  const signed = body => ({ ...body, signature: sign("sha256", Buffer.from(canonicalizeJson(body)), { key: identity.privateKeyPem, dsaEncoding: "ieee-p1363" }).toString("base64url") });
  const remote = async (record, action, fields = {}) => {
    const c = current(record), body = action === "begin" ? record.begin : { schema: SCHEMA, organizationId: record.begin.organizationId,
      audienceId: record.begin.audienceId, action: `selfRegistration.${action}`, requestId: record.requestId, requestHash: record.requestHash, ...fields };
    const result = await exchange(c.endpoint, signed(body)); current(record);
    return checkedResult(result, record);
  };
  const readRemote = async (record, allowBegin = false) => {
    try { return await remote(record, "status"); }
    catch (e) { if (e.code !== "HQ_SELF_REGISTRATION_NOT_FOUND") throw e; return allowBegin ? remote(record, "begin") : null; }
  };
  const baseView = (record = null) => ({ available: true, state: record ? "pending" : "ready", requestId: record?.requestId ?? null,
    input: record ? structuredClone(record.begin.input) : null, accountRegistered: false, pcConnected: false, localPinConfigured: false,
    identity: { state: "not_started", expiresAt: null, canRestart: false }, connection: { configured: false, restartRequired: false }, localPinSetupRequired: false });
  const connectionValue = async (record, result) => {
    const c = current(record), p = result.pcConnection, r = result.result;
    if (result.state !== "registered" || p.state !== "connected") fail("HQ_SELF_REGISTRATION_PC_PENDING");
    const cert = await verifyHeadquartersPcCertificate(p.certificatePem, c.clientCaPem, { now, renewal: true }); current(record);
    if (cert.fingerprint256 !== p.pc.fingerprint256 || !new X509Certificate(cert.certificatePem).publicKey.export({ type: "spki", format: "der" })
      .equals(createPublicKey(identity.publicKeyPem).export({ type: "spki", format: "der" }))) fail("HQ_SELF_REGISTRATION_SOURCE_CHANGED");
    const value = { schema: SIGNED_PC_CONNECTION_PACKAGE_SCHEMA, transport: "signed_pc", label: `${record.begin.input.storeName} 본사 연결`,
      endpoint: c.endpoint, organizationId: c.organizationId, audienceId: c.audienceId, clientCertificate: cert.certificatePem,
      clientKey: identity.privateKeyPem, clientCa: c.clientCaPem, storeIds: [r.store.id], roles: ["director"],
      expiresAt: cert.validTo, directory: { organizationId: c.organizationId, audienceId: c.audienceId, localStoreId: storeId,
        loginScopes: [{ storeId: r.store.id, displayName: r.store.displayName }] }, issuerFingerprints: c.issuerFingerprints };
    return { value, checked: validateConnectionPackage(value, { now: now() }) };
  };
  const installed = (record, checked) => {
    current(record);
    if (!present(configPath)) return false;
    const loaded = loadHeadquartersConnection({ filename: configPath, storeId, now });
    if (loaded.code || !loaded.centralConfigured || loaded.credentials?.authorityConnection()?.destinationId !== checked.destinationId) fail("HQ_SELF_REGISTRATION_CONNECTION_EXISTS");
    return true;
  };
  const view = async (record, result) => {
    current(record); const dto = baseView(record), saved = receipt(record);
    if (!result) return dto;
    if (result.state === "pending") return { ...dto, identity: { state: "pending", expiresAt: result.pending.expiresAt, canRestart: result.canRestartIdentity === true } };
    dto.identity = { state: "verified", expiresAt: result.pending?.expiresAt ?? null, canRestart: result.canRestartIdentity === true }; dto.state = result.state;
    if (result.state === "verified" && Array.isArray(result.existingAccounts)) {
      if (!/^[a-f0-9]{64}$/.test(result.additionalStoreConfirmation ?? "")
        || result.existingAccounts.some(account => !directoryId(account.accountId) || !directoryLogin(account.loginName)
          || !directoryName(account.displayName) || !["director", "hq"].includes(account.role))) fail("HQ_SELF_REGISTRATION_RESPONSE_INVALID");
      dto.existingAccounts = result.existingAccounts;
      dto.additionalStoreConfirmation = result.additionalStoreConfirmation;
    }
    if (result.state !== "registered") return dto;
    dto.accountRegistered = true;
    if (result.pcConnection.state !== "connected") return { ...dto, state: "connection_pending", code: result.pcConnection.code };
    const { checked } = await connectionValue(record, result), configured = installed(record, checked);
    if (!configured) return { ...dto, state: "connection_pending" };
    if (saved && (saved.accountId !== result.result.account.id || saved.destinationId !== checked.destinationId)) fail("HQ_SELF_REGISTRATION_LOCAL_CHANGED");
    return { ...dto, state: saved ? "completed" : "pin_required", pcConnected: true, localPinConfigured: !!saved,
      connection: { configured: true, restartRequired: isRestartRequired() }, localPinSetupRequired: !saved,
      ...(saved ? { staff: saved.staff } : {}) };
  };
  const install = async (record, result) => {
    if (result.pcConnection?.state !== "connected") return view(record, result);
    const { value, checked } = await connectionValue(record, result);
    if (installed(record, checked)) return view(record, result);
    const assertUnconfigured = () => { current(record); if (present(configPath)) fail("HQ_SELF_REGISTRATION_CONNECTION_EXISTS"); };
    const context = { actor: { id: result.result.account.id, role: "director", authenticated: true, storeId },
      binding: { actorId: result.result.account.id, storeId, requestId: record.requestId, requestHash: record.requestHash }, assertCurrent: assertUnconfigured };
    const password = randomBytes(32).toString("base64url"), serialized = await encryptConnectionPackage(value, password);
    assertUnconfigured();
    const preview = await connectionSetup.handle({ action: "connection.inspect", storeId, serialized, password }, context);
    assertUnconfigured();
    if (preview.replacing || preview.confirmationValue !== checked.confirmationValue) fail("HQ_SELF_REGISTRATION_CONNECTION_EXISTS");
    const latest = await readRemote(record);
    if (!same(latest, result)) fail("HQ_SELF_REGISTRATION_RESPONSE_CHANGED");
    await connectionSetup.handle({ action: "connection.apply", storeId, jobId: preview.jobId, confirmationValue: preview.confirmationValue, confirmed: true }, context);
    return view(record, result);
  };
  const withPassword = async (record, run) => {
    current(record);
    const secrets = await readHeadquartersFirstConnectionSecrets(join(custodyRoot, "credential.json"), { scope: `self-registration/${record.requestId}`, secretNames: ["initialPassword"] });
    try {
      current(record); if (hash(secrets.initialPassword) !== record.begin.credentialHash) fail("HQ_SELF_REGISTRATION_LOCAL_CHANGED");
      return await run(secrets.initialPassword);
    } finally { secrets.initialPassword = ""; secrets.headquartersPassword = ""; }
  };
  const handle = async input => {
    if (!input || typeof input !== "object" || Array.isArray(input)) fail("HQ_SELF_REGISTRATION_INPUT_INVALID");
    const allowed = { status: ["action"], begin: ["action", "input", "confirmed"], "open-identity": ["action"], verify: ["action"],
      complete: ["action", "confirmed"], cancel: ["action", "confirmed"], connect: ["action"], "set-pin": ["action", "pin"], "restart-identity": ["action", "confirmed"] };
    const additional = input.action === "complete" && Object.hasOwn(input, "additionalStoreConfirmation") ? ["additionalStoreConfirmation"] : [];
    if (!allowed[input.action] || !exact(input, [...allowed[input.action], ...additional])
      || additional.length && !/^[a-f0-9]{64}$/.test(input.additionalStoreConfirmation ?? "")
      || ["begin", "complete", "cancel", "restart-identity"].includes(input.action) && input.confirmed !== true) fail("HQ_SELF_REGISTRATION_INPUT_INVALID");
    if (busy) fail("HQ_SELF_REGISTRATION_BUSY"); busy = true; activeGeneration = getGeneration();
    try {
      if (input.action === "status" && !loadConfig()?.enabled && !present(recordPath)) return { ...baseView(), available: false, state: "unavailable" };
      const c = config(); let record = read();
      if (record && wasCancelled(record)) {
        if (!["status", "cancel"].includes(input.action)) fail("HQ_SELF_REGISTRATION_CANCELLED");
        return { ...baseView(record), available: false, state: "cancelled" };
      }
      if (input.action === "begin") {
        const fields = inputValue(input.input);
        if (record && !same(record.begin.input, fields)) fail("HQ_SELF_REGISTRATION_INPUT_CHANGED");
        if (!record) {
          const s = source();
          if (securityStore.getFirstOwnerStatus().available !== true || present(configPath)) fail("HQ_SELF_REGISTRATION_NOT_EMPTY");
          assertEmpty();
          if (!present(custodyRoot)) await createEmployeeBackupPrivateDirectory(custodyRoot);
          const parent = inspectEmployeeBackupPrivatePath(custodyRoot, { directory: true });
          // The fixed local request ID survives a crash after vault creation.
          const requestId = `SELF-${hash({ source: s, configuration: c }).slice(0, 48)}`;
          const vault = join(custodyRoot, "credential.json");
          if (!present(vault)) await createHeadquartersFirstConnectionSecrets(vault, { scope: `self-registration/${requestId}` });
          const secrets = await readHeadquartersFirstConnectionSecrets(vault, { scope: `self-registration/${requestId}`, secretNames: ["initialPassword"] });
          try {
            if (!same(source(), s) || hash(config()) !== hash(c) || securityStore.getFirstOwnerStatus().available !== true) fail("HQ_SELF_REGISTRATION_SOURCE_CHANGED");
            assertEmpty(); parent.assertCurrent();
            const begin = { schema: SCHEMA, organizationId: c.organizationId, audienceId: c.audienceId, action: "selfRegistration.begin", requestId,
              input: fields, source: s, credentialHash: hash(secrets.initialPassword) };
            record = { schema: LOCAL_SCHEMA, requestId, requestHash: hash(begin), configHash: hash(c), begin };
            const fd = openSync(recordPath, "wx", 0o600);
            try { writeFileSync(fd, JSON.stringify(record)); fsyncSync(fd); } finally { closeSync(fd); }
          } finally { secrets.initialPassword = ""; secrets.headquartersPassword = ""; }
        }
        return view(record, await readRemote(record, true));
      }
      if (!record) {
        if (input.action !== "status") fail("HQ_SELF_REGISTRATION_NOT_FOUND");
        source(); assertEmpty();
        if (securityStore.getFirstOwnerStatus().available !== true || present(configPath)) fail("HQ_SELF_REGISTRATION_NOT_EMPTY");
        return baseView();
      }
      current(record);
      let result = await readRemote(record, ["open-identity", "verify"].includes(input.action));
      if (input.action === "cancel" || result?.state === "cancelled") {
        if (result?.state !== "cancelled") result = await remote(record, "cancel", { confirmed: true });
        if (result.state !== "cancelled") fail("HQ_SELF_REGISTRATION_UNCONFIRMED");
        current(record); saveCancellation(record); browserSession = null;
        return { ...baseView(record), available: false, state: "cancelled" };
      }
      if (input.action === "status") return view(record, result);
      if (input.action === "restart-identity") {
        if (!["pending", "verified"].includes(result?.state) || result.canRestartIdentity !== true) fail("HQ_SELF_REGISTRATION_RESTART_NOT_ALLOWED");
        browserSession = null;
        result = await remote(record, "restartIdentity", { identityVerificationId: result.pending.identityVerificationId, confirmed: true });
        return view(record, result);
      }
      if (input.action === "open-identity") {
        if (result?.state !== "pending") return view(record, result);
        if (Date.parse(result.pending.expiresAt) <= now()) fail("HQ_ADMIN_IDENTITY_EXPIRED");
        browserSession = { token: randomBytes(32).toString("base64url"), requestHash: record.requestHash, pending: result.pending,
          generation: getGeneration(), expiresAt: Math.min(Date.parse(result.pending.expiresAt), now() + 10 * 60000) };
        return { ...await view(record, result), identityOpened: true,
          nativeOpenUrl: `http://127.0.0.1:${getPort()}${STORE_SELF_REGISTRATION_BROWSER_PATH}?token=${browserSession.token}` };
      }
      if (input.action === "verify") {
        if (result?.state === "pending") result = await remote(record, "verify");
        return view(record, result);
      }
      if (["complete", "connect"].includes(input.action)) {
        if (!result || !["verified", "registered"].includes(result.state)) fail("HQ_SELF_REGISTRATION_IDENTITY_REQUIRED");
        if (input.action === "connect" && result.state !== "registered") fail("HQ_SELF_REGISTRATION_IDENTITY_REQUIRED");
        result = await withPassword(record, centralPassword => remote(record, "complete", { centralPassword, confirmed: true,
          ...(additional.length ? { additionalStoreConfirmation: input.additionalStoreConfirmation } : {}) }));
        return install(record, result);
      }
      if (input.action === "set-pin") {
        if (!/^\d{6}$/.test(input.pin ?? "")) fail("HQ_SELF_REGISTRATION_PIN_REQUIRED");
        if (result?.state !== "registered" || result.pcConnection.state !== "connected") fail("HQ_SELF_REGISTRATION_PC_PENDING");
        const { checked } = await connectionValue(record, result);
        if (!installed(record, checked)) fail("HQ_SELF_REGISTRATION_PC_PENDING");
        await securityStore.completeStoreSelfRegistration({ requestId: record.requestId, requestHash: record.requestHash, result: result.result,
          authority: result.pcConnection.authority, source: record.begin.source, destinationId: checked.destinationId, pin: input.pin,
          assertCurrent: () => { current(record); if (!installed(record, checked)) fail("HQ_SELF_REGISTRATION_PC_PENDING"); } });
        return view(record, result);
      }
      fail("HQ_SELF_REGISTRATION_INPUT_INVALID");
    } catch (error) { fail(safeCode(error.code)); }
    finally { if (Object.hasOwn(input, "pin")) input.pin = ""; busy = false; activeGeneration = null; }
  };
  return Object.freeze({
    handle,
    availability() {
      try { const record = read(); if (record && wasCancelled(record)) return { enabled: false, pending: false, cancelled: true };
        return { enabled: loadConfig()?.enabled === true, pending: !!record && !receipt(record) }; }
      catch (error) { return { enabled: false, pending: present(recordPath), code: safeCode(error.code) }; }
    },
    assertNoPending() { const record = read(); if (busy || record && !wasCancelled(record) && !receipt(record)) fail("HQ_SELF_REGISTRATION_IN_PROGRESS"); },
    async withCredentialForOwner({ staffId, context }, use) {
      if (!present(recordPath) || typeof use !== "function") fail("HQ_ADMIN_CREDENTIAL_UNAVAILABLE");
      const record = read(), saved = receipt(record);
      if (!saved || saved.accountId !== staffId || isRestartRequired()) fail("HQ_ADMIN_CREDENTIAL_UNAVAILABLE");
      current(record); context.assertCurrent();
      return withPassword(record, async password => {
        context.assertCurrent();
        const result = await use(password, { accountId: saved.accountId, loginName: record.begin.input.loginName,
          storeId: saved.centralStoreId, destinationId: saved.destinationId });
        context.assertCurrent(); current(record); return result;
      });
    },
    async loginForOwner({ staffId, credentials, context }) {
      if (!present(recordPath)) return null;
      const record = read(), saved = receipt(record);
      if (!saved || saved.accountId !== staffId) return null;
      current(record); context.assertCurrent();
      if (!credentials || isRestartRequired()) return { authenticated: false, code: "HQ_CONNECTION_RESTART_REQUIRED" };
      if (credentials.authorityConnection()?.destinationId !== saved.destinationId) fail("HQ_SELF_REGISTRATION_CONNECTION_EXISTS");
      try {
        await withPassword(record, password => credentials.login({ loginName: record.begin.input.loginName, password,
          storeId: saved.centralStoreId }, { ...context, loginProvenance: "self_registration", assertCurrent: () => { context.assertCurrent(); current(record); } }));
        context.assertCurrent(); return { authenticated: true };
      } catch (error) { context.assertCurrent(); return { authenticated: false, code: safeCode(error.code) }; }
    },
    async handleHttp(request, response) {
      const url = new URL(request.url, "http://127.0.0.1");
      if (url.pathname !== STORE_SELF_REGISTRATION_BROWSER_PATH) return false;
      if (request.method !== "GET" || request.headers.host !== `127.0.0.1:${getPort()}` || request.headers.origin
        || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket?.remoteAddress)
        || [...url.searchParams.keys()].join() !== "token" || !browserSession || browserSession.token !== url.searchParams.get("token")
        || browserSession.expiresAt <= now() || browserSession.generation !== getGeneration()) fail("HQ_SELF_REGISTRATION_BROWSER_EXPIRED");
      const record = read(); current(record);
      if (record.requestHash !== browserSession.requestHash) fail("HQ_SELF_REGISTRATION_SOURCE_CHANGED");
      const nonce = randomBytes(20).toString("base64"), body = page(browserSession.pending, nonce);
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff", "Content-Length": Buffer.byteLength(body), "Content-Security-Policy":
          `default-src 'none'; script-src 'nonce-${nonce}' https://cdn.portone.io; style-src 'nonce-${nonce}'; connect-src https://api.portone.io https://checkout-service.prod.iamport.co; frame-src https://*.portone.io https://*.kcp.co.kr https://*.danal.co.kr https://*.inicis.com; img-src data: https://cdn.portone.io; base-uri 'none'; object-src 'none'; frame-ancestors 'none'` });
      response.end(body); return true;
    },
  });
}
