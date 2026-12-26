import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { SUPPORT_STATUSES } from "./domain/headquartersSupport.js";
import { createReleaseWorkflowController, releaseWorkflowEvidence, releaseWorkflowError, releaseWorkflowRow } from "./headquartersReleaseWorkflow.js";
import "./headquartersRelease.css";
import { PayrollBasisEvidence } from "./PayrollBasisEvidence.jsx";

const productName = product => product?.platform === "android" ? "매장 Android" : product?.edition === "headquarters" ? "본사 Windows" : "매장 Windows";
const date = value => value ? new Date(value).toLocaleString("ko-KR") : "확인하지 않음";
const bytes = value => `${new Intl.NumberFormat("ko-KR").format(value)}바이트`;
const refKey = value => JSON.stringify([value.storeId, value.releaseId, value.proofHash, value.resultHash]);
const checkLabel = value => ({ passed: "통과", not_checked: "확인하지 않음", not_recorded: "승인 기록 없음", not_applicable: "해당 없음" })[value] ?? "근거 없음";
const stateLabel = row => ({ prepare_pending: "등록 준비 결과 미확인", prepared: "검사 준비됨", proof_ready: "검사 결과 보관됨", submit_pending: "등록 수신 미확인", acknowledged: "본사 내부 등록됨", rejected: "등록되지 않음" })[row.state] ?? "결과 미확인";
const jobLabel = state => ({ not_started: "검사 시작 전", start_pending: "검사 시작 응답 미확인", prepared: "검사 준비됨", running: "검사 중", completed: "검사 완료", failed: "검사 실패", unknown: "검사 상태 미확인", interrupted: "검사 중단" })[state] ?? "검사 결과 미확인";
const phaseLabel = { select: "자료 선택", evidence: "실제 파일 확인", summary: "등록 내용 확인", link: "제보 연결" };
const formatLabel = { deviceSync: "기기 통신", customerWorkspace: "고객 자료 통신", clinicDatabase: "PC 화면 저장 형식", localHub: "PC 자료 저장 형식", security: "접근 권한 저장 형식", workroom: "작업실 자료", benefit: "이용권 자료", audio: "녹음 자료", pairedHubProtocol: "Android 통신", syncQueueDocument: "Android 전송 대기", localOfflineAuth: "Android 오프라인 인증" };

function StoreField({ id, label, stores, value, disabled, onChange }) {
  return <label className="hq-release-field" htmlFor={id}><span>{label}</span><select id={id} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
    {!stores.length && <option value="">매장 없음</option>}
    {stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}
  </select></label>;
}
function Fact({ label, children, full = false }) {
  return <div className={full ? "hq-release-fact is-full" : "hq-release-fact"}><dt>{label}</dt><dd>{children}</dd></div>;
}
function Check({ label, value }) {
  return <div className="hq-release-check"><span>{label}</span><strong className={value === "passed" ? "is-passed" : ""}>{checkLabel(value)}</strong></div>;
}
function Formats({ title, values }) {
  if (!values) return null;
  return <div><h5>{title}</h5><dl className="hq-release-facts">{Object.entries(values).map(([key, value]) => <Fact key={key} label={formatLabel[key] ?? key}>{String(value)}</Fact>)}</dl></div>;
}
function Evidence({ evidence }) {
  if (!evidence) return null;
  if (evidence.product.platform === "android") return <AndroidEvidence evidence={evidence} />;
  const file = evidence.installerFile, checks = evidence.checks;
  return <div className="hq-release-evidence">
    <dl className="hq-release-facts">
      <Fact label="자료">{productName(evidence.product)} · {evidence.product.version}</Fact>
      <Fact label="실제 검사 시각">{date(evidence.checkedAt)}</Fact>
      <Fact label="설치파일" full>{file?.path ?? "설치파일 정보 없음"}</Fact>
      {file && <><Fact label="설치파일 크기">{bytes(file.bytes)}</Fact><Fact label="내용 목록">{evidence.extractedPackage.files.length}개 파일</Fact>
        <Fact label="설치파일 지문 (SHA-256)" full><code>{file.sha256}</code></Fact></>}
    </dl>
    <div className="hq-release-checks" aria-label="검사 근거와 별도 확인 상태">
      <Check label="파일 구성 대조" value={evidence.comparison.status} />
      <Check label="설치파일과 내용 일치" value={checks.extractionBinding} />
      <Check label="동봉 원문의 형식 선언" value={checks.formatDeclarations} />
      <Check label="Windows 실행 파일의 내장 형식" value={checks.embeddedClientFormats} />
      <Check label="동봉 세금·보험 계산 기준" value={checks.payrollBasis ?? "not_checked"} />
      <Check label="Windows 파일 서명" value={checks.windowsAuthenticode} />
      {evidence.embeddedAndroid && <><Check label="동봉 Android 파일 서명" value={checks.androidApkSignature} /><Check label="동봉 Android의 내장 형식" value={checks.androidCompiledFormats} /></>}
      <Check label="구동 확인" value={checks.runtimeProbe} />
      <Check label="시험 설치" value={checks.installation} />
      <Check label="배포 승인" value={checks.deploymentApproval} />
    </div>
    <p className="hq-release-help">검사 근거는 이 파일에서 확인한 사실입니다. 설치 가능한 이전 버전 범위나 매장의 해결 확인을 뜻하지 않습니다.</p>
    <PayrollBasisEvidence verification={evidence.payrollBasisVerification} version={evidence.product.version} />
    <details className="hq-release-details"><summary>검사 근거 자세히 보기</summary>
      <dl className="hq-release-facts">
        <Fact label="원문 대조 범위">{evidence.comparison.comparedPaths.length}개 경로</Fact>
        <Fact label="원문 대조에 포함하지 않은 범위">{evidence.comparison.uncomparedPaths.length}개 경로</Fact>
        <Fact label="내용 목록 지문" full><code>{evidence.extractedPackage.inventorySha256}</code></Fact>
        <Fact label="검사 도구 지문" full><code>{evidence.tool.fingerprintSha256}</code></Fact>
      </dl>
      {evidence.comparison.uncomparedPaths.length > 0 && <details><summary>대조 범위 밖의 경로</summary><ul className="hq-release-paths">{evidence.comparison.uncomparedPaths.map(path => <li key={path}><code>{path}</code></li>)}</ul></details>}
      <Formats title="동봉 원문에서 확인한 선언" values={evidence.formatDeclarationVerification?.declarations} />
      <Formats title="Windows 실행 파일에서 확인한 형식" values={evidence.embeddedClientFormatVerification?.report.formats} />
      <Formats title="동봉 Android에서 확인한 형식" values={evidence.androidCompiledFormatVerification?.formats} />
      {evidence.embeddedAndroid && <><h5>동봉 Android 자료</h5><dl className="hq-release-facts">
        <Fact label="버전">{evidence.embeddedAndroid.versionName} · 코드 {evidence.embeddedAndroid.versionCode}</Fact>
        <Fact label="파일 크기">{bytes(evidence.embeddedAndroid.bytes)}</Fact>
        <Fact label="파일 지문" full><code>{evidence.embeddedAndroid.sha256}</code></Fact>
      </dl><p className="hq-release-help">이 Windows 자료에 들어 있는 Android 파일의 근거입니다.</p></>}
    </details>
  </div>;
}

function AndroidEvidence({ evidence }) {
  const file = evidence.artifact.files[0], apk = evidence.androidPackage, checks = evidence.checks;
  return <div className="hq-release-evidence">
    <dl className="hq-release-facts"><Fact label="자료">매장 Android · {apk.versionName} · 코드 {apk.versionCode}</Fact>
      <Fact label="실제 검사 시각">{date(evidence.checkedAt)}</Fact><Fact label="설치파일" full>{file.path}</Fact></dl>
    <div className="hq-release-checks" aria-label="Android 검사 근거와 별도 확인 상태">
      <Check label="준비된 APK와 내용 대조" value={evidence.comparison.status} /><Check label="실제 앱·버전·기기 형식" value={checks.packageIdentity} />
      <Check label="Android 파일 서명" value={checks.androidApkSignature} /><Check label="Android 통신·저장 형식 선언" value={checks.androidCompiledFormats} />
      <Check label="구동 확인" value={checks.runtimeProbe} /><Check label="시험 설치" value={checks.installation} /><Check label="배포 승인" value={checks.deploymentApproval} />
    </div>
    <p className="hq-release-help">이 APK에서 확인한 파일·서명·형식 선언입니다. 휴대폰 설치나 이전 버전과의 호환 여부, 매장의 해결 확인을 뜻하지 않습니다.</p>
    <details className="hq-release-details"><summary>검사 근거·파일 정보 자세히 보기</summary>
      <dl className="hq-release-facts"><Fact label="앱 식별자" full><code>{apk.packageId}</code></Fact><Fact label="기기 형식">{apk.abi.join(", ")}</Fact>
        <Fact label="설치파일 크기">{bytes(file.bytes)}</Fact><Fact label="설치파일 지문 (SHA-256)" full><code>{file.sha256}</code></Fact>
        <Fact label="확인된 서명자 지문" full><code>{evidence.signatureVerification.verifiedSignerSha256}</code></Fact>
        <Fact label="준비 기준 대조">{evidence.comparison.baselines.length}개 자료</Fact><Fact label="검사한 DEX">{evidence.androidCompiledFormatVerification.dexFiles.length}개 파일</Fact>
        <Fact label="검사 도구 지문" full><code>{evidence.tool.fingerprintSha256}</code></Fact></dl>
      <Formats title="실제 Android 파일에서 확인한 형식 선언" values={evidence.androidCompiledFormatVerification.formats} />
      <p className="hq-release-help">화면 저장소의 이전 자료 변환과 기기별 설치 결과는 이 검사에 포함되지 않습니다.</p>
    </details>
  </div>;
}

// The view is exported separately so direct tests can render meaningful saved
// states without invoking a native inspector or a real headquarters account.
export function HeadquartersReleaseView({ state, actions, titleId = "hq-release-title", headingRef }) {
  const stores = state.workspace?.stores ?? [], row = releaseWorkflowRow(state), evidence = releaseWorkflowEvidence(state);
  const candidate = row?.verification?.candidate ?? state.pendingPrepare?.candidate ?? state.candidates.find(item => item.candidateId === state.candidateId);
  const storeName = id => stores.find(store => store.id === id)?.name ?? "매장 이름 미확인";
  const locked = state.busy || !!state.review || state.phase === "summary";
  const records = (state.workspace?.registrations ?? []).filter(item => item.targetStoreId === state.storeId).slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const requests = state.requests.filter(item => item.request.storeId === state.ticket?.storeId && item.request.ticketId === state.ticket?.ticketId);
  const pending = requests.filter(item => item.state === "pending"), rejected = requests.filter(item => item.state === "rejected");
  const alreadyLinked = !!state.detail && !!state.links?.items.some(item => refKey(item) === refKey(state.detail.entry));
  const canLink = !!state.detail && state.detail.currentTrust.status === "trusted" && !!state.ticket && !!state.links && !alreadyLinked && !pending.length;
  return <section className="hq-release-panel" aria-labelledby={titleId} aria-busy={state.busy}>
    <header className="hq-release-header"><div><p className="hq-release-eyebrow">본사 업무 · 배포자료</p><h3 id={titleId}>자료를 확인하고 제보에 연결하기</h3>
      <p>준비된 Windows 매장·본사 자료와 Android 설치파일을 실제 파일과 대조한 뒤 내부에 등록합니다. 등록된 자료는 제보에 수정본 후보로 연결할 수 있습니다.</p></div>
      <button type="button" disabled={locked} onClick={() => actions.reload()}>목록 새로 확인</button></header>
    {state.error && <div className="hq-release-message is-error" role="alert">{state.error}</div>}
    {state.notice && <div className="hq-release-message" role="status">{state.notice}</div>}
    {!state.loaded ? <p role="status" className="hq-release-empty">현재 본사 계정의 준비 자료를 확인하고 있습니다.</p> : !state.available ? <div className="hq-release-empty"><h4>본사 계정과 PC 연결을 확인해주세요</h4><p>본사 업무 권한과 연결을 확인한 뒤 배포자료를 조회할 수 있습니다.</p></div> : <>
      <ol className="hq-release-steps" aria-label="배포자료 등록 순서">{Object.entries(phaseLabel).map(([phase, label], index) => <li key={phase} aria-current={state.phase === phase ? "step" : undefined}><span>{index + 1}</span>{label}</li>)}</ol>
      <div className="hq-release-layout">
        <aside className="hq-release-sidebar" aria-label="자료 목록">
          <StoreField id={`${titleId}-store`} label="등록 기록을 둘 매장" stores={stores} value={state.storeId} disabled={locked} onChange={actions.selectStore} />
          <p className="hq-release-help">선택한 매장 범위에 원등록을 보관합니다. 다른 매장의 제보 연결은 등록 후 별도로 선택합니다.</p>
          <section className="hq-release-list-section"><h4>이 PC에 준비된 자료</h4>
            {state.candidateError && <p className="hq-release-help is-error">{state.candidateError}</p>}
            {!state.candidateError && !state.candidates.length && <p className="hq-release-help">선택할 준비 자료가 없습니다. 관리 담당자가 이 PC의 자료와 검사 설정을 준비하면 다시 조회해주세요.</p>}
            <div className="hq-release-choice-list">{state.candidates.map(item => <button type="button" key={item.candidateId} disabled={locked} aria-pressed={!row && !state.detail && state.candidateId === item.candidateId} onClick={() => actions.chooseCandidate(item.candidateId)}>
              <strong>{item.name}</strong><span>{productName(item.product)} · {item.product.version}</span><small>실제 파일 검사 전</small></button>)}</div>
          </section>
          <section className="hq-release-list-section"><h4>이 PC의 저장된 작업</h4>
            {!records.length && <p className="hq-release-help">저장된 작업이 없습니다.</p>}
            <div className="hq-release-choice-list">{records.map(item => <button type="button" key={item.id} disabled={locked} aria-pressed={row?.id === item.id} onClick={() => actions.openSaved(item.id)}>
              <strong>{item.verification?.candidate.name ?? "이전 등록 작업"}</strong><span>{stateLabel(item)}</span><small>{date(item.updatedAt)}</small></button>)}</div>
          </section>
          <section className="hq-release-list-section"><div className="hq-release-section-heading"><h4>본사 내부 등록 목록</h4><button type="button" disabled={locked || !state.storeId} onClick={() => actions.listCatalog()}>조회</button></div>
            {state.catalog.failed && <p className="hq-release-help is-error">최신 목록을 확인하지 못했습니다. 앞서 읽은 기록은 보존합니다.</p>}
            {state.catalog.loaded && !state.catalog.failed && !state.catalog.items.length && <p className="hq-release-help">확인된 등록 자료가 없습니다.</p>}
            <div className="hq-release-choice-list">{state.catalog.items.map(item => <button type="button" key={item.releaseId} disabled={locked} aria-pressed={state.detail?.entry.releaseId === item.releaseId} onClick={() => actions.openCatalog(item)}>
              <strong>{productName(item.product)} · {item.product.version}</strong><span>본사 내부 등록됨</span><small>{date(item.registeredAt)}</small></button>)}</div>
            {state.catalog.nextCursor && <button type="button" disabled={locked} onClick={() => actions.listCatalog(true)}>등록 목록 더 보기</button>}
          </section>
        </aside>
        <div className="hq-release-main">
          <h4 className="hq-release-detail-heading" tabIndex={-1} ref={headingRef}>{phaseLabel[state.phase]}</h4>
          {state.phase === "select" && <>
            {candidate ? <div className="hq-release-selected"><p className="hq-release-eyebrow">선택한 준비 자료</p><h4>{candidate.name}</h4><p>{productName(candidate.product)} · {candidate.product.version}</p><p>실제 설치파일과 검사 근거를 확인합니다. 이 단계에서는 본사 내부 등록이나 제보 연결을 완료하지 않습니다.</p>
              <div className="hq-release-actions"><button type="button" className="is-primary" disabled={state.busy} onClick={() => actions.inspect()}>실제 파일 검사 시작</button><button type="button" disabled={state.busy} onClick={() => actions.clearSelection()}>선택 취소</button></div></div>
              : <div className="hq-release-empty"><h4>왼쪽에서 준비된 자료를 선택해주세요</h4><p>진행 중이던 작업은 저장된 작업에서, 이미 등록한 자료는 본사 내부 등록 목록에서 이어서 확인할 수 있습니다.</p></div>}
            <div className="hq-release-boundary"><strong>각 결과는 따로 확인합니다</strong><p>파일 검사 → 본사 내부 등록 → 제보 연결 순으로 진행합니다. 파일 서명, 시험 설치, 배포 승인, 매장 해결 확인은 각각의 근거가 필요합니다.</p></div>
          </>}
          {state.phase !== "select" && <>
            {candidate && <p className="hq-release-selection-name">{candidate.name}</p>}
            {row && <div className="hq-release-job"><strong>{stateLabel(row)}</strong>{row.verification && <span>{jobLabel(row.verification.state)}</span>}
              {row.code && <p>{releaseWorkflowError({ code: row.code })}</p>}
              {row.verification?.code && <p>검사 결과를 완료로 확인하지 못했습니다. 원작업과 검사 상태를 보존합니다.</p>}
              {["start_pending", "unknown", "interrupted"].includes(row.verification?.state) && <p>새 검사를 자동으로 만들지 않습니다. 같은 작업의 결과를 먼저 확인해주세요.</p>}
              {row.verification?.state === "running" && <p>파일 확인이 진행 중입니다. 아래에서 같은 작업의 상태를 다시 확인할 수 있습니다.</p>}
            </div>}
            {state.detail && <div className="hq-release-registration"><strong>본사 내부 등록 원 영수증 확인됨</strong><p>{storeName(state.detail.entry.storeId)} · {date(state.detail.entry.registeredAt)}</p>
              <p>{state.detail.currentTrust.status === "trusted" ? "현재 검사 결과 신뢰 확인됨 · 새 제보 연결 가능" : "현재 검사 결과 신뢰 미확인 · 원등록 조회와 기존 연결 해제 가능"}</p>
              <details><summary>등록 식별값 보기</summary><dl className="hq-release-facts"><Fact label="등록 번호" full><code>{state.detail.entry.releaseId}</code></Fact><Fact label="원결과 지문" full><code>{state.detail.entry.resultHash}</code></Fact><Fact label="검사 증거 지문" full><code>{state.detail.entry.proofHash}</code></Fact></dl></details>
            </div>}
            {state.phase !== "link" && <Evidence evidence={evidence} />}
            {state.phase === "evidence" && <div className="hq-release-actions">
              {row && ["prepare_pending", "prepared"].includes(row.state) && <button type="button" className="is-primary" disabled={state.busy || !row.verification} onClick={() => actions.inspect()}>같은 작업의 검사 결과 확인</button>}
              {!row && state.pendingPrepare && <button type="button" className="is-primary" disabled={state.busy} onClick={() => actions.inspect()}>같은 준비 요청 다시 확인</button>}
              {row && ["proof_ready", "submit_pending"].includes(row.state) && <button type="button" className="is-primary" disabled={state.busy} onClick={() => actions.reviewRegistration()}>{row.state === "submit_pending" ? "같은 등록 요청 확인" : "내부 등록 내용 검토"}</button>}
              {(state.detail || row?.state === "acknowledged") && <button type="button" className="is-primary" disabled={state.busy} onClick={() => actions.beginLink()}>제보 연결 검토</button>}
              <button type="button" disabled={state.busy} onClick={() => actions.clearSelection()}>자료 목록으로</button>
            </div>}
            {state.phase === "evidence" && row && !row.verification && ["prepared", "prepare_pending"].includes(row.state) && <p className="hq-release-help">이전 작업에는 선택한 자료 정보가 없습니다. 원기록을 보존하고 준비된 자료에서 새 작업을 시작해주세요.</p>}
            {state.phase === "summary" && <div className="hq-release-review"><h4>이 검사 결과를 본사 내부에 등록합니다</h4><p>등록 범위: <strong>{storeName(row?.targetStoreId)}</strong></p>
              <p>현재 보관된 실제 파일의 검사 근거와 원요청을 보냅니다. 제보 연결은 등록 영수증을 확인한 뒤 별도로 진행합니다.</p>
              {row?.state === "submit_pending" && <p>이미 보낸 요청의 수신 결과가 미확인입니다. 같은 요청의 원 영수증을 확인합니다.</p>}
              <div className="hq-release-actions"><button type="button" className="is-primary" disabled={state.busy} onClick={() => actions.register()}>{row?.state === "submit_pending" ? "같은 등록 요청의 수신 확인" : "본사 내부 등록"}</button><button type="button" disabled={state.busy} onClick={() => actions.back()}>검사 근거로 돌아가기</button></div></div>}
            {state.phase === "link" && <>
              <details className="hq-release-details"><summary>등록 자료의 실제 검사 근거 보기</summary><Evidence evidence={evidence} /></details>
              <div className="hq-release-ticket-search"><h4>연결할 제보 선택</h4><StoreField id={`${titleId}-ticket-store`} label="제보가 접수된 매장" stores={stores} value={state.ticketStoreId} disabled={state.busy || !!state.review} onChange={actions.selectTicketStore} />
                <form onSubmit={event => { event.preventDefault(); actions.listTickets(); }}><label className="hq-release-field" htmlFor={`${titleId}-query`}><span>제목·접수번호·담당 이름</span><input id={`${titleId}-query`} value={state.ticketQuery} maxLength={120} disabled={state.busy || !!state.review} onChange={event => actions.setTicketQuery(event.target.value)} placeholder="비워두면 전체 제보를 조회합니다" /></label><button type="submit" disabled={state.busy || !!state.review || !state.ticketStoreId}>제보 조회</button></form>
                {state.tickets.failed && <p className="hq-release-help is-error">최신 제보 목록을 확인하지 못했습니다.</p>}
                {state.tickets.loaded && !state.tickets.failed && !state.tickets.items.length && <p className="hq-release-help">검색 범위에서 확인된 제보가 없습니다.</p>}
                <div className="hq-release-choice-list">{state.tickets.items.map(item => <button type="button" key={item.ticketId} disabled={state.busy || !!state.review} aria-pressed={state.ticket?.ticketId === item.ticketId && state.ticket?.storeId === item.storeId} onClick={() => actions.chooseTicket(item)}><strong>{item.title}</strong><span>{item.receiptNumber} · {SUPPORT_STATUSES[item.status] ?? "상태 미확인"}</span></button>)}</div>
                {state.tickets.nextCursor && <button type="button" disabled={state.busy || !!state.review} onClick={() => actions.listTickets(true)}>제보 더 보기</button>}
              </div>
              {state.ticket && <section className="hq-release-ticket" aria-label="선택한 제보 원문"><p className="hq-release-eyebrow">{storeName(state.ticket.storeId)} · {state.ticket.receiptNumber}</p><h4>{state.ticket.title}</h4><p className="hq-release-original">{state.ticket.body}</p>
                <p>제보 처리·매장 확인 상태: <strong>{SUPPORT_STATUSES[state.ticket.status] ?? "상태 미확인"}</strong></p><p className="hq-release-help">수정본 후보를 연결해도 제보의 해결 상태는 바뀌지 않습니다.</p>
                {pending.length > 0 && <div className="hq-release-pending"><h5>연결 요청 결과 미확인</h5><p>저장된 원요청의 결과를 먼저 확인해주세요.</p>{pending.map(item => <div key={item.id}><span>{item.request.action === "support.release.link" ? "연결" : "연결 해제"} · {date(item.queuedAt)}</span><button type="button" disabled={state.busy || !!state.review} onClick={() => actions.retryLink(item.id)}>같은 요청 확인</button></div>)}</div>}
                {rejected.length > 0 && <details><summary>반영되지 않은 연결 요청 {rejected.length}개</summary><ul>{rejected.map(item => <li key={item.id}>{item.request.action === "support.release.link" ? "연결" : "연결 해제"} · {date(item.queuedAt)} · {releaseWorkflowError({ code: item.code })}</li>)}</ul></details>}
                {!state.links ? <p>제보의 현재 연결을 확인하지 못했습니다. 제보를 다시 선택해 조회해주세요.</p> : <>
                  <div className="hq-release-actions"><button type="button" className="is-primary" disabled={state.busy || !!state.review || !canLink} onClick={() => actions.reviewLink()}>{alreadyLinked ? "이미 연결된 수정본 후보" : "이 제보에 연결 검토"}</button><button type="button" disabled={state.busy || !!state.review} onClick={() => actions.chooseTicket(state.ticket)}>제보·연결 새로 확인</button></div>
                  <h5>현재 연결된 수정본 후보</h5>{!state.links.items.length && <p className="hq-release-help">확인된 연결이 없습니다.</p>}
                  <ul className="hq-release-linked">{state.links.items.map(item => <li key={refKey(item)}><div><strong>{refKey(item) === refKey(state.detail.entry) ? "현재 선택한 등록 자료" : "다른 등록 자료"}</strong><span>등록 번호: {item.releaseId}</span><small>원결과 지문: <code>{item.resultHash}</code></small></div><button type="button" disabled={state.busy || !!state.review || !!pending.length} onClick={() => actions.reviewLink(item)}>해제 검토</button></li>)}</ul>
                  {state.links.nextCursor && <button type="button" disabled={state.busy || !!state.review} onClick={() => actions.moreLinks()}>연결 더 보기</button>}
                  <div className="hq-release-actions"><button type="button" disabled={state.busy || !!state.review} onClick={() => actions.readHistory()}>연결 변경 이력 확인</button></div>
                  {state.history && <div className="hq-release-history"><h5>연결 변경 이력</h5>{!state.history.events.length && <p>확인된 변경 이력이 없습니다.</p>}<ol>{state.history.events.map(item => <li key={item.operationId}><strong>{item.type === "linked" ? "연결" : "해제"}</strong> · {date(item.at)}<span>등록 번호: {item.release.releaseId}</span></li>)}</ol>{state.history.nextBeforeRevision && <button type="button" disabled={state.busy || !!state.review} onClick={() => actions.readHistory(true)}>이력 더 보기</button>}</div>}
                </>}
              </section>}
              {state.review && <div className="hq-release-review" role="region" aria-label="제보 연결 최종 확인"><h4>{state.review.action === "support.release.link" ? "이 제보에 수정본 후보를 연결합니다" : "이 수정본의 제보 연결을 해제합니다"}</h4><p><strong>{state.ticket.title}</strong> · {state.ticket.receiptNumber}</p><p>등록 번호: <code>{state.review.release.releaseId}</code></p><p>원등록과 변경 이력은 보존합니다. 시험 설치·배포 승인·매장 해결 확인은 별도입니다.</p><div className="hq-release-actions"><button type="button" className="is-primary" disabled={state.busy} onClick={() => actions.confirmLink()}>{state.review.action === "support.release.link" ? "수정본 후보 연결" : "연결 해제"}</button><button type="button" disabled={state.busy} onClick={() => actions.cancelReview()}>검토 취소</button></div></div>}
              <div className="hq-release-actions"><button type="button" disabled={state.busy || !!state.review} onClick={() => actions.back()}>등록 자료로 돌아가기</button></div>
            </>}
          </>}
        </div>
      </div>
    </>}
  </section>;
}

export function HeadquartersReleasePanel({ api, supportApi, onDirtyChange }) {
  const titleId = useId(), services = useRef({ api, supportApi }), callbacks = useRef({ onDirtyChange }), heading = useRef(null);
  services.current = { api, supportApi }; callbacks.current = { onDirtyChange };
  const [controller] = useState(() => createReleaseWorkflowController({ getServices: () => services.current }));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const dirty = state.busy || !!state.review || state.phase === "summary" || !!state.candidateId && !state.selectedId && !state.detail;
  useEffect(() => {
    void controller.initialize();
    const identity = () => { void controller.initialize(); };
    window.addEventListener("bc-business-identity-changed", identity);
    return () => { controller.dispose(); window.removeEventListener("bc-business-identity-changed", identity); callbacks.current.onDirtyChange?.(false); };
  }, [controller]);
  useEffect(() => { callbacks.current.onDirtyChange?.(dirty); }, [dirty]);
  useEffect(() => { if (state.phase !== "select") heading.current?.focus(); }, [state.phase, state.selectedId, state.detail?.entry.releaseId, !!state.review]);
  return <HeadquartersReleaseView state={state} actions={controller} titleId={titleId} headingRef={heading} />;
}
