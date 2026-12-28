import { ServiceFeedbackWorkspace } from './feedback-survey/ServiceFeedbackWorkspace.jsx';
import { WorkbookExportButton } from './WorkbookExportButton.jsx';
import { basicStatisticsWorkbook, customerWorkbook, detailStatisticsWorkbook, programWorkbook } from './domain/businessWorkbookReports.js';
import { IS_VALIDATION } from "./domain/appChannel.js";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useExitDraftPreparation } from './useExitDraftPreparation.js';
import { WorkspaceMenuBar } from './WorkspaceMenuBar.jsx';
import { AppVersionBadge } from "./AppVersion.jsx";
import { useStaffNavigation } from "./useStaffNavigation.js";
import { useStorePresentation } from './useStorePresentation.js';
import { CustomerQuickSwitch } from './CustomerQuickSwitch.jsx';
import { CustomerWorkflowMenu } from './CustomerWorkflowMenu.jsx';
import { CustomerImportDialog } from './CustomerImportDialog.jsx';
import { isCustomerListArchived } from './domain/customerListArchive.js';
import { DirectorRecoveryEmailSetup } from './DirectorRecoveryEmailSetup.jsx';
import { AdministratorIdentityRecovery } from './AdministratorIdentityRecovery.jsx';
import { StoreTrialGuide } from './StoreTrialGuide.jsx';
import { CustomerPaperWorkspace } from './CustomerPaperWorkspace.jsx';
import { CustomerSignatureWorkspace } from './CustomerSignatureWorkspace.jsx';
import { MobileCustomerPortal } from './MobileCustomerPortal.jsx';
import { CustomerSelfIntakeInbox } from './CustomerSelfIntakeInbox.jsx';
import { CustomerSurveyCalendar } from './CustomerSurveyCalendar.jsx';
import { ChartUtilityDialog } from './ChartUtilityDialog.jsx';
import { useCustomerSurveyViewer, CustomerSelfIntakeViewerWindow } from './CustomerSelfIntakeViewer.jsx';
import { ChartRecordPrintPreview } from './charting/ChartRecordPrintPreview.jsx';
import { CustomerSelfIntakePc,pcSelfIntakeCustomerContext } from './CustomerSelfIntakePc.jsx';
import { CustomerBasicRegistration } from './CustomerBasicRegistration.jsx';
import { CustomerRegionProfile } from './CustomerRegionProfile.jsx';
import { SajuReferencePanel } from './saju/SajuReferencePanel.jsx';
import { SajuTrialNativeEntry } from './saju/SajuTrialNativeEntry.jsx';
import { CustomerLocalStatistics } from './CustomerLocalStatistics.jsx';
import { CustomerDataRequestPanel } from './CustomerDataRequestPanel.jsx';
import { CustomerDeleteDialog, CustomerDeletionHistory } from './CustomerDeleteButton.jsx';
import { CustomerRetentionLinkPanel } from './CustomerRetentionLinkPanel.jsx';
import { CustomerHeadquartersRequestPanel } from './CustomerHeadquartersRequestPanel.jsx';
import { WORK_WINDOW_PAGES, getWorkWindowContext, SURVEY_WINDOW_LABEL } from './desktopWorkWindow.js';
import {
  ArrowRight,
  BellRinging,
  CalendarDots,
  CaretLeft,
  CaretRight,
  ChartBar,
  ChartLineUp,
  CheckCircle,
  ClipboardText,
  Clock,
  CurrencyKrw,
  DeviceTablet,
  GearSix,
  List,
  ListChecks,
  LockKey,
  MagnifyingGlass,
  NotePencil,
  Power,
  PencilSimple,
  Plus,
  Receipt,
  Question,
  SignOut,
  SquaresFour,
  ArrowSquareOut,
  Trash,
  UserCircle,
  Users,
  Wallet,
  X,
} from "@phosphor-icons/react";
import { buildCustomerListRows, customerListSortOptions, filterCustomerListRows, sortCustomerListRows } from "./customerListUi.js";
import { CustomerDirectoryTable } from "./CustomerDirectoryTable.jsx";
import { DeviceSyncStatusControl } from "./DeviceOperationsPanel.jsx";
import { WorkspaceSyncSidebarSlot } from "./WorkspaceSyncControl.jsx";
import { countProgramOperationalUsage, isProgramEditorDirty } from "./programUi.js";
import { ProgramOrderControl, useProgramCatalogOrder } from './ProgramCatalogOrder.jsx';
import { useContextActions } from './ContextActionsMenu.jsx';
import { buildSalesKpis } from "./domain/salesAnalytics.js";
import { STORE_ANALYSIS_LEVELS } from "./domain/storeAnalysisEntitlement.js";
import { MoneyField } from "./MoneyField.jsx";
import { CustomerWorkspaceSyncPanel } from "./CustomerWorkspaceSyncPanel.jsx";
import { buildCustomerSyncRows, canReviewWorkspaceAuthors } from "./customerWorkspaceSyncUi.js";
import { CustomerArchivePanel } from "./CustomerArchivePanel.jsx";
import { ProgramSyncConflicts } from "./ProgramSyncConflicts.jsx";
import { formatWon, formatWonWithHint, formatKoreanWonHint } from "./money.js";
import { SALES_PERIOD_OPTIONS, buildSalesAnalytics } from "./salesAnalytics.js";
import { staffComparisonWindowNotice } from "./domain/staffComparison.js";
import { SalesComparisonPanel } from "./SalesComparisonPanel.jsx";
import { ProgramBundlesPanel } from "./ProgramBundlesPanel.jsx";
import { StoreProgramDesign } from './program-design/StoreProgramDesign.jsx';
import { BusinessWorkspace } from "./BusinessWorkspace.jsx";
import { SupportTopics } from "./SupportTopics.jsx";
import { CloseRequestPanel } from "./CloseRequestPanel.jsx";
import { APP_EDITION, LOCAL_DISTRIBUTION, PUBLIC_DISTRIBUTION, STORE_DEVELOPMENT_DISTRIBUTION, appAllowsFeature, editionAllowsPage, editionAllowsRole } from "./domain/appEdition.js";
import { canAccessStaffPage, isMobileStaffWorkroomDevice, isStaffManager, normalizeStaffWorkDate } from "./staffRoute.js";
import { getStaffWorkRole, isMasterStoreActor, isMasterHeadquartersActor, isStoreManagerActor } from "./domain/masterStoreAccess.js";
import { PcNoticeCenter } from "./PcNoticeCenter.jsx";
import { businessNavigationItems } from "./businessNavigation.js";
import { getEmploymentLabel, getStaffRoleLabel, resolveCurrentStaff } from "./staffIdentityUi.js";
import { shopDateKey, shopMonthRange } from "./shopDate.js";
import { isLocalOperationMode } from "./localOperationUi.js";
import { pairedActorMatchesStatus } from "./domain/offlineAuthorization.js";
import { isPairedSyncRequestAuthorized } from "./pairedSessionLifecycle.js";
import { VoiceDock } from "./VoiceDock.jsx";
import { UserManualButton } from "./UserManualButton.jsx";
import "./workroomPolish.css";
import "./staffNavigation.css";
import "./pcWorkspace.css";
import './pcVisualSystem.css';
import './pcUnifiedWorkspace.css';
import './customerDirectory.css';
import './programCategoryRows.css';
import './customerStandbyEntry.css';
import { PcCustomerWorkspaceBar } from './PcCustomerWorkspaceBar.jsx';
import { CustomerVisitGroupControl, useCustomerVisitGroups } from './CustomerVisitGroups.jsx';
import { DotsSixVertical, DotsThree } from '@phosphor-icons/react';
import { PcGlobalNavigation } from './PcGlobalNavigation.jsx';
import { PcStorePlan } from './PcStorePlan.jsx';

const DirectStoreOffice = STORE_DEVELOPMENT_DISTRIBUTION ? lazy(() => import('./DirectStoreOffice.jsx')) : null;
const allNavItems = [
  { id: "today", label: "오늘의 업무", Icon: ListChecks },
  { id: "appointments", label: "예약", Icon: CalendarDots },
  { id: "customers", label: "고객", Icon: Users },
  { id: "chart", label: "차팅", Icon: NotePencil },
  { id: "records", label: "고객 이력", Icon: ClipboardText },
  { id: "benefits", label: "장부", Icon: Wallet },
  { id: "receipts", label: "장부", Icon: Receipt },
  { id: "programs", label: "프로그램", Icon: SquaresFour },
  { id: "sales", label: "관리기록 통계", Icon: ChartBar },
  { id: "market", label: "매장 분석", Icon: ChartLineUp },
  { id: "settings", label: "설정", Icon: GearSix },
  { id: "store-guide", label: "매장 이용 안내", Icon: SquaresFour },
];
const publicFeatureDescriptions = {
  today: '예약과 방문 진행 상태를 한 화면에서 확인합니다.',
  appointments: '고객의 방문 시간을 예약하고 매장 일정을 관리합니다.',
  benefits: '고객별 이용권, 충전금과 사용 내역을 확인합니다.',
  receipts: '고객별 수납, 잔액과 이용 내역을 확인합니다.',
  sales: '기간별 내부 판매와 관리 기록을 확인합니다.',
  surveys: '접수된 고객 상담 설문을 조회하고 차팅에서 참고합니다.',
  'service-feedback': '고객이 남긴 관리 이용 후기를 확인합니다.',
};

const formatMoney = (value) => formatWon(Number(value) || 0, "0원");
const ChartWorkspace = lazy(() => import("./charting/ChartDocumentWorkspace.jsx").then((module) => ({ default: module.ChartDocumentWorkspace })));
const RecordsPage = lazy(() => import("./RecordsPage.jsx").then((module) => ({ default: module.RecordsPage })));
const BenefitsPanel = lazy(() => import("./BenefitsPanel.jsx").then((module) => ({ default: module.BenefitsPanel })));
const CashLedgerPage = lazy(() => import('./CashLedgerPage.jsx').then(module => ({ default: module.CashLedgerPage })));
const TabletCustomerLedger = lazy(() => import('./TabletCustomerLedger.jsx').then(module => ({ default: module.TabletCustomerLedger })));
const PcDailyWorkPage = lazy(() => import('./PcDailyWorkPage.jsx').then(module => ({ default: module.PcDailyWorkPage })));
const SettingsPage = lazy(() => import("./SettingsPage.jsx").then((module) => ({ default: module.SettingsPage })));
const AppointmentCalendar = lazy(() => import("./appointments/AppointmentCalendar.jsx").then((module) => ({ default: module.AppointmentCalendar })));
const MarketInsightsPage = LOCAL_DISTRIBUTION ? null : lazy(() => import("./MarketInsightsPage.jsx").then((module) => ({ default: module.MarketInsightsPage })));

export function StaffApp({
  customers,
  archivedCustomers = [],
  setTestCustomerListArchive = null,
  programs,
  role: requestedRole = "therapist",
  desktopPlan = null,
  pairedProgramSync = false,
  programSyncConflicts = [],
  resolveProgramSyncConflict = null,
  actor = null,
  workspaceActive = true,
  chartPrintActive = true,
  surveyActive = true,
  cashLedgerApi = null,
  tabletLedgerApi = null,
  tossConnectionApi = null,
  appointmentApi = null,
  bundleApi = null,
  businessApi = null,
  noticeReception = null,
  scheduledNotices = null,
  onRefreshScheduledNotices = null,
  recoveryEmailApi = null,
  manageAdministratorIdentity = null,
  administratorIdentityScope = "",
  closeRequestApi = null,
  archiveApi = null,
  employeeDocumentsApi = null,
  storeTrialApi = null,
  storeSubscriptionApi = null,
  paymentMethodRegistrationAdapter = null,
  openSubscriptionSite = null,
  storeAnalysisApi = null,
  storeAnalysisRequired = APP_EDITION === "store",
  serviceFeedbackApi = null,
  customerPaperApi = null,
  customerVisitGroupApi = null,
  customerSignatureApi = null,
  customerPortalApi = null,
  onCustomerPortalPrepared = null,
  onCustomerStandby = null,
  customerStandbyBusy = false,
  customerStandbyError = "",
  customerDataRequestApi = null,
  customerRetentionApi = null,
  customerHeadquartersRequestApi = null,
  customerUseControls = [],
  staffMembers = [],
  supportingAuthors = [],
  currentDeviceId = null,
  customerWorkspaceSync = null,
  canResolveWorkspaceConflict = true,
  editSessions = null,
  createSyntheticSyncCustomer = null,
  syncCustomerWorkspaces = null,
  resolveCustomerWorkspaceConflict = null,
  deviceKind = "desktop_client",
  onRequestLogout = null,
  onRequestHostExit = null,
  onOpenWorkWindow = null,
  onOpenMainWindow = null,
  onWorkspaceDirtyChange = null,
  onPrepareExitChange = null,
  createStaffMember = null,
  loadHeadquartersSetup = null,
  createHeadquarters = null,
  updateStaffMember = null,
  resetStaffPin = null,
  saveProgram,
  deleteProgram,
  saveSalesProposal,
  recordInternalSale,
  reverseInternalSale,
  correctInternalSale,
  displaySettings,
  setDisplaySettings,
  selectedCustomerId,
  onSelectedCustomerChange,
  initialNav = "chart",
  initialVisitId = null,
  initialWorkDate = null,
  onRouteChange,
  chartSessionByVisitId,
  unscopedChartByCustomerId,
  saveChartSession,
  chartNotebook,
  storageReady,
  storageError,
  pendingSync,
  deviceSyncSummary = null,
  deviceOperationsCenter = null,
  pairedHubStatus = null,
  prepareAndroidTrialUpdate = null,
  androidTrialInstallation = null,
  syncActivity = null,
  onCheckConnection = null,
  syncSessionKey = "",
  disconnectPairedHub = null,
  recoverPairedAccount = null,
  lanPairedHubAction = null,
  cloudConnection = null,
  createCloudDeviceInvite = null,
  configureSyntheticLocalHub = null,
  loadDeviceOperationsCenter = null,
  retryDeviceSync = null,
  persistence,
  visits = [],
  intakes = [],
  chartSessions = [],
  careRecords = [],
  careRecordByVisitId,
  careEpisodes = [],
  careEpisodeEvents = [],
  returnCheckIns = [],
  benefitAccounts = [],
  benefitLedgerEntries = [],
  benefitSync = null,
  sharedNotes = [],
  sharedNoteEvents = [],
  salesProposals = [],
  salesLedgerEntries = [],
  careEpisodeById = null,
  episodesByCustomerId = null,
  episodeEventsByEpisodeId = null,
  returnCheckInByVisitId = null,
  sharedNotesByCustomerId = null,
  sharedNoteEventsByNoteId = null,
  upsertCareRecord,
  completeCareRecord,
  completeCareEpisode,
  mutateSharedNote,
  registerBenefitAccount,
  postBenefitAdjustment,
  consumeBenefits,
  reverseBenefitEntry,
  correctBenefitEntry,
  getCustomerBenefitStatement,
  saveReturnBenefitSettings,
  refreshClinic,
  loadMarketInsightCenter,
  previewMarketInsightImport,
  importMarketInsightPackage,
  setMarketInsightAlertDecision,
  updateMarketInsightReportLink,
  getMarketInsightEvidenceLink,
  getMarketInsightAlertHistory,
  refreshMarketInsightSchedule,
  getMarketInsightCodexReference,
  voice,
  onOpenIntake,
  saveCustomerBasic,
  saveCustomerRegions = null,
}) {
  const role = actor ? getStaffWorkRole(actor) : requestedRole;
  const publicFeaturesLocked = PUBLIC_DISTRIBUTION && desktopPlan?.subscribed !== true;
  const canUseFeature = feature => appAllowsFeature(feature, publicFeaturesLocked);
  const canUsePage = page => editionAllowsPage(APP_EDITION, page, publicFeaturesLocked);
  const master = isMasterStoreActor(actor) || isMasterHeadquartersActor(actor);
  const unifiedLedger = ["desktop_client", "windows_tablet"].includes(deviceKind) && !!cashLedgerApi?.ledger && role === "director";
  const tabletLedger = isMobileStaffWorkroomDevice(deviceKind) && !!tabletLedgerApi && APP_EDITION === 'store'
    && canUseFeature('ledger') && role === 'director';
  const initialBusinessNav = unifiedLedger && initialNav === "benefits" ? "receipts" : initialNav;
  const walletSequence = useRef(0);
  const [walletRequest, setWalletRequest] = useState(() => unifiedLedger && initialNav === "benefits" ? { token: 0, customerId: selectedCustomerId, visitId: initialVisitId } : null);
  const [activeNav, setActiveNav] = useState(() => (
    canAccessStaffPage(initialBusinessNav, role) && canUsePage(initialBusinessNav)
      && (initialBusinessNav !== 'today' || ['desktop_client', 'windows_tablet'].includes(deviceKind) && !!appointmentApi) ? initialBusinessNav : APP_EDITION === "headquarters" ? "market" : "chart"
  ));
  const [selectedCustomer, setSelectedCustomer] = useState(
    () => {
      if (selectedCustomerId) return customers.find((customer) => customer.id === selectedCustomerId) ?? null;
      return ["customers", "surveys"].includes(initialNav) ? null : customers[0];
    },
  );
  const [selectedVisitId, setSelectedVisitId] = useState(initialVisitId);
  const [workflowDate, setWorkflowDate] = useState(() => normalizeStaffWorkDate(initialWorkDate) ?? shopDateKey());
  const [signatureTarget, setSignatureTarget] = useState(null), [signatureDirty, setSignatureDirty] = useState(false);
  const [intakeInboxOpen, setIntakeInboxOpen] = useState(false), [intakeInboxCustomerId,setIntakeInboxCustomerId]=useState(''), [intakeStarting, setIntakeStarting] = useState(false);
  const [intakeInboxDate, setIntakeInboxDate] = useState('');
  const [visitHistory, setVisitHistory] = useState(null);
  const [visitChartFocus, setVisitChartFocus] = useState(null);
  const [surveyConsultation, setSurveyConsultation] = useState(null);
  const [pcIntakeTarget,setPcIntakeTarget]=useState(null);
  const [pcSurveyDirty,setPcSurveyDirty]=useState(false);
  const [feedbackOpen,setFeedbackOpen]=useState(false),[feedbackDirty,setFeedbackDirty]=useState(false);
  const feedbackExit=useRef(null),registerFeedbackExit=useCallback(prepare=>{feedbackExit.current=prepare;},[]);
  const pcSurveyExit=useRef(null),registerPcSurveyExit=useCallback(close=>{pcSurveyExit.current=close;},[]);
  const intakeInboxApi = useMemo(() => customerSignatureApi ?? (customerPortalApi ? {
    listIntakes: () => customerPortalApi.run('intake-list'),
    readIntake: id => customerPortalApi.run('intake-read', { id }),
    linkIntake: ({ id, customerId }) => customerPortalApi.run('intake-link', { id, customerId }),
  } : null), [customerSignatureApi, customerPortalApi]);
  const signatureScope = JSON.stringify([actor?.id, actor?.storeId, actor?.authGrantId, pairedHubStatus?.realmId, currentDeviceId]);
  useEffect(()=>setPcIntakeTarget(null),[signatureScope]);
  const surveyScope=JSON.stringify([signatureScope,role]);
  const surveyReady=workspaceActive&&storageReady&&surveyActive&&actor?.authenticated===true&&canUseFeature('survey-reading');
  useEffect(()=>{if(!surveyReady)setIntakeInboxOpen(false);},[surveyReady]);
  const chartPrintReady=workspaceActive&&storageReady&&chartPrintActive&&actor?.authenticated===true&&canAccessStaffPage('chart',role)
    &&(!selectedCustomer||customers.some(row=>row.id===selectedCustomer.id&&!row.deletedAt&&!isCustomerListArchived(row)&&(!row.storeId||row.storeId===actor.storeId)));
  const surveyWindow=canUseFeature('survey-reading')&&getWorkWindowContext().label===SURVEY_WINDOW_LABEL;
  const surveyViewer=useCustomerSurveyViewer({api:intakeInboxApi,active:surveyReady&&!surveyWindow,scopeKey:surveyScope,storeId:actor?.storeId,storeName:displaySettings?.storeName??'',customers});
  const [blankPaper,setBlankPaper]=useState(null);
  const blankScope=JSON.stringify([surveyScope,selectedCustomer?.id??null]);
  const blankCurrent=useRef(null);blankCurrent.current={active:chartPrintReady,scope:blankScope};
  useEffect(()=>setBlankPaper(null),[blankScope,chartPrintReady]);
  const chartVisitAnchorRef = useRef(null);
  const [chartDirty, setChartDirty] = useState(false);
  const [recordsDirty, setRecordsDirty] = useState(false);
  const [benefitsDirty, setBenefitsDirty] = useState(false);
  const [programsDirty, setProgramsDirty] = useState(false);
  const [marketDirty, setMarketDirty] = useState(false);
  const [noticeEntryRequest, setNoticeEntryRequest] = useState(null);
  const [noticeCenterOpen, setNoticeCenterOpen] = useState(false);
  const [businessSection, setBusinessSection] = useState(null);
  const noticeEntrySequence = useRef(0);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [appointmentsDirty, setAppointmentsDirty] = useState(false);
  const [receiptsDirty, setReceiptsDirty] = useState(false);
  const [tabletLedgerPending, setTabletLedgerPending] = useState(false);
  const [tabletLedgerTarget, setTabletLedgerTarget] = useState(null);
  const [visitGroupDirty, setVisitGroupDirty] = useState(false);
  const [customerPaperDirty, setCustomerPaperDirty] = useState(false);
  const [identityRecoveryDirty, setIdentityRecoveryDirty] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const pcNavigation = ["desktop_client", "windows_tablet"].includes(deviceKind);
  const feedbackReady=pcNavigation&&APP_EDITION==='store'&&canUseFeature('service-feedback')&&workspaceActive&&storageReady&&actor?.authenticated===true&&['director','therapist'].includes(role);
  const feedbackOwnerKey=JSON.stringify([actor?.id,actor?.storeId,pairedHubStatus?.realmId,currentDeviceId]);
  const navigation = useStaffNavigation(mobileNavOpen, setMobileNavOpen, { desktop: pcNavigation });
  const pcChartLayout = pcNavigation && !navigation.drawer && activeNav === "chart" && !!selectedCustomer;
  const pcCustomerContext = pcNavigation && !navigation.drawer && APP_EDITION === 'store' && !!selectedCustomer
    && selectedCustomer.storeId === actor?.storeId && !selectedCustomer.deletedAt && !isCustomerListArchived(selectedCustomer)
    && ['customers', 'chart', 'records', 'receipts', 'appointments'].includes(activeNav);
  const visitGroupReady = pcCustomerContext && workspaceActive && storageReady && actor?.authenticated === true
    && ['director', 'therapist'].includes(role) && !!customerVisitGroupApi;
  const visitGroups = useCustomerVisitGroups({ api: customerVisitGroupApi, active: visitGroupReady,
    customerId: selectedCustomer?.id, scopeKey: surveyScope, customers, storeId: actor?.storeId });
  const storePresentation = useStorePresentation(appointmentApi, actor, storageReady && workspaceActive);
  const [toast, setToast] = useState("");
  const [closeRequestOpen, setCloseRequestOpen] = useState(false), [closeRequestDirty, setCloseRequestDirty] = useState(false);
  const [openingWindow, setOpeningWindow] = useState(false);
  const routeCallbackRef = useRef(onRouteChange);
  const headquartersNavigation = pcNavigation && APP_EDITION === "headquarters";
  const businessItems = !LOCAL_DISTRIBUTION && canAccessStaffPage("market", role) && canUsePage("market")
    ? businessNavigationItems(businessApi, APP_EDITION === "headquarters") : [];
  const businessIcons = { records: ClipboardText, consulting: ChartBar, directory: Users, communications: BellRinging,
    support: NotePencil, documents: ClipboardText, "employee-data": Receipt, "close-redelivery": ListChecks,
    releases: SquaresFour, "update-reviews": CheckCircle, headquarters: GearSix, sources: ChartLineUp };
  const pageAvailable = id => id === 'today' ? pcNavigation && !!appointmentApi : id === 'receipts' ? pcNavigation && !!cashLedgerApi || tabletLedger : !pcNavigation || (id === "appointments" ? !!appointmentApi
    : id === "market" ? !!businessApi || typeof loadMarketInsightCenter === "function"
    : id === "store-guide" ? !!storeTrialApi : true);
  const publicDesktop = pcNavigation && APP_EDITION === 'store' && PUBLIC_DISTRIBUTION;
  const pausePaidPage = publicDesktop && desktopPlan?.revalidating && Object.hasOwn(publicFeatureDescriptions, activeNav);
  const lockedPublicPage = id => publicDesktop && Object.hasOwn(publicFeatureDescriptions, id) && !canUsePage(id);
  const [publicFeatureNotice, setPublicFeatureNotice] = useState(null);
  const storePC = pcNavigation && APP_EDITION === "store" && actor?.authenticated === true;
  const managerSupport = storePC && isStoreManagerActor(actor) && businessItems.some(item => item.id === "support");
  const showSupportGuide = !LOCAL_DISTRIBUTION && storePC && role === "therapist";
  const [guideScope, setGuideScope] = useState(null);
  useEffect(() => { setGuideScope(null); }, [signatureScope, workspaceActive, role]);
  useEffect(() => { setPublicFeatureNotice(null); }, [signatureScope, workspaceActive, publicFeaturesLocked]);
  const navItems = [
    ...(headquartersNavigation ? businessItems.map(item => ({ ...item, id: `business:${item.id}`, Icon: businessIcons[item.id] ?? SquaresFour })) : []),
    ...(!headquartersNavigation && pcNavigation ? businessItems.filter(item => item.id === "ai-credits")
      .map(item => ({ ...item, id: `business:${item.id}`, Icon: Receipt })) : []),
    ...(managerSupport ? [{ id:"business:support", label:"불편·개선 제보", Icon:NotePencil }] : []),
    ...(showSupportGuide ? [{ id:"support-guide", label:"원장에게 알릴 내용", Icon:NotePencil }] : []),
    ...allNavItems.filter(item => canAccessStaffPage(item.id, role)
      && (lockedPublicPage(item.id) || canUsePage(item.id) && pageAvailable(item.id))
      && !(item.id === "benefits" && (unifiedLedger || publicDesktop && canAccessStaffPage('receipts', role)))
      && !(headquartersNavigation && item.id === "market"))
      .map(item => {
        if (lockedPublicPage(item.id)) return { ...item, locked: true };
        if (APP_EDITION === "headquarters" && item.id === "settings") return { ...item, label: "계정·PC 설정" };
        if (tabletLedger && item.id === "benefits") return { ...item, label: "이용권·서명" };
        return item;
      }),
    ...(publicDesktop && canAccessStaffPage('surveys', role)
      && (lockedPublicPage('surveys') || surveyReady && !!intakeInboxApi)
      ? [{ id: 'surveys', label: '설문 조회', Icon: ClipboardText, locked: lockedPublicPage('surveys') }] : []),
    ...(publicDesktop && ['director', 'therapist'].includes(role)
      && (!canUseFeature('service-feedback') || feedbackReady && !!serviceFeedbackApi)
      ? [{ id: 'service-feedback', label: '관리 이용 후기', Icon: NotePencil, locked: !canUseFeature('service-feedback') }] : []),
  ];
  const lockedPublicPages = navItems.filter(item => item.locked).map(item => item.id);
  const openPublicFeatureNotice = id => {
    const entry = navItems.find(item => item.id === id && item.locked);
    if (!entry) return false;
    if (workspaceActive && actor?.authenticated === true) setPublicFeatureNotice({ id, label: entry.label, scope: signatureScope });
    return true;
  };
  const navGroups = headquartersNavigation ? ["매장 운영", "소통·자료", "연결·관리"].map(label => ({ label,
    ids: [...businessItems.filter(item => item.group === label).map(item => `business:${item.id}`), ...(label === "연결·관리" ? ["settings"] : [])],
  })) : [
    { label: "주요 업무", ids: ["today", "appointments", "customers", "chart"] },
    { label: "고객 관리", ids: [...(pcNavigation && APP_EDITION === 'store' ? [] : ['records']), "benefits", "receipts", "surveys", "service-feedback"] },
    { label: "운영", ids: ["programs", "sales", "market", "business:ai-credits", "business:support", "support-guide", "settings", "store-guide"] },
  ];
  const localOperation = isLocalOperationMode(pairedHubStatus);
  const activeNavItem = navItems.find(item => item.id === ((headquartersNavigation || businessSection === "ai-credits" || (managerSupport && businessSection === "support")) && activeNav === "market" ? `business:${businessSection ?? "headquarters"}` : activeNav)) ?? allNavItems.find((item) => item.id === activeNav);
  const activeWorkspaceLabel = activeNavItem?.label ?? "업무";
  const openWorkWindow = () => withCurrentPlan(activeNav, async () => {
    if (!onOpenWorkWindow || openingWindow || !workspaceActive || !WORK_WINDOW_PAGES.includes(activeNav)) return;
    setOpeningWindow(true);
    try { await onOpenWorkWindow({ page: activeNav, customerId: selectedCustomer?.id ?? null, visitId: selectedVisitId ?? null }); }
    catch { setToast('별도 창을 열지 못했습니다. 로그인 상태를 확인하고 다시 눌러주세요. 문제번호 924'); }
    finally { setOpeningWindow(false); }
  });
  const currentStaff = useMemo(
    () => resolveCurrentStaff({ staffMembers, actor, role }),
    [actor, role, staffMembers],
  );
  const chartSyncRow = useMemo(() => selectedCustomer ? buildCustomerSyncRows({
    customers: [selectedCustomer], status: customerWorkspaceSync ?? {},
    hubConfigured: pairedHubStatus?.paired, connected: pairedHubStatus?.networkConnected,
  }).find((row) => row.id === selectedCustomer.id) : null,
  [selectedCustomer, customerWorkspaceSync, pairedHubStatus?.paired, pairedHubStatus?.networkConnected]);

  useEffect(() => {
    routeCallbackRef.current = onRouteChange;
  }, [onRouteChange]);

  useEffect(() => {
    routeCallbackRef.current?.({ page: activeNav, visitId: selectedVisitId ?? null, workDate: workflowDate });
  }, [activeNav, selectedVisitId, workflowDate]);

  useEffect(() => {
    if (canAccessStaffPage(activeNav, role) && canUsePage(activeNav)
      && (activeNav !== 'today' || pcNavigation && !!appointmentApi)
      && (activeNav !== 'receipts' || pcNavigation && !!cashLedgerApi || tabletLedger)) return;
    setChartDirty(false);
    setRecordsDirty(false);
    setBenefitsDirty(false);
    setProgramsDirty(false);
    setMarketDirty(false);
    setSettingsDirty(false);
    setAppointmentsDirty(false);
    setActiveNav(APP_EDITION === "headquarters" ? "market" : "chart");
  }, [role, activeNav, pcNavigation, !!appointmentApi, !!cashLedgerApi, tabletLedger, publicFeaturesLocked]);

  useEffect(() => {
    if (APP_EDITION === "headquarters") return;
    const requested = selectedCustomerId ? customers.find((customer) => customer.id === selectedCustomerId) : null;
    if (selectedCustomerId && !requested) {
      if (!storageReady) {
        if (selectedCustomer) setSelectedCustomer(null);
        return;
      }
      if (chartDirty || recordsDirty) return;
      setSelectedCustomer(null);
      setSelectedVisitId(null);
      setChartDirty(false);
      setRecordsDirty(false);
      setBenefitsDirty(false);
      setProgramsDirty(false);
      setMarketDirty(false);
      setSettingsDirty(false);
      setActiveNav("customers");
      onSelectedCustomerChange?.(null);
      return;
    }
    const stillExists = selectedCustomer ? customers.find((customer) => customer.id === selectedCustomer.id) : null;
    const next = requested ?? stillExists ?? (activeNav === "customers" ? null : customers[0]);
    if (next && (next.id !== selectedCustomer?.id || next.revision !== selectedCustomer?.revision)) setSelectedCustomer(next);
  }, [activeNav, chartDirty, recordsDirty, customers, onSelectedCustomerChange, selectedCustomer, selectedCustomerId, storageReady]);

  useEffect(() => {
    if (!storageReady || selectedCustomerId || !selectedCustomer?.id || activeNav === "customers") return;
    onSelectedCustomerChange?.(selectedCustomer.id);
  }, [activeNav, onSelectedCustomerChange, selectedCustomer, selectedCustomerId, storageReady]);

  useEffect(() => {
    if (!storageReady || !selectedVisitId || !selectedCustomerId || selectedCustomer?.id !== selectedCustomerId) return;
    const visitExists = visits.some((visit) => (
      !visit.deletedAt
      && visit.id === selectedVisitId
      && visit.customerId === selectedCustomerId
    ));
    if (!visitExists && !chartDirty && !recordsDirty && chartVisitAnchorRef.current?.visit?.id !== selectedVisitId) setSelectedVisitId(null);
  }, [selectedCustomer, selectedCustomerId, selectedVisitId, storageReady, visits, chartDirty, recordsDirty]);

  const notify = (message) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2800);
  };

  const activePageDirty = (
    (activeNav === "chart" && chartDirty)
    || (activeNav === "records" && recordsDirty)
    || (activeNav === "benefits" && benefitsDirty)
    || (activeNav === "programs" && programsDirty)
    || (activeNav === "market" && marketDirty)
    || (activeNav === "settings" && settingsDirty)
    || (activeNav === "appointments" && appointmentsDirty)
    || (activeNav === "receipts" && receiptsDirty)
    || (activeNav === "customers" && customerPaperDirty)
  );

  const workspaceDirty = activePageDirty || closeRequestDirty || identityRecoveryDirty || signatureDirty || pcSurveyDirty || feedbackDirty || visitGroupDirty;
  // A paid menu click is an intent, not authority. New input must never
  // let a delayed decision move the user away from a different task.
  const pendingEntry = useRef(null);
  useLayoutEffect(() => {
    if (!publicDesktop || publicFeaturesLocked) return;
    const cancel = () => { pendingEntry.current = null; };
    const events = ['pointerdown', 'keydown', 'input', 'click'];
    events.forEach(event => document.addEventListener(event, cancel, true));
    window.addEventListener('blur', cancel);
    return () => {
      cancel();
      events.forEach(event => document.removeEventListener(event, cancel, true));
      window.removeEventListener('blur', cancel);
    };
  }, [publicDesktop, publicFeaturesLocked, desktopPlan?.recheck, signatureScope, role, workspaceActive,
    storageReady, activeNav, selectedCustomer?.id, selectedVisitId, workspaceDirty, voice?.recording]);

  const withCurrentPlan = (id, proceed) => {
    pendingEntry.current = null;
    if (!publicDesktop || !Object.hasOwn(publicFeatureDescriptions, id)) return proceed();
    if (publicFeaturesLocked) { openPublicFeatureNotice(id); return false; }
    if (!workspaceActive || !storageReady || !desktopPlan?.recheck || document.visibilityState !== 'visible') return false;
    const entry = {};
    pendingEntry.current = entry;
    void desktopPlan.recheck().then(allowed => {
      if (pendingEntry.current !== entry || document.visibilityState !== 'visible') return;
      pendingEntry.current = null;
      if (allowed) proceed();
      else setToast('이용 상태를 확인한 뒤 다시 선택해 주세요. 기본 차팅은 계속 사용할 수 있습니다.');
    });
    return false;
  };
  const openFeedback = () => withCurrentPlan('service-feedback', () => {
    if (feedbackReady && serviceFeedbackApi) setFeedbackOpen(true);
  });

  const openCustomerSignatures = (customer, visitId = null, initialKind = 'privacy_consent', ledgerSnapshot = null, initialTab = 'prepare') => {
    if (!customerSignatureApi || !workspaceActive || !customer?.id) return;
    if (workspaceDirty || voice?.recording) { notify('작성 중인 내용을 저장하고 녹음을 끝낸 뒤 동의·서명 내역을 열어 주세요.'); return; }
    setSignatureTarget({ customerId: customer.id, visitId, initialKind, ledgerSnapshot, initialTab, scope: signatureScope });
  };
  const chartExitPreparation = useRef(null);
  const registerChartExit = useCallback(prepare => { chartExitPreparation.current = prepare; }, []);
  const chartNavigationSave = useRef(null);
  const registerChartNavigationSave = useCallback(save => { chartNavigationSave.current = save; }, []);
  const chartMoveContext = useRef(null), chartMoveFlight = useRef(null), chartMoveMounted = useRef(false);
  const [chartMove, setChartMove] = useState(null);
  const [chartMoveSaving, setChartMoveSaving] = useState(false);
  const [chartMoveError, setChartMoveError] = useState('');
  useEffect(() => {
    chartMoveMounted.current = true;
    return () => { chartMoveMounted.current = false; };
  }, []);
  const programExitPreparation = useRef(null), businessExitPreparation = useRef(null);
  const registerProgramExit = useCallback(prepare => { programExitPreparation.current = prepare; }, []);
  const registerBusinessExit = useCallback(prepare => { businessExitPreparation.current = prepare; }, []);
  useExitDraftPreparation(onPrepareExitChange, async () => {
    if (feedbackDirty && await feedbackExit.current?.() !== true) return false;
    if (pcSurveyDirty || visitGroupDirty) return false;
    if (closeRequestDirty || identityRecoveryDirty || signatureDirty || pcSurveyDirty) return false;
    if (!activePageDirty) return true;
    if (activeNav === 'programs') return await programExitPreparation.current?.() === true;
    if (activeNav === 'market') return await businessExitPreparation.current?.() === true;
    return activeNav === 'chart' && await chartExitPreparation.current?.() === true;
  });

  useEffect(() => {
    onWorkspaceDirtyChange?.(workspaceDirty);
  }, [onWorkspaceDirtyChange, workspaceDirty]);

  useEffect(() => () => onWorkspaceDirtyChange?.(false), [onWorkspaceDirtyChange]);

  const clearPageDirty = () => {
    setCustomerPaperDirty(false);
    setAppointmentsDirty(false);
    setReceiptsDirty(false);
    setChartDirty(false);
    setRecordsDirty(false);
    setBenefitsDirty(false);
    setProgramsDirty(false);
    setMarketDirty(false);
    setSettingsDirty(false);
  };

  const moveFromActivePage = (proceed) => {
    if (activeNav === 'receipts' && tabletLedgerPending) { notify('매장 PC 장부에서 같은 저장 결과를 확인한 뒤 이동해 주세요.'); return false; }
    if (visitGroupDirty) { notify('동반 방문 창의 내용을 저장하거나 닫은 뒤 이동해 주세요.'); return false; }
    if(feedbackDirty){notify('이용 후기 창에서 보관하거나 닫은 뒤 이동해주세요.');return false;}
    if (pcIntakeTarget && pcSurveyExit.current?.() !== true) return false;
    if (chartMoveFlight.current || chartMove && chartMove.scope === chartMoveContext.current.scope) return false;
    if (!activePageDirty) return proceed();
    if (activeNav === 'chart' && pcNavigation) {
      const { scope } = chartMoveContext.current;
      if (!scope) {
        notify(voice?.recording ? '녹음을 마친 뒤 이동해 주세요.' : '업무 연결을 확인한 뒤 다시 이동해 주세요.');
        return false;
      }
      setChartMoveError('');
      setChartMove({ scope, proceed });
      return false;
    }
    const label = {
      appointments: "예약",
      customers: "고객관리",
      chart: "차팅",
      records: "관리 기록",
      benefits: "고객 혜택",
      receipts: "수납·잔액",
      programs: "프로그램",
      market: "시장 인사이트",
      settings: "운영 설정",
    }[activeNav] ?? "현재 화면";
    if (!window.confirm(`저장하지 않은 ${label} 작업이 있습니다. 변경사항을 버리고 이동할까요?`)) return false;
    return proceed();
  };
  const closeChartMove = () => {
    if (!chartMoveFlight.current) setChartMove(null);
  };
  async function finishChartMove(save) {
    const request = chartMove;
    const current = () => chartMoveMounted.current && request?.scope === chartMoveContext.current?.scope;
    if (!request || !current() || chartMoveFlight.current) return;
    if (!save) {
      setChartMove(null);
      request.proceed();
      return;
    }
    chartMoveFlight.current = request;
    setChartMoveSaving(true);
    setChartMoveError('');
    try {
      if (await chartNavigationSave.current?.(current) !== true) {
        if (current()) setChartMoveError('이동 전에 저장을 마치지 못했습니다. 계속 작성에서 차트 상태를 확인해 주세요.');
        return;
      }
      if (current()) {
        setChartMove(null);
        request.proceed();
      }
    } catch {
      if (current()) setChartMoveError('저장 결과를 확인하지 못했습니다. 현재 차트에서 다시 확인해 주세요.');
    } finally {
      chartMoveFlight.current = null;
      if (chartMoveMounted.current) setChartMoveSaving(false);
    }
  }

  const changeNav = (nextNav, afterMove) => withCurrentPlan(nextNav, () => {
    navigation.dismissPreview();
    if (openPublicFeatureNotice(nextNav)) return false;
    if (nextNav === 'settings' && onOpenMainWindow) {
      void onOpenMainWindow().then(() => setToast('운영 설정은 본체 창에서 열어주세요. 이 창의 작성 내용은 그대로 있습니다.'))
        .catch(() => setToast('본체 창을 열지 못했습니다. 작업 표시줄에서 바디컨디셔너를 선택해주세요.'));
      return false;
    }
    const walletRequested = unifiedLedger && nextNav === "benefits";
    const ledgerRequested = unifiedLedger && nextNav === "receipts";
    if (walletRequested) nextNav = "receipts";
    if (nextNav === activeNav && !walletRequested && !ledgerRequested) {
      setMobileNavOpen(false);
      afterMove?.();
      return true;
    }
    if (!canAccessStaffPage(nextNav, role) || !canUsePage(nextNav)
      || nextNav === 'receipts' && !pageAvailable(nextNav)) return false;
    return moveFromActivePage(() => {
      if (activeNav === "chart") setSelectedVisitId(chartVisitAnchorRef.current?.visit?.id ?? selectedVisitId);
      clearPageDirty();
      if (walletRequested) setWalletRequest({ token: ++walletSequence.current, customerId: selectedCustomer?.id, visitId: selectedVisitId });
      else if (ledgerRequested) setWalletRequest({ token: ++walletSequence.current, view: 'settlement', customerId: selectedCustomer?.id, visitId: selectedVisitId });
      if (tabletLedger && nextNav === 'receipts') setTabletLedgerTarget(null);
      setActiveNav(nextNav);
      setMobileNavOpen(false);
      afterMove?.();
      return true;
    });
  });

  const noticeEntryScope = JSON.stringify([actor?.id ?? "", actor?.storeId ?? "", actor?.authGrantId ?? ""]);
  const noticeAllowed = !LOCAL_DISTRIBUTION && workspaceActive && pcNavigation && APP_EDITION === "store" && isStoreManagerActor(actor);
  const noticeMenuAllowed = workspaceActive && pcNavigation && (noticeAllowed || APP_EDITION === "headquarters" && role === "hq");
  const headquartersNoticeActive = noticeMenuAllowed && APP_EDITION === "headquarters" && activeNav === "market" && businessSection === "communications";
  const hasBusinessShortcut = headquartersNoticeActive || businessSection === "ai-credits" || (managerSupport && businessSection === "support");
  const navItemActive = id => id.startsWith("business:") ? activeNav === "market" && id === `business:${businessSection ?? "headquarters"}`
    : activeNav === id && !(id === "market" && hasBusinessShortcut);
  const openMainNav = (id, lockedMenuId = null) => {
    if (id === "support-guide" && showSupportGuide && workspaceActive) {
      navigation.dismissPreview();
      setMobileNavOpen(false);
      setGuideScope(signatureScope);
    } else if (id === 'surveys') {
      openAllCustomerSurveys();
    } else if (id === 'service-feedback') {
      openFeedback();
    } else if (id.startsWith("business:")) {
      const target = id.slice("business:".length);
      if (businessItems.some(item => item.id === target)) changeNav("market", () => {
        const lockedMenu = target === "support" && lockedPublicPages.includes(lockedMenuId) ? lockedMenuId : null;
        setNoticeEntryRequest({ token: ++noticeEntrySequence.current, scope: noticeEntryScope, target, lockedMenu });
      });
    } else if (id === "market" && hasBusinessShortcut) {
      changeNav(id, () => setNoticeEntryRequest({ token: ++noticeEntrySequence.current, scope: noticeEntryScope,
        target: headquartersNavigation ? "headquarters" : "consulting" }));
    } else changeNav(id);
  };
  useEffect(() => { setNoticeCenterOpen(false); }, [noticeEntryScope, administratorIdentityScope, noticeMenuAllowed]);
  const openReceivedNotices = () => {
    if (!noticeAllowed || !noticeReception || !storageReady || !businessApi?.documents) return false;
    return changeNav("market", () => setNoticeEntryRequest({ token: ++noticeEntrySequence.current, scope: noticeEntryScope, target: "documents" }));
  };
  const consumeNoticeEntry = request => setNoticeEntryRequest(previous => previous === request ? null : previous);
  const openNoticeMenu = () => {
    if (!noticeMenuAllowed) return;
    if (APP_EDITION === "headquarters") {
      changeNav("market", () => setNoticeEntryRequest({ token: ++noticeEntrySequence.current, scope: noticeEntryScope, target: "communications" }));
      return;
    }
    navigation.dismissPreview(); setMobileNavOpen(false); setNoticeCenterOpen(true);
  };

  const [appointmentTarget, setAppointmentTarget] = useState(null);
  // The retained actor keeps drafts mounted beneath the lock; it is not a live session.
  const widgetAllowed = workspaceActive && actor?.authenticated && String(deviceKind).startsWith("android");
  const widgetNav = useRef(null); widgetNav.current = { api: appointmentApi, navigate: changeNav, allowed: widgetAllowed };
  const widgetRequest = useRef({ busy: false, pending: null, check: null });
  useEffect(() => {
    let mounted = true;
    const state = widgetRequest.current;
    const applyPending = () => {
      if (!mounted || !widgetNav.current.allowed || document.visibilityState === "hidden" || !state.pending) return;
      const result = state.pending;
      state.pending = null; // A cancelled discard prompt must not repeat on the next focus event.
      widgetNav.current.navigate("appointments", () => setAppointmentTarget({ ...result, key: Date.now() }));
    };
    const openWidgetPage = async () => {
      if (!mounted || !widgetNav.current.allowed || document.visibilityState === "hidden") return;
      if (state.pending) { applyPending(); return; }
      if (state.busy) return;
      state.busy = true;
      try {
        const result = await widgetNav.current.api?.widgetNavigation?.();
        if (result?.open) {
          // Native consumption can finish after locking/backgrounding. Keep its date/mode
          // locally until a live, visible workspace can show the normal dirty-draft guard.
          state.pending = result;
          if (mounted) applyPending();
          else state.check?.(); // A StrictMode remount may own the same pending request now.
        }
      } catch { /* Older native shell: normal navigation remains available. */ }
      finally { state.busy = false; }
    };
    state.check = openWidgetPage;
    window.addEventListener("focus", openWidgetPage);
    document.addEventListener("visibilitychange", openWidgetPage);
    return () => {
      mounted = false; state.check = null;
      window.removeEventListener("focus", openWidgetPage);
      document.removeEventListener("visibilitychange", openWidgetPage);
    };
  }, []);
  useEffect(() => {
    widgetRequest.current.check?.();
  }, [widgetAllowed, actor?.id, actor?.authGrantId]);

  const selectCustomer = (customer, afterMove) => {
    if (customer.id === selectedCustomer?.id) {
      afterMove?.();
      return true;
    }
    return moveFromActivePage(() => {
      const destination = activeNav === 'chart' ? chartMoveContext.current.customers.find(row => row.id === customer.id && !row.deletedAt) : customer;
      if (!destination) { notify('선택한 고객을 다시 확인해 주세요.'); return false; }
      setSelectedCustomer(destination);
      setSelectedVisitId(null);
      clearPageDirty();
      onSelectedCustomerChange?.(destination.id);
      afterMove?.();
      return true;
    });
  };

  const openCustomerChart = (customer) => {
    openCustomerWorkflow(customer, "chart", customer.id === selectedCustomer?.id ? selectedVisitId : null);
  };

  const openCustomerSurveys = (candidate) => withCurrentPlan('surveys', () => {
    if (openPublicFeatureNotice('surveys')) return false;
    const customer=customers.find(row=>row.id===candidate?.id&&row.storeId===actor?.storeId&&!row.deletedAt&&!isCustomerListArchived(row));
    if(!intakeInboxApi||!surveyReady||!customer)return false;
    return selectCustomer(customer,()=>{setIntakeInboxDate('');setIntakeInboxCustomerId(customer.id);setIntakeInboxOpen(true);});
  });

  const openAllCustomerSurveys = () => withCurrentPlan('surveys', () => {
    if (!intakeInboxApi || !surveyReady) return;
    setIntakeInboxDate('');
    setIntakeInboxCustomerId('');
    setIntakeInboxOpen(true);
  });
  const openSurveyCalendarDate = (date) => withCurrentPlan('surveys', () => {
    if (!intakeInboxApi || !surveyReady || !normalizeStaffWorkDate(date)) return;
    setIntakeInboxDate(date);
    setIntakeInboxCustomerId('');
    setIntakeInboxOpen(true);
  });
  const canStartStandby = LOCAL_DISTRIBUTION && typeof onCustomerStandby === 'function'
    && isMobileStaffWorkroomDevice(deviceKind) && pairedHubStatus?.platform === 'android'
    && workspaceActive && isPairedSyncRequestAuthorized(pairedHubStatus)
    && !pairedHubStatus.statusError && !pairedHubStatus.directoryVerificationPending
    && !pairedHubStatus.revoked && pairedHubStatus.pairingState !== 'revoked' && !pairedHubStatus.customerOnly
    && actor?.authenticated === true && actor.role === 'director' && role === 'director'
    && !!actor.storeId && actor.storeId === pairedHubStatus.storeId && pairedActorMatchesStatus(actor, pairedHubStatus);
  const standbyFlight = useRef(null);
  const [standbyPending, setStandbyPending] = useState(false);
  const [standbyFailure, setStandbyFailure] = useState(null);
  const standbyBusy = standbyPending || (canStartStandby && customerStandbyBusy);
  const directIntakeDisabled = standbyBusy || intakeStarting || !workspaceActive || !storageReady || chartDirty || benefitsDirty || voice?.recording;
  const standbyDisabled = directIntakeDisabled || workspaceDirty || tabletLedgerPending || closeRequestOpen
    || intakeInboxOpen || mobileNavOpen || !!signatureTarget || !!pcIntakeTarget || !!chartMove || chartMoveSaving;
  const startStandby = async () => {
    if (!canStartStandby || standbyDisabled || standbyFlight.current) return;
    standbyFlight.current = true;
    setStandbyPending(true);
    setStandbyFailure(null);
    try { await onCustomerStandby(); }
    catch { setStandbyFailure(signatureScope); }
    finally { standbyFlight.current = null; setStandbyPending(false); }
  };
  const standbyProblem = customerStandbyError || (standbyFailure === signatureScope && '고객 화면을 열지 못했습니다. 매장 PC 연결을 확인해 주세요.');
  const startDirectIntake = async () => {
    if (!customerPortalApi || directIntakeDisabled) return;
    setIntakeStarting(true);
    try { await customerPortalApi.run('intake-start'); await onCustomerPortalPrepared?.(); }
    catch (error) { notify(error.message); }
    finally { setIntakeStarting(false); }
  };

  const openCustomerRecords = (customer) => {
    openCustomerWorkflow(customer, "records", customer.id === selectedCustomer?.id ? selectedVisitId : null);
  };

  const historyCustomer = workspaceActive && storageReady && pageAvailable('records') && visitHistory?.scope === signatureScope
    ? customers.find(row => row.id === visitHistory.customerId && row.storeId === actor?.storeId && !row.deletedAt && !isCustomerListArchived(row)) : null;
  const openVisitHistory = (customer) => {
    if (!workspaceActive || !storageReady || !pageAvailable('records') || customer.id !== selectedCustomer?.id) return;
    setVisitHistory({ scope: signatureScope, customerId: customer.id });
  };

  const createTrialCustomer = async () => {
    await moveFromActivePage(async () => {
      const bundle = await createSyntheticSyncCustomer();
      if (!bundle?.customer) return;
      clearPageDirty();
      setSelectedCustomer(bundle.customer);
      onSelectedCustomerChange?.(bundle.customer.id);
      setSelectedVisitId(bundle.visit?.id ?? null);
      setActiveNav("records");
      notify("가상 고객을 이 기기에 저장했습니다. PC 반영 상태는 고객 목록에서 확인할 수 있습니다.");
    });
  };

  const openCustomerBenefits = (customer) => {
    openCustomerWorkflow(customer, "benefits", customer.id === selectedCustomer?.id ? selectedVisitId : null);
  };

  const openCustomerWorkflow = (candidate, page, visitId = null, context = {}, afterMove) => withCurrentPlan(page, () => {
    if (openPublicFeatureNotice(page)) return false;
    const findCustomer = rows => rows.find(row => row.id === candidate?.id && row.storeId === actor?.storeId && !row.deletedAt && !isCustomerListArchived(row));
    const findVisit = rows => rows.find(row => row.id === visitId && row.customerId === candidate?.id && row.storeId === actor?.storeId && !row.deletedAt);
    if (!workspaceActive || !findCustomer(customers) || !pageAvailable(page) || !canAccessStaffPage(page, role) || !canUsePage(page)) return false;
    const originalVisit = findVisit(visits);
    return moveFromActivePage(() => {
      const customer = findCustomer(chartMoveContext.current.customers);
      const visit = findVisit(chartMoveContext.current.visits);
      if (!customer || (originalVisit || context.requireVisit) && !visit) { notify('선택한 고객과 방문을 다시 확인해 주세요.'); return false; }
      clearPageDirty(); setSelectedCustomer(customer); setSelectedVisitId(visit?.id ?? null);
      const date = normalizeStaffWorkDate(context.workDate) ?? workflowDate;
      setWorkflowDate(date);
      onSelectedCustomerChange?.(customer.id);
      if (unifiedLedger && page === "benefits") setWalletRequest({ token: ++walletSequence.current, customerId: customer.id, visitId: visit?.id ?? null });
      else if (unifiedLedger && page === "receipts") setWalletRequest({ token: ++walletSequence.current, view: 'settlement', customerId: customer.id, visitId: visit?.id ?? null });
      if (tabletLedger && page === 'receipts') setTabletLedgerTarget({ customer, scope: signatureScope });
      setActiveNav(unifiedLedger && page === "benefits" ? "receipts" : page); setMobileNavOpen(false); navigation.dismissPreview();
      if (page === 'appointments' && context.openReservationEditor !== false) setAppointmentTarget({ action: 'create', date, customerId: customer.id, key: Date.now() });
      else if (page === 'appointments') setAppointmentTarget({ action: 'view', date, key: Date.now() });
      afterMove?.();
      return true;
    });
  });

  useEffect(() => {
    if (!surveyConsultation) return;
    if (!intakeInboxOpen || !surveyReady || surveyConsultation.scope !== surveyScope) {
      setSurveyConsultation(null); return;
    }
    const { customerId, visitId } = surveyConsultation;
    const visit = visits.find(row => row.id === visitId && row.customerId === customerId && row.storeId === actor?.storeId && !row.deletedAt);
    if (!visit || !customers.some(row => row.id === customerId && row.storeId === actor?.storeId && !row.deletedAt && !isCustomerListArchived(row))) return;
    setSurveyConsultation(null);
    openCustomerWorkflow({ id: customerId }, 'chart', visitId, { workDate: visit.date, requireVisit: true }, () => {
      setVisitChartFocus({ scope: signatureScope, customerId, visitId, startDraft: true });
      setIntakeInboxOpen(false);
    });
  }, [surveyConsultation, intakeInboxOpen, surveyReady, surveyScope, signatureScope, visits, customers]);

  const openAppointmentWorkflow = (record, page) => {
    if (page === 'customers') return openCustomerWorkflow({ id: record.customerId }, page, null, { workDate: record.date });
    const customer = customers.find(row => row.id === record.customerId && row.storeId === actor?.storeId && !row.deletedAt && !isCustomerListArchived(row));
    if (!workspaceActive || !customer || record.storeId !== actor.storeId || record.status !== 'booked') return false;
    const visit = visits.find(row => row.customerId === customer.id && row.storeId === actor.storeId && row.appointmentLink?.snapshot?.id === record.id);
    if (visit?.deletedAt) { notify('이 예약의 방문 기록이 정리되었습니다. 고객 이력에서 상태를 확인해주세요.'); return false; }
    if (visit) return openCustomerWorkflow(customer, 'records', visit.id, { workDate: record.date });
    return moveFromActivePage(() => {
      setWorkflowDate(normalizeStaffWorkDate(record.date) ?? workflowDate);
      clearPageDirty(); onOpenIntake?.(customer.id, record.id); return true;
    });
  };

  const renderWallet = (customer = selectedCustomer, visitId = selectedVisitId, onDirty = setBenefitsDirty, onSelectionChange = null) => <BenefitsPanel onSelectionChange={onSelectionChange} onOpenSignatures={customerSignatureApi && pcNavigation ? (customer, visitId) => openCustomerSignatures(customer, visitId, "benefit_ack") : null} renderWorkflow={(customer, visitId) => workflowMenu(customer, visitId, "benefits")} supportingAuthors={supportingAuthors} customer={customer} customerId={customer?.id ?? null} customers={customers} visits={visits} visitId={visitId} programs={programs} settings={displaySettings} role={role} actor={actor} staffMembers={staffMembers} benefitAccounts={benefitAccounts} benefitLedgerEntries={benefitLedgerEntries} benefitSync={benefitSync} salesLedgerEntries={salesLedgerEntries} ready={storageReady} storageError={storageError} registerBenefitAccount={registerBenefitAccount} postBenefitAdjustment={postBenefitAdjustment} consumeBenefits={consumeBenefits} reverseBenefitEntry={reverseBenefitEntry} correctBenefitEntry={correctBenefitEntry} recordInternalSale={recordInternalSale} reverseInternalSale={reverseInternalSale} correctInternalSale={correctInternalSale} getCustomerBenefitStatement={getCustomerBenefitStatement} refresh={refreshClinic} notify={notify} onDirtyChange={onDirty} />;

  const workflowMenu = (customer, visitId, page = activeNav) => <CustomerWorkflowMenu customer={customer} visitId={visitId}
    visitDate={visits.find(visit => visit.id === visitId && visit.customerId === customer?.id)?.date} compact={!pcNavigation}
    active={page} onNavigate={openCustomerWorkflow} disabled={!workspaceActive || !storageReady} canBook={!!appointmentApi} canReceive={pcNavigation && !!cashLedgerApi && role === 'director' || tabletLedger} canUseLedger={canUseFeature('ledger')} />;

  const openVisitChart = (visitId) => {
    moveFromActivePage(() => {
      clearPageDirty();
      setSelectedVisitId(visitId);
      setActiveNav("chart");
    });
  };

  const openIntake = () => {
    moveFromActivePage(() => {
      clearPageDirty();
      setMobileNavOpen(false);
      onOpenIntake?.(selectedCustomer?.id ?? null);
    });
  };
  const pcSurveyAvailable = pcNavigation && APP_EDITION === 'store' && typeof customerSignatureApi?.submitPcIntake === 'function';
  const pcSurveyBlocked = !!pcIntakeTarget || !workspaceActive || !storageReady || workspaceDirty || voice?.recording;
  const openPcSurvey = () => {
    if (!pcSurveyAvailable || pcSurveyBlocked) return;
    setMobileNavOpen(false); navigation.dismissPreview();
    setPcIntakeTarget({scope:signatureScope,customer:pcSelfIntakeCustomerContext(activeNav,selectedCustomer)});
  };
  const selectPcSurveyCustomer = candidate => {
    if(!pcIntakeTarget||pcIntakeTarget.scope!==signatureScope||pcSurveyDirty||!workspaceActive||!storageReady)return false;
    const customer=candidate&&customers.find(row=>row.id===candidate.id&&!row.deletedAt&&!isCustomerListArchived(row)&&(!row.storeId||row.storeId===actor?.storeId));
    if(candidate&&!customer)return false;
    setPcIntakeTarget({scope:signatureScope,customer:pcSelfIntakeCustomerContext('customers',customer),explicitCustomer:true});
    return true;
  };

  const requestStaffLogout = () => {
    if (typeof onRequestLogout === "function") {
      void onRequestLogout({ actor, staff: currentStaff, dirty: workspaceDirty });
      return;
    }
    notify("직원 로그아웃 UI 연결 전입니다.");
  };

  const customerVisits = selectedCustomer
    ? visits
      .filter((visit) => !visit.deletedAt && visit.customerId === selectedCustomer.id)
      .sort((a, b) => (
        String(b.date ?? "").localeCompare(String(a.date ?? ""))
        || String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))
        || String(b.id ?? "").localeCompare(String(a.id ?? ""))
      ))
    : [];
  const latestVisit = customerVisits[0] ?? null;
  if (activeNav !== "chart") chartVisitAnchorRef.current = null;
  if (activeNav === "chart" && storageReady && selectedCustomer && (
    chartVisitAnchorRef.current?.customerId !== selectedCustomer.id
    || chartVisitAnchorRef.current?.requestedVisitId !== selectedVisitId
  )) {
    chartVisitAnchorRef.current = {
      customerId: selectedCustomer.id,
      requestedVisitId: selectedVisitId,
      visit: customerVisits.find((visit) => visit.id === selectedVisitId) ?? latestVisit,
    };
  }
  const activeVisit = activeNav === "chart" && chartVisitAnchorRef.current
    ? (customerVisits.find((visit) => visit.id === chartVisitAnchorRef.current.visit?.id) ?? chartVisitAnchorRef.current.visit)
    : (customerVisits.find((visit) => visit.id === selectedVisitId) ?? latestVisit);
  const chartSession = selectedCustomer
    ? activeVisit
      ? chartSessionByVisitId?.get(activeVisit.id) ?? null
      : unscopedChartByCustomerId?.get(selectedCustomer.id) ?? null
    : null;
  const chartMoveScopeKey = activeNav === 'chart' && workspaceActive && storageReady && actor?.authenticated === true
    && selectedCustomer && customers.some(row => row.id === selectedCustomer.id && !row.deletedAt)
    && (!activeVisit || visits.some(row => row.id === activeVisit.id && row.customerId === selectedCustomer.id && !row.deletedAt))
    && !voice?.recording && !visitGroupDirty && !feedbackDirty && !pcIntakeTarget
    ? JSON.stringify([signatureScope, role, actor.authorizationVersion, selectedCustomer.id, activeVisit?.id, selectedVisitId])
    : null;
  const chartMoveScope = chartMoveScopeKey === chartMoveContext.current?.key
    ? chartMoveContext.current.scope : chartMoveScopeKey ? {} : null;
  chartMoveContext.current = { key: chartMoveScopeKey, scope: chartMoveScope, customers, visits };
  useEffect(() => {
    setChartMove(request => request?.scope === chartMoveScope ? request : null);
  }, [chartMoveScope]);

  const updateDisplaySettings = async (patch) => {
    try {
      await setDisplaySettings(patch);
      return true;
    } catch (error) {
      notify(error?.message ?? "화면 설정을 저장하지 못했습니다.");
      return false;
    }
  };

  if (!editionAllowsRole(APP_EDITION, role)) return <main className="workspace-page">
    {LOCAL_DISTRIBUTION
      ? <><h1>직원 로그인 필요</h1><p>로그아웃 후 매장에 등록된 직원 ID를 선택하고 본인 PIN을 입력해 주세요.</p></>
      : <><h1>본사 관리용 프로그램</h1><p>본사 계정으로 로그인해주세요. 매장 업무에는 매장용 프로그램을 사용합니다.</p></>}
    <button className="secondary-button" onClick={onRequestLogout}>로그아웃</button></main>;

  if(surveyWindow)return <CustomerSelfIntakeViewerWindow api={intakeInboxApi} active={surveyReady} scopeKey={surveyScope}
    actor={actor} storeId={actor?.storeId} storeName={displaySettings?.storeName??''} customers={customers}/>;
  const showCustomerWorkbar = pcCustomerContext && activeNav !== 'customers';
  const directOffice = DirectStoreOffice && deviceKind === 'desktop_client' && pairedHubStatus?.platform === 'windows'
    && actor?.authenticated === true && actor.role === 'director' && role === 'director' && workspaceActive && storageReady
    ? <Suspense fallback={null}><DirectStoreOffice actor={actor} status={pairedHubStatus}
      onAppointments={navItems.some(item => item.id === 'appointments' && !item.locked) && !pcIntakeTarget && !voice?.recording
        ? () => openMainNav('appointments') : null}
      onSurveys={intakeInboxApi && surveyReady && !workspaceDirty && !pcIntakeTarget && !voice?.recording
        ? openAllCustomerSurveys : null} /></Suspense> : null;
  const planLabel = !LOCAL_DISTRIBUTION && pcNavigation && APP_EDITION === 'store' && actor?.authenticated
    ? <PcStorePlan plan={desktopPlan} /> : null;
  const visitGroupControl = visitGroupReady ? <CustomerVisitGroupControl key={JSON.stringify([surveyScope, selectedCustomer.id])}
    customer={selectedCustomer} api={customerVisitGroupApi} groups={visitGroups} disabled={!!pcIntakeTarget}
    onDirtyChange={setVisitGroupDirty} onSelect={selectCustomer} /> : null;
  const customerDirectoryCommands = [
    ...(intakeInboxApi && customerSignatureApi?.submitPcIntake ? [{ label: 'PC에서 설문 작성', run: openPcSurvey, disabled: pcSurveyBlocked }] : []),
    ...(intakeInboxApi && customerPortalApi ? [{ label: '고객 직접 작성 시작', run: startDirectIntake, disabled: directIntakeDisabled }] : []),
    ...(serviceFeedbackApi && canUseFeature('service-feedback') ? [{ label: '관리 이용 후기', run: openFeedback, disabled: !feedbackReady }] : []),
  ];
  return (
    <main className={`staff-app staff-app-v2${canStartStandby ? " has-customer-standby" : ""}${pcNavigation ? " pc-navigation pc-unified-workspace" : ""}${pcChartLayout ? " pc-chart-layout" : ""}${showCustomerWorkbar ? " has-customer-workbar" : ""}${navigation.drawer ? " touch-navigation" : ""}${navigation.compact ? " nav-compact" : ""}${navigation.preview ? " nav-preview" : ""}${mobileNavOpen ? " nav-open" : ""}`}>
      {workspaceActive && showSupportGuide && guideScope === signatureScope &&
        <ChartUtilityDialog title="원장에게 알릴 내용" onClose={() => setGuideScope(null)}>
          <p>고객 정보나 사진 없이 화면 이름과 증상을 원장에게 직접 알려 주세요. 자동으로 전송되지 않습니다.</p>
          <SupportTopics />
          <div className="chart-utility-actions"><button type="button" className="primary-button" onClick={() => setGuideScope(null)}>업무로 돌아가기</button></div>
        </ChartUtilityDialog>}
      {PUBLIC_DISTRIBUTION && workspaceActive && publicFeatureNotice?.scope === signatureScope && lockedPublicPages.includes(publicFeatureNotice.id)
        && <ChartUtilityDialog title={`${publicFeatureNotice.label} · 유료 기능`} onClose={() => setPublicFeatureNotice(null)}>
          <p>{publicFeatureDescriptions[publicFeatureNotice.id]}</p>
          <p>{desktopPlan ? "현재 PC에서 유료 이용권을 확인하지 못했습니다." : "현재 설치된 무료판에서는 잠겨 있습니다."} 이미 결제했다면 다시 결제하지 마세요.</p>
          {showSupportGuide && <p>원장에게 ‘{publicFeatureNotice.label}’ 메뉴가 잠겼다고 직접 알려 주세요. 자동으로 전송되지 않습니다.</p>}
          <div className="chart-utility-actions">
            {managerSupport && <button type="button" className="secondary-button" onClick={() => {
              setPublicFeatureNotice(null);
              openMainNav("business:support", publicFeatureNotice.id);
            }}>불편·개선 제보 열기</button>}
            <button type="button" className="primary-button" onClick={() => setPublicFeatureNotice(null)}>돌아가기</button>
          </div>
        </ChartUtilityDialog>}
      {chartMove && chartMove.scope === chartMoveScope && <ChartUtilityDialog title="작성 중인 차트가 있습니다" onClose={closeChartMove}>
        <p>차트에 남길 내용이면 저장하고 이동하세요.</p>
        {chartMoveError && <p role="alert">{chartMoveError}</p>}
        <div className="chart-utility-actions">
          <button type="button" className="secondary-button" disabled={chartMoveSaving} onClick={closeChartMove}>계속 작성</button>
          <button type="button" className="secondary-button" disabled={chartMoveSaving} onClick={() => void finishChartMove(false)}>저장 없이 이동</button>
          <button type="button" className="primary-button" disabled={chartMoveSaving} onClick={() => void finishChartMove(true)}>{chartMoveSaving ? '저장 중…' : '저장하고 이동'}</button>
        </div>
      </ChartUtilityDialog>}
      {pcNavigation && !navigation.drawer && <PcGlobalNavigation edition={APP_EDITION} label={activeWorkspaceLabel} staffName={currentStaff.name}
        directOffice={!pcChartLayout && directOffice}
        items={navItems} active={navItemActive} onNavigate={openMainNav} inert={closeRequestOpen} planLabel={!pcChartLayout && planLabel} />}
      <header className="staff-mobile-bar" inert={closeRequestOpen}>
        <button
          className="staff-mobile-menu-button"
          type="button"
          aria-label="직원 메뉴 열기"
          aria-controls="staff-navigation"
          aria-expanded={mobileNavOpen}
          onClick={() => setMobileNavOpen(true)}
        >
          <List size={22} weight="bold" />
        </button>
        <div>
          <span>BC</span>
          <strong>{activeWorkspaceLabel}</strong>
        </div>
        <button className="staff-mobile-lock-button" type="button" onClick={requestStaffLogout} aria-label="직원 로그아웃">
          <SignOut size={20} />
        </button>
      </header>
      {navigation.drawer && <nav className="staff-quick-nav" aria-label="빠른 업무 메뉴" inert={mobileNavOpen || closeRequestOpen}>
        <span className="quick-brand" aria-label="바디컨디셔너">BC</span>
        {navItems.filter(item => ['appointments', 'customers', 'chart'].includes(item.id)).map(({ id, label, Icon, locked }) => <button type="button" key={id}
          className={locked ? 'is-public-feature-locked' : undefined} title={locked ? `${label} · 유료 기능` : label}
          aria-label={locked ? `${label} · 유료 기능` : label} aria-current={activeNav === id ? 'page' : undefined} onClick={() => changeNav(id)}>
          <Icon size={23} weight={activeNav === id ? 'fill' : 'regular'} /><span>{label}</span>
          {locked && <LockKey className="public-feature-lock-mark" size={13} aria-hidden="true" />}
        </button>)}
        <button type="button" ref={navigation.opener} aria-label="전체 메뉴 열기" aria-expanded={mobileNavOpen} aria-controls="staff-navigation" onClick={() => setMobileNavOpen(true)}><List size={23} /><span>전체</span></button>
      </nav>}
      {mobileNavOpen && <button className="staff-nav-scrim" type="button" aria-label="직원 메뉴 닫기" onClick={() => setMobileNavOpen(false)} />}
      <aside ref={navigation.sidebar} {...navigation.interactions} id="staff-navigation" className={`staff-sidebar${mobileNavOpen ? " is-open" : ""}`} aria-label="직원 메뉴" inert={closeRequestOpen || (navigation.drawer && !mobileNavOpen)}>
        <div className="staff-nav-heading">
          <button className={`brand-monogram${IS_VALIDATION ? " has-channel-label" : ""}`} type="button" onClick={() => APP_EDITION === "headquarters" ? openMainNav("business:headquarters") : changeNav("chart")} aria-label="바디컨디셔너 홈">{pcNavigation ? <img className="pc-brand-logo" src="/assets/brand/bodyconditioner-silver.jpg" alt="Body Conditioner" /> : 'BC'}{IS_VALIDATION && <span className="validation-channel-label" title="별도 검수판 · 가상자료 전용">검수판</span>}</button>
          {pcNavigation && <button className="staff-nav-collapse" type="button" onClick={navigation.toggleCompact} aria-label={navigation.compact ? "메뉴 이름 고정" : "메뉴 고정 해제"} title={navigation.compact ? "메뉴 이름 고정" : "메뉴 고정 해제"} aria-expanded={!navigation.compact || navigation.preview} aria-pressed={!navigation.compact}>{navigation.compact ? <CaretRight size={18} /> : <CaretLeft size={18} />}</button>}
          <button className="mobile-nav-close" type="button" onClick={() => setMobileNavOpen(false)} aria-label="직원 메뉴 닫기"><X size={20} weight="bold" /></button>
        </div>
        <nav>
          {navGroups.filter(group => navItems.some(item => group.ids.includes(item.id)) || group.label === "운영" && noticeMenuAllowed).map(group => (
            <div className="staff-nav-group" key={group.label}>
              <span className="staff-nav-group-label">{group.label}</span>
              {navItems.filter(item => group.ids.includes(item.id)).map(({ id, label, Icon, locked }) => <button key={id} type="button"
                className={locked ? 'is-public-feature-locked' : navItemActive(id) ? 'active' : undefined}
                aria-label={locked ? `${label} · 유료 기능` : label} aria-current={navItemActive(id) ? 'page' : undefined}
                aria-haspopup={locked || id === "support-guide" ? 'dialog' : undefined} onClick={() => locked ? openPublicFeatureNotice(id) : openMainNav(id)}>
                <Icon size={23} weight={navItemActive(id) ? 'fill' : 'regular'} /><span className={id === "business:support" || id === "support-guide" ? "support-nav-label" : undefined}>{label}</span>
                {locked && <LockKey className="public-feature-lock-mark" size={13} aria-hidden="true" />}
              </button>)}
              {group.label === "운영" && noticeMenuAllowed && <button type="button" className={headquartersNoticeActive ? "active" : ""} aria-label="공지사항" aria-current={headquartersNoticeActive ? "page" : undefined} aria-haspopup={APP_EDITION === "store" ? "dialog" : undefined} onClick={openNoticeMenu}><BellRinging size={23} weight={headquartersNoticeActive ? "fill" : "regular"} /><span>공지사항</span></button>}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-action-row">
          {pcNavigation && onOpenWorkWindow && WORK_WINDOW_PAGES.includes(activeNav) && <button type="button" onClick={openWorkWindow} disabled={openingWindow || !workspaceActive} title={`${activeWorkspaceLabel} 새 창`} aria-label={`${activeWorkspaceLabel} 새 창`}><ArrowSquareOut size={22} /><span>{openingWindow ? '여는 중' : '현재 업무 새 창'}</span></button>}
          <details className="sidebar-utilities"><summary aria-label="업무 도구·도움말" title="업무 도구·도움말"><Question size={20} /><span>업무 도구·도움말</span></summary>
            {closeRequestApi && APP_EDITION !== "headquarters" && <button type="button" disabled={!workspaceActive || !storageReady} title="마감 확인 요청" aria-label="마감 확인 요청" onClick={() => { setMobileNavOpen(false); setCloseRequestOpen(true); }}><ListChecks size={20} /><span>마감 확인 요청</span></button>}
            {pcSurveyAvailable && typeof onOpenIntake === 'function' && <button type="button" onClick={openIntake} disabled={!!pcIntakeTarget} aria-label="관리사 상담·기존 문진" title="관리사가 사용하는 기존 상담과 재방문 문진"><NotePencil size={20} /><span>관리사 상담·기존 문진</span></button>}
            <AppVersionBadge /><UserManualButton /></details>
          {APP_EDITION !== "headquarters" && (pcSurveyAvailable || typeof onOpenIntake === "function") && <button type="button" onClick={pcSurveyAvailable ? openPcSurvey : openIntake} disabled={pcSurveyAvailable && pcSurveyBlocked} title={pcSurveyAvailable ? '고객 상담 설문' : '관리사 문진 화면'} aria-label={pcSurveyAvailable ? '고객 상담 설문' : '관리사 문진 화면'}><DeviceTablet size={22} /><span>{pcSurveyAvailable ? '상담 설문' : '문진'}</span></button>}
          {APP_EDITION === "store" && onRequestHostExit && <button type="button" onClick={onRequestHostExit} disabled={!workspaceActive} title="프로그램 전체 종료" aria-label="프로그램 전체 종료"><Power size={20} /><span>프로그램 전체 종료</span></button>}
          </div>
          {APP_EDITION !== "headquarters" && <>{pcNavigation && !navigation.drawer && <WorkspaceSyncSidebarSlot />}<DeviceSyncStatusControl summary={deviceSyncSummary} role={role} onOpen={() => changeNav("settings")} className={`sidebar-sync-status${pcNavigation && !navigation.drawer ? " pc-chart-sync-fallback" : ""}`} /></>}
          <button className="staff-identity-button" type="button" onClick={requestStaffLogout} title={`${currentStaff.name} · ${master ? "본사 마스터" : getStaffRoleLabel(currentStaff.role, { short: true })} · 로그아웃`} aria-label={`${currentStaff.name} · 직원 로그아웃`}>
            <SignOut size={18} />
            <span>{currentStaff.name}</span>
            <small>{master ? "본사 마스터" : getStaffRoleLabel(currentStaff.role, { short: true })} · 로그아웃</small>
          </button>
        </div>
      </aside>

      {canStartStandby && <section className="customer-standby-entry" aria-label="고객 대기 화면 전환"
        inert={closeRequestOpen || (navigation.drawer && mobileNavOpen)}>
        <button type="button" disabled={standbyDisabled} aria-describedby="customer-standby-guide"
          aria-busy={standbyBusy} onClick={startStandby}>고객용 설문·장부</button>
        <div id="customer-standby-guide">
          {standbyProblem && !standbyBusy ? <p role="alert">기기를 건네지 마세요. {standbyProblem}</p>
            : <p role="status">{standbyBusy ? "고객 화면을 여는 중입니다. 기기를 잠시 보관해 주세요."
              : tabletLedgerPending ? "장부 저장 결과를 먼저 확인해 주세요."
              : workspaceDirty || chartDirty || benefitsDirty ? "작성 중인 내용을 먼저 저장해 주세요."
              : voice?.recording ? "녹음을 먼저 마쳐 주세요."
              : intakeStarting ? "개별 설문을 준비하고 있습니다."
              : "직원 화면이 닫히고 고객 첫 화면이 보이면 기기를 건네주세요."}</p>}
        </div>
      </section>}
      <section inert={pausePaidPage || closeRequestOpen || (navigation.drawer && mobileNavOpen)} className={"staff-main" + (['chart', 'records'].includes(activeNav) ? ' has-customer-switch' : '') + (voice.recording && activeNav !== "chart" && activeNav !== "settings" ? " has-voice-banner" : "") + (pcIntakeTarget?.scope===signatureScope ? ' has-pc-intake' : '')}>
        {(navigation.drawer || (pcChartLayout && !showCustomerWorkbar)) && planLabel}
        {(navigation.drawer || (pcChartLayout && !showCustomerWorkbar)) && directOffice}
        {showCustomerWorkbar && <PcCustomerWorkspaceBar customer={selectedCustomer} customers={customers} storeId={actor?.storeId}
          directOffice={pcChartLayout && directOffice}
          planLabel={pcChartLayout && planLabel}
          pages={navItems.map(item => item.id)} lockedPages={lockedPublicPages} active={activeNav} disabled={!workspaceActive || !storageReady || !!pcIntakeTarget}
          onSelect={selectCustomer} onOpenSurveys={intakeInboxApi&&surveyReady||lockedPublicPages.includes('surveys')?openCustomerSurveys:null} onOpenVisitHistory={APP_EDITION === 'store' ? openVisitHistory : null} onNavigate={(customer, page) => openCustomerWorkflow(customer, page, selectedVisitId, { openReservationEditor: false })}
          visitGroupControl={visitGroupControl} />}
        {pcNavigation&&activeNav!=='customers'&&APP_EDITION==='store'&&serviceFeedbackApi&&canUseFeature('service-feedback')&&<div className="service-feedback-entry"><button type="button" className="quiet-button" disabled={!feedbackReady} onClick={openFeedback}>관리 이용 후기</button></div>}
        {pcNavigation && !['chart', 'customers'].includes(activeNav) && (onOpenWorkWindow || onRequestHostExit) && <div className="workspace-menu-strip"><WorkspaceMenuBar label={`${activeWorkspaceLabel} 메뉴`} enabled={workspaceActive} groups={[
          { label: '파일', items: [
            ...(onOpenWorkWindow && WORK_WINDOW_PAGES.includes(activeNav) ? [{ label: '현재 업무 새 창', run: openWorkWindow, disabled: openingWindow }] : []),
            ...(onRequestHostExit ? [{ label: '프로그램 전체 종료', run: onRequestHostExit }] : []),
          ] },
          { label: '보기', items: [
            { label: navigation.compact ? '사이드바 메뉴 이름 고정' : '사이드바 메뉴 이름 접기', run: navigation.toggleCompact },
            ...(noticeMenuAllowed ? [{ label: '공지사항', run: openNoticeMenu }] : []),
          ] },
        ]} /></div>}
        {!LOCAL_DISTRIBUTION && noticeAllowed && noticeCenterOpen && <PcNoticeCenter key={JSON.stringify([noticeEntryScope, administratorIdentityScope])}
          api={businessApi} reception={noticeReception}
          scheduled={scheduledNotices} onRefreshScheduled={onRefreshScheduledNotices} onOpenPublished={openReceivedNotices}
          ready={storageReady} onClose={() => setNoticeCenterOpen(false)} />}
        {workspaceActive && activeNav === "settings" && customerPortalApi && pairedHubStatus?.platform === "android"
          && isPairedSyncRequestAuthorized(pairedHubStatus) && !pairedHubStatus.statusError && !pairedHubStatus.directoryVerificationPending
          && actor?.authenticated === true && actor.storeId === pairedHubStatus.storeId && pairedActorMatchesStatus(actor, pairedHubStatus)
          && role === actor.role && ["director", "therapist"].includes(actor.role) && <section className="administrator-identity-account-card" aria-label="고객 화면 전환">
            <h2>고객에게 기기 건네기</h2>
            <p>설문을 준비한 뒤 ‘고객 작성 화면 열기’를 누르세요. 직원 화면이 닫히고 고객 설문이 보일 때 기기를 건네주세요.</p>
            <button type="button" className="secondary-button" disabled={workspaceDirty || directIntakeDisabled}
              onClick={startDirectIntake}>{intakeStarting ? "상담 화면 준비 중…" : canStartStandby ? "개별 설문 준비" : "고객 화면 준비"}</button>
          </section>}
        {!LOCAL_DISTRIBUTION && workspaceActive && activeNav === "settings" && ["director", "hq"].includes(actor?.role) && manageAdministratorIdentity &&
          <section className="administrator-identity-account-card" aria-label="내 계정 본인확인 연결">
            <h2>내 계정 관리 · {actor.name ?? actor.displayName}</h2><p>현재 계정을 확인해 두면 아이디와 관리자 자격을 복구할 때 사용할 수 있습니다.</p>
            <AdministratorIdentityRecovery onAction={manageAdministratorIdentity} purpose="link_identity" staffId={actor.id}
              targetLabel={actor.name ?? actor.displayName} triggerLabel="휴대전화 본인확인 연결"
              scopeKey={JSON.stringify([administratorIdentityScope, actor.id, actor.authGrantId])} disabled={!storageReady}
              onDirtyChange={setIdentityRecoveryDirty} />
          </section>}
        {!LOCAL_DISTRIBUTION && workspaceActive && APP_EDITION === "store" && actor?.role === "director" && recoveryEmailApi
          && (pairedHubStatus?.platform !== "windows" || activeNav === "settings") && <DirectorRecoveryEmailSetup
          key={JSON.stringify([pairedHubStatus?.realmId, currentDeviceId, actor.id])} actor={actor} api={recoveryEmailApi}
          preferenceKey={`bc:director-email-notice:${JSON.stringify([pairedHubStatus?.realmId, currentDeviceId, actor.storeId, actor.id])}`}
          settingsVisible={activeNav === "settings"} />}
        {['chart', 'records'].includes(activeNav) && !pcChartLayout && (selectedCustomer || !pcNavigation) && <div className={pcNavigation ? 'customer-workflow-strip' : 'customer-workflow-strip is-mobile'}><CustomerQuickSwitch customers={customers} customer={selectedCustomer} onSelect={selectCustomer} />{workflowMenu(selectedCustomer, activeVisit?.id)}</div>}
        {pcNavigation && !selectedCustomer && ['chart', 'records'].includes(activeNav) && <section className="workspace-page customer-workflow-empty" aria-labelledby="customer-workflow-empty-title">
          <header><span className="customer-workflow-empty-section">{activeNav === 'chart' ? '차팅' : '고객 이력'}</span>
            <h1 id="customer-workflow-empty-title">{activeNav === 'chart' ? '차팅할 고객을 선택해주세요' : '이력을 확인할 고객을 선택해주세요'}</h1>
            <p>이름이나 연락처로 고객을 찾으면 {activeNav === 'chart' ? '차팅을 이어서 작성할 수 있습니다.' : '방문 이력과 관리기록을 확인할 수 있습니다.'}</p></header>
          <div className="customer-workflow-empty-actions"><CustomerQuickSwitch customers={customers} customer={null} onSelect={selectCustomer} />
            <button type="button" className="secondary-button" onClick={() => changeNav('customers')}>고객 등록·목록으로 이동</button></div>
          <p className="customer-workflow-empty-help">처음 방문한 고객은 고객 화면의 ‘신규 등록’에서 추가하세요.</p>
        </section>}
        {voice.recording && activeNav !== "chart" && activeNav !== "settings" && <VoiceDock voice={voice} compact scope={activeVisit?.id && selectedCustomer ? { kind: "visit", customerId: selectedCustomer.id, visitId: activeVisit.id } : null} />}
        {pcIntakeTarget?.scope===signatureScope&&customerSignatureApi&&workspaceActive&&<CustomerSelfIntakePc key={`${signatureScope}:${pcIntakeTarget.customer?.id??'new'}`} api={customerSignatureApi} storeName={displaySettings?.storeName??''} customer={pcIntakeTarget.customer} customers={customers} storeId={actor?.storeId} onCustomerSelect={selectPcSurveyCustomer} active={workspaceActive&&storageReady&&(!pcIntakeTarget.customer||(pcIntakeTarget.explicitCustomer?customers.some(row=>row.id===pcIntakeTarget.customer.id&&!row.deletedAt&&!isCustomerListArchived(row)&&(!row.storeId||row.storeId===actor?.storeId)):pcIntakeTarget.customer.id===pcSelfIntakeCustomerContext(activeNav,selectedCustomer)?.id))}
          onClose={()=>setPcIntakeTarget(null)} onSaved={()=>setIntakeInboxOpen(true)} onCloseRequestReady={registerPcSurveyExit} onDirtyChange={setPcSurveyDirty} />}
        <Suspense fallback={<WorkspacePageFallback label={allNavItems.find((item) => item.id === activeNav)?.label} />}>
          {APP_EDITION === 'store' && intakeInboxApi && !pcCustomerContext && !(pcNavigation && activeNav === 'customers') && !(tabletLedger && activeNav === 'receipts') && ['customers','chart','records','benefits','receipts'].includes(activeNav) && <div className="customer-portal-toolbar customer-portal-entry">
            {customerSignatureApi?.submitPcIntake&&<button type="button" disabled={pcSurveyBlocked} onClick={openPcSurvey}>{['customers','chart','records'].includes(activeNav)?'PC에서 설문 작성':'새 상담 설문 작성'}</button>}
            {customerPortalApi && <button type="button" disabled={directIntakeDisabled} onClick={startDirectIntake}>{intakeStarting ? '상담 화면 준비 중…' : canStartStandby ? '개별 설문 준비' : '고객 직접 작성 시작'}</button>}
            {surveyReady&&<button type="button" onClick={openAllCustomerSurveys}>설문</button>}
          </div>}
          {activeNav === 'today' && pcNavigation && appointmentApi && <PcDailyWorkPage key={JSON.stringify([actor?.id, actor?.storeId, actor?.authGrantId, role])}
            actor={actor} active={workspaceActive && storageReady} appointmentApi={appointmentApi} cashLedgerApi={role === 'director' ? cashLedgerApi : null}
            customers={customers} visits={visits} careRecords={careRecords} chartSessions={chartSessions} salesLedgerEntries={salesLedgerEntries}
            initialDate={workflowDate} onDateChange={setWorkflowDate} onNavigate={openCustomerWorkflow} onAppointment={openAppointmentWorkflow} onCalendar={date => changeNav('appointments', () => { setWorkflowDate(date); setAppointmentTarget({ action: 'view', date, key: Date.now() }); })} />}
          {activeNav === 'receipts' && pcNavigation && cashLedgerApi && role === 'director' && <CashLedgerPage
            key={JSON.stringify([actor?.id, actor?.storeId, actor?.authGrantId])} api={cashLedgerApi} actor={actor} customers={customers} visits={visits}
            salesLedgerEntries={salesLedgerEntries} storeName={displaySettings?.storeName ?? ''} programs={programs}
            signatureApi={customerSignatureApi} renderWallet={renderWallet} walletRequest={walletRequest} visitGroups={visitGroups}
            onOpenSignatures={customerSignatureApi ? (customer, visitId, snapshot, initialTab) => openCustomerSignatures(customer, visitId, "ledger_ack", snapshot, initialTab) : null}
            initialCustomerId={selectedCustomer?.id} initialVisitId={selectedVisitId} active={workspaceActive && storageReady}
            onDirtyChange={setReceiptsDirty} onNavigate={openCustomerWorkflow} onCustomerChange={(customerId, context = null) => {
              const customer = customers.find(row => row.id === customerId && row.storeId === actor?.storeId && !row.deletedAt && !isCustomerListArchived(row));
              if (!customer || !workspaceActive) return false;
              if (customer.id !== selectedCustomer?.id) { setSelectedCustomer(customer); setSelectedVisitId(null); onSelectedCustomerChange?.(customer.id); }
              if (context) {
                const visit = visits.find(row => row.id === context.visitId && row.customerId === customer.id && row.storeId === actor.storeId && !row.deletedAt);
                setSelectedVisitId(visit?.id ?? null);
              }
              return true;
            }} />}
          {activeNav === 'receipts' && tabletLedger && <TabletCustomerLedger
            key={JSON.stringify([signatureScope, tabletLedgerTarget?.scope === signatureScope ? tabletLedgerTarget.customer.id : null])}
            api={tabletLedgerApi} actor={actor} programs={programs} active={workspaceActive && storageReady}
            connected={pairedHubStatus?.networkConnected === true} onDirtyChange={setReceiptsDirty} onPendingChange={setTabletLedgerPending}
            initialCustomer={tabletLedgerTarget?.scope === signatureScope ? tabletLedgerTarget.customer : null} />}
          {!LOCAL_DISTRIBUTION && activeNav === "store-guide" && APP_EDITION === "store" && isStoreManagerActor(actor) && <StoreTrialGuide
            key={JSON.stringify([pairedHubStatus?.realmId, currentDeviceId, actor.storeId, actor.id, pairedHubStatus?.benefitSessionGeneration])}
            api={storeTrialApi} subscriptionApi={deviceKind === "desktop_client" ? storeSubscriptionApi : null} paymentMethodRegistrationAdapter={deviceKind === "desktop_client" ? paymentMethodRegistrationAdapter : null}
            openSubscriptionSite={deviceKind === "desktop_client" ? openSubscriptionSite : null} actor={actor} active={workspaceActive} onReturn={() => changeNav("chart")} />}
          {activeNav === "appointments" && canUsePage("appointments") && <AppointmentCalendar deviceKind={deviceKind} api={appointmentApi} actor={actor} role={role} customers={customers} programs={programs} staffMembers={staffMembers} ready={storageReady} fieldVisitActive={workspaceActive && storageReady} onDirtyChange={setAppointmentsDirty} widgetTarget={appointmentTarget} onWidgetHandled={() => setAppointmentTarget(null)} onCustomerWorkflow={openAppointmentWorkflow} initialDate={workflowDate} onDateChange={setWorkflowDate} saveCustomerBasic={workspaceActive && storageReady ? saveCustomerBasic : null} archivedCustomers={archivedCustomers} registrationScope={JSON.stringify([actor?.id, actor?.storeId, actor?.authGrantId, pairedHubStatus?.deviceId, pairedHubStatus?.attributionAuthGrantId, pairedHubStatus?.benefitSessionGeneration, workspaceActive])} />}
          {activeNav === "customers" && <div hidden={pcIntakeTarget?.scope===signatureScope}><CustomersPage exportRole={role} exportAllowed={workspaceActive && storageReady && isStaffManager(role)} allowRegisteredTests={pcNavigation && APP_EDITION === "store" && ["director", "hq"].includes(role) && workspaceActive && storageReady} importAllowed={pcNavigation && APP_EDITION === "store" && role === "director" && workspaceActive && storageReady} pcMenus={pcNavigation} sajuTrialContext={!LOCAL_DISTRIBUTION && pcNavigation && APP_EDITION === "store" && role === "director" ? { actor, status:pairedHubStatus, directory:businessApi?.directory, active:workspaceActive && storageReady } : null} customers={customers} archivedCustomers={archivedCustomers} setTestCustomerListArchive={setTestCustomerListArchive} visits={visits} selectedCustomer={selectedCustomer} onSelect={selectCustomer} onOpenChart={openCustomerChart} onOpenRecords={openCustomerRecords} onOpenSurveys={intakeInboxApi&&surveyReady?openCustomerSurveys:null} onOpenBenefits={canUseFeature('ledger') ? openCustomerBenefits : null} onOpenLedger={unifiedLedger || tabletLedger ? customer => openCustomerWorkflow(customer, 'receipts', customer.id === selectedCustomer?.id ? selectedVisitId : null) : null} onNextAppointment={appointmentApi ? customer => openCustomerWorkflow(customer, "appointments") : null} onOpenIntake={openIntake} saveCustomerBasic={saveCustomerBasic} saveCustomerRegions={pcNavigation ? saveCustomerRegions : null} createTrialCustomer={createSyntheticSyncCustomer ? createTrialCustomer : null} customerWorkspaceSync={customerWorkspaceSync} canResolveWorkspaceConflict={canResolveWorkspaceConflict} canReviewAuthors={canReviewWorkspaceAuthors(role)} syncCustomerWorkspaces={syncCustomerWorkspaces} resolveCustomerWorkspaceConflict={resolveCustomerWorkspaceConflict} hubConfigured={deviceOperationsCenter?.hub?.configured} hubConnected={deviceOperationsCenter?.hub?.state === "online"}
            onOpenAllSurveys={pcNavigation && APP_EDITION === 'store' && intakeInboxApi && surveyReady ? openAllCustomerSurveys : null}
            surveyListAvailable={surveyReady}
            surveyCalendar={pcNavigation && APP_EDITION === 'store' && intakeInboxApi && surveyReady
              ? { api: intakeInboxApi, scope: surveyScope, onOpenDate: openSurveyCalendarDate } : null}
            directoryCommands={APP_EDITION === 'store' ? customerDirectoryCommands : []}
            visitGroupControl={visitGroupControl}
            requestApi={customerDataRequestApi} requestAvailable={pcNavigation && APP_EDITION === "store" && role === "director"} requestActive={workspaceActive && storageReady}
            retentionApi={customerRetentionApi}
            headquartersRequestApi={customerHeadquartersRequestApi}
            headquartersRequestOwnerScope={JSON.stringify([actor?.id, actor?.storeId, pairedHubStatus?.realmId, pairedHubStatus?.deviceId])}
            paperApi={customerPaperApi} paperAvailable={pcNavigation && APP_EDITION === "store"}
            onOpenSignatures={customerSignatureApi && pcNavigation ? openCustomerSignatures : null}
            paperEnabled={pcNavigation && workspaceActive && storageReady && actor?.authenticated === true && ["director", "therapist"].includes(role)}
            paperScope={JSON.stringify([actor?.id, actor?.storeId, actor?.authGrantId, pairedHubStatus?.deviceId, pairedHubStatus?.attributionAuthGrantId, pairedHubStatus?.benefitSessionGeneration])}
            storeId={actor?.storeId} registrationScope={JSON.stringify([actor?.id, actor?.storeId, actor?.authGrantId, pairedHubStatus?.deviceId, pairedHubStatus?.attributionAuthGrantId, pairedHubStatus?.benefitSessionGeneration])} storeName={displaySettings?.storeName ?? ""} onPaperDirtyChange={setCustomerPaperDirty} /></div>}
          {activeNav === "chart" && selectedCustomer && <ChartWorkspace focusVisit={visitChartFocus?.scope === signatureScope && visitChartFocus.customerId === selectedCustomer.id && visitChartFocus.visitId === activeVisit?.id ? visitChartFocus : null} surveyApi={pcNavigation?intakeInboxApi:null} surveyActive={surveyReady} surveyScope={surveyScope} onSurveyLocked={lockedPublicPages.includes('surveys') ? () => openPublicFeatureNotice('surveys') : null} chartPrintActive={chartPrintReady} chartPrintScope={surveyScope} storeName={displaySettings?.storeName??''} pcCompact={pcChartLayout} customerPicker={pcChartLayout ? pcCustomerContext ? <span className="pc-chart-context-label">차팅</span> : <><CustomerQuickSwitch compact customers={customers} customer={selectedCustomer} onSelect={selectCustomer} />{workflowMenu(selectedCustomer, activeVisit?.id)}</> : null} customerUseControls={customerUseControls} actor={actor} origin={String(deviceKind).startsWith("android") || pairedHubStatus?.platform === "android" ? "mobile" : "pc"} notebook={chartNotebook} chartSessions={chartSessions} visits={visits} customerSyncRow={chartSyncRow} syncConnected={pairedHubStatus?.networkConnected} syncActivity={syncActivity} editSessions={editSessions} customer={selectedCustomer} visitId={activeVisit?.id ?? null} programs={programs} role={role} chartLayout={displaySettings.chartLayout} setChartLayout={(chartLayout) => updateDisplaySettings((current) => ({ ...current, chartLayout }))} voice={voice} notify={notify} chartSession={chartSession} onSaveChartSession={(draft) => saveChartSession(selectedCustomer.id, draft)} onSaveProgramProposal={(input) => saveSalesProposal?.(input, actor)} onDirtyChange={setChartDirty} onPrepareExitChange={registerChartExit} onNavigationSaveChange={pcNavigation ? registerChartNavigationSave : null} />}
          {activeNav === "records" && (selectedCustomer || !pcNavigation) && <RecordsPage supportingAuthors={supportingAuthors} customerUseControls={customerUseControls} editSessions={editSessions} customer={selectedCustomer} visits={visits} intakes={intakes} chartSessions={chartSessions} chartSessionByVisitId={chartSessionByVisitId} careRecords={careRecords} careRecordByVisitId={careRecordByVisitId} careEpisodes={careEpisodes} careEpisodeEvents={careEpisodeEvents} returnCheckIns={returnCheckIns} sharedNotes={sharedNotes} sharedNoteEvents={sharedNoteEvents} careEpisodeById={careEpisodeById} episodesByCustomerId={episodesByCustomerId} episodeEventsByEpisodeId={episodeEventsByEpisodeId} returnCheckInByVisitId={returnCheckInByVisitId} sharedNotesByCustomerId={sharedNotesByCustomerId} sharedNoteEventsByNoteId={sharedNoteEventsByNoteId} programs={programs} upsertCareRecord={upsertCareRecord} completeCareRecord={completeCareRecord} completeCareEpisode={completeCareEpisode} mutateSharedNote={mutateSharedNote} returnActor={actor} actor={actor} staffMembers={staffMembers} historyLayout={displaySettings.historyLayout} setHistoryLayout={(historyLayout) => updateDisplaySettings((current) => ({ ...current, historyLayout }))} notify={notify} initialVisitId={selectedVisitId} onSelectedVisitChange={setSelectedVisitId} onDirtyChange={setRecordsDirty} onStartIntake={openIntake} onOpenChart={openVisitChart} storageReady={storageReady} storageError={storageError} pendingSync={pendingSync} />}
          {activeNav === "benefits" && canUsePage("benefits") && (customerPortalApi && role === 'director'
            ? <MobileCustomerPortal key={signatureScope} api={customerPortalApi} customers={customers} storeId={actor?.storeId} customerId={selectedCustomer?.id}
                active={workspaceActive && storageReady} onPrepared={onCustomerPortalPrepared} renderWallet={renderWallet} /> : renderWallet())}
          {activeNav === "programs" && <ProgramsPage designContext={pcNavigation ? { actor, active: workspaceActive && storageReady, storeName: displaySettings?.storeName ?? "", scopeKey: JSON.stringify([pairedHubStatus?.realmId, currentDeviceId]), directory: businessApi?.directory } : null} onPrepareExitChange={registerProgramExit} bundleApi={pcNavigation ? bundleApi : null} customers={customers} programs={programs} exportStoreId={actor?.storeId ?? displaySettings?.storeId ?? programs[0]?.storeId} careRecords={careRecords} salesProposals={salesProposals} salesLedgerEntries={salesLedgerEntries} benefitAccounts={benefitAccounts} benefitLedgerEntries={benefitLedgerEntries} saveProgram={saveProgram} deleteProgram={deleteProgram} role={role} pairedProgramSync={pairedProgramSync} programSyncConflicts={programSyncConflicts} resolveProgramSyncConflict={resolveProgramSyncConflict} reviewSessionKey={JSON.stringify([pairedHubStatus?.realmId, pairedHubStatus?.deviceId, actor?.id])} notify={notify} onDirtyChange={setProgramsDirty} />}
          {activeNav === "sales" && canUsePage("sales") && canAccessStaffPage("sales", role) && (localOperation
            ? <div className="workspace-page"><section className="settings-card"><div className="settings-card-heading"><LockKey size={23} /><div><h2>전체 매출은 PC에서 확인해주세요</h2><p>이 기기에 있는 일부 기록으로 매장 전체 통계를 표시하지 않습니다.</p></div></div><p>고객별 이용 혜택·내부 판매 기록과 관리 프로그램 업무는 계속할 수 있습니다.</p><button type="button" className="secondary-button" onClick={() => changeNav("benefits")}>고객 이용 혜택 보기</button></section></div>
            : <SalesPage archivedCustomers={archivedCustomers} customerUseControls={customerUseControls} customerStatisticsAvailable={pcNavigation} customers={customers} visits={visits} careRecords={careRecords} benefitAccounts={benefitAccounts} benefitLedgerEntries={benefitLedgerEntries} salesProposals={salesProposals} salesLedgerEntries={salesLedgerEntries} programs={programs} settings={displaySettings} staffMembers={staffMembers} storeId={actor?.storeId ?? displaySettings?.storeId} presentationSettings={storePresentation} analysisApi={storeAnalysisApi} storeAnalysisRequired={storeAnalysisRequired} actor={actor} />)}
          {!LOCAL_DISTRIBUTION && activeNav === "market" && canAccessStaffPage("market", role) && (storageReady
            ? <BusinessSurface active={workspaceActive && storageReady} onPrepareExitChange={registerBusinessExit} enabled={pcNavigation && !!businessApi} compactNavigation={pcNavigation} sidebarNavigation={headquartersNavigation} api={businessApi} actor={actor} programs={programs} onDirtyChange={setMarketDirty} onSectionChange={setBusinessSection} noticeEntryRequest={noticeEntryRequest?.scope === noticeEntryScope ? noticeEntryRequest : null} onNoticeEntryConsumed={consumeNoticeEntry}><MarketInsightsPage role={role} actor={actor} loadMarketInsightCenter={loadMarketInsightCenter} previewMarketInsightImport={previewMarketInsightImport} importMarketInsightPackage={importMarketInsightPackage} setMarketInsightAlertDecision={setMarketInsightAlertDecision} updateMarketInsightReportLink={updateMarketInsightReportLink} getMarketInsightAlertHistory={getMarketInsightAlertHistory} refreshMarketInsightSchedule={refreshMarketInsightSchedule} getMarketInsightCodexReference={getMarketInsightCodexReference} platform="browser" notify={notify} onDirtyChange={setMarketDirty} /></BusinessSurface>
            : <div className="workspace-page"><PageHeader eyebrow="MARKET INSIGHTS" title="시장 인사이트 준비 중" description={storageError ? "로컬 저장소를 열 수 없어 시장 인사이트를 불러오지 못했습니다." : "로컬 저장소 연결을 준비하고 있습니다."} /></div>)}
          {activeNav === "settings" && <SettingsPage accountClosureDisabled={!workspaceActive || !storageReady || closeRequestDirty || identityRecoveryDirty || voice?.recording === true} tossConnectionApi={workspaceActive ? tossConnectionApi : null} prepareAndroidTrialUpdate={prepareAndroidTrialUpdate} androidTrialInstallation={androidTrialInstallation} employeeDocumentsApi={employeeDocumentsApi} archiveApi={archiveApi} appointmentApi={appointmentApi} lanPairedHubAction={lanPairedHubAction} recoverPairedAccount={recoverPairedAccount} voice={voice} role={role} actor={actor} settings={displaySettings} setSettings={updateDisplaySettings} saveReturnBenefitSettings={saveReturnBenefitSettings} notify={notify} onDirtyChange={setSettingsDirty} deviceOperationsCenter={deviceOperationsCenter ?? deviceSyncSummary} deviceOperationsReady={storageReady} deviceOperationsError={storageError} cloudConnection={cloudConnection} pairedHubStatus={pairedHubStatus} syncActivity={syncActivity} onCheckConnection={onCheckConnection} syncSessionKey={syncSessionKey} disconnectPairedHub={disconnectPairedHub} createCloudDeviceInvite={createCloudDeviceInvite} configureSyntheticLocalHub={configureSyntheticLocalHub} loadDeviceOperationsCenter={loadDeviceOperationsCenter} retryDeviceSync={retryDeviceSync} staffMembers={staffMembers} createStaffMember={createStaffMember} loadHeadquartersSetup={loadHeadquartersSetup} createHeadquarters={createHeadquarters} updateStaffMember={updateStaffMember} resetStaffPin={resetStaffPin} currentDeviceId={currentDeviceId} deviceKind={deviceKind} />}
        </Suspense>
      </section>

      {closeRequestOpen && closeRequestApi && <CloseRequestPanel key={`${actor?.id}:${actor?.storeId}`} api={closeRequestApi} active={workspaceActive}
        onClose={() => setCloseRequestOpen(false)} onDirtyChange={setCloseRequestDirty} />}
      {pcNavigation&&activeNav==='chart'&&!selectedCustomer&&<button type="button" disabled={!chartPrintReady} onClick={()=>{if(blankCurrent.current.active)setBlankPaper({scope:blankScope,customer:{},record:null,visits:[],programs:[],storeName:'',blank:true});}}>빈 A4 차팅 양식</button>}
      {feedbackOpen&&serviceFeedbackApi&&canUseFeature('service-feedback')&&<ServiceFeedbackWorkspace api={serviceFeedbackApi} active={feedbackReady} scopeKey={surveyScope} ownerKey={feedbackOwnerKey} programs={programs}
        onClose={()=>setFeedbackOpen(false)} onDirtyChange={setFeedbackDirty} onPrepareExitChange={registerFeedbackExit}/>}
      {blankPaper&&<ChartRecordPrintPreview snapshot={blankPaper} active={chartPrintReady} isCurrent={()=>blankCurrent.current.active&&blankCurrent.current.scope===blankPaper.scope} onClose={()=>setBlankPaper(null)}/>}
      {surveyViewer.content}
      {historyCustomer && <CustomerVisitHistoryDialog customer={historyCustomer} visits={visits} canChart={pageAvailable('chart')} canLedger={pageAvailable('receipts')}
        onClose={() => setVisitHistory(null)} onOpen={(page, visit) => {
          openCustomerWorkflow(historyCustomer, page, visit?.id, { workDate: visit?.date }, () => {
            if (page === 'chart' && visit) setVisitChartFocus({ visitId: visit.id, customerId: historyCustomer.id, scope: signatureScope });
            setVisitHistory(null);
          });
        }} />}
      {intakeInboxOpen && intakeInboxApi && surveyReady && <CustomerSelfIntakeInbox separateViewer={pcNavigation} onOpenViewer={surveyViewer.open} viewerError={surveyViewer.error} viewerScope={surveyScope} key={JSON.stringify([signatureScope,intakeInboxCustomerId,intakeInboxDate])} api={intakeInboxApi} customers={customers} visits={visits} storeId={actor?.storeId} storeName={displaySettings?.storeName} customerId={intakeInboxCustomerId} initialDate={intakeInboxDate}
        onStartSurvey={pcSurveyAvailable&&!pcSurveyBlocked?()=>{setIntakeInboxOpen(false);openPcSurvey();}:null} onOpenChart={customer=>openCustomerWorkflow(customer,'chart',null,{},()=>setIntakeInboxOpen(false))} canManageRelay={role==='director'}
        onConsultationReady={pcNavigation ? ({customer,visit})=>setSurveyConsultation({scope:surveyScope,customerId:customer.id,visitId:visit.id}) : undefined}
        active={surveyReady} onClose={() => setIntakeInboxOpen(false)} />}

      {customerSignatureApi && signatureTarget?.scope === signatureScope && customers.some(row => row.id === signatureTarget.customerId) && <CustomerSignatureWorkspace
        key={`${signatureScope}:${signatureTarget.customerId}`} active={workspaceActive && storageReady} api={customerSignatureApi}
        customer={customers.find(row => row.id === signatureTarget.customerId)} storeName={displaySettings?.storeName ?? ''}
        entries={benefitSync?.views?.[signatureTarget.customerId]?.entries ?? benefitLedgerEntries}
        accounts={benefitSync?.views?.[signatureTarget.customerId]?.accounts ?? benefitAccounts}
        visitId={signatureTarget.visitId} initialKind={signatureTarget.initialKind} ledgerSnapshot={signatureTarget.ledgerSnapshot} initialTab={signatureTarget.initialTab} onDirtyChange={setSignatureDirty}
        onClose={() => { setSignatureTarget(null); setSignatureDirty(false); }} />}
      {toast && <div className="toast" role="status"><CheckCircle size={20} weight="fill" />{toast}</div>}
    </main>
  );
}

function WorkspacePageFallback({ label = "화면" }) {
  return (
    <div className="workspace-page" aria-busy="true">
      <header className="page-header compact-page-header" role="status" aria-live="polite">
        <div className="page-heading-copy"><span className="eyebrow">WORKSPACE</span><h1>{label} 불러오는 중</h1></div>
      </header>
    </div>
  );
}

function BusinessSurface({ enabled, children, ...props }) {
  return enabled ? <BusinessWorkspace {...props}>{children}</BusinessWorkspace> : children;
}

function PageHeader({ eyebrow, title, description, actions }) {
  return <header className={`page-header compact-page-header${actions ? "" : " semantic-only"}`}><div className="page-heading-copy"><span className="eyebrow">{eyebrow}</span><h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="page-actions">{actions}</div>}</header>;
}

function CustomerVisitHistoryDialog({ customer, visits, canChart, canLedger, onOpen, onClose }) {
  const history = visits.filter(visit => visit.customerId === customer.id && visit.storeId === customer.storeId && !visit.deletedAt)
    .sort((left, right) => String(right.date ?? '').localeCompare(String(left.date ?? '')));
  return <ChartUtilityDialog title={`${customer.name} 방문 이력`} onClose={onClose}>
    {history.length ? <ul className="customer-visit-shortcuts">{history.map(visit => <li key={visit.id}>
      <strong>{normalizeStaffWorkDate(visit.date) ?? '방문일 확인 필요'}{visit.title && <small>{visit.title}</small>}</strong>
      <div className="chart-utility-actions">
        {canChart && <button type="button" className="secondary-button" onClick={() => onOpen('chart', visit)}>차팅 열기</button>}
        {canLedger && <button type="button" className="secondary-button" onClick={() => onOpen('receipts', visit)}>장부 열기</button>}
      </div>
    </li>)}</ul> : <p>방문 기록이 없습니다.</p>}
    <button type="button" className="secondary-button" onClick={() => onOpen('records')}>전체 고객 이력</button>
  </ChartUtilityDialog>;
}

function CustomerSummarySurface({ popup, onClose, children }) {
  return popup ? <ChartUtilityDialog title="선택한 고객" onClose={onClose}>{children}</ChartUtilityDialog> : children;
}

export function CustomersPage({ exportRole = null, exportAllowed = false, onOpenSignatures = null, allowRegisteredTests = false, importAllowed = false, pcMenus = false, sajuTrialContext = null, customers, archivedCustomers = [], setTestCustomerListArchive, visits, selectedCustomer, onSelect, onOpenChart, onOpenRecords, onOpenSurveys = null, onOpenBenefits, onOpenLedger = null, onNextAppointment = null, onOpenIntake, saveCustomerBasic, saveCustomerRegions = null, createTrialCustomer, customerWorkspaceSync, canResolveWorkspaceConflict, canReviewAuthors = false, syncCustomerWorkspaces, resolveCustomerWorkspaceConflict, hubConfigured, hubConnected, paperApi = null, paperAvailable = false, paperEnabled = false, paperScope = "", storeId, registrationScope = "", storeName, onPaperDirtyChange, requestApi = null, requestAvailable = false, requestActive = false, retentionApi = null, headquartersRequestApi = null, headquartersRequestOwnerScope = "",
  onOpenAllSurveys = null, surveyListAvailable = false, surveyCalendar = null, directoryCommands = [], visitGroupControl = null }) {
  const searchInput = useRef(null), registrationOpen = useRef(null), directoryRef = useRef(null);
  const registerOpen = useCallback(open => { registrationOpen.current = open; }, []);
  const [creatingTrial, setCreatingTrial] = useState(false);
  const [trialError, setTrialError] = useState("");
  const createTrial = async () => {
    if (creatingTrial) return;
    setCreatingTrial(true); setTrialError("");
    try { await createTrialCustomer(); }
    catch (error) { setTrialError(error?.message ?? "시험 고객을 만들지 못했습니다."); }
    finally { setCreatingTrial(false); }
  };
  const [query, setQuery] = useState("");
  const rows = useMemo(() => buildCustomerListRows(customers, visits), [customers, visits]);
  const [sort, setSort] = useState("recent");
  const [visitDate, setVisitDate] = useState('');
  const [testViewScope, setTestViewScope] = useState(null);
  const [paperDirty, setPaperDirty] = useState(false);
  const [basicDirty, setBasicDirty] = useState(false);
  const [registeredSelection, setRegisteredSelection] = useState(null);
  const [registrationNext, setRegistrationNext] = useState(null);
  const [summaryTarget, setSummaryTarget] = useState(null);
  const customerSummaryRef = useRef(null);
  const registrationSelectionScope = JSON.stringify([storeId, registrationScope]);
  const [importOpen, setImportOpen] = useState(false), [importDirty, setImportDirty] = useState(false);
  const [regionDirty, setRegionDirty] = useState(false);
  const [requestDirty, setRequestDirty] = useState(false);
  const [deleteDirty, setDeleteDirty] = useState(false), [deleteTarget, setDeleteTarget] = useState(null);
  const customerMenu = useContextActions();
  const [retentionDirty, setRetentionDirty] = useState(false);
  const [headquartersRequestDirty, setHeadquartersRequestDirty] = useState(false);
  const customerPageDirty = paperDirty || basicDirty || importDirty || regionDirty || requestDirty || deleteDirty || retentionDirty || headquartersRequestDirty;
  const group = testViewScope === registrationSelectionScope ? 'test' : 'regular';
  const testCount = rows.filter(row => row.isTestCustomer).length;
  const filtered = useMemo(() => sortCustomerListRows(filterCustomerListRows(rows, query, { group, visitDate }), sort), [rows, query, sort, group, visitDate]);
  const selectedRow = rows.find((customer) => customer.id === selectedCustomer?.id) ?? null;
  const selectedInResults = filtered.includes(selectedRow);
  const showSummary = Boolean(selectedRow && (selectedInResults || customerPageDirty));
  const openSummary = customer => setSummaryTarget({ id: customer.id, scope: registrationSelectionScope });
  const summaryVisible = showSummary && (!pcMenus || (summaryTarget?.id === selectedRow.id && summaryTarget.scope === registrationSelectionScope));
  const closeSummary = () => {
    if (!customerPageDirty || window.confirm('저장하지 않은 고객 작업을 닫을까요?')) setSummaryTarget(null);
  };
  const actionCustomer = showSummary ? selectedRow : null;
  const openCustomerMoney = onOpenLedger ?? onOpenBenefits;
  const moneyLabel = onOpenLedger ? '장부' : '이용 혜택';
  const [customerFontPoints, setCustomerFontPoints] = useState(() => {
    try { const value = Number(localStorage.getItem('bc.pc.customers.fontPoints')); return [9, 10.5, 12, 13.5, 15, 16.5, 18].includes(value) ? value : 10.5; }
    catch { return 10.5; }
  });
  const changeCustomerFont = event => {
    const value = Number(event.target.value);
    setCustomerFontPoints(value);
    try { localStorage.setItem('bc.pc.customers.fontPoints', String(value)); } catch { /* Display preference remains usable for this page. */ }
  };
  const onBasicRegistered = (customer, linkedExisting = false) => {
    setRegisteredSelection({ customer, linkedExisting, scope: registrationSelectionScope, dirtyReported: null });
  };
  useEffect(() => {
    onPaperDirtyChange?.(customerPageDirty);
  }, [customerPageDirty, onPaperDirtyChange]);
  useEffect(() => () => onPaperDirtyChange?.(false), [onPaperDirtyChange]);
  useEffect(() => {
    if (!registeredSelection) return;
    if (registeredSelection.scope !== registrationSelectionScope) {
      setRegisteredSelection(null);
      return;
    }
    if (basicDirty) return;
    if (registeredSelection.dirtyReported !== customerPageDirty) {
      // Commit the dirty report above in the parent before using its latest
      // selection guard. Other customer drafts must still protect navigation.
      setRegisteredSelection({ ...registeredSelection, dirtyReported: customerPageDirty });
      return;
    }
    setRegisteredSelection(null);
    setQuery(registeredSelection.customer.name ?? "");
    setVisitDate('');
    setTestViewScope(null);
    if (onSelect(registeredSelection.customer) !== false && !registeredSelection.linkedExisting) {
      setRegistrationNext({ customerId: registeredSelection.customer.id, scope: registrationSelectionScope });
    }
  }, [basicDirty, customerPageDirty, onSelect, registeredSelection, registrationSelectionScope]);
  const selectDirectoryCustomer = (customer, focusSummary = false) => {
    if (onSelect(customer) === false) return;
    if (pcMenus) { openSummary(customer); return; }
    if (!focusSummary) return;
    requestAnimationFrame(() => {
      const summary = customerSummaryRef.current;
      if (!summary?.hidden && summary?.dataset.customerId === customer.id) summary.focus();
    });
  };
  const hasFilters = Boolean(query.trim() || visitDate);
  const searchControls = <div className="customer-directory-controls">
    <div className="customer-directory-views" role="group" aria-label="고객 목록 종류">
      <button type="button" aria-pressed={group === 'regular'} onClick={() => setTestViewScope(null)}>일반 고객 <span>{rows.length - testCount}</span></button>
      <button type="button" aria-pressed={group === 'test'} onClick={() => setTestViewScope(registrationSelectionScope)}>검수 고객 <span>{testCount}</span></button>
    </div>
    <div className="customer-directory-filters" role="search" aria-label="고객 찾기">
      <label className="search-field"><MagnifyingGlass size={20} aria-hidden="true" /><input ref={searchInput} aria-label="고객 이름 또는 연락처 검색"
        value={query} onChange={event => setQuery(event.target.value)} placeholder="이름 또는 전화번호 검색" /></label>
      <label className="customer-sort">정렬 <select aria-label="고객 정렬" value={sort} onChange={event => setSort(event.target.value)}>
        {customerListSortOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></label>
      <div className="customer-directory-date">
        <label>방문 날짜 <input type="date" value={visitDate} onChange={event => setVisitDate(event.target.value)} /></label>
        {visitDate && <button type="button" className="quiet-button" onClick={() => setVisitDate('')}>날짜 지우기</button>}
      </div>
      <span className="customer-result-count" role="status">{hasFilters ? `${filtered.length}명 검색됨` : `${filtered.length}명`}</span>
    </div>
  </div>;
  const listLabel = group === 'test' ? '검수 고객' : '일반 고객';
  const sortLabel = customerListSortOptions.find(option => option.value === sort)?.label;
  const listTools = <>
    <WorkbookExportButton allowed={exportAllowed && isStaffManager(exportRole)} disabled={customerPageDirty || !filtered.length}
      scopeKey={JSON.stringify([registrationScope, storeId, exportRole, group, query, visitDate, sort, filtered.map(row => row.id)])}
      label="고객 기본·이용내역 Excel 내려받기"
      build={() => customerWorkbook({ customers: filtered, visits, role: exportRole, storeId,
        scope: [listLabel, query.trim() && `검색 ${query.trim()}`, visitDate && `방문 ${visitDate}`, sortLabel].filter(Boolean).join(' · ') })} />
    <div className="customer-secondary-tools">
      {requestAvailable && <CustomerDeletionHistory key={registrationScope} api={requestApi} active={requestActive} requestScope={registrationScope} />}
      {!LOCAL_DISTRIBUTION && pcMenus && sajuTrialContext && <SajuTrialNativeEntry {...sajuTrialContext} />}
      {customerWorkspaceSync && <CustomerWorkspaceSyncPanel customers={[...customers, ...archivedCustomers]} status={customerWorkspaceSync} hubConfigured={hubConfigured} connected={hubConnected} onSync={syncCustomerWorkspaces} onResolve={resolveCustomerWorkspaceConflict} canResolve={canResolveWorkspaceConflict} canReviewAuthors={canReviewAuthors} />}
      <CustomerArchivePanel allowRegisteredTests={allowRegisteredTests} customers={customers} archivedCustomers={archivedCustomers} onChange={setTestCustomerListArchive} onCreateTest={createTrialCustomer ? createTrial : null} creatingTest={creatingTrial}
        onDeleteCustomer={requestAvailable && requestActive && !customerPageDirty ? setDeleteTarget : null} />
    </div>
  </>;
  return (
    <CustomerPaperWorkspace key={paperScope} api={paperApi} active={paperAvailable && paperEnabled} storeId={storeId} storeName={storeName} onDirtyChange={setPaperDirty}>{paper => (
    <div ref={directoryRef} className="workspace-page customers-page customer-directory-page" style={pcMenus ? { '--customer-reading-size': `${customerFontPoints}pt` } : undefined}>
      {pcMenus && <header className="customer-command-strip customer-directory-header">
        <div className="customer-directory-title"><h1>고객 목록</h1></div>
        <div className="customer-directory-actions" role="group" aria-label="고객 목록 업무">
          {saveCustomerBasic && <button type="button" className="primary-button" title="신규 고객 등록 (Ctrl+N)" onClick={() => registrationOpen.current?.()}>신규 등록</button>}
          {onOpenAllSurveys && <button type="button" className="secondary-button" disabled={!surveyListAvailable} onClick={onOpenAllSurveys}>전체 설문</button>}
        </div>
        <details className="customer-directory-tools">
          <summary>목록 더보기</summary>
          <div className="customer-directory-tools-body">
            <WorkspaceMenuBar label="고객 관리 메뉴" shortcutScopeRef={directoryRef} groups={[
          { label: '파일', items: [
            ...(saveCustomerBasic ? [{ label: '고객 기본정보 등록', shortcut: 'Ctrl+N', run: () => registrationOpen.current?.() }] : []),
            ...(importAllowed && saveCustomerBasic ? [{ label: '고객 명단 가져오기 (CSV)', run: () => setImportOpen(true) }] : []),
            ...(onOpenIntake ? [{ label: '관리사 문진 시작', run: onOpenIntake }] : []),
            ...(paperAvailable ? [{ label: paper.mode === 'blank' ? '빈 종이 양식 준비' : '선택 고객 종이 양식 준비',
              disabled: !paper.enabled || paper.busy || (paper.mode !== 'blank' && !actionCustomer),
              run: () => paper.prepare(paper.mode === 'blank' ? undefined : actionCustomer) }] : []),
            ...directoryCommands,
          ] },
          { label: '찾기', items: [{ label: '이름·연락처 찾기', shortcut: 'Ctrl+F', allowInInput: true, run: () => { searchInput.current?.focus(); searchInput.current?.select(); } },
            { label: '검색 초기화', run: () => { setQuery(''); setVisitDate(''); } }] },
          { label: '보기', items: [
            { label: '선택 고객 차트', disabled: !actionCustomer || customerPageDirty, run: () => onOpenChart(actionCustomer) },
            { label: '선택 고객 이력', disabled: !actionCustomer || customerPageDirty, run: () => onOpenRecords(actionCustomer) },
            ...(openCustomerMoney ? [{ label: onOpenLedger ? '선택 고객 장부' : '선택 고객 판매·혜택', disabled: !actionCustomer || customerPageDirty, run: () => openCustomerMoney(actionCustomer) }] : []),
            ...(onNextAppointment ? [{ label: '다음 예약 작성', disabled: !actionCustomer || customerPageDirty, run: () => onNextAppointment(actionCustomer) }] : []),
            { label: '이름순 정렬', run: () => setSort('name') },
            { label: '최근 방문순 정렬', run: () => setSort('recent') },
          ] },
            ]} />
            <label className="customer-font-size">목록·요약 글씨 크기 <select aria-label="고객 화면 글씨 크기" value={customerFontPoints} onChange={changeCustomerFont}>
              {[9, 10.5, 12, 13.5, 15, 16.5, 18].map(value => <option key={value} value={value}>{value} pt</option>)}
            </select></label>
            {listTools}
          </div>
        </details>
      </header>}
      {importOpen && <CustomerImportDialog storeId={storeId} registrationScope={`${registrationScope}:${importAllowed}`} customers={customers} archivedCustomers={archivedCustomers} saveCustomerBasic={importAllowed ? saveCustomerBasic : null} onClose={() => setImportOpen(false)} onDirtyChange={setImportDirty} onImported={() => { setQuery(''); setVisitDate(''); setTestViewScope(null); }} />}
      {pcMenus && <CustomerBasicRegistration triggerHidden onOpenReady={registerOpen} returnFocusRef={searchInput} storeId={storeId} registrationScope={registrationScope} customers={customers} archivedCustomers={archivedCustomers} saveCustomerBasic={saveCustomerBasic} onRegistered={onBasicRegistered} onSelectCustomer={onSelect} onDirtyChange={setBasicDirty} disabled={!saveCustomerBasic}
        surveyApi={surveyCalendar?.api} onLinkedExisting={customer => onBasicRegistered(customer, true)} />}
      {!pcMenus && <PageHeader eyebrow="CUSTOMERS" title="고객 관리" description="관리사 문진과 재방문 고객의 기록을 한곳에서 확인합니다." actions={<><CustomerBasicRegistration storeId={storeId} registrationScope={registrationScope} customers={customers} archivedCustomers={archivedCustomers} saveCustomerBasic={saveCustomerBasic} onRegistered={onBasicRegistered} onSelectCustomer={onSelect} onDirtyChange={setBasicDirty} disabled={!saveCustomerBasic} /><button className="primary-button compact" type="button" onClick={onOpenIntake}><DeviceTablet size={19} /> 관리사 문진 시작</button>{paperAvailable && paper.mode === "blank" && <button ref={paper.entryButton} type="button" className="secondary-button" disabled={!paper.enabled || paper.busy} onClick={() => void paper.prepare()}>빈 종이 양식 준비</button>}</>} />}
      {paperAvailable && paper.notice}
      {trialError && <p className="trial-customer-error" role="alert">{trialError}</p>}
      {searchControls}
      {!pcMenus && <details className="customer-directory-tools"><summary>목록 더보기</summary><div className="customer-directory-tools-body">{listTools}</div></details>}
      {actionCustomer && registrationNext?.customerId === selectedRow.id && registrationNext.scope === registrationSelectionScope && <section className="customer-registration-next" aria-label="신규 고객 등록 후 이어가기">
        <div><strong>{selectedRow.name} 고객의 기본정보를 등록했습니다.</strong><p>다음 업무를 선택하세요. 방문과 예약은 아직 만들지 않았습니다.</p></div>
        <div className="customer-registration-next-actions">
          {onOpenIntake && <button type="button" className="primary-button" onClick={onOpenIntake}>지금 관리 시작</button>}
          {onNextAppointment && <button type="button" className="secondary-button" onClick={() => onNextAppointment(selectedRow)}>예약 잡기</button>}
          <button type="button" className="secondary-button" onClick={() => { setRegistrationNext(null); if (pcMenus) openSummary(selectedRow); else { customerSummaryRef.current?.scrollIntoView({ block: 'start' }); customerSummaryRef.current?.focus(); } }}>고객정보 보기</button>
        </div>
      </section>}
      {customerMenu.element}
      {deleteTarget && requestAvailable && <CustomerDeleteDialog key={`${deleteTarget.id}:${registrationScope}`} customer={deleteTarget} api={requestApi} active={requestActive} requestScope={registrationScope} onDirtyChange={setDeleteDirty} onClose={() => setDeleteTarget(null)} />}
      <div className={`customer-layout${!pcMenus && showSummary ? ' has-selection' : ''}${surveyCalendar ? ' has-survey-calendar' : ''}`}>
        <CustomerDirectoryTable rows={filtered} group={group} hasFilters={hasFilters} selectedId={selectedRow?.id} compact={Boolean(surveyCalendar)}
          onSelect={selectDirectoryCustomer}
          onContextMenu={pcMenus ? (event, customer) => customerMenu.open(event, customer.name || '고객', [
            { label: '고객 이력', disabled: customerPageDirty, run: () => onOpenRecords(customer) },
            { label: '상세 차팅', disabled: customerPageDirty, run: () => onOpenChart(customer) },
            ...(onOpenSurveys ? [{ label: '설문 보기', disabled: customerPageDirty, run: () => onOpenSurveys(customer) }] : []),
            ...(openCustomerMoney ? [{ label: moneyLabel, disabled: customerPageDirty, run: () => openCustomerMoney(customer) }] : []),
            ...(onNextAppointment ? [{ label: '예약 잡기', disabled: customerPageDirty, run: () => onNextAppointment(customer) }] : []),
            ...(requestAvailable ? [{ label: '고객 삭제…', danger: true, disabled: customerPageDirty || !requestActive, run: () => setDeleteTarget(customer) }] : []),
          ]) : undefined} />
        {surveyCalendar && <CustomerSurveyCalendar {...surveyCalendar} active />}
        {summaryVisible && <CustomerSummarySurface popup={pcMenus} onClose={closeSummary}><aside ref={customerSummaryRef} tabIndex={-1} data-customer-id={selectedRow.id}
          className="customer-summary-panel customer-directory-summary" aria-label="선택한 고객">
          <div className="customer-directory-profile">
            <span className="avatar" aria-hidden="true"><UserCircle size={36} weight="light" /></span>
            <div>
              <h2>{selectedRow.name || '이름 미입력'}</h2>
              <p>{selectedRow.ageDisplay} · {selectedRow.gender || '미입력'}</p>
              {selectedRow.isTestCustomer && <span className="customer-directory-test-label">검수 고객</span>}
              {!selectedInResults && <p>작성 중인 고객</p>}
            </div>
          </div>
          <dl>
            <div><dt>전화번호</dt><dd>{selectedRow.phoneDisplay}</dd></div>
            <div><dt>마지막 방문</dt><dd>{selectedRow.lastVisitDisplay}</dd></div>
            <div><dt>방문 횟수</dt><dd>{selectedRow.visitCount}회</dd></div>
            <div><dt>주요 고민</dt><dd>{selectedRow.concern || '미입력'}</dd></div>
          </dl>
          <div className="customer-summary-actions" role="group" aria-label="선택 고객 업무">
            <button className="primary-button" type="button" onClick={() => onOpenChart(selectedRow)}>상세 차팅 <ArrowRight size={18} aria-hidden="true" /></button>
            {openCustomerMoney && <button className="secondary-button" type="button" onClick={() => openCustomerMoney(selectedRow)}>{moneyLabel}</button>}
          </div>
          <details key={selectedRow.id} className="customer-directory-customer-tools">
            <summary>고객 더보기</summary>
            <div className="customer-directory-customer-tools-body">
              <button className="secondary-button" type="button" onClick={() => onOpenRecords(selectedRow)}>고객 이력</button>
              {onOpenSurveys && <button className="secondary-button" type="button" disabled={customerPageDirty} onClick={() => onOpenSurveys(selectedRow)}>설문 보기</button>}
              {onNextAppointment && <button className="secondary-button" type="button" onClick={() => onNextAppointment(selectedRow)}>다음 예약</button>}
              {onOpenSignatures && <button className="secondary-button" type="button" onClick={() => onOpenSignatures(selectedRow)}>동의·서명 내역</button>}
              {visitGroupControl}
              {pcMenus && <SajuReferencePanel key={`saju:${selectedRow.id}:${registrationScope}`} customer={selectedRow} />}
              {requestAvailable && <CustomerDataRequestPanel key={`request:${selectedRow.id}:${registrationScope}`} customer={selectedRow} api={requestApi} active={requestActive} requestScope={registrationScope} onDirtyChange={setRequestDirty} />}
              {retentionApi && requestAvailable && <CustomerRetentionLinkPanel key={`retention:${selectedRow.id}:${registrationScope}`} customerId={selectedRow.id} active={requestActive} refreshToken={visits}
                loadWorkspace={() => retentionApi.load({ customerId: selectedRow.id })} onSave={input => retentionApi.save({ ...input, customerId: selectedRow.id })}
                onReconcile={() => retentionApi.reconcile({ customerId: selectedRow.id })} onDirtyChange={setRetentionDirty} />}
              {!LOCAL_DISTRIBUTION && headquartersRequestApi && requestAvailable && <CustomerHeadquartersRequestPanel key={`${selectedRow.id}:${headquartersRequestOwnerScope}`} customerId={selectedRow.id} api={headquartersRequestApi} active={requestActive} requestScope={registrationScope} onDirtyChange={setHeadquartersRequestDirty} />}
              {paperAvailable && paper.mode === 'customer_basic' && <button ref={paper.entryButton} type="button" className="secondary-button" disabled={!paper.enabled || paper.busy} onClick={() => void paper.prepare(selectedRow)}>이 고객 종이 양식 준비</button>}
              {saveCustomerRegions && <CustomerRegionProfile key={`${selectedRow.id}:${registrationScope}`} customer={selectedRow} save={saveCustomerRegions} onDirtyChange={setRegionDirty} />}
              {requestAvailable && <button type="button" className="secondary-button danger" disabled={!requestActive || customerPageDirty} onClick={() => setDeleteTarget(selectedRow)}>고객 삭제…</button>}
            </div>
          </details>
        </aside></CustomerSummarySurface>}
      </div>
    </div>
    )}</CustomerPaperWorkspace>
  );
}

export function ProgramsPage({ programs, exportStoreId, bundleApi = null, designContext = null, onPrepareExitChange = null, customers = [], careRecords = [], salesProposals = [], salesLedgerEntries = [], benefitAccounts = [], benefitLedgerEntries = [], saveProgram, deleteProgram, role, pairedProgramSync = false, programSyncConflicts = [], resolveProgramSyncConflict = null, reviewSessionKey = "", notify, onDirtyChange }) {
  const [catalogView, setCatalogView] = useState("single");
  const [bundleDirty, setBundleDirty] = useState(false);
  const [designOpen, setDesignOpen] = useState(false), [designDirty, setDesignDirty] = useState(false);
  const designExit = useRef(null);
  const registerDesignExit = useCallback(prepare => { designExit.current = prepare; }, []);
  const [filter, setFilter] = useState("전체");
  const [editor, setEditor] = useState(null);
  const [editorBaseline, setEditorBaseline] = useState(null);
  const [saving, setSaving] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const canManage = isStaffManager(role);
  const categories = ["전체", "체형", "얼굴", "악관절", "피부"];
  const order = useProgramCatalogOrder(programs, exportStoreId, notify);
  const rowMenu = useContextActions();
  useEffect(() => { rowMenu.close(); order.dragging.current = null; }, [role, exportStoreId, reviewSessionKey]);
  const visible = filter === "전체" ? order.ordered : order.ordered.filter((program) => program.category === filter);
  const editorDirty = isProgramEditorDirty(editor, editorBaseline);
  const openEditor = (program) => {
    if (!canManage) return;
    const next = { ...program, tags: [...(program.tags ?? [])], synthetic: program.synthetic === true };
    setEditor(next);
    setEditorBaseline({ ...next, tags: [...next.tags] });
  };
  const openNew = () => openEditor({ id: null, name: "", category: "체형", duration: 60, price: 80000, sessions: 8, description: "", tags: [], active: true, synthetic: false });
  const closeEditor = ({ force = false } = {}) => {
    if (!force && editorDirty && typeof window.confirm === "function" && !window.confirm("저장하지 않은 프로그램 변경이 있습니다. 편집을 닫을까요?")) return false;
    setEditor(null);
    setEditorBaseline(null);
    return true;
  };

  useEffect(() => {
    onDirtyChange?.(editorDirty || bundleDirty || designDirty);
  }, [editorDirty, bundleDirty, designDirty, onDirtyChange]);
  useExitDraftPreparation(onPrepareExitChange, async () => !editorDirty && !bundleDirty && (!designDirty || await designExit.current?.() === true));

  useEffect(() => {
    if (!editorDirty && !bundleDirty) return undefined;
    const guard = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [editorDirty, bundleDirty]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const commitProgram = async (program) => {
    if (!canManage || saving) return;
    setSaving(true);
    try {
      await saveProgram(program);
      closeEditor({ force: true });
      notify(program.id ? "프로그램 정보를 수정했습니다." : "새 프로그램을 추가했습니다.");
    } catch (error) {
      notify(error?.message ?? "프로그램 저장 중 오류가 발생했습니다.");
    } finally {
      setSaving(false);
    }
  };
  const remove = async (program) => {
    if (!canManage || saving) return;
    const usage = countProgramOperationalUsage(program.id, { careRecords, salesProposals, salesLedgerEntries, benefitAccounts, benefitLedgerEntries });
    const message = usage.total > 0
      ? `이 프로그램은 관리 ${usage.care}건·제안 ${usage.proposals}건·내부판매 ${usage.sales}건·혜택계정 ${usage.benefitAccounts}건·혜택내역 ${usage.benefitLedger}건에 연결되어 있습니다. 과거 기록은 유지하고 새 선택에서만 숨길까요?`
      : `‘${program.name}’ 프로그램을 목록에서 삭제할까요?`;
    if (typeof window.confirm === "function" && !window.confirm(message)) return;
    try {
      if (usage.total > 0) {
        await saveProgram({ ...program, active: false });
        notify("과거 기록은 유지하고 프로그램을 숨김 처리했습니다.");
      } else {
        const result = await deleteProgram(program.id);
        if (result?.active === false && !result?.deletedAt) {
          notify("혜택·결합상품에 연결된 프로그램이므로 기록을 유지하고 숨김 처리했습니다.");
        } else {
          notify("프로그램을 삭제했습니다.");
        }
      }
    } catch (error) {
      notify(error?.message ?? "프로그램 삭제 중 오류가 발생했습니다.");
    }
  };
  if (designOpen && designContext && canManage) return <div className="workspace-page programs-page"><StoreProgramDesign
    {...designContext} programs={order.ordered} bundleApi={bundleApi} edition="store" onDirtyChange={setDesignDirty}
    onPrepareExitChange={registerDesignExit} onClose={() => setDesignOpen(false)} /></div>;
  return (
    <div className="workspace-page programs-page">
      <div className="program-catalog-tools">
      <PageHeader eyebrow="PROGRAMS" title="관리 프로그램" description={canManage ? "분류·시간·가격·노출 내용을 직접 조정합니다." : "상담에 사용할 수 있는 프로그램을 열람합니다."} />
{catalogView === 'single' && <WorkbookExportButton allowed={canManage} disabled={saving || reviewBusy || !!editor || designContext?.active === false} scopeKey={JSON.stringify([exportStoreId,role,filter,reviewSessionKey,designContext?.actor?.authGrantId])} label="프로그램 Excel 내려받기" build={() => programWorkbook({programs:visible,role,storeId:exportStoreId,scope:`현재 프로그램 목록 · 분류 ${filter} · 숨김 상태 포함`})} />}{canManage && designContext && <button type="button" className="secondary-button" disabled={!!editor || bundleDirty || reviewBusy || !designContext.active} onClick={() => setDesignOpen(true)}>포스터·메뉴판 만들기</button>}
      {bundleApi && <div className="filter-tabs" aria-label="프로그램 종류"><button type="button" className={catalogView === "single" ? "active" : ""} aria-pressed={catalogView === "single"} disabled={bundleDirty} onClick={() => setCatalogView("single")}>단일 프로그램</button><button type="button" className={catalogView === "bundle" ? "active" : ""} aria-pressed={catalogView === "bundle"} disabled={!!editor} onClick={() => setCatalogView("bundle")}>결합상품</button></div>}</div>
      {bundleApi && catalogView === "bundle" && <ProgramBundlesPanel exportRole={role} api={bundleApi} programs={programs} customers={customers} benefitAccounts={benefitAccounts} storeId={exportStoreId} canManage={canManage} onDirtyChange={setBundleDirty} />}
      <div hidden={catalogView === "bundle"}>
      <ProgramSyncConflicts key={reviewSessionKey} conflicts={programSyncConflicts} programs={programs} canManage={canManage} onResolve={resolveProgramSyncConflict} editorOpen={Boolean(editor)} onBusyChange={setReviewBusy} />
      <div inert={reviewBusy ? true : undefined}>
      <details className="program-permission-note"><summary>목록 사용 안내</summary><p>{canManage ? "왼쪽 손잡이를 끌거나 오른쪽 메뉴에서 위·아래로 이동합니다. 표시 순서와 정렬은 이 PC의 매장별로 기억합니다. 이름·분류·시간·가격·노출은 수정 버튼에서 변경합니다." : "프로그램을 열람하고 정렬할 수 있습니다. 내용 변경은 매장관리자에게 요청해주세요."}{pairedProgramSync && " 내용 수정은 연결 기기에 반영되며 과거 관리기록의 시간·가격은 유지됩니다."}</p></details>
      <div className="program-toolbar"><div className="filter-tabs">{categories.map((category) => <button type="button" key={category} className={filter === category ? "active" : ""} onClick={() => setFilter(category)}>{category}</button>)}</div><span className="program-list-count">총 {visible.length}개</span><ProgramOrderControl order={order} disabled={saving || reviewBusy || !!editor} />{canManage ? <button className="primary-button compact" type="button" onClick={openNew}><Plus size={18} /> 프로그램 추가</button> : <span className="permission-chip staff"><LockKey size={16} /> 열람 전용</span>}</div>
      <div className="program-compact-list" role="list">{visible.map((program, index) => {
        const usage = countProgramOperationalUsage(program.id, { careRecords, salesProposals, salesLedgerEntries, benefitAccounts, benefitLedgerEntries });
        const locked = saving || reviewBusy || !!editor;
        const actions = canManage ? [
          { label: '프로그램 수정', disabled: locked, run: () => openEditor(program) },
          { label: '위로 이동', disabled: locked || index === 0, run: () => order.move(program.id, visible[index - 1].id) },
          { label: '아래로 이동', disabled: locked || index === visible.length - 1, run: () => order.move(program.id, visible[index + 1].id) },
          { label: usage.total > 0 ? '프로그램 숨김…' : '프로그램 삭제…', danger: true, disabled: locked, run: () => remove(program) },
        ] : [];
        return <article className="program-compact-row" key={program.id} role="listitem" data-program-id={program.id} data-program-category={program.category}
          onContextMenu={canManage ? event => rowMenu.open(event, program.name, actions) : undefined}
          onKeyDown={canManage ? event => rowMenu.keyboard(event, program.name, actions) : undefined}
          onDragOver={event => { if (canManage && !locked && order.dragging.current) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
          onDrop={event => { if (!canManage || locked || !order.dragging.current) return; event.preventDefault(); order.move(order.dragging.current, program.id); order.dragging.current = null; }}>
          <div className="program-compact-identity">{canManage && <button className="program-drag-handle" type="button" aria-label={`${program.name} 순서 이동`} title="끌어서 순서 변경 · 클릭하면 이동 메뉴" disabled={locked} draggable={!locked}
            onDragStart={event => { order.dragging.current = program.id; event.dataTransfer.setData('text/plain', program.id); event.dataTransfer.effectAllowed = 'move'; rowMenu.close(); }}
            onDragEnd={() => { order.dragging.current = null; }} onClick={event => rowMenu.open(event, program.name, actions)}><DotsSixVertical size={18} /></button>}
            <span className="program-display-order" aria-label={`표시 순서 ${index+1}`}>{index+1}</span><span className={`category-chip category-${program.category}`}>{program.category}</span><div><h2>{program.name}</h2><p title={program.description}>{program.description || "설명 미입력"}</p></div></div>
          <div className="program-compact-facts"><span><Clock size={16} /><strong>{program.duration}분</strong></span><span className="program-price"><CurrencyKrw size={16} /><span><strong>{formatWon(Number(program.price) || 0, "0원")}</strong><small>{formatKoreanWonHint(Number(program.price) || 0, "0원")}</small></span></span><span><ListChecks size={16} /><strong>{program.sessions}회</strong></span></div>
          <div className="program-tags compact">{(program.tags ?? []).slice(0, 3).map((tag) => <span key={tag}>{tag}</span>)}</div><span className={program.active ? "active-state" : "inactive-state"}>{program.active ? "사용 중" : "숨김"}</span>
          {canManage ? <div className="program-compact-actions"><button type="button" disabled={locked} onClick={() => openEditor(program)}><PencilSimple size={16} /> 수정</button><button type="button" aria-label={`${program.name} 더 보기`} disabled={locked} onClick={event => rowMenu.open(event, program.name, actions)}><DotsThree size={18} /></button></div> : <div className="read-only-program-note compact"><LockKey size={15} /> 열람 전용</div>}
        </article>;
      })}</div>{rowMenu.element}
      {editor && canManage && <ProgramEditor program={editor} pairedProgramSync={pairedProgramSync} onChange={setEditor} onClose={() => closeEditor()} onSave={() => commitProgram(editor)} saving={saving} />}
      </div>
      </div>
    </div>
  );
}

function ProgramEditor({ program, onChange, onClose, onSave, saving, pairedProgramSync = false }) {
  // Keep separators/caret/IME text in the input. Only the program value is normalized.
  const [tagText, setTagText] = useState(() => program.tags.join(", "));
  useEffect(() => { setTagText(program.tags.join(", ")); }, [program.id]);
  const set = (key, value) => onChange({ ...program, [key]: value });
  const canSave = program.name.trim() && program.price !== "" && !saving;
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}><section className="editor-modal program-editor" role="dialog" aria-modal="true" aria-labelledby="program-editor-title" onMouseDown={(event) => event.stopPropagation()}><div className="modal-heading"><div><span className="eyebrow">PROGRAM EDITOR</span><h2 id="program-editor-title">{program.id ? "프로그램 수정" : "프로그램 추가"}</h2></div><button className="icon-button" type="button" onClick={onClose} aria-label="프로그램 편집 닫기">×</button></div><div className="editor-form"><label className="field full"><span>프로그램명</span><input value={program.name} onChange={(event) => set("name", event.target.value)} placeholder="프로그램명을 입력하세요" /></label><label className="field"><span>분류</span><select value={program.category} onChange={(event) => set("category", event.target.value)}><option>체형</option><option>얼굴</option><option>악관절</option><option>피부</option></select></label><label className="field"><span>상태</span><select value={program.active ? "active" : "hidden"} onChange={(event) => set("active", event.target.value === "active")}><option value="active">사용 중</option><option value="hidden">숨김</option></select></label><label className="field"><span>소요 시간(분)</span><input type="number" inputMode="numeric" value={program.duration} onChange={(event) => set("duration", Number(event.target.value))} /></label><MoneyField label="1회 가격" draft={program.price} min={0} required className="field" onChange={(value) => set("price", value ?? "")} /><label className="field"><span>권장 횟수</span><input type="number" inputMode="numeric" value={program.sessions} onChange={(event) => set("sessions", Number(event.target.value))} /></label><label className="field"><span>태그</span><input value={tagText} onChange={(event) => { setTagText(event.target.value); set("tags", event.target.value.split(",").map((item) => item.trim()).filter(Boolean)); }} /></label><label className="field full"><span>설명</span><textarea value={program.description} onChange={(event) => set("description", event.target.value)} /></label>{pairedProgramSync ? <p className="field full program-permission-note">저장 후 PC·폴드에 자동 반영됩니다. 이전 방문의 관리 시간·가격은 당시 기록을 유지합니다.</p> : <label className="field full"><span>합성 연동 테스트 데이터</span><input type="checkbox" checked={program.synthetic === true} onChange={(event) => set("synthetic", event.target.checked)} /><small>기본 OFF · localhost 동기화 기술검증용입니다. 실운영 프로그램이나 실고객 데이터로 사용하지 마세요.</small></label>}</div><div className="modal-actions"><button className="secondary-button" type="button" onClick={onClose}>취소</button><button className="primary-button" type="button" disabled={!canSave} onClick={onSave}>{saving ? "저장 중" : "저장"}</button></div></section></div>
  );
}

function percent(value) {
  if (value === null || value === undefined) return "표본 없음";
  return `${Math.round(Number(value) * 100)}%`;
}

function salesCohortForPeriod(period, now = new Date()) {
  if (period === "all") return { cohortStartDate: null, cohortEndDate: null };
  if (period === "today") {
    const today = shopDateKey(now);
    return { cohortStartDate: today, cohortEndDate: today };
  }
  const { startDate, endDate } = shopMonthRange(now);
  return {
    cohortStartDate: startDate,
    cohortEndDate: endDate,
  };
}

const SALES_ANALYSIS_OPTIONS = Object.freeze([
  { value: "program", label: "프로그램별" },
  { value: "customer", label: "고객별" },
  { value: "staff", label: "관리사별" },
]);

function compactSalesDate(value) {
  const normalized = String(value ?? "").slice(0, 10);
  return normalized ? normalized.replaceAll("-", ".") : "기록 없음";
}

function buildStaffDisplayMap(staffMembers = []) {
  return new Map(staffMembers.map((staff) => {
    const resolved = resolveCurrentStaff({ staffMembers: [staff], actor: staff, role: staff.role });
    return [String(resolved.id), resolved];
  }));
}

function formatStaffDisplay(staffId, staffById) {
  const id = String(staffId ?? "").trim();
  if (!id) return "책임관리사 미지정";
  const staff = staffById?.get(id);
  if (!staff) return id;
  const state = staff.employmentState && staff.employmentState !== "active" ? ` · ${getEmploymentLabel(staff.employmentState)}` : "";
  return `${staff.name} · ${getStaffRoleLabel(staff.role, { short: true })}${state}`;
}

function staffAssignmentLabel(staffIds = [], staffById = new Map()) {
  const labels = [...new Set(staffIds.filter(Boolean).map((staffId) => formatStaffDisplay(staffId, staffById)))];
  if (labels.length === 0) return "담당 기록 없음";
  if (labels.length === 1 && labels[0] === "담당 미지정") return labels[0];
  return `책임 ${labels.join(", ")}`;
}

function formatBenefitSummary(item) {
  const value = Number(item?.currentValue) || 0;
  if (item?.unit === "session") return `${new Intl.NumberFormat("ko-KR").format(value)}회`;
  if (item?.unit === "point") return `${new Intl.NumberFormat("ko-KR").format(value)}P`;
  return formatMoney(value);
}

function customerSalesSearchText(item) {
  return [item.name, item.phone, item.customerId].map((value) => String(value ?? "").toLowerCase()).join(" ");
}

function SalesContributionRanking({ view, analytics, staffById }) {
  const config = {
    program: {
      eyebrow: "PROGRAM",
      title: "프로그램별 기여",
      rows: analytics.programRows,
      key: (item) => item.programRowKey,
      name: (item) => item.name,
      helper: (item) => `관리 ${item.careCount}건 · 고객 ${item.customerCount}명`,
      value: (item) => item.internalSalesAmount || item.catalogValue,
      basis: (item) => item.internalSalesAmount ? "내부판매" : "관리 기준가",
    },
    customer: {
      eyebrow: "CUSTOMER",
      title: "고객별 기여",
      rows: analytics.customerRows,
      key: (item) => item.customerId,
      name: (item) => item.name,
      helper: (item) => `관리 ${item.careCount}건 · 방문 ${item.visitCount}회`,
      value: (item) => item.internalSalesAmount || item.catalogValue,
      basis: (item) => item.internalSalesAmount ? "내부판매" : "관리 기준가",
    },
    staff: {
      eyebrow: "STAFF",
      title: "관리사별 기여",
      rows: analytics.staffRows,
      key: (item) => JSON.stringify([item.comparisonExcluded, item.staffId]),
      name: (item) => item.comparisonExcluded ? item.displayName : formatStaffDisplay(item.staffId, staffById),
      helper: (item) => `책임관리 기준 · 관리 ${item.careCount}건 · 고객 ${item.customerCount}명`,
      value: (item) => item.internalSalesAmount || item.catalogValue,
      basis: (item) => item.internalSalesAmount ? "내부판매" : "관리 기준가",
    },
  }[view];
  return (
    <section className="sales-ranking">
      <div className="section-heading-row"><div><span className="eyebrow">{config.eyebrow}</span><h2>{config.title}</h2></div><span>내부판매 우선</span></div>
      <ol>
        {config.rows.slice(0, 5).map((item, index) => (
          <li key={config.key(item)}>
            <span>{index + 1}</span>
            <div><strong>{config.name(item)}</strong><small>{config.helper(item)}</small></div>
            <em><small>{config.basis(item)}</small>{formatMoney(config.value(item))}</em>
          </li>
        ))}
        {config.rows.length === 0 && <li className="empty-ranking"><div><strong>집계 기록 없음</strong><small>관리·제안·내부판매 기록이 쌓이면 표시됩니다.</small></div></li>}
      </ol>
    </section>
  );
}

function ProgramSalesBreakdown({ analytics, programKpiById }) {
  return (
    <div className="sales-detail-grid">
      <section className="sales-table-section">
        <div className="section-heading-row"><div><span className="eyebrow">PROGRAM MIX</span><h2>방문고객 선호 프로그램</h2></div><span>판매·제안·차감 분리</span></div>
        <div className="sales-table-scroll">
          <table className="data-table compact sales-breakdown-table">
            <thead><tr><th>프로그램</th><th>관리·고객</th><th>제안 선택</th><th>내부판매</th><th>혜택의존</th><th>재등록</th><th>내부 차감</th></tr></thead>
            <tbody>
              {analytics.programRows.slice(0, 8).map((item) => {
                const kpi = programKpiById.get(String(item.programId));
                return <tr key={item.programRowKey}><td><strong>{item.name}</strong><small>{item.category}</small></td><td>{item.careCount}건<small>{item.customerCount}명</small></td><td>{item.proposalSelected}/{item.proposalPresented}<small>{percent(item.proposalConversionRate)}{kpi?.insufficientSample ? " · 표본 부족" : ""}</small></td><td>{formatMoney(item.internalSalesAmount)}</td><td>{kpi ? percent(kpi.totalBenefitRatio) : "미측정"}</td><td>{kpi ? percent(kpi.reRegistrationRate90) : "미측정"}</td><td>{formatMoney(item.internalDeductedAmount)}<small>{item.sessionUsed ? ` · ${item.sessionUsed}회` : ""}{item.mileageUsed ? ` · ${item.mileageUsed}P` : ""}</small></td></tr>;
              })}
              {analytics.programRows.length === 0 && <tr><td colSpan="7">완료된 관리·판매 기록이 아직 없습니다.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section className="sales-table-section">
        <div className="section-heading-row"><div><span className="eyebrow">CUSTOMER FOCUS</span><h2>선택과 집중 후보</h2></div><span>고민 키워드 기준</span></div>
        <ol className="focus-ranking">
          {analytics.customerFocusRows.map((item, index) => <li key={item.label}><span>{index + 1}</span><div><strong>{item.label}</strong><small>관리 {item.careCount}건 · 고객 {item.customerCount}명</small></div><em>{formatMoney(item.catalogValue)}</em></li>)}
          {analytics.customerFocusRows.length === 0 && <li><div><strong>분류 후보 없음</strong><small>고객 고민과 완료 기록이 쌓이면 표시됩니다.</small></div></li>}
        </ol>
      </section>
    </div>
  );
}

function CustomerSalesBreakdown({ rows, staffById, periodLabel, exportRole = null }) {
  const [query, setQuery] = useState("");
  const [selectedCustomerId, setSelectedCustomerId] = useState(rows[0]?.customerId ?? null);
  useEffect(() => {
    if (!rows.some((row) => row.customerId === selectedCustomerId)) {
      setSelectedCustomerId(rows[0]?.customerId ?? null);
    }
  }, [rows, selectedCustomerId]);
  const normalizedQuery = query.trim().toLowerCase();
  const filteredRows = useMemo(
    () => normalizedQuery
      ? rows.filter((item) => customerSalesSearchText(item).includes(normalizedQuery))
      : rows,
    [normalizedQuery, rows],
  );
  const selectedRow = filteredRows.find((row) => row.customerId === selectedCustomerId)
    ?? filteredRows[0]
    ?? null;
  const selectedIndex = selectedRow
    ? filteredRows.findIndex((row) => row.customerId === selectedRow.customerId)
    : -1;
  const handleCustomerListKeyDown = (event) => {
    if (filteredRows.length === 0 || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = selectedIndex >= 0 ? selectedIndex : 0;
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? filteredRows.length - 1
        : Math.min(filteredRows.length - 1, Math.max(0, currentIndex + (event.key === "ArrowDown" ? 1 : -1)));
    setSelectedCustomerId(filteredRows[nextIndex]?.customerId ?? null);
  };
  useEffect(() => {
    if (selectedRow?.customerId && selectedRow.customerId !== selectedCustomerId) {
      setSelectedCustomerId(selectedRow.customerId);
    }
  }, [selectedCustomerId, selectedRow]);
  const benefitRows = selectedRow ? [
    ["이용잔액", selectedRow.currentBenefits.balance],
    ["이용권", selectedRow.currentBenefits.pass],
    ["정액제", selectedRow.currentBenefits.membership],
    ["마일리지", selectedRow.currentBenefits.mileage],
  ] : [];
  return (
    <div className="customer-sales-workspace">
      <WorkbookExportButton allowed={isStaffManager(exportRole)} scopeKey={JSON.stringify([exportRole,periodLabel,query])} build={() => detailStatisticsWorkbook({analytics:{labels:{period:periodLabel,category:`고객 검색 ${query || '전체'}`},programRows:[],staffRows:[],customerRows:filteredRows},role:exportRole,analysisView:'customer'})} />
      <section className="sales-table-section customer-sales-list-panel">
        <div className="section-heading-row"><div><span className="eyebrow">CUSTOMERS</span><h2>고객별 분석</h2></div><span>{rows.length}명</span></div>
        <label className="search-field customer-sales-search"><MagnifyingGlass size={18} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="이름 또는 연락처 검색" /></label>
        <div className="customer-sales-list" role="listbox" aria-label="고객별 매출 분석 고객 목록" onKeyDown={handleCustomerListKeyDown}>
          {filteredRows.map((item) => (
            <button
              type="button"
              key={item.customerId}
              className={selectedRow?.customerId === item.customerId ? "active" : ""}
              role="option"
              aria-selected={selectedRow?.customerId === item.customerId}
              onClick={() => setSelectedCustomerId(item.customerId)}
            >
              <span><strong>{item.name}</strong><small>{item.phone || "연락처 미등록"}</small></span>
              <em>{item.visitCount}회</em>
            </button>
          ))}
          {filteredRows.length === 0 && <p className="customer-sales-empty">검색 결과가 없습니다.</p>}
        </div>
      </section>
      <section className="sales-table-section customer-sales-detail-panel">
        {selectedRow ? (
          <>
            <div className="section-heading-row">
              <div><span className="eyebrow">CUSTOMER DETAIL</span><h2>{selectedRow.name}</h2></div>
              <span>{selectedRow.phone || "연락처 미등록"}</span>
            </div>
            <p className="sales-basis-note">{periodLabel} 방문·완료관리·판매·혜택 차감 기준입니다. 현재 혜택 잔여량은 기간 필터와 무관한 오늘 기준입니다.</p>
            <div className="customer-sales-kpis">
              <article><span>방문수</span><strong>{selectedRow.visitCount}회</strong><small>완료 관리 없는 방문 포함</small></article>
              <article><span>완료관리</span><strong>{selectedRow.completedVisitCount}회</strong><small>관리 항목 {selectedRow.careCount}건</small></article>
              <article><span>내부판매</span><strong>{formatMoney(selectedRow.internalSalesAmount)}</strong><small>{selectedRow.saleRecordCount}건 · 결제 아님</small></article>
              <article><span>관리 기준가</span><strong>{formatMoney(selectedRow.catalogValue)}</strong><small>완료관리 카탈로그 기준</small></article>
            </div>
            <div className="customer-sales-detail-grid">
              <article>
                <span>선호 프로그램</span>
                <strong>{selectedRow.preferredProgramName}</strong>
                <small>{selectedRow.preferredProgramCount}건 · {staffAssignmentLabel(selectedRow.staffIds, staffById)}</small>
              </article>
              <article>
                <span>최근관리 / 프로그램</span>
                <strong>{compactSalesDate(selectedRow.latestCareDate)}</strong>
                <small>{selectedRow.latestCareProgramName}</small>
              </article>
              <article>
                <span>혜택 차감</span>
                <strong>{formatMoney(selectedRow.internalDeductedAmount)}</strong>
                <small>{selectedRow.sessionUsed}회 · {selectedRow.mileageUsed}P</small>
              </article>
              <article>
                <span>제안 선택</span>
                <strong>{selectedRow.proposalSelected}/{selectedRow.proposalPresented}</strong>
                <small>{percent(selectedRow.proposalConversionRate)}</small>
              </article>
            </div>
            <div className="customer-benefit-summary">
              {benefitRows.map(([label, item]) => (
                <article key={label}>
                  <span>{label}</span>
                  <strong>{formatBenefitSummary(item)}</strong>
                  <small>현재 {item.activeAccountCount}/{item.accountCount}개 활성</small>
                </article>
              ))}
            </div>
          </>
        ) : (
          <div className="customer-sales-empty detail"><strong>표시할 고객이 없습니다.</strong><span>삭제되지 않은 고객이 등록되면 목록과 상세가 표시됩니다.</span></div>
        )}
      </section>
    </div>
  );
}

function StaffSalesBreakdown({ rows, staffById, comparisonWindow }) {
  return (
    <div className="sales-detail-grid single">
      <section className="sales-table-section">
        <div className="section-heading-row"><div><span className="eyebrow">STAFF BREAKDOWN</span><h2>책임관리사별 고객·매출 통계</h2></div><span>방문 책임관리사 기준</span></div>
        <p>{staffComparisonWindowNotice(comparisonWindow)}</p>
        <div className="sales-table-scroll">
          <table className="data-table compact sales-breakdown-table staff-breakdown-table">
            <thead><tr><th>관리사</th><th>관리·고객</th><th>대표 프로그램</th><th>내부판매</th><th>관리 기준가</th><th>고객당 기준가</th><th>최근 기록</th></tr></thead>
            <tbody>
              {rows.map((item) => <tr key={JSON.stringify([item.comparisonExcluded, item.staffId])}><td><strong>{item.comparisonExcluded ? item.displayName : formatStaffDisplay(item.staffId, staffById)}</strong><small>내부판매 기록 {item.saleRecordCount}건</small></td><td>{item.careCount}건<small>{item.visitCount}회 · {item.customerCount}명</small></td><td>{item.preferredProgramName}</td><td>{formatMoney(item.internalSalesAmount)}</td><td>{formatMoney(item.catalogValue)}</td><td>{formatMoney(item.averageCustomerValue)}</td><td>{compactSalesDate(item.latestDate)}</td></tr>)}
              {rows.length === 0 && <tr><td colSpan="7">선택한 기간과 분류에 해당하는 관리사 기록이 없습니다.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

const STORE_ANALYSIS_PERIOD_OPTIONS = Object.freeze([
  { value: "month", label: "월간" },
  { value: "quarter", label: "분기" },
  { value: "year", label: "연간" },
]);

function BasicSalesAnalysisPanel({ exportRole = null, exportScope = '', view, loading = false, error = null, onRetry = null }) {
  if (loading) return <section className="sales-chart-card"><div className="sales-chart-heading"><div><span className="eyebrow">BASIC SUMMARY</span><h2>현재 기간 집계 확인 중</h2></div></div><p className="sales-comparison-empty">매장 PC에 저장된 이용권 기준을 확인하고 있습니다.</p></section>;
  if (error || !view?.basic) {
    const restricted = error === "HQ_STORE_ANALYSIS_BASIC_REQUIRED" || error === "HQ_STORE_ANALYSIS_ENTITLEMENT_DENIED";
    return <section className="sales-chart-card"><div className="sales-chart-heading"><div><span className="eyebrow">BASIC SUMMARY</span><h2>{restricted ? "미들2 이상에서 현재 기간 집계를 사용할 수 있습니다" : "현재 기간 집계를 확인하지 못했습니다"}</h2></div></div><p className="sales-comparison-empty">{restricted ? "현재 상품에서는 합계·건수·고객 수·평균·날짜별 금액을 볼 수 없습니다. 기록 조회와 기존 고객 이력은 유지됩니다." : "미들2 이상 이용권과 현재 매장관리자 로그인을 확인해주세요."}</p>{onRetry && <button type="button" className="secondary-button" onClick={onRetry}>{restricted ? "이용권 다시 확인" : "다시 확인"}</button>}</section>;
  }
  const { summary, dateAmounts, period } = view.basic;
  const metrics = [
    ["내부 판매액", formatMoney(summary.amount), "선택 기간 합계"],
    ["기록 건수", `${summary.recordCount}건`, "내부 판매 원장 기준"],
    ["고객 수", `${summary.customerCount}명`, "고객 ID 중복 제외"],
    ["건당 평균", summary.averageAmount === null ? "—" : formatMoney(summary.averageAmount), "합계 ÷ 기록 건수"],
  ];
  const dateRange = (range) => !range ? "—" : range.startDate === range.endDate ? range.startDate : `${range.startDate} ~ ${range.endDate}`;
  return <>
    <WorkbookExportButton allowed={isStaffManager(exportRole)} scopeKey={JSON.stringify([exportRole,exportScope,period])} build={() => basicStatisticsWorkbook({view,role:exportRole,scope:exportScope})} />
    <div className="metric-row">{metrics.map(([label, value, helper]) => <article key={label}><span>{label}</span><strong>{value}</strong><small>{helper}</small></article>)}</div>
    <section className="sales-chart-card"><div className="sales-chart-heading"><div><span className="eyebrow">DATE AMOUNTS</span><h2>날짜별 금액</h2></div><span>{period.startDate} ~ {period.endDate}</span></div>
      <div className="sales-chart-data basic-date-amounts"><div className="sales-chart-table-scroll"><table><caption className="sr-only">현재 선택 기간 날짜별 내부판매 금액</caption><thead><tr><th>기간</th><th>내부 판매액</th><th>기록</th></tr></thead><tbody>{dateAmounts.map((row) => <tr key={row.key}><th scope="row">{row.label}{row.range?.startDate !== row.range?.endDate && <small>{dateRange(row.range)}</small>}</th><td>{formatMoney(row.amount)}</td><td>{row.recordCount}건</td></tr>)}</tbody></table></div></div>
    </section>
  </>;
}

function StoreAnalysisUpgradeNotice({ state = "detailed", onRetry = null }) {
  const unavailable = state === "unavailable";
  const title = unavailable ? "현재 매출 분석 권한을 확인하지 못했습니다" : state === "basic" ? "미들2 이상에서 현재 기간 집계를 사용할 수 있습니다" : "상세 분석은 미들3 이상에서 사용할 수 있습니다";
  const body = unavailable
    ? "현재 매장 이용권과 매장관리자 로그인을 다시 확인해주세요. 기록 조회와 기존 고객 이력은 유지됩니다."
    : state === "basic"
      ? "합계·건수·고객 수·평균·날짜별 금액을 보려면 현재 매장의 이용권을 다시 확인해주세요. 기록 조회와 기존 고객 이력은 유지됩니다."
      : "전년·직전 비교, 증감 추이, 신규·재방문, 제안 전환, 재등록, 프로그램·관리사·고객별 상세와 집중 후보 분석은 미들3 이상에서 계산합니다.";
  return <section className="sales-chart-card"><div className="sales-chart-heading"><div><span className="eyebrow">ENTITLEMENT</span><h2>{title}</h2></div></div><p className="sales-comparison-empty">{body}</p>{onRetry && <button type="button" className="secondary-button" onClick={onRetry}>이용권 다시 확인</button>}</section>;
}

import { CalendarCheck, CurrencyCircleDollar, FunnelSimple, UsersThree } from "@phosphor-icons/react";
import "./salesWorkspaceDesign.css";

export function SalesPage({ archivedCustomers = [], customerUseControls = [], customerStatisticsAvailable = false, customers = [], visits = [], careRecords = [], benefitAccounts = [], benefitLedgerEntries = [], salesProposals = [], salesLedgerEntries = [], programs = [], settings = {}, staffMembers = [], storeId = null, now, presentationSettings, analysisApi = null, storeAnalysisRequired = false, actor = null }) {
  const [comparisonToday, setComparisonToday] = useState(() => shopDateKey(now ?? new Date()));
  useEffect(() => {
    if (now) {
      const key = shopDateKey(now);
      setComparisonToday(key);
      setBasicAnchor(key);
      return undefined;
    }
    const timer = setInterval(() => setComparisonToday(shopDateKey()), 60_000);
    return () => clearInterval(timer);
  }, [now]);
  const [workspaceView, setWorkspaceView] = useState("comparison");
  const reportStores = useMemo(() => storeId ? [{ id: storeId, name: settings.storeName || "현재 매장" }] : [], [storeId, settings.storeName]);
  const [period, setPeriod] = useState("month");
  const [basicUnit, setBasicUnit] = useState("month");
  const [basicAnchor, setBasicAnchor] = useState(() => shopDateKey(now ?? new Date()));
  const [analysisStatus, setAnalysisStatus] = useState({ loading: false, view: null, errorCode: null, seq: 0 });
  const [analysisRefreshKey, setAnalysisRefreshKey] = useState(0);
  const [category, setCategory] = useState("전체");
  const [analysisView, setAnalysisView] = useState("program");
  const categories = useMemo(() => {
    const benefitCategories = benefitLedgerEntries
      .filter((entry) => entry?.programId)
      .map((entry) => (Object.prototype.hasOwnProperty.call(entry, "categorySnapshot")
        ? (String(entry.categorySnapshot ?? "").trim() || "미분류")
        : "분류 정보 없음"));
    return [
      "전체",
      ...new Set([...programs.map((program) => program.category).filter(Boolean), ...benefitCategories]),
    ];
  }, [benefitLedgerEntries, programs]);
  const analysisRead = analysisApi?.read;
  const hasAnalysisApi = typeof analysisRead === "function";
  const protectedAnalysis = storeAnalysisRequired || hasAnalysisApi;
  const analysisRequestKey = JSON.stringify([actor?.id ?? null, actor?.storeId ?? storeId ?? null, actor?.authGrantId ?? null, basicUnit, basicAnchor, category, comparisonToday, analysisRefreshKey, hasAnalysisApi ? 1 : 0, storeAnalysisRequired ? 1 : 0]);
  useEffect(() => {
    if (!hasAnalysisApi) return undefined;
    let cancelled = false;
    const seq = Date.now();
    setAnalysisStatus((current) => current.requestKey === analysisRequestKey
      ? { ...current, loading: true, errorCode: null, seq }
      : { loading: true, view: null, errorCode: null, seq, requestKey: analysisRequestKey });
    analysisRead({ level: STORE_ANALYSIS_LEVELS.BASIC, unit: basicUnit, anchor: basicAnchor, now: comparisonToday, filters: { category: category === "전체" ? null : category } })
      .then((view) => { if (!cancelled) setAnalysisStatus({ loading: false, view, errorCode: null, seq, requestKey: analysisRequestKey }); })
      .catch((error) => { if (!cancelled) setAnalysisStatus({ loading: false, view: null, errorCode: error?.code ?? error?.message ?? "HQ_STORE_ANALYSIS_UNAVAILABLE", seq, requestKey: analysisRequestKey }); });
    return () => { cancelled = true; };
  }, [analysisRead, analysisRequestKey, hasAnalysisApi]);
  const currentAnalysisStatus = analysisStatus.requestKey === analysisRequestKey ? analysisStatus : { loading: hasAnalysisApi, view: null, errorCode: null, seq: 0, requestKey: analysisRequestKey };
  const entitlement = protectedAnalysis ? currentAnalysisStatus.view?.authorization ?? null : { features: { basic: true, detailed: true }, grantedLevel: STORE_ANALYSIS_LEVELS.DETAILED };
  const basicAllowed = entitlement?.features?.basic === true;
  const detailedAllowed = entitlement?.features?.detailed === true;
  const analytics = useMemo(() => detailedAllowed ? buildSalesAnalytics({
    customers,
    visits,
    careRecords,
    benefitAccounts,
    benefitLedgerEntries,
    salesProposals,
    salesLedgerEntries,
    staffMembers,
    programs,
    now: comparisonToday,
    filters: { period, category },
  }) : { flowRows: [], metrics: {}, counts: {}, labels: { period: "", category }, programRows: [], customerRows: [], staffRows: [], staffComparisonWindow: null, lowSample: false, basis: "" }, [benefitAccounts, benefitLedgerEntries, careRecords, category, customers, detailedAllowed, period, programs, salesLedgerEntries, salesProposals, visits, staffMembers, comparisonToday]);
  const cohort = useMemo(() => salesCohortForPeriod(period), [period]);
  const salesKpis = useMemo(() => detailedAllowed ? buildSalesKpis({
    proposals: salesProposals,
    saleRecords: salesLedgerEntries,
    visits,
    returnWindowDays: settings.salesAnalytics?.reRegistrationWindowDays ?? 90,
    sampleThreshold: settings.salesAnalytics?.minimumSampleSize ?? 10,
    ...cohort,
    category: category === "전체" ? null : category,
  }) : { programs: [], salesBasis: { recordCount: 0, internalSaleAmount: 0 }, returnWindowDays: settings.salesAnalytics?.reRegistrationWindowDays ?? 90, proposalSelectionConversion: { rate: 0, selectedCount: 0, decisionCount: 0, insufficientSample: true }, reRegistration: { rate: 0, reRegisteredCustomerCount: 0, customerCount: 0, insufficientSample: true }, returnVisit: { rate: 0, returnCustomerCount: 0, customerCount: 0, insufficientSample: true } }, [category, cohort, detailedAllowed, salesLedgerEntries, salesProposals, settings.salesAnalytics, visits]);
  const programKpiById = useMemo(() => new Map(
    salesKpis.programs.map((item) => [String(item.programId), item]),
  ), [salesKpis.programs]);
  const staffById = useMemo(() => buildStaffDisplayMap(staffMembers), [staffMembers]);
  const max = Math.max(1, ...analytics.flowRows.map((item) => item.catalogValue));
  const averageInternalSale = salesKpis.salesBasis.recordCount
    ? Math.round(salesKpis.salesBasis.internalSaleAmount / salesKpis.salesBasis.recordCount)
    : 0;
  const metrics = [
    ["내부 판매액", formatMoney(salesKpis.salesBasis.internalSaleAmount), `${salesKpis.salesBasis.recordCount}건 · 실제 결제 아님`],
    ["내부 차감액", formatMoney(analytics.metrics.internalDeductedAmount), "이용잔액 내역 기준"],
    ["신규·재방문", `${analytics.counts.firstVisits} · ${analytics.counts.returnVisits}`, `${salesKpis.returnWindowDays}일 재방문 ${percent(salesKpis.returnVisit.rate)}`],
    ["평균 내부 입력액", formatMoney(averageInternalSale), "활성 판매기록 기준"],
    ["제안 선택전환", percent(salesKpis.proposalSelectionConversion.rate), `${salesKpis.proposalSelectionConversion.selectedCount}/${salesKpis.proposalSelectionConversion.decisionCount}건${salesKpis.proposalSelectionConversion.insufficientSample ? " · 표본 부족" : ""}`],
    [`${salesKpis.returnWindowDays}일 재등록`, percent(salesKpis.reRegistration.rate), `${salesKpis.reRegistration.reRegisteredCustomerCount}/${salesKpis.reRegistration.customerCount}명${salesKpis.reRegistration.insufficientSample ? " · 표본 부족" : ""}`],
  ];
  const retryAnalysis = () => setAnalysisRefreshKey((value) => value + 1);
  const [basicYear, basicMonth] = basicAnchor.split("-").map(Number);
  const navigateBasic = (direction) => {
    const startMonth = basicUnit === "year" ? 1 : basicUnit === "quarter" ? Math.floor((basicMonth - 1) / 3) * 3 + 1 : basicMonth;
    const shifted = new Date(Date.UTC(basicYear, startMonth - 1 + direction * (basicUnit === "year" ? 12 : basicUnit === "quarter" ? 3 : 1), 1));
    return shifted.toISOString().slice(0, 10);
  };
  return (
    <div className={`workspace-page sales-page analysis-${analysisView}`}>
      <header className="sales-workspace-title">
        <h1>매출·관리 통계</h1>
        <p>기간별 판매 비교와 고객·관리 기록을 확인합니다.</p>
      </header>
      <div className="sales-workspace-tabs" role="group" aria-label="통계 화면">
        <button type="button" aria-pressed={workspaceView === "comparison"} onClick={() => setWorkspaceView("comparison")}><ChartBar size={20} aria-hidden="true" />매출 비교</button>
        <button type="button" aria-pressed={workspaceView === "details"} onClick={() => setWorkspaceView("details")}><CalendarCheck size={20} aria-hidden="true" />관리·고객 상세</button>
        {customerStatisticsAvailable && <button type="button" aria-pressed={workspaceView === "customers"} onClick={() => setWorkspaceView("customers")}><UsersThree size={20} aria-hidden="true" />고객 구성</button>}
      </div>
      {customerStatisticsAvailable && workspaceView === "customers" && (detailedAllowed
        ? <CustomerLocalStatistics exportRole={actor?.role} customers={customers} archivedCustomers={archivedCustomers} controls={customerUseControls} storeId={storeId} day={comparisonToday} />
        : <StoreAnalysisUpgradeNotice state={currentAnalysisStatus.errorCode && !basicAllowed ? "unavailable" : basicAllowed ? "detailed" : "basic"} onRetry={hasAnalysisApi ? retryAnalysis : null} />)}
      <div className="sales-workspace-content" hidden={workspaceView !== "comparison"}>
        {protectedAnalysis && !detailedAllowed && <div className="sales-filter-bar"><div className="sales-report-period-controls"><div className="filter-tabs">{STORE_ANALYSIS_PERIOD_OPTIONS.map((option) => <button type="button" key={option.value} className={basicUnit === option.value ? "active" : ""} onClick={() => setBasicUnit(option.value)}>{option.label}</button>)}</div><div className="sales-report-period-picker"><button type="button" className="sales-period-arrow" aria-label="이전 기간" disabled={navigateBasic(-1) < "1900-01-01"} onClick={() => setBasicAnchor(navigateBasic(-1))}>‹</button>{basicUnit === "month" ? <label><span className="sr-only">집계 월</span><input type="month" min="1900-01" max={comparisonToday.slice(0, 7)} value={basicAnchor.slice(0, 7)} onChange={(event) => { const value = event.target.value; if (/^\d{4}-\d{2}$/.test(value) && value >= "1900-01" && value <= comparisonToday.slice(0, 7)) setBasicAnchor(`${value}-01`); }} /></label> : <><label><span className="sr-only">집계 연도</span><select className="sales-year-input" value={basicYear} onChange={(event) => { const value = Number(event.target.value); const selectedMonth = value === Number(comparisonToday.slice(0, 4)) ? Math.min(basicMonth, Number(comparisonToday.slice(5, 7))) : basicMonth; setBasicAnchor(`${value}-${String(selectedMonth).padStart(2, "0")}-01`); }}>{Array.from({ length: Number(comparisonToday.slice(0, 4)) - 1899 }, (_, index) => Number(comparisonToday.slice(0, 4)) - index).map((value) => <option key={value}>{value}</option>)}</select></label><span>년</span>{basicUnit === "quarter" && <label><span className="sr-only">집계 분기</span><select value={Math.floor((basicMonth - 1) / 3) + 1} onChange={(event) => setBasicAnchor(`${basicYear}-${String((Number(event.target.value) - 1) * 3 + 1).padStart(2, "0")}-01`)}>{[1, 2, 3, 4].map((value) => <option key={value} value={value} disabled={basicYear === Number(comparisonToday.slice(0, 4)) && value > Math.ceil(Number(comparisonToday.slice(5, 7)) / 3)}>{value}분기</option>)}</select></label>}</>}<button type="button" className="sales-period-arrow" aria-label="다음 기간" disabled={navigateBasic(1) > comparisonToday} onClick={() => setBasicAnchor(navigateBasic(1))}>›</button></div><button type="button" className="sales-report-reset" onClick={() => setBasicAnchor(comparisonToday)}>이번 기간</button></div><span className="prototype-data-note"><LockKey size={18} /><p><strong>기본 집계</strong> 미들2 이상은 선택한 월·분기·연의 합계·건수·고객 수·평균·날짜별 금액을 확인합니다.</p></span></div>}
        {protectedAnalysis && !detailedAllowed && <BasicSalesAnalysisPanel exportRole={actor?.role} exportScope={`분류 ${category}`} view={currentAnalysisStatus.view} loading={currentAnalysisStatus.loading} error={currentAnalysisStatus.errorCode} onRetry={hasAnalysisApi ? retryAnalysis : null} />}
        {protectedAnalysis && basicAllowed && !detailedAllowed && !currentAnalysisStatus.errorCode && <StoreAnalysisUpgradeNotice state="detailed" onRetry={hasAnalysisApi ? retryAnalysis : null} />}
        {(!protectedAnalysis || detailedAllowed) && <SalesComparisonPanel exportRole={actor?.role} records={salesLedgerEntries} programs={programs} staffMembers={staffMembers} stores={reportStores} now={now} presentationSettings={presentationSettings} />}
      </div>
      <div className="sales-workspace-content" hidden={workspaceView !== "details"}>
      <div className="benefit-boundary-note"><LockKey size={18} /><span><strong>혜택·내부판매 내역은 이 PC의 로컬 기록입니다.</strong> 고객·차팅 전송 대기 합계와 분리되며 다른 기기 저장 완료를 뜻하지 않습니다.</span></div>
      {!detailedAllowed && protectedAnalysis ? <StoreAnalysisUpgradeNotice state={currentAnalysisStatus.errorCode && !basicAllowed ? "unavailable" : basicAllowed ? "detailed" : "basic"} onRetry={hasAnalysisApi ? retryAnalysis : null} /> : <>
      <div className="sales-filter-bar">
        <div className="filter-tabs">{SALES_PERIOD_OPTIONS.map((option) => <button type="button" key={option.value} className={period === option.value ? "active" : ""} onClick={() => setPeriod(option.value)}>{option.label}</button>)}</div>
        <div className="sales-filter-controls">
          <div className="sales-analysis-control"><span>분석 기준</span><div className="sales-analysis-tabs" role="group" aria-label="매출 분석 기준">{SALES_ANALYSIS_OPTIONS.map((option) => <button type="button" key={option.value} className={analysisView === option.value ? "active" : ""} aria-pressed={analysisView === option.value} onClick={() => setAnalysisView(option.value)}>{option.label}</button>)}</div></div>
          <label><span>분류</span><select value={category} onChange={(event) => setCategory(event.target.value)}>{categories.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
        </div>
      </div>
      {analysisView !== 'customer' && <WorkbookExportButton allowed={isStaffManager(actor?.role)} scopeKey={JSON.stringify([actor?.id,actor?.authGrantId,period,category,analysisView])} build={() => detailStatisticsWorkbook({analytics,role:actor.role,analysisView})} />}
      <div className="metric-row metric-row-six">{metrics.map(([label, value, helper], index) => {
        const Icon = [CurrencyCircleDollar, Wallet, UsersThree, ChartBar, FunnelSimple, CalendarCheck][index];
        return <article key={label}><span className="sales-metric-label"><Icon size={20} weight="duotone" aria-hidden="true" />{label}</span><strong>{value}</strong><small>{helper}</small></article>;
      })}</div>
      {analysisView !== "customer" && (
        <div className="sales-grid">
          <section className="weekly-sales"><div className="section-heading-row"><div><span className="eyebrow">DAILY FLOW</span><h2>최근 7일 관리 기준가</h2></div><span>카탈로그 기준</span></div><div className="progress-chart">{analytics.flowRows.map((item) => <div key={item.date}><span>{item.label}</span><progress max={max} value={item.catalogValue}>{item.catalogValue}</progress><strong>{formatMoney(item.catalogValue)}</strong></div>)}</div></section>
          <SalesContributionRanking view={analysisView} analytics={analytics} staffById={staffById} />
        </div>
      )}
      {analysisView === "program" && <ProgramSalesBreakdown analytics={analytics} programKpiById={programKpiById} />}
      {analysisView === "customer" && <CustomerSalesBreakdown exportRole={actor?.role} rows={analytics.customerRows} staffById={staffById} periodLabel={analytics.labels.period} />}
      {analysisView === "staff" && <StaffSalesBreakdown rows={analytics.staffRows} staffById={staffById} comparisonWindow={analytics.staffComparisonWindow} />}
      <div className="prototype-data-note"><ChartLineUp size={18} /><p><strong>관리 기준가 · 실제 결제액과 별도</strong>{analytics.lowSample ? ` · 표본 ${analytics.counts.careItems}건` : ` · ${analytics.basis}`}</p></div>
      </>}
      </div>
    </div>
  );
}
