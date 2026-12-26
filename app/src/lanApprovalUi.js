const STATES = new Set(["idle", "waiting", "committed", "comparison", "waiting_for_phone", "waiting_for_pc", "approved", "rejected", "cancelled", "expired", "discovered", "ready_to_complete", "completed"]);
const ACTIONS = new Set(["discover", "begin", "confirm", "poll", "complete", "cancel", "lan-approval-start", "lan-approval-status", "lan-approval-approve", "lan-approval-reject", "lan-approval-cancel"]);
const text = (value, max = 200) => typeof value === "string" ? value.slice(0, max) : "";

export function assertLanApprovalAction(action) {
  if (!ACTIONS.has(action)) throw Object.assign(new Error("지원하지 않는 연결 동작입니다."), { code: "LAN_APPROVAL_INVALID_ACTION" });
}

// Only presentation fields cross into React. Nonces, keys and bootstrap never do.
export function projectLanApprovalResult(result) {
  if (!result || !STATES.has(result.state)) throw Object.assign(new Error("PC 연결 응답을 확인하지 못했습니다."), { code: "LAN_APPROVAL_INVALID_RESPONSE" });
  const safe = { state: result.state };
  for (const key of ["sessionId", "expiresAt", "deviceId", "mode"]) {
    if (typeof result[key] === "string") safe[key] = text(result[key]);
  }
  if (/^\d{6}$/u.test(result.sas ?? "")) safe.sas = result.sas;
  if (/^[a-f0-9]{64}$/u.test(result.transcriptHash ?? "")) safe.transcriptHash = result.transcriptHash;
  if (result.recovery === true) safe.recovery = true;
  if (result.state === "discovered") {
    safe.candidates = (Array.isArray(result.candidates) ? result.candidates : []).slice(0, 12)
      .filter((candidate) => typeof candidate?.id === "string" && candidate.id.length > 0)
      .map((candidate, index) => ({ id: text(candidate.id), label: text(candidate.label, 80) || `매장 PC ${index + 1}` }));
  }
  return safe;
}

export function lanApprovalErrorMessage(error) {
  const code = String(error?.code ?? "").toUpperCase();
  if (code === "WORKSPACE_DIRTY") return "작성 중인 기록을 저장한 뒤 다시 연결해주세요. 문제번호 171";
  if (code === "SYNC_IN_PROGRESS") return "기록 전송이 끝난 뒤 다시 눌러주세요. 문제번호 171";
  if (/AUTH_SUPERSEDED|SESSION_CHANGED|MANAGER|AUTH_REQUIRED|AUTH_GRANT|UNAUTHORIZED/u.test(code)) return "직원 로그인 상태가 바뀌었습니다. PC에서 원장·실장·본사로 로그인한 뒤 승인을 다시 시작해주세요. 문제번호 172";
  if (/EXPIRED|CANCEL|REJECT/u.test(code)) return "연결 승인이 끝났거나 취소됐습니다. PC에서 ‘새 기기 승인 시작’을 눌러 다시 진행해주세요. 문제번호 173";
  if (/MISMATCH|COMMIT|TRANSCRIPT|FINGERPRINT|CERTIFICATE/u.test(code)) return "양쪽 기기를 같은 연결로 확인하지 못했습니다. 승인하지 말고 PC에서 새로 시작해주세요. 문제번호 174";
  if (/NOT_OPEN|NOT_FOUND|UNREACHABLE|DISCOVERY|WIFI|NETWORK/u.test(code)) return "PC를 찾지 못했습니다. 평소 매장 Wi-Fi를 유지하고 PC의 ‘새 기기 승인 시작’을 눌러주세요. 문제번호 175";
  if (/RATE|BUSY|IN_PROGRESS/u.test(code)) return "다른 연결 확인이 진행 중입니다. PC 화면에서 해당 요청을 마치거나 취소한 뒤 다시 눌러주세요. 문제번호 176";
  return "연결을 마치지 못했습니다. 기록은 유지됩니다. 양쪽 앱을 최신 버전으로 확인한 뒤 다시 시도해주세요. 문제번호 177";
}

export function approvalSecondsRemaining(expiresAt, now = Date.now()) {
  const end = Date.parse(expiresAt);
  return Number.isFinite(end) ? Math.max(0, Math.ceil((end - now) / 1000)) : 0;
}

export function isApprovalPending(state) {
  return ["waiting", "committed", "comparison", "waiting_for_phone", "waiting_for_pc", "ready_to_complete"].includes(state);
}
