import { decodeEasyPairingPayload, isEasyPairingPayload } from "./easyPairing.js";
import { assertLanApprovalAction, projectLanApprovalResult } from "../lanApprovalUi.js";
import { getLocalCredentialState } from "../localOperationUi.js";
import { isMasterStoreActor, isMasterHeadquartersActor } from "../domain/masterStoreAccess.js";
import { centralNativeActor } from '../domain/centralNativeActor.js';
import {
  PAIRED_LOCAL_AUTHORIZATION_SOURCE_ALIASES,
  PAIRED_ONLINE_AUTHORIZATION_SOURCE,
  PAIRED_MASTER_AUTHORIZATION_SOURCE,
  isOfflineAuthorAuthorizationId,
} from "../domain/offlineAuthorization.js";

const PAIRED_TRANSPORT = "paired_synthetic_tls";

const SAFE_STATUS_FIELDS = new Set([
  "platform",
  "desktopSuiteAvailable",
  "paired",
  "authenticated",
  "localAuthenticated",
  "deviceId",
  "realmId",
  "storeId",
  "actorId",
  "lastActorId",
  "actorRole",
  "actorDisplayName",
  "authorizationSource",
  "masterStoreContext",
  "masterIdentity",
  "localActorId",
  "localActorRole",
  "localAuthorizationId",
  "authMode",
  "lastHubVerifiedAt",
  "localCredentialAvailable",
  "attributionAuthGrantId",
  "pairingState",
  "profileState",
  "connectionState",
  "networkConnected",
  "staffPrivateConnected",
  "connectionPolicyState",
  "storeNetworkConfigured",
  "profileErrorCode",
  "logoutPending",
  "pcSessionRelease",
  "unpairConfirmationPending",
  "networkCleanupPending",
  "cleanupKind",
  "policySuggestionCleanupPending",
  "storeNetworkAutoJoin",
  "reauthRequired",
  "syntheticDataOnly",
  "realCustomerDataAllowed",
  "authorityInstanceId",
  "authorityRecoveryState",
  "recoveryRegistrationId",
  "recoveryReviewRequired",
  "legacyCredentialCount",
  "directoryVerificationPending",
  "benefitSessionGeneration",
  "benefitCurrentAuthorityVerified",
  "centralSessionExpiresAt",
  "pcCurrentSessionRevision",
  "customerHandoffActive",
  "staffFieldHome",
  "staffDeviceSecure",
  "localCustomerTablet",
  "localFieldRelayReady",
]);

function hasTauriRuntime() {
  return Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__);
}

async function loadInvoke() {
  if (!hasTauriRuntime()) return null;
  try {
    const api = await import("@tauri-apps/api/core");
    return typeof api.invoke === "function" ? api.invoke : null;
  } catch {
    return null;
  }
}

function normalizeError(error, fallbackCode = "PAIRED_HUB_ERROR") {
  if (error && typeof error === "object") {
    const code = String(error.code ?? fallbackCode).trim().toUpperCase();
    const message = error.message ?? String(error);
    return Object.assign(new Error(message), {
      code,
      details: error.details ?? null,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    });
  }
  return Object.assign(new Error(String(error ?? fallbackCode)), {
    code: fallbackCode,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  });
}

function safeStatus(status = {}, { nativeAvailable = true } = {}) {
  const platform = status.platform ?? (nativeAvailable
    ? (/Windows/i.test(globalThis.navigator?.userAgent ?? "") ? "windows" : "android")
    : "browser");
  const safe = {
    nativeAvailable,
    profile: nativeAvailable ? (platform === "windows" ? "desktop_local_hub" : "android_paired") : "legacy_localhost",
    transport: nativeAvailable ? PAIRED_TRANSPORT : "legacy_localhost",
    platform,
    desktopSuiteAvailable: nativeAvailable && platform === "windows" && status.desktopSuiteAvailable === true,
    paired: Boolean(status.paired),
    authenticated: Boolean(status.authenticated),
    localAuthenticated: status.localAuthenticated === true,
    deviceId: status.deviceId ?? null,
    realmId: status.realmId ?? null,
    storeId: status.storeId ?? null,
    actorId: status.actorId ?? null,
    lastActorId: status.lastActorId ?? status.actorId ?? null,
    actorRole: status.actorRole ?? null,
    actorDisplayName: status.actorDisplayName ?? null,
    authorizationSource: status.authorizationSource ?? null,
    masterStoreContext: status.masterStoreContext ? structuredClone(status.masterStoreContext) : null,
    masterIdentity: status.masterIdentity ? structuredClone(status.masterIdentity) : null,
    localActorId: status.localActorId ?? null,
    localActorRole: status.localActorRole ?? null,
    localAuthorizationId: status.localAuthorizationId ?? null,
    authMode: ["online", "local", "none"].includes(status.authMode)
      ? status.authMode
      : (status.authenticated ? "online" : status.localAuthenticated ? "local" : "none"),
    lastHubVerifiedAt: status.lastHubVerifiedAt ?? null,
    localCredentialAvailable: status.localCredentialAvailable === true,
    attributionAuthGrantId: status.attributionAuthGrantId ?? null,
    pairingState: status.pairingState ?? (status.paired ? "paired" : "unpaired"),
    profileState: status.profileState ?? (status.paired ? "paired_disconnected" : "unpaired"),
    connectionState: status.connectionState ?? (status.networkConnected ? "connected" : "disconnected"),
    networkConnected: status.networkConnected === true,
    staffPrivateConnected: platform === "android" && status.staffPrivateConnected === true,
    connectionPolicyState: ["ready", "awaiting_network", "wifi_disabled", "cleanup_pending"].includes(status.connectionPolicyState)
      ? status.connectionPolicyState
      : (status.networkCleanupPending === true ? "cleanup_pending" : status.networkConnected === true ? "ready" : "awaiting_network"),
    storeNetworkConfigured: status.storeNetworkConfigured === true,
    profileErrorCode: status.profileErrorCode ?? null,
    logoutPending: status.logoutPending === true,
    ...(platform === "windows" ? {
      pcSessionRelease: ["confirmed", "unconfirmed", "unverified", "not-resumable"].includes(status.pcSessionRelease)
        ? status.pcSessionRelease : null,
    } : {}),
    unpairConfirmationPending: status.unpairConfirmationPending === true,
    networkCleanupPending: status.networkCleanupPending === true,
    cleanupKind: status.networkCleanupPending === true ? "confirmed_unpair"
      : status.cleanupKind === "legacy_policy" || status.policySuggestionCleanupPending === true ? "legacy_policy" : null,
    policySuggestionCleanupPending: status.policySuggestionCleanupPending === true,
    storeNetworkAutoJoin: status.storeNetworkAutoJoin === true,
    reauthRequired: status.reauthRequired === true,
    authorityInstanceId: status.authorityInstanceId ?? null,
    authorityRecoveryState: status.authorityRecoveryState === "review_required" ? "review_required" : "none",
    recoveryRegistrationId: status.recoveryRegistrationId ?? null,
    recoveryReviewRequired: status.recoveryReviewRequired === true,
    legacyCredentialCount: Number.isSafeInteger(status.legacyCredentialCount) ? Math.max(0, status.legacyCredentialCount) : 0,
    directoryVerificationPending: status.directoryVerificationPending === true,
    benefitSessionGeneration: Number.isSafeInteger(status.benefitSessionGeneration) && status.benefitSessionGeneration >= 0
      ? status.benefitSessionGeneration : null,
    benefitCurrentAuthorityVerified: status.benefitCurrentAuthorityVerified === true,
    centralSessionExpiresAt: Number.isFinite(Date.parse(status.centralSessionExpiresAt)) ? status.centralSessionExpiresAt : null,
    pcCurrentSessionRevision: /^[a-f0-9]{64}$/.test(status.pcCurrentSessionRevision ?? '') ? status.pcCurrentSessionRevision : null,
    customerHandoffActive: status.customerHandoffActive === true,
    ...(nativeAvailable && platform === 'android' && status.paired === true && status.localCustomerTablet === true
      ? { localCustomerTablet: true } : {}),
    ...(nativeAvailable && platform === 'android' && status.paired === true && status.localFieldRelayReady === true
      ? { localFieldRelayReady: true } : {}),
    ...(nativeAvailable && platform === 'android' && typeof status.staffDeviceSecure === 'boolean'
      ? { staffDeviceSecure: status.staffDeviceSecure } : {}),
    ...(nativeAvailable && platform === 'android' && status.paired === true && status.customerHandoffActive === true
      && status.staffFieldHome === true ? { staffFieldHome: true } : {}),
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
  for (const key of Object.keys(safe)) {
    if (!SAFE_STATUS_FIELDS.has(key) && !["nativeAvailable", "profile", "transport"].includes(key)) {
      delete safe[key];
    }
  }
  if (safe.authenticated && safe.authorizationSource === PAIRED_MASTER_AUTHORIZATION_SOURCE) {
    const actor = { id: safe.actorId, role: safe.actorRole, storeId: safe.storeId, authenticated: true,
      authorizationSource: safe.authorizationSource, authGrantId: safe.attributionAuthGrantId,
      realmId: safe.realmId, deviceId: safe.deviceId, masterStoreContext: safe.masterStoreContext, masterIdentity: safe.masterIdentity };
    if (platform !== "windows" || !(isMasterStoreActor(actor) || isMasterHeadquartersActor(actor))) {
      throw normalizeError({ code: "AUTH_RESULT_INVALID", message: "본사 마스터의 현재 PC 인증 정보를 확인하지 못했습니다." });
    }
  }
  if (safe.customerHandoffActive) {
    Object.assign(safe, { authenticated: false, localAuthenticated: false, actorId: null, actorRole: null,
      actorDisplayName: null, authorizationSource: null, masterStoreContext: null, masterIdentity: null,
      lastActorId: null, localActorId: null, localActorRole: null, localAuthorizationId: null,
      attributionAuthGrantId: null, authMode: "none", centralSessionExpiresAt: null, localCredentialAvailable: false });
  }
  return safe;
}

async function invokePaired(command, args = {}, fallbackCode) {
  const invoke = await loadInvoke();
  if (!invoke) {
    throw normalizeError({ code: "NATIVE_UNAVAILABLE", message: "Android 설치형 paired hub를 사용할 수 없습니다." }, fallbackCode);
  }
  try {
    return await invoke(command, args);
  } catch (error) {
    throw normalizeError(error, fallbackCode);
  }
}

export async function getPairedHubStatus() {
  const invoke = await loadInvoke();
  if (!invoke) return safeStatus({}, { nativeAvailable: false });
  try {
    const status = await invoke("hub_status");
    return safeStatus(status, { nativeAvailable: true });
  } catch (error) {
    const code = error?.code ?? "";
    if (code === "PLATFORM_NOT_SUPPORTED") {
      return safeStatus({}, { nativeAvailable: false });
    }
    return {
      ...safeStatus({}, { nativeAvailable: true }),
      statusError: normalizeError(error, "STATUS_FAILED"),
    };
  }
}

export async function pairPairedHub({ pairingOffer, pairingCode, displayedFingerprint, easyPairingPayload }) {
  const payload = (easyPairingPayload || isEasyPairingPayload(pairingOffer))
    ? decodeEasyPairingPayload(easyPairingPayload || pairingOffer)
    : { pairingOffer, pairingCode, displayedFingerprint };
  const result = await invokePaired("hub_pair", {
    pairingOffer: payload.pairingOffer,
    pairingCode: payload.pairingCode,
    displayedFingerprint: payload.displayedFingerprint,
  }, "PAIR_FAILED");
  return safeStatus(result, { nativeAvailable: true });
}

export async function invokePairedBenefitExchange(input) {
  return invokePaired("hub_benefit_exchange", { input }, "BENEFIT_EXCHANGE_FAILED");
}

export const invokePairedBenefitEnqueue = input => invokePaired("hub_benefit_enqueue", { input }, "BENEFIT_EXCHANGE_FAILED");
export const invokePairedBenefitQueue = input => invokePaired("hub_benefit_queue", { input }, "BENEFIT_EXCHANGE_FAILED");
export const invokePairedAppointmentExchange = input => invokePaired("hub_appointment_exchange", { input }, "APPOINTMENT_EXCHANGE_FAILED");
export const invokeBookingInbox = input => invokePaired("hub_booking_inbox", { input }, "BOOKING_READ_FAILED");
export const invokePairedCloseRequestExchange = input => invokePaired("hub_close_request_exchange", { input }, "CLOSE_REQUEST_EXCHANGE_FAILED");
export const invokePairedCustomerSignatureExchange = input => invokePaired("hub_customer_signature_exchange", { input }, "CUSTOMER_SIGNATURE_EXCHANGE_FAILED");
export const invokePairedCustomerDataRequestExchange = input => invokePaired("hub_customer_data_request_exchange", { input }, "CUSTOMER_DATA_REQUEST_EXCHANGE_FAILED");
export const invokePairedStoreTrialExchange = input => invokePaired("hub_store_trial_exchange", { input }, "HQ_CONNECTION_FAILED");
export const invokePairedStoreSubscriptionExchange = input => invokePaired("hub_store_subscription_exchange", { input }, "HQ_CONNECTION_FAILED");
export const invokePairedStoreSupportSite = input => invokePaired("hub_store_support_site", { input }, "HQ_CONNECTION_FAILED");
export const invokePairedStoreSubscriptionSite = input => invokePaired("hub_store_subscription_site", { input }, "HQ_CONNECTION_FAILED");
export const invokePairedStorePaymentMethodRegistration = input => invokePaired("hub_store_payment_method_registration", { input }, "HQ_CONNECTION_FAILED");
export const invokePairedStorePlanExchange = input => invokePaired("hub_store_plan_exchange", { input }, "HQ_CONNECTION_FAILED");
export const invokePairedStoreWorkEntitlementExchange = input => invokePaired("hub_store_work_entitlement_exchange", { input }, "HQ_CONNECTION_FAILED");
export const invokePairedStoreWorkEntitlementStatus = input => invokePaired("hub_store_work_entitlement_status", { input }, "HQ_CONNECTION_FAILED");
export const invokePairedStoreDeviceUsageStatus = input => invokePaired("hub_store_device_usage_status", { input }, "HQ_CONNECTION_FAILED");
export const renewPairedStoreDeviceLease = () => invokePaired("hub_store_device_lease_renew", {}, "HQ_CONNECTION_FAILED");
export const releasePairedStoreDeviceLease = (input = {}) => invokePaired("hub_store_device_lease_release", input, "HQ_CONNECTION_FAILED");
export const invokePairedAppointmentEnqueue = input => invokePaired("hub_appointment_enqueue", { input }, "APPOINTMENT_EXCHANGE_FAILED");
export const invokePairedAppointmentQueue = input => invokePaired("hub_appointment_queue", { input }, "APPOINTMENT_EXCHANGE_FAILED");
export const invokePairedBusinessExchange = input => invokePaired("hub_business_exchange", { input }, "HQ_CONNECTION_FAILED");
export async function invokeWindowsInstallReceivedRelease(payload) {
  // Installation failures expose fixed state/code only, never native paths.
  const invoke = await loadInvoke();
  try {
    if (!invoke) throw { code: "NATIVE_UNAVAILABLE", installation: "not_started" };
    return await invoke("windows_install_received_release", { payload });
  } catch (error) {
    const code = typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{0,119}$/.test(error.code)
      ? error.code : "WINDOWS_INSTALL_FAILED";
    throw Object.assign(new Error("설치 인계 상태를 확인하지 못했습니다. 설치 결과를 다시 확인해주세요."), { code,
      ...(["not_started", "not_confirmed", "unknown"].includes(error?.installation) ? { installation: error.installation } : {}),
      ...(["restored", "pending"].includes(error?.recoveryState) ? { recoveryState: error.recoveryState } : {}) });
  }
}
export const invokePairedArchive = input => invokePaired("hub_archive", { input }, "ARCHIVE_FAILED");

export async function pairPairedHubFromQr({ qrPayload } = {}) {
  const result = await invokePaired("hub_pair", {
    qrPayload,
    scanQr: !String(qrPayload ?? "").trim(),
  }, "PAIR_FAILED");
  return safeStatus(result, { nativeAvailable: true });
}

export async function reconnectPairedHubSaved({ allowStoreNetworkSwitch = false } = {}) {
  const result = await invokePaired("hub_reconnect", { allowStoreNetworkSwitch: allowStoreNetworkSwitch === true }, "RECONNECT_FAILED");
  return safeStatus(result, { nativeAvailable: true });
}

export async function reconnectPairedHubFromQr({ confirmIdentityRecovery = false } = {}) {
  const result = await invokePaired("hub_refresh_profile_from_qr", { confirmIdentityRecovery: confirmIdentityRecovery === true }, "RECONNECT_FAILED");
  return safeStatus(result, { nativeAvailable: true });
}

export async function pairPairedHubNearby({ reconnect = false } = {}) {
  const result = await invokePaired("hub_pair_nearby", { reconnect }, reconnect ? "RECONNECT_FAILED" : "PAIR_FAILED");
  return safeStatus(result, { nativeAvailable: true });
}

export async function openPairedHubPermissionSettings() {
  return invokePaired("hub_open_permission_settings", {}, "PERMISSION_SETTINGS_UNAVAILABLE");
}

export async function requestLanApproval(action, payload = {}) {
  assertLanApprovalAction(action);
  const result = await invokePaired("hub_lan_approval", { action, payload }, "LAN_APPROVAL_FAILED");
  const safe = projectLanApprovalResult(result);
  if (result.state === "completed") {
    if (action !== "complete" || result.status?.paired !== true) throw normalizeError({ code: "LAN_APPROVAL_INVALID_RESPONSE" });
    safe.status = safeStatus(result.status);
  }
  return safe;
}

export async function authenticatePairedHub({ staffId, pin, centralSessionHours }) {
  const result = await invokePaired("hub_authenticate", { staffId, pin, ...(centralSessionHours === undefined ? {} : { centralSessionHours }) }, "AUTH_FAILED");
  const role = String(result.role ?? "").trim();
  const storeId = String(result.storeId ?? "").trim();
  const requestedActorId = String(staffId ?? "").trim();
  const actorId = String(result.actorId ?? "").trim();
  const authorizationId = String(result.attributionAuthGrantId ?? "").trim();
  const authorizationSource = result.authorizationSource ?? PAIRED_ONLINE_AUTHORIZATION_SOURCE;
  const localActorId = String(result.localActorId ?? actorId).trim();
  const localActorRole = String(result.localActorRole ?? role).trim();
  const localAuthorizationId = String(result.localAuthorizationId ?? authorizationId).trim();
  if (!["therapist", "director", "hq"].includes(role)
    || !storeId
    || !actorId
    || actorId !== requestedActorId
    || authorizationSource !== PAIRED_ONLINE_AUTHORIZATION_SOURCE
    || !authorizationId
    || (result.localAuthenticated === true && (!isOfflineAuthorAuthorizationId(authorizationId)
      || localActorId !== actorId
      || localActorRole !== role
      || localAuthorizationId !== authorizationId))) {
    throw normalizeError({
      code: "AUTH_RESULT_INVALID",
      message: "PC 허브 인증 결과의 직원·역할·원작성자 권한 정보가 올바르지 않습니다.",
    }, "AUTH_FAILED");
  }
  return {
    authenticated: true,
    localAuthenticated: result.localAuthenticated === true,
    id: actorId,
    displayName: result.displayName ?? null,
    role,
    storeId,
    authGrantId: authorizationId,
    grantExpiresAt: result.expiresAt ?? null,
    authorizationSource,
    localActorId: result.localAuthenticated === true ? localActorId : null,
    localActorRole: result.localAuthenticated === true ? localActorRole : null,
    localAuthorizationId: result.localAuthenticated === true ? localAuthorizationId : null,
    benefitSessionGeneration: Number.isSafeInteger(result.benefitSessionGeneration) && result.benefitSessionGeneration >= 0 ? result.benefitSessionGeneration : null,
    benefitCurrentAuthorityVerified: result.benefitCurrentAuthorityVerified === true,
    authMode: result.authMode ?? "online",
    localCredentialAvailable: result.localCredentialAvailable === true,
    deviceId: result.deviceId ?? null,
    realmId: result.realmId ?? null,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
}

export async function authenticatePairedHubAccount({ loginName, pin, mode = "online", centralSessionHours }) {
  if (typeof loginName !== "string" || loginName !== loginName.trim() || !loginName || loginName.length > 120
    || typeof pin !== "string" || !/^\d{6}$/.test(pin) || mode !== "online") {
    throw normalizeError({ code: "HQ_MASTER_LOGIN_INVALID", message: "계정명과 6자리 PIN을 확인해주세요." });
  }
  const result = await invokePaired("hub_authenticate_account", { loginName, pin, ...(centralSessionHours === undefined ? {} : { centralSessionHours }) }, "HQ_MASTER_LOGIN_FAILED");
  const actor = { id: result.actorId, displayName: result.displayName, role: result.role, storeId: result.storeId,
    authenticated: true, localAuthenticated: false, authorizationSource: result.authorizationSource,
    authGrantId: result.attributionAuthGrantId, grantExpiresAt: result.expiresAt,
    realmId: result.realmId, deviceId: result.deviceId,
    masterStoreContext: result.masterStoreContext ?? null, masterIdentity: result.masterIdentity ?? null,
    benefitSessionGeneration: result.benefitSessionGeneration ?? null, authMode: "online" };
  if (actor.authorizationSource !== PAIRED_MASTER_AUTHORIZATION_SOURCE || !actor.realmId || !actor.deviceId
    || !Number.isFinite(Date.parse(actor.grantExpiresAt)) || !(isMasterStoreActor(actor) || isMasterHeadquartersActor(actor))) {
    throw normalizeError({ code: "AUTH_RESULT_INVALID", message: "서버가 확인한 본사 마스터 로그인 결과가 올바르지 않습니다." });
  }
  return actor;
}

export const getPairedEmailLoginStatus = () => invokePaired("hub_email_login", { input: { action: "status" } }, "HQ_EMAIL_LOGIN_UNAVAILABLE");
export const pcAutomaticLogin = {
  status: () => invokePaired("hub_email_login", { input: { action: "auto-login-status" } }, "PC_AUTOMATIC_LOGIN_UNAVAILABLE"),
  set: ({ enabled, expectedGrantId }) => invokePaired("hub_email_login", { input: { action: "auto-login-set", enabled, expectedGrantId } }, "PC_AUTOMATIC_LOGIN_STORAGE_FAILED"),
  clear: () => invokePaired("hub_email_login", { input: { action: "auto-login-clear" } }, "PC_AUTOMATIC_LOGIN_STORAGE_FAILED"),
  async resume() {
    return centralNativeActor(await invokePaired("hub_email_login", { input: { action: "auto-login-resume" } }, "PC_AUTOMATIC_LOGIN_CHANGED"));
  },
};
export const getPcLocalWorkStatus = () => invokePaired("hub_email_login", { input: { action: "local-work-status" } }, "PC_LOCAL_WORK_UNAVAILABLE");
export const forgetPcLocalWorkPassword = () => invokePaired("hub_email_login", { input: { action: "local-work-forget" } }, "PC_LOCAL_WORK_UNAVAILABLE");
export const configurePcLocalWork = ({ staffId, expectedGrantId, password }) => invokePaired("hub_email_login",
  { input: { action: "local-work-setup", staffId, expectedGrantId, password } }, "PC_LOCAL_WORK_UNAVAILABLE");
export async function authenticatePcLocalWork({ staffId, password, centralSessionHours, rememberOnPc, rememberWorkPassword, useRememberedPassword }) {
  const passwordInput = useRememberedPassword ? { useRememberedPassword: true } : {
    password, ...(typeof rememberWorkPassword === "boolean" ? { rememberWorkPassword } : {}),
  };
  const result = await invokePaired("hub_email_login", { input: { action: "local-work-unlock", staffId, centralSessionHours, ...passwordInput,
    ...(typeof rememberOnPc === "boolean" ? { rememberOnPc } : {}) } }, "PC_LOCAL_WORK_UNAVAILABLE");
  const actor = centralNativeActor(result);
  if (actor.localWork !== true || actor.id !== staffId) throw normalizeError({ code: "AUTH_RESULT_INVALID" });
  if (["off", "saved", "not-saved"].includes(result.automaticLoginPreference)) {
    actor.automaticLoginPreference = result.automaticLoginPreference;
  }
  if (["off", "saved", "not-saved"].includes(result.rememberedPasswordPreference)) {
    actor.rememberedPasswordPreference = result.rememberedPasswordPreference;
  }
  return actor;
}
export const mobileSocialLogin = (action, input = {}) => invokePaired('hub_social_login', { input: { ...input, action } }, 'HQ_CENTRAL_SOCIAL_UNAVAILABLE');
export async function observePcCurrentMobileSession() {
  const value = await invokePaired('hub_email_login', { input: { action: 'pc-current-status' } }, 'HQ_PC_CURRENT_SESSION_UNAVAILABLE');
  const current = value?.current;
  if (value?.available !== true || current !== null && (!current || !/^[a-f0-9]{64}$/.test(current.sessionRevision ?? '')
    || typeof current.staffId !== 'string' || !current.staffId || !['director', 'therapist'].includes(current.role)
    || typeof current.storeId !== 'string' || !current.storeId || !Number.isFinite(Date.parse(current.expiresAt)))) {
    throw normalizeError({ code: 'AUTH_RESULT_INVALID' });
  }
  return { available: true, current: current ? { staffId: current.staffId, displayName: current.displayName,
    role: current.role, storeId: current.storeId, sessionRevision: current.sessionRevision, expiresAt: current.expiresAt } : null };
}
export async function adoptPcCurrentMobileSession(expectedRevision) {
  if (!/^[a-f0-9]{64}$/.test(expectedRevision ?? '')) throw normalizeError({ code: 'AUTH_RESULT_INVALID' });
  const value = await invokePaired('hub_email_login', { input: { action: 'pc-current-adopt', expectedRevision } }, 'HQ_PC_CURRENT_SESSION_UNAVAILABLE');
  if (value?.pcCurrentSessionRevision !== expectedRevision) throw normalizeError({ code: 'AUTH_RESULT_INVALID' });
  return centralNativeActor(value);
}
export async function authenticatePairedEmail({ email, password, resume = false, centralSessionHours = 8 }) {
  const input = resume ? { action: "resume" } : { action: "login", email, password, centralSessionHours };
  const result = await invokePaired("hub_email_login", { input }, "HQ_AUTH_INVALID_CREDENTIALS");
  return centralNativeActor(result);
}

export async function authenticatePairedHubLocal({ staffId, pin }) {
  const result = await invokePaired("hub_local_authenticate", { staffId, pin }, "LOCAL_AUTH_FAILED");
  const role = String(result.role ?? "").trim();
  const storeId = String(result.storeId ?? "").trim();
  const requestedActorId = String(staffId ?? "").trim();
  const actorId = String(result.actorId ?? "").trim();
  const localActorId = String(result.localActorId ?? actorId).trim();
  const localActorRole = String(result.localActorRole ?? role).trim();
  const authorizationId = String(result.localAuthorizationId ?? result.attributionAuthGrantId ?? "").trim();
  const attributionId = String(result.attributionAuthGrantId ?? authorizationId).trim();
  const authorizationSource = result.authorizationSource ?? "paired-native-local-pin";
  if (result.localAuthenticated !== true
    || !actorId
    || actorId !== requestedActorId
    || localActorId !== actorId
    || localActorRole !== role
    || !["therapist", "director", "hq"].includes(role)
    || !storeId
    || !isOfflineAuthorAuthorizationId(authorizationId)
    || attributionId !== authorizationId
    || !PAIRED_LOCAL_AUTHORIZATION_SOURCE_ALIASES.includes(authorizationSource)) {
    throw normalizeError({
      code: "LOCAL_AUTH_RESULT_INVALID",
      message: "기기에 등록된 직원의 로컬 인증 결과가 올바르지 않습니다.",
    }, "LOCAL_AUTH_FAILED");
  }
  return {
    authenticated: false,
    localAuthenticated: true,
    id: actorId,
    displayName: result.displayName ?? null,
    role,
    storeId,
    authGrantId: authorizationId,
    localAuthorizationId: authorizationId,
    benefitSessionGeneration: Number.isSafeInteger(result.benefitSessionGeneration) && result.benefitSessionGeneration >= 0 ? result.benefitSessionGeneration : null,
    benefitCurrentAuthorityVerified: result.benefitCurrentAuthorityVerified === true,
    authorizationSource,
    grantExpiresAt: null,
    deviceId: result.deviceId ?? null,
    realmId: result.realmId ?? null,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
}

export async function getPairedHubStaffDirectory() {
  const result = await invokePaired("hub_staff_directory", {}, "STAFF_DIRECTORY_FAILED");
  if (!Array.isArray(result.staffMembers) || !String(result.realmId ?? "").startsWith("demo-")) {
    throw normalizeError({ code: "STAFF_DIRECTORY_INVALID", message: "PC 직원 명단을 확인하지 못했습니다." });
  }
  const staffMembers = result.staffMembers.map((staff) => {
    const id = String(staff.id ?? staff.staffId ?? "").trim();
    if (!id || !["therapist", "director", "hq"].includes(staff.role) || !staff.storeId) {
      throw normalizeError({ code: "STAFF_DIRECTORY_INVALID", message: "PC 직원 명단 형식이 올바르지 않습니다." });
    }
    return {
      id,
      displayName: String(staff.displayName ?? id),
      role: staff.role,
      storeId: String(staff.storeId),
      employmentState: staff.employmentState ?? "active",
      localCredentialAvailable: staff.localCredentialAvailable === true,
      localCredentialState: getLocalCredentialState(staff),
      authorityState: staff.authorityState === "legacy_local_only" ? "legacy_local_only" : "current",
      transmissionPolicy: staff.transmissionPolicy === "manager_review_required" ? "manager_review_required" : "normal",
      ...(typeof staff.pcPinAvailable === "boolean" ? { pcPinAvailable: staff.pcPinAvailable } : {}),
      source: result.cached === true ? "native-local-directory" : "pc-hub-directory",
    };
  });
  const supportingAuthors = Array.isArray(result.supportingAuthors) ? result.supportingAuthors.filter(author =>
    typeof author?.id === "string" && typeof author.displayName === "string" && typeof author.storeId === "string" && author.role === "hq" && author.type === "hq_master")
    .map(({ id, displayName, storeId, role, type }) => ({ id, displayName, storeId, role, type })) : [];
  return { staffMembers, supportingAuthors, realmId: result.realmId, deviceId: result.deviceId ?? null,
    cached: result.cached === true, lastHubVerifiedAt: result.lastHubVerifiedAt ?? null };
}

export async function getPairedHubLocalStaffDirectory() {
  const result = await invokePaired("hub_local_staff_directory", {}, "LOCAL_STAFF_DIRECTORY_FAILED");
  const realmId = String(result.realmId ?? "").trim();
  const deviceId = String(result.deviceId ?? "").trim();
  const storeId = String(result.storeId ?? "").trim();
  if (result.cached !== true || result.syntheticDataOnly !== true || result.realCustomerDataAllowed !== false
    || !Array.isArray(result.staffMembers) || !realmId.startsWith("demo-") || !deviceId || !storeId) {
    throw normalizeError({ code: "LOCAL_STAFF_DIRECTORY_INVALID", message: "기기에 저장된 직원 명단 형식이 올바르지 않습니다." });
  }
  const staffMembers = result.staffMembers.map((staff) => {
    const id = String(staff.id ?? staff.staffId ?? "").trim();
    const staffId = String(staff.staffId ?? id).trim();
    const staffStoreId = String(staff.storeId ?? "").trim();
    const authVersion = Number(staff.authVersion);
    if (!id || staffId !== id || !["therapist", "director", "hq"].includes(staff.role)
      || !["active", "leave", "departed"].includes(staff.employmentState)
      || !staffStoreId || staffStoreId !== storeId || !Number.isInteger(authVersion) || authVersion < 1) {
      throw normalizeError({ code: "LOCAL_STAFF_DIRECTORY_INVALID", message: "기기에 저장된 직원 명단의 직원 정보가 올바르지 않습니다." });
    }
    return {
      id,
      staffId,
      displayName: String(staff.displayName ?? id),
      role: staff.role,
      storeId: staffStoreId,
      employmentState: staff.employmentState ?? "active",
      authVersion,
      localCredentialAvailable: staff.localCredentialAvailable === true,
      localCredentialState: getLocalCredentialState(staff),
      authorityState: staff.authorityState === "legacy_local_only" ? "legacy_local_only" : "current",
      transmissionPolicy: staff.transmissionPolicy === "manager_review_required" ? "manager_review_required" : "normal",
      source: "native-local-directory",
    };
  });
  return {
    realmId,
    deviceId,
    storeId,
    staffMembers,
    cached: true,
    lastHubVerifiedAt: result.lastHubVerifiedAt ?? null,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
}

export async function managePairedHubStaff(input) {
  return invokePaired("hub_manage_staff", { input }, "STAFF_MANAGEMENT_FAILED");
}

export async function requestPairedEditSession(request) {
  return invokePaired("hub_edit_session", { request }, "EDIT_SESSION_FAILED");
}

export async function logoutPairedHubStaff({ reason = "explicit_logout" } = {}) {
  const result = await invokePaired("hub_logout", { reason: reason === "idle_lock" ? reason : "explicit_logout" }, "LOGOUT_FAILED");
  return safeStatus(result, { nativeAvailable: true });
}

export async function unpairPairedHub({ staffId, pin, reason }) {
  const result = await invokePaired("hub_unpair", { staffId, pin, reason }, "UNPAIR_FAILED");
  return safeStatus(result, { nativeAvailable: true });
}

const SYNC_QUEUE_STATES = new Set([
  "queued", "transferring", "awaiting_network", "awaiting_auth", "review_required", "acknowledged",
]);
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeSyncQueueTimestamp(value, { nullable = false, message } = {}) {
  if (value == null) {
    if (nullable) return null;
    throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message });
  }
  let timestamp;
  if (typeof value === "number") {
    timestamp = Number.isSafeInteger(value) && value >= 0 ? value : NaN;
  } else if (typeof value === "string" && value.trim()) {
    timestamp = Date.parse(value);
  } else {
    timestamp = NaN;
  }
  const normalized = new Date(timestamp);
  if (!Number.isFinite(timestamp) || timestamp < 0 || Number.isNaN(normalized.getTime())) {
    throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message });
  }
  return normalized.toISOString();
}

function normalizeSyncQueueScope(scope, { nullable = true } = {}) {
  if (scope == null && nullable) return null;
  const realmId = String(scope?.realmId ?? "").trim();
  const deviceId = String(scope?.deviceId ?? "").trim();
  const storeId = String(scope?.storeId ?? "").trim();
  if (!realmId.startsWith("demo-") || !deviceId || !storeId) {
    throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 큐 scope가 올바르지 않습니다." });
  }
  return { realmId, deviceId, storeId };
}

function normalizeSyncQueueStatus(result) {
  const counts = result?.counts;
  const operations = result?.operations;
  if (!counts || !Array.isArray(operations)
    || !Number.isSafeInteger(result.pendingCount) || result.pendingCount < 0
    || !Number.isSafeInteger(result.resultCount) || result.resultCount < 0
    || !Number.isSafeInteger(result.lastPulledServerSeq) || result.lastPulledServerSeq < 0
    || !Number.isSafeInteger(result.jobAttemptCount) || result.jobAttemptCount < 0) {
    throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 큐 상태가 올바르지 않습니다." });
  }
  for (const state of SYNC_QUEUE_STATES) {
    if (!Number.isSafeInteger(counts[state]) || counts[state] < 0) {
      throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 큐 집계가 올바르지 않습니다." });
    }
  }
  const safeOperations = operations.map((operation) => {
    const operationId = String(operation?.operationId ?? "").trim();
    const nextAttemptAt = normalizeSyncQueueTimestamp(operation?.nextAttemptAt, {
      nullable: true,
      message: "기기 동기화 큐 항목이 올바르지 않습니다.",
    });
    if (!operationId || !SYNC_QUEUE_STATES.has(operation.state)
      || !Number.isSafeInteger(operation.attemptCount) || operation.attemptCount < 0) {
      throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 큐 항목이 올바르지 않습니다." });
    }
    return {
      operationId,
      state: operation.state,
      attemptCount: operation.attemptCount,
      lastErrorCode: operation.lastErrorCode ?? null,
      nextAttemptAt,
    };
  });
  const copies = result.customerDataRequestCopies ?? [];
  if (!Array.isArray(copies)) {
    throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "고객정보 사본 확인 결과가 올바르지 않습니다." });
  }
  const scope = normalizeSyncQueueScope(result.scope);
  const customerDataRequestCopies = copies.map((copy) => {
    const copyScope = normalizeSyncQueueScope(copy?.scope);
    if (copy?.schema !== "customer-native-queue-cleanup-v1" || !copyScope
      || (scope && Object.keys(scope).some(key => scope[key] !== copyScope[key]))
      || ![copy.requestId, copy.customerId].every(value => typeof value === "string" && value.trim())
      || ![copy.targetHash, copy.requestHash].every(value => /^sha256:[A-Za-z0-9_-]{43}$/.test(value))
      || copy.state !== "partial" || copy.allCopiesCleaned !== false || copy.indexedDbState !== "unverified"
      || !Number.isSafeInteger(copy.checkedAt) || copy.checkedAt < 0 || !Array.isArray(copy.items)) {
      throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "고객정보 사본 확인 근거가 올바르지 않습니다." });
    }
    const items = copy.items.map((item) => {
      if (!item || !["entries", "results", "archivedEntries", "archivedResults"].includes(item.area)
        || typeof item.id !== "string" || !item.id.trim()
        || !["applied", "pending", "unaffected"].includes(item.state)
        || ![null, "original_not_confirmed", "source_mismatch"].includes(item.reason)) {
        throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "고객정보 사본별 확인 결과가 올바르지 않습니다." });
      }
      return { area: item.area, id: item.id, state: item.state, reason: item.reason };
    });
    return { schema: copy.schema, scope: copyScope, requestId: copy.requestId, customerId: copy.customerId,
      targetHash: copy.targetHash, requestHash: copy.requestHash, state: "partial", allCopiesCleaned: false,
      indexedDbState: "unverified", checkedAt: copy.checkedAt, items };
  });
  return {
    counts: Object.fromEntries([...SYNC_QUEUE_STATES].map((state) => [state, counts[state]])),
    pendingCount: result.pendingCount,
    resultCount: result.resultCount,
    lastPulledServerSeq: result.lastPulledServerSeq,
    scope,
    jobAttemptCount: result.jobAttemptCount,
    operations: safeOperations,
    retryScheduled: result.retryScheduled === true,
    customerDataRequestCopies,
  };
}

export async function enqueuePairedSyncOperations({ operations, lastPulledServerSeq }) {
  const result = await invokePaired("sync_enqueue", { operations, lastPulledServerSeq }, "SYNC_ENQUEUE_FAILED");
  const acceptedOperationIds = Array.isArray(result?.acceptedOperationIds) ? result.acceptedOperationIds.map(String) : null;
  const duplicateOperationIds = Array.isArray(result?.duplicateOperationIds) ? result.duplicateOperationIds.map(String) : null;
  if (result?.durableReplica !== true || result?.pcAcknowledged !== false
    || !acceptedOperationIds || !duplicateOperationIds || !result.queueStatus) {
    throw normalizeError({ code: "SYNC_ENQUEUE_RESULT_INVALID", message: "기기 동기화 큐 접수 결과가 올바르지 않습니다." });
  }
  return {
    durableReplica: true,
    pcAcknowledged: false,
    acceptedOperationIds,
    duplicateOperationIds,
    queueStatus: normalizeSyncQueueStatus(result.queueStatus),
  };
}

export async function getPairedSyncQueueStatus() {
  return normalizeSyncQueueStatus(await invokePaired("sync_queue_status", {}, "SYNC_QUEUE_STATUS_FAILED"));
}

export async function getPairedSyncQueueResults() {
  const result = await invokePaired("sync_queue_results", {}, "SYNC_QUEUE_RESULTS_FAILED");
  if (!Array.isArray(result?.results) || result.count !== result.results.length) {
    throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 결과 journal이 올바르지 않습니다." });
  }
  const scope = normalizeSyncQueueScope(result.scope);
  if (result.results.length > 0 && !scope) {
    throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 결과 journal scope가 없습니다." });
  }
  const results = result.results.map((entry) => {
    const receiptId = String(entry?.receiptId ?? "").trim();
    const operationIds = Array.isArray(entry?.operationIds) ? entry.operationIds.map(String) : null;
    const createdAt = normalizeSyncQueueTimestamp(entry?.createdAt, {
      message: "기기 동기화 결과 receipt가 올바르지 않습니다.",
    });
    if (!UUID_V4_PATTERN.test(receiptId) || !operationIds?.length || new Set(operationIds).size !== operationIds.length
      || !entry.response) {
      throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 결과 receipt가 올바르지 않습니다." });
    }
    const entryScope = normalizeSyncQueueScope(entry.scope, { nullable: false });
    if (scope && JSON.stringify(entryScope) !== JSON.stringify(scope)) {
      throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 receipt scope가 journal과 일치하지 않습니다." });
    }
    let authority = null;
    if (entry.authority != null) {
      const { authorityInstanceId, recoveryRegistrationId } = entry.authority;
      if (typeof authorityInstanceId !== "string" || !authorityInstanceId.trim()
        || typeof recoveryRegistrationId !== "string" || !recoveryRegistrationId.trim()) {
        throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 결과의 PC 등록 확인 정보가 올바르지 않습니다." });
      }
      authority = { authorityInstanceId, recoveryRegistrationId };
    }
    return { receiptId, operationIds, response: entry.response, createdAt, scope: entryScope, authority };
  });
  return { results, count: results.length, scope };
}

export async function acknowledgePairedSyncQueueResults({ receiptIds }) {
  if (!Array.isArray(receiptIds) || receiptIds.length > 100
    || receiptIds.some((receiptId) => !UUID_V4_PATTERN.test(String(receiptId)))) {
    throw normalizeError({ code: "INVALID_RECEIPTS", message: "기기 동기화 receipt ID가 올바르지 않습니다." });
  }
  const result = await invokePaired("sync_queue_acknowledge", { receiptIds }, "SYNC_QUEUE_ACKNOWLEDGE_FAILED");
  if (!Array.isArray(result?.acknowledgedReceiptIds) || !Array.isArray(result?.missingReceiptIds)
    || !Number.isSafeInteger(result.remainingResultCount) || result.remainingResultCount < 0) {
    throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 receipt 확인 결과가 올바르지 않습니다." });
  }
  return {
    acknowledgedReceiptIds: result.acknowledgedReceiptIds.map(String),
    missingReceiptIds: result.missingReceiptIds.map(String),
    remainingResultCount: result.remainingResultCount,
  };
}

export async function retryPairedSyncQueue({ allowStoreNetworkSwitch = false } = {}) {
  const result = await invokePaired("sync_queue_retry", {
    allowStoreNetworkSwitch: allowStoreNetworkSwitch === true,
  }, "SYNC_QUEUE_RETRY_FAILED");
  if (typeof result?.requested !== "boolean" || !result.queueStatus) {
    throw normalizeError({ code: "SYNC_QUEUE_RESULT_INVALID", message: "기기 동기화 재시도 결과가 올바르지 않습니다." });
  }
  return { requested: result.requested, queueStatus: normalizeSyncQueueStatus(result.queueStatus) };
}

export function createPairedHubTransport({ durableQueue = false, allowStoreNetworkSwitch = false } = {}) {
  const transport = {
    push: ({ operations, lastPulledServerSeq, syncRequestId }) => invokePaired("sync_push", {
      operations,
      lastPulledServerSeq,
      ...(syncRequestId ? { syncRequestId } : {}),
    }, "SYNC_PUSH_FAILED"),
    pull: ({ afterServerSeq, limit, highWatermarkServerSeq, allowStoreNetworkSwitch: requestNetworkSwitch, syncRequestProgress, customerDeviceResults, customerUseControlAcks }) => invokePaired("sync_pull", {
      cursor: { afterServerSeq, highWatermarkServerSeq },
      limit,
      allowStoreNetworkSwitch: allowStoreNetworkSwitch === true || requestNetworkSwitch === true,
      ...(syncRequestProgress ? { syncRequestProgress } : {}),
      ...(customerDeviceResults?.length ? { customerDeviceResults } : {}),
      ...(customerUseControlAcks?.length ? { customerUseControlAcks } : {}),
    }, "SYNC_PULL_FAILED"),
  };
  if (durableQueue) {
    transport.queue = Object.freeze({
      enqueue: enqueuePairedSyncOperations,
      status: getPairedSyncQueueStatus,
      results: getPairedSyncQueueResults,
      acknowledge: acknowledgePairedSyncQueueResults,
      retry: retryPairedSyncQueue,
    });
  }
  return transport;
}

function validateWorkroomPushResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)
    || !Array.isArray(result.acknowledgements) || result.acknowledgements.length > 100) {
    throw normalizeError({ code: "WORKROOM_INVALID_RESPONSE", message: "PC 업무 ACK 형식이 올바르지 않습니다." });
  }
  for (const ack of result.acknowledgements) {
    if (!ack || typeof ack !== "object" || Array.isArray(ack)
      || !String(ack.operationId ?? "").trim() || !/^sha256:[A-Za-z0-9_-]{43}$/u.test(String(ack.payloadHash ?? ""))
      || !["received", "duplicate", "conflict", "rejected"].includes(ack.status)) {
      throw normalizeError({ code: "WORKROOM_INVALID_RESPONSE", message: "PC 업무 ACK 항목이 올바르지 않습니다." });
    }
  }
  return result;
}

function validateWorkroomPullResult(result, limit) {
  if (!result || typeof result !== "object" || Array.isArray(result)
    || !Array.isArray(result.changes) || result.changes.length > limit
    || !Number.isSafeInteger(result.nextAfterServerSeq) || result.nextAfterServerSeq < 0
    || !Number.isSafeInteger(result.highWatermarkServerSeq) || result.highWatermarkServerSeq < result.nextAfterServerSeq
    || typeof result.hasMore !== "boolean") {
    throw normalizeError({ code: "WORKROOM_INVALID_RESPONSE", message: "PC 업무 delta 형식이 올바르지 않습니다." });
  }
  for (const change of result.changes) {
    if (!change || typeof change !== "object" || Array.isArray(change)
      || !Number.isSafeInteger(change.serverSeq) || change.serverSeq < 1
      || !String(change.operationId ?? "").trim() || !String(change.entityId ?? "").trim()
      || !["reservation", "payment_record", "refund_request", "material_record", "policy_quote", "payment_projection", "manager_policy_projection"].includes(change.kind)
      || !String(change.storeId ?? "").trim()
      || !Number.isSafeInteger(change.revision) || change.revision < 1
      || !["confirmed", "unknown", "cancelled", "restored", "rejected", "conflict"].includes(change.state)) {
      throw normalizeError({ code: "WORKROOM_INVALID_RESPONSE", message: "PC 업무 delta 항목이 올바르지 않습니다." });
    }
  }
  return result;
}

export function createMobileWorkroomTransport() {
  return Object.freeze({
    async push({ operations }) {
      const result = await invokePaired("workroom_push", { input: { operations } }, "WORKROOM_PUSH_FAILED");
      return validateWorkroomPushResult(result);
    },
    async pull({ afterServerSeq, highWatermarkServerSeq = null, limit = 100 }) {
      const boundedLimit = Math.max(1, Math.min(200, Number(limit) || 100));
      const result = await invokePaired("workroom_pull", { input: {
        afterServerSeq,
        highWatermarkServerSeq,
        limit: boundedLimit,
      } }, "WORKROOM_PULL_FAILED");
      return validateWorkroomPullResult(result, boundedLimit);
    },
  });
}

export const pairedHubClient = Object.freeze({
  customerSignatureExchange: invokePairedCustomerSignatureExchange,
  customerSignatureUiReady: () => invokePaired("hub_privacy", { input: { action: "uiReady", customerHandoff: true } }, "CUSTOMER_SIGNATURE_HANDOFF_NOT_READY"),
  privacy: (input) => invokePaired("hub_privacy", { input }, "SHOP_PRIVACY_FAILED"),
  staffPrivate: (input) => invokePaired("hub_staff_private", { input }, "STAFF_PRIVATE_UNAVAILABLE"),
  appointmentWidget: (input) => invokePaired("hub_appointment_widget", { input }, "APPOINTMENT_WIDGET_FAILED"),
  lanApproval: requestLanApproval,
  deviceSyncStatus: () => invokePaired("hub_device_sync", { input: { action: "status" } }, "DEVICE_SYNC_STATUS_FAILED"),
  requestDeviceSync: ({ deviceId, idempotencyKey }) => invokePaired("hub_device_sync", { input: { action: "request", deviceId, idempotencyKey } }, "DEVICE_SYNC_REQUEST_FAILED"),
  emergency: (input) => invokePaired("hub_emergency", { input }, "EMERGENCY_PROVISIONING_UNAVAILABLE"),
  getStatus: getPairedHubStatus,
  pair: pairPairedHub,
  pairFromQr: pairPairedHubFromQr,
  pairNearby: pairPairedHubNearby,
  openPermissionSettings: openPairedHubPermissionSettings,
  reconnect: reconnectPairedHubSaved,
  reconnectFromQr: reconnectPairedHubFromQr,
  authenticate: authenticatePairedHub,
  authenticateAccount: authenticatePairedHubAccount,
  authenticateEmail: authenticatePairedEmail,
  authenticateLocal: authenticatePairedHubLocal,
  staffDirectory: getPairedHubStaffDirectory,
  localStaffDirectory: getPairedHubLocalStaffDirectory,
  manageStaff: managePairedHubStaff,
  manageAdministratorIdentity: input => invokePaired("hub_administrator_identity", { input }, "HQ_ADMIN_IDENTITY_UNAVAILABLE"),
  editSession: requestPairedEditSession,
  logout: logoutPairedHubStaff,
  storeDeviceUsageStatus: invokePairedStoreDeviceUsageStatus,
  renewStoreDeviceLease: renewPairedStoreDeviceLease,
  releaseStoreDeviceLease: releasePairedStoreDeviceLease,
  unpair: unpairPairedHub,
  syncEnqueue: enqueuePairedSyncOperations,
  syncQueueStatus: getPairedSyncQueueStatus,
  syncQueueResults: getPairedSyncQueueResults,
  syncQueueAcknowledge: acknowledgePairedSyncQueueResults,
  syncQueueRetry: retryPairedSyncQueue,
  createTransport: createPairedHubTransport,
  createWorkroomTransport: createMobileWorkroomTransport,
});
