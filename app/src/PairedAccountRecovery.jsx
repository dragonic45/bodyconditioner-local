import { useEffect, useRef, useState } from "react";
import { QrCode } from "@phosphor-icons/react";
import { getStaffDirectoryErrorMessage } from "./staffIdentityUi.js";
import { LanConnectionApproval } from "./LanConnectionApproval.jsx";

export function PairedAccountRecovery({ status, onRecover, onLanAction, disabled = false }) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lanBusy, setLanBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(null);
  const storageRetrySeen = useRef(false);
  useEffect(() => {
    if (status?.authorityStoragePending) {
      storageRetrySeen.current = true;
      setMessage("PC 등록은 확인됐습니다. 기기 기록 보관을 자동으로 다시 시도합니다. QR을 다시 읽거나 앱을 삭제하지 마세요.");
    } else if (storageRetrySeen.current) {
      storageRetrySeen.current = false;
      setError(null);
      setConfirmed(false);
      setMessage("기존 기록 보관과 PC 등록 확인을 마쳤습니다. 현재 직원의 PIN으로 사용 준비를 해주세요.");
    }
  }, [status?.authorityStoragePending]);
  if (status?.platform !== "android" || !status.paired || typeof onRecover !== "function") return null;
  const blocked = disabled || busy || status.identityRecoveryInProgress || status.authorityStoragePending || status.logoutPending || status.unpairConfirmationPending || status.networkCleanupPending;
  async function recover() {
    if (blocked || lanBusy || !confirmed) return;
    setBusy(true); setError(null); setMessage("");
    try {
      await onRecover({ confirmIdentityRecovery: true });
      setConfirmed(false);
      setMessage("현재 PC에 기기를 확인했습니다. 현재 직원의 PIN으로 사용 준비를 해주세요. 예전 직원의 기록은 별도 확인 후 전달합니다.");
    } catch (next) { setError(next); }
    finally { setBusy(false); }
  }
  return <details className="staff-login-reconnect paired-account-recovery" onToggle={(event) => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
    <summary>PC와 직원 명단이 다를 때 · 기존 기록 보존 복구</summary>
    {open && <LanConnectionApproval onAction={onLanAction} recovery disabled={blocked} onBusyChange={setLanBusy} />}
    <details className="lan-qr-fallback"><summary>자동 찾기가 안 될 때 · QR 대체 연결</summary>
      <p>PC에서 원장·실장·본사로 로그인한 뒤 설정 → 기기 연결·설치 → QR 대체 연결을 여세요. 기존 기록과 작성자는 보존합니다.</p>
      <label className="workspace-resolution-confirm"><input type="checkbox" checked={confirmed} disabled={blocked || lanBusy} onChange={(event) => setConfirmed(event.target.checked)} />현재 PC의 직원 명단을 사용하고, 예전 미전송 기록은 관리자가 확인하는 방식으로 복구합니다.</label>
      <button type="button" className="secondary-button" disabled={blocked || lanBusy || !confirmed} onClick={recover}><QrCode size={18} />{busy ? "등록 확인 중" : "기존 기록을 보존하고 PC QR 스캔"}</button>
    </details>
    {message && <p role="status">{message}</p>}
    {error && !status.authorityStoragePending && <p role="alert">{getStaffDirectoryErrorMessage(error, { platform: "android" })}</p>}
  </details>;
}
