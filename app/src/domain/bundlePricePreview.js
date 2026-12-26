// Display-only comparison against the current catalog. Never allocates an
// agreed price, changes a purchase snapshot, or creates a financial event.
const integer = (value, max, min = 0) => {
  if (!["string", "number"].includes(typeof value) || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
};
export const bundleUnitPrice = value => integer(value, 1000000000);

export function bundlePricePreview(bundle, programs, storeId, selections = {}) {
  const slots = (bundle?.slots ?? []).map(slot => {
    const quantity = integer(slot.quantity, 999, 1);
    const ids = Array.isArray(slot.programIds) ? slot.programIds : [];
    const selected = selections[slot.id];
    const allowed = ids.length > 0 && new Set(ids).size === ids.length
      && (bundle.kind !== "fixed" || ids.length === 1) && (!selected || ids.includes(selected));
    const candidates = (selected ? [selected] : ids).map(id => programs.find(p => String(p.id) === id && p.storeId === storeId && !p.deletedAt));
    const prices = candidates.map(p => bundleUnitPrice(p?.price));
    const complete = allowed && quantity !== null && prices.every(p => p !== null);
    return { id: slot.id, quantity, complete,
      unitMin: complete ? Math.min(...prices) : null, unitMax: complete ? Math.max(...prices) : null,
      min: complete ? Math.min(...prices) * quantity : null, max: complete ? Math.max(...prices) * quantity : null };
  });
  const complete = ["fixed", "selectable"].includes(bundle?.kind) && slots.length > 0 && slots.every(s => s.complete);
  const min = complete ? slots.reduce((sum, s) => sum + s.min, 0) : null;
  const max = complete ? slots.reduce((sum, s) => sum + s.max, 0) : null;
  const price = integer(bundle?.price, 1000000000);
  const ready = complete && price !== null;
  return { slots, complete, price, min, max, ranged: complete && min !== max,
    savingMin: ready ? min - price : null, savingMax: ready ? max - price : null,
    discountMin: ready && min > 0 ? (min - price) / min * 100 : null,
    discountMax: ready && max > 0 ? (max - price) / max * 100 : null };
}
