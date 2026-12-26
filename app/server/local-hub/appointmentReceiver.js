import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { defaultAppointmentSettings, normalizeAppointmentSettings, prepareAppointmentChange } from "../../src/domain/localAppointments.js";
import { appointmentOperationIds, appointmentOperationTouchesSettings, validateAppointmentBaseline } from "../../src/domain/appointmentMigration.js";
import { prepareAppointmentLegacyResolution, prepareAppointmentResolution } from "../../src/domain/appointmentResolution.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const validId = value => typeof value === "string" && /^[a-zA-Z0-9_:.-]{1,160}$/.test(value);

// New local-calendar contract; deliberately separate from the retired Naver /
// suite workroom paths. Host supplies authenticated historical author checks and
// its trusted current customer/program catalog. No browser authorizer fallback.
export function createAppointmentReceiver({ repository, authorize, readCatalog }) {
  if (!repository || typeof authorize !== "function" || typeof readCatalog !== "function") throw new TypeError("APPOINTMENT_AUTHORITY_REQUIRED");
  return async function exchange(request, evidence) {
    if (!validId(request.storeId) || !Number.isSafeInteger(request.cursor) || request.cursor < 0 || !Array.isArray(request.operations) || request.operations.length > 100) fail("INVALID_APPOINTMENT_REQUEST");
    const reader = await authorize(evidence, null, request.storeId);
    if (!reader?.authenticated || reader.storeId !== request.storeId) fail("APPOINTMENT_AUTH_REQUIRED");
    const authors = [];
    for (const op of request.operations) {
      if (op?.schema !== "BC-APPOINTMENT-1" || !validId(op.id) || !validId(op.deviceId) || op.storeId !== request.storeId || !["appointment", "settings", "baseline", "review", "legacy"].includes(op.kind) || !Array.isArray(op.generatedIds) || op.generatedIds.some(id => !validId(id)) || !Number.isFinite(Date.parse(op.authoredAt))) fail("INVALID_APPOINTMENT_ORIGINAL");
      const author = await authorize(evidence, op, request.storeId);
      if (!author?.authenticated || author.storeId !== op.storeId || author.deviceId !== op.deviceId || author.actor?.id !== op.author?.id || author.actor?.role !== op.author?.role) fail("APPOINTMENT_AUTHOR_REQUIRED");
      if (op.kind === "baseline" && (!["windows", "pc"].includes(author.platform) || !["director", "hq"].includes(author.actor.role))) fail("APPOINTMENT_MANAGER_REQUIRED");
      if (op.kind === "legacy" && !["director", "hq"].includes(author.actor.role)) fail("APPOINTMENT_MANAGER_REQUIRED");
      authors.push({ ...author.actor, authenticated: true, storeId: op.storeId, displayName: op.author.displayName });
    }
    const catalog = await readCatalog(request.storeId);
    // Customer/program originals travel in a separate authenticated stream.
    // A booking can arrive first (especially from the Android background
    // queue). Do not permanently classify that ordering as a booking conflict.
    // Known deleted/hidden references still go through normal review below.
    const knownCustomers = new Set(catalog.knownCustomerIds ?? catalog.customers.map(c => c.id));
    const knownPrograms = new Set(catalog.knownProgramIds ?? catalog.programs.map(p => p.id));
    for (const op of request.operations) if (op.kind === "appointment" && op.input?.action !== "cancel") {
      if (typeof op.input?.customerId === "string" && !knownCustomers.has(op.input.customerId)
        || Array.isArray(op.input?.segments) && op.input.segments.some(part => typeof part.programId === "string" && !knownPrograms.has(part.programId))) {
        fail("APPOINTMENT_DEPENDENCY_PENDING");
      }
    }
    await authorize(evidence, null, request.storeId);
    let response;
    repository.mutate(`appointments:${request.storeId}`, previous => {
      const state = previous ?? { id: `appointments:${request.storeId}`, kind: "appointments", storeId: request.storeId, revision: 0, records: [], settings: defaultAppointmentSettings(request.storeId), decisions: [] };
      if (request.cursor > state.revision) fail("APPOINTMENT_CURSOR_AHEAD");
      const decisions = [];
      request.operations.forEach((op, index) => {
        const existing = state.decisions.find(d => d.id === op.id);
        if (existing) { if (!equal(existing.original, op)) fail("APPOINTMENT_ID_REUSED"); decisions.push(existing); if (["baseline", "review"].includes(op.kind)) decisions.push(...state.decisions.filter(d => d.adoptionId === op.id || d.resolvedBy === op.id)); return; }
        let decision;
        try {
          let result;
          if (op.kind === "review") {
            if (!state.initialized || op.input.cursor !== state.revision || op.input.confirmed !== true || !String(op.input.reason ?? "").trim() || !Array.isArray(op.input.sources) || !op.input.sources.length) fail("APPOINTMENT_REVIEW_STALE");
            const originals = op.input.sources;
            if (new Set(originals.map(s => s.id)).size !== originals.length || originals.some(s => s.deviceId !== op.deviceId || !state.decisions.some(d => d.id === s.id && d.state === "review" && equal(d.original, s)))) fail("APPOINTMENT_REVIEW_STALE");
            if (originals.some(appointmentOperationTouchesSettings) && !["hq", "director"].includes(authors[index].role)) fail("APPOINTMENT_MANAGER_REQUIRED");
            const ids = new Set(originals.flatMap(appointmentOperationIds)), records = state.records.filter(r => ids.has(r.id));
            if (!equal(op.input.records, records) || !equal(op.input.settings, state.settings)) fail("APPOINTMENT_REVIEW_STALE");
            if (op.input.mode === "edit") {
              if (!Array.isArray(op.input.localRecords) || op.input.localRecords.some(r => !ids.has(r.id) || r.storeId !== op.storeId)) fail("INVALID_APPOINTMENT_ORIGINAL");
              let generated = 0;
              result = prepareAppointmentResolution({ sources: originals, changes: op.input.changes, records: state.records, settings: state.settings,
                customers: catalog.customers.filter(c => c.storeId === op.storeId), programs: catalog.programs.filter(p => p.storeId === op.storeId),
                actor: authors[index], now: op.authoredAt, eventId: op.id, reason: op.input.reason, before: op.input.localRecords,
                makeId: () => { const id = op.generatedIds[generated++]; if (!id) fail("INVALID_APPOINTMENT_ORIGINAL"); return id; } });
              if (generated !== op.generatedIds.length || !equal(result, op.original)) fail("APPOINTMENT_ORIGINAL_DIFFERENT");
            } else {
              if (!equal(op.original.records, records) || !equal(op.original.localOnlyIds, [...ids].filter(id => !records.some(r => r.id === id)))) fail("APPOINTMENT_REVIEW_STALE");
              result = op.original;
            }
            // Only after all replacement edits and overlap checks succeed may
            // the former review decisions be linked to their new resolution.
            for (const source of originals) {
              const old = state.decisions.find(d => d.id === source.id);
              const resolved = { ...old, state: "resolved", previousDecision: old, resolvedBy: op.id, cursor: ++state.revision };
              state.decisions = state.decisions.map(d => d.id === source.id ? resolved : d); decisions.push(resolved);
            }
            if (op.input.mode === "edit") state.records = [...state.records.filter(r => !result.records.some(n => n.id === r.id)), ...result.records];
          } else if (op.kind === "legacy") {
            if (!state.initialized || op.input.cursor !== state.revision || !equal(op.input.settings, state.settings)
              || !Array.isArray(op.input.originals) || !Array.isArray(op.input.sourceEvents)
              || op.input.sourceEvents.some(e => e.storeId !== op.storeId || !e.id || !Array.isArray(e.before) || !Array.isArray(e.after))) fail("APPOINTMENT_REVIEW_STALE");
            const ids = new Set(op.input.originals.map(r => r.id));
            if (!equal(op.input.records, state.records.filter(r => ids.has(r.id)))) fail("APPOINTMENT_REVIEW_STALE");
            let generated = 0;
            result = prepareAppointmentLegacyResolution({ input: op.input, records: state.records, settings: state.settings,
              customers: catalog.customers.filter(c => c.storeId === op.storeId), programs: catalog.programs.filter(p => p.storeId === op.storeId),
              actor: authors[index], now: op.authoredAt, eventId: op.id,
              makeId: () => { const id = op.generatedIds[generated++]; if (!id) fail("INVALID_APPOINTMENT_ORIGINAL"); return id; } });
            if (generated !== op.generatedIds.length) fail("INVALID_APPOINTMENT_ORIGINAL");
          } else if (op.kind === "baseline") {
            if (state.initialized || state.records.length || op.input.cursor !== state.revision || op.input.confirmed !== true || !String(op.input.reason ?? "").trim()) fail("APPOINTMENT_BASELINE_STALE");
            const snapshot = validateAppointmentBaseline(op.input.snapshot, op.storeId);
            if (!equal(snapshot.settings, op.original.settings) || !equal(snapshot.records, op.original.records) || op.original.event?.id !== op.id
              || !Array.isArray(op.input.covered) || op.input.covered.length > 10000) fail("INVALID_APPOINTMENT_ORIGINAL");
            if (snapshot.records.some(r => !catalog.customers.some(c => c.id === r.customerId && c.storeId === op.storeId))) fail("APPOINTMENT_CUSTOMERS_REQUIRED");
            const coveredIds = new Set();
            for (const covered of op.input.covered) {
              if (!validId(covered.id) || covered.id === op.id || coveredIds.has(covered.id) || covered.storeId !== op.storeId || covered.deviceId !== op.deviceId || covered.schema !== "BC-APPOINTMENT-1") fail("INVALID_APPOINTMENT_ORIGINAL");
              coveredIds.add(covered.id);
              const old = state.decisions.find(d => d.id === covered.id);
              if (old && !equal(old.original, covered)) fail("APPOINTMENT_ID_REUSED");
            }
            state.records = structuredClone(snapshot.records); state.settings = structuredClone(snapshot.settings); state.initialized = true;
            state.baseline = { id: op.id, original: op, sourceEvents: snapshot.events };
            for (const covered of op.input.covered) {
              const old = state.decisions.find(d => d.id === covered.id);
              // Explicit migration receipt: original decisions remain as evidence.
              const receipt = { id: covered.id, state: "acknowledged", original: covered, adoptionId: op.id,
                disposition: "included_in_reviewed_pc_baseline", previousDecision: old ?? null, cursor: ++state.revision };
              state.decisions = [...state.decisions.filter(d => d.id !== covered.id), receipt]; decisions.push(receipt);
            }
            result = op.original;
          } else if (op.kind === "settings") {
            if (!["director", "hq"].includes(authors[index].role)) fail("APPOINTMENT_MANAGER_REQUIRED");
            const settings = normalizeAppointmentSettings(op.input, state.settings);
            result = { settings, records: [], event: { id: op.id, storeId: op.storeId, action: "settings", actorId: op.author.id, actorName: op.author.displayName,
              occurredAt: op.authoredAt, before: [state.settings], after: [settings] } };
          } else {
            let generated = 0;
            result = prepareAppointmentChange({ input: op.input, settings: state.settings, records: state.records,
              customers: catalog.customers.filter(c => c.storeId === op.storeId), programs: catalog.programs.filter(p => p.storeId === op.storeId), actor: authors[index], now: op.authoredAt,
              makeId: () => { const id = op.generatedIds[generated++]; if (!id) fail("INVALID_APPOINTMENT_ORIGINAL"); return id; } });
            if (generated !== op.generatedIds.length) fail("INVALID_APPOINTMENT_ORIGINAL");
          }
          if (!equal(result, op.original)) fail("APPOINTMENT_ORIGINAL_DIFFERENT");
          if (op.kind === "settings") state.settings = { ...result.settings, updatedAt: op.authoredAt, updatedBy: op.author.id };
          else if (!["baseline", "review"].includes(op.kind)) state.records = [...state.records.filter(r => !result.records.some(n => n.id === r.id)), ...result.records];
          state.initialized = true;
          decision = { id: op.id, state: "acknowledged", original: op };
        } catch (error) {
          if (["INVALID_APPOINTMENT_ORIGINAL", "APPOINTMENT_MANAGER_REQUIRED"].includes(error.code)) throw error;
          decision = { id: op.id, state: "review", code: error.code ?? "APPOINTMENT_REVIEW", original: op };
        }
        state.revision += 1; decision.cursor = state.revision; state.decisions.push(decision); decisions.push(decision);
      });
      response = { storeId: request.storeId, cursor: state.revision, initialized: state.initialized === true, settings: state.settings, records: state.records, decisions };
      return state;
    });
    return response;
  };
}
