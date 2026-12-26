import { useId } from 'react';
import { COLOR_PALETTE, normalizeColor, colorInk } from '../domain/storePresentation.js';
import '../storePresentation.css';

export function ColorPalette({ label, value, onChange, reset, disabled = false }) {
  const id = useId(), color = normalizeColor(value);
  return <details className="store-color-picker"><summary><i aria-hidden="true" style={{ background: color }} />{label}<span>색 선택</span></summary>
    <fieldset disabled={disabled}><legend className="sr-only">{label}</legend><div className="store-color-options" role="group" aria-label={`${label} 팔레트`}>
      {COLOR_PALETTE.map(([hex, name]) => <button type="button" key={hex} aria-label={name} aria-pressed={color === hex} style={{ background: hex, color: colorInk(hex) }} onClick={() => onChange(hex)}>{color === hex ? '✓' : ''}</button>)}
    </div>
    <div className="store-custom-color"><label htmlFor={id}>직접 고르기</label><input id={id} type="color" aria-label={`${label} 직접 고르기`} value={color} onChange={event => onChange(event.target.value)} /><code>{color.toUpperCase()}</code><button type="button" onClick={() => onChange(reset)}>기본색</button></div></fieldset>{disabled && <p>매장 PC의 관리자 설정에서 변경합니다.</p>}
  </details>;
}
