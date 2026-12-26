import KoreanLunarCalendar from 'korean-lunar-calendar';
import { shiftShopDateKey } from '../shopDate.js';

// Calendar labels only. The shop's hours, closures and permissions govern booking.
// 2026–2027: 우주항공청 월력요항, 관공서의 공휴일에 관한 규정(대통령령 제36290호).
const holidayYears = new Map();
const announced = [['2026-06-03', '전국동시지방선거']];
const weekday = date => new Date(`${date}T00:00:00Z`).getUTCDay();
const ymd = (year, month, day) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

function labelsForYear(year) {
  const known = holidayYears.get(year);
  if (known) return known;
  const fixed = [[1, 1, '신정', false], [3, 1, '삼일절', true], [5, 5, '어린이날', true], [6, 6, '현충일', false],
    [8, 15, '광복절', true], [10, 3, '개천절', true], [10, 9, '한글날', true], [12, 25, '기독탄신일', true]];
  if (year >= 2026) fixed.push([5, 1, '노동절', true], [7, 17, '제헌절', true]);
  const holidays = fixed.map(([month, day, name, substitute]) => ({ dates: [[ymd(year, month, day), name]], substitute }));
  const lunar = new KoreanLunarCalendar();
  for (const [month, day, name, long] of [[1, 1, '설날', true], [4, 8, '부처님오신날', false], [8, 15, '추석', true]]) {
    if (!lunar.setLunarDate(year, month, day, false)) continue;
    const solar = lunar.getSolarCalendar();
    const key = ymd(solar.year, solar.month, solar.day);
    const dates = long ? [[shiftShopDateKey(key, -1), `${name} 연휴`], [key, name], [shiftShopDateKey(key, 1), `${name} 연휴`]] : [[key, name]];
    holidays.push({ dates, substitute: long ? 'sunday' : true });
  }
  const labels = new Map();
  for (const [date, name] of holidays.flatMap(holiday => holiday.dates)) labels.set(date, [...(labels.get(date) ?? []), name]);
  for (const [date, name] of announced) if (date.startsWith(`${year}-`)) labels.set(date, [...(labels.get(date) ?? []), name]);
  if (year >= 2026) {
    const affected = holidays.filter(({ dates, substitute }) => substitute && dates.some(([date]) => {
      const day = weekday(date);
      return day === 0 || day === 6 && substitute === true || day !== 0 && day !== 6 && (labels.get(date)?.length ?? 0) > 1;
    })).sort((a, b) => a.dates.at(-1)[0].localeCompare(b.dates.at(-1)[0]));
    for (const holiday of affected) {
      let date = shiftShopDateKey(holiday.dates.at(-1)[0], 1);
      while ([0, 6].includes(weekday(date)) || labels.has(date)) date = shiftShopDateKey(date, 1);
      labels.set(date, [`${holiday.dates.find(([, name]) => !name.endsWith('연휴'))[1]} 대체공휴일`]);
    }
  }
  holidayYears.set(year, labels);
  return labels;
}

export function koreanPublicHoliday(date) {
  return labelsForYear(Number(date.slice(0, 4))).get(date)?.join(' · ') ?? '';
}
