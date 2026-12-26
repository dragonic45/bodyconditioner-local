import { IS_VALIDATION } from "./domain/appChannel.js";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { AppVersionBadge } from "./AppVersion.jsx";
import { CentralEmailRecoveryEntry } from "./CentralEmailEntry.jsx";
import { CheckCircle, Desktop, DeviceTablet, Keyboard, LockKey, WifiHigh, WarningCircle } from "@phosphor-icons/react";
import {
  getActiveLoginStaffMembers,
  getStaffAuthErrorMessage,
  getStaffDirectoryErrorMessage,
  getStaffRoleLabel,
  getRetryCountdownSeconds,
  isPairedHubRecoveryError,
  normalizePinInput,
} from "./staffIdentityUi.js";
import { MobileInstallAssistant } from "./MobileInstallAssistant.jsx";
import { canOfferLocalLogin, getLocalCredentialState, getMobilePinPreparation } from "./localOperationUi.js";
import { EmergencyLocalAccess } from "./EmergencyLocalAccess.jsx";
import { FirstRunSetup } from "./FirstRunSetup.jsx";
import { PairedAccountRecovery } from "./PairedAccountRecovery.jsx";
import { ManagerPinRecovery } from "./ManagerPinRecovery.jsx";
import { DirectorPinRecovery } from "./DirectorPinRecovery.jsx";
import { AccountLoginMode, LoginMethodTabs } from "./AccountLoginMode.jsx";
import { AdministratorIdentityRecovery } from "./AdministratorIdentityRecovery.jsx";
import "./staffLogin.css";
import './storePresentation.css';
import './pcVisualSystem.css';
import { APP_EDITION, LOCAL_DISTRIBUTION, STORE_DEVELOPMENT_DISTRIBUTION } from "./domain/appEdition.js";
import { LocalLanLogin } from "./LocalLanLogin.jsx";
import { StoreLoginFrame } from "./StoreLoginFrame.jsx";
import { ArrowLeft, Power, Question } from "@phosphor-icons/react";
import { EmailLoginMode } from "./EmailLoginMode.jsx";
import { DesktopRecentLogin } from "./DesktopRecentLogin.jsx";
import { getPcLocalWorkStatus, mobileSocialLogin } from './native/pairedHubClient.js';
import { PcLocalWorkLogin } from "./PcLocalWork.jsx";
import { MobileStaffPrivateAccess } from './StaffPrivateAccessPanel.jsx';
import { CentralAccountClosurePanel } from './CentralAccountClosurePanel.jsx';
import { desktopStoreWorkspace, StoreWorkspaceChooser } from './StoreWorkspaceChooser.jsx';

const PIN_LENGTH = 6;
const STAFF_DIRECTORY_RETRY_MS = 3_000;
const STAFF_DIRECTORY_REFRESH_MS = 15_000;

// Registered field devices must not ask for an email or display remote-PC
// errors before an employee chooses a PC connection. Authentication still
// belongs to the existing native workflows, including adoption already in flight.
export function StaffLoginScreen(props) {
  return LOCAL_DISTRIBUTION ? <LocalLanLogin {...props} /> : <StandardStaffLogin {...props} />;
}

function StandardStaffLogin(props) {
  const { pairedHubStatus: device, onStaffField } = props;
  const [pcChoice, choosePc] = useState(null);
  const scope = JSON.stringify([device?.realmId, device?.storeId, device?.deviceId, device?.authorityInstanceId]);
  const fieldAvailable = APP_EDITION === 'store' && props.pairedMode && device?.platform === 'android'
    && device.paired === true && typeof onStaffField === 'function' && !props.recoveryNotice
    && !props.storageError && !device.logoutPending && !device.identityRecoveryInProgress;
  if (!fieldAvailable || pcChoice === scope) return <StaffAccountLogin {...props}
    key={fieldAvailable ? scope : undefined}
    onReturnToStart={fieldAvailable ? () => choosePc(null) : undefined} />;
  return <main className="sf-launch" aria-labelledby="sf-launch-title">
    <section className="sf-launch-card">
      <header>
        <span className="sf-launch-brand" aria-hidden="true">BC</span>
        <div><small>BODY CONDITIONER</small><h1 id="sf-launch-title">오늘의 업무 시작</h1></div>
      </header>
      <p className="sf-launch-caption">등록된 기기에서 직원 ID와 PIN으로 시작하세요. PC 계정으로 자동 로그인하지 않습니다.</p>
      <button type="button" className="sf-launch-open"
        onClick={() => onStaffField('local')}>
        <LockKey size={23} weight="duotone" aria-hidden="true"/>
        <span>직원 차팅<small>PC 없이 담당 차트와 내 초안 열기</small></span>
      </button>
      <button type="button" className="sf-launch-prepare"
        onClick={() => onStaffField('prepare')} aria-describedby="sf-prepare-help">
        <WifiHigh size={23} aria-hidden="true"/>매장에서 준비
      </button>
      <p id="sf-prepare-help">처음이거나 이용 시간이 끝났다면 매장 Wi-Fi에서 담당 차트를 받아 주세요. 최대 8시간 동안 쓸 수 있습니다.</p>
      <footer>
        {props.onMember && <button type="button" onClick={props.onMember}>
          <DeviceTablet size={19} aria-hidden="true"/>회원 로그인 · 개인 차트 연결</button>}
        <button type="button" onClick={() => choosePc(scope)}><Desktop size={19} aria-hidden="true"/>PC 연동 로그인</button>
        <span>{IS_VALIDATION ? '별도 검수판 · 가상자료 전용' : '기술 검증용 · 실고객 정보 입력 금지'}</span>
      </footer>
    </section>
  </main>;
}

function StaffAccountLogin({
  onReturnToStart,
  recoveryNotice = null,
  staffMembers = [],
  authenticateStaff,
  authenticateAccount = null,
  authenticateEmail = null,
  socialApi,
  readEmailStatus,
  automaticLoginApi,
  storeLabel = "",
  lockReason = "startup",
  prepareSocialActor,
  onStaffField,
  onLoginInteractionChange = null,
  centralSessionHours = 8,
  manageAdministratorIdentity = null,
  administratorIdentityScope = "",
  managePinRecovery,
  onAuthenticated,
  onRequestHostExit = null,
  storageReady = true,
  storageError = null,
  deviceLabel = "현재 매장 기기",
  currentDeviceId = "",
  previousStaffId = "",
  pairedMode = false,
  pairedHubStatus = null,
  reconnectPairedHub,
  lanPairedHubAction,
  reconnectPairedHubFromQr,
  staffDirectoryError = null,
  staffDirectoryStatus = "idle",
  staffDirectoryCacheWarning = false,
  staffDirectoryProvenance = { cached: true, lastHubVerifiedAt: null },
  refreshStaffDirectory,
}) {
  const preferredStaffId = previousStaffId || pairedHubStatus?.lastActorId || pairedHubStatus?.actorId || "";
  const storeDesktopStarting = APP_EDITION === "store" && !pairedMode
    && Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__)
    && /Windows/i.test(globalThis.navigator?.userAgent ?? "");
  const desktopHub = (pairedMode && pairedHubStatus?.platform === "windows") || storeDesktopStarting;
  const localFirst = pairedMode && pairedHubStatus?.platform === "android";
  const headquarters = APP_EDITION === "headquarters";
  // On Android the first render can precede both pairing and roster discovery.
  const waitingForDeviceStorage = !storageReady && !desktopHub && !headquarters && (localFirst || !pairedMode);
  // Only a registered Android device explicitly entering from the work launcher.
  const pinFirst = localFirst && !headquarters && typeof onReturnToStart === "function";
  const pcLocalSupported = desktopHub && APP_EDITION === "store";
  const checkStoreSetup = desktopHub && !headquarters;
  const directAccess = checkStoreSetup && STORE_DEVELOPMENT_DISTRIBUTION;
  const loginNotice = recoveryNotice || (pcLocalSupported && pairedHubStatus?.authenticated === false
    && !pairedHubStatus.localAuthenticated && !pairedHubStatus.logoutPending
    && ["unconfirmed", "unverified"].includes(pairedHubStatus.pcSessionRelease)
    ? <div className="staff-login-state pc-release-notice" role="status">
        <WarningCircle size={19} weight="fill" aria-hidden="true" />
        <span>이 PC에서 로그아웃했습니다. 본사에서 접속 종료를 확인하지 못해 다른 PC의 로그인이 잠시 제한될 수 있습니다. 인터넷 연결을 확인해 주세요.</span>
      </div>
    : null);
  const [pcLocalStatus, setPcLocalStatus] = useState(null);
  const [pcOnlineOptions, setPcOnlineOptions] = useState(false);
  const [legacyEntry, setLegacyEntry] = useState(pinFirst);
  const [desktopReturn, setDesktopReturn] = useState(null);
  useEffect(() => {
    if (!pcLocalSupported || !storageReady) return undefined;
    let live = true;
    setPcLocalStatus(null); setPcOnlineOptions(false);
    getPcLocalWorkStatus().then(value => { if (live) setPcLocalStatus(value); })
      .catch(() => { if (live) setPcLocalStatus({ accounts: [], checkFailed: true }); });
    return () => { live = false; };
  }, [pcLocalSupported, storageReady, currentDeviceId, pairedHubStatus?.realmId, pairedHubStatus?.storeId]);
  const pcLocalAccounts = pcLocalStatus?.accounts ?? [];
  // A saved work account must never intercept an explicit PIN or master selection.
  const showPcLocal = pcLocalSupported && pcLocalAccounts.length > 0 && !pcOnlineOptions && !legacyEntry;
  const showAccountTools = !showPcLocal;
  const [workspaceMembership, setWorkspaceMembership] = useState(null);
  const activeStaff = useMemo(
    () => {
      const roster = headquarters ? staffMembers.filter(staff => staff.role === "hq") : staffMembers;
      const active = getActiveLoginStaffMembers(roster, preferredStaffId, currentDeviceId, { pairedMode });
      // Cached rows can briefly belong to the previous workspace during a switch.
      return directAccess && pairedHubStatus?.storeId
        ? active.filter(staff => staff.storeId === pairedHubStatus.storeId)
        : active;
    },
    [currentDeviceId, staffMembers, headquarters, pairedMode, preferredStaffId, directAccess, pairedHubStatus?.storeId],
  );
  const [selectedStaffId, setSelectedStaffId] = useState(() => pinFirst ? "" : activeStaff[0]?.id ?? "");
  const [pin, setPin] = useState("");
  const [authError, setAuthError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [loginMode, setLoginMode] = useState("staff"), [accountSubmitting, setAccountSubmitting] = useState(false);
  const [accountInteraction, setAccountInteraction] = useState(false);
  const accountSubmittingRef = useRef(false);
  const emailEntry = (desktopHub || localFirst) && typeof authenticateEmail === "function" && !legacyEntry;
  const [reconnecting, setReconnecting] = useState(false);
  const refreshingProfile = pairedHubStatus?.identityRecoveryInProgress === true;
  const [firstRunRequired, setFirstRunRequired] = useState(null);
  const [firstRunBusy, setFirstRunBusy] = useState(false);
  const [reconnectNotice, setReconnectNotice] = useState("");
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [desktopKeypadOpen, setDesktopKeypadOpen] = useState(false);
  const [staffPickerOpen, setStaffPickerOpen] = useState(false);
  const [pinRecoveryTargetId, setPinRecoveryTargetId] = useState(null);
  const [identityRecoveryOpen, setIdentityRecoveryOpen] = useState(false);
  const pinRecoveryTarget = activeStaff.find(staff => staff.id === pinRecoveryTargetId && ["director", "therapist"].includes(staff.role)) ?? null;
  const PinRecoveryPanel = pinRecoveryTarget?.role === "director" ? DirectorPinRecovery : ManagerPinRecovery;
  const [refreshPinStaffId, setRefreshPinStaffId] = useState("");
  const submittingRef = useRef(false);
  const pinInputRef = useRef(null);
  const pinStaffSelectRef = useRef(null);
  const [now, setNow] = useState(() => new Date());
  const accountLoginAvailable = desktopHub && typeof authenticateAccount === "function";
  const accountLoginVisible = accountLoginAvailable && loginMode === "account";
  const loginBusy = submitting || accountSubmitting || accountInteraction;
  useEffect(() => {
    // Only explicit login activity blocks automatic PC entry. Reporting the
    // automatic pending flag here would cancel that same automatic attempt.
    onLoginInteractionChange?.(submitting || accountSubmitting || accountInteraction || reconnecting || pin.length > 0);
  }, [submitting, accountSubmitting, accountInteraction, reconnecting, pin.length, onLoginInteractionChange]);
  useEffect(() => () => onLoginInteractionChange?.(false), [onLoginInteractionChange]);
  const accountSessionKey = JSON.stringify([currentDeviceId, pairedHubStatus?.realmId ?? null, pairedHubStatus?.storeId ?? null]);
  const returning = desktopReturn?.sessionKey === accountSessionKey;
  const changedPcScope = directAccess && desktopReturn !== null && !returning;
  useEffect(() => {
    if (!changedPcScope) return;
    setDesktopReturn(null);
    setLegacyEntry(false);
    setSelectedStaffId("");
    setPin("");
    setAuthError(null);
    setDesktopKeypadOpen(false);
    setPinRecoveryTargetId(null);
  }, [changedPcScope]);
  const accountLoginBlocked = !storageReady || reconnecting || refreshingProfile || submitting || pairedHubStatus?.customerHandoffActive === true
    || pairedHubStatus?.logoutPending === true || pairedHubStatus?.unpairConfirmationPending === true || pairedHubStatus?.networkCleanupPending === true;
  useEffect(() => {
    if (!checkStoreSetup && activeStaff.length > 0) setFirstRunRequired(false);
  }, [activeStaff.length, checkStoreSetup]);
  const directoryFailed = Boolean(staffDirectoryError);
  const directoryFailedRef = useRef(directoryFailed);
  directoryFailedRef.current = directoryFailed;
  const connectionNeedsRecovery = pairedMode && (
    pairedHubStatus?.connectionState === "disconnected"
    || pairedHubStatus?.networkConnected === false
    || Boolean(pairedHubStatus?.connectionError)
    || isPairedHubRecoveryError(staffDirectoryError)
  );
  // The owner status decides the store PC's entry screen. A roster failure
  // or a cached roster does not establish that this PC has been set up.
  const firstRunCanCheck = !directoryFailed && !connectionNeedsRecovery;
  const pcRosterReady = firstRunCanCheck && storageReady && !storageError && !changedPcScope;
  const pinStaff = useMemo(() => {
    if (!directAccess) return activeStaff;
    if (!pcRosterReady) return [];
    return activeStaff.filter(staff => staff.pcPinAvailable !== false && ["director", "therapist"].includes(staff.role));
  }, [activeStaff, directAccess, pcRosterReady]);
  const firstRunChecking = desktopHub && activeStaff.length === 0 && firstRunRequired === null && firstRunCanCheck;
  const showExistingLogin = checkStoreSetup ? firstRunRequired === false : !firstRunChecking && firstRunRequired !== true;
  const showFirstRun = desktopHub && (checkStoreSetup ? firstRunRequired !== false
    : activeStaff.length === 0 && (firstRunCanCheck || firstRunRequired === true));

  const setupStorePc = checkStoreSetup && showFirstRun;
  const desktopCredentials = desktopHub && showExistingLogin && legacyEntry;
  const selectingPcPin = directAccess && desktopCredentials && !accountLoginVisible;

  useEffect(() => {
    if (selectingPcPin && !selectedStaffId) pinStaffSelectRef.current?.focus();
    else if (desktopCredentials && !accountLoginVisible) pinInputRef.current?.focus();
  }, [desktopCredentials, accountLoginVisible, selectingPcPin, selectedStaffId]);

  const selectedStaff = activeStaff.find((staff) => staff.id === selectedStaffId)
    ?? (pinFirst || selectingPcPin ? null : activeStaff[0] ?? null);
  const localLoginAvailable = canOfferLocalLogin(pairedHubStatus, selectedStaff);
  const preparation = getMobilePinPreparation(pairedHubStatus, selectedStaff, {
    refreshRequested: refreshPinStaffId === selectedStaff?.id,
  });
  const needsLocalPreparation = localFirst && preparation.required;
  const refreshingPin = needsLocalPreparation && preparation.refresh;
  const primaryMode = localFirst ? preparation.mode : "online";
  const lockedSeconds = getRetryCountdownSeconds(authError?.lockedUntil ?? authError?.details?.lockedUntil, now);
  const waitingForStaff = pinFirst && (!selectedStaff || staffPickerOpen);
  const mobileNavigationBusy = loginBusy || reconnecting || refreshingProfile || identityRecoveryOpen || !!pinRecoveryTarget;
  const canSubmit = Boolean(
    storageReady
    && selectedStaff
    && (!directAccess || selectedStaffId === selectedStaff.id && pinStaff.includes(selectedStaff))
    && !waitingForStaff
    && pin.length === PIN_LENGTH
    && typeof authenticateStaff === "function"
    && lockedSeconds === 0
    && !pairedHubStatus?.unpairConfirmationPending
    && !pairedHubStatus?.networkCleanupPending
    && !pairedHubStatus?.identityRecoveryInProgress
    && !submitting
    && !accountSubmitting
    && !identityRecoveryOpen
    && !(localFirst ? refreshingProfile : reconnecting),
  );

  useEffect(() => {
    // A roster change must never carry a PIN over to the next person.
    if (selectingPcPin) {
      if (!selectedStaffId || pinStaff.some(staff => staff.id === selectedStaffId)) return;
    } else if (selectedStaffId && activeStaff.some(staff => staff.id === selectedStaffId)) return;
    setSelectedStaffId(pinFirst || selectingPcPin ? "" : activeStaff[0]?.id ?? "");
    setRefreshPinStaffId("");
    setPin("");
    setAuthError(null);
  }, [pinFirst, activeStaff, selectedStaffId, selectingPcPin, pinStaff]);

  useEffect(() => {
    if (!accountLoginAvailable) { setLoginMode("staff"); setPin(""); setAuthError(null); }
  }, [accountLoginAvailable]);

  function changeLoginMode(mode) {
    if (submittingRef.current || accountSubmittingRef.current || reconnecting || refreshingProfile || pinRecoveryTarget || identityRecoveryOpen) return;
    setPin(""); setAuthError(null); setRefreshPinStaffId(""); setStaffPickerOpen(false); setDesktopKeypadOpen(false);
    setLoginMode(mode === "account" && accountLoginAvailable ? "account" : "staff");
  }

  useEffect(() => {
    if (!lockedSeconds) return undefined;
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, [lockedSeconds]);

  useEffect(() => {
    if (isPairedHubRecoveryError(authError) || (!localFirst && connectionNeedsRecovery)) setRecoveryOpen(true);
  }, [authError, connectionNeedsRecovery, localFirst]);

  useEffect(() => {
    if (!pairedMode || !storageReady || typeof refreshStaffDirectory !== "function") return undefined;
    if (localFirst) {
      // Reading the local credential directory never requests Wi-Fi or waits for the PC.
      void refreshStaffDirectory().then(() => {
        if (pairedHubStatus?.networkConnected === true) return refreshStaffDirectory({ source: "hub" });
      }).catch(() => {});
      return undefined;
    }
    let stopped = false;
    let running = false;
    let timer = null;
    const retry = async () => {
      if (stopped || running || document.visibilityState === "hidden") return;
      if (timer !== null) globalThis.clearTimeout(timer);
      running = true;
      try {
        await refreshStaffDirectory();
      } catch {
        // The store owns the visible error; never turn a failed fetch into an empty roster.
      } finally {
        running = false;
        if (!stopped) timer = globalThis.setTimeout(retry, directoryFailedRef.current ? STAFF_DIRECTORY_RETRY_MS : STAFF_DIRECTORY_REFRESH_MS);
      }
    };
    timer = globalThis.setTimeout(retry, 750);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      stopped = true;
      if (timer !== null) globalThis.clearTimeout(timer);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [pairedMode, localFirst, storageReady, refreshStaffDirectory, pairedHubStatus?.networkConnected]);

  function chooseStaff(staffId) {
    if (submittingRef.current || accountSubmittingRef.current) return;
    setSelectedStaffId(staffId);
    setRefreshPinStaffId("");
    setPin("");
    setAuthError(null);
    if (desktopHub) pinInputRef.current?.focus();
  }

  function inputDigit(digit) {
    if (waitingForStaff) return;
    if (submitting || (localFirst ? refreshingProfile : reconnecting) || lockedSeconds > 0) return;
    setAuthError(null);
    setPin((current) => normalizePinInput(`${current}${digit}`));
  }

  function backspace() {
    if (submitting || (localFirst ? refreshingProfile : reconnecting)) return;
    setAuthError(null);
    setPin((current) => current.slice(0, -1));
  }

  async function submit(event, mode = primaryMode) {
    event?.preventDefault?.();
    if (!canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setAuthError(null);
    try {
      const authResult = await authenticateStaff({
        staffId: selectedStaff.id,
        pin,
        previousStaffId: preferredStaffId,
        mode,
      });
      if (authResult === false) {
        setAuthError({ code: "PIN_INVALID" });
        return;
      }
      const handoff = await onAuthenticated?.(authResult ?? selectedStaff);
      if (handoff === false) {
        setAuthError({ message: "현재 작업 화면으로 전환하지 못했습니다. 다시 시도하세요." });
        return;
      }
      setPin("");
    } catch (error) {
      setNow(new Date());
      const preparationNetworkFailure = needsLocalPreparation && mode === "online"
        && ["HUB_UNREACHABLE", "WIFI_DISABLED", "WIFI_REQUIRED", "STORE_WIFI_REJECTED", "STORE_WIFI_TIMEOUT", "INTERNET_PRESERVATION_REQUIRED"].includes(error?.code);
      setAuthError(preparationNetworkFailure ? { code: refreshingPin ? "LOCAL_REFRESH_PC_UNAVAILABLE" : "LOCAL_PREPARATION_PC_UNAVAILABLE" }
        : mode === "local" && ["INVALID_PIN", "PIN_INVALID"].includes(error?.code)
          ? { ...error, code: "LOCAL_PIN_INVALID" } : error);
      if (mode === "local" && error?.code === "LOCAL_CREDENTIAL_UNAVAILABLE") {
        void Promise.resolve(refreshStaffDirectory?.()).catch(() => {});
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function reconnectStoredPc() {
    if (reconnecting || accountSubmittingRef.current || typeof reconnectPairedHub !== "function") return;
    setReconnecting(true);
    setReconnectNotice("");
    setAuthError(null);
    try {
      const recovered = await reconnectPairedHub();
      if (desktopHub && (recovered?.paired !== true || recovered?.networkConnected !== true || recovered?.logoutPending || recovered?.statusError)) {
        throw Object.assign(new Error("PC 내부 서비스 복구를 아직 확인하지 못했습니다."), { code: "RECONNECT_FAILED" });
      }
      if (!desktopHub) await refreshStaffDirectory?.({ source: "hub" });
      setReconnectNotice(emailEntry ? "매장 PC 연결을 확인했습니다. 본인 계정으로 로그인해주세요." : desktopHub ? "PC 연결 서비스를 다시 확인했습니다. 직원 PIN을 입력하세요." : "PC 연결과 직원 명단을 확인했습니다. ‘기기 사용 준비됨’ 직원은 PC 없이도 시작할 수 있습니다.");
    } catch (error) {
      setAuthError(error);
    } finally {
      setReconnecting(false);
    }
  }

  const workspaceChooser = desktopHub && !headquarters && typeof onRequestHostExit === "function" && <StoreWorkspaceChooser
    proposedMembership={workspaceMembership} onRequestHostExit={onRequestHostExit}
    disabled={submitting || accountSubmitting || reconnecting || refreshingProfile || firstRunBusy || !!pinRecoveryTarget || identityRecoveryOpen} />;
  const support = pairedMode ? (
          <div className="staff-login-support">
            {pairedHubStatus?.logoutPending ? (
              <div className="staff-login-state error" role="alert"><WarningCircle size={19} weight="fill" /><span>{desktopHub ? "이전 직원의 로그아웃을 PC 내부 서비스에 확인하고 있습니다. 계정과 기록은 유지됩니다." : "직원 로그아웃을 기기에 확정하는 중입니다. 기기 등록은 유지되며 자동으로 다시 시도합니다."}</span></div>
            ) : setupStorePc ? null : emailEntry ? (
              <div className="staff-login-state" role="status"><WifiHigh size={19} /><span>{localFirst
                ? connectionNeedsRecovery ? '새 로그인에는 매장 PC와 같은 Wi-Fi 연결이 필요합니다. 유지시간이 남은 현재 계정은 이어서 사용할 수 있습니다.'
                  : '매장 PC에 연결되어 있습니다. 본인 이메일 또는 간편로그인으로 시작하세요.'
                : '이메일 또는 간편로그인으로 기존 계정을 선택하세요.'}</span></div>
            ) : connectionNeedsRecovery ? (
              <div className="staff-login-state" role="status"><WarningCircle size={19} weight="fill" /><span>{desktopHub ? "PC 내부 서비스에 연결하지 못했습니다. 아래 ‘PC 서비스 다시 확인’으로 직원 명단을 다시 불러오세요." : needsLocalPreparation ? "기기 등록과 저장된 기록은 유지됩니다. 선택한 직원은 아래에서 사용 준비를 먼저 완료해 주세요." : localFirst ? "PC 전송 대기 · 기기 등록과 저장된 기록은 유지됩니다. 기기 PIN으로 업무를 시작하세요." : "기기 등록은 유지되어 있습니다. 저장된 정보로 PC 연결을 확인합니다."}</span></div>
            ) : (
              <div className="staff-login-state" role="status"><CheckCircle size={19} weight="fill" /><span>{desktopHub ? "PC 내부 서비스 연결됨 · 직원 PIN으로 잠금을 해제하세요." : needsLocalPreparation ? "PC 연결 확인됨 · 직원의 사용 준비는 아직 완료되지 않았습니다." : localFirst ? "기기 PIN으로 시작 · PC 연결은 데이터 전송에만 사용합니다." : "PC 연결 유지됨 · 기기 등록은 그대로 두고 직원 로그인만 확인합니다."}</span></div>
            )}
            {desktopHub && !headquarters && !setupStorePc && <MobileInstallAssistant lockedDesktopRecovery />}
            {localFirst && pairedHubStatus?.directoryVerificationPending && <p className="staff-login-state" role="status">PC 등록은 확인됐습니다. 직원 명단을 아직 받지 못했으니 ‘명단 다시 확인’을 눌러주세요. 기기를 다시 등록할 필요는 없습니다.</p>}
            {typeof reconnectPairedHub === "function" && (
              <details className="staff-login-reconnect" open={recoveryOpen} onToggle={(event) => setRecoveryOpen(event.currentTarget.open)}>
                <summary>{desktopHub ? "PC 내부 서비스 확인·복구" : emailEntry ? "매장 PC 연결 확인" : needsLocalPreparation ? "처음 사용 준비를 위한 PC 연결 확인" : "PC 전송 연결 확인 · 로그인에는 필요 없음"}</summary>
                <p>{desktopHub ? "직원 로그인과 명단 조회에 필요한 PC 내부 서비스를 확인합니다. 휴대폰 연결이나 QR 스캔은 필요하지 않습니다." : "현재 인터넷 연결을 유지합니다. PC가 같으면 저장된 연결을 확인하고, PC의 직원 명단까지 달라졌다면 아래 ‘기존 기록 보존 복구’를 이용하세요."}</p>
                <div className="staff-login-reconnect-actions">
                  {typeof reconnectPairedHub === "function" && (
                    <button type="button" className="primary" onClick={reconnectStoredPc} disabled={reconnecting || loginBusy}>
                      {desktopHub ? <Desktop size={18} weight="bold" /> : <WifiHigh size={18} weight="bold" />}
                      {reconnecting ? "연결 확인 중" : desktopHub ? "PC 서비스 다시 확인" : "저장된 연결 복구"}
                    </button>
                  )}
                </div>
              </details>
            )}
            {reconnectNotice && <div className="staff-login-reconnect-notice" role="status">{reconnectNotice}</div>}
            <PairedAccountRecovery status={pairedHubStatus} onRecover={reconnectPairedHubFromQr} onLanAction={lanPairedHubAction} disabled={loginBusy || reconnecting} />
          </div>
        ) : setupStorePc ? null : (
          <details className="staff-demo-accounts">
            <summary>시연 계정 안내</summary>
            <p>합성데이터 기술검증용 PIN: 관리사 111111 · 실장 222222 · 본사 999999</p>
          </details>
        );


  function openCredentials(mode, staffId) {
    if (accountSubmittingRef.current || accountLoginBlocked) return;
    if (directAccess && mode === "staff" && !staffId) setSelectedStaffId("");
    else if (activeStaff.some(staff => staff.id === staffId)) setSelectedStaffId(staffId);
    setDesktopReturn({ sessionKey: accountSessionKey, staffId });
    changeLoginMode(mode);
    setLegacyEntry(true);
  }
  const openStaffPin = pinStaff.length > 0 && typeof authenticateStaff === "function"
    ? id => {
      if (!directAccess) { openCredentials("staff", id); return; }
      // This changes the sign-in screen only. Never submit a PIN, switch
      // identity silently, or treat a directory hint as authentication.
      const member = id ? pinStaff.find(row => row.id === id)
        : pinStaff.find(row => row.id === selectedStaffId) ?? pinStaff[0];
      if (member) openCredentials("staff", member.id);
    } : undefined;
  const hasPinEmployee = directAccess && pinStaff.some(row => row.role === "therapist");
  if (desktopHub && emailEntry && showExistingLogin && storageReady && !storageError && !connectionNeedsRecovery && !recoveryOpen && !pinRecoveryTarget && !identityRecoveryOpen) {
    return <StoreLoginFrame enabled={directAccess} mode="recent" storeLabel={storeLabel}>
      <DesktopRecentLogin key={accountSessionKey} localStatus={pcLocalStatus} preferredStaffId={preferredStaffId}
      returning={returning} returnStaffId={returning ? desktopReturn.staffId : null} sessionKey={accountSessionKey}
      staffMembers={activeStaff}
      storeLabel={storeLabel} headquarters={headquarters} lockReason={lockReason} sessionHours={centralSessionHours}
      disabled={accountLoginBlocked} recoveryNotice={<>{loginNotice}
        {directAccess && pcRosterReady && staffDirectoryStatus === "ready" && !hasPinEmployee && !accountInteraction &&
          <p className="recent-login-choice-note">새 직원은 사이트에 가입할 필요가 없습니다. 원장님께 ‘설정 → 직원·권한’에서 직원 등록을 요청하세요.</p>}
        {directAccess && directoryFailed && <div className="staff-login-state error" role="alert">
          <span>이 PC에서 직원 명단을 확인하지 못했습니다. 직원 로그인은 명단을 다시 확인하면 열립니다.</span>
          {typeof refreshStaffDirectory === "function" && <button type="button" className="secondary-button"
            disabled={accountLoginBlocked || staffDirectoryStatus === "loading"} onClick={() => refreshStaffDirectory({ source: "hub" })}>
            명단 새로고침
          </button>}
        </div>}
      </>} authenticateEmail={authenticateEmail}
      socialApi={socialApi} readEmailStatus={readEmailStatus} automaticApi={automaticLoginApi} prepareSocialActor={prepareSocialActor}
      onAuthenticated={onAuthenticated} onRequestHostExit={onRequestHostExit}
      onUseStaffPin={openStaffPin}
      onChoosePcStaff={hasPinEmployee && openStaffPin
        ? () => openCredentials("staff", pinStaff.length === 1 ? pinStaff[0].id : "")
        : undefined}
      onUseMaster={accountLoginAvailable ? id => openCredentials("account", id) : undefined}
      onBusyChange={value => { accountSubmittingRef.current = value; setAccountSubmitting(value); }} onInteractionChange={setAccountInteraction}
      onOpenStoreWorkspace={!headquarters ? setWorkspaceMembership : undefined}
      onConnected={async value => {
        if (value.restartRequired && typeof onRequestHostExit === "function") { await desktopStoreWorkspace("prepare-reopen"); await onRequestHostExit(); }
      }}
      help={returnToEmailLogin => <>{support}
        <CentralEmailRecoveryEntry disabled={loginBusy || reconnecting || refreshingProfile} onReturnToLogin={returnToEmailLogin} />
        <button type="button" className="secondary-button" disabled={loginBusy || accountLoginBlocked}
          onClick={returnToEmailLogin}>이전 업무계정 이메일로 로그인</button>
        <p>기존 업무계정을 사이트 계정에 연결하려면 사이트 로그인 후 ‘기존 계정 연결’을 선택하세요.</p>
        {!headquarters && <CentralAccountClosurePanel recoveryOnly sessionKey={accountSessionKey} disabled={loginBusy} />}
        {!headquarters && typeof onRequestHostExit === "function" && <StoreWorkspaceChooser proposedMembership={workspaceMembership} onRequestHostExit={onRequestHostExit} disabled={loginBusy} />}
      </>} />
    </StoreLoginFrame>;
  }
  const Footer = directAccess ? 'div' : Fragment;
  const pinReady = !directAccess || pinStaff.includes(selectedStaff);
  const compactPin = directAccess && desktopCredentials && !accountLoginVisible && !pinRecoveryTarget;
  const loginMethods = showAccountTools && accountLoginAvailable && !emailEntry && showExistingLogin
    && <LoginMethodTabs mode={accountLoginVisible ? "account" : "staff"} onChange={changeLoginMode}
      disabled={loginBusy || reconnecting || refreshingProfile || !!pinRecoveryTarget || identityRecoveryOpen} />;
  return (
    <StoreLoginFrame enabled={directAccess} mode={setupStorePc ? "setup" : desktopCredentials ? "pin" : "recovery"} storeLabel={storeLabel}>
    <main className={`staff-login-screen${desktopCredentials ? " is-registered-credentials" : ""}${desktopHub ? " is-desktop" : emailEntry && localFirst ? " is-mobile-central" : ""}${emailEntry && showExistingLogin ? " has-email-login" : ""}`}>
      <section className={`staff-login-card${firstRunRequired ? " first-run-required" : ""}`} aria-labelledby="staff-login-title"
        onFocusCapture={() => { if (pcLocalSupported && pcLocalStatus === null) setPcOnlineOptions(true); }}>
        {loginNotice}
        {desktopHub && !headquarters && showExistingLogin && showAccountTools && <CentralAccountClosurePanel recoveryOnly sessionKey={accountSessionKey}
          disabled={loginBusy || reconnecting || refreshingProfile || identityRecoveryOpen} />}
        <div className="staff-login-copy">
          <span className="staff-login-brand" aria-hidden="true">BC</span>
          <div><span className="eyebrow">BODY CONDITIONER</span><h1 id="staff-login-title">{desktopCredentials
            ? accountLoginVisible ? "본사 마스터 로그인" : headquarters ? "본사 PC PIN 로그인" : "직원 PIN 로그인"
            : headquarters ? "본사 관리 시작" : setupStorePc ? "차팅 시작" : pinFirst ? "PC 연동 로그인" : "오늘의 업무 시작"}</h1><p>{desktopCredentials && storeLabel || deviceLabel}</p></div>
        </div>

        {(!setupStorePc && !desktopCredentials || IS_VALIDATION) && <div className="staff-login-boundary">
          {desktopHub ? <Desktop size={19} /> : <DeviceTablet size={19} />}
          <span>{IS_VALIDATION ? "별도 검수판 · 가상자료 전용 · 사용판 자료와 분리"
            : desktopHub ? (headquarters ? "본사 관리 · 연결된 매장과 계정을 관리합니다." : "매장 업무 · 기존 자료와 계정으로 이어서 사용합니다.")
              : "기술 검증용 · 실고객 정보 입력 금지"}</span>
        </div>}
        {pinFirst && <nav aria-label="직원 로그인 방법" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="secondary-button compact" style={{ minHeight: 44 }} disabled={mobileNavigationBusy}
            onClick={onReturnToStart}>업무 시작으로</button>
          {typeof authenticateEmail === "function" && <button type="button" className="secondary-button compact" style={{ minHeight: 44 }}
            disabled={mobileNavigationBusy} onClick={() => {
              chooseStaff(""); setStaffPickerOpen(false); setLegacyEntry(value => !value);
            }}>{emailEntry ? "직원 PIN 로그인" : "간편·이메일 로그인"}</button>}
        </nav>}
        {!pinFirst && localFirst && !headquarters && onStaffField && <button type="button" className="staff-field-entry"
          disabled={loginBusy || reconnecting || refreshingProfile}
          onClick={() => onStaffField('local')}>직원 차팅 <span>담당 차트 준비 · PC 없이 열기</span></button>}
        {!pinFirst && localFirst && !headquarters && pairedHubStatus?.nativeAvailable === true && pairedHubStatus.paired
          && <MobileStaffPrivateAccess key={pairedHubStatus.deviceId} />}

        {showPcLocal && showExistingLogin && <PcLocalWorkLogin accounts={pcLocalAccounts} preferredStaffId={preferredStaffId}
          onUseStaffPin={emailEntry && !storageError ? openStaffPin : undefined}
          sessionHours={centralSessionHours} disabled={accountLoginBlocked}
          onAuthenticated={async actor => onAuthenticated(prepareSocialActor ? await prepareSocialActor(actor) : actor)}
          onBusyChange={value => { accountSubmittingRef.current = value; setAccountSubmitting(value); }}
          onShowOnline={() => setPcOnlineOptions(true)} />}
        {showExistingLogin && !legacyEntry && pcOnlineOptions && pcLocalAccounts.length > 0 && <button type="button" className="secondary-button"
          disabled={loginBusy} onClick={() => { setPcOnlineOptions(false); setLegacyEntry(false); }}>이 PC의 업무 로그인으로 돌아가기</button>}
        {showAccountTools && emailEntry && showExistingLogin && <EmailLoginMode authenticateEmail={authenticateEmail} onAuthenticated={onAuthenticated}
          prepareSocialActor={prepareSocialActor}
          disabled={accountLoginBlocked} sessionKey={accountSessionKey}
          socialApi={socialApi ?? (localFirst ? mobileSocialLogin : undefined)} readStatus={readEmailStatus} mobile={localFirst}
          onOpenStoreWorkspace={desktopHub && !headquarters ? setWorkspaceMembership : undefined}
          onConnected={async value => {
            if (value.restartRequired && typeof onRequestHostExit === 'function') {
              await desktopStoreWorkspace('prepare-reopen');
              await onRequestHostExit();
            }
          }}
          onInteractionChange={setAccountInteraction}
          onBusyChange={value => { accountSubmittingRef.current = value; setAccountSubmitting(value); }} />}
        {!pinFirst && showAccountTools && showExistingLogin && (desktopHub && activeStaff.length > 0 && storageReady || (desktopHub || localFirst) && typeof authenticateEmail === "function") && <div className="staff-login-account-tools">
          {desktopHub && !desktopCredentials && activeStaff.length > 0 && storageReady && <CentralEmailRecoveryEntry disabled={loginBusy || reconnecting || refreshingProfile} />}
          {(desktopHub || localFirst) && showExistingLogin && typeof authenticateEmail === "function"
            && (!directAccess || legacyEntry || openStaffPin) && <button type="button"
            className={directAccess && legacyEntry ? "secondary-button store-access-back" : "secondary-button"}
          disabled={loginBusy || !!pinRecoveryTarget || identityRecoveryOpen} onClick={() => {
            if (directAccess && !legacyEntry) { openStaffPin?.(null); return; }
            if (desktopHub) changeLoginMode("staff");
            setLegacyEntry(value => !value); setPin(""); setAuthError(null);
          }}>
          {legacyEntry ? directAccess ? <><ArrowLeft size={17} aria-hidden="true" />다른 로그인 방법</> : "이메일 로그인으로 돌아가기" : localFirst ? "이전에 준비한 PIN 계정 사용" : "이 PC에서 PIN으로 로그인"}</button>}
        </div>}
        {localFirst && emailEntry && <p className="mobile-central-login-note">{activeStaff.some(row => canOfferLocalLogin(pairedHubStatus, row))
          ? pinFirst ? 'PC가 꺼져 있으면 ‘직원 PIN 로그인’에서 준비된 본인 계정을 선택하세요.'
            : 'PC가 꺼져 있으면 ‘이전에 준비한 PIN 계정 사용’을 누르세요. 담당 차트와 내 초안만 열립니다.'
          : '처음 사용할 때는 매장 PC에서 본인 계정이 등록되어 있어야 합니다. 새 매장 가입과 직원 등록은 매장 PC에서 진행해주세요.'}</p>}
        {!compactPin && loginMethods}

        {!storageReady && (
          <div className="staff-login-state" role="status">
            <LockKey size={19} />
            <span>기기 저장소 준비 중입니다. 준비가 끝나면 로그인할 수 있습니다.</span>
          </div>
        )}
        {storageError && (
          <div className="staff-login-state error" role="alert">
            <WarningCircle size={20} weight="fill" />
            <span>{storageError?.code === 'SHOP_CUSTOMER_DATA_PROTECTED'
              ? '고객자료 보호 확인을 기다리고 있습니다. 기존 자료와 작성 내용은 유지됩니다.'
              : <>저장소 오류가 있어 운영 인증으로 사용할 수 없습니다. {storageError?.message ?? String(storageError)}</>}</span>
          </div>
        )}
        {/* Preserve the verified setup form and its in-memory PIN during roster refresh. */}
        {showFirstRun && <div hidden={showExistingLogin && accountLoginVisible}><FirstRunSetup ready={storageReady} hasRoster={activeStaff.length > 0} onAvailability={setFirstRunRequired} onBusyChange={setFirstRunBusy} onRequestHostExit={onRequestHostExit}
          onAuthenticated={async actor => onAuthenticated(prepareSocialActor ? await prepareSocialActor(actor) : actor)}
          onConfigured={() => refreshStaffDirectory?.({ source: "hub" })} /></div>}
        {pinRecoveryTarget && <PinRecoveryPanel key={`${pinRecoveryTarget.id}:${pinRecoveryTarget.role}`} target={pinRecoveryTarget} staffMembers={staffMembers} onAction={managePinRecovery}
          onClose={() => { setPinRecoveryTargetId(null); setPin(""); setAuthError(null); }}
          onCompleted={() => refreshStaffDirectory?.({ source: "hub" })} />}
        {showAccountTools && accountLoginVisible && !emailEntry && showExistingLogin && <AccountLoginMode authenticateAccount={authenticateAccount} onAuthenticated={onAuthenticated}
          registeredPc={desktopCredentials}
          manageAdministratorIdentity={manageAdministratorIdentity} administratorIdentityScope={administratorIdentityScope}
          onChooseStaff={() => changeLoginMode("staff")} disabled={accountLoginBlocked} headquarters={headquarters} sessionKey={accountSessionKey}
          onBusyChange={value => { accountSubmittingRef.current = value; setAccountSubmitting(value); }} />}
        {!waitingForDeviceStorage && showAccountTools && !accountLoginVisible && !emailEntry && showExistingLogin && (!pinRecoveryTarget || pinRecoveryTarget.role === "director") && <form className="staff-login-form" onSubmit={submit}>
          <div className="staff-login-selection">
          {pinFirst && !selectedStaff && activeStaff.length > 0 && <button type="button" className="staff-current-choice"
            aria-expanded={staffPickerOpen} aria-controls="staff-choice-list" disabled={mobileNavigationBusy}
            onClick={() => setStaffPickerOpen(open => !open)}>
            <strong>본인 이름을 선택하세요</strong><span>{staffPickerOpen ? "선택 닫기" : "직원 선택"}</span>
          </button>}
          {!desktopHub && selectedStaff && <button className="staff-current-choice" disabled={pinFirst && mobileNavigationBusy} type="button" aria-expanded={staffPickerOpen} aria-controls="staff-choice-list" onClick={() => setStaffPickerOpen(open => !open)}><span><strong>{selectedStaff.name}</strong><small>{getStaffRoleLabel(selectedStaff.role)}</small></span><span>{staffPickerOpen ? '선택 닫기' : '직원 변경'}</span></button>}
          {staffDirectoryError && !desktopHub && !staffPickerOpen && <p className="staff-login-directory-error" role="alert">{getStaffDirectoryErrorMessage(staffDirectoryError, { platform: pairedHubStatus?.platform, cleanupKind: pairedHubStatus?.cleanupKind })}</p>}
          {compactPin ? <div className="store-pin-staff">
            {pinStaff.length > 0 && <label>
              <span>직원 선택</span>
              <select ref={pinStaffSelectRef} aria-label="PIN 사용 직원 선택" value={pinReady ? selectedStaff.id : ""} disabled={submitting}
                onChange={event => chooseStaff(event.target.value)}>
                {!pinReady && <option disabled value="">직원 선택</option>}
                {pinStaff.map(row => <option value={row.id} key={row.id}>{row.name} · {getStaffRoleLabel(row.role)}</option>)}
              </select>
            </label>}
            {pcRosterReady && pinStaff.length === 0 && <p role="status">현재 이 매장에서 PIN으로 로그인할 수 있는 직원이 없습니다. 원장님께 직원 등록 상태를 확인해 주세요.</p>}
            {typeof refreshStaffDirectory === "function" && <button type="button" className="secondary-button"
              disabled={!storageReady || submitting || staffDirectoryStatus === "loading"} onClick={() => refreshStaffDirectory({ source: "hub" })}>
              {staffDirectoryStatus === "loading" ? "확인 중" : "명단 새로고침"}
            </button>}
            {staffDirectoryError && <p role="alert">이 PC에서 직원 명단을 확인하지 못했습니다. 명단을 새로고침한 뒤 본인 이름을 다시 선택해 주세요.</p>}
            {staffDirectoryCacheWarning && <p role="status">직원 명단을 이 PC에 보관하지 못했습니다. 다음 실행 때 다시 불러옵니다.</p>}
          </div> : <div id="staff-choice-list" hidden={!desktopHub && (pinFirst ? activeStaff.length > 0 : !!selectedStaff) && !staffPickerOpen}>
          {pairedMode && (
          <div className="staff-login-directory">
            <div className="staff-login-directory-toolbar">
              <strong>{directAccess ? "PIN 사용 직원" : "직원 명단"} {pinStaff.length > 0 ? `${pinStaff.length}명` : ""}</strong>
              <button type="button" className="secondary-button compact" disabled={!storageReady || staffDirectoryStatus === "loading"} onClick={() => refreshStaffDirectory?.({ source: "hub" })}>
                {staffDirectoryStatus === "loading" ? "명단 확인 중" : localFirst ? "PC 최신 명단 가져오기" : "명단 다시 확인"}
              </button>
            </div>
            {staffDirectoryError ? (
              <p className="staff-login-directory-error" role="alert">{getStaffDirectoryErrorMessage(staffDirectoryError, { platform: pairedHubStatus?.platform, cleanupKind: pairedHubStatus?.cleanupKind })}{activeStaff.length > 0 ? desktopHub ? " 이전에 확인한 명단이며, PIN 인증은 PC 서비스에서 다시 확인합니다." : " ‘기기 사용 준비됨’ 직원을 선택하면 PC 없이 시작할 수 있습니다." : ""}</p>
            ) : (
              <p role="status">{localFirst ? staffDirectoryProvenance.cached ? "이 기기에 보관된 직원 명단" : "PC에서 확인한 직원 명단" : staffDirectoryStatus === "ready" ? "PC 등록 직원" : "직원 명단 확인 중…"}</p>
            )}
            {staffDirectoryCacheWarning && <p role="status">현재 명단으로 로그인할 수 있지만 기기 보관에 실패했습니다. 다음 실행 때 PC에서 다시 불러옵니다.</p>}
          </div>
        )}

          <div className="staff-login-list" role="listbox" aria-label="활성 직원 선택">
            {pinStaff.map((staff) => (
              <button
                key={staff.id}
                type="button"
                className={staff.id === selectedStaff?.id ? "selected" : ""}
                aria-selected={staff.id === selectedStaff?.id}
                role="option"
                disabled={submitting}
                onClick={() => { chooseStaff(staff.id); setStaffPickerOpen(false); }}
              >
                <strong>{staff.name}</strong>
                <span>{getStaffRoleLabel(staff.role)}</span>
                {!desktopHub && staff.localCredentialAvailable === true && <small>{staff.authorityState === "legacy_local_only" ? "이전 직원 · 기기 사용 가능 / 전송 전 검토" : "기기 사용 준비됨"}</small>}
                {localFirst && staff.localCredentialAvailable !== true && <small>{getLocalCredentialState(staff) === "refresh_required" ? "PIN·권한 갱신 필요" : "처음 사용 준비 필요"}</small>}
              </button>
            ))}
            {directAccess && activeStaff.length > 0 && !pinStaff.length && <p role="status">이 PC에서 PIN으로 로그인할 수 있는 직원이 없습니다. 사이트 계정으로 로그인하세요.</p>}
            {activeStaff.length === 0 && <p className="staff-login-empty">{!pairedMode || staffDirectoryStatus === "ready"
              ? "로그인 가능한 재직 직원이 없습니다. PC 설정의 직원 관리에서 재직 직원을 확인해 주세요."
              : desktopHub && (staffDirectoryError || connectionNeedsRecovery) ? "직원 명단을 아직 확인하지 못했습니다. PC 서비스 복구 후 다시 표시됩니다."
              : staffDirectoryError ? "직원 명단을 아직 확인하지 못했습니다." : "직원 명단을 불러오는 중입니다."}</p>}
          </div>
          </div>}
          </div>

          <div className="staff-login-unlock">
          {localFirst && selectedStaff && <div className={`staff-preparation-state${needsLocalPreparation ? " needs-preparation" : ""}`} role="status">
            <strong>{refreshingPin ? "PIN·권한 다시 확인" : needsLocalPreparation ? "처음 사용 준비" : "✓ 이 기기에서 바로 로그인 가능"}</strong>
            {needsLocalPreparation && <p>{refreshingPin
              ? "매장 PC와 같은 공유기에 연결한 뒤 현재 PC PIN을 입력하세요. 확인 후 이 휴대폰의 사용 준비를 갱신합니다. 기록은 유지됩니다."
              : "매장 PC와 같은 공유기에 연결하고, PC에서 설정한 직원 PIN을 입력하세요. 확인 후 이 휴대폰에도 사용 준비를 마칩니다."}</p>}
          </div>}
          {directAccess && !pinReady && pinStaff.length > 0 && <p role="status">PIN을 사용할 직원을 선택하세요.</p>}
          <label className="staff-pin-field">
            <span>{compactPin ? "6자리 PIN" : desktopHub && selectedStaff && pinReady ? `${selectedStaff.name} · 6자리 PIN` : refreshingPin ? "현재 PC PIN · 6자리" : needsLocalPreparation ? "이 직원의 PC PIN · 6자리" : "6자리 PIN"}</span>
            <input
              ref={pinInputRef}
              value={pin}
              onChange={(event) => {
                setAuthError(null);
                setPin(normalizePinInput(event.target.value));
              }}
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={PIN_LENGTH}
              autoComplete={pinFirst ? "off" : "one-time-code"}
              placeholder={pinFirst ? "" : directAccess ? "숫자 6자리 입력" : "••••••"}
              aria-describedby={directAccess ? "store-pin-effect" : undefined}
              disabled={waitingForStaff || !pinReady || !storageReady || submitting || (localFirst ? refreshingProfile : reconnecting) || lockedSeconds > 0}
            />
          </label>

          {desktopHub && <div className="staff-login-keyboard-help">
            <span>키보드 숫자 입력 · Enter로 로그인</span>
            <button type="button" disabled={!pinReady} aria-expanded={desktopKeypadOpen && pinReady} aria-controls="staff-login-keypad" onClick={() => setDesktopKeypadOpen((open) => !open)}>
              <Keyboard size={18} /> {desktopKeypadOpen ? "숫자패드 접기" : "화면 숫자패드"}
            </button>
          </div>}
          {!waitingForStaff && (!desktopHub || desktopKeypadOpen && pinReady) && <div className="pin-pad" id="staff-login-keypad" aria-label="숫자 PIN 패드">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => (
              <button key={digit} type="button" onClick={() => inputDigit(digit)}>{digit}</button>
            ))}
            <button type="button" onClick={() => setPin("")}>지움</button>
            <button type="button" onClick={() => inputDigit("0")}>0</button>
            <button type="button" onClick={backspace}>←</button>
          </div>}

          {authError && (
            <div className="staff-login-error" role="alert">
              {getStaffAuthErrorMessage(authError, now, { pairedMode, platform: pairedHubStatus?.platform, cleanupKind: pairedHubStatus?.cleanupKind })}
            </div>
          )}
          {lockedSeconds > 0 && (
            <div className="staff-login-countdown" role="status">
              {lockedSeconds}초 후 재시도할 수 있습니다.
            </div>
          )}

          {directAccess && <p className="staff-pin-effect" id="store-pin-effect">PIN을 제출하면 자동 로그인과 기존 이메일 로그인이 해제됩니다.</p>}
          <button className="primary-button staff-login-submit" type="submit" disabled={!canSubmit}>
            {submitting ? needsLocalPreparation ? "PIN 확인·기기 사용 준비 중" : "확인 중" : refreshingPin ? "현재 PIN으로 갱신 후 시작" : needsLocalPreparation ? "PC로 사용 준비 후 시작" : localFirst ? "이 기기에서 업무 시작" : "잠금 해제"}
          </button>
          {localFirst && localLoginAvailable && <button type="button" className="staff-pin-refresh-link"
            disabled={submitting || refreshingProfile || lockedSeconds > 0}
            onClick={() => { setRefreshPinStaffId(refreshingPin ? "" : selectedStaff.id); setPin(""); setAuthError(null); }}>
            {refreshingPin ? "취소 · 기존 기기 PIN으로 로그인" : "PC에서 PIN을 바꾸셨나요?"}
          </button>}
          {pinReady && desktopHub && !headquarters && selectedStaff?.role === "therapist" && typeof managePinRecovery === "function" &&
            <button type="button" className="staff-pin-recovery-link" disabled={!storageReady || submitting || reconnecting}
              onClick={() => { setPin(""); setAuthError(null); setPinRecoveryTargetId(selectedStaff.id); }}>PIN을 잊었나요? · 매장관리자 승인</button>}
          {pinReady && desktopHub && !headquarters && selectedStaff?.role === "therapist" && typeof managePinRecovery === "function" &&
            <p className="staff-pin-recovery-note">매장관리자가 이 PC에서 승인하면 새 PIN을 정할 수 있습니다.</p>}
          {pinReady && desktopHub && !headquarters && selectedStaff?.role === "director" && typeof managePinRecovery === "function" &&
            <button type="button" className="staff-pin-recovery-link" disabled={!storageReady || submitting || reconnecting}
              onClick={() => { setPin(""); setAuthError(null); setPinRecoveryTargetId(selectedStaff.id); }}>PIN을 잊었나요? · 이메일 복구</button>}
          {pinReady && desktopHub && ["director", "hq"].includes(selectedStaff?.role) && manageAdministratorIdentity && <AdministratorIdentityRecovery
            onAction={manageAdministratorIdentity} purpose="reset_local_pin" staffId={selectedStaff.id}
            targetLabel={selectedStaff.name ?? selectedStaff.displayName} triggerLabel="이 PC의 PIN 복구 · 휴대전화 본인확인"
            scopeKey={JSON.stringify([administratorIdentityScope, accountSessionKey, selectedStaff.id])}
            disabled={!storageReady || loginBusy || reconnecting || refreshingProfile || !!pinRecoveryTarget}
            onOpen={() => { setPin(""); setAuthError(null); }} onDirtyChange={setIdentityRecoveryOpen}
            onClose={() => refreshStaffDirectory?.({ source: "hub" })} />}
          </div>
        </form>}
        {pinFirst && pairedHubStatus?.nativeAvailable === true && <MobileStaffPrivateAccess key={pairedHubStatus.deviceId} />}
        <Footer {...(directAccess ? { className: "store-access-footer" } : {})}>
        <details className="staff-login-help" open={setupStorePc ? undefined : (connectionNeedsRecovery && !localLoginAvailable) || pairedHubStatus?.logoutPending || recoveryOpen || !activeStaff.length}>
          <summary>{directAccess && <Question size={18} aria-hidden="true" />}{setupStorePc ? "설정 도움말" : "도움말 · 연결·복구"}</summary>
          {pinFirst && !emailEntry && <p>직원 선택에서 본인의 이름과 역할을 확인하고 본인 PIN 6자리를 입력하세요.</p>}
          {!setupStorePc && (!pinFirst || emailEntry) && <p>{emailEntry ? "로그인한 뒤 사용할 계정을 선택하세요." : accountLoginVisible ? "본사 마스터 계정명 → 공통 6자리 PIN → 업무 시작." : "직원 선택 → 이 PC에 등록한 본인의 6자리 PIN → 업무 시작."} PC에서는 Enter 키로 시작할 수 있습니다.</p>}
          {localFirst && <p>{localLoginAvailable ? 'PC가 꺼져 있어도 기기 PIN으로 담당 차트와 내 초안만 열 수 있습니다. 저장한 차트는 PC에 다시 연결한 뒤 전송합니다.' : '새 직원은 PC가 켜진 매장망에서 처음 한 번 사용 준비가 필요합니다.'}</p>}
          {localFirst && <p>일반 직원의 PIN을 잊었다면 매장 PC 로그인 화면에서 직원을 선택하고 ‘PIN을 잊었나요?’를 누르세요. 매장관리자의 승인으로 새 PIN을 정한 뒤, 이 휴대폰에서 ‘PC에서 PIN을 바꾸셨나요?’로 확인하세요. 새 직원이 안 보이면 직원 변경에서 ‘PC 최신 명단 가져오기’를 누르세요.</p>}
          {compactPin && loginMethods}
          {support}
          {localFirst && <EmergencyLocalAccess platform="android" staffMembers={activeStaff} selectedStaff={selectedStaff} onPrepared={() => refreshStaffDirectory?.()} />}
          {setupStorePc && workspaceChooser}
          <AppVersionBadge />
        </details>
        {!setupStorePc && workspaceChooser}
        {desktopHub && !headquarters && typeof onRequestHostExit === "function" && (
          <button type="button" className="secondary-button staff-login-exit"
            disabled={submitting || accountSubmitting || reconnecting || refreshingProfile || firstRunBusy || !!pinRecoveryTarget || identityRecoveryOpen}
            onClick={onRequestHostExit}>{directAccess && <Power size={18} aria-hidden="true" />}프로그램 전체 종료</button>
        )}
        </Footer>
      </section>
    </main>
    </StoreLoginFrame>
  );
}

export default StaffLoginScreen;
