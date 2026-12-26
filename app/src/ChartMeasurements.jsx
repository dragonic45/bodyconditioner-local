import { useEffect, useState } from "react";
import { applyMeasurementRows, isMeasurementKey, measurementRows, MEASUREMENT_VIEWS } from "./chartMeasurements.js";

export function ChartMeasurements({ records, viewId, editable, onApply, onCancel, onDirtyChange }) {
  const [initial] = useState(() => measurementRows(records));
  const [rows, setRows] = useState(initial);
  const [error, setError] = useState("");
  const dirty = JSON.stringify(initial) !== JSON.stringify(rows);
  const unsupported = Object.keys(records).filter(isMeasurementKey).length - initial.length;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  const update = (id, patch) => { setRows((current) => current.map((row) => row.id === id ? { ...row, ...patch } : row)); setError(""); };
  return <form className="chart-measurements" onSubmit={(event) => {
    event.preventDefault();
    if (!editable) { setError("현재 조회 상태입니다. 입력 내용은 유지됩니다. 편집을 시작한 뒤 반영해주세요."); return; }
    if (JSON.stringify(measurementRows(records)) !== JSON.stringify(initial)) { setError("다른 기기의 측정값을 받았습니다. 입력 내용은 유지됩니다. 취소 후 다시 열어 최신 값을 확인해주세요."); return; }
    try { onApply(applyMeasurementRows(records, rows)); } catch (failure) { setError(failure.message); }
  }}>
    <p>이 방문의 측정값입니다. 반영 후 ‘차팅 저장’을 눌러주세요.</p>
    {unsupported > 0 && <p role="status">현재 버전에서 편집할 수 없는 측정 항목 {unsupported}개는 그대로 보존합니다.</p>}
    <fieldset disabled={!editable}>
      {!rows.length && <p className="measurement-empty">등록한 측정값이 없습니다.</p>}
      {rows.map((row, index) => <section className="measurement-row" key={row.id} aria-label={`측정 항목 ${index + 1}`}>
        <label><span>위치</span><select value={row.viewId} onChange={(event) => update(row.id, { viewId: event.target.value })}>{Object.entries(MEASUREMENT_VIEWS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label className="measurement-label"><span>항목명</span><input value={row.label} maxLength={60} placeholder="예: 허리 둘레" onChange={(event) => update(row.id, { label: event.target.value })} /></label>
        <label><span>측정값</span><input type="text" inputMode="decimal" value={row.value} placeholder="숫자" onChange={(event) => update(row.id, { value: event.target.value })} /></label>
        <label><span>단위</span><input value={row.unit} maxLength={12} placeholder="예: cm" onChange={(event) => update(row.id, { unit: event.target.value })} /></label>
        <button type="button" className="text-button" aria-label={`측정 항목 ${index + 1} 삭제`} onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}>삭제</button>
      </section>)}
      <button type="button" className="secondary-button" onClick={() => setRows((current) => [...current, { id: `measurement:${crypto.randomUUID()}`, viewId, label: "", value: "", unit: "" }])}>측정 항목 추가</button>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" className="secondary-button" onClick={onCancel}>취소</button><button type="submit" className="primary-button" disabled={!editable}>차트에 반영</button></footer>
  </form>;
}
