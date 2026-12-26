import { randomUUID } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { directoryError as fail } from "../../src/domain/headquartersDirectory.js";
import { ADMINISTRATOR_IDENTITY_PURPOSES, ADMINISTRATOR_IDENTITY_RECOVERY_SCHEMA, ADMINISTRATOR_IDENTITY_RECOVERY_RESULT_SCHEMA,
  administratorIdentityRecoveryHash, administratorIdentityRecoveryRequestHash, validateAdministratorIdentityRecoveryRequest } from "../../src/domain/administratorIdentityRecovery.js";

const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const fieldsOnly = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
const pinValid = value => typeof value === "string" && /^\d{6}$/u.test(value);

export function createAdministratorIdentityBridge({ journal, custody, browser, getConnection, getBinding, withCredential, completeIdentityLink = null,
  legacyAction, getContext, now = Date.now } = {}) {
  let busy = false;
  const connection = binding => {
    const value = getConnection();
    if (!value || !value.organizationId || !value.client?.audienceId || typeof value.client.administratorIdentity !== "function") fail("HQ_ADMIN_IDENTITY_CONFIGURATION_REQUIRED");
    if (binding && (value.organizationId !== binding.organizationId || value.destinationId !== binding.destinationId)) fail("HQ_ADMIN_IDENTITY_CONNECTION_CHANGED");
    return value;
  };
  function checkReply(record, value) {
    const expectedHash = administratorIdentityRecoveryRequestHash(record.prepare);
    if (value?.schema !== ADMINISTRATOR_IDENTITY_RECOVERY_RESULT_SCHEMA || value.requestId !== record.requestId || value.purpose !== record.purpose
      || value.requestHash !== expectedHash || !Number.isSafeInteger(value.revision) || value.revision < 1
      || !Number.isSafeInteger(value.expiresAt) || !["pending", "verified", "approved", "completed", "cancelled"].includes(value.state)
      || !value.targetSummary || !/^[a-f0-9]{64}$/.test(value.targetFingerprint ?? "")) fail("HQ_ADMIN_IDENTITY_RESPONSE_CHANGED");
    for (const [key, expected] of Object.entries(record.prepare.target)) {
      if (key !== "credentialHash" && !same(value.targetSummary[key], expected)) fail("HQ_ADMIN_IDENTITY_RESPONSE_CHANGED");
    }
    const resolved = { ...value.targetSummary, ...(record.prepare.target.credentialHash ? { credentialHash: record.prepare.target.credentialHash } : {}) };
    if (administratorIdentityRecoveryHash(resolved) !== value.targetFingerprint) fail("HQ_ADMIN_IDENTITY_RESPONSE_CHANGED");
    if (record.remote && value.revision < record.remote.revision) fail("HQ_ADMIN_IDENTITY_RESPONSE_CHANGED");
    // subject keys, provider evidence, credentials and human session tokens may
    // never be persisted or forwarded even if a remote response is malformed.
    if (/"(?:sessionToken|subjectKey|verifiedEvidence|password|centralPassword|currentPassword)"\s*:/u.test(JSON.stringify(value))) fail("HQ_ADMIN_IDENTITY_RESPONSE_CHANGED");
    return value;
  }
  async function exchange(record, action, context, extra = {}) {
    context.assertCurrent(); journal.assertCurrent(record);
    const c = connection(record.binding), wire = action === "identity.prepare" ? structuredClone(record.prepare)
      : { schema: ADMINISTRATOR_IDENTITY_RECOVERY_SCHEMA, organizationId: c.organizationId, audienceId: c.client.audienceId,
        action, requestId: record.requestId, purpose: record.purpose, requestHash: administratorIdentityRecoveryRequestHash(record.prepare),
        ...(["identity.status"].includes(action) ? {} : { confirmed: true }), ...extra };
    validateAdministratorIdentityRecoveryRequest(wire);
    try {
      const value = await c.client.administratorIdentity(wire);
      context.assertCurrent(); journal.assertCurrent(record);
      if (connection(record.binding).client !== c.client) fail("HQ_ADMIN_IDENTITY_CONNECTION_CHANGED");
      return journal.remote(record.requestId, checkReply(record, value));
    } finally { for (const name of ["currentPassword", "centralPassword", "pin", "sessionToken"]) if (wire[name]) wire[name] = ""; }
  }
  function view(record, purpose, extra = {}) {
    const remote = record?.remote, expired = remote && remote.expiresAt <= now() && !["approved", "completed", "cancelled"].includes(remote.state);
    const operation = { completed: remote?.state === "completed" },
      localPin = { applied: record?.localResult?.applied === true }, credential = { stored: !!record?.credentialResult }, ack = { confirmed: !!record?.ack };
    let state = !record ? "idle" : !remote ? "operation_pending" : expired ? "expired"
      : ({ pending: "identity_pending", verified: "identity_verified", cancelled: "cancelled", approved: localPin.applied ? "ack_pending" : "local_pending", completed: "completed" }[remote.state]);
    if (remote?.state === "completed" && purpose === "reset_central_password" && (!credential.stored || !ack.confirmed)) state = credential.stored ? "ack_pending" : "local_pending";
    if (remote?.state === "completed" && purpose === "reset_local_pin" && (!localPin.applied || !ack.confirmed)) state = "ack_pending";
    const allowedActions = { idle: ["begin"], operation_pending: ["status", "resume", "cancel"], identity_pending: ["status", "open-identity", "verify", "cancel"],
      identity_verified: ["status", "complete", "cancel"], local_pending: purpose === "reset_local_pin" ? ["status", "complete"] : ["status", "resume"],
      ack_pending: ["status", "resume"], completed: ["status", "begin"], cancelled: ["status", "begin"], expired: ["status", "begin", "cancel"] }[state] ?? ["status"];
    return { available: true, purpose, requestId: record?.requestId ?? null, state, allowedActions,
      identity: { verified: ["verified", "approved", "completed"].includes(remote?.state), expiresAt: remote?.expiresAt ?? null },
      operation, localPin, credential, ack,
      ...(purpose === "find_login" && remote?.state === "completed" ? { matches: (remote.result?.accounts ?? []).map(({ accountId, loginName, displayName, role, storeId }) => ({
        accountRef: administratorIdentityRecoveryHash([record.requestId, accountId ?? loginName]), loginName, displayName,
        scopeLabel: role === "hq" ? "본사" : record.binding.centralStoreId === storeId ? "현재 매장" : "연결된 매장" })) } : {}),
      ...extra };
  }
  async function finishLocal(record, context) {
    if (record.purpose === "reset_central_password" && record.remote?.state === "completed" && !record.credentialResult) {
      // Re-open/verify the same CurrentUser candidate before promoting its
      // pointer. A lost response never generates a replacement credential.
      record = await custody.withSecret(record.candidate, password => exchange(record, "identity.complete", context,
        { centralPassword: password, credentialHash: record.candidate.credentialHash }), { assertCurrent: context.assertCurrent });
      record = journal.promoteCredential(record, record.remote.result);
    }
    if (!record.ack && (record.localResult || record.credentialResult)) {
      const result = record.purpose === "reset_local_pin"
        ? { approvalHash: record.localResult.approvalHash, resultAuthVersion: record.localResult.authVersion }
        : { credentialHash: record.candidate.credentialHash, credentialVersion: record.credentialResult.credentialVersion, protectedCredentialVersion: record.credentialResult.credentialVersion };
      try {
        const response = await exchange(record, "identity.ack", context, { result });
        if (response.remote.state !== "completed") fail("HQ_ADMIN_IDENTITY_ACK_INVALID");
        record = journal.acknowledge(record.requestId, { confirmed: true, revision: response.remote.revision });
      } catch (error) {
        context.assertCurrent();
        if (["AUTH_CANCELLED", "HQ_ADMIN_IDENTITY_TARGET_CHANGED", "HQ_ADMIN_IDENTITY_CONNECTION_CHANGED"].includes(error.code)) throw error;
        // Keep the local result and its unapplied acknowledgement distinct.
        return view(journal.get(record.requestId), record.purpose, { message: "이 PC의 처리는 저장되었습니다. 같은 요청으로 중앙 완료 확인을 이어가주세요." });
      }
    }
    return view(record, record.purpose);
  }
  async function handle(input) {
    if (!fieldsOnly(input, ["action", "purpose", "staffId", "requestId", "confirmed", "newPin", "email"])) fail("HQ_ADMIN_IDENTITY_INPUT_INVALID");
    if (busy) fail("HQ_ADMIN_IDENTITY_BUSY");
    const context = getContext(); context.assertCurrent();
    if (["protected-login", "email-enroll", "approved-credential-complete"].includes(input.action)) {
      busy = true; try { return await legacyAction(input, context); } finally { busy = false; }
    }
    if (!ADMINISTRATOR_IDENTITY_PURPOSES.includes(input.purpose) || !["status", "begin", "open-identity", "verify", "complete", "resume", "cancel"].includes(input.action)
      || ["begin", "complete", "cancel"].includes(input.action) && input.confirmed !== true
      || input.email !== undefined || input.newPin !== undefined && (input.action !== "complete" || !["reset_local_pin", "reset_master_pin"].includes(input.purpose) || !pinValid(input.newPin))) fail("HQ_ADMIN_IDENTITY_INPUT_INVALID");
    busy = true;
    try {
      const localTarget = ["find_login", "reset_master_pin"].includes(input.purpose) ? null : input.staffId ?? context.actor?.id ?? null;
      let record = input.requestId ? journal.get(input.requestId) : journal.latest(input.purpose, localTarget);
      if (record && (record.purpose !== input.purpose || input.staffId && record.localStaffId !== input.staffId)) fail("HQ_ADMIN_IDENTITY_RECOVERY_REUSED");
      if (record) { context.assertCurrent(); journal.assertCurrent(record); connection(record.binding); }
      if (input.action === "begin") {
        const restart = record && input.requestId === record.requestId && record.remote
          && (["completed", "cancelled"].includes(record.remote.state) || record.remote.expiresAt <= now());
        if (!record || restart) {
          const binding = await getBinding({ purpose: input.purpose, staffId: input.staffId, context }); context.assertCurrent();
          const c = connection(binding), requestId = randomUUID(), a = binding.account, s = binding.local.staff;
          let target = input.purpose === "find_login" ? { storeId: binding.centralStoreId }
            : input.purpose === "reset_master_pin" ? { accountId: a.id, authorizationVersion: a.authorizationVersion, pinVersion: binding.master.pinVersion, designationRevision: binding.master.designationRevision }
            : input.purpose === "reset_local_pin" ? { accountId: a.id, storeId: a.storeId, role: a.role, authorizationVersion: a.authorizationVersion,
              staffId: s.id, realmId: binding.local.source.realmId, deviceId: binding.local.source.deviceId, localAuthVersion: s.authVersion }
            : { accountId: a.id, storeId: a.storeId, role: a.role, authorizationVersion: a.authorizationVersion, credentialVersion: binding.credentialVersion };
          let candidate = null;
          if (input.purpose === "reset_central_password") {
            const source = binding.local.source;
            candidate = await custody.prepare({ organizationId: binding.organizationId, accountId: a.id, localStaffId: s.id,
              realmId: source.realmId, deviceId: source.deviceId, localStoreId: source.localStoreId, requestId,
              operationHash: administratorIdentityRecoveryHash({ purpose: input.purpose, binding, requestId }), expectedCredentialVersion: binding.credentialVersion }, { assertCurrent: context.assertCurrent });
            target = { ...target, credentialHash: candidate.credentialHash };
          }
          const prepare = { schema: ADMINISTRATOR_IDENTITY_RECOVERY_SCHEMA, organizationId: c.organizationId, audienceId: c.client.audienceId,
            action: "identity.prepare", requestId, purpose: input.purpose, target };
          validateAdministratorIdentityRecoveryRequest(prepare);
          record = journal.prepare({ requestId, purpose: input.purpose, binding, prepare, candidate });
        }
        return view(await exchange(record, record.remote ? "identity.status" : "identity.prepare", context), input.purpose);
      }
      if (!record) {
        if (input.action !== "status") fail("HQ_ADMIN_IDENTITY_RECOVERY_NOT_FOUND");
        try { await getBinding({ purpose: input.purpose, staffId: input.staffId, context }); context.assertCurrent(); return view(null, input.purpose); }
        catch (error) { context.assertCurrent(); return { ...view(null, input.purpose), available: false, state: "unavailable", allowedActions: ["status"], code: error.code ?? "HQ_ADMIN_IDENTITY_UNAVAILABLE", message: "이 PC에 연결된 본인 계정을 먼저 확인해주세요. 기존 도움 요청도 사용할 수 있습니다." }; }
      }
      if (input.action === "cancel") {
        browser.invalidate(); record = journal.cancel(record.requestId);
        return view(await exchange(record, "identity.cancel", context), record.purpose);
      }
      if (record.cancelRequested) return view(await exchange(record, "identity.cancel", context), record.purpose);
      if (["status", "resume"].includes(input.action)) {
        record = await exchange(record, record.remote ? "identity.status" : "identity.prepare", context);
        return finishLocal(record, context);
      }
      if (input.action === "open-identity") {
        record = await exchange(record, "identity.status", context);
        if (record.remote.state !== "pending" || record.remote.expiresAt <= now()) fail("HQ_ADMIN_IDENTITY_EXPIRED");
        return view(record, record.purpose, { ...browser.open({ requestId: record.requestId, requestHash: record.remote.requestHash, pending: record.remote.pending }), identityOpened: true });
      }
      if (input.action === "verify") {
        if (!record.remote?.pending?.identityVerificationId) fail("HQ_ADMIN_IDENTITY_RECOVERY_NOT_FOUND");
        record = await exchange(record, "identity.verify", context, { identityVerificationId: record.remote.pending.identityVerificationId });
        browser.invalidate(); return view(record, record.purpose);
      }
      if (input.action === "complete") {
        if (["reset_local_pin", "reset_master_pin"].includes(record.purpose) && !pinValid(input.newPin)) fail("HQ_ADMIN_IDENTITY_PIN_INVALID");
        if (record.localResult) {
          record = await journal.applyLocalPin(record, input.newPin, { assertCurrent: context.assertCurrent, refresh: () => exchange(record, "identity.status", context) });
          return finishLocal(record, context);
        }
        if (record.credentialResult) return finishLocal(record, context);
        if (record.purpose === "link_identity") record = completeIdentityLink
          ? await completeIdentityLink(record, context, fields => exchange(record, "identity.complete", context, fields))
          : await withCredential(record.binding, context, password => exchange(record, "identity.complete", context, { currentPassword: password }));
        else if (record.purpose === "reset_central_password") record = await custody.withSecret(record.candidate,
          password => exchange(record, "identity.complete", context, { centralPassword: password, credentialHash: record.candidate.credentialHash }), { assertCurrent: context.assertCurrent });
        else record = await exchange(record, "identity.complete", context, record.purpose === "reset_master_pin" ? { pin: input.newPin } : {});
        browser.invalidate();
        if (record.purpose === "reset_local_pin") record = await journal.applyLocalPin(record, input.newPin,
          { assertCurrent: context.assertCurrent, refresh: () => exchange(journal.get(record.requestId), "identity.status", context) });
        return finishLocal(record, context);
      }
      fail("HQ_ADMIN_IDENTITY_INPUT_INVALID");
    } finally { busy = false; }
  }
  return { handle, invalidate: () => browser.invalidate(), handleHttp: (request, response) => browser.handleHttp(request, response) };
}
