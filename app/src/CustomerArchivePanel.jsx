import { useMemo, useRef, useState } from "react";
import { customerArchiveKind, isVerifiedTestListCustomer } from "./domain/customerListArchive.js";
import { matchesCustomerIdentity } from "./domain/customerIdentityLabel.js";
import { useSettingsConfirmation } from "./SettingsConfirmation.jsx";
import "./customerArchive.css";
import "./settingsEditing.css";

export function CustomerArchivePanel({ customers = [], archivedCustomers = [], onChange, onCreateTest, creatingTest = false, allowRegisteredTests = false, onDeleteCustomer = null }) {
  const [mode, setMode] = useState("active");
  const [query, setQuery] = useState("");
  const [includeRegisteredTests, setIncludeRegisteredTests] = useState(false);
  const [selected, setSelected] = useState(new Map());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const busyRef = useRef(false);
  const [confirm, confirmation] = useSettingsConfirmation();
  const includeLocal = allowRegisteredTests && includeRegisteredTests;
  const candidates = useMemo(() => (mode === "active" ? customers : archivedCustomers).filter(row =>
    (isVerifiedTestListCustomer(row) || includeLocal && row && !row.deletedAt)
      && matchesCustomerIdentity(row, query)), [customers, archivedCustomers, mode, includeLocal, query]);
  const setView = (next) => { setMode(next); setSelected(new Map()); setMessage(""); };
  const apply = async () => {
    if (busyRef.current || !selected.size) return;
    busyRef.current = true; setBusy(true); setMessage("");
    try {
      const rows = [...selected.values()];
      const accepted = await confirm(mode === "active"
        ? `선택한 ${rows.length}명이 테스트용 가상정보임을 확인하고 목록에서 보관할까요? 방문·문진·차팅 원본은 삭제하지 않으며 언제든 복구할 수 있습니다. 예약·판매·수납 합계는 별도로 정리해야 합니다.${includeLocal ? " 직접 등록·가져온 자료는 실제 고객이 아닌 시험 자료인지 확인해주세요." : ""}`
        : `선택한 ${rows.length}명을 고객 목록으로 복구할까요? 기존 방문과 차팅 기록을 그대로 사용합니다.`);
      if (!accepted) return;
      const result = await onChange({ customers: rows, archived: mode === "active", confirmedTestData: true, ...(includeLocal ? { includeRegisteredTests: true } : {}) });
      setSelected(new Map());
      setMessage(`${result.changed}명을 ${mode === "active" ? "보관했습니다. 보관함에서 복구할 수 있습니다" : "복구했습니다"}. 연동 테스트 고객의 다른 기기 반영은 동기화 후 확인해주세요.`);
    } catch (error) {
      setMessage(error?.message ?? "정리를 완료하지 못했습니다. 기록은 임의로 삭제하지 않습니다.");
    } finally { busyRef.current = false; setBusy(false); }
  };
  if (!onChange) return null;
  return <details className="customer-archive-panel">
    <summary>테스트 고객 정리·복구 <span>보관 {archivedCustomers.length}명</span></summary>
    <div className="customer-archive-body">
      <p>선택한 시험 고객을 목록에서 보관합니다. 기록·전송 대기·충돌 자료는 삭제하지 않습니다. 예약·판매·수납 합계는 별도이며, 고객 보관 전에 시험 기록을 확인·정리해주세요. 연동 테스트 고객은 동기화 후 다른 기기에도 반영됩니다.</p>
      {allowRegisteredTests && <label><input type="checkbox" checked={includeRegisteredTests} disabled={busy} onChange={event => { setIncludeRegisteredTests(event.target.checked); setSelected(new Map()); setMessage(""); }} /> 직접 등록·가져온 시험 고객도 표시</label>}
      {includeLocal && <p>실제 고객도 함께 표시됩니다. 시험용으로 만든 고객만 선택하세요. 이 선택으로 고객의 자료 종류나 전송 권한은 바뀌지 않습니다.</p>}
      <label className="search-field"><input type="search" aria-label="정리할 고객 찾기" placeholder="이름 또는 전화번호" value={query} disabled={busy}
        onChange={event => { setQuery(event.target.value); setSelected(new Map()); setMessage(""); }} /></label>
      <div className="customer-archive-actions" role="group" aria-label="정리할 고객 종류">
        <button type="button" aria-pressed={mode === "active"} disabled={busy} onClick={() => setView("active")}>정리할 테스트 고객</button>
        <button type="button" aria-pressed={mode === "archived"} disabled={busy} onClick={() => setView("archived")}>보관함 · 복구</button>
        <button type="button" disabled={busy || !candidates.length} onClick={() => setSelected(new Map(candidates.map((row) => [row.id, { id: row.id, revision: row.revision }])))}>표시된 고객 전체 선택</button>
        <button type="button" disabled={busy || !selected.size} onClick={() => setSelected(new Map())}>선택 해제</button>
      </div>
      <div className="customer-archive-list" aria-label={mode === "active" ? "정리할 테스트 고객" : "보관한 테스트 고객"}>
        {candidates.map((row) => <div className="customer-archive-choice" key={row.id}><label>
          <input type="checkbox" checked={selected.has(row.id)} disabled={busy} onChange={(event) => {
            const checked = event.target.checked;
            setSelected((previous) => { const next = new Map(previous); if (checked) next.set(row.id, { id: row.id, revision: row.revision }); else next.delete(row.id); return next; });
          }} />
          <span><strong>{row.name}</strong><small>{row.source === 'seed' || row.source === 'synthetic-sync-customer'
            ? customerArchiveKind(row) : isVerifiedTestListCustomer(row) ? '직원이 시험용으로 확인한 자료' : '직접 등록·가져온 자료 · 시험용인지 직접 확인'}</small></span>
        </label>{mode === 'archived' && onDeleteCustomer && <button type="button" className="danger" disabled={busy} onClick={() => onDeleteCustomer(row)}>고객 삭제…</button>}</div>)}
        {!candidates.length && <p>{query.trim() ? "조건에 맞는 고객이 없습니다." : mode === "active" ? "정리할 테스트 고객이 없습니다." : "보관된 고객이 없습니다."}</p>}
      </div>
      <div className="customer-archive-actions">
        <button type="button" className="primary-button" disabled={busy || !selected.size} onClick={apply}>{busy ? "확인·처리 중" : `선택 ${selected.size}명 ${mode === "active" ? "보관" : "복구"}`}</button>
        {onCreateTest && <button type="button" className="secondary-button" disabled={busy || creatingTest} onClick={onCreateTest}>{creatingTest ? "만드는 중" : "필요할 때만 · 새 연동 시험 고객 만들기"}</button>}
      </div>
      {message && <p role="status" aria-live="polite">{message}</p>}
    </div>
    {confirmation}
  </details>;
}
