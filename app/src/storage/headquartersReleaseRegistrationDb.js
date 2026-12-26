import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { businessBinding, businessOwnership, businessCacheId, businessRowVisible, requireBusinessBinding,
  requireBusinessRow, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { validateReleaseRegistrationRequest, validateReleaseRegistrationResponse, validateReleaseVerificationProof,
  releaseRegistrationExact as exact, releaseRegistrationHashValid as hashValid, releaseRegistrationError as fail } from "../domain/headquartersReleaseRegistration.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { directoryId } from "../domain/headquartersDirectory.js";

const kind = "release-registration";
const states = new Set(["prepare_pending", "prepared", "proof_ready", "submit_pending", "acknowledged", "rejected"]);
const terminalSubmit = new Set(["HQ_RELEASE_CHALLENGE_EXPIRED", "HQ_RELEASE_PROOF_INVALID", "HQ_RELEASE_VERIFICATION_MISMATCH", "HQ_RELEASE_ALREADY_REGISTERED"]);
const safeCodes = new Set([
  ...terminalSubmit, "HQ_ID_REUSED", "HQ_FORBIDDEN", "HQ_AUTH_FORBIDDEN", "HQ_AUTH_LOGIN_REQUIRED", "HQ_DIRECTORY_LOGIN_REQUIRED",
  "HQ_AUTHORITY_REVIEW_CHANGED", "HQ_BUSINESS_SCOPE_CHANGED", "HQ_CONNECTION_FAILED", "HQ_PC_REQUEST_HOST_CHANGED",
  "HQ_RELEASE_REGISTRATION_CONFIGURATION_REQUIRED", "HQ_RELEASE_PRODUCER_UNTRUSTED", "HQ_RELEASE_CHALLENGE_NOT_FOUND",
  "HQ_RELEASE_CHALLENGE_CONSUMED", "HQ_RELEASE_CLOCK_INVALID", "HQ_RELEASE_REGISTRATION_INVALID", "HQ_RELEASE_REGISTRATION_TOO_LARGE",
  "HQ_RELEASE_REGISTRATION_RECORD_INVALID", "HQ_RELEASE_REGISTRATION_RESPONSE_INVALID", "HQ_RELEASE_EVIDENCE_INVALID",
  "HQ_RELEASE_JOB_CONFIGURATION_REQUIRED", "HQ_RELEASE_JOB_CONFIGURATION_INVALID", "HQ_RELEASE_JOB_CONFIGURATION_CHANGED",
  "HQ_RELEASE_JOB_SCOPE_CHANGED", "HQ_RELEASE_JOB_CHALLENGE_CHANGED", "HQ_RELEASE_JOB_RESPONSE_CHANGED",
  "HQ_RELEASE_JOB_NOT_FOUND", "HQ_RELEASE_JOB_NOT_COMPLETED", "HQ_RELEASE_JOB_WORKER_UNAVAILABLE",
  "HQ_RELEASE_JOB_CANDIDATE_INVALID", "HQ_RELEASE_JOB_CANDIDATE_REQUIRED",
]);
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const key = (context, operationId) => businessCacheId(kind, context, operationId);
const invalid = () => fail("HQ_RELEASE_REGISTRATION_RECORD_INVALID");
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const verificationStates = new Set(["not_started", "start_pending", "prepared", "running", "completed", "failed", "unknown", "interrupted"]);
const jobCode = value => typeof value === "string" && /^HQ_[A-Z_]{1,100}$/u.test(value);

function candidateValid(value) {
  const product = value?.product;
  return exact(value, ["candidateId", "name", "producerId", "profileId", "product"])
    && ["candidateId", "producerId", "profileId"].every(field => directoryId(value[field]))
    && typeof value.name === "string" && value.name.trim() === value.name && value.name.length > 0 && value.name.length <= 200
    && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value.name)
    && exact(product, ["id", "edition", "platform", "version"]) && ["windows", "android"].includes(product.platform)
    && ["store", "headquarters"].includes(product.edition)
    && (product.platform !== "android" || product.edition === "store")
    && product.id === (product.edition === "store" ? "bodyconditioner-charting-demo" : "bodyconditioner-headquarters")
    && typeof product.version === "string" && product.version.length > 0 && product.version.length <= 160
    && product.version.trim() === product.version && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(product.version);
}

function checkVerification(row) {
  if (!Object.hasOwn(row, "verification")) return; // Preserve earlier registration rows verbatim.
  const value = row.verification, request = row.prepareRequest, challenge = row.prepareResult?.challenge;
  if (!exact(value, ["candidate", "challengeHash", "jobId", "state", "code"]) || !candidateValid(value.candidate)
    || value.candidate.profileId !== request.profileId || value.candidate.producerId !== request.producerId
    || !verificationStates.has(value.state) || value.code !== null && !jobCode(value.code)
    || value.jobId !== null && !hashValid(value.jobId)) invalid();
  if (challenge && (!same(value.candidate.product, challenge.profile.product)
    || value.candidate.profileId !== challenge.profile.profileId || value.candidate.producerId !== challenge.producerId)) invalid();
  if (value.state === "not_started") {
    if (value.challengeHash !== null || value.jobId !== null || value.code !== null) invalid();
  } else if (!challenge || !hashValid(value.challengeHash)) invalid();
  if (value.state === "start_pending" && value.jobId !== null
    || !["not_started", "start_pending"].includes(value.state) && value.jobId === null
    || value.state === "completed" && value.code !== null) invalid();
}

function access(context, request = null) {
  assertBusinessActor(context);
  if (getStaffWorkRole(context.actor) !== "hq") fail("HQ_FORBIDDEN");
  if (!businessBinding(context)) fail("HQ_RELEASE_REGISTRATION_CENTRAL_REQUIRED");
  if (context.centralBusiness.role !== "hq") fail("HQ_FORBIDDEN");
  if (request) {
    validateReleaseRegistrationRequest(request);
    if (!context.centralBusiness.storeIds.includes(request.storeId)) fail("HQ_FORBIDDEN");
  }
}
const actorSnapshot = context => ({ accountId: businessBinding(context).accountId,
  localStaffId: businessBinding(context).accountId, role: "hq", capacity: "headquarters" });
async function current(context, promise) {
  try { return await promise; } finally { access(context); }
}
async function run(db, context, mode, work) {
  access(context);
  const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try {
    const result = await current(context, work(tx.objectStore(S.businessOperations)));
    await current(context, done); return result;
  } catch (error) {
    try { tx.abort(); } catch {}
    await current(context, done.catch(() => {})); throw error;
  }
}
async function digest(value, context) {
  const bytes = new TextEncoder().encode(canonicalizeJson(value));
  const hash = await current(context, globalThis.crypto.subtle.digest("SHA-256", bytes));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function checkChallenge(request, result, context) {
  validateReleaseRegistrationResponse(request, result);
  const c = result.challenge, actor = actorSnapshot(context);
  if (c.organizationId !== businessBinding(context).organizationId || c.accountId !== actor.accountId || c.localStaffId !== actor.localStaffId)
    fail("HQ_BUSINESS_SCOPE_CHANGED");
  // The authenticated central response supplies PC/audience identity. The
  // browser neither invents it nor substitutes a local device ID for it.
  return result;
}
function assertRow(row, context) {
  if (!row || row.kind !== kind) fail("HQ_RELEASE_REGISTRATION_NOT_FOUND");
  requireBusinessRow(row, context); access(context, row.prepareRequest);
  if (!exact(row, ["id", "kind", "storeId", "targetStoreId", "businessBinding", "businessActorId", "actorSnapshot", "prepareRequest",
    "prepareResult", "submitRequest", "proofHash", "state", "result", "createdAt", "updatedAt", ...(Object.hasOwn(row, "code") ? ["code"] : []),
    ...(Object.hasOwn(row, "verification") ? ["verification"] : [])])
    || row.prepareRequest.action !== "release.registration.prepare" || row.id !== key(context, row.prepareRequest.operationId)
    || row.storeId !== context.actor.storeId || row.targetStoreId !== row.prepareRequest.storeId || !same(row.actorSnapshot, actorSnapshot(context))
    || !states.has(row.state) || !stamp(row.createdAt) || !stamp(row.updatedAt)
    || row.code !== undefined && !safeCodes.has(row.code) && row.code !== "HQ_RELEASE_REGISTRATION_RETRY_REQUIRED") invalid();
  if (row.prepareResult !== null) checkChallenge(row.prepareRequest, row.prepareResult, context);
  checkVerification(row);
  if (row.submitRequest !== null) {
    validateReleaseRegistrationRequest(row.submitRequest);
    const { storeId, operationId, releaseId } = row.prepareRequest;
    if (!row.prepareResult || !hashValid(row.proofHash) || !same(row.submitRequest, {
      action: "release.registration.submit", storeId, operationId, releaseId, proof: row.submitRequest.proof,
    }) || !same(row.submitRequest.proof.payload.challenge, row.prepareResult.challenge)) invalid();
  } else if (row.proofHash !== null) invalid();
  if (row.result !== null) {
    if (!row.submitRequest || row.state !== "acknowledged") invalid();
    validateReleaseRegistrationResponse(row.submitRequest, row.result);
    if (row.result.receipt.attestation.proofHash !== row.proofHash) invalid();
  }
  if (row.state === "prepare_pending" && (row.prepareResult !== null || row.submitRequest !== null)
    || row.state === "prepared" && (!row.prepareResult || row.submitRequest !== null)
    || ["proof_ready", "submit_pending", "acknowledged"].includes(row.state) && !row.submitRequest
    || row.state === "acknowledged" && !row.result || row.state === "rejected" && !row.code) invalid();
  return row;
}
async function checkProof(proof, challenge, context) {
  validateReleaseVerificationProof(proof);
  const p = proof.payload, checkedAt = Date.parse(p.evidence.checkedAt);
  if (!same(p.challenge, challenge) || p.issuedAt < challenge.issuedAt || p.issuedAt >= challenge.expiresAt
    || checkedAt < challenge.issuedAt || checkedAt > p.issuedAt) fail("HQ_RELEASE_PROOF_INVALID");
  if (await current(context, digest(p.evidence, context)) !== p.evidenceHash) fail("HQ_RELEASE_PROOF_INVALID");
  return digest(proof, context);
}
async function checkedRow(row, context) {
  assertRow(row, context);
  if (row.verification?.challengeHash && await digest(row.prepareResult.challenge, context) !== row.verification.challengeHash) invalid();
  if (row.submitRequest && await current(context, checkProof(row.submitRequest.proof, row.prepareResult.challenge, context)) !== row.proofHash) invalid();
  return row;
}
async function loadRow(db, id, context) {
  if (typeof id !== "string") fail("HQ_RELEASE_REGISTRATION_INVALID");
  const row = await current(context, run(db, context, "readonly", store => current(context, requestToPromise(store.get(id)))));
  return checkedRow(row, context);
}
async function changeRow(db, row, context, update) {
  return run(db, context, "readwrite", async store => {
    const saved = assertRow(await current(context, requestToPromise(store.get(row.id))), context);
    if (!same(saved.prepareRequest, row.prepareRequest) || !same(saved.actorSnapshot, row.actorSnapshot)
      || row.prepareResult && !same(saved.prepareResult, row.prepareResult)
      || row.verification && (!same(saved.verification?.candidate, row.verification.candidate)
        || row.verification.challengeHash && saved.verification?.challengeHash !== row.verification.challengeHash
        || row.verification.jobId && saved.verification?.jobId !== row.verification.jobId)
      || row.submitRequest && (!same(saved.submitRequest, row.submitRequest) || saved.proofHash !== row.proofHash)) fail("HQ_ID_REUSED");
    const patch = update(saved);
    if (!patch) return saved;
    const next = { ...saved, ...patch, updatedAt: new Date().toISOString() };
    if (!Object.hasOwn(patch, "code")) delete next.code;
    assertRow(next, context); context.assertCurrent?.(); store.put(next); return next;
  });
}
function body(request, response, context) {
  // businessSession also checks this envelope; requiring it here prevents a
  // bare renderer-supplied JSON value from masquerading as a central response.
  validateBusinessScope(response?.scope, context, request.storeId);
  const { scope, ...value } = response; return structuredClone(value);
}
async function recordFailure(db, row, context, error, terminal = false) {
  access(context); requireBusinessBinding(row.businessBinding, context);
  const code = safeCodes.has(error?.code) ? error.code : "HQ_RELEASE_REGISTRATION_RETRY_REQUIRED";
  const saved = await current(context, changeRow(db, row, context, latest => {
    if (["acknowledged", "rejected"].includes(latest.state) || latest.state !== row.state) return null;
    return { code, ...(terminal ? { state: "rejected" } : {}) };
  }));
  if (saved.state === "acknowledged") return saved;
  fail(code);
}

export async function loadReleaseRegistrations(db, context) {
  assertBusinessActor(context);
  if (getStaffWorkRole(context.actor) !== "hq") fail("HQ_FORBIDDEN");
  if (!businessBinding(context)) return { available: false, binding: null, role: null, stores: [], registrations: [] };
  const rows = await current(context, run(db, context, "readonly", store => current(context,
    requestToPromise(store.index("storeId").getAll(context.actor.storeId)))));
  const registrations = [];
  for (const row of rows.filter(row => row.kind === kind && businessRowVisible(row, context)))
    registrations.push(await current(context, checkedRow(row, context)));
  return { available: true, binding: structuredClone(businessBinding(context)), role: "hq",
    stores: structuredClone(context.centralBusiness.stores), registrations };
}

export async function loadReleaseVerificationCandidates(input, context, verification) {
  if (!exact(input, ["binding", "storeId"]) || !directoryId(input.storeId)) fail();
  requireBusinessBinding(input.binding, context); access(context);
  if (!context.centralBusiness.storeIds.includes(input.storeId)) fail("HQ_FORBIDDEN");
  const result = structuredClone(await current(context, verification.candidates({ centralStoreId: input.storeId })));
  if (!exact(result, ["items"]) || !Array.isArray(result.items) || !result.items.every(candidateValid)
    || new Set(result.items.map(item => item.candidateId)).size !== result.items.length) fail("HQ_RELEASE_JOB_RESPONSE_CHANGED");
  return result;
}

export async function prepareReleaseRegistration(db, input, context, exchange) {
  const hasCandidate = Object.hasOwn(input ?? {}, "candidate");
  if (!exact(input, ["binding", "request", ...(hasCandidate ? ["candidate"] : [])]) || hasCandidate && !candidateValid(input.candidate)) fail();
  requireBusinessBinding(input.binding, context);
  const request = structuredClone(input.request); access(context, request);
  if (request.action !== "release.registration.prepare") fail();
  const candidate = hasCandidate ? structuredClone(input.candidate) : null;
  if (candidate && (candidate.producerId !== request.producerId || candidate.profileId !== request.profileId)) fail();
  const row = await current(context, run(db, context, "readwrite", async store => {
    const id = key(context, request.operationId), old = await current(context, requestToPromise(store.get(id)));
    if (old) {
      assertRow(old, context);
      if (!same(old.prepareRequest, request) || candidate && !same(old.verification?.candidate, candidate)) fail("HQ_ID_REUSED"); return old;
    }
    const at = new Date().toISOString(), next = { id, kind, storeId: context.actor.storeId, targetStoreId: request.storeId,
      ...businessOwnership(context), actorSnapshot: actorSnapshot(context), prepareRequest: request, prepareResult: null,
      submitRequest: null, proofHash: null, state: "prepare_pending", result: null, createdAt: at, updatedAt: at,
      ...(candidate ? { verification: { candidate, challengeHash: null, jobId: null, state: "not_started", code: null } } : {}) };
    assertRow(next, context); context.assertCurrent?.(); store.add(next); return next;
  }));
  await current(context, checkedRow(row, context));
  if (row.state !== "prepare_pending") return row;
  let response;
  try { response = await current(context, exchange(structuredClone(row.prepareRequest))); }
  catch (error) { return recordFailure(db, row, context, error, error?.code === "HQ_RELEASE_ALREADY_REGISTERED"); }
  try {
    const result = checkChallenge(row.prepareRequest, body(row.prepareRequest, response, context), context);
    return await current(context, changeRow(db, row, context, saved => {
      if (saved.prepareResult && !same(saved.prepareResult, result)) fail("HQ_RELEASE_REGISTRATION_RESPONSE_INVALID");
      return saved.state === "prepare_pending" ? { state: "prepared", prepareResult: structuredClone(result) } : null;
    }));
  } catch (error) { return recordFailure(db, row, context, error); }
}

export async function stageReleaseRegistrationProof(db, input, context) {
  if (!exact(input, ["binding", "id", "proof"])) fail();
  requireBusinessBinding(input.binding, context); access(context);
  const proof = structuredClone(input.proof), row = await current(context, loadRow(db, input.id, context));
  if (!row.prepareResult) fail("HQ_RELEASE_REGISTRATION_PREPARATION_REQUIRED");
  const proofHash = await current(context, checkProof(proof, row.prepareResult.challenge, context));
  const { storeId, operationId, releaseId } = row.prepareRequest;
  const submitRequest = validateReleaseRegistrationRequest({ action: "release.registration.submit", storeId, operationId, releaseId, proof });
  // A managed producer result is retained for review/retry, not authenticated
  // by the browser. Only the central configured signer check can accept it.
  return changeRow(db, row, context, saved => {
    if (saved.submitRequest) {
      if (!same(saved.submitRequest, submitRequest) || saved.proofHash !== proofHash) fail("HQ_ID_REUSED"); return null;
    }
    if (saved.state !== "prepared") fail("HQ_RELEASE_REGISTRATION_PREPARATION_REQUIRED");
    return { state: "proof_ready", submitRequest: structuredClone(submitRequest), proofHash };
  });
}

// A selected managed candidate is committed before starting a worker. If its
// response is lost, start with the SAME candidate/challenge recovers that job;
// the native runner owns job IDs and never restarts an existing attempt.
export async function verifyReleaseRegistration(db, input, context, verification) {
  if (!exact(input, ["binding", "id"])) fail();
  requireBusinessBinding(input.binding, context); access(context);
  let row = await current(context, loadRow(db, input.id, context));
  if (["proof_ready", "submit_pending", "acknowledged", "rejected"].includes(row.state)) return row;
  if (row.state !== "prepared" || !row.prepareResult) fail("HQ_RELEASE_REGISTRATION_PREPARATION_REQUIRED");
  if (!row.verification) fail("HQ_RELEASE_JOB_CANDIDATE_REQUIRED");
  const challenge = structuredClone(row.prepareResult.challenge), challengeHash = await digest(challenge, context);
  row = await current(context, changeRow(db, row, context, saved => saved.verification.state === "not_started"
    ? { verification: { ...saved.verification, challengeHash, state: "start_pending" } } : null));
  try {
    if (row.state !== "prepared") return row;
    const jobId = row.verification.jobId;
    const status = structuredClone(await current(context, jobId
      ? verification.status({ jobId, challenge: structuredClone(challenge) })
      : verification.start({ candidateId: row.verification.candidate.candidateId, challenge: structuredClone(challenge) })));
    if (!exact(status, ["jobId", "challengeHash", "state", "code"]) || !hashValid(status.jobId)
      || status.challengeHash !== challengeHash || jobId !== null && status.jobId !== jobId
      || !["prepared", "running", "completed", "failed", "unknown", "interrupted"].includes(status.state)
      || (["failed", "unknown", "interrupted"].includes(status.state) ? !jobCode(status.code) : status.code !== null))
      fail("HQ_RELEASE_JOB_RESPONSE_CHANGED");
    row = await current(context, changeRow(db, row, context, saved => {
      if (saved.verification.jobId && saved.verification.jobId !== status.jobId) fail("HQ_RELEASE_JOB_RESPONSE_CHANGED");
      if (saved.state !== "prepared" || saved.verification.state === "completed") return null;
      return { verification: { ...saved.verification, ...status } };
    }));
    if (row.state !== "prepared" || row.verification.state !== "completed") return row;
    const result = structuredClone(await current(context, verification.result({ jobId: row.verification.jobId, challenge: structuredClone(challenge) })));
    if (!exact(result, ["jobId", "challengeHash", "proof", "proofHash"]) || result.jobId !== row.verification.jobId
      || result.challengeHash !== challengeHash || await checkProof(result.proof, challenge, context) !== result.proofHash)
      fail("HQ_RELEASE_JOB_RESPONSE_CHANGED");
    return await stageReleaseRegistrationProof(db, { ...input, proof: result.proof }, context);
  } catch (error) {
    return recordFailure(db, row, context, error);
  }
}

export async function settleReleaseRegistration(db, input, context, exchange) {
  if (!exact(input, ["binding", "id"])) fail();
  requireBusinessBinding(input.binding, context); access(context);
  let row = await current(context, loadRow(db, input.id, context));
  if (["acknowledged", "rejected"].includes(row.state)) return row;
  if (!["proof_ready", "submit_pending"].includes(row.state)) fail("HQ_RELEASE_REGISTRATION_PROOF_REQUIRED");
  row = await current(context, changeRow(db, row, context, saved => saved.state === "proof_ready" ? { state: "submit_pending" } : null));
  if (row.state !== "submit_pending") return row;
  let response;
  // Never gate exact replay on the local clock. An already consumed proof can
  // recover its original ACK after expiry; the server decides new consumption.
  try { response = await current(context, exchange(structuredClone(row.submitRequest))); }
  catch (error) { return recordFailure(db, row, context, error, terminalSubmit.has(error?.code)); }
  try {
    const result = body(row.submitRequest, response, context);
    validateReleaseRegistrationResponse(row.submitRequest, result);
    if (result.receipt.attestation.proofHash !== row.proofHash) fail("HQ_RELEASE_REGISTRATION_RESPONSE_INVALID");
    return await current(context, changeRow(db, row, context, saved => {
      if (saved.result && !same(saved.result, result)) fail("HQ_RELEASE_REGISTRATION_RESPONSE_INVALID");
      return saved.state === "submit_pending" ? { state: "acknowledged", result: structuredClone(result) } : null;
    }));
  } catch (error) { return recordFailure(db, row, context, error); }
}
