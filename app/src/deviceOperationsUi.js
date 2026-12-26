import { LOCAL_DEMO_ENDPOINT, LOCAL_DEMO_REALM } from "./domain/appChannel.js";
import { getOperatorConnectionIssue, getOperatorConnectionMessage } from "./operatorConnectionHelp.js";
import { safeSyncDiagnosticCode } from "./syncDiagnostics.js";

const DEVICE_TIME_ZONE = "Asia/Seoul";

export const DEVICE_OPERATIONS_LABELS = Object.freeze({
  roles: Object.freeze({
    therapist: "일반 관리사",
    director: "실장·원장",
    hq: "본사 관리자",
  }),
  deviceKinds: Object.freeze({
    pc_hub: "PC 허브",
    android_foldable: "Android 폴더블",
    android_tablet: "Android 태블릿",
    windows_tablet: "Windows 태블릿",
    desktop_client: "PC 클라이언트",
    unknown: "등록 기기",
  }),
});

export const DEVICE_FIRST_SLICE_GATES = Object.freeze({
  pairing: false,
  revocation: false,
  conflictResolution: false,
  backupCreation: false,
  restoreRequest: false,
});

export const SYNTHETIC_LOCAL_HUB_DEFAULTS = Object.freeze({
  endpoint: LOCAL_DEMO_ENDPOINT,
  realmId: LOCAL_DEMO_REALM,
});

function safeText(value, fallback = "") {
  const text = String(value ?? "").trim();
  return text || fallback;
}

function asDate(value) {
  if (
    value == null
    || value === 0
    || value === false
    || (typeof value === "string" && value.trim() === "")
  ) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function normalizeOptionalCount(value) {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.trunc(number));
}

function normalizeKind(kind, platform) {
  const value = safeText(kind || platform).toLowerCase();
  if (value === "pc_hub" || value.includes("hub")) return "pc_hub";
  if (value === "android_foldable" || (value.includes("android") && value.includes("fold"))) return "android_foldable";
  if (value === "android_tablet" || value.includes("android")) return "android_tablet";
  if (value === "windows_tablet" || (value.includes("windows") && value.includes("tablet"))) return "windows_tablet";
  if (value === "desktop_client" || value.includes("desktop") || value === "windows") return "desktop_client";
  return "unknown";
}

function normalizeDeviceHealth(device) {
  if (device?.registrationState === "revoked" || device?.revokedAt || device?.status === "revoked") return "revoked";
  if (device?.registrationState === "pending" || device?.status === "pending") return "pending";
  const value = safeText(device?.health || device?.status).toLowerCase();
  if (["healthy", "normal", "online", "active"].includes(value)) return "healthy";
  if (["syncing", "initializing"].includes(value)) return "syncing";
  if (["offline", "hub_unreachable"].includes(value)) return "offline";
  if (["attention", "error", "version_blocked", "lease_expired"].includes(value)) return "attention";
  return "unknown";
}

export function isDeviceOperationsManager(role) {
  return role === "director" || role === "hq";
}

export function resolveDeviceOperationsActor(role, actor) {
  const id = safeText(actor?.id ?? actor?.staffId);
  if (!id || actor?.role !== role || !["therapist", "director", "hq"].includes(role)) return null;
  return { ...actor, id, role };
}

export function formatDeviceOperationDateTime(value, fallback = "기록 없음") {
  const date = asDate(value);
  if (!date) return fallback;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: DEVICE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}. ${parts.month}. ${parts.day}. ${parts.hour}:${parts.minute}`;
}

export function formatDeviceCount(value, fallback = "확인 중") {
  const count = normalizeOptionalCount(value);
  return count === null ? fallback : `${count}건`;
}

export function normalizeDeviceSummary(device = {}, currentDeviceId = null) {
  const id = safeText(device.id ?? device.deviceId);
  const kind = normalizeKind(device.kind, device.platform);
  return {
    id,
    displayName: safeText(device.displayName ?? device.name, id ? "이름 없는 기기" : "현재 기기 연결 준비 중"),
    kind,
    kindLabel: DEVICE_OPERATIONS_LABELS.deviceKinds[kind],
    isCurrent: device.isCurrent === true || (Boolean(id) && id === currentDeviceId),
    isHub: device.isHub === true || kind === "pc_hub",
    registrationState: ["pending", "active", "revoked"].includes(device.registrationState)
      ? device.registrationState
      : device.revokedAt
        ? "revoked"
        : "active",
    health: normalizeDeviceHealth(device),
    pairedAt: device.pairedAt ?? device.registeredAt ?? null,
    lastSeenAt: device.lastSeenAt ?? null,
    lastSuccessfulSyncAt: device.lastSuccessfulSyncAt ?? device.lastAckAt ?? null,
    offlineLeaseExpiresAt: device.offlineLeaseExpiresAt ?? null,
    pendingCount: normalizeOptionalCount(device.pendingCount),
    failedCount: normalizeOptionalCount(device.failedCount),
    conflictCount: normalizeOptionalCount(device.conflictCount),
    appVersion: safeText(device.appVersion, "확인 중"),
    revision: Number.isFinite(Number(device.revision)) ? Number(device.revision) : null,
  };
}

function normalizeBackupState(value) {
  const state = safeText(value).toLowerCase();
  const aliases = {
    running: "creating",
    destination_missing: "destination_missing",
    verify_required: "verify_required",
  };
  const normalized = aliases[state] ?? state;
  return [
    "unconfigured",
    "idle",
    "creating",
    "verifying",
    "ready",
    "failed",
    "destination_missing",
    "verify_required",
    "restore_requested",
  ].includes(normalized) ? normalized : "unconfigured";
}

function normalizeConflictSummary(conflict = {}) {
  return {
    id: safeText(conflict.id ?? conflict.conflictId),
    entityType: safeText(conflict.entityType, "record"),
    entityLabel: safeText(conflict.entityLabel, "기록 충돌"),
    customerSummary: safeText(conflict.customerSummary),
    fieldCount: normalizeOptionalCount(conflict.fieldCount ?? conflict.differingFields?.length),
    sourceDeviceSummary: safeText(conflict.sourceDeviceSummary),
    hubDeviceSummary: safeText(conflict.hubDeviceSummary),
    createdAt: conflict.createdAt ?? null,
    status: safeText(conflict.status, "open"),
  };
}

export function getDeviceOperationPermissions(role, reported = null) {
  const manager = isDeviceOperationsManager(role);
  const allow = (key, roleDefault) => roleDefault && reported?.[key] !== false;
  return {
    canRetryCurrentDevice: allow("canRetryCurrentDevice", ["therapist", "director", "hq"].includes(role)),
    canRetryOtherDevices: allow("canRetryOtherDevices", manager),
    canViewAllDevices: allow("canViewAllDevices", manager),
    canManageDevices: allow("canManageDevices", manager),
    canResolveConflicts: allow("canResolveConflicts", manager),
    canManageBackups: allow("canManageBackups", manager),
  };
}

export function normalizeDeviceOperationsCenter(input = {}) {
  const center = input && typeof input === "object" ? input : {};
  const localSource = center.localStorage ?? {};
  const hubSource = center.hub ?? {};
  const syncSource = center.sync ?? center;
  const backupSource = center.backup ?? {};
  const currentDeviceId = safeText(center.currentDeviceId ?? center.currentDevice?.id ?? center.currentDevice?.deviceId) || null;
  const rawDevices = Array.isArray(center.devices)
    ? center.devices
    : center.currentDevice
      ? [center.currentDevice]
      : [];
  const devices = rawDevices
    .map((device) => normalizeDeviceSummary(device, currentDeviceId))
    .filter((device) => device.id || device.isCurrent);
  const backupState = normalizeBackupState(backupSource.state ?? backupSource.status);
  const lastSuccessfulAt = backupSource.lastSuccessfulAt ?? null;
  const lastVerifiedAt = backupSource.lastVerifiedAt ?? null;
  const backupAttentionRequired = center.backupAttentionRequired === true
    || backupSource.overdue === true
    || ["failed", "destination_missing", "verify_required"].includes(backupState);

  return {
    capturedAt: center.capturedAt ?? null,
    currentDeviceId,
    workspace: {
      mode: safeText(center.workspace?.mode ?? center.mode, "synthetic"),
      readiness: safeText(center.workspace?.readiness, "technical_verification"),
    },
    localStorage: {
      state: ["preparing", "ready", "error"].includes(localSource.state ?? center.localStorageState)
        ? (localSource.state ?? center.localStorageState)
        : "preparing",
      encrypted: typeof localSource.encrypted === "boolean" ? localSource.encrypted : null,
      lastWriteAt: localSource.lastWriteAt ?? null,
    },
    hub: {
      state: ["unconfigured", "unpaired", "connecting", "online", "offline", "maintenance", "error"].includes(hubSource.state ?? center.hubState)
        ? (hubSource.state ?? center.hubState)
        : "unconfigured",
      deviceId: safeText(hubSource.deviceId) || null,
      displayName: safeText(hubSource.displayName ?? hubSource.name) || null,
      lastSeenAt: hubSource.lastSeenAt ?? null,
    },
    sync: {
      state: safeText(syncSource.state ?? syncSource.status, "idle"),
      hasConflictAttention: syncSource.hasConflictAttention === true || center.hasConflictAttention === true,
      hasLegacyBlockedAttention: syncSource.hasLegacyBlockedAttention === true || center.hasLegacyBlockedAttention === true,
      lastSuccessfulSyncAt: syncSource.lastSuccessfulSyncAt ?? syncSource.lastAckAt ?? center.lastSuccessfulSyncAt ?? null,
      lastAttemptAt: syncSource.lastAttemptAt ?? center.lastAttemptAt ?? null,
      nextRetryAt: syncSource.nextRetryAt ?? null,
      pendingCount: normalizeOptionalCount(syncSource.pendingCount ?? center.pendingCount),
      failedCount: normalizeOptionalCount(syncSource.failedCount ?? center.failedCount),
      conflictCount: normalizeOptionalCount(syncSource.conflictCount ?? center.conflictCount),
      legacyBlockedCount: normalizeOptionalCount(syncSource.legacyBlockedCount ?? center.legacyBlockedCount),
    },
    devices,
    conflicts: Array.isArray(center.conflicts) ? center.conflicts.map(normalizeConflictSummary) : [],
    backup: {
      state: backupState,
      destinationLabel: safeText(backupSource.destinationLabel) || null,
      lastSuccessfulAt,
      lastVerifiedAt,
      lastFailureAt: backupSource.lastFailureAt ?? null,
      lastFailureCode: safeText(backupSource.lastFailureCode) || null,
      nextScheduledAt: backupSource.nextScheduledAt ?? null,
      scheduleLabel: safeText(backupSource.scheduleLabel) || null,
      overdue: backupSource.overdue === true,
      attentionRequired: backupAttentionRequired,
      activeJobId: safeText(backupSource.activeJobId) || null,
    },
    permissions: getDeviceOperationPermissions("therapist", center.permissions),
    reportedPermissions: center.permissions ?? null,
  };
}

export function projectDeviceOperationsCenter(input, role = "therapist") {
  const normalized = normalizeDeviceOperationsCenter(input);
  const permissions = getDeviceOperationPermissions(role, normalized.reportedPermissions);
  if (isDeviceOperationsManager(role)) {
    return {
      ...normalized,
      scope: "store",
      permissions,
      registeredDeviceCount: normalized.devices.filter((device) => device.registrationState === "active").length,
    };
  }

  const currentDevice = normalized.devices.find((device) => device.isCurrent)
    ?? normalized.devices.find((device) => device.id === normalized.currentDeviceId)
    ?? null;
  const therapistDevice = currentDevice ? { ...currentDevice, conflictCount: null } : null;
  const hasConflictAttention = normalized.sync.hasConflictAttention === true
    || (normalized.sync.conflictCount ?? 0) > 0
    || normalized.sync.state === "conflict";
  const hasLegacyBlockedAttention = normalized.sync.hasLegacyBlockedAttention === true
    || (normalized.sync.legacyBlockedCount ?? 0) > 0
    || normalized.sync.state === "legacy_blocked";

  return {
    scope: "current_device",
    capturedAt: normalized.capturedAt,
    currentDeviceId: normalized.currentDeviceId,
    workspace: normalized.workspace,
    localStorage: { ...normalized.localStorage },
    hub: {
      state: normalized.hub.state,
      lastSeenAt: normalized.hub.lastSeenAt,
    },
    sync: {
      ...normalized.sync,
      conflictCount: null,
      hasConflictAttention,
      legacyBlockedCount: null,
      hasLegacyBlockedAttention,
    },
    currentDevice: therapistDevice,
    devices: therapistDevice ? [therapistDevice] : [],
    conflicts: [],
    backup: {
      attentionRequired: normalized.backup.attentionRequired,
    },
    permissions: {
      canRetryCurrentDevice: permissions.canRetryCurrentDevice,
      canRetryOtherDevices: false,
      canViewAllDevices: false,
      canManageDevices: false,
      canResolveConflicts: false,
      canManageBackups: false,
    },
  };
}

export function deriveDeviceSyncState(input) {
  const center = normalizeDeviceOperationsCenter(input);
  const localState = center.localStorage.state;
  const hubState = center.hub.state;
  const syncState = center.sync.state;
  const pendingCount = center.sync.pendingCount;
  const failedCount = center.sync.failedCount;
  const conflictCount = center.sync.conflictCount;
  const legacyBlockedCount = center.sync.legacyBlockedCount;

  if (localState === "error") return "local_error";
  if (syncState === "revoked") return "revoked";
  if (syncState === "lease_expired") return "lease_expired";
  if (syncState === "version_blocked") return "version_blocked";
  if (center.sync.hasConflictAttention || (conflictCount ?? 0) > 0 || syncState === "conflict") return "conflict";
  if ((failedCount ?? 0) > 0 || syncState === "error") return "failed";
  if (center.sync.hasLegacyBlockedAttention || (legacyBlockedCount ?? 0) > 0 || syncState === "legacy_blocked") return "legacy_blocked";
  if (syncState === "syncing") return "syncing";
  if ((pendingCount ?? 0) > 0) return "pending";
  if (["offline", "hub_unreachable"].includes(syncState)) return "hub_offline";
  if (hubState === "unconfigured") return "unconfigured";
  if (hubState === "unpaired") return "unpaired";
  if (hubState === "offline" || hubState === "error") return "hub_offline";
  if (hubState === "maintenance") return "maintenance";
  if (localState === "preparing" || hubState === "connecting") return "preparing";
  if (
    hubState === "online"
    && pendingCount === 0
    && failedCount === 0
    && conflictCount === 0
    && asDate(center.sync.lastSuccessfulSyncAt)
  ) return "synced";
  return "preparing";
}

export function getDeviceSyncHeaderPresentation(input, role = "therapist") {
  const center = projectDeviceOperationsCenter(input, role);
  const state = deriveDeviceSyncState(center);
  const manager = isDeviceOperationsManager(role);
  const conflictAttention = center.sync.hasConflictAttention || (center.sync.conflictCount ?? 0) > 0;
  const legacyBlockedAttention = center.sync.hasLegacyBlockedAttention || (center.sync.legacyBlockedCount ?? 0) > 0;
  const countFor = (value) => normalizeOptionalCount(value);
  const legacyBlockedCount = countFor(center.sync.legacyBlockedCount);
  const presentations = {
    local_error: ["기기 저장 오류", "확인 필요", "danger", "상담 기록을 이 기기에 저장할 수 없습니다."],
    revoked: ["기기 등록 해지됨", "접근 차단", "danger", "실장·원장에게 기기 등록 상태를 확인해 주세요."],
    lease_expired: ["오프라인 권한 만료", "재연결 필요", "danger", "PC 허브에 연결해 기기 권한을 갱신해야 합니다."],
    version_blocked: ["버전 확인 필요", "동기화 중지", "warning", "영업 종료 후 PC와 기기 버전을 확인해 주세요."],
    conflict: ["동기화 충돌", manager ? formatDeviceCount(center.sync.conflictCount) : "확인 필요", "danger", "기록은 보존되어 있으며 관리자 검토가 필요합니다."],
    failed: ["동기화 실패", formatDeviceCount(center.sync.failedCount), "danger", "입력 기록은 이 기기에 남아 있습니다."],
    legacy_blocked: ["대기열 점검", manager && (legacyBlockedCount ?? 0) > 0 ? `${legacyBlockedCount}건` : "검토 필요", "warning", manager ? "기존 대기열은 자동 전송하지 않으며 관리자 검토가 필요합니다." : "실장·원장 확인이 필요합니다."],
    syncing: ["동기화 중", countFor(center.sync.pendingCount) === null ? null : `${center.sync.pendingCount}건 남음`, "active", "상담을 계속해도 백그라운드에서 처리됩니다."],
    pending: ["동기화 대기", formatDeviceCount(center.sync.pendingCount), "warning", "이 기기 저장은 완료되었지만 PC 허브 확인 전입니다."],
    hub_offline: ["허브 연결 안 됨", "기기 저장 계속", "warning", "연결되면 자동으로 동기화를 다시 시도합니다."],
    unconfigured: ["허브 미구성", "연결 준비 중", "neutral", "PC 허브 API가 아직 연결되지 않았습니다."],
    unpaired: ["허브 미등록", "관리자 설정 필요", "neutral", "운영 기기 페어링이 필요합니다."],
    maintenance: ["허브 점검 중", "기기 저장 계속", "warning", "허브 점검 중에도 허용된 로컬 저장은 계속됩니다."],
    synced: ["동기화 완료", formatDeviceOperationDateTime(center.sync.lastSuccessfulSyncAt), "success", "PC 허브가 마지막 변경을 확인했습니다."],
    preparing: ["연결 준비 중", null, "neutral", "장치 상태 연결을 준비하고 있습니다."],
  };
  const [label, badge, tone, detail] = presentations[state] ?? presentations.preparing;
  return {
    key: state,
    label,
    badge: state === "conflict" && !manager && conflictAttention
      ? "확인 필요"
      : state === "legacy_blocked" && !manager && legacyBlockedAttention
        ? "검토 필요"
        : badge,
    tone,
    detail,
  };
}

export function getLocalStoragePresentation(localStorage = {}) {
  if (localStorage.state === "error") return {
    key: "error",
    label: "기기 저장 오류",
    detail: "입력을 보존하고 저장 연결을 다시 확인해야 합니다.",
    tone: "danger",
  };
  if (localStorage.state !== "ready") return {
    key: "preparing",
    label: "기기 저장 연결 준비 중",
    detail: "현재 저장 계층 상태를 확인하고 있습니다.",
    tone: "neutral",
  };
  if (localStorage.encrypted === true) return {
    key: "ready_encrypted",
    label: "기기 저장 준비됨",
    detail: "운영 암호화 저장 상태가 확인되었습니다.",
    tone: "success",
  };
  if (localStorage.encrypted === false) return {
    key: "ready_unencrypted",
    label: "기술검증 저장소",
    detail: "운영 암호화 저장소가 아니므로 실고객 정보를 입력하지 마세요.",
    tone: "warning",
  };
  return {
    key: "ready_unknown_encryption",
    label: "기기 저장 준비됨",
    detail: "암호화 상태는 아직 확인되지 않았습니다.",
    tone: "neutral",
  };
}

export function getHubPresentation(hub = {}) {
  const presentations = {
    unconfigured: ["허브 미구성", "실장·원장이 매장 PC 연결을 준비해야 합니다.", "neutral"],
    unpaired: ["허브 미등록", "운영 기기 페어링이 필요합니다.", "neutral"],
    connecting: ["허브 연결 중", "인증된 PC 허브 응답을 기다리고 있습니다.", "active"],
    online: ["PC 허브 연결됨", "인증된 허브 응답을 확인했습니다.", "success"],
    offline: ["PC 허브 연결 안 됨", "이 기기 저장은 계속되며 재연결 후 동기화합니다.", "warning"],
    maintenance: ["허브 점검 중", "백그라운드 점검이 끝나면 연결을 다시 확인합니다.", "warning"],
    error: ["허브 상태 확인 필요", "원인을 단정하지 않고 PC와 연결 상태를 확인합니다.", "danger"],
  };
  const [label, detail, tone] = presentations[hub.state] ?? presentations.unconfigured;
  return { key: hub.state ?? "unconfigured", label, detail, tone };
}

export function getBackupPresentation(backup = {}) {
  const lastSuccess = asDate(backup.lastSuccessfulAt);
  const presentations = {
    unconfigured: ["백업 연결 준비 중", "암호화 백업 기능은 후속 보안 단계입니다.", "neutral"],
    idle: lastSuccess
      ? ["검증 백업 있음", formatDeviceOperationDateTime(lastSuccess), "success"]
      : ["백업 기록 없음", "아직 검증된 백업이 없습니다.", "neutral"],
    creating: ["백업 생성 중", "백그라운드 작업은 상담 흐름을 막지 않습니다.", "active"],
    verifying: ["백업 검증 중", "무결성 확인 전에는 완료로 표시하지 않습니다.", "active"],
    ready: lastSuccess
      ? ["백업 검증 완료", formatDeviceOperationDateTime(lastSuccess), "success"]
      : ["백업 검증 필요", "완료 시각을 확인할 수 없습니다.", "warning"],
    failed: ["백업 실패", "로컬 저장과 동기화는 계속되지만 관리자 확인이 필요합니다.", "danger"],
    destination_missing: ["백업 위치 없음", "승인된 로컬 백업 위치가 필요합니다.", "warning"],
    verify_required: ["백업 검증 필요", "무결성 확인이 끝날 때까지 정상으로 표시하지 않습니다.", "warning"],
    restore_requested: ["복원 요청 대기", "아직 데이터는 변경되지 않았습니다.", "warning"],
  };
  const [label, detail, tone] = presentations[backup.state] ?? presentations.unconfigured;
  return { key: backup.state ?? "unconfigured", label, detail, tone };
}

export function getDeviceHealthPresentation(device = {}) {
  const presentations = {
    healthy: ["정상", "success"],
    syncing: ["동기화 중", "active"],
    offline: ["오프라인", "warning"],
    attention: ["조치 필요", "danger"],
    pending: ["등록 대기", "neutral"],
    revoked: ["해지됨", "danger"],
    unknown: ["확인 중", "neutral"],
  };
  const [label, tone] = presentations[device.health] ?? presentations.unknown;
  return { key: device.health ?? "unknown", label, tone };
}

export function getDeviceActionAvailability({ role = "therapist", permissions = null, device = null } = {}) {
  const resolved = getDeviceOperationPermissions(role, permissions);
  const current = device?.isCurrent === true;
  const active = !device || device.registrationState === "active";
  return {
    canRetry: active && (current ? resolved.canRetryCurrentDevice : resolved.canRetryOtherDevices),
    canViewAllDevices: resolved.canViewAllDevices,
    pairingEnabled: DEVICE_FIRST_SLICE_GATES.pairing && resolved.canManageDevices,
    revocationEnabled: DEVICE_FIRST_SLICE_GATES.revocation && resolved.canManageDevices && !device?.isHub,
    conflictResolutionEnabled: DEVICE_FIRST_SLICE_GATES.conflictResolution && resolved.canResolveConflicts,
    backupCreationEnabled: DEVICE_FIRST_SLICE_GATES.backupCreation && resolved.canManageBackups,
    restoreRequestEnabled: DEVICE_FIRST_SLICE_GATES.restoreRequest && resolved.canManageBackups,
  };
}

export function normalizeSyntheticLocalHubDraft(input = {}) {
  return {
    endpoint: safeText(input.endpoint, SYNTHETIC_LOCAL_HUB_DEFAULTS.endpoint),
    realmId: safeText(input.realmId, SYNTHETIC_LOCAL_HUB_DEFAULTS.realmId),
  };
}

export function getSyntheticLocalHubDraftStatus(input = {}) {
  const draft = normalizeSyntheticLocalHubDraft(input);
  let url = null;
  try {
    url = new URL(draft.endpoint);
  } catch {
    return {
      draft,
      valid: false,
      reason: "endpoint 형식이 올바르지 않습니다.",
    };
  }
  const localhost = url.protocol === "http:"
    && url.hostname === "127.0.0.1"
    && (url.pathname === "/" || url.pathname === "");
  if (!localhost) {
    return {
      draft,
      valid: false,
      reason: "합성 기술검증은 http://127.0.0.1 주소만 허용합니다.",
    };
  }
  if (!/^demo-[a-z0-9-]+$/i.test(draft.realmId)) {
    return {
      draft,
      valid: false,
      reason: "realm은 demo- 로 시작하는 기술검증 이름이어야 합니다.",
    };
  }
  return {
    draft: {
      endpoint: url.origin,
      realmId: draft.realmId,
    },
    valid: true,
    reason: "",
  };
}

export function isDeviceOperationsDraftDirty({
  canAccess = true,
  conflictDraft = null,
  pairingDraft = null,
  restorePreview = null,
  retrying = false,
  backupJobRunning = false,
} = {}) {
  if (!canAccess) return false;
  void retrying;
  void backupJobRunning;
  return Boolean(
    conflictDraft?.dirty
    || pairingDraft?.dirty
    || restorePreview?.dirty,
  );
}

export function createDeviceOperationIntentId(prefix = "device-operation") {
  const id = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}:${id}`;
}

export function getDeviceOperationsErrorPresentation(error, options = {}) {
  const code = safeSyncDiagnosticCode(error?.code ?? error?.details?.code);
  const issue = getOperatorConnectionIssue({ code }, options);
  return { code, number: issue?.number ?? "199", title: issue?.title ?? "동기화 상태 확인이 필요합니다",
    recovery: issue ? `${issue.action} 문제번호 ${issue.number}` : getOperatorConnectionMessage({ code }, options) };
}
