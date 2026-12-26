import { isSyncEligibleCustomer } from "./domain/customerWorkspaceSync.js";

export function isWorkspaceAuthorReview(operation) {
  return operation?.status === "rejected" && operation.lastErrorCode === "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED";
}

export function canReviewWorkspaceAuthors(role) {
  return role === "director" || role === "hq";
}

export function getWorkspaceConflictSides(conflict) {
  const fromHub = conflict?.source === "pull" || conflict?.source === "author_review";
  return {
    local: conflict?.latestLocalPayload ?? (fromHub ? conflict?.currentPayload : conflict?.proposedPayload),
    hub: conflict?.latestHubPayload ?? (fromHub ? conflict?.proposedPayload : conflict?.currentPayload),
  };
}

export function summarizeWorkspace(payload) {
  if (!payload) return { name: "내용 확인 불가", visits: 0, notes: [], charts: 0 };
  return {
    name: payload.customer?.name ?? payload.id,
    visits: payload.visits?.length ?? 0,
    notes: (payload.careRecords ?? []).map((record) => record.specialNote).filter(Boolean),
    charts: payload.chartSessions?.length ?? 0,
  };
}

export function getCustomerWorkspaceSyncLabel(status, { hubConfigured = false, connected = false } = {}) {
  if (status?.conflictCount > 0) return "수정 충돌 · 두 기록 확인 필요";
  const failed = status?.operations?.some((operation) => ["failed", "rejected"].includes(operation.status));
  if (failed) return "기기에 저장됨 · PC 반영 확인 필요";
  if ((status?.pendingCount ?? 0) + (status?.stagedCount ?? 0) > 0) return "기기에 저장됨 · PC 반영 대기";
  if (!hubConfigured) return "기기에 저장됨 · PC 연동 준비 전";
  if (!connected) return "기기에 저장됨 · PC 연결 복구 대기";
  return status?.syncedCount > 0 ? "마지막 전송 기록 · PC 반영 완료" : "기록 맞추기 전";
}

export function getCustomerWorkspaceSyncIssue(status) {
  const reviewedCustomers = new Set((status?.pendingResolutions ?? []).map((resolution) => resolution.recordId));
  const authorReview = (status?.authorReviews ?? (status?.operations ?? []).filter(isWorkspaceAuthorReview))
    .some((operation) => !reviewedCustomers.has(operation.recordId) || status?.conflicts?.some((conflict) => conflict.recordId === operation.recordId));
  const oversized = status?.operations?.some((operation) => (
    ["failed", "rejected"].includes(operation.status)
    && String(operation.lastErrorCode ?? "").includes("TOO_LARGE")
  ));
  return oversized
    ? "고객 한 명의 기록 묶음이 현재 시험 버전의 전송 한도를 넘었습니다. 기록은 이 기기에 보존되어 있습니다. 기록을 삭제하거나 앱을 재설치하지 말고 이 상태를 알려주세요. 다른 고객 기록은 계속 연동됩니다."
    : authorReview ? "예전 직원의 작성 권한을 확인할 기록이 있습니다. 연결이나 PIN 오류가 아닙니다. 고객을 선택해 실장·원장 또는 본사 계정으로 원본을 비교하고 처리해주세요. 다시 로그인하거나 앱을 삭제해도 해결되지 않습니다." : "";
}

const SYNC_STORE_LABELS = {
  customers: "고객 정보", visits: "방문", intakes: "문진", careRecords: "관리 기록",
  chartSessions: "차팅", careEpisodes: "관리주기", careEpisodeEvents: "관리주기 이력",
  returnCheckIns: "재방문 확인", sharedNotes: "직원 공유메모", sharedNoteEvents: "공유메모 이력",
};

export function syncStoreLabel(storeName) { return SYNC_STORE_LABELS[storeName] ?? "고객 기록"; }

// Derived from durable, current-realm evidence, not the last cycle's totals.
// An old ACK or native queue acceptance cannot turn a newer pending save green.
export function describeCustomerSaveSync(row, { connected = false, activity = {}, dirty = false } = {}) {
  if (!row) return null;
  if (dirty) return { tone: "attention", label: "작성 중 · 아직 저장 전", detail: "현재 입력은 저장 버튼을 눌러야 보관하고 전달합니다. 이전 저장본과 구분합니다." };
  if (row.state === "conflict") return { tone: "attention", label: "저장됨 · 겹친 내용 확인", detail: "양쪽 원본을 보관했습니다. 기록 정리함에서 겹친 부분만 확인해주세요." };
  if (row.state === "author_review") return { tone: "attention", label: "저장됨 · 예전 작성 권한 확인", detail: "예전 기록의 작성 권한을 기록 정리함에서 확인해주세요. 새로 로그인하거나 앱을 지울 필요는 없습니다." };
  if (["pending", "failed"].includes(row.state)) {
    if (connected && activity.running && activity.customerId === row.id) return { tone: "working", label: "기기 저장됨 · 자동 전달 중", detail: "PC 저장 확인을 기다립니다. 다음 작업을 계속하셔도 됩니다." };
    if (!connected) return { tone: "attention", label: "기기 저장됨 · 연결되면 자동 전달", detail: "기록은 이 기기에 보관됩니다. 같은 Wi-Fi에서 PC에 연결되면 다시 보냅니다." };
    return row.state === "failed"
      ? { tone: "attention", label: "기기 저장됨 · 전달 재확인", detail: "원본은 보관되어 있습니다. 기록 정리함에서 문제번호와 남은 기록을 확인할 수 있습니다." }
      : { tone: "working", label: "기기 저장됨 · 자동 전달 대기", detail: "PC 저장 확인을 기다립니다. 기록 맞추기를 매번 누르지 않아도 됩니다." };
  }
  if (row.state === "confirmed") return { tone: "ready", label: "PC 저장 확인", detail: `마지막 확인 ${formatSyncDate(row.lastConfirmedAt)}. 다른 기기의 아직 보내지 않은 내용은 포함되지 않습니다.` };
  if (row.state === "local") return { tone: "attention", label: "기기 보관 · 연동 미등록", detail: "이 고객은 현재 연동 대상이 아닙니다. 기존 기록은 그대로 보관합니다." };
  return { tone: "attention", label: "기기 보관 · PC 확인 대기", detail: "PC에서 저장을 확인하기 전에는 전달 완료로 표시하지 않습니다." };
}

export function formatSyncDate(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return "날짜 미입력";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(value));
  return new Date(dateOnly ? `${value}T00:00:00` : value).toLocaleString("ko-KR", { year: "numeric", month: "numeric", day: "numeric", ...(!dateOnly ? { hour: "2-digit", minute: "2-digit" } : {}) });
}

export function getWorkspaceRecordItems(payload) {
  if (!payload) return [];
  const visits = new Map((payload.visits ?? []).map((visit) => [visit.id, visit]));
  return Object.entries(SYNC_STORE_LABELS).filter(([store]) => store !== "customers").flatMap(([storeName, kind]) => (
    (payload[storeName] ?? []).map((record) => ({
      key: `${storeName}:${record.id}`, recordId: record.id, storeName, kind,
      visitId: record.visitId ?? (storeName === "visits" ? record.id : null),
      date: visits.get(record.visitId)?.visitedAt ?? visits.get(record.visitId)?.date ?? visits.get(record.visitId)?.createdAt ?? record.visitedAt ?? record.date ?? record.createdAt ?? record.updatedAt,
      note: record.specialNote ?? record.payload?.memo ?? record.form?.specialNote ?? record.note ?? "",
    }))
  ));
}

function labelRecordVisits(records, completeInventory) {
  const visits = completeInventory.filter((item) => item.storeName === "visits")
    .slice().sort((left, right) => String(left.date ?? "").localeCompare(String(right.date ?? ""))
      || String(left.recordId).localeCompare(String(right.recordId)));
  const positions = new Map(visits.map((visit, index) => [visit.recordId, index + 1]));
  return records.map((record) => ({ ...record,
    visitLabel: positions.has(record.visitId) ? `${positions.get(record.visitId)}회차` : "",
  }));
}

// These are local observations, not a forecast of unsent work on another device.
export function buildCustomerSyncRows({ customers = [], status = {}, hubConfigured = false, connected = false } = {}) {
  const byId = new Map(customers.map((customer) => [customer.id, customer]));
  const allConflicts = status.conflicts ?? [];
  const authorReviews = status.authorReviews ?? (status.operations ?? []).filter(isWorkspaceAuthorReview);
  for (const review of authorReviews) {
    if (!byId.has(review.recordId)) byId.set(review.recordId, review.payload?.customer ?? { id: review.recordId, name: "고객 기록" });
  }
  for (const conflict of allConflicts) {
    if (!byId.has(conflict.recordId)) byId.set(conflict.recordId, getWorkspaceConflictSides(conflict).local?.customer ?? getWorkspaceConflictSides(conflict).hub?.customer ?? { id: conflict.recordId, name: "고객 기록" });
  }
  return [...byId.values()].filter((customer) => !customer.deletedAt
    || allConflicts.some((conflict) => conflict.recordId === customer.id)
    || authorReviews.some((review) => review.recordId === customer.id)
    || (status.pendingResolutions ?? []).some((resolution) => resolution.recordId === customer.id)).map((customer) => {
    const conflicts = allConflicts.filter((item) => item.recordId === customer.id);
    const operations = (status.operations ?? []).filter((item) => item.recordId === customer.id);
    const authorReviewOperations = authorReviews.filter((item) => item.recordId === customer.id);
    const outbox = (status.outbox ?? []).filter((item) => item.recordId === customer.id);
    const sources = (status.sourceDirtyOutbox ?? []).filter((item) => item.storeName === "customers" ? item.recordId === customer.id : item.payload?.customerId === customer.id);
    const baseline = (status.baselines ?? []).find((item) => item.customerId === customer.id);
    const resolutionPending = (status.pendingResolutions ?? []).some((item) => item.recordId === customer.id)
      || outbox.some((item) => item.resolutionOfConflictId && ["pending", "staged"].includes(item.status));
    const failed = operations.some((item) => ["failed", "rejected"].includes(item.status));
    const pending = resolutionPending || sources.length > 0 || outbox.some((item) => ["pending", "staged"].includes(item.status)) || operations.some((item) => ["pending", "conflict"].includes(item.status));
    const hasAck = outbox.some((item) => item.status === "synced") || Boolean(baseline);
    const state = conflicts.length ? "conflict" : authorReviewOperations.length ? "author_review" : failed ? "failed" : pending ? "pending" : hasAck ? "confirmed" : isSyncEligibleCustomer(customer) ? "unchecked" : "local";
    const label = resolutionPending && !conflicts.length ? "선택 내용 전달 대기" : authorReviewOperations.length ? "원작성 권한 검토 필요" : state === "conflict" ? "양쪽 수정 확인 필요"
      : state === "failed" ? "보내지 못함 · 원본 보관"
        : state === "pending" ? resolutionPending ? "선택 내용 전달 대기" : "이 기기 → PC 전달 대기"
          : state === "confirmed" ? "PC와 확인한 기록 있음" : state === "local" ? "이 기기에만 저장 · 연동 미등록" : "기록 맞추기 전";
    const payload = outbox.find((item) => ["pending", "staged"].includes(item.status))?.payload ?? outbox[0]?.payload;
    const records = sources.map((source) => ({
      key: source.id, storeName: source.storeName, kind: syncStoreLabel(source.storeName), recordId: source.recordId,
      visitId: source.payload?.visitId ?? (source.storeName === "visits" ? source.recordId : null),
      date: source.payload?.updatedAt ?? source.updatedAt,
      note: source.payload?.specialNote ?? source.payload?.payload?.memo ?? source.payload?.form?.specialNote ?? "",
    }));
    const baselineRecords = (baseline?.records ?? []).map((record) => ({ ...record,
      key: `${record.storeName}:${record.recordId}`, kind: syncStoreLabel(record.storeName), note: "",
    }));
    const payloadRecords = getWorkspaceRecordItems(payload);
    const recordsSource = records.length ? "local"
      : payload && pending ? "outbox" : baselineRecords.length ? "baseline" : "outbox";
    const shownRecords = recordsSource === "local" ? records : recordsSource === "baseline" ? baselineRecords : payloadRecords;
    const visitInventory = payloadRecords.length ? payloadRecords : baselineRecords;
    return {
      id: customer.id, customer, name: customer.name || "이름 미입력", listHidden: Boolean(customer.deletedAt), state, label, conflicts, operations, outbox, authorReviewOperations, resolutionPending,
      records: labelRecordVisits(shownRecords, recordsSource === "baseline" ? baselineRecords : visitInventory),
      recordsSource,
      recordsAreBundle: records.length === 0,
      lastConfirmedAt: baseline?.recordedAt ?? (hasAck ? customer.workspaceLastSyncedAt ?? outbox.find((item) => item.status === "synced")?.syncedAt ?? null : null),
      incomingLabel: conflicts.some((item) => item.source === "pull") ? "PC의 다른 기록을 받아 보관 중 · 적용 전"
        : !hubConfigured || !connected ? "PC의 새 기록은 아직 확인하지 못함" : "다른 기기의 미전송 기록은 아직 알 수 없음",
    };
  }).sort((a, b) => ({ conflict: 0, author_review: 1, failed: 2, pending: 3, unchecked: 4, local: 5, confirmed: 6 }[a.state] - { conflict: 0, author_review: 1, failed: 2, pending: 3, unchecked: 4, local: 5, confirmed: 6 }[b.state]) || a.name.localeCompare(b.name, "ko"));
}
