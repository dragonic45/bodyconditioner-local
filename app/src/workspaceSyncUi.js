import { isLocalOperationMode } from "./localOperationUi.js";
import { getOperatorConnectionMessage } from "./operatorConnectionHelp.js";

// Connection and record delivery are separate observations. A reachable PC
// does not prove that every record has been received by the other device.
export function describeWorkspaceConnection(status = {}) {
  if (status.connectionError?.code) return { tone: "error", label: "PC 연결 확인 필요", detail: "연결 확인이 필요합니다. 이 기기에 보관한 기록과 전송 완료 여부는 별도로 표시합니다." };
  if (status.paired !== true) return { tone: "attention", label: "PC 연결 전", detail: "승인한 매장 PC 연결을 준비해주세요. 이 표시만으로 기록이 전송되지는 않습니다." };
  if (status.networkConnected === false) return { tone: "error", label: "PC 연결 끊김", detail: "매장 PC에 연결되지 않았습니다. 이 기기의 저장 기록은 유지됩니다." };
  if (status.networkConnected === true) return { tone: "ready", label: "PC 연결됨", detail: "매장 PC의 응답을 확인했습니다. 직원 권한과 기록 반영 상태는 별도로 확인합니다." };
  return { tone: "working", label: "PC 연결 확인 중", detail: "현재 연결 상태를 아직 확인하지 못했습니다. 이전 저장 확인을 새 연결 확인으로 표시하지 않습니다." };
}

export function describeSyncCycleResult(result, { currentConnectionError = null } = {}) {
  if (!result) return null;
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const detail = `PC 반영 ${count(result.acknowledgedCount)}건 · 이 기기에 받은 변경 ${count(result.appliedPullCount)}건`;
  if (result.cycleStatus === "partial_success") {
    const recordReviewOnly = !currentConnectionError && result.hubReachable === true && !result.errorCode && !(result.errors?.length) && ((result.rejectedCount ?? 0) > 0 || (result.conflictCount ?? 0) > 0 || (result.summary?.conflictCount ?? 0) > 0 || (result.summary?.rejectedCount ?? 0) > 0);
    return recordReviewOnly
      ? { tone: "attention", label: "PC 연결 정상 · 기록 검토 필요", detail: `${detail}. 연결은 확인했습니다. ‘고객별 상태’에서 겹친 내용이나 원작성 권한을 확인해주세요. 재설치하거나 Wi-Fi를 바꿀 필요는 없습니다.` }
      : { tone: "attention", label: "일부 반영 · 남은 작업 확인 필요", detail: `${detail}. 완료되지 않은 작업과 원본은 보관합니다.` };
  }
  if (result.errorCode || ["failed", "blocked"].includes(result.cycleStatus)) return { tone: "error", label: "동기화 확인 필요", detail: `${detail}. 전송을 완료하지 못했습니다. 입력 기록은 지우지 않습니다.` };
  if ((result.rejectedCount ?? 0) > 0 || (result.conflictCount ?? 0) > 0) return { tone: "attention", label: "미반영 기록 확인 필요", detail: `${detail}. 거절되거나 겹친 수정은 따로 확인해주세요.` };
  return { tone: "ready", label: "이번 전송 결과", detail };
}

export function describeWorkspaceSync({ activity = {}, summary = {}, status = {} } = {}) {
  const automatic = ["workspace_background_save", "customer_save"].includes(activity.reason);
  if (activity.running && !automatic) return { tone: "working", label: "기록 동기화 중", detail: "저장된 기록을 보내고 다른 기기의 변경을 받고 있습니다." };
  const code = status.connectionError?.code ?? activity.errorCode;
  if (activity.result?.cycleStatus === "partial_success" && !status.connectionError?.code) return describeSyncCycleResult(activity.result);
  if (code === "SYNC_QUEUE_CAPACITY_REACHED") return { tone: "attention", label: "기기 저장 · 전송 대기열 확인", detail: "기록 원본은 이 기기에 저장되어 있습니다. PC와 동기화해 대기열 공간을 확보하면 남은 기록을 이어서 보냅니다. 앱 데이터는 지우지 마세요." };
  if (["EMERGENCY_PROOF_REVIEW_REQUIRED", "EMERGENCY_PROOF_INVALID"].includes(code)) return { tone: "attention", label: "비상 승인 기록 확인 필요", detail: "PC에서 비상 승인 근거를 확인하지 못했습니다. 원작성자·승인 자료·미전송 기록은 기기에 보존합니다. 앱 데이터를 지우거나 작성자를 바꾸지 마세요." };
  if (code === "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED") return { tone: "attention", label: "작성 권한 확인 필요", detail: "작성 뒤 직원 권한이 변경된 기록을 기기에 보관했습니다. PC에서 확인하기 전에는 원본을 지우거나 작성자를 바꾸지 않습니다." };
  if (isLocalOperationMode(status) && ["HUB_UNREACHABLE", "HUB_UNAVAILABLE", "WIFI_DISABLED", "WIFI_REQUIRED", "INTERNET_PRESERVATION_REQUIRED", "STORE_WIFI_REJECTED"].includes(code)
    && !(summary.conflictCount > 0) && !(summary.rejectedCount > 0)) return { tone: "attention", label: "로컬 업무 · PC 연결 대기", detail: `사용 기간 제한 없이 기기에 저장합니다. 전송 대기 ${summary.pendingCount ?? 0}건 · PC에 연결되면 다시 전송합니다. 일반 인터넷과 기기 업무는 유지합니다.` };
  if (["WIFI_DISABLED", "WIFI_REQUIRED", "INTERNET_PRESERVATION_REQUIRED", "STORE_WIFI_REJECTED"].includes(code)
    && !(summary.conflictCount > 0) && !(summary.rejectedCount > 0)) return { tone: "attention", label: "기기 저장 · 전송 대기", detail: "일반 인터넷과 기기 업무를 유지합니다. 가능한 PC 전송 경로가 생기면 다시 시도합니다." };
  if (code) return { tone: "error", label: "동기화 확인 필요", detail: `기기 기록은 보관되어 있습니다. ${getOperatorConnectionMessage({ code }, { platform: status.platform, cleanupKind: status.cleanupKind })}` };
  if ((summary.conflictCount ?? 0) > 0 || (activity.result?.conflictCount ?? 0) > 0) {
    return { tone: "attention", label: "겹친 수정 확인 필요", detail: "양쪽 원본을 보관했습니다. 고객 기록은 ‘고객별 상태’에서, 프로그램 설정은 프로그램 메뉴에서 확인해주세요." };
  }
  if ((summary.failedCount ?? 0) > 0 || (summary.rejectedCount ?? 0) > 0 || (activity.result?.rejectedCount ?? 0) > 0) {
    return { tone: "error", label: "미반영 기록 확인 필요", detail: "아직 전송되지 않았거나 확인이 필요한 기록이 있습니다. 원본은 이 기기에 보관되어 있습니다." };
  }
  if (isLocalOperationMode(status)) return { tone: "attention", label: "기기 업무 · 전송 상태 확인", detail: `사용 기간 제한 없이 기기에 저장합니다. 전송 대기 ${summary.pendingCount ?? 0}건 · 연결되면 자동 전달하며 남은 기록은 ‘기록 정리함’에서 확인합니다.` };
  if ((summary.pendingCount ?? 0) > 0) return { tone: "attention", label: "기기 저장 · 전송 대기", detail: "PC의 저장 확인을 기다리는 기록이 있습니다. 원본은 이 기기에 보관됩니다." };
  if (!status.paired || !status.authenticated) return { tone: "attention", label: "로그인 후 동기화", detail: "PC 연결과 직원 로그인이 필요합니다." };
  if (!status.networkConnected) return { tone: "attention", label: "기기 저장 · 연결 대기", detail: "연결 복구 후 기록을 자동으로 주고받습니다." };
  const last = activity.result?.cycleStatus === "success" && activity.result.hubReachable === true
    ? activity.checkedAt : summary.lastSuccessfulSyncAt;
  return last ? { tone: "ready", label: "연동 대상 기록 확인됨", detail: "PC 허브와 보내기·받기를 확인했습니다. 상대 기기도 받아야 화면에 반영됩니다." }
    : { tone: "attention", label: "연결됨 · 기록 확인 전", detail: "PC 연결 성공과 데이터 반영은 별도로 확인합니다." };
}
