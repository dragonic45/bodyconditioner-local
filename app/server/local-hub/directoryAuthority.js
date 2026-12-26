import { authorityHash, validateAuthoritySnapshot, validateAuthorityRenewal, SERVER_AUTHORITY_RENEWAL_SCHEMA } from "../headquarters/directoryAuthorityProjection.js";
import { directoryId, directoryError as fail } from "../../src/domain/headquartersDirectory.js";
import { retainStoreTrialStatus, validateStoreTrialStatus } from "../../src/domain/storeTrial.js";
import { retainStorePlanProof, validateStorePlanProof } from "../../src/domain/storePlanGrant.js";
import { allowedStoreWorkOperationsForMode, retainStoreWorkEntitlementProof, validateStoreWorkEntitlementProof, storeMasterOverrideMatches } from "../../src/domain/storeWorkEntitlement.js";
import { retainPaperPolicy, validatePaperPolicyStatus } from "../../src/domain/customerPaperPolicy.js";
import { isMasterStoreActor } from "../../src/domain/masterStoreAccess.js";
import { allowsLocalPinWorkIdentity } from "../../src/domain/localPinWorkIdentity.js";
import { STORE_RELEASE_POLICY } from '../../src/domain/storeReleasePolicy.js';

// Native-only: snapshot must come from the gateway's fresh pinned exchange.
// No renderer action accepts a snapshot or replacement staff/PIN data.
export function createLocalDirectoryAuthority({ db, realmId, installationKind, now, getDeviceBinding, verifyGrant, audit }) {
  db.exec(`CREATE TABLE IF NOT EXISTS directory_authority_state (
    local_store_id TEXT PRIMARY KEY, value_json TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS directory_authority_receipts (
    operation_id TEXT PRIMARY KEY, actor_staff_id TEXT NOT NULL, local_store_id TEXT NOT NULL,
    request_hash TEXT NOT NULL, value_json TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS store_trial_state (
    local_store_id TEXT PRIMARY KEY, value_json TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS store_plan_proofs (
    scope_key TEXT PRIMARY KEY, value_json TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS store_work_entitlement_proofs (
    scope_key TEXT PRIMARY KEY, value_json TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS store_work_entitlement_denials (
    scope_key TEXT PRIMARY KEY, value_json TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS customer_paper_policy (
    scope_key TEXT PRIMARY KEY, value_json TEXT NOT NULL
  )`);
  const stateFor = storeId => {
    const row = db.prepare("SELECT value_json FROM directory_authority_state WHERE local_store_id = ?").get(storeId);
    return row ? JSON.parse(row.value_json) : null;
  };
  const staffFor = id => db.prepare("SELECT * FROM staff_credentials WHERE staff_id = ?").get(id);
  const view = row => ({ staffId: row.staff_id, displayName: row.display_name, role: row.role,
    employmentState: row.employment_state, authVersion: Number(row.staff_auth_version) });
  function masterAuthority(input, actor, binding, state, { includeRole = false } = {}) {
    if (!isMasterStoreActor(actor)) return null;
    const m = actor.masterStoreContext;
    if (!binding || !state?.source || m.organizationId !== binding.organizationId || m.centralStoreId !== binding.centralStoreId
      || m.localStoreId !== input.localStoreId || m.realmId !== realmId || m.deviceId !== input.deviceId
      || (input.requesterDeviceId && m.deviceId !== input.requesterDeviceId)
      || (input.organizationId && m.organizationId !== input.organizationId)
      || (input.centralStoreId && m.centralStoreId !== input.centralStoreId)
      || (input.destinationId && binding.destinationId !== input.destinationId)) fail("HQ_MASTER_SCOPE_CHANGED");
    return { source: state.source, author: { staffId: actor.staffId, accountId: m.accountId,
      authorizationVersion: m.authorizationVersion, masterSessionId: m.centralSessionId, ...(includeRole ? { role: "hq" } : {}) }, linkRevision: state.linkRevision };
  }
  function deviceFor(input) {
    const device = getDeviceBinding(input.deviceId);
    if (installationKind !== "store" || !device || device.status !== "active" || device.platform !== "pc"
      || device.storeId !== input.localStoreId) fail("HQ_AUTHORITY_PC_REQUIRED");
    return device;
  }
  function actorFor(input) {
    const verified = verifyGrant({ authGrantId: input.authGrantId, deviceId: input.deviceId, storeId: input.localStoreId, requiredRoles: ["director", "hq"] });
    const device = deviceFor(input);
    if (verified?.ok !== true) fail("HQ_AUTHORITY_PC_REQUIRED");
    if (!/^[a-f0-9]{64}$/.test(input.destinationId)) fail("HQ_AUTHORITY_DESTINATION_CHANGED");
    return { actor: verified, device };
  }
  function followState(input) {
    const device = deviceFor(input), state = stateFor(input.localStoreId);
    if (!state?.automatic || !state.source) return null;
    const source = state.source;
    if (source.realmId !== realmId || source.localStoreId !== input.localStoreId || source.deviceId !== input.deviceId
      || source.authorityInstanceId !== device.authorityInstanceId || source.grantEpoch !== device.grantEpoch
      || source.keyFingerprint !== device.publicKeyFingerprint) fail("HQ_SOURCE_DEVICE_CHANGED");
    return { organizationId: state.organizationId, centralStoreId: state.storeId, destinationId: state.destinationId,
      expectedStateHash: authorityHash(state), lastAutomatic: state.lastAutomatic ?? null };
  }
  function hasState(input) {
    deviceFor(input);
    return !!db.prepare("SELECT 1 FROM directory_authority_state WHERE local_store_id = ?").get(input.localStoreId);
  }
  function emailLoginContext(input, account) {
    const binding = followState(input), state = stateFor(input.localStoreId);
    if (!binding || binding.organizationId !== account?.organizationId || binding.centralStoreId !== account?.storeId
      || binding.destinationId !== input.destinationId || account.employmentState !== "active" || account.identityState !== "ready") fail("HQ_EMAIL_STAFF_LINK_REQUIRED");
    const targets = state.staff.filter(s => s.accountId === account.id);
    if (targets.length !== 1 || !targets[0].linked || !targets[0].scopeAllowed
      || targets[0].employmentState !== "active" || targets[0].identityState !== "ready" || targets[0].role !== account.role
      || targets[0].authorizationVersion !== account.authorizationVersion
      || state.staff.filter(s => s.staffId === targets[0].staffId).length !== 1) fail("HQ_EMAIL_STAFF_LINK_REQUIRED");
    const staff = staffFor(targets[0].staffId);
    if (!staff || staff.store_id !== input.localStoreId || staff.role !== account.role || staff.employment_state !== "active") fail("HQ_EMAIL_STAFF_LINK_REQUIRED");
    return { staffId: staff.staff_id, role: staff.role, authVersion: Number(staff.staff_auth_version), binding };
  }
  function pcCurrentAccountMapping(input) {
    const actor = verifyGrant({ authGrantId: input.authGrantId, deviceId: input.deviceId, storeId: input.localStoreId,
      requiredRoles: ['director', 'therapist'] });
    if (!actor?.ok) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
    const binding = followState(input), state = stateFor(input.localStoreId);
    const people = state?.staff?.filter(person => person.staffId === actor.staffId) ?? [];
    if (!binding || people.length !== 1) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
    const person = people[0];
    const account = { id: person.accountId, organizationId: binding.organizationId, storeId: binding.centralStoreId,
      role: person.role, employmentState: person.employmentState, identityState: person.identityState,
      authorizationVersion: person.authorizationVersion };
    const linked = emailLoginContext({ ...input, destinationId: binding.destinationId }, account);
    if (linked.staffId !== actor.staffId || linked.role !== actor.role) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
    return { organizationId: binding.organizationId, centralStoreId: binding.centralStoreId, centralAccountId: account.id,
      centralAuthorizationVersion: account.authorizationVersion, localStaffId: linked.staffId,
      localStaffAuthVersion: linked.authVersion, localStoreId: input.localStoreId, role: linked.role };
  }
  // After an ordinary LAN employee PIN sign-in, a website member may ask
  // whether this exact employee is that member. The directory stays on this
  // PC. No name comparison, account creation, privilege change or remote grant.
  function fieldMembership({ authGrantId, deviceId, localStoreId, sessionId }) {
    const actor = verifyGrant({ authGrantId, deviceId, storeId: localStoreId,
      requiredRoles: ['director', 'therapist'] });
    const device = getDeviceBinding(deviceId);
    if (actor?.ok !== true || actor.kind !== 'request' || actor.deviceId !== deviceId ||
      actor.realmId !== realmId || actor.storeId !== localStoreId || device?.status !== 'active' ||
      device.customerOnly || !['android', 'foldable'].includes(device.platform) ||
      device.storeId !== localStoreId || actor.grantEpoch !== device.grantEpoch ||
      typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
    const state = stateFor(localStoreId);
    const candidates = state?.staff?.filter(person => person.staffId === actor.staffId) ?? [];
    if (!state?.source?.deviceId || candidates.length !== 1) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
    const pc = { deviceId: state.source.deviceId, localStoreId };
    const binding = followState(pc);
    const member = candidates[0];
    if (!binding || !Number.isSafeInteger(member.authorizationVersion) || member.authorizationVersion < 1)
      fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
    const link = emailLoginContext({ ...pc, destinationId: binding.destinationId }, {
      id: member.accountId, organizationId: binding.organizationId, storeId: binding.centralStoreId,
      role: member.role, employmentState: member.employmentState, identityState: member.identityState,
      authorizationVersion: member.authorizationVersion,
    });
    if (link.staffId !== actor.staffId || link.role !== actor.role) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
    return authorityHash(['BC-FIELD-MEMBER-1', sessionId, realmId, localStoreId, deviceId,
      actor.staffId, link.authVersion, actor.role, binding.organizationId, binding.centralStoreId,
      member.accountId, member.authorizationVersion]);
  }
  function validatePcApprovedAccountMapping(input, mapping) {
    const linked = emailLoginContext(input, { id: mapping.centralAccountId, organizationId: mapping.organizationId,
      storeId: mapping.centralStoreId, role: mapping.role, authorizationVersion: mapping.centralAuthorizationVersion,
      employmentState: 'active', identityState: 'ready' });
    if (mapping.localStoreId !== input.localStoreId || linked.staffId !== mapping.localStaffId
      || linked.role !== mapping.role || linked.authVersion !== mapping.localStaffAuthVersion) fail('HQ_EMAIL_STAFF_LINK_REQUIRED');
    return { ...mapping };
  }
  // Only the native login completion calls this with a fresh pinned server
  // projection and the account just authenticated by that server. Restore one
  // exact existing author; never infer identity from names or alter credentials.
  function recoverCentralLoginMapping(input) {
    const deny = () => fail("HQ_EMAIL_STAFF_LINK_REQUIRED");
    if (typeof input.assertCurrent !== "function") deny();
    const snapshot = structuredClone(validateAuthoritySnapshot(input.snapshot));
    db.exec("BEGIN IMMEDIATE");
    try {
      if (input.assertCurrent() === false) deny();
      const device = deviceFor(input), source = snapshot.source, account = input.account;
      if (!/^[a-f0-9]{64}$/.test(input.destinationId ?? "")
        || source.realmId !== realmId || source.localStoreId !== input.localStoreId || source.deviceId !== input.deviceId
        || source.authorityInstanceId !== device.authorityInstanceId || source.grantEpoch !== device.grantEpoch
        || source.keyFingerprint !== device.publicKeyFingerprint) fail("HQ_SOURCE_DEVICE_CHANGED");
      if (!account || snapshot.organizationId !== account.organizationId || snapshot.storeId !== account.storeId
        || snapshot.storeState !== "active" || !["director", "therapist"].includes(account.role)
        || account.employmentState !== "active" || account.identityState !== "ready"
        || !Number.isSafeInteger(account.revision) || account.revision < 1) deny();
      const matches = snapshot.staff.filter(s => s.accountId === account.id);
      if (matches.length !== 1) deny();
      const target = matches[0], local = staffFor(target.staffId), state = stateFor(input.localStoreId);
      if (!target.scopeAllowed || target.role !== account.role || target.employmentState !== "active" || target.identityState !== "ready"
        || target.accountRevision !== account.revision || target.authorizationVersion !== account.authorizationVersion
        || !local || local.store_id !== input.localStoreId || local.role !== target.role || local.employment_state !== "active") deny();
      if (state && (!state.automatic || !state.source || authorityHash(state.source) !== authorityHash(source)
        || state.organizationId !== snapshot.organizationId || state.storeId !== snapshot.storeId || state.destinationId !== input.destinationId
        || snapshot.linkRevision < state.linkRevision || snapshot.storeRevision < state.storeRevision)) deny();
      const previous = (state?.staff ?? []).filter(s => s.staffId === target.staffId || s.accountId === account.id);
      if (previous.length) {
        if (previous.length !== 1 || previous[0].staffId !== target.staffId || previous[0].accountId !== account.id
          || !previous[0].linked || !previous[0].scopeAllowed || previous[0].role !== account.role
          || previous[0].employmentState !== "active" || previous[0].identityState !== "ready"
          || previous[0].accountRevision !== account.revision || previous[0].authorizationVersion !== account.authorizationVersion) deny();
        const result = emailLoginContext(input, account);
        db.exec("COMMIT"); return { recovered: false, ...result };
      }
      const at = new Date(now()).toISOString();
      const next = { ...(state ?? {}), organizationId: snapshot.organizationId, storeId: snapshot.storeId, destinationId: input.destinationId,
        linkRevision: snapshot.linkRevision, storeRevision: snapshot.storeRevision, source, automatic: true, snapshotHash: null,
        staff: [...(state?.staff ?? []), { ...target, centralHash: authorityHash(target), linked: true }] };
      db.prepare("INSERT INTO directory_authority_state VALUES (?, ?) ON CONFLICT(local_store_id) DO UPDATE SET value_json = excluded.value_json")
        .run(input.localStoreId, JSON.stringify(next));
      audit({ actor: target.staffId, device: input.deviceId, action: "central_login_mapping_recovered", result: "ok", reason: `account:${account.id};link:${snapshot.linkRevision};at:${at}` });
      if (input.assertCurrent() === false) deny();
      const result = emailLoginContext(input, account);
      db.exec("COMMIT"); return { recovered: true, ...result };
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  // Native command processing binds to the current approved source without
  // exposing the source record or expanding the renderer's follow-state DTO.
  function closeRedeliveryBinding(input) {
    const binding = followState(input);
    return binding ? { ...binding, sourceHash: authorityHash(stateFor(input.localStoreId).source) } : null;
  }
  function directorRecoveryContext(input, staffId) {
    const binding = followState(input), state = stateFor(input.localStoreId), local = staffFor(staffId);
    const target = state?.staff.find(s => s.staffId === staffId && s.linked);
    if (!binding || !local || local.store_id !== input.localStoreId || local.role !== "director" || local.employment_state !== "active"
      || !target || target.role !== "director" || target.employmentState !== "active" || !target.scopeAllowed || target.identityState !== "ready") fail("HQ_PIN_RECOVERY_LINK_REQUIRED");
    return { organizationId: binding.organizationId, storeId: binding.centralStoreId, destinationId: binding.destinationId,
      source: state.source, linkRevision: state.linkRevision, staffId, accountId: target.accountId,
      accountRevision: target.accountRevision, authorizationVersion: target.authorizationVersion,
      localAuthVersion: Number(local.staff_auth_version), displayName: local.display_name };
  }
  function inspect(input, automatic = false) {
    const snapshot = structuredClone(validateAuthoritySnapshot(input.snapshot));
    const { actor, device } = automatic ? { actor: null, device: deviceFor(input) } : actorFor(input);
    const source = snapshot.source;
    if (source.realmId !== realmId || source.localStoreId !== input.localStoreId || source.deviceId !== input.deviceId
      || source.authorityInstanceId !== device.authorityInstanceId || source.grantEpoch !== device.grantEpoch
      || source.keyFingerprint !== device.publicKeyFingerprint) fail("HQ_SOURCE_DEVICE_CHANGED");
    const previous = stateFor(input.localStoreId);
    if (automatic) {
      const binding = followState(input);
      if (!binding || input.expectedStateHash !== binding.expectedStateHash) fail("HQ_AUTHORITY_REVIEW_CHANGED");
    }
    if (previous && (previous.organizationId !== snapshot.organizationId || previous.storeId !== snapshot.storeId)) fail("HQ_AUTHORITY_DESTINATION_CHANGED");
    let connectionRenewal = null;
    if (previous && previous.destinationId !== input.destinationId) {
      if (automatic || !input.renewal) fail("HQ_AUTHORITY_DESTINATION_CHANGED");
      const { proof, previousDestinationId, destinationId } = input.renewal;
      validateAuthorityRenewal(proof);
      if (!previous.automatic || !previous.source || previousDestinationId !== previous.destinationId || destinationId !== input.destinationId
        || !/^[a-f0-9]{64}$/.test(previousDestinationId) || authorityHash(proof.snapshot) !== authorityHash(snapshot)
        || authorityHash(previous.source) !== authorityHash(snapshot.source)) fail("HQ_AUTHORITY_DESTINATION_CHANGED");
      connectionRenewal = { ...(proof.schema === SERVER_AUTHORITY_RENEWAL_SCHEMA
        ? { kind: "server", previousFingerprint256: proof.previousFingerprint256, fingerprint256: proof.fingerprint256 }
        : { pcId: proof.pcId, pcName: proof.pcName, pcRevision: proof.pcRevision }),
        approvedAt: proof.approvedAt, renewalRequestHash: proof.renewalRequestHash, previousDestinationId, destinationId };
    } else if (input.renewal) fail("HQ_AUTHORITY_REVIEW_CHANGED");
    if (previous && (snapshot.linkRevision < previous.linkRevision || snapshot.storeRevision < previous.storeRevision)) fail("HQ_AUTHORITY_STALE");
    const staff = db.prepare("SELECT * FROM staff_credentials WHERE store_id = ? ORDER BY staff_id").all(input.localStoreId);
    const changes = [], managed = [], blockers = [];
    for (const central of snapshot.staff) {
      const local = staff.find(s => s.staff_id === central.staffId), old = previous?.staff.find(s => s.staffId === central.staffId);
      if (!local) { blockers.push({ code: "HQ_AUTHORITY_LOCAL_STAFF_MISSING", staffId: central.staffId, displayName: central.displayName }); continue; }
      if (old && old.accountId !== central.accountId) { blockers.push({ code: "HQ_AUTHORITY_REASSIGNMENT_REQUIRED", staffId: central.staffId, displayName: local.display_name }); continue; }
      if (automatic && !old) { blockers.push({ code: "HQ_AUTHORITY_NEW_LINK_REVIEW", staffId: central.staffId, displayName: local.display_name }); continue; }
      if (old && (central.accountRevision < old.accountRevision || central.authorizationVersion < old.authorizationVersion
        || central.accountRevision === old.accountRevision && authorityHash(central) !== old.centralHash)) fail("HQ_AUTHORITY_STALE");
      const reason = snapshot.storeState !== "active" ? "store-inactive" : !central.scopeAllowed ? "scope-removed" : "linked";
      const after = { staffId: local.staff_id, displayName: central.displayName, role: central.role,
        employmentState: reason === "linked" ? central.employmentState : "leave", authVersion: Number(local.staff_auth_version) };
      const permissionChanged = local.role !== after.role || local.employment_state !== after.employmentState
        || !!old && central.authorizationVersion !== old.authorizationVersion;
      if (permissionChanged) after.authVersion++;
      const before = view(local);
      changes.push({ staffId: local.staff_id, before, after, permissionChanged, changed: authorityHash(before) !== authorityHash(after), reason,
        firstLink: !old, centralPasswordRequired: false });
      managed.push({ ...central, centralHash: authorityHash(central), linked: true });
    }
    // Removing a managed link never restores independent local privileges.
    for (const old of previous?.staff ?? []) if (!snapshot.staff.some(s => s.staffId === old.staffId && (!automatic || s.accountId === old.accountId))) {
      const local = staff.find(s => s.staff_id === old.staffId);
      if (!local) { blockers.push({ code: "HQ_AUTHORITY_LOCAL_STAFF_MISSING", staffId: old.staffId, displayName: old.displayName }); continue; }
      const before = view(local), after = { ...before, employmentState: local.employment_state === "departed" ? "departed" : "leave" };
      const permissionChanged = after.employmentState !== before.employmentState || old.linked;
      if (permissionChanged) after.authVersion++;
      changes.push({ staffId: old.staffId, before, after, permissionChanged, changed: authorityHash(before) !== authorityHash(after), reason: "link-removed", firstLink: false, centralPasswordRequired: false });
      managed.push({ ...old, linked: false });
    }
    const effective = staff.map(s => changes.find(c => c.staffId === s.staff_id)?.after ?? view(s));
    // The initial handover needs an available manager. Once connected, central
    // revocation must not be defeated by being the last remaining manager.
    if (!automatic && !effective.some(s => s.employmentState === "active" && ["hq", "director"].includes(s.role))) blockers.push({ code: "HQ_AUTHORITY_LAST_MANAGER_REQUIRED" });
    const unchanged = staff.filter(s => !managed.some(m => m.staffId === s.staff_id)).map(view);
    const basis = { actorId: actor?.staffId ?? null, actorAuthVersion: actor ? actor.masterStoreContext?.authorizationVersion ?? Number(staffFor(actor.staffId).staff_auth_version) : null,
      destinationId: input.destinationId, snapshot, previous, current: staff.map(view), ...(connectionRenewal ? { connectionRenewal } : {}) };
    const preview = { organizationId: snapshot.organizationId, storeId: snapshot.storeId, linkRevision: snapshot.linkRevision,
      previewHash: authorityHash(basis), changes, unchanged, blockers, canApply: !blockers.length,
      lastApplied: previous?.lastReceipt ?? null, automatic: previous?.automatic === true, lastAutomatic: previous?.lastAutomatic ?? null,
      ...(connectionRenewal ? { connectionRenewal } : {}) };
    return { snapshot, actor, managed, preview, previous };
  }
  function writeChanges(changes, at) {
    for (const change of changes) if (change.changed) {
      const s = change.after;
      db.prepare(`UPDATE staff_credentials SET display_name = ?, role = ?, employment_state = ?, staff_auth_version = ?, updated_at = ? WHERE staff_id = ?`)
        .run(s.displayName, s.role, s.employmentState, s.authVersion, at, s.staffId);
      if (change.permissionChanged) db.prepare("UPDATE sessions SET consumed_at_ms = ? WHERE staff_id = ? AND consumed_at_ms IS NULL").run(now(), s.staffId);
    }
  }
  function saveState(input, snapshot, managed, receipt, lastAutomatic = null) {
    const lastConnectionRenewal = receipt?.connectionRenewal ?? stateFor(input.localStoreId)?.lastConnectionRenewal;
    const state = { organizationId: snapshot.organizationId, storeId: snapshot.storeId, destinationId: input.destinationId,
      linkRevision: snapshot.linkRevision, storeRevision: snapshot.storeRevision, staff: managed, lastReceipt: receipt,
      source: snapshot.source, automatic: true, snapshotHash: authorityHash(snapshot), lastAutomatic,
      ...(lastConnectionRenewal ? { lastConnectionRenewal } : {}) };
    db.prepare("INSERT INTO directory_authority_state VALUES (?, ?) ON CONFLICT(local_store_id) DO UPDATE SET value_json = excluded.value_json").run(input.localStoreId, JSON.stringify(state));
  }
  function requestHash(input) {
    return authorityHash({ operationId: input.operationId, expectedPreviewHash: input.expectedPreviewHash,
      destinationId: input.destinationId, organizationId: input.organizationId, storeId: input.centralStoreId, localStoreId: input.localStoreId });
  }
  function receipt(input) {
    const { actor } = actorFor(input);
    if (!directoryId(input.operationId) || !/^[a-f0-9]{64}$/.test(input.expectedPreviewHash)) fail("HQ_DIRECTORY_REQUEST_INVALID");
    const row = db.prepare("SELECT * FROM directory_authority_receipts WHERE operation_id = ?").get(input.operationId);
    if (!row) return null;
    if (row.actor_staff_id !== actor.staffId || row.local_store_id !== input.localStoreId || row.request_hash !== requestHash(input)) fail("HQ_DIRECTORY_OPERATION_REUSED");
    return JSON.parse(row.value_json);
  }
  function apply(input) {
    if (input.confirmed !== true) fail("HQ_DIRECTORY_CONFIRMATION_REQUIRED");
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = receipt(input);
      if (existing) { db.exec("COMMIT"); return existing; }
      const checked = inspect(input), { preview, snapshot, actor, managed } = checked;
      if (input.organizationId !== snapshot.organizationId || input.centralStoreId !== snapshot.storeId) fail("HQ_AUTHORITY_DESTINATION_CHANGED");
      if (preview.previewHash !== input.expectedPreviewHash) fail("HQ_AUTHORITY_REVIEW_CHANGED");
      if (!preview.canApply) fail(preview.blockers[0].code);
      const at = new Date(now()).toISOString();
      writeChanges(preview.changes, at);
      const result = { applied: true, operationId: input.operationId, previewHash: preview.previewHash,
        appliedAt: at, changedCount: preview.changes.filter(c => c.changed).length,
        linkedCount: snapshot.staff.length, loginRequired: preview.changes.some(c => c.staffId === actor.staffId && c.permissionChanged),
        ...(preview.connectionRenewal ? { connectionRenewal: preview.connectionRenewal } : {}) };
      saveState(input, snapshot, managed, result);
      db.prepare("INSERT INTO directory_authority_receipts VALUES (?, ?, ?, ?, ?)").run(input.operationId, actor.staffId, input.localStoreId, requestHash(input), JSON.stringify(result));
      audit({ actor: actor.staffId, device: input.deviceId, action: preview.connectionRenewal ? "directory_authority_connection_renewed" : "directory_authority_applied", result: "ok",
        reason: `operation:${input.operationId};link:${snapshot.linkRevision};changed:${result.changedCount}` });
      db.exec("COMMIT"); return result;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  // Private native worker only; no renderer route accepts snapshots or calls
  // this method. Known pairs update atomically even if NEW pairs need review.
  function applyAutomatic(input) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const { snapshot, preview, managed, previous } = inspect(input, true);
      if (input.organizationId !== snapshot.organizationId || input.centralStoreId !== snapshot.storeId) fail("HQ_AUTHORITY_DESTINATION_CHANGED");
      const changedCount = preview.changes.filter(c => c.changed).length;
      const review = preview.blockers.map(({ code, staffId }) => ({ code, staffId }));
      if (previous.snapshotHash === authorityHash(snapshot) && !changedCount) {
        db.exec("COMMIT"); return { applied: false, changedCount: 0, reviewCount: review.length };
      }
      const at = new Date(now()).toISOString();
      // Retain fences for missing local rows rather than forgetting ownership.
      for (const old of previous.staff) if (!managed.some(s => s.staffId === old.staffId)) managed.push(old);
      writeChanges(preview.changes, at);
      saveState(input, snapshot, managed, previous.lastReceipt, { appliedAt: at, changedCount, review });
      audit({ actor: null, device: input.deviceId, action: "directory_authority_followed", result: "ok",
        reason: `link:${snapshot.linkRevision};changed:${changedCount};review:${review.length}` });
      db.exec("COMMIT"); return { applied: true, changedCount, reviewCount: review.length };
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function assertMetadataAllowed(staffId, fields) {
    const local = staffFor(staffId);
    if (!local || !stateFor(local.store_id)?.staff.some(s => s.staffId === staffId)) return;
    const comparable = { displayName: local.display_name, storeId: local.store_id, role: local.role, employmentState: local.employment_state };
    if (Object.keys(comparable).some(k => fields[k] !== undefined && fields[k] !== comparable[k])) fail("HQ_AUTHORITY_MANAGED_STAFF");
  }
  function enrollmentContext(input) {
    const { actor, device } = actorFor(input), binding = followState(input), state = stateFor(input.localStoreId);
    if (!binding || binding.organizationId !== input.organizationId || binding.centralStoreId !== input.centralStoreId
      || binding.destinationId !== input.destinationId) fail("HQ_AUTHORITY_LINK_REQUIRED");
    if (masterAuthority(input, actor, binding, state)) {
      if (actor.staffId !== input.centralActorId) fail("HQ_STAFF_ENROLLMENT_MANAGER_REQUIRED");
      return { actor, device, state };
    }
    const manager = state.staff.find(s => s.staffId === actor.staffId && s.accountId === input.centralActorId && s.linked);
    if (!manager || !manager.scopeAllowed || manager.employmentState !== "active"
      || !["director", "hq"].includes(manager.role)) fail("HQ_STAFF_ENROLLMENT_MANAGER_REQUIRED");
    return { actor, device, state };
  }
  // Called synchronously by native custody only. The central author is derived
  // from the applied mapping, never supplied by the renderer. Offline approval
  // uses last-known authority; the server checks current authority at delivery.
  function approveClose(input) {
    const { actor } = actorFor(input), binding = followState(input), state = stateFor(input.localStoreId);
    if (!binding || binding.organizationId !== input.organizationId || binding.centralStoreId !== input.centralStoreId
      || binding.destinationId !== input.destinationId) fail("HQ_AUTHORITY_LINK_REQUIRED");
    const master = masterAuthority(input, actor, binding, state);
    if (master) { if (actor.staffId !== input.confirmerId) fail("HQ_CLOSE_APPROVER_CHANGED"); return master; }
    const manager = state.staff.find(s => s.staffId === actor.staffId && s.linked);
    const local = staffFor(actor.staffId);
    if (actor.staffId !== input.confirmerId || local?.role !== "director" || local.employment_state !== "active"
      || !manager || manager.role !== "director" || manager.employmentState !== "active"
      || manager.identityState !== "ready" || !manager.scopeAllowed) fail("HQ_CLOSE_APPROVER_CHANGED");
    return { source: state.source, author: { staffId: manager.staffId, accountId: manager.accountId,
      authorizationVersion: manager.authorizationVersion }, linkRevision: state.linkRevision };
  }
  // Self read acknowledgement only. No manager impersonation or renderer-
  // selected central account; current local PIN grant and approved mapping win.
  function employeeDocumentAuthority(input) {
    const actor = verifyGrant({ authGrantId: input.authGrantId, deviceId: input.deviceId, storeId: input.localStoreId });
    const binding = followState(input), state = stateFor(input.localStoreId);
    if (!actor?.ok || !binding || binding.organizationId !== input.organizationId || binding.centralStoreId !== input.centralStoreId
      || binding.destinationId !== input.destinationId) fail("HQ_AUTHORITY_LINK_REQUIRED");
    const master = masterAuthority(input, actor, binding, state); if (master) return master;
    const person = state.staff.find(s => s.staffId === actor.staffId && s.linked), local = staffFor(actor.staffId);
    if (!person || !person.scopeAllowed || person.employmentState !== "active" || !allowsLocalPinWorkIdentity(person)
      || local?.employment_state !== "active" || local.role !== person.role) fail("HQ_EMPLOYEE_AUTHORITY_CHANGED");
    return { source: state.source, author: { staffId: person.staffId, accountId: person.accountId,
      authorizationVersion: person.authorizationVersion }, linkRevision: state.linkRevision };
  }
  // The requesting PIN may belong to an authenticated paired phone. Only the
  // separately supplied native PC identity can attest the central store link.
  function storeTrialAuthority(input) {
    const requester = getDeviceBinding(input.requesterDeviceId);
    const actor = verifyGrant({ authGrantId: input.authGrantId, deviceId: input.requesterDeviceId, storeId: input.localStoreId, requiredRoles: ["director"] });
    if (!requester || requester.status !== "active" || requester.storeId !== input.localStoreId || !actor?.ok) fail("HQ_STORE_TRIAL_DIRECTOR_REQUIRED");
    const binding = followState(input), state = stateFor(input.localStoreId), local = staffFor(actor.staffId);
    const master = masterAuthority(input, actor, binding, state); if (master) return master;
    if (local?.role !== "director" || local.employment_state !== "active") fail("HQ_STORE_TRIAL_DIRECTOR_REQUIRED");
    if (!binding || binding.organizationId !== input.organizationId || binding.centralStoreId !== input.centralStoreId
      || binding.destinationId !== input.destinationId) fail("HQ_AUTHORITY_LINK_REQUIRED");
    const person = state.staff.find(s => s.staffId === actor.staffId && s.linked);
    if (!person || person.role !== "director" || person.employmentState !== "active" || person.identityState !== "ready" || !person.scopeAllowed) fail("HQ_STORE_TRIAL_DIRECTOR_REQUIRED");
    return { source: state.source, author: { staffId: person.staffId, accountId: person.accountId,
      authorizationVersion: person.authorizationVersion }, linkRevision: state.linkRevision };
  }
  function readStoreTrialStatus(input) {
    storeTrialAuthority(input);
    const row = db.prepare("SELECT value_json FROM store_trial_state WHERE local_store_id = ?").get(input.localStoreId);
    if (!row) return null;
    const status = validateStoreTrialStatus(JSON.parse(row.value_json));
    if (status.organizationId !== input.organizationId || status.storeId !== input.centralStoreId) fail("HQ_STORE_TRIAL_SCOPE_CHANGED");
    return status;
  }
  function storePlanAuthority(input) {
    const requester = getDeviceBinding(input.requesterDeviceId);
    const actor = verifyGrant({ authGrantId: input.authGrantId, deviceId: input.requesterDeviceId, storeId: input.localStoreId,
      requiredRoles: input.action === "issue" ? ["director"] : ["director", "therapist"] });
    if (!requester || requester.status !== "active" || requester.storeId !== input.localStoreId || !actor?.ok) fail("HQ_STORE_PLAN_FORBIDDEN");
    const binding = followState(input), state = stateFor(input.localStoreId), local = staffFor(actor.staffId);
    const master = masterAuthority(input, actor, binding, state); if (master) return master;
    if (!binding || binding.organizationId !== input.organizationId || binding.centralStoreId !== input.centralStoreId || binding.destinationId !== input.destinationId) fail("HQ_AUTHORITY_LINK_REQUIRED");
    const person = state.staff.find(s => s.staffId === actor.staffId && s.linked);
    if (!person || !["director", "therapist"].includes(person.role) || !person.scopeAllowed || person.employmentState !== "active" || !allowsLocalPinWorkIdentity(person)
      || local?.employment_state !== "active" || local.role !== person.role || input.action === "issue" && person.role !== "director") fail("HQ_STORE_PLAN_FORBIDDEN");
    return { source: state.source, author: { staffId: person.staffId, accountId: person.accountId, authorizationVersion: person.authorizationVersion }, linkRevision: state.linkRevision };
  }
  const planScope = input => JSON.stringify([input.localStoreId, input.organizationId, input.centralStoreId, input.destinationId]);
  const workScope = input => JSON.stringify([input.localStoreId, input.organizationId, input.centralStoreId, input.destinationId]);
  const legacyWorkScope = input => JSON.stringify([input.localStoreId, input.organizationId, input.centralStoreId, input.destinationId, "legacy"]);
  const workActorScope = (input, authority) => JSON.stringify([input.localStoreId, input.organizationId, input.centralStoreId, input.destinationId,
    authority.author.staffId, authority.author.accountId, authority.author.authorizationVersion,
    ...(authority.author.masterSessionId ? [authority.author.masterSessionId] : [])]);
  const workMasterScope = (input, authority) => `master:${workActorScope(input, authority)}`;
  const currentWorkActor = input => verifyGrant({ authGrantId: input.authGrantId, deviceId: input.requesterDeviceId,
    storeId: input.localStoreId, requiredRoles: ["director", "therapist"] });
  const actorScopedWorkDenial = code => code === "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN";
  function readStorePlanProof(input) {
    const authority = storePlanAuthority({ ...input, action: "status" });
    const row = db.prepare("SELECT value_json FROM store_plan_proofs WHERE scope_key = ?").get(planScope(input));
    if (!row) return null;
    const proof = validateStorePlanProof(JSON.parse(row.value_json)), p = proof.payload;
    if (p.organizationId !== input.organizationId || p.storeId !== input.centralStoreId || p.destinationId !== input.destinationId) fail("HQ_STORE_PLAN_SCOPE_CHANGED");
    if (authorityHash(p.source) !== authorityHash(authority.source) || p.linkRevision !== authority.linkRevision) return null;
    return proof;
  }
  function saveStorePlanProof(input, proof) {
    const authority = storePlanAuthority({ ...input, action: "status" }), p = validateStorePlanProof(proof).payload;
    if (p.organizationId !== input.organizationId || p.storeId !== input.centralStoreId || p.destinationId !== input.destinationId
      || authorityHash(p.source) !== authorityHash(authority.source) || p.linkRevision !== authority.linkRevision) fail("HQ_STORE_PLAN_SCOPE_CHANGED");
    const row = db.prepare("SELECT value_json FROM store_plan_proofs WHERE scope_key = ?").get(planScope(input));
    retainStorePlanProof(row ? JSON.parse(row.value_json) : null, proof);
    db.prepare("INSERT OR REPLACE INTO store_plan_proofs VALUES (?, ?)").run(planScope(input), JSON.stringify(proof));
  }
  function saveStoreTrialStatus(input, status) {
    const previous = readStoreTrialStatus(input);
    if (status.organizationId !== input.organizationId || status.storeId !== input.centralStoreId) fail("HQ_STORE_TRIAL_SCOPE_CHANGED");
    retainStoreTrialStatus(previous, status);
    db.prepare("INSERT OR REPLACE INTO store_trial_state VALUES (?, ?)").run(input.localStoreId, JSON.stringify(status));
  }

  function hasStoreWorkEntitlementHistory(localStoreId) {
    return db.prepare("SELECT scope_key FROM store_work_entitlement_proofs UNION SELECT scope_key FROM store_work_entitlement_denials")
      .all().some(row => { try { return JSON.parse(row.scope_key)?.[0] === localStoreId; } catch { return false; } });
  }
  function storeWorkEntitlementLocalOperation(input) {
    const requester = getDeviceBinding(input.requesterDeviceId);
    const actor = verifyGrant({ authGrantId: input.authGrantId, deviceId: input.requesterDeviceId, storeId: input.localStoreId,
      requiredRoles: ["director", "therapist"] });
    if (!requester || requester.status !== "active" || requester.storeId !== input.localStoreId || !actor?.ok) fail("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN");
    const state = stateFor(input.localStoreId), local = staffFor(actor.staffId);
    if (STORE_RELEASE_POLICY.featureTiersEnabled && (state?.automatic || state?.source || state?.organizationId || state?.storeId || state?.destinationId || state?.linkRevision
      || hasStoreWorkEntitlementHistory(input.localStoreId))) fail("HQ_AUTHORITY_LINK_REQUIRED");
    if (!local || local.store_id !== input.localStoreId || local.employment_state !== "active" || local.role !== actor.role
      || !["director", "therapist"].includes(local.role)) fail("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN");
    const person = state?.staff?.find(row => row.staffId === actor.staffId);
    if (person && (person.employmentState !== 'active' || person.scopeAllowed !== true || person.role !== actor.role)) fail('HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN');
    return { localStoreId: input.localStoreId, deviceId: input.requesterDeviceId, staffId: actor.staffId, role: actor.role };
  }
  function storeWorkEntitlementAuthority(input) {
    const requester = getDeviceBinding(input.requesterDeviceId);
    const actor = verifyGrant({ authGrantId: input.authGrantId, deviceId: input.requesterDeviceId, storeId: input.localStoreId,
      requiredRoles: ["director", "therapist"] });
    if (!requester || requester.status !== "active" || requester.storeId !== input.localStoreId || !actor?.ok) fail("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN");
    const binding = followState(input), state = stateFor(input.localStoreId), local = staffFor(actor.staffId);
    const master = masterAuthority(input, actor, binding, state, { includeRole: true }); if (master) return master;
    if (!binding || binding.organizationId !== input.organizationId || binding.centralStoreId !== input.centralStoreId || binding.destinationId !== input.destinationId) fail("HQ_AUTHORITY_LINK_REQUIRED");
    const person = state.staff.find(s => s.staffId === actor.staffId && s.linked);
    if (!person || !["director", "therapist"].includes(person.role) || !person.scopeAllowed || person.employmentState !== "active" || !allowsLocalPinWorkIdentity(person)
      || local?.role !== person.role || local?.employment_state !== "active") fail("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN");
    return { source: state.source, author: { staffId: person.staffId, accountId: person.accountId, role: person.role, authorizationVersion: person.authorizationVersion }, linkRevision: state.linkRevision };
  }
  function readStoreWorkEntitlementProof(input) {
    const authority = storeWorkEntitlementAuthority(input);
    const masterRequested = !!authority.author.masterSessionId && input.supportsMasterOverride !== false;
    const masterRow = masterRequested
      ? db.prepare("SELECT value_json FROM store_work_entitlement_proofs WHERE scope_key = ?").get(workMasterScope(input, authority)) : null;
    // A new master session must issue its own proof. Returning the ordinary
    // store proof here prevents the UI's existing unavailable -> issue flow.
    if (masterRequested && !masterRow) return null;
    const row = masterRow ?? db.prepare("SELECT value_json FROM store_work_entitlement_proofs WHERE scope_key = ?").get(workScope(input));
    if (!row) return null;
    const proof = validateStoreWorkEntitlementProof(JSON.parse(row.value_json)), p = proof.payload;
    if (p.organizationId !== input.organizationId || p.storeId !== input.centralStoreId || p.destinationId !== input.destinationId) fail("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED");
    if (authorityHash(p.source) !== authorityHash(authority.source) || p.linkRevision !== authority.linkRevision) return null;
    // A master exception is never a store-wide or legacy fallback grant.
    if (p.masterOverride && (!masterRow || !storeMasterOverrideMatches(proof, currentWorkActor(input), { at: Number(now()) }))) return null;
    if (input.supportsFreeLight === false && p.request.supportsFreeLight === true) {
      const legacyRow = db.prepare("SELECT value_json FROM store_work_entitlement_proofs WHERE scope_key = ?").get(legacyWorkScope(input));
      if (!legacyRow) return null;
      const legacy = validateStoreWorkEntitlementProof(JSON.parse(legacyRow.value_json)), old = legacy.payload;
      if (old.request.supportsFreeLight === true || old.organizationId !== p.organizationId || old.storeId !== p.storeId
        || old.destinationId !== p.destinationId || authorityHash(old.source) !== authorityHash(p.source)
        || old.linkRevision !== p.linkRevision || old.sequence > p.sequence || Date.parse(old.issuedAt) > Date.parse(p.issuedAt)) return null;
      // Only the free Light addition may differ. Do not reuse an old paid,
      // revoked, renewed, or differently limited period as a compatibility fix.
      const comparableDecision = p.decision.mode === "free" && p.decision.planId === "light" && old.decision.planId === "free"
        ? { ...p.decision, planId: "free", allowedOperations: p.decision.allowedOperations.filter(op => allowedStoreWorkOperationsForMode("free", "free").includes(op)) }
        : p.decision;
      if (authorityHash(old.decision) !== authorityHash(comparableDecision)
        || authorityHash(old.devicePolicy ?? null) !== authorityHash(p.devicePolicy ?? null)) return null;
      return legacy;
    }
    return proof;
  }
  function readCurrentStoreWorkEntitlementProofForRequester(input) {
    const state = stateFor(input.localStoreId);
    if (!state?.source) fail("HQ_AUTHORITY_LINK_REQUIRED");
    const bindingInput = { ...input, deviceId: state.source.deviceId };
    const binding = followState(bindingInput);
    if (!binding) fail("HQ_AUTHORITY_LINK_REQUIRED");
    return readStoreWorkEntitlementProof({ ...bindingInput, ...binding });
  }
  function readStoreWorkEntitlementDenial(input) {
    const authority = storeWorkEntitlementAuthority(input);
    const rows = [workActorScope(input, authority), workScope(input)].map(key => db.prepare("SELECT value_json FROM store_work_entitlement_denials WHERE scope_key = ?").get(key)).filter(Boolean);
    for (const row of rows) {
      const value = JSON.parse(row.value_json);
      if (value?.schema !== "BC-STORE-WORK-ENTITLEMENT-DENIAL-1" || typeof value.code !== "string") continue;
      if (value.organizationId !== input.organizationId || value.storeId !== input.centralStoreId || value.destinationId !== input.destinationId) fail("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED");
      if (authorityHash(value.source) !== authorityHash(authority.source) || value.linkRevision !== authority.linkRevision) continue;
      if (value.actor && (value.actor.staffId !== authority.author.staffId || value.actor.accountId !== authority.author.accountId
        || value.actor.authorizationVersion !== authority.author.authorizationVersion)) continue;
      return value;
    }
    return null;
  }
  function saveStoreWorkEntitlementDenial(input, code) {
    const authority = storeWorkEntitlementAuthority(input), scopedActor = !!authority.author.masterSessionId || actorScopedWorkDenial(code), key = scopedActor ? workActorScope(input, authority) : workScope(input);
    const value = { schema: "BC-STORE-WORK-ENTITLEMENT-DENIAL-1", code: String(code), recordedAt: new Date(now()).toISOString(),
      organizationId: input.organizationId, storeId: input.centralStoreId, destinationId: input.destinationId,
      source: authority.source, linkRevision: authority.linkRevision,
      ...(scopedActor ? { actor: { staffId: authority.author.staffId, accountId: authority.author.accountId,
        authorizationVersion: authority.author.authorizationVersion } } : {}) };
    db.prepare("INSERT OR REPLACE INTO store_work_entitlement_denials VALUES (?, ?)").run(key, JSON.stringify(value));
  }
  function saveStoreWorkEntitlementProof(input, proof) {
    const authority = storeWorkEntitlementAuthority(input), p = validateStoreWorkEntitlementProof(proof).payload;
    if (p.organizationId !== input.organizationId || p.storeId !== input.centralStoreId || p.destinationId !== input.destinationId
      || authorityHash(p.source) !== authorityHash(authority.source) || p.linkRevision !== authority.linkRevision) fail("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED");
    if (p.masterOverride && !storeMasterOverrideMatches(proof, currentWorkActor(input), { at: Number(now()) })) fail("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED");
    const key = p.masterOverride ? workMasterScope(input, authority) : workScope(input), row = db.prepare("SELECT value_json FROM store_work_entitlement_proofs WHERE scope_key = ?").get(key);
    retainStoreWorkEntitlementProof(row ? JSON.parse(row.value_json) : null, proof);
    const previous = row ? JSON.parse(row.value_json) : null;
    const legacy = p.request.supportsFreeLight !== true ? proof
      : previous?.payload.request.supportsFreeLight !== true ? previous : null;
    if (legacy && !p.masterOverride) db.prepare("INSERT OR REPLACE INTO store_work_entitlement_proofs VALUES (?, ?)").run(legacyWorkScope(input), JSON.stringify(legacy));
    db.prepare("INSERT OR REPLACE INTO store_work_entitlement_proofs VALUES (?, ?)").run(key, JSON.stringify(proof));
    db.prepare("DELETE FROM store_work_entitlement_denials WHERE scope_key IN (?, ?)").run(key, workActorScope(input, authority));
  }
  function customerPaperPolicyAuthority(input) {
    deviceFor(input);
    const actor = verifyGrant({ authGrantId: input.authGrantId, deviceId: input.deviceId, storeId: input.localStoreId, requiredRoles: ["director", "therapist"] });
    if (!actor?.ok) fail("HQ_PAPER_POLICY_FORBIDDEN");
    const followed = followState(input), state = stateFor(input.localStoreId);
    if (!followed) return { binding: null, source: null, author: { staffId: actor.staffId } };
    const master = masterAuthority(input, actor, followed, state);
    if (master) return { binding: { organizationId: followed.organizationId, centralStoreId: followed.centralStoreId, destinationId: followed.destinationId },
      source: master.source, author: master.author };
    const person = state.staff.find(s => s.staffId === actor.staffId && s.linked), local = staffFor(actor.staffId);
    if (!person || !person.scopeAllowed || person.employmentState !== "active" || !allowsLocalPinWorkIdentity(person)
      || local?.employment_state !== "active" || local.role !== person.role || !["director", "therapist"].includes(person.role)) fail("HQ_PAPER_POLICY_FORBIDDEN");
    return { binding: { organizationId: followed.organizationId, centralStoreId: followed.centralStoreId, destinationId: followed.destinationId },
      source: state.source, author: { staffId: person.staffId, accountId: person.accountId, authorizationVersion: person.authorizationVersion } };
  }
  const paperScope = authority => authorityHash({ binding: authority.binding, source: authority.source });
  function readCustomerPaperPolicy(input) {
    const authority = customerPaperPolicyAuthority(input);
    if (!authority.binding) return null;
    const row = db.prepare("SELECT value_json FROM customer_paper_policy WHERE scope_key = ?").get(paperScope(authority));
    if (!row) return null;
    const value = validatePaperPolicyStatus(JSON.parse(row.value_json));
    if (value.organizationId !== authority.binding.organizationId || value.storeId !== authority.binding.centralStoreId
      || authorityHash(value.source) !== authorityHash(authority.source)) fail("HQ_PAPER_POLICY_SCOPE_CHANGED");
    return value;
  }
  function saveCustomerPaperPolicy(input, value) {
    const authority = customerPaperPolicyAuthority(input); validatePaperPolicyStatus(value);
    if (!authority.binding || value.organizationId !== authority.binding.organizationId || value.storeId !== authority.binding.centralStoreId
      || authorityHash(value.source) !== authorityHash(authority.source)) fail("HQ_PAPER_POLICY_SCOPE_CHANGED");
    retainPaperPolicy(readCustomerPaperPolicy(input), value);
    db.prepare("INSERT OR REPLACE INTO customer_paper_policy VALUES (?, ?)").run(paperScope(authority), JSON.stringify(value));
  }
  function enrollmentTarget(input, reservation) {
    const context = enrollmentContext(input), { snapshot } = inspect(input);
    if (snapshot.organizationId !== input.organizationId || snapshot.storeId !== input.centralStoreId
      || snapshot.storeState !== "active" || reservation.organizationId !== input.organizationId
      || reservation.storeId !== input.centralStoreId || reservation.deviceId !== input.deviceId) fail("HQ_STAFF_ENROLLMENT_TARGET_CHANGED");
    const target = snapshot.staff.find(s => s.accountId === reservation.accountId && s.staffId === reservation.staffId);
    const manager = snapshot.staff.find(s => s.staffId === context.actor.staffId && s.accountId === input.centralActorId);
    if (!manager || !manager.scopeAllowed || manager.employmentState !== "active"
      || !["director", "hq"].includes(manager.role)) fail("HQ_STAFF_ENROLLMENT_MANAGER_REQUIRED");
    if (!target || target.role !== "therapist" || target.employmentState !== "active" || !target.scopeAllowed) fail("HQ_STAFF_ENROLLMENT_TARGET_CHANGED");
    if (staffFor(target.staffId) || context.state.staff.some(s => s.staffId === target.staffId || s.accountId === target.accountId)) fail("HQ_STAFF_ENROLLMENT_ALREADY_READY");
    return { ...context, target, snapshot };
  }
  // Called only inside enrollment's credential+receipt transaction. Do not
  // apply other staff changes based on this one person's PIN approval.
  function registerEnrollment(input, checked) {
    const { state, target, snapshot } = checked;
    const next = { ...state, linkRevision: snapshot.linkRevision, storeRevision: snapshot.storeRevision,
      staff: [...state.staff, { ...target, centralHash: authorityHash(target), linked: true }], snapshotHash: null };
    db.prepare("UPDATE directory_authority_state SET value_json = ? WHERE local_store_id = ?").run(JSON.stringify(next), input.localStoreId);
  }
  return { preview: input => inspect(input).preview, apply, receipt, followState, hasState, emailLoginContext, fieldMembership, pcCurrentAccountMapping, validatePcApprovedAccountMapping, recoverCentralLoginMapping, closeRedeliveryBinding, applyAutomatic, assertMetadataAllowed, directorRecoveryContext,
    enrollmentContext, enrollmentTarget, registerEnrollment, approveClose, employeeDocumentAuthority, storeTrialAuthority, readStoreTrialStatus, saveStoreTrialStatus,
    storePlanAuthority, readStorePlanProof, saveStorePlanProof, storeWorkEntitlementLocalOperation, storeWorkEntitlementAuthority, readStoreWorkEntitlementProof, readCurrentStoreWorkEntitlementProofForRequester, readStoreWorkEntitlementDenial, saveStoreWorkEntitlementDenial, saveStoreWorkEntitlementProof,
    customerPaperPolicyAuthority, readCustomerPaperPolicy, saveCustomerPaperPolicy };
}
