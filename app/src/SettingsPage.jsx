import { useEffect, useRef, useState } from "react";
import { APP_EDITION, LOCAL_DISTRIBUTION, STORE_DEVELOPMENT_DISTRIBUTION } from "./domain/appEdition.js";
import { PcApiKeySettings } from "./PcApiKeySettings.jsx";
import { pcKeyScope } from "./pcApiVault.js";
import { ConsultationSettings } from "./ConsultationSettings.jsx";
import { CentralSessionSettings } from "./CentralSessionSettings.jsx";
import { CentralAccountClosurePanel, nativeAccountClosure } from './CentralAccountClosurePanel.jsx';
import { TossConnectionSettings } from './TossConnectionSettings.jsx';
import { ClinicArchivePanel } from "./ClinicArchivePanel.jsx";
import { EmployeeDocumentsPanel } from "./EmployeeDocumentsPanel.jsx";
import { ActiveStoragePanel } from './ActiveStoragePanel.jsx';
import { AppointmentSettingsHost } from "./appointments/AppointmentSettings.jsx";
import {
  Archive,
  Check,
  CalendarDots,
  DeviceMobile,
  IdentificationCard,
  Microphone,
  GearSix,
  ListChecks,
  LockKey,
  LinkBreak,
  PencilSimple,
  Plus,
  SlidersHorizontal,
  SquaresFour,
  Trash,
  ArrowCounterClockwise,
  X,
} from "@phosphor-icons/react";
import { BenefitPolicySettings } from "./BenefitsPanel.jsx";
import { DeviceOperationsPanel } from "./DeviceOperationsPanel.jsx";
import { PairedAccountRecovery } from "./PairedAccountRecovery.jsx";
import { DesktopStaffPrivateAccess, MobileStaffPrivateAccess } from "./StaffPrivateAccessPanel.jsx";
import { ConsultationQuestionSettings } from "./ConsultationQuestionSettings.jsx";
import { makeStaffEditorDraft, validateStaffEditorChange } from "./settingsEditing.js";
import { useSettingsConfirmation } from "./SettingsConfirmation.jsx";
import "./settingsEditing.css";
import "./settingsSections.css";
import "./settingsWorkspaceDesign.css";
import { HeadquartersSetup } from "./HeadquartersSetup.jsx";
import { VoiceSettings } from "./VoiceSettings.jsx";
import { AppVersionDetails } from "./AppVersion.jsx";
import { PcLocalWorkSettings } from "./PcLocalWork.jsx";
import { isStaffManager } from "./staffRoute.js";
import { isLocalOperationMode } from "./localOperationUi.js";
import { EmergencyLocalAccess } from "./EmergencyLocalAccess.jsx";
import {
  canEditStaffMember,
  getCreatableStaffRoles,
  getEmploymentLabel,
  getStaffManagementProjection,
  getStaffRoleLabel,
  getStaffAuthErrorMessage,
  normalizePinInput,
  normalizeEmploymentState,
  normalizeStaffRole,
} from "./staffIdentityUi.js";

const sectionIcons = {
  display: SquaresFour,
  staff: LockKey,
  operations: SlidersHorizontal,
  appointments: CalendarDots,
  connection: DeviceMobile,
  voice: Microphone,
  apiKey: LockKey,
  archive: Archive,
  "employee-documents": IdentificationCard,
  account: GearSix,
};

export function SettingsPage({
  role = "therapist",
  actor = null,
  appointmentApi = null,
  tossConnectionApi = null,
  archiveApi = null,
  employeeDocumentsApi = null,
  settings = {},
  setSettings = () => {},
  saveReturnBenefitSettings = null,
  notify = () => {},
  onDirtyChange = null,
  deviceOperationsCenter = null,
  deviceOperationsReady = undefined,
  deviceOperationsError = null,
  cloudConnection = null,
  pairedHubStatus = null,
  accountClosureApi = null,
  accountClosureDisabled = false,
  prepareAndroidTrialUpdate = null,
  androidTrialInstallation = null,
  syncActivity = null,
  onCheckConnection = null,
  syncSessionKey = "",
  disconnectPairedHub = null,
  recoverPairedAccount = null,
  lanPairedHubAction = null,
  createCloudDeviceInvite = null,
  configureSyntheticLocalHub = null,
  loadDeviceOperationsCenter = null,
  retryDeviceSync = null,
  staffMembers = [],
  createStaffMember = null,
  loadHeadquartersSetup = null,
  createHeadquarters = null,
  updateStaffMember = null,
  resetStaffPin = null,
  currentDeviceId = null,
  deviceKind = "desktop_client",
  voice = null,
}) {
  const [selectedSection, setSelectedSection] = useState("display");
  const [questionsDirty, setQuestionsDirty] = useState(false);
  const [deviceOperationsDirty, setDeviceOperationsDirty] = useState(false);
  const [staffDirectoryDirty, setStaffDirectoryDirty] = useState(false);
  const [headquartersDirty, setHeadquartersDirty] = useState(false);
  const [emergencyDirty, setEmergencyDirty] = useState(false);
  const [appointmentSettingsDirty, setAppointmentSettingsDirty] = useState(false);
  const [archiveDirty, setArchiveDirty] = useState(false);
  const [tossBusy, setTossBusy] = useState(false);
  const [accountClosureDirty, setAccountClosureDirty] = useState(false);
  const [pcLocalWorkDirty, setPcLocalWorkDirty] = useState(false);
  const canManage = isStaffManager(role);
  const localOperation = isLocalOperationMode(pairedHubStatus);
  const canManageCentral = canManage && !localOperation;
  const isDesktopClient = deviceKind === "desktop_client";
  const canConfigureAppointments = canManage && ["desktop_client", "windows_tablet"].includes(deviceKind) && appointmentApi;
  const consultationSettings = (LOCAL_DISTRIBUTION || STORE_DEVELOPMENT_DISTRIBUTION) && voice?.supported && voice.platform === "windows";
  const sections = [{ id: "display", label: "내 화면" }, ...(canManage ? [{ id: "staff", label: "직원·권한" }] : []), ...(canManageCentral ? [{ id: "operations", label: "운영 기준" }] : []), ...(canConfigureAppointments ? [{ id: "appointments", label: "예약·매장 색상" }] : []), { id: "connection", label: "기기 연결·설치" }, ...(voice ? [{ id: "voice", label: LOCAL_DISTRIBUTION ? "녹음·보관" : consultationSettings ? "녹음·AI" : "녹음·보관" }] : [])];
  const canManageKey = LOCAL_DISTRIBUTION && isDesktopClient && role === 'director'
    && pairedHubStatus?.platform === 'windows' && !!pcKeyScope(actor);
  if (canManageKey) sections.push({ id: 'apiKey', label: 'API 키' });
  const canArchive = canManage && archiveApi && pairedHubStatus?.platform === "windows";
  if (canArchive) sections.push({ id: "archive", label: "자료 보관·복구" });
  const canReadEmployeeDocuments = isDesktopClient && pairedHubStatus?.platform === "windows" && typeof employeeDocumentsApi === "function";
  if (canReadEmployeeDocuments) sections.push({ id: "employee-documents", label: "내 정보 안내" });
  const canCloseOwnAccount = !LOCAL_DISTRIBUTION && APP_EDITION === 'store' && !localOperation && isDesktopClient && pairedHubStatus?.platform === 'windows'
    && actor?.authenticated === true && ['director', 'therapist'].includes(role) && !actor?.masterIdentity
    && (typeof accountClosureApi === 'function' || pairedHubStatus?.nativeAvailable === true);
  if (canCloseOwnAccount) sections.push({ id: 'account', label: '내 계정' });
  const section = sections.some((item) => item.id === selectedSection) ? selectedSection : "display";
  const otherSettingsDirty = (canManage && (questionsDirty || staffDirectoryDirty || headquartersDirty || emergencyDirty || appointmentSettingsDirty || archiveDirty || tossBusy)) || deviceOperationsDirty;
  const pageDirty = otherSettingsDirty || accountClosureDirty || pcLocalWorkDirty;

  useEffect(() => {
    onDirtyChange?.(pageDirty);
  }, [onDirtyChange, pageDirty]);

  useEffect(() => {
    if (!pageDirty) return undefined;
    const guard = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [pageDirty]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  if (APP_EDITION === "headquarters") return <div className="workspace-page settings-page">
    <header className="page-header compact-page-header"><h1>본사 계정·설정</h1></header>
    <AppVersionDetails />
    {canArchive && <ClinicArchivePanel key={`archive:${actor?.id}:${pairedHubStatus?.deviceId}`} api={archiveApi} onDirtyChange={setArchiveDirty} />}
    <section className="settings-card"><h2>PC 로그인 유지</h2>
      <CentralSessionSettings settings={settings} setSettings={setSettings} /></section>
    {role === "hq" && <StaffManagementSection role={role} actor={actor} headquartersOnly staffMembers={staffMembers}
      createStaffMember={createStaffMember} updateStaffMember={updateStaffMember} resetStaffPin={resetStaffPin}
      currentDeviceId={currentDeviceId} notify={notify} onDirtyChange={setStaffDirectoryDirty} />}
  </div>;

  return (
    <div className="workspace-page settings-page">
      <header className="page-header compact-page-header"><div className="page-heading-copy"><h1>화면·운영 설정</h1><p>상세 차팅, 고객 이력과 현재 기기 상태를 확인합니다.</p></div><div className="page-actions"><span className={`permission-chip ${canManage ? "owner" : "staff"}`}><LockKey size={16} />{canManage ? "운영 설정 가능" : "개인 화면·내 기기 확인"}</span></div></header>
      <nav className="settings-section-nav" aria-label="설정 분류">{sections.map((item) => {
        const Icon = sectionIcons[item.id];
        return <button type="button" key={item.id} aria-pressed={section === item.id} disabled={accountClosureDirty && section !== item.id} onClick={() => setSelectedSection(item.id)}>
          <Icon size={21} weight="duotone" aria-hidden="true" />
          <span>{item.label}{item.id === "connection" && deviceOperationsError ? " · 확인 필요" : ""}</span>
        </button>;
      })}</nav>
      {canManageKey && section === 'apiKey' && <PcApiKeySettings
        key={JSON.stringify([actor.storeId, actor.id, actor.authGrantId])} actor={actor} />}
      {section === 'account' && canCloseOwnAccount && <CentralAccountClosurePanel api={accountClosureApi ?? nativeAccountClosure}
        sessionKey={JSON.stringify([actor?.id, actor?.authGrantId, pairedHubStatus?.realmId, pairedHubStatus?.deviceId, pairedHubStatus?.benefitSessionGeneration])}
        disabled={accountClosureDisabled || otherSettingsDirty} onDirtyChange={setAccountClosureDirty} onSessionChanged={onCheckConnection} />}
      {section === "employee-documents" && canReadEmployeeDocuments && <EmployeeDocumentsPanel
        key={`${actor?.id}:${pairedHubStatus?.attributionAuthGrantId}:${pairedHubStatus?.benefitSessionGeneration}`} api={employeeDocumentsApi} />}
      {localOperation && <section className="settings-card"><div className="settings-card-heading"><LockKey size={23} /><div><h2>이 기기에서 업무 계속하기</h2><p>문진·차팅·관리 기록과 화면 방식은 사용할 수 있습니다. 프로그램 편집은 기존 실장·원장·본사 권한을 유지합니다.</p></div></div><p>전체 매출 기준, 직원·PIN·기기 권한, 공통 상담 항목·혜택 정책은 PC에서 관리해주세요.</p></section>}
      <div className="settings-section" hidden={section !== "staff"}>
      {!LOCAL_DISTRIBUTION && canManageCentral && isDesktopClient && pairedHubStatus?.nativeAvailable === true && pairedHubStatus.platform === "windows" && typeof loadHeadquartersSetup === "function" && typeof createHeadquarters === "function" && (
        <HeadquartersSetup key={`headquarters:${actor?.id}:${pairedHubStatus.realmId}:${pairedHubStatus.deviceId}`} actor={actor} loadStatus={loadHeadquartersSetup} createHeadquarters={createHeadquarters} onDirtyChange={setHeadquartersDirty} notify={notify} />
      )}
      {canManage && pairedHubStatus?.nativeAvailable === true && pairedHubStatus?.paired === true && (
        <EmergencyLocalAccess key={`emergency:${actor?.id}:${pairedHubStatus.realmId}:${pairedHubStatus.deviceId}`}
          platform={pairedHubStatus.platform} actor={actor} staffMembers={staffMembers}
          selectedStaff={staffMembers.find((staff) => staff.id === actor?.id) ?? actor}
          onDirtyChange={setEmergencyDirty} />
      )}
      </div>
      <div className="settings-section" hidden={section !== "connection"}>
      <AppVersionDetails />
      {!LOCAL_DISTRIBUTION && section === "connection" && APP_EDITION === "store" && isDesktopClient && pairedHubStatus?.platform === "windows"
        && actor?.authenticated && <PcLocalWorkSettings key={actor.authGrantId} actor={actor} onDirtyChange={setPcLocalWorkDirty} />}
      {!LOCAL_DISTRIBUTION && section === "connection" && APP_EDITION === "store" && pairedHubStatus?.nativeAvailable === true
        && (pairedHubStatus.platform === "android" ? pairedHubStatus.paired && <MobileStaffPrivateAccess key={pairedHubStatus.deviceId} onStatusChange={onCheckConnection} />
          : isDesktopClient && role === 'director' && actor?.authenticated ? <DesktopStaffPrivateAccess key={actor.authGrantId} /> : null)}
      {!LOCAL_DISTRIBUTION && canManageCentral && tossConnectionApi && <TossConnectionSettings
        key={`toss:${actor?.id}:${actor?.authGrantId}:${pairedHubStatus?.realmId}:${pairedHubStatus?.deviceId}:${syncSessionKey}`}
        api={tossConnectionApi} actor={actor} active={section === 'connection'} onBusyChange={setTossBusy} />}
      <DeviceOperationsPanel
        role={role}
        actor={actor}
        deviceKind={deviceKind}
        deviceOperationsCenter={deviceOperationsCenter}
        deviceOperationsReady={deviceOperationsReady}
        deviceOperationsError={deviceOperationsError}
        pairedHubStatus={pairedHubStatus}
        prepareAndroidTrialUpdate={prepareAndroidTrialUpdate}
        androidTrialInstallation={androidTrialInstallation}
        syncActivity={syncActivity}
        onCheckConnection={onCheckConnection}
        syncSessionKey={syncSessionKey}
        cloudConnection={cloudConnection}
        createCloudDeviceInvite={createCloudDeviceInvite}
        configureSyntheticLocalHub={configureSyntheticLocalHub}
        loadDeviceOperationsCenter={loadDeviceOperationsCenter}
        retryDeviceSync={retryDeviceSync}
        notify={notify}
        onDirtyChange={setDeviceOperationsDirty}
      />
      <PairedAccountRecovery status={pairedHubStatus} onRecover={recoverPairedAccount} onLanAction={lanPairedHubAction} />
      {canManageCentral && pairedHubStatus?.nativeAvailable === true && pairedHubStatus?.platform !== "windows" && pairedHubStatus?.paired === true && (
        <DisconnectPairedHubSection
          actor={actor}
          disconnectPairedHub={disconnectPairedHub}
          notify={notify}
        />
      )}
      </div>
      <div className="settings-grid">
        <section className="settings-card display-settings-card" hidden={section !== "display"}><div className="settings-card-heading"><SlidersHorizontal size={23} /><div><h2>차팅 기본 화면</h2><p>상세 차팅을 기본으로 두고, 필요할 때 단계형 화면으로 전환합니다.</p></div></div><div className="visual-choice-grid"><button type="button" className={settings.chartLayout === "detail" ? "selected" : ""} onClick={() => setSettings((current) => ({ ...current, chartLayout: "detail" }))}><SquaresFour className="choice-visual-icon" size={34} weight="duotone" /><strong>상세 차팅</strong><small>큰 해부학 차트와 레이어 도구를 우선 표시</small>{settings.chartLayout === "detail" && <Check size={19} weight="bold" />}</button><button type="button" className={settings.chartLayout === "focus" ? "selected" : ""} onClick={() => setSettings((current) => ({ ...current, chartLayout: "focus" }))}><ListChecks className="choice-visual-icon" size={34} weight="duotone" /><strong>단계형 차팅</strong><small>상세 차팅·요약·추천을 한 단계씩 표시</small>{settings.chartLayout === "focus" && <Check size={19} weight="bold" />}</button></div></section>
        <section className="settings-card display-settings-card" hidden={section !== "display"}><div className="settings-card-heading"><GearSix size={23} /><div><h2>고객 이력 기본 화면</h2><p>기록 내용은 같고 보여주는 방식만 달라집니다.</p></div></div><div className="visual-choice-grid"><button type="button" className={settings.historyLayout === "split" ? "selected" : ""} onClick={() => setSettings((current) => ({ ...current, historyLayout: "split" }))}><SquaresFour className="choice-visual-icon" size={34} weight="duotone" /><strong>관리 전·후 분리</strong><small>고객 반응을 전후 칸으로 빠르게 비교</small>{settings.historyLayout === "split" && <Check size={19} weight="bold" />}</button><button type="button" className={settings.historyLayout === "combined" ? "selected" : ""} onClick={() => setSettings((current) => ({ ...current, historyLayout: "combined" }))}><ListChecks className="choice-visual-icon" size={34} weight="duotone" /><strong>통합 방문 기록</strong><small>회차별 흐름을 한 문서처럼 확인</small>{settings.historyLayout === "combined" && <Check size={19} weight="bold" />}</button></div></section>
        {canManageCentral && <section className="settings-card sales-analysis-settings" hidden={section !== "operations"}><div className="settings-card-heading"><SlidersHorizontal size={23} /><div><h2>판매 분석 기준</h2><p>재방문·재등록 관찰기간과 표본 부족 기준을 정합니다.</p></div></div><div className="settings-inline-fields"><label><span>관찰기간</span><select value={settings.salesAnalytics?.reRegistrationWindowDays ?? 90} onChange={(event) => setSettings((current) => ({ ...current, salesAnalytics: { ...current.salesAnalytics, reRegistrationWindowDays: Number(event.target.value) } }))}><option value="60">60일</option><option value="90">90일</option><option value="120">120일</option><option value="180">180일</option></select><small>기본 90일</small></label><label><span>표본 부족</span><select value={settings.salesAnalytics?.minimumSampleSize ?? 10} onChange={(event) => setSettings((current) => ({ ...current, salesAnalytics: { ...current.salesAnalytics, minimumSampleSize: Number(event.target.value) } }))}><option value="5">5건 미만</option><option value="10">10건 미만</option><option value="15">15건 미만</option><option value="20">20건 미만</option></select><small>비율과 함께 실제 건수를 표시합니다.</small></label></div></section>}
        {canManageCentral && <section className="settings-card security-settings-card" hidden={section !== "staff"}><div className="settings-card-heading"><LockKey size={23} /><div><h2>로그인 유지·PIN</h2><p>이 PC의 로그인 시간과 PIN 확인 기준입니다.</p></div></div><div className="settings-inline-fields">{isDesktopClient ? <CentralSessionSettings settings={settings} setSettings={setSettings} /> : <label><span>유휴 자동잠금</span><select value={settings.security?.idleLockMinutes ?? 10} onChange={(event) => setSettings((current) => ({ ...current, security: { ...current.security, idleLockMinutes: Number(event.target.value) } }))}><option value="5">5분</option><option value="10">10분</option><option value="15">15분</option><option value="30">30분</option></select><small>현재 적용 · 기본 10분</small></label>}<div className="security-rule-note"><strong>PIN 오류 제한</strong><span>5회 오류 시 30초 잠금 · 잠금 중에는 재시도 버튼을 비활성화합니다.</span></div></div></section>}
      </div>

      <div className="settings-section" hidden={section !== "voice"}>
        {consultationSettings && section === "voice" && <ConsultationSettings key={JSON.stringify([actor?.storeId, actor?.id])} actor={actor} />}
        {voice && <VoiceSettings voice={voice} canManage={canManage} separateCapture={consultationSettings} />}
      </div>
      <div className="settings-section" hidden={section !== "archive"}>{canArchive && <><ActiveStoragePanel editsApi={archiveApi?.storageEdits} /><ClinicArchivePanel key={`archive:${actor?.id}:${pairedHubStatus?.deviceId}`} api={archiveApi} onDirtyChange={setArchiveDirty} /></>}</div>

      <div className="settings-section" hidden={section !== "appointments"}>{canConfigureAppointments && <AppointmentSettingsHost api={appointmentApi} actor={actor} ready={deviceOperationsReady} staffMembers={staffMembers} onDirtyChange={setAppointmentSettingsDirty} />}</div>

      <div className="settings-section" hidden={section !== "operations"}>{canManageCentral && <BenefitPolicySettings role={role} actor={actor} settings={settings} saveReturnBenefitSettings={saveReturnBenefitSettings} notify={notify} />}</div>

      <div className="settings-section" hidden={section !== "staff"}>
      {canManageCentral && isDesktopClient && (
        <StaffManagementSection
          role={role}
          actor={actor}
          staffMembers={staffMembers}
          createStaffMember={createStaffMember}
          updateStaffMember={updateStaffMember}
          resetStaffPin={resetStaffPin}
          currentDeviceId={currentDeviceId}
          notify={notify}
          onDirtyChange={setStaffDirectoryDirty}
        />
      )}
      {canManage && !isDesktopClient && (
        <section className="settings-card staff-management-card staff-management-pc-boundary">
          <div className="settings-card-heading"><LockKey size={23} /><div><h2>직원 관리</h2><p>직원 명단과 PIN 관리는 매장 PC에서 진행합니다.</p></div></div>
          <div className="permission-explanation"><LockKey size={20} /><p><strong>태블릿에서는 직원 명단을 표시하지 않습니다.</strong><span>현재 기기는 직원 인증만 수행하며, 기본 기기 지정도 PC에서 관리합니다.</span></p></div>
        </section>
      )}

      </div>
      <div className="settings-section" hidden={section !== "operations"}>
      {canManageCentral ? <ConsultationQuestionSettings configuredQuestions={settings.consultationQuestions} saveSettings={setSettings} notify={notify} onDirtyChange={setQuestionsDirty} /> : !localOperation && <section className="settings-card therapist-settings-boundary"><div className="settings-card-heading"><LockKey size={23} /><div><h2>운영 설정</h2><p>상담 항목·가격·혜택 정책은 실장·원장에게만 표시됩니다.</p></div></div><div className="permission-explanation"><LockKey size={20} /><p><strong>현재 화면에는 개인 작업 방식만 표시합니다.</strong><span>상세/단계형 차팅과 고객 이력 방식은 위에서 바로 선택할 수 있습니다.</span></p></div></section>}
      </div>
    </div>
  );
}

function DisconnectPairedHubSection({ actor, disconnectPairedHub, notify }) {
  const [pin, setPin] = useState("");
  const [reason, setReason] = useState("");
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState("");
  const canDisconnect = Boolean(actor?.id && pin.length === 6 && reason && typeof disconnectPairedHub === "function" && !disconnecting);

  const submit = async () => {
    if (!canDisconnect) return;
    const confirmed = window.confirm("이 폴더폰의 PC 등록을 해제합니다. 이후 다시 사용하려면 최초 연결을 다시 진행해야 합니다. 연결을 해제할까요?");
    if (!confirmed) return;
    setDisconnecting(true);
    setError("");
    try {
      await disconnectPairedHub({ staffId: actor.id, pin, reason });
      setPin("");
      setReason("");
      notify("PC에서 기기 등록을 해제했습니다.");
    } catch (nextError) {
      setError(getStaffAuthErrorMessage(nextError, new Date(), { pairedMode: true }));
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <details className="settings-card paired-unpair-card">
      <summary><LinkBreak size={20} /><span><strong>이 PC 연결 해제</strong><small>기기 교체·매장 이전 때만 사용합니다.</small></span></summary>
      <div className="paired-unpair-fields">
        <label><span>확인 직원</span><input value={actor?.id ?? ""} readOnly /></label>
        <label><span>6자리 PIN</span><input type="password" inputMode="numeric" autoComplete="off" maxLength="6" value={pin} onChange={(event) => setPin(normalizePinInput(event.target.value))} /></label>
        <label><span>해제 사유</span><select value={reason} onChange={(event) => setReason(event.target.value)}><option value="">선택하세요</option><option value="device_replacement">폴더폰 교체</option><option value="pc_replacement">PC 교체</option><option value="store_move">매장 이전·네트워크 재구성</option><option value="retired">기기 사용 종료</option></select></label>
      </div>
      <p>서버 해지가 성공한 뒤에만 이 기기의 등록 profile·키·자동 Wi-Fi 연결정보를 제거합니다. 직원 로그아웃에는 이 기능을 사용하지 않습니다.</p>
      {error && <p className="paired-unpair-error" role="alert">{error}</p>}
      <button className="text-button danger paired-unpair-button" type="button" disabled={!canDisconnect} onClick={submit}>{disconnecting ? "연결 해제 중" : "확인 후 이 PC 연결 해제"}</button>
    </details>
  );
}

function StaffManagementSection({
  headquartersOnly = false,
  role,
  actor,
  staffMembers,
  createStaffMember,
  updateStaffMember,
  resetStaffPin,
  currentDeviceId,
  notify,
  onDirtyChange,
}) {
  const visibleStaff = getStaffManagementProjection(staffMembers, role).filter(staff => !headquartersOnly || staff.role === "hq");
  const creatableRoles = headquartersOnly ? ["hq"] : getCreatableStaffRoles(role);
  const [selectedId, setSelectedId] = useState("");
  const selectedStaff = visibleStaff.find((staff) => staff.id === selectedId) ?? null;
  const [draft, setDraft] = useState(() => makeStaffEditorDraft(null, role));
  const [baseline, setBaseline] = useState(() => makeStaffEditorDraft(null, role));
  const [mode, setMode] = useState("view");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [pinEditorOpen, setPinEditorOpen] = useState(false);
  const [newPin, setNewPin] = useState("");
  const [askConfirmation, confirmationDialog] = useSettingsConfirmation();
  const staffEditor = useRef(null);
  const dirty = mode !== "view" && (JSON.stringify(draft) !== JSON.stringify(baseline) || Boolean(newPin));
  const canEditSelected = mode === "create" || Boolean(selectedStaff && canEditStaffMember(role, selectedStaff));
  const listedStaff = visibleStaff.filter((staff) => showArchived || staff.employmentState !== "departed");

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (mode === "view") return;
    staffEditor.current?.scrollIntoView({ block: "nearest" });
    staffEditor.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [mode, selectedId]);

  async function confirmDiscard() {
    return !saving && (!dirty || await askConfirmation("저장하지 않은 직원 수정을 취소하고 이동할까요?"));
  }
  async function openStaff(staff) {
    if (!await confirmDiscard()) return;
    const nextDraft = makeStaffEditorDraft(staff, role);
    setSelectedId(staff.id); setDraft(nextDraft); setBaseline(nextDraft); setMode("edit");
    setPinEditorOpen(false); setNewPin(""); setMessage("");
  }
  async function cancelEdit() {
    if (!await confirmDiscard()) return;
    setDraft(baseline); setMode("view"); setSelectedId(""); setPinEditorOpen(false); setNewPin(""); setMessage("");
  }
  async function startCreate() {
    if (!await confirmDiscard()) return;
    const nextDraft = { ...makeStaffEditorDraft(null, role), ...(headquartersOnly ? { role: "hq" } : {}), storeId: actor?.storeId ?? "" };
    setMode("create");
    setSelectedId("");
    setDraft(nextDraft);
    setBaseline(nextDraft);
    setMessage("");
    setPinEditorOpen(false); setNewPin("");
  }

  function patch(field, value) {
    setMessage("");
    setDraft((current) => ({ ...current, [field]: value }));
  }

  async function saveStaff() {
    if (saving || mode === "view") return;
    const validation = validateStaffEditorChange({ draft, mode, role, actor, selectedStaff, staffMembers });
    if (validation) { setMessage(validation); return; }
    const id = draft.staffId.trim();
    const payload = {
      id,
      staffId: id,
      displayName: draft.name.trim(),
      name: draft.name.trim(),
      role: normalizeStaffRole(draft.role),
      employmentState: normalizeEmploymentState(draft.employmentState),
      storeId: draft.storeId.trim() || actor?.storeId || selectedStaff?.storeId || "",
      defaultDeviceId: draft.defaultDeviceId || null,
    };
    if (mode === "create") payload.pin = draft.pin;
    setSaving(true);
    setMessage("");
    try {
      if (mode === "create") {
        if (typeof createStaffMember !== "function") throw new Error("직원 추가 API가 아직 연결되지 않았습니다.");
        const result = await createStaffMember(payload);
        if (result === false) throw new Error("직원을 추가하지 못했습니다. 입력값은 유지됩니다.");
        notify("직원을 추가했습니다.");
        setSelectedId(payload.id);
      } else {
        if (typeof updateStaffMember !== "function") throw new Error("직원 수정 API가 아직 연결되지 않았습니다.");
        const result = await updateStaffMember(payload.id, payload);
        if (result === false) throw new Error("직원 정보를 저장하지 못했습니다. 입력값은 유지됩니다.");
        notify("직원 정보를 저장했습니다.");
      }
      setBaseline({ ...draft, pin: "" }); setDraft({ ...draft, pin: "" });
      if (!newPin) { setMode("view"); setSelectedId(""); }
    } catch (error) {
      setMessage(["LAST_ACTIVE_HQ", "HQ_AUTHORITY_MANAGED_STAFF"].includes(error?.code) ? getStaffAuthErrorMessage(error) : error?.message ?? "직원 정보를 저장하지 못했습니다. 입력값은 유지했습니다.");
    } finally {
      setSaving(false);
    }
  }

  async function resetPin() {
    if (!selectedStaff || typeof resetStaffPin !== "function") {
      setMessage("PIN 초기화 API가 아직 연결되지 않았습니다.");
      return;
    }
    if (!canEditStaffMember(role, selectedStaff)) {
      setMessage("현재 권한으로 이 직원의 PIN을 초기화할 수 없습니다.");
      return;
    }
    const nextPin = normalizePinInput(newPin);
    if (nextPin.length !== 6) {
      setMessage("PIN 초기화에는 6자리 숫자가 필요합니다.");
      return;
    }
    setSaving(true);
    setMessage("");
    try {
      const result = await resetStaffPin(selectedStaff.id, { pin: nextPin });
      if (result === false) throw new Error("PIN을 변경하지 못했습니다. 다시 시도해 주세요.");
      setNewPin(""); setPinEditorOpen(false);
      notify("직원 PIN을 변경했습니다. 다음 로그인부터 적용됩니다.");
    } catch (error) {
      setMessage(error?.code === "LAST_ACTIVE_HQ" ? getStaffAuthErrorMessage(error) : error?.message ?? "PIN 초기화에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  }

  async function changeEmployment(staff, employmentState) {
    if (!await confirmDiscard()) return;
    const next = { ...makeStaffEditorDraft(staff, role), employmentState };
    const validation = validateStaffEditorChange({ draft: next, mode: "edit", role, actor, selectedStaff: staff, staffMembers });
    if (validation) { setMessage(validation); return; }
    const label = employmentState === "departed" ? "삭제(퇴사 보관)" : "재직으로 복원";
    if (!await askConfirmation(`${staff.name} 직원을 ${label}할까요? 과거 담당 기록은 그대로 보존됩니다.`)) return;
    setSaving(true); setMessage("");
    try {
      if (typeof updateStaffMember !== "function") throw new Error("직원 수정 기능에 연결하지 못했습니다.");
      const result = await updateStaffMember(staff.id, { employmentState });
      if (result === false) throw new Error("직원 상태를 저장하지 못했습니다.");
      setMode("view"); setSelectedId(""); setNewPin(""); setPinEditorOpen(false);
      notify(`직원을 ${label}했습니다. 이전 담당 이력은 유지됩니다.`);
    } catch (error) { setMessage(["LAST_ACTIVE_HQ", "HQ_AUTHORITY_MANAGED_STAFF"].includes(error?.code) ? getStaffAuthErrorMessage(error) : error?.message ?? "직원 상태를 저장하지 못했습니다. 기존 정보는 유지됩니다."); }
    finally { setSaving(false); }
  }

  return (
    <section className="settings-card staff-management-card">
      <div className="settings-card-heading">
        <LockKey size={23} />
        <div><h2>{headquartersOnly ? "본사 관리자" : "직원 관리"}</h2><p>{headquartersOnly ? "이 본사 PC의 관리자와 PIN을 관리합니다. 매장 직원의 계정은 바뀌지 않습니다." : LOCAL_DISTRIBUTION ? "이 PC에 직원의 이름·직원 ID·PIN 6자리를 등록하세요. 휴대폰과 태블릿을 등록한 뒤 직원 본인의 PIN으로 로그인합니다." : STORE_DEVELOPMENT_DISTRIBUTION
          ? "이름과 매장용 직원 ID, 초기 PIN 6자리를 등록하세요. 직원은 회원가입이나 이메일 없이 이 PC에서 ‘직원 로그인’을 선택하고 이름과 PIN으로 시작합니다."
          : "PC 허브에서 직원과 PIN 기준을 관리합니다. 현재 기기는 직원이 아니라 기기로만 기록됩니다."}</p></div>
        <button className="primary-button compact" type="button" onClick={startCreate} disabled={saving || creatableRoles.length === 0}><Plus size={17} /> 직원 추가</button>
      </div>
      <div className="settings-list-toolbar"><span>삭제한 직원도 이전 담당 이력은 남습니다.</span><label><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />퇴사 보관 직원 포함 · {visibleStaff.filter((staff) => staff.employmentState === "departed").length}명</label></div>
      <div className={`staff-management-layout staff-editable-layout ${mode !== "view" ? "has-editor" : ""}`}>
        <div className="staff-directory-list" role="list">
          {listedStaff.map((staff) => (
            <article key={staff.id} role="listitem" className={`staff-editable-row ${staff.id === selectedStaff?.id ? "selected" : ""}`}>
              <span><strong>{staff.name}</strong><small>{getStaffRoleLabel(staff.role)} · {getEmploymentLabel(staff.employmentState)} · {staff.id}</small></span>
              <button type="button" disabled={saving} onClick={() => openStaff(staff)} aria-label={`${staff.name} 직원 수정`}><PencilSimple size={17} />수정</button>
              <button className="settings-row-danger" type="button" disabled={saving || staff.id === actor?.id} onClick={() => changeEmployment(staff, staff.employmentState === "departed" ? "active" : "departed")} aria-label={`${staff.name} ${staff.employmentState === "departed" ? "직원 복원" : "직원 삭제하여 퇴사 보관"}`}>{staff.employmentState === "departed" ? <ArrowCounterClockwise size={17} /> : <Trash size={17} />}{staff.employmentState === "departed" ? "복원" : "삭제"}</button>
            </article>
          ))}
          {listedStaff.length === 0 && <p>현재 목록에 직원이 없습니다. 직원 추가 또는 퇴사 보관 직원 포함을 선택하세요.{role === "director" && " 실장·원장은 일반 관리사만 관리할 수 있습니다."}</p>}
        </div>
        {mode !== "view" && <div ref={staffEditor} className="staff-detail-drawer">
          <div className="staff-detail-heading">
            <div><span className="eyebrow">{mode === "create" ? "NEW STAFF" : "STAFF DETAIL"}</span><h3>{mode === "create" ? "직원 추가" : (selectedStaff?.name ?? "직원 선택")}</h3></div>
            {role === "director" && <small>실장·원장은 일반 관리사만 관리할 수 있습니다.</small>}
            <button className="icon-button" type="button" disabled={saving} onClick={cancelEdit} aria-label="직원 수정 취소"><X size={19} /></button>
          </div>
          <div className="staff-detail-form">
            <label><span>이름</span><input value={draft.name} onChange={(event) => patch("name", event.target.value)} disabled={!canEditSelected || saving} /></label>
            <label><span>직원ID</span><input value={draft.staffId} onChange={(event) => patch("staffId", event.target.value)} disabled={mode !== "create" || !canEditSelected || saving} readOnly={mode !== "create"}
              placeholder={(STORE_DEVELOPMENT_DISTRIBUTION || LOCAL_DISTRIBUTION) && mode === "create" ? "매장에서 정한 고유 ID (예시 staff01)" : undefined} /></label>
            <label><span>역할</span><select value={draft.role} onChange={(event) => patch("role", event.target.value)} disabled={!canEditSelected || saving || creatableRoles.length <= 1}>{creatableRoles.map((item) => <option key={item} value={item}>{getStaffRoleLabel(item)}</option>)}</select><small>{LOCAL_DISTRIBUTION ? "등록한 직원을 선택해 본인 PIN으로 로그인하세요." : role === "director" ? "본사 권한 생성·승격은 본사 관리자만 가능합니다." : "역할 변경은 다음 로그인부터 적용됩니다."}</small></label>
            <label><span>상태</span><select value={draft.employmentState} onChange={(event) => patch("employmentState", event.target.value)} disabled={!canEditSelected || saving || selectedStaff?.id === actor?.id}><option value="active">재직</option><option value="leave">휴직</option><option value="departed">퇴사(보관)</option></select></label>
            <label><span>소속 매장</span><input value={draft.storeId && actor?.storeId && draft.storeId !== actor.storeId ? "매장 연결 확인 필요" : "현재 PC의 매장"} readOnly /><small>이 PC의 프로그램·가격표·고객자료를 함께 사용합니다. 매장 이름을 입력하는 항목이 아닙니다.</small></label>
            {mode === "create" && <label><span>초기 PIN</span><input type="password" inputMode="numeric" maxLength="6" value={draft.pin} onChange={(event) => patch("pin", normalizePinInput(event.target.value))} disabled={!canEditSelected || saving} placeholder="6자리 숫자" /></label>}
            <div className="staff-device-note"><strong>기본 기기</strong><span>{draft.defaultDeviceId ? `기본 기기 ${draft.defaultDeviceId}` : "기본 기기 미지정"} · 로그인 제한이 아니라 직원 목록 정렬·기본 제안에만 사용</span>{currentDeviceId && <button type="button" onClick={() => patch("defaultDeviceId", draft.defaultDeviceId === currentDeviceId ? "" : currentDeviceId)} disabled={!canEditSelected || saving}>{draft.defaultDeviceId === currentDeviceId ? "현재 기기 지정 해제" : "현재 기기를 기본으로 지정"}</button>}</div>
          </div>
          {pinEditorOpen && <div className="staff-pin-editor"><label><span>새 PIN 6자리</span><input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={newPin} disabled={saving} onChange={(event) => setNewPin(normalizePinInput(event.target.value))} /></label><button className="secondary-button compact" type="button" disabled={saving} onClick={() => { setNewPin(""); setPinEditorOpen(false); }}>PIN 변경 취소</button><button className="primary-button compact" type="button" disabled={saving || newPin.length !== 6} onClick={resetPin}>PIN 변경 저장</button></div>}
          <div className="settings-save-row">
            <span>{dirty ? "저장하지 않은 직원관리 변경이 있습니다." : "직원관리 입력 대기"}</span>
            <button className="secondary-button compact" type="button" onClick={cancelEdit} disabled={saving}>수정 취소</button>
            <button className="secondary-button compact" type="button" onClick={() => setPinEditorOpen((current) => !current)} disabled={mode === "create" || saving || !selectedStaff || !canEditSelected}>PIN 변경</button>
            <button className="primary-button compact" type="button" onClick={saveStaff} disabled={JSON.stringify(draft) === JSON.stringify(baseline) || saving || !canEditSelected}>{saving ? "저장 중" : "직원 정보 저장"}</button>
          </div>
        </div>}
      </div>
      {message && <div className="staff-management-message" role="alert">{message}</div>}
      {confirmationDialog}
    </section>
  );
}
