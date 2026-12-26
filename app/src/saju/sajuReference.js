import KoreanLunarCalendar from 'korean-lunar-calendar';
import { SearchSunLongitude } from 'astronomy-engine';

// This module accepts calendar inputs only. It never reads a customer, storage,
// a clock-dependent host timezone, or a network service.
export const SAJU_RULE_VERSION = 'bc-kst-reference-1';
export const SAJU_DATE_RANGE = { min: '1920-01-01', max: '2050-12-31' };
export const STEMS = ['갑', '을', '병', '정', '무', '기', '경', '신', '임', '계'];
export const BRANCHES = ['자', '축', '인', '묘', '진', '사', '오', '미', '신', '유', '술', '해'];
export const ELEMENTS = ['목', '화', '토', '금', '수'];
const STEM_HANJA = [...'甲乙丙丁戊己庚辛壬癸'];
const BRANCH_HANJA = [...'子丑寅卯辰巳午未申酉戌亥'];
export const BRANCH_ELEMENTS = [4, 2, 0, 0, 2, 1, 1, 2, 3, 3, 2, 4];
export const BRANCH_MAIN_STEMS = [9, 5, 0, 1, 4, 2, 3, 5, 6, 7, 4, 8];
const SHINSAL = ['겁살', '재살', '천살', '지살', '년살', '월살', '망신살', '장성살', '반안살', '역마살', '육해살', '화개살'];
const JIE = [
  [1, 285, '소한', 11], [2, 315, '입춘', 0], [3, 345, '경칩', 1],
  [4, 15, '청명', 2], [5, 45, '입하', 3], [6, 75, '망종', 4],
  [7, 105, '소서', 5], [8, 135, '입추', 6], [9, 165, '백로', 7],
  [10, 195, '한로', 8], [11, 225, '입동', 9], [12, 255, '대설', 10],
];
const MINUTE = 60000, KST = 9 * 60 * MINUTE, DAY = 24 * 60 * MINUTE;
const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;
const dateLabel = ({ year, month, day }) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
const termCache = new Map(); // Calendar events only; never stores birth inputs/results.

function cachedSolarTerms(year) {
  if (!termCache.has(year)) {
    const terms = JIE.map(([month, longitude, name, monthIndex]) => {
      const found = SearchSunLongitude(longitude, new Date(Date.UTC(year, month - 1, 1)), 10);
      if (!found) throw new Error('절기 시각을 계산하지 못했습니다. 입력 날짜를 확인해주세요.');
      return Object.freeze({ name, monthIndex, at: found.date.getTime() });
    });
    if (termCache.size >= 4) termCache.delete(termCache.keys().next().value);
    termCache.set(year, Object.freeze(terms));
  }
  return termCache.get(year);
}

export function solarTermsForYear(year) {
  if (!Number.isInteger(year) || year < 1919 || year > 2050) throw new Error('절기 계산 연도를 확인해주세요.');
  return cachedSolarTerms(year);
}

// Future period analysis is Gregorian/astronomical only. This does not extend
// the natal lunar converter's 2050 input limit.
export function solarTermsForAnalysisYear(year) {
  if (!Number.isInteger(year) || year < 1919 || year > 2131) throw new Error('기간 절기 계산 연도를 확인해주세요.');
  return cachedSolarTerms(year);
}

export function tenGod(dayStem, otherStem) {
  const relation = mod(Math.floor(otherStem / 2) - Math.floor(dayStem / 2), 5);
  const samePolarity = dayStem % 2 === otherStem % 2;
  return [['비견', '겁재'], ['식신', '상관'], ['편재', '정재'], ['편관', '정관'], ['편인', '정인']][relation][samePolarity ? 0 : 1];
}

export function twelveShinsal(yearBranch, targetBranch) {
  // Year-branch 삼합: 申子辰→巳, 寅午戌→亥, 巳酉丑→寅, 亥卯未→申 (겁살 starts).
  const start = [5, 2, 11, 8][yearBranch % 4];
  return SHINSAL[mod(targetBranch - start, 12)];
}

export function pillar(stem, branch, key) {
  return { key, stem, branch, text: `${STEMS[stem]}${BRANCHES[branch]}`, hanja: `${STEM_HANJA[stem]}${BRANCH_HANJA[branch]}` };
}

export function yearMonthAt(at, solarYear, terms) {
  const spring = terms.find(term => term.name === '입춘' && new Date(term.at + KST).getUTCFullYear() === solarYear);
  const year = solarYear - (at < spring.at ? 1 : 0);
  const yearCycle = mod(year - 4, 60);
  const lastTerm = [...terms].reverse().find(term => term.at <= at);
  if (!lastTerm) throw new Error('날짜에 맞는 절기를 찾지 못했습니다.');
  const monthIndex = lastTerm.monthIndex;
  return [pillar(yearCycle % 10, yearCycle % 12, 'year'),
    pillar(((yearCycle % 10) % 5 * 2 + 2 + monthIndex) % 10, (monthIndex + 2) % 12, 'month')];
}

export function normalizeBirthDate(value) {
  const raw = String(value ?? '').trim();
  if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
}

export function calculateSajuReference({ birthDate, calendar, leapMonth = false, time = '' }, { today = new Date() } = {}) {
  const date = normalizeBirthDate(birthDate);
  if (!date) throw new Error('생년월일을 연도 4자리와 월·일로 입력해주세요.');
  if (!['solar', 'lunar'].includes(calendar)) throw new Error('생일이 양력인지 음력인지 확인해 선택해주세요.');
  const [year, month, day] = date.split('-').map(Number);
  if (year < 1920 || year > 2050) throw new Error('현재 계산 범위는 1920년부터 2050년까지입니다.');
  if (calendar === 'solar' && leapMonth) throw new Error('윤달은 음력 생일에서만 선택할 수 있습니다.');
  if (typeof leapMonth !== 'boolean') throw new Error('음력 윤달 여부를 확인해주세요.');
  const converter = new KoreanLunarCalendar();
  const valid = calendar === 'solar' ? converter.setSolarDate(year, month, day) : converter.setLunarDate(year, month, day, leapMonth);
  if (!valid) throw new Error(calendar === 'lunar' ? '음력 날짜와 윤달 여부를 확인해주세요. 해당 윤달이 없는 해일 수 있습니다.' : '실제로 존재하는 생년월일인지 확인해주세요.');
  const solar = converter.getSolarCalendar(), lunar = converter.getLunarCalendar();
  const solarDate = dateLabel(solar);
  if (solarDate < SAJU_DATE_RANGE.min || solarDate > SAJU_DATE_RANGE.max) throw new Error('변환된 양력 생일이 계산 범위(1920–2050년)를 벗어납니다.');
  if (solarDate > new Date(today.getTime() + KST).toISOString().slice(0, 10)) throw new Error('미래 생일은 계산할 수 없습니다. 입력 날짜를 확인해주세요.');
  if (typeof time !== 'string' || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) throw new Error('출생시간은 00:00–23:59로 입력하거나, 모르면 비워 두세요.');
  const [hour, minute] = time ? time.split(':').map(Number) : [0, 0];
  const start = Date.UTC(solar.year, solar.month - 1, solar.day) - KST;
  const at = start + (hour * 60 + minute) * MINUTE;
  const terms = [...solarTermsForYear(solar.year - 1), ...solarTermsForYear(solar.year)];
  // Minute-resolution input and numerical ephemerides are not exact to a second.
  // Treat nearby jie as uncertain instead of displaying a spurious precise pillar.
  const near = terms.find(term => Math.abs(term.at - at) <= 3 * MINUTE);
  const range = time ? (near ? [at - 3 * MINUTE, at + 3 * MINUTE] : [at, at]) : [start - 3 * MINUTE, start + DAY + 3 * MINUTE - 1];
  const before = yearMonthAt(range[0], solar.year, terms), after = yearMonthAt(range[1], solar.year, terms);
  const pillars = before.map((value, index) => value.text === after[index].text ? value :
    { key: value.key, stem: null, branch: null, text: null, alternatives: [value.text, after[index].text] });
  const gapja = converter.getGapJaIndex();
  const dayStem = gapja.cheongan.day;
  pillars.push(pillar(dayStem, gapja.ganji.day, 'day'));
  const hourBranch = Math.floor((hour + 1) / 2) % 12;
  pillars.push(time ? pillar((dayStem % 5 * 2 + hourBranch) % 10, hourBranch, 'hour') : { key: 'hour', stem: null, branch: null, text: null });
  const yearBranch = pillars[0].branch;
  const counts = ELEMENTS.map(() => 0);
  for (const entry of pillars) {
    if (entry.stem === null) continue;
    entry.stemElement = ELEMENTS[Math.floor(entry.stem / 2)];
    entry.branchElement = ELEMENTS[BRANCH_ELEMENTS[entry.branch]];
    entry.stemTenGod = entry.key === 'day' ? '일간 (나)' : tenGod(dayStem, entry.stem);
    entry.branchTenGod = tenGod(dayStem, BRANCH_MAIN_STEMS[entry.branch]);
    entry.shinsal = yearBranch === null ? null : twelveShinsal(yearBranch, entry.branch);
    counts[Math.floor(entry.stem / 2)]++;
    counts[BRANCH_ELEMENTS[entry.branch]]++;
  }
  const warnings = [];
  if (!time) warnings.push('출생시간을 몰라 시주는 계산하지 않았습니다.');
  if (pillars.some(entry => entry.alternatives)) warnings.push(time ? '절기가 바뀌는 시각에 가까워 년주·월주의 가능한 값을 함께 표시합니다.' : '이 생일에는 절기가 바뀝니다. 출생시간 확인 전에는 년주·월주의 일부를 확정할 수 없습니다.');
  if (solar.year < 1962 || [1987, 1988].includes(solar.year)) warnings.push('한국 표준시 UTC+9 고정 기준입니다. 당시 표준시·서머타임을 보정하는 만세력과는 차이가 날 수 있습니다.');
  if (time && hour === 23) warnings.push('23시에는 당일 일간으로 자시를 계산합니다. 일주가 바뀌는 기준은 자정(00:00)입니다.');
  return { ruleVersion: SAJU_RULE_VERSION, solarDate, lunarDate: dateLabel(lunar), lunarLeap: lunar.intercalation,
    time, pillars, elements: ELEMENTS.map((label, index) => ({ label, count: counts[index] })),
    countedCharacters: counts.reduce((sum, value) => sum + value, 0), dayElement: ELEMENTS[Math.floor(dayStem / 2)], warnings };
}
