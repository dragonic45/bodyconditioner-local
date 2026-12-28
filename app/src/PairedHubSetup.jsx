import { DeviceAccountEntry } from './DeviceAccountEntry.jsx';
import { ReleaseButton } from './LocalRelease.jsx';
import { LOCAL_DISTRIBUTION } from "./domain/appEdition.js";
import { useState } from "react";
import { Camera, ShieldCheck, WarningCircle, UserCircle, CaretRight } from "@phosphor-icons/react";
import { LanConnectionApproval } from "./LanConnectionApproval.jsx";
import { getOperatorConnectionIssue, getOperatorConnectionMessage } from "./operatorConnectionHelp.js";
import { MobileChartDemo } from "./MobileChartDemo.jsx";
import "./pairedHubSetup.css";

function localScanMessage(code) {
  switch (code) {
    case "QR_SCAN_CANCELLED":
      return "QR 스캔을 취소했습니다. 다시 스캔하거나 PC 주소로 찾을 수 있습니다.";
    case "QR_SCANNER_UNAVAILABLE":
      return "QR 스캐너를 사용할 수 없습니다. 카메라 사용 권한을 확인하거나 PC 주소로 찾아주세요.";
    case "QR_PAYLOAD_INVALID":
    case "QR_PAYLOAD_TOO_LARGE":
      return "PC 연결용 QR을 확인할 수 없습니다. PC의 ‘QR 대체 연결’에서 새 QR을 열고 다시 스캔하세요.";
    default: return null;
  }
}

export function PairedHubSetup({ onMember, pairedHub = {}, storageReady = false, storageError = null, lanPairedHubAction, pairPairedHubFromQr }) {
  const [busy, setBusy] = useState(false);
  const [lanBusy, setLanBusy] = useState(false);
  const [error, setError] = useState(null);
  const blocked = !storageReady || busy || Boolean(storageError || pairedHub.statusError);
  async function scan() {
    if (blocked || lanBusy || typeof pairPairedHubFromQr !== "function") return;
    setBusy(true); setError(null);
    try { await pairPairedHubFromQr(); }
    catch (next) { setError(next); }
    finally { setBusy(false); }
  }
  if (pairedHub.networkCleanupPending === true) return <main className="paired-setup-screen"><section className="paired-setup-card">
    <h1>연결정보 정리 중</h1>
    <p role="status">{getOperatorConnectionMessage({ code: "STORE_WIFI_SUGGESTION_CLEANUP_FAILED" }, { cleanupKind: "confirmed_unpair" })}</p>
    <p>저장한 기록은 유지됩니다. 앱을 다시 열면 남은 정리를 다시 시도합니다.</p>
  </section></main>;
  const demo = pairedHub.platform === "android" && pairedHub.paired === false && !pairedHub.customerHandoffActive
    && !pairedHub.identityRecoveryInProgress && !busy && !lanBusy && <MobileChartDemo />;
  const qrIssue = error && getOperatorConnectionIssue(error, { context: "login" });
  const scanMessage = LOCAL_DISTRIBUTION && localScanMessage(error?.code);
  const qrErrorMessage = qrIssue?.number === "102"
    ? "PC에 연결하지 못했습니다. PC 프로그램을 켜고 휴대폰을 평소 매장 Wi-Fi에 연결한 뒤 ‘PC 연결 QR 스캔’을 다시 눌러주세요. 계속되면 ‘문제번호 102’라고 알려주세요."
    : qrIssue?.message ?? (error && getOperatorConnectionMessage(error, { context: "login" }));
  return <main className="paired-setup-screen"><section className="paired-setup-card" aria-labelledby="paired-setup-title">
    {onMember && <section className="sf-member-intro" aria-label="계정으로 차팅 시작">
      <div><span>BODY CONDITIONER</span><h2>내 계정으로 차팅 시작</h2></div>
      <p>개인 회원은 PC 없이 이 기기에 차트를 보관합니다. 매장에 소속돼 있으면 매장 PC와 연결합니다.</p>
      <button type="button" disabled={blocked || lanBusy} onClick={onMember}>
        <UserCircle weight="duotone" size={24} aria-hidden="true" />바디컨디셔너 계정으로 로그인<CaretRight weight="bold" size={17} aria-hidden="true" />
      </button>
    </section>}
    {LOCAL_DISTRIBUTION && pairedHub.platform==='android' && pairedHub.paired===false && !pairedHub.customerHandoffActive &&
      !pairedHub.identityRecoveryInProgress && !pairedHub.unpairConfirmationPending &&
      <DeviceAccountEntry disabled={busy||lanBusy} label="PC 없이 이 기기에서 시작 · 회원가입"/>}
    <ReleaseButton blocked={blocked || lanBusy} />
    <div className="paired-setup-copy">
      <h1 id="paired-setup-title">매장 PC 연결</h1>
      <p>평소 사용하는 Wi-Fi를 그대로 두세요. 처음 한 번만 PC와 휴대폰에서 확인합니다.</p>
      {pairedHub.platform === "android" && <>
        <p><strong>직원용 휴대폰</strong>은 기기 연결을 승인받은 뒤 매장 PC에 등록된 본인 계정으로 로그인하세요.</p>
        <p><strong>고객용 태블릿</strong>은 관리자가 고객 전용으로 설정하며 고객 설문과 장부·서명에 사용합니다.</p>
      </>}
    </div>
    {!LOCAL_DISTRIBUTION && demo}
    <LanConnectionApproval onAction={lanPairedHubAction} disabled={blocked} onBusyChange={setLanBusy} />
    {!storageReady && <p role="status">기기의 기록 보관소를 준비하고 있습니다.</p>}
    {(storageError || pairedHub.statusError) && <p role="alert"><WarningCircle size={18} /> 기기 상태를 읽지 못했습니다. 앱을 다시 열어주세요. 문제번호 177</p>}
    <details className="lan-qr-fallback"><summary>자동 찾기가 안 될 때 · QR 대체 연결</summary>
      {LOCAL_DISTRIBUTION ? <p>앱 설치용 QR과 고객 설문용 QR은 기기 연결에 사용할 수 없습니다.</p>
        : pairedHub.platform === "android" && <p>설치 QR은 휴대폰 기본 카메라로 앱을 내려받을 때 사용합니다.</p>}
      <p>이미 설치한 이 앱을 PC에 연결하려면 PC 설정 → 기기 연결·설치 → QR 대체 연결을 열고 아래에서 스캔하세요.</p>
      <button className="secondary-button" type="button" disabled={blocked || lanBusy || typeof pairPairedHubFromQr !== "function"} onClick={scan}><Camera size={18} />{busy ? "QR 확인 중" : "PC 연결 QR 스캔"}</button>
      {scanMessage ? <p role={error.code === "QR_SCAN_CANCELLED" ? "status" : "alert"}>{scanMessage}</p>
        : qrErrorMessage && <p role="alert">{qrErrorMessage}</p>}
    </details>
    {LOCAL_DISTRIBUTION && demo}
    <div className="paired-setup-boundary"><ShieldCheck size={18} /><span>{LOCAL_DISTRIBUTION ? "매장 자료를 보려면 Wi-Fi에서 PC에 등록하고 직원 PIN을 입력하세요. 기기 전용 계정은 매장 자료와 분리됩니다." : "시험용 설치본 · 실제 고객정보 입력 금지"}</span></div>
  </section></main>;
}

export default PairedHubSetup;
