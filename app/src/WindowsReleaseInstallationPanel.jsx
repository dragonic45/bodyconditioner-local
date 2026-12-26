import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { canPrepareWindowsInstallation, createWindowsReleaseInstallationWorkflow, windowsInstallationPending, windowsInstallationMessage } from "./windowsReleaseInstallationWorkflow.js";
import { PayrollBasisEvidence } from "./PayrollBasisEvidence.jsx";

const date = value => value ? new Date(value).toLocaleString("ko-KR") : "미확인";
export function windowsInstallationStateLabel(status) {
  if (!status) return "아직 설치 결과를 조회하지 않았습니다.";
  if (!status.latest) return "이 파일로 설치를 시작한 기록이 없습니다.";
  const result = status.latest.result;
  if (!result) return "설치 준비 기록은 있으나 실행 결과는 미확인입니다.";
  return ({ preparing: "설치 준비 중 · 실행 여부는 아직 미확인", not_started: "설치를 시작하지 못함",
    parent_wait: "정상 종료 대기 · 아직 설치 전", installing: "설치 진행 중", installed_verified: "설치된 파일 확인 · 다시 열기 전",
    restart_requested: "설치된 파일 확인 · 다시 열기 요청됨", startup_verified: "새 프로그램의 기본 준비 확인", failed: "설치 과정 실패 · 아래 내용 확인 필요", unknown: "설치 결과 미확인" })[result.state];
}

export function WindowsInstallationConfirmation({ state, actions, headingRef }) {
  const ref = useRef(null), title = useId(), evidence = state.confirmation.evidence;
  useEffect(() => {
    const previous = document.activeElement, dialog = ref.current;
    dialog.showModal();
    return () => { dialog.close(); if (previous?.isConnected && !previous.disabled) previous.focus(); else headingRef?.current?.focus(); };
  }, []);
  return <dialog ref={ref} className="release-transfer-modal" aria-labelledby={title} aria-busy={state.busy}
    onCancel={event => { event.preventDefault(); if (!state.busy) actions.cancel(); }}>
    <header><h4 id={title}>저장한 뒤 이 PC를 업데이트합니다</h4><button type="button" disabled={state.busy} onClick={() => actions.cancel()} aria-label="설치 확인 창 닫기">닫기</button></header>
    <div className="release-transfer-stack">
      <dl className="release-transfer-facts"><div><dt>설치할 프로그램</dt><dd>바디컨디셔너 매장용 · Windows</dd></div><div><dt>설치할 버전</dt><dd>{evidence.product.version}</dd></div><div className="is-full"><dt>이 PC에서 받은 파일</dt><dd>{evidence.installerFile.path}</dd></div></dl>
      <p>열린 창의 작업을 저장한 뒤 아래 버튼을 눌러주세요. 프로그램이 정상 종료되고, 확인한 파일로 설치한 다음 다시 열기를 요청합니다.</p>
      <PayrollBasisEvidence verification={evidence.payrollBasisVerification} version={evidence.product.version} />
      <p className="release-transfer-note">업데이트 중에는 이 PC와 연결된 휴대폰의 매장 연결이 잠시 중단됩니다. 미저장 내용이나 진행 중인 작업이 있으면 설치 준비를 멈춥니다. 휴대폰의 미전송 기록은 그대로 유지합니다.</p>
      <p className="release-transfer-help">설치 직전에 현재 권한·파일 출처·자료 형식을 다시 확인합니다. 기존 자료를 지우거나 과거 복구 사본으로 덮어쓰지 않습니다.</p>
      {state.error && <p className="release-transfer-message is-error" role="alert">{state.error}</p>}
      <div className="release-transfer-actions"><button type="button" className="is-primary" disabled={state.busy} onClick={() => actions.confirm()}>저장 확인 · 정상 종료 후 설치</button><button type="button" disabled={state.busy} onClick={() => actions.cancel()}>나중에</button></div>
    </div>
  </dialog>;
}

export function WindowsReleaseInstallationView({ state, actions, disabled = false, titleId = "windows-installation-title", headingRef }) {
  const result = state.status?.latest?.result;
  return <section className="release-transfer-recheck" aria-labelledby={titleId} aria-busy={state.busy || state.handingOff}>
    <h5 id={titleId} ref={headingRef} tabIndex={-1}>이 PC 업데이트</h5>
    <div className="release-transfer-stack" aria-live="polite"><p><strong>{windowsInstallationStateLabel(state.status)}</strong></p>
      {state.status?.latest && <p className="release-transfer-help">버전 {state.status.latest.version} · {date(result?.updatedAt ?? state.status.latest.preparedAt)} 기록</p>}
      {state.loaded && !state.statusFresh && !state.handingOff && <p>현재 결과를 확인하지 못했습니다. 위 기록이 있다면 이전 확인 내용이며, 완료로 판단하지 않습니다.</p>}
      {result?.state === "not_started" && <p>안내된 내용을 확인한 뒤 설치 내용을 다시 열 수 있습니다. 자동으로 다시 실행하지 않습니다.</p>}
      {result && !state.error && !state.uncertain && ["failed", "unknown", "not_started"].includes(result.state) && <p>{windowsInstallationMessage(result.code)}</p>}
      {state.recoveryState === "pending" && <p>업무 연결 복구는 아직 확인되지 않았습니다. 프로그램의 연결 상태를 확인해주세요. 설치가 시작되지 않았다는 기록만으로 업무 연결이 복구됐다고 판단하지 않습니다.</p>}
      {result?.state === "restart_requested" && <p>{/^INSTALL_STARTUP_/u.test(result.code ?? "") ? windowsInstallationMessage(result.code) : "새 프로그램의 기본 준비는 아직 미확인입니다."} 실제 업무 사용 확인은 별도이며, 이 기록만으로 제보를 해결 완료로 바꾸지 않습니다.</p>}
      {result?.state === "startup_verified" && <p>새 프로그램이 기존 저장 위치와 자료 형식으로 기본 준비를 마친 것을 확인했습니다. 로그인·실제 업무·휴대폰 동기화 확인은 별도이며, 제보를 자동으로 해결 완료 처리하지 않습니다.</p>}
      {state.uncertain && !state.error && <p>응답이 끊겨 실행 여부가 불분명합니다. 같은 설치 결과부터 확인해주세요.</p>}
    </div>
    {state.error && <p className="release-transfer-message is-warning" role="alert">{state.error}</p>}
    {state.notice && <p className="release-transfer-message" role="status">{state.notice}</p>}
    <div className="release-transfer-actions"><button type="button" className="is-primary" disabled={disabled || !canPrepareWindowsInstallation(state) || !!state.confirmation} onClick={() => actions.prepare()}>설치 내용 확인</button>
      <button type="button" disabled={disabled || state.busy || state.handingOff || !!state.confirmation} onClick={() => actions.inspect()}>같은 설치 결과 확인</button></div>
    <p className="release-transfer-help">설치 내용을 열거나 결과를 조회하는 것만으로 프로그램을 종료하거나 설치하지 않습니다.</p>
    {state.confirmation && <WindowsInstallationConfirmation state={state} actions={actions} headingRef={headingRef} />}
  </section>;
}

export function WindowsReleaseInstallationPanel({ api, context, disabled = false, onPendingChange }) {
  const refs = useRef({ api, context, onPendingChange }), title = useId(), heading = useRef(null);
  refs.current = { api, context, onPendingChange };
  const [controller] = useState(() => createWindowsReleaseInstallationWorkflow({ getApi: () => refs.current.api,
    getContext: () => refs.current.context, beforeHandoff: () => flushSync(() => refs.current.onPendingChange?.(false)) }));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => { void controller.load(); return () => { controller.dispose(); refs.current.onPendingChange?.(false); }; }, [controller]);
  useEffect(() => { refs.current.onPendingChange?.(windowsInstallationPending(state)); }, [state.busy, state.confirmation, state.handingOff]);
  return <WindowsReleaseInstallationView state={state} actions={controller} disabled={disabled} headingRef={heading} titleId={title} />;
}
