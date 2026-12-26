import { useEffect, useRef, useState } from "react";
import { DATA_CASE_GROUPS } from "./domain/employeeDataCases.js";
import { shopDateKey } from "./shopDate.js";
import { employeeAccessEmptyText } from "./domain/employeeDataAccess.js";
import { EMPLOYEE_ACCESS_FORMATS } from "./domain/employeeAccessDocuments.js";
import { accessFileSnapshot } from "./domain/employeeAccessFiles.js";

export function EmployeeDataAccessPreview({ document }) {
  return <section className="employee-access-preview" aria-label="직원 열람본 미리보기"><h4>2. 내용 확인</h4><strong>{document.subject.name} · 매장 PC 열람본</strong>
    <p>조회 기간 {document.selection.fromMonth} ~ {document.selection.toMonth} · 계정은 현재 명단{document.centralNotices ? " · 중앙 안내 읽음 포함" : ""}{document.centralBusinessReads ? " · 중앙 실적 조회 기록 포함" : ""}</p>
    {document.sections.map(part => <section key={part.group}><h5>{part.title}{part.status === "not_collected" ? " · 별도 확인 필요" : ""}</h5><p>{part.note}</p>
      {part.status !== "not_collected" && (part.rows.length ? <div className="business-table"><table className="data-table"><thead><tr>{part.columns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead><tbody>
        {part.rows.map((row, index) => <tr key={index}>{row.map((value, column) => <td key={column}>{value}</td>)}</tr>)}
      </tbody></table></div> : <p>{employeeAccessEmptyText(part)}</p>)}
    </section>)}
    <ul>{document.limits.map(line => <li key={line}>{line}</li>)}</ul>
  </section>;
}

export function EmployeeDataAccessSaveForm({ document, format, busy, onFormatChange, onSave }) {
  return <fieldset disabled={busy}><legend>3. 파일 저장</legend>
    <div className="employee-access-save-row"><label>파일 종류<select value={format} onChange={e => onFormatChange(e.target.value)}>
      {["hwpx", "docx", "xlsx"].map(value => <option key={value} value={value}>{EMPLOYEE_ACCESS_FORMATS[value].label} {value === "xlsx" ? "표" : "문서"} ({value.toUpperCase()})</option>)}
    </select></label><button type="button" className="employee-access-save-button" disabled={document.sections.every(part => part.status === "not_collected")} onClick={onSave}>선택한 파일 저장</button></div>
    <p>프로그램 관리 폴더에 저장합니다. 저장한 파일은 매장관리자가 이메일 등으로 직접 전달합니다.</p>
    <small>파일은 암호화되지 않습니다. 전달 상대와 외부로 복사한 사본은 매장관리자가 직접 관리합니다. 파일 저장으로 제공 완료를 자동 기록하지 않습니다.</small>
  </fieldset>;
}

export function EmployeeDataAccessPanel({ row, api, onDirtyChange, onBusyChange }) {
  const month = shopDateKey().slice(0, 7);
  const [selection, setSelection] = useState({ fromMonth: month, toMonth: month, groups: [...row.groups] });
  const [includeCentralNotices, setIncludeCentralNotices] = useState(false);
  const [includeCentralBusinessReads, setIncludeCentralBusinessReads] = useState(false);
  const [prepared, setPrepared] = useState(null), [format, setFormat] = useState("hwpx"), [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), pending = useRef(false), intent = useRef(crypto.randomUUID());
  useEffect(() => {
    onDirtyChange?.(true);
    const changed = () => { generation.current++; setPrepared(null); setSaved(null); intent.current = crypto.randomUUID(); setBusy(false); onBusyChange?.(false); setMessage(""); setError("로그인 연결이 바뀌었습니다. 열람 범위를 다시 확인해주세요."); };
    window.addEventListener("bc-business-identity-changed", changed);
    return () => { generation.current++; window.removeEventListener("bc-business-identity-changed", changed); onDirtyChange?.(false); onBusyChange?.(false); };
  }, [row.id, row.revision, onDirtyChange, onBusyChange]);
  const edit = patch => { setSelection(old => ({ ...old, ...patch })); setPrepared(null); setSaved(null); setMessage(""); setError(""); intent.current = crypto.randomUUID(); };
  const changeFormat = value => { setFormat(value); setSaved(null); setMessage(""); setError(""); intent.current = crypto.randomUUID(); };
  async function act(exportFile = false) {
    if (pending.current) return;
    pending.current = true; setBusy(true); onBusyChange?.(true); setError(""); setMessage(""); const token = generation.current;
    try {
      if (!exportFile) {
        setPrepared(null); setSaved(null);
        const next = await apiRef.current.prepareAccess({ id: row.id, expectedRevision: row.revision, selection,
          includeCentralNotices: includeCentralNotices && selection.groups.includes("receipts"),
          includeCentralBusinessReads: includeCentralBusinessReads && selection.groups.includes("receipts") });
        if (token !== generation.current) return;
        setPrepared(next); intent.current = crypto.randomUUID();
      } else {
        setSaved(null);
        const result = await apiRef.current.issueAccess({ operationId: intent.current, prepared, format });
        if (token !== generation.current) return;
        if (result.native?.state === "saved" && result.native.current?.verified && result.native.current.status === "available") {
          setSaved(result);
          setMessage("관리 폴더에 파일을 저장했습니다. 저장한 파일을 매장관리자가 이메일 등으로 직접 전달해주세요.");
          window.dispatchEvent(new Event("bc-business-updated"));
        } else if (result.native?.state === "disposed") setMessage("이미 종료한 저장 요청입니다. 같은 요청으로 파일을 다시 만들지 않았습니다.");
        else throw new Error("저장 완료를 확인하지 못했습니다. ‘관리 파일 조회·폐기’에서 같은 요청의 현재 파일을 확인해주세요.");
      }
    } catch (e) { if (token === generation.current) { setError(exportFile ? `${e.message} 관리 파일 조회·폐기에서 저장 요청과 중간 파일을 확인해주세요.` : e.message); if (exportFile) { setPrepared(null); setSaved(null); } } }
    finally { pending.current = false; if (token === generation.current) { setBusy(false); onBusyChange?.(false); } }
  }
  async function reveal() {
    if (pending.current || !saved) return;
    pending.current = true; setBusy(true); onBusyChange?.(true); setError(""); const token = generation.current;
    try {
      const result = await apiRef.current.accessFiles.reveal({ operationId: saved.operationId, expected: accessFileSnapshot(saved.native.current) });
      if (token !== generation.current) return;
      setSaved(result); setMessage("파일 위치를 여는 요청을 보냈습니다. 매장관리자가 이메일 등으로 직접 전달해주세요.");
    } catch (e) { if (token === generation.current) setError(e.message); }
    finally { pending.current = false; if (token === generation.current) { setBusy(false); onBusyChange?.(false); } }
  }
  return <div className="employee-data-form employee-access-panel"><form onSubmit={e => { e.preventDefault(); act(); }}><fieldset disabled={busy}><legend>1. 대상·기간/범위</legend>
    <strong>대상 직원: {row.subjectName}</strong>
    <p>접수한 범위 안에서 기간과 자료를 선택합니다. 수집되지 않는 자료는 별도로 표시하며, 고객자료는 포함하지 않습니다.</p>
    <small>본인 확인은 기존 직원정보와 대조하고, 애매할 때만 신분증 원본을 확인합니다.</small>
    <div className="employee-access-range"><label>자료 조회 시작 월<input type="month" required value={selection.fromMonth} onChange={e => edit({ fromMonth: e.target.value })} /></label>
      <label>자료 조회 종료 월<input type="month" required value={selection.toMonth} onChange={e => edit({ toMonth: e.target.value })} /></label></div>
    <div className="employee-data-checks">{row.groups.map(group => <label key={group}><input type="checkbox" checked={selection.groups.includes(group)} onChange={e => edit({ groups: e.target.checked ? [...selection.groups, group] : selection.groups.filter(value => value !== group) })} />{DATA_CASE_GROUPS[group]}</label>)}</div>
    {selection.groups.includes("receipts") && <label><input type="checkbox" checked={includeCentralNotices} onChange={e => { setIncludeCentralNotices(e.target.checked); edit({}); }} /> 중앙 안내문 읽음 기록도 조회</label>}
    {selection.groups.includes("receipts") && <label><input type="checkbox" checked={includeCentralBusinessReads} onChange={e => { setIncludeCentralBusinessReads(e.target.checked); edit({}); }} /> 중앙 실적 조회 기록도 조회</label>}
    {selection.groups.includes("receipts") && <small>선택하면 중앙 관리에 연결된 매장관리자 계정으로 해당 직원만 조회합니다. 접수 내용·정산표는 보내지 않습니다. 안내문 읽음은 읽은 월, 실적 조회 기록은 조회가 발생한 월을 따릅니다. 대상 실적의 일자·월은 미리보기에서 따로 표시합니다. 중앙 로그인·다른 업무 이력은 별도 확인이 필요합니다.</small>}
    <button type="submit" disabled={!selection.groups.length}>선택한 자료 미리보기</button>
  </fieldset></form>
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {prepared && <><EmployeeDataAccessPreview document={prepared.document} /><EmployeeDataAccessSaveForm document={prepared.document} format={format} busy={busy} onFormatChange={changeFormat} onSave={() => act(true)} /></>}
    {saved && <section className="employee-access-saved" aria-label="열람 파일 저장 결과"><h4>관리 폴더에 파일을 저장했습니다</h4>
      <p className="employee-managed-file-path">{saved.native.fileName}</p>
      <button type="button" disabled={busy} onClick={reveal}>파일 위치 열기</button>
      <p>직원에게 실제로 전달했는지는 자동으로 확인하지 않습니다.</p>
      <small>이 접수의 ‘관리 파일 조회·폐기’에서 저장한 원본을 확인하고 정확한 파일을 폐기할 수 있습니다.</small>
    </section>}
  </div>;
}
