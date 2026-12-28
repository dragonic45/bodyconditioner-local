import { LOCAL_DISTRIBUTION } from "./domain/appEdition.js";
import { useEffect, useRef, useState } from "react";
import {
  getInstallPortalTargetLabel,
  mobileInstallerClient as client,
  mobileInstallerEnvironment,
  selectPreferredInstallPortalTargetIndex,
  usbInstallReadiness,
} from "./native/mobileInstallerClient.js";
import { useSettingsConfirmation } from "./SettingsConfirmation.jsx";
import { getOperatorConnectionMessage } from "./operatorConnectionHelp.js";
import { AndroidTrialInstallResult } from './AndroidTrialInstallResult.jsx';
import { AndroidUpdateControls } from './PairedAndroidUpdate.jsx';
import { PUBLIC_DISTRIBUTION } from './domain/appEdition.js';
import "./mobileInstaller.css";

function readableExpiry(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "10분 후 자동 종료";
  return `${date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}까지`;
}

const showUsbRecovery = !LOCAL_DISTRIBUTION ||
  (typeof __BC_HAS_LOCAL_USB__ !== "undefined" && __BC_HAS_LOCAL_USB__);

export const MobileInstallAssistant = PUBLIC_DISTRIBUTION ? () => null : MobileInstallAssistantContent;

function MobileInstallAssistantContent({ role = "therapist", lockedDesktopRecovery = false, prepareAndroidTrialUpdate, androidTrialInstallation }) {
  const environment = mobileInstallerEnvironment();
  const manager = ["director", "hq"].includes(role);
  const windows = environment === "windows";
  const lockedRecovery = windows && lockedDesktopRecovery;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [status, setStatus] = useState(null);
  const [portal, setPortal] = useState(null);
  const [portalTarget, setPortalTarget] = useState(0);
  const portalTargetTouchedRef = useRef(false);
  const [devices, setDevices] = useState([]);
  const [serial, setSerial] = useState("");
  const serialRef = useRef("");
  const [inspection, setInspection] = useState(null);
  const [trialStatus, setTrialStatus] = useState(null);
  const [trialDownloaded, setTrialDownloaded] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(null);
  const [portalCheckFailed, setPortalCheckFailed] = useState(false);
  const [confirm, confirmation] = useSettingsConfirmation();
  const manifest = status?.installerApk;
  const selectedPortalTarget = portal?.targets?.[portalTarget] ?? portal?.targets?.[0] ?? null;
  const preferredPortalTarget = selectPreferredInstallPortalTargetIndex(portal?.targets);

  useEffect(() => {
    if (!windows || !portal?.active) return undefined;
    let cancelled = false;
    let timer;
    const expiresAt = portal.expiresAt;
    const poll = async () => {
      try {
        const next = await client.lanPortalStatus();
        if (cancelled) return;
        setPortalCheckFailed(false);
        setPortal((current) => {
          if (!current?.active || current.expiresAt !== expiresAt) return current;
          if (!next?.active) return null;
          return next.expiresAt === expiresAt ? next : current;
        });
      } catch {
        if (!cancelled) setPortalCheckFailed(true);
      } finally { if (!cancelled) timer = globalThis.setTimeout(poll, 3000); }
    };
    timer = globalThis.setTimeout(poll, 1000);
    return () => { cancelled = true; globalThis.clearTimeout(timer); };
  }, [windows, portal?.active, portal?.expiresAt]);

  useEffect(() => {
    if (!portal?.active || portalTargetTouchedRef.current) return;
    setPortalTarget(preferredPortalTarget);
  }, [portal?.active, preferredPortalTarget]);

  useEffect(() => {
    const expiresAt = Date.parse(portal?.expiresAt ?? "");
    if (!portal?.active || !Number.isFinite(expiresAt)) return undefined;
    const timeout = globalThis.setTimeout(() => {
      setPortal(null);
      setPortalTarget(0);
      setMessage("설치 QR이 만료되었습니다. 필요하면 새 QR을 만들어주세요.");
    }, Math.max(0, expiresAt - Date.now()) + 250);
    return () => globalThis.clearTimeout(timeout);
  }, [portal?.active, portal?.expiresAt]);

  const run = async (label, action) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setMessage(label);
    try { await action(); }
    catch (failure) { setError(failure); setMessage(""); }
    finally { busyRef.current = false; setBusy(false); }
  };

  const createInstallQr = () => run("휴대폰 설치 QR을 만들고 있습니다…", async () => {
    const next = await client.openLanPortal();
    portalTargetTouchedRef.current = false;
    setPortal(next);
    setPortalTarget(selectPreferredInstallPortalTargetIndex(next?.targets));
    setMessage("휴대폰 카메라로 QR을 비추고 나타나는 주소를 열어주세요.");
  });

  const closeInstallQr = () => run("설치 QR을 닫고 있습니다…", async () => {
    await client.closeLanPortal();
    portalTargetTouchedRef.current = false;
    setPortal(null);
    setPortalTarget(0);
    setMessage("설치 QR을 닫았습니다. 이미 내려받은 파일에는 영향을 주지 않습니다.");
  });

  const refreshUsb = () => run("PC 설치 파일과 USB 기기를 확인하고 있습니다…", async () => {
    const next = await client.status();
    setStatus(next);
    const found = await client.devices();
    setDevices(found.devices || []);
    setInspection(null);
    setSerial("");
    serialRef.current = "";
    setMessage(found.devices?.length ? "USB 복구 설치에 사용할 기기 한 대를 선택해주세요." : "USB 기기가 없습니다. QR 설치가 어려울 때만 케이블 연결을 확인해주세요.");
  });

  const runTrial = (stage) => run(stage === 'check' ? '매장관리자가 선택한 시험 버전을 확인하고 있습니다…'
    : stage === 'download' ? '선택된 시험 버전을 받고 검증하고 있습니다…' : '현재 선택과 자료 상태를 다시 확인하고 있습니다…', async () => {
    if (typeof prepareAndroidTrialUpdate !== 'function') throw Object.assign(new Error('현재 자료 상태를 확인할 수 없습니다.'), { code: 'ANDROID_RUNTIME_CONTEXT_UNAVAILABLE' });
    try {
      await prepareAndroidTrialUpdate(stage, async ({ observation, databaseObservation }) => {
      if (stage === 'check') {
        setTrialDownloaded(null);
        const next = await client.checkSelectedUpdate(observation);
        setTrialStatus(next);
        setMessage(next.available ? '이 등록 기기에 선택된 시험 버전을 확인했습니다. 기존 기록을 보존하는 업데이트입니다.'
          : '현재 이 기기에 안내할 시험 버전이 없습니다.');
      } else if (stage === 'download') {
        setTrialDownloaded(null);
        const next = await client.downloadSelectedUpdate(trialStatus, observation);
        setTrialDownloaded(next);
        setMessage('시험 버전 파일 검증 완료. 설치 승인 전에 매장 선택과 자료 상태를 다시 확인합니다.');
      } else {
        const next = await client.installSelectedUpdate(trialDownloaded, observation, databaseObservation);
        setTrialDownloaded(next);
        setMessage(next.status === 'consent_required' ? '설치 허용 설정을 승인한 뒤 돌아와 시험 버전 설치 승인을 다시 눌러주세요.'
          : 'Android 설치 확인 창을 열었습니다. 휴대폰에서 승인한 뒤 앱을 다시 열어 설치 버전을 확인해주세요.');
        if (next.status !== 'consent_required') await androidTrialInstallation?.refresh?.();
      }
      });
    } catch (failure) { setTrialStatus(null); setTrialDownloaded(null); throw failure; }
  });

  const selectDevice = (value) => {
    setSerial(value);
    serialRef.current = value;
    setInspection(null);
    if (!value) return;
    void run("선택한 기기의 설치 상태를 확인하고 있습니다…", async () => {
      const inspected = await client.inspect(value);
      if (serialRef.current !== value) return;
      setInspection(inspected);
      setMessage(inspected.deviceState !== "device" ? "휴대폰에서 USB 연결 허용을 확인해주세요."
        : inspected.upgradeAllowed ? "선택한 기기에 설치할 수 있습니다." : "이미 같거나 더 높은 버전이거나, 이 기기와 호환되지 않습니다.");
    });
  };

  const installUsb = () => run("설치 대상을 확인하고 있습니다…", async () => {
    if (!await confirm(`선택한 기기(${serial.slice(-6)})에 바디컨디셔너 ${manifest.versionName}을 설치할까요? 휴대폰의 입력을 먼저 저장해주세요. 기존 앱과 기록을 삭제하지 않는 업데이트 방식입니다.`)) {
      setMessage("설치를 취소했습니다.");
      return;
    }
    setMessage("설치 중입니다. 케이블을 빼지 말고 휴대폰의 승인 요청을 확인해주세요.");
    const result = await client.installUsb(serial, manifest);
    setMessage(`설치 완료 · ${result.versionName}. 휴대폰에서 바디컨디셔너를 열어주세요.`);
    setInspection(await client.inspect(serial));
  });

  if (environment === "windows" && !manager && !lockedRecovery) return null;
  return <details className="mobile-install-assistant">
    <summary>{environment === "android" ? "앱 업데이트" : lockedRecovery ? "휴대폰 앱 설치·복구" : "휴대폰 앱 설치·업데이트"}</summary>
    <div className="mobile-install-body">
      <p>{lockedRecovery
        ? "직원 명단을 불러오지 못해도 설치 파일은 받을 수 있습니다. 이 QR은 10분 동안 앱 설치 파일만 제공하며 고객정보·직원 PIN에는 접근하지 않습니다."
        : "개인용·업무 겸용·매장 공용 기기를 모두 사용할 수 있습니다. 앱 데이터는 매장 PC와 연결하며, 개인 기기를 초기화하거나 관리 기기로 전환하지 않습니다."}</p>
      {environment === "browser" ? <p role="status">설치된 Windows 프로그램의 설정 → 장치 운영에서 도우미를 열어주세요. 브라우저 시안에서는 기기 설치를 실행하지 않습니다.</p> : windows ? <>
        <section className="lan-install-section" aria-labelledby="lan-install-title">
          <div>
            <strong id="lan-install-title">처음 설치할 때 · 카메라로 QR 읽기</strong>
            <p>PC 프로그램을 켜고 휴대폰을 평소 매장 Wi-Fi에 연결하세요. QR을 카메라로 읽고 설치를 승인하면 됩니다. USB 케이블·개발자 옵션은 필요하지 않습니다.</p>
            <p>이미 앱이 있다면 휴대폰에서 새 버전 안내를 확인하세요. 자동 안내가 없는 앱은 설정 → ‘앱 업데이트’에서 직접 확인할 수 있습니다.</p>
            <details className="ordinary-wifi-help"><summary>평소 Wi-Fi에서 페이지가 열리지 않을 때</summary>
              <p>휴대폰 Wi-Fi를 전용망으로 바꿀 필요는 없습니다. PC에 Wi-Fi 기능이 있다면 아래 설정에서 휴대폰과 같은 평소 매장 Wi-Fi를 선택한 뒤, 돌아와 새 설치 QR을 만드세요. 랜선은 그대로 두어도 됩니다.</p>
              <p>이 버튼은 설정 화면만 엽니다. 연결할 Wi-Fi와 최초 비밀번호는 Windows에서 직접 선택·승인하며, 프로그램은 비밀번호를 읽거나 방화벽을 바꾸지 않습니다. 매장의 기기 간 통신이 차단된 경우에는 별도 확인이 필요합니다.</p>
              <button type="button" className="secondary-button" disabled={busy} onClick={() => run("PC Wi-Fi 설정을 열고 있습니다…", async () => { await client.openPcWifiSettings(); setMessage("Windows에서 휴대폰과 같은 평소 Wi-Fi를 선택한 뒤 돌아와 ‘새 설치 QR 만들기’를 눌러주세요."); })}>PC Wi-Fi 설정 열기</button>
            </details>
          </div>
          <button type="button" className="primary-button" disabled={busy} onClick={createInstallQr}>{portal?.active ? "새 설치 QR 만들기" : "10분 설치 QR 만들기"}</button>
          {portal?.active && selectedPortalTarget && <div className="install-qr-card">
            {portal.targets.length > 1 && <div className="install-target-tabs" role="group" aria-label="설치 연결 선택">
              {portal.targets.map((target, index) => <button type="button" key={target.id} aria-pressed={portalTarget === index} onClick={() => { portalTargetTouchedRef.current = true; setPortalTarget(index); }}>{getInstallPortalTargetLabel(portal.targets, index, preferredPortalTarget)}</button>)}
            </div>}
            <img src={selectedPortalTarget.qrImageDataUrl} alt={`${selectedPortalTarget.label} Android 설치 페이지 QR`} />
            <strong>바디컨디셔너 {portal.versionName}</strong>
            <p>{readableExpiry(portal.expiresAt)} · 휴대폰 기본 카메라로 스캔</p>
            <p role="status">{portalCheckFailed ? "PC 설치 서비스의 상태를 다시 확인하지 못했습니다. PC 앱을 확인해주세요."
              : selectedPortalTarget.pageRequests > 0 ? "이 연결로 설치 페이지 요청을 받았습니다. 휴대폰에서 다운로드·설치를 확인해주세요."
                : "PC 준비 완료 · 이 연결의 설치 페이지 요청은 아직 없습니다."}</p>
            <small>페이지 요청 확인은 설치·동기화 완료를 뜻하지 않습니다.</small>
            {portal.targets.length > 1 && <small>먼저 ‘기본’ 연결을 이용하세요. 페이지가 열리지 않으면 휴대폰 Wi-Fi를 그대로 두고 다른 ‘매장 연결’을 선택해보세요. ‘PC 직접 연결 · 보조’는 별도로 전용망을 선택한 경우에만 사용합니다.</small>}
            <small>설치 페이지가 열리지 않으면 PC 프로그램과 평소 Wi-Fi 연결을 확인하고 다시 읽어주세요. 계속되면 문제번호 302를 알려주세요.</small>
            <button type="button" className="quiet-button" disabled={busy} onClick={closeInstallQr}>설치 QR 닫기</button>
          </div>}
        </section>

        {manager && !showUsbRecovery && <details className="usb-recovery">
          <summary>QR을 읽을 수 없을 때</summary>
          <div className="usb-recovery-body">
            <p>PC에서 설치 ZIP의 압축을 풀고 Android 폴더의 APK 파일을 기기에 옮겨 여세요. 홈페이지의 ‘차팅프로그램’에서 기기로 직접 내려받아도 됩니다.</p>
            <p>기존 앱은 삭제하지 마세요. 설치 후 같은 매장 Wi-Fi에서 PC 연결 상태를 확인하세요.</p>
          </div>
        </details>}
        {manager && showUsbRecovery && <details className="usb-recovery">
          <summary>USB 복구 설치 (QR이 안 될 때)</summary>
          <div className="usb-recovery-body">
            <ol><li>기기의 입력을 저장하고 USB 케이블로 PC에 연결합니다.</li><li>최초 한 번 휴대폰에서 USB 디버깅 연결을 승인합니다.</li><li>기기 확인 → 기기 선택 → 설치를 누릅니다.</li></ol>
            <details><summary>Galaxy에서 USB 디버깅을 처음 켜는 방법</summary><p>휴대폰 설정 → 휴대전화 정보 → 소프트웨어 정보 → ‘빌드번호’를 7번 눌러 개발자 옵션을 표시합니다. 설정 → 개발자 옵션 → USB 디버깅을 켜고, USB 연결 후 ‘이 컴퓨터의 USB 디버깅 허용’을 승인하세요. 설치 후 USB 디버깅은 꺼도 됩니다.</p><p>Play Protect나 보안 검사를 끄도록 요구하지 않습니다.</p></details>
            <button type="button" disabled={busy} onClick={refreshUsb}>설치 파일·USB 기기 확인</button>
            {manifest?.versionName && <p>PC 제공 버전 <strong>{manifest.versionName}</strong></p>}
            {devices.length > 0 && <label>설치할 기기<select value={serial} onChange={(event) => selectDevice(event.target.value)} disabled={busy}><option value="">기기 한 대 선택</option>{devices.map((device) => <option key={device.serial} value={device.serial}>{device.model || "Android 기기"} · {device.serial.slice(-6)} · {device.state === "device" ? "연결됨" : device.state === "unauthorized" ? "휴대폰 승인 필요" : "연결 확인 필요"}</option>)}</select></label>}
            {inspection && <p>현재 설치: {inspection.installed ? `버전 코드 ${inspection.installedVersionCode}` : "설치 전"} · 호환성 {inspection.abiCompatible ? "확인" : "확인 필요"}<br />서명이 다르면 기존 앱을 지우지 않고 Android 설치 단계에서 중단합니다.</p>}
            <button type="button" className="primary-button" disabled={!usbInstallReadiness({ manifest, inspection, serial, manager, busy })} onClick={installUsb}>선택한 기기에 설치·업데이트</button>
          </div>
        </details>}
      </> : <>
        {!LOCAL_DISTRIBUTION && environment === 'android' && <section aria-label="선택된 시험 업데이트">
          <strong>매장관리자가 선택한 시험 업데이트</strong>
          <p>선택된 등록 기기에서만 안내합니다. 입력을 저장하고 진행 중인 전송이 끝난 뒤 확인하세요. 저장된 미전송 기록은 유지하며, 설치는 휴대폰에서 직접 승인합니다.</p>
          <AndroidTrialInstallResult view={androidTrialInstallation} disabled={busy} />
          <button type="button" disabled={busy || typeof prepareAndroidTrialUpdate !== 'function'} onClick={() => runTrial('check')}>선택된 시험 버전 확인</button>
          {trialStatus?.available && <p>시험 버전 <strong>{trialStatus.metadata.versionName}</strong> · 앱 코드 {trialStatus.metadata.versionCode}</p>}
          {trialStatus?.available && <button type="button" disabled={busy} onClick={() => runTrial('download')}>선택된 시험 버전 받기</button>}
          {trialDownloaded?.requiresUnknownAppConsent && <button type="button" disabled={busy} onClick={() => run('휴대폰 설정을 열고 있습니다…', async () => { await client.openSettings(); setMessage('설정을 승인한 뒤 돌아와 시험 버전 설치 승인을 다시 눌러주세요.'); })}>시험 버전 설치 허용 설정 열기</button>}
          {trialDownloaded && <button type="button" disabled={busy} onClick={() => runTrial('install')}>시험 버전 설치 승인 화면 열기</button>}
        </section>}
        <p>등록된 PC에 연결하면 새 버전을 확인합니다. 기록을 저장한 뒤 휴대폰에서 설치를 승인해 주세요.</p>
        <AndroidUpdateControls />
      </>}
      {message && <p role="status" aria-live="polite">{message}</p>}
      {error && <div role="alert"><p>{getOperatorConnectionMessage(error, { context: "update", platform: environment })}</p></div>}
      {confirmation}
    </div>
  </details>;
}
