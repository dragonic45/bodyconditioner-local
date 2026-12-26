import { useEffect, useRef, useState } from "react";
import { HeadquartersConnectionPanel } from "./HeadquartersConnectionPanel.jsx";
import { ConnectionProgress } from "./ConnectionProgress.jsx";
import { headquartersOnboardingState } from "./domain/headquartersOnboarding.js";
import { APP_EDITION } from "./domain/appEdition.js";
import { HeadquartersPcPreparation } from './HeadquartersPcPanel.jsx';
import "./headquartersStartGuide.css";

const headquartersEdition = APP_EDITION === "headquarters";
const preparedErrorText = (error, stage = "connection") => ({
  HQ_PREPARED_CONNECTION_UNAVAILABLE: "이 PC의 자동 연결 준비를 아직 확인하지 못했습니다. 준비를 마친 뒤 연결 상태를 다시 확인해 주세요.",
  HQ_PREPARED_CONNECTION_INVALID: "이 PC의 연결 준비 정보를 확인하지 못했습니다. 기존 연결과 업무 기록은 유지됩니다. 담당자에게 자동 연결 준비를 확인해 주세요.",
  HQ_PREPARED_CONNECTION_CHANGED: "확인하는 동안 연결 준비 정보가 바뀌었습니다. 연결 상태를 다시 확인한 뒤 이어가 주세요.",
  HQ_PREPARED_CONNECTION_MISMATCH: "준비된 정보가 이 PC의 현재 본사 연결과 일치하지 않습니다. 기존 연결은 바꾸지 않았습니다. 담당자에게 이 PC의 연결 준비를 확인해 주세요.",
  HQ_SIGNED_PC_RESPONSE_UNCONFIRMED: stage === "login"
    ? "본사 서버의 로그인 응답을 끝까지 받지 못했습니다. 기존 연결과 업무 기록은 유지됩니다. 계정이나 연결 파일을 다시 만들지 말고 잠시 뒤 ‘연결 상태 다시 확인’을 누른 다음 이어가 주세요."
    : "본사 서버의 현재 권한·연결 상태를 끝까지 확인하지 못했습니다. 기존 로그인과 업무 기록은 유지됩니다. 다시 로그인하거나 연결 파일을 만들지 말고 ‘연결 상태 다시 확인’을 눌러 주세요.",
  HQ_SIGNED_PC_REQUEST_CANCELLED: "본사 서버 연결 확인이 중단되었습니다. 기존 연결과 업무 기록은 유지됩니다. 연결 상태를 확인한 뒤 이어가 주세요.",
  HQ_SIGNED_PC_RESPONSE_INVALID: "본사 서버의 응답을 확인하지 못했습니다. 기존 연결과 업무 기록은 유지됩니다. 담당자에게 서버 연결 확인을 요청해 주세요.",
  HQ_CONNECTION_BUSY: "다른 연결 준비가 진행 중입니다. 잠시 뒤 연결 상태를 다시 확인해 주세요.",
  HQ_FORBIDDEN: "현재 본사 운영자 확인이 필요합니다. 평소 사용하는 본사 PIN으로 로그인한 뒤 다시 이어가 주세요.",
  HQ_CONNECTION_RESTART_REQUIRED: "연결 준비가 끝났습니다. 작성 내용을 저장한 뒤 본사 창 오른쪽 위 X로 종료하고 다시 열어주세요.",
  HQ_FIRST_CONNECTION_WINDOWS_USER_MISMATCH: "연결을 준비한 Windows 사용자로 앱을 열어주세요. 기존 연결과 업무 기록은 유지됩니다.",
  HQ_FIRST_CONNECTION_UNPROTECT_FAILED: "이 Windows 사용자로 연결 준비 정보를 열지 못했습니다. 기존 기록은 유지됩니다. 담당자에게 이 PC의 연결 복구를 요청해 주세요.",
}[error?.code ?? error?.errorCode] ?? "본사 연결을 마치지 못했습니다. 기존 연결과 업무 기록은 유지됩니다. 연결 상태를 다시 확인한 뒤 이어가 주세요.");

export function HeadquartersStartStatus({ state, automatic = false, headquarters = headquartersEdition }) {
  const steps = ["이 PC 연결 준비", headquarters ? "본사 창 종료 후 재실행" : "전체 종료 후 재실행", "본사 연결 확인"];
  const stepList = <ol className="hq-start-steps" aria-label="이 PC의 첫 연결 순서">{steps.map((label, index) => <li key={label}
      className={index < state.completed ? "is-checked" : ""} aria-current={state.kind !== "unknown" && state.kind !== "checking" && index === state.completed ? "step" : undefined}>
      <span className="hq-start-number" aria-hidden="true">{index + 1}</span><span>{label}<small>{index < state.completed ? "확인됨" : state.kind === "checking" && index === state.completed ? "확인 중" : "확인 전"}</small></span>
    </li>)}</ol>;
  return <><p className="hq-start-current" role="status">{state.title}</p>
    {state.kind === "authenticated" ? <details className="hq-start-completed"><summary>완료한 연결 단계 보기</summary>{stepList}
      <p>계정·매장 관리를 열 수 있습니다. 매장 PC의 기존 직원 연결과 자동 반영, 첫 마감 전달은 각각 내용을 확인하고 진행하세요. 로그인 성공만으로 이 작업들이 적용되지는 않습니다.</p>
    </details> : stepList}
    {state.kind === "unconfigured" && <p>기존 본사의 등록 초대로 이 PC를 승인받거나, 담당자가 이 PC용으로 준비한 연결 파일을 사용할 수 있습니다. 기존 매장 계정·PIN·고객자료는 그대로 유지합니다.</p>}
    {state.kind === "prepared-ready" && <p>이 PC에 본사 연결 정보를 안전하게 준비합니다. 연결 파일을 고르거나 긴 파일 비밀번호를 입력하지 않아도 됩니다. 기존 본사 기록과 평소 사용하는 PIN은 유지합니다.</p>}
    {state.kind === "prepared-unavailable" && <p>설치 담당자가 이 PC의 자동 연결 준비를 마치면 상태를 다시 확인해 주세요. 기존 연결이나 업무 기록을 삭제하거나 새로 만들 필요는 없습니다.</p>}
    {state.kind === "restart" && <p>열린 모든 업무 창에서 작성 내용을 저장하세요. {headquarters
      ? <>본사 창 오른쪽 위 <strong>X로 종료한 뒤 다시 열어주세요.</strong></>
      : <>작업표시줄 오른쪽 바디컨디셔너 아이콘의 <strong>전체 종료</strong>를 선택한 뒤 다시 실행합니다. 창의 X만 누르면 연결 설정이 아직 적용되지 않을 수 있습니다.</>}
      {state.automatic && <> 다시 열고 평소 사용하는 본사 PIN으로 로그인한 뒤 <strong>본사 연결 이어가기</strong>를 누르세요.</>}</p>}
    {state.kind === "prepared-login" && <p>현재 본사 운영자 확인을 바탕으로 준비된 연결을 이어갑니다. 연결 파일이나 긴 비밀번호를 다시 입력하지 않아도 됩니다. 서버에서 실제 계정 권한을 확인한 뒤 본사 관리를 열 수 있습니다.</p>}
    {state.kind === "login" && <p>설정 파일을 읽었지만 서버 접속·계정 권한은 아직 확인 전입니다. ‘매장·직원 관리’에서 중앙 아이디와 비밀번호로 로그인하세요. 평소 사용하는 6자리 PIN과는 별개입니다.</p>}
    {state.kind === "unknown" && <p>일시적인 통신 문제인지 설정 문제인지 아직 확정하지 않았습니다. 기존 연결·업무 기록을 삭제하거나 다시 만들지 말고 상태를 다시 확인하세요. 계속 실패하면 담당자에게 {automatic ? "이 PC의 자동 연결 준비 상태를" : "연결 파일을"} 확인해 주세요.</p>}
  </>;
}

export function HeadquartersStartGuide({ api, directoryApi, preparedConnection = false, disabled = false, onDirtyChange, onOpenDirectory }) {
  const apiRef = useRef({ api, directoryApi }); apiRef.current = { api, directoryApi };
  const generation = useRef(0), editor = useRef(null), inFlight = useRef(false), startingLogin = useRef(null);
  const [connection, setConnection] = useState(null), [loading, setLoading] = useState(true), [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false), [prepared, setPrepared] = useState(null), [operation, setOperation] = useState(null), [error, setError] = useState("");
  const [registering, setRegistering] = useState(false);
  const [progressLabel, setProgressLabel] = useState("계정 권한·연결 상태를 확인하는 중입니다.");
  // A login invalidates the old identity synchronously. While its new server
  // response is pending, that is progress, not a failed setup or granted access.
  const state = operation ? { kind: "checking", completed: operation === "login" ? 2 : 0, action: null,
    title: operation === "login" ? "본사 서버 연결을 확인하고 있습니다" : "이 PC의 본사 연결을 준비하고 있습니다" }
    : headquartersOnboardingState(connection, { loading, failed, prepared: preparedConnection ? prepared : null });

  async function readConnection(ticket, preparedResult) {
    setProgressLabel("계정 권한·연결 상태를 확인하는 중입니다.");
    const result = await apiRef.current.directoryApi.load({ includeStores: false });
    if (ticket !== generation.current) return;
    const next = result?.connection ?? null;
    const nextPrepared = preparedConnection && headquartersOnboardingState(next).kind !== "authenticated"
      ? preparedResult ?? await apiRef.current.api({ action: "connection.prepared.status" }) : null;
    if (ticket === generation.current) { setConnection(next); setPrepared(nextPrepared); }
  }

  async function refresh(initial = false) {
    if ((!initial && (disabled || editing || registering)) || inFlight.current) return;
    inFlight.current = true; const ticket = ++generation.current;
    setLoading(true); setFailed(false); setConnection(null); setPrepared(null); setError("");
    try {
      await readConnection(ticket);
    } catch (next) { if (ticket === generation.current) { setFailed(true); if (preparedConnection) setError(preparedErrorText(next)); } }
    finally { if (ticket === generation.current) { inFlight.current = false; setLoading(false); } }
  }
  async function prepare(action) {
    if (!preparedConnection || disabled || editing || registering || loading || operation || inFlight.current
      || (action === "apply" ? state.action !== "prepared-apply" : state.action !== "prepared-login")) return;
    inFlight.current = true; let ticket = ++generation.current, stage = action === "login" ? "login" : "connection";
    setOperation(action); setError(""); setFailed(false);
    setProgressLabel(action === "login" ? "본사에 로그인하는 중입니다." : "이 PC의 본사 연결을 준비하는 중입니다.");
    try {
      // Only the synchronous identity invalidation issued by this login is
      // expected. A later account/connection change still invalidates its reply.
      startingLogin.current = action === "login" ? () => { ticket = ++generation.current; } : null;
      let pending;
      try { pending = apiRef.current.api({ action: `connection.prepared.${action}` }); }
      finally { startingLogin.current = null; }
      const result = await pending;
      if (ticket !== generation.current) return;
      stage = "connection";
      if (action === "apply" && result?.available === true && result.state === "restart_required"
        && result.configured === true && result.restartRequired === true && result.authenticated === false) {
        setConnection({ configured: true, authenticated: false, code: "HQ_CONNECTION_RESTART_REQUIRED" }); setPrepared(result);
      } else await readConnection(ticket, result);
    } catch (next) { if (ticket === generation.current) { setFailed(true); setError(preparedErrorText(next, stage)); } }
    finally { if (ticket === generation.current) { inFlight.current = false; setOperation(null); } }
  }
  useEffect(() => {
    void refresh(true);
    return () => { generation.current += 1; inFlight.current = false; };
  }, [preparedConnection]);
  useEffect(() => { onDirtyChange?.(editing || registering || loading || !!operation); return () => onDirtyChange?.(false); }, [editing, registering, loading, operation, onDirtyChange]);
  useEffect(() => {
    const invalidate = () => {
      if (startingLogin.current) { startingLogin.current(); setConnection(null); setPrepared(null); setFailed(false); return; }
      generation.current += 1; inFlight.current = false;
      setConnection(null); setPrepared(null); setOperation(null); setLoading(false); setFailed(true); setError("");
    };
    window.addEventListener("bc-business-identity-changed", invalidate);
    return () => window.removeEventListener("bc-business-identity-changed", invalidate);
  }, []);
  function openConnection() {
    const details = editor.current?.querySelector("details");
    if (details) { details.open = true; details.querySelector("input[type=file]")?.focus({ preventScroll: true }); details.scrollIntoView({ block: "nearest" }); }
  }
  const blocked = disabled || loading || editing || registering || !!operation;
  const manualEditor = <div ref={editor}><HeadquartersConnectionPanel api={api} disabled={disabled || registering || loading || !!operation} onDirtyChange={setEditing}
    title={preparedConnection ? "고급: 연결 파일로 복구" : undefined} onApplied={result => {
      generation.current += 1; inFlight.current = false; setLoading(false); setFailed(false); setPrepared(null); setError("");
      setConnection(result?.restartRequired ? { configured: true, authenticated: false, code: "HQ_CONNECTION_RESTART_REQUIRED" } : null);
    }} /></div>;
  return <section className="settings-card hq-start-guide" aria-label="본사 첫 연결 안내" aria-busy={loading || !!operation}>
    <header className="business-heading"><div><h2>{state.kind === "authenticated" ? "본사 연결" : "본사 연결 시작하기"}</h2><small>이 PC의 연결 단계 · 고객 차트는 매장에 보관</small></div>
      <button type="button" className="secondary-button" disabled={blocked} onClick={() => void refresh()}>연결 상태 다시 확인</button></header>
    <HeadquartersStartStatus state={state} automatic={preparedConnection} />
    {(loading || operation) && <ConnectionProgress label={progressLabel} />}
    {error && <p role="alert" className="business-error">{error}</p>}
    <div className="business-actions">
      {state.action === "connection" && <button type="button" className="primary-button" disabled={blocked} onClick={openConnection}>연결 파일 등록하기</button>}
      {state.action === "prepared-apply" && <button type="button" className="primary-button" disabled={blocked} onClick={() => void prepare("apply")}>이 PC의 본사 연결 자동 준비</button>}
      {state.action === "prepared-login" && <button type="button" className="primary-button" disabled={blocked} onClick={() => void prepare("login")}>본사 연결 이어가기</button>}
      {state.action === "directory" && <button type="button" className="primary-button" disabled={blocked || !onOpenDirectory} onClick={onOpenDirectory}>{state.kind === "authenticated" ? "매장·직원 관리 열기" : "중앙 로그인으로 이동"}</button>}
    </div>
    {!connection?.configured && directoryApi?.preparePc && <HeadquartersPcPreparation api={directoryApi}
      disabled={disabled || loading || editing || !!operation} onDirtyChange={setRegistering} />}
    <details className="hq-start-help"><summary>처음 사용하는 본사·매장은 무엇을 준비하나요?</summary>
      <ol><li><strong>설치 담당자:</strong> 승인된 서버의 보호 저장소·인증 자료를 준비합니다. 고객 차트나 매장 PIN을 서버로 복사하지 않습니다.</li>
        <li><strong>대표:</strong> {preparedConnection ? "이미 준비된 본사 중앙 계정을 이 PC에서 확인합니다." : "담당자의 최초 설정 절차에서 첫 본사 아이디와 중앙 비밀번호를 직접 정합니다."} 기존 매장 PIN 계정을 새 중앙 계정으로 자동 승격하지 않습니다.</li>
        <li><strong>이 PC:</strong> {preparedConnection ? "자동 연결 준비를 누른 뒤 본사 창 오른쪽 위 X로 종료하고 다시 엽니다. 평소 사용하는 본사 PIN으로 로그인한 뒤 본사 연결을 이어갑니다." : headquartersEdition ? "전달받은 연결 파일을 등록하고 본사 창 오른쪽 위 X로 종료한 뒤 다시 열어 중앙 관리에 로그인합니다." : "전달받은 연결 파일을 등록하고 전체 재실행 후 중앙 관리에 로그인합니다."} 추가 PC는 본사에서 해당 PC를 승인해야 합니다.</li>
        <li><strong>매장 관리자:</strong> 중앙 매장·직원을 확인하고 기존 직원의 연결 대상을 비교한 뒤 자동 반영을 적용합니다. 이후 첫 일별 마감을 확인·전달합니다.</li></ol>
      <p>{preparedConnection ? "자동 준비를 사용할 수 없다면 설치 담당자에게 이 PC의 준비 상태를 확인해 주세요. 수동 연결 파일은 아래 고급 복구 항목에서 사용할 수 있습니다." : "파일을 아직 받지 못했다면 설치 담당자에게 준비를 요청하세요."} 계정 복구에 ‘최초 설정’을 다시 사용하지 않습니다. 파일 비밀번호·중앙 비밀번호·PIN을 대화나 제보에 보내지 마세요.</p>
      {preparedConnection && manualEditor}
    </details>
    {!preparedConnection && manualEditor}
    <small className="hq-start-scope">본사 연결을 준비·확인하는 단계입니다. 직원 연결·자료 전송·구독 결제·서버 공개를 자동으로 시작하지 않습니다.</small>
  </section>;
}
