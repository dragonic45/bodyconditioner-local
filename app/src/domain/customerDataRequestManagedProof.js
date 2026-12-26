import { customerGeneralInformationTargetField, customerGeneralInformationPaths } from "./customerDataRequestGeneralInformation.js";
import { stableHash } from "./customerDataRequestLedger.js";
import { customerDataRequestReplayFingerprint } from "./customerDataRequestFingerprint.js";

export const CUSTOMER_MANAGED_PROOF_SCHEMA = "customer-managed-input-proof-v1";
export const CHART_INPUT_FIELDS = Object.freeze(["assessment", "records", "customFields", "memo", "annotationsByView"]);
export const CARE_INPUT_FIELDS = Object.freeze(["specialNote", "beforeNote", "responseLevel", "responseTags", "responseNote", "nextVisitNote", "beforeAfterNote", "assessmentType"]);
export const INTAKE_HEALTH_FIELDS = Object.freeze(["concerns", "goals", "allergy", "pressure", "heat", "aroma", "preferredCare", "dislikedCare", "sectionNotes", "specialNote", "customAnswers", "consultationSnapshot"]);
export const RETURN_INPUT_FIELDS = Object.freeze(["priorityCare", "precautions", "recommendation", "overrideReasonCode", "overrideReasonNote"]);

const own = (value, key) => value && Object.hasOwn(value, key);
const fingerprint = record => typeof record?.requestFingerprint === "string"
  ? customerDataRequestReplayFingerprint(record.requestFingerprint) : null;
const pathValue = (value, path) => path.reduce((parent, key) => parent?.[key], value);

async function source(record, fields, extra = {}) {
  const values = [];
  for (const [inputPath, recordPath, normalization = "identity"] of fields) {
    const value = pathValue(record, recordPath);
    if (value !== undefined) values.push({ path: inputPath, valueHash: await stableHash(value), normalization });
  }
  return { recordId: record.id, recordHash: await stableHash(record), visitId: record.visitId ?? null, revision: record.revision ?? 0,
    updatedAt: record.updatedAt ?? null, deviceId: record.deviceId ?? null,
    actorId: record.lastEditedByStaffId ?? record.actorId ?? record.createdByStaffId ?? null,
    intentId: record.intentId ?? null, replayFingerprint: fingerprint(record), fields: values, ...extra };
}

// Called only after the PC matched every selected target hash and before it
// removes the selected source. No health text, forms or chart blocks are copied
// into this evidence. Missing evidence on older receipts is never synthesized.
export async function createCustomerManagedInputProof({ request, workspacePayload, processedTargets }) {
  const selections = [];
  for (const target of processedTargets) {
    const record = target.storeName === "customers" ? workspacePayload.customer
      : workspacePayload[target.storeName]?.find(row => row.id === target.recordId);
    if (!record || (record.customerId ?? record.id) !== request.customerId
      || (record.storeId ?? workspacePayload.storeId) !== request.storeId) continue;
    let sources = [];
    if (target.storeName === "chartSessions" && !target.field) {
      const fields = CHART_INPUT_FIELDS.map(field => [[field], field === "assessment" ? [field] : ["payload", field]]);
      if (record.payload?.document) {
        fields.push([["document", "blocks"], ["payload", "document", "blocks"]]);
        fields.push([["document", "originals"], ["payload", "document", "originals"]]);
      }
      sources = [await source(record, fields, { kind: "chart", document: !!record.payload?.document,
        ...(record.payload?.document ? { contentHash: await stableHash({ blocks: record.payload.document.blocks,
          drawings: record.payload.annotationsByView ?? {} }) } : {}) })];
      // A dated chart keeps earlier confirmed blocks with their original
      // revision, editor and timestamp. Match those exact historical inputs as
      // well; a current record ID alone never proves an old native payload.
      for (const previous of record.payload?.document?.originals ?? []) {
        if (!Number.isSafeInteger(previous.revision) || !previous.editorId || !previous.at) continue;
        sources.push(await source({ id: record.id, visitId: record.visitId, revision: previous.revision,
          updatedAt: previous.at, lastEditedByStaffId: previous.editorId,
          payload: { document: { blocks: previous.blocks }, annotationsByView: previous.annotationsByView } },
        [[["document", "blocks"], ["payload", "document", "blocks"]], [["annotationsByView"], ["payload", "annotationsByView"]]],
        { kind: "chart", document: true, confirmedHistory: true,
          contentHash: await stableHash({ blocks: previous.blocks, drawings: previous.annotationsByView ?? {} }) }));
      }
    } else if (target.storeName === "careRecords" && !target.field) {
      const fields = CARE_INPUT_FIELDS.map(field => [[field], [field]]);
      for (let index = 0; index < (record.voiceSummaryRefs ?? []).length; index++) {
        const ref = record.voiceSummaryRefs[index];
        if (typeof ref.text !== "string") continue;
        fields.push([["voiceSummaryRefs", index, "text"], ["voiceSummaryRefs", index, "text"]]);
        sources.push(await source(record, [[["text"], ["voiceSummaryRefs", index, "text"]]],
          { kind: "voice-summary", referenceHash: await stableHash(ref) }));
      }
      sources.unshift(await source(record, fields, { kind: "care",
        ...(record.voiceSummaryRefs?.length ? { voiceRefsHash: await stableHash(record.voiceSummaryRefs) } : {}) }));
    } else if (target.storeName === "customers" && ["residenceRegion", "workRegion"].includes(target.field)
      && typeof record[target.field]?.code === "string") {
      sources = [await source(record, [[[target.field], [target.field, "code"]]], { kind: "customer-regions" })];
    } else if (target.storeName === "intakes" && customerGeneralInformationTargetField(target.storeName, target.field) && record.form) {
      const field = customerGeneralInformationTargetField(target.storeName, target.field);
      sources = [await source(record, customerGeneralInformationPaths(target.storeName, target.field, record)
        .map(path => [path.slice(1), path, path.length === 2 && ["birth", "phone"].includes(field) ? "digits" : "identity"]),
        { kind: "intake", formHash: await stableHash(record.form) })];
    } else if (target.storeName === "intakes" && !target.field && record.form) {
      sources = [await source(record, INTAKE_HEALTH_FIELDS.map(field => [[field], ["form", field]]),
        { kind: "intake", formHash: await stableHash(record.form) })];
    } else if (target.storeName === "visits" && !target.field) {
      sources = [await source(record, [[["goals"], ["goals"]], [["concerns"], ["concerns"]], [["specialNote"], ["memo"]]],
        { kind: "intake", actorId: record.responsibleStaffId ?? null })];
    } else if (target.storeName === "sharedNotes" && target.field === "text") {
      const copies = [record, ...(workspacePayload.sharedNoteEvents ?? []).filter(event => event.noteId === record.id)];
      for (const copy of copies) {
        const field = own(copy, "textSnapshot") ? "textSnapshot" : "text";
        if (typeof copy[field] !== "string" || !fingerprint(copy)) continue;
        sources.push(await source(copy, [[["text"], [field], "trim"]], { kind: "shared-note", recordId: record.id }));
      }
    } else if (target.storeName === "returnCheckIns" && !target.field && fingerprint(record)) {
      sources = [await source(record, RETURN_INPUT_FIELDS.map(field => [[field], [field], "return-field"]), { kind: "return-checkin" })];
    } else if (target.storeName === "careEpisodes" && ["goals", "bodyAreas"].includes(target.field)) {
      const inputField = target.field === "goals" ? "goalIds" : "bodyAreaIds";
      for (const event of workspacePayload.careEpisodeEvents ?? []) {
        if (event.episodeId !== record.id || event.type !== "start" || !fingerprint(event)) continue;
        sources.push(await source(record, [[["priorityCare", inputField], [target.field], "string-list"]],
          { kind: "return-cycle", intentId: event.intentId, replayFingerprint: fingerprint(event) }));
      }
    }
    if (sources.length) selections.push({ storeName: target.storeName, recordId: target.recordId,
      field: target.field ?? null, targetHash: target.hash, sources });
  }
  return { schema: CUSTOMER_MANAGED_PROOF_SCHEMA, requestId: request.requestId, requestHash: request.requestHash,
    targetHash: request.targetHash, storeId: request.storeId, customerId: request.customerId, selections };
}
