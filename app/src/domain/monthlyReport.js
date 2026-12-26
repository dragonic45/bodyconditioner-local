const fail = code => { throw Object.assign(new Error(code), { code }); };
const id = value => typeof value === "string" && /^[a-zA-Z0-9_:.\-]{1,160}$/.test(value);
const exact = (object, fields) => object && typeof object === "object" && !Array.isArray(object) && Object.keys(object).every(key => fields.includes(key)) && fields.every(key => Object.hasOwn(object, key));
const text = (value, max = 160) => typeof value === "string" && value.length <= max;
const number = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e12;
const sum = value => exact(value, ["records", "customers", "amount", "discount"]) && number(value.records) && number(value.customers) && [value.amount, value.discount].every(v => v === null || number(v));
export function validateMonthlyReport(report) {
  if (!exact(report, ["schema", "storeId", "month", "generatedAt", "basis", "scope", "total", "programs", "staff", "reservations", "catalog"]) || report.schema !== "BC-HQ-AGGREGATE-1" || !id(report.storeId) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(report.month) || !Number.isFinite(Date.parse(report.generatedAt)) || report.basis !== "manual_internal_sales" || report.scope !== "this_pc_records" || !sum(report.total)) fail("HQ_REPORT_INVALID");
  if (!Array.isArray(report.programs) || report.programs.length > 2000 || report.programs.some(p => !exact(p, ["programId", "name", "amount", "quantity"]) || !id(p.programId) || !text(p.name) || !number(p.amount) || !Number.isFinite(p.quantity) || p.quantity < 0)) fail("HQ_REPORT_INVALID");
  if (!Array.isArray(report.staff) || report.staff.length > 500 || report.staff.some(s => !exact(s, ["staffId", "name", "records", "customers", "amount", "discount"]) || !id(s.staffId) || !text(s.name) || !sum({ records: s.records, customers: s.customers, amount: s.amount, discount: s.discount }))) fail("HQ_REPORT_INVALID");
  const r = report.reservations;
  if (!exact(r, ["count", "booked", "cancelled", "hours"]) || ![r.count, r.booked, r.cancelled].every(number) || !Array.isArray(r.hours) || r.hours.length !== 24 || r.hours.some((h, i) => !exact(h, ["hour", "booked", "cancelled"]) || h.hour !== i || !number(h.booked) || !number(h.cancelled))) fail("HQ_REPORT_INVALID");
  if (!Array.isArray(report.catalog) || report.catalog.length > 2000 || report.catalog.some(p => !exact(p, ["id", "name", "category", "price", "duration", "active", "revision"]) || !id(p.id) || !text(p.name) || !text(p.category) || ![p.price, p.duration, p.revision].every(number) || typeof p.active !== "boolean")) fail("HQ_REPORT_INVALID");
  return report;
}


