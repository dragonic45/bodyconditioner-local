import { canonicalizeJson } from "./deviceSync.js";
import { isCustomerHeadquartersRequestMemoTarget, isCustomerHeadquartersRequestRevision } from "./customerHeadquartersRequestDraft.js";
import { CUSTOMER_DATA_REQUEST_KIND, stableHash, validateCustomerDataRequestPreview } from "./customerDataRequestLedger.js";
import { customerDataRequestAdmissionHash, normalizeCleanupRequest } from "./customerDataRequestCleanup.js";

export const CUSTOMER_USE_SCHEMA = "customer-data-use-control-v1";
export const CUSTOMER_USE_KIND = "health_record_use_restriction";
export const CUSTOMER_USE_ACTIONS = ["use-list", "use-restrict", "use-resume", "use-review", "use-ack"];
export const CUSTOMER_USE_META_PREFIX = "customer-use-control:";
const HASH = /^sha256:[A-Za-z0-9_-]{43}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WHOLE = new Set(["visits", "intakes", "careRecords", "chartSessions", "returnCheckIns"]);
const FIELDS = { customers: ["concern"], careEpisodes: ["goals", "bodyAreas"], sharedNotes: ["text"] };
const positive = value => Number.isSafeInteger(value) && value > 0;
const exactKeys = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).every(key => keys.includes(key));
export const failCustomerUse = (code, message = "고객의 활용 중단 범위와 현재 확인 결과를 다시 확인해주세요.") => {
  throw Object.assign(new Error(message), { code, statusCode: 409 });
};
export const isCustomerUseTarget = target => isCustomerHeadquartersRequestMemoTarget(target) || target && (target.field == null
  ? WHOLE.has(target.storeName) : FIELDS[target.storeName]?.includes(target.field));
export const customerUseTargetKey = target => JSON.stringify([target.storeName, target.recordId, target.field ?? null]);

export function validCustomerUseExchange(input) {
  if (!input || !CUSTOMER_USE_ACTIONS.includes(input.action) || !ID.test(input.requestId ?? "")
    || !ID.test(input.storeId ?? "") || !ID.test(input.customerId ?? "")) return false;
  const base = ["action", "requestId", "storeId", "customerId"];
  if (input.action === "use-list") return exactKeys(input, base);
  if (input.action === "use-restrict") return exactKeys(input, [...base, "selection"])
    && input.selection?.kind === CUSTOMER_USE_KIND && input.selection.requestId === input.requestId
    && input.selection.storeId === input.storeId && input.selection.customerId === input.customerId;
  if (input.action === "use-ack") return exactKeys(input, [...base, "acknowledgement"])
    && validCustomerUseAck(input.acknowledgement) && input.acknowledgement.requestId === input.requestId;
  if (!positive(input.expectedRevision) || !HASH.test(input.authorityHash ?? "")) return false;
  if (input.action === "use-review") return exactKeys(input, [...base, "expectedRevision", "authorityHash", "purpose"])
    && ["request_handling", "retention_review"].includes(input.purpose);
  return exactKeys(input, [...base, "expectedRevision", "authorityHash", "actionId", "confirmation"])
    && ID.test(input.actionId ?? "") && validCustomerUseConfirmation(input.confirmation);
}

export function validCustomerUseConfirmation(value) {
  return exactKeys(value, ["confirmedAt", "method", "person", "reference"])
    && typeof value.confirmedAt === "string" && Number.isFinite(Date.parse(value.confirmedAt))
    && ["paper", "in_person", "phone"].includes(value.method)
    && ["customer", "legal_guardian"].includes(value.person)
    && (value.reference == null || typeof value.reference === "string" && /^[A-Za-z0-9._:/-]{1,80}$/.test(value.reference));
}

export async function createCustomerUseSelection(preview, { actor, deviceId, requestId }) {
  const checked = await validateCustomerDataRequestPreview(preview, { actor, deviceId });
  if (!checked.targets.length || checked.targets.some(target => !isCustomerUseTarget(target))) {
    failCustomerUse("CUSTOMER_USE_SCOPE_INVALID", "활용 중단은 건강 기록과 선택한 공통 메모에 적용합니다. 판매·혜택 메모의 삭제 요청은 기존 자료 정리를 이용해주세요.");
  }
  const selection = { ...checked, requestId, kind: CUSTOMER_USE_KIND,
    requestedBy: { actorId: actor.id, role: actor.role, storeId: actor.storeId }, deviceId };
  delete selection.submitToken; delete selection.counts;
  selection.requestHash = await customerDataRequestAdmissionHash(selection, selection.requestedBy, deviceId);
  return validateCustomerUseSelection(selection);
}

export async function validateCustomerUseSelection(input) {
  if (input?.kind !== CUSTOMER_USE_KIND) failCustomerUse("CUSTOMER_USE_SCOPE_INVALID");
  const value = { ...normalizeCleanupRequest({ ...input, kind: CUSTOMER_DATA_REQUEST_KIND }), kind: CUSTOMER_USE_KIND };
  if (!value.targets.length || value.targets.some(target => !isCustomerUseTarget(target))
    || value.targetHash !== await stableHash({ version: 1, storeId: value.storeId, customerId: value.customerId,
      scope: value.scope, targets: value.targets })
    || value.requestHash !== await customerDataRequestAdmissionHash(value, value.requestedBy, value.deviceId)) {
    failCustomerUse("CUSTOMER_USE_SCOPE_INVALID");
  }
  return value;
}

export async function validateCustomerUseControl(value, expected) {
  if (!exactKeys(value, ["schema", "realmId", "storeId", "customerId", "requestId", "selection", "revision", "state",
    "actorId", "deviceId", "createdAt", "updatedAt", "confirmation", "authorityHash"])
    || value.schema !== CUSTOMER_USE_SCHEMA || value.realmId !== expected.realmId || value.storeId !== expected.storeId
    || (expected.customerId && value.customerId !== expected.customerId) || !positive(value.revision)
    || !["restricted", "resumed"].includes(value.state) || !ID.test(value.actorId ?? "") || !ID.test(value.deviceId ?? "")
    || !Number.isFinite(Date.parse(value.createdAt)) || !Number.isFinite(Date.parse(value.updatedAt))
    || (value.state === "restricted" ? value.revision !== 1 || value.confirmation != null
      : value.revision !== 2 || !validCustomerUseConfirmation(value.confirmation))) failCustomerUse("CUSTOMER_USE_RECEIPT_INVALID");
  const selection = await validateCustomerUseSelection(value.selection);
  if (selection.requestId !== value.requestId || selection.customerId !== value.customerId || selection.storeId !== value.storeId)
    failCustomerUse("CUSTOMER_USE_RECEIPT_INVALID");
  const { authorityHash, ...body } = value;
  if (authorityHash !== await stableHash(body)) failCustomerUse("CUSTOMER_USE_RECEIPT_INVALID");
  return structuredClone(value);
}

export function validCustomerUseAck(value) {
  return exactKeys(value, ["schema", "requestId", "customerId", "storeId", "realmId", "deviceId", "bindingHash", "revision", "authorityHash"])
    && value.schema === "customer-data-use-ack-v1" && positive(value.revision)
    && ["requestId", "customerId", "storeId", "realmId", "deviceId"].every(key => ID.test(value[key] ?? ""))
    && HASH.test(value.bindingHash ?? "") && HASH.test(value.authorityHash ?? "");
}

export function activeCustomerUseTargets(controls, { customerId, storeId } = {}) {
  return (controls ?? []).filter(control => control.state === "restricted"
    && (!customerId || control.customerId === customerId) && (!storeId || control.storeId === storeId))
    .flatMap(control => control.selection.targets.map(target => ({ ...target, storeId: control.storeId,
      customerId: control.customerId, requestId: control.requestId })));
}

/** A read projection only. Original rows, hashes, money and sync envelopes are
 * retained in storage. Even a director must use the separate purpose-bound read. */
export function projectCustomerUseSnapshot(snapshot, controls) {
  const targets = activeCustomerUseTargets(controls);
  const next = { ...snapshot, customerUseControls: (controls ?? []).map(value => structuredClone(value)) };
  for (const [store, rows] of Object.entries(snapshot)) {
    if (!Array.isArray(rows)) continue;
    const effectiveStore = store === "archivedCustomers" ? "customers" : store;
    next[store] = rows.map(record => {
      const matched = targets.filter(target => record && (record.storeId ?? snapshot.storeId) === target.storeId
        && (effectiveStore === "customers" ? record.id : record.customerId ?? snapshot.customerId) === target.customerId
        && (effectiveStore === target.storeName && record.id === target.recordId
          || effectiveStore === "sharedNoteEvents" && target.storeName === "sharedNotes" && record.noteId === target.recordId
          || effectiveStore === "careEpisodeEvents" && target.storeName === "careEpisodes" && record.episodeId === target.recordId));
      if (!matched.length) return record;
      const whole = matched.some(target => target.field == null || target.storeName !== effectiveStore);
      if (whole) return null;
      const projected = { ...record };
      if (!whole) for (const target of matched) {
        if (isCustomerHeadquartersRequestMemoTarget(target) && isCustomerHeadquartersRequestRevision(record))
          projected.draft = { ...record.draft, note: null };
        else projected[target.field] = null;
      }
      // Replay fingerprints may include the selected text, even on field-only rows.
      delete projected.requestFingerprint;
      return { ...projected, customerUseRestricted: { requestIds: [...new Set(matched.map(t => t.requestId))],
        wholeRecord: whole, fields: matched.map(t => t.field).filter(Boolean) } };
    }).filter(Boolean);
  }
  return next;
}

export function customerUseWorkspaceChanged(previous, next, controls) {
  const targets = activeCustomerUseTargets(controls, { customerId: previous?.id ?? next?.id, storeId: previous?.storeId ?? next?.storeId });
  for (const target of targets) {
    const read = payload => target.storeName === "customers" ? payload?.customer
      : payload?.[target.storeName]?.find(row => row.id === target.recordId);
    const left = read(previous), right = read(next);
    const value = row => target.field == null ? row ?? null : row?.[target.field] ?? null;
    if (canonicalizeJson(value(left)) !== canonicalizeJson(value(right))) return true;
    const eventStore = target.storeName === "sharedNotes" ? "sharedNoteEvents" : target.storeName === "careEpisodes" ? "careEpisodeEvents" : null;
    const eventField = target.storeName === "sharedNotes" ? "noteId" : "episodeId";
    if (eventStore && canonicalizeJson((previous?.[eventStore] ?? []).filter(row => row[eventField] === target.recordId))
      !== canonicalizeJson((next?.[eventStore] ?? []).filter(row => row[eventField] === target.recordId))) return true;
  }
  return false;
}

export function customerUseReferences(controls, customerId, storeId) {
  return (controls ?? []).filter(control => control.customerId === customerId && control.storeId === storeId)
    // Local-only metadata is not a customer workspace body or a PC source.
    .filter(control => control.selection?.targets?.some(target => target.storeName !== "syncMeta"))
    .map(({ requestId, revision, authorityHash }) => ({ requestId, revision, authorityHash }))
    .sort((a, b) => a.requestId.localeCompare(b.requestId));
}

// This is a PC read projection, never a replacement of the author's signed
// envelope. A new write may sign this projection; the PC reconstructs only its
// own preserved selected rows after checking the exact current authority.
export function projectCustomerUseWorkspace(payload, controls) {
  if (!payload) return payload;
  const refs = customerUseReferences(controls, payload.id, payload.storeId);
  if (!refs.length) return structuredClone(payload);
  const rows = projectCustomerUseSnapshot({ ...payload, customers: [payload.customer] }, controls);
  const { customers, customerUseControls, ...result } = rows;
  result.customer = customers[0];
  result.metadata = { ...(payload.metadata ?? {}), customerUseProjection: refs };
  return result;
}

export function restoreCustomerUseWorkspace(projected, original, controls, { requireOriginals = false } = {}) {
  const refs = customerUseReferences(controls, projected?.id, projected?.storeId);
  if (!refs.length || canonicalizeJson(projected?.metadata?.customerUseProjection) !== canonicalizeJson(refs))
    failCustomerUse("CUSTOMER_USE_SUPERSEDED");
  const result = structuredClone(projected);
  const restoredEvents = new Set();
  const restoredTargets = new Set();
  const targets = activeCustomerUseTargets(controls, { customerId: projected.id, storeId: projected.storeId });
  for (const target of targets) {
    if (target.storeName === "syncMeta") continue;
    const key = customerUseTargetKey(target);
    if (restoredTargets.has(key)) continue;
    restoredTargets.add(key);
    const root = target.storeName === "customers";
    const before = root ? original?.customer : original?.[target.storeName]?.find(row => row.id === target.recordId);
    const incoming = root ? result.customer : result[target.storeName]?.find(row => row.id === target.recordId);
    if (requireOriginals && !before) failCustomerUse("CUSTOMER_USE_TARGET_CHANGED");
    if (target.field == null) {
      if (incoming) failCustomerUse("CUSTOMER_USE_RESTRICTED");
      if (before) result[target.storeName].push(structuredClone(before));
    } else {
      if (!incoming || incoming[target.field] != null) failCustomerUse("CUSTOMER_USE_RESTRICTED");
      if (before) incoming[target.field] = structuredClone(before[target.field] ?? null);
      if (before?.requestFingerprint !== undefined) incoming.requestFingerprint = before.requestFingerprint;
      delete incoming.customerUseRestricted;
    }
    const eventStore = target.storeName === "sharedNotes" ? "sharedNoteEvents" : target.storeName === "careEpisodes" ? "careEpisodeEvents" : null;
    const eventField = target.storeName === "sharedNotes" ? "noteId" : "episodeId";
    if (eventStore && !restoredEvents.has(`${eventStore}:${target.recordId}`)) {
      if (result[eventStore]?.some(row => row[eventField] === target.recordId)) failCustomerUse("CUSTOMER_USE_RESTRICTED");
      result[eventStore].push(...structuredClone((original?.[eventStore] ?? []).filter(row => row[eventField] === target.recordId)));
      restoredEvents.add(`${eventStore}:${target.recordId}`);
    }
  }
  // De-duplicate linked history restored for two fields of the same record.
  for (const key of ["sharedNoteEvents", "careEpisodeEvents"]) if (result[key])
    result[key] = [...new Map(result[key].map(row => [row.id, row])).values()];
  delete result.metadata.customerUseProjection;
  return result;
}

export function customerUseEnvelopeAllowed(operation, controls) {
  if (operation?.storeName !== "customerWorkspaces") return true;
  const targets = activeCustomerUseTargets(controls, { customerId: operation.recordId, storeId: operation.payload?.storeId });
  if (!targets.length) return true;
  try {
    const projected = projectCustomerUseWorkspace(operation.payload, controls);
    return canonicalizeJson(projected) === canonicalizeJson(operation.payload);
  } catch { return false; }
}

export function customerUseSafeStatusRows(rows, controls) {
  const active = activeCustomerUseTargets(controls);
  return rows.map(row => {
    if (!active.some(target => row.customerId === target.customerId || row.recordId === target.customerId
      || row.storeName === target.storeName && row.recordId === target.recordId)) return row;
    const keys = ["id", "operationId", "recordId", "customerId", "storeName", "realmId", "deviceId", "actorId",
      "status", "resolutionState", "lastErrorCode", "createdAt", "createdAtClient", "receivedAtLocal", "payloadHash", "recordRevision", "serverSeq"];
    return { ...Object.fromEntries(keys.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])),
      customerUseRestricted: true, reviewable: false };
  });
}

export function customerUseRestrictedIds(controls, customerId, storeName) {
  return new Set(activeCustomerUseTargets(controls, { customerId }).filter(target => target.storeName === storeName && target.field == null).map(target => target.recordId));
}
