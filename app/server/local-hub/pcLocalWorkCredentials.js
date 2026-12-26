import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { protectWindowsUserSecret, unprotectWindowsUserSecret } from "../../scripts/lib/headquartersFirstConnectionSecrets.mjs";

const derive = promisify(scrypt);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const validPassword = value => typeof value === "string" && value.length >= 8 && value.length <= 128;

export function createPcLocalWorkCredentials({ storage, realmId, deviceId, now = Date.now,
  protect = protectWindowsUserSecret, unprotect = unprotectWindowsUserSecret }) {
  const scope = `bodyconditioner/pc-local-work/${createHash("sha256").update(JSON.stringify([realmId, deviceId])).digest("hex")}`;
  const read = id => {
    const raw = storage.read(id);
    if (!raw) return null;
    let row;
    try { row = JSON.parse(raw); } catch { fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED"); }
    if (typeof row?.protectedVerifier !== "string" || !row.protectedVerifier || row.protectedVerifier.length > 16_384
      || !Number.isSafeInteger(row.failures) || row.failures < 0 || row.failures > 4
      || !Number.isSafeInteger(row.lockedUntil) || row.lockedUntil < 0) fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
    return { raw, row };
  };
  const replace = (id, expected, row, assertCurrent) => {
    assertCurrent();
    if (storage.read(id) !== expected) fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
    storage.write(id, JSON.stringify(row));
  };
  return {
    staffIds: () => storage.staffIds(),
    fingerprint(staffId) {
      const saved = read(staffId);
      return saved ? createHash("sha256").update(saved.row.protectedVerifier).digest("hex") : null;
    },
    async configure(subject, password, assertCurrent) {
      if (!validPassword(password)) fail("PC_LOCAL_WORK_PASSWORD_POLICY");
      const expected = storage.read(subject.staffId);
      const salt = randomBytes(16), verifier = await derive(password, salt, 32);
      assertCurrent();
      const protectedVerifier = await protect(JSON.stringify({ subject, salt: salt.toString("hex"), verifier: verifier.toString("hex") }), scope);
      if (typeof protectedVerifier !== "string" || !protectedVerifier || protectedVerifier.length > 16_384) fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
      replace(subject.staffId, expected, { protectedVerifier, failures: 0, lockedUntil: 0 }, assertCurrent);
    },
    async verify(subject, password, assertCurrent) {
      if (!validPassword(password)) fail("PC_LOCAL_WORK_PASSWORD_INVALID");
      const saved = read(subject.staffId);
      if (!saved) fail("PC_LOCAL_WORK_NOT_CONFIGURED");
      const { raw, row } = saved;
      if (row.lockedUntil > now()) fail("PC_LOCAL_WORK_TRY_LATER");
      let value;
      try { value = JSON.parse(await unprotect(row.protectedVerifier, scope)); }
      catch { fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED"); }
      if (JSON.stringify(value?.subject) !== JSON.stringify(subject)
        || !/^[0-9a-f]{32}$/.test(value.salt ?? "") || !/^[0-9a-f]{64}$/.test(value.verifier ?? "")) fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
      const attempt = await derive(password, Buffer.from(value.salt, "hex"), 32);
      if (!timingSafeEqual(attempt, Buffer.from(value.verifier, "hex"))) {
        const failures = row.failures + 1;
        replace(subject.staffId, raw, { ...row, failures: failures === 5 ? 0 : failures, lockedUntil: failures === 5 ? now() + 30_000 : 0 }, assertCurrent);
        fail(failures === 5 ? "PC_LOCAL_WORK_TRY_LATER" : "PC_LOCAL_WORK_PASSWORD_INVALID");
      }
      replace(subject.staffId, raw, { ...row, failures: 0, lockedUntil: 0 }, assertCurrent);
    },
  };
}

// The renderer can see which account is remembered. Only the Windows hub
// can open its secret and pass it through the normal password verifier.
export function createRememberedPcLocalWorkLogin({ storage, realmId, storeId, deviceId, getContext,
  protect = protectWindowsUserSecret, unprotect = unprotectWindowsUserSecret }) {
  const scope = `bodyconditioner/pc-remembered-work/${createHash("sha256")
    .update(JSON.stringify([realmId, storeId, deviceId])).digest("hex")}`;
  const unchanged = before => {
    const after = storage.read();
    return before.revision === after.revision && before.ciphertext === after.ciphertext;
  };
  const contextFor = staffId => JSON.stringify(getContext(staffId));
  async function read() {
    const before = storage.read();
    if (!before.ciphertext) return null;
    let value;
    try { value = JSON.parse(await unprotect(before.ciphertext, scope)); }
    catch { return null; }
    if (value?.schema !== "BC-PC-REMEMBERED-WORK-LOGIN-1" || value.revision !== before.revision
      || typeof value.staffId !== "string" || !value.staffId || value.staffId.length > 160 || !validPassword(value.password)
      || typeof value.context !== "string" || value.context === "null"
      || value.context !== contextFor(value.staffId) || !unchanged(before)) return null;
    return { before, value };
  }
  return {
    async staffId() { return (await read())?.value.staffId ?? null; },
    async forUnlock(staffId) {
      const saved = await read();
      if (!saved || saved.value.staffId !== staffId) fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
      return {
        password: saved.value.password,
        assertCurrent() {
          if (!unchanged(saved.before) || contextFor(staffId) !== saved.value.context)
            fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
        },
      };
    },
    async save(staffId, password, assertCurrent) {
      const before = storage.read(), context = contextFor(staffId);
      if (typeof context !== "string" || context === "null" || !validPassword(password)) fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
      const ciphertext = await protect(JSON.stringify({
        schema: "BC-PC-REMEMBERED-WORK-LOGIN-1", revision: before.revision + 1, staffId, password, context,
      }), scope);
      assertCurrent();
      if (!unchanged(before) || contextFor(staffId) !== context) fail("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
      storage.replace(before.revision, ciphertext);
    },
    clear() { storage.clear(); },
  };
}
