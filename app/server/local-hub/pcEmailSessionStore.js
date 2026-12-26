import { createHash } from "node:crypto";
import { centralLoginEmail, centralTokenValid } from "../../src/domain/headquartersAuthentication.js";
import { protectWindowsUserSecret, unprotectWindowsUserSecret } from "../../scripts/lib/headquartersFirstConnectionSecrets.mjs";

const fail = () => { throw Object.assign(new Error("HQ_EMAIL_SESSION_CHANGED"), { code: "HQ_EMAIL_SESSION_CHANGED" }); };
// One current session, not a password collection. The fixed scope also binds
// the encrypted token to this app/realm/device and the Windows CurrentUser.
export function createPcEmailSessionStore({ storage, realmId, deviceId, now = Date.now,
  protect = protectWindowsUserSecret, unprotect = unprotectWindowsUserSecret }) {
  let generation = 0;
  const scope = `bodyconditioner/pc-email/${createHash("sha256").update(JSON.stringify([realmId, deviceId])).digest("hex")}`;
  const valid = value => value?.schema === "BC-PC-EMAIL-SESSION-1" && value.realmId === realmId && value.deviceId === deviceId
    && centralTokenValid(value.sessionToken)
    && (value.loginProvenance === "social_oidc" && value.email === null && value.emailRevision === null
      || centralLoginEmail(value.email) && Number.isSafeInteger(value.emailRevision) && value.emailRevision > 0)
    && typeof value.accountId === "string" && typeof value.staffId === "string" && typeof value.organizationId === "string"
    && /^[a-f0-9]{64}$/.test(value.destinationId ?? "") && Number.isSafeInteger(value.authorizationVersion) && value.authorizationVersion > 0
    && Number.isSafeInteger(value.localAuthVersion) && value.localAuthVersion > 0
    && (value.loginProvenance === undefined || ["email_password", "social_oidc"].includes(value.loginProvenance))
    && Number.isSafeInteger(value.expiresAt) && value.expiresAt > now() && value.expiresAt <= now() + 86_400_000;
  return {
    status() { return storage.readStatus(); },
    clear() { generation += 1; storage.clear(); },
    async save(value, assertCurrent) {
      const ticket = generation, saved = { ...value, schema: "BC-PC-EMAIL-SESSION-1", realmId, deviceId };
      if (!valid(saved)) fail();
      assertCurrent();
      const ciphertext = await protect(JSON.stringify(saved), scope);
      assertCurrent(); if (generation !== ticket) fail();
      storage.write(ciphertext, { email: saved.email, displayName: saved.displayName, expiresAt: saved.expiresAt },
        { staffId: saved.staffId, accountId: saved.accountId });
    },
    async load(assertCurrent) {
      const ticket = generation, ciphertext = storage.read();
      if (!ciphertext) return null;
      let saved;
      try { saved = JSON.parse(await unprotect(ciphertext, scope)); }
      catch { assertCurrent(); if (generation === ticket) storage.clear(); fail(); }
      assertCurrent(); if (generation !== ticket) fail();
      if (!valid(saved)) { storage.clear(); fail(); }
      return saved;
    },
  };
}
