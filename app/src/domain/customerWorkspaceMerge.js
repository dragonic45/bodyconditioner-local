import { canonicalizeJson } from "./deviceSync.js";
import { validateCustomerWorkspacePayload } from "./customerWorkspaceSync.js";

const COLLECTION_NAMES = Object.freeze([
  "visits",
  "intakes",
  "careRecords",
  "chartSessions",
  "careEpisodes",
  "careEpisodeEvents",
  "returnCheckIns",
  "sharedNotes",
  "sharedNoteEvents",
  "events",
]);

const TECHNICAL_FIELDS = new Set([
  "revision",
  "updatedAt",
  "deviceId",
  "workspaceHubRecordRevision",
  "workspaceSyncedRecordRevision",
  "workspaceSyncedServerSeq",
  "workspaceLastSyncedAt",
  "lastEditedByStaffId",
]);
const IDENTITY_FIELDS = new Set([
  "id",
  "customerId",
  "storeId",
  "visitId",
  "appointmentLink",
  "createdAt",
  "createdByStaffId",
  "createdByActorId",
  "actorId",
  "authorId",
  "responsibleStaffId",
  "therapistId",
]);
const LIFECYCLE_FIELDS = new Set([
  "status",
  "deletedAt",
  "completedAt",
  "endedAt",
  "startedAt",
  "reopenedAt",
]);
const CHART_PAYLOAD_FIELDS = Object.freeze(["memo", "customFields", "selectedPrograms"]);
const IMMUTABLE_EVENT_COLLECTIONS = new Set(["careEpisodeEvents", "sharedNoteEvents", "events"]);
export const CUSTOMER_WORKSPACE_ACK_PROJECTION_FIELDS = Object.freeze([
  "workspaceHubRecordRevision",
  "workspaceSyncedRecordRevision",
  "workspaceSyncedServerSeq",
  "workspaceLastSyncedAt",
]);
const CUSTOMER_WORKSPACE_ACK_PROJECTION_FIELD_SET = new Set(CUSTOMER_WORKSPACE_ACK_PROJECTION_FIELDS);

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

// These fields are a local projection of an already verified PC ACK. They are
// never customer content and must not make a stored conflict stale or become a
// new outgoing workspace edit.
export function withoutCustomerWorkspaceAckProjection(payload) {
  const normalized = clone(payload);
  if (!normalized?.customer || typeof normalized.customer !== "object") return normalized;
  for (const field of CUSTOMER_WORKSPACE_ACK_PROJECTION_FIELD_SET) delete normalized.customer[field];
  return normalized;
}

function equal(left, right) {
  if (left === undefined || right === undefined) return left === right;
  return canonicalizeJson(left) === canonicalizeJson(right);
}

function classify(base, local, hub, baseKnown) {
  if (equal(local, hub)) {
    if (baseKnown && equal(local, base)) return "unchanged";
    return local === undefined ? "unchanged" : "same";
  }
  if (!baseKnown) {
    if (local === undefined && hub !== undefined) return "hub";
    if (hub === undefined && local !== undefined) return "local";
    return "conflict";
  }
  if (equal(local, base)) return "hub";
  if (equal(hub, base)) return "local";
  return "conflict";
}

function chosenValue(item, choicesByKey) {
  if (item.status === "conflict") {
    const choice = choicesByKey?.[item.key];
    if (!["local", "hub", "keepLocal", "keepHub"].includes(choice)) return { chosen: false, value: undefined };
    return { chosen: true, value: clone(["local", "keepLocal"].includes(choice) ? item.local : item.hub) };
  }
  if (item.status === "hub") return { chosen: true, value: clone(item.hub) };
  if (item.status === "local") return { chosen: true, value: clone(item.local) };
  if (item.status === "same") return { chosen: true, value: clone(item.local ?? item.hub) };
  return { chosen: true, value: clone(item.local ?? item.hub ?? item.base) };
}

function stableRecordOrder(records = []) {
  return [...records].sort((left, right) => (
    String(left?.updatedAt ?? left?.occurredAt ?? "").localeCompare(String(right?.updatedAt ?? right?.occurredAt ?? ""))
    || String(left?.id ?? "").localeCompare(String(right?.id ?? ""))
  ));
}

function mapById(records = []) {
  return new Map((Array.isArray(records) ? records : []).map((record) => [String(record?.id ?? ""), record]));
}

function fieldValue(record, fields) {
  if (!record) return undefined;
  if (fields.length === 1) {
    return Object.prototype.hasOwnProperty.call(record, fields[0]) ? clone(record[fields[0]]) : undefined;
  }
  const value = {};
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(record, field)) value[field] = clone(record[field]);
  }
  return Object.keys(value).length > 0 ? value : undefined;
}

function isIdentityField(field) {
  return IDENTITY_FIELDS.has(field)
    || /(actor|author|staff|therapist|reviewer|approver).*id$/i.test(field)
    || /^(created|updated|confirmed|reviewed|approved)By/i.test(field);
}

function addItem(context, item) {
  const normalized = {
    key: item.key,
    storeName: item.storeName,
    recordId: item.recordId,
    field: item.field,
    ...(item.visitId ? { visitId: item.visitId } : {}),
    ...(item.label ? { label: item.label } : {}),
    base: clone(item.base),
    local: clone(item.local),
    hub: clone(item.hub),
    status: classify(item.base, item.local, item.hub, context.baseKnown),
  };
  context.items.push(normalized);
  if (normalized.status === "conflict") context.conflictKeys.push(normalized.key);
  return normalized;
}

function mergeObjectFields(context, {
  keyPrefix,
  storeName,
  recordId,
  visitId,
  base,
  local,
  hub,
  excludedFields = new Set(),
}) {
  const shell = clone(local ?? hub ?? base ?? {});
  const fields = new Set([
    ...Object.keys(base ?? {}),
    ...Object.keys(local ?? {}),
    ...Object.keys(hub ?? {}),
  ].filter((field) => !TECHNICAL_FIELDS.has(field) && !excludedFields.has(field)));
  const groups = [
    ["identity", [...fields].filter(isIdentityField)],
    ["lifecycle", [...fields].filter((field) => LIFECYCLE_FIELDS.has(field))],
  ].filter(([, members]) => members.length > 0);
  for (const [, members] of groups) members.forEach((field) => fields.delete(field));
  const descriptors = [
    ...groups,
    ...[...fields].sort().map((field) => [field, [field]]),
  ];
  for (const [field, members] of descriptors) {
    const item = addItem(context, {
      key: `${keyPrefix}:field:${encodeURIComponent(field)}`,
      storeName,
      recordId,
      visitId,
      field,
      base: fieldValue(base, members),
      local: fieldValue(local, members),
      hub: fieldValue(hub, members),
    });
    const selected = chosenValue(item, context.choicesByKey);
    for (const member of members) delete shell[member];
    if (!selected.chosen || selected.value === undefined) continue;
    if (members.length === 1) shell[members[0]] = clone(selected.value);
    else for (const [member, value] of Object.entries(selected.value)) shell[member] = clone(value);
  }
  return shell;
}

function uniqueAnnotationMap(value) {
  if (!Array.isArray(value)) return null;
  const map = new Map();
  for (const annotation of value) {
    const id = String(annotation?.id ?? "").trim();
    if (!id || map.has(id)) return null;
    map.set(id, annotation);
  }
  return map;
}

function mergeChartAnnotations(context, { keyPrefix, recordId, visitId, base, local, hub }) {
  const baseViews = base ?? {};
  const localViews = local ?? {};
  const hubViews = hub ?? {};
  const merged = {};
  const viewIds = new Set([...Object.keys(baseViews), ...Object.keys(localViews), ...Object.keys(hubViews)]);
  for (const viewId of [...viewIds].sort()) {
    const maps = [baseViews[viewId], localViews[viewId], hubViews[viewId]].map(uniqueAnnotationMap);
    const canSplit = maps.every((map, index) => map || [baseViews, localViews, hubViews][index][viewId] === undefined);
    if (!canSplit) {
      const item = addItem(context, {
        key: `${keyPrefix}:annotations:${encodeURIComponent(viewId)}`,
        storeName: "chartSessions",
        recordId,
        visitId,
        field: `annotationsByView.${viewId}`,
        base: baseViews[viewId],
        local: localViews[viewId],
        hub: hubViews[viewId],
      });
      const selected = chosenValue(item, context.choicesByKey);
      if (selected.chosen && selected.value !== undefined) merged[viewId] = selected.value;
      continue;
    }
    const [baseMap, localMap, hubMap] = maps.map((map) => map ?? new Map());
    const ids = new Set([...baseMap.keys(), ...localMap.keys(), ...hubMap.keys()]);
    const selectedById = new Map();
    for (const id of ids) {
      const item = addItem(context, {
        key: `${keyPrefix}:annotations:${encodeURIComponent(viewId)}:${encodeURIComponent(id)}`,
        storeName: "chartSessions",
        recordId,
        visitId,
        field: `annotationsByView.${viewId}.${id}`,
        base: baseMap.get(id),
        local: localMap.get(id),
        hub: hubMap.get(id),
      });
      const selected = chosenValue(item, context.choicesByKey);
      if (selected.chosen && selected.value !== undefined) selectedById.set(id, selected.value);
    }
    const order = [];
    for (const source of [baseViews[viewId], localViews[viewId], hubViews[viewId]]) {
      for (const annotation of source ?? []) {
        const id = String(annotation.id);
        if (selectedById.has(id) && !order.includes(id)) order.push(id);
      }
    }
    merged[viewId] = order.map((id) => selectedById.get(id));
  }
  return merged;
}

function mergeChartRecord(context, recordId, base, local, hub) {
  const visitId = local?.visitId ?? hub?.visitId ?? base?.visitId ?? null;
  const keyPrefix = `chartSessions:${encodeURIComponent(recordId)}`;
  // A dated authored document (text, formatting, images and revision history) is
  // one atomic original. Never combine one side's text with the other's images.
  // Distinct UUIDs remain independent additions; only the same original overlaps.
  if ([local, hub, base].some(record => record?.payload?.document || record?.chartTrash || record?.deletedAt)) {
    const item = addItem(context, { key: keyPrefix, storeName: 'chartSessions', recordId, visitId,
      field: 'record', label: `${local?.payload?.document?.date ?? hub?.payload?.document?.date ?? ''} 글·그림 작성본`, base, local, hub });
    return chosenValue(item, context.choicesByKey).value;
  }
  if (!local || !hub || (context.baseKnown && !base)) {
    const item = addItem(context, {
      key: keyPrefix,
      storeName: "chartSessions",
      recordId,
      visitId,
      field: "record",
      base,
      local,
      hub,
    });
    return chosenValue(item, context.choicesByKey).value;
  }
  const merged = mergeObjectFields(context, {
    keyPrefix,
    storeName: "chartSessions",
    recordId,
    visitId,
    base,
    local,
    hub,
    excludedFields: new Set(["payload"]),
  });
  const payload = {};
  for (const field of CHART_PAYLOAD_FIELDS) {
    const item = addItem(context, {
      key: `${keyPrefix}:${field}`,
      storeName: "chartSessions",
      recordId,
      visitId,
      field: `payload.${field}`,
      base: base?.payload?.[field],
      local: local?.payload?.[field],
      hub: hub?.payload?.[field],
    });
    const selected = chosenValue(item, context.choicesByKey);
    if (selected.chosen && selected.value !== undefined) payload[field] = selected.value;
  }
  const recordViews = new Set([
    ...Object.keys(base?.payload?.records ?? {}),
    ...Object.keys(local?.payload?.records ?? {}),
    ...Object.keys(hub?.payload?.records ?? {}),
  ]);
  payload.records = {};
  for (const viewId of [...recordViews].sort()) {
    const item = addItem(context, {
      key: `${keyPrefix}:records:${encodeURIComponent(viewId)}`,
      storeName: "chartSessions",
      recordId,
      visitId,
      field: `payload.records.${viewId}`,
      base: base?.payload?.records?.[viewId],
      local: local?.payload?.records?.[viewId],
      hub: hub?.payload?.records?.[viewId],
    });
    const selected = chosenValue(item, context.choicesByKey);
    if (selected.chosen && selected.value !== undefined) payload.records[viewId] = selected.value;
  }
  payload.annotationsByView = mergeChartAnnotations(context, {
    keyPrefix,
    recordId,
    visitId,
    base: base?.payload?.annotationsByView,
    local: local?.payload?.annotationsByView,
    hub: hub?.payload?.annotationsByView,
  });
  const extraPayloadFields = new Set([
    ...Object.keys(base?.payload ?? {}),
    ...Object.keys(local?.payload ?? {}),
    ...Object.keys(hub?.payload ?? {}),
  ]);
  ["records", "annotationsByView", ...CHART_PAYLOAD_FIELDS].forEach((field) => extraPayloadFields.delete(field));
  for (const field of [...extraPayloadFields].sort()) {
    const item = addItem(context, {
      key: `${keyPrefix}:payload:${encodeURIComponent(field)}`,
      storeName: "chartSessions",
      recordId,
      visitId,
      field: `payload.${field}`,
      base: base?.payload?.[field],
      local: local?.payload?.[field],
      hub: hub?.payload?.[field],
    });
    const selected = chosenValue(item, context.choicesByKey);
    if (selected.chosen && selected.value !== undefined) payload[field] = selected.value;
  }
  merged.payload = payload;
  return merged;
}

function validatePayload(payload, name) {
  const result = validateCustomerWorkspacePayload(payload);
  if (!result.valid) throw Object.assign(new Error(`${name} 고객 작업공간이 올바르지 않습니다.`), {
    code: "INVALID_PAYLOAD",
    errors: result.errors,
  });
  return result.value;
}

function compareInternal({ basePayload = null, localPayload, hubPayload }, choicesByKey = {}) {
  const local = withoutCustomerWorkspaceAckProjection(validatePayload(localPayload, "로컬"));
  const hub = withoutCustomerWorkspaceAckProjection(validatePayload(hubPayload, "PC"));
  const base = basePayload == null ? null : withoutCustomerWorkspaceAckProjection(validatePayload(basePayload, "공통 기준"));
  if (local.id !== hub.id || local.storeId !== hub.storeId || (base && (base.id !== local.id || base.storeId !== local.storeId))) {
    throw Object.assign(new Error("고객 작업공간의 id/storeId가 일치하지 않습니다."), { code: "CUSTOMER_WORKSPACE_IDENTITY_MISMATCH" });
  }
  const context = { baseKnown: Boolean(base), items: [], conflictKeys: [], choicesByKey };
  const merged = clone(local);
  merged.customer = mergeObjectFields(context, {
    keyPrefix: `customer:${encodeURIComponent(local.id)}`,
    storeName: "customers",
    recordId: local.id,
    base: base?.customer,
    local: local.customer,
    hub: hub.customer,
  });
  for (const collectionName of COLLECTION_NAMES) {
    const baseById = mapById(base?.[collectionName]);
    const localById = mapById(local[collectionName]);
    const hubById = mapById(hub[collectionName]);
    const recordIds = new Set([...baseById.keys(), ...localById.keys(), ...hubById.keys()]);
    const records = [];
    for (const recordId of recordIds) {
      const baseRecord = baseById.get(recordId);
      const localRecord = localById.get(recordId);
      const hubRecord = hubById.get(recordId);
      let selected;
      if (collectionName === "chartSessions") {
        selected = mergeChartRecord(context, recordId, baseRecord, localRecord, hubRecord);
      } else if (IMMUTABLE_EVENT_COLLECTIONS.has(collectionName)
        || !localRecord || !hubRecord || (context.baseKnown && !baseRecord)) {
        const item = addItem(context, {
          key: `${collectionName}:${encodeURIComponent(recordId)}`,
          storeName: collectionName,
          recordId,
          visitId: localRecord?.visitId ?? hubRecord?.visitId ?? baseRecord?.visitId ?? (collectionName === "visits" ? recordId : null),
          field: "record",
          base: baseRecord,
          local: localRecord,
          hub: hubRecord,
        });
        selected = chosenValue(item, choicesByKey).value;
      } else {
        selected = mergeObjectFields(context, {
          keyPrefix: `${collectionName}:${encodeURIComponent(recordId)}`,
          storeName: collectionName,
          recordId,
          visitId: localRecord?.visitId ?? hubRecord?.visitId ?? baseRecord?.visitId ?? (collectionName === "visits" ? recordId : null),
          base: baseRecord,
          local: localRecord,
          hub: hubRecord,
        });
      }
      if (selected !== undefined) records.push(selected);
    }
    merged[collectionName] = stableRecordOrder(records);
  }
  merged.id = local.id;
  merged.customerId = local.id;
  merged.storeId = local.storeId;
  merged.synthetic = true;
  merged.schemaVersion = local.schemaVersion;
  merged.metadata = {
    ...(clone(local.metadata) ?? {}),
    localRevision: Math.max(
      Number(local.metadata?.localRevision) || 1,
      Number(hub.metadata?.localRevision) || 1,
      Number(base?.metadata?.localRevision) || 1,
    ),
  };
  merged.updatedAt = [local.updatedAt, hub.updatedAt, base?.updatedAt].filter(Boolean).sort().at(-1) ?? local.updatedAt;
  return { context, base, local, hub, merged };
}

export function compareCustomerWorkspaceThreeWay(input = {}) {
  const { context, base, local, hub, merged } = compareInternal(input);
  let mergedPayload = null;
  if (context.conflictKeys.length === 0) {
    const validation = validateCustomerWorkspacePayload(merged, { currentPayload: local });
    const hubValidation = validateCustomerWorkspacePayload(merged, { currentPayload: hub });
    if (validation.valid && hubValidation.valid) mergedPayload = validation.value;
    else context.conflictKeys.push(`workspace:${encodeURIComponent(local.id)}:invariants`);
  }
  return {
    items: context.items,
    conflictKeys: [...context.conflictKeys],
    autoMergeable: context.conflictKeys.length === 0,
    mergedPayload,
    comparisonSignature: canonicalizeJson({ basePayload: base, localPayload: local, hubPayload: hub }),
  };
}

export function mergeCustomerWorkspaceThreeWay(input = {}, { choicesByKey = {} } = {}) {
  const { context, base, local, hub, merged } = compareInternal(input, choicesByKey);
  const unresolvedKeys = context.conflictKeys.filter((key) => !["local", "hub", "keepLocal", "keepHub"].includes(choicesByKey?.[key]));
  if (unresolvedKeys.length > 0) {
    throw Object.assign(new Error("모든 겹친 항목에 로컬 또는 PC 선택이 필요합니다."), {
      code: "CUSTOMER_WORKSPACE_RESOLUTION_REQUIRED",
      conflictKeys: unresolvedKeys,
    });
  }
  const localValidation = validateCustomerWorkspacePayload(merged, { currentPayload: local });
  const hubValidation = validateCustomerWorkspacePayload(merged, { currentPayload: hub });
  if (!localValidation.valid || !hubValidation.valid) {
    throw Object.assign(new Error("선택한 병합 결과가 기존 완료 기록 또는 작성자 경계를 보존하지 않습니다."), {
      code: "INVALID_PAYLOAD",
      errors: [...localValidation.errors, ...hubValidation.errors],
    });
  }
  return {
    payload: localValidation.value,
    items: context.items,
    conflictKeys: [...context.conflictKeys],
    comparisonSignature: canonicalizeJson({ basePayload: base, localPayload: local, hubPayload: hub }),
  };
}
