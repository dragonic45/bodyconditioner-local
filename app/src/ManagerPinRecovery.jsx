import { useEffect, useRef, useState } from "react";
import { getStaffAuthErrorMessage, normalizePinInput } from "./staffIdentityUi.js";
import "./managerPinRecovery.css";

const terminalCodes = new Set(["PIN_RECOVERY_INVALID", "PIN_RECOVERY_CHANGED", "PIN_RECOVERY_EXPIRED", "PIN_RECOVERY_FORBIDDEN", "PIN_RECOVERY_PC_REQUIRED", "PIN_RECOVERY_USED"]);
function message(error) {
  const messages = {
    PIN_RECOVERY_INVALID: "복구 승인을 다시 확인해 주세요.",
    PIN_RECOVERY_CHANGED: "직원 정보가 바뀌었습니다. 다시 관리자 승인을 받아 주세요.",
    PIN_RECOVERY_EXPIRED: "5분의 승인 시간이 지났습니다. 다시 승인해 주세요.",
    PIN_RECOVERY_FORBIDDEN: "같은 매장의 관리자가 일반 직원의 복구를 승인할 수 있습니다.",
    PIN_RECOVERY_PC_REQUIRED: "등록된 매장 PC에서 진행해 주세요.",
    PIN_RECOVERY_USED: "이미 처리되거나 취소된 승인입니다. 로그인 화면에서 먼저 확인해 주세요.",
  };
  if (messages[error?.code]) return messages[error.code];
  if (["INVALID_PIN", "PIN_INVALID", "PIN_LOCKED"].includes(error?.code)) return getStaffAuthErrorMessage(error);
  return "처리 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해 주세요.";
}

export function ManagerPinRecovery({ target, staffMembers, onAction, onClose, onCompleted }) {
  const managers = staffMembers.filter(staff => ["director", "hq"].includes(staff.role)
    && (staff.employmentState ?? "active") === "active" && staff.storeId === target.storeId);
  const [actorId, setActorId] = useState(managers[0]?.id ?? "");
  const [managerPin, setManagerPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [approval, setApproval] = useState(null);
  const [attempt, setAttempt] = useState(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const firstInput = useRef(null);
  useEffect(() => { firstInput.current?.focus(); }, [approval, done]);

  function finished(result) {
    setApproval(null); setAttempt(null); setNewPin(""); setConfirmation(""); setDone(true);
    // A roster refresh failure must not turn an applied reset into a failure.
    void Promise.resolve().then(() => onCompleted?.(result)).catch(() => {});
  }
  async function approve(event) {
    event.preventDefault();
    if (busy || managerPin.length !== 6 || !actorId) return;
    setBusy(true); setError("");
    try {
      const result = await onAction("approve", { actorStaffId: actorId, targetStaffId: target.id, managerPin });
      setApproval(result); setAttempt(null);
    } catch (failure) { setError(message(failure)); }
    finally { setManagerPin(""); setBusy(false); }
  }
  async function complete(event) {
    event.preventDefault();
    if (busy || !approval) return;
    if (!attempt && (newPin.length !== 6 || newPin !== confirmation)) {
      setError("새 PIN 숫자 6자리를 두 칸에 같게 입력해 주세요."); return;
    }
    const request = attempt ?? { approvalId: approval.approvalId, token: approval.token, newPin };
    setAttempt(request); setBusy(true); setError("");
    try { finished(await onAction("complete", request)); }
    catch (failure) {
      setError(message(failure));
      if (terminalCodes.has(failure?.code)) {
        setApproval(null); setAttempt(null); setNewPin(""); setConfirmation("");
      }
    } finally { setBusy(false); }
  }
  async function close() {
    if (busy) return;
    if (!approval) { onClose(); return; }
    setBusy(true); setError("");
    try {
      const result = await onAction("cancel", { approvalId: approval.approvalId, token: approval.token });
      if (result.state === "completed") finished(result);
      else onClose();
    } catch (failure) { setError(`${message(failure)} 화면만 닫아도 남은 승인은 5분 뒤 만료됩니다.`); }
    finally { setBusy(false); }
  }

  return <section className="manager-pin-recovery" aria-labelledby="pin-recovery-title">
    <header><div><span className="eyebrow">직원 PIN 복구</span><h2 id="pin-recovery-title">{target.name ?? target.displayName}</h2></div>
      <button type="button" className="secondary-button compact" disabled={busy} onClick={close}>로그인으로</button></header>
    {done ? <div role="status"><h3>새 PIN을 저장했습니다</h3><p>직원과 기존 기록은 그대로입니다. 새 PIN으로 로그인해 주세요.</p>
      <p>휴대폰은 매장 PC에 연결한 상태에서 새 PIN으로 다시 사용 준비가 필요할 수 있습니다. 미전송 기록은 지우지 마세요.</p>
      <button type="button" className="primary-button" onClick={onClose}>로그인 화면으로</button></div>
      : approval ? <form onSubmit={complete}>
        <p className="pin-recovery-step">2 / 2 · 직원이 새 PIN 정하기</p>
        <p>관리자 승인이 완료됐습니다. 직원이 직접 입력해 주세요.</p>
        <label>새 PIN<input ref={firstInput} type="password" inputMode="numeric" autoComplete="new-password" maxLength={6}
          value={newPin} onChange={event => setNewPin(normalizePinInput(event.target.value))} disabled={busy || !!attempt} /></label>
        <label>새 PIN 확인<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6}
          value={confirmation} onChange={event => setConfirmation(normalizePinInput(event.target.value))} disabled={busy || !!attempt} /></label>
        {attempt && !busy && <p>결과가 확인될 때까지 입력을 유지합니다. 아래 버튼은 같은 저장 요청만 다시 확인합니다.</p>}
        <button type="submit" className="primary-button" disabled={busy || (!attempt && (newPin.length !== 6 || confirmation.length !== 6))}>
          {busy ? "확인 중…" : attempt ? "저장 결과 다시 확인" : "새 PIN 저장"}</button>
      </form> : <form onSubmit={approve}>
        <p className="pin-recovery-step">1 / 2 · 매장관리자 승인</p>
        <p>매장관리자가 이 PC에서 승인한 뒤, 직원이 새 PIN을 정합니다.</p>
        <label>승인할 관리자<select ref={firstInput} value={actorId} disabled={busy} onChange={event => { setActorId(event.target.value); setManagerPin(""); }}>
          {managers.map(staff => <option key={staff.id} value={staff.id}>{staff.name ?? staff.displayName}</option>)}
        </select></label>
        {!managers.length && <p role="alert">승인 가능한 매장관리자가 없습니다. 매장 PC의 직원 등록 상태를 확인해 주세요.</p>}
        <label>관리자 PIN<input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={managerPin}
          onChange={event => setManagerPin(normalizePinInput(event.target.value))} disabled={busy} /></label>
        <button type="submit" className="primary-button" disabled={busy || !managers.some(staff => staff.id === actorId) || managerPin.length !== 6}>
          {busy ? "승인 확인 중…" : "이 직원의 PIN 재설정 승인"}</button>
      </form>}
    {error && <div role="alert" className="staff-login-error">{error}
      {approval && <button type="button" className="secondary-button compact" disabled={busy} onClick={onClose}>화면만 닫기</button>}</div>}
    {!done && <details><summary>복구 안내</summary><p>승인은 5분 동안 이 PC·이 직원에 한 번만 사용할 수 있습니다. 관리자의 로그인으로 바뀌지 않으며, 계정이나 작성 이력은 삭제하지 않습니다.</p>
      <p>이 화면은 관리사 PIN을 매장 안에서 재설정하는 곳입니다.</p></details>}
  </section>;
}
