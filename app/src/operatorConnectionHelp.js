// Stable, non-sensitive support numbers. Never interpolate a native message,
// address, credential, customer value or arbitrary diagnostic payload here.
export function getOperatorConnectionIssue(error, { context = "sync", platform, cleanupKind } = {}) {
  const code = String(error?.code ?? error?.details?.code ?? "").trim().toUpperCase();
  const kind = cleanupKind ?? error?.cleanupKind ?? error?.details?.cleanupKind;
  const retry = context === "update" ? "PC의 새 버전 확인"
    : context === "directory" ? (platform === "windows" ? "PC 서비스 다시 확인" : "PC 최신 명단 가져오기")
    : context === "login" ? (platform === "windows" ? "PC 서비스 다시 확인" : "저장된 연결 복구")
      : "동기화 새로고침";
  const issue = (number, title, action) => ({ number, title, action,
    message: `${title} ${action} 계속되면 ‘문제번호 ${number}’라고 알려주세요.` });
  if (code === "CUSTOMER_DATA_REQUEST_SYNC_INVALID") return issue("124", "PC와 휴대폰의 기록 정리 형식을 확인해야 합니다.",
    "두 앱의 업데이트 버전을 확인해주세요. 최신 버전에서도 계속되면 진단정보를 전달해주세요. 기존 자료는 보관합니다.");
  if (code === "CUSTOMER_DATA_REQUEST_LOCAL_REVIEW_REQUIRED") return issue("125", "PC의 정리 요청 이후 이 기기에서 달라진 기록이 있습니다.",
    "기록 정리함에서 보관된 변경 내용을 확인해주세요. 원문을 확인하기 전에는 자동 정리하지 않습니다.");
  if (code === "STAFF_STORE_MISMATCH") return issue("123", "직원의 소속 매장과 현재 PC의 매장이 다릅니다.",
    "관리자에게 이 직원의 매장 연결 확인을 요청하세요. PIN을 다시 만들거나 앱을 삭제할 필요는 없습니다. 기존 기록은 유지됩니다.");
  if (code === "CONNECTION_PREPARATION_CANCELLED") return issue("332", "Windows 승인이 취소되어 연결 허용을 준비하지 않았습니다.", "필요할 때 ‘PC 연결 준비 확인’부터 다시 진행하세요.");
  if (code === "CONNECTION_MANAGER_REQUIRED") return issue("333", "연결 허용은 실장·원장 로그인이 필요합니다.", "기록을 저장한 뒤 실장·원장으로 로그인해 연결 준비를 열어주세요.");
  if (code === "CONNECTION_CHECK_TIMEOUT") return issue("334", "Windows 확인 시간이 지났습니다. 완료 여부는 아직 확인되지 않았습니다.", "열린 Windows 승인창을 처리한 뒤 ‘PC 연결 준비 확인’을 눌러주세요. 확인 없이 허용 준비를 반복하지 마세요.");
  if (code.startsWith("CONNECTION_")) return issue("331", "PC 연결 준비를 완료하지 못했습니다. 기존 기록은 유지합니다.", "‘PC 연결 준비 확인’을 다시 눌러주세요. 공유기 초기화·앱 삭제·방화벽 끄기는 하지 마세요.");
  if (context === "directory" && ["AUTH_REQUIRED", "ONLINE_AUTH_REQUIRED", "AUTH_GRANT_EXPIRED", "INVALID_AUTH_GRANT"].includes(code)) return issue("111",
    "PC의 직원 명단을 불러오지 못했습니다. 직원이 삭제되었다는 뜻은 아닙니다.",
    "PC 프로그램을 확인하고 ‘명단 다시 확인’을 눌러주세요. 기기에 이미 사용 준비된 직원은 PIN으로 업무를 계속할 수 있습니다.");
  if (["AUTH_SESSION_SUPERSEDED", "AUTH_SUPERSEDED"].includes(code)) return issue("111",
    "직원 사용 상태가 바뀌어 이번 요청을 중단했습니다. 저장된 기록은 유지합니다.",
    "현재 직원으로 다시 시도해주세요. PIN 화면이라면 본인을 선택하고 잠금을 해제하세요.");
  if (["AUTH_REQUIRED", "ONLINE_AUTH_REQUIRED", "AUTH_GRANT_EXPIRED", "INVALID_AUTH_GRANT", "SYNC_SESSION_REQUIRED"].includes(code)) return issue("111",
    "직원 사용 상태를 다시 확인해야 합니다. Wi-Fi 비밀번호 오류는 아닙니다.",
    "작성 중인 기록을 저장한 뒤 직원 전환에서 본인의 PIN으로 다시 들어와주세요. 계속되면 동기화 창의 ‘진단정보 복사’를 이용하고 앱이나 기기 등록은 지우지 마세요.");
  if (["SYNC_QUEUE_RESULT_INVALID", "SYNC_QUEUE_FAILED", "INVALID_ACK", "INVALID_RECEIPTS", "SYNC_FAILED", "SYNC_QUEUE_ACK_FAILED"].includes(code)) return issue("112",
    "보낸 기록의 처리 결과를 확인하지 못했습니다. 기록 원본은 기기에 보관합니다.",
    "‘동기화 새로고침’을 한 번 누른 뒤 계속되면 ‘진단정보 복사’를 이용해주세요. 앱 데이터는 삭제하지 마세요.");
  if (["SYNC_QUEUE_SCOPE_MISMATCH", "OPERATION_ID_REUSED", "OPERATION_IMMUTABLE_MISMATCH", "INVALID_ENVELOPE", "INVALID_PAYLOAD_HASH", "PAYLOAD_HASH_MISMATCH", "INVALID_PAYLOAD", "INVALID_OPERATION_ID", "INVALID_ACTOR_GRANT", "INVALID_TRANSACTION", "INVALID_REVISION", "INVALID_TOMBSTONE", "UNKNOWN_FIELD", "STORE_NOT_ALLOWED", "OPERATION_NOT_ALLOWED", "UNSIGNED_SYNTHETIC_ONLY", "TOO_MANY_OPERATIONS"].includes(code)) return issue("118",
    "보낼 기록의 내용 또는 등록정보를 확인해야 합니다. 원본은 기기에 보관합니다.",
    "Wi-Fi를 바꾸거나 기록을 다시 작성하지 마세요. 동기화 창의 ‘진단정보 복사’를 보내주세요. 받을 수 있는 PC 자료는 따로 확인합니다.");
  if (["SYNC_QUEUE_STORAGE_AUTH_FAILED", "SYNC_QUEUE_STORAGE_FAILED", "SYNC_QUEUE_STORAGE_INVALID", "SYNC_QUEUE_CAPACITY_REACHED"].includes(code)) return issue("119",
    "기기에 보관한 전송 대기자료를 처리하지 못했습니다. PIN 오류라는 뜻은 아닙니다.",
    "앱 데이터나 대기 기록을 삭제하지 말고 ‘진단정보 복사’를 보내주세요. 원본을 보존한 상태에서 확인합니다.");
  if (["NATIVE_PLUGIN_ERROR", "PAIRED_HUB_ERROR", "NATIVE_UNAVAILABLE", "SYNC_ENQUEUE_FAILED", "SYNC_ENQUEUE_RESULT_INVALID", "SYNC_QUEUE_RETRY_FAILED", "SYNC_QUEUE_STATUS_FAILED", "SYNC_QUEUE_RESULTS_FAILED", "SYNC_QUEUE_ACKNOWLEDGE_FAILED", "SYNC_PUSH_FAILED", "SYNC_PULL_FAILED", "HUB_PULL_FAILED", "HUB_PUSH_FAILED", "TRANSPORT_REQUIRED", "SYNC_PREPARE_FAILED", "SYNC_RESULT_COLLECTION_FAILED", "SYNC_QUEUE_ENQUEUE_FAILED"].includes(code)) return issue("120",
    "동기화 처리 중 확인이 필요한 문제가 생겼습니다. 저장된 기록은 유지합니다.",
    "한 번 다시 시도한 뒤 계속되면 ‘진단정보 복사’를 보내주세요. 앱 삭제나 PC 재등록은 하지 마세요.");
  if (code === "LOGOUT_PENDING") return issue("111",
    "직원 로그아웃을 확인하고 있습니다. 기기 연결과 고객 기록은 유지합니다.",
    "잠시 기다린 뒤 앱을 다시 열어주세요. 계속되면 ‘진단정보 복사’를 보내주세요. 기기를 다시 등록할 필요는 없습니다.");
  if (["LOCAL_RESUME_FAILED", "LOCAL_AUTH_REQUIRED"].includes(code)) return issue("111",
    "기기 업무와 PC 전송의 직원 상태를 확인하고 있습니다. 저장된 기록은 유지합니다.",
    "현재 직원으로 ‘동기화 새로고침’을 한 번 누른 뒤 계속되면 ‘진단정보 복사’를 보내주세요. Wi-Fi 비밀번호를 바꾸거나 기기를 재등록하지 마세요.");
  if (["FORBIDDEN", "INVALID_REALM", "INVALID_DEVICE", "INVALID_CONTRACT_VERSION", "INVALID_REQUEST", "DEVICE_NOT_FOUND", "DEVICE_SESSION_MISMATCH", "EMERGENCY_PROOF_REVIEW_REQUIRED", "EMERGENCY_PROOF_INVALID"].includes(code)) return issue("117",
    "이 작업의 권한 또는 등록 범위를 확인하지 못했습니다. 기록은 보관합니다.",
    "PC의 원장에게 확인을 요청하고 ‘진단정보 복사’를 보내주세요. 등록정보나 작성자를 임의로 바꾸지 마세요.");
  if (code === "OPERATION_IN_PROGRESS") return issue("121", "이미 같은 작업을 처리하고 있습니다.", "진행 중인 요청이 끝난 뒤 상태를 확인해주세요.");
  if (["DEVICE_SYNC_STATUS_FAILED", "DEVICE_SYNC_REQUEST_FAILED", "DEVICE_SYNC_REQUEST_UNAVAILABLE", "SYNC_REQUEST_PROGRESS_FAILED", "SYNC_REQUEST_NOT_FOUND", "UNKNOWN_COMMAND"].includes(code)) return issue("122",
    "휴대폰 동기화 요청의 처리 상태를 확인하지 못했습니다. 기존 기록은 유지합니다.",
    "PC와 휴대폰의 업데이트 버전을 확인한 뒤 ‘요청 상태 확인’을 눌러주세요. 요청 접수와 전송 완료는 서로 다릅니다.");
  if (["DEVICE_REVOKED", "LOCAL_CREDENTIAL_REVOKED", "LOCAL_AUTH_REVOKED", "LOCAL_AUTHORIZATION_REVOKED"].includes(code)) return issue("113",
    "이 기기 또는 직원의 사용 권한이 변경되었습니다. 기록은 보관합니다.",
    "PC의 원장에게 직원·기기 상태 확인을 요청해주세요. Wi-Fi를 바꾸거나 재등록을 반복하지 마세요.");
  if (["REQUEST_EXPIRED", "REQUEST_NOT_YET_VALID", "CLOCK_SKEW"].includes(code)) return issue("116",
    "전송 요청의 유효시간을 확인하지 못했습니다. 기록은 보관합니다.",
    "두 기기의 ‘자동 날짜·시간’을 확인한 뒤 동기화해주세요. 기록을 지우거나 작성 시각을 바꾸지 마세요.");
  if (["INVALID_OFFLINE_AUTHORIZATION", "ROLE_NOT_ALLOWED", "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED"].includes(code)) return issue("117",
    "PC에서 이번 기록의 작성 권한을 확인하지 못했습니다. 원본은 보관합니다.",
    "PC의 원장에게 직원 상태 확인을 요청하고, 계속되면 동기화 창에서 ‘진단정보 복사’를 이용해주세요.");
  if (code === "STORE_NETWORK_UNAVAILABLE" || code === "HUB_NETWORK_UNAVAILABLE") return issue("114",
    "현재 연결에서 매장 PC를 찾지 못했습니다.",
    "PC를 기존 랜선 또는 평소 매장 Wi-Fi에 연결하세요. 휴대폰 Wi-Fi를 전용망으로 바꿀 필요는 없습니다. 계속되면 PC의 ‘휴대폰 연결 준비’에서 확인해주세요.");
  if (code.startsWith("FIRST_OWNER_")) return issue("115",
    code === "FIRST_OWNER_ALREADY_CONFIGURED" ? "이 PC에는 이미 직원 계정이 있습니다." : "새 PC의 운영자 설정을 완료하지 못했습니다.",
    "기존 계정과 기록은 그대로 두고 ‘PC 준비 다시 확인’을 눌러주세요. 기존 매장 PC를 교체하는 경우 새 매장으로 설정하지 마세요.");
  if (platform === "windows" && ["HUB_UNREACHABLE", "RECONNECT_FAILED", "WIFI_REQUIRED"].includes(code)) return issue("110",
    "PC 프로그램의 연결 처리를 다시 확인해야 합니다.",
    "작성 중인 내용을 저장하고 PC 프로그램을 닫았다가 다시 열어주세요. 휴대폰을 연결하거나 새 계정을 만들 필요는 없습니다.");
  if (["WIFI_DISABLED", "WIFI_REQUIRED"].includes(code)) return issue("101",
    "PC로 보낼 자료가 기다리고 있습니다.",
    `평소 사용하는 매장 Wi-Fi에 연결한 뒤 ‘${retry}’ 버튼을 눌러주세요. 사용 준비가 된 직원은 인터넷 없이도 기기에서 업무를 계속할 수 있습니다.`);
  if (["HUB_UNREACHABLE", "HUB_UNAVAILABLE", "RECONNECT_FAILED", "LOCAL_NETWORK_BLOCKED", "STORE_WIFI_TIMEOUT", "STORE_WIFI_REJECTED"].includes(code)) return issue("102",
    context === "directory" ? "PC 최신 명단을 아직 받지 못했습니다. 이 기기에 준비된 직원의 PIN 로그인과 기록 저장은 계속 사용할 수 있습니다." : "PC에 연결하지 못했습니다. PIN이 틀렸다는 뜻은 아닙니다.",
    `PC 프로그램을 켜고 휴대폰을 평소 매장 Wi-Fi에 연결한 뒤 ‘${retry}’ 버튼을 눌러주세요. 앱을 삭제하거나 다시 등록하지 마세요.`);
  if (code === "STORE_WIFI_POLICY_CLEANUP_PENDING" || (code === "STORE_WIFI_SUGGESTION_CLEANUP_FAILED" && kind === "legacy_policy")) return issue("103",
    "이전 Wi-Fi 연결 설정을 정리하고 있습니다. 기기 등록은 유지됩니다.",
    `사용 준비가 된 직원은 기기에서 업무를 계속하세요. 전송할 때는 평소 매장 Wi-Fi에서 ‘${retry}’ 버튼을 눌러주세요.`);
  if (code === "STORE_WIFI_SUGGESTION_CLEANUP_FAILED") return issue("104",
    kind === "confirmed_unpair" ? "기기 등록 해제 후 연결정보 정리가 남았습니다." : "연결정보 정리가 아직 끝나지 않았습니다.",
    "앱을 닫았다가 다시 열어주세요. 정리가 끝나기 전에 앱을 삭제하거나 새로 등록하지 마세요.");
  if (code === "INTERNET_PRESERVATION_REQUIRED") return issue("105",
    "현재 인터넷 연결을 유지하고 있습니다. 기기 업무는 계속할 수 있습니다.",
    `평소 매장 Wi-Fi에서 ‘${retry}’ 버튼을 눌러주세요. 전송을 위해 잠깐 연결을 바꾸려면 동기화 창의 ‘다른 연결로 한 번 전송’을 선택하세요.`);
  if (["FINGERPRINT_MISMATCH", "SIGNATURE_INVALID", "REALM_MISMATCH", "DEVICE_SECURITY_FAILED", "PROFILE_INCOMPLETE"].includes(code)) return issue("106",
    "기기 등록정보의 안전성을 확인하지 못해 전송을 멈췄습니다.",
    "앱을 닫았다가 다시 열어주세요. 계속되면 앱 삭제·기기 재등록 대신 문제번호를 알려주세요.");
  if (code === "UNPAIR_CONFIRMATION_PENDING") return issue("107",
    "기기 등록 해제가 완료됐는지 확인하고 있습니다.",
    "PC 프로그램을 켜고 ‘PC 해제 결과 다시 확인’을 눌러주세요. 확인 전까지 기존 기록과 연결정보를 보존합니다.");
  if (["LOCAL_NETWORK_PERMISSION_REQUIRED", "STORE_WIFI_PERMISSION_REQUIRED", "STORE_WIFI_PERMISSION_DENIED", "STORE_WIFI_PERMISSION_PERMANENTLY_DENIED", "STORE_WIFI_RUNTIME_PERMISSION_MISSING", "STORE_WIFI_PLATFORM_RESTRICTED"].includes(code)) return issue("108",
    "휴대폰의 연결 허용을 확인해야 합니다.",
    `휴대폰 설정의 바디컨디셔너 앱 권한에서 ‘근처 기기’를 허용한 뒤 ‘${retry}’ 버튼을 눌러주세요. 허용 항목이 없으면 문제번호를 알려주세요.`);
  if (code === "WORKSPACE_DIRTY" || code === "ANDROID_UPDATE_TRANSFER_IN_PROGRESS") return issue("302",
    "저장하거나 전송 중인 작업이 있어 설치를 잠시 미뤘습니다.",
    "열린 작업을 저장하고 진행 중인 전송이 끝난 뒤 다시 설치해주세요. 보관 중인 미전송 기록은 지우지 않습니다.");
  if (code === "ANDROID_RUNTIME_CONTEXT_CHANGED" || code.startsWith("ANDROID_RUNTIME_")) return issue("303",
    "현재 로그인과 앱 자료의 상태를 다시 확인해야 합니다.",
    "현재 매장 연결을 확인한 뒤 ‘선택된 시험 버전 확인’을 다시 눌러주세요.");
  if (code.startsWith("ANDROID_TRIAL_") || code === "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED") return issue("304",
    "관리자의 시험 버전 선택이나 기기 등록 상태를 다시 확인해야 합니다.",
    "매장관리자에게 이 기기가 선택되어 있는지 확인하고 ‘선택된 시험 버전 확인’을 다시 눌러주세요. 기존 앱과 기록은 유지됩니다.");
  if (/ANDROID_UPDATE_.*(?:FORMATS|SIGNER|PACKAGE_MISMATCH|ABI_MISMATCH)/u.test(code)) return issue("305",
    "이 시험 버전이 현재 앱과 자료에 맞는지 확인하지 못했습니다.",
    "앱을 삭제하거나 다시 등록하지 말고 매장관리자에게 이 문제번호를 알려주세요. 맞는 후보를 준비한 뒤 다시 진행할 수 있습니다.");
  if (code.startsWith("ANDROID_UPDATE_") || code.startsWith("ANDROID_INSTALL_") || code.startsWith("ANDROID_PACKAGE_")) return issue("301",
    "업데이트를 완료하지 못했습니다. 기존 앱을 지우지 마세요.",
    "PC 프로그램을 켜고 평소 매장 Wi-Fi에서 ‘PC의 새 버전 확인’을 다시 눌러주세요.");
  return null;
}

export function getOperatorConnectionMessage(error, options = {}) {
  return getOperatorConnectionIssue(error, options)?.message
    ?? "요청을 완료하지 못했습니다. 기존 앱과 기록은 그대로 두고 한 번 다시 시도하세요. 계속되면 문제번호 199를 알려주세요.";
}
