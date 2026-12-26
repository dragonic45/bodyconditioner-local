import { syncStoreLabel, formatSyncDate } from "./customerWorkspaceSyncUi.js";
import { describeMeasurement, isMeasurement, isMeasurementKey } from "./chartMeasurements.js";
import { isChartDocument } from "./domain/chartDocuments.js";

const LABELS = {
  identity: "고객·작성자 연결 정보", syncEnrollment: "이전 버전의 연동 등록 정보", confirmedAt: "등록 확인 시각",
  header: "기록 정보", memo: "차팅 메모", specialNote: "회차 특이사항", customFields: "추가 항목",
  selectedPrograms: "추천 프로그램", performedPrograms: "진행 프로그램", programs: "프로그램", programIds: "프로그램 선택",
  performedCareItems: "진행한 관리", nameSnapshot: "프로그램", programNameSnapshot: "프로그램", durationMinutes: "관리 시간(분)", durationSnapshot: "관리 시간(분)",
  records: "평가 기록", measurement: "측정값", annotations: "그림 표시", annotationsByView: "그림 표시", form: "문진 내용",
  name: "이름", phone: "연락처", phoneNormalized: "연락처", birth: "생년월일", gender: "성별", job: "직업",
  goals: "관리 목표", concerns: "고민 부위", preferences: "선호", dislikes: "피하는 관리", allergies: "알레르기",
  sectionNotes: "문진 추가메모", response: "고객 반응", customerResponse: "고객 반응", beforeNote: "관리 전 메모",
  afterNote: "관리 후 메모", nextVisitNote: "다음 방문 확인", nextVisitFocus: "다음 방문 확인", treatmentNote: "관리 내용",
  assessment: "평가 구분", status: "진행 상태", duration: "관리 시간", title: "제목", content: "내용", text: "메모",
  severity: "강도", label: "표시명", note: "메모", score: "점수", value: "값", tool: "표시 방식", domain: "차팅 종류",
  archivedAt: "보관 시각", deletedAt: "삭제 표시", listArchivedAt: "목록 보관 시각", category: "종류",
  pressure: "관리 강도", satisfaction: "만족도", painLevel: "불편 정도", visitDate: "방문일", visitedAt: "방문일",
};
const VALUES = { point: "포인트", brush: "영역 브러시", line: "선·방향", text: "텍스트", body: "체형", face: "얼굴", skin: "피부", draft: "작성 중", completed: "완료", complete: "완료", "intake-complete": "문진 완료", female: "여성", male: "남성", front: "전면", back: "후면", sides: "측면" };
const TECHNICAL = new Set(["id", "customerId", "storeId", "visitId", "deviceId", "actorId", "authGrantId", "editFence", "revision", "schemaVersion", "workspaceVersion", "synthetic", "syncScope", "syncEnrollment", "createdAt", "updatedAt", "points", "color", "size", "symptom", "createdByStaffId", "updatedByStaffId", "responsibleStaffId", "therapistId"]);

export function reviewFieldLabel(field = "") {
  const tokens = (Array.isArray(field) ? field : String(field).split(/[.:/]/)).filter(Boolean);
  const labels = tokens.map((token) => LABELS[token] ?? VALUES[token]).filter(Boolean);
  return [...new Set(labels)].join(" · ") || "기록 내용";
}

export function reviewValueLines(value, depth = 0) {
  if (value === undefined || value === null) return ["내용 없음 / 이쪽에는 저장되지 않음"];
  if (typeof value === "boolean") return [value ? "예" : "아니오"];
  if (typeof value !== "object") return [VALUES[value] ?? (value === "" ? "입력 없음" : String(value))];
  if (Array.isArray(value)) return value.length ? value.flatMap((item, index) => reviewValueLines(item, depth + 1).map((line) => typeof item === "object" ? `${index + 1}. ${line}` : line)) : ["등록된 내용 없음"];
  if (isMeasurement(value)) return [describeMeasurement(value)];
  if (value.tool && Array.isArray(value.points)) return [
    `${VALUES[value.tool] ?? "차팅 표시"} · ${value.label || "표시"}${value.severity ? ` · 강도 ${value.severity}` : ""}`,
    ...(value.text && value.text !== value.label ? [value.text] : []),
    "위치와 범위는 위 그림에서 비교해주세요.",
  ];
  const entries = Object.entries(value).filter(([key]) => !TECHNICAL.has(key) && !key.startsWith("workspace"));
  if (!entries.length) return ["작성 정보 차이 · 원본 기록은 보관됩니다."];
  return entries.flatMap(([key, item]) => {
    const label = isMeasurementKey(key) ? "측정값" : LABELS[key] ?? VALUES[key] ?? (depth ? key : "추가 기록");
    return reviewValueLines(item, depth + 1).map((line) => `${label}: ${line}`);
  });
}

export function reviewConflictValueLines(value, field) {
  if (isChartDocument(value)) {
    const doc = value.payload.document;
    const drawings = Object.values(value.payload.annotationsByView ?? {}).reduce((count, items) => count + (Array.isArray(items) ? items.length : 0), 0);
    return [
      `${doc.date} · ${doc.origin === "mobile" ? "휴대폰" : "PC"} · ${doc.authorName}`,
      ...(doc.blocks ?? []).map((block) => `${block.bold ? "굵게 · " : ""}${({ ink: "기본색", blue: "파랑", red: "빨강" })[block.color] ?? "기본색"} · ${block.size}px: ${block.text || "(빈 문단)"}`),
      `그림 표시 ${drawings}개 · 위 그림에서 위치와 범위를 비교해 주세요.`,
      `수정 전 원본 ${(doc.originals ?? []).length}개 보관 · 글·서식·그림을 한 작성본으로 선택합니다.`,
    ];
  }
  const fieldParts = Array.isArray(field) ? field : String(field ?? "").split(/[.:/]/);
  if (value && typeof value === "object" && !Array.isArray(value) && fieldParts.some((part) => ["identity", "syncEnrollment"].includes(part))) {
    const dates = [["createdAt", "최초 등록 시각"], ["confirmedAt", "연동 등록 확인 시각"]]
      .filter(([key]) => typeof value[key] === "string" && Number.isFinite(Date.parse(value[key])))
      .map(([key, label]) => `${label}: ${formatSyncDate(value[key])}`);
    return [...dates, "이전 버전의 등록·작성자 연결 정보입니다. 원본의 작성자와 이력은 별도로 보관합니다."];
  }
  return reviewValueLines(value);
}

export function conflictRecordLabel(item, local, hub) {
  const localRecords = Array.isArray(local?.[item.storeName]) ? local[item.storeName] : [];
  const hubRecords = Array.isArray(hub?.[item.storeName]) ? hub[item.storeName] : [];
  const record = localRecords.find((entry) => entry.id === item.recordId)
    ?? hubRecords.find((entry) => entry.id === item.recordId);
  const visitId = record?.visitId ?? (item.storeName === "visits" ? item.recordId : null);
  const visits = [...new Map([...(local?.visits ?? []), ...(hub?.visits ?? [])].map((entry) => [entry.id, entry])).values()]
    .sort((a, b) => String(a.visitedAt ?? a.date ?? a.createdAt ?? "").localeCompare(String(b.visitedAt ?? b.date ?? b.createdAt ?? "")) || String(a.id).localeCompare(String(b.id)));
  const visitIndex = visits.findIndex((entry) => entry.id === visitId);
  const visit = visits[visitIndex];
  const date = record?.payload?.document?.date ?? visit?.visitedAt ?? visit?.date ?? visit?.createdAt;
  return `${syncStoreLabel(item.storeName)}${date ? ` · ${formatSyncDate(date)}` : ""}${visitIndex >= 0 ? ` · ${visitIndex + 1}회차` : ""}${item.field ? ` · ${reviewFieldLabel(item.field)}` : ""}`;
}
