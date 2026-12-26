import { constants, openSync, closeSync, lstatSync, fstatSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createEmployeeBackupPrivateDirectory, inspectEmployeeBackupPrivatePaths } from "../headquarters/employeeBackupPrivateStorage.js";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { validateAndroidInstallationEvidence } from "../../src/domain/headquartersAndroidInstallation.js";
import { directoryId } from "../../src/domain/headquartersDirectory.js";

const schema = "BC-ANDROID-TRIAL-SELECTION-1";
const copy = value => structuredClone(value);
const digest = value => createHash("sha256").update(canonicalizeJson(value)).digest("hex");
const same = (a, b) => digest(a) === digest(b);
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const id = directoryId;
const exact = (value, fields) => value && !Array.isArray(value) && Object.keys(value).sort().join() === [...fields].sort().join();
const flags = { syntheticDataOnly: true, realCustomerDataAllowed: false };
const fail = (code = "ANDROID_TRIAL_INVALID_REQUEST") => { throw Object.assign(new Error(code), { code, statusCode: code === "ANDROID_TRIAL_NOT_SELECTED" ? 403 : 409 }); };
const requestFor = evidence => ({ action: "release.transfer.androidInstallEvidence", ...Object.fromEntries(
  ["storeId", "requestId", "transferId", "receiveId", "jobId"].map(key => [key, evidence[key]])) });
const identityFor = ({ observedAt: _observedAt, ...evidence }) => evidence;
const metadataFor = status => Object.fromEntries(["packageId", "versionName", "versionCode", "bytes", "sha256", "signerSha256", "abi", "fileName",
  "syntheticDataOnly", "realCustomerDataAllowed"].map(key => [key, copy(status[key])]));

export function validateAndroidTrialCommand(input) {
  const action = input?.action;
  const fields = action === "directory.androidTrial.status" ? [] : action === "directory.androidTrial.select" ? ["jobId", "deviceIds", "operationId"]
    : action === "directory.androidTrial.withdraw" ? ["offerId", "operationId"] : null;
  if (!fields || !exact(input, ["action", "storeId", "expectedDirectory", ...fields]) || !id(input.storeId)
    || !exact(input.expectedDirectory, ["organizationId", "accountId", "authorizationVersion", "destinationId"])
    || !id(input.expectedDirectory.organizationId) || !id(input.expectedDirectory.accountId) || !hash(input.expectedDirectory.destinationId)
    || !Number.isSafeInteger(input.expectedDirectory.authorizationVersion) || input.expectedDirectory.authorizationVersion < 1
    || fields.length && !id(input.operationId)
    || action.endsWith(".select") && (!hash(input.jobId) || !Array.isArray(input.deviceIds) || !input.deviceIds.length || input.deviceIds.length > 256
      || !input.deviceIds.every(id) || new Set(input.deviceIds).size !== input.deviceIds.length)
    || action.endsWith(".withdraw") && !hash(input.offerId)) fail();
  return copy(input);
}

// A private, atomic selection journal. Saved intent is never an authentication
// grant or cached central trust: each serving operation re-enters the authority.
async function openJournal(directory, realmId, storeId) {
  try { lstatSync(directory); } catch (error) { if (error.code !== "ENOENT") throw error; await createEmployeeBackupPrivateDirectory(directory); }
  const filename = join(directory, "android-trial-selections.sqlite");
  const [root, target] = inspectEmployeeBackupPrivatePaths([{ path: directory, directory: true }, { path: filename, allowMissing: true },
    { path: `${filename}-journal`, allowMissing: true }]);
  if (!target.info) closeSync(openSync(filename, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600));
  const fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)), initial = fstatSync(fd, { bigint: true });
  let db, closed = false;
  const check = () => {
    if (closed) fail("ANDROID_TRIAL_CLOSED"); root.assertCurrent();
    const current = lstatSync(filename, { bigint: true });
    if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1n || current.dev !== initial.dev || current.ino !== initial.ino)
      fail("ANDROID_TRIAL_STORAGE_CHANGED");
    try { const journal = lstatSync(`${filename}-journal`); if (!journal.isFile() || journal.isSymbolicLink() || journal.nlink !== 1) fail("ANDROID_TRIAL_STORAGE_CHANGED"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  };
  const empty = () => ({ schema, realmId, storeId, revision: 0, offer: null });
  try {
    check(); db = new DatabaseSync(filename, { allowExtension: false });
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS selection (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL, hash TEXT NOT NULL); CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, input_hash TEXT NOT NULL)");
    const read = () => {
      check(); const row = db.prepare("SELECT value,hash FROM selection WHERE id=1").get(); check();
      if (!row) return empty(); const value = JSON.parse(row.value);
      if (digest(value) !== row.hash || !exact(value, ["schema", "realmId", "storeId", "revision", "offer"]) || value.schema !== schema
        || value.realmId !== realmId || value.storeId !== storeId || !Number.isSafeInteger(value.revision) || value.revision < 0)
        fail("ANDROID_TRIAL_STORAGE_CHANGED");
      return value;
    };
    const operation = input => {
      check(); const previous = db.prepare("SELECT input_hash FROM operations WHERE id=?").get(input.operationId); check();
      if (previous && previous.input_hash !== digest(input)) fail("ANDROID_TRIAL_OPERATION_CHANGED"); return !!previous;
    };
    return { read, operation,
      commit(input, revision, offer) {
        check(); db.exec("BEGIN IMMEDIATE");
        try {
          if (operation(input)) { db.exec("COMMIT"); return; }
          if (read().revision !== revision) fail("ANDROID_TRIAL_SELECTION_CHANGED");
          const value = { ...empty(), revision: revision + 1, offer };
          db.prepare("INSERT INTO selection VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value,hash=excluded.hash").run(JSON.stringify(value), digest(value));
          db.prepare("INSERT INTO operations VALUES(?,?)").run(input.operationId, digest(input)); check(); db.exec("COMMIT"); check();
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
      },
      close() { if (!closed) { closed = true; db.close(); closeSync(fd); } },
    };
  } catch (error) { db?.close(); closeSync(fd); throw error; }
}

export function createAndroidTrialPackageHost({ directory, realmId, storeId, securityStore, jobs, authorize }) {
  if (!directory || !id(realmId) || !id(storeId) || !securityStore?.getDeviceAuthorizationBinding || !jobs || typeof authorize !== "function")
    fail("ANDROID_TRIAL_CONFIGURATION_REQUIRED");
  let journal, ready, closed = false, cache, opening;
  const controller = new AbortController();
  const alive = () => { if (closed) fail("ANDROID_TRIAL_CLOSED"); };
  const open = async () => {
    alive(); if (!ready) ready = openJournal(directory, realmId, storeId).then(value => {
      if (closed) { value.close(); fail("ANDROID_TRIAL_CLOSED"); } journal = value; return value;
    }).catch(error => { ready = null; throw error; });
    return ready;
  };
  const closeSource = async () => { const previous = cache; cache = null; await previous?.source.close(); };
  // Local registration scope is distinct from the central release receipt.
  // Neither value is supplied by renderer proof or inferred from the other.
  const targetFor = (body, evidence) => ({ realmId, deviceId: body.deviceId, storeId, centralStoreId: evidence.storeId });
  const binding = deviceId => {
    const value = securityStore.getDeviceAuthorizationBinding(deviceId);
    if (!value || value.realmId !== realmId || value.storeId !== storeId || !["android", "foldable"].includes(value.platform) || value.status !== "active")
      fail("ANDROID_TRIAL_DEVICE_CHANGED");
    return copy(value);
  };
  const assertSelected = (offer, body) => {
    alive(); if (!offer || body.realmId !== realmId || body.storeId !== storeId) fail("ANDROID_TRIAL_NOT_SELECTED");
    const selected = offer.devices.find(device => device.deviceId === body.deviceId);
    if (!selected) fail("ANDROID_TRIAL_NOT_SELECTED");
    if (!same(selected, binding(body.deviceId))) fail("ANDROID_TRIAL_DEVICE_CHANGED");
    const grant = securityStore.verifyAuthGrant({ authGrantId: body.requestAuthGrantId, deviceId: body.deviceId, staffId: body.requestActorId, storeId });
    if (!grant.ok) fail(grant.errorCode);
  };
  const publicStatus = (state, auth) => {
    const devices = securityStore.listRemoteSyncRequestDevices({ actorStaffId: auth.owner.localActorId, storeId })
      .filter(device => ["android", "foldable"].includes(device.platform)).map(device => {
        const selected = state.offer?.devices.find(value => value.deviceId === device.deviceId);
        return { deviceId: device.deviceId, displayName: device.displayName, platform: device.platform, registrationState: device.registrationState,
          deviceSummary: device.deviceId.slice(-6), selected: !!selected && same(selected, binding(device.deviceId)) };
      });
    const offer = state.offer;
    return { ok: true, devices, offer: offer ? { offerId: offer.offerId, jobId: offer.jobId, active: true,
      deviceIds: devices.filter(device => device.selected).map(device => device.deviceId), versionName: offer.metadata.versionName,
      versionCode: offer.metadata.versionCode, sha256: offer.metadata.sha256 } : null, ...flags };
  };
  const checkEvidence = (offer, evidence) => {
    validateAndroidInstallationEvidence(requestFor(evidence), evidence);
    if (digest(identityFor(evidence)) !== offer.evidenceHash) fail("ANDROID_TRIAL_CANDIDATE_CHANGED");
  };
  const withCandidate = async (body, selectors, consume) => {
    const saved = await open(), snapshot = saved.read(), offer = snapshot.offer;
    assertSelected(offer, body);
    if (selectors && (selectors.offerId !== offer.offerId || selectors.packageId !== offer.metadata.packageId
      || selectors.versionCode !== offer.metadata.versionCode)) fail("ANDROID_TRIAL_CANDIDATE_CHANGED");
    const current = () => {
      assertSelected(offer, body);
      if (!same(saved.read(), snapshot)) fail("ANDROID_TRIAL_SELECTION_CHANGED");
    };
    const result = await authorize({ expectedDirectory: offer.expectedDirectory, jobId: offer.jobId }, null, async (auth, key) => {
      if (!same(auth.owner, offer.owner)) fail("HQ_FORBIDDEN");
      current(); const evidence = await jobs.androidInstallEvidence({ jobId: offer.jobId }, auth); current(); checkEvidence(offer, evidence);
      if (cache && (cache.offerId !== offer.offerId || cache.key !== key)) await closeSource();
      if (!cache) {
        if (!opening) {
          opening = (async () => {
            const source = await jobs.openAndroidSource({ jobId: offer.jobId }, auth, { signal: controller.signal });
            try { current(); checkEvidence(offer, source.evidence); cache = { offerId: offer.offerId, key, source }; }
            catch (error) { await source.close(); throw error; }
          })().finally(() => { opening = null; });
        }
        await opening; current();
      }
      if (cache.offerId !== offer.offerId || cache.key !== key) fail("ANDROID_TRIAL_SELECTION_CHANGED");
      const source = cache.source, result = await consume(source, evidence); current();
      const after = await jobs.androidInstallEvidence({ jobId: offer.jobId }, auth); current(); checkEvidence(offer, after);
      return result;
    });
    current(); return result;
  };
  return Object.freeze({
    async manage(raw, context) {
      const input = validateAndroidTrialCommand(raw); if (input.storeId !== storeId) fail("HQ_FORBIDDEN");
      return authorize(input, context, async auth => {
        alive(); const saved = await open(), snapshot = saved.read();
        if (input.action.endsWith(".status")) { await auth.assertCurrent(); return publicStatus(saved.read(), auth); }
        if (saved.operation(input)) return publicStatus(saved.read(), auth);
        let offer = null;
        if (input.action.endsWith(".select")) {
          const devices = [...input.deviceIds].sort().map(binding), source = await jobs.openAndroidSource({ jobId: input.jobId }, auth, { signal: controller.signal });
          try {
            const status = await source.status(), evidence = source.evidence;
            if (!evidence.androidClientFormatVerification) fail("ANDROID_TRIAL_CLIENT_FORMATS_REQUIRED");
            await auth.assertCurrent(evidence.storeId); alive();
            if (!same(devices, devices.map(device => binding(device.deviceId)))) fail("ANDROID_TRIAL_DEVICE_CHANGED");
            const seed = { jobId: input.jobId, devices, owner: auth.owner, expectedDirectory: input.expectedDirectory,
              evidenceHash: digest(identityFor(evidence)), metadata: metadataFor(status) };
            offer = { ...copy(seed), offerId: digest({ realmId, storeId, operationId: input.operationId, ...seed }) };
          } finally { await source.close(); }
        } else if (snapshot.offer?.offerId !== input.offerId) fail("ANDROID_TRIAL_CANDIDATE_CHANGED");
        await auth.assertCurrent(); alive(); saved.commit(input, snapshot.revision, offer); await closeSource();
        return publicStatus(saved.read(), auth);
      });
    },
    async status(body) {
      body = copy(body); const saved = await open();
      if (!saved.read().offer?.devices.some(device => device.deviceId === body.deviceId))
        return { ok: true, available: false, reason: "not_selected", ...flags };
      return withCandidate(body, null, async (source, evidence) => {
        const status = await source.status(), offer = saved.read().offer;
        return { ok: true, available: true, offerId: offer.offerId, metadata: metadataFor(status),
          target: targetFor(body, evidence), chunkSize: status.chunkSize, chunkCount: status.chunkCount,
          evidenceRequest: requestFor(evidence), evidence: copy(evidence), ...flags };
      });
    },
    async recheck(body, input) {
      body = copy(body); input = copy(input);
      if (!exact(input, ["offerId", "packageId", "versionCode"]) || !hash(input.offerId) || typeof input.packageId !== "string"
        || !Number.isSafeInteger(input.versionCode) || input.versionCode < 1) fail();
      return withCandidate(body, input, async (source, evidence) => {
        const status = await source.status();
        return { ok: true, available: true, offerId: input.offerId, metadata: metadataFor(status), chunkSize: status.chunkSize,
          target: targetFor(body, evidence), chunkCount: status.chunkCount, evidenceRequest: requestFor(evidence), evidence: copy(evidence), ...flags };
      });
    },
    async chunk(body, input) {
      body = copy(body); input = copy(input);
      if (!exact(input, ["offerId", "packageId", "versionCode", "index", ...(Object.hasOwn(input ?? {}, "limit") ? ["limit"] : [])])
        || !hash(input.offerId) || typeof input.packageId !== "string" || !Number.isSafeInteger(input.versionCode) || input.versionCode < 1
        || !Number.isSafeInteger(input.index) || input.index < 0
        || input.limit !== undefined && input.limit !== 512 * 1024) fail();
      return withCandidate(body, input, async source => ({ ...await source.chunk({ packageId: input.packageId, versionCode: input.versionCode, index: input.index }),
        offerId: input.offerId, versionCode: input.versionCode }));
    },
    async close() { if (closed) return; closed = true; controller.abort(); await closeSource(); if (ready) try { await ready; } catch {} journal?.close(); },
  });
}
