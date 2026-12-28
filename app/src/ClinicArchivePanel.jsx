import { useEffect, useRef, useState } from "react";
import { ARCHIVE_MAX_BYTES } from "./domain/clinicArchive.js";

const labels = { customers: "고객", visits: "방문", chartSessions: "글·그림 차트", careRecords: "관리 기록", visitGroups: "동반 방문", chartNotes: "글 차트", localAppointments: "예약", benefitAccounts: "혜택 계정", benefitLedgerEntries: "혜택 이력", benefitTransactions: "혜택 작업", syncOperations: "전달 작업", programBundlePurchases: "결합상품 구매" };
function message(error) {
  const code = error?.code ?? error?.errorCode ?? error?.message;
  if (code === "ARCHIVE_PASSWORD_OR_FILE_INVALID") return "보관 비밀번호 또는 파일을 확인해주세요. 기존 기록은 바뀌지 않았습니다.";
  if (code === "ARCHIVE_PASSWORD_REQUIRED") return "보관 비밀번호는 12~256자로 입력해주세요. 직원 PIN과는 다르게 정해주세요.";
  if (code === "ARCHIVE_TOO_LARGE") return "현재 보관 용량을 넘었습니다. 기존 자료를 삭제하지 말고 지원을 요청해주세요.";
  if (code === "ARCHIVE_SESSION_CHANGED" || code === "AUTH_REQUIRED") return "현재 로그인 상태를 확인한 뒤 다시 진행해주세요.";
  return /[가-힣]/.test(error?.message ?? "") ? error.message : "자료 보관을 마치지 못했습니다. 기존 자료는 유지됩니다. 다시 시도해도 계속되면 ‘자료 보관 실패’라고 알려주세요.";
}
export function ClinicArchivePanel({ api, onDirtyChange, restoreOnly = false, onBusyChange }) {
  const [mode, setMode] = useState(restoreOnly ? "restore" : "export"), [password, setPassword] = useState(""), [confirmation, setConfirmation] = useState("");
  const [file, setFile] = useState(null), [review, setReview] = useState(null), [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false), [progress, setProgress] = useState(""), [error, setError] = useState(""), [result, setResult] = useState(null);
  const [transitionAccepted, setTransitionAccepted] = useState(false), [canReturn, setCanReturn] = useState(false);
  const archiveRef = useRef(null), mounted = useRef(true), apiRef = useRef(api); apiRef.current = api;
  const importing = mode === "public-import";
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; archiveRef.current = null; }; }, []);
  useEffect(() => { let current = true; apiRef.current.recovery?.({ action: "recovery.status" }).then(value => { if (current) setCanReturn(value.canReturn); }).catch(() => {}); return () => { current = false; }; }, []);
  useEffect(() => { onDirtyChange?.(busy || !!password); return () => onDirtyChange?.(false); }, [busy, password, onDirtyChange]);
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  async function run(action) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); } catch (next) { if (mounted.current) setError(message(next)); }
    finally { if (mounted.current) { setBusy(false); setProgress(""); } }
  }
  const clearReview = () => { archiveRef.current = null; setReview(null); setAccepted(false); setTransitionAccepted(false); setResult(null); };
  const selectMode = next => { setMode(next); clearReview(); setFile(null); setPassword(""); setConfirmation(""); setError(""); };
  const exportFile = () => run(async () => {
    if (password !== confirmation) throw new Error("보관 비밀번호 두 칸을 같게 입력해주세요.");
    const saved = await apiRef.current.create(password, text => { if (mounted.current) setProgress(text); });
    if (mounted.current) { setResult({ kind: "export", ...saved }); setPassword(""); setConfirmation(""); }
  });
  const inspectFile = () => run(async () => {
    clearReview();
    if (!file || file.size > Math.ceil(ARCHIVE_MAX_BYTES * 4 / 3) + 4096) throw new Error("보관 파일을 선택하고 크기를 확인해주세요.");
    setProgress("보관 파일을 여는 중");
    if (importing) {
      if (!apiRef.current.openPublicArchive) throw new Error("매장 PC에서 관리자로 다시 로그인한 뒤 가져와 주세요.");
      const prepared = await apiRef.current.openPublicArchive(await file.text(), password);
      if (mounted.current) {
        archiveRef.current = prepared;
        setPassword("");
        setReview({ ...prepared.review, counts: Object.entries(prepared.review.counts).map(([name, count]) => ({ name: labels[name], count })) });
      }
      return;
    }
    const archive = await apiRef.current.inspect(await file.text(), password);
    if (mounted.current) { archiveRef.current = archive; setPassword(""); setReview({ createdAt: archive.createdAt, storeId: archive.client.storeId,
      counts: archive.client.stores.map(store => ({ name: labels[store.name] ?? store.name, count: store.records.length })), authority: !!archive.authority }); }
  });
  const restore = () => run(async () => {
    if (!accepted || !archiveRef.current) throw new Error("복구할 자료를 먼저 확인해주세요.");
    if (importing) {
      setProgress("선택한 매장에 고객·차팅 자료를 가져오는 중");
      const result = await archiveRef.current.apply();
      if (mounted.current) { clearReview(); setResult({ kind: "public-import", ...result }); }
      return;
    }
    setProgress("새 위치에 복구 사본을 만드는 중");
    const recovered = await apiRef.current.restore(archiveRef.current);
    if (mounted.current) { clearReview(); setResult({ kind: "restore", ...recovered }); }
  });
  const schedule = () => run(async () => {
    if (!transitionAccepted || !result?.prepared?.selection?.id) throw new Error("전환할 자료와 이전 PC 종료를 먼저 확인해주세요.");
    await apiRef.current.recovery({ action: "recovery.schedule", id: result.prepared.selection.id, confirmed: true });
  });
  return <section className="settings-card clinic-archive-panel">
    <div className="settings-card-heading"><div><h2>{restoreOnly ? "이전 PC의 자료 가져오기" : "자료 보관·복구"}</h2><p>{restoreOnly ? "새 직원을 만들지 않습니다. 복구 후 기존 관리자의 PIN으로 확인합니다." : "기록과 전달 대기 작업을 비밀번호로 잠가 보관합니다."}</p></div></div>
    {!restoreOnly && <div className="filter-tabs"><button type="button" aria-pressed={mode === "export"} disabled={busy} onClick={() => selectMode("export")}>보관 파일 만들기</button>
      <button type="button" aria-pressed={mode === "restore"} disabled={busy} onClick={() => selectMode("restore")}>파일 복구·PC 교체</button>
      {api.openPublicArchive && <button type="button" aria-pressed={importing} disabled={busy} onClick={() => selectMode("public-import")}>무료판 자료 가져오기</button>}</div>}
    {mode === "export" ? <>
      <p>이 PC의 차트·예약·혜택·계정 자료를 포함합니다. 아직 휴대폰에만 저장된 기록과 별도 본사 서버 자료는 포함하지 않습니다.</p>
      <div className="settings-inline-fields"><label>보관 비밀번호<input type="password" minLength={12} maxLength={256} autoComplete="new-password" value={password} disabled={busy} onChange={event => setPassword(event.target.value)} /></label>
        <label>비밀번호 다시 입력<input type="password" maxLength={256} autoComplete="new-password" value={confirmation} disabled={busy} onChange={event => setConfirmation(event.target.value)} /></label></div>
      <p className="muted">12자 이상 · 직원 PIN과 다르게 설정해주세요. 이 비밀번호는 저장되지 않아 잊으면 파일을 열 수 없습니다.</p>
      <button type="button" className="primary-button" disabled={busy || password.length < 12 || password !== confirmation} onClick={exportFile}>암호화 보관 파일 만들기</button>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => run(() => apiRef.current.openFolder())}>보관 폴더 열기</button>
    </> : <>
      {importing
        ? <p>무료판의 최신 보관 파일을 선택하세요. 이 매장의 고객정보, 방문 이력, 글·그림 차트와 동반 방문을 기존 자료에 추가합니다. 계정·기기 등록·작성 중인 초안은 각 판에서 관리합니다.</p>
        : <p>현재 자료를 덮어쓰지 않고 별도 사본으로 복구합니다. 기존 기기 등록·로그인과 사용 중인 자료는 바꾸지 않습니다.</p>}
      <label>보관 파일<input type="file" accept=".bcbackup" disabled={busy} onChange={event => { clearReview(); setFile(event.target.files?.[0] ?? null); }} /></label>
      {!review && <><label>보관 비밀번호<input type="password" maxLength={256} autoComplete="off" value={password} disabled={busy} onChange={event => setPassword(event.target.value)} /></label>
        <button type="button" className="secondary-button" disabled={busy || !file || password.length < 12} onClick={inspectFile}>{importing ? "가져올 자료 확인" : "복구할 자료 확인"}</button></>}
      {review && <div className="archive-review"><h3>{new Date(review.createdAt).toLocaleString("ko-KR")} 보관본</h3><p>매장 {review.storeId} · {importing ? "무료 공개판의 고객·차팅 자료" : review.authority ? "PC 연결 서비스 포함" : "이 기기 기록만 포함"}</p>
        <details open={importing || undefined}><summary>포함된 자료 수 확인</summary><dl>{review.counts.map(item => <div key={item.name}><dt>{item.name}</dt><dd>{item.count.toLocaleString()}건</dd></div>)}</dl></details>
        {importing && review.skippedVisitGroups > 0 && <p>모든 참여 고객을 확인할 수 없는 동반 방문 {review.skippedVisitGroups.toLocaleString()}건은 제외됩니다.</p>}
        <label><input type="checkbox" checked={accepted} disabled={busy} onChange={event => setAccepted(event.target.checked)} />{importing ? "이 매장으로 가져올 무료판 고객·차팅 자료를 확인했습니다." : "기존 자료를 바꾸지 않는 복구 사본임을 확인했습니다."}</label>
        <button type="button" className="primary-button" disabled={busy || !accepted} onClick={restore}>{importing ? "고객·차팅 가져오기" : "새 위치에 사본 복구"}</button></div>}
    </>}
    {progress && <p role="status">{progress}</p>}{error && <p role="alert">{error}</p>}
    {result?.kind === "export" && <div role="status"><strong>보관 파일을 만들었습니다.</strong><p className="archive-path">{result.path}</p><p>PC 고장에 대비하려면 ‘보관 폴더 열기’에서 이 파일을 별도 보관 장치에 복사해주세요.</p></div>}
    {result?.kind === "public-import" && <div role="status"><strong>{result.alreadyImported ? "이미 가져온 보관 파일입니다."
      : result.visitGroupsOnly ? "동반 방문을 이어서 가져왔습니다." : "고객·차팅 자료를 가져왔습니다."}</strong>
      {!result.alreadyImported && <p>{Object.entries(result.counts).filter(([name]) => !result.visitGroupsOnly || name === "visitGroups")
        .map(([name, count]) => `${labels[name]} ${count.toLocaleString()}건`).join(" · ")}. 고객 목록에서 이어서 확인하세요.</p>}</div>}
    {result?.kind === "restore" && <div><strong>복구 사본이 준비됐습니다. 현재 업무 자료는 그대로입니다.</strong>
      {result.prepared ? <>
        <p>‘이 자료로 전환’을 누르고 프로그램을 다시 실행하면 복구 자료의 관리자 PIN으로 확인합니다. 기존 자료와 합쳐지지 않으며, 확인 전에는 원래 자료로 돌아갈 수 있습니다.</p>
        <p>보관 이후 작성한 기록이 있으면 최신 보관 파일을 다시 준비해주세요. 다른 휴대폰의 미전송 기록은 그 기기에 남아 있습니다.</p>
        <label><input type="checkbox" checked={transitionAccepted} disabled={busy} onChange={event => setTransitionAccepted(event.target.checked)} />작성 중인 내용을 저장했고, 다른 PC로 옮기는 경우 이전 PC 프로그램을 종료했습니다.</label>
        <button type="button" className="primary-button" disabled={busy || !transitionAccepted} onClick={schedule}>이 자료로 전환 준비</button>
      </> : <p>이 파일에는 PC 연결 서비스가 없어 읽기용 사본까지만 준비됐습니다.</p>}
    </div>}
    {canReturn && <details><summary>전환 전 자료로 돌아가기</summary><p>전환 후 추가된 기록과 이전 기록을 합치지는 않습니다. 현재 자료는 별도로 남기고, 다음 실행에서 이전 자료의 관리자 로그인으로 확인합니다.</p>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => run(() => apiRef.current.recovery({ action: "recovery.return", confirmed: true }))}>이전 자료로 전환 준비</button></details>}
  </section>;
}
