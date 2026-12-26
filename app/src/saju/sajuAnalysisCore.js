import { calculateSajuReference, STEMS, BRANCHES, ELEMENTS, BRANCH_ELEMENTS, BRANCH_MAIN_STEMS,
  tenGod, twelveShinsal, pillar, yearMonthAt, solarTermsForAnalysisYear } from './sajuReference.js';

export const SAJU_ANALYSIS_RULE_VERSION = 'bc-kst-analysis-1';
const DAY = 86400000, MINUTE = 60000, KST = 9 * 60 * MINUTE;
const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;
const labels = { year: '년주', month: '월주', day: '일주', hour: '시주' };
const periodLabels = { year: '세운', month: '절기 월운', day: '일진', daewoon: '대운' };
const fail = text => { throw new Error(text); };
const dateText = at => new Date(at + KST).toISOString().slice(0, 10);

function gregorianDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('조회 날짜를 양력 연도 4자리와 월·일로 입력해주세요.');
  const [year, month, day] = value.split('-').map(Number), ordinal = Date.UTC(year, month - 1, day);
  if (year < 1920 || year > 2130 || !Number.isFinite(ordinal) || new Date(ordinal).toISOString().slice(0, 10) !== value)
    fail('실제로 존재하는 조회 날짜인지 확인해주세요.');
  return { year, month, day, ordinal, startAt: ordinal - KST };
}

// KASI's 2000-01-07 갑자일 (JDN 2451551). Count Gregorian civil dates,
// not UTC instants, so neither a host timezone nor the KST offset moves a day.
export function gregorianDayPillar(date) {
  const value = gregorianDate(date), cycle = mod((value.ordinal - Date.UTC(2000, 0, 7)) / DAY, 60);
  return pillar(cycle % 10, cycle % 12, 'day');
}

function monthsAfter(at, months) {
  const source = new Date(at + KST), year = source.getUTCFullYear(), month = source.getUTCMonth(), day = source.getUTCDate();
  const first = new Date(Date.UTC(year, month + months, 1)), last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last), source.getUTCHours(), source.getUTCMinutes(), source.getUTCSeconds(), source.getUTCMilliseconds()) - KST;
}

function decorate(value, label, natal, evidenceId) {
  if (value.stem === null || value.branch === null) return { ...value, label, status: 'uncertain', evidenceId,
    stemTenGod: null, branchTenGod: null, shinsal: null };
  const dayStem = natal.pillars.find(item => item.key === 'day').stem, yearBranch = natal.pillars.find(item => item.key === 'year').branch;
  return { ...value, label, status: 'ready', evidenceId, stemElement: ELEMENTS[Math.floor(value.stem / 2)], branchElement: ELEMENTS[BRANCH_ELEMENTS[value.branch]],
    stemTenGod: tenGod(dayStem, value.stem), branchTenGod: tenGod(dayStem, BRANCH_MAIN_STEMS[value.branch]),
    shinsal: yearBranch === null ? null : twelveShinsal(yearBranch, value.branch) };
}

function sourceOf(value, kind, label = value.label) {
  return { kind, key: value.key, label, text: value.text };
}
function comparePair(source, target, from, to) {
  if (source.stem === null || target.stem === null || source.branch === null || target.branch === null) return [];
  const matches = [];
  if (Math.abs(source.stem - target.stem) === 5) matches.push(['stem-combination', '천간합', `${STEMS[source.stem]}·${STEMS[target.stem]}`]);
  if (mod(source.branch + target.branch, 12) === 1) matches.push(['branch-combination', '지지육합', `${BRANCHES[source.branch]}·${BRANCHES[target.branch]}`]);
  if (Math.abs(source.branch - target.branch) === 6) matches.push(['branch-clash', '지지충', `${BRANCHES[source.branch]}·${BRANCHES[target.branch]}`]);
  return matches.map(([type, label, pair]) => {
    const id = `${from.kind}:${from.key}:${from.text}|${to.kind}:${to.key}:${to.text}|${type}`;
    return { id, evidenceId: `relation:${id}`, source: from, target: to, type, label,
      body: `${from.label} ${from.text}의 ${pair.split('·')[0]}와 ${to.label} ${to.text}의 ${pair.split('·')[1]}: ${label} 관계입니다.` };
  });
}

function natalRelations(natal) {
  const result = [];
  for (let left = 0; left < natal.pillars.length; left++) for (let right = left + 1; right < natal.pillars.length; right++) {
    const source = natal.pillars[left], target = natal.pillars[right];
    result.push(...comparePair(source, target, sourceOf(source, 'natal', labels[source.key]), sourceOf(target, 'natal', labels[target.key])));
  }
  return result;
}

function buildDaewoon(natal, directionBasis, range) {
  const unavailable = (reason, reasonText) => ({ status: 'unavailable', reason, reasonText, direction: null, directionLabel: '',
    startAgeYears: null, startDate: null, startAt: null, periods: [], basis: { ruleVersion: SAJU_ANALYSIS_RULE_VERSION } });
  if (!['male', 'female'].includes(directionBasis)) return unavailable('DIRECTION_BASIS_REQUIRED', '대운 순행·역행 계산에 사용할 남·여 기준을 직접 선택해주세요. 이름이나 원국으로 추론하지 않습니다.');
  if (!natal.time) return unavailable('BIRTH_TIME_REQUIRED', '출생시간이 없어 대운 시작 나이를 확정하지 않았습니다. 원국과 선택 기간은 계속 볼 수 있습니다.');
  const year = natal.pillars.find(item => item.key === 'year'), month = natal.pillars.find(item => item.key === 'month');
  const birth = gregorianDate(natal.solarDate), [hour, minute] = natal.time.split(':').map(Number), birthAt = birth.startAt + (hour * 60 + minute) * MINUTE;
  const terms = [birth.year - 1, birth.year, birth.year + 1].flatMap(solarTermsForAnalysisYear).sort((a, b) => a.at - b.at);
  if (terms.some(term => Math.abs(term.at - birthAt) <= 3 * MINUTE)) return unavailable('BIRTH_NEAR_SOLAR_TERM', '출생시각이 절입 전후 3분 이내여서 정밀한 대운 시작을 만들지 않았습니다.');
  if (year.stem === null || month.stem === null) return unavailable('NATAL_YEAR_MONTH_UNCERTAIN', '절입 경계의 년주·월주가 미확정이어서 대운을 확정하지 않았습니다.');
  const forward = directionBasis === 'male' ? year.stem % 2 === 0 : year.stem % 2 !== 0;
  const term = forward ? terms.find(item => item.at > birthAt) : [...terms].reverse().find(item => item.at < birthAt);
  const distanceMs = Math.abs(term.at - birthAt), startAgeYears = distanceMs / (3 * DAY);
  // One explicit display conversion: 3 days = 1 year, 1 day = 4 months;
  // break the resulting 360-day age into calendar years/months + day remainder.
  // This estimated calendar start is an implementation convention, not an
  // independently observed event or a promise of second-level accuracy.
  const ageDays = distanceMs / DAY * 120, years = Math.floor(ageDays / 360), months = Math.floor((ageDays - years * 360) / 30);
  const remainderDays = ageDays - years * 360 - months * 30;
  const startAt = Math.round(monthsAfter(birthAt, years * 12 + months) + remainderDays * DAY), limitAt = gregorianDate(range.toDate).startAt + DAY;
  const direction = forward ? 'forward' : 'reverse', step = forward ? 1 : -1, periods = [];
  if (startAt > birthAt) periods.push({ index: 0, key: 'daewoon', label: '대운 시작 전', text: null, stem: null, branch: null,
    stemTenGod: null, branchTenGod: null, shinsal: null, evidenceId: 'daewoon:before-start', status: 'not-started',
    startAgeYears: 0, endAgeYears: Math.min(80, startAgeYears), startAt: birthAt, endAt: Math.min(startAt, limitAt), startDate: natal.solarDate, endDate: dateText(Math.min(startAt, limitAt) - 1) });
  for (let index = 1; index <= 9; index++) {
    const fromAge = startAgeYears + (index - 1) * 10, toAge = startAgeYears + index * 10;
    if (fromAge >= 80) break;
    const fromAt = monthsAfter(startAt, (index - 1) * 120), toAt = toAge >= 80 ? limitAt : Math.min(monthsAfter(startAt, index * 120), limitAt);
    if (fromAt >= limitAt) break;
    const stem = mod(month.stem + index * step, 10), branch = mod(month.branch + index * step, 12);
    periods.push({ ...decorate(pillar(stem, branch, 'daewoon'), `제${index} 대운`, natal, `daewoon:${index}:${STEMS[stem]}${BRANCHES[branch]}`), index,
      startAgeYears: fromAge, endAgeYears: Math.min(80, toAge),
      startAt: fromAt, endAt: toAt, startDate: dateText(fromAt), endDate: dateText(toAt - 1) });
  }
  return { status: 'ready', reason: null, reasonText: '', direction, directionLabel: forward ? '순행' : '역행', startAgeYears, startAt,
    startDate: dateText(startAt), startPrecision: 'calendar-conversion-estimate', periods,
    basis: { ruleVersion: SAJU_ANALYSIS_RULE_VERSION, directionBasis, yearPolarity: year.stem % 2 === 0 ? '양' : '음',
      termName: term.name, termAt: term.at, distanceDays: distanceMs / DAY, daysPerAgeYear: 3,
      calendarConversion: '3일=1년·1일=4개월·1개월=30일 환산 후 양력 달력에 더한 시작 추정값',
      timezone: 'Asia/Seoul (UTC+9 고정)', termSet: '12절입', uncertaintyMinutes: 3 } };
}

function periodPillar(before, after, key, natal, date) {
  const label = periodLabels[key], evidenceId = `period:${date}:${key}`;
  if (before.text === after.text) return decorate(before, label, natal, evidenceId);
  return { key, label, status: 'uncertain', text: null, hanja: null, stem: null, branch: null, stemTenGod: null, branchTenGod: null, shinsal: null, evidenceId,
    alternatives: [before, after].map(value => decorate(value, label, natal, `${evidenceId}:${value.text}`)),
    reason: 'PERIOD_SOLAR_TERM_DAY', reasonText: '선택한 하루에 절입이 바뀌거나 전후 3분 경계가 닿아 두 후보를 함께 표시합니다.' };
}

export function buildSajuAnalysis(input, { date, today = new Date() } = {}) {
  const natal = calculateSajuReference(input, { today }), birth = gregorianDate(natal.solarDate);
  const end = monthsAfter(birth.startAt, 80 * 12), range = { fromDate: natal.solarDate, toDate: dateText(end), maxAge: 80 };
  const todayDate = dateText(today.getTime()), selected = date ?? (todayDate < range.fromDate ? range.fromDate : todayDate > range.toDate ? range.toDate : todayDate);
  const selectedDate = gregorianDate(selected);
  if (selected < range.fromDate || selected > range.toDate) fail('조회 날짜는 출생일부터 만 80세 생일까지 선택해주세요.');
  const daewoon = buildDaewoon(natal, input.directionBasis, range);
  const terms = [selectedDate.year - 1, selectedDate.year, selectedDate.year + 1].flatMap(solarTermsForAnalysisYear).sort((a, b) => a.at - b.at);
  const first = yearMonthAt(selectedDate.startAt - 3 * MINUTE, selectedDate.year, terms), last = yearMonthAt(selectedDate.startAt + DAY + 3 * MINUTE - 1, selectedDate.year, terms);
  const year = periodPillar(first[0], last[0], 'year', natal, selected), month = periodPillar(first[1], last[1], 'month', natal, selected);
  const day = decorate(gregorianDayPillar(selected), '일진', natal, `period:${selected}:day`);
  const candidates = daewoon.periods.filter(item => item.startAt < selectedDate.startAt + DAY && item.endAt > selectedDate.startAt);
  const activeDaewoon = candidates.length === 1 ? candidates[0] : null;
  const sources = [year, month, day, activeDaewoon].filter(item => item?.text);
  const relations = sources.flatMap(source => natal.pillars.flatMap(target => comparePair(source, target,
    sourceOf(source, 'period', source.key === 'daewoon' ? '대운' : source.label), sourceOf(target, 'natal', labels[target.key]))));
  const warnings = [...natal.warnings];
  if (daewoon.status === 'unavailable') warnings.push(daewoon.reasonText);
  else warnings.push('대운 시작 날짜는 명시한 기산·달력 환산 규칙의 추정값이며, 유파·역사적 표준시 보정에 따라 달라질 수 있습니다.');
  if (year.status === 'uncertain' || month.status === 'uncertain') warnings.push('선택 날짜의 절입 경계는 가능한 간지를 함께 표시하며 미확정 후보의 관계를 단정하지 않습니다.');
  if (candidates.length > 1) warnings.push('선택 날짜 중 대운 구간이 바뀌므로 대운 후보를 함께 표시합니다.');
  return { ruleVersion: SAJU_ANALYSIS_RULE_VERSION, natal, range, daewoon, natalRelations: natalRelations(natal),
    period: { date: selected, year, month, day, activeDaewoon, activeDaewoonAlternatives: candidates.length > 1 ? candidates : [], relations }, warnings,
    calculationBasis: { timezone: 'Asia/Seoul (UTC+9 고정)', dayRollover: '00:00', periodDateResolution: '하루 전체·절입 전후 3분 포함',
      dayEpoch: '2000-01-07 갑자·Gregorian 민간날짜 일수', yearBoundary: '입춘', monthBoundary: '12절입',
      natalDateRange: '1920–2050', futureAnalysis: '출생 후 만80세까지의 양력·천문 절입 계산·음력 변환 범위 확장 아님' } };
}
