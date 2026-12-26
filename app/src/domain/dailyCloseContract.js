// Shared wire contract. Only aggregates and permitted staff/program labels may
// leave the store; rejecting extra fields is intentional, including nested ones.
const fail = code => { throw Object.assign(new Error(code), { code }); };
export const closeIdValid = value => typeof value === "string" && /^[a-zA-Z0-9_:.-]{1,160}$/.test(value);
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e12;
const label = value => typeof value === "string" && value.length <= 160;
const summaryValid = value => exact(value, ["records", "customers", "amount", "discount"])
  && Object.values(value).every(count) && value.customers <= value.records;
const unique = (rows, field) => new Set(rows.map(row => row[field])).size === rows.length;
const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);

export function businessDateValid(value) {
  if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateDailyCloseSnapshot(snapshot) {
  if (!exact(snapshot, ["schema", "storeId", "businessDate", "basis", "scope", "total", "programs", "staff", "reservations"])
    || snapshot.schema !== "BC-DAILY-CLOSE-SNAPSHOT-1" || !closeIdValid(snapshot.storeId)
    || !businessDateValid(snapshot.businessDate) || snapshot.basis !== "manual_internal_sales"
    || snapshot.scope !== "this_pc_records" || !summaryValid(snapshot.total)) fail("DAILY_CLOSE_SNAPSHOT_INVALID");
  if (!Array.isArray(snapshot.programs) || snapshot.programs.length > 2000
    || snapshot.programs.some(row => !exact(row, ["programId", "name", "amount", "quantity"])
      || !closeIdValid(row.programId) || !label(row.name) || !count(row.amount)
      || !Number.isFinite(row.quantity) || row.quantity < 0 || row.quantity > 1e12)
    || !unique(snapshot.programs, "programId")) fail("DAILY_CLOSE_SNAPSHOT_INVALID");
  if (!Array.isArray(snapshot.staff) || snapshot.staff.length > 500
    || snapshot.staff.some(row => !exact(row, ["staffId", "name", "records", "customers", "amount", "discount"])
      || !closeIdValid(row.staffId) || !label(row.name) || !summaryValid({ records: row.records, customers: row.customers, amount: row.amount, discount: row.discount }))
    || !unique(snapshot.staff, "staffId")) fail("DAILY_CLOSE_SNAPSHOT_INVALID");
  for (const field of ["records", "amount", "discount"]) {
    if (sum(snapshot.staff, field) !== snapshot.total[field]) fail("DAILY_CLOSE_TOTAL_MISMATCH");
  }
  if (sum(snapshot.programs, "amount") !== snapshot.total.amount) fail("DAILY_CLOSE_TOTAL_MISMATCH");
  const reservations = snapshot.reservations;
  if (!exact(reservations, ["count", "booked", "cancelled", "hours"])
    || ![reservations.count, reservations.booked, reservations.cancelled].every(count)
    || reservations.count !== reservations.booked + reservations.cancelled
    || !Array.isArray(reservations.hours) || reservations.hours.length !== 24
    || reservations.hours.some((row, hour) => !exact(row, ["hour", "booked", "cancelled"])
      || row.hour !== hour || !count(row.booked) || !count(row.cancelled))
    || sum(reservations.hours, "booked") !== reservations.booked
    || sum(reservations.hours, "cancelled") !== reservations.cancelled) fail("DAILY_CLOSE_SNAPSHOT_INVALID");
  return snapshot;
}

export function validDailyCloseAuthor(author) {
  return closeIdValid(author?.accountId) && (
    exact(author, ["accountId", "role"]) && author.role === "director"
    || exact(author, ["accountId", "role", "capacity"]) && author.role === "hq" && author.capacity === "hq_master"
  );
}

export function validateDailyClose(close) {
  if (!exact(close, ["schema", "id", "storeId", "businessDate", "revision", "previousCloseId", "confirmedAt", "confirmedBy", "snapshot"])
    || close.schema !== "BC-HQ-DAILY-CLOSE-1" || !closeIdValid(close.id) || !closeIdValid(close.storeId)
    || !businessDateValid(close.businessDate) || !Number.isSafeInteger(close.revision) || close.revision < 1
    || (close.revision === 1 ? close.previousCloseId !== null : !closeIdValid(close.previousCloseId))
    || close.previousCloseId === close.id
    || typeof close.confirmedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(close.confirmedAt)
    || !Number.isFinite(Date.parse(close.confirmedAt)) || new Date(close.confirmedAt).toISOString() !== close.confirmedAt
    || !validDailyCloseAuthor(close.confirmedBy)) fail("DAILY_CLOSE_INVALID");
  validateDailyCloseSnapshot(close.snapshot);
  if (close.snapshot.storeId !== close.storeId || close.snapshot.businessDate !== close.businessDate) fail("DAILY_CLOSE_SCOPE_MISMATCH");
  return close;
}
