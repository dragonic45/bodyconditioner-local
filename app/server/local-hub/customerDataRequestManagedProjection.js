import { isCustomerGeneralInformationField } from "../../src/domain/customerDataRequestGeneralInformation.js";
import { createHash } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { customerDataRequestReplayFingerprint } from "../../src/domain/customerDataRequestFingerprint.js";
import { CUSTOMER_MANAGED_PROOF_SCHEMA, CHART_INPUT_FIELDS, CARE_INPUT_FIELDS,
  INTAKE_HEALTH_FIELDS, RETURN_INPUT_FIELDS } from "../../src/domain/customerDataRequestManagedProof.js";
import { customerDataRequestMemoHashPayload } from "../../src/domain/customerDataRequestLedger.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const digest = value => typeof value === "string" && /^sha256:[A-Za-z0-9_-]{43}$/.test(value);
const hash = value => `sha256:${createHash("sha256").update(canonicalizeJson(value)).digest("base64url")}`;
const key = target => canonicalizeJson([target.storeName, target.recordId, target.field ?? null, target.hash ?? target.targetHash]);
const pending = reason => ({ state: "pending", reason });
const unaffected = reason => ({ state: "unaffected", reason });
const get = (value, path) => path.reduce((parent, part) => parent?.[part], value);
const roles = ["director", "therapist", "hq"];
const inputFingerprints = (input, actorId) => roles.map(actorRole =>
  customerDataRequestReplayFingerprint(canonicalizeJson({ ...input, actorId, actorRole })));
const list = value => Array.isArray(value) ? value.filter(item => item != null && String(item).trim()).map(item => String(item).trim()) : [];

function authorityFor(edit, authority) {
  const data = authority?.data, receipt = data?.receipt;
  if (authority?.ok !== true || authority.contractVersion !== 1 || !authority.realmId
    || authority.syntheticDataOnly !== true || authority.realCustomerDataAllowed !== false
    || data?.contractVersion !== 1 || data.status !== "known" || data.realmId !== authority.realmId
    || data.storeId !== authority.storeId || authority.storeId !== edit.storeId
    || !data.requestId || !data.customerId || !["processed", "partial"].includes(receipt?.status)
    || receipt.requestId !== data.requestId || receipt.customerId !== data.customerId
    || receipt.storeId !== data.storeId || !digest(receipt.targetHash)) return null;
  return data;
}

export function projectOtherCustomerDataRequestEdit(edit, authority, localContext = {}, storedRequest = null) {
  if (Object.hasOwn(localContext, "localSalesProof")) return pending("untrusted_local_sales_proof");
  if (!record(edit.payload) || !Array.isArray(edit.payload.args)
    || ![edit.id, edit.actorId, edit.database, edit.storeId].every(value => typeof value === "string" && value)) return pending("invalid_edit");
  canonicalizeJson(edit);
  const data = authorityFor(edit, authority);
  if (!data) return pending("authority_unavailable");
  const prior = localContext.priorCleanup;
  if (prior && (prior.id !== edit.id || prior.database !== edit.database || prior.actorId !== edit.actorId
    || prior.storeId !== edit.storeId || prior.customerId !== data.customerId || prior.realmId !== authority.realmId
    || prior.digest !== localContext.originalDigest || prior.workspaceId !== localContext.workspaceId)) return pending("prior_cleanup_mismatch");
  if (["sale-proposal", "sale-record", "sale-reverse", "sale-correct"].includes(edit.kind)) {
    return projectSales(edit, data, prior, storedRequest);
  }
  if (["benefit-register", "benefit-adjust", "benefit-use", "benefit-reverse", "benefit-correct"].includes(edit.kind)) {
    return projectBenefit(edit, data, authority.realmId);
  }
  return projectWorkspace(edit, data, prior);
}

function projectSales(edit, data, prior, request) {
  // This fourth argument comes only from the service's internal PC receipt
  // lookup after signed status/current director checks. It is not localContext.
  if (!request || request.requestId !== data.requestId || request.storeId !== data.storeId
    || request.customerId !== data.customerId || request.targetHash !== data.receipt.targetHash
    || !digest(request.requestHash) || !Array.isArray(request.targets)) return pending("local_sales_native_evidence_unavailable");
  const input = edit.payload.args[0], linked = ["sale-reverse", "sale-correct"].includes(edit.kind);
  const identified = value => typeof value === "string" && value.trim() && value === value.trim();
  if (!record(input) || input.customerId !== data.customerId
    || (input.storeId != null && input.storeId !== edit.storeId)
    || !identified(input.intentId) || (input.id != null && !identified(input.id))
    || (input.revision != null && input.revision !== 1)
    || (input.expectedRevision != null && input.expectedRevision !== 0)) return pending("sales_input_identity_unconfirmed");
  // Linked operations may borrow customer/values from another row. Only an
  // explicit customer and independent note/reason inputs can be proved here.
  // A missing reason also aliases note into reasonNote, so preserve that input.
  const cleanedReason = input.reasonNote === null && prior?.changes?.some(change =>
    canonicalizeJson(change.path) === canonicalizeJson(["payload", "args", 0, "reasonNote"])
    && change.normalization === "trim" && digest(change.targetHash));
  if (linked && (!identified(input.originalEntryId)
    || (!cleanedReason && (typeof input.reasonNote !== "string" || !input.reasonNote.trim())))) {
    return pending("sales_linked_input_unconfirmed");
  }
  const storeName = edit.kind === "sale-proposal" ? "salesProposals" : "salesLedgerEntries";
  const recordId = input.id ?? `${storeName === "salesProposals" ? "PROPOSAL" : "SALES-LEDGER"}-${input.intentId}`;
  const fields = storeName === "salesProposals" ? ["decisionReason"] : ["note", "reasonNote"];
  const targets = request.targets.filter(target => target.storeName === storeName && target.recordId === recordId);
  if (!targets.length) return unaffected("target_not_selected");
  const changes = [], selections = [];
  let incomplete = false;
  for (const target of targets) {
    if (target.kind !== "memoField" || target.customerId !== data.customerId || target.revision !== 1
      || (target.storeId != null && target.storeId !== data.storeId) || !fields.includes(target.field)) { incomplete = true; continue; }
    const path = ["payload", "args", 0, target.field], value = input[target.field];
    const normalization = linked && target.field === "reasonNote" ? "trim" : "identity";
    // Already removed content is proved only by this native copy's previous
    // guard, tied to the exact field target, never by a supplied null marker.
    const earlier = value === null && prior?.changes?.find(change => canonicalizeJson(change.path) === canonicalizeJson(path)
      && change.targetHash === target.hash && change.normalization === normalization);
    if (!earlier && (typeof value !== "string" || hash(customerDataRequestMemoHashPayload(storeName,
      { id: recordId, revision: 1, [target.field]: normalization === "trim" ? value.trim() : value }, target.field)) !== target.hash)) {
      incomplete = true; continue;
    }
    if (!earlier) changes.push({ path, originalHash: hash(value), targetHash: target.hash, normalization });
    selections.push({ requestId: request.requestId, requestHash: request.requestHash, cleanupTargetHash: request.targetHash,
      storeName, recordId, customerId: data.customerId, field: target.field, revision: 1, targetHash: target.hash });
  }
  if (!selections.length) return pending("sales_selected_input_unconfirmed");
  return { ...projected(edit, changes, selections), evidenceSource: "pc-request-manifest", incomplete };
}

function editScope(edit) {
  const args = edit.payload.args;
  if (edit.kind === "customer-regions") return { customerId: args[0]?.customerId, value: args[0]?.changes,
    prefix: ["payload", "args", 0, "changes"], kind: "customer-regions", recordId: args[0]?.customerId, baseRevision: args[0]?.expectedRevision };
  if (edit.kind === "chart") return { customerId: args[0], value: args[1], prefix: ["payload", "args", 1], kind: "chart",
    recordId: args[1]?.recordId ?? edit.payload.chartBasis?.id ?? (args[1]?.visitId ? `CHART-${args[1].visitId}` : null),
    baseRevision: edit.payload.chartBasis?.revision ?? args[1]?.expectedRevision };
  if (["care", "care-complete"].includes(edit.kind)) return { customerId: args[0], value: args[2], prefix: ["payload", "args", 2], kind: "care",
    recordId: args[1] ? `CARE-${args[1]}` : null, baseRevision: edit.payload.careBasis?.revision ?? args[2]?.expectedRevision };
  if (edit.kind === "intake") return { customerId: edit.payload.customerId, value: args[0], prefix: ["payload", "args", 0], kind: "intake" };
  if (edit.kind === "voice-summary") return { customerId: args[0]?.scope?.customerId, value: args[0], prefix: ["payload", "args", 0], kind: "voice-summary",
    recordId: args[0]?.scope?.kind === "visit" ? `CARE-${args[0].scope.visitId}` : null };
  if (edit.kind === "shared-note") return { customerId: args[0]?.customerId, value: args[0], prefix: ["payload", "args", 0], kind: "shared-note",
    recordId: args[0]?.noteId ?? `NOTE-${args[0]?.intentId}` };
  if (["return-cycle", "return-checkin"].includes(edit.kind)) return { customerId: args[0]?.customerId, value: args[0], prefix: ["payload", "args", 0], kind: edit.kind,
    recordId: args[0]?.visitId ? `RETURN-${args[0].visitId}` : null, episodeId: `EPISODE-${args[0]?.intentId}` };
  return null;
}

function allowedField(kind, path) {
  if (kind === "customer-regions") return path.length === 1 && ["residenceRegion", "workRegion"].includes(path[0]);
  const joined = path.join(".");
  if (kind === "chart") return (path.length === 1 && CHART_INPUT_FIELDS.includes(path[0]))
    || ["document.blocks", "document.originals"].includes(joined);
  if (kind === "care") return (path.length === 1 && CARE_INPUT_FIELDS.includes(path[0]))
    || (path.length === 3 && path[0] === "voiceSummaryRefs" && Number.isSafeInteger(path[1]) && path[1] >= 0 && path[2] === "text");
  if (kind === "intake") return (path.length === 1 && (INTAKE_HEALTH_FIELDS.includes(path[0]) || isCustomerGeneralInformationField(path[0])))
    || (path.length === 4 && path[0] === "consultationSnapshot" && path[1] === "questions"
      && Number.isSafeInteger(path[2]) && path[2] >= 0 && ["answer", "answerLabels"].includes(path[3]));
  if (["shared-note", "voice-summary"].includes(kind)) return joined === "text";
  if (["return-cycle", "return-checkin"].includes(kind)) return (path.length === 1 && RETURN_INPUT_FIELDS.includes(path[0]))
    || ["priorityCare.goalIds", "priorityCare.bodyAreaIds"].includes(joined);
  return false;
}

function normalized(value, field) {
  if (field.normalization === "identity") return value;
  if (field.normalization === "digits") return typeof value === "string" ? value.replace(/\D/g, "") : value;
  if (field.normalization === "trim") return typeof value === "string" ? value.trim() : value;
  if (field.normalization === "string-list") return list(value);
  if (field.normalization === "return-field") {
    switch (field.path[0]) {
      case "priorityCare": return { bodyAreaIds: list(value?.bodyAreaIds), goalIds: list(value?.goalIds), otherNote: String(value?.otherNote ?? "").trim() };
      case "precautions": return { state: String(value?.state ?? "").trim(), tags: list(value?.tags), note: String(value?.note ?? "").trim() };
      case "recommendation": return { recommendation: value?.recommendation, reasons: Array.isArray(value?.reasons) ? value.reasons : [],
        thresholdDays: value?.thresholdDays, elapsedDays: value?.elapsedDays };
      case "overrideReasonNote": return String(value ?? "").trim();
      case "overrideReasonCode": return value == null || String(value).trim() === "" ? null : String(value).trim();
    }
  }
  throw new Error("invalid_normalization");
}

function sourceMatches(edit, scope, source, prior) {
  if (scope.kind === "voice-summary") {
    const input = scope.value;
    return digest(source.referenceHash) && source.referenceHash === hash({ summaryId: input.summaryId,
      segmentId: input.segmentId, recordingId: input.recordingId, contentHash: input.contentHash, text: input.text,
      actorId: input.confirmedActorId, confirmedAt: input.confirmedAt });
  }
  if (source.replayFingerprint) return (prior?.inputBasis?.fingerprints ?? inputFingerprints(scope.value, edit.actorId)).includes(source.replayFingerprint);
  if (!source.updatedAt || source.updatedAt !== edit.createdAt
    || (source.confirmedHistory === true ? !source.actorId : (!source.deviceId || source.deviceId !== edit.payload.deviceId))
    || (source.actorId && source.actorId !== edit.actorId)) return false;
  if (["chart", "care", "customer-regions"].includes(scope.kind) && (!Number.isSafeInteger(scope.baseRevision)
    || source.revision !== scope.baseRevision + 1)) return false;
  if (scope.value.voiceSummaryRefs !== undefined && source.voiceRefsHash
    && (prior?.inputBasis?.voiceRefsHash ?? hash(scope.value.voiceSummaryRefs)) !== source.voiceRefsHash) return false;
  if (source.formHash) {
    const form = { ...scope.value, phone: String(scope.value.phone ?? "").replace(/\D/g, ""),
      birth: String(scope.value.birth ?? "").replace(/\D/g, "") };
    if ((prior?.inputBasis?.formHash ?? hash(form)) !== source.formHash) return false;
  }
  return true;
}

function projectWorkspace(edit, data, prior) {
  if (["chart-draft", "edit-draft"].includes(edit.kind)) return projectDrafts(edit, data, prior);
  const scope = editScope(edit);
  if (!scope) return pending("unsupported_kind");
  if (scope.customerId !== data.customerId) return scope.customerId ? unaffected("scope_mismatch") : pending("customer_unconfirmed");
  if (!record(scope.value)) return pending("invalid_edit");
  const summary = data.receipt.summary, proof = summary?.managedInputProof;
  if (proof?.schema !== CUSTOMER_MANAGED_PROOF_SCHEMA || proof.requestId !== data.requestId
    || proof.storeId !== data.storeId || proof.customerId !== data.customerId || proof.targetHash !== data.receipt.targetHash
    || !digest(proof.requestHash) || !Array.isArray(proof.selections)
    || !Array.isArray(summary.processedTargets) || !Array.isArray(summary.pendingTargets)) return pending("workspace_proof_missing");
  const processed = new Set(summary.processedTargets.map(key)), waiting = new Set(summary.pendingTargets.map(key));
  const changes = [], selections = [];
  let targeted = false;
  for (const selection of proof.selections) {
    if (!record(selection) || !digest(selection.targetHash) || !Array.isArray(selection.sources)) return pending("workspace_proof_invalid");
    const candidates = selection.sources.filter(source => source.kind === scope.kind
      || (scope.kind === "return-cycle" && source.kind === "return-checkin"));
    let relevant = false, matched = false;
    for (const source of candidates) {
      if (scope.kind !== "intake" && source.recordId !== scope.recordId
        && !(scope.kind === "return-cycle" && source.kind === "return-cycle" && source.recordId === scope.episodeId)) continue;
      if (scope.kind === "intake" && source.updatedAt !== edit.createdAt) continue;
      targeted = true; relevant = true;
      if (!processed.has(key(selection)) || waiting.has(key(selection))) return pending("target_not_processed");
      if (!sourceMatches(edit, scope, source, prior)) continue;
      if (!Array.isArray(source.fields) || !source.fields.length) continue;
      const local = [];
      let mismatch = false, already = false;
      for (const field of source.fields) {
        if (!Array.isArray(field.path) || !allowedField(scope.kind, field.path) || !digest(field.valueHash)) return pending("workspace_proof_invalid");
        const value = get(scope.value, field.path);
        const path = [...scope.prefix, ...field.path];
        if (value === undefined && prior?.inputBasis?.returnFields?.[field.path.join(".")] === field.valueHash
          && prior.changes?.some(change => change.path.length < path.length && change.path.every((part, index) => part === path[index])
            && get(edit, change.path) === null)) { already = true; continue; }
        if (value === undefined) continue;
        if (value === null && prior?.changes?.some(change => canonicalizeJson(change.path) === canonicalizeJson(path)
          && change.valueHash === field.valueHash && change.normalization === field.normalization)) { already = true; continue; }
        if (hash(normalized(value, field)) !== field.valueHash) { mismatch = true; break; }
        if (value !== null) local.push({ path, originalHash: hash(value), valueHash: field.valueHash, normalization: field.normalization });
      }
      if (mismatch) continue;
      if (local.length || already) {
        changes.push(...local);
        selections.push({ requestId: proof.requestId, requestHash: proof.requestHash, cleanupTargetHash: proof.targetHash,
          storeName: selection.storeName, recordId: selection.recordId, field: selection.field,
          targetHash: selection.targetHash });
        matched = true;
        break;
      }
    }
    if (relevant && !matched) return pending("unknown_original");
  }
  const possiblySelected = [...summary.processedTargets, ...summary.pendingTargets].some(target => {
    if (scope.kind === "intake") return ["intakes", "visits"].includes(target.storeName)
      || (target.storeName === "customers" && target.field === "concern");
    const stores = { "customer-regions": "customers", chart: "chartSessions", care: "careRecords", "voice-summary": "careRecords", "shared-note": "sharedNotes",
      "return-checkin": "returnCheckIns", "return-cycle": "returnCheckIns" };
    return (target.storeName === stores[scope.kind] && target.recordId === scope.recordId)
      || (scope.kind === "return-cycle" && target.storeName === "careEpisodes" && target.recordId === scope.episodeId);
  });
  if (!changes.length && !selections.length) return targeted || possiblySelected
    ? pending(scope.kind === "intake" && [...summary.processedTargets, ...summary.pendingTargets].some(target => target.storeName === "customers" && target.field === "concern")
      ? "shared_intake_source_unselected" : "unknown_original") : unaffected("target_not_selected");
  const basis = prior?.inputBasis ?? { fingerprints: inputFingerprints(scope.value, edit.actorId),
    ...(scope.kind === "intake" ? { formHash: hash({ ...scope.value, phone: String(scope.value.phone ?? "").replace(/\D/g, ""),
      birth: String(scope.value.birth ?? "").replace(/\D/g, "") }) } : {}),
    ...(["return-cycle", "return-checkin"].includes(scope.kind) ? { returnFields: Object.fromEntries(["goalIds", "bodyAreaIds"]
      .map(field => [`priorityCare.${field}`, hash(list(scope.value.priorityCare?.[field]))])) } : {}),
    ...(scope.value.voiceSummaryRefs ? { voiceRefsHash: hash(scope.value.voiceSummaryRefs) } : {}) };
  return { ...projected(edit, changes, selections), inputBasis: basis };
}

function projected(edit, changes, selections) {
  const paths = [...new Map(changes.map(change => [JSON.stringify(change.path), change])).values()];
  // A separately selected child can also belong to a selected whole object.
  // Keep the whole-object removal once; both selection proofs remain attached.
  const unique = paths.filter(change => !paths.some(parent => parent.path.length < change.path.length
    && parent.path.every((part, index) => part === change.path[index])));
  if (unique.length > 128) return pending("copy_field_limit");
  const projection = structuredClone(edit);
  for (const change of unique) {
    const parent = get(projection, change.path.slice(0, -1));
    parent[change.path.at(-1)] = null;
  }
  return { state: "projected", projection, changes: unique, selections, ...(!unique.length ? { alreadyCleaned: true } : {}) };
}

function projectDrafts(edit, data, prior) {
  const [context, value] = edit.payload.args, proof = data.receipt.summary?.managedInputProof;
  if (!record(context) || context.customerId !== data.customerId) return unaffected("scope_mismatch");
  if (context.deviceId !== edit.payload.deviceId || (context.realmId && context.realmId !== data.realmId)
    || (context.storeId && context.storeId !== data.storeId) || (context.staffId && context.staffId !== edit.actorId)
    || !record(value)) return pending("draft_scope_unconfirmed");
  if (proof?.schema !== CUSTOMER_MANAGED_PROOF_SCHEMA || proof.requestId !== data.requestId
    || proof.storeId !== data.storeId || proof.customerId !== data.customerId || proof.targetHash !== data.receipt.targetHash
    || !digest(proof.requestHash) || !Array.isArray(proof.selections)
    || !Array.isArray(data.receipt.summary.processedTargets) || !Array.isArray(data.receipt.summary.pendingTargets)) return pending("workspace_proof_missing");
  const processed = new Set(data.receipt.summary.processedTargets.map(key)), waiting = new Set(data.receipt.summary.pendingTargets.map(key));
  const changes = [], selections = [];
  const copyHashes = { ...prior?.inputBasis?.draftCopies };
  function copyHash(copy, path) {
    const id = canonicalizeJson(path);
    return copyHashes[id] ?? (copyHashes[id] = hash(copy));
  }
  let relevant = false, incomplete = false;
  function candidates(id, kind) {
    return proof.selections.filter(selection => selection.recordId === id && selection.field == null
      && selection.storeName === (kind === "chart" ? "chartSessions" : "careRecords"));
  }
  function remove(value, path) { if (value !== undefined && value !== null) changes.push({ path, originalHash: hash(value) }); }
  function originalCopy(copy, prefix, sources, kind) {
    if (copy == null) return;
    const originalHash = copyHash(copy, prefix);
    const source = sources.find(source => source.recordHash === originalHash);
    if (!source) { incomplete = true; return; }
    for (const field of source.fields) {
      if (!allowedField(kind, field.path)) continue;
      const path = kind === "chart" && field.path[0] !== "assessment" ? ["payload", ...field.path] : field.path;
      remove(get(copy, path), [...prefix, ...path]);
    }
  }
  function selected(selection) {
    relevant = true;
    if (!processed.has(key(selection)) || waiting.has(key(selection))) { incomplete = true; return false; }
    selections.push({ requestId: proof.requestId, requestHash: proof.requestHash, cleanupTargetHash: proof.targetHash,
      storeName: selection.storeName, recordId: selection.recordId, field: selection.field, targetHash: selection.targetHash });
    return true;
  }
  if (edit.kind === "edit-draft") {
    const kind = context.recordKind === "careRecord" ? "care" : context.recordKind === "chartSession" ? "chart" : null;
    if (!kind || !context.recordId) return pending("draft_record_unconfirmed");
    for (const selection of candidates(context.recordId, kind)) {
      if (!selected(selection)) continue;
      const sources = selection.sources.filter(source => source.kind === kind);
      originalCopy(value.baseRecord, ["payload", "args", 1, "baseRecord"], sources, kind);
      const revision = value.draft?.baseRevision ?? value.draft?.expectedRevision ?? value.baseRecord?.revision;
      const sourcesAtRevision = sources.filter(source => source.revision === revision || source.revision === revision + 1);
      if (!record(value.draft) || !Number.isSafeInteger(revision) || !sourcesAtRevision.length) { incomplete = true; continue; }
      for (const path of [...new Map(sourcesAtRevision.flatMap(source => source.fields).map(field => [canonicalizeJson(field.path), field.path])).values()]) {
        if (!allowedField(kind, path)) continue;
        const raw = get(value.draft, path); if (raw === undefined || raw === null) continue;
        if (!sourcesAtRevision.some(source => source.fields.some(field => canonicalizeJson(field.path) === canonicalizeJson(path)
          && hash(normalized(raw, field)) === field.valueHash))) { incomplete = true; continue; }
        remove(raw, ["payload", "args", 1, "draft", ...path]);
      }
    }
  } else {
    if (context.scope !== "drafts" || value.version !== 1 || !Array.isArray(value.records) || value.records.length > 2000) return pending("draft_shape_unconfirmed");
    for (const [index, row] of value.records.entries()) for (const selection of candidates(row.id, "chart")) {
      if (!selected(selection)) continue;
      const sources = selection.sources.filter(source => source.kind === "chart"), prefix = ["payload", "args", 1, "records", index];
      originalCopy(row.saved, [...prefix, "saved"], sources, "chart");
      const revision = row.draft?.baseRevision;
      if (!Number.isSafeInteger(revision)) { incomplete = true; continue; }
      const contents = sources.filter(source => source.revision === revision || source.revision === revision + 1);
      const projectContent = (content, path) => {
        if (content == null) return;
        if (!contents.some(source => source.contentHash === copyHash(content, path))) { incomplete = true; return; }
        remove(content.blocks, [...path, "blocks"]); remove(content.drawings, [...path, "drawings"]);
      };
      for (const field of ["content", "baseline"]) projectContent(row.draft?.[field], [...prefix, "draft", field]);
      for (const field of ["undo", "redo"]) {
        if (!Array.isArray(row.draft?.[field]) || row.draft[field].length > 2000) { incomplete = true; continue; }
        row.draft[field].forEach((content, step) => projectContent(content, [...prefix, "draft", field, step]));
      }
      // Checkpoints normally clear history. Preserve unknown older formats.
      if (row.history?.length) incomplete = true;
    }
  }
  if (!changes.length && (!prior || !selections.length)) return relevant ? pending("unknown_draft_original") : unaffected("target_not_selected");
  return { ...projected(edit, changes, selections), incomplete, inputBasis: { draftCopies: copyHashes } };
}

function projectBenefit(edit, data, realmId) {
  const input = edit.payload.args[0], area = data.areaReceipts?.benefitLedger;
  if (!record(input) || input.customerId !== data.customerId || (input.storeId != null && input.storeId !== edit.storeId)) return unaffected("scope_mismatch");
  if (area?.representation !== "benefit-memo-projection-v1" || !["processed", "partial"].includes(area.state)
    || area.requestId !== data.requestId || area.storeId !== data.storeId || area.customerId !== data.customerId
    || area.targetHash !== data.receipt.targetHash || !digest(area.requestHash)
    || !Array.isArray(area.processedTargets) || !Array.isArray(area.pendingTargets)
    || area.proof?.realmId !== realmId || area.proof.requestId !== data.requestId || area.proof.storeId !== data.storeId
    || area.proof.customerId !== data.customerId || area.proof.targetHash !== area.targetHash
    || !Array.isArray(area.proof.passes) || area.proof.passes.some(pass => !Array.isArray(pass.selections))) return pending("benefit_proof_missing");
  if (!input.intentId || typeof input.reasonNote !== "string") return unaffected("no_memo");
  const proofs = area.proof.passes.flatMap(pass => pass.selections).filter(selection => (selection.storeName ?? "benefitLedgerEntries") === "benefitLedgerEntries"
    && selection.intentId === input.intentId && selection.field === "reasonNote");
  if (!proofs.length) return unaffected("target_not_selected");
  const accountId = edit.kind === "benefit-register" ? `BENEFIT-${input.intentId}` : input.accountId ?? proofs[0].accountId;
  const entryId = (id, suffix) => `BENEFIT-ENTRY-${input.intentId}-${id}-${suffix}`;
  const expectedIds = edit.kind === "benefit-use" ? (input.sources ?? []).map(item => entryId(item.accountId, "consume"))
    : edit.kind === "benefit-correct" ? [entryId(accountId, "correction-reverse"), entryId(accountId, "correction-replacement")]
    : [entryId(accountId, edit.kind === "benefit-register" ? "register" : input.action)];
  if (!expectedIds.length || new Set(expectedIds).size !== expectedIds.length) return pending("invalid_intent");
  // One input reason shared by several financial entries is erased only after
  // every entry that received it was explicitly selected and processed.
  const fingerprints = edit.kind === "benefit-use" ? roles.map(actorRole => customerDataRequestReplayFingerprint(canonicalizeJson({
    customerId: input.customerId, visitId: input.visitId, programId: input.programId,
    ...(input.programNameSnapshot === undefined ? {} : { programNameSnapshot: input.programNameSnapshot }), intentId: input.intentId,
    sources: [...input.sources].sort((a, b) => a.accountId.localeCompare(b.accountId)),
    ...(input.expectedTotalValue === undefined ? {} : { expectedTotalValue: input.expectedTotalValue }),
    ...(input.usagePolicy === undefined ? {} : { usagePolicy: input.usagePolicy }), allowNegative: input.allowNegative === true,
    ...(input.negativeApproval === undefined ? {} : { negativeApproval: input.negativeApproval }), actorId: edit.actorId, actorRole,
  }))) : inputFingerprints(input, edit.actorId);
  const selected = [];
  for (const recordId of expectedIds) {
    const candidates = proofs.filter(selection => selection.recordId === recordId);
    if (candidates.length !== 1) return pending("shared_memo_not_fully_selected");
    const selection = candidates[0], target = { storeName: "benefitLedgerEntries", recordId, field: "reasonNote", hash: selection.targetHash };
    if (!area.processedTargets.some(item => key(item) === key(target)) || area.pendingTargets.some(item => key(item) === key(target))
      || selection.storeId !== data.storeId || selection.customerId !== data.customerId
      || !fingerprints.includes(selection.replayFingerprint) || !Number.isSafeInteger(selection.revision)
      || selection.valueHash !== hash(input.reasonNote.trim())
      || selection.targetHash !== hash(customerDataRequestMemoHashPayload("benefitLedgerEntries",
        { id: recordId, revision: selection.revision, reasonNote: input.reasonNote.trim() }, "reasonNote"))) return pending("unknown_original");
    selected.push({ requestId: area.requestId, requestHash: area.requestHash, cleanupTargetHash: area.targetHash,
      ...target, targetHash: selection.targetHash });
  }
  return projected(edit, [{ path: ["payload", "args", 0, "reasonNote"], originalHash: hash(input.reasonNote) }], selected);
}
