import { canonicalizeJson } from "./domain/deviceSync.js";
import { compareCustomerWorkspaceThreeWay } from "./domain/customerWorkspaceMerge.js";
import { getWorkspaceConflictSides } from "./customerWorkspaceSyncUi.js";
import { conflictRecordLabel } from "./workspaceConflictReviewUi.js";

export function latestProgramConflicts(conflicts = []) {
  const latest = new Map();
  for (const conflict of conflicts) {
    if (conflict.resolvedAt || conflict.status === "resolved") continue;
    const previous = latest.get(conflict.recordId);
    if (!previous || Number(conflict.currentRecordRevision ?? 0) > Number(previous.currentRecordRevision ?? 0)
      || (Number(conflict.currentRecordRevision ?? 0) === Number(previous.currentRecordRevision ?? 0)
        && Number(conflict.currentServerSeq ?? 0) > Number(previous.currentServerSeq ?? 0))) latest.set(conflict.recordId, conflict);
  }
  return [...latest.values()];
}

function customerDetails(row) {
  const labels = [];
  const signatures = [];
  for (const conflict of row.conflicts) {
    const sides = getWorkspaceConflictSides(conflict);
    const input = { basePayload: conflict.basePayload ?? null, localPayload: sides.local, hubPayload: sides.hub };
    // Only kept in memory. Do not persist chart text in a notice/dismissal marker.
    try {
      const plan = compareCustomerWorkspaceThreeWay(input);
      signatures.push(plan.comparisonSignature);
      labels.push(...plan.items.filter(item => item.status === "conflict").map(item => conflictRecordLabel(item, sides.local, sides.hub)));
    } catch { signatures.push(canonicalizeJson(input)); labels.push("원본 비교 필요"); }
  }
  return { detail: [...new Set(labels)].slice(0, 2).join(" / ") || "양쪽 수정 내용 비교 필요", signatures };
}

export function buildWorkspaceAttention({ rows = [], programs = [], programConflicts = [], benefitViews = {}, customers = [] } = {}) {
  const items = [];
  for (const row of rows) {
    // An already chosen resolution awaiting PC ACK is delivery, not a fresh choice.
    if (row.conflicts.length) {
      const details = customerDetails(row);
      items.push({ key: `customer:${row.id}`, kind: "customer", customerId: row.id, title: row.name, detail: details.detail,
        signature: canonicalizeJson([details.signatures, row.authorReviewOperations.map(op => op.operationId).sort()]) });
    } else if (row.authorReviewOperations.length && !row.resolutionPending) {
      items.push({ key: `customer:${row.id}`, kind: "customer", customerId: row.id, title: row.name, detail: "예전 기록의 작성 권한 · 관리자 확인 필요",
        signature: canonicalizeJson(row.authorReviewOperations.map(op => op.operationId).sort()) });
    }
  }
  for (const conflict of latestProgramConflicts(programConflicts)) {
    const local = programs.find(program => program.id === conflict.recordId);
    const hub = conflict.source === "pull" ? conflict.proposedPayload : conflict.currentPayload;
    const differences = [
      ["name", "이름", value => value ?? "미입력"],
      ["duration", "시간", value => value == null ? "미입력" : `${value}분`],
      ["price", "가격", value => value == null ? "미입력" : `${Number(value).toLocaleString("ko-KR")}원`],
      ["sessions", "횟수", value => value == null ? "미입력" : `${value}회`],
      ["active", "노출", value => value === false ? "숨김" : "표시"],
      ["deletedAt", "삭제", value => value ? "삭제 표시" : "유지"],
    ].filter(([field]) => local?.[field] !== hub?.[field])
      .map(([field, label, format]) => `${label}: 이 기기 ${format(local?.[field])} / PC ${format(hub?.[field])}`);
    items.push({ key: `program:${conflict.recordId}`, kind: "program", title: local?.name ?? hub?.name ?? "프로그램 설정",
      detail: !hub ? "현재 PC에 없는 프로그램 · 관리자 확인 필요" : differences.slice(0, 2).join(" · ") || "프로그램 구성 비교 · 관리자 확인 필요",
      signature: canonicalizeJson([conflict.id, conflict.currentServerSeq, local ?? null, hub ?? null]) });
  }
  for (const [customerId, value] of Object.entries(benefitViews)) {
    if (!(value.reviewCount > 0)) continue;
    items.push({ key: `benefit:${customerId}`, kind: "benefit", customerId,
      title: `${customers.find(c => c.id === customerId)?.name ?? "고객"} · 이용혜택`,
      detail: `기기별 기준·사용 이력 ${value.reviewCount}건 확인`,
      signature: canonicalizeJson([value.comparison ?? null, value.view?.transactions?.filter(t => t.state === "review") ?? []]) });
  }
  items.sort((a, b) => a.key.localeCompare(b.key));
  return { items, fingerprint: canonicalizeJson(items.map(item => [item.key, item.signature])), count: items.length };
}

// A UI acknowledgement is neither conflict resolution nor a transmission receipt.
// A changed item arriving during work updates the badge, never steals focus.
export function advanceAttentionNotice(previous, { enabled, sessionKey, fingerprint, count, working = false }) {
  if (!enabled || !sessionKey) return { state: { ...previous, active: false }, show: false };
  const newSession = previous?.sessionKey !== sessionKey;
  const entering = newSession || !previous?.active;
  const changed = newSession || previous?.fingerprint !== fingerprint;
  return {
    state: { sessionKey, fingerprint, active: true },
    show: entering && changed && count > 0 && !working,
  };
}
