// Local-only credential store. This DB is deliberately separate from clinic
// records, exports, device sync and settings JSON. The password is never saved.
const databaseName = 'bc-pc-api-keys-v1';
const encoder = new TextEncoder();
const random = size => crypto.getRandomValues(new Uint8Array(size));

export function pcKeyScope(actor) {
  if (actor?.authenticated !== true || actor.role !== 'director' || actor.masterIdentity ||
      ![actor.storeId, actor.id].every(id => typeof id === 'string' && id.trim())) return null;
  return JSON.stringify(['openai', actor.storeId, actor.id]);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('credentials');
    request.onerror = () => reject(new Error('storage'));
    request.onsuccess = () => resolve(request.result);
  });
}

// Check the revision and perform the mutation in ONE transaction. Two PC
// windows may have started with the same status before password verification.
async function record(scope, change) {
  if (!scope || !globalThis.crypto?.subtle) throw new Error('unavailable');
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('credentials', change ? 'readwrite' : 'readonly');
      const store = tx.objectStore('credentials');
      const query = store.get(scope);
      let current;
      tx.oncomplete = () => resolve(current);
      tx.onabort = () => reject(new Error('storage'));
      query.onsuccess = () => {
        current = query.result;
        if (current !== undefined && (!current?.revision || current.version !== 1)) {
          tx.abort();
          return;
        }
        if (!change) return;
        if ((current?.revision ?? null) !== change.expected || change.signal?.aborted) {
          tx.abort();
          return;
        }
        if (change.next === null) store.delete(scope);
        else store.put(change.next, scope);
      };
    });
  } finally {
    db.close();
  }
}

async function derive(password, salt) {
  const bytes = encoder.encode(password);
  try {
    const material = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      {name:'PBKDF2', hash:'SHA-256', iterations:600000, salt}, material,
      {name:'AES-GCM', length:256}, false, ['encrypt', 'decrypt']);
  } finally {
    bytes.fill(0);
  }
}

function parameters(scope, entry) {
  return {name:'AES-GCM', iv:entry.iv, additionalData:encoder.encode(JSON.stringify([1, scope, entry.revision]))};
}

async function verify(scope, entry, password) {
  const key = await derive(password, entry.salt);
  const plain = new Uint8Array(await crypto.subtle.decrypt(parameters(scope, entry), key, entry.encrypted));
  plain.fill(0);
}

export async function pcKeyStatus(actor) {
  const value = await record(pcKeyScope(actor));
  return value?.revision ?? null;
}

// Keep the decrypted bytes out of React state and persistent preferences.
// Only hand them to the authenticated local desk at the explicit start action.
export async function openPcApi(actor, password, client, request, advice, signal) {
  const scope=pcKeyScope(actor);
  const existing=await record(scope);
  if (!existing || !password || !['open','open-tablet','api-demo','history-start'].includes(request.action)) throw new Error('locked');
  let plain;
  try {
    const key=await derive(password,existing.salt);
    plain=new Uint8Array(await crypto.subtle.decrypt(parameters(scope,existing),key,existing.encrypted));
  } catch { throw new Error('locked'); }
  try {
    if (existing.revision!==await pcKeyStatus(actor) || signal?.aborted) throw new Error('changed');
    return client.desk({...request,api:{key:new TextDecoder().decode(plain),store:actor.storeId,
      staff:actor.id,consent:true,advice:advice===true}});
  } finally {plain.fill(0);}
}

// No plaintext is returned, including on verification. API connectivity is a
// separate feature and requires its own consent flow.
export async function managePcKey(actor, {action, expected, password, token, newPassword, signal}) {
  const scope = pcKeyScope(actor);
  const current = await record(scope);
  if ((current?.revision ?? null) !== expected || signal?.aborted) throw new Error('changed');
  if (current) {
    if (!password) throw new Error('locked');
    try { await verify(scope, current, password); }
    catch { throw new Error('locked'); }
    if (action === 'check') return expected;
    if (action === 'remove') {
      await record(scope, {expected, next:null, signal});
      return null;
    }
  }
  if (action !== 'save' || typeof token !== 'string' || !/^sk-[!-~]{16,509}$/.test(token)) throw new Error('key');
  if (typeof newPassword !== 'string' || newPassword.trim().length < 12 ||
      newPassword.length > 256 || newPassword === token) throw new Error('password');
  const entry = {version:1, revision:crypto.randomUUID(), salt:random(16), iv:random(12)};
  const key = await derive(newPassword, entry.salt);
  const bytes = encoder.encode(token);
  try {
    entry.encrypted = await crypto.subtle.encrypt(parameters(scope, entry), key, bytes);
  } finally {
    bytes.fill(0);
  }
  await verify(scope, entry, newPassword);
  await record(scope, {expected, next:entry, signal});
  return entry.revision;
}
