// Read only explicitly labelled fields. The caller owns sender verification,
// business scope, chronology, identity matching and all appointment mutations.
const fields = new Map();
for (const [key, labels] of Object.entries({
  externalId: ['예약번호', '네이버예약번호', '예약ID'],
  status: ['상태', '예약상태', '처리상태'],
  businessName: ['업체', '업체명', '매장', '매장명', '사업장명', '상호명', '지점명'],
  customerName: ['예약자', '예약자명', '예약자이름', '고객명', '신청자명'],
  phone: ['예약자전화번호', '예약자연락처', '예약자휴대폰번호', '고객연락처', '연락처', '전화번호', '휴대폰번호'],
  staffName: ['담당', '담당자', '담당자명', '관리사', '디자이너', '시술자'],
  serviceName: ['상품', '상품명', '예약상품', '예약상품명', '서비스', '서비스명', '프로그램', '시술명'],
  visit: ['이용일시', '예약일시', '방문일시', '이용일정', '예약일정', '방문일정'],
  day: ['이용일', '이용날짜', '예약일', '예약날짜', '방문일'],
  time: ['이용시간', '예약시간', '방문시간', '시작시간'],
  endTime: ['종료시간', '이용종료시간'],
  after: ['변경후', '변경후일시', '변경후이용일시', '변경후예약일시', '변경후방문일시'],
  requested: ['신청일시', '접수일시', '예약신청일시'],
  confirmed: ['확정일시', '예약확정일시'],
  changed: ['변경일시', '예약변경일시'],
  cancelled: ['취소일시', '예약취소일시'],
  event: ['상태변경일시', '처리일시'],
})) {
  for (const label of labels) fields.set(label, key);
}

const KST = 9 * 3600000;
const pad = n => String(n).padStart(2, '0');
const blank = () => ({
  externalId: null, status: 'unknown', date: null, start: null, end: null,
  customerName: null, phone: null, serviceName: null, staffName: null,
  businessName: null, eventAt: null, issues: [],
});

function action(value) {
  const token = value.replace(/\s/g, '').replace(/[.!]$/, '');
  if (/^(?:신규|새로운|새)?예약(?:이|이새로)?들어왔습니다$/.test(token)) return 'requested';
  const word = token.replace(/^(?:신규|새로운|새)?예약(?:이새로|이신규로|건이|이)?/, '')
    .replace(/(?:알림|안내|이?되었습니다|됐습니다|되었어요|됐어요|이접수되었습니다)$/, '');
  if (/^(?:신청|접수|요청|대기|확정대기|변경요청|변경신청|신청완료|신규신청)$/.test(word)) return 'requested';
  if (/^확정(?:완료)?$/.test(word)) return 'confirmed';
  if (/^(?:일정)?변경(?:완료|확정)?$/.test(word)) return 'changed';
  if (/^취소(?:완료)?$/.test(word)) return 'cancelled';
  return null;
}

function subjectAction(subject) {
  const title = subject.replace(/\s/g, '');
  const match = /^(?:\[네이버예약(?:주문|사업자)?\]|네이버예약[:：-]?)(?:\[사업자(?:용)?\])?(.+)$/.exec(title);
  return match ? action(match[1]) : null;
}

function fieldPair(line) {
  const match = /^(?:[-•·▪▶]\s*)?([가-힣A-Z ]{1,32}?)(?:(?: *[:：]|\t+)\s*(.*))?$/.exec(line);
  if (!match) return null;
  const key = fields.get(match[1].replace(/ /g, ''));
  return key ? {key, value: match[2]} : null;
}

function readFields(text, issues) {
  const values = new Map();
  let pending = null;
  for (const rawLine of text.split(/\r\n?|\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(?:>|＞|[-_ ]*(?:original message|forwarded message|전달된 메시지|원본 메일|이전 메일|원본 메시지)|(?:from|보낸사람|보낸 사람|제목|subject)\s*[:：]|On .+ wrote:|.*님이 작성:|<blockquote)/i.test(line)) {
      issues.add('QUOTED_CONTENT');
      break;
    }
    if (/^(?:\[?(?:이전|과거|기존)\s*예약(?:\s*(?:내역|정보|기록))?|\[?변경\s*(?:내역|이력)|예약\s*이력|\[?변경\s*전\s*\]?$)/.test(line)) {
      issues.add('HISTORY_SECTION');
      break;
    }
    // Free-form customer comments can contain pasted field labels.
    if (/^(?:[-•·▪▶]\s*)?\[?(?:고객\s*|예약자\s*)?(?:요청\s*사항|전달\s*사항|메모|문의\s*내용|취소\s*사유)\]?(?:\s*[:：]|$)/.test(line)) break;
    if (/^\[?(?:업체|매장|사업자)\s*(?:정보|연락처 안내)\]?$/.test(line)) break;
    // Both mail adapters put visible table cells on separate lines.
    // A second label must never be consumed as the previous field's value.
    const pair = fieldPair(line);
    if (pending && pair) issues.add('EMPTY_FIELD');
    if (!pending && !pair) continue;
    const key = pair ? pair.key : pending;
    const value = pair ? pair.value : line;
    pending = null;
    if (values.has(key)) {
      issues.add('DUPLICATE_FIELD');
      values.set(key, null);
    } else if (!value) {
      pending = key;
    } else if (value.length > 180) {
      issues.add('INVALID_FIELD_LENGTH');
      values.set(key, null);
    } else {
      values.set(key, value);
    }
  }
  if (pending) issues.add('EMPTY_FIELD');
  return values;
}

function phoneDigits(value) {
  if (!/^(?:0|\+82[ -]?)(?:10|1[16789]|2|3[1-3]|4[1-4]|5[1-5]|6[1-4]|70)[ -]?\d{3,4}[ -]?\d{4}$/.test(value)) return null;
  const digits = value.replace(/^\+82/, '0').replace(/[ -]/g, '');
  if (/^0(?:10|70)/.test(digits) && digits.length !== 11) return null;
  return digits;
}

function readIdentity(values, result, issues) {
  const id = values.get('externalId');
  if (id && !phoneDigits(id.replace(/_/g,"-")) && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id) && /\d/.test(id)) result.externalId = id;
  else issues.add(values.has('externalId') ? 'INVALID_EXTERNAL_ID' : 'MISSING_EXTERNAL_ID');

  for (const key of ['customerName', 'phone', 'staffName', 'businessName', 'serviceName']) {
    if (!values.has(key)) continue;
    const value = values.get(key);
    if (key === 'phone') {
      result.phone = value ? phoneDigits(value) : null;
      if (!result.phone) issues.add('INVALID_PHONE');
      continue;
    }
    const person = key === 'customerName' || key === 'staffName';
    const valid = person ? /^[가-힣A-Za-z][가-힣A-Za-z ·'-]{0,39}$/
      : /^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ()&+,·_-]{0,79}$/;
    if (value && valid.test(value) && !/\d(?:[ -]?\d){6}|(?:https?|www|mailto|token|password|비밀번호|인증번호)/i.test(value)) {
      result[key] = value;
    } else {
      issues.add(person ? 'INVALID_PERSON_NAME' : 'INVALID_BOOKING_LABEL');
    }
  }
}

function validDay(value) {
  const day = Date.parse(value + 'T00:00:00Z');
  return /^(?:20|21)\d{2}-\d{2}-\d{2}$/.test(value) && Number.isFinite(day)
    && new Date(day).toISOString().slice(0, 10) === value;
}

// Avoid Date.parse's machine-local fallback, leap-day rollover and implicit zones.
function instant(value) {
  if (typeof value !== 'string' || value.length > 48) return null;
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(value);
  if (!match || match[2] === '-00:00' || !validDay(match[1])) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function localParts(ms) {
  const day = new Date(ms + KST);
  return {date: day.toISOString().slice(0, 10), minute: day.getUTCHours() * 60 + day.getUTCMinutes()};
}

function minutes(value) {
  const parts = /^(오전|오후)?\s*(\d{1,2})(?::(\d\d)|\s*시(?:\s*(\d{1,2})\s*분|\s*(반))?)$/.exec(value);
  if (!parts) return null;
  const h = Number(parts[2]), m = Number(parts[3] ?? parts[4] ?? (parts[5] ? 30 : 0));
  if (m > 59 || h > 23 || (parts[1] && (h < 1 || h > 12))) return null;
  return (parts[1] ? h % 12 + (parts[1] === '오후' ? 12 : 0) : h) * 60 + m;
}

function koreanTime(value, issues, event = false) {
  const match = /^(\d{4})(?:\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일|([.\/-])\s*(\d{1,2})\4\s*(\d{1,2})\.?)(?:\s*\(([일월화수목금토])(?:요일)?\)|\s+([일월화수목금토])요일)?\s+(.+)$/.exec(value);
  if (!match) {
    issues.add(event ? 'INVALID_EVENT_TIME' : 'INVALID_VISIT_DATE');
    return null;
  }
  const date = match[1] + '-' + pad(match[2] ?? match[5]) + '-' + pad(match[3] ?? match[6]);
  const weekday = match[7] || match[8];
  if (!validDay(date) || (weekday && '일월화수목금토'[new Date(date + 'T00:00:00Z').getUTCDay()] !== weekday)) {
    issues.add(validDay(date) ? 'WEEKDAY_MISMATCH' : 'INVALID_DATE');
    return null;
  }
  const clockText = match[9].replace(/\s*(?:KST|한국시간|\(KST\))$/i, '');
  const seconds = event && /\d:\d\d:[0-5]\d$/.test(clockText) ? Number(clockText.slice(-2)) : 0;
  const clocks = (event ? clockText.replace(/(\d:\d\d):[0-5]\d$/, '$1') : clockText).split(/\s*[~～–—-]\s*/);
  const start = minutes(clocks[0]);
  const end = clocks.length === 2 ? minutes(clocks[1]) : null;
  if (start === null || clocks.length > (event ? 1 : 2) || (clocks.length === 2 && (end === null || end <= start))) {
    issues.add(event ? 'INVALID_EVENT_TIME' : 'INVALID_VISIT_TIME');
    return null;
  }
  return event ? {date, start, seconds} : {date, start, end};
}

function calendarTime(raw, issues) {
  const from = instant(raw.calendarStart), to = instant(raw.calendarEnd);
  if (from === null || to === null || from % 60000 || to % 60000 || to <= from) {
    issues.add('INVALID_CALENDAR_TIME');
    return null;
  }
  const start = localParts(from), end = localParts(to);
  if (!validDay(start.date) || start.date !== end.date) {
    issues.add('CROSS_DAY_VISIT');
    return null;
  }
  return {date: start.date, start: start.minute, end: end.minute};
}

function visitTime(values, issues) {
  const times = ['after', 'visit'].filter(key => values.has(key));
  if (values.has('day') || values.has('time')) times.push('split');
  if (times.length > 1 || (!times.length && values.has('endTime'))) {
    issues.add('CONFLICTING_VISIT_TIMES');
    return null;
  }
  if (!times.length) return null;
  const text = times[0] === 'split' ? values.get('day') + ' ' + values.get('time') : values.get(times[0]);
  return koreanTime(String(text) + (values.has('endTime') ? '~' + values.get('endTime') : ''), issues);
}

function eventInstant(value, issues) {
  const ms = instant(value);
  if (ms !== null) return new Date(ms).toISOString();
  const time = koreanTime(value || '', issues, true);
  if (!time) return null;
  return new Date(Date.parse(time.date + 'T00:00:00+09:00') + time.start * 60000 + time.seconds * 1000).toISOString();
}

const publicStatus = kind => kind === 'changed' ? 'confirmed' : kind;

function resolveAction(raw, subject, values, issues) {
  const brandedTitle = subjectAction(subject);
  const title = brandedTitle || action(subject);
  const body = action(values.get('status') || '');
  const calendar = raw.source === 'calendar';
  const native = calendar && ['confirmed', 'tentative', 'cancelled'].includes(raw.calendarStatus)
    ? (raw.calendarStatus === 'tentative' ? 'requested' : raw.calendarStatus) : null;
  if (calendar && !native) issues.add('INVALID_CALENDAR_STATUS');
  if (values.has('status') && !body) issues.add('INVALID_STATUS');
  if (!calendar && raw.source !== 'manual' && !brandedTitle) {
    const general = /^\[네이버예약(?:사업자)?\](?:예약)?(?:알림|안내)?$/.test(subject.replace(/\s/g, ''));
    if (!general || !body) issues.add('UNRECOGNIZED_SUBJECT');
  }
  const actions = [title, body, native].filter(Boolean);
  if (!actions.length) issues.add('MISSING_STATUS');
  const statuses = new Set(actions.map(publicStatus));
  // A cancellation can include its prior confirmation. The reverse is ambiguous,
  // as is a request with a completed confirmation in the same notice.
  if (statuses.size > 1 || (values.has('after') && !statuses.has('confirmed')) ||
      (values.has('cancelled') && !statuses.has('cancelled')) ||
      (statuses.has('requested') && (values.has('confirmed') || values.has('changed')))) {
    issues.add('STATUS_CONFLICT');
  }
  if (issues.has('INVALID_STATUS') || issues.has('STATUS_CONFLICT') || !actions.length) return 'unknown';
  if (actions.includes('changed') || values.has('after')) return 'changed';
  return actions[0];
}

function readEvent(values, kind, issues) {
  if (kind === 'unknown') return null;
  const keys = [kind, 'event'].filter(key => values.has(key));
  if (keys.length > 1) {
    issues.add('CONFLICTING_EVENT_TIMES');
    return null;
  }
  if (keys.length) return eventInstant(values.get(keys[0]), issues);
  // Google updated is an edit time, e.g. a location change, not a booking status timestamp.
  return null;
}

function readVisit(raw, values, result, issues) {
  const textTime = visitTime(values, issues);
  let time = textTime;
  if (raw.source === 'calendar' && (result.status !== 'cancelled' || raw.calendarStart || raw.calendarEnd)) {
    time = calendarTime(raw, issues);
    if (time && textTime && (time.date !== textTime.date || time.start !== textTime.start ||
        (textTime.end !== null && time.end !== textTime.end))) {
      issues.add('CALENDAR_TIME_CONFLICT');
      return;
    }
  }
  if (time) Object.assign(result, time);
  else if (result.status !== 'cancelled') issues.add('MISSING_VISIT_TIME');
}

/** Parse plain Korean business notifications in memory. An issue always means review. */
export function parseBookingNotice(raw) {
  const result = blank();
  const reject = code => ({...result, issues: [code]});
  if (!raw || !['gmail', 'naver', 'calendar', 'manual'].includes(raw.source)) return reject('INVALID_SOURCE');
  const subject = raw.subject ?? '', text = raw.text ?? '';
  if (typeof subject !== 'string' || typeof text !== 'string') return reject('INVALID_INPUT');
  if (subject.length > 256 || text.length > 524288) return reject('NOTICE_TOO_LONG');
  if (/[\r\n]/.test(subject) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/.test(subject + text)) {
    return reject('UNSAFE_TEXT');
  }
  const issues = new Set();
  // A deleted calendar entry may retain only its provider ID and update time.
  if (raw.source === 'calendar' && raw.calendarStatus === 'cancelled' && !subject.trim() && !text.trim()) {
    result.status = 'cancelled';
    if (!raw.sourceId) result.issues.push('MISSING_CALENDAR_ID');
    return result;
  }
  if (/^(?:re|fw|fwd|답장|전달)\s*[:：]/i.test(subject.trim())) return reject('QUOTED_CONTENT');
  if (/(?:고객님|이용자님|회원님|예약자님|고객용|이용자용|예약하신|내\s*예약\s*(?:확인|보기|관리)|나의\s*예약)/.test(subject + '\n' + text)) {
    return reject('GUEST_NOTICE');
  }
  if (/<\/?(?:html|body|script|style|table|div|blockquote|a|img)\b/i.test(text)) return reject('UNSAFE_MARKUP');
  const values = readFields(text, issues);
  const kind = resolveAction(raw, subject, values, issues);
  result.status = publicStatus(kind);
  readIdentity(values, result, issues);
  readVisit(raw, values, result, issues);
  result.eventAt = readEvent(values, kind, issues);
  result.issues = [...issues];
  return result;
}
