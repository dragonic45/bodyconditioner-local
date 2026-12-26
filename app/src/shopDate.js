export const SHOP_TIME_ZONE = "Asia/Seoul";

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function shopDateKey(value = new Date()) {
  const text = typeof value === "string" ? value.trim() : "";
  if (DATE_KEY_PATTERN.test(text)) return text;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: SHOP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return values.year && values.month && values.day
    ? `${values.year}-${values.month}-${values.day}`
    : "";
}

export function shopMonthKey(value = new Date()) {
  return shopDateKey(value).slice(0, 7);
}

export function shiftShopDateKey(value, days) {
  const key = shopDateKey(value);
  if (!key) return "";
  const [year, month, day] = key.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + Number(days || 0)));
  return shifted.toISOString().slice(0, 10);
}

export function shopMonthRange(value = new Date()) {
  const month = shopMonthKey(value);
  if (!month) return { startDate: "", endDate: "" };
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return {
    startDate: `${month}-01`,
    endDate: `${month}-${String(lastDay).padStart(2, "0")}`,
  };
}
