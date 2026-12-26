// Portable authenticated archive. The password is never persisted and a backup
// is not a login grant, pairing token or instruction to activate restored data.
export const ARCHIVE_FORMAT = "BC-CLINIC-ARCHIVE-1";
export const ARCHIVE_MAX_BYTES = 256 * 1024 * 1024;
const ITERATIONS = 600_000, text = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true });
const fail = code => { throw Object.assign(new Error(code), { code }); };
export function bytesToBase64(bytes) {
  let result = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) result += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(result);
}
export function base64ToBytes(value) {
  if (typeof value !== "string" || value.length > Math.ceil(ARCHIVE_MAX_BYTES * 4 / 3) + 8 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) fail("ARCHIVE_INVALID");
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}
export async function archiveDigest(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(n => n.toString(16).padStart(2, "0")).join("");
}
export async function clinicDatabaseDigest(client) {
  return archiveDigest(text.encode(JSON.stringify(await encode({ version: client.version, stores: client.stores }))));
}
// IndexedDB may contain undefined, dates or binary values. Plain JSON export
// would silently drop those fields from immutable operations; tag every value.
async function encode(value, depth = 0) {
  if (depth > 128) fail("ARCHIVE_VALUE_TOO_DEEP");
  if (value === undefined) return ["u"];
  if (value === null || typeof value === "string" || typeof value === "boolean") return ["v", value];
  if (typeof value === "number") return ["n", Number.isNaN(value) ? "nan" : value === Infinity ? "+inf" : value === -Infinity ? "-inf" : Object.is(value, -0) ? "-0" : value];
  if (typeof value === "bigint") return ["i", value.toString()];
  if (value instanceof Date) return ["d", value.toISOString()];
  if (value instanceof ArrayBuffer) return ["ab", bytesToBase64(new Uint8Array(value))];
  if (ArrayBuffer.isView(value)) return ["ta", value.constructor.name, bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))];
  if (typeof Blob !== "undefined" && value instanceof Blob) return ["blob", value.type, bytesToBase64(new Uint8Array(await value.arrayBuffer()))];
  if (value instanceof Map) return ["map", await Promise.all([...value].map(async ([k, v]) => [await encode(k, depth + 1), await encode(v, depth + 1)]))];
  if (value instanceof Set) return ["set", await Promise.all([...value].map(v => encode(v, depth + 1)))];
  if (Array.isArray(value)) return ["a", await Promise.all(value.map(v => encode(v, depth + 1)))];
  if (typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail("ARCHIVE_VALUE_UNSUPPORTED");
  return ["o", await Promise.all(Object.keys(value).map(async key => [key, await encode(value[key], depth + 1)]))];
}
function decode(value, depth = 0) {
  if (depth > 128 || !Array.isArray(value)) fail("ARCHIVE_INVALID");
  const [tag, payload, extra] = value;
  switch (tag) {
    case "u": return undefined;
    case "v": if (payload === null || ["string", "boolean"].includes(typeof payload)) return payload; break;
    case "n": if (typeof payload === "number") return payload; if (["nan", "+inf", "-inf", "-0"].includes(payload)) return { nan: NaN, "+inf": Infinity, "-inf": -Infinity, "-0": -0 }[payload]; break;
    case "i": if (typeof payload === "string" && /^-?\d{1,5000}$/.test(payload)) return BigInt(payload); break;
    case "d": { const date = new Date(payload); if (date.toISOString() === payload) return date; break; }
    case "ab": return base64ToBytes(payload).buffer;
    case "ta": {
      const types = { Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView };
      if (Object.hasOwn(types, payload)) return new types[payload](base64ToBytes(extra).buffer); break;
    }
    case "blob": if (typeof payload === "string") return new Blob([base64ToBytes(extra)], { type: payload }); break;
    case "a": if (Array.isArray(payload)) return payload.map(v => decode(v, depth + 1)); break;
    case "set": if (Array.isArray(payload)) return new Set(payload.map(v => decode(v, depth + 1))); break;
    case "map": if (Array.isArray(payload)) return new Map(payload.map(([k, v]) => [decode(k, depth + 1), decode(v, depth + 1)])); break;
    case "o": {
      if (!Array.isArray(payload)) break;
      const result = {};
      for (const pair of payload) {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || Object.hasOwn(result, pair[0])) fail("ARCHIVE_INVALID");
        Object.defineProperty(result, pair[0], { value: decode(pair[1], depth + 1), enumerable: true, configurable: true, writable: true });
      }
      return result;
    }
  }
  fail("ARCHIVE_INVALID");
}
async function derive(password, salt) {
  if (typeof password !== "string" || password.length < 12 || password.length > 256) fail("ARCHIVE_PASSWORD_REQUIRED");
  const key = await crypto.subtle.importKey("raw", text.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", iterations: ITERATIONS, salt }, key, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export function validateArchive(archive) {
  if (archive?.schema !== ARCHIVE_FORMAT || !["store", "headquarters"].includes(archive.edition)
    || !archive.id || !Number.isFinite(Date.parse(archive.createdAt)) || !archive.client
    || archive.client.format !== "BC-INDEXEDDB-1" || !Number.isSafeInteger(archive.client.version) || archive.client.version < 1
    || !archive.client.storeId || !archive.client.deviceId || !Array.isArray(archive.client.stores)
    || new Set(archive.client.stores.map(s => s.name)).size !== archive.client.stores.length) fail("ARCHIVE_INVALID");
  for (const store of archive.client.stores) if (typeof store.name !== "string" || !Array.isArray(store.records) || !Array.isArray(store.indexes)
    || !(typeof store.keyPath === "string" || Array.isArray(store.keyPath) || store.keyPath === null)) fail("ARCHIVE_INVALID");
  return archive;
}
export async function sealClinicArchive(archive, password) {
  validateArchive(archive);
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(password, salt), plain = text.encode(JSON.stringify(await encode(archive)));
  if (plain.length > ARCHIVE_MAX_BYTES) fail("ARCHIVE_TOO_LARGE");
  try {
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: text.encode(ARCHIVE_FORMAT) }, key, plain));
    return JSON.stringify({ format: ARCHIVE_FORMAT, kdf: "PBKDF2-SHA256", iterations: ITERATIONS, salt: bytesToBase64(salt), iv: bytesToBase64(iv), data: bytesToBase64(encrypted) });
  } finally { plain.fill(0); }
}
export async function openClinicArchive(serialized, password) {
  if (typeof serialized !== "string" || serialized.length > Math.ceil(ARCHIVE_MAX_BYTES * 4 / 3) + 4096) fail("ARCHIVE_TOO_LARGE");
  try {
    const envelope = JSON.parse(serialized);
    if (envelope.format !== ARCHIVE_FORMAT || envelope.kdf !== "PBKDF2-SHA256" || envelope.iterations !== ITERATIONS) fail("ARCHIVE_INVALID");
    const salt = base64ToBytes(envelope.salt), iv = base64ToBytes(envelope.iv), data = base64ToBytes(envelope.data);
    if (salt.length !== 16 || iv.length !== 12 || data.length < 16) fail("ARCHIVE_INVALID");
    const key = await derive(password, salt);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: text.encode(ARCHIVE_FORMAT) }, key, data));
    try { return validateArchive(decode(JSON.parse(decoder.decode(plain)))); } finally { plain.fill(0); }
  } catch (error) {
    if (error.code === "ARCHIVE_PASSWORD_REQUIRED") throw error;
    fail("ARCHIVE_PASSWORD_OR_FILE_INVALID");
  }
}
