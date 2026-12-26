export const DATA_CASE_KINDS = Object.freeze({ access: "자료 열람", correction: "정보 정정", erasure: "자료 삭제", restriction: "처리 중지", retention: "보관기간 종료 검토" });
export const DATA_CASE_GROUPS = Object.freeze({ account: "직원 계정·소속", performance: "직원 실적", settlement: "매장 PC 정산표", receipts: "안내 확인·업무 이력" });
export const DATA_CASE_OUTCOMES = Object.freeze({ provided: "열람 자료 제공", corrected: "정정 처리", erased: "삭제 처리", restricted: "처리 중지", retained: "보관 유지", partial: "일부 처리", declined: "요청 처리 불가", withdrawn: "요청 철회" });
export const DATA_CASE_SCHEMA = "BC-EMPLOYEE-DATA-RESULT-1";
export const dataCaseFail = (message, code = "DATA_CASE_INVALID") => { throw Object.assign(new Error(message), { code }); };
const fail = dataCaseFail;
export const validDataCaseId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export const validDataCaseTime = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const validTime = validDataCaseTime;
export function dataCaseOutcomes(kind, state) {
  const choices = { access: ["provided"], correction: ["corrected"], erasure: ["erased", "retained"], restriction: ["restricted"], retention: ["erased", "retained"] };
  if (!Object.hasOwn(choices, kind)) fail("요청 종류를 확인해주세요.");
  return [...choices[kind], "partial", "declined", "withdrawn"].filter(value => state !== "held" || ["retained", "declined", "withdrawn"].includes(value));
}
const required = (value, label, max = 2000) => {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(`${label}을 확인해주세요.`);
  return value.trim();
};
export function newDataCase(input, actor, staff, now) {
  if (!validDataCaseId(input.id) || !validTime(now) || !Object.hasOwn(DATA_CASE_KINDS, input.requestKind)) fail("요청 종류와 접수 번호를 확인해주세요.");
  const subject = staff.find(row => row.id === input.staffId && row.storeId === actor.storeId);
  if (!subject) fail("해당 매장의 관리사를 선택해주세요.");
  if (!Array.isArray(input.groups) || !input.groups.length || new Set(input.groups).size !== input.groups.length || input.groups.some(key => !Object.hasOwn(DATA_CASE_GROUPS, key))) fail("확인할 직원자료 종류를 선택해주세요.");
  const storeIdentity = input.requestKind !== "retention" && input.identityCheckMode === "store";
  if (!storeIdentity && input.subjectChecked !== true) fail("요청자 또는 정리 대상 직원이 맞는지 확인해주세요. PIN·신분증 사본은 기록하지 않습니다.");
  const detail = input.requestKind === "access" && (input.detail == null || typeof input.detail === "string" && !input.detail.trim())
    ? "" : required(input.detail, "요청 내용");
  return { id: input.id, kind: "employee-data-case", storeId: actor.storeId, staffId: subject.id,
    subjectName: subject.displayName || subject.name || "이름 미등록", requestKind: input.requestKind, groups: [...input.groups].sort(),
    // Store-managed identity handling is a workflow, never a fabricated check.
    detail, ...(storeIdentity ? { identityCheckMode: "store" } : { subjectChecked: true }), openedAt: now, openedBy: actor.id,
    revision: 1, state: "received", events: [{ sequence: 1, action: "received", actorId: actor.id, at: now }] };
}
export function reviewDataCase(current, input, actor, now) {
  if (!validTime(now) || now < current.events.at(-1).at) fail("검토 시각을 확인해주세요.");
  if (current.state === "concluded") fail("결과를 확정한 요청은 덮어쓰지 않습니다. 필요한 경우 새 요청으로 접수해주세요.");
  if (!["proceed", "hold"].includes(input.decision) || input.confirmed !== true) fail("자료 범위와 보존 필요성을 확인한 뒤 검토 결과를 선택해주세요.");
  const review = { decision: input.decision, scope: required(input.scope, "검토한 자료 범위"),
    preservation: required(input.preservation, "보존 필요성·예외 확인 내용"),
    policyReference: input.decision === "proceed" && ["erasure", "retention"].includes(current.requestKind)
      ? required(input.policyReference, "확인한 보관 기준·시작일·기간 근거") : String(input.policyReference ?? "").trim().slice(0, 2000) };
  const event = { sequence: current.revision + 1, action: "reviewed", actorId: actor.id, at: now, review };
  return { ...current, revision: event.sequence, state: review.decision === "hold" ? "held" : "reviewed", review, events: [...current.events, event] };
}
export function concludeDataCase(current, input, actor, now) {
  if (!validTime(now) || now < current.events.at(-1).at) fail("처리 결과 시각을 확인해주세요.");
  if (!["reviewed", "held"].includes(current.state) || !current.review) fail("먼저 대상 자료와 보존 필요성을 검토해주세요.");
  if (!dataCaseOutcomes(current.requestKind).includes(input.outcome)) fail("요청 종류에 맞는 결과를 선택해주세요.");
  if (current.state === "held" && !["retained", "declined", "withdrawn"].includes(input.outcome)) fail("검토를 보류한 자료는 처리 완료로 기록할 수 없습니다. 먼저 다시 검토해주세요.");
  if (input.performedConfirmed !== true || input.notifiedConfirmed !== true) fail("실제 처리와 요청자 결과 안내를 확인해주세요. 결과 기록만으로 원본이 변경·삭제되지는 않습니다.");
  const result = { outcome: input.outcome, detail: required(input.detail, "실제로 처리한 내용과 결과 안내"),
    evidence: required(input.evidence, "처리 위치·근거와 관련 사본 확인 내용"), performedConfirmed: true, notifiedConfirmed: true,
    attestation: "manager_recorded_not_automated_execution" };
  const event = { sequence: current.revision + 1, action: "concluded", actorId: actor.id, at: now, result };
  return { ...current, revision: event.sequence, state: "concluded", concludedAt: now, result, events: [...current.events, event] };
}
// Explicit projection: no staff identifiers/names, request text, record IDs,
// reasons, financial figures, or local evidence leave the store through this API.
export function projectDataCaseResult(row) {
  if (row.state !== "concluded") fail("처리 결과를 확정한 뒤 본사에 알릴 수 있습니다.");
  return validateDataCaseResult({ schema: DATA_CASE_SCHEMA, caseId: row.id, requestKind: row.requestKind,
    status: "store_concluded", outcome: row.result.outcome, openedAt: row.openedAt, concludedAt: row.concludedAt });
}
export function validateDataCaseResult(report) {
  if (!report || Object.keys(report).sort().join() !== "caseId,concludedAt,openedAt,outcome,requestKind,schema,status"
    || report.schema !== DATA_CASE_SCHEMA || !validDataCaseId(report.caseId) || !Object.hasOwn(DATA_CASE_KINDS, report.requestKind)
    || !dataCaseOutcomes(report.requestKind).includes(report.outcome) || report.status !== "store_concluded"
    || !validTime(report.openedAt) || !validTime(report.concludedAt) || report.concludedAt < report.openedAt) fail("본사 결과 알림의 허용 항목과 시각을 확인해주세요.");
  return structuredClone(report);
}
export function validateDataCaseRequest(request) {
  const fields = request?.action === "employeeData.result" ? "action,report,storeId" : request?.action === "employeeData.results" ? "action,afterId,storeId" : "";
  if (!fields || Object.keys(request).sort().join() !== fields || typeof request.storeId !== "string" || !request.storeId || request.storeId.length > 160) fail("직원자료 결과 요청을 확인해주세요.");
  if (request.action === "employeeData.result") validateDataCaseResult(request.report);
  else if (request.afterId !== null && !validDataCaseId(request.afterId)) fail("결과 목록의 다음 위치를 확인해주세요.");
  return request;
}
