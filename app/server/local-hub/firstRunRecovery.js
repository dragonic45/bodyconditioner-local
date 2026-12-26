import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const TTL = 15 * 60 * 1000;
const allowed = new Set(["restore-begin", "restore-chunk", "restore-finish", "release", "recovery.prepare", "recovery.schedule"]);
const fail = code => { throw Object.assign(new Error(code), { code, errorCode: code, status: 409 }); };
const sameToken = (actual, expected) => typeof actual === "string" && /^[a-f0-9]{64}$/.test(actual) && actual.length === expected.length
  && timingSafeEqual(Buffer.from(actual), Buffer.from(expected));

// This is NOT a temporary employee/grant. A pristine local installation may
// prepare only a quarantined restore, never export, activate or read live data.
// The normal recovery trial still requires the restored manager's PIN.
export function createFirstRunRecovery({ securityStore, archiveService, headquarters = false, recoveryTrial = false, now = Date.now }) {
  let current = null, creatingOwner = false;
  const pristine = () => {
    if (headquarters || recoveryTrial || securityStore.getFirstOwnerStatus?.().available !== true) fail("FIRST_RECOVERY_NOT_EMPTY");
  };
  const recoveryState = async () => archiveService
    ? archiveService.handle({ action: "recovery.status" }, { type: "first-run-status" }) : { pending: false };
  const expire = () => { if (current && current.expiresAt <= now() && !current.busy) current = null; };
  const assertSession = token => {
    pristine(); expire();
    if (creatingOwner || !current || !sameToken(token, current.token)) fail("FIRST_RECOVERY_SESSION_CHANGED");
    return current;
  };
  return {
    async status() {
      expire();
      if (headquarters || recoveryTrial || !securityStore.getFirstOwnerStatus?.().available) return {};
      const state = await recoveryState();
      return { recoveryAvailable: !!archiveService && !state.pending, recoveryPending: !!state.pending, recoveryInProgress: !!current };
    },
    async createOwner(create) {
      expire();
      if (creatingOwner || current) fail("FIRST_RECOVERY_BUSY");
      creatingOwner = true;
      try {
        if ((await recoveryState()).pending) fail("ARCHIVE_RESTART_REQUIRED");
        return await create();
      } finally { creatingOwner = false; }
    },
    async handle(input) {
      if (!archiveService || !input || typeof input !== "object") fail("ARCHIVE_UNAVAILABLE");
      pristine();
      if (input.action === "start") {
        if (Object.keys(input).sort().join() !== "action,confirmed" || input.confirmed !== true) fail("FIRST_RECOVERY_CONFIRM_REQUIRED");
        expire();
        if (creatingOwner || current) fail("FIRST_RECOVERY_BUSY");
        // Reserve before the await: first-owner creation and another window's
        // restore must not race during the asynchronous service status query.
        const session = { token: randomBytes(32).toString("hex"), binding: { type: "first-run-recovery", id: randomUUID() }, expiresAt: now() + TTL, busy: true };
        current = session;
        try {
          if ((await recoveryState()).pending) fail("ARCHIVE_RESTART_REQUIRED");
          pristine(); session.busy = false;
          return { token: session.token, expiresAt: session.expiresAt };
        } catch (error) { if (current === session) current = null; throw error; }
      }
      const session = assertSession(input.token);
      if (session.busy) fail("FIRST_RECOVERY_BUSY");
      if (input.action === "verify") {
        if (Object.keys(input).sort().join() !== "action,token") fail("FIRST_RECOVERY_INVALID_REQUEST");
        session.expiresAt = now() + TTL; return { valid: true };
      }
      if (input.action === "end") {
        if (Object.keys(input).sort().join() !== "action,token") fail("FIRST_RECOVERY_INVALID_REQUEST");
        current = null; return { ended: true, originalPreserved: true };
      }
      if (input.action !== "request" || Object.keys(input).sort().join() !== "action,request,token" || !allowed.has(input.request?.action)) fail("FIRST_RECOVERY_INVALID_REQUEST");
      session.busy = true;
      try {
        const result = await archiveService.handle(input.request, session.binding);
        assertSession(input.token);
        session.expiresAt = now() + TTL;
        // No activation endpoint is allowed here. Pending means a cold restart
        // into the existing isolated recovery PIN gate, not immediate LAN use.
        if (input.request.action === "recovery.schedule") current = null;
        return result;
      } finally { session.busy = false; }
    },
  };
}
