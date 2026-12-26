import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createReleaseTransferWorkflow, releaseTransferRows, releaseTransferBlockingRows, releaseTransferRegistrationFile, releaseTransferWorkflowError,
  canVerifyReceivedFile, releaseTransferFileChecks, receivedFileVerificationMessage } from "./releaseTransferWorkflow.js";
import "./releaseTransfer.css";
import { WindowsReleaseInstallationPanel } from "./WindowsReleaseInstallationPanel.jsx";
import { AndroidReleaseTargetsPanel } from "./AndroidReleaseTargetsPanel.jsx";

const date = value => value ? new Date(value).toLocaleString("ko-KR") : "미확인";
const size = value => Number.isSafeInteger(value) ? `${new Intl.NumberFormat("ko-KR").format(value)}바이트` : "크기 미확인";
const product = value => `${value?.platform === "android" ? "Android" : "Windows"} · ${value?.version ?? "판본 미확인"}`;
const stage = state => ({ prepared: "전송 준비됨", running: "전송 진행 중", paused: "중단됨 · 이어갈 수 있음", cancelled: "사용자가 중단함", unknown: "전송 상태 미확인", verified: "등록 파일과 일치 · 본사 결과 미확인", completed: "본사 확인 결과 · 완료" })[state] ?? "이 PC의 상태 미확인";
const eventName = type => ({ upload_prepared: "본사 업로드 준비", uploaded: "본사 업로드·전체 파일 확인", download_prepared: "매장 수신 준비", received_verified: "매장 수신·전체 파일 확인" })[type] ?? "전달 기록";
const verified = job => ["verified", "completed"].includes(job?.state) && job.totalBytes > 0 && job.bytes === job.totalBytes;
export const releaseTransferHasPendingEdits = state => state.busy || !!state.confirmation || state.pendingSave || !!state.verificationId;

function FileSummary({ file }) {
  return <div className="release-transfer-stack"><dl className="release-transfer-facts"><div><dt>등록한 설치파일</dt><dd>{file.name}</dd></div><div><dt>파일 크기</dt><dd>{size(file.bytes)}</dd></div></dl><details className="release-transfer-disclosure"><summary>파일 확인 상세</summary><dl className="release-transfer-facts"><div className="is-full"><dt>전체 파일 지문 (SHA-256)</dt><dd><code>{file.sha256}</code></dd></div></dl></details></div>;
}
function ReceivedFileVerification({ state, actions, disabled, titleId }) {
  const check = releaseTransferFileChecks(state).at(-1), result = check?.result, pending = !!state.fileCheckRequest;
  const checking = ["prepared", "running"].includes(result?.state);
  return <section className="release-transfer-recheck" aria-labelledby={titleId}>
    <h5 id={titleId}>최근 재확인 결과</h5>
    <p className="release-transfer-help">이 PC에 받은 파일을 다시 열어 확인합니다. 아래 결과는 표시된 검사 시점의 확인이며, 설치 승인이나 설치 성공을 뜻하지 않습니다.</p>
    {state.job?.file?.kind === "android_apk" && <p className="release-transfer-help">휴대폰에 제공한 파일과 실제 설치 결과는 별도로 확인합니다.</p>}
    <div className="release-transfer-stack" aria-live="polite">
      {pending ? <p>검사 요청이 보관됐는지 아직 확인하지 못했습니다. 같은 기록부터 확인해주세요.</p>
        : !check ? <p>아직 받은 파일을 다시 확인하지 않았습니다.</p>
          : !result ? <p>이 검사 결과는 아직 미확인입니다. 같은 검사 결과를 조회해주세요.</p>
            : checking ? <p>{result.state === "prepared" ? "검사 준비 중" : "받은 파일 검사 중"} · {date(result.startedAt)} 요청</p>
              : result.state === "passed" ? <p><strong>{date(result.checkedAt)} · 등록 파일과 일치 확인</strong></p>
                : <div><p><strong>{result.state === "failed" ? `검사 실패 · ${date(result.checkedAt)}` : "검사 결과 미확인"}</strong></p><p>{receivedFileVerificationMessage(result.code)}</p></div>}
      {state.fileCheckError && <p className="release-transfer-message is-warning" role="alert">{state.fileCheckError}{result?.checkedAt ? ` 위 결과는 ${date(result.checkedAt)}에 저장된 검사 기록입니다.` : ""}</p>}
    </div>
    <div className="release-transfer-actions">{pending ? <button type="button" disabled={state.busy} onClick={() => actions.recoverFileVerification()}>검사 요청 보관 결과 확인</button> : <>
      <button type="button" disabled={disabled || checking} onClick={() => actions.verifyReceivedFile()}>받은 파일 다시 확인</button>
      {check && <button type="button" disabled={disabled} onClick={() => actions.inspectFileVerification()}>검사 결과 확인</button>}
    </>}</div>
    <p className="release-transfer-help">과거의 수신 완료 기록은 보존합니다. 파일을 자동으로 다시 받거나 설치하지 않습니다.</p>
  </section>;
}
function TransferConfirmation({ state, actions, headingRef }) {
  const dialog = useRef(null), titleId = useId(), upload = state.confirmation.direction === "upload", locked = state.busy || state.pendingSave;
  useEffect(() => {
    const before = document.activeElement, element = dialog.current; element.showModal();
    return () => { element.close(); if (before?.isConnected && !before.disabled) before.focus(); else headingRef?.current?.focus(); };
  }, []);
  const store = state.workspace.stores.find(item => item.id === state.context.review.storeId)?.name ?? "매장 이름 미확인";
  const uploadFile = upload && releaseTransferRegistrationFile(state.verifications.find(row => row.id === state.verificationId));
  return <dialog className="release-transfer-modal" ref={dialog} aria-labelledby={titleId} aria-busy={state.busy} onCancel={event => { event.preventDefault(); if (!locked) actions.cancelConfirmation(); }}>
    <header><h4 id={titleId}>{upload ? "등록한 파일을 업로드합니다" : "이 PC에서 파일을 받습니다"}</h4><button type="button" disabled={locked} onClick={() => actions.cancelConfirmation()} aria-label="파일 전달 확인 창 닫기">닫기</button></header>
    <div className="release-transfer-stack"><p><strong>{store}</strong> · {state.context.review.title}</p><p>{product(state.context.review.release.product)}</p>
      {state.detail && !upload && <FileSummary file={state.detail.transfer.file} />}
      {uploadFile && <FileSummary file={uploadFile} />}
      <p>{upload ? "선택한 검사 기록에서 등록 파일 한 건을 본사 보관함으로 보냅니다. 다른 파일이나 폴더는 보내지 않습니다." : "선택한 파일 한 건을 이 PC에서 받고, 등록 파일과 일치하는지 확인합니다. 중단 후에도 같은 전송을 이어갈 수 있습니다."}</p>
      <p className="release-transfer-note"><strong>설치는 실행하지 않습니다.</strong> 검토 회신, 파일 수신, 설치 승인과 실제 설치는 서로 다릅니다.</p>
      {state.pendingSave && <p className="release-transfer-message is-warning">전송 기록이 보관됐는지 아직 확인하지 못했습니다. 내용을 바꾸기 전에 같은 전송 기록을 확인해주세요.</p>}
      {state.error && <p className="release-transfer-message is-error" role="alert">{state.error}</p>}
      <div className="release-transfer-actions"><button type="button" className="is-primary" disabled={state.busy} onClick={() => actions.confirm()}>{state.pendingSave ? "같은 전송 기록 확인" : upload ? "이 파일 업로드 시작" : "이 파일 수신 시작"}</button><button type="button" disabled={locked} onClick={() => actions.cancelConfirmation()}>취소</button></div>
    </div>
  </dialog>;
}
export function ReleaseTransferView({ state, actions, disabled = false, titleId = "release-transfer-title", headingRef, onRefreshReview, installationApi, androidTrialApi, installationPending = false, onInstallationPendingChange }) {
  const locked = disabled || state.busy || !!state.confirmation || !!state.fileCheckRequest || installationPending, hq = state.workspace?.role === "hq", rows = releaseTransferRows(state);
  const selected = rows.find(row => row.id === state.selectedJobId), native = state.job, central = state.detail?.transfer;
  const blockingRows = releaseTransferBlockingRows(state), previousUpload = blockingRows.some(row => row.input.direction === "upload"), previousReceive = blockingRows.some(row => row.input.direction === "download" && row.input.request.transferId === central?.transferId);
  const stale = native?.rejectedBeforeTransfer === true, freshReview = selected && state.context.revision > selected.input.request.reviewRevision;
  return <section className="release-transfer-panel" aria-labelledby={titleId} aria-busy={state.busy}>
    <header className="release-transfer-header"><div><p className="release-transfer-eyebrow">검토 요청에 연결된 별도 작업</p><h4 ref={headingRef} tabIndex={-1} id={titleId}>설치파일 전달</h4></div><button type="button" disabled={locked} onClick={() => actions.refresh()}>전달 결과 새로 확인</button></header>
    <p className="release-transfer-note">내용 확인 회신만으로 파일을 받지 않습니다. 아래에서 직접 시작하며, 파일을 받아 확인해도 설치 승인이나 설치 성공을 뜻하지 않습니다.</p>
    {state.error && <p className="release-transfer-message is-error" role="alert">{state.error}</p>}{state.notice && <p className="release-transfer-message" role="status">{state.notice}</p>}
    {!state.loaded ? <p role="status">현재 계정의 파일 전달 기록을 확인하고 있습니다.</p> : !state.available ? <p>현재 계정과 PC의 연결을 확인한 뒤 파일 전달 기록을 다시 열어주세요.</p> : <div className="release-transfer-stack">
      {state.list.failed && <p className="release-transfer-message is-warning">최신 전달 목록을 확인하지 못했습니다. 이전 결과가 있으면 그대로 표시하며 0건으로 판단하지 않습니다.</p>}
      {state.list.loaded && !state.list.failed && !state.list.items.length && <p className="release-transfer-help">현재 요청에서 확인된 파일 전달 기록이 없습니다.</p>}
      <div className="release-transfer-list" aria-label="파일 전달 기록">{state.list.items.map(item => <button type="button" key={item.transferId} disabled={locked} aria-pressed={central?.transferId === item.transferId} onClick={() => actions.selectTransfer(item.transferId)}><strong>{item.file.name}</strong><span>{item.upload.status === "uploaded" ? "본사 업로드 확인" : "본사 업로드 완료 미확인"} · {size(item.file.bytes)}</span><small>매장 파일 확인 {item.receivedCount}건 · 설치 결과와 별도</small></button>)}</div>
      {state.list.nextCursor && <button type="button" disabled={locked} onClick={() => actions.more()}>전달 기록 더 보기</button>}
      {hq && !previousUpload && <details className="release-transfer-disclosure"><summary>이 PC의 검사 기록에서 업로드 준비</summary><div className="release-transfer-stack"><p className="release-transfer-help">이 자료를 등록할 때 완료한 검사 기록을 선택합니다.</p><button type="button" disabled={locked} onClick={() => actions.loadVerifications()}>등록 자료의 검사 기록 확인</button>
        {state.verificationError && <p role="alert">{state.verificationError}</p>}
        {state.verificationsLoaded && !state.verifications.length && <p>이 PC에서 원등록과 일치하는 완료 검사 작업을 확인하지 못했습니다. 기존 배포자료 등록에서 원작업을 확인해주세요.</p>}
        <div className="release-transfer-list">{state.verifications.map((row, index) => <button type="button" key={row.id} aria-pressed={state.verificationId === row.id} disabled={locked} onClick={() => actions.chooseVerification(row.id)}><strong>검사 기록 {index + 1} · {product(row.verification.candidate.product)}</strong><span>{date(row.updatedAt)} · 검사 완료·내부 등록 확인</span></button>)}</div>
        {state.context.currentTrust.status !== "trusted" && <p className="release-transfer-message is-warning">현재 원검사 신뢰 미확인 · 새 업로드를 준비하지 않습니다.</p>}
        <div className="release-transfer-actions"><button type="button" className="is-primary" disabled={locked || !state.verificationId || state.context.currentTrust.status !== "trusted" || rows.some(row => !row.jobId)} onClick={() => actions.prepareUpload()}>업로드 내용 확인</button>{state.verificationId && <button type="button" disabled={locked} onClick={() => actions.chooseVerification("")}>검사 작업 선택 취소</button>}</div></div></details>}
      {state.detailFailed && <p className="release-transfer-message is-warning">최신 상세 결과는 미확인입니다. 기존 결과를 현재 완료로 바꾸지 않습니다.</p>}
      {central && <div className="release-transfer-box"><h5>선택한 파일의 본사 확인 결과</h5><FileSummary file={central.file} /><dl className="release-transfer-facts"><div><dt>본사 업로드</dt><dd>{central.upload.status === "uploaded" ? "등록 파일과 일치 · 완료" : "완료 미확인"}</dd></div><div><dt>완료 확인 시각</dt><dd>{date(central.upload.completedAt)}</dd></div><div><dt>매장 파일 확인</dt><dd>{central.receivedCount}건 · 등록 파일과 일치</dd></div><div><dt>현재 검사 근거 신뢰</dt><dd>{central.currentTrust.status === "trusted" ? "확인됨" : "미확인"}</dd></div></dl>
        {!hq && !previousReceive && <button type="button" className="is-primary" disabled={locked || state.detailFailed || central.upload.status !== "uploaded" || central.currentTrust.status !== "trusted" || rows.some(row => !row.jobId)} onClick={() => actions.prepareReceive()}>파일 수신 내용 확인</button>}
        {previousReceive && <p className="release-transfer-help">이 PC의 수신 기록이 보관되어 있습니다. 아래에서 전송 결과를 확인하거나 이어 받으세요.</p>}
        <details className="release-transfer-disclosure"><summary>당시 전달·수신 확인 이력</summary><ol className="release-transfer-history">{state.detail.events.map(event => <li key={event.revision}><strong>{eventName(event.type)}</strong><span>{event.actor.name} · {date(event.at)}</span>{event.verification && <span>등록 파일과 일치</span>}</li>)}</ol>{state.detail.nextBeforeRevision && <button type="button" disabled={locked} onClick={() => actions.moreHistory()}>이력 더 보기</button>}</details></div>}
      {!!rows.length && <div className="release-transfer-box"><h5>이 PC의 전송 기록</h5><div className="release-transfer-list">{rows.map(row => <button type="button" key={row.id} disabled={locked} aria-pressed={row.id === state.selectedJobId} onClick={() => actions.selectJob(row.id)}><strong>{row.input.direction === "upload" ? "본사 업로드" : "매장 파일 수신"} · {date(row.queuedAt)}</strong><span>{row.jobId ? "같은 전송 결과 확인 가능" : "시작 응답 미확인 · 전송 기록 보관됨"}</span></button>)}</div>
        {selected && <div className="release-transfer-stack"><h5>{stale ? "검토 상태 변경 · 전송 시작 전 거절" : native ? stage(native.state) : "이 전송의 현재 상태를 확인해주세요"}</h5>{native && <><p>{size(native.bytes)} / {size(native.totalBytes)} 확인</p>{native.totalBytes > 0 && <progress value={native.bytes} max={native.totalBytes} aria-label="파일 전달 진행" />}<dl className="release-transfer-facts"><div><dt>{native.direction === "download" ? "수신 당시 파일 확인" : "업로드 당시 파일 확인"}</dt><dd>{verified(native) ? "등록 파일과 일치" : "아직 미확인"}</dd></div><div><dt>본사 완료 확인</dt><dd>{native.acknowledged ? "확인됨" : "미확인"}</dd></div><div><dt>설치 실행</dt><dd>이번 작업에 포함되지 않음</dd></div></dl>{native.code && <p className="release-transfer-help">{releaseTransferWorkflowError({ code: native.code })}</p>}</>}
          {stale && <div className="release-transfer-message is-warning"><p>검토 내용이 바뀌어 이 전송은 시작 전에 거절됐습니다. 이전 기록은 그대로 남습니다.</p><p>{freshReview ? "새로 확인한 검토 내용에서 전달을 다시 준비할 수 있습니다." : "최신 검토 내용을 확인한 뒤, 이 전송 기록의 결과를 다시 확인해주세요."}</p><div className="release-transfer-actions">{freshReview ? <button type="button" disabled={locked || state.replacementIds.includes(selected.id)} onClick={() => actions.prepareReplacement()}>최신 내용에서 새 전달 준비</button> : <button type="button" disabled={locked || !onRefreshReview} onClick={onRefreshReview}>최신 검토 내용 확인</button>}</div></div>}
          <div className="release-transfer-actions"><button type="button" disabled={locked} onClick={() => actions.inspect()}>{selected.jobId ? "전송 결과 다시 확인" : "보관한 전송 이어가기"}</button>{!stale && ["paused", "cancelled", "verified"].includes(native?.state) && <button type="button" className="is-primary" disabled={locked} onClick={() => actions.resume()}>{native.state === "verified" ? "본사 확인 다시 받기" : native.direction === "upload" ? "같은 업로드 이어가기" : "같은 파일 이어 받기"}</button>}{["prepared", "running", "unknown"].includes(native?.state) && <button type="button" disabled={locked} onClick={() => actions.cancel()}>전송 중단</button>}</div>{!stale && <p className="release-transfer-help">중단해도 전송 기록과 받은 부분은 보존됩니다. 다시 시작할 때 같은 전송을 이어갑니다.</p>}
          {canVerifyReceivedFile(state) && <ReceivedFileVerification state={state} actions={actions} disabled={locked} titleId={`${titleId}-file-check`} />}
          {canVerifyReceivedFile(state) && native.file.kind === "windows_installer" && installationApi && <WindowsReleaseInstallationPanel key={native.jobId} api={installationApi}
            context={{ binding: state.workspace.binding, role: state.workspace.role, job: native, row: selected, releaseReference: state.context.releaseReference }}
            disabled={disabled || state.busy || !!state.confirmation || !!state.fileCheckRequest} onPendingChange={onInstallationPendingChange} />}
          {canVerifyReceivedFile(state) && native.file.kind === "android_apk" && androidTrialApi && <AndroidReleaseTargetsPanel key={`${JSON.stringify(state.workspace.binding)}:${native.jobId}`} api={androidTrialApi}
            context={{ binding: state.workspace.binding, jobId: native.jobId }} disabled={disabled || state.busy || !!state.confirmation || !!state.fileCheckRequest} onPendingChange={onInstallationPendingChange} />}
        </div>}
      </div>}
    </div>}
    {state.confirmation && <TransferConfirmation state={state} actions={actions} headingRef={headingRef} />}
  </section>;
}

export function ReleaseTransferPanel({ api, workspace, reviewDetail, disabled = false, onDirtyChange, onRefreshReview }) {
  const refs = useRef({ api, workspace, detail: reviewDetail, onDirtyChange }), titleId = useId(), heading = useRef(null);
  refs.current = { api, workspace, detail: reviewDetail, onDirtyChange };
  const [controller] = useState(() => createReleaseTransferWorkflow({ getServices: () => ({ api: refs.current.api }), getContext: () => refs.current }));
  const [installationPending, setInstallationPending] = useState(false);
  const installationPendingChanged = useCallback(value => {
    setInstallationPending(value);
    refs.current.onDirtyChange?.(releaseTransferHasPendingEdits(controller.getSnapshot()) || value);
  }, [controller]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => { void controller.load(); const changed = () => { void controller.load(); }; window.addEventListener("bc-business-identity-changed", changed);
    return () => { controller.dispose(); window.removeEventListener("bc-business-identity-changed", changed); refs.current.onDirtyChange?.(false); }; }, [controller]);
  useEffect(() => { refs.current.onDirtyChange?.(releaseTransferHasPendingEdits(state) || installationPending); }, [state.busy, state.confirmation, state.pendingSave, state.verificationId, installationPending]);
  return <ReleaseTransferView state={state} actions={controller} titleId={titleId} headingRef={heading} disabled={disabled} onRefreshReview={onRefreshReview}
    installationApi={canVerifyReceivedFile(state) && state.job.file.kind === "windows_installer" ? api.native : undefined}
    androidTrialApi={canVerifyReceivedFile(state) && state.job.file.kind === "android_apk" ? api.androidTrial : undefined} installationPending={installationPending} onInstallationPendingChange={installationPendingChanged} />;
}
