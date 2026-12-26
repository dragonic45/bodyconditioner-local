import { createHash, randomUUID } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
const PAGE_BYTES = 2 * 1024 * 1024, CACHE_BYTES = 64 * 1024 * 1024, TTL = 5 * 60 * 1000;
const fail = code => { throw Object.assign(new Error(code), { code, statusCode: 409 }); };
export function createAppointmentPager() {
  const snapshots = new Map();
  const prune = () => { for (const [id, item] of snapshots) if (item.expires < Date.now()) snapshots.delete(id); };
  function page(snapshot, position) {
    const { data, id, hash } = snapshot;
    const recordOffset = position?.recordOffset ?? 0, decisionOffset = position?.decisionOffset ?? 0;
    if (![recordOffset, decisionOffset].every(Number.isSafeInteger) || recordOffset < 0 || decisionOffset < 0
      || recordOffset > data.records.length || decisionOffset > data.decisions.length) fail("APPOINTMENT_PAGE_INVALID");
    const records = [], decisions = []; let bytes = Buffer.byteLength(canonicalizeJson(data.settings)) + 2048;
    function take(source, target, offset) {
      for (const value of source.slice(offset)) {
        const size = Buffer.byteLength(canonicalizeJson(value)) + 1;
        if (bytes + size > PAGE_BYTES) { if (!records.length && !decisions.length) fail("APPOINTMENT_ITEM_TOO_LARGE"); break; }
        target.push(value); bytes += size;
      }
    }
    take(data.decisions, decisions, decisionOffset); take(data.records, records, recordOffset);
    const nextRecord = recordOffset + records.length, nextDecision = decisionOffset + decisions.length;
    const next = nextRecord === data.records.length && nextDecision === data.decisions.length ? null : { id, recordOffset: nextRecord, decisionOffset: nextDecision };
    if (next && nextRecord === recordOffset && nextDecision === decisionOffset) fail("APPOINTMENT_ITEM_TOO_LARGE");
    return { ...data, records, decisions, page: { id, hash, totalRecords: data.records.length, totalDecisions: data.decisions.length, recordOffset, decisionOffset, next } };
  }
  return {
    first(data, owner) {
      const serialized = canonicalizeJson(data);
      if (Buffer.byteLength(serialized) < PAGE_BYTES) return data;
      prune();
      const size = Buffer.byteLength(serialized);
      if (size > CACHE_BYTES) fail("APPOINTMENT_SNAPSHOT_TOO_LARGE");
      // Eviction expires an incomplete read, never an appointment or receipt.
      while (snapshots.size && (snapshots.size >= 4 || [...snapshots.values()].reduce((sum, value) => sum + value.bytes, size) > CACHE_BYTES)) snapshots.delete(snapshots.keys().next().value);
      const item = { id: randomUUID(), hash: createHash("sha256").update(serialized).digest("base64url"), data: JSON.parse(serialized), owner, expires: Date.now() + TTL, bytes: size };
      snapshots.set(item.id, item); return page(item);
    },
    next(position, owner, cursor) {
      prune(); const item = snapshots.get(position?.id);
      if (!item || item.owner !== owner || item.data.cursor !== cursor) fail("APPOINTMENT_PAGE_EXPIRED");
      item.expires = Date.now() + TTL; return page(item, position);
    },
    close() { snapshots.clear(); },
  };
}
