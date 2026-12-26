import { useEffect, useRef, useState } from "react";
import { DATA_CASE_GROUPS } from "./domain/employeeDataCases.js";
import { accessFileFormat, accessFileName, accessFileSnapshot } from "./domain/employeeAccessFiles.js";
import { canPrepareEmployeeDataAccess } from "./domain/employeeDataAccess.js";

export function managedAccessFileState(row) {
  const file = row.native, current = file?.current;
  if (!file) return "저장 요청 있음 · PC 처리 미확인";
  if (file.state === "disposed" && current.status === "missing" && current.verified)
    return file.disposalOutcome === "cancelled_absent" ? "저장 요청 종료 · 현재 관리 위치에 파일 없음" : "폐기 확인 · 현재 관리 위치에 파일 없음";
  if (current.status === "available" && current.verified) return "저장 확인 · 실제 파일 일치";
  if (current.status === "partial" && current.verified) return "저장 중 · 중간 파일 확인";
  return ({ missing: "관리 위치에 없음 · 이동 여부 미확인", changed: "내용 또는 파일이 바뀜 · 폐기하지 않음",
    unsafe: "안전한 관리 파일이 아님 · 폐기하지 않음", failed: "현재 파일 조회 실패 · 미확인", unexpected_present: "종료한 요청의 위치에 파일 있음 · 미확인" })[current.status] ?? "파일 처리 미확인";
}
export function EmployeeManagedAccessFilesPanel({ row, api, onDirtyChange, onBusyChange }) {
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), active = useRef(false);
  const [data, setData] = useState(null), [selected, setSelected] = useState(null), [opened, setOpened] = useState(null);
  const [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const disposal = useRef(null);
  useEffect(() => { onDirtyChange?.(checked); return () => onDirtyChange?.(false); }, [checked, onDirtyChange]);
  useEffect(() => {
    const token = ++generation.current;
    apiRef.current.load(row.id).then(result => { if (token === generation.current) setData(result); }).catch(e => { if (token === generation.current) setError(e.message); });
    const changed = () => { generation.current++; setData(null); setSelected(null); setOpened(null); setChecked(false); setBusy(false); onBusyChange?.(false); setError("로그인 연결이 바뀌었습니다. 현재 매장관리자로 다시 확인해주세요."); };
    window.addEventListener("bc-business-identity-changed", changed);
    return () => { generation.current++; window.removeEventListener("bc-business-identity-changed", changed); onBusyChange?.(false); };
  }, [row.id, onBusyChange]);
  async function act(work, done) {
    if (active.current) return; active.current = true; setBusy(true); onBusyChange?.(true); setError(""); setMessage(""); const token = generation.current;
    try { const value = await work(() => token === generation.current); if (token !== generation.current) return;
      const next = await apiRef.current.load(row.id); if (token !== generation.current) return;
      setData(next); setMessage(done); return value;
    } catch (e) { if (token === generation.current) setError(e.message); }
    finally { active.current = false; if (token === generation.current) { setBusy(false); onBusyChange?.(false); } }
  }
  const inspect = item => act(async isCurrent => {
    setSelected(null); setOpened(null); setChecked(false);
    const fresh = await apiRef.current.confirm(item.operationId);
    if (!isCurrent()) return; setSelected(fresh); disposal.current = fresh.disposal?.id ?? fresh.native?.disposalId ?? crypto.randomUUID();
  }, "현재 관리 파일 요청의 상태를 조회했습니다. 없는 파일의 이동 여부나 외부 복제본은 확인하지 못합니다.");
  const current = selected?.native?.current, canRead = !!current?.verified && ["available", "partial"].includes(current.status);
  const isText = selected && accessFileFormat(selected.descriptor) === "txt";
  const canReveal = canRead && current.status === "available" && selected.native.state === "saved";
  const canCancel = selected?.state === "writing" && (!selected.native || current?.status === "missing");
  const read = () => act(async isCurrent => {
    const result = await apiRef.current.read({ operationId: selected.operationId, expected: accessFileSnapshot(current) });
    if (!isCurrent()) return;
    if (result.format !== "txt" || typeof result.text !== "string") throw new Error("텍스트 형식의 관리 파일만 내용 미리보기를 할 수 있습니다. 현재 파일을 다시 확인해주세요.");
    setOpened({ operationId: selected.operationId, text: result.text }); setSelected(result.row);
  }, "실제 관리 파일의 내용을 열었습니다. 전달하거나 새로운 열람본을 발급한 기록은 아닙니다.");
  const reveal = () => act(async isCurrent => {
    const result = await apiRef.current.reveal({ operationId: selected.operationId, expected: accessFileSnapshot(current) });
    if (!isCurrent()) return; setSelected(result); setOpened(null);
  }, "파일 위치를 여는 요청을 보냈습니다. 이메일 등으로 전달하려면 매장관리자가 직접 진행해주세요.");
  const remove = () => act(async isCurrent => {
    const result = await apiRef.current.dispose({ operationId: selected.operationId, disposalId: disposal.current, expected: accessFileSnapshot(current), confirmed: true });
    if (!isCurrent()) return; setSelected(result); setOpened(null); setChecked(false);
    if (result.native?.state !== "disposed" || result.native.current?.status !== "missing" || !result.native.current?.verified || result.native.disposalOutcome !== "disposed_file")
      throw new Error("폐기 결과와 현재 파일 부재를 함께 확인하지 못했습니다. 같은 요청의 현재 상태를 다시 확인해주세요.");
  }, "확인한 파일의 폐기와 현재 관리 위치의 부재를 확인했습니다. 디스크 물리적 소거나 외부 사본 회수를 뜻하지 않습니다.");
  const cancelAbsent = () => act(async isCurrent => {
    const result = await apiRef.current.cancelAbsent({ operationId: selected.operationId, disposalId: disposal.current, confirmed: true });
    if (!isCurrent()) return; setSelected(result); setOpened(null); setChecked(false);
    if (result.native?.state !== "disposed" || result.native.current?.status !== "missing" || !result.native.current?.verified || result.native.disposalOutcome !== "cancelled_absent")
      throw new Error("요청 종료 결과와 현재 파일 부재를 함께 확인하지 못했습니다. 같은 요청의 현재 상태를 다시 확인해주세요.");
  }, "관리 위치에 파일이 없음을 확인하고 이 저장 요청을 종료했습니다. 이동한 파일이나 외부 사본을 폐기했다는 뜻은 아닙니다.");
  return <section className="employee-data-form employee-managed-access-files" aria-label="관리 파일 조회·폐기">
    <h4>관리 파일 조회·폐기</h4>
    <p>파일 저장·폐기는 실제 제공 및 접수 결과 기록과 별개입니다. 제공 완료를 기록한 뒤에도 이 화면에서 기존 파일을 확인할 수 있습니다.</p>
    <p>직원 정보가 들어 있는 중간 파일도 관리합니다. 내용이나 파일이 바뀌면 삭제하지 않습니다. 외부 복제본과 과거 자유 다운로드의 위치는 추정하지 않습니다.</p>
    {data?.directory && <p className="employee-managed-file-path">프로그램 관리 위치: {data.directory}</p>}
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {!data ? <p>관리 파일 목록을 확인하는 중입니다.</p> : !data.items.length ? <p>이 접수의 관리 파일 저장 요청이 없습니다.</p> : <ul className="employee-managed-file-list">{data.items.map(item => <li key={item.operationId}>
      <strong className="employee-managed-file-path">{item.native?.fileName ?? accessFileName(item.descriptor)}</strong>
      <p>{item.descriptor.selection.fromMonth} ~ {item.descriptor.selection.toMonth} · {item.descriptor.selection.groups.map(group => DATA_CASE_GROUPS[group]).join(" / ")}</p>
      <p>{managedAccessFileState(item)}</p>
      <div className="business-actions"><button type="button" disabled={busy || checked} onClick={() => inspect(item)}>현재 파일 확인</button>
        {item.state === "writing" && canPrepareEmployeeDataAccess(row) && <button type="button" disabled={busy || checked} onClick={() => act(() => apiRef.current.resume({ operationId: item.operationId, caseId: row.id }), "같은 저장 요청의 처리 상태를 확인했습니다. 목록에서 현재 파일을 다시 확인해주세요.")}>같은 저장 요청 이어서 확인</button>}</div>
    </li>)}</ul>}
    {selected && <fieldset disabled={busy}><legend>확인한 관리 파일</legend>
      <p>{managedAccessFileState(selected)}</p><p className="employee-managed-file-path">{selected.native?.path ?? accessFileName(selected.descriptor)}</p>
      {canRead && <><p>현재 실제 파일 {current.byteLength.toLocaleString("ko-KR")}바이트{current.status === "partial" ? " · 저장이 끝나지 않은 중간 내용입니다." : " · 전체 내용이 저장 당시 비교값과 일치합니다."}</p>
        {isText ? <button type="button" onClick={read}>확인한 파일 열기</button> : canReveal ? <button type="button" onClick={reveal}>파일 위치 열기</button> : <p>저장이 끝나지 않은 문서는 파일 위치를 열 수 없습니다. 같은 저장 요청을 이어서 확인하거나 이 중간 파일을 폐기할 수 있습니다.</p>}
        <label><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /> 위 파일의 대상·기간·내용·위치를 확인했고 이 파일을 명시적으로 폐기하겠습니다.</label>
        <button type="button" disabled={!checked} onClick={remove}>확인한 파일 폐기</button></>}
      {canCancel && <><p>중단된 요청을 종료하기 직전에 관리 위치에 남은 파일이 없는지 다시 확인합니다. 파일이 있으면 이 버튼으로 삭제하지 않습니다.</p>
        <label><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /> 남은 파일이 없는지 확인하고 이 미완료 저장 요청을 종료하겠습니다.</label>
        <button type="button" disabled={!checked} onClick={cancelAbsent}>남은 파일 없는 저장 요청 종료</button></>}
    </fieldset>}
    {opened && <label>실제 관리 TXT 내용<textarea aria-label="실제 관리 TXT 내용" readOnly rows={14} value={opened.text} /></label>}
    <small>암호화되지 않은 파일입니다. 프로그램은 현재 관리 위치의 정확한 파일만 확인합니다. 물리적 소거나 외부 사본 회수는 확인하지 않습니다.</small>
  </section>;
}
