// Authoring only: no legal basis, retention period, consent or deletion policy
// is selected by this helper. It produces the existing plain-text document.
export const NOTICE_PURPOSES = Object.freeze([
  { id: "account", title: "계정·업무 권한", records: "직원 이름, 매장 소속, 역할, 재직 상태, 계정·직원 연결 정보, 인증에 필요한 보호 정보" },
  { id: "settlement", title: "실적·정산 근거", records: "직원별 업무 건수·금액·할인 등 확정 집계, 확정자, 정정 이력" },
  { id: "comparison", title: "교육·운영 비교", records: "현재 직원의 이름과 실적 비교, 매장·프로그램별 집계" },
  { id: "history", title: "변경·안내 확인 이력", records: "수행 계정, 동작·시각, 문서 버전과 읽음·매장 확인 기록" },
]);
export const NOTICE_COMMON_FIELDS = Object.freeze([
  { id: "operator", label: "운영 주체", limit: 160, hint: "실제로 직원정보를 관리하는 사업자의 상호를 적어주세요." },
  { id: "contactTeam", label: "보호 담당자·담당 부서", limit: 160, hint: "문의와 고충을 처리하는 담당자 또는 부서입니다." },
  { id: "contact", label: "업무용 문의 연락처", limit: 300, hint: "직원이 이용할 수 있는 이메일·전화 등 실제 창구를 적어주세요." },
  { id: "effectiveDate", label: "안내 적용일", limit: 10, type: "date", hint: "게시 예정 문서의 적용일을 직접 정해주세요." },
  { id: "access", label: "열람 담당·범위", limit: 2400, multiline: true, hint: "본사·해당 매장관리자·직원이 각각 어떤 자료를 볼 수 있는지 구분해주세요." },
  { id: "hosting", label: "보관 위치·위탁·제공", limit: 3600, multiline: true, hint: "실제 서버 운영자와 위치, 처리 위탁·다른 사업자 제공 여부 및 해당 내용을 확인해 적어주세요. 클라우드 사용만으로 제3자 제공이라고 단정하지 않습니다." },
  { id: "rights", label: "열람·정정·처리정지 등 요청 방법", limit: 3600, multiline: true, hint: "본인 확인·접수·결과 안내 절차와 동의 기반 처리가 있다면 철회 방법을 적어주세요. 이 도우미는 요청을 자동 처리하지 않습니다." },
  { id: "disposal", label: "기간 종료·예외 보존·사본 처리", limit: 3600, multiline: true, hint: "기간이 끝난 자료의 처리 담당·절차·방법, 별도 보존 근거·대상, 서버·PC 사본 처리까지 실제 가능한 방식으로 적어주세요. 자동 파기 기능은 없습니다." },
  { id: "safeguards", label: "안전 관리·추가 안내", limit: 2400, multiline: true, hint: "실제로 적용하는 접근 제한 등 보호조치와 추가로 필요한 안내를 적어주세요. 사용하지 않는 보호 기능을 약속하지 마세요." },
]);
export const NOTICE_PURPOSE_FIELDS = Object.freeze([
  { id: "records", label: "처리 항목", limit: 2000, hint: "현재 예시를 실제 사용하는 항목과 대조하고 수정해주세요. 직원 실명이나 실제 정산액은 넣지 마세요." },
  { id: "basis", label: "이용 목적·처리 근거", limit: 2400, hint: "필요한 이유와 계약·법령·별도 동의 등 확인한 근거를 구체적으로 적어주세요. 계약 종류별로 다르면 나누어 적습니다." },
  { id: "period", label: "보관기간", limit: 1600, hint: "목적별 기간을 정해주세요. 근로·위탁 정산의 구분이나 별도 보존 대상도 함께 적습니다." },
  { id: "startsAt", label: "기간을 세는 시작 기준", limit: 1600, hint: "어떤 기록의 어느 시점부터 기간을 세는지 적어주세요. 퇴사일 하나로 모든 자료를 묶지 않습니다." },
]);

export function newEmployeeNoticeDraft() {
  return { ...Object.fromEntries(NOTICE_COMMON_FIELDS.map(field => [field.id, ""])),
    purposes: Object.fromEntries(NOTICE_PURPOSES.map(purpose => [purpose.id,
      { records: purpose.records, basis: "", period: "", startsAt: "" }])) };
}
const validText = (value, limit) => typeof value === "string" && value.trim().length > 0 && value.length <= limit
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export function employeeNoticeDraftIssues(draft) {
  const issues = [];
  for (const field of NOTICE_COMMON_FIELDS) if (!(field.type === "date" ? validDate(draft?.[field.id]) : validText(draft?.[field.id], field.limit)))
    issues.push({ id: field.id, label: field.label });
  for (const purpose of NOTICE_PURPOSES) for (const field of NOTICE_PURPOSE_FIELDS)
    if (!validText(draft?.purposes?.[purpose.id]?.[field.id], field.limit)) issues.push({ id: `${purpose.id}-${field.id}`, label: `${purpose.title} · ${field.label}` });
  return issues;
}
export function employeeNoticeDraftText(draft, storeName) {
  if (!validText(storeName, 160) || employeeNoticeDraftIssues(draft).length) {
    throw Object.assign(new Error("EMPLOYEE_NOTICE_DRAFT_INCOMPLETE"), { code: "EMPLOYEE_NOTICE_DRAFT_INCOMPLETE" });
  }
  const clean = value => value.trim();
  const sections = NOTICE_PURPOSES.map((purpose, index) => {
    const value = draft.purposes[purpose.id];
    return `${index + 1}. ${purpose.title}\n${NOTICE_PURPOSE_FIELDS.map(field => `${field.label}: ${clean(value[field.id])}`).join("\n")}`;
  });
  const body = ["직원정보 처리 안내", `대상 매장: ${clean(storeName)}\n운영 주체: ${clean(draft.operator)}\n적용일: ${draft.effectiveDate}`,
    `보호 담당: ${clean(draft.contactTeam)}\n문의 연락처: ${clean(draft.contact)}`,
    "처리 목적별 항목·근거·보관 기준", ...sections,
    `열람 담당·범위\n${clean(draft.access)}`, `보관 위치·위탁·제공\n${clean(draft.hosting)}`,
    `열람·정정·처리정지 등 요청 방법\n${clean(draft.rights)}`, `기간 종료·예외 보존·사본 처리\n${clean(draft.disposal)}`,
    `안전 관리·추가 안내\n${clean(draft.safeguards)}`,
    "비교 화면과 정산 원문\n퇴사자의 이름은 본사 개인별 비교에서 제외하고 매장 합계는 유지합니다. 동기화로 마지막 수신한 재직·소속 확인을 기준으로 하므로 미수신 변경은 즉시 반영되지 않을 수 있습니다. 이름을 비교에서 숨기는 것은 정산 원문·확인 이력의 삭제나 익명화가 아닙니다.",
    "안내 확인의 의미\n직원의 읽음 확인과 매장 대표의 확인은 구분해 기록합니다. 읽음 확인은 개인정보 처리 동의가 아닙니다. 동의가 필요한 처리의 개별 동의·거부·철회는 이 안내 확인으로 대신하지 않습니다.",
  ].join("\n\n");
  if (body.length > 48000) throw Object.assign(new Error("EMPLOYEE_NOTICE_DRAFT_TOO_LONG"), { code: "EMPLOYEE_NOTICE_DRAFT_TOO_LONG" });
  return body;
}
