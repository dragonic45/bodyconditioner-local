import { useId, useMemo, useRef, useState } from 'react';
import { CalendarDots, CaretLeft, CaretRight, ArrowsClockwise } from '@phosphor-icons/react';
import { visibleMonthDays } from './appointments/calendarPresentation.js';
import { calendarDays, dayOfWeek } from './domain/localAppointments.js';
import { surveyWrittenAt } from './domain/surveyIntakeDates.js';
import { shiftShopDateKey, shopDateKey } from './shopDate.js';
import { useSurveyIntakeFeed } from './useSurveyIntakeFeed.js';
import './customerSurveyCalendar.css';

const weekdays = ['월', '화', '수', '목', '금', '토', '일'];
const shortDate = day => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;
const weekday = day => weekdays[(dayOfWeek(day) + 6) % 7];
const validDay = day => day >= '2000-01-01' && day <= '2199-12-31';
const monthKey = (day, offset) => {
  const [year, month] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10);
};

export function CustomerSurveyCalendar({ api, active, scope, onOpenDate }) {
  const titleId = useId(), datesRef = useRef(null);
  const [mode, setMode] = useState('month');
  const [date, setDate] = useState(() => shopDateKey());
  const { items, loading, error, refresh } = useSurveyIntakeFeed(api, { active, scope, auto: true });
  const counts = useMemo(() => {
    const result = new Map();
    for (const item of items) {
      const writtenAt = surveyWrittenAt(item.writtenAt, item.submittedAt);
      if (!writtenAt) continue;
      const day = shopDateKey(writtenAt);
      result.set(day, (result.get(day) ?? 0) + 1);
    }
    return result;
  }, [items]);
  const month = date.slice(0, 7), weekView = mode === 'week';
  const calendar = calendarDays(date, mode);
  const days = weekView ? calendar : visibleMonthDays(calendar, month);
  const period = days.filter(day => weekView || day.startsWith(month));
  const total = period.reduce((sum, day) => sum + (counts.get(day) ?? 0), 0);
  const dayCount = counts.get(date) ?? 0;
  const recentDay = !total ? [...counts.keys()].filter(validDay).sort().at(-1) : null;
  const title = weekView ? `${shortDate(days[0])}–${shortDate(days.at(-1))}` : `${date.slice(0, 4)}년 ${Number(date.slice(5, 7))}월`;
  const today = shopDateKey();
  const step = direction => weekView ? shiftShopDateKey(date, direction * 7) : monthKey(date, direction);
  const selectDate = (day, open = false) => {
    setDate(day);
    if (open && counts.get(day)) onOpenDate(day);
  };
  const moveDateFocus = (event, day) => {
    const verticalStep = weekView ? 1 : 7;
    const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -verticalStep, ArrowDown: verticalStep };
    const next = event.key === 'Home' ? period[0] : event.key === 'End' ? period.at(-1)
      : Object.hasOwn(moves, event.key) ? shiftShopDateKey(day, moves[event.key]) : null;
    if (!next) return;
    event.preventDefault();
    if (!validDay(next)) return;
    setDate(next);
    requestAnimationFrame(() => datesRef.current?.querySelector(`[data-date="${next}"]`)?.focus());
  };
  return <section className="customer-survey-calendar" aria-labelledby={titleId}>
    <header><h2 id={titleId}><CalendarDots size={19} aria-hidden="true" /> 달력</h2>
      <div className="survey-calendar-header-actions">
        <button type="button" className="survey-calendar-today" disabled={date === today} onClick={() => selectDate(today)}>오늘</button>
        <button type="button" className="icon-button" title="접수 건수 새로고침" aria-label="접수 건수 새로고침"
          disabled={!active || loading} onClick={() => void refresh()}><ArrowsClockwise size={17} aria-hidden="true" /></button>
      </div></header>
    <div className="survey-calendar-modes" role="group" aria-label="달력 보기">
      <button type="button" aria-pressed={mode === 'month'} onClick={() => setMode('month')}>월간</button>
      <button type="button" aria-pressed={mode === 'week'} onClick={() => setMode('week')}>주간</button>
    </div>
    <div className="survey-calendar-period">
      <button className="icon-button" type="button" aria-label={weekView ? '이전 주' : '이전 달'} disabled={!validDay(step(-1))} onClick={() => setDate(step(-1))}><CaretLeft size={17} aria-hidden="true" /></button>
      <div aria-live="polite"><strong>{title}</strong><small>접수 <b>{total}건</b></small></div>
      <button className="icon-button" type="button" aria-label={weekView ? '다음 주' : '다음 달'} disabled={!validDay(step(1))} onClick={() => setDate(step(1))}><CaretRight size={17} aria-hidden="true" /></button>
    </div>
    <div ref={datesRef} className={weekView ? 'survey-calendar-week' : 'survey-calendar-grid'} aria-label="접수 날짜">
      {!weekView && weekdays.map(label => <span className={`survey-calendar-weekday${label === '일' ? ' is-sunday' : ''}`} key={label} aria-hidden="true">{label}</span>)}
      {days.map(day => {
        if (!validDay(day) || !weekView && !day.startsWith(month)) return <span key={day} aria-hidden="true" />;
        const count = counts.get(day) ?? 0;
        const className = ['survey-calendar-day', day === today && 'is-today', dayOfWeek(day) === 0 && 'is-sunday', count > 0 && 'has-intakes'].filter(Boolean).join(' ');
        return <button type="button" key={day} data-date={day} className={className} tabIndex={day === date ? 0 : -1}
          aria-label={`${day} 설문 ${count}건`} aria-current={day === today ? 'date' : undefined} aria-pressed={day === date}
          disabled={!active} onKeyDown={event => moveDateFocus(event, day)} onClick={() => selectDate(day, true)}>
          <span>{weekView ? `${shortDate(day)} (${weekday(day)})` : Number(day.slice(8))}</span>
          {count > 0 ? <small className="survey-calendar-count">{!weekView && count > 99 ? '99+' : `${count}건`}</small> : weekView && <small className="survey-calendar-no-count">접수 없음</small>}
        </button>;
      })}
    </div>
    <footer className="survey-calendar-selection">
      <p role="status"><strong>{shortDate(date)} ({weekday(date)})</strong><span>{loading ? '확인 중…' : dayCount ? `접수 ${dayCount}건` : '접수 없음'}</span></p>
      {dayCount > 0 ? <button type="button" className="survey-calendar-open" disabled={!active} onClick={() => onOpenDate(date)}>목록 보기</button>
        : recentDay && <button type="button" className="survey-calendar-open" disabled={!active} onClick={() => selectDate(recentDay, true)}>최근 접수 보기</button>}
    </footer>
    {error && <p className="survey-calendar-error" role="alert">{error}</p>}
  </section>;
}
