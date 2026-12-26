import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { DIRECTORY_SCHEMA, directoryId, directoryError as fail } from "../../src/domain/headquartersDirectory.js";
import { requireBenefitBinding } from "../../src/domain/benefitNativeProtocol.js";
import { HEADQUARTERS_MASTER_SESSION_SCHEMA } from "../../src/domain/headquartersMasterSession.js";
import { releaseRegistrationExact as exact, validateReleaseVerificationChallenge, validateReleaseVerificationProof,
  validateReleaseRegistrationPrincipal, validateReleaseRegistrationResponse, assertReleaseRegistrationSize } from "../../src/domain/headquartersReleaseRegistration.js";
import { releaseRegistrationDigest as digest } from "./releaseVerificationProof.js";

const prefix = "directory.releaseVerification.";
const methods = new Set(["candidates", "start", "status", "result"]);
const equal = (left, right) => canonicalizeJson(left) === canonicalizeJson(right);
const fingerprint = value => typeof value === "string" && /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/u.test(value);
export const isReleaseVerificationNativeAction = action => typeof action === "string" && action.startsWith(prefix);

export function validateReleaseVerificationNativeRequest(value) {
  const method = value?.action?.slice(prefix.length);
  const fields = method === "candidates" ? ["centralStoreId"] : method === "start" ? ["candidateId", "challenge"] : ["jobId", "challenge"];
  if (!isReleaseVerificationNativeAction(value?.action) || !methods.has(method)
    || !exact(value, ["action", "storeId", "expectedDirectory", ...fields])
    || !directoryId(value.storeId) || !directoryId(value[fields[0]])) fail("HQ_RELEASE_JOB_REQUEST_INVALID");
  if (method !== "candidates") validateReleaseVerificationChallenge(value.challenge);
  assertReleaseRegistrationSize(value);
  return value;
}

// Renderer inputs select an installed candidate ID. File paths, producer keys,
// imported evidence and signing callbacks never cross this native boundary.
export async function dispatchReleaseVerificationNative({ input, context, access, self, getAccess, jobs }) {
  const command = structuredClone(validateReleaseVerificationNativeRequest(input)), method = command.action.slice(prefix.length);
  if (context.headquarters !== true || context.actor?.role !== "hq" || context.actor.masterStoreContext
    || context.actor.id !== context.binding.actorId) fail("HQ_FORBIDDEN");
  if (!jobs || typeof jobs[method] !== "function") fail("HQ_RELEASE_JOB_CONFIGURATION_REQUIRED");
  if (!directoryId(access.client?.audienceId) || !fingerprint(access.client.clientFingerprint256)
    || typeof access.client.exchangeBusiness !== "function") fail("HQ_RELEASE_JOB_CONFIGURATION_REQUIRED");
  const storeId = command.challenge?.storeId ?? command.centralStoreId;
  const checkAccount = value => {
    const account = value?.account;
    if (account?.organizationId !== access.organizationId || account.role !== "hq" || account.storeId !== null
      || account.employmentState !== "active" || account.identityState !== "ready" || value.access?.kind === "master_store"
      || access.master && value.access?.kind !== "headquarters"
      || !(account.scope?.allStores === true || account.scope?.storeIds?.includes(storeId))) fail("HQ_FORBIDDEN");
    if (account.id !== self.account.id || account.authorizationVersion !== self.account.authorizationVersion) fail("HQ_DIRECTORY_SESSION_CHANGED");
    return account;
  };
  checkAccount(self);
  const assertAccess = async () => {
    context.assertCurrent();
    const latest = await getAccess(context.binding); context.assertCurrent();
    if (!latest || latest.sessionToken !== access.sessionToken || latest.organizationId !== access.organizationId
      || latest.destinationId !== access.destinationId || latest.client !== access.client || latest.master !== access.master)
      fail("HQ_DIRECTORY_SESSION_CHANGED");
    requireBenefitBinding(latest.localBinding, context.binding);
    return latest;
  };
  const assertCurrent = async () => {
    const latest = await assertAccess();
    const current = latest.master
      ? await latest.client.masterSession({ schema: HEADQUARTERS_MASTER_SESSION_SCHEMA, action: "master.validate",
        organizationId: latest.organizationId, sessionToken: latest.sessionToken })
      : await latest.client.exchange({ schema: DIRECTORY_SCHEMA, action: "directory.self", organizationId: latest.organizationId },
        { sessionToken: latest.sessionToken });
    await assertAccess(); const account = checkAccount(current);
    const principal = { organizationId: access.organizationId, storeId, effectiveRole: "hq",
      actor: { accountId: account.id, name: account.displayName, role: "hq", localStaffId: account.id },
      pc: { role: "hq", fingerprint256: access.client.clientFingerprint256 } };
    if (method === "candidates") return principal;
    const original = command.challenge;
    if (original.organizationId !== principal.organizationId || original.audienceId !== latest.client.audienceId
      || original.accountId !== account.id || original.localStaffId !== account.id
      || original.pcFingerprint256 !== principal.pc.fingerprint256) fail("HQ_RELEASE_JOB_SCOPE_CHANGED");
    const prepare = { action: "release.registration.prepare", storeId, operationId: original.operationId, releaseId: original.releaseId,
      producerId: original.producerId, profileId: original.profile.profileId };
    const response = await latest.client.exchangeBusiness(prepare, { organizationId: latest.organizationId, sessionToken: latest.sessionToken });
    await assertAccess();
    if (!exact(response?.scope, ["schema", "organizationId", "storeId", "sourceStoreId"])
      || response.scope.schema !== "BC-HQ-BUSINESS-SCOPE-1" || response.scope.organizationId !== principal.organizationId
      || response.scope.storeId !== storeId || !directoryId(response.scope.sourceStoreId)) fail("HQ_BUSINESS_RESPONSE_INVALID");
    const { scope: _scope, ...result } = response;
    validateReleaseRegistrationResponse(prepare, result);
    if (!equal(result.challenge, original)) fail("HQ_RELEASE_JOB_CHALLENGE_CHANGED");
    return validateReleaseRegistrationPrincipal({ ...principal, pc: { ...principal.pc, id: result.challenge.pcId } });
  };
  const principal = await assertCurrent(), jobContext = { principal, audienceId: access.client.audienceId, assertCurrent };
  const result = await jobs[method](...(method === "candidates" ? [jobContext] : [method === "start"
    ? { candidateId: command.candidateId, challenge: command.challenge } : { jobId: command.jobId }, jobContext]));
  await assertCurrent();
  if (method !== "candidates") {
    if (result?.challengeHash !== digest(command.challenge) || !directoryId(result.jobId)
      || method !== "start" && result.jobId !== command.jobId) fail("HQ_RELEASE_JOB_RESPONSE_CHANGED");
    if (method === "result") {
      if (!exact(result, ["jobId", "challengeHash", "proof", "proofHash"])) fail("HQ_RELEASE_JOB_RESPONSE_CHANGED");
      validateReleaseVerificationProof(result.proof);
      if (digest(result.proof) !== result.proofHash || !equal(result.proof.payload.challenge, command.challenge)) fail("HQ_RELEASE_JOB_RESPONSE_CHANGED");
    }
  }
  assertReleaseRegistrationSize(result);
  return result;
}
