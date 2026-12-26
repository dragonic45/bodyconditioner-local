export function birthdayParts(value = '') {
  const raw = String(value || '');
  const normalized = /^\d{8}$/.test(raw) ? `${raw.slice(0,4)}-${raw.slice(4,6)}-${raw.slice(6)}` : raw;
  const match = /^(\d{0,4})-(\d{0,2})-(\d{0,2})$/.exec(normalized);
  return match ? match.slice(1) : ['', '', ''];
}

export function birthdayDays(year, month) {
  const y = Number(year) || 2000;
  const m = Number(month);
  if (m < 1 || m > 12) return 31;
  return m === 2 ? (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28) : [4,6,9,11].includes(m) ? 30 : 31;
}

export function updateBirthdayPart(value, index, next) {
  const parts = birthdayParts(value);
  parts[index] = next;
  // Do not silently turn 31 January into 28 February or change an entered birth date.
  if (Number(parts[2]) > birthdayDays(parts[0], parts[1])) parts[2] = '';
  return parts.some(Boolean) ? parts.join('-') : '';
}
