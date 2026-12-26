import { useEffect, useId, useRef, useState } from "react";
import "./CustomerRegionPicker.css";

export function CustomerRegionPicker({ catalog, label, value = null, onChange, disabled = false }) {
  const fieldId = useId(), opener = useRef(null), firstSelect = useRef(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ province: "", district: "", locality: "" });
  const state = catalog.selectionState(value), districts = catalog.districts(draft.province);
  const localities = catalog.localities(draft.district);
  const selected = localities.find(row => row.code === draft.locality);
  const close = () => { setEditing(false); opener.current?.focus(); };
  useEffect(() => { if (editing) firstSelect.current?.focus(); }, [editing]);
  function begin() {
    const row = value?.codeSystem === catalog.codeSystem ? catalog.lookup(value.code) : null;
    const usable = row?.state === "active" && row.level === "locality";
    setDraft(usable ? { province: row.provinceCode, district: row.districtCode, locality: row.code }
      : { province: "", district: "", locality: "" });
    setEditing(true);
  }
  function chooseProvince(province) {
    const nextDistricts = catalog.districts(province);
    setDraft({ province, district: nextDistricts.length === 1 ? nextDistricts[0].code : "", locality: "" });
  }
  return <section className="customer-region-picker" aria-labelledby={`${fieldId}-label`}>
    <div className="customer-region-heading">
      <h3 id={`${fieldId}-label`}>{label} <small>선택 입력</small></h3>
      <button type="button" ref={opener} disabled={disabled} onClick={begin} aria-expanded={editing}
        aria-controls={`${fieldId}-editor`}>{value ? "지역 변경" : "지역 선택"}</button>
    </div>
    <p className="customer-region-value" aria-live="polite">{value?.fullName || "입력하지 않음"}</p>
    {!["empty", "current"].includes(state) && <p className="customer-region-history">
      이전에 기록한 지역을 유지하고 있습니다. 변경할 때 현재 목록에서 다시 선택해주세요.
    </p>}
    {editing && <fieldset id={`${fieldId}-editor`} className="customer-region-editor" disabled={disabled}
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <legend>{label} 선택</legend>
      <div className="customer-region-selects">
        <label>시·도<select ref={firstSelect} value={draft.province} onChange={event => chooseProvince(event.target.value)}>
          <option value="">선택해주세요</option>
          {catalog.provinces().map(row => <option key={row.code} value={row.code}>{row.name}</option>)}
        </select></label>
        <label>시·군·구<select value={draft.district} disabled={!draft.province}
          onChange={event => setDraft(current => ({ ...current, district: event.target.value, locality: "" }))}>
          <option value="">선택해주세요</option>
          {districts.map(row => <option key={row.code} value={row.code}>{row.name}</option>)}
        </select></label>
        <label>읍·면·동<select value={draft.locality} disabled={!draft.district}
          onChange={event => setDraft(current => ({ ...current, locality: event.target.value }))}>
          <option value="">선택해주세요</option>
          {localities.map(row => <option key={row.code} value={row.code}>{row.name}</option>)}
        </select></label>
      </div>
      <p className="customer-region-help">동네까지만 선택합니다. 상세 주소는 입력하지 않습니다.</p>
      <div className="customer-region-actions">
        <button type="button" disabled={!value} onClick={() => { onChange(null); close(); }}>입력 지우기</button>
        <span />
        <button type="button" onClick={close}>취소</button>
        <button type="button" className="customer-region-apply" disabled={!selected}
          onClick={() => { onChange(catalog.select(selected.code)); close(); }}>선택 적용</button>
      </div>
    </fieldset>}
  </section>;
}
