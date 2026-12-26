import { useEffect, useRef, useState } from "react";
import { normalizePinInput, getStaffAuthErrorMessage } from "./staffIdentityUi.js";
import { authorityErrorText } from "./StoreAuthorityPanel.jsx";
import "./managerPinRecovery.css";

const errors = {
  HQ_STAFF_ENROLLMENT_MANAGER_REQUIRED: "이 PC에 연결된 같은 매장관리자 계정으로 진행해 주세요.",
  HQ_STAFF_ENROLLMENT_TARGET_CHANGED: "직원 정보가 바뀌었습니다. 목록을 새로고침하고 다시 승인해 주세요.",
  HQ_STAFF_ENROLLMENT_ALREADY_READY: "이미 로그인 준비가 된 직원입니다. PIN을 잊었다면 로그인 화면의 관리자 승인형 복구를 이용해 주세요.",
  HQ_STAFF_ENROLLMENT_EXISTING_LINK: "기존 직원과 연결된 계정입니다. 기존 직원 연결 확인 또는 PIN 복구를 이용해 주세요.",
  HQ_STAFF_ENROLLMENT_INVALID: "승인한 관리자·연결 상태가 바뀌었습니다. 처음부터 다시 확인해 주세요.",
  HQ_STAFF_ENROLLMENT_EXPIRED: "5분의 승인 시간이 지났습니다. 관리자 승인을 다시 받아 주세요.",
  HQ_STAFF_ENROLLMENT_USED: "이미 처리되거나 취소된 승인입니다. PIN 준비 상태를 다시 확인해 주세요.",
};
const message = e => errors[e?.code] ?? authorityErrorText(e)
  ?? (["INVALID_PIN", "PIN_INVALID", "PIN_LOCKED"].includes(e?.code) ? getStaffAuthErrorMessage(e) : "결과를 확인하지 못했습니다. 연결을 확인하고 같은 요청을 다시 확인해 주세요.");

export function StaffPinEnrollment({ api, connection, storeId, accounts, disabled, onDirtyChange }) {
  const [opened, setOpened] = useState(false), [status, setStatus] = useState(null), [busy, setBusy] = useState(false);
  const [accountId, setAccountId] = useState(""), [managerPin, setManagerPin] = useState("");
  const [approval, setApproval] = useState(null), [newPin, setNewPin] = useState(""), [confirmation, setConfirmation] = useState("");
  const [attempt, setAttempt] = useState(null), [result, setResult] = useState(null), [error, setError] = useState("");
  const running = useRef(false), alive = useRef(true), focus = useRef(null);
  const candidates = accounts.filter(a => a.role === "therapist" && a.employmentState === "active" && !status?.readyAccountIds.includes(a.id));
  const target = candidates.find(a => a.id === accountId);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { onDirtyChange?.(opened || busy); return () => onDirtyChange?.(false); }, [opened, busy, onDirtyChange]);
  useEffect(() => { focus.current?.focus(); }, [opened, approval, result]);
  const send = (mode, request = {}) => api.enrollStaff({ connection, centralStoreId: storeId, mode, request });
  async function work(task) {
    if (running.current) return;
    running.current = true; setBusy(true); setError("");
    try { await task(); } catch (e) { if (alive.current) setError(message(e)); }
    finally { running.current = false; if (alive.current) setBusy(false); }
  }
  function finish(value) {
    setResult(value); setApproval(null); setAttempt(null); setNewPin(""); setConfirmation(""); setManagerPin("");
  }
  const begin = () => work(async () => {
    const next = await send("status"); if (!alive.current) return;
    setStatus(next); setOpened(true); setResult(null); setAccountId("");
  });
  function close() {
    void work(async () => {
      if (approval) {
        const value = await send("cancel", { approvalId: approval.approvalId, token: approval.token });
        if (!alive.current) return;
        if (value.completed) { finish(value); return; }
      }
      setOpened(false); setApproval(null); setAttempt(null); setManagerPin(""); setNewPin(""); setConfirmation("");
    });
  }
  return <section className="hq-directory-editor manager-pin-recovery" aria-label="새 직원 PIN 준비">
    <header><div><h3>새 직원 PIN 준비</h3><small>매장관리자 승인 → 직원이 자기 PIN 설정</small></div>
      {!opened ? <button className="secondary-button" disabled={disabled || busy} onClick={begin}>{busy ? "확인 중…" : "PIN 준비 상태 확인"}</button>
        : <button className="secondary-button" disabled={busy} onClick={close}>닫기</button>}</header>
    {opened && (result ? <div role="status"><h4>{result.staff.displayName} · 로그인 준비 완료</h4><p>평소 로그인 화면에서 직원을 선택하고 새 PIN을 입력하면 됩니다.</p>
      <p>휴대폰은 매장 PC에 연결한 상태에서 이 직원의 새 PIN으로 한 번 로그인해 주세요. 고객자료나 다른 직원의 PIN은 바꾸지 않았습니다.</p></div>
      : approval ? <form onSubmit={event => { event.preventDefault(); if (!attempt && (newPin.length !== 6 || newPin !== confirmation)) { setError("숫자 6자리를 두 칸에 같게 입력해 주세요."); return; }
        const request = attempt ?? { approvalId: approval.approvalId, token: approval.token, newPin }; setAttempt(request);
        void work(async () => { const value = await send("complete", request); if (alive.current) finish(value); }); }}>
        <h4>{approval.target.displayName} · 본인 PIN 설정</h4><p>직원이 직접 입력해 주세요. 관리자 PIN과는 별개입니다.</p>
        <label>새 PIN<input ref={focus} type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} disabled={busy || !!attempt} value={newPin} onChange={e => setNewPin(normalizePinInput(e.target.value))} /></label>
        <label>새 PIN 확인<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} disabled={busy || !!attempt} value={confirmation} onChange={e => setConfirmation(normalizePinInput(e.target.value))} /></label>
        <button type="submit" className="primary-button" disabled={busy || (!attempt && (newPin.length !== 6 || confirmation.length !== 6))}>{busy ? "확인 중…" : attempt ? "저장 결과 다시 확인" : "PIN 저장·사용 준비"}</button>
      </form> : <form onSubmit={event => { event.preventDefault(); if (!target || managerPin.length !== 6) return;
        const request = { accountId: target.id, expectedAccountRevision: target.revision, managerPin };
        void work(async () => { try { const value = await send("approve", request); if (alive.current) setApproval(value); }
          finally { request.managerPin = ""; if (alive.current) setManagerPin(""); } }); }}>
        <label>PIN을 준비할 새 직원<select ref={focus} value={accountId} disabled={busy} onChange={e => { setAccountId(e.target.value); setManagerPin(""); }}>
          <option value="">직원 선택</option>{candidates.map(a => <option key={a.id} value={a.id}>{a.displayName} · {a.loginName}</option>)}
        </select></label>
        {!candidates.length && <p>PIN을 준비할 새 직원이 없습니다. 기존 직원의 PIN 분실은 로그인 화면에서 복구해 주세요.</p>}
        <label>현재 로그인한 매장관리자 PIN<input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={managerPin} disabled={busy || !target} onChange={e => setManagerPin(normalizePinInput(e.target.value))} /></label>
        <button type="submit" className="primary-button" disabled={busy || !target || managerPin.length !== 6}>{busy ? "승인 확인 중…" : "이 직원의 첫 PIN 설정 승인"}</button>
      </form>)}
    {error && <p role="alert" className="staff-login-error">{error}</p>}
    {opened && <details><summary>중간에 닫았거나 연결이 끊겼다면</summary><p>PIN을 저장하기 전에는 로그인할 수 없습니다. 직원 계정은 지우지 않고, 다시 관리자 승인을 받아 같은 직원의 PIN 준비를 이어갑니다. 승인은 5분 뒤 만료됩니다.</p>
      <p>기존 직원·관리자 자신의 PIN은 이 메뉴로 변경하지 않습니다. 본사 계정과 매장 PC의 최초 연결은 먼저 완료해야 합니다.</p>
      {error && <button className="secondary-button" disabled={busy} onClick={() => { setOpened(false); setApproval(null); setAttempt(null); setManagerPin(""); setNewPin(""); setConfirmation(""); setError(""); }}>화면만 닫기</button>}</details>}
  </section>;
}
