// Display-only settings. Never apply these colors to chart annotations or amounts.
export const DEFAULT_ACCENT = '#155bd7';
export const COLOR_PALETTE = [
  ['#2563eb', '파랑'], ['#0891b2', '청록'], ['#0f766e', '짙은 청록'],
  ['#16a34a', '초록'], ['#a16207', '황토'], ['#ea580c', '주황'],
  ['#dc2626', '빨강'], ['#db2777', '분홍'], ['#9333ea', '보라'],
  ['#4f46e5', '남보라'], ['#475569', '회청'], ['#7c3f25', '갈색'],
];
export const validColor = color => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
export const normalizeColor = (color, fallback = DEFAULT_ACCENT) => validColor(color) ? color.toLowerCase() : fallback;
const rgb = color => [1, 3, 5].map(i => parseInt(normalizeColor(color).slice(i, i + 2), 16));
const hex = values => `#${values.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
export const tint = (color, white = .9) => hex(rgb(color).map(v => v + (255 - v) * white));
export const shade = (color, amount = .5) => hex(rgb(color).map(v => v * amount));
export function colorContrast(a, b) {
  const luminance = color => rgb(color).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
}
export const colorInk = color => colorContrast(color, '#ffffff') >= 4.5 ? '#ffffff' : '#000000';
export function resourceColor(resource, kind = 'therapists') {
  if (validColor(resource?.color)) return normalizeColor(resource.color);
  if (!resource?.id) return '#64748b';
  // Stable identity, not list order, preserves legacy colors through sorting/rename.
  const hash = [...`${kind}:${resource.id}`].reduce((n, c) => ((n * 31 + c.charCodeAt(0)) >>> 0), 0);
  return COLOR_PALETTE[hash % COLOR_PALETTE.length][0];
}
export function suggestResourceColor(resources = [], kind = 'therapists') {
  const used = new Set(resources.map(r => resourceColor(r, kind)));
  return COLOR_PALETTE.find(([color]) => !used.has(color))?.[0] ?? COLOR_PALETTE[resources.length % COLOR_PALETTE.length][0];
}
export function staffColor(settings, staffId) {
  // Never associate free-typed names with employee performance.
  const matches = settings?.therapists?.filter(r => r.staffId && r.staffId === staffId) ?? [];
  const resource = matches.find(r => r.active !== false) ?? matches[0];
  return resource ? resourceColor(resource) : '#64748b';
}
export function appointmentColors(settings, segment) {
  const staff = resourceColor(settings?.therapists?.find(r => r.id === segment?.therapistId));
  const room = resourceColor(settings?.rooms?.find(r => r.id === segment?.roomId), 'rooms');
  return { '--booking-staff': staff, '--booking-bg': tint(staff), '--booking-ink': '#193149', '--booking-room': room };
}
export function themeVariables(appearance) {
  const accent = normalizeColor(appearance?.accent);
  const soft = tint(accent, .93), link = shade(accent, .65);
  return { '--store-accent': accent, '--store-on-accent': colorInk(accent), '--store-soft': soft, '--store-nav': shade(accent, .3), '--store-link': colorContrast(link, soft) >= 4.5 ? link : shade(accent, .35) };
}
