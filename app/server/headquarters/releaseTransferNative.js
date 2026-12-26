import { DIRECTORY_SCHEMA, directoryId, directoryError as fail } from "../../src/domain/headquartersDirectory.js";
import { requireBenefitBinding } from "../../src/domain/benefitNativeProtocol.js";
import { HEADQUARTERS_MASTER_SESSION_SCHEMA } from "../../src/domain/headquartersMasterSession.js";
import { assertReleaseRegistrationSize } from "../../src/domain/headquartersReleaseRegistration.js";
import { releaseTransferSame as same, validateReleaseTransferResponse, RELEASE_TRANSFER_SEMANTICS, releaseTransferFileValid, releaseTransferVerificationValid } from "../../src/domain/headquartersReleaseTransfer.js";
import { validateReleaseTransferJobInput, RELEASE_INSTALL_PREPARATION_SCHEMA, RELEASE_INSTALL_PREPARATION_SEMANTICS } from "../../scripts/lib/releaseTransferJobs.mjs";
import { basename, dirname, isAbsolute } from "node:path";
import { releaseTransferExact as exact, releaseTransferHash as hash } from "../../scripts/lib/releaseTransferFiles.mjs";
import { validateReceivedFileVerification } from "../../src/domain/headquartersReceivedFileVerification.js";
import { validateWindowsInstallationStatus } from "../../src/domain/windowsInstallationResult.js";
import { validateReleaseFormatDeclarations } from "../../src/domain/headquartersReleaseFormats.js";

const fileCheckMethods = new Set(["verifyReceived", "fileVerificationStatus", "fileVerificationResult"]);
const prefix = "directory.releaseTransfer.", methods = new Set(["upload", "receive", "resume", "status", "result", "cancel", "installEvidence", "androidInstallEvidence", "installationStatus", ...fileCheckMethods]);
const fingerprint = value => typeof value === "string" && /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/u.test(value);
const opaque = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);
export const isReleaseTransferNativeAction = action => typeof action === "string" && action.startsWith(prefix);
export function validateReleaseTransferNativeRequest(value) {
  return validateRequest(value, false);
}
export function validateReleaseInstallationPreparationRequest(value) {
  return validateRequest(value, true);
}
function validateRequest(value, installationPreparation) {
  const method = value?.action?.slice(prefix.length), fields = method === "upload" ? ["request", "verificationJobId", "candidateId"]
    : method === "receive" ? ["request"] : installationPreparation || fileCheckMethods.has(method) ? ["jobId", "operationId"] : ["jobId"];
  if (!isReleaseTransferNativeAction(value?.action) || (installationPreparation ? method !== "prepareInstallation" : !methods.has(method)) || !exact(value, ["action", "storeId", "expectedDirectory", ...fields])
    || !opaque(value.storeId) || !exact(value.expectedDirectory, ["organizationId", "accountId", "authorizationVersion", "destinationId"])
    || !directoryId(value.expectedDirectory.organizationId) || !directoryId(value.expectedDirectory.accountId)
    || !Number.isSafeInteger(value.expectedDirectory.authorizationVersion) || value.expectedDirectory.authorizationVersion < 1
    || !hash(value.expectedDirectory.destinationId)) fail("HQ_RELEASE_TRANSFER_REQUEST_INVALID");
  if (["upload", "receive"].includes(method)) validateReleaseTransferJobInput(method === "upload" ? "upload" : "download", Object.fromEntries(fields.map(key => [key, value[key]])));
  else if (!hash(value.jobId)) fail("HQ_RELEASE_TRANSFER_REQUEST_INVALID");
  if ((installationPreparation || fileCheckMethods.has(method)) && !directoryId(value.operationId)) fail("HQ_RELEASE_TRANSFER_REQUEST_INVALID");
  assertReleaseRegistrationSize(value); return value;
}
function validateStatus(value, command) {
  if (!exact(value, ["jobId", "direction", "state", "code", "bytes", "totalBytes", "receipt"]) || !hash(value.jobId)
    || command.jobId && command.jobId !== value.jobId || !["upload", "download"].includes(value.direction)
    || !["prepared", "running", "paused", "verified", "completed", "cancelled", "unknown"].includes(value.state)
    || value.code !== null && !/^(?:HQ_[A-Z_]+|BENEFIT_SESSION_CHANGED)$/u.test(value.code ?? "")
    || !Number.isSafeInteger(value.bytes) || value.bytes < 0
    || value.totalBytes !== null && (!Number.isSafeInteger(value.totalBytes) || value.totalBytes < 1 || value.bytes > value.totalBytes)
    || (value.state === "completed") !== !!value.receipt) fail("HQ_RELEASE_TRANSFER_RESPONSE_INVALID");
  if (value.receipt) {
    if (!exact(value.receipt, ["acknowledged", "operationId", "receipt"]) || value.receipt.acknowledged !== true
      || !directoryId(value.receipt.operationId)) fail("HQ_RELEASE_TRANSFER_RESPONSE_INVALID");
    const receipt = value.receipt.receipt;
    if (!exact(receipt, ["storeId", "requestId", "transferId", "jobId", "type", "revision", "at", "file", "verification", "semantics"])
      || !["storeId", "requestId", "transferId"].every(key => directoryId(receipt[key])) || receipt.jobId !== value.jobId
      || receipt.type !== (value.direction === "upload" ? "uploaded" : "received_verified")
      || !Number.isSafeInteger(receipt.revision) || receipt.revision < 1 || !Number.isFinite(Date.parse(receipt.at))
      || !releaseTransferFileValid(receipt.file) || !releaseTransferVerificationValid(receipt.verification, receipt.file)
      || !same(receipt.semantics, RELEASE_TRANSFER_SEMANTICS) || value.bytes !== receipt.file.bytes || value.totalBytes !== receipt.file.bytes) fail("HQ_RELEASE_TRANSFER_RESPONSE_INVALID");
  }
  assertReleaseRegistrationSize(value); return value;
}

// Only the authenticated native host supplies file custody and network origins.
// Renderer requests contain stable selectors; neither paths nor grants are DTOs.
export async function dispatchReleaseTransferNative({ input, context, access, self, getAccess, jobs }) {
  return dispatchNative({ input, context, access, self, getAccess, jobs }, false);
}
// Only the private desktop coordinator uses this entry. The public renderer
// validator above rejects this action, including renderer-supplied flags.
export async function dispatchReleaseInstallationPreparation({ input, context, access, self, getAccess, jobs }) {
  return dispatchNative({ input, context, access, self, getAccess, jobs }, true);
}
// Host-only callback: retains the exact same current central/local authority
// and received-file owner binding without exposing a source to the renderer.
export async function dispatchReleaseAndroidHost(options, consume) {
  if (typeof consume !== "function") fail("HQ_FORBIDDEN");
  return dispatchNative(options, false, consume);
}
async function dispatchNative({ input, context, access, self, getAccess, jobs }, installationPreparation, consume) {
  const command = structuredClone(validateRequest(input, installationPreparation)), method = command.action.slice(prefix.length);
  if (!jobs || typeof jobs[method] !== "function" || typeof getAccess !== "function"
    || !fingerprint(access.client?.clientFingerprint256) || typeof access.client.exchangeBusiness !== "function") fail("HQ_RELEASE_TRANSFER_CONFIGURATION_REQUIRED");
  if (context.actor?.id !== context.binding?.actorId || command.storeId !== context.binding.storeId) fail("HQ_FORBIDDEN");
  const masterStore = self.access?.kind === "master_store";
  const headquarters = context.headquarters === true && context.actor.role === "hq" && !context.actor.masterStoreContext && !masterStore;
  if (method === "upload" && !headquarters || ["receive", "installEvidence", "androidInstallEvidence", "prepareInstallation", "installationStatus"].includes(method) && headquarters) fail("HQ_FORBIDDEN");
  const checkAccount = (value, storeId) => {
    const account = value?.account;
    if (!account || (account.organizationId ?? (access.master ? value.organizationId : null)) !== access.organizationId
      || account.id !== self.account.id || account.authorizationVersion !== self.account.authorizationVersion
      || account.role !== self.account.role || !access.master && (account.employmentState !== "active" || account.identityState !== "ready")
      || !same(value.access ?? null, self.access ?? null)) fail("HQ_DIRECTORY_SESSION_CHANGED");
    if (headquarters) {
      if (account.role !== "hq" || account.storeId !== null || storeId && !(account.scope?.allStores === true || account.scope?.storeIds?.includes(storeId))) fail("HQ_FORBIDDEN");
    } else {
      const allowed = masterStore
        ? context.headquarters !== true && context.actor.role === "hq" && context.actor.masterStoreContext && account.role === "hq"
          && (!storeId || value.access.actingStoreId === storeId)
        : context.headquarters !== true && context.actor.role === "director" && account.role === "director"
          && directoryId(account.storeId) && (!storeId || account.storeId === storeId);
      if (!allowed) fail("HQ_FORBIDDEN");
    }
    return account;
  };
  const expected = { organizationId: access.organizationId, accountId: self.account.id, authorizationVersion: self.account.authorizationVersion, destinationId: access.destinationId };
  if (!same(command.expectedDirectory, expected)) fail("HQ_DIRECTORY_SESSION_CHANGED");
  checkAccount(self, command.request?.storeId);
  const assertAccess = async () => {
    context.assertCurrent(); const latest = await getAccess(context.binding); context.assertCurrent();
    if (!latest || latest.sessionToken !== access.sessionToken || latest.organizationId !== access.organizationId || latest.destinationId !== access.destinationId
      || latest.client !== access.client || latest.master !== access.master) fail("HQ_DIRECTORY_SESSION_CHANGED");
    requireBenefitBinding(latest.localBinding, context.binding); return latest;
  };
  const assertCurrent = async storeId => {
    const latest = await assertAccess();
    const current = latest.master ? await latest.client.masterSession({ schema: HEADQUARTERS_MASTER_SESSION_SCHEMA, action: "master.validate", organizationId: latest.organizationId, sessionToken: latest.sessionToken })
      : await latest.client.exchange({ schema: DIRECTORY_SCHEMA, action: "directory.self", organizationId: latest.organizationId }, { sessionToken: latest.sessionToken });
    await assertAccess(); checkAccount(current, storeId ?? command.request?.storeId);
  };
  const exchange = async request => {
    await assertCurrent(request.storeId);
    const response = await access.client.exchangeBusiness(request, { organizationId: access.organizationId, sessionToken: access.sessionToken });
    await assertCurrent(request.storeId);
    if (!exact(response?.scope, ["schema", "organizationId", "storeId", "sourceStoreId"]) || response.scope.schema !== "BC-HQ-BUSINESS-SCOPE-1"
      || response.scope.organizationId !== access.organizationId || response.scope.storeId !== request.storeId || !opaque(response.scope.sourceStoreId)
      || !headquarters && response.scope.sourceStoreId !== context.binding.storeId) fail("HQ_BUSINESS_SCOPE_CHANGED");
    const { scope: _scope, ...result } = response; validateReleaseTransferResponse(request, result); return result;
  };
  const b = context.binding, jobContext = { assertCurrent, exchange, storageOrigins: access.client.releaseStorageOrigins ?? [],
    owner: { organizationId: access.organizationId, accountId: self.account.id, role: self.account.role, destinationId: access.destinationId,
      pcFingerprint256: access.client.clientFingerprint256, realmId: b.realmId, localStoreId: b.storeId, deviceId: b.deviceId, localActorId: b.actorId } };
  if (consume) {
    if (method !== "androidInstallEvidence" || headquarters) fail("HQ_FORBIDDEN");
    await assertCurrent();
    const result = await consume(jobContext, JSON.stringify(b));
    await assertCurrent(); return result;
  }
  const { action: _action, storeId: _storeId, expectedDirectory: _expected, ...fields } = command;
  let abortBeforeDelivery;
  if (installationPreparation) jobContext.onInstallationPreparationCreated = abort => { abortBeforeDelivery = abort; };
  try {
    const result = await jobs[method](fields, jobContext); await assertCurrent();
    if (installationPreparation) {
      if (!exact(result, ["schema", "preparationId", "jobId", "operationId", "preparedAt", "installerPath", "workDirectory", "evidenceHash", "evidence", "semantics"])
        || result.schema !== RELEASE_INSTALL_PREPARATION_SCHEMA || !hash(result.preparationId)
        || result.jobId !== command.jobId || result.operationId !== command.operationId
        || typeof result.installerPath !== "string" || !isAbsolute(result.installerPath) || basename(result.installerPath) !== `${command.jobId}.exe`
        || typeof result.workDirectory !== "string" || !isAbsolute(result.workDirectory) || basename(result.workDirectory) !== `installation-${result.preparationId}`
        || dirname(result.workDirectory) !== dirname(result.installerPath) || !hash(result.evidenceHash)
        || !Number.isFinite(Date.parse(result.preparedAt)) || new Date(result.preparedAt).toISOString() !== result.preparedAt
        || !same(result.semantics, RELEASE_INSTALL_PREPARATION_SEMANTICS)
        || result.evidence?.organizationId !== access.organizationId || result.evidence?.jobId !== command.jobId) fail("HQ_RELEASE_TRANSFER_RESPONSE_INVALID");
      const request = { action: "release.transfer.installEvidence", ...Object.fromEntries(
        ["storeId", "requestId", "transferId", "receiveId", "jobId"].map(key => [key, result.evidence[key]])) };
      validateReleaseTransferResponse(request, result.evidence); assertReleaseRegistrationSize(result);
      await assertCurrent(result.evidence.storeId);
      const readFormats = async () => {
        if (typeof context.readRuntimeFormats !== "function") fail("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE");
        // Keep current PIN/session failures intact; only malformed format data is
        // a format error. The callback is a private host capability, never JSON.
        const observed = await context.readRuntimeFormats();
        try { return structuredClone(validateReleaseFormatDeclarations(observed, "store")); }
        catch { fail("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"); }
      };
      const runtimeFormats = await readFormats();
      await assertCurrent(result.evidence.storeId);
      if (!same(runtimeFormats, await readFormats())) fail("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE");
      context.assertCurrent();
      return { ...result, runtimeFormats };
    }
    if (method === "installationStatus") return validateWindowsInstallationStatus(result, command.jobId);
    if (["installEvidence", "androidInstallEvidence"].includes(method)) {
      if (result?.jobId !== command.jobId || result?.organizationId !== access.organizationId) fail("HQ_RELEASE_TRANSFER_RESPONSE_INVALID");
      const request = { action: `release.transfer.${method}`, ...Object.fromEntries(
        ["storeId", "requestId", "transferId", "receiveId", "jobId"].map(key => [key, result[key]])) };
      validateReleaseTransferResponse(request, result); await assertCurrent(result.storeId); return result;
    }
    if (fileCheckMethods.has(method)) { assertReleaseRegistrationSize(result); return validateReceivedFileVerification(result, { jobId: command.jobId, operationId: command.operationId }); }
    return validateStatus(result, command);
  } catch (error) {
    try { abortBeforeDelivery?.(); } catch {}
    throw error;
  }
}
