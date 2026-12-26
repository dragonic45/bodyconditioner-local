import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createAndroidReleaseTargetsWorkflow } from "./androidReleaseTargetsWorkflow.js";

function TargetConfirmation({ state, actions }) {
  const dialog = useRef(null), title = useId(), withdrawal = state.confirmation.action === "withdraw";
  useEffect(() => { const previous = document.activeElement; dialog.current.showModal();
    return () => { dialog.current?.close(); if (previous?.isConnected) previous.focus(); }; }, []);
  return <dialog ref={dialog} className="release-transfer-modal" aria-labelledby={title} onCancel={event => { event.preventDefault(); actions.cancel(); }}>
    <header><h4 id={title}>{withdrawal ? "이 시험 버전의 안내를 중단할까요?" : "선택한 기기에 이 시험 버전을 안내합니다"}</h4><button type="button" disabled={state.busy || state.uncertain} onClick={actions.cancel}>닫기</button></header>
    <div className="release-transfer-stack">
      {!withdrawal && <ul>{state.status.devices.filter(device => state.confirmation.deviceIds.includes(device.deviceId)).map(device => <li key={device.deviceId}>{device.displayName} · {device.deviceSummary}</li>)}</ul>}
      <p>{withdrawal ? "아직 실행하지 않은 새 받기·설치가 중단됩니다. 이미 끝난 설치를 되돌리거나 기록을 삭제하지 않습니다." : "휴대폰·태블릿의 설정 → 기기 연결·설치에서 확인할 수 있습니다. 사용자가 직접 받기와 Android 설치 승인을 진행합니다."}</p>
      {!withdrawal && state.status.offer?.active && <p>현재 안내하던 시험 버전과 대상 목록은 이 선택으로 바뀝니다.</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.uncertain && !state.busy ? <><p>응답을 확인하지 못했습니다. 같은 요청을 다시 보내기 전에 현재 보관 상태부터 확인해주세요.</p><button type="button" onClick={actions.load}>현재 선택 상태 확인</button></> :
        <div className="release-transfer-actions"><button type="button" className="is-primary" disabled={state.busy} onClick={actions.confirm}>{withdrawal ? "안내 중단" : "선택한 기기에 안내"}</button><button type="button" disabled={state.busy} onClick={actions.cancel}>나중에</button></div>}
    </div>
  </dialog>;
}

export function AndroidReleaseTargetsView({ state, actions, disabled = false }) {
  const locked = disabled || state.busy || !state.fresh || !!state.confirmation || state.uncertain;
  return <section className="release-transfer-recheck" aria-label="Android 시험 버전 대상 선택" aria-busy={state.busy}>
    <h5>시험 버전을 안내할 기기</h5>
    <p>이 매장에 등록된 Android 기기를 선택합니다. 안내 후에도 설치는 각 기기의 사용자가 직접 승인합니다.</p>
    <div aria-live="polite">{state.error && <p role="alert" className="release-transfer-message is-warning">{state.error}</p>}{state.notice && <p role="status">{state.notice}</p>}
      {!state.loaded && <p>현재 기기 등록과 안내 상태를 확인하고 있습니다.</p>}
      {state.loaded && !state.fresh && <p>아래 내용은 이전 확인 결과입니다. 현재 상태를 다시 확인해주세요.</p>}
      {state.fresh && !state.status?.devices.length && <p>현재 등록된 Android 기기가 없습니다. 기존 기기 연결에서 휴대폰·태블릿을 등록한 뒤 확인해주세요.</p>}
    </div>
    <fieldset disabled={locked}><legend>등록된 휴대폰·태블릿</legend>
      {state.status?.devices.map(device => <label key={device.deviceId} className="android-trial-target"><input type="checkbox" checked={state.selected.includes(device.deviceId)} onChange={event => actions.change(device.deviceId, event.target.checked)} /><span>{device.displayName}<small>기기 {device.deviceSummary}</small></span></label>)}
    </fieldset>
    <div className="release-transfer-actions"><button type="button" className="is-primary" disabled={locked || !state.selected.length} onClick={actions.review}>선택한 기기 확인</button><button type="button" disabled={disabled || state.busy || !!state.confirmation} onClick={actions.load}>현재 상태 다시 확인</button>
      {state.currentOffer && <button type="button" disabled={locked} onClick={actions.reviewWithdrawal}>이 시험 버전 안내 중단</button>}</div>
    <p className="release-transfer-help">선택한 기기에만 안내합니다. 저장된 차트와 아직 전송하지 않은 기록은 유지됩니다.</p>
    {state.confirmation && <TargetConfirmation state={state} actions={actions} />}
  </section>;
}

export function AndroidReleaseTargetsPanel({ api, context, disabled, onPendingChange }) {
  const refs = useRef({ api, context, onPendingChange }); refs.current = { api, context, onPendingChange };
  const [controller] = useState(() => createAndroidReleaseTargetsWorkflow({ getApi: () => refs.current.api, getContext: () => refs.current.context }));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => { void controller.load(); const reset = () => controller.reset(); window.addEventListener("bc-business-identity-changed", reset);
    return () => { controller.dispose(); window.removeEventListener("bc-business-identity-changed", reset); refs.current.onPendingChange?.(false); }; }, [controller]);
  useEffect(() => { refs.current.onPendingChange?.(state.busy || state.dirty || !!state.confirmation || state.uncertain); }, [state.busy, state.dirty, state.confirmation, state.uncertain]);
  return <AndroidReleaseTargetsView state={{ ...state, currentOffer: state.status?.offer?.active && state.status.offer.jobId === context.jobId }} actions={controller} disabled={disabled} />;
}
