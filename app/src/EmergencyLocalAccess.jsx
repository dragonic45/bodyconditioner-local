import { useEffect, useRef, useState } from "react";
import { pairedHubClient } from "./native/pairedHubClient.js";
import { getStaffAuthErrorMessage, getStaffId, getStaffName, normalizePinInput } from "./staffIdentityUi.js";
import "./emergencyLocalAccess.css";

export function emergencyErrorMessage(error) {
  const messages = {
    EMERGENCY_PROVISIONING_UNAVAILABLE: "아직 비상 승인이 준비되지 않았거나 PC의 지정 정보가 바뀌었습니다. PC가 정상일 때 원장과 기기를 지정하고 이 폴드의 준비를 완료해 주세요.",
    EMERGENCY_APPROVER_NOT_READY: "이 기기는 원장 비상 승인이 준비되지 않았습니다. 아래 ‘원장 기기 사전 준비’를 확인해 주세요.",
    EMERGENCY_REQUEST_EXPIRED: "승인 전달 시간이 지났거나 기기가 재부팅되었습니다. 요청을 새로 만들어 주세요. 저장된 고객 기록은 유지됩니다.",
    EMERGENCY_REQUEST_MISSING: "이 기기에서 만든 요청이 없습니다. 먼저 사용할 직원을 선택하고 승인 요청을 만들어 주세요.",
    EMERGENCY_REQUEST_CONSUMED: "이미 사용한 승인입니다. 이 파일로 PIN을 다시 바꿀 수는 없습니다. 복구가 필요하면 새 요청을 만드세요.",
    EMERGENCY_PROOF_INVALID: "이 기기·직원의 승인 자료가 아니거나 내용이 손상되었습니다. 사용 준비는 변경하지 않았습니다.",
    EMERGENCY_PROOF_REVIEW_REQUIRED: "직원이나 기기의 권한이 바뀌어 PC에서 확인이 필요합니다. 고객 기록과 미전송 자료는 보존됩니다.",
    EMERGENCY_PIN_MISMATCH: "새 기기 PIN 두 번의 입력이 다릅니다.",
    EMERGENCY_FILE_CANCELLED: "파일 선택을 취소했습니다. 기존 기록은 변경하지 않았습니다.",
    EMERGENCY_FILE_INVALID: "바디컨디셔너 승인 파일을 선택해 주세요. 고객 자료나 다른 종류의 파일은 사용할 수 없습니다.",
    EMERGENCY_FILE_TOO_LARGE: "승인 파일의 허용 크기를 넘었습니다. 원장 기기에서 다시 공유해 주세요.",
    EMERGENCY_FILE_UNAVAILABLE: "파일을 열거나 공유하지 못했습니다. 파일 접근을 확인한 뒤 다시 시도하세요.",
    EMERGENCY_REQUEST_PENDING: "아직 진행 중인 요청이 있습니다. 해당 요청을 마치거나 취소한 뒤 새 요청을 만드세요.",
    EMERGENCY_APPROVAL_REQUIRED: "이 기기에서 만든 요청에 대한 승인 파일을 먼저 열어 주세요.",
    EMERGENCY_ACTION_INVALID: "현재 단계에서 사용할 수 없는 동작입니다. 준비 상태를 다시 확인해 주세요.",
    REASON_REQUIRED: "어떤 이유로 준비·복구하는지 사유를 입력해 주세요. 고객정보나 PIN은 적지 마세요.",
  };
  return messages[error?.code] ?? getStaffAuthErrorMessage(error, new Date(), { pairedMode: true });
}

// Native/PC commands are authoritative. No PIN, proof or delegation is persisted by React.
export function EmergencyLocalAccess({ platform = "android", actor = null, staffMembers = [], selectedStaff = null, onPrepared, onDirtyChange, command = pairedHubClient.emergency }) {
  const desktop = platform === "windows";
  const [opened, setOpened] = useState(false);
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState("");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [reason, setReason] = useState("");
  const [approverId, setApproverId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const inFlight = useRef(false);
  const live = useRef(true);
  const changeGeneration = useRef(0);
  const targetId = getStaffId(selectedStaff);
  const previousTarget = useRef(targetId);
  const dirty = Boolean(pin || confirmPin || reason);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; onDirtyChange?.(false); };
  }, [onDirtyChange]);

  async function run(action, fields = {}) {
    if (inFlight.current) return null;
    inFlight.current = true;
    const generation = changeGeneration.current;
    setBusy(true); setError(null); setNotice("");
    try {
      const next = await command({ action, ...fields });
      if (!live.current || generation !== changeGeneration.current) return null;
      setState(next);
      if (action === "apply-approval") {
        await onPrepared?.();
        setNotice("PC 없이 사용 준비를 완료했습니다. 방금 정한 기기 PIN으로 업무를 시작하세요.");
      } else if (action === "prepare-approver") setNotice("원장 비상 승인 준비를 완료했습니다. PC가 없어도 아래에서 기존 직원의 사용을 승인할 수 있습니다.");
      else if (action === "designate") setNotice("PC 지정을 저장했습니다. 지정한 폴드의 ‘원장 기기 사전 준비’도 한 번 완료해 주세요.");
      else if (action === "revoke") setNotice("PC에서 비상 승인을 해제했습니다. 오프라인 기기는 다음에 PC와 연결될 때 이 변경을 확인합니다.");
      return next;
    } catch (cause) {
      if (live.current && generation === changeGeneration.current) setError(cause);
      return null;
    } finally {
      inFlight.current = false;
      if (live.current) {
        setBusy(false);
        if (["designate", "revoke", "prepare-approver", "approve-request", "apply-approval"].includes(action)) { setPin(""); setConfirmPin(""); }
      }
    }
  }

  useEffect(() => {
    if (previousTarget.current === targetId) return;
    previousTarget.current = targetId;
    changeGeneration.current += 1;
    setPin(""); setConfirmPin(""); setError(null); setNotice("");
    if (!desktop && opened) {
      // Local-only cancellation; invalidates the previous employee's active request.
      void command({ action: "cancel-request" }).then((next) => { if (live.current) setState(next); }).catch((cause) => { if (live.current) setError(cause); });
    }
  }, [targetId, desktop, opened, command]);

  const directors = (desktop ? state?.staffMembers ?? [] : staffMembers).filter((staff) => staff.role === "director");
  const ownerId = approverId || (actor?.role === "director" ? actor.id : "") || getStaffId(directors[0]);
  const nativeReady = state && !busy;
  const pinReady = pin.length === 6;
  const blocked = busy;
  const pinField = (label, value, setter) => <label><span>{label}</span><input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={value} onChange={(event) => setter(normalizePinInput(event.target.value))} disabled={blocked} /></label>;
  const reasonField = <label><span>사유 · 고객정보나 PIN을 적지 마세요</span><input value={reason} maxLength={240} onChange={(event) => setReason(event.target.value)} disabled={blocked} placeholder="기기 로컬 사용 준비 / 기존 직원 복구" /></label>;

  return <details className="emergency-local-access" open={opened} onToggle={(event) => {
    const next = event.currentTarget.open;
    setOpened(next);
    if (next && !state && !inFlight.current) void run("status");
    if (!next) { setPin(""); setConfirmPin(""); }
  }}>
    <summary>{desktop ? "PC 부재 대비 · 원장 승인 기기" : "PC가 없을 때 · 원장 비상 승인"}</summary>
    <div className="emergency-local-content" aria-busy={busy}>
      <p>이미 등록된 기기에서 기존 직원의 로컬 사용만 준비합니다. 직원 추가·권한 상승·전체 매출 관리는 PC에 남습니다.</p>
      {error && <div className="emergency-message error" role="alert">{emergencyErrorMessage(error)}</div>}
      {notice && <div className="emergency-message" role="status">{notice}</div>}
      {busy && <p role="status">확인 중입니다. 파일 선택·공유 창이 열렸다면 그 창에서 이어서 진행하세요.</p>}
      <button type="button" disabled={busy} onClick={() => run("status")}>준비 상태 다시 확인</button>

      {desktop && state && <>
        <div className="emergency-message"><strong>{state.active ? "비상 승인 기기 지정됨" : "아직 지정하지 않았습니다"}</strong>
          {state.active && <p>{state.delegation?.payload?.approverStaff?.displayName} · {state.delegation?.payload?.approverDevice?.id}</p>}
        </div>
        <label><span>승인 담당 원장 · 기존 직원</span><select aria-label="승인 담당 원장 · 기존 직원" value={ownerId} onChange={(event) => setApproverId(event.target.value)} disabled={blocked}>
          <option value="">선택하세요</option>{directors.map((staff) => <option key={getStaffId(staff)} value={getStaffId(staff)}>{getStaffName(staff)}</option>)}
        </select></label>
        <label><span>원장이 사용할 등록된 폴드·태블릿</span><select aria-label="원장이 사용할 등록된 폴드·태블릿" value={deviceId} onChange={(event) => setDeviceId(event.target.value)} disabled={blocked}>
          <option value="">선택하세요</option>{(state.devices ?? []).map((device) => <option key={device.id} value={device.id}>{device.displayName || device.id} · {device.id}</option>)}
        </select></label>
        {pinField("현재 PC 로그인 직원의 PIN 재확인", pin, setPin)}{reasonField}
        <div className="emergency-actions">
          <button type="button" className="primary" disabled={!nativeReady || !ownerId || !deviceId || !pinReady || !reason.trim()} onClick={() => run("designate", { approverStaffId: ownerId, approverDeviceId: deviceId, pin, reason: reason.trim() })}>{state.active ? "지정·직원 명단 갱신" : "원장 승인 기기로 지정"}</button>
          {state.active && <button type="button" disabled={!nativeReady || !pinReady || !reason.trim()} onClick={() => run("revoke", { pin, reason: reason.trim() })}>이 비상 승인 지정 해제</button>}
        </div>
        <p>지정·갱신 후 폴드에서도 사전 준비를 완료하세요. 새 직원·기기를 추가하면 승인 명단도 갱신해야 합니다. 오프라인 중 전달되지 않은 퇴사·회수는 즉시 알 수 없습니다.</p>
      </>}

      {!desktop && state && <>
        <section className="emergency-step">
          <h3>이 기기의 직원 사용 준비</h3>
          {selectedStaff ? <p><strong>{getStaffName(selectedStaff)}</strong> · 이 직원의 로컬 사용을 요청합니다.</p> : <p>로그인 화면에서 사용할 직원을 먼저 선택해 주세요.</p>}
          {!state.requestPending && <button type="button" disabled={!nativeReady || !targetId || selectedStaff?.role === "hq"} onClick={() => run("create-request", { staffId: targetId })}>원장에게 승인 요청 만들기</button>}
          {state.requestPending && <>
            <p>요청을 만든 뒤 10분 안에 승인을 가져와 적용하세요. 승인 후 업무 사용에는 기간 제한이 없습니다.</p>
            <div className="emergency-actions">
              <button type="button" disabled={blocked} onClick={() => run("share-request")}>요청 파일 공유</button>
              <button type="button" disabled={blocked} onClick={() => run("import-approval")}>승인 파일 열기</button>
              <button type="button" disabled={blocked} onClick={() => run("cancel-request")}>요청 취소</button>
            </div>
          </>}
          {state.approvalReady && <>
            <p><strong>{state.approvalStaffName || getStaffName(selectedStaff)}</strong>의 승인을 확인했습니다. 이 기기에서 사용할 새 PIN을 정하세요. PC PIN은 바뀌지 않습니다.</p>
            {pinField("새 기기 PIN · 6자리", pin, setPin)}{pinField("새 기기 PIN 다시 입력", confirmPin, setConfirmPin)}
            <button type="button" className="primary" disabled={!nativeReady || !pinReady || pin !== confirmPin} onClick={() => run("apply-approval", { pin, confirmPin })}>기기 PIN 저장·사용 준비 완료</button>
          </>}
        </section>
        {state.approverReady && <section className="emergency-step">
          <h3>원장 승인하기 · {state.approverName}</h3>
          <p>이 기기에서 만든 요청은 바로 승인할 수 있습니다. 다른 기기의 요청은 파일을 열어 확인하세요.</p>
          <button type="button" disabled={blocked} onClick={() => run("import-request")}>직원의 요청 파일 열기</button>
          {state.importedRequest && !state.approvalReady && <>
            <div className="emergency-message"><strong>{state.importedRequest.staffName}</strong><p>대상 기기: {state.importedRequest.deviceName}</p><p>기존 역할의 로컬 사용만 승인합니다.</p></div>
            {pinField("사전 준비 때 확인한 원장 PIN", pin, setPin)}{reasonField}
            <button type="button" className="primary" disabled={!nativeReady || !pinReady || !reason.trim()} onClick={() => run("approve-request", { pin, reason: reason.trim() })}>확인한 직원·기기 사용 승인</button>
          </>}
          {state.approvalShareReady && <button type="button" disabled={blocked} onClick={() => run("share-approval")}>승인 파일을 직원 기기로 공유</button>}
        </section>}
        <details className="emergency-prerequisite"><summary>원장 기기 사전 준비 · PC가 정상일 때 한 번</summary>
          <p>PC 설정에서 지정한 원장과 이 기기를 선택했는지 먼저 확인하세요. PC 앱과 같은 공유기에 연결한 뒤 원장 PIN으로 준비합니다. 일반 직원에게 승인 권한이 생기는 기능은 아닙니다.</p>
          <label><span>PC에서 지정한 원장</span><select aria-label="PC에서 지정한 원장" disabled={blocked} value={ownerId} onChange={(event) => setApproverId(event.target.value)}>
            <option value="">선택하세요</option>{directors.map((staff) => <option key={getStaffId(staff)} value={getStaffId(staff)}>{getStaffName(staff)}</option>)}
          </select></label>
          {pinField("지정 원장의 PC PIN", pin, setPin)}
          <button type="button" disabled={!nativeReady || !ownerId || !pinReady} onClick={() => run("prepare-approver", { staffId: ownerId, pin })}>이 폴드의 원장 비상 승인 준비</button>
        </details>
        <p>공유할 파일에는 고객기록·PIN·비밀키가 없습니다. 다른 기기로 보내려면 휴대폰의 근거리 공유나 파일 전달을 이용하세요. PC와의 최초 등록이나 삭제된 앱 데이터 복구를 대신하지 않습니다.</p>
      </>}
    </div>
  </details>;
}
