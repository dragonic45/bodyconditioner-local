import { isPairedSyncRequestAuthorized } from "./pairedSessionLifecycle.js";
import { getOperatorConnectionIssue } from "./operatorConnectionHelp.js";
import { safeSyncDiagnosticCode } from "./syncDiagnostics.js";

const count = value => Number.isSafeInteger(value) && value >= 0 ? `${value}건` : "미확인";
const hasUnresolved = result => [result?.rejectedCount, result?.conflictCount, result?.summary?.rejectedCount,
  result?.summary?.conflictCount].some(value => Number.isSafeInteger(value) && value > 0);

// This view describes an observed response, never a repair or whole-store success.
export function describeSyncRecoveryResult(result) {
  const counts = `PC 반영 ${count(result?.acknowledgedCount)} · 이 기기에 받은 변경 ${count(result?.appliedPullCount)}`;
  if (!result || !["success", "partial_success", "failed", "blocked"].includes(result.cycleStatus)) {
    return { label: "기록 맞추기 결과 확인 필요", detail: "완료 결과를 확인하지 못했습니다. 같은 기록의 처리 결과를 다시 확인하거나 진단정보를 남길 수 있습니다." };
  }
  if (result.cycleStatus === "blocked") return { label: "기록 맞추기 보류", detail: `${counts}. 로그인·기기 상태나 확인할 기록을 살펴보세요.` };
  if (result.cycleStatus === "failed") return { label: "기록 맞추기 미완료", detail: `${counts}. 아래 문제 안내와 진단정보로 이어서 확인할 수 있습니다.` };
  if (result.cycleStatus === "partial_success" || hasUnresolved(result)) {
    return { label: "일부 반영 · 확인 필요", detail: `${counts}. 남은 기록은 기록 정리함에서 확인하세요. 겹친 수정은 직접 비교해 결정합니다.` };
  }
  if (result.hubReachable !== true || result.errorCode || result.errors?.length) {
    return { label: "처리 응답 · 연결 확인 필요", detail: `${counts}. 이번 응답만으로 전송 완료를 확인할 수 없습니다.` };
  }
  return { label: "이번 기록 맞추기 완료", detail: `${counts}. 상대 기기의 수신이나 다른 프로그램 문제의 해결 여부는 별도로 확인합니다.` };
}

// Only existing, bounded status fields are read. Native/DB still own permission
// enforcement; this helper never invents credentials, clears queues or reconnects.
export function describeSyncRecovery({ status = {}, activity = {}, summary = {}, error, canRetry = false } = {}) {
  status ??= {}; activity ??= {}; summary ??= {};
  const running = activity.running === true;
  let connection;
  if (status.statusError) connection = { label: "연결 상태 조회 실패", detail: "상태를 읽지 못했습니다. 기존 기기 등록이 없어졌다는 뜻은 아닙니다." };
  else if (status.paired === false) connection = { label: "기기 연결 등록 확인 필요", detail: "이 기기의 연결 등록을 확인하세요. 기존 매장·계정을 새로 만들지는 않습니다." };
  else if (status.networkConnected === true) connection = { label: "최근 연결 상태 · 연결됨", detail: "이 기기에 알려진 상태입니다. 실제 기록 전달 결과는 기록 맞추기에서 확인합니다." };
  else if (status.networkConnected === false) connection = { label: "최근 연결 상태 · 연결 대기", detail: status.platform === "windows"
    ? "PC 프로그램과 매장 랜선·공유기 연결을 확인하세요. Wi-Fi 카드가 꼭 필요한 것은 아닙니다."
    : "매장 PC 프로그램과 평소 매장 Wi-Fi 연결을 확인하세요." };
  else connection = { label: "연결 상태 미확인", detail: "이 기기에서 확인된 연결 상태가 아직 없습니다." };

  const boundaryPending = status.logoutPending || status.unpairConfirmationPending || status.networkCleanupPending
    || status.identityRecoveryInProgress || status.authorityStoragePending;
  const localWork = boundaryPending
    ? { label: "직원·기기 처리 확인 중", detail: "진행 중인 처리가 끝난 뒤 현재 직원의 사용 상태를 확인하세요." }
    : status.localAuthenticated === true || status.authenticated === true
      ? { label: "직원 로그인 상태 확인됨", detail: "기록 저장 상태와 PC 전달 결과는 아래에서 따로 확인합니다." }
      : { label: "직원 로그인 확인 필요", detail: "본인의 로그인 상태를 확인하세요. 계정이나 PIN을 새로 만들 필요는 없습니다." };
  const result = activity.running === false ? activity.result : null;
  const records = running
    ? { label: "기록 맞추기 진행 중", detail: "현재 요청의 결과를 기다리고 있습니다. 이전 성공 결과를 이번 결과로 표시하지 않습니다." }
    : result ? describeSyncRecoveryResult(result)
      : { label: "이번 기록 맞추기 결과 없음", detail: "자동으로 다시 보내지 않습니다. 필요한 경우 저장된 기록을 한 번 맞출 수 있습니다." };
  records.detail += ` 전송 대기 ${count(summary.pendingCount)} · 실패 ${count(summary.failedCount)} · 겹친 수정 ${count(summary.conflictCount)}.`;
  const rawCode = running ? null : error?.code ?? status.connectionError?.code ?? activity.errorCode;
  const code = safeSyncDiagnosticCode(rawCode);
  const issue = code === "NONE" ? null : getOperatorConnectionIssue({ code }, { platform: status.platform, cleanupKind: status.cleanupKind })
    ?? { number: "199", title: "연결 문제 확인이 필요합니다.", action: "진단정보를 확인해 매장관리자에게 전달하거나 본사 제보에 첨부하세요." };
  let reason = "";
  if (running) reason = "진행 중인 기록 맞추기가 끝나면 다시 확인할 수 있습니다.";
  else if (boundaryPending) reason = "직원·기기 처리가 끝난 뒤 다시 확인하세요.";
  else if (status.nativeAvailable === true && !isPairedSyncRequestAuthorized(status)) reason = "현재 직원의 로그인·기기 권한을 확인한 뒤 기록을 맞출 수 있습니다.";
  else if (!canRetry) reason = "현재 화면에서 기록 맞추기를 시작할 수 없습니다.";
  return { connection, localWork, records, issue: issue ? { ...issue, action: issue.action.replaceAll("동기화 새로고침", "저장된 기록 맞추기") } : null,
    retry: { allowed: !reason, reason } };
}
