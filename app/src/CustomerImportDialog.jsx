import { useEffect, useRef, useState } from "react";
import { buildCustomerImportTemplate, CUSTOMER_IMPORT_TEMPLATE_FILENAME, decodeCustomerImportFile, hasExistingImportPhone, parseCustomerCsv, prepareCustomerImport, suggestCustomerImportMapping } from "./customerImport.js";
import "./customerImport.css";

const fieldLabels = { name: "이름", birth: "생년월일", phone: "전화번호" };
const authCodes = new Set(["AUTH", "LOCAL_AUTH_REQUIRED", "FORBIDDEN", "LOCAL_AUTH_EXPIRED", "AUTH_EXPIRED"]);

export function CustomerImportDialog({ storeId, registrationScope, customers = [], archivedCustomers = [], saveCustomerBasic, onClose, onDirtyChange, onImported }) {
  const dialogRef = useRef(null), fileRef = useRef(null), busyRef = useRef(false), mountedRef = useRef(true), operationRef = useRef(0);
  const currentRef = useRef({ registrationScope, storeId, customers, archivedCustomers, saveCustomerBasic, onClose, onImported });
  currentRef.current = { registrationScope, storeId, customers, archivedCustomers, saveCustomerBasic, onClose, onImported };
  const [fileInfo, setFileInfo] = useState(null), [parsed, setParsed] = useState(null), [mapping, setMapping] = useState({ name: -1, birth: -1, phone: -1 });
  const [rows, setRows] = useState([]), [selected, setSelected] = useState(new Set()), [outcomes, setOutcomes] = useState({});
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [status, setStatus] = useState("");
  const scope = `${storeId}:${registrationScope}`;
  const initialScope = useRef(scope);
  const alive = (operation, startScope) => mountedRef.current && operationRef.current === operation && `${currentRef.current.storeId}:${currentRef.current.registrationScope}` === startScope;

  useEffect(() => {
    mountedRef.current = true;
    const opener = document.activeElement;
    dialogRef.current?.showModal(); fileRef.current?.focus();
    return () => { mountedRef.current = false; operationRef.current += 1; if (opener?.isConnected) opener.focus(); };
  }, []);
  useEffect(() => { onDirtyChange?.(Boolean(parsed) || busy); }, [parsed, busy, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (initialScope.current === scope) return;
    operationRef.current += 1;
    setRows([]); setParsed(null); setSelected(new Set()); setOutcomes({}); setFileInfo(null);
    setError("로그인 계정이나 매장이 바뀌어 가져오기를 중단했습니다. 다시 파일을 선택해주세요.");
    setStatus(""); setBusy(false); busyRef.current = false; initialScope.current = scope;
    if (fileRef.current) fileRef.current.value = "";
  }, [scope]);

  const close = () => {
    if (busyRef.current) return;
    if (parsed && !window.confirm("가져오기 화면을 닫을까요? 이미 등록한 고객은 유지됩니다. 저장하지 않은 파일 선택과 미리보기는 닫힙니다.")) return;
    onClose?.();
  };
  const downloadTemplate = () => {
    if (busyRef.current) return;
    try {
      const url = URL.createObjectURL(new Blob([buildCustomerImportTemplate()], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url; link.download = CUSTOMER_IMPORT_TEMPLATE_FILENAME;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setStatus("빈 양식 다운로드를 요청했습니다. 파일을 채운 뒤 CSV 파일 선택으로 불러와주세요. 양식에는 예시 고객이 없습니다.");
    } catch { setError("빈 양식 다운로드를 시작하지 못했습니다. 엑셀 첫 줄에 이름·생년월일·전화번호를 각각 한 열씩 입력해 CSV UTF-8로 저장할 수도 있습니다."); }
  };
  const readFile = async event => {
    const file = event.target.files?.[0];
    if (!file || busyRef.current) return;
    const startScope = scope, operation = ++operationRef.current;
    busyRef.current = true; setBusy(true); setError(""); setStatus("파일을 확인하고 있습니다.");
    setRows([]); setParsed(null); setOutcomes({}); setSelected(new Set()); setFileInfo(null);
    try {
      const decoded = await decodeCustomerImportFile(file);
      const result = parseCustomerCsv(decoded.text);
      if (!alive(operation, startScope)) return;
      setParsed(result); setMapping(suggestCustomerImportMapping(result.headers));
      setFileInfo({ name: file.name, encoding: decoded.encoding }); setStatus("열을 확인한 뒤 미리보기를 눌러주세요.");
    } catch (failure) { if (alive(operation, startScope)) { setError(failure.message); setStatus(""); } }
    finally { if (alive(operation, startScope)) { busyRef.current = false; setBusy(false); } }
  };
  const preview = async () => {
    if (busyRef.current || !parsed) return;
    const startScope = scope, operation = ++operationRef.current;
    busyRef.current = true; setBusy(true); setError("");
    try {
      const checked = await prepareCustomerImport({ parsed, mapping, storeId, customers, archivedCustomers });
      if (!alive(operation, startScope)) return;
      const prepared = checked.map(row => outcomes[row.requestId]?.kind === "failed" && rows.some(prior => prior.requestId === row.requestId && prior.kind === "ready") ? { ...row, kind: "ready", issue: "" } : row);
      setRows(prepared); setSelected(new Set(prepared.filter(row => row.kind === "ready" && outcomes[row.requestId]?.kind !== "created").map(row => row.requestId)));
      setStatus("이름·생년월일·연락처와 제외 사유를 확인한 뒤 선택한 고객을 등록해주세요.");
    } catch (failure) { if (alive(operation, startScope)) setError(failure.message); }
    finally { if (alive(operation, startScope)) { busyRef.current = false; setBusy(false); } }
  };
  const submit = async () => {
    if (busyRef.current || !saveCustomerBasic) return;
    const pending = rows.filter(row => selected.has(row.requestId) && row.kind === "ready" && !["created", "duplicate"].includes(outcomes[row.requestId]?.kind));
    if (!pending.length) return;
    const startScope = scope, operation = ++operationRef.current, imported = [];
    busyRef.current = true; setBusy(true); setError("");
    let completed = 0, failed = 0;
    try {
      for (const row of pending) {
        if (!alive(operation, startScope)) break;
        setStatus(`${completed + failed + 1} / ${pending.length} 고객을 등록하고 있습니다.`);
        const current = currentRef.current;
        // A failed response may already have committed. Replay its exact request ID
        // so the storage receipt can confirm success without creating another row.
        if (outcomes[row.requestId]?.kind !== "failed" && hasExistingImportPhone(row.phone, storeId, [...current.customers, ...current.archivedCustomers])) {
          setOutcomes(prior => ({ ...prior, [row.requestId]: { kind: "duplicate", label: "기존 연락처 확인 필요 · 제외" } }));
          failed += 1; continue;
        }
        try {
          const result = await current.saveCustomerBasic({ requestId: row.requestId, storeId, name: row.name, birth: row.birth, phone: row.phone, dataOrigin: "customer-import" });
          if (!alive(operation, startScope)) break;
          if (result?.status === "phone_candidates") {
            failed += 1;
            setOutcomes(prior => ({ ...prior, [row.requestId]: { kind: "duplicate", label: "기존 연락처 확인 필요 · 제외" } }));
          } else if (result?.status === "created" && result.customer) {
            completed += 1; imported.push(result.customer);
            setOutcomes(prior => ({ ...prior, [row.requestId]: { kind: "created", label: "등록 완료" } }));
            setSelected(prior => { const next = new Set(prior); next.delete(row.requestId); return next; });
          } else throw new Error("저장 완료를 확인하지 못했습니다. 같은 요청으로 다시 확인할 수 있습니다.");
        } catch (failure) {
          if (!alive(operation, startScope)) break;
          failed += 1;
          setOutcomes(prior => ({ ...prior, [row.requestId]: { kind: "failed", label: "저장 확인 실패 · 재시도 가능" } }));
          if (authCodes.has(failure?.code)) { setError("현재 로그인 권한을 확인하지 못해 중단했습니다. 계정과 매장을 확인해주세요."); break; }
        }
      }
      if (alive(operation, startScope)) {
        setStatus(`이번 처리: 등록 ${completed}명 · 제외 또는 확인 실패 ${failed}명. 완료된 행은 다시 등록하지 않습니다.`);
        if (imported.length) currentRef.current.onImported?.(imported);
      }
    } finally { if (alive(operation, startScope)) { busyRef.current = false; setBusy(false); } }
  };
  const available = rows.filter(row => row.kind === "ready" && !["created", "duplicate"].includes(outcomes[row.requestId]?.kind));
  const selectedCount = available.filter(row => selected.has(row.requestId)).length;
  const retryCount = Object.values(outcomes).filter(outcome => outcome.kind === "failed").length;
  return <dialog ref={dialogRef} className="customer-import-dialog" aria-labelledby="customer-import-title" aria-describedby="customer-import-description" onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id="customer-import-title">고객 명단 가져오기</h2><button type="button" disabled={busy} onClick={close} aria-label="가져오기 닫기">닫기</button></header>
    <p id="customer-import-description">이름·생년월일·전화번호로 <strong>새 고객만 등록</strong>합니다. 기존 고객은 덮어쓰지 않으며, 원본 파일도 바꾸지 않습니다.</p>
    <section className="customer-import-guide" aria-label="CSV 준비 안내">
      <div className="customer-import-template"><button type="button" disabled={busy} onClick={downloadTemplate}>빈 CSV 양식 내려받기</button><span>열 제목만 있는 양식 · 예시 고객 없음</span></div>
      <ol className="customer-import-steps"><li>양식을 엑셀 등에서 엽니다.</li><li>전화번호 열을 <strong>텍스트</strong>로 정한 뒤 고객을 입력합니다.</li><li><strong>CSV UTF-8</strong>로 저장하고 아래에서 선택합니다.</li></ol>
      <details><summary>입력 형식·중복·재시도 안내</summary><dl>
        <div><dt>세 항목 모두 필수</dt><dd>이름은 120자 이하, 생년월일은 연도 포함 <strong>19900131</strong> 또는 <strong>1990-01-31</strong> 형식입니다. 생년월일을 모르면 임의 날짜를 넣지 말고 확인 후 등록해주세요.</dd></div>
        <div><dt>전화번호</dt><dd>숫자 10~11자리입니다. 공백·괄호·하이픈을 쓸 수 있습니다. 앞자리 0이 사라지지 않도록 입력 전에 열 형식을 텍스트로 설정해주세요. 국가번호는 자동 변환하지 않습니다.</dd></div>
        <div><dt>파일과 가져올 범위</dt><dd>첫 줄은 열 제목, 둘째 줄부터 고객 한 명씩 입력합니다. 한 파일은 최대 <strong>2MB·1,000명</strong>, UTF-8 또는 CP949입니다. 다른 열과 과거 차트·회원권·잔액·매출은 가져오지 않습니다.</dd></div>
        <div><dt>중복·오류 행</dt><dd>파일 안 또는 기존·보관 고객과 같은 전화번호는 자동 등록에서 제외합니다. 가족 등 같은 번호를 쓰는 고객은 기존 고객 기본정보 등록에서 확인해주세요. 입력 오류는 원본을 고쳐 다시 선택하고 미리보기를 확인합니다.</dd></div>
        <div><dt>일부만 등록됐을 때</dt><dd>저장 확인 실패 행은 이 화면에서 선택을 유지한 채 등록 버튼을 다시 누릅니다. 같은 요청으로 확인하며, 등록 완료 행은 다시 등록하지 않습니다. 로그인 계정이나 매장이 바뀌면 중단하므로 파일을 다시 선택해주세요.</dd></div>
      </dl></details>
    </section>
    <div className="customer-import-file"><label>CSV 파일 선택<input ref={fileRef} type="file" accept=".csv,text/csv" disabled={busy} onChange={readFile} /></label><small>최대 2MB · 1,000명 · UTF-8 또는 CP949</small></div>
    {fileInfo && <p className="customer-import-file-info">{fileInfo.name} · {fileInfo.encoding} · {parsed.records.length}명</p>}
    {parsed && <section className="customer-import-mapping" aria-label="가져올 열 선택">
      {Object.entries(fieldLabels).map(([field, label]) => <label key={field}>{label}<select aria-label={`${label} 열`} disabled={busy || Object.values(outcomes).some(outcome => outcome.kind === "created")} value={mapping[field]} onChange={event => { setMapping(prior => ({ ...prior, [field]: Number(event.target.value) })); setRows([]); setSelected(new Set()); setOutcomes({}); setStatus("열을 변경했습니다. 미리보기를 다시 확인해주세요."); }}><option value={-1}>열 선택</option>{parsed.headers.map((header, index) => <option key={index} value={index}>{index + 1}. {header || "제목 없음"}</option>)}</select></label>)}
      <button type="button" disabled={busy} onClick={preview}>미리보기 확인</button>
    </section>}
    {error && <p role="alert" className="customer-import-error">{error}</p>}
    <p role="status" aria-live="polite" className="customer-import-status">{status}</p>
    {retryCount > 0 && <p className="customer-import-retry">저장 확인 실패 {retryCount}명: 이 화면에서 선택한 행을 다시 등록하면 같은 요청으로 확인합니다. 등록 완료 행은 유지됩니다.</p>}
    {rows.length > 0 && <><div className="customer-import-summary">전체 {rows.length}명 · 등록 가능 {available.length}명 · 선택 {selectedCount}명 <span>같은 연락처는 가족일 수도 있으므로 개별 기본정보 등록에서 확인해주세요.</span></div>
      <div className="customer-import-table" tabIndex={0} aria-label="고객 명단 미리보기"><table><thead><tr><th><input type="checkbox" aria-label="등록 가능한 고객 전체 선택" disabled={busy || !available.length} checked={available.length > 0 && selectedCount === available.length} onChange={event => setSelected(event.target.checked ? new Set(available.map(row => row.requestId)) : new Set())} /></th><th>행</th><th>이름</th><th>생년월일</th><th>전화번호</th><th>확인 결과</th></tr></thead><tbody>{rows.map(row => {
        const outcome = outcomes[row.requestId], selectable = row.kind === "ready" && !["created", "duplicate"].includes(outcome?.kind);
        return <tr key={row.rowNumber}><td><input type="checkbox" aria-label={`${row.rowNumber}행 선택`} checked={selectable && selected.has(row.requestId)} disabled={busy || !selectable} onChange={event => setSelected(prior => { const next = new Set(prior); if (event.target.checked) next.add(row.requestId); else next.delete(row.requestId); return next; })} /></td><td>{row.rowNumber}</td><td>{row.name || "미입력"}</td><td>{row.birth || "미입력"}</td><td>{row.phone || "미입력"}</td><td>{outcome?.label || row.issue || "등록 가능"}</td></tr>;
      })}</tbody></table></div></>}
    <footer><span>파일 확인은 이 PC에서 처리합니다. 선택한 행만 저장합니다.</span><button type="button" className="primary-button compact" disabled={busy || !selectedCount || !saveCustomerBasic} onClick={submit}>{busy ? "처리 중…" : `선택한 ${selectedCount}명 등록`}</button></footer>
  </dialog>;
}
