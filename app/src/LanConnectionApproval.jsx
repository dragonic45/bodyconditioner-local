import { useEffect, useRef, useState } from "react";
import { ArrowsClockwise, CheckCircle, Desktop, WifiHigh } from "@phosphor-icons/react";
import { LOCAL_DISTRIBUTION } from "./domain/appEdition.js";
import { discoveryNotice, privateLanAddress, projectLanApprovalResult, approvalSecondsRemaining, isApprovalPending, lanApprovalErrorMessage } from "./lanApprovalUi.js";
import { requestLanApproval } from "./native/pairedHubClient.js";
import "./lanConnectionApproval.css";

function ComparisonNumber({ value }) {
  return <output className="lan-comparison-number" aria-label={`연결 확인 숫자 ${value.split("").join(" ")}`}>
    {value.slice(0, 3)} <span>{value.slice(3)}</span>
  </output>;
}

function useApprovalClock(expiresAt) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!expiresAt) return undefined;
    setNow(Date.now());
    const update = () => setNow(Date.now());
    const timer = setInterval(update, 1000);
    if (LOCAL_DISTRIBUTION) {
      window.addEventListener("focus", update);
      window.addEventListener("pageshow", update);
      document.addEventListener("visibilitychange", update);
    }
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
      window.removeEventListener("pageshow", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [expiresAt]);
  return approvalSecondsRemaining(expiresAt, now);
}

function checkComparison(current, next) {
  // Native poll replies usually omit the already displayed number.
  if (!current.sessionId || next.sessionId !== current.sessionId ||
      (next.sas !== undefined && next.sas !== current.sas) ||
      (next.expiresAt !== undefined && next.expiresAt !== current.expiresAt) ||
      (next.transcriptHash !== undefined && current.transcriptHash && next.transcriptHash !== current.transcriptHash)) {
    throw Object.assign(new Error("연결 요청이 바뀌었습니다."), { code: "LAN_APPROVAL_MISMATCH" });
  }
}

export function LanConnectionApproval({ onAction, recovery = false, disabled = false, onBusyChange }) {
  const [session, setSession] = useState({ state: "idle" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [preserve, setPreserve] = useState(false);
  const [phoneConfirmed, setPhoneConfirmed] = useState(false);
  const [host, setHost] = useState("");
  const [invalidHost, setInvalidHost] = useState(false);
  const addressInput = useRef(null);
  const sequence = useRef(0);
  const callInFlight = useRef(null);
  const live = useRef({ onAction, session, disabled });
  live.current = { onAction, session, disabled };
  const seconds = useApprovalClock(session.expiresAt);
  const expired = Boolean(session.expiresAt) && seconds === 0 && isApprovalPending(session.state);
  const active = isApprovalPending(session.state);
  const unavailable = disabled || typeof onAction !== "function";
  const controlsDisabled = unavailable || busy;

  useEffect(() => { onBusyChange?.(busy || active); }, [busy, active, onBusyChange]);
  useEffect(() => () => {
    sequence.current += 1;
    const { onAction: cancel, session: previous } = live.current;
    if (previous.sessionId && isApprovalPending(previous.state) && !callInFlight.current?.cancelling) {
      void cancel?.("cancel", { sessionId: previous.sessionId }).catch(() => {});
    }
    onBusyChange?.(false);
  }, [onBusyChange]);

  useEffect(() => {
    const invalidate = () => {
      if (!unavailable && document.visibilityState !== "hidden") return;
      if (callInFlight.current?.polling) callInFlight.current.confirm = null;
      setConfirmed(false);
    };
    invalidate();
    document.addEventListener("visibilitychange", invalidate);
    return () => document.removeEventListener("visibilitychange", invalidate);
  }, [unavailable]);

  async function run(action, payload = {}, background = false) {
    const { session: current, disabled: blocked, onAction: send } = live.current;
    if (blocked || typeof send !== "function") return;
    const pending = callInFlight.current;
    if (action === "confirm") {
      if (!confirmed || !current.sas || current.sessionId !== payload.sessionId ||
          document.visibilityState === "hidden" || !approvalSecondsRemaining(current.expiresAt)) return;
      // One explicit click can wait for the current read, never for a retry
      // or another comparison. No confirmation is inferred from PC status.
      if (pending?.polling && !pending.confirm) {
        pending.confirm = payload;
        setBusy(true);
        return;
      }
    }
    if (pending) return;
    const flight = { polling: background, confirm: null };
    callInFlight.current = flight;
    const ticket = sequence.current;
    if (!background) setBusy(true);
    if (LOCAL_DISTRIBUTION && action === "discover") {
      setInvalidHost(false);
      setSession({state:"idle"});
    }
    setError(null);
    try {
      let next = await send(action, payload);
      if (ticket !== sequence.current) return;
      flight.polling = false;
      if (action === "poll" || action === "confirm") checkComparison(current, next);
      let sent = action === "confirm";
      if (flight.confirm && isApprovalPending(next.state) && next.state !== "ready_to_complete") {
        if (live.current.disabled || document.visibilityState === "hidden" ||
            live.current.session !== current || !approvalSecondsRemaining(current.expiresAt)) {
          setConfirmed(false);
          return;
        }
        next = await live.current.onAction("confirm", flight.confirm);
        if (ticket !== sequence.current) return;
        checkComparison(current, next);
        sent = true;
      }
      // Only the native two-party result may enter the protected transaction.
      if (next.state === "ready_to_complete") {
        if (live.current.disabled || !approvalSecondsRemaining(current.expiresAt)) return;
        setBusy(true);
        setSession((previous) => ({ ...previous, ...next }));
        next = await live.current.onAction("complete", { sessionId: next.sessionId });
        if (ticket !== sequence.current) return;
      }
      setSession((previous) => ({ ...(action === "discover" ? {} : previous), ...next }));
      if (sent) setPhoneConfirmed(true);
      if (action === "begin" || action === "discover") { setConfirmed(false); setPhoneConfirmed(false); }
    } catch (next) {
      if (ticket === sequence.current) { setError(next); setConfirmed(false); }
    } finally {
      if (callInFlight.current === flight) callInFlight.current = null;
      if (ticket === sequence.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!active || expired || error || unavailable || session.state === "ready_to_complete") return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void run("poll", { sessionId: session.sessionId }, true);
    }, 2000);
    return () => clearInterval(timer);
  }, [active, expired, error, unavailable, session.sessionId, session.state]);

  function findByAddress() {
    if (controlsDisabled || active || callInFlight.current || (recovery && !preserve)) return;
    const address = privateLanAddress(host.trim());
    if (!address) {
      setInvalidHost(true);
      setError(null);
      addressInput.current?.focus();
      return;
    }
    void run("discover", { host: address });
  }

  async function cancel() {
    if (callInFlight.current && !callInFlight.current.polling) return;
    // Native cancel is immediate. Invalidate any late poll before it can commit.
    const ticket = ++sequence.current;
    callInFlight.current = { cancelling: true };
    setBusy(true);
    try { await live.current.onAction("cancel", { sessionId: session.sessionId }); }
    catch (next) { if (ticket === sequence.current) setError(next); }
    finally {
      if (ticket === sequence.current) {
        callInFlight.current = null;
        setSession({ state: "cancelled" }); setBusy(false); setConfirmed(false); setPhoneConfirmed(false);
      }
    }
  }

  return <section className="lan-approval-card" aria-label="평소 Wi-Fi로 PC 연결">
    <div className="lan-approval-heading"><WifiHigh size={25} /><div><h2>{recovery ? "현재 PC에 기기 확인" : "평소 Wi-Fi로 PC 찾기"}</h2><p>PC 설정 → 기기 연결·설치 → 새 기기 승인 시작</p></div></div>
    {!active && session.state !== "completed" && <>
      {recovery && <label className="lan-confirm"><input type="checkbox" checked={preserve} disabled={controlsDisabled} onChange={(event) => setPreserve(event.target.checked)} />현재 PC의 직원 명단을 사용합니다. 기존 기록·작성자·로컬 PIN은 보존하고, 예전 미전송 기록은 따로 확인합니다.</label>}
      <button type="button" className="primary-button" disabled={controlsDisabled || (recovery && !preserve)} onClick={() => run("discover")}><ArrowsClockwise size={18} />{busy ? "PC 찾는 중" : "PC 자동 찾기"}</button>
      {session.state === "discovered" && <div className="lan-candidates">
        {session.candidates?.length ? session.candidates.map((candidate) => <button type="button" className="secondary-button" key={candidate.id} disabled={controlsDisabled || (recovery && !preserve)} onClick={() => run("begin", { candidateId: candidate.id, confirmIdentityRecovery: recovery && preserve })}><Desktop size={20} /><span>{candidate.label}<small>이 PC에 연결 요청</small></span></button>) : <p role="status">{LOCAL_DISTRIBUTION ? <>{discoveryNotice(session.discovery)} PC 주소로 찾거나 연결 QR을 스캔할 수도 있습니다.</> : "승인 대기 중인 PC가 없습니다. PC에서 승인을 시작한 뒤 다시 찾아주세요."}</p>}
      </div>}
      {LOCAL_DISTRIBUTION && <details className="lan-host-fallback">
        <summary>PC 주소로 찾기</summary>
        <p>매장 Wi-Fi에서 PC 승인 대기 화면의 주소를 입력하세요. 연결할 때 양쪽의 숫자를 확인합니다.</p>
        <label>매장 PC 주소
          <input ref={addressInput} value={host} type="text" inputMode="decimal" autoComplete="off" spellCheck={false}
            placeholder="예: 192.168.0.10" disabled={controlsDisabled || (recovery && !preserve)}
            aria-invalid={invalidHost} onChange={event => {
              setHost(event.target.value);
              setInvalidHost(false);
              if (session.state === "discovered") setSession({state:"idle"});
              if (error?.code === "LAN_APPROVAL_ADDRESS_INVALID") setError(null);
            }}
            onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); findByAddress(); } }}/>
        </label>
        {invalidHost && <p className="lan-error" role="alert">{lanApprovalErrorMessage({code:"LAN_APPROVAL_ADDRESS_INVALID"})}</p>}
        <button type="button" className="secondary-button" disabled={controlsDisabled || (recovery && !preserve)}
          onClick={findByAddress}>입력한 PC 찾기</button>
      </details>}
    </>}
    {active && <div className="lan-comparison">
      {session.sas && <ComparisonNumber value={session.sas} />}
      <p>{expired ? "확인 시간이 지났습니다. PC에서 다시 시작해주세요." : phoneConfirmed ? "휴대폰 확인 완료 · PC에서도 같은 숫자를 확인하고 승인해주세요." : "PC 화면의 숫자와 같은지 확인해주세요. 다르면 취소하세요."}</p>
      <small>입력하는 PIN이 아닙니다 · {seconds}초 남음</small>
      {!phoneConfirmed && !expired && <label className="lan-confirm"><input type="checkbox" checked={confirmed} disabled={controlsDisabled} onChange={(event) => setConfirmed(event.target.checked)} />PC에 표시된 6자리 숫자와 같습니다.</label>}
      <div className="lan-approval-actions">
        {!phoneConfirmed && !expired && <button type="button" className="primary-button" disabled={controlsDisabled || !confirmed || !session.sas} onClick={() => run("confirm", { sessionId: session.sessionId, matches: true })}>숫자가 같음 · 연결 확인</button>}
        {error && !expired && <button type="button" className="secondary-button" disabled={controlsDisabled} onClick={() => run(session.state === "ready_to_complete" ? "complete" : "poll", { sessionId: session.sessionId })}>승인 결과 다시 확인</button>}
        <button type="button" className="secondary-button" disabled={busy} onClick={cancel}>{expired ? "다시 시작 준비" : "이 연결 취소"}</button>
      </div>
    </div>}
    {session.state === "completed" && <p className="lan-success" role="status"><CheckCircle size={22} />PC 연결 확인을 마쳤습니다. 현재 직원의 PIN으로 시작해주세요.</p>}
    {["rejected", "cancelled", "expired"].includes(session.state) && <p role="status">연결 확인이 종료됐습니다. 기존 기록은 그대로 유지됩니다.</p>}
    {error && <p className="lan-error" role="alert">{lanApprovalErrorMessage(error)}</p>}
    <p className="lan-footnote">Wi-Fi를 바꾸지 않습니다. 처음 확인한 이후에는 저장된 PC에 자동으로 연결합니다.</p>
  </section>;
}

function DiscoveryStatus({ session }) {
  const { discovery } = projectLanApprovalResult(session);
  const { received, sent, hosts } = discovery ?? {};
  return <div className="lan-host-status">
    <p>기기 검색 요청 <strong>{received === undefined ? "확인 전" : received + "건"}</strong>
      {" · "}PC 응답 전송 <strong>{sent === undefined ? "확인 전" : sent + "건"}</strong></p>
    <p>{received === 0 ? "아직 검색 요청이 도착하지 않았습니다. 휴대폰에서 ‘PC 자동 찾기’를 눌러주세요."
      : received > 0 && sent === 0 ? "검색 요청이 도착했습니다. 아직 PC 응답을 보내지 못했습니다."
      : sent > 0 ? "PC에서 응답을 보냈습니다. 휴대폰의 검색 목록을 확인하세요."
      : "휴대폰에서 ‘PC 자동 찾기’를 눌러주세요."}</p>
    {!!hosts?.length && <p className="lan-host-address">매장 PC 주소
      {hosts.map(host => <strong key={host}>{host}</strong>)}
    </p>}
  </div>;
}

export function DesktopLanApproval({ onAction = requestLanApproval, disabled = false }) {
  const [session, setSession] = useState({ state: "idle" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [matches, setMatches] = useState(false);
  const request = useRef(false);
  const mounted = useRef(true);
  const refreshOnReturn = useRef(false);
  const enabled = useRef(!disabled);
  enabled.current = !disabled;
  const actionRef = useRef(onAction);
  actionRef.current = onAction;
  const seconds = useApprovalClock(session.expiresAt);
  const active = isApprovalPending(session.state) && seconds > 0;
  const observing = active || (session.state === "approved" && seconds > 0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function act(action, payload = {}) {
    if (request.current || disabled) return;
    request.current = true; setBusy(true); setError(null);
    try {
      const next = await actionRef.current(action, payload);
      if (!mounted.current) return;
      setSession(next);
    } catch (next) { if (mounted.current) setError(next); }
    finally {
      request.current = false;
      if (mounted.current) setBusy(false);
      if (refreshOnReturn.current && mounted.current && enabled.current && document.visibilityState !== "hidden") {
        refreshOnReturn.current = false;
        void act("lan-approval-status");
      }
    }
  }
  useEffect(() => { setMatches(false); }, [session.sessionId, session.transcriptHash]);
  useEffect(() => { if (!disabled) void act("lan-approval-status"); }, [disabled]);
  useEffect(() => {
    if (!LOCAL_DISTRIBUTION || disabled) return;
    function refresh() {
      if (document.visibilityState === "hidden") { setMatches(false); return; }
      if (request.current) refreshOnReturn.current = true;
      else void act("lan-approval-status");
    }
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      refreshOnReturn.current = false;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [disabled]);
  useEffect(() => {
    if (!observing || disabled || error) return undefined;
    const timer = setInterval(() => { if (document.visibilityState !== "hidden") void act("lan-approval-status"); }, 2000);
    return () => clearInterval(timer);
  }, [observing, disabled, error]);
  const showDiscovery = LOCAL_DISTRIBUTION && session.state === "waiting" && !disabled && !error;
  const comparison = ["comparison", "waiting_for_phone", "waiting_for_pc"].includes(session.state) && active && session.sas;
  return <section className="lan-approval-card desktop" aria-label="휴대폰 연결 승인">
    <div className="lan-approval-heading"><WifiHigh size={27} /><div><h2>평소 Wi-Fi로 휴대폰 연결</h2><p>처음 연결할 기기만 한 번 승인합니다. 직원 명단은 이 PC를 기준으로 받습니다.</p></div></div>
    {!observing && <button type="button" className="primary-button" disabled={disabled || busy} onClick={() => act("lan-approval-start")}>새 기기 승인 시작</button>}
    {active && <div className="lan-comparison">
      {comparison ? <><ComparisonNumber value={session.sas} /><label className="lan-confirm"><input type="checkbox" disabled={busy || disabled || session.state === "waiting_for_phone"} checked={matches} onChange={(event) => setMatches(event.target.checked)} />연결할 휴대폰 화면의 6자리 숫자와 같습니다.</label></> : showDiscovery ? <DiscoveryStatus session={session}/> : <p role="status">휴대폰에서 ‘PC 자동 찾기’를 눌러주세요.</p>}
      {session.state === "waiting_for_phone" && <p role="status">PC 승인 완료 · 휴대폰에서도 숫자가 같음을 확인해주세요.</p>}
      <small>{seconds}초 남음 · 숫자가 다르면 거절하세요.</small>
      <div className="lan-approval-actions">
        {comparison && session.state !== "waiting_for_phone" && <button type="button" className="primary-button" disabled={disabled || busy || !matches} onClick={() => act("lan-approval-approve", { sessionId: session.sessionId, transcriptHash: session.transcriptHash, matches: true })}>이 휴대폰 승인</button>}
        <button type="button" className="secondary-button" disabled={disabled || busy} onClick={() => act(comparison ? "lan-approval-reject" : "lan-approval-cancel", comparison ? { sessionId: session.sessionId, transcriptHash: session.transcriptHash } : { sessionId: session.sessionId })}>{comparison ? "거절" : "승인 대기 취소"}</button>
      </div>
    </div>}
    {session.state === "approved" && <p className="lan-success" role="status"><CheckCircle size={22} />양쪽 확인 완료 · 휴대폰에서 등록을 마치고 직원 명단을 받습니다.</p>}
    {error && <div className="lan-error" role="alert"><p>{lanApprovalErrorMessage(error)}</p><button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => act("lan-approval-status")}>승인 상태 다시 확인</button></div>}
  </section>;
}
