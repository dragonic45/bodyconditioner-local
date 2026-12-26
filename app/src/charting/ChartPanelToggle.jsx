import React from 'react';
import './chartPanelToggle.css';

export function ChartPanelToggle({ open, controls, onToggle, buttonRef }) {
  const label = open ? '오른쪽 패널 접기' : '오른쪽 패널 열기';
  return <button
    ref={buttonRef}
    className="chart-panel-toggle"
    type="button"
    aria-label={label}
    aria-controls={controls}
    aria-expanded={open}
    title={label}
    onClick={onToggle}
  >
    <span aria-hidden="true" />
  </button>;
}
