import { STORE_NAMES as S } from "../domain/clinic.js";
import { validateProgramCopyView } from '../domain/programCopyUsage.js';
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { DIRECTORY_SCHEMA, directoryId, directoryError as fail, validateDirectoryRequest } from "../domain/headquartersDirectory.js";
import { validateDirectoryRequestApproval, validateDirectoryChallenge } from "../domain/headquartersDirectorySource.js";
import { validateManagerPasswordInput } from "../domain/headquartersManagerPassword.js";
import { directoryCopyRetiredKey } from "../domain/employeeAccountCopies.js";
import { validateDirectorRecoveryEmailInput, validateDirectorRecoveryEmailResult } from "../domain/directorRecoveryEmailSettings.js";
import { validateOperatingSettingsResult, validateOperatingSettingsRecord } from "../domain/headquartersOperatingSettings.js";
import { validateStoreSubscriptionPricePolicyInput, validateStoreSubscriptionPricePolicyResult, validateStoreSubscriptionPricePolicyRecord } from "../domain/storeSubscriptionPricePolicy.js";
import { validateHeadquartersCustomerAccessInput, validateHeadquartersCustomerAccessResult } from "../domain/headquartersCustomerAccess.js";
import { validateAiCreditView } from "../domain/aiCreditView.js";
import { validateAdviceSummaryRow, validateAdviceSummaryView } from '../ai-advice/approvedSummaryContract.js';
import { validateSocialSignupManagementRequest, validateSocialSignupManagementResult } from '../domain/socialSignupRequests.js';
import { STORE_BUSINESS_VERIFICATION_SCHEMA, validateStoreBusinessVerificationInput, validateStoreBusinessVerificationResult } from '../domain/storeBusinessVerification.js';

import { validateWebsiteAdministrationRequest, validateWebsiteAdministrationResult } from '../domain/websiteAdministration.js';
export async function manageWebsiteAdministration(context, exchange, input) {
  const actor=assertBusinessActor(context); context.assertCurrent?.();
  if(actor.role!=='hq')fail('HQ_WEBSITE_ADMIN_FORBIDDEN');
  const request=structuredClone(validateWebsiteAdministrationRequest(input));
  const result=await exchange({action:'directory.websiteAdministration',storeId:actor.storeId,request});
  context.assertCurrent?.(); return validateWebsiteAdministrationResult(request,result);
}
export async function manageStoreBusinessVerification(context, exchange, { connection, ...input }) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  const request = structuredClone(validateStoreBusinessVerificationInput({ schema: STORE_BUSINESS_VERIFICATION_SCHEMA, ...input }));
  const result = await exchange({ action: 'directory.store.verification', storeId: actor.storeId,
    expectedDirectory: directoryBinding(connection), request });
  context.assertCurrent?.(); return validateStoreBusinessVerificationResult(result);
}

const writes = new Set(["directory.store.create", "directory.store.update", "directory.settings.update", "directory.subscription.price.update", "directory.customerAccess.update", "directory.account.create", "directory.account.update", "directory.pc.approve", "directory.pc.revoke", "directory.pc.renewal.approve", "directory.link.commit"]);
// Recovery decisions are transient, revision-bound approvals with server-held
// idempotent receipts; never enqueue an approval to be replayed unattended.
const reads = new Set(["directory.stores", "directory.settings.get", "directory.subscription.price.get", "directory.customerAccess.get", "directory.accounts", "directory.audit", "directory.pcs", "directory.pc.invite", "directory.pc.preview", "directory.pc.renewal.invite", "directory.pc.renewal.preview", "directory.pc.enrollment.pending", "directory.pc.enrollment.get", "directory.link.challenge", "directory.link.preview", "directory.link.get", "directory.recovery.list", "directory.recovery.decide", "directory.password.list", "directory.password.decide"]);
const unfinished = row => ["pending", "cancelling"].includes(row.state);
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export function directoryBinding(connection) {
  if (!connection?.authenticated || !connection.configured || !directoryId(connection.organizationId)
    || !directoryId(connection.account?.id) || !Number.isSafeInteger(connection.account.authorizationVersion)
    || connection.account.authorizationVersion < 1 || !/^[a-f0-9]{64}$/.test(connection.destinationId)) fail("HQ_DIRECTORY_LOGIN_REQUIRED");
  return { organizationId: connection.organizationId, accountId: connection.account.id,
    authorizationVersion: connection.account.authorizationVersion, destinationId: connection.destinationId };
}
const owns = (row, actor, binding) => row?.kind === "directory-request" && row.storeId === actor.storeId && row.actorId === actor.id
  && row.organizationId === binding.organizationId && row.accountId === binding.accountId && row.destinationId === binding.destinationId;
const previousOwner = (row, actor, binding) => row?.destinationId !== binding.destinationId
  && owns(row, actor, { ...binding, destinationId: row?.destinationId });
const requestKey = (actor, binding, operationId) => `hq-directory:${JSON.stringify([actor.storeId, actor.id, binding.organizationId, binding.accountId, binding.destinationId, operationId])}`;
async function assertCopyNotRetired(store, id) {
  if (await requestToPromise(store.get(directoryCopyRetiredKey(id)))) throw Object.assign(new Error("정리한 과거 계정 요청입니다. 다시 전송하지 않습니다. 새로운 변경은 새 요청으로 작성해주세요."), { code: "HQ_DIRECTORY_COPY_RETIRED" });
}
export async function authenticateDirectory(context, exchange, input) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  if (!input || !["login", "logout"].includes(input.mode)
    || Object.keys(input).sort().join() !== (input.mode === "login" ? "credentials,mode" : "mode")) fail("HQ_DIRECTORY_REQUEST_INVALID");
  // Deliberately no DB argument and no retry/cache/outbox path for secrets.
  const result = await exchange({ action: `directory.${input.mode}`, storeId: actor.storeId,
    ...(input.mode === "login" ? { credentials: input.credentials } : {}) });
  context.assertCurrent?.(); return result;
}
export async function manageDirectoryPassword(context, exchange, input) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  validateManagerPasswordInput(input);
  const request = structuredClone(input);
  try {
    const result = await exchange({ action: "directory.password", storeId: actor.storeId, request });
    context.assertCurrent?.(); return result;
  } finally { if (request.action === "complete") request.newPassword = ""; }
}
export async function manageDirectorRecoveryEmail(context, exchange, { connection, request: input }) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  if (actor.role !== "director" || connection?.account?.role !== "director") fail("HQ_PIN_RECOVERY_FORBIDDEN");
  const expectedDirectory = directoryBinding(connection), request = structuredClone(validateDirectorRecoveryEmailInput(input));
  try {
    // Secrets go directly to the currently authenticated PC, never to a DB or queue.
    const result = await exchange({ action: "directory.recovery.email", storeId: actor.storeId, expectedDirectory, request });
    context.assertCurrent?.(); return validateDirectorRecoveryEmailResult(request.action, result);
  } finally {
    if (request.action === "enroll") request.currentPassword = "";
    if (request.action === "confirm") request.code = "";
  }
}
export async function prepareDirectoryPc(context, exchange, input) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  const body = input?.resume === true ? { resume: true }
    : input?.jobId ? { jobId: input.jobId }
    : input?.bundle ? { bundle: input.bundle, displayName: input.displayName }
    : { invitation: input?.invitation, displayName: input?.displayName };
  const result = await exchange({ action: "directory.pc.prepare", storeId: actor.storeId, ...body });
  context.assertCurrent?.(); return result;
}
export async function issueDirectoryPcEnrollment(context, exchange, { connection, requestId, requestHash }) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  if (!directoryId(requestId) || !/^[a-f0-9]{64}$/.test(requestHash)) fail("HQ_DIRECTORY_REQUEST_INVALID");
  const result = await exchange({ action: "directory.pc.enrollment.issue", storeId: actor.storeId,
    expectedDirectory: directoryBinding(connection), requestId, requestHash });
  context.assertCurrent?.(); return result;
}
export async function prepareDirectorySource(context, exchange, input) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  if (!input || !["capture", "approve"].includes(input.mode)
    || Object.keys(input).sort().join() !== (input.mode === "capture" ? "challenge,mode" : "challenge,confirmed,expectedSourceHash,mode")) fail("HQ_DIRECTORY_REQUEST_INVALID");
  validateDirectoryChallenge(input.challenge);
  const { mode, ...fields } = input;
  const result = await exchange({ action: `directory.link.${mode}`, storeId: actor.storeId, ...fields });
  context.assertCurrent?.(); return result;
}
export async function reviewDirectoryAuthority(context, exchange, input) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  if (!input || !["preview", "apply"].includes(input.mode) || !directoryId(input.centralStoreId)
    || Object.keys(input).sort().join() !== (input.mode === "preview" ? "centralStoreId,connection,mode" : "centralStoreId,confirmed,connection,expectedPreviewHash,mode,operationId")) fail("HQ_DIRECTORY_REQUEST_INVALID");
  const { connection, mode, ...fields } = input;
  const result = await exchange({ action: `directory.authority.${mode}`, storeId: actor.storeId, expectedDirectory: directoryBinding(connection), ...fields });
  // A successful authority change can intentionally revoke this actor. The
  // durable native receipt, not the now-old auth grant, reports that outcome.
  if (mode !== "apply" || result?.applied !== true) context.assertCurrent?.();
  return result;
}
export async function enrollDirectoryStaff(context, exchange, input) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  if (!input || Object.keys(input).sort().join() !== "centralStoreId,connection,mode,request"
    || !directoryId(input.centralStoreId) || !["status", "approve", "complete", "cancel"].includes(input.mode)) fail("HQ_DIRECTORY_REQUEST_INVALID");
  // Secrets stay in memory only. This path intentionally has no DB argument.
  const { connection, ...fields } = input;
  const result = await exchange({ action: "directory.staff.pin", storeId: actor.storeId,
    expectedDirectory: directoryBinding(connection), ...fields });
  context.assertCurrent?.(); return result;
}
export async function manageSocialSignupRequests(context, exchange, { connection, ...input }) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  const request = validateSocialSignupManagementRequest(input);
  const result = await exchange({ action: 'directory.social.signupRequests', storeId: actor.storeId,
    expectedDirectory: directoryBinding(connection), request });
  context.assertCurrent?.(); return validateSocialSignupManagementResult(request, result);
}
async function run(db, mode, context, work) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  if (!db) fail("HQ_DIRECTORY_LOCAL_STORAGE_REQUIRED");
  const tx = db.transaction(S.businessOperations, mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx.objectStore(S.businessOperations), actor); context.assertCurrent?.(); await done; return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
async function exchangeRequest(context, exchange, connection, request, sourceApproval = null) {
  const actor = assertBusinessActor(context), expectedDirectory = directoryBinding(connection);
  validateDirectoryRequest(request);
  validateDirectoryRequestApproval(request, sourceApproval);
  if (request.organizationId !== expectedDirectory.organizationId) fail("HQ_DIRECTORY_SESSION_CHANGED");
  context.assertCurrent?.();
  const result = await exchange({ action: "directory.request", storeId: actor.storeId, expectedDirectory, request,
    ...(sourceApproval ? { sourceApproval } : {}) });
  context.assertCurrent?.(); return result;
}
export async function loadDirectoryWorkspace(db, context, exchange, { confirmedConnection = null, includeStores = true, includeRecoveryContact = false } = {}) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  if (includeRecoveryContact) {
    if (actor.role !== "director" || includeStores || confirmedConnection) fail("HQ_PIN_RECOVERY_FORBIDDEN");
    const connection = await exchange({ action: "directory.connection.status", storeId: actor.storeId, includeRecoveryContact: true });
    context.assertCurrent?.();
    if (connection?.authenticated) {
      directoryBinding(connection);
      if (connection.account.role !== "director") fail("HQ_PIN_RECOVERY_FORBIDDEN");
    }
    // An account setting never needs to enumerate pending store management jobs.
    return { connection, pending: [], previousPending: [] };
  }
  // The protected-login response already contains a verified current self read.
  // Reuse it only for this immediate local workspace load; every later read and
  // write still validates the live native/central session and exact account.
  const connection = confirmedConnection ?? await exchange({ action: "directory.connection.status", storeId: actor.storeId,
    ...(includeStores ? { includeStores: true } : {}) }); context.assertCurrent?.();
  if (!connection?.authenticated) return { connection, pending: [], previousPending: [] };
  const binding = directoryBinding(connection);
  const rows = await run(db, "readonly", context, async store => {
    const items = (await requestToPromise(store.index("storeId").getAll(actor.storeId))).filter(row => unfinished(row));
    for (const row of items.filter(row => owns(row, actor, binding) || previousOwner(row, actor, binding))) await assertCopyNotRetired(store, row.id);
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  });
  return { connection, pending: rows.filter(row => owns(row, actor, binding)), previousPending: rows.filter(row => previousOwner(row, actor, binding)) };
}
export async function readDirectoryPage(context, exchange, { connection, request, sourceApproval = null }) {
  // AI operations are online foreground exchanges, never offline mutation jobs.
  if (!reads.has(request?.action) && !["directory.aiCredits.status", "directory.aiCredits.report",
    "directory.aiCredits.execute", "directory.aiCredits.reconcile", "directory.aiCredits.cancel",
    "directory.programCopy.list", "directory.programCopy.get", "directory.programCopy.execute",
    "directory.adviceSummaries.list", "directory.adviceSummaries.publish"].includes(request?.action))
    fail("HQ_DIRECTORY_REQUEST_INVALID");
  const result = await exchangeRequest(context, exchange, connection, request, sourceApproval);
  if (request.action === 'directory.adviceSummaries.list') validateAdviceSummaryView(result, request);
  if (request.action === 'directory.adviceSummaries.publish') validateAdviceSummaryRow(result, request);
  if (request.action.startsWith('directory.programCopy.')) validateProgramCopyView(result, {
    organizationId: request.organizationId, accountId: connection.account.id, action: request.action,
    requestId: request.requestId, input: request.input,
  });
  if (request.action.startsWith("directory.aiCredits.")) validateAiCreditView(result, {
    organizationId: request.organizationId, storeId: request.storeId,
    accountId: request.accountId ?? null, report: request.action === "directory.aiCredits.report",
  });
  if (request.action === "directory.settings.get") {
    validateOperatingSettingsResult(result, request.organizationId);
    if (request.revision !== null && result.settings?.revision !== request.revision) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  }
  if (request.action === "directory.subscription.price.get") {
    validateStoreSubscriptionPricePolicyResult(result, request.organizationId);
    if (request.revision !== null && result.policy?.revision !== request.revision) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  }
  if (request.action === "directory.customerAccess.get") validateHeadquartersCustomerAccessResult(result, request.organizationId, request.accountId);
  return result;
}
export async function openStoreAiCredits(context, exchange) {
  const actor = assertBusinessActor(context); context.assertCurrent?.();
  if (actor.role !== "director") fail("AI_CREDIT_FORBIDDEN");
  const result = await exchange({ action: "directory.aiCredits.open", storeId: actor.storeId });
  context.assertCurrent?.();
  const binding = directoryBinding(result?.connection);
  if (result.connection.account.role !== "director" || !directoryId(result.connection.account.storeId)) fail("AI_CREDIT_FORBIDDEN");
  validateAiCreditView(result.initialStatus, { organizationId: binding.organizationId, storeId: result.connection.account.storeId });
  if (result.initialStatus.actorId !== binding.accountId) fail("AI_CREDIT_RESPONSE_INVALID");
  return result;
}
function checkedReceipt(receipt, row) {
  const kind = row.request.action === "directory.settings.update" ? "operating-settings" : row.request.action === "directory.subscription.price.update" ? "store-subscription-price-policy" : row.request.action === "directory.customerAccess.update" ? "customer-access" : row.request.action === "directory.link.commit" ? "identity-link" : row.request.action.startsWith("directory.pc.") ? "pc" : row.request.action.startsWith("directory.store.") ? "store" : "account";
  if (receipt?.acknowledged !== true || receipt.operationId !== row.request.operationId || receipt.targetKind !== kind
    || receipt.entity?.organizationId !== row.organizationId || !directoryId(receipt.entity?.id)
    || !Number.isSafeInteger(receipt.directoryRevision) || !Number.isSafeInteger(receipt.entity.revision)) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  if (kind === "customer-access") {
    validateHeadquartersCustomerAccessResult(receipt.entity, row.organizationId, row.request.accountId);
    const input = validateHeadquartersCustomerAccessInput(row.request.input);
    if (receipt.entity.revision !== row.request.expectedRevision + 1 || !same(receipt.entity.storeGrants, input.storeGrants)
      || receipt.entity.accountRevision < row.request.expectedAccountRevision || receipt.entity.isRepresentative
      || receipt.entity.updatedBy !== row.accountId) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  } else if (kind === "operating-settings") {
    validateOperatingSettingsRecord(receipt.entity, row.organizationId);
    if (receipt.entity.revision !== row.request.expectedRevision + 1 || !same(receipt.entity.settings, row.request.input)
      || receipt.entity.updatedBy !== row.accountId) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  } else if (kind === "store-subscription-price-policy") {
    validateStoreSubscriptionPricePolicyRecord(receipt.entity, row.organizationId);
    const requestPolicy = validateStoreSubscriptionPricePolicyInput(row.request.input);
    if (receipt.entity.revision !== row.request.expectedRevision + 1 || !same(receipt.entity.policy, requestPolicy)
      || receipt.entity.updatedBy !== row.accountId) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  } else if (row.request.action.endsWith(".update") && receipt.entity.id !== (row.request.storeId ?? row.request.accountId)) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  if (row.request.action === "directory.pc.revoke" && receipt.entity.id !== row.request.pcId) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  if (row.request.action === "directory.pc.approve" && receipt.entity.storeId !== row.request.registration.payload.invitation.storeId) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  if (row.request.action === "directory.pc.renewal.approve") {
    const invitation = row.request.renewal.payload.invitation;
    if (receipt.entity.id !== invitation.pcId || receipt.entity.storeId !== invitation.storeId
      || receipt.entity.previousFingerprint256 !== invitation.oldFingerprint256 || receipt.entity.fingerprint256 === invitation.oldFingerprint256
      || receipt.entity.revision !== invitation.expectedRevision + 1) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  }
  if (kind === "identity-link" && (receipt.entity.id !== row.request.storeId || receipt.entity.storeId !== row.request.storeId
    || receipt.entity.revision !== row.request.expectedLinkRevision + 1 || receipt.entity.previewHash !== row.request.previewHash
    || receipt.entity.changesLocalAuthority !== false)) fail("HQ_DIRECTORY_RECEIPT_INVALID");
  return receipt;
}
// Persist BEFORE a network call. The same owner can recover this exact request
// after reload/login. No token, PIN, private key or arbitrary endpoint is stored.
export async function queueDirectoryChange(db, context, { connection, request: untrusted, sourceApproval: untrustedApproval = null }) {
  const request = structuredClone(validateDirectoryRequest(untrusted)), binding = directoryBinding(connection);
  const sourceApproval = structuredClone(validateDirectoryRequestApproval(request, untrustedApproval));
  if (!writes.has(request.action) || request.organizationId !== binding.organizationId) fail("HQ_DIRECTORY_REQUEST_INVALID");
  if (sourceApproval && sourceApproval.payload.challenge.reviewerId !== binding.accountId) fail("HQ_SOURCE_CHALLENGE_CHANGED");
  return run(db, "readwrite", context, async (store, actor) => {
    const id = requestKey(actor, binding, request.operationId); await assertCopyNotRetired(store, id);
    const existing = await requestToPromise(store.get(id));
    if (existing) { if (!owns(existing, actor, binding) || !same(existing.request, request) || !same(existing.sourceApproval ?? null, sourceApproval)) fail("HQ_DIRECTORY_OPERATION_REUSED"); return existing; }
    const rows = await requestToPromise(store.index("storeId").getAll(actor.storeId));
    if (rows.some(item => owns(item, actor, binding) && unfinished(item))) fail("HQ_DIRECTORY_PENDING_REQUIRED");
    const createdAt = new Date().toISOString();
    const next = { id, kind: "directory-request", storeId: actor.storeId, actorId: actor.id,
      organizationId: binding.organizationId, accountId: binding.accountId, destinationId: binding.destinationId,
      request, ...(sourceApproval ? { sourceApproval } : {}), state: "pending", createdAt, updatedAt: createdAt };
    await requestToPromise(store.add(next)); return next;
  });
}
export async function submitDirectoryChange(db, context, exchange, input) {
  const row = await queueDirectoryChange(db, context, input);
  return settleDirectoryChange(db, context, exchange, { connection: input.connection, operationId: row.request.operationId, mode: "retry" });
}
export async function settleDirectoryChange(db, context, exchange, { connection, operationId, mode }) {
  if (mode === "renewal-result") return settlePreviousRenewal(db, context, exchange, { connection, operationId });
  if (!directoryId(operationId) || !["retry", "cancel"].includes(mode)) fail("HQ_DIRECTORY_REQUEST_INVALID");
  const binding = directoryBinding(connection);
  let row = await run(db, "readwrite", context, async (store, actor) => {
    const id = requestKey(actor, binding, operationId); await assertCopyNotRetired(store, id);
    const current = await requestToPromise(store.get(id));
    if (!owns(current, actor, binding)) fail("HQ_DIRECTORY_NOT_FOUND");
    if (mode === "cancel" && current.state === "pending") {
      const next = { ...current, state: "cancelling", updatedAt: new Date().toISOString() }; await requestToPromise(store.put(next)); return next;
    }
    return current;
  });
  if (!unfinished(row)) return row;
  // Once cancellation was requested, a retry checks cancellation, not the old
  // mutation. A delayed original is fenced by the server's atomic tombstone.
  const cancelling = row.state === "cancelling";
  const request = cancelling ? { schema: DIRECTORY_SCHEMA, action: "directory.operation.cancel", organizationId: row.organizationId, request: row.request, confirmed: true } : row.request;
  const result = await exchangeRequest(context, exchange, connection, request, cancelling ? null : row.sourceApproval ?? null);
  let receipt = null, state = "applied";
  if (result?.state === "retired" && result.operationId === operationId && result.targetKind === "account"
    && Object.keys(result).sort().join() === "operationId,state,targetKind"
    && ["directory.account.create", "directory.account.update"].includes(row.request.action)) state = "retired";
  else if (cancelling && result?.state === "cancelled" && result.operationId === operationId) state = "cancelled";
  else receipt = checkedReceipt(cancelling ? result?.state === "applied" && result.receipt : result, row);
  return run(db, "readwrite", context, async (store, actor) => {
    await assertCopyNotRetired(store, row.id);
    const current = await requestToPromise(store.get(row.id));
    if (!owns(current, actor, binding) || !same(current.request, row.request) || !same(current.sourceApproval ?? null, row.sourceApproval ?? null)) fail("HQ_DIRECTORY_SESSION_CHANGED");
    if (!unfinished(current)) {
      if (current.state !== state) fail("HQ_DIRECTORY_RECEIPT_INVALID"); return current;
    }
    row = { ...current, state, receipt, updatedAt: new Date().toISOString() }; await requestToPromise(store.put(row)); return row;
  });
}

// Certificate rotation changes the transport destination binding. Never
// silently rebind or replay any old mutation: only read the signed renewal's
// already-committed receipt, with the same local + central owner, then retain
// the original destination on the durable row for its audit history.
async function settlePreviousRenewal(db, context, exchange, { connection, operationId }) {
  if (!directoryId(operationId)) fail("HQ_DIRECTORY_REQUEST_INVALID");
  const binding = directoryBinding(connection);
  const row = await run(db, "readonly", context, async (store, actor) => {
    const matches = (await requestToPromise(store.index("storeId").getAll(actor.storeId)))
      .filter(item => previousOwner(item, actor, binding) && item.request.operationId === operationId && item.request.action === "directory.pc.renewal.approve");
    if (matches.length !== 1) fail("HQ_DIRECTORY_NOT_FOUND"); return matches[0];
  });
  if (!unfinished(row)) return row;
  validateDirectoryRequest(row.request);
  const result = await exchangeRequest(context, exchange, connection, { schema: DIRECTORY_SCHEMA, organizationId: row.organizationId,
    action: "directory.pc.renewal.preview", renewal: row.request.renewal });
  if (result?.alreadyApplied !== true) fail("HQ_PC_RENEWAL_RESULT_UNCONFIRMED");
  const receipt = checkedReceipt(result.receipt, row);
  return run(db, "readwrite", context, async (store, actor) => {
    const current = await requestToPromise(store.get(row.id));
    if (!previousOwner(current, actor, binding) || !same(current.request, row.request)) fail("HQ_DIRECTORY_SESSION_CHANGED");
    if (!unfinished(current)) { if (current.state !== "applied") fail("HQ_DIRECTORY_RECEIPT_INVALID"); return current; }
    const next = { ...current, state: "applied", receipt, updatedAt: new Date().toISOString() }; await requestToPromise(store.put(next)); return next;
  });
}
