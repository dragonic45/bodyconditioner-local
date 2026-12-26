import { canonicalizeJson, DeviceSyncValidationError } from "./deviceSync.js";

// Availability is one choice: mixing active/deletedAt independently can revive a
// deleted catalog item accidentally. Purchase/consumption snapshots are not here.
const FIELDS = [
  ["name", "프로그램명"], ["category", "분류"], ["duration", "관리 시간"],
  ["price", "가격"], ["sessions", "횟수"], ["description", "설명"], ["tags", "태그"],
].map(([id, label]) => ({ id, label, keys: [id] }));
FIELDS.push({ id: "availability", label: "사용 상태", keys: ["active", "deletedAt"] });
const METADATA = new Set([
  "id", "storeId", "synthetic", "revision", "createdAt", "updatedAt", "deviceId",
  "hubRecordRevision", "syncedRecordRevision", "syncedServerSeq", "authorityRecoveryPending",
]);
const knownFields = new Set(FIELDS.flatMap(field => field.keys));
const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
const fail = (code, message) => { throw new DeviceSyncValidationError(code, message); };

export function buildProgramConflictReview(conflict, local) {
  const hub = conflict?.source === "pull" ? conflict.proposedPayload : conflict?.currentPayload;
  const recoveryAbsent = conflict?.type === "previous_pc_program_review_required" && conflict.source === "push"
    && hub === null && conflict.currentRecordRevision === 0 && conflict.currentServerSeq === 0;
  if (!local || typeof local !== "object" || Array.isArray(local)
    || (!recoveryAbsent && (!hub || typeof hub !== "object" || Array.isArray(hub)))) {
    fail("INVALID_PAYLOAD", "양쪽 프로그램 원본을 다시 확인해주세요. 기존 기록은 그대로 보관됩니다.");
  }
  const extras = [...new Set([...Object.keys(local), ...Object.keys(hub ?? {})])]
    .filter(key => !knownFields.has(key) && !METADATA.has(key)).sort();
  const definitions = extras.length ? [...FIELDS, { id: "extra", label: "추가 설정", keys: extras }] : FIELDS;
  const fields = definitions.map(field => {
    const localValue = pick(local, field.keys);
    const hubValue = hub ? pick(hub, field.keys) : null;
    return { ...field, local: localValue, hub: hubValue, different: canonicalizeJson(localValue) !== canonicalizeJson(hubValue) };
  });
  return {
    fields, recoveryAbsent, wholeRecordOnly: recoveryAbsent || Boolean(local.deletedAt || hub?.deletedAt),
    signature: canonicalizeJson({
      conflictId: conflict.id, recordId: conflict.recordId, realmId: conflict.realmId, status: conflict.status,
      source: conflict.source ?? "push", type: conflict.type ?? null,
      revision: conflict.currentRecordRevision, seq: conflict.currentServerSeq,
      current: conflict.currentPayload, proposed: conflict.proposedPayload, local,
    }),
  };
}

export function selectProgramConflictFields(review, local, hub, choices) {
  if (review.wholeRecordOnly) fail("INVALID_PAYLOAD", "삭제 또는 새 등록은 항목을 섞지 않고 프로그램 전체를 확인해주세요.");
  if (!choices || typeof choices !== "object" || Array.isArray(choices)) fail("INVALID_PAYLOAD", "다른 항목마다 적용할 내용을 선택해주세요.");
  const differences = review.fields.filter(field => field.different);
  if (Object.keys(choices).some(key => !differences.some(field => field.id === key))
    || differences.some(field => !["local", "hub"].includes(choices[field.id]))) {
    fail("INVALID_PAYLOAD", "다른 항목마다 이 기기 또는 PC 내용을 선택해주세요.");
  }
  const selected = structuredClone(local);
  for (const field of differences) {
    const source = choices[field.id] === "local" ? local : hub;
    for (const key of field.keys) {
      delete selected[key];
      if (Object.hasOwn(source, key)) Object.defineProperty(selected, key, { value: structuredClone(source[key]), enumerable: true, writable: true, configurable: true });
    }
  }
  return selected;
}

export function formatProgramReviewValue(field, side) {
  const value = field[side];
  if (value === null) return "현재 PC에 없음";
  if (Object.keys(value).length === 0) return "미설정";
  if (field.id === "availability") return value.deletedAt ? "삭제됨" : value.active === false ? "숨김" : "사용 중";
  if (field.id === "extra") return JSON.stringify(value, null, 2);
  const item = value[field.id];
  if (item === null) return "미설정 (빈 값)";
  if (item === "") return "빈 내용";
  if (Array.isArray(item)) return item.length ? item.join(" · ") : "없음";
  if (field.id === "price" && Number.isFinite(item)) return `${item.toLocaleString("ko-KR")}원`;
  if (field.id === "duration" && Number.isFinite(item)) return `${item}분`;
  if (field.id === "sessions" && Number.isFinite(item)) return `${item}회`;
  return typeof item === "object" ? JSON.stringify(item, null, 2) : String(item);
}
