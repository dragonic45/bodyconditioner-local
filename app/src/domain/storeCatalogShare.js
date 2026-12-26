import { canonicalizeJson } from "./deviceSync.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
export const catalogId = value => typeof value === "string" && /^[a-zA-Z0-9_:.-]{1,160}$/.test(value);
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const integer = (value, min = 0, max = 1e12) => Number.isSafeInteger(value) && value >= min && value <= max;
const label = (value, max = 160) => typeof value === "string" && value.length <= max;
const color = value => value === null || typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
const rows = (value, max, valid) => Array.isArray(value) && value.length <= max && value.every(valid)
  && new Set(value.map(row => row.id)).size === value.length;
const date = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const time = value => typeof value === "string" && Number.isFinite(Date.parse(value));

// Deliberate allowlist: no general settings object, accounts, credentials,
// purchases, customer records, appointments, notes, files or original charts.
// Labels are store-entered configuration, so the approval preview shows them.
export function validateStoreCatalog(snapshot) {
  const invalid = () => fail("HQ_CATALOG_INVALID");
  if (!exact(snapshot, ["schema", "storeId", "programs", "bundles", "booking"])
    || snapshot.schema !== "BC-STORE-CATALOG-1" || !catalogId(snapshot.storeId)) invalid();
  if (!rows(snapshot.programs, 2000, p => exact(p, ["id", "name", "category", "price", "duration", "active", "revision"])
    && catalogId(p.id) && label(p.name) && label(p.category) && integer(p.price) && integer(p.duration, 1, 1440)
    && integer(p.revision, 0) && typeof p.active === "boolean")) invalid();
  if (!rows(snapshot.bundles, 2000, b => exact(b, ["id", "name", "price", "kind", "active", "revision", "slots"])
    && catalogId(b.id) && label(b.name) && integer(b.price) && ["fixed", "selectable"].includes(b.kind)
    && typeof b.active === "boolean" && integer(b.revision) && b.slots?.length > 0
    && rows(b.slots, 20, slot => exact(slot, ["id", "name", "quantity", "programIds"]) && catalogId(slot.id)
      && label(slot.name) && integer(slot.quantity, 1, 999) && Array.isArray(slot.programIds)
      && slot.programIds.length > 0 && slot.programIds.length <= (b.kind === "fixed" ? 1 : 20)
      && slot.programIds.every(catalogId) && new Set(slot.programIds).size === slot.programIds.length))) invalid();
  const s = snapshot.booking;
  if (s !== null) {
    if (!exact(s, ["revision", "configured", "slotMinutes", "week", "closedDates", "therapists", "rooms", "accent"])
      || !integer(s.revision) || typeof s.configured !== "boolean" || ![5, 10, 15, 20, 30, 60].includes(s.slotMinutes) || !color(s.accent)
      || !Array.isArray(s.week) || s.week.length !== 7 || s.week.some((d, day) => !exact(d, ["day", "closed", "open", "close", "breakStart", "breakEnd"])
        || d.day !== day || typeof d.closed !== "boolean" || !integer(d.open, 0, 1439) || !integer(d.close, d.open + 1, 1440)
        || !(d.breakStart === null && d.breakEnd === null || integer(d.breakStart, d.open, d.close - 1) && integer(d.breakEnd, d.breakStart + 1, d.close)))
      || !Array.isArray(s.closedDates) || s.closedDates.length > 366 || !s.closedDates.every(date)
      || new Set(s.closedDates).size !== s.closedDates.length) invalid();
    const resource = r => catalogId(r.id) && label(r.name, 60) && typeof r.active === "boolean" && color(r.color);
    if (!rows(s.rooms, 100, r => exact(r, ["id", "name", "active", "color"]) && resource(r))
      || !rows(s.therapists, 100, r => exact(r, ["id", "name", "active", "color", "staffId", "days", "from", "to"])
        && resource(r) && (r.staffId === "" || catalogId(r.staffId)) && Array.isArray(r.days) && r.days.length <= 7
        && r.days.every(d => integer(d, 0, 6)) && new Set(r.days).size === r.days.length && integer(r.from, 0, 1439) && integer(r.to, r.from + 1, 1440))) invalid();
  }
  // Bound persisted/transport size before work is approved, not after upload.
  if (new TextEncoder().encode(canonicalizeJson(snapshot)).length > 800000) fail("HQ_CATALOG_TOO_LARGE");
  return snapshot;
}

export function projectStoreCatalog({ storeId, programs = [], bundles = [], booking = null }) {
  const pick = (row, keys) => Object.fromEntries(keys.map(key => [key, row[key]]));
  const local = items => items.filter(row => row.storeId === storeId && !row.deletedAt).sort((a, b) => a.id.localeCompare(b.id));
  const resource = r => ({ ...pick(r, ["id", "name"]), active: r.active !== false, color: r.color ?? null });
  return validateStoreCatalog({ schema: "BC-STORE-CATALOG-1", storeId,
    programs: local(programs).map(p => ({ ...pick(p, ["id", "name", "price", "duration", "revision"]), category: p.category ?? "", active: p.active !== false })),
    bundles: local(bundles).map(b => ({ ...pick(b, ["id", "name", "price", "kind", "revision"]), active: b.active !== false,
      slots: b.slots.map(slot => ({ ...pick(slot, ["id", "name", "quantity"]), programIds: [...slot.programIds] })) })),
    booking: booking?.storeId === storeId ? { ...pick(booking, ["revision", "configured", "slotMinutes"]),
      week: booking.week.map(day => pick(day, ["day", "closed", "open", "close", "breakStart", "breakEnd"])),
      closedDates: [...booking.closedDates], rooms: booking.rooms.map(resource),
      therapists: booking.therapists.map(r => ({ ...resource(r), staffId: r.staffId ?? "", days: [...r.days], from: r.from, to: r.to })),
      accent: booking.appearance?.accent ?? null } : null });
}

export function validateCatalogShare(share) {
  if (!exact(share, ["schema", "id", "storeId", "revision", "previousShareId", "confirmedBy", "confirmedAt", "destinationId", "snapshot"])
    || share.schema !== "BC-STORE-CATALOG-SHARE-1" || !catalogId(share.id) || !catalogId(share.storeId)
    || !integer(share.revision, 1) || !(share.previousShareId === null && share.revision === 1 || catalogId(share.previousShareId) && share.revision > 1)
    || !catalogId(share.confirmedBy) || !time(share.confirmedAt) || !/^[0-9a-f]{64}$/.test(share.destinationId ?? "")) fail("HQ_CATALOG_SHARE_INVALID");
  validateStoreCatalog(share.snapshot);
  if (share.snapshot.storeId !== share.storeId) fail("HQ_CATALOG_SHARE_INVALID");
  return share;
}

export async function catalogHash(value) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalizeJson(value))))].map(n => n.toString(16).padStart(2, "0")).join("");
}

export function catalogDifference(before, after) {
  const diff = key => {
    const old = new Map((before?.[key] ?? []).map(row => [row.id, row]));
    const next = new Map(after[key].map(row => [row.id, row]));
    return { added: [...next.values()].filter(row => !old.has(row.id)).length,
      changed: [...next.values()].filter(row => old.has(row.id) && canonicalizeJson(old.get(row.id)) !== canonicalizeJson(row)).length,
      absent: [...old.keys()].filter(id => !next.has(id)).length };
  };
  return { programs: diff("programs"), bundles: diff("bundles"), bookingChanged: canonicalizeJson(before?.booking ?? null) !== canonicalizeJson(after.booking) };
}
