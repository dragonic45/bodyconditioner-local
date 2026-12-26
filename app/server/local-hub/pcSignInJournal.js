import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCentralEmailEntryStorage } from './centralEmailEntryStorage.js';
import { windowsSignInRegistry } from './windowsSignInRegistry.js';

const schema = 'BC-PC-SIGN-IN-1';
const purposes = ['email-entry', 'social-entry', 'social-login', 'account-closure'];
const digest = value => createHash('sha256').update(value).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const exists = path => {
  try { lstatSync(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
};
const fail = () => {
  const code = 'HQ_CENTRAL_EMAIL_LOCAL_STORAGE_UNAVAILABLE';
  throw Object.assign(new Error(code), { code });
};
function immutableOf(value) {
  return { requestId: value.requestId, requestHash: value.requestHash, configHash: value.configHash, begin: value.begin };
}
function validate(data, binding) {
  if (data?.schema !== schema || data.binding !== binding || !data.slots || typeof data.slots !== 'object'
    || Array.isArray(data.slots) || Object.keys(data).length !== 3) fail();
  for (const [purpose, slot] of Object.entries(data.slots)) {
    if (!purposes.includes(purpose) || slot?.purpose !== purpose || !slot.value || typeof slot.value !== 'object') fail();
    if (purpose === 'account-closure' ? slot.workspace !== null : !/^[0-9a-f]{64}$/.test(slot.workspace)) fail();
    if (slot.previous !== undefined && (purpose !== 'email-entry' || !slot.previous?.begin
      || slot.previous.terminal !== null || slot.previous.requestId === slot.value.requestId
      || !same(slot.previous.begin.source, slot.value.begin?.source)
      || slot.previous.begin.email !== slot.value.begin?.email
      || slot.previous.begin.purpose !== slot.value.begin?.purpose)) fail();
    if (purpose.endsWith('-entry')) {
      if (!slot.value.begin || !same(slot.initial, immutableOf(slot.value))) fail();
    } else if (slot.initial !== undefined || slot.previous !== undefined) fail();
  }
}

// Windows desktop only. The hub, not the WebView, supplies the binding. Use one
// atomic CurrentUser snapshot for the four independent purposes. Existing
// file-based requests, even incomplete ones, stay on their original route.
export function createPcSignInCustody({ directory, realmId, storeId, identity,
  userDirectory = homedir(), createBackend = windowsSignInRegistry } = {}) {
  const root = resolve(directory), paths = [join(root, 'central-email-entry'),
    join(resolve(userDirectory), '.bodyconditioner', 'central-email-entry', digest(root.toLowerCase()))];
  // This fixed, non-secret format marker is not authority. A restored or
  // copied directory must not turn a missing user journal into a fresh login.
  const witness = join(root, 'pc-sign-in-journal.version');
  let chosen, base, driver, data, revision, stableRoot, blocked = false;
  let directoryHint = paths[1];
  try { if (exists(paths[0])) directoryHint = paths[0]; } catch { blocked = true; }
  const checkWitness = () => {
    if (!exists(witness)) return false;
    const st = lstatSync(witness);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size !== schema.length
      || readFileSync(witness, 'utf8') !== schema || !revision) fail();
    return true;
  };
  function pinFormat() {
    if (checkWitness()) return;
    const fd = openSync(witness, 'wx', 0o600);
    try { writeFileSync(fd, schema); fsyncSync(fd); } finally { closeSync(fd); }
    if (!checkWitness()) fail();
  }
  const key = digest(JSON.stringify([schema, 'store-development', realmId, storeId, identity?.deviceId, identity?.publicKeyPem]));
  // Revocations follow the Windows user and signed PC identity on restore.
  // Sign-in attempts remain bound to their original workspace, even when
  // the identity is restored on this PC to a different application folder.
  const binding = digest(JSON.stringify([schema, key]));
  const workspace = digest(JSON.stringify([key, root.toLowerCase()]));
  const readSlot = purpose => {
    if (chosen !== 'user' || !purposes.includes(purpose)) fail();
    const slot = data.slots[purpose];
    if (!slot || purpose === 'account-closure' || slot.workspace === workspace) return slot;
    // Do not resume an operation in a second workspace or reveal its data.
    if (slot.value.terminal) return undefined;
    fail();
  };
  function inspect(checkData = true) {
    if (blocked) fail();
    try {
      if (![realmId, storeId, identity?.deviceId, identity?.publicKeyPem].every(v => typeof v === 'string' && v.length)) fail();
      const stat = lstatSync(root, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(root).toLowerCase() !== root.toLowerCase()
        || stableRoot && (stat.ino !== stableRoot.ino || stat.dev !== stableRoot.dev)) fail();
      stableRoot ??= stat;
      const old = paths.filter(exists);
      if (old.length > 1 || !old.length && directoryHint === paths[0] || chosen && (old[0] || 'user') !== chosen) fail();
      const opening = !chosen;
      if (opening) {
        base = createCentralEmailEntryStorage(root, { platform: 'win32', userDirectory });
        base.assertCurrent();
        driver = createBackend({ bucket: key, binding });
        const saved = driver.open();
        if (old.length && (saved || base.directory !== old[0] || base.directory !== directoryHint)) fail();
        data = saved?.data ?? { schema, binding, slots: {} };
        revision = saved?.revision ?? null;
        if (saved && !revision) fail();
        validate(data, binding);
        chosen = old[0] || 'user';
      }
      base.assertCurrent();
      if (checkData && !opening) {
        if (revision) driver.check(revision);
        else if (chosen !== 'user' && driver.open()) fail();
      }
      if (checkWitness() && chosen !== 'user') fail();
    } catch { blocked = true; fail(); }
  }
  function publish(slots, archive, guard) {
    inspect();
    if (chosen !== 'user') fail();
    const next = { schema, binding, slots };
    validate(next, binding);
    guard();
    try {
      revision = driver.commit(revision, next, archive);
      data = next;
      inspect();
      pinFormat();
    } catch { blocked = true; fail(); }
    guard();
  }
  const journal = Object.freeze({
    read(purpose) {
      inspect();
      return structuredClone(readSlot(purpose)?.value ?? null);
    },
    previousEmail(record) {
      inspect();
      const slot = readSlot('email-entry');
      if (!slot || !same(slot.value, record)) fail();
      return structuredClone(slot.previous ?? null);
    },
    prepareForBegin(guard = () => {}) {
      // Prove an actual write/read before a registered PC obtains a remote
      // grant. Compare-and-swap makes multiple processes fail closed.
      inspect(false);
      readSlot('social-login');
      publish(data.slots, null, guard);
    },
    write(purpose, value, { first = false, restore = false, guard = () => {} } = {}) {
      inspect();
      if (!purposes.includes(purpose)) fail();
      const previous = readSlot(purpose);
      const slot = { purpose, workspace: purpose === 'account-closure' ? null : workspace, value: structuredClone(value) };
      if (purpose.endsWith('-entry')) {
        const original = immutableOf(slot.value);
        if (first) {
          if (!value.begin || value.terminal !== null || value.authorization || value.signup
            || value.requestId === previous?.value.requestId) fail();
          slot.initial = original;
          if (purpose === 'email-entry' && previous && !previous.value.terminal) slot.previous = previous.value;
        } else if (restore) {
          if (purpose !== 'email-entry' || !previous?.previous || !same(previous.previous, value)) fail();
          slot.initial = original;
        } else {
          if (!same(previous?.initial, original)) fail();
          slot.initial = previous.initial;
        }
      }
      publish({ ...data.slots, [purpose]: slot }, first || restore ? previous?.initial : null, guard);
    },
  });
  return Object.freeze({
    directory: directoryHint, failClosed: true,
    get journal() { inspect(false); return chosen === 'user' ? journal : null; },
    assertCurrent: inspect,
    verifyAccess() {
      // Polling can compare the encrypted snapshot without unlocking it.
      // Reopen and verify owner, access, Windows user and revision again
      // before re-opening an authorization or applying local authority.
      inspect();
      if (chosen === 'user') {
        try {
          const saved = driver.open();
          if ((saved?.revision ?? null) !== revision || (saved && !same(saved.data, data))) fail();
        } catch { blocked = true; fail(); }
      }
    },
    async prepare() {
      inspect();
      if (chosen !== 'user') { await base.prepare(); inspect(); }
    },
    localReadiness() {
      try { inspect(); return chosen === 'user' ? undefined : base.localReadiness(); }
      catch { return 'storage-unavailable'; }
    },
  });
}
