export function voiceSegmentState(job) {
  if (job.audioDeletedAt) return "원음 삭제됨 · 저장한 요약 보관";
  if (job.appliedReceiptId) return "관리기록·PC 반영 확인";
  if (job.appliedRecordId) return "관리기록 저장 · PC 확인 대기";
  if (job.confirmedSummaryId) return "요약 확인됨 · 관리기록 반영 대기";
  if (job.errorCode || job.state === "error" || job.processingState === "error") return "확인 필요 · 원음 보관 중";
  if (!job.receiptId) return "기기에 저장됨 · PC 전송 대기";
  if (job.processingState === "processing") return "PC에서 음성 변환 중";
  if (job.processingState === "queued") return "PC 처리 대기";
  if (job.processingState === "review" && job.summaryDraft) return "PC 수신 완료 · 요약 확인 필요";
  if (job.rawTranscript) return "PC 수신 완료 · 변환 원문 확인 필요";
  return "PC 수신 완료 · 직접 요약 가능";
}

export function voiceEngineLabel(engine) {
  if (engine?.state === "ready") return "PC 음성 분석 사용 가능";
  if (engine?.state === "error") return "PC 음성 분석 확인 필요";
  return "자동 음성 분석 미설치 · 직접 요약 가능";
}

// Support text exposes a short stable number, never a raw exception or path.
export function voiceProblemNumber(code) {
  if (/PERMISSION|MICROPHONE|CAPTURE|FOREGROUND/.test(code)) return "801";
  if (/STORAGE/.test(code)) return "802";
  if (/AUTHOR_AUTHORIZATION_REVIEW/.test(code)) return "808";
  if (/AUTH|UNAUTHORIZED|SESSION|LOGOUT/.test(code)) return "804";
  if (/REVISION|CONFLICT/.test(code)) return "805";
  if (/PLAYBACK/.test(code)) return "806";
  if (/DELETE|PROTECTED/.test(code)) return "807";
  if (/SCOPE|BIND/.test(code)) return "808";
  if (/HUB_|NETWORK|TRANSPORT|OFFLINE|TRANSFER_DEFERRED|WIFI/.test(code)) return "803";
  return "899";
}
