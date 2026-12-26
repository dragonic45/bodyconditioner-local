import { calculateAge } from "./clinic.js";
import { isCustomerListArchived } from "./customerListArchive.js";
import { activeCustomerUseTargets } from "./customerDataUseControl.js";
import { customerRegionCatalog } from "./customerRegions.js";

// A current local snapshot, never a historical cohort or an HQ transmission.
// Do not use cached age, phone numbers or free chart text to infer missing data.
export function buildCustomerLocalStatistics({ customers = [], archivedCustomers = [], controls = [], storeId, day }) {
  if (!storeId || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "") || !Number.isFinite(Date.parse(`${day}T00:00:00Z`))
    || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
    throw new Error("CUSTOMER_STATISTICS_BASIS_REQUIRED");
  }
  const targets = activeCustomerUseTargets(controls, { storeId });
  const whole = new Set(targets.filter(t => t.storeName === "customers" && t.field == null).map(t => t.customerId));
  const archived = new Set(archivedCustomers.filter(c => c.storeId === storeId && !c.deletedAt).map(c => c.id));
  const byId = new Map();
  for (const row of customers) {
    if (!row?.id || row.storeId !== storeId || row.deletedAt) continue;
    if (isCustomerListArchived(row)) { archived.add(row.id); continue; }
    if (whole.has(row.id) || row.customerUseRestricted?.wholeRecord) { whole.add(row.id); continue; }
    if (archived.has(row.id)) continue;
    if (!byId.has(row.id) || Number(row.revision) > Number(byId.get(row.id).revision)) byId.set(row.id, row);
  }
  const ages = Array.from({ length: 9 }, (_, index) => ({ key: index * 10, label: index === 8 ? "80세 이상" : `${index * 10}대`, count: 0 }));
  ages[0].label = "10세 미만";
  const region = () => ({ rows: [], known: 0, missing: 0, restricted: 0, previousCatalog: 0 });
  const result = { day, total: byId.size, archived: archived.size, excluded: whole.size,
    age: { rows: ages, known: 0, missing: 0, restricted: 0 }, residence: region(), work: region() };
  const maps = { residence: new Map(), work: new Map() };
  for (const customer of byId.values()) {
    const limited = new Set([...(customer.customerUseRestricted?.fields ?? []),
      ...targets.filter(t => t.storeName === "customers" && t.customerId === customer.id).map(t => t.field)]);
    const age = limited.has("birth") ? null : calculateAge(customer.birth, new Date(`${day}T12:00:00`));
    if (limited.has("birth")) result.age.restricted++;
    else if (age === null) result.age.missing++;
    else { result.age.known++; ages[Math.min(8, Math.floor(age / 10))].count++; }
    for (const [field, key] of [["residenceRegion", "residence"], ["workRegion", "work"]]) {
      const group = result[key], value = customer[field];
      if (limited.has(field)) { group.restricted++; continue; }
      const state = customerRegionCatalog().selectionState(value);
      if (["empty", "unrecognized"].includes(state)) { group.missing++; continue; }
      group.known++;
      if (state !== "current") group.previousCatalog++;
      // Preserve the recorded name and code; never relabel an older area silently.
      const mapKey = JSON.stringify([value.codeSystem, value.code, value.fullName]);
      const item = maps[key].get(mapKey) ?? { key: mapKey, label: value.fullName, count: 0 };
      item.count++; maps[key].set(mapKey, item);
    }
  }
  for (const key of ["residence", "work"]) result[key].rows = [...maps[key].values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "ko"));
  return result;
}
