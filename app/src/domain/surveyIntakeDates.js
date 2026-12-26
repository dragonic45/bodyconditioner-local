import { SHOP_TIME_ZONE, shiftShopDateKey, shopDateKey } from '../shopDate.js';

const dateTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: SHOP_TIME_ZONE,
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function surveyWrittenAt(...values) {
  return values.find(value => typeof value === 'string' && Number.isFinite(Date.parse(value))) ?? null;
}

export function surveyWrittenLabel(value) {
  return surveyWrittenAt(value) ? dateTime.format(new Date(value)) : '작성일 확인 필요';
}

function monday(day) {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return shiftShopDateKey(day, -((weekday + 6) % 7));
}

export function groupSurveyIntakes(items, mode, selectedDate = '') {
  const rows = items.map(item => {
    const writtenAt = surveyWrittenAt(item.writtenAt, item.submittedAt);
    return { item, writtenAt, day: writtenAt && shopDateKey(writtenAt), order: writtenAt ? Date.parse(writtenAt) : -Infinity };
  }).sort((a, b) => b.order - a.order);

  if (mode === 'recent') return rows.length ? [{ key: 'recent', rows }] : [];

  if (mode === 'customer') {
    const groups = new Map();
    for (const row of rows) {
      const key = row.item.customerId ? `customer:${row.item.customerId}` : 'unlinked';
      if (!groups.has(key)) groups.set(key, { key, title: row.item.customerId ? row.item.linkedCustomer?.name || row.item.name || '연결된 고객' : '고객 연결 전', rows: [] });
      groups.get(key).rows.push(row);
    }
    return [...groups.values()];
  }

  const period = day => mode === 'week' ? monday(day) : day;
  const selected = selectedDate && period(selectedDate);
  const groups = new Map();
  for (const row of rows) {
    const date = row.day && period(row.day);
    if (selected && date !== selected) continue;
    const key = date || 'unknown';
    if (!groups.has(key)) {
      const end = date && mode === 'week' && shiftShopDateKey(date, 6);
      groups.set(key, { key, title: date ? end ? `${date} ~ ${end}` : date : '작성일 확인 필요', rows: [] });
    }
    groups.get(key).rows.push(row);
  }
  return [...groups.values()];
}
