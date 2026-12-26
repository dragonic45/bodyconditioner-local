import { createHash } from 'node:crypto';
import { protectWindowsUserSecret, unprotectWindowsUserSecret } from '../../scripts/lib/headquartersFirstConnectionSecrets.mjs';

const fail = (code = 'PC_AUTOMATIC_LOGIN_CHANGED') => { throw Object.assign(new Error(code), { code }); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const exact = (value, keys) => value && !Array.isArray(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const proofValid = value => exact(value, ['sessionId', 'token', 'requestGrantId'])
  && /^[A-Za-z0-9_-]{8,160}$/.test(value.sessionId ?? '') && /^[A-Za-z0-9_-]{32,256}$/.test(value.token ?? '')
  && /^grant_[A-Za-z0-9_-]{32,128}$/.test(value.requestGrantId ?? '');

/** A device-local opt-in, not a password vault or a new session lifetime.
 * Only the native broker sees the DPAPI-protected session proof. Every restore
 * revalidates the original live session, staff/device versions and credential. */
export function createPcAutomaticLogin({ storage, realmId, storeId, deviceId, headquarters = false, now = Date.now,
  getCurrent, getContext, verifyProof, revokeProof, onResumeFailure = () => {},
  protect = protectWindowsUserSecret, unprotect = unprotectWindowsUserSecret }) {
  const binding = { realmId, storeId, deviceId, edition: headquarters ? 'headquarters' : 'store' };
  const scope = 'bodyconditioner/pc-automatic-login/' + createHash('sha256').update(JSON.stringify(binding)).digest('hex');
  let generation = 0, cached = null, restoring = false;
  const snapshot = () => {
    const value = storage.read();
    if (!Number.isSafeInteger(value?.revision) || value.revision < 0 || value.ciphertext !== null
      && (typeof value.ciphertext !== 'string' || !value.ciphertext || value.ciphertext.length > 65536)) fail('PC_AUTOMATIC_LOGIN_STORAGE_FAILED');
    return value;
  };
  const operation = () => ({ generation, snapshot: snapshot() });
  const assertCurrent = ticket => {
    if (ticket.generation !== generation || !same(snapshot(), ticket.snapshot)) fail('PC_AUTOMATIC_LOGIN_CANCELLED');
  };
  const shapeValid = row => exact(row, ['schema', 'revision', 'binding', 'mode', 'staffId', 'proof', 'context', 'expiresAt', 'sessionHours'])
    && row.schema === 'BC-PC-AUTOMATIC-LOGIN-1' && same(row.binding, binding)
    && Number.isSafeInteger(row.revision) && row.revision > 0 && ['local-work', 'central'].includes(row.mode)
    && typeof row.staffId === 'string' && row.staffId.length > 0 && row.staffId.length <= 160
    && proofValid(row.proof) && row.context && typeof row.context === 'object'
    && Number.isSafeInteger(row.expiresAt) && Number.isInteger(row.sessionHours) && row.sessionHours >= 8 && row.sessionHours <= 24;
  async function decrypt(ticket) {
    if (ticket.snapshot.ciphertext === null) return null;
    let row;
    try { row = JSON.parse(await unprotect(ticket.snapshot.ciphertext, scope)); }
    catch { assertCurrent(ticket); fail(); }
    assertCurrent(ticket);
    if (!shapeValid(row) || row.revision !== ticket.snapshot.revision) fail();
    return row;
  }
  async function readValid(ticket = operation()) {
    const row = await decrypt(ticket);
    if (!row) return { ticket, row: null };
    if (row.expiresAt <= now() || row.expiresAt > now() + 86400000) fail();
    const context = await getContext(row.mode, row.staffId);
    assertCurrent(ticket);
    const verified = verifyProof(row.proof);
    if (!context || !same(context, row.context) || !verified?.ok || verified.staffId !== row.staffId
      || verified.role !== context.subject.role || verified.staffAuthVersion !== context.subject.authVersion
      || verified.deviceId !== deviceId || verified.expiresAtMs < row.expiresAt) fail();
    cached = row;
    return { ticket, row };
  }
  const publicStatus = row => ({ available: true, enabled: !!row, current: row ? {
    staffId: row.staffId, mode: row.mode, role: row.context.subject.role, expiresAt: new Date(row.expiresAt).toISOString(),
  } : null });
  async function remember(expectedGrantId, ticket = operation()) {
    assertCurrent(ticket);
    const current = getCurrent();
    if (!current || current.attributionGrantId !== expectedGrantId || !proofValid(current.proof)
      || !['local-work', 'central'].includes(current.mode)) fail('PC_AUTOMATIC_LOGIN_AUTH_REQUIRED');
    const context = await getContext(current.mode, current.staffId);
    const live = () => {
      assertCurrent(ticket);
      const next = getCurrent();
      if (!next || next.attributionGrantId !== expectedGrantId || next.generation !== current.generation
        || next.proof.sessionId !== current.proof.sessionId) fail('PC_AUTOMATIC_LOGIN_CANCELLED');
    };
    live();
    const row = { schema: 'BC-PC-AUTOMATIC-LOGIN-1', revision: ticket.snapshot.revision + 1, binding,
      mode: current.mode, staffId: current.staffId, proof: current.proof, context,
      expiresAt: current.expiresAt, sessionHours: current.sessionHours };
    if (!context || !shapeValid(row) || row.expiresAt <= now() || row.expiresAt > now() + 86400000) fail();
    let ciphertext;
    try { ciphertext = await protect(JSON.stringify(row), scope); }
    catch { live(); fail('PC_AUTOMATIC_LOGIN_STORAGE_FAILED'); }
    live();
    if (typeof ciphertext !== 'string' || !ciphertext || ciphertext.length > 65536) fail('PC_AUTOMATIC_LOGIN_STORAGE_FAILED');
    storage.replace(ticket.snapshot.revision, ciphertext);
    ticket.snapshot = snapshot();
    if (ticket.snapshot.revision !== row.revision || ticket.snapshot.ciphertext !== ciphertext) fail('PC_AUTOMATIC_LOGIN_STORAGE_FAILED');
    cached = row;
    return publicStatus(row);
  }
  return {
    async status() {
      try { return publicStatus((await readValid()).row); }
      catch (error) {
        if (error?.code === 'PC_AUTOMATIC_LOGIN_CHANGED') return { ...publicStatus(null), requiresVerification: true };
        throw error;
      }
    },
    remember,
    async disable({ revoke = false } = {}) {
      generation += 1;
      const ticket = operation();
      let row = cached?.revision === ticket.snapshot.revision ? cached : null;
      if (revoke && !row) {
        try { row = await decrypt(ticket); }
        catch (error) { if (error?.code !== 'PC_AUTOMATIC_LOGIN_CHANGED') throw error; }
      }
      assertCurrent(ticket);
      // Revoke the original proof before clearing. If the preference write
      // fails, a persisted old ticket still cannot revive a logged-out session.
      if (revoke && row) revokeProof(row.proof);
      storage.clear(); cached = null;
      return publicStatus(null);
    },
    clearForLock() {
      generation += 1;
      if (cached) revokeProof(cached.proof);
      storage.clear(); cached = null;
    },
    async resume(run) {
      if (restoring) fail('HQ_AUTH_BUSY');
      restoring = true;
      let result;
      try {
        const { ticket, row } = await readValid();
        if (!row) fail('PC_AUTOMATIC_LOGIN_AUTH_REQUIRED');
        const fence = () => assertCurrent(ticket);
        result = await run(row, fence);
        fence();
        await remember(result.attributionAuthGrantId, ticket);
        return result;
      } catch (error) { if (result) onResumeFailure(result); throw error; }
      finally { restoring = false; }
    },
    async keepsCurrentSession() {
      try {
        const row = (await readValid()).row, current = getCurrent();
        return !!row && !!current && row.staffId === current.staffId && row.mode === current.mode
          && row.proof.sessionId === current.proof.sessionId && row.expiresAt === current.expiresAt;
      } catch { return false; }
    },
  };
}
