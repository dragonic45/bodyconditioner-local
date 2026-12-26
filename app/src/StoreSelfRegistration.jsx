import { useEffect, useRef, useState } from "react";
import { directoryLogin, directoryName } from "./domain/headquartersDirectory.js";
import "./storeSelfRegistration.css";

async function desktopRegistration(action, input = {}) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke("desktop_first_run", { action: "self-registration", input: { action, ...input } });
}

const states = new Set(["unavailable", "ready", "pending", "verified", "registered", "connection_pending", "pin_required", "completed", "cancelled"]);
const stageOf = state => ["ready", "unavailable"].includes(state) ? 0 : state === "pending" ? 1 : state === "verified" ? 2 : 3;

function safeMessage(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (/EXISTING_ACCOUNT_CHOICE_REQUIRED/.test(code)) return "이미 연결된 계정이 있습니다. 준비 상태를 다시 확인한 뒤 기존 계정을 이어 쓰거나 별도 매장 추가를 선택해 주세요.";
  if (/EXPIRED/.test(code)) return "본인확인 시간이 지났습니다. 준비 상태를 다시 확인해 안내에 따라 이어가세요. 이미 등록한 매장은 다시 만들지 않습니다.";
  if (/ALREADY_CONFIGURED|NOT_EMPTY|SOURCE_CHANGED|BINDING/.test(code)) return "이 PC의 계정 또는 연결 상태가 바뀌었습니다. 준비 상태를 다시 확인해 주세요. 기존 계정과 기록은 유지됩니다.";
  if (/CONFIG|UNAVAILABLE|NOT_READY|ISSUER/.test(code)) return "가입 또는 PC 연결 서비스를 아직 사용할 수 없습니다. 준비한 내용은 유지되며, 서비스가 준비되면 같은 요청으로 이어갈 수 있습니다.";
  if (/NOT_VERIFIED|PENDING|CANCEL/.test(code)) return "본인확인이 아직 완료되지 않았습니다. 인증창에서 확인을 마친 뒤 결과를 다시 확인해 주세요.";
  return "처리 결과를 확인하지 못했습니다. 준비 상태를 다시 확인해 같은 요청으로 이어가세요. 새 매장을 다시 등록할 필요는 없습니다.";
}

export function StoreSelfRegistration({ api = desktopRegistration, onBack, onConfigured }) {
  const [snapshot, setSnapshot] = useState(null);
  const [input, setInput] = useState({ storeName: "", displayName: "", loginName: "" });
  const [pin, setPin] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [additionalStoreChoice, setAdditionalStoreChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const inFlight = useRef(null);
  const alive = useRef(false);
  const heading = useRef(null);
  const initialStep = useRef(true);
  const callback = useRef(onConfigured);
  callback.current = onConfigured;

  function accept(next) {
    if (!next || !states.has(next.state)) throw { code: "SELF_REGISTRATION_STATUS_INVALID" };
    setSnapshot(next);
    if (next.input) setInput({
      storeName: typeof next.input.storeName === "string" ? next.input.storeName : "",
      displayName: typeof next.input.displayName === "string" ? next.input.displayName : "",
      loginName: typeof next.input.loginName === "string" ? next.input.loginName : "",
    });
  }

  async function run(action, body = {}) {
    if (inFlight.current) return;
    const task = {};
    inFlight.current = task;
    setBusy(true); setError(""); setNotice("");
    try {
      const next = await api(action, body);
      if (!alive.current || inFlight.current !== task) return;
      if (action === "open-identity") {
        accept(next);
        if (next.identityOpened === true) setNotice("본인확인 창을 열었습니다. 인증을 마치고 돌아와 ‘본인확인 결과 확인’을 눌러 주세요.");
        else if (next.state === "pending") throw { code: "SELF_REGISTRATION_BROWSER_UNAVAILABLE" };
      } else {
        accept(next);
        if (action === "verify" && next.state === "pending") setNotice("아직 완료된 본인확인을 확인하지 못했습니다. 인증창의 진행 상태를 확인해 주세요.");
      }
    } catch (next) {
      if (alive.current && inFlight.current === task) setError(safeMessage(next));
    } finally {
      if (inFlight.current === task) {
        if (alive.current) {
          setBusy(false);
          if (action === "set-pin") { setPin(""); setConfirmation(""); }
        }
        inFlight.current = null;
      }
    }
  }

  useEffect(() => {
    alive.current = true;
    void run("status");
    return () => { alive.current = false; inFlight.current = null; };
  }, [api]);
  useEffect(() => {
    if (!snapshot) return;
    if (initialStep.current) { initialStep.current = false; return; }
    heading.current?.focus({ preventScroll: true });
  }, [snapshot?.state]);

  const state = snapshot?.state;
  const existingAccounts = Array.isArray(snapshot?.existingAccounts) ? snapshot.existingAccounts : [];
  const identityNeedsRestart = ["pending", "verified"].includes(state) && snapshot?.identity?.canRestart === true;
  const step = identityNeedsRestart ? 1 : snapshot ? stageOf(state) : 0;
  const validInput = directoryName(input.storeName.trim()) && directoryName(input.displayName.trim()) && directoryLogin(input.loginName.trim());
  const pinValid = /^\d{6}$/.test(pin) && pin === confirmation;
  const identityVerified = ["verified", "registered", "connection_pending", "pin_required", "completed"].includes(state);
  const registered = ["registered", "connection_pending", "pin_required", "completed"].includes(state);
  const connected = snapshot?.connection?.configured === true;
  const completed = state === "completed" && registered && snapshot?.accountRegistered === true
    && connected && snapshot?.pcConnected === true && snapshot?.localPinConfigured === true && snapshot?.localPinSetupRequired === false;

  return <section className="store-self-registration" aria-label="새 매장 직접 가입" aria-busy={busy}>
    <ol className="store-registration-steps" aria-label="가입 진행 단계">
      {["매장 정보", "본인확인", "매장 등록", "PC·PIN 준비"].map((label, index) => <li key={label} aria-current={step === index ? "step" : undefined} className={index < step ? "is-done" : ""}><span>{index + 1}</span>{label}</li>)}
    </ol>
    <h3 ref={heading} tabIndex={-1}>{!snapshot ? "가입 준비를 확인하고 있습니다" : state === "cancelled" ? "새 매장 가입을 중단했습니다" : state === "unavailable" ? "새 매장 가입 서비스를 준비 중입니다" : state === "ready" ? "새 매장의 관리자 계정을 준비하세요" : identityNeedsRestart ? "본인확인을 다시 준비해 주세요" : state === "pending" ? "매장관리자가 될 본인을 확인해요" : state === "verified" ? "이 매장을 등록할 준비가 됐습니다" : completed ? "내 계정으로 시작할 준비가 됐습니다" : state === "pin_required" ? "이 PC에서 쓸 PIN을 정해주세요" : "이 PC의 연결을 이어 준비합니다"}</h3>
    {state === "unavailable" && <p>가입 서비스를 사용할 수 있게 되면 같은 화면에서 진행할 수 있습니다. 기존 매장을 사용하던 PC라면 처음 선택으로 돌아가 기존 자료를 이어가는 방법을 확인해 주세요.</p>}

    {state === "ready" && <>
      <p>본사에 계정 발급을 요청하지 않고 새 매장과 관리자를 등록합니다. 기존 매장 자료를 이어 쓰는 경우에는 처음 선택으로 돌아가 주세요.</p>
      <form onSubmit={event => { event.preventDefault(); if (validInput && snapshot.available === true) void run("begin", { input: { storeName: input.storeName.trim(), displayName: input.displayName.trim(), loginName: input.loginName.trim() }, confirmed: true }); }}>
        <label className="registration-full">매장 이름<input value={input.storeName} maxLength={80} disabled={busy || snapshot.available !== true} autoComplete="organization" onChange={event => setInput(current => ({ ...current, storeName: event.target.value }))} /></label>
        <label>관리자 이름<input value={input.displayName} maxLength={80} disabled={busy || snapshot.available !== true} autoComplete="name" onChange={event => setInput(current => ({ ...current, displayName: event.target.value }))} /></label>
        <label>사용할 아이디<input value={input.loginName} maxLength={64} disabled={busy || snapshot.available !== true} autoComplete="username" autoCapitalize="none" spellCheck={false} aria-describedby="store-registration-login-help" onChange={event => setInput(current => ({ ...current, loginName: event.target.value }))} /></label>
        <p id="store-registration-login-help" className="registration-full">아이디는 영문·숫자로 시작하는 3~64자입니다. 영문·숫자와 점(.), 밑줄(_), 붙임표(-)를 사용할 수 있습니다.</p>
        <button type="submit" className="primary-button registration-full" disabled={busy || !validInput || snapshot.available !== true}>입력한 정보로 본인확인 준비</button>
      </form>
      {snapshot.available !== true && <p role="status">현재 새 매장 가입 서비스를 준비 중입니다. 서비스 준비가 끝난 뒤 다시 확인해 주세요.</p>}
      <p>현재 무료 제공 범위로 시작하며, 가입만으로 결제나 유료 전환이 시작되지는 않습니다.</p>
    </>}

    {snapshot && !["ready", "unavailable"].includes(state) && <dl className="registration-summary">
      <div><dt>매장</dt><dd>{input.storeName}</dd></div>
      <div><dt>관리자</dt><dd>{input.displayName}</dd></div>
      <div><dt>아이디</dt><dd>{input.loginName}</dd></div>
    </dl>}

    {(state === "pending" || identityNeedsRestart) && <>
      <p>본인 명의 휴대전화로 확인합니다. 별도로 열리는 인증창에서 완료한 다음 이 화면으로 돌아와 주세요.</p>
      <div className="registration-actions">
        {snapshot.identity?.canRestart === true ? <button type="button" className="primary-button" disabled={busy} onClick={() => run("restart-identity", { confirmed: true })}>본인확인 다시 준비</button>
          : <button type="button" className="primary-button" disabled={busy} onClick={() => run("open-identity")}>휴대전화 본인확인 열기</button>}
        <button type="button" className="secondary-button" disabled={busy || snapshot.identity?.canRestart === true} onClick={() => run("verify")}>본인확인 결과 확인</button>
      </div>
      {snapshot.identity?.canRestart === true && <p>본인확인 시간이 지났습니다. 다시 준비를 누르면 같은 매장 정보로 새 본인확인을 준비합니다. 인증창은 그다음 직접 열어 주세요.</p>}
      <p>창을 닫았거나 연결이 끊겨도 같은 준비 상태를 확인합니다. 인증창의 완료 안내 후에도 서버 확인이 끝나야 다음으로 진행됩니다.</p>
    </>}

    {state === "verified" && !identityNeedsRestart && <>
      {existingAccounts.length > 0 ? <>
        <p><strong>이미 가입한 계정이 있습니다.</strong> 기존 매장 자료를 이어 쓰려면 처음 선택으로 돌아가 기존 계정 연결을 진행해 주세요. 아래 추가 등록은 별도 매장과 관리자를 만듭니다.</p>
        <ul>{existingAccounts.map(account => <li key={account.accountId}>{account.displayName} · {account.loginName} · {account.storeId ?? "본사"}</li>)}</ul>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => run("cancel", { confirmed: true })}>새 가입 중단하고 기존 계정 연결 준비</button>
        <label><input type="checkbox" checked={additionalStoreChoice === snapshot.additionalStoreConfirmation} disabled={busy}
          onChange={event => setAdditionalStoreChoice(event.target.checked ? snapshot.additionalStoreConfirmation : "")} />기존 매장과 별도의 새 매장을 추가합니다</label>
      </> : <p>본인확인을 마쳤습니다. 위 매장에 첫 관리자 계정을 만들고 무료 이용을 시작할 준비를 합니다.</p>}
      <button type="button" className="primary-button" disabled={busy || existingAccounts.length > 0 && additionalStoreChoice !== snapshot.additionalStoreConfirmation}
        onClick={() => run("complete", { confirmed: true, ...(existingAccounts.length > 0 ? { additionalStoreConfirmation: additionalStoreChoice } : {}) })}>{existingAccounts.length ? "별도 새 매장과 관리자 추가" : "이 매장과 관리자 등록"}</button>
      <p>본사 연결용 로그인 정보는 프로그램이 준비해 이 Windows 사용자에게 암호화하여 보관합니다. 긴 암호를 직접 입력하지 않습니다.</p>
    </>}

    {state === "cancelled" && <p role="status">새 매장 가입을 중단했습니다. 계정·매장은 만들지 않았습니다. 처음 선택으로 돌아가 기존 자료 복원 또는 이 PC의 PIN 준비 후 승인된 기존 계정을 연결하세요.</p>}

    {registered && <dl className="registration-progress" aria-label="사용 준비 결과">
      <div><dt>휴대전화 본인확인</dt><dd>{identityVerified ? "확인됨" : "확인 필요"}</dd></div>
      <div><dt>매장·관리자 등록</dt><dd>등록됨</dd></div>
      <div><dt>이 PC 연결</dt><dd>{connected ? "연결 준비됨" : "이어서 준비 필요"}</dd></div>
      <div><dt>6자리 PIN</dt><dd>{completed ? "설정됨" : "설정 필요"}</dd></div>
    </dl>}

    {["registered", "connection_pending"].includes(state) && <>
      <p>매장은 등록됐습니다. 같은 매장을 다시 만들지 않고 이 PC의 연결을 이어 준비합니다.</p>
      <button type="button" className="primary-button" disabled={busy} onClick={() => run("connect")}>이 PC 연결 이어 준비</button>
    </>}

    {state === "pin_required" && <>
      <p>평소 이 PC의 잠금을 풀 때 쓸 숫자 6자리를 정하세요. PIN은 휴대전화 인증 서비스나 본사 서버로 보내지 않습니다.</p>
      <form onSubmit={event => { event.preventDefault(); if (pinValid) void run("set-pin", { pin }); }}>
        <label>새 6자리 PIN<input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" disabled={busy} value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, ""))} /></label>
        <label>새 PIN 다시 입력<input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" disabled={busy} value={confirmation} onChange={event => setConfirmation(event.target.value.replace(/\D/g, ""))} /></label>
        <button type="submit" className="primary-button registration-full" disabled={busy || !pinValid}>PIN 저장하고 시작 준비 마치기</button>
      </form>
    </>}

    {snapshot?.connection?.restartRequired === true && <p className="registration-notice">준비한 연결을 사용하려면 프로그램의 모든 창을 닫고 다시 열어 주세요. 같은 가입 준비를 이어서 확인할 수 있습니다.</p>}
    {completed && <>
      <p>현재 무료 제공 범위로 시작할 준비가 됐습니다. 방금 정한 PIN으로 로그인하세요.</p>
      <button type="button" className="primary-button" disabled={busy} onClick={() => callback.current?.()}>내 PIN으로 로그인하기</button>
    </>}
    {state === "completed" && !completed && <p role="alert">매장 등록 뒤 PC 또는 PIN의 완료 상태를 확인하지 못했습니다. 준비 상태를 다시 확인해 주세요.</p>}

    <div role="status" aria-live="polite">{busy ? "준비 상태를 확인하고 있습니다." : notice}</div>
    {error && <p role="alert" className="registration-error">{error}</p>}
    <div className="registration-actions registration-secondary-actions">
      {!completed && <button type="button" className="secondary-button" disabled={busy} onClick={() => run("status")}>준비 상태 다시 확인</button>}
      {["pending", "verified"].includes(state) && !(state === "verified" && !identityNeedsRestart && existingAccounts.length > 0)
        && <button type="button" className="secondary-button" disabled={busy} onClick={() => run("cancel", { confirmed: true })}>새 매장 가입 중단</button>}
      <button type="button" className="secondary-button" disabled={busy} onClick={onBack}>처음 선택으로</button>
    </div>
  </section>;
}
