import { useEffect, useId, useRef, useState } from "react";
import { normalizePinInput } from "./staffIdentityUi.js";
import "./managerPinRecovery.css";

export const directorRecoveryError = error => ({
  HQ_PIN_RECOVERY_LINK_REQUIRED: "먼저 본사 계정과 이 매장 PC의 직원 연결이 완료되어야 합니다. 기존 PIN 로그인은 그대로 사용할 수 있습니다.",
  HQ_PIN_RECOVERY_CONNECTION_REQUIRED: "중앙 서버에 연결할 수 없습니다. 인터넷과 서버 연결을 확인한 뒤 다시 시도해 주세요.",
  HQ_PIN_RECOVERY_CHANGED: "계정·기기 또는 복구 정보가 바뀌었습니다. 요청을 취소한 뒤 새로 시작해 주세요.",
  HQ_PIN_RECOVERY_EXPIRED: "복구 시간이 지났습니다. 새로 시작해 주세요.",
  HQ_PIN_RECOVERY_FORBIDDEN: "현재 매장관리자 권한과 등록된 매장 PC를 확인해 주세요.",
  HQ_PIN_RECOVERY_NOT_APPROVED: "아직 새 PIN을 저장할 수 없습니다. 복구 상태를 다시 확인해 주세요.",
  HQ_PIN_RECOVERY_PENDING: "이미 진행 중인 요청이 있습니다. 기존 요청의 상태부터 확인해 주세요.",
  HQ_PIN_RECOVERY_USED: "이미 처리되거나 변경된 요청입니다. 상태를 다시 확인해 주세요.",
  HQ_PIN_RECOVERY_NOT_FOUND: "복구 요청을 찾지 못했습니다. 새로 시작해 주세요.",
  HQ_PIN_RECOVERY_UNAVAILABLE: "등록된 원본 매장 PC에서 서버 연결을 확인해 주세요.",
  HQ_RECOVERY_EMAIL_UNAVAILABLE: "이메일 복구 서비스가 아직 연결되지 않았습니다. 아래의 본사 도움 안내를 확인해 주세요.",
  HQ_RECOVERY_EMAIL_REQUIRED: "미리 확인한 복구 이메일이 없습니다. 아래의 본사 도움 안내를 확인해 주세요.",
  HQ_RECOVERY_EMAIL_TRY_LATER: "발송 간격 또는 횟수 제한에 도달했습니다. 잠시 뒤 다시 시도해 주세요.",
  HQ_RECOVERY_EMAIL_DAILY_LIMIT: "오늘의 메일 발송 한도에 도달했습니다. 한국 시간 다음 오전 9시 이후 다시 시도하거나 아래의 본사 도움 안내를 확인해 주세요.",
  HQ_RECOVERY_EMAIL_MONTHLY_LIMIT: "최근 31일의 메일 발송 한도에 도달했습니다. 시간이 지나 이전 발송분이 한도에서 빠지면 다시 시도하거나 아래의 본사 도움 안내를 확인해 주세요.",
  HQ_RECOVERY_EMAIL_DELIVERY_FAILED: "인증번호 발송을 확인하지 못했습니다. 잠시 뒤 상태를 확인하거나 다시 받아 주세요.",
  HQ_RECOVERY_EMAIL_CODE_INVALID: "인증번호가 맞지 않습니다. 가장 최근에 받은 번호를 확인해 주세요.",
  HQ_RECOVERY_EMAIL_EXPIRED: "인증 시간이 지났거나 입력 횟수를 초과했습니다. 인증번호를 다시 받아 주세요.",
  HQ_RECOVERY_EMAIL_CHANGED: "이전 인증번호를 사용할 수 없습니다. 상태를 확인한 뒤 새 번호를 받아 주세요.",
  HQ_CONNECTION_RESTART_REQUIRED: "새 서버 연결 파일이 등록됐습니다. 작성 내용을 저장한 뒤 프로그램을 전체 종료하고 다시 열어 주세요.",
})[error?.code] ?? "결과를 확인하지 못했습니다. 같은 요청의 상태를 다시 확인해 주세요.";

const terminal = ["none", "rejected", "cancelled", "completed", "retired"];
const timeText = value => new Date(value).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });

export function DirectorPinRecovery({ target, onAction, onClose, onCompleted }) {
  const eligible = target?.role === "director" && (!target.employmentState || target.employmentState === "active");
  const titleId = useId(), dialog = useRef(null), heading = useRef(null);
  const [result, setResult] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [pin, setPin] = useState(""), [confirmation, setConfirmation] = useState(""), [attempt, setAttempt] = useState(null);
  const [code, setCode] = useState(""), [now, setNow] = useState(Date.now);
  const alive = useRef(0), working = useRef(false), actionRef = useRef(onAction), completedRef = useRef(onCompleted);
  actionRef.current = onAction; completedRef.current = onCompleted;
  function accept(value, preserveEmail = false) {
    setResult(previous => preserveEmail && previous?.requestId === value.requestId && value.state === "pending"
      ? { ...value, ...(value.recoveryEmail ? {} : previous.recoveryEmail ? { recoveryEmail: previous.recoveryEmail } : {}) }
      : value);
    if (value.state === "completed") {
      setAttempt(null); setPin(""); setConfirmation(""); setCode("");
      void Promise.resolve().then(() => completedRef.current?.(value)).catch(() => {});
    }
  }
  async function work(mode, fields = {}, prepare = false) {
    if (working.current || !eligible) return;
    const ticket = alive.current, previousChallengeId = result?.emailChallenge?.challengeId;
    working.current = true; setBusy(true); setError("");
    const invoke = (action, input = {}) => actionRef.current("director-" + action, { staffId: target.id, ...input });
    try {
      let value = await invoke(mode, fields);
      if (ticket !== alive.current) return;
      // Account preparation does not send mail; delivery needs an explicit click.
      if (prepare && value.state === "none") value = await invoke("request");
      if (ticket !== alive.current) return;
      accept(value, mode === "email-send"); if (mode === "email-send" || mode === "email-verify") setCode("");
    } catch (failure) {
      if (ticket !== alive.current) return;
      let recovered = false;
      if (mode === "email-send" || mode === "email-verify") {
        try {
          const value = await invoke("status");
          if (ticket !== alive.current) return;
          accept(value);
          recovered = mode === "email-send" && value.emailChallenge?.sent && value.emailChallenge.challengeId !== previousChallengeId && value.emailChallenge.expiresAt > Date.now()
            || mode === "email-verify" && ["approved", "completed"].includes(value.state);
          if (recovered) setCode("");
        } catch { /* Keep the uncertain outcome and offer a status retry. */ }
      }
      if (ticket !== alive.current) return;
      if (!recovered) setError(directorRecoveryError(failure));
      if (["HQ_PIN_RECOVERY_CHANGED", "HQ_PIN_RECOVERY_EXPIRED", "HQ_PIN_RECOVERY_NOT_APPROVED", "HQ_PIN_RECOVERY_USED"].includes(failure?.code)) {
        setAttempt(null); setPin(""); setConfirmation("");
      }
    } finally { if (ticket === alive.current) { working.current = false; setBusy(false); setNow(Date.now()); } }
  }
  useEffect(() => {
    alive.current++;
    if (!eligible) return;
    const node = dialog.current, opener = document.activeElement;
    if (!node.open) node.showModal(); heading.current?.focus();
    void work("status", {}, true);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => { alive.current++; working.current = false; clearInterval(timer); if (node.open) node.close(); if (opener?.isConnected) opener.focus(); };
  }, [target?.id, eligible]);
  if (!eligible) return null;
  const expired = result?.expired || result?.expiresAt <= now;
  const ready = result?.state === "approved" && !expired;
  const challenge = result?.state === "pending" ? result.emailChallenge : null;
  const emailReady = result?.recoveryEmail?.verified || !!challenge;
  const pending = result?.state === "pending" && !expired;
  const seconds = challenge ? Math.max(0, Math.ceil((challenge.expiresAt - now) / 1000)) : 0;
  const retrySeconds = challenge ? Math.max(0, Math.ceil((challenge.retryAt - now) / 1000)) : 0;
  const step = result?.state === "completed" ? 4 : ready || attempt ? 3 : challenge ? 2 : 1;
  const canRequest = result && (terminal.includes(result.state) || expired);
  function close() { if (!working.current) onClose?.(); }
  function complete(event) {
    event.preventDefault();
    if (!attempt && (pin.length !== 6 || pin !== confirmation)) { setError("새 PIN 숫자 6자리를 두 칸에 같게 입력해 주세요."); return; }
    const input = attempt ?? { requestId: result.requestId, newPin: pin }; setAttempt(input); void work("complete", input);
  }
  return <dialog ref={dialog} className="director-pin-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close(); }}>
    <section className="manager-pin-recovery" aria-busy={busy}>
      <header><div><span className="eyebrow">매장관리자 전용</span><h2 id={titleId} ref={heading} tabIndex={-1}>매장관리자 PIN 복구</h2></div>
        <button type="button" className="secondary-button" disabled={busy} onClick={close}>{result?.state === "completed" ? "로그인으로" : "닫기"}</button></header>
      <p className="director-pin-person"><strong>{target.name ?? target.displayName}</strong> · 매장관리자</p>
      <p>이 PC에서 사용하는 숫자 6자리 PIN을 복구합니다. 중앙 계정의 아이디·비밀번호는 바뀌지 않습니다.</p>
      <ol className="director-pin-steps" aria-label="복구 진행">
        {["이메일", "인증번호", "새 PIN", "완료"].map((label, index) => <li key={label} aria-current={step === index + 1 ? "step" : undefined} className={step > index + 1 ? "is-done" : ""}><span>{index + 1}</span>{label}</li>)}
      </ol>
      {!result && <p role="status">{busy ? "이 계정의 복구 방법을 확인하고 있습니다." : "복구 정보를 다시 확인해 주세요."}</p>}
      {pending && emailReady && <>
        <div className="director-pin-email"><span>{(challenge?.source ?? result.recoveryEmail?.source) === "central-email"
          ? "이 매장관리자 중앙 계정의 인증된 이메일" : "별도로 확인한 PIN 복구 이메일"}</span><strong>{challenge?.maskedEmail ?? result.recoveryEmail.maskedEmail}</strong></div>
        {!challenge && <><p>본사 근무시간과 관계없이 인증번호를 받아 새 PIN을 정할 수 있습니다.</p>
          <button className="primary-button director-pin-main" type="button" disabled={busy} onClick={() => void work("email-send", { requestId: result.requestId })}>인증번호 받기</button></>}
        {challenge && <form onSubmit={event => { event.preventDefault(); if (code.length === 6 && seconds > 0) void work("email-verify", { requestId: result.requestId, challengeId: challenge.challengeId, code }); }}>
          <p role="status">{seconds > 0 ? "인증번호를 보냈습니다. " + timeText(challenge.expiresAt) + "까지 입력해 주세요." : "인증 시간이 지났습니다. 새 인증번호를 받아 주세요."}</p>
          <label>이메일 인증번호<input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} disabled={busy || seconds === 0}
            onChange={event => { setCode(normalizePinInput(event.target.value)); setError(""); }} /></label>
          <div className="director-pin-code-tools"><span>남은 입력 {challenge.attemptsLeft}회</span>
            <button type="button" className="secondary-button" disabled={busy || retrySeconds > 0} onClick={() => void work("email-send", { requestId: result.requestId })}>
              {retrySeconds > 0 ? retrySeconds + "초 후 다시 받기" : "인증번호 다시 받기"}</button></div>
          <button className="primary-button" disabled={busy || code.length !== 6 || seconds === 0}>인증번호 확인</button>
        </form>}
      </>}
      {pending && !emailReady && <div className="director-pin-notice" role="status"><strong>{result.recoveryEmail?.verified === false ? "복구 이메일을 아직 확인하지 않았습니다" : "이메일 복구가 아직 연결되지 않았습니다"}</strong>
        <p>이번에는 본사 담당자에게 복구 요청을 확인해 달라고 알려 주세요. 중앙 계정의 인증된 이메일과 이 PC의 매장관리자가 정확히 연결돼 있거나, 별도의 PIN 복구 이메일이 확인돼 있어야 직접 복구할 수 있습니다.</p></div>}
      {result?.state === "rejected" && <p role="status">본사에서 이 요청을 승인하지 않았습니다. 담당자에게 확인해 주세요.</p>}
      {result?.state === "retired" && <p role="status">이전 복구 이력은 정리됐습니다. 현재 PIN은 그대로이며, 필요하면 새 복구를 시작할 수 있습니다.</p>}
      {expired && <p role="status">요청 또는 인증 확인 시간이 지났습니다. 새로 시작해 주세요.</p>}
      {result?.state === "changed" && <p role="status">계정 정보가 바뀌었습니다. 이전 요청을 취소한 뒤 새로 시작해 주세요.</p>}
      {result?.state === "completed" && <div className="director-pin-notice" role="status"><h3>새 PIN을 저장했습니다</h3>
        <p>{result.headquartersHistoryRetired ? "이 PC의 PIN 변경은 완료됐습니다. 새 PIN으로 로그인해 주세요." : result.headquartersNotified ? "변경 결과를 서버에 전달했습니다. 새 PIN으로 로그인해 주세요." : "이 PC의 PIN은 바뀌었습니다. 서버에 결과 전달은 아직 확인되지 않았지만 새 PIN으로 로그인할 수 있습니다."}</p></div>}
      {(ready || attempt) && <form onSubmit={complete}>
        <p>{result.verificationMethod === "email" ? "이메일 확인 완료" : "본사 확인 완료"} · {timeText(result.expiresAt)}까지 새 PIN을 저장해 주세요.</p>
        <label>새 PIN<input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" value={pin} disabled={busy || !!attempt}
          onChange={event => setPin(normalizePinInput(event.target.value))} /></label>
        <label>새 PIN 확인<input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" value={confirmation} disabled={busy || !!attempt}
          onChange={event => setConfirmation(normalizePinInput(event.target.value))} /></label>
        <button className="primary-button" disabled={busy || !attempt && (pin.length !== 6 || confirmation.length !== 6)}>{attempt ? "저장 결과 다시 확인" : "새 PIN 저장"}</button>
      </form>}
      {error && <p role="alert" className="staff-login-error">{error}</p>}
      <div className="business-actions director-pin-status">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void work("status", {}, true)}>{busy ? "확인 중…" : "복구 상태 확인"}</button>
        {canRequest && result.state !== "none" && <button type="button" className="secondary-button" disabled={busy || !!attempt} onClick={() => void work("request")}>{result.state === "completed" ? "다시 잊은 경우 · 새 복구" : "새 복구 시작"}</button>}
        {result?.requestId && ["pending", "approved", "changed"].includes(result.state) && <button type="button" className="secondary-button" disabled={busy || !!attempt}
          onClick={() => { setPin(""); setConfirmation(""); setCode(""); void work("cancel", { requestId: result.requestId }); }}>요청 취소</button>}
      </div>
      <details><summary>이메일을 사용할 수 없나요? · 본사 도움</summary>
        <p>본사 담당자가 이 매장의 복구 요청을 확인해 승인하면, ‘복구 상태 확인’을 눌러 새 PIN을 정할 수 있습니다. 본사 응답을 기다려야 할 수 있습니다.</p>
        <p>기존 PIN은 표시하지 않습니다. 중앙 계정에 인증된 이메일이 있으면 그 주소를 우선 사용하며, 없을 때만 별도로 등록한 PIN 복구 이메일을 사용합니다. 주소를 새로 등록하거나 바꾸려면 로그인 후 본인 계정에서 확인해야 합니다.</p>
        <p>인터넷과 중앙 서버 연결이 필요합니다. 휴대폰은 매장 PC에 다시 연결해 새 PIN을 확인해야 할 수 있습니다. 일반 관리사는 매장관리자에게 PIN 재설정을 요청해 주세요.</p>
      </details>
    </section>
  </dialog>;
}
