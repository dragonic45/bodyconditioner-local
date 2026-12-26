import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createUpdateReviewWorkflow } from "./updateReviewWorkflow.js";
import { ReleaseTransferPanel } from "./ReleaseTransferPanel.jsx";
import "./updateReview.css";

const stamp = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("ko-KR") : "확인 시각 없음";
const product = value => `${value?.platform === "android" ? "매장 Android" : "매장 Windows"} · ${value?.version ?? "버전 미확인"}`;
const decision = value => ({ awaiting: "매장 회신 전", confirmed: "매장이 내용 확인", deferred: "매장이 이번 검토 보류" })[value] ?? "회신 상태 미확인";
const requestKind = request => request.action === "update.review.create" ? "검토 요청" : request.decision === "deferred" ? "이번 검토 보류 회신" : "내용 확인 회신";
const storeName = (state, id) => state.workspace?.stores?.find(item => item.id === id)?.name ?? "매장 이름 미확인";
const localRequests = state => (state.workspace?.requests ?? []).filter(row => row.targetStoreId === state.storeId);
const hasDraft = state => !!state.candidate || !!state.draft?.title || !!state.draft?.body;
const dirty = state => state.busy || !!state.review || state.reviewPending || hasDraft(state);
const trustKnown = value => value?.status === "trusted";

function Fact({ label, children, full = false }) {
  return <div className={full ? "is-full" : ""}><dt>{label}</dt><dd>{children}</dd></div>;
}
function StoreField({ id, label, stores, value, disabled, onChange }) {
  return <label className="update-review-field" htmlFor={id}><span>{label}</span><select id={id} value={value ?? ""} disabled={disabled} onChange={event => onChange(event.target.value)}>
    {!stores.length && <option value="">허용된 매장 없음</option>}{stores.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
  </select></label>;
}
function ReviewBoundary() {
  return <p className="update-review-boundary"><strong>내용 검토와 회신만 진행합니다.</strong> 파일 전달·기기 선택·작업 저장 확인·설치 승인·설치 결과는 이 요청에 포함되지 않습니다. 내용 확인을 보내도 설치하거나 제보를 해결 처리하지 않습니다.</p>;
}
function Trust({ value }) {
  return <div className={`update-review-box${trustKnown(value) ? "" : " is-unconfirmed"}`}><strong>{trustKnown(value) ? "현재 검사 근거 신뢰 확인됨" : "현재 검사 근거 신뢰 미확인"}</strong>
    <p className="update-review-help">{trustKnown(value) ? "등록된 검사 근거의 현재 신뢰를 확인한 결과입니다. 실제 기기와의 호환성이나 설치 허용을 뜻하지 않습니다." : "당시 원등록·요청 내용은 보존합니다. 현재 신뢰 미확인은 설치 가능·불가나 설치 실패의 판정이 아닙니다."}</p>
    {value?.observedAt && <p className="update-review-help">현재 신뢰 확인 시각: {stamp(value.observedAt)}</p>}</div>;
}
function ReleaseFacts({ release }) {
  if (!release) return null;
  return <dl className="update-review-facts"><Fact label="검토 대상 자료">{product(release.product)}</Fact>
    {release.product?.platform === "android" && release.product.versionCode != null && <Fact label="Android 판본 번호">{release.product.versionCode}</Fact>}
    <Fact label="파일 내용 검사">{release.content === "passed" ? "확인됨" : "확인하지 않음"}</Fact>
    <Fact label="파일 서명">{release.signature === "passed" ? "검사 근거에서 확인됨" : "확인하지 않음"}</Fact>
    <Fact label="원검사 시각">{stamp(release.checkedAt)}</Fact><Fact label="원등록 시각">{stamp(release.registeredAt)}</Fact>
  </dl>;
}
function selectedRelease(state) {
  const entry = state.candidate?.entry, evidence = state.candidate?.registration?.receipt?.evidence;
  if (!entry) return null;
  return { product: { ...entry.product, ...(evidence?.androidPackage?.versionCode ? { versionCode: evidence.androidPackage.versionCode } : {}) },
    registeredAt: entry.registeredAt, checkedAt: evidence?.checkedAt, content: evidence?.comparison?.status,
    signature: entry.product.platform === "android" ? evidence?.checks?.androidApkSignature : evidence?.checks?.windowsAuthenticode };
}
function PendingRequests({ state, actions, locked }) {
  const pending = localRequests(state).filter(row => row.state === "pending"), rejected = localRequests(state).filter(row => row.state === "rejected");
  if (!pending.length && !rejected.length) return null;
  return <section className="update-review-section" aria-label="보관된 전송 결과"><h4>전송 결과 확인</h4>
    {pending.map(row => <div className="update-review-box" key={row.id}><strong>{row.request.title || requestKind(row.request)}</strong><p className="update-review-help">{requestKind(row.request)} · {stamp(row.queuedAt)}</p>
      <p>서버 접수 결과 미확인</p><p className="update-review-help">보관된 같은 요청의 결과를 확인합니다. 새 요청을 중복 생성하지 않습니다.</p>
      <button type="button" disabled={locked} onClick={() => actions.retry(row.id)}>같은 요청 결과 확인</button></div>)}
    {!!rejected.length && <details><summary>반영되지 않은 요청 {rejected.length}개</summary><div className="update-review-list">{rejected.map(row => <div className="update-review-box" key={row.id}><strong>{row.request.title || requestKind(row.request)}</strong><p className="update-review-help">{stamp(row.queuedAt)} · 원요청 보존</p><p className="update-review-help">최신 목록·원문을 다시 확인한 뒤 새 선택으로 검토해주세요. 이 요청은 재전송하지 않습니다.</p></div>)}</div></details>}
  </section>;
}
function Composer({ state, actions, titleId }) {
  const stores = state.workspace?.stores ?? [], editing = hasDraft(state), locked = state.busy || !!state.review;
  const selected = selectedRelease(state), eligible = !!state.candidate && trustKnown(state.candidate.currentTrust);
  const validDraft = !!state.draft?.title?.trim() && !!state.draft?.body?.trim();
  return <div className="update-review-stack">
    <p className="update-review-help">이미 내부 등록한 매장판 Windows 또는 Android 자료를 선택합니다. 원등록 출처와 안내를 받을 시험 매장은 따로 확인합니다.</p>
    {!state.candidate ? <>
      <StoreField id={`${titleId}-source`} label="원등록 출처 매장" stores={stores} value={state.sourceStoreId} disabled={locked || editing} onChange={actions.setSourceStore} />
      <div className="update-review-actions"><button type="button" disabled={locked || editing || !state.sourceStoreId} onClick={() => actions.loadCatalog()}>등록 자료 조회</button></div>
      {state.catalog?.failed && <p role="alert" className="update-review-help">최신 등록 목록을 확인하지 못했습니다. 아래 이전 목록이 있더라도 다시 확인해주세요.</p>}
      {!state.catalog?.loaded ? <p className="update-review-help">아직 등록 목록을 확인하지 않았습니다.</p> : !state.catalog.failed && !state.catalog.items.length ? <p className="update-review-help">현재 범위에서 확인된 매장판 등록 자료가 없습니다.</p> : null}
      <div className="update-review-list" aria-label="등록 자료 선택">{(state.catalog?.items ?? []).filter(item => item.product?.edition === "store" && ["windows", "android"].includes(item.product?.platform)).map(item => <button type="button" key={item.releaseId} disabled={locked || editing} onClick={() => actions.selectRelease(item)}><strong>{product(item.product)}</strong><span>등록 시각: {stamp(item.registeredAt)}</span></button>)}</div>
      {state.catalog?.nextCursor && <button type="button" disabled={locked || editing} onClick={() => actions.loadCatalog(true)}>등록 자료 더 보기</button>}
    </> : <>
      <div className="update-review-box"><h5>선택한 원등록</h5><ReleaseFacts release={selected} /></div><Trust value={state.candidate.currentTrust} />
      <p className="update-review-help">안내를 받을 시험 매장: <strong>{storeName(state, state.storeId)}</strong></p>
      {!eligible && <p className="update-review-message is-pending">현재 신뢰를 확인한 뒤 새 검토 요청을 보낼 수 있습니다. 작성을 취소하고 원등록을 다시 조회해주세요.</p>}
      <label className="update-review-field" htmlFor={`${titleId}-draft-title`}><span>제목</span><input id={`${titleId}-draft-title`} maxLength={120} value={state.draft?.title ?? ""} disabled={locked || !eligible} onChange={event => actions.setDraft({ ...state.draft, title: event.target.value })} autoComplete="off" /><small>최대 120자 · 매장에 전달될 제목입니다.</small></label>
      <label className="update-review-field" htmlFor={`${titleId}-draft-body`}><span>매장에 보낼 전체 내용</span><textarea id={`${titleId}-draft-body`} maxLength={8000} value={state.draft?.body ?? ""} disabled={locked || !eligible} onChange={event => actions.setDraft({ ...state.draft, body: event.target.value })} /><small>최대 8,000자 · 고객·직원 개인정보를 적지 마세요.</small></label>
      <div className="update-review-actions"><button type="button" className="is-primary" disabled={locked || !eligible || !validDraft} onClick={() => actions.prepareCreate()}>보낼 내용 확인</button><button type="button" disabled={locked} onClick={() => actions.reset()}>작성 취소</button></div>
    </>}
  </div>;
}
function RequestDetail({ state, actions, transferApi, transferDirty, onTransferDirtyChange }) {
  const detail = state.detail, review = detail.review, locked = state.busy || !!state.review || transferDirty;
  const pending = localRequests(state).some(row => row.state === "pending" && row.request.requestId === review.requestId);
  return <div className="update-review-stack"><dl className="update-review-facts"><Fact label="대상 매장">{storeName(state, review.storeId)}</Fact><Fact label="본사 요청 시각">{stamp(review.requestedAt)}</Fact><Fact label="보낸 담당자">{review.requestedBy.name}</Fact><Fact label="매장 회신"><span className={`update-review-status is-${detail.decision}`}>{decision(detail.decision)}</span></Fact></dl>
    <section className="update-review-stack" aria-label="당시 요청 전체 원문"><h4>{review.title}</h4><p className="update-review-original">{review.body}</p></section>
    <ReleaseFacts release={review.release} /><Trust value={detail.currentTrust} />
    {detail.lastResponse && <div className="update-review-box"><h5>마지막으로 확인한 매장 회신</h5><p><strong>{decision(detail.lastResponse.decision)}</strong></p><p className="update-review-help">{detail.lastResponse.actor.name} · {stamp(detail.lastResponse.at)}</p><p className="update-review-help">당시 회신이며 설치 승인·작업 저장·설치 성공·업무 해결 확인을 뜻하지 않습니다.</p></div>}
    {state.workspace.role === "director" && <div className="update-review-box"><h5>이번 요청에 회신하기</h5><p className="update-review-help">내용을 읽었다는 확인 또는 지금 검토를 보류한다는 회신만 보냅니다. 보류 뒤에도 같은 요청을 다시 읽고 회신할 수 있으며 이전 회신은 남습니다.</p><div className="update-review-actions"><button type="button" className="is-primary" disabled={locked || pending} onClick={() => actions.prepareRespond("confirmed")}>내용 확인</button><button type="button" disabled={locked || pending} onClick={() => actions.prepareRespond("deferred")}>이번 검토 보류</button></div>{pending && <p className="update-review-help">이 요청의 전송 결과가 미확인입니다. 보관된 같은 요청 결과부터 확인해주세요.</p>}</div>}
    <div className="update-review-actions"><button type="button" disabled={locked} onClick={() => actions.selectRequest(review.requestId)}>같은 요청 회신 다시 확인</button><button type="button" disabled={locked} onClick={() => actions.loadHistory()}>회신 이력 확인</button></div>
    {state.history && <section className="update-review-section" aria-label="요청과 회신 이력"><h5>원요청·회신 이력</h5><ol className="update-review-history">{state.history.events.map(event => <li key={event.revision}><strong>{event.type === "requested" ? "본사 검토 요청 등록" : decision(event.decision)}</strong><span>{event.actor.name} · {stamp(event.at)}</span></li>)}</ol>{state.history.nextBeforeRevision && <button type="button" disabled={locked} onClick={() => actions.loadHistory(true)}>이력 더 보기</button>}</section>}
    {transferApi && <ReleaseTransferPanel key={`${review.storeId}:${review.requestId}:${detail.revision}:${detail.currentTrust.status}`} api={transferApi} workspace={state.workspace} reviewDetail={detail} disabled={state.busy || !!state.review} onDirtyChange={onTransferDirtyChange} onRefreshReview={() => actions.selectRequest(review.requestId)} />}
  </div>;
}

export function UpdateReviewConfirmation({ state, actions, fallbackFocusRef }) {
  const dialog = useRef(null), headingId = useId(), request = state.review;
  useEffect(() => {
    const before = document.activeElement, element = dialog.current;
    element.showModal();
    return () => { element.close(); if (before?.isConnected && !before.disabled) before.focus(); else fallbackFocusRef?.current?.focus(); };
  }, []);
  const create = request.action === "update.review.create";
  const closeLocked = state.busy || state.reviewPending;
  return <dialog className="update-review-modal" ref={dialog} aria-labelledby={headingId} aria-busy={state.busy} onCancel={event => { event.preventDefault(); if (!closeLocked) actions.cancelReview(); }}>
    <header><h3 id={headingId}>{create ? "보낼 검토 요청을 확인합니다" : request.decision === "confirmed" ? "내용 확인 회신을 보냅니다" : "이번 검토 보류를 알립니다"}</h3><button type="button" disabled={closeLocked} onClick={() => actions.cancelReview()} aria-label="확인 창 닫기">닫기</button></header>
    <div className="update-review-stack"><p>대상 매장: <strong>{storeName(state, request.storeId)}</strong></p>
      {create ? <><ReleaseFacts release={selectedRelease(state)} /><section className="update-review-stack" aria-label="전송할 전체 원문"><h4>{request.title}</h4><p className="update-review-original">{request.body}</p></section></> : <><h4>{state.detail?.review.title}</h4><p>{request.decision === "confirmed" ? "이 요청의 내용을 읽고 확인했다는 회신을 남깁니다." : "이번 검토를 지금 진행하지 않겠다는 회신을 남깁니다."}</p></>}
      <ReviewBoundary />{state.error && <p className="update-review-message is-error" role="alert">{state.error}</p>}
      {state.reviewPending && <p className="update-review-message is-pending">이 요청의 보관 결과도 아직 확인하지 못했습니다. 내용을 바꾸거나 취소하기 전에 같은 요청의 결과부터 확인해주세요.</p>}
      <div className="update-review-actions"><button type="button" className="is-primary" disabled={state.busy} onClick={() => actions.submit()}>{state.reviewPending ? "같은 요청 보관 결과 확인" : create ? "검토 요청 보내기" : request.decision === "confirmed" ? "내용 확인 보내기" : "검토 보류 보내기"}</button><button type="button" disabled={closeLocked} onClick={() => actions.cancelReview()}>{create ? "내용 수정으로" : "회신 취소"}</button></div>
    </div>
  </dialog>;
}

// Direct tests render the actual view with isolated controller/fixture data.
export function UpdateReviewView({ state, actions, titleId = "update-review-title", headingRef, transferApi, transferDirty = false, onTransferDirtyChange }) {
  const stores = state.workspace?.stores ?? [], hq = state.workspace?.role === "hq", editing = hasDraft(state);
  const locked = state.busy || !!state.review || transferDirty, selectionLocked = locked || editing;
  return <section className="update-review-panel" aria-labelledby={titleId} aria-busy={state.busy}>
    <header className="update-review-header"><div><p className="update-review-eyebrow">{hq ? "본사 업무" : "매장 업무"} · 시험 업데이트</p><h3 id={titleId}>시험 업데이트 검토</h3><p className="update-review-help">{hq ? "등록된 자료를 시험 매장 한 곳에 안내하고, 매장의 내용 확인·보류 회신을 확인합니다." : "본사가 보낸 원문을 읽고 내용 확인 또는 이번 검토 보류를 회신합니다."}</p></div><button type="button" disabled={selectionLocked} onClick={() => actions.refresh()}>목록 새로 확인</button></header>
    <ReviewBoundary />{state.error && <div className="update-review-message is-error" role="alert">{state.error}</div>}{state.notice && <div className="update-review-message" role="status">{state.notice}</div>}
    {!state.loaded ? <p className="update-review-empty" role="status">현재 계정과 연결을 확인하고 있습니다.</p> : !state.available ? <div className="update-review-empty"><h4>현재 계정과 PC 연결을 확인해주세요</h4><p>본사 또는 해당 매장관리자 권한과 연결을 확인한 뒤 요청을 조회할 수 있습니다.</p></div> : <div className="update-review-layout">
      <aside className="update-review-sidebar" aria-label="검토 요청 목록">
        {hq ? <StoreField id={`${titleId}-store`} label="시험 매장 한 곳" stores={stores} value={state.storeId} disabled={selectionLocked} onChange={actions.setStore} /> : <div className="update-review-box"><strong>{storeName(state, state.storeId)}</strong><p className="update-review-help">현재 매장에 받은 검토 요청</p></div>}
        {editing && <p className="update-review-help">작성 중인 요청을 전송하거나 취소한 뒤 다른 매장·요청을 선택할 수 있습니다.</p>}
        <section className="update-review-section"><div className="update-review-section-heading"><h4>검토 요청</h4>{hq && <button type="button" disabled={selectionLocked} onClick={() => actions.reset()}>새 요청 작성</button>}</div>
          {state.list?.failed && <p className="update-review-help" role="alert">최신 목록을 확인하지 못했습니다. 이전에 확인한 목록이 있으면 그대로 표시합니다.</p>}
          {!state.list?.loaded ? <p className="update-review-help">아직 목록을 확인하지 못했습니다.</p> : !state.list.failed && !state.list.items.length ? <p className="update-review-help">현재 매장에서 확인된 검토 요청이 없습니다.</p> : null}
          <div className="update-review-list">{(state.list?.items ?? []).map(item => <button type="button" key={item.requestId} disabled={selectionLocked} aria-pressed={state.detail?.review.requestId === item.requestId} onClick={() => actions.selectRequest(item.requestId)}><strong>{item.title}</strong><span>{product(item.release.product)}</span><span>{decision(item.decision)}</span><small>{stamp(item.requestedAt)}</small></button>)}</div>
          {state.list?.nextCursor && <button type="button" disabled={selectionLocked} onClick={() => actions.more()}>요청 더 보기</button>}
        </section><PendingRequests state={state} actions={actions} locked={selectionLocked} />
      </aside>
      <div className="update-review-main"><h4 className="update-review-heading" ref={headingRef} tabIndex={-1}>{state.detail ? "당시 요청과 매장 회신" : hq ? "검토 요청 작성" : "받은 요청을 선택해주세요"}</h4>
        {state.detail ? <RequestDetail state={state} actions={actions} transferApi={transferApi} transferDirty={transferDirty} onTransferDirtyChange={onTransferDirtyChange} /> : hq ? <Composer state={state} actions={actions} titleId={titleId} /> : <p className="update-review-empty">목록에서 요청을 선택하면 전체 내용과 회신 이력을 확인할 수 있습니다.</p>}
      </div>
    </div>}
    {state.review && <UpdateReviewConfirmation state={state} actions={actions} fallbackFocusRef={headingRef} />}
  </section>;
}

export function UpdateReviewPanel({ api, supportApi, transferApi, onDirtyChange }) {
  const titleId = useId(), services = useRef({ api, supportApi }), callbacks = useRef({ onDirtyChange }), heading = useRef(null);
  services.current = { api, supportApi }; callbacks.current = { onDirtyChange };
  const [controller] = useState(() => createUpdateReviewWorkflow({ getServices: () => services.current }));
  const [transferDirty, setTransferDirty] = useState(false);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const hasPendingEdits = dirty(state) || transferDirty;
  useEffect(() => {
    void controller.load();
    const identityChanged = () => { setTransferDirty(false); void controller.load(); };
    window.addEventListener("bc-business-identity-changed", identityChanged);
    return () => { controller.dispose(); window.removeEventListener("bc-business-identity-changed", identityChanged); callbacks.current.onDirtyChange?.(false); };
  }, [controller]);
  useEffect(() => { callbacks.current.onDirtyChange?.(hasPendingEdits); }, [hasPendingEdits]);
  useEffect(() => { if (state.candidate || state.detail) heading.current?.focus(); }, [state.candidate?.entry.releaseId, state.detail?.review.requestId]);
  return <UpdateReviewView state={state} actions={controller} titleId={titleId} headingRef={heading} transferApi={transferApi} transferDirty={transferDirty} onTransferDirtyChange={setTransferDirty} />;
}
