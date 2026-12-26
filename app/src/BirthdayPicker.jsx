import { birthdayDays, birthdayParts, updateBirthdayPart } from './domain/birthdayInput.js';
import './BirthdayPicker.css';

const words = {
  ko: { year: '연도', month: '월', day: '일', clear: '선택 지우기' },
  en: { year: 'Year', month: 'Month', day: 'Day', clear: 'Clear date' },
  ja: { year: '年', month: '月', day: '日', clear: '日付をクリア' },
};

export function BirthdayPicker({ value = '', onChange, language = 'ko', label = '생년월일', disabled = false, required = false }) {
  const text = words[language] || words.ko;
  const parts = birthdayParts(value);
  const suffixes = language === "en" ? ["", "", ""] : language === "ja" ? ["年", "月", "日"] : ["년", "월", "일"];
  const currentYear = new Date().getFullYear();
  const earliest = parts[0] && Number(parts[0]) < 1900 ? Number(parts[0]) : 1900;
  const years = Array.from({ length: currentYear - earliest + 1 }, (_, index) => String(currentYear - index));
  const months = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0'));
  const days = Array.from({ length: birthdayDays(parts[0], parts[1]) }, (_, index) => String(index + 1).padStart(2, '0'));
  return <span className="birthday-picker" role="group" aria-label={label}>
    <span className="birthday-picker-selects">
      {[years, months, days].map((options, index) => <select key={index} aria-label={`${label} ${[text.year,text.month,text.day][index]}`} value={parts[index]} required={required} disabled={disabled} autoComplete={['bday-year','bday-month','bday-day'][index]} onChange={event => onChange(updateBirthdayPart(value, index, event.target.value))}>
        <option value="">{[text.year,text.month,text.day][index]}</option>
        {options.map(option => <option value={option} key={option}>{option}{suffixes[index]}</option>)}
      </select>)}
    </span>
    {value && !disabled && <button type="button" className="birthday-picker-clear" onClick={() => onChange('')}>{text.clear}</button>}
  </span>;
}
