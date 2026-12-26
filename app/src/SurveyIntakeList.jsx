import { useId, useMemo, useState } from 'react';
import { groupSurveyIntakes, surveyWrittenLabel } from './domain/surveyIntakeDates.js';
import './customerSelfIntakeReport.css';

const modes = [['recent', '최근 순'], ['day', '날짜별'], ['week', '주간별']];
const linkStatuses = [['all', '전체'], ['review', '검수 대기'], ['linked', '차팅 연결']];

export function SurveyIntakeList({ items, active, renderRow, emptyText, category, onCategoryChange, linkStatus, onLinkStatusChange, statusDisabled = false, initialDate = '', groupByCustomer = false }) {
  const typeId = useId();
  const [selectedMode, setMode] = useState(initialDate ? 'day' : 'recent');
  const [date, setDate] = useState(initialDate);
  const mode = selectedMode === 'customer' && !groupByCustomer ? 'recent' : selectedMode;
  const dateMode = mode === 'day' || mode === 'week';
  const groups = useMemo(() => groupSurveyIntakes(items, mode, date), [items, mode, date]);
  const empty = dateMode && date && items.length ? '선택한 기간에 작성된 설문이 없습니다.' : emptyText;

  return <div className="survey-intake-list-view">
    <div className="survey-intake-date-controls">
      {onLinkStatusChange && <div role="group" aria-label="설문 처리 상태">
        {linkStatuses.map(([value, label]) => <button key={value} type="button" disabled={!active || statusDisabled}
          aria-pressed={linkStatus === value} onClick={() => onLinkStatusChange(value)}>{label}</button>)}
      </div>}
      <div className="survey-intake-filters">
        <label htmlFor={typeId}>설문 유형</label>
        <select id={typeId} value={category} disabled={!active} onChange={event => onCategoryChange(event.target.value)}>
          <option value="">전체 설문</option><option value="skin">피부관리</option><option value="body">체형관리</option>
        </select>
      </div>
      <div role="group" aria-label="설문 작성일 분류">
        {(groupByCustomer ? [...modes, ['customer', '고객별']] : modes).map(([value, label]) => <button key={value} type="button" disabled={!active}
          aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>)}
      </div>
      {dateMode && <div className="survey-intake-date-choice">
        <label>기준 날짜<input type="date" value={date} disabled={!active}
          onChange={event => setDate(event.target.value)} /></label>
        {date && <button type="button" disabled={!active} onClick={() => setDate('')}>기간 해제</button>}
        <small>{mode === 'week' ? '월요일~일요일 · 한국 시간' : '한국 시간'}</small>
      </div>}
    </div>
    {!groups.length && empty && <p role="status">{empty}</p>}
    {groups.map(group => <section key={group.key} className="survey-intake-list-group" aria-label={group.title}>
      {group.title && <h3>{group.title}<span>{group.rows.length}건</span></h3>}
      <div className="customer-intake-list">{group.rows.map(({ item, writtenAt }) => renderRow(item, surveyWrittenLabel(writtenAt)))}</div>
    </section>)}
  </div>;
}
