// Navigation availability is only a presentation decision. Every operation
// continues through its existing actor, entitlement and server checks.
export function businessNavigationItems(api, headquarters = false) {
  if (!api) return [];
  const readable = typeof api.load === "function";
  const connected = key => typeof api[key]?.load === "function";
  return [
    { id: "records", label: "마감·공유 자료", group: "매장 운영", available: headquarters && readable },
    { id: "consulting", label: headquarters ? "매장 검토·제안" : "매장 현황·목표", group: "매장 운영", available: readable },
    { id: "settlement", label: "관리사 정산", group: "매장 운영", available: !headquarters && connected("staffSettlement") },
    { id: "directory", label: "매장·직원 관리", group: "매장 운영", available: connected("directory") },
    { id: "website-members", label: "사이트 회원·매장", group: "매장 운영", available: headquarters && connected("websiteAdministration") },
    { id: "ai-credits", label: headquarters ? "요금·구독·AI" : "AI 이용 내역", group: "매장 운영",
      available: connected("directory") && typeof api.directory.read === "function" },
    { id: "communications", label: "공지사항", group: "소통·자료", available: headquarters && connected("communications") },
    { id: "program-design", label: "포스터·공통 서식", group: "소통·자료", available: headquarters && readable },
    { id: "support", label: "불편·개선 제보", group: "소통·자료", available: connected("support") },
    { id: "documents", label: "안내 문서·확인", group: "소통·자료", available: connected("documents") },
    { id: "employee-data", label: headquarters ? "직원자료 처리" : "직원자료 요청", group: "소통·자료", available: connected("employeeData") },
    { id: "close-redelivery", label: "마감 전달 확인", group: "연결·관리", available: headquarters && connected("closeRedelivery") },
    { id: "releases", label: "배포본 관리", group: "연결·관리", available: headquarters && connected("releaseRegistration") },
    { id: "update-reviews", label: "업데이트 검토", group: "연결·관리", available: connected("updateReviews") },
    { id: "headquarters", label: headquarters ? "본사 연결" : "본사 연결·마감", group: "연결·관리", available: typeof api.connection === "function" || readable },
    { id: "sources", label: "외부 조사 자료", group: "연결·관리", available: readable && typeof api.fetchResearch === "function" },
  ].filter(item => item.available);
}
