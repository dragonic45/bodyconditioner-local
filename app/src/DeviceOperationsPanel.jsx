import { LOCAL_DISTRIBUTION } from "./domain/appEdition.js";
import { IS_VALIDATION } from "./domain/appChannel.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppVersion } from "./AppVersion.jsx";
import {
  ArrowsClockwise,
  Bluetooth,
  CheckCircle,
  Clock,
  CloudCheck,
  CloudSlash,
  Database,
  DeviceTablet,
  FolderOpen,
  Info,
  LinkSimple,
  LockKey,
  Monitor,
  Plus,
  QrCode,
  ShieldCheck,
  WarningCircle,
  WifiHigh,
  XCircle,
} from "@phosphor-icons/react";
import {
  createPairingQrImageUrl,
  loadDesktopPairingQrSnapshot,
} from "./native/desktopPairingQrClient.js";
import {
  getNearbyHubCapability,
  getNearbyHubStatus,
  startNearbyHubAdvertisement,
} from "./native/nearbyHubClient.js";
import {
  getStoreHotspotStatus,
  prepareStoreHotspot,
} from "./native/storeHotspotClient.js";
import { StoreWifiSettings } from "./StoreWifiSettings.jsx";
import {
  createDeviceOperationIntentId,
  formatDeviceCount,
  formatDeviceOperationDateTime,
  getBackupPresentation,
  getDeviceActionAvailability,
  getDeviceHealthPresentation,
  getDeviceOperationsErrorPresentation,
  getDeviceSyncHeaderPresentation,
  getHubPresentation,
  getLocalStoragePresentation,
  getSyntheticLocalHubDraftStatus,
  isDeviceOperationsDraftDirty,
  isDeviceOperationsManager,
  normalizeSyntheticLocalHubDraft,
  projectDeviceOperationsCenter,
  resolveDeviceOperationsActor,
  SYNTHETIC_LOCAL_HUB_DEFAULTS,
} from "./deviceOperationsUi.js";
import "./deviceOperations.css";
import { MobileInstallAssistant } from "./MobileInstallAssistant.jsx";
import { PcConnectionPreparation } from "./PcConnectionPreparation.jsx";
import { getOperatorConnectionMessage } from "./operatorConnectionHelp.js";
import { SyncSupportDetails } from "./SyncSupportDetails.jsx";
import { safeSyncDiagnosticCode } from "./syncDiagnostics.js";
import { describeSyncCycleResult } from "./workspaceSyncUi.js";
import { DeviceSyncRequests } from "./DeviceSyncRequests.jsx";
import { DesktopLanApproval } from "./LanConnectionApproval.jsx";
import "./firstRunSetup.css";

const defaultNotify = () => {};
const defaultDirtyChange = () => {};
const PAIRING_QR_DISPLAY_SIZES = Object.freeze([
  { id: "compact", label: "작게" },
  { id: "regular", label: "보통" },
  { id: "large", label: "크게" },
]);
const PAIRING_QR_AUTO_REFRESH_WINDOW_MS = 60_000;

function StatusIcon({ state, size = 20 }) {
  if (["local_error", "failed", "conflict", "revoked", "lease_expired"].includes(state)) {
    return <WarningCircle size={size} weight="fill" />;
  }
  if (["hub_offline", "maintenance", "version_blocked", "legacy_blocked", "pending"].includes(state)) {
    return <CloudSlash size={size} weight="duotone" />;
  }
  if (["syncing", "preparing"].includes(state)) return <ArrowsClockwise size={size} className="device-spin" />;
  if (state === "synced") return <CheckCircle size={size} weight="fill" />;
  return <LinkSimple size={size} weight="duotone" />;
}

function TonePill({ tone = "neutral", children }) {
  return <span className={`device-tone-pill tone-${tone}`}>{children}</span>;
}

function StateNotice({ presentation, title = null, actions = null }) {
  return (
    <div className={`device-state-notice tone-${presentation.tone}`} role={presentation.tone === "danger" ? "alert" : "status"}>
      <StatusIcon state={presentation.key} size={22} />
      <div>
        <strong>{title ?? presentation.label}</strong>
        <span>{presentation.detail}</span>
      </div>
      {actions && <div className="device-state-notice-actions">{actions}</div>}
    </div>
  );
}

function SafetyBoundary({ cloudMode = false }) {
  if (LOCAL_DISTRIBUTION && !cloudMode) return (
    <aside className="device-safety-boundary" aria-label="직원 차팅 연결">
      <ShieldCheck size={23} weight="duotone" />
      <div>
        <span>매장 Wi-Fi · 직원 차팅</span>
        <strong>직원이 직접 사용할 기기만 승인하세요</strong>
        <p>등록한 휴대폰이나 태블릿에서 화면 잠금을 설정하고 ‘매장에서 준비’를 선택하세요. 본인 PIN으로 확인한 담당 차트만 최대 8시간 보관합니다. PC에는 선택한 초안만 추가됩니다.</p>
      </div>
    </aside>
  );
  return (
    <aside className="device-safety-boundary" aria-label="기술검증 안전 경계">
      <ShieldCheck size={23} weight="duotone" />
      <div>
        <span>{cloudMode ? "합성·암호화 클라우드 연결 검증" : "합성·로컬 연결 기술검증"}</span>
        <strong>실고객 운영 불가</strong>
        <p>{cloudMode
          ? "현재 단계는 합성 프로그램만 HTTPS로 동기화합니다. OS 보안저장소와 운영 인증 검증 전까지 실제 고객정보를 전송하지 않습니다."
          : "현재 단계는 합성 데이터로 매장 공유기와 PC 전용망의 자동 연결을 검증합니다. 운영 저장 암호화와 기기 키 검증 전에는 실제 고객정보를 입력하지 마세요."}</p>
      </div>
    </aside>
  );
}

function DesktopStoreNetworkCard({ onDirtyChange }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getStoreHotspotStatus();
      setStatus(next);
      setError(null);
    } catch (nextError) {
      setError(nextError);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (status?.nativeAvailable === false || status?.ready === true) return undefined;
    const poll = window.setInterval(loadStatus, 3_000);
    return () => window.clearInterval(poll);
  }, [loadStatus, status?.nativeAvailable, status?.ready]);

  const prepare = async () => {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const next = await prepareStoreHotspot();
      setStatus(next);
    } catch (nextError) {
      setError(nextError);
    } finally {
      setLoading(false);
    }
  };

  const ready = status?.ready === true;
  const nativeAvailable = status?.nativeAvailable !== false;
  return (
    <section className={`device-store-network-card${ready ? " ready" : ""}`} aria-labelledby="desktop-store-network-title">
      <div className="device-store-network-heading">
        <span className="device-store-network-icon"><WifiHigh size={25} weight="duotone" /></span>
        <div>
          <span className="device-section-eyebrow">LOCAL CONNECTION FALLBACK</span>
          <strong id="desktop-store-network-title">평소 Wi-Fi로 연결 · 보조 연결 준비</strong>
          <small>휴대폰을 평소 매장 Wi-Fi에 연결하세요. 동기화가 되지 않을 때만 동기화 창의 ‘다른 연결로 한 번 전송’을 이용하세요. 그동안 인터넷이 잠깐 끊길 수 있습니다.</small>
        </div>
      </div>
      <div className="device-store-network-actions">
        <TonePill tone={ready ? "success" : loading ? "active" : "warning"}>
          {ready ? <CheckCircle size={15} weight="fill" /> : <ArrowsClockwise size={15} className={loading ? "device-spin" : ""} />}
          {ready ? `대체망 준비됨 · 연결 ${status.connectedClients ?? 0}대` : loading ? "대체망 확인 중" : "대체망 복구 대기"}
        </TonePill>
        <button type="button" onClick={prepare} disabled={loading || !nativeAvailable}>
          <ArrowsClockwise size={17} className={loading ? "device-spin" : ""} /> 대체망 다시 준비
        </button>
      </div>
      <div className={`device-store-network-guide${ready ? " ready" : ""}`} role={error ? "alert" : "status"}>
        {error ? <WarningCircle size={20} weight="fill" /> : ready ? <ShieldCheck size={20} weight="duotone" /> : <Clock size={20} />}
        <span>{error?.message ?? status?.operatorMessage ?? (nativeAvailable ? "매장 공유기 연결을 우선 사용하며, PC 전용망은 대체 경로로 준비합니다." : "Windows 설치형 PC 앱에서 두 연결 경로를 자동 준비합니다.")}</span>
      </div>
      {nativeAvailable && <StoreWifiSettings onChanged={loadStatus} onDirtyChange={onDirtyChange} />}
    </section>
  );
}

function CloudDeviceInviteCard({ connected = false, createDeviceInvite = null, notify = defaultNotify }) {
  const [loading, setLoading] = useState(false);
  const [invite, setInvite] = useState(null);
  const [error, setError] = useState(null);

  const createInvite = async () => {
    if (loading || !connected || typeof createDeviceInvite !== "function") return;
    setLoading(true);
    setError(null);
    try {
      const result = await createDeviceInvite();
      setInvite(result);
      notify("폴더폰 추가 코드를 만들었습니다.");
    } catch (nextError) {
      setError(nextError);
      notify(nextError?.message ?? "폴더폰 추가 코드를 만들지 못했습니다.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="cloud-device-invite-card" aria-labelledby="cloud-device-invite-title">
      <div className="cloud-device-invite-heading">
        <span className="cloud-device-invite-icon"><CloudCheck size={25} weight="duotone" /></span>
        <div>
          <span className="device-section-eyebrow">ADD FOLD DEVICE</span>
          <strong id="cloud-device-invite-title">새 폴더폰 추가</strong>
          <small>폴더폰 앱에 아래 6자리 숫자만 입력하면 같은 매장에 연결됩니다.</small>
        </div>
      </div>
      {invite?.deviceCode ? (
        <div className="cloud-device-invite-result" role="status">
          <span>기기 추가 코드</span>
          <strong aria-label={`기기 추가 코드 ${String(invite.deviceCode).split("").join(" ")}`}>{invite.deviceCode}</strong>
          <small>{formatPairingExpiry(invite.expiresAt)}까지 · 한 번만 사용</small>
          <button type="button" onClick={createInvite} disabled={loading}><ArrowsClockwise size={17} /> 새 코드 만들기</button>
        </div>
      ) : (
        <button type="button" className="cloud-device-invite-button" onClick={createInvite} disabled={loading || !connected}>
          {loading ? <ArrowsClockwise size={18} className="device-spin" /> : <Plus size={18} />}
          {loading ? "코드 만드는 중" : connected ? "6자리 코드 만들기" : "연결 서비스 확인 중"}
        </button>
      )}
      {error && <div className="cloud-device-invite-error" role="alert"><WarningCircle size={19} weight="fill" /><span>{error.message}</span></div>}
    </section>
  );
}

function formatPairingExpiry(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "만료 시각 확인 필요";
  return new Intl.DateTimeFormat("ko-KR", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatPairingRemaining(value, nowMs = Date.now()) {
  const expiresAtMs = Date.parse(value);
  if (!Number.isFinite(expiresAtMs)) return "자동 갱신 대기";
  const remainingMs = expiresAtMs - nowMs;
  if (remainingMs <= 0) return "자동 갱신 중";
  const totalSeconds = Math.ceil(remainingMs / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes <= 0) return `${seconds}초 후 자동 갱신`;
  return `${minutes}분 ${String(seconds).padStart(2, "0")}초 후 자동 갱신`;
}

function nearbyFailureCopy(error) {
  const code = String(error?.code ?? "").toUpperCase();
  if (code === "BLUETOOTH_ADAPTER_NOT_FOUND") return "이 PC에서 Bluetooth 장치를 찾지 못했습니다.";
  if (code === "BLUETOOTH_RADIO_OFF") return "Windows Bluetooth가 꺼져 있습니다. 켜면 PC 앱이 자동으로 연결 준비를 재개합니다.";
  if (code.includes("BLE_GATT") || code === "BLE_PERIPHERAL_UNSUPPORTED") return "이 PC에서는 암호화된 Bluetooth 연결정보 전송을 열 수 없습니다. QR 대체 연결을 사용해 주세요.";
  if (code.startsWith("PAIRING_")) return error?.message ?? "PC 연결 도우미를 준비하지 못했습니다.";
  return error?.message ?? "자동 연결 준비를 시작하지 못했습니다. 아래에서 즉시 다시 준비하거나 QR 대체 방법을 사용할 수 있습니다.";
}

function DesktopNearbyPairingCard() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [remaining, setRemaining] = useState(0);

  const refreshStatus = useCallback(async ({ capability = false } = {}) => {
    try {
      const nextStatus = capability
        ? await getNearbyHubCapability()
        : await getNearbyHubStatus();
      setStatus(nextStatus);
      setRemaining(nextStatus.expiresInSeconds ?? 0);
      setError(null);
    } catch (nextError) {
      setError(nextError);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (status?.nativeAvailable === false || status?.advertising === true) return undefined;
    const poll = window.setInterval(() => refreshStatus(), 3_000);
    return () => window.clearInterval(poll);
  }, [refreshStatus, status?.advertising, status?.nativeAvailable]);

  useEffect(() => {
    if (!status?.advertising) return undefined;
    const tick = window.setInterval(() => {
      setRemaining((current) => {
        if (current <= 1) {
          window.clearInterval(tick);
          refreshStatus();
          return 0;
        }
        return current - 1;
      });
    }, 1_000);
    return () => window.clearInterval(tick);
  }, [refreshStatus, status?.advertising]);

  const start = async () => {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const nextStatus = await startNearbyHubAdvertisement();
      setStatus(nextStatus);
      setRemaining(nextStatus.expiresInSeconds ?? 60);
    } catch (nextError) {
      setError(nextError);
    } finally {
      setLoading(false);
    }
  };

  const supported = status?.nativeAvailable !== false
    && status?.supported === true
    && status?.peripheralRoleSupported === true
    && status?.gattPeripheralSupported === true;
  const ready = status?.advertising === true && status?.gattServiceActive === true && status?.connectable === true && status?.pairingTransportReady === true && remaining > 0;

  return (
    <section className={`device-nearby-pairing-card${ready ? " ready" : ""}`} aria-labelledby="desktop-nearby-pairing-title">
      <div className="device-nearby-pairing-heading">
        <span className="device-nearby-pairing-icon"><Bluetooth size={25} weight="bold" /></span>
        <div>
          <span className="device-section-eyebrow">BLUETOOTH PROVISIONING</span>
          <strong id="desktop-nearby-pairing-title">새 기기 연결</strong>
          <small>60초 동안만 암호화·인증된 Bluetooth 연결정보 전송을 열며, 고객·차팅 데이터는 전송하지 않습니다.</small>
        </div>
      </div>

      <div className="device-nearby-pairing-actions">
        {ready ? (
          <>
            <TonePill tone="success"><Bluetooth size={15} /> 새 기기 연결 {remaining}초</TonePill>
            <button type="button" className="secondary" onClick={start} disabled={loading}>60초 다시 열기</button>
          </>
        ) : (
          <button type="button" className="primary" onClick={start} disabled={loading || !supported}>
            {loading ? <ArrowsClockwise size={18} className="device-spin" /> : <Bluetooth size={18} />}
            {loading ? "로컬망·PC 연결 준비 중" : "새 기기 연결 · 60초"}
          </button>
        )}
      </div>

      {ready && (
        <div className="device-nearby-pairing-guide" role="status">
          <CheckCircle size={21} weight="fill" />
          <div>
            <strong>폴더블의 ‘PC 연결’ 요청을 기다리고 있습니다.</strong>
            <span>Bluetooth는 처음 기기를 등록할 때만 사용합니다. 등록 후에는 평소 매장 Wi-Fi로 기록을 암호화하여 주고받습니다.</span>
          </div>
        </div>
      )}

      {!loading && !supported && !error && (
        <div className="device-nearby-pairing-warning" role="status">
          <WarningCircle size={20} weight="fill" />
          <span>{status?.nativeAvailable === false ? "Windows 설치형 PC 앱에서 사용할 수 있습니다." : status?.fallbackReason ?? "이 PC는 Bluetooth GATT peripheral을 지원하지 않습니다. 아래 QR 대체 연결을 사용해 주세요."}</span>
        </div>
      )}
      {error && (
        <div className="device-nearby-pairing-warning" role="alert">
          <WarningCircle size={20} weight="fill" />
          <span>{nearbyFailureCopy(error)}</span>
          <button type="button" onClick={() => refreshStatus({ capability: true })}>다시 확인</button>
        </div>
      )}
    </section>
  );
}

function DesktopPairingQrCard() {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(null);
  const [displaySize, setDisplaySize] = useState("compact");
  const [clockMs, setClockMs] = useState(() => Date.now());
  const loadingRef = useRef(false);
  const imageUrl = useMemo(
    () => snapshot?.svg ? createPairingQrImageUrl(snapshot.svg) : null,
    [snapshot],
  );
  const remainingLabel = useMemo(
    () => snapshot?.expiresAt ? formatPairingRemaining(snapshot.expiresAt, clockMs) : "자동 갱신 대기",
    [clockMs, snapshot?.expiresAt],
  );

  const loadQr = useCallback(async ({ refresh = false } = {}) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setExpanded(true);
    setLoading(true);
    setError(null);
    try {
      const nextSnapshot = await loadDesktopPairingQrSnapshot({ refresh });
      setSnapshot(nextSnapshot);
      setClockMs(Date.now());
    } catch (nextError) {
      setSnapshot(null);
      setError(nextError);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!expanded || !snapshot?.expiresAt) return undefined;
    const tick = window.setInterval(() => setClockMs(Date.now()), 1_000);
    return () => window.clearInterval(tick);
  }, [expanded, snapshot?.expiresAt]);

  useEffect(() => {
    if (!expanded || !snapshot?.expiresAt || error) return undefined;
    const expiresAtMs = Date.parse(snapshot.expiresAt);
    if (!Number.isFinite(expiresAtMs)) return undefined;
    const refreshInMs = Math.max(1_000, expiresAtMs - Date.now() - PAIRING_QR_AUTO_REFRESH_WINDOW_MS);
    const refreshTimer = window.setTimeout(() => {
      loadQr({ refresh: true });
    }, refreshInMs);
    return () => window.clearTimeout(refreshTimer);
  }, [error, expanded, loadQr, snapshot?.expiresAt]);

  const toggle = () => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    loadQr();
  };

  return (
    <section className={`device-pairing-qr-card${expanded ? " expanded" : ""}`} aria-labelledby="desktop-pairing-qr-title">
      <div className="device-pairing-qr-heading">
        <span className="device-pairing-qr-icon"><QrCode size={24} weight="duotone" /></span>
        <div>
          <span className="device-section-eyebrow">FOLD CONNECTION</span>
          <strong id="desktop-pairing-qr-title">새 폴더폰 연결 QR</strong>
          <small>처음 한 번 스캔하면 현재 매장 공유기에서 PC를 확인합니다. 이 QR은 휴대폰을 전용 Wi-Fi로 바꾸지 않습니다.</small>
        </div>
      </div>
      <button
        className="device-pairing-qr-toggle"
        type="button"
        aria-expanded={expanded}
        aria-controls="desktop-pairing-qr-content"
        onClick={toggle}
        disabled={loading}
      >
        {loading ? <ArrowsClockwise size={18} className="device-spin" /> : <QrCode size={18} />}
        {loading ? "QR 확인 중" : expanded ? "QR 닫기" : "폴더폰 연결 QR 보기"}
      </button>
      {expanded && (
        <div className="device-pairing-qr-content" id="desktop-pairing-qr-content">
          {error && (
            <div className="device-pairing-qr-error" role="alert">
              <WarningCircle size={21} weight="fill" />
              <div>
                <strong>PC 연결 QR을 다시 확인해주세요</strong>
                <span>{getOperatorConnectionMessage(error, { platform: "windows", context: "setup" })}</span>
                <small>‘다시 확인’을 눌러주세요. 복잡한 연결 코드나 Wi-Fi 비밀번호를 직접 입력하는 단계는 없습니다.</small>
              </div>
              <button type="button" onClick={() => loadQr()} disabled={loading}>다시 확인</button>
            </div>
          )}
          {snapshot && imageUrl && (
            <div className="device-pairing-qr-result">
              <div className="device-pairing-qr-visual">
                <div className={`device-pairing-qr-image-wrap size-${displaySize}`}>
                  <img src={imageUrl} alt="바디컨디셔너 Fold 앱 연결 QR" />
                </div>
                <div className="device-pairing-qr-size-control" role="group" aria-label="QR 표시 크기">
                  <span>QR 크기</span>
                  {PAIRING_QR_DISPLAY_SIZES.map((size) => (
                    <button
                      key={size.id}
                      type="button"
                      aria-pressed={displaySize === size.id}
                      onClick={() => setDisplaySize(size.id)}
                    >
                      {size.label}
                    </button>
                  ))}
                </div>
                <small className="device-pairing-qr-scan-hint">QR 전체와 흰 테두리가 카메라에 들어오지 않으면 <strong>작게</strong>를 선택하세요.</small>
              </div>
              <div className="device-pairing-qr-instructions">
                <TonePill tone={loading ? "active" : "success"}>{loading ? <ArrowsClockwise size={15} className="device-spin" /> : <ShieldCheck size={15} />} {loading ? "QR 갱신 중" : "일회용 QR 준비됨"}</TonePill>
                <ol>
                  <li>Fold 앱에서 <strong>PC 연결 QR 스캔</strong>을 누릅니다.</li>
                  <li>카메라에 QR의 <strong>흰 테두리까지 전부</strong> 들어오도록 맞춥니다.</li>
                  <li>휴대폰의 <strong>평소 Wi-Fi는 그대로</strong> 유지합니다.</li>
                  <li>연결 완료 후 직원 PIN 화면으로 이동합니다.</li>
                </ol>
                <dl>
                  <div><dt>만료</dt><dd>{formatPairingExpiry(snapshot.expiresAt)}</dd></div>
                  <div><dt>갱신</dt><dd>{remainingLabel}</dd></div>
                </dl>
                <button type="button" onClick={() => loadQr({ refresh: true })} disabled={loading}><ArrowsClockwise size={16} /> 새 QR 발급</button>
                <small>{LOCAL_DISTRIBUTION ? "이 PC와 매장 기기의 확인 문구를 대조하세요. 등록 QR은 공유하지 마세요." : "합성 데이터 연결 검증 전용 · QR 원문과 보안 키는 화면 밖에 별도로 저장하지 않습니다."}</small>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ConnectionPreparation({ loading }) {
  return (
    <div className="device-connection-preparation" role="status">
      <ArrowsClockwise size={21} className={loading ? "device-spin" : ""} />
      <div>
        <strong>{loading ? "장치 상태를 확인하고 있습니다" : "장치 운영 연결 준비 중"}</strong>
        <span>허브 API 미연결 기본값은 ‘허브 미구성’이며 동기화 완료로 표시하지 않습니다.</span>
      </div>
    </div>
  );
}

function SyntheticHubConnectionForm({
  connected,
  configuring,
  loading,
  onConfigure,
  onReload,
}) {
  const [draft, setDraft] = useState(() => normalizeSyntheticLocalHubDraft(SYNTHETIC_LOCAL_HUB_DEFAULTS));
  const status = getSyntheticLocalHubDraftStatus(draft);
  const patch = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const submit = (event) => {
    event.preventDefault();
    if (!status.valid || !connected || configuring) return;
    onConfigure(status.draft);
  };

  return (
    <form className="device-synthetic-hub-form" aria-label="합성 localhost 허브 연결" onSubmit={submit}>
      <div className="device-synthetic-hub-copy">
        <span className="device-section-eyebrow">SYNTHETIC HUB</span>
        <strong>PC localhost 허브 연결</strong>
        <small>합성 프로그램 동기화 기술검증용입니다. 실고객 운영·LAN 연결·암호화 백업은 아직 아닙니다.</small>
      </div>
      <label>
        <span>Endpoint</span>
        <input
          value={draft.endpoint}
          onChange={(event) => patch("endpoint", event.target.value)}
          inputMode="url"
          autoCapitalize="none"
          spellCheck={false}
        />
      </label>
      <label>
        <span>Realm</span>
        <input
          value={draft.realmId}
          onChange={(event) => patch("realmId", event.target.value)}
          autoCapitalize="none"
          spellCheck={false}
        />
      </label>
      <div className="device-synthetic-hub-actions">
        <button type="submit" disabled={!status.valid || !connected || configuring}>
          <LinkSimple size={17} />
          {configuring ? "연결 저장 중" : connected ? "합성 허브 연결" : "연결 API 준비 중"}
        </button>
        <button type="button" onClick={onReload} disabled={loading}>
          <ArrowsClockwise size={17} className={loading ? "device-spin" : ""} />
          상태 새로고침
        </button>
        <small className={status.valid ? "valid" : "invalid"}>{status.valid ? "127.0.0.1 demo realm만 허용" : status.reason}</small>
      </div>
    </form>
  );
}

function OverviewCard({ icon: Icon, label, value, detail, tone = "neutral", dateTime = null }) {
  return (
    <article className={`device-overview-card tone-${tone}`}>
      <span><Icon size={17} />{label}</span>
      <strong>{dateTime ? <time dateTime={dateTime} title={dateTime}>{value}</time> : value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function DeviceBadges({ device }) {
  return (
    <span className="device-row-badges">
      {device.isCurrent && <span>현재 기기</span>}
      {device.isHub && <span>PC 허브</span>}
    </span>
  );
}

function DeviceIdentity({ device }) {
  const Icon = device.kind === "pc_hub" || device.kind === "desktop_client" ? Monitor : DeviceTablet;
  return (
    <div className="device-row-identity">
      <span className="device-kind-icon"><Icon size={20} weight="duotone" /></span>
      <div>
        <strong>{device.displayName}</strong>
        <small>{device.kindLabel}</small>
        <DeviceBadges device={device} />
      </div>
    </div>
  );
}

function RetryButton({ device, retrying, connected, permissions, onRetry }) {
  const availability = getDeviceActionAvailability({ role: permissions.role, permissions: permissions.values, device });
  const disabled = !connected || retrying || !availability.canRetry;
  return (
    <button
      className="device-retry-button"
      type="button"
      disabled={disabled}
      onClick={() => onRetry(device, device?.isCurrent ? "current_device" : "device")}
    >
      <ArrowsClockwise size={16} className={retrying ? "device-spin" : ""} />
      {retrying ? "재시도 중" : connected ? "재시도" : "연결 준비 중"}
    </button>
  );
}

function CurrentDeviceCard({
  projection,
  role,
  retryConnected,
  retrying,
  onRetry,
}) {
  const device = projection.currentDevice ?? projection.devices?.[0] ?? null;
  const local = getLocalStoragePresentation(projection.localStorage);
  const hub = getHubPresentation(projection.hub);
  const sync = getDeviceSyncHeaderPresentation(projection, role);
  const fallbackDevice = device ?? {
    id: null,
    displayName: "현재 기기 연결 준비 중",
    kind: "unknown",
    kindLabel: "기기 정보 확인 중",
    isCurrent: true,
    registrationState: "pending",
  };

  return (
    <section className="device-current-card" aria-labelledby="device-current-title">
      <header>
        <div>
          <span className="device-section-eyebrow">CURRENT DEVICE</span>
          <h2 id="device-current-title">내 기기·동기화</h2>
          <p>상담 저장과 PC 허브 확인 상태를 분리해 보여줍니다.</p>
        </div>
        <TonePill tone={sync.tone}><StatusIcon state={sync.key} size={16} />{sync.label}</TonePill>
      </header>

      <div className="device-current-identity">
        <DeviceIdentity device={fallbackDevice} />
        <RetryButton
          device={fallbackDevice}
          retrying={retrying}
          connected={retryConnected && Boolean(device?.id)}
          permissions={{ role, values: projection.permissions }}
          onRetry={onRetry}
        />
      </div>

      <dl className="device-current-facts">
        <div><dt>기기 저장</dt><dd><TonePill tone={local.tone}>{local.label}</TonePill><small>{local.detail}</small></dd></div>
        <div><dt>PC 허브</dt><dd><TonePill tone={hub.tone}>{hub.label}</TonePill><small>{hub.detail}</small></dd></div>
        <div><dt>마지막 동기화</dt><dd><strong>{formatDeviceOperationDateTime(projection.sync.lastSuccessfulSyncAt, "동기화 기록 없음")}</strong><small>마지막 성공한 push·ack·pull 기준</small></dd></div>
        <div><dt>내 기기 작업</dt><dd><strong>대기 {formatDeviceCount(projection.sync.pendingCount)} · 실패 {formatDeviceCount(projection.sync.failedCount)}</strong><small>로컬 저장 결과와 별도 집계</small></dd></div>
      </dl>

      {projection.sync.hasConflictAttention && (
        <p className="device-therapist-attention" role="status"><WarningCircle size={18} /> 동기화 충돌은 실장·원장 확인이 필요합니다.</p>
      )}
      {projection.backup?.attentionRequired && (
        <p className="device-therapist-attention" role="status"><FolderOpen size={18} /> 백업 확인이 필요합니다. 실장·원장에게 알려주세요.</p>
      )}
      {sync.key === "hub_offline" && (
        <p className="device-offline-note"><CloudSlash size={18} /> 상담 기록은 이 기기에 계속 저장되며, 연결되면 자동으로 동기화를 다시 시도합니다.</p>
      )}
    </section>
  );
}

function DeviceTable({ projection, role, retryConnected, retryingKeys, onRetry }) {
  const appVersion = useAppVersion();
  const devices = projection.devices ?? [];
  if (devices.length === 0) {
    return (
      <div className="device-empty-state">
        <DeviceTablet size={28} weight="duotone" />
        <strong>현재 기기 상태를 확인하지 못했습니다</strong>
        <span>상태 새로고침으로 다시 확인해주세요.</span>
      </div>
    );
  }

  return (
    <div className="device-table-wrap">
      <table className="device-table">
        <caption className="device-visually-hidden">이 기기에서 확인한 상태</caption>
        <thead>
          <tr><th>기기</th><th>상태</th><th>마지막 접속</th><th>마지막 동기화</th><th>작업</th><th>버전</th><th>동작</th></tr>
        </thead>
        <tbody>
          {devices.map((device) => {
            const health = getDeviceHealthPresentation(device);
            const retryKey = device.id || "current";
            return (
              <tr key={retryKey}>
                <td data-label="기기"><DeviceIdentity device={device} /></td>
                <td data-label="상태"><TonePill tone={health.tone}>{health.label}</TonePill></td>
                <td data-label="마지막 접속"><time dateTime={device.lastSeenAt ?? undefined}>{formatDeviceOperationDateTime(device.lastSeenAt, "접속 기록 없음")}</time></td>
                <td data-label="마지막 동기화"><time dateTime={device.lastSuccessfulSyncAt ?? undefined}>{formatDeviceOperationDateTime(device.lastSuccessfulSyncAt, "동기화 기록 없음")}</time></td>
                <td data-label="작업"><span className="device-count-stack"><b>대기 {formatDeviceCount(device.pendingCount)}</b><b>실패 {formatDeviceCount(device.failedCount)}</b><b>충돌 {formatDeviceCount(device.conflictCount)}</b></span></td>
                <td data-label="버전">{device.isCurrent ? appVersion.version ?? "확인 안 됨" : (!device.appVersion || device.appVersion === "MVP") ? "확인 안 됨" : device.appVersion}</td>
                <td data-label="동작">
                  <div className="device-row-actions">
                    <RetryButton
                      device={device}
                      retrying={retryingKeys.has(retryKey)}
                      connected={retryConnected}
                      permissions={{ role, values: projection.permissions }}
                      onRetry={onRetry}
                    />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ManagerOperations({ projection, role, retryConnected, retryingKeys, onRetry }) {
  const sync = projection.sync;
  const backup = getBackupPresentation(projection.backup);
  const pending = sync.pendingCount;
  const failed = sync.failedCount;
  const conflicts = sync.conflictCount;
  const hasWork = (pending ?? 0) > 0 || (failed ?? 0) > 0;
  const failedRetrying = retryingKeys.has("failed");

  return (
    <>
      <section className="device-section" aria-labelledby="device-list-title">
        <header className="device-section-heading">
          <div><h2 id="device-list-title">이 기기에서 확인한 상태</h2><p>매장 전체 기기 목록이 아니라 이 기기에 저장된 상태입니다.</p></div>
        </header>
        <DeviceTable projection={projection} role={role} retryConnected={retryConnected} retryingKeys={retryingKeys} onRetry={onRetry} />
      </section>

      <div className="device-operation-grid">
        <section className="device-operation-card" aria-labelledby="device-sync-work-title">
          <header><span className="device-operation-icon"><ArrowsClockwise size={21} /></span><div><h2 id="device-sync-work-title">동기화 작업</h2><p>대기와 실패는 로컬 저장 성공과 별도로 처리합니다.</p></div></header>
          <dl>
            <div><dt>대기</dt><dd>{formatDeviceCount(pending)}</dd></div>
            <div><dt>실패</dt><dd>{formatDeviceCount(failed)}</dd></div>
            <div><dt>마지막 시도</dt><dd>{formatDeviceOperationDateTime(sync.lastAttemptAt, "시도 기록 없음")}</dd></div>
          </dl>
          <p className={hasWork ? "device-card-state warning" : "device-card-state success"}>
            {hasWork ? "입력 기록은 각 기기에 보존되어 있습니다." : pending === null || failed === null ? "동기화 집계 연결 준비 중" : "대기·실패 작업이 없습니다."}
          </p>
          <button
            className="device-card-action"
            type="button"
            disabled={!retryConnected || failedRetrying || (failed ?? 0) === 0}
            onClick={() => onRetry(null, "failed")}
          >
            <ArrowsClockwise size={17} className={failedRetrying ? "device-spin" : ""} />
            {failedRetrying ? "실패 작업 재시도 중" : retryConnected ? "실패 작업 다시 시도" : "재시도 연결 준비 중"}
          </button>
          {(sync.legacyBlockedCount ?? 0) > 0 && <p className="device-legacy-warning"><WarningCircle size={17} /> 이전 대기열 검토 필요 · 자동 전송하지 않음</p>}
        </section>

        <section className="device-operation-card" aria-labelledby="device-conflict-title">
          <header><span className="device-operation-icon danger"><WarningCircle size={21} /></span><div><h2 id="device-conflict-title">충돌함</h2><p>서로 다른 변경을 시각만으로 자동 선택하지 않습니다.</p></div></header>
          <div className="device-operation-primary">
            <strong>{formatDeviceCount(conflicts)}</strong>
            <span>{conflicts === 0 ? "검토할 충돌이 없습니다." : conflicts === null ? "충돌 집계 연결 준비 중" : "원본 두 버전을 보존한 검토 대기"}</span>
          </div>
          <small className="device-gate-copy">상단 ‘기록 맞추기’ 옆 상태를 눌러 고객별로 양쪽 기록을 비교할 수 있습니다.</small>
        </section>

        {(projection.backup.lastSuccessfulAt || projection.backup.destinationLabel
          || projection.backup.attentionRequired || projection.backup.lastFailureAt
          || projection.backup.lastFailureCode || !["unconfigured", "idle"].includes(projection.backup.state)) && <section className="device-operation-card" aria-labelledby="device-backup-title">
          <header><span className="device-operation-icon"><FolderOpen size={21} /></span><div><h2 id="device-backup-title">백업·복원</h2><p>검증 완료 전에는 백업 성공으로 표시하지 않습니다.</p></div></header>
          <div className="device-backup-state">
            <TonePill tone={backup.tone}>{backup.label}</TonePill>
            <strong>{formatDeviceOperationDateTime(projection.backup.lastSuccessfulAt, "백업 없음")}</strong>
            <span>{backup.detail}</span>
            <small>{projection.backup.destinationLabel ? `승인 위치 · ${projection.backup.destinationLabel}` : "백업 위치 연결 준비 중"}</small>
          </div>
          <small className="device-gate-copy">아직 자동 백업·복원은 제공되지 않습니다. 기기 간 동기화는 백업을 대신하지 않습니다.</small>
        </section>}
      </div>
    </>
  );
}

/**
 * StaffApp 공통 shell용 compact 상태 버튼.
 * onOpen은 총괄이 기존 changeNav("settings") 이탈 가드와 연결한다.
 */
export function DeviceSyncStatusControl({
  summary = null,
  role = "therapist",
  onOpen = null,
  className = "",
}) {
  const presentation = getDeviceSyncHeaderPresentation(summary, role);
  return (
    <button
      type="button"
      className={`device-sync-status-control tone-${presentation.tone} ${className}`.trim()}
      onClick={onOpen ?? undefined}
      disabled={typeof onOpen !== "function"}
      aria-label={`${presentation.label}${presentation.badge ? ` · ${presentation.badge}` : ""}. ${presentation.detail}`}
      title={presentation.detail}
    >
      <StatusIcon state={presentation.key} size={17} />
      <span>{presentation.label}</span>
      {presentation.badge && <small>{presentation.badge}</small>}
    </button>
  );
}

/**
 * 1차 UI prop 계약:
 * - loadDeviceOperationsCenter({ scope: "current_device" | "store" }, actor)
 * - retryDeviceSync({ scope, deviceId, intentId }, actor)
 * 위험 동작은 보안·복구 계층이 준비되기 전까지 호출하지 않는다.
 */
export function DeviceOperationsPanel({
  role = "therapist",
  actor = null,
  deviceKind = "desktop_client",
  deviceOperationsCenter = null,
  deviceOperationsReady = undefined,
  deviceOperationsError = null,
  pairedHubStatus = null,
  prepareAndroidTrialUpdate = null,
  androidTrialInstallation = null,
  syncActivity = null,
  onCheckConnection = null,
  syncSessionKey = "",
  cloudConnection = null,
  createCloudDeviceInvite = null,
  configureSyntheticLocalHub = null,
  loadDeviceOperationsCenter = null,
  retryDeviceSync = null,
  draftState = null,
  autoLoad = true,
  notify = defaultNotify,
  onDirtyChange = defaultDirtyChange,
}) {
  const actorId = actor?.id ?? actor?.staffId;
  const actorRole = actor?.role;
  const actorRef = useRef(actor);
  actorRef.current = actor;
  const resolvedActor = useMemo(
    () => resolveDeviceOperationsActor(role, { ...actor, id: actorId, role: actorRole }),
    [actorId, actorRole, role],
  );
  const manager = isDeviceOperationsManager(role);
  const desktopManager = manager && deviceKind === "desktop_client";
  const cloudMode = cloudConnection?.available === true;
  const [internalCenter, setInternalCenter] = useState(deviceOperationsCenter);
  const [internalReady, setInternalReady] = useState(Boolean(deviceOperationsCenter));
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [lastAttempt, setLastAttempt] = useState(null);
  const [configuringHub, setConfiguringHub] = useState(false);
  const [wifiSettingsDirty, setWifiSettingsDirty] = useState(false);
  const [auxiliaryOpened, setAuxiliaryOpened] = useState(false);
  const [qrFallbackOpen, setQrFallbackOpen] = useState(false);
  const [pcPreparationOpen, setPcPreparationOpen] = useState(false);
  const [retryingKeys, setRetryingKeys] = useState(() => new Set());
  const [liveMessage, setLiveMessage] = useState("");
  const loaderRef = useRef(loadDeviceOperationsCenter);
  const retryRef = useRef(retryDeviceSync);
  const configureRef = useRef(configureSyntheticLocalHub);
  const retryingKeysRef = useRef(new Set());
  const notifyRef = useRef(notify);
  const dirtyCallbackRef = useRef(onDirtyChange);

  loaderRef.current = loadDeviceOperationsCenter;
  retryRef.current = retryDeviceSync;
  configureRef.current = configureSyntheticLocalHub;
  notifyRef.current = notify;

  useEffect(() => {
    if (deviceOperationsCenter !== null && deviceOperationsCenter !== undefined) {
      setInternalCenter(deviceOperationsCenter);
      setInternalReady(true);
    }
  }, [deviceOperationsCenter]);

  const announce = useCallback((message) => {
    setLiveMessage(message);
    notifyRef.current?.(message);
  }, []);

  const reloadCenter = useCallback(async ({ quiet = false } = {}) => {
    const loader = loaderRef.current;
    if (!resolvedActor || typeof loader !== "function") return null;
    if (!quiet) setLoading(true);
    setLoadError(null);
    try {
      const response = await loader({ scope: desktopManager ? "store" : "current_device" }, resolveDeviceOperationsActor(role, actorRef.current));
      const nextCenter = response?.center ?? response ?? null;
      if (nextCenter) {
        setInternalCenter(nextCenter);
        setInternalReady(true);
      }
      return nextCenter;
    } catch (error) {
      setLoadError(getDeviceOperationsErrorPresentation(error));
      return null;
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [desktopManager, resolvedActor, role]);

  const loaderConnected = typeof loadDeviceOperationsCenter === "function";

  useEffect(() => {
    if (!autoLoad || !loaderConnected || !resolvedActor) return;
    reloadCenter();
  }, [autoLoad, loaderConnected, reloadCenter, resolvedActor]);

  const effectiveCenter = internalCenter ?? deviceOperationsCenter ?? {};
  const projection = useMemo(
    () => projectDeviceOperationsCenter(effectiveCenter, role),
    [effectiveCenter, role],
  );
  const ready = deviceOperationsReady === true || internalReady || Boolean(deviceOperationsCenter);
  const currentError = deviceOperationsError
    ? getDeviceOperationsErrorPresentation(deviceOperationsError)
    : loadError;
  const syncPresentation = getDeviceSyncHeaderPresentation(projection, role);
  const lastSyncLabel = formatDeviceOperationDateTime(projection.sync.lastSuccessfulSyncAt, "동기화 기록 없음");
  const hasVerifiedLastSync = lastSyncLabel !== "동기화 기록 없음";
  const localPresentation = getLocalStoragePresentation(projection.localStorage);
  const hubPresentation = getHubPresentation(projection.hub);
  const backupPresentation = manager ? getBackupPresentation(projection.backup) : null;
  const effectiveActivity = syncActivity ?? lastAttempt ?? {};
  const supportSessionKey = syncSessionKey || JSON.stringify([actorId, actorRole, pairedHubStatus?.realmId, pairedHubStatus?.deviceId]);
  const cyclePresentation = describeSyncCycleResult(effectiveActivity.result);
  const syncFeedback = <>
    {cyclePresentation && <p role="status">{cyclePresentation.label}: {cyclePresentation.detail}</p>}
    <SyncSupportDetails key={supportSessionKey} sessionKey={supportSessionKey}
      error={currentError ? { code: currentError.code } : null} activity={effectiveActivity}
      status={pairedHubStatus ?? { platform: deviceKind.startsWith("android") ? "android" : "windows" }} summary={projection.sync}
      onCheckConnection={onCheckConnection}
      disabled={loading || configuringHub || retryingKeys.size > 0 || syncActivity?.running}
      onRetry={pairedHubStatus?.nativeAvailable && resolvedActor && retryDeviceSync ? () => handleRetry(projection.currentDevice, "current_device") : undefined} />
  </>;

  const dirty = wifiSettingsDirty || isDeviceOperationsDraftDirty({
    canAccess: manager,
    conflictDraft: draftState?.conflictDraft,
    pairingDraft: draftState?.pairingDraft,
    restorePreview: draftState?.restorePreview,
    retrying: retryingKeys.size > 0,
    backupJobRunning: ["creating", "verifying"].includes(projection.backup?.state),
  });

  useEffect(() => {
    dirtyCallbackRef.current = onDirtyChange;
  }, [onDirtyChange]);

  useEffect(() => {
    dirtyCallbackRef.current?.(dirty);
  }, [dirty]);

  useEffect(() => {
    if (typeof window === "undefined" || !dirty) return undefined;
    const protectDraft = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", protectDraft);
    return () => window.removeEventListener("beforeunload", protectDraft);
  }, [dirty]);

  useEffect(() => () => dirtyCallbackRef.current?.(false), []);

  const retryConnected = Boolean(resolvedActor && typeof retryRef.current === "function");
  const configureConnected = Boolean(resolvedActor && desktopManager && typeof configureRef.current === "function");

  const handleConfigureSyntheticHub = async (draft) => {
    if (!configureConnected || configuringHub) return;
    setConfiguringHub(true);
    setLoadError(null);
    try {
      const response = await configureRef.current({
        ...draft,
        intentId: createDeviceOperationIntentId("synthetic-local-hub"),
      }, resolvedActor);
      const nextCenter = response?.center ?? null;
      if (nextCenter) {
        setInternalCenter(nextCenter);
        setInternalReady(true);
      } else if (typeof loaderRef.current === "function") {
        await reloadCenter({ quiet: true });
      }
      announce("합성 localhost 허브 연결 상태를 저장했습니다.");
    } catch (error) {
      const view = getDeviceOperationsErrorPresentation(error);
      setLoadError(view);
      announce(view.recovery);
    } finally {
      setConfiguringHub(false);
    }
  };

  const handleRetry = async (device, scope) => {
    if (!retryConnected) return;
    const key = scope === "failed" ? "failed" : device?.id || "current";
    if (retryingKeysRef.current.has(key)) return;
    retryingKeysRef.current.add(key);
    setRetryingKeys((current) => new Set(current).add(key));
    setLoadError(null);
    try {
      const response = await retryRef.current({
        scope,
        deviceId: device?.id ?? null,
        intentId: createDeviceOperationIntentId("device-sync-retry"),
      }, resolveDeviceOperationsActor(role, actorRef.current));
      setLastAttempt({ running: false, result: response, stage: response?.errorStage ?? "result", errorCode: response?.errorCode, checkedAt: new Date().toISOString() });
      const nextCenter = response?.center ?? null;
      if (nextCenter) {
        setInternalCenter(nextCenter);
        setInternalReady(true);
      } else if (typeof loaderRef.current === "function") {
        await reloadCenter({ quiet: true });
      }
      if (response?.errorCode) {
        const view = getDeviceOperationsErrorPresentation({ code: response.errorCode }, { platform: pairedHubStatus?.platform });
        setLoadError(view);
        announce(`${describeSyncCycleResult(response).detail} ${view.recovery}`);
      } else {
        const resultView = describeSyncCycleResult(response);
        announce(resultView ? `${resultView.label}: ${resultView.detail}` : "현재 기기 상태를 확인했습니다. 실제 PC 반영 건수는 결과에서 확인해주세요.");
      }
      return response;
    } catch (error) {
      const view = getDeviceOperationsErrorPresentation(error, { platform: pairedHubStatus?.platform });
      setLastAttempt({ running: false, result: null, stage: error?.stage ?? "transport", errorCode: view.code, checkedAt: new Date().toISOString() });
      setLoadError(view);
      announce(view.recovery);
      return { cycleStatus: "failed", errorCode: safeSyncDiagnosticCode(view.code) };
    } finally {
      retryingKeysRef.current.delete(key);
      setRetryingKeys((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  if (!manager) {
    return (
      <section className="device-operations-panel therapist" aria-label="내 기기 동기화 상태">
        {!IS_VALIDATION && <MobileInstallAssistant role={role} prepareAndroidTrialUpdate={prepareAndroidTrialUpdate} androidTrialInstallation={androidTrialInstallation} />}
        <SafetyBoundary cloudMode={cloudMode} />
        {!ready && <ConnectionPreparation loading={loading} />}
        {currentError && <StateNotice presentation={{ key: "failed", tone: "danger", label: currentError.title, detail: currentError.recovery }} />}
        {syncFeedback}
        <CurrentDeviceCard
          projection={projection}
          role={role}
          retryConnected={retryConnected}
          retrying={retryingKeys.has(projection.currentDevice?.id ?? "current")}
          onRetry={handleRetry}
        />
        <span className="device-live-region" aria-live="polite">{liveMessage}</span>
      </section>
    );
  }

  if (!desktopManager) {
    const currentProjection = projectDeviceOperationsCenter(effectiveCenter, "therapist");
    return (
      <section className="device-operations-panel manager tablet-manager" aria-label="태블릿 장치 상태">
        {!IS_VALIDATION && <MobileInstallAssistant role={role} prepareAndroidTrialUpdate={prepareAndroidTrialUpdate} androidTrialInstallation={androidTrialInstallation} />}
        <header className="device-panel-header">
          <div>
            <span className="device-section-eyebrow">DEVICE OPERATIONS</span>
            <h2>태블릿 장치 상태</h2>
            <p>태블릿에서는 상담 흐름을 우선하고, 전체 기기 제어는 매장 PC에서 진행합니다.</p>
          </div>
          <div className="device-panel-header-actions">
            <TonePill tone="warning"><Monitor size={16} /> 전체 제어는 PC</TonePill>
            <button type="button" onClick={() => reloadCenter()} disabled={loading || typeof loadDeviceOperationsCenter !== "function" || !resolvedActor}>
              <ArrowsClockwise size={17} className={loading ? "device-spin" : ""} /> 상태 새로고침
            </button>
          </div>
        </header>
        <SafetyBoundary cloudMode={cloudMode} />
        <StateNotice
          presentation={{
            key: "unconfigured",
            tone: "neutral",
            label: "관리자 태블릿 제한",
            detail: LOCAL_DISTRIBUTION
              ? "‘고객별 상태’에서 기기별 기록을 비교하세요. 원작성 권한 검토와 기기 등록·해지, 백업·복원은 매장 관리자에게 요청하세요."
              : "고객 기록 비교는 ‘고객별 상태’에서 진행합니다. 원작성 권한 검토는 실장·원장 또는 본사 계정이 필요합니다. 기기 등록·해지와 백업·복원은 별도의 관리자 기능입니다.",
          }}
        />
        {!ready && <ConnectionPreparation loading={loading} />}
        {currentError && <StateNotice presentation={{ key: "failed", tone: "danger", label: currentError.title, detail: currentError.recovery }} />}
        {syncFeedback}
        <CurrentDeviceCard
          projection={currentProjection}
          role={role}
          retryConnected={retryConnected}
          retrying={retryingKeys.has(currentProjection.currentDevice?.id ?? "current")}
          onRetry={handleRetry}
        />
        <footer className="device-panel-footer">
          <Info size={18} />
          <span>태블릿은 현재 기기 저장·허브 확인 상태만 조작합니다. 합성 localhost 허브 연결 폼과 전체 실패 재시도는 매장 PC에서 사용합니다.</span>
        </footer>
        <span className="device-live-region" aria-live="polite">{liveMessage}</span>
      </section>
    );
  }

  return (
    <section className="device-operations-panel manager" aria-labelledby="device-operations-title">
      {!IS_VALIDATION && <MobileInstallAssistant role={role} prepareAndroidTrialUpdate={prepareAndroidTrialUpdate} androidTrialInstallation={androidTrialInstallation} />}
      <header className="device-panel-header">
        <div>
          <span className="device-section-eyebrow">DEVICE OPERATIONS</span>
          <h2 id="device-operations-title">장치 운영</h2>
          <p>기기 저장, PC 허브, 동기화, 충돌, 백업을 서로 다른 상태로 확인합니다.</p>
        </div>
        <div className="device-panel-header-actions">
          <TonePill tone="success"><LockKey size={16} /> 실장·원장 전용</TonePill>
          <button type="button" onClick={() => reloadCenter()} disabled={loading || typeof loadDeviceOperationsCenter !== "function" || !resolvedActor}>
            <ArrowsClockwise size={17} className={loading ? "device-spin" : ""} /> 상태 새로고침
          </button>
        </div>
      </header>

      {IS_VALIDATION ? <p>별도 검수판은 이 PC의 가상자료로 확인합니다.</p> : cloudMode ? (
        <CloudDeviceInviteCard
          connected={cloudConnection.registered === true}
          createDeviceInvite={createCloudDeviceInvite}
          notify={announce}
        />
      ) : (
        <>
          <details className="lan-qr-fallback" onToggle={(event) => { if (event.target === event.currentTarget) setPcPreparationOpen(event.currentTarget.open); }}><summary>새 PC·휴대폰 연결 준비</summary>{pcPreparationOpen && <PcConnectionPreparation autoCheck />}</details>
          {pairedHubStatus?.nativeAvailable === true && pairedHubStatus?.platform === "windows" && <DesktopLanApproval key={`lan-approval:${actorId}`} disabled={!pairedHubStatus.authenticated || pairedHubStatus.logoutPending || pairedHubStatus.unpairConfirmationPending} />}
          <details className="lan-qr-fallback" onToggle={(event) => { if (event.target === event.currentTarget) setQrFallbackOpen(event.currentTarget.open); }}><summary>자동 찾기가 안 될 때 · QR 대체 연결</summary>{qrFallbackOpen && <DesktopPairingQrCard />}</details>
          {pairedHubStatus?.nativeAvailable === true && pairedHubStatus?.platform === "windows"
            && pairedHubStatus.authenticated === true && !pairedHubStatus.logoutPending && !pairedHubStatus.unpairConfirmationPending
            && <DeviceSyncRequests key={`device-requests:${actorId}:${pairedHubStatus.realmId}:${pairedHubStatus.deviceId}`} />}
          <details className="mobile-install-assistant" onToggle={(event) => { if (event.currentTarget.open) setAuxiliaryOpened(true); }}><summary>보조 연결 · 기존 Wi-Fi에서 연결하기 어려울 때</summary>
            <p>아래 준비 동작을 실행할 때만 PC 전용망을 사용합니다. 평소 Wi-Fi 연결이나 로그인에는 필요하지 않습니다.</p>
            {auxiliaryOpened && <><DesktopStoreNetworkCard onDirtyChange={setWifiSettingsDirty} />
            <DesktopNearbyPairingCard /></>}
          </details>
        </>
      )}
      <SafetyBoundary cloudMode={cloudMode} />
      {!cloudMode && (
        <details className="device-manual-recovery">
          <summary>개발 검증용 localhost 연결 설정</summary>
          <SyntheticHubConnectionForm
            connected={configureConnected}
            configuring={configuringHub}
            loading={loading}
            onConfigure={handleConfigureSyntheticHub}
            onReload={() => reloadCenter()}
          />
        </details>
      )}
      {!ready && <ConnectionPreparation loading={loading} />}
      {currentError && (
        <StateNotice
          presentation={{ key: "failed", tone: "danger", label: currentError.title, detail: currentError.recovery }}
          actions={<button type="button" onClick={() => reloadCenter()} disabled={loading || typeof loadDeviceOperationsCenter !== "function"}>다시 불러오기</button>}
        />
      )}
      {!currentError && syncPresentation.key !== "synced" && <StateNotice presentation={syncPresentation} />}
      {syncFeedback}

      <div className="device-overview-grid" aria-label="장치 운영 요약">
        <OverviewCard icon={Database} label="기기 저장" value={localPresentation.label} detail={localPresentation.detail} tone={localPresentation.tone} />
        <OverviewCard icon={cloudMode ? CloudCheck : Monitor} label={cloudMode ? "연결 서비스" : "PC 허브"} value={hubPresentation.label} detail={hubPresentation.detail} tone={hubPresentation.tone} />
        <OverviewCard icon={DeviceTablet} label="확인 범위" value="현재 기기" detail="매장 전체 등록 수가 아닙니다" />
        <OverviewCard icon={Clock} label="마지막 동기화" value={lastSyncLabel} detail={hasVerifiedLastSync ? "push·ack·pull 전체 완료" : "성공 시각 연결 준비 중"} dateTime={hasVerifiedLastSync ? projection.sync.lastSuccessfulSyncAt : null} />
        <OverviewCard icon={ArrowsClockwise} label="동기화 작업" value={`대기 ${formatDeviceCount(projection.sync.pendingCount)} · 실패 ${formatDeviceCount(projection.sync.failedCount)}`} detail={`충돌 ${formatDeviceCount(projection.sync.conflictCount)}`} tone={(projection.sync.failedCount ?? 0) > 0 || (projection.sync.conflictCount ?? 0) > 0 ? "danger" : (projection.sync.pendingCount ?? 0) > 0 ? "warning" : "neutral"} />
        <OverviewCard icon={FolderOpen} label="검증 백업" value={backupPresentation.label} detail={backupPresentation.detail} tone={backupPresentation.tone} />
      </div>

      <ManagerOperations projection={projection} role={role} retryConnected={retryConnected} retryingKeys={retryingKeys} onRetry={handleRetry} />

      <footer className="device-panel-footer">
        <Info size={18} />
        <span>{LOCAL_DISTRIBUTION
          ? "직원 차팅에서 준비한 담당 차트는 최대 8시간 열 수 있습니다. 휴대기기의 초안은 매장 Wi-Fi에서 선택해 PC에 반영하세요."
          : "평소 매장 Wi-Fi로 기록을 주고받습니다. 보조 전용망은 필요할 때 한 번만 허용합니다. DAS 백업·복원은 후속 버전 범위이며, 현재 검증판에는 실제 고객정보를 입력하지 않습니다."}</span>
      </footer>
      <span className="device-live-region" aria-live="polite">{liveMessage}</span>
    </section>
  );
}

export default DeviceOperationsPanel;
