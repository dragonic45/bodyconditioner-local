export function benefitSyncFailureMessage(error) {
  const code = error?.code ?? error?.message;
  if (code === "BENEFIT_AUTHORITY_REVIEW_REQUIRED") return "이전 PC의 직원 권한 확인이 필요합니다. 현재 매장 PC에 연결해 이 직원의 PIN으로 한 번 로그인해 주세요. 기존 이용 내역은 보관됩니다.";
  if (code === "BENEFIT_CURRENT_SESSION_REQUIRED" || code === "BENEFIT_SESSION_CHANGED") return "직원 로그인 상태가 바뀌었습니다. 작성 중인 내용을 저장한 뒤 다시 로그인해 주세요. 기존 이용 내역은 보관됩니다.";
  if (code === "BENEFIT_NATIVE_UPGRADE_REQUIRED") return "이용혜택을 연결하려면 앱 업데이트가 필요합니다. 기존 이용 내역은 보관됩니다.";
  return "PC 확인이 되지 않았습니다. 저장된 이용 내역은 보관됩니다.";
}
