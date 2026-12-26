import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowsClockwise, CaretDown, CheckCircle, Clock, WarningCircle, X } from "@phosphor-icons/react";
import { isSyncEligibleCustomer } from "./domain/customerWorkspaceSync.js";
import { describeWorkspaceSync, describeSyncCycleResult, describeWorkspaceConnection } from "./workspaceSyncUi.js";
import { isLocalOperationMode } from "./localOperationUi.js";
import { getOperatorConnectionMessage } from "./operatorConnectionHelp.js";
import { SyncSupportDetails } from "./SyncSupportDetails.jsx";
import { safeSyncDiagnosticCode } from "./syncDiagnostics.js";
import { CustomerSyncReview } from "./CustomerWorkspaceSyncPanel.jsx";
import { buildCustomerSyncRows, canReviewWorkspaceAuthors, describeCustomerSaveSync } from "./customerWorkspaceSyncUi.js";
import { isPairedSessionAuthorized, isPairedSyncRequestAuthorized } from "./pairedSessionLifecycle.js";
import { ProgramSyncConflicts } from "./ProgramSyncConflicts.jsx";
import { BenefitSyncStatus } from "./BenefitSyncStatus.jsx";
import { advanceAttentionNotice, buildWorkspaceAttention } from "./workspaceAttention.js";
import { customerIdentityLabel, matchesCustomerIdentity } from "./domain/customerIdentityLabel.js";
import "./workspaceSyncControl.css";

// One mounted PC workspace owns this presentation slot. The same status and
// dialog state remain in WorkspaceSyncControl while its buttons change place.
let sidebarHost = null;
const sidebarHostListeners = new Set();
const subscribeSidebarHost = listener => { sidebarHostListeners.add(listener); return () => sidebarHostListeners.delete(listener); };
const getSidebarHost = () => sidebarHost;
function publishSidebarHost(host) { sidebarHost = host; for (const listener of sidebarHostListeners) listener(); }
export function WorkspaceSyncSidebarSlot() {
  const [host, setHost] = useState(null);
  useLayoutEffect(() => {
    if (!host) return;
    publishSidebarHost(host);
    return () => { if (sidebarHost === host) publishSidebarHost(null); };
  }, [host]);
  return <div ref={setHost} className="workspace-sync-sidebar-slot" aria-label="기록 연결 상태" />;
}

export function WorkspaceSyncControl({ activity, summary, status, customers = [], customerId = null, customerWorkspaceSync, onResolve, onSync, onEnrol, role = "therapist", dirty = false,
  programs = [], programConflicts = [], onResolveProgram, benefitSync = null, reviewEnabled = true, reviewSessionKey = "", recording = false, onDialogOpenChange, onCheckConnection }) {
  const [open, setOpen] = useState(false);
  const sidebarTarget = useSyncExternalStore(subscribeSidebarHost, getSidebarHost, () => null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [reviewingCustomer, setReviewingCustomer] = useState(false);
  const [reviewCustomerId, setReviewCustomerId] = useState("");
  const [busy, setBusy] = useState(false);
  const [benefitReviewDirty, setBenefitReviewDirty] = useState(false);
  const [error, setError] = useState("");
  const [lastError, setLastError] = useState(null);
  const [selected, setSelected] = useState([]);
  const [confirmed, setConfirmed] = useState(false);
  const [query, setQuery] = useState("");
  const [temporaryNetworkApproved, setTemporaryNetworkApproved] = useState(false);
  const dialogRef = useRef(null);
  const triggerRef = useRef(null);
  const noticeState = useRef(null);
  const viewContext = useRef(null);
  viewContext.current = { reviewEnabled, reviewSessionKey };
  const candidates = useMemo(() => customers.filter((customer) => !customer.deletedAt && !isSyncEligibleCustomer(customer)), [customers]);
  const visible = candidates.filter((customer) => matchesCustomerIdentity(customer, query));
  const presentation = describeWorkspaceSync({ activity, summary, status });
  const connection = describeWorkspaceConnection(status);
  const connectionDescriptionId = useId();
  const ConnectionIcon = connection.tone === "ready" ? CheckCircle : connection.tone === "error" || connection.tone === "attention" ? WarningCircle : Clock;
  const rows = useMemo(() => buildCustomerSyncRows({ customers, status: customerWorkspaceSync ?? {}, hubConfigured: status?.paired, connected: status?.networkConnected }), [customers, customerWorkspaceSync, status?.paired, status?.networkConnected]);
  const currentCustomer = rows.find(row => row.id === customerId);
  const customerPresentation = describeCustomerSaveSync(currentCustomer, { connected: status?.networkConnected, activity, dirty });
  const barPresentation = customerPresentation ?? presentation;
  const attention = useMemo(() => buildWorkspaceAttention({ rows, programs, programConflicts, benefitViews: benefitSync?.views, customers }), [rows, programs, programConflicts, benefitSync?.views, customers]);
  const deliveryCount = rows.filter(row => ["failed", "pending"].includes(row.state) || row.resolutionPending).length;
  const dialogVisible = reviewEnabled && (open || noticeOpen);
  const cycleResult = describeSyncCycleResult(activity?.result, { currentConnectionError: status?.connectionError?.code });
  const last = activity?.checkedAt ?? summary?.lastSuccessfulSyncAt;
  const localOperation = isLocalOperationMode(status);
  const syncDisabled = busy || activity?.running || !status?.paired || (!status?.authenticated && !status?.localAuthenticated) || status?.logoutPending
    || status?.unpairConfirmationPending || status?.networkCleanupPending;

  useEffect(() => {
    const next = advanceAttentionNotice(noticeState.current, { enabled: reviewEnabled, sessionKey: reviewSessionKey, fingerprint: attention.fingerprint, count: attention.count, working: dirty || recording || open });
    noticeState.current = next.state;
    if (!reviewEnabled) { setNoticeOpen(false); setOpen(false); }
    else if (next.show) { setReviewCustomerId(""); setNoticeOpen(true); }
  }, [reviewEnabled, reviewSessionKey, attention.fingerprint, attention.count, dirty, recording, open]);

  useEffect(() => {
    onDialogOpenChange?.(dialogVisible);
    return () => onDialogOpenChange?.(false);
  }, [dialogVisible, onDialogOpenChange]);

  function closeDialog() { if (benefitReviewDirty && !window.confirm("보관하지 않은 혜택 선택이 있습니다. 닫을까요?")) return; setOpen(false); setNoticeOpen(false); }

  useEffect(() => {
    if (!dialogVisible) return undefined;
    const previous = document.activeElement;
    const dialog = dialogRef.current;
    dialog?.querySelector("h2")?.focus();
    const handleKey = (event) => {
      if (event.key === "Escape" && !busy) { event.preventDefault(); closeDialog(); }
      if (event.key !== "Tab") return;
      const controls = [...dialog.querySelectorAll("button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [tabindex='0']")].filter((node) => node.offsetParent !== null);
      const first = controls[0], final = controls.at(-1);
      if (event.shiftKey && (document.activeElement === first || !controls.includes(document.activeElement))) { event.preventDefault(); final?.focus(); }
      else if (!event.shiftKey && document.activeElement === final) { event.preventDefault(); first?.focus(); }
    };
    dialog?.addEventListener("keydown", handleKey);
    return () => { dialog?.removeEventListener("keydown", handleKey); if (previous?.isConnected && !previous.closest("[inert]")) previous.focus?.(); };
  }, [dialogVisible, noticeOpen, busy]);

  async function sync(allowStoreNetworkSwitch = false) {
    if (syncDisabled) return;
    const initiatingSession = reviewSessionKey;
    const stillViewing = () => viewContext.current.reviewEnabled && viewContext.current.reviewSessionKey === initiatingSession;
    setBusy(true); setError(""); setLastError(null);
    try {
      const result = await onSync?.({ allowStoreNetworkSwitch: allowStoreNetworkSwitch === true });
      if (stillViewing() && result?.errorCode) {
        const next = { code: result.errorCode, stage: result.errorStage };
        setLastError(next); setError(getOperatorConnectionMessage(next, { platform: status?.platform, cleanupKind: status?.cleanupKind })); setOpen(true);
      }
      return stillViewing() ? result : undefined;
    } catch (next) { if (stillViewing()) { setLastError({ code: next?.code, stage: next?.stage }); setError(getOperatorConnectionMessage(next, { platform: status?.platform, cleanupKind: status?.cleanupKind })); setOpen(true); return { cycleStatus: "failed", errorCode: safeSyncDiagnosticCode(next?.code) }; } }
    finally { setBusy(false); setTemporaryNetworkApproved(false); }
  }
  async function checkConnection() {
    if (busy || activity?.running || !reviewEnabled || typeof onCheckConnection !== "function") return;
    setBusy(true);
    try { return await onCheckConnection(); }
    finally { setBusy(false); }
  }
  async function enrol() {
    if (busy || !confirmed || !selected.length || dirty) return;
    setBusy(true); setError("");
    try {
      await onEnrol({ customerIds: selected, confirmed: true });
      setSelected([]); setConfirmed(false);
    } catch (next) { setError(next?.message ?? "연동 대상을 등록하지 못했습니다."); }
    finally { setBusy(false); }
  }
  const statusBar = <div className={`workspace-sync-bar tone-${barPresentation.tone}`} inert={dialogVisible ? true : undefined}>
      <button ref={triggerRef} type="button" className="workspace-sync-details" onClick={() => { setReviewCustomerId(customerId ?? ""); setOpen(true); }} aria-label="동기화 상태 자세히 보기" aria-describedby={connectionDescriptionId} aria-haspopup="dialog" title={`${connection.detail} ${barPresentation.detail}`}>
        <span className={`workspace-sync-connection link-${connection.tone}`}><ConnectionIcon size={16} weight="fill" aria-hidden="true" /><span>저장·연결</span></span>
        <span className="workspace-sync-current" aria-live="polite">{attention.count > 0 ? <span className="workspace-sync-review-count">확인 {attention.count}</span> : deliveryCount > 0 ? <span className="workspace-sync-review-count">대기 {deliveryCount}</span> : <span className="workspace-sync-save-label">{barPresentation.label}</span>}</span><CaretDown size={14} />
        <span className="workspace-sync-description" id={connectionDescriptionId}>{connection.label}. {barPresentation.label}. {connection.detail}</span>
      </button>
    </div>;
  return <>
    {sidebarTarget ? createPortal(statusBar, sidebarTarget) : statusBar}
    {dialogVisible && <div className="workspace-sync-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy && !noticeOpen) closeDialog(); }}>
      <section ref={dialogRef} className={`workspace-sync-dialog pc-work-surface${noticeOpen ? " workspace-attention-notice" : ""}`} role="dialog" aria-modal="true" aria-labelledby="workspace-sync-title">
        <header><h2 tabIndex={-1} id="workspace-sync-title">{noticeOpen ? "확인할 기록" : "저장·기기 연결"}</h2>{!noticeOpen && <button type="button" className="icon-button" disabled={busy} onClick={closeDialog} aria-label="동기화 상태 닫기"><X size={20} /></button>}</header>
        <div className="workspace-sync-dialog-body">
          {noticeOpen ? <>
            <p className="workspace-attention-lead">{attention.count > 0 ? `서로 다른 기록 ${attention.count}건이 있습니다.` : "확인할 항목이 변경되었습니다."} 자동으로 덮어쓰지 않았습니다.</p>
            <ul className="workspace-attention-items">{attention.items.slice(0, 4).map(item => <li key={item.key}><span>{item.kind === "program" ? "프로그램" : item.kind === "benefit" ? "이용혜택" : "고객·차팅"}</span><strong>{item.title}</strong><p>{item.detail}</p></li>)}</ul>
            {attention.count > 4 && <p>외 {attention.count - 4}건 · 지금 확인에서 전체 목록을 볼 수 있습니다.</p>}
            <p className="workspace-sync-hint">나중에 검토해도 양쪽 원본과 확인할 항목은 그대로 남습니다.</p>
            {status?.networkConnected !== true && <p className="workspace-sync-hint">PC 연결 전입니다. 아직 받지 못한 변경은 알 수 없으며, 이 기기 업무는 계속할 수 있습니다.</p>}
          </> : <>
          {!reviewingCustomer && <div className="workspace-connection-overview"><span className={`workspace-sync-connection link-${connection.tone}`}><ConnectionIcon size={20} weight="fill" aria-hidden="true" />{connection.label}</span><strong role="status">{presentation.label}</strong><p>{presentation.detail}</p></div>}
          {!reviewingCustomer && attention.count > 0 && <section className="workspace-attention-summary" aria-label="확인할 기록 요약">
            <h3>확인할 기록 {attention.count}건</h3>
            {attention.count > 0 ? <ul>{attention.items.map(item => <li key={item.key}><strong>{item.title}</strong> · {item.detail}</li>)}</ul> : <p>현재 이 기기에 알려진 선택 대기 항목은 없습니다.</p>}
            {attention.items.filter(item => item.kind === "benefit").map(item => <details key={item.key}><summary>{item.title}</summary><BenefitSyncStatus
              value={benefitSync.views[item.customerId]} canManage={["hq", "director"].includes(role)}
              onRefresh={() => benefitSync.load(item.customerId, { sync: true })} onDirtyChange={setBenefitReviewDirty}
              onPrepare={decision => benefitSync.prepare(item.customerId, benefitSync.views[item.customerId].comparison, decision)} /></details>)}
            <ProgramSyncConflicts key={reviewSessionKey} conflicts={programConflicts} programs={programs} canManage={canReviewWorkspaceAuthors(role)} editorOpen={dirty || recording}
              onResolve={isPairedSyncRequestAuthorized(status) ? onResolveProgram : undefined} onBusyChange={setBusy} />
          </section>}
          {localOperation && <p className="workspace-sync-hint">이 기기에서 사용 중 · 아직 받지 못한 PC 변경은 표시되지 않습니다.</p>}
          {!reviewingCustomer && <details className="workspace-sync-overall"><summary>최근 전송 상태 · 대기 {summary?.pendingCount ?? 0} / 실패 {(summary?.failedCount ?? 0) + (summary?.rejectedCount ?? 0)} / 충돌 {summary?.conflictCount ?? 0}</summary><dl className="workspace-sync-facts"><div><dt>마지막 PC 동기화</dt><dd>{summary?.lastSuccessfulSyncAt ? new Date(summary.lastSuccessfulSyncAt).toLocaleString("ko-KR") : "아직 없음"}</dd></div><div><dt>마지막 시도</dt><dd>{last ? new Date(last).toLocaleString("ko-KR") : "아직 없음"}</dd></div><div><dt>이 기기 고객</dt><dd>{customers.filter((customer) => !customer.deletedAt).length}명</dd></div></dl>{cycleResult && <p>{cycleResult.label}: {cycleResult.detail}</p>}</details>}
          {customerWorkspaceSync ? <CustomerSyncReview key={reviewCustomerId} initialCustomerId={reviewCustomerId} attentionOnly onSelectionChange={setReviewingCustomer} status={customerWorkspaceSync} customers={customers} hubConfigured={status?.paired} connected={status?.networkConnected} onSync={syncDisabled ? undefined : () => sync()} onResolve={onResolve} canResolve={!busy && !dirty && !recording && isPairedSessionAuthorized(status)} canReviewAuthors={canReviewWorkspaceAuthors(role)} /> : <button type="button" className="secondary-button" aria-label="동기화 새로고침 · 기록 맞추기" disabled={syncDisabled} onClick={() => sync()}><ArrowsClockwise size={18} />다시 확인</button>}
          {status?.platform === "android" && <details className="workspace-sync-enrol">
            <summary>다른 연결로 한 번 전송</summary>
            <p>평소 매장 Wi-Fi에서 ‘다시 확인’을 눌러도 전달되지 않을 때만 사용하세요. 전송 중 인터넷이 잠깐 끊길 수 있습니다.</p>
            <label className="workspace-sync-confirm"><input type="checkbox" checked={temporaryNetworkApproved} disabled={syncDisabled} onChange={(event) => setTemporaryNetworkApproved(event.target.checked)} />이번 전송에만 PC 전용망 사용을 허용합니다.</label>
            <button type="button" className="secondary-button" disabled={syncDisabled || !temporaryNetworkApproved} onClick={() => sync(true)}>허용하고 한 번 전송</button>
            <p className="workspace-sync-hint">로그인이나 기록 저장에는 필요하지 않습니다. Wi-Fi가 꺼져 있으면 켜기 전까지 전송을 기다립니다.</p>
          </details>}
          {dirty && <p className="workspace-sync-hint" role="status">미저장 내용이 있습니다. 저장된 기록만 맞춥니다.</p>}
          {onEnrol && candidates.length > 0 && <details className="workspace-sync-enrol">
            <summary>기존 가상 기록 연동에 포함하기 · {candidates.length}명</summary>
            <p>이전 버전의 가상 기록을 연결할 때만 사용합니다. 문진·차트 원문은 유지합니다.</p>
            {dirty && <p role="status">작성 중인 내용을 먼저 저장한 뒤 연동 대상을 지정해주세요. 새로고침은 저장된 기록만 확인합니다.</p>}
            <input aria-label="연동 미등록 고객 검색" placeholder="이름·전화번호 검색" value={query} onChange={(event) => setQuery(event.target.value)} />
            <button type="button" className="text-button" disabled={busy || dirty} onClick={() => setSelected(visible.map((customer) => customer.id))}>검색된 고객 모두 선택</button>
            <div className="workspace-sync-candidates">{visible.map((customer) => <label key={customer.id}><input type="checkbox" disabled={busy || dirty} checked={selected.includes(customer.id)} onChange={(event) => setSelected((ids) => event.target.checked ? [...ids, customer.id] : ids.filter((id) => id !== customer.id))} /><span>{customerIdentityLabel(customer)}</span></label>)}</div>
            <label className="workspace-sync-confirm"><input type="checkbox" disabled={busy || dirty} checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />선택한 기록은 모두 실제 고객정보가 아닌 테스트용 가상정보입니다.</label>
            <button type="button" className="primary-button" disabled={busy || dirty || !confirmed || !selected.length} onClick={enrol}>{selected.length}명 연동에 포함</button>
          </details>}
          {error && <p role="alert">{error}</p>}
          <SyncSupportDetails key={reviewSessionKey} sessionKey={reviewSessionKey} error={lastError} activity={activity} status={status} summary={summary}
            disabled={busy || activity?.running || !reviewEnabled}
            onCheckConnection={onCheckConnection ? checkConnection : undefined}
            onRetry={typeof onSync === "function" ? () => sync() : undefined} />
          </>}
        </div>
        {noticeOpen && <footer className="workspace-attention-actions"><button type="button" className="primary-button" onClick={() => { setNoticeOpen(false); setOpen(true); }}>지금 확인</button><button type="button" className="secondary-button" onClick={closeDialog}>나중에 검토하고 업무 시작</button></footer>}
      </section>
    </div>}
  </>;
}
