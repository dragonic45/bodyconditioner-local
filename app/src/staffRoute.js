export const STAFF_PAGES = Object.freeze([
  "today",
  "appointments",
  "customers",
  "chart",
  "records",
  "benefits",
  "receipts",
  "programs",
  "sales",
  "market",
  "settings",
  "store-guide",
  "surveys",
]);

export const STAFF_ROLES = Object.freeze(["therapist", "director", "hq"]);
export const MANAGER_STAFF_ROLES = Object.freeze(["director", "hq"]);
export const MANAGER_ONLY_STAFF_PAGES = Object.freeze(["sales", "market", "receipts"]);
export const STAFF_WORKROOMS = Object.freeze(["charting"]);

export function isStaffManager(role) {
  return MANAGER_STAFF_ROLES.includes(String(role ?? ""));
}

export function canAccessStaffPage(page, role) {
  if (!STAFF_PAGES.includes(page) || !STAFF_ROLES.includes(String(role ?? ""))) return false;
  if (page === "store-guide") return role === "director";
  return !MANAGER_ONLY_STAFF_PAGES.includes(page) || isStaffManager(role);
}

export function isMobileStaffWorkroomDevice(deviceKind) {
  return String(deviceKind ?? "").startsWith("android");
}

export function normalizeStaffWorkroom(value) {
  return STAFF_WORKROOMS.includes(String(value ?? "")) ? String(value) : "charting";
}

export function getStaffWorkroomLabel(value) {
  return {
    charting: "차팅",
  }[normalizeStaffWorkroom(value)];
}

export function resolveStaffPageAfterRoleChange(page, nextRole, { discardedDirty = false } = {}) {
  if (discardedDirty) return "chart";
  return canAccessStaffPage(page, nextRole) ? page : "chart";
}

const clean = (value) => String(value ?? "").trim();

export function normalizeStaffWorkDate(value) {
  const date = clean(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

export function readStaffRoute(search = "") {
  const params = new URLSearchParams(search);
  const requestedPage = clean(params.get("page"));
  const workDate = normalizeStaffWorkDate(params.get("workDate"));
  return {
    customerId: clean(params.get("customer")) || null,
    page: STAFF_PAGES.includes(requestedPage) ? requestedPage : "chart",
    visitId: clean(params.get("visit")) || null,
    ...(workDate ? { workDate } : {}),
  };
}

export function writeAppRoute(href, {
  mode,
  customerId,
  page,
  visitId,
  workDate,
} = {}) {
  const url = new URL(href);
  if (mode) url.searchParams.set("mode", mode);
  else url.searchParams.delete("mode");
  if (customerId) url.searchParams.set("customer", customerId);
  else url.searchParams.delete("customer");
  if (STAFF_PAGES.includes(page)) url.searchParams.set("page", page);
  else url.searchParams.delete("page");
  if (visitId) url.searchParams.set("visit", visitId);
  else url.searchParams.delete("visit");
  const selectedDate = normalizeStaffWorkDate(workDate);
  if (selectedDate) url.searchParams.set("workDate", selectedDate);
  else url.searchParams.delete("workDate");
  return url;
}
