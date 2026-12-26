import { getOperatorConnectionIssue } from "./operatorConnectionHelp.js";

export const STAFF_ROLE_LABELS = Object.freeze({
  therapist: "일반 관리사",
  director: "실장·원장",
  hq: "본사 관리자",
});

export const STAFF_ROLE_SHORT_LABELS = Object.freeze({
  therapist: "관리사",
  director: "원장",
  hq: "본사",
});

export const STAFF_EMPLOYMENT_LABELS = Object.freeze({
  active: "재직",
  leave: "휴직",
  departed: "퇴사",
});

const ROLE_ORDER = Object.freeze(["therapist", "director", "hq"]);
const EMPLOYMENT_ORDER = Object.freeze(["active", "leave", "departed"]);
const PC_SERVICE_FAILURE_CODES = new Set([
  "HUB_UNREACHABLE", "STATUS_FAILED", "RECONNECT_FAILED", "AUTH_FAILED", "NATIVE_PLUGIN_ERROR",
  "HUB_START_FAILED", "HUB_READINESS_TIMEOUT", "HUB_PREPARATION_FAILED", "HUB_NETWORK_UNAVAILABLE",
  "HUB_STATE_UNAVAILABLE", "HUB_BRIDGE_TOKEN_UNAVAILABLE", "HUB_LOG_UNAVAILABLE",
  "DESKTOP_BRIDGE_UNAVAILABLE", "DESKTOP_BRIDGE_READ_FAILED", "DESKTOP_BRIDGE_WRITE_FAILED",
  "DESKTOP_BRIDGE_INVALID_RESPONSE", "DESKTOP_BRIDGE_REQUEST_FAILED", "STAFF_DIRECTORY_FAILED",
]);

function clean(value) {
  return String(value ?? "").trim();
}

export function normalizeStaffRole(role) {
  const normalized = clean(role);
  return ROLE_ORDER.includes(normalized) ? normalized : "therapist";
}

export function normalizeEmploymentState(state) {
  const normalized = clean(state);
  if (["inactive", "disabled"].includes(normalized)) return "leave";
  if (["retired", "deleted"].includes(normalized)) return "departed";
  return EMPLOYMENT_ORDER.includes(normalized) ? normalized : "active";
}

export function getStaffId(staff = {}) {
  const source = staff ?? {};
  return clean(source.staffId ?? source.id);
}

export function getStaffName(staff = {}) {
  const source = staff ?? {};
  return clean(source.name ?? source.displayName ?? source.label) || getStaffId(source) || "직원 미지정";
}

export function getStaffRoleLabel(role, { short = false } = {}) {
  const normalized = normalizeStaffRole(role);
  return (short ? STAFF_ROLE_SHORT_LABELS : STAFF_ROLE_LABELS)[normalized] ?? STAFF_ROLE_LABELS.therapist;
}

export function getEmploymentLabel(state) {
  return STAFF_EMPLOYMENT_LABELS[normalizeEmploymentState(state)] ?? STAFF_EMPLOYMENT_LABELS.active;
}

export function isActiveStaff(staff = {}) {
  const source = staff ?? {};
  return normalizeEmploymentState(source.employmentState ?? source.status) === "active" && source.active !== false;
}

export function normalizeStaffMember(staff = {}) {
  const source = staff ?? {};
  const id = getStaffId(source);
  const role = normalizeStaffRole(source.role);
  const employmentState = normalizeEmploymentState(source.employmentState ?? source.status);
  const name = getStaffName({ ...source, id });
  return {
    ...source,
    id,
    staffId: id,
    name,
    displayName: clean(source.displayName) || name,
    role,
    roleLabel: getStaffRoleLabel(role),
    roleShortLabel: getStaffRoleLabel(role, { short: true }),
    employmentState,
    employmentLabel: getEmploymentLabel(employmentState),
    storeId: clean(source.storeId ?? source.defaultStoreId),
    defaultDeviceId: clean(source.defaultDeviceId),
    active: employmentState === "active" && source.active !== false,
  };
}

export function normalizeStaffMembers(staffMembers = []) {
  return staffMembers.map(normalizeStaffMember).filter((staff) => staff.id);
}

export function getActiveLoginStaffMembers(
  staffMembers = [],
  previousStaffId = "",
  currentDeviceId = "",
  { pairedMode = false } = {},
) {
  const previous = clean(previousStaffId);
  const deviceId = clean(currentDeviceId);
  return normalizeStaffMembers(staffMembers)
    .filter(isActiveStaff)
    .sort((a, b) => (
      Number(b.id === previous) - Number(a.id === previous)
      || Number(b.defaultDeviceId === deviceId) - Number(a.defaultDeviceId === deviceId)
      || Number(pairedMode && b.id === "STAFF-DEMO-DIRECTOR") - Number(pairedMode && a.id === "STAFF-DEMO-DIRECTOR")
      || ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role)
      || a.name.localeCompare(b.name, "ko")
    ));
}

export function resolveCurrentStaff({ staffMembers = [], actor = null, role = "therapist" } = {}) {
  const actorId = getStaffId(actor);
  const matched = normalizeStaffMembers(staffMembers).find((staff) => staff.id === actorId);
  if (matched) return matched;
  return normalizeStaffMember({
    id: actorId || `prototype-${normalizeStaffRole(role)}`,
    name: actor?.name ?? actor?.displayName ?? "기술검증 직원",
    role: actor?.role ?? role,
    employmentState: "active",
  });
}

export function canManageStaffDirectory(role) {
  return ["director", "hq"].includes(normalizeStaffRole(role));
}

export function canEditStaffMember(actorRole, targetStaff = {}) {
  const role = normalizeStaffRole(actorRole);
  const targetRole = normalizeStaffRole(targetStaff.role);
  if (role === "hq") return true;
  return role === "director" && targetRole === "therapist";
}

export function getCreatableStaffRoles(actorRole) {
  const role = normalizeStaffRole(actorRole);
  if (role === "hq") return ROLE_ORDER;
  if (role === "director") return ["therapist"];
  return [];
}

export function getStaffManagementProjection(staffMembers = [], actorRole = "therapist") {
  const role = normalizeStaffRole(actorRole);
  if (!canManageStaffDirectory(role)) return [];
  return normalizeStaffMembers(staffMembers)
    .filter((staff) => (role === "hq" ? true : staff.role === "therapist"))
    .sort((a, b) => (
      EMPLOYMENT_ORDER.indexOf(a.employmentState) - EMPLOYMENT_ORDER.indexOf(b.employmentState)
      || a.name.localeCompare(b.name, "ko")
    ));
}

export function normalizePinInput(value) {
  return clean(value).replace(/\D/g, "").slice(0, 6);
}

export function getRetryCountdownSeconds(lockedUntil, now = new Date()) {
  if (!lockedUntil) return 0;
  const target = new Date(lockedUntil).getTime();
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!Number.isFinite(target) || !Number.isFinite(current)) return 0;
  return Math.max(0, Math.ceil((target - current) / 1000));
}

export function getStaffDirectoryErrorMessage(error, { platform, cleanupKind } = {}) {
  const code = clean(error?.code ?? error?.details?.code);
  if (code === "QR_SCAN_CANCELLED") return "QR 스캔을 취소했습니다. 기존 등록과 기록은 유지됩니다.";
  if (code === "RECOVERY_IN_PROGRESS") return "기기 등록 또는 로그아웃 확인을 마치는 중입니다. 잠시 후 다시 진행해주세요.";
  if (code === "SYNC_IN_PROGRESS") return "기록 전송을 마치는 중입니다. 전송이 끝난 뒤 기존 기록 보존 복구를 다시 눌러주세요.";
  if (["AUTH_SUPERSEDED", "AUTH_SESSION_SUPERSEDED"].includes(code)) return "직원 상태가 바뀌어 복구를 중단했습니다. 현재 직원과 연결 상태를 다시 확인해주세요. 기록은 지우지 않습니다.";
  if (["DEVICE_NOT_FOUND", "DEVICE_RECOVERY_CONFIRMATION_REQUIRED"].includes(code)) return "현재 PC에 이 기기의 등록을 다시 확인해야 합니다. ‘기존 기록 보존 복구’에서 PC QR을 읽어주세요. 기존 기록과 기기 PIN은 유지됩니다.";
  if (code === "RECOVERY_PROFILE_INVALID") return "기기에 남은 등록 확인 자료가 부족해 복구를 중단했습니다. 앱을 삭제하거나 새 계정을 만들지 말고 이 화면을 전달해주세요. 기록은 보존합니다.";
  if (["DEVICE_RECOVERY_IDENTITY_CONFLICT", "RECOVERY_CODE_INVALID"].includes(code)) return "PC의 등록정보와 맞지 않아 복구를 중단했습니다. 앱을 삭제하지 말고 현재 PC에서 새 연결 QR을 만들어 다시 확인해주세요.";
  if (["WORKSPACE_DIRTY", "RECORDING_IN_PROGRESS"].includes(code)) return "작성 중인 내용과 녹음을 먼저 저장한 뒤 다시 진행해주세요.";
  if (platform === "windows" && PC_SERVICE_FAILURE_CODES.has(code)) {
    return "PC 내부 서비스에서 직원 명단을 받지 못했습니다. ‘PC 서비스 다시 확인’을 눌러주세요. 계정을 다시 만들거나 휴대폰을 연결할 필요는 없습니다.";
  }
  const connectionIssue = getOperatorConnectionIssue(error, { context: "directory", platform, cleanupKind });
  if (connectionIssue) return connectionIssue.message;
  if (code === "REQUEST_EXPIRED") return "휴대폰과 PC의 날짜·시간이 달라 직원 명단을 확인하지 못했습니다. 두 기기의 자동 날짜·시간 설정을 확인해 주세요.";
  if (["HUB_UNREACHABLE", "WIFI_REQUIRED", "WIFI_DISABLED", "INTERNET_PRESERVATION_REQUIRED", "STORE_WIFI_REJECTED", "LOCAL_NETWORK_PERMISSION_REQUIRED"].includes(code)) {
    return "PC 최신 명단을 아직 받지 못했습니다. 이 기기에 준비된 직원의 PIN 로그인과 기록 저장은 계속 사용할 수 있습니다.";
  }
  if (["REALM_MISMATCH", "SIGNATURE_INVALID", "FINGERPRINT_MISMATCH", "DEVICE_REVOKED", "PROFILE_INCOMPLETE"].includes(code)) {
    return "PC 기기 등록정보를 확인하지 못해 직원 명단을 불러오지 못했습니다. 아래 PC 연결 복구에서 저장된 연결을 확인해 주세요.";
  }
  return "PC 직원 명단을 불러오지 못했습니다. 잠시 후 자동으로 재시도하며, ‘명단 다시 확인’으로 바로 확인할 수 있습니다.";
}

export function isPairedHubRecoveryError(error) {
  const details = error?.details ?? {};
  const code = clean(error?.code ?? error?.type ?? error?.name ?? details.code ?? details.type);
  return [
    "HUB_UNREACHABLE",
    "WIFI_REQUIRED",
    "LOCAL_NETWORK_PERMISSION_REQUIRED",
    "STORE_WIFI_PERMISSION_REQUIRED",
    "STORE_WIFI_PERMISSION_DENIED",
    "STORE_WIFI_PERMISSION_PERMANENTLY_DENIED",
    "STORE_WIFI_RUNTIME_PERMISSION_MISSING",
    "STORE_WIFI_PLATFORM_RESTRICTED",
    "STORE_WIFI_AUTOJOIN_REJECTED",
    "STORE_WIFI_SUGGESTION_CLEANUP_FAILED",
    "STORE_WIFI_POLICY_CLEANUP_PENDING",
    "STORE_WIFI_TIMEOUT",
    "STORE_WIFI_REJECTED",
    "DEVICE_SECURITY_FAILED",
    "FINGERPRINT_MISMATCH",
    "REALM_MISMATCH",
    "PROFILE_INCOMPLETE",
    "DEVICE_NOT_FOUND",
    "DEVICE_RECOVERY_CONFIRMATION_REQUIRED",
    "UNPAIR_CONFIRMATION_PENDING",
    "RECONNECT_FAILED",
  ].includes(code) || code.startsWith("BLUETOOTH_");
}

export function getStaffAuthErrorMessage(error, now = new Date(), { pairedMode = false, platform, cleanupKind } = {}) {
  if (error?.code === 'HQ_ACCOUNT_CLOSURE_LOGIN_STOPPED') return '이 계정의 해지 요청으로 로그인이 중지되어 있습니다. 로그인 화면의 ‘계정 해지 처리 확인’에서 결과를 확인해주세요. 고객 원본과 업무 기록은 유지됩니다.';
  if (error?.code === "HQ_AUTHORITY_MANAGED_STAFF") return "본사 연결 직원의 이름·직책·재직 상태는 ‘매장 분석 → 본사·조사 도구 → 매장·직원 관리’에서 변경한 뒤 이 PC에 적용해 주세요. PIN 복구는 기존 매장 화면에서 가능합니다.";
  const details = error?.details ?? {};
  const code = clean(error?.code ?? error?.type ?? error?.name ?? details.code ?? details.type);
  if (["DEVICE_NOT_FOUND", "DEVICE_RECOVERY_CONFIRMATION_REQUIRED", "RECOVERY_IN_PROGRESS"].includes(code)) return getStaffDirectoryErrorMessage({ code }, { platform, cleanupKind });
  if (platform === "windows" && PC_SERVICE_FAILURE_CODES.has(code)) {
    return "PC 내부 서비스에 연결하지 못해 PIN을 확인하지 못했습니다. PIN 불일치가 아니며, ‘PC 서비스 다시 확인’ 후 다시 로그인하세요.";
  }
  const connectionIssue = getOperatorConnectionIssue(error, { context: "login", platform, cleanupKind });
  if (connectionIssue) return connectionIssue.message;
  if (["LOCAL_CREDENTIAL_UNAVAILABLE", "LOCAL_AUTH_NOT_ENROLLED", "LOCAL_CREDENTIAL_NOT_FOUND"].includes(code)) return "이 직원은 아직 이 기기에서 로컬 사용을 준비하지 않았습니다. PC가 정상이라면 PC PIN으로 사용 준비를 완료하세요. PC가 없다면 미리 지정한 ‘원장 비상 승인’을 이용하세요. 기존 기록은 유지됩니다.";
  if (["AUTH_CANCELLED", "AUTH_SESSION_SUPERSEDED", "AUTH_SUPERSEDED"].includes(code)) return "진행 중 직원 세션이나 권한 상태가 바뀌어 이번 요청을 중단했습니다. 현재 직원과 준비 상태를 확인한 뒤 다시 시도하세요.";
  if (code === "LOGOUT_PENDING") return "이 기기의 로그아웃 처리를 마치는 중입니다. 완료 후 현재 직원의 PIN으로 다시 진행하세요. 기기 연결과 고객 기록은 유지됩니다.";
  if (code === "LOCAL_PREPARATION_PC_UNAVAILABLE") return "PC에 연결되지 않아 이 직원의 최초 사용 준비를 완료하지 못했습니다. PIN 불일치가 아닙니다. PC가 없다면 ‘원장 비상 승인’을 이용하세요. 이미 준비된 다른 직원과 기존 기록은 그대로 유지됩니다.";
  if (code === "LOCAL_REFRESH_PC_UNAVAILABLE") return "PC에 연결되지 않아 새 PIN·권한을 확인하지 못했습니다. PIN 불일치가 아닙니다. 매장 PC와 같은 공유기에 연결한 뒤 다시 확인하세요. 기록은 유지되며, 기존 기기 PIN이 아직 유효하면 갱신을 취소하고 로그인할 수 있습니다.";
  if (["LOCAL_AUTH_REVOKED", "LOCAL_AUTHORIZATION_REVOKED", "INVALID_OFFLINE_AUTHORIZATION", "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED"].includes(code)) return "기기에 등록된 직원 권한을 다시 확인해야 합니다. 기록은 기기에 남아 있습니다. 현재 직원 PIN으로 PC에 다시 로그인해 권한을 확인해주세요.";
  if (["LOCAL_PIN_INVALID", "LOCAL_AUTH_PIN_INVALID"].includes(code)) return "이 기기에 등록된 직원 PIN이 맞지 않습니다. 선택한 직원과 6자리 PIN을 확인해주세요.";
  if (code === "CENTRAL_MANAGEMENT_REQUIRED") return "이 기능은 매장 PC에서 관리합니다. 이 기기에서는 문진·차팅·프로그램 업무를 계속할 수 있습니다.";
  if (["WIFI_DISABLED", "WIFI_REQUIRED"].includes(code)) return "Wi-Fi가 꺼져 있거나 연결되지 않아 PC 전송을 기다립니다. 기기에 준비된 직원은 ‘이 기기에서 업무 시작’으로 로그인할 수 있습니다.";
  if (code === "INTERNET_PRESERVATION_REQUIRED") return "일반 인터넷을 유지하기 위해 PC 전용망으로 자동 전환하지 않았습니다. 기기 업무는 계속 사용할 수 있으며 같은 공유기에 연결하면 전송을 다시 시도합니다.";
  if (code === "STORE_WIFI_REJECTED") return "PC 전용망 연결이 완료되지 않았습니다. PIN 오류가 아니며 기기 로그인과 기록 저장에는 전용망이 필요하지 않습니다.";
  if (code === "LAST_ACTIVE_HQ") return "마지막 재직 본사는 휴직·퇴사 처리하거나 다른 역할로 바꿀 수 없습니다. 먼저 다른 본사 계정을 만들어 주세요.";
  if (code === "PIN_RATE_LIMITED" || code === "PIN_LOCKED") {
    const lockedUntil = error?.lockedUntil ?? details.lockedUntil;
    const currentTime = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const deadline = lockedUntil ? new Date(lockedUntil).getTime() : NaN;
    if (!Number.isFinite(deadline) || !Number.isFinite(currentTime)) {
      return "PIN 입력이 잠시 제한되었습니다. 잠시 후 다시 시도하세요.";
    }
    const seconds = getRetryCountdownSeconds(lockedUntil, now);
    return seconds > 0
      ? `PIN 입력이 잠시 제한되었습니다. ${seconds}초 후 다시 시도하세요.`
      : "안내된 대기 시간이 지났습니다. PIN을 확인한 뒤 다시 시도하세요.";
  }
  if (code === "PIN_INVALID" || code === "INVALID_PIN") {
    const remaining = Number(error?.remainingAttempts ?? details.remainingAttempts);
    if (pairedMode) {
      return Number.isFinite(remaining)
        ? `선택한 직원 ID가 PC 허브에 등록되어 있지 않거나 PIN이 맞지 않습니다. 남은 시도 ${remaining}회`
        : "선택한 직원 ID가 PC 허브에 등록되어 있지 않거나 PIN이 맞지 않습니다.";
    }
    return Number.isFinite(remaining)
      ? `PIN이 맞지 않습니다. 남은 시도 ${remaining}회`
      : "PIN이 맞지 않습니다.";
  }
  if (code === "HUB_UNREACHABLE") {
    return "PC 앱이 준비되기를 기다렸지만 연결하지 못했습니다. PC 앱을 켜 둔 채 ‘PC 자동 연결 복구’를 눌러주세요.";
  }
  if (code === "BLUETOOTH_PERMISSION_REQUIRED") return "주변 기기 권한을 허용한 뒤 다시 시도하세요.";
  if (code === "BLUETOOTH_OFF") return "폴더폰의 Bluetooth를 켠 뒤 다시 시도하세요.";
  if (code === "BLUETOOTH_PC_NOT_FOUND") return "주변 PC를 찾지 못했습니다. PC 앱을 켜 둔 채 잠시 후 다시 시도하세요.";
  if (code.startsWith("BLUETOOTH_")) return "Bluetooth 근거리 검색으로 PC 연결정보를 갱신하지 못했습니다. 두 기기의 Bluetooth를 확인한 뒤 다시 시도하거나 QR 대체 연결을 사용하세요.";
  if (code === "QR_SCAN_CANCELLED") return "QR 스캔을 취소했습니다. 연결정보는 변경되지 않았습니다.";
  if (code === "QR_SCANNER_UNAVAILABLE") return "QR 카메라를 열지 못했습니다. 카메라 권한과 인터넷 연결을 확인해 주세요.";
  if (code === "PAIRING_CODE_EXPIRED") return "PC 연결 QR이 만료되었습니다. PC에서 새 QR을 열어 다시 스캔하세요.";
  if (code === "REALM_MISMATCH") return "현재 등록된 매장과 다른 PC의 QR입니다. 원래 연결한 매장 PC의 QR을 스캔하세요.";
  if (code === "REQUEST_EXPIRED") {
    return "휴대폰과 PC의 날짜·시간이 맞지 않아 인증이 거절되었습니다. 자동 날짜·시간을 켠 뒤 다시 시도하세요.";
  }
  if (code === "FINGERPRINT_MISMATCH" || code === "SIGNATURE_INVALID") {
    return "PC 연결 보안정보가 바뀌었습니다. ‘PC 연결 갱신’을 눌러 PC의 새 QR을 스캔하세요.";
  }
  if (code === "DEVICE_SECURITY_FAILED") {
    return "휴대폰 보안 저장소에서 인증정보를 읽지 못했습니다. 앱을 완전히 닫았다가 다시 실행해 주세요.";
  }
  if (code === "PROFILE_INCOMPLETE") {
    return "저장된 PC 연결정보가 완전하지 않습니다. 아래 연결 복구를 열어 PC의 새 QR로 갱신해 주세요.";
  }
  if (code === "STORE_WIFI_AUTOJOIN_REJECTED") {
    return "Android의 자동 Wi-Fi 연결 승인이 완료되지 않았습니다. 표시되는 시스템 확인창에서 이 앱의 매장 전용망 연결을 허용해 주세요.";
  }
  if (code === "UNPAIR_CONFIRMATION_PENDING") {
    return "PC의 기기 해제 완료 여부를 아직 확인하지 못했습니다. PC 앱을 켜면 자동으로 다시 확인하며, 그전까지 기존 연결정보는 지우지 않습니다.";
  }
  if (code === "AUTH_FAILED" || code === "NATIVE_PLUGIN_ERROR") {
    return "PC 허브 인증을 처리하지 못했습니다. PC 앱을 켠 상태에서 잠시 후 다시 시도하세요.";
  }
  if (code === "STAFF_INACTIVE") return "휴직·퇴사 처리된 직원은 로그인할 수 없습니다.";
  return clean(error?.message) || "직원 인증을 완료하지 못했습니다.";
}
