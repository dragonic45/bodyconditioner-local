const reasons = {
  HQ_CLOSE_PREDECESSOR_REQUIRED: "이전 판본의 전달이 먼저 확인되어야 합니다. 이번 요청은 다른 판본을 대신 보내지 않았습니다.",
  HQ_CUSTODY_BUSY: "기존 마감 송신 작업 중이어서 이번 요청은 추가 전송하지 않았습니다.",
  HQ_CLOSE_REDELIVERY_EXECUTION_UNKNOWN: "실행 도중 결과를 보관하지 못해 실행 여부가 미확인입니다. 같은 요청으로 새 전송을 반복하지 않습니다.",
  HQ_CLOSE_REDELIVERY_SOURCE_CHANGED: "원 PC 또는 원자료 연결이 달라져 실행할 수 없습니다.",
  HQ_SOURCE_AUTHORITY_CHANGED: "현재 원 PC의 승인된 연결을 확인하지 못했습니다.",
  HQ_CUSTODY_APPROVAL_CHANGED: "선택한 원승인과 현재 보관 자료가 달라 실행하지 않았습니다.",
  HQ_CLOSE_REDELIVERY_CLEANUP_BLOCKED: "이 마감은 정리 제한이 있어 원문을 다시 보내지 않습니다.",
  HQ_DAILY_SEND_FENCED: "이 마감은 정리 제한이 있어 원문을 다시 보내지 않습니다.",
  HQ_CUSTODY_ORIGINAL_UNAVAILABLE: "선택한 승인 원문을 보관함에서 확인하지 못했습니다. 다른 자료를 대신 만들지 않습니다.",
  HQ_CUSTODY_MISSING: "선택한 승인 원문을 보관함에서 확인하지 못했습니다.",
  HQ_CLOSE_REDELIVERY_UNSUPPORTED_VARIANT: "이 자료는 원승인 마감 재전송 범위가 아닙니다. 원문이나 새 승인을 만들지 않습니다.",
  HQ_CLOSE_REDELIVERY_REQUESTER_CHANGED: "요청한 본사 담당자의 현재 권한을 확인하지 못해 새 실행을 허용하지 않습니다.",
  HQ_AUTHORITY_REVIEW_CHANGED: "현재 승인 권한이 달라졌습니다. 원래 요청과 이미 확인한 결과는 보존합니다.",
  HQ_CLOSE_DESTINATION_CHANGED: "원래 전달 대상과 현재 연결이 달라 실행할 수 없습니다.",
  HQ_CONNECTION_FAILED: "통신 결과를 확인하지 못했습니다. 실제 수신 여부는 미확인입니다.",
};
export const closeRedeliveryDate = value => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString("ko-KR") : "미확인";
export const closeRedeliveryReason = code => reasons[code] ?? "정확한 원자료의 처리 결과를 확인하지 못했습니다. 같은 요청의 결과를 다시 확인해주세요.";
export const sameCloseRedeliveryOriginal = (a, b) => !!a && !!b && a.storeId === b.storeId
  && a.reference.closeId === b.reference.closeId && a.reference.approvalHash === b.reference.approvalHash;
export const closeRedeliveryErrorText = error => ({
  HQ_DIRECTORY_LOGIN_REQUIRED: "현재 본사 계정의 연결을 먼저 확인해주세요.",
  HQ_AUTH_LOGIN_REQUIRED: "현재 본사 계정의 연결을 먼저 확인해주세요.",
  HQ_FORBIDDEN: "현재 본사 계정으로 이 매장의 재전송을 처리할 권한을 확인하지 못했습니다.",
  HQ_AUTH_FORBIDDEN: "현재 본사 계정과 등록 PC의 권한을 확인하지 못했습니다.",
  HQ_BUSINESS_SCOPE_CHANGED: "계정 또는 연결 범위가 바뀌었습니다. 현재 계정으로 새로 확인해주세요.",
  HQ_CLOSE_REDELIVERY_REPORT_CHANGED: "선택한 보고와 현재 확인한 자료가 다릅니다. 후보를 다시 조회하고 확인해주세요.",
  HQ_CLOSE_REDELIVERY_NOT_FOUND: "현재 범위에서 이 보고 또는 요청을 확인하지 못했습니다. 저장한 요청은 유지합니다.",
  HQ_ID_REUSED: "저장한 요청과 다른 내용이 확인되었습니다. 원래 요청을 바꾸어 보내지 않았습니다.",
  HQ_CLOSE_REDELIVERY_RESPONSE_INVALID: "응답이 원래 요청과 일치하는지 확인하지 못했습니다. 이전에 확인한 결과는 유지합니다.",
  HQ_CLOSE_REDELIVERY_RECORD_INVALID: "이 PC에 보관한 요청의 일치를 확인하지 못했습니다. 자료를 덮어쓰지 않았습니다.",
})[error?.code] ?? closeRedeliveryReason(error?.code);

// PC results and a central receipt are separate evidence. A historical result
// remains historical if today's reference has been cleaned or is unavailable.
export function closeRedeliveryEvidence(row) {
  const view = row?.observation, result = view?.result?.result;
  const currentReceipt = view?.central?.receipt ?? null;
  const pastReceipt = view?.result?.centralConfirmed ? result?.receipt ?? null : null;
  const admitted = !!(row?.requestAck || view);
  const currentBlocked = !!view && view.central.state !== "current";
  return {
    admitted,
    requestAt: row?.requestAck?.request.requestedAt ?? view?.request.requestedAt ?? null,
    pcAt: view?.pcReceivedAt ?? null,
    centralReceipt: currentReceipt ?? pastReceipt,
    centralHistorical: !currentReceipt && !!pastReceipt,
    centralLabel: currentReceipt ? "같은 원자료 수신 확인" : pastReceipt ? "당시 원자료 수신 확인" : "원자료 수신 미확인",
    result,
    resultLabel: !result ? "실행 결과 미확인" : result.state === "execution_unknown" ? "실행 여부 미확인"
      : result.state === "acknowledged" ? "PC가 원수신 결과를 확인함" : result.attempted === false ? "추가 전송하지 않음" : "전송 후 수신 미확인",
    blocked: currentBlocked || !!view && !view.execution.allowed && !result,
    reason: currentBlocked ? ({ source_changed: "현재 원자료 연결이 달라졌습니다.", cleanup_blocked: "현재 마감에 정리 제한이 있습니다.",
      unsupported_variant: "현재 자료는 원승인 재전송 범위가 아닙니다.", unavailable: "현재 원자료 상태는 확인하지 못했습니다." })[view.central.state]
      : result?.code ? closeRedeliveryReason(result.code) : view && !view.execution.allowed && !result ? closeRedeliveryReason(view.execution.code) : null,
    // A new explicit attempt is offered only after the prior attempt has a
    // recorded result. Lost admission/result responses never mint another ID.
    mayReviewAnother: !!result && ["pending", "failed"].includes(result.state) && !currentReceipt && !pastReceipt && !currentBlocked,
  };
}
