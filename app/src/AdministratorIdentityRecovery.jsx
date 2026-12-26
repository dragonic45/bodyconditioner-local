import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { normalizePinInput } from "./staffIdentityUi.js";
import "./administratorIdentityRecovery.css";

const purposes = Object.freeze({
  link_identity: { title: "내 계정 본인확인 연결", button: "현재 계정에 본인확인 연결", target: "현재 로그인한 관리자 계정",
    intro: "지금 사용하는 계정의 소유를 확인하고 휴대전화 본인확인을 연결합니다.",
    impact: "현재 아이디·소속·권한과 PIN은 유지됩니다.", done: "현재 계정의 본인확인 연결을 확인했습니다." },
  find_login: { title: "아이디 찾기", button: "연결된 아이디 확인", target: "이 PC에 연결된 소속의 관리자 계정",
    intro: "휴대전화 본인확인과 미리 연결된 본인 계정만 확인합니다.",
    impact: "아이디를 확인해도 PIN이나 본사 연결 정보는 바뀌지 않습니다.", done: "본인확인에 연결된 아이디를 확인했습니다." },
  reset_local_pin: { title: "이 PC의 PIN 복구", button: "이 PC의 PIN 다시 설정", target: "선택한 기존 관리자 계정",
    intro: "선택한 관리자의 본인확인 연결을 확인한 뒤, 이 PC에서 사용할 새 PIN을 정합니다.",
    impact: "이 PC의 6자리 PIN만 바뀝니다. 본사 마스터 PIN과 본사 연결 정보는 유지됩니다.", done: "이 PC의 PIN 변경과 결과 전달을 확인했습니다." },
  reset_central_password: { title: "본사 연결 복구", button: "본사 연결 정보 다시 준비", target: "이 PC에서 사용하는 중앙 계정",
    intro: "기존 계정의 본인확인 연결을 확인한 뒤, 프로그램이 본사 연결 정보를 다시 준비합니다.",
    impact: "새 연결 정보는 이 Windows 사용자에게 안전하게 보관합니다. PIN은 바뀌지 않습니다.", done: "본사 연결 정보와 이 PC의 보호 보관을 확인했습니다." },
  reset_master_pin: { title: "본사 마스터 PIN 복구", button: "본사 마스터 PIN 다시 설정", target: "지정된 본사 마스터 계정",
    intro: "미리 본인확인을 연결한 본사 마스터가 공통 PIN을 다시 정합니다.",
    impact: "본사 앱과 매장 PC에 계정명으로 로그인할 때 쓰는 공통 PIN이 바뀝니다. 직원별 PIN은 유지됩니다.", done: "본사 마스터 PIN 변경을 확인했습니다." },
});

const actionNames = new Set(["status", "begin", "open-identity", "verify", "cancel", "complete", "resume"]);
const stateNames = new Set(["idle", "identity_pending", "identity_verified", "operation_pending", "local_pending", "ack_pending", "completed", "cancelled", "expired", "unavailable"]);
const text = value => typeof value === "string" && value.length <= 240 && !/[\u0000-\u001f]/u.test(value);
const sameRequest = (a, b) => !a || a === b;
function invalid() { throw { code: "ADMIN_IDENTITY_RESPONSE_INVALID" }; }

// Only the public PC projection enters React state. Provider subjects, identity
// results, credentials and transport references are not part of this view.
function publicSnapshot(value, purpose, requestId) {
  if (!value || value.purpose !== purpose || !sameRequest(requestId, value.requestId)
    || !(value.requestId === null || text(value.requestId) && value.requestId.length > 0)
    || !stateNames.has(value.state)
    || typeof value.available !== "boolean" || !Array.isArray(value.allowedActions)
    || value.allowedActions.some(action => !actionNames.has(action))
    || ![value.identity?.verified, value.operation?.completed, value.localPin?.applied, value.credential?.stored, value.ack?.confirmed].every(item => typeof item === "boolean")
    || value.identity.expiresAt != null && !(typeof value.identity.expiresAt === "number" && Number.isFinite(value.identity.expiresAt)
      || text(value.identity.expiresAt) && Number.isFinite(Date.parse(value.identity.expiresAt)))) invalid();
  const matches = value.matches ?? [];
  if (!Array.isArray(matches) || matches.length > 25 || matches.some(match => ![match.accountRef, match.loginName, match.displayName, match.scopeLabel].every(text))) invalid();
  return { requestId: value.requestId, purpose, state: value.state, available: value.available,
    allowedActions: [...value.allowedActions], identity: { verified: value.identity.verified, expiresAt: value.identity.expiresAt ?? null },
    operation: { completed: value.operation.completed }, localPin: { applied: value.localPin.applied }, credential: { stored: value.credential.stored }, ack: { confirmed: value.ack.confirmed },
    matches: matches.map(match => ({ accountRef: match.accountRef, loginName: match.loginName, displayName: match.displayName, scopeLabel: match.scopeLabel })) };
}

function fullyCompleted(snapshot) {
  if (snapshot?.state !== "completed" || snapshot.operation.completed !== true) return false;
  if (snapshot.purpose === "reset_local_pin") return snapshot.localPin.applied && snapshot.ack.confirmed;
  if (snapshot.purpose === "reset_central_password") return snapshot.credential.stored && snapshot.ack.confirmed;
  return true;
}
function errorMessage(error) {
  const code = error?.code ?? "";
  if (/UNLINKED|LINK_REQUIRED|OWNER|NOT_ELIGIBLE|SUBJECT|FORBIDDEN|ACCOUNT_REQUIRED/.test(code)) return "기존 계정과 본인확인의 연결을 확인하지 못했습니다. 아래의 기존 복구수단을 확인해 주세요.";
  if (/EXPIRED/.test(code)) return "본인확인 시간이 지났습니다. 같은 요청의 상태를 확인하고, 다시 준비할 수 있다는 안내가 있을 때 진행해 주세요.";
  if (/CHANGED|SUPERSEDED|SESSION/.test(code)) return "계정 또는 PC 연결이 바뀌었습니다. 창을 닫고 현재 계정에서 다시 확인해 주세요.";
  if (/UNAVAILABLE|CONFIG|NOT_READY|DISABLED/.test(code)) return "본인확인 또는 PC 연결 준비가 필요합니다. 기존 PIN 업무와 복구수단은 계속 사용할 수 있습니다.";
  return "처리 결과를 확인하지 못했습니다. 새 요청을 만들지 말고 같은 요청의 상태를 다시 확인해 주세요.";
}

export function AdministratorIdentityRecovery({ onAction, purpose, staffId, targetLabel, triggerLabel, scopeKey = "", disabled = false,
  onOpen, onClose, onDirtyChange, onCompleted }) {
  const [opened, setOpened] = useState(null), trigger = useRef(null), dirty = useRef(onDirtyChange);
  dirty.current = onDirtyChange;
  const boundary = JSON.stringify([scopeKey, purpose, staffId ?? null]), open = opened === boundary && !disabled;
  useEffect(() => { dirty.current?.(open); return () => dirty.current?.(false); }, [open]);
  useEffect(() => { setOpened(null); }, [boundary, disabled]);
  if (!purposes[purpose] || typeof onAction !== "function") return null;
  const close = () => { setOpened(null); onClose?.(); queueMicrotask(() => { if (trigger.current?.isConnected) trigger.current.focus(); }); };
  return <div className="administrator-identity-entry">
    <button ref={trigger} type="button" className="secondary-button" disabled={disabled} onClick={() => { onOpen?.(); setOpened(boundary); }}>
      {triggerLabel ?? purposes[purpose].title}
    </button>
    {open && createPortal(<AdministratorIdentityRecoveryDialog key={boundary} onAction={onAction} purpose={purpose} staffId={staffId}
      targetLabel={targetLabel} scopeKey={boundary} onClose={close} onCompleted={onCompleted} />, document.body)}
  </div>;
}

export function AdministratorIdentityRecoveryDialog({ onAction, purpose, staffId, targetLabel, scopeKey = "", onClose, onCompleted }) {
  const meta = purposes[purpose], titleId = useId(), dialog = useRef(null), heading = useRef(null);
  const [snapshot, setSnapshot] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [notice, setNotice] = useState(""), [uncertain, setUncertain] = useState(false);
  const [pin, setPin] = useState(""), [confirmation, setConfirmation] = useState("");
  const mounted = useRef(false), operation = useRef(null), currentRequest = useRef(null), uncertainBegin = useRef(false), callback = useRef(onAction), completed = useRef(onCompleted);
  callback.current = onAction; completed.current = onCompleted;
  const boundary = JSON.stringify([scopeKey, purpose, staffId ?? null]), identity = useRef(null), lastComplete = useRef(null);
  if (identity.current?.key !== boundary) identity.current = { key: boundary };

  async function run(action, fields = {}) {
    if (operation.current) return;
    const token = {}, captured = identity.current, requestId = action === "status" && uncertainBegin.current ? null : currentRequest.current;
    const input = { action, purpose, ...(staffId ? { staffId } : {}), ...(requestId ? { requestId } : {}), ...fields };
    operation.current = token; setBusy(true); setError(""); setNotice("");
    if (action === "complete") { setPin(""); setConfirmation(""); setUncertain(true); }
    const current = () => mounted.current && identity.current === captured && operation.current === token;
    try {
      const result = await callback.current(input);
      if (!current()) return;
      const explicitRestart = action === "begin" && ["expired", "cancelled", "completed"].includes(snapshot?.state);
      const next = publicSnapshot(result, purpose, explicitRestart ? null : requestId);
      currentRequest.current = next.requestId; uncertainBegin.current = false; setSnapshot(next); setUncertain(false);
      if (action === "open-identity") setNotice("본인확인 창에서 안내에 따라 진행한 뒤, 이 화면에서 결과를 확인해 주세요.");
      if (fullyCompleted(next) && lastComplete.current !== next.requestId) { lastComplete.current = next.requestId; completed.current?.(next); }
    } catch (failure) {
      if (!current()) return;
      setError(errorMessage(failure));
      if (action === "begin") uncertainBegin.current = true;
      if (["begin", "complete", "resume", "cancel"].includes(action) || failure?.code === "ADMIN_IDENTITY_RESPONSE_INVALID") setUncertain(true);
    } finally {
      if (input.newPin) input.newPin = "";
      if (operation.current === token) { operation.current = null; if (mounted.current) setBusy(false); }
    }
  }
  useEffect(() => {
    mounted.current = true; const node = dialog.current;
    node.showModal(); heading.current?.focus(); void run("status");
    return () => { mounted.current = false; operation.current = null; if (node.open) node.close(); };
  }, []);
  useEffect(() => { if (snapshot) heading.current?.focus({ preventScroll: true }); }, [snapshot?.requestId, snapshot?.state]);
  if (!meta) return null;
  const done = fullyCompleted(snapshot), allowed = action => !busy && !uncertain && snapshot?.available === true && snapshot.allowedActions.includes(action);
  const needsPin = ["reset_local_pin", "reset_master_pin"].includes(purpose), canComplete = allowed("complete") && snapshot?.operation.completed !== true;
  const pinName = purpose === "reset_master_pin" ? "새 본사 마스터 PIN" : "이 PC의 새 PIN";
  const closeText = done || snapshot?.localPin.applied ? "닫고 돌아가기" : "닫기";
  const statusRows = snapshot ? [["휴대전화 본인확인", snapshot.identity.verified, "확인됨"], [purpose === "link_identity" ? "기존 계정 연결" : "요청 처리", snapshot.operation.completed, "완료"],
    ...(purpose === "reset_local_pin" ? [["이 PC의 PIN", snapshot.localPin.applied, "적용됨"], ["중앙 결과 전달", snapshot.ack.confirmed, "전달 확인됨"]] : []),
    ...(purpose === "reset_central_password" ? [["이 PC의 보호 보관", snapshot.credential.stored, "보관됨"], ["중앙 결과 전달", snapshot.ack.confirmed, "전달 확인됨"]] : [])] : [];
  return <dialog ref={dialog} className="administrator-identity-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose?.(); }}>
    <section className="administrator-identity-content" aria-busy={busy}>
      <header className="administrator-identity-header"><div><span className="eyebrow">관리자 계정 · 본인확인</span><h2 id={titleId} ref={heading} tabIndex={-1}>{meta.title}</h2></div>
        <button type="button" className="secondary-button compact" onClick={onClose}>{closeText}</button></header>
      <p>{meta.intro}</p>
      <div className="administrator-identity-target"><strong>{targetLabel || meta.target}</strong><span>{meta.impact}</span></div>
      {snapshot && <dl className="administrator-identity-progress" aria-label="본인확인과 처리 상태">{statusRows.map(([label, confirmed, labelDone]) => <div key={label}><dt>{label}</dt><dd className={confirmed ? "is-confirmed" : ""}>{confirmed ? labelDone : snapshot.state === "idle" ? "준비 전" : "확인 필요"}</dd></div>)}</dl>}
      {done && <p role="status" className="administrator-identity-notice is-complete">{meta.done}</p>}
      {purpose === "find_login" && done && <div aria-label="확인된 본인 아이디">{snapshot.matches.length ? snapshot.matches.map(match => <div className="administrator-identity-match" key={match.accountRef}>
        <span>{match.scopeLabel} · {match.displayName}</span><strong>{match.loginName}</strong></div>) : <p>현재 확인한 소속에서 미리 연결된 본인 계정을 찾지 못했습니다. 기존 도움 경로에서 계정 소유를 먼저 확인해 주세요.</p>}</div>}
      {!done && snapshot?.available === false && <p className="administrator-identity-notice">현재 계정에서 본인확인 준비를 사용할 수 없습니다. 기존 복구수단을 확인해 주세요.</p>}
      {!done && snapshot?.localPin.applied && <p className="administrator-identity-notice">이 PC의 PIN은 바뀌었습니다. 새 PIN으로 로그인할 수 있으며, 중앙 결과 전달은 같은 요청으로 확인합니다.</p>}
      {!done && snapshot?.operation.completed && purpose === "reset_central_password" && <p className="administrator-identity-notice">중앙 연결 정보는 바뀌었습니다. 이 PC의 보호 보관과 결과 전달을 같은 요청으로 확인해 주세요.</p>}
      {snapshot?.state === "expired" && <p className="administrator-identity-notice">본인확인 시간이 지났습니다. 현재 요청의 상태를 확인하고 다시 준비할 수 있다는 안내가 있을 때 진행해 주세요.</p>}
      {snapshot?.state === "cancelled" && <p className="administrator-identity-notice">이 요청의 취소를 확인했습니다.</p>}
      {(uncertain || snapshot?.state === "operation_pending") && <p className="administrator-identity-notice">진행 중인 요청의 결과부터 확인합니다. 새 본인확인이나 자격 변경을 자동으로 반복하지 않습니다.</p>}
      {canComplete && needsPin && <form className="administrator-identity-pin" onSubmit={event => { event.preventDefault(); if (/^\d{6}$/.test(pin) && pin === confirmation) void run("complete", { confirmed: true, newPin: pin }); }}>
        <label>{pinName}<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={pin} onChange={event => setPin(normalizePinInput(event.target.value))} /></label>
        <label>새 PIN 다시 입력<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={confirmation} onChange={event => setConfirmation(normalizePinInput(event.target.value))} /></label>
        {pin.length === 6 && confirmation.length === 6 && pin !== confirmation && <p role="alert">같은 PIN 6자리를 두 번 입력해 주세요.</p>}
        <div className="administrator-identity-actions"><button type="submit" className="primary-button" disabled={!/^\d{6}$/.test(pin) || pin !== confirmation}>{meta.button}</button></div>
      </form>}
      <div className="administrator-identity-actions">
        {allowed("begin") && <button type="button" className="primary-button" onClick={() => run("begin", { confirmed: true })}>{snapshot.requestId ? "휴대전화 본인확인 다시 준비" : "휴대전화 본인확인 준비"}</button>}
        {allowed("open-identity") && <button type="button" className="primary-button" onClick={() => run("open-identity")}>휴대전화 본인확인 열기</button>}
        {allowed("verify") && <button type="button" className="secondary-button" onClick={() => run("verify")}>본인확인 결과 확인</button>}
        {canComplete && !needsPin && <button type="button" className="primary-button" onClick={() => run("complete", { confirmed: true })}>{meta.button}</button>}
        {allowed("resume") && <button type="button" className="primary-button" onClick={() => run("resume", { confirmed: true })}>같은 요청으로 이어 준비</button>}
        {!done && <button type="button" className="secondary-button" disabled={busy} onClick={() => run("status")}>{uncertain ? "같은 요청 결과 확인" : "요청 상태 확인"}</button>}
        {allowed("cancel") && <button type="button" className="secondary-button" onClick={() => run("cancel", { confirmed: true })}>진행 요청 취소</button>}
      </div>
      <div role="status" aria-live="polite">{busy ? "확인하고 있습니다…" : notice}</div>
      {error && <p role="alert" className="administrator-identity-error">{error}</p>}
      <details className="administrator-identity-help"><summary>본인확인을 사용할 수 없나요?</summary><p>본인 연결 전에 계정 정보를 잊었거나 확인이 어려우면 기존 이메일 복구·본사 도움·승인된 비상 복구를 이용해 주세요. 일반 관리사의 PIN은 매장관리자가 관리합니다.</p>
        <p>창을 닫아도 이미 접수된 요청을 자동으로 취소하지 않습니다. 다시 열어 같은 요청의 상태를 확인할 수 있습니다.</p></details>
    </section>
  </dialog>;
}
