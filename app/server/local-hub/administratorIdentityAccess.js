import { randomUUID } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { directoryError as fail } from "../../src/domain/headquartersDirectory.js";
import { ADMINISTRATOR_IDENTITY_RECOVERY_SCHEMA, ADMINISTRATOR_IDENTITY_RECOVERY_RESULT_SCHEMA,
  administratorIdentityRecoveryHash, administratorIdentityRecoveryRequestHash } from "../../src/domain/administratorIdentityRecovery.js";

const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export function createAdministratorIdentityAccess({ securityStore, deviceId, localStoreId, headquarters, credentials,
  preparedHeadquarters, selfRegistration, custody, getConnection, runDirectory, now = Date.now }) {
  const journal = securityStore.administratorIdentityJournal;
  async function readContext(purpose, target, context, protectedLogin = false) {
    const c = getConnection(); context.assertCurrent();
    const wire = { schema: ADMINISTRATOR_IDENTITY_RECOVERY_SCHEMA, organizationId: c.organizationId,
      audienceId: c.client.audienceId, action: "identity.context", requestId: randomUUID(), purpose, target };
    const result = await c.client.administratorIdentity(wire, { protectedLogin }); context.assertCurrent();
    if (getConnection().client !== c.client || result?.schema !== ADMINISTRATOR_IDENTITY_RECOVERY_RESULT_SCHEMA
      || result.state !== "context" || result.requestId !== wire.requestId || result.purpose !== purpose || result.requestHash !== administratorIdentityRecoveryRequestHash(wire)
      || !result.targetSummary || !/^[a-f0-9]{64}$/.test(result.targetFingerprint ?? "")) fail("HQ_ADMIN_IDENTITY_RESPONSE_CHANGED");
    for (const [key, expected] of Object.entries(target)) {
      if (key !== "credentialHash" && expected !== null && !same(result.targetSummary[key], expected)) fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
    }
    if (administratorIdentityRecoveryHash({ ...result.targetSummary, ...(target.credentialHash ? { credentialHash: target.credentialHash } : {}) }) !== result.targetFingerprint)
      fail("HQ_ADMIN_IDENTITY_RESPONSE_CHANGED");
    return result;
  }
  function localTarget(staffId) { return securityStore.administratorIdentityLocalContext({ deviceId, localStoreId, staffId }); }
  async function getBinding({ purpose, staffId, context, protectedLogin = false }) {
    const c = getConnection();
    if (!c?.client?.administratorIdentity) fail("HQ_ADMIN_IDENTITY_CONFIGURATION_REQUIRED");
    const followed = headquarters ? null : securityStore.directoryAuthorityFollowState({ deviceId, localStoreId });
    const centralStoreId = headquarters ? null : followed?.centralStoreId;
    if (!headquarters && (!centralStoreId || followed.organizationId !== c.organizationId || followed.destinationId !== c.destinationId)) fail("HQ_ADMIN_IDENTITY_BINDING_REQUIRED");
    if (["find_login", "reset_master_pin"].includes(purpose)) {
      const local = localTarget(null);
      if (purpose === "find_login") return { local, organizationId: c.organizationId, destinationId: c.destinationId, centralStoreId, account: null };
      const reply = await readContext(purpose, { accountId: null }, context), target = reply.targetSummary;
      if (!target.accountId || ![target.authorizationVersion, target.pinVersion, target.designationRevision].every(x => Number.isSafeInteger(x) && x > 0)) fail("HQ_MASTER_OWNER_REQUIRED");
      return { local, organizationId: c.organizationId, destinationId: c.destinationId, centralStoreId,
        account: { id: target.accountId, role: "hq", storeId: null, authorizationVersion: target.authorizationVersion },
        master: { pinVersion: target.pinVersion, designationRevision: target.designationRevision } };
    }
    const selected = staffId ?? context.actor?.id;
    if (!selected) fail("HQ_ADMIN_IDENTITY_BINDING_REQUIRED");
    const local = localTarget(selected), saved = journal.bindingFor(selected);
    if (purpose === "link_identity" && (context.actor?.id !== selected || context.actor?.role !== local.staff.role || context.actor?.authorizationSource === "paired-native-master-pin")) fail("HQ_ADMIN_IDENTITY_LOCAL_LOGIN_REQUIRED");
    if (saved && (!same(saved.local.source, local.source) || saved.organizationId !== c.organizationId || saved.destinationId !== c.destinationId)) fail("HQ_ADMIN_IDENTITY_BINDING_CHANGED");
    let account = saved?.account, proof = saved?.proof;
    if (!headquarters) {
      const mapped = securityStore.administratorDirectorBinding({ deviceId, localStoreId, staffId: selected });
      if (saved && saved.account.id !== mapped.accountId) fail("HQ_ADMIN_IDENTITY_BINDING_CHANGED");
      account = { id: mapped.accountId, role: "director", storeId: mapped.storeId, authorizationVersion: mapped.authorizationVersion };
      proof = { kind: "directory_staff_link", linkRevision: mapped.linkRevision };
    } else if (!account) {
      if (context.actor?.id !== selected || context.actor?.role !== "hq" || context.actor?.authorizationSource === "paired-native-master-pin") fail("HQ_ADMIN_IDENTITY_BINDING_REQUIRED");
      let access = credentials.getAccess(context.binding);
      if (!access && local.firstOwner) {
        await context.changeCredentials(() => preparedHeadquarters.handle({ action: "connection.prepared.login", storeId: localStoreId }, context));
        context.assertCurrent(); access = credentials.getAccess(context.binding);
      }
      if (!access || access.master || access.account?.role !== "hq" || access.account.storeId !== null) fail("HQ_ADMIN_IDENTITY_BINDING_REQUIRED");
      account = access.account;
      if (local.firstOwner && access.loginProvenance === "prepared_owner") proof = { kind: "initial_owner_receipt", localReceiptHash: local.firstOwner.receiptHash };
      else if (access.loginProvenance === "explicit_central_login") proof = { kind: "current_central_login", accountId: account.id,
        sessionHash: administratorIdentityRecoveryHash(access.sessionToken) };
      else fail("HQ_ADMIN_IDENTITY_BINDING_REQUIRED");
    }
    const contextPurpose = purpose === "reset_local_pin" ? "reset_local_pin" : "link_identity";
    const target = contextPurpose === "reset_local_pin" ? { accountId: account.id, role: account.role, storeId: account.storeId,
      staffId: selected, realmId: local.source.realmId, deviceId, localAuthVersion: local.staff.authVersion }
      : { accountId: account.id, role: account.role, storeId: account.storeId };
    const reply = await readContext(contextPurpose, target, context, protectedLogin), remote = reply.targetSummary;
    if (remote.role !== local.staff.role || remote.storeId !== centralStoreId || !Number.isSafeInteger(remote.authorizationVersion)) fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
    if (proof.kind === "initial_owner_receipt") {
      if (!local.firstOwner || reply.ownerReceipt?.accountId !== account.id || !reply.ownerReceipt?.pcId || !/^[a-f0-9]{64}$/.test(reply.ownerReceipt?.receiptHash ?? "")) fail("HQ_ADMIN_IDENTITY_BINDING_REQUIRED");
      proof = { ...proof, centralReceiptHash: reply.ownerReceipt.receiptHash, pcId: reply.ownerReceipt.pcId };
    }
    const binding = { local, organizationId: c.organizationId, destinationId: c.destinationId, centralStoreId,
      account: { ...account, ...(reply.account ?? {}), id: remote.accountId, authorizationVersion: remote.authorizationVersion },
      credentialVersion: remote.credentialVersion ?? saved?.credentialVersion ?? null, proof };
    // Adoption is exact-account and source bound. No role-only mapping and no
    // insertion into the ordinary employee/compensation directory occurs.
    journal.bind(binding); return binding;
  }
  async function withCredential(binding, context, use) {
    context.assertCurrent();
    const current = localTarget(binding.local.staff?.id);
    if (!same(current, binding.local)) fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
    const pointer = journal.pointerFor(binding.local.staff.id);
    if (pointer) {
      if (pointer.accountId !== binding.account.id || pointer.credentialVersion !== binding.credentialVersion
        || !same(pointer.source, binding.local.source)) fail("HQ_ADMIN_CREDENTIAL_BINDING_CHANGED");
      return custody.withSecret(pointer.candidate, use, { assertCurrent: context.assertCurrent });
    }
    if (headquarters && binding.proof.kind === "initial_owner_receipt" && binding.local.firstOwner) {
      return preparedHeadquarters.withOwnerCredential(context, use);
    }
    if (!headquarters) return selfRegistration.withCredentialForOwner({ staffId: binding.local.staff.id, context }, (password, saved) => {
      if (saved.accountId !== binding.account.id || saved.storeId !== binding.centralStoreId || saved.destinationId !== binding.destinationId) fail("HQ_ADMIN_CREDENTIAL_BINDING_CHANGED");
      return use(password);
    });
    fail("HQ_ADMIN_CREDENTIAL_UNAVAILABLE");
  }
  async function completeIdentityLink(record, context, exchange) {
    const binding = record.binding;
    const sessionCompletion = async () => {
      context.assertCurrent();
      const access = credentials.getAccess(context.binding);
      if (!access || access.master || context.actor?.id !== binding.local.staff.id || access.account?.id !== binding.account.id
        || access.account.role !== binding.account.role || access.account.storeId !== binding.account.storeId
        || access.account.authorizationVersion !== binding.account.authorizationVersion) fail("HQ_ADMIN_CREDENTIAL_UNAVAILABLE");
      const result = await exchange({ sessionToken: access.sessionToken }); context.assertCurrent();
      if (credentials.getAccess(context.binding) !== access) fail("HQ_ADMIN_IDENTITY_BINDING_CHANGED");
      return result;
    };
    if (binding.proof.kind === "current_central_login") return sessionCompletion();
    try { return await withCredential(binding, context, password => exchange({ currentPassword: password })); }
    catch (error) { if (error.code !== "HQ_ADMIN_CREDENTIAL_UNAVAILABLE") throw error; return sessionCompletion(); }
  }
  // An existing store PC has no applied employee mapping until its first
  // central login. Only its completed HQ-approved credential can bridge that
  // initial gap; an existing (even disabled) authority state must never do so.
  async function loginApprovedStore(context) {
    const c = getConnection(), local = localTarget(context.actor.id);
    const saved = journal.bindingFor(context.actor.id), pointer = journal.pointerFor(context.actor.id);
    const record = pointer && journal.get(pointer.requestId), result = record?.remote?.result;
    if (local.staff.role !== "director" || !c?.client?.administratorIdentity || !saved || !pointer || !record
      || saved.proof?.kind !== "manager_password_approval" || !saved.proof.pcId
      || record.purpose !== "approved_central_password" || record.requestId !== `manager-${saved.proof.requestId}`
      || !same(record.binding, saved) || !same(saved.local, local) || record.cancelRequested
      || saved.organizationId !== c.organizationId || saved.destinationId !== c.destinationId
      || !c.storeIds?.includes(saved.centralStoreId) || saved.account.role !== "director" || saved.account.storeId !== saved.centralStoreId
      || pointer.accountId !== saved.account.id || !same(pointer.source, local.source)
      || !same(pointer, record.credentialResult) || !same(pointer.candidate, record.candidate)
      || record.remote?.state !== "completed" || result?.credentialState !== "completed"
      || result.accountId !== pointer.accountId || result.credentialVersion !== pointer.credentialVersion
      || result.authorizationVersion !== pointer.authorizationVersion
      || ![pointer.credentialVersion, pointer.authorizationVersion].every(x => Number.isSafeInteger(x) && x > 0)
      || record.prepare.requestId !== saved.proof.requestId || record.prepare.accountId !== saved.account.id
      || record.prepare.loginName !== saved.account.loginName || record.prepare.storeId !== saved.centralStoreId
      || record.prepare.credentialVersion + 1 !== pointer.credentialVersion
      || record.prepare.credentialHash !== record.candidate?.credentialHash
      || !same(record.candidate?.binding, { organizationId: c.organizationId, accountId: saved.account.id,
        localStaffId: local.staff.id, realmId: local.source.realmId, deviceId, localStoreId, requestId: record.requestId,
        operationHash: administratorIdentityRecoveryHash({ requestId: record.requestId, binding: saved }),
        expectedCredentialVersion: record.prepare.credentialVersion })) fail("HQ_ADMIN_IDENTITY_BINDING_REQUIRED");
    const assertInitialCurrent = () => {
      context.assertCurrent();
      const current = getConnection();
      if (current.client !== c.client || current.organizationId !== c.organizationId || current.destinationId !== c.destinationId
        || !same(current.storeIds, c.storeIds) || securityStore.directoryAuthorityHasState({ deviceId, localStoreId })
        || !same(localTarget(context.actor.id), local) || !same(journal.bindingFor(context.actor.id), saved)
        || !same(journal.pointerFor(context.actor.id), pointer) || !same(journal.get(record.requestId), record)) fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
      journal.assertCurrent(record);
    };
    assertInitialCurrent();
    const reply = await readContext("link_identity", { accountId: saved.account.id, role: "director", storeId: saved.centralStoreId }, context, true);
    assertInitialCurrent();
    if (reply.targetSummary.credentialVersion !== pointer.credentialVersion
      || reply.targetSummary.authorizationVersion !== pointer.authorizationVersion) fail("HQ_ADMIN_CREDENTIAL_BINDING_CHANGED");
    const binding = { ...saved, credentialVersion: pointer.credentialVersion,
      account: { ...saved.account, authorizationVersion: pointer.authorizationVersion } };
    const matches = value => value && value.id === binding.account.id && value.role === "director"
      && value.storeId === binding.centralStoreId && value.authorizationVersion === pointer.authorizationVersion;
    let access = credentials.getAccess(context.binding), issued = null;
    if (access && (access.master || !matches(access.account))) fail("HQ_ADMIN_IDENTITY_BINDING_CHANGED");
    try {
      if (!access) await context.changeCredentials(async () => {
        await withCredential(binding, { ...context, assertCurrent: assertInitialCurrent }, async password => {
          await credentials.login({ loginName: binding.account.loginName, storeId: binding.centralStoreId, password
          }, { ...context, assertCurrent: assertInitialCurrent, loginProvenance: "protected_account" });
          issued = credentials.getAccess(context.binding);
        });
      });
      assertInitialCurrent(); access = credentials.getAccess(context.binding);
      if (!access || access.master || !matches(access.account)) fail("HQ_ADMIN_IDENTITY_BINDING_CHANGED");
      const connection = await runDirectory({ action: "directory.connection.status", storeId: localStoreId }, context);
      context.assertCurrent();
      if (connection?.authenticated !== true) fail("HQ_AUTH_LOGIN_REQUIRED");
      assertInitialCurrent();
      if (credentials.getAccess(context.binding) !== access || connection.organizationId !== c.organizationId
        || connection.destinationId !== c.destinationId || !matches(connection.account)) fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
      return { ok: true, connection };
    } catch (error) {
      // Never leave a newly issued session usable after a late source/account
      // mismatch. invalidate also revokes it, without touching another login.
      if (issued && credentials.getAccess(context.binding) === issued) credentials.invalidate();
      throw error;
    }
  }
  async function legacyAction(input, context) {
    if (!context.actor?.id || !["director", "hq"].includes(context.actor.role) || context.actor.authorizationSource === "paired-native-master-pin"
      || input.staffId && input.staffId !== context.actor.id) fail("HQ_ADMIN_IDENTITY_LOCAL_LOGIN_REQUIRED");
    const allowed = { "protected-login": ["action", "staffId"], "email-enroll": ["action", "staffId", "email"], "approved-credential-complete": ["action", "requestId"] }[input.action];
    if (!allowed || Object.keys(input).some(key => !allowed.includes(key))) fail("HQ_ADMIN_IDENTITY_INPUT_INVALID");
    if (input.action === "protected-login" && !headquarters
      && !securityStore.directoryAuthorityHasState({ deviceId, localStoreId })) return loginApprovedStore(context);
    // The first local HQ operator can use the already prepared, destination-
    // bound credential without enrolling a phone identity. Do not make normal
    // login depend on the optional identity provider being enabled. An adopted
    // account or rotated credential must keep its existing binding path.
    if (input.action === "protected-login" && headquarters) {
      const local = localTarget(context.actor.id), access = credentials.getAccess(context.binding);
      const isPreparedOwner = value => value && !value.master && value.loginProvenance === "prepared_owner"
        && value.account?.role === "hq" && value.account.storeId === null;
      if (local.firstOwner && !journal.bindingFor(context.actor.id) && !journal.pointerFor(context.actor.id)
        && (!access || isPreparedOwner(access))) {
        if (!access) await context.changeCredentials(() => preparedHeadquarters.handle({ action: "connection.prepared.login", storeId: localStoreId }, context));
        context.assertCurrent();
        if (!same(localTarget(context.actor.id), local) || journal.bindingFor(context.actor.id) || journal.pointerFor(context.actor.id))
          fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
        const preparedAccess = credentials.getAccess(context.binding), target = getConnection();
        if (!isPreparedOwner(preparedAccess)) fail("HQ_ADMIN_IDENTITY_BINDING_REQUIRED");
        const assertPreparedCurrent = () => {
          context.assertCurrent();
          if (!same(localTarget(context.actor.id), local) || journal.bindingFor(context.actor.id) || journal.pointerFor(context.actor.id)
            || getConnection().client !== target.client || getConnection().organizationId !== target.organizationId
            || getConnection().destinationId !== target.destinationId || credentials.getAccess(context.binding) !== preparedAccess)
            fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
        };
        assertPreparedCurrent();
        const connection = await runDirectory({ action: "directory.connection.status", storeId: localStoreId }, context);
        // The gateway may invalidate a revoked session; report that state
        // without silently signing in again or accepting a stale response.
        context.assertCurrent();
        if (connection?.authenticated !== true) fail("HQ_AUTH_LOGIN_REQUIRED");
        assertPreparedCurrent();
        if (connection.organizationId !== target.organizationId || connection.destinationId !== target.destinationId
          || connection.account?.id !== preparedAccess.account.id || connection.account.role !== "hq" || connection.account.storeId !== null
          || connection.account.authorizationVersion !== preparedAccess.account.authorizationVersion)
          fail("HQ_ADMIN_IDENTITY_TARGET_CHANGED");
        return { ok: true, connection };
      }
    }
    if (input.action === "approved-credential-complete") {
      const saved = credentials.passwordRequest(input.requestId, context), c = getConnection();
      let remote = await credentials.managePassword({ action: "status", storeId: saved.storeId, loginName: saved.loginName }, context);
      context.assertCurrent();
      if (remote.id !== saved.id || remote.accountId !== saved.accountId || remote.role !== context.actor.role
        || !["approved", "completed"].includes(remote.state) || remote.state === "approved" && remote.expiresAt <= now()
        || !Number.isSafeInteger(remote.credentialVersion)) fail("HQ_MANAGER_PASSWORD_CHANGED");
      const requestId = `manager-${remote.id}`;
      let record = journal.get(requestId);
      if (!record) {
        if (remote.state !== "approved") fail("HQ_ADMIN_CREDENTIAL_RESULT_INVALID");
        const local = localTarget(context.actor.id), response = await readContext("reset_central_password", { accountId: remote.accountId, role: remote.role,
          storeId: remote.storeId, credentialHash: "0".repeat(64) }, context);
        const a = response.account ?? { id: remote.accountId, loginName: remote.loginName, displayName: remote.displayName, role: remote.role, storeId: remote.storeId,
          authorizationVersion: response.targetSummary.authorizationVersion };
        if (response.targetSummary.credentialVersion !== remote.credentialVersion) fail("HQ_MANAGER_PASSWORD_CHANGED");
        const binding = { local, organizationId: c.organizationId, destinationId: c.destinationId, centralStoreId: remote.storeId,
          account: a, credentialVersion: remote.credentialVersion, proof: { kind: "manager_password_approval", requestId: remote.id, pcId: remote.pcId } };
        journal.bind(binding);
        const source = local.source, candidate = await custody.prepare({ organizationId: c.organizationId, accountId: a.id, localStaffId: local.staff.id,
          realmId: source.realmId, deviceId, localStoreId, requestId, operationHash: administratorIdentityRecoveryHash({ requestId, binding }),
          expectedCredentialVersion: remote.credentialVersion }, { assertCurrent: context.assertCurrent });
        record = journal.prepare({ requestId, purpose: "approved_central_password", binding, candidate,
          prepare: { schema: "BC-ADMINISTRATOR-APPROVED-CREDENTIAL-1", requestId: remote.id, accountId: a.id, loginName: remote.loginName,
            storeId: remote.storeId, credentialVersion: remote.credentialVersion, credentialHash: candidate.credentialHash } });
      }
      journal.assertCurrent(record); context.assertCurrent();
      remote = await custody.withSecret(record.candidate, newPassword => credentials.managePassword({ action: "complete",
        storeId: record.prepare.storeId, loginName: record.prepare.loginName, requestId: record.prepare.requestId, newPassword }, context), { assertCurrent: context.assertCurrent });
      context.assertCurrent(); journal.assertCurrent(record);
      if (remote.state !== "completed" || remote.id !== record.prepare.requestId || remote.accountId !== record.binding.account.id
        || remote.credentialHash !== record.candidate.credentialHash || remote.resultCredentialVersion !== record.prepare.credentialVersion + 1
        || !Number.isSafeInteger(remote.resultAuthorizationVersion)) fail("HQ_ADMIN_CREDENTIAL_RESULT_INVALID");
      record = journal.remote(record.requestId, { state: "completed", revision: remote.revision,
        result: { credentialState: "completed", accountId: remote.accountId, credentialVersion: remote.resultCredentialVersion,
          authorizationVersion: remote.resultAuthorizationVersion, completedAt: remote.completedAt } });
      await custody.withSecret(record.candidate, () => true, { assertCurrent: context.assertCurrent });
      record = journal.promoteCredential(record, record.remote.result);
      return { ok: true, passwordRequest: { id: remote.id, state: "completed" }, credential: { stored: !!record.credentialResult } };
    }
    const binding = await getBinding({ purpose: "link_identity", staffId: context.actor.id, context, protectedLogin: input.action === "protected-login" });
    if (input.action === "protected-login") {
      const access = credentials.getAccess(context.binding);
      if (access && (access.master || access.account?.id !== binding.account.id)) fail("HQ_ADMIN_IDENTITY_BINDING_CHANGED");
      if (!access || access.account.authorizationVersion !== binding.account.authorizationVersion) await context.changeCredentials(() => withCredential(binding, context, password => credentials.login({ loginName: binding.account.loginName,
        storeId: binding.account.storeId, password }, { ...context, loginProvenance: "protected_account" })));
      context.assertCurrent(); return { ok: true, connection: await runDirectory({ action: "directory.connection.status", storeId: localStoreId }, context) };
    }
    if (input.action === "email-enroll") {
      if (binding.account.role !== "director") fail("HQ_RECOVERY_EMAIL_UNAVAILABLE");
      if (!credentials.getAccess(context.binding)) await legacyAction({ action: "protected-login", staffId: context.actor.id }, context);
      const connection = await runDirectory({ action: "directory.connection.status", storeId: localStoreId }, context);
      const expectedDirectory = { organizationId: connection.organizationId, accountId: connection.account.id,
        authorizationVersion: connection.account.authorizationVersion, destinationId: connection.destinationId };
      const emailRecovery = await withCredential(binding, context, password => runDirectory({ action: "directory.recovery.email", storeId: localStoreId,
        expectedDirectory, request: { action: "enroll", email: input.email, currentPassword: password } }, context));
      return { ok: true, emailRecovery };
    }
    fail("HQ_ADMIN_IDENTITY_INPUT_INVALID");
  }
  return { getBinding, withCredential, completeIdentityLink, legacyAction, readContext };
}
