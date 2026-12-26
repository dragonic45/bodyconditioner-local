import { isStoreManagerActor, isHeadquartersActor } from "./domain/masterStoreAccess.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { HeadquartersProgramDesign } from './program-design/HeadquartersProgramDesign.jsx';
import { useExitDraftPreparation } from './useExitDraftPreparation.js';
import { buildConsultingPlan } from "./domain/businessOperations.js";
import { shopDateKey } from "./shopDate.js";
import { MoneyField } from "./MoneyField.jsx";
import { formatWon } from "./money.js";
import { ConsultingSources } from "./ConsultingSources.jsx";
import { HeadquartersReports } from "./HeadquartersReports.jsx";
import { monthlyReportData } from "./domain/employeeMonthlyReportCleanup.js";
import { ProgramConsultingPanel, ProgramTargetEditor } from "./ProgramConsultingPanel.jsx";
import { HeadquartersConnectionPanel } from "./HeadquartersConnectionPanel.jsx";
import { HeadquartersStartGuide } from "./HeadquartersStartGuide.jsx";
import { DailyClosePanel, HeadquartersDailyCloses } from "./DailyClosePanel.jsx";
import { HeadquartersDailyReports } from "./HeadquartersDailyReports.jsx";
import { HeadquartersCashSummaries } from './HeadquartersCashSummaries.jsx';
import { HeadquartersStoreReview } from "./HeadquartersStoreReview.jsx";
import { StoreCatalogSharePanel } from "./StoreCatalogSharePanel.jsx";
import { StoreCatalogRestorePanel } from "./StoreCatalogRestorePanel.jsx";
import { HeadquartersDirectoryPanel } from "./HeadquartersDirectoryPanel.jsx";
import { HeadquartersWebsiteMembers } from "./HeadquartersWebsiteMembers.jsx";
import { HeadquartersDocumentsPanel } from "./HeadquartersDocumentsPanel.jsx";
import { HeadquartersSupportPanel } from "./HeadquartersSupportPanel.jsx";
import { HeadquartersCommunicationsPanel } from "./HeadquartersCommunicationsPanel.jsx";
import { HeadquartersCloseRedeliveryPanel } from "./HeadquartersCloseRedeliveryPanel.jsx";
import { HeadquartersReleasePanel } from "./HeadquartersReleasePanel.jsx";
import { UpdateReviewPanel } from "./UpdateReviewPanel.jsx";
import { StaffSettlementPanel } from "./StaffSettlementPanel.jsx";
import { EmployeeDataCasesPanel } from "./EmployeeDataCasesPanel.jsx";
import { BusinessServerStatus } from "./BusinessServerStatus.jsx";
import { ConnectionProgress } from "./ConnectionProgress.jsx";
import "./businessWorkspace.css";
import { APP_EDITION } from "./domain/appEdition.js";
import { researchErrorText } from "./domain/consultingResearch.js";
import { businessConnectionErrorText } from "./domain/businessConnectionError.js";
import { businessNavigationItems } from "./businessNavigation.js";
import { canonicalizeJson } from "./domain/deviceSync.js";
import { applyBusinessVerificationDisplay } from "./domain/businessVerificationDisplay.js";
import { AiCreditDirectoryPanel } from "./ai-credit/AiCreditDirectoryPanel.jsx";

const money = n => n == null ? "자료 없음" : formatWon(n);
const labels = { offered: "매장 확인 대기", applied: "적용됨", declined: "이번 제안 보류" };
const hardFeature = (data, featureId, headquarters) => headquarters || data?.hardEntitlement?.authorization?.features?.[featureId] === true;
const hardMessage = data => data?.hardEntitlement?.message || (data?.hardEntitlement?.errorCode === "HQ_STORE_HARD_FEATURE_REQUIRED"
  ? "목표·주변 시장 기능은 하드에서 사용할 수 있습니다."
  : "현재 매장의 하드 이용권을 확인하지 못했습니다. 기존에 보관한 자료는 그대로 확인할 수 있습니다.");
export function BusinessWorkspace({ api, actor, programs, children, onDirtyChange, onPrepareExitChange = null, active = true, onSectionChange = null, noticeEntryRequest = null, onNoticeEntryConsumed = null, sidebarNavigation = false, compactNavigation = false }) {
  const apiRef = useRef(api); apiRef.current = api;
  const headquarters = APP_EDITION === "headquarters";
  const [tab, setTab] = useState(headquarters ? "headquarters" : "consulting"), [month, setMonth] = useState(shopDateKey().slice(0, 7));
  const [data, setData] = useState(null), [error, setError] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false), [draft, setDraft] = useState(null);
  const [connectionFormDirty, setConnectionDirty] = useState(false), [dailyDirty, setDailyDirty] = useState(false);
  const [catalogDirty, setCatalogDirty] = useState(false), [restoreDirty, setRestoreDirty] = useState(false);
  const [directoryDirty, setDirectoryDirty] = useState(false);
  const [websiteMembersDirty, setWebsiteMembersDirty] = useState(false);
  const [directoryEntry, setDirectoryEntry] = useState(null);
  const [documentsDirty, setDocumentsDirty] = useState(false);
  const [supportDirty, setSupportDirty] = useState(false);
  const [communicationsDirty, setCommunicationsDirty] = useState(false);
  const [closeRedeliveryDirty, setCloseRedeliveryDirty] = useState(false);
  const [releaseDirty, setReleaseDirty] = useState(false);
  const [updateReviewDirty, setUpdateReviewDirty] = useState(false);
  const [settlementDirty, setSettlementDirty] = useState(false);
  const [employeeDataDirty, setEmployeeDataDirty] = useState(false);
  const [designDirty, setDesignDirty] = useState(false);
  const designExit = useRef(null);
  const registerDesignExit = useCallback(prepare => { designExit.current = prepare; }, []);
  const connectionDirty = connectionFormDirty || dailyDirty || catalogDirty || restoreDirty || directoryDirty || websiteMembersDirty || documentsDirty || supportDirty || communicationsDirty || closeRedeliveryDirty || releaseDirty || updateReviewDirty || settlementDirty || employeeDataDirty || designDirty;
  useExitDraftPreparation(onPrepareExitChange, async () => tab === 'program-design' && !draft && !busy && await designExit.current?.() === true);
  const [showHiddenPrices, setShowHiddenPrices] = useState(false);
  const [headquartersRecordsOpen, setHeadquartersRecordsOpen] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsCheck, setRecordsCheck] = useState({ state: "not_checked", at: null });
  const generation = useRef(0);
  const workInFlight = useRef(false);
  const mutationVersion = useRef(0), displayedMutationVersion = useRef(0);
  const refreshPending = useRef(true), loadingRecords = useRef(null);
  const refreshEvents = useRef(0);
  const verificationView = useRef(null);
  verificationView.current = { data, actor, blocked: busy || !!draft || connectionDirty };
  const parentDataVisible = ["consulting", "sources", "records"].includes(tab) || tab === "headquarters"
    && (!headquarters || !api.connection || !api.directory || !sidebarNavigation && headquartersRecordsOpen);
  const staleMutationData = displayedMutationVersion.current !== mutationVersion.current;
  const navigationItems = businessNavigationItems(api, headquarters);
  const sectionLabel = navigationItems.find(item => item.id === tab)?.label ?? (headquarters ? "본사 운영" : "매장 분석");
  const visibleRecords = useRef(parentDataVisible); visibleRecords.current = parentDataVisible;
  const editorRef = useRef(null);
  const pageRef = useRef(null);
  const consumedNoticeEntry = useRef(null);
  const [entryBlocked, setEntryBlocked] = useState(null);
  const [supportEntry, setSupportEntry] = useState(null);
  useEffect(() => { onSectionChange?.(tab); return () => onSectionChange?.(null); }, [tab, onSectionChange]);
  useEffect(() => { if (!draft && !busy && !connectionDirty) setEntryBlocked(null); }, [!!draft, busy, connectionDirty]);
  useEffect(() => {
    if (!noticeEntryRequest || consumedNoticeEntry.current === noticeEntryRequest) return;
    consumedNoticeEntry.current = noticeEntryRequest;
    onNoticeEntryConsumed?.(noticeEntryRequest);
    const scope = JSON.stringify([actor?.id ?? "", actor?.storeId ?? "", actor?.authGrantId ?? ""]);
    const target = noticeEntryRequest.target;
    const allowed = sidebarNavigation && headquarters ? isHeadquartersActor(actor) && navigationItems.some(item => item.id === target)
      : target === "communications" ? headquarters && isHeadquartersActor(actor) && api.communications
      : target === "headquarters" ? headquarters && isHeadquartersActor(actor)
      : ["ai-credits", "consulting", "support"].includes(target) ? !headquarters && isStoreManagerActor(actor) && navigationItems.some(item => item.id === target)
      : target === "documents" && !headquarters && isStoreManagerActor(actor) && api.documents;
    if (!allowed || noticeEntryRequest.scope !== scope) return;
    if (target === "support" && !draft && !busy && !connectionDirty)
      setSupportEntry({ scope, lockedMenu: noticeEntryRequest.lockedMenu });
    // An explicit entry must never replay after a draft is saved or reset.
    if (tab === target) return;
    if (draft || busy || connectionDirty) {
      setEntryBlocked(target);
      return;
    }
    setEntryBlocked(null); setMessage(""); changeTab(target);
  }, [noticeEntryRequest, onNoticeEntryConsumed, actor?.id, actor?.storeId, actor?.authGrantId, headquarters, sidebarNavigation, api, tab, !!draft, busy, connectionDirty]);
  useEffect(() => { if (draft) editorRef.current?.scrollIntoView({ block: "nearest" }); }, [!!draft]);
  function changeTab(next) {
    if (next !== "directory") setDirectoryEntry(null);
    if (next !== "support") setSupportEntry(null);
    setHeadquartersRecordsOpen(false); setError(""); setTab(next);
    pageRef.current?.scrollTo({ top: 0, left: 0 });
  }
  function releaseRecordsRead() {
    // Hide invalidated data immediately, but retain the actual in-flight slot
    // until its finally. Account/month changes must not queue parallel reads;
    // the latest generation resumes once the bounded native call settles.
    setRecordsLoading(loadingRecords.current !== null);
  }
  async function reload(token = generation.current, fresh = false) {
    const previous = loadingRecords.current;
    if (previous) {
      if (!fresh && previous.token === token && previous.month === month && previous.section === tab) return previous.promise;
      // Finish the old read without starting another account/month in parallel.
      // Its generation can no longer publish data to the current screen.
      await previous.promise.catch(() => {});
      if (token !== generation.current) return;
      return reload(token, fresh);
    }
    refreshPending.current = false;
    const current = { token, month, section: tab, mutationVersion: mutationVersion.current, promise: null }; loadingRecords.current = current; setRecordsLoading(true);
    setRecordsCheck(previous => ({ ...previous, state: "checking" }));
    current.promise = (async () => {
      try {
        const loaded = await apiRef.current.load(month, { section: tab, assertReadCurrent() {
          if (token !== generation.current || !visibleRecords.current || current.mutationVersion !== mutationVersion.current)
            throw Object.assign(new Error("이전 화면의 조회를 중단했습니다."), { code: "HQ_BUSINESS_READ_SUPERSEDED" });
        } });
        if (token === generation.current && current.mutationVersion === mutationVersion.current) {
          displayedMutationVersion.current = current.mutationVersion;
          setData(loaded);
          setRecordsCheck({ state: loaded.connection?.central && !loaded.businessBinding ? "unavailable" : "confirmed", at: new Date().toISOString() });
        }
      } catch (e) {
        if (current.mutationVersion !== mutationVersion.current) return;
        if (token === generation.current && current.mutationVersion === mutationVersion.current) setRecordsCheck(previous => ({ ...previous, state: "failed" }));
        throw e;
      } finally {
        if (loadingRecords.current === current) {
          loadingRecords.current = null; setRecordsLoading(false); setRefreshVersion(value => value + 1);
        }
      }
    })();
    return current.promise;
  }
  useEffect(() => {
    releaseRecordsRead();
    generation.current += 1; mutationVersion.current = 0; displayedMutationVersion.current = 0; refreshPending.current = true; setData(null); setDraft(null); setError(""); setMessage(""); setRecordsCheck({ state: "not_checked", at: null });
    return () => { generation.current += 1; };
  }, [month, tab, actor?.id, actor?.storeId, actor?.authGrantId]);
  useEffect(() => { if (parentDataVisible) refreshPending.current = true; }, [parentDataVisible]);
  useEffect(() => {
    if (!parentDataVisible || draft || busy || connectionDirty || !refreshPending.current || loadingRecords.current) return;
    // A passive refresh must not erase the result of the user's last action.
    // The next explicit action, navigation or identity change clears it.
    const token = generation.current;
    void reload(token).catch(e => { if (token === generation.current && visibleRecords.current) setError(businessConnectionErrorText(e) ?? e.message); });
  }, [parentDataVisible, month, tab, actor?.id, actor?.storeId, actor?.authGrantId, !!draft, busy, connectionDirty, refreshVersion]);
  useEffect(() => { onDirtyChange?.(!!draft || connectionDirty); return () => onDirtyChange?.(false); }, [!!draft, connectionDirty, onDirtyChange]);
  useEffect(() => {
    const update = () => { refreshEvents.current += 1; refreshPending.current = true; setRefreshVersion(value => value + 1); };
    const verified = event => {
      const current = verificationView.current;
      const display = applyBusinessVerificationDisplay(current?.data, current?.actor, event.detail);
      // Changed/unknown authority or stored copies still require a fresh read.
      if (!display) { update(); return; }
      // A proven unchanged receipt carries no new business rows. During work,
      // reads or drafts, leave the current result and any pending refresh alone.
      if (current?.blocked || workInFlight.current || loadingRecords.current || refreshPending.current
        || displayedMutationVersion.current !== mutationVersion.current) return;
      verificationView.current = { ...current, data: display }; setData(display);
    };
    const identity = () => {
      releaseRecordsRead();
      generation.current += 1; mutationVersion.current = 0; displayedMutationVersion.current = 0; refreshPending.current = true; setData(null); setError(""); setMessage("");
      setRecordsCheck({ state: "not_checked", at: null });
      // Keep any draft for explicit review, but never display the old account's
      // received records while a new central login is in progress.
    };
    window.addEventListener("bc-business-updated", update);
    window.addEventListener("bc-business-verified", verified);
    window.addEventListener("bc-business-identity-changed", identity);
    return () => { window.removeEventListener("bc-business-updated", update); window.removeEventListener("bc-business-verified", verified); window.removeEventListener("bc-business-identity-changed", identity); };
  }, []);
  async function work(action, done, { useDailyDisplay = false } = {}) {
    if (workInFlight.current || busy || connectionDirty) return;
    workInFlight.current = true;
    if (useDailyDisplay) {
      // A direct receipt supersedes a passive read. Sent native requests finish
      // once, but cannot continue fetching pages or publish an obsolete result.
      generation.current += 1;
      releaseRecordsRead();
      refreshPending.current = false;
    }
    const token = generation.current, refreshEvent = refreshEvents.current, expectedBinding = data?.businessBinding ?? null; setBusy(true); setError(""); setMessage("");
    try {
      const result = await action(); if (token !== generation.current) return;
      mutationVersion.current += 1;
      setDraft(null); setMessage(done);
      const display = useDailyDisplay && tab === "records" && result?.display;
      if (display && display.month === month && display.actorId === actor.id && display.actorStoreId === actor.storeId
        && Array.isArray(display.workspace?.remoteDailyCloses) && display.workspace.connection
        && (!expectedBinding || canonicalizeJson(display.workspace.businessBinding ?? null) === canonicalizeJson(expectedBinding))) {
        displayedMutationVersion.current = mutationVersion.current;
        setData(display.workspace);
        setRecordsLoading(false);
        setRecordsCheck({ state: display.workspace.connection.central && !display.workspace.businessBinding ? "unavailable" : "confirmed", at: new Date().toISOString() });
        // A concurrent background/local update still needs its normal refresh.
        refreshPending.current = refreshEvents.current !== refreshEvent;
      } else {
        // Older API responses and other work keep the existing fresh read.
        refreshPending.current = true;
      }
      setRefreshVersion(value => value + 1);
      return result;
    }
    catch (e) { if (token === generation.current) {
      setError(businessConnectionErrorText(e) ?? researchErrorText(e) ?? e.message);
      if (headquarters && parentDataVisible) setRecordsCheck(previous => ({ ...previous, state: "failed" }));
    } } finally { workInFlight.current = false; setBusy(false); }
  }
  const plan = data?.plans.filter(p => p.month === month).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const canUseGoals = hardFeature(data, "goals", headquarters);
  const canUseRegionalPrice = hardFeature(data, "regional-price-comparison", headquarters);
  const canUseRegionalDemand = hardFeature(data, "regional-demand-comparison", headquarters);
  const canUsePublicAdvice = hardFeature(data, "public-market-operating-advice", headquarters);
  const canUseHardMarket = canUseGoals && canUseRegionalPrice && canUseRegionalDemand && canUsePublicAdvice;
  const canUseDetailedReport = headquarters || data?.businessReportAccess?.level === "detailed";
  const businessMoney = value => value == null ? "확인 필요" : money(value);
  const businessCount = value => value == null ? "확인 필요" : `${value}건`;
  const businessPeople = value => value == null ? "확인 필요" : `${value}명`;
  const capacity = data && canUseGoals ? buildConsultingPlan(plan, data.report) : null;
  const newPlan = () => {
    if (!canUseGoals) return;
    setDraft(plan ?? { kind: "plan", month, region: "범서읍 굴화리", revenueTarget: 0, expectedSpend: 80000, workingDays: 22, workingMinutes: 480, resources: 2, averageDuration: 60 });
  };
  const policyCatalogs = new Map(data?.connection.central ? [] : [[actor.storeId, programs.filter(p => p.storeId === actor.storeId && !p.deletedAt && p.active !== false)]]);
  for (const row of [...(data?.remoteReports ?? [])].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))) {
    if (!policyCatalogs.has(row.sourceStoreId)) policyCatalogs.set(row.sourceStoreId, monthlyReportData(row).catalog.filter(p => p.active));
  }
  const references = new Map();
  for (const row of data?.remoteCatalogs ?? []) {
    policyCatalogs.set(row.sourceStoreId, row.share.snapshot.programs.filter(p => p.active));
    references.set(row.sourceStoreId, { shareId: row.share.id, hash: row.hash });
  }
  const visibleStores = data?.authorizedStores ?? data?.connection.stores;
  const visibleStoreIds = data?.authorizedStores?.map(store => store.id) ?? data?.connection.storeIds;
  const connectedStoreIds = [...new Set([...(visibleStoreIds ?? []), ...policyCatalogs.keys()])].filter(id => id !== actor.storeId).sort();
  const storeLabel = id => id === actor.storeId ? "현재 매장" : visibleStores?.find(s => s.id === id)?.name ?? `연결 매장 ${connectedStoreIds.indexOf(id) + 1}`;
  const dailyRead = headquarters && tab === "records" && typeof api.syncDailyCloses === "function";
  const storeCloseCheck = !headquarters && tab === "headquarters" && typeof api.syncStoreDailyCloses === "function";
  const syncSelected = () => dailyRead ? apiRef.current.syncDailyCloses({ month, businessBinding: data?.businessBinding ?? null }) : storeCloseCheck ? apiRef.current.syncStoreDailyCloses() : apiRef.current.sync();
  const syncMessage = dailyRead ? "허용된 매장의 확정 마감을 확인했습니다." : storeCloseCheck ? "본사 연결과 확정 마감의 전달 상태를 확인했습니다." : "연결 상태를 확인했습니다. 집계와 제안의 상태를 확인해주세요.";
  const proposalFields = (targetStoreId, program) => ({ targetStoreId, programId: program?.id ?? "", programName: program?.name ?? "", programRevision: program?.revision ?? 0, price: program?.price ?? "", duration: program?.duration ?? 60,
    catalogReference: references.get(targetStoreId), businessBinding: data?.businessBinding ?? null });
  const policyPrograms = policyCatalogs.get(draft?.targetStoreId ?? actor.storeId) ?? [];
  const beginProposal = (targetStoreId, program) => setDraft({ kind: "policy", ...proposalFields(targetStoreId, program), reason: "" });
  return <div ref={pageRef} className={`workspace-page business-workspace${compactNavigation ? " business-compact-navigation" : ""}`}>
    {compactNavigation && tab !== "ai-credits" && (!sidebarNavigation || ["records", "consulting", "sources"].includes(tab)) && <header className="business-heading business-workspace-toolbar">
      <h1>{sectionLabel}</h1>
      <div className="business-actions">
        {!sidebarNavigation && <label><span>업무 선택</span><select aria-label="매장 운영 업무" value={tab} disabled={!!draft || busy || connectionDirty} onChange={event => changeTab(event.target.value)}>
          {navigationItems.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>}
        {(["records", "consulting", "sources"].includes(tab) || !headquarters && tab === "headquarters") && <label><span>조회 월</span><input aria-label="운영 확인 월" type="month" value={month} disabled={!!draft || busy || connectionDirty} onChange={event => setMonth(event.target.value)} /></label>}
        {typeof api.sync === "function" && ["records", "headquarters"].includes(tab) && <button className="secondary-button" disabled={busy || !!draft || connectionDirty} onClick={() => work(syncSelected, syncMessage, { useDailyDisplay: dailyRead })}><span role="status">{busy ? "자료 확인 중…" : dailyRead ? "확정 마감 받기" : "연결·전달 확인"}</span></button>}
      </div>
    </header>}
    {!compactNavigation && !(headquarters && tab === "communications") && <><header className="business-heading"><div><h1>{headquarters ? '본사 운영' : '매장 분석'}</h1><small>{headquarters ? '매장 확정 마감 · 공유 설정 · 검토 후 제안' : '이 매장의 기록 · 운영 목표 · 직접 확인한 가격'}</small></div>{!["settlement", "employee-data", "support", "communications", "close-redelivery", "releases", "update-reviews"].includes(tab) && <div className="business-actions"><input aria-label="운영 확인 월" type="month" value={month} disabled={!!draft || busy || connectionDirty} onChange={e => setMonth(e.target.value)} /></div>}</header>
    <nav className="filter-tabs" aria-label="매장 분석 구분"><button disabled={!!draft || busy || connectionDirty} aria-pressed={tab === 'consulting'} className={tab === 'consulting' ? 'active' : ''} onClick={() => changeTab('consulting')}>{headquarters ? '매장 검토·제안' : '매장 현황·목표'}</button>
      {!headquarters && isStoreManagerActor(actor) && api.staffSettlement && <button disabled={!!draft || busy || connectionDirty} aria-pressed={tab === "settlement"} className={tab === "settlement" ? "active" : ""} onClick={() => changeTab("settlement")}>관리사 정산</button>}
      {api.employeeData && <button disabled={!!draft || busy || connectionDirty} aria-pressed={tab === "employee-data"} className={tab === "employee-data" ? "active" : ""} onClick={() => changeTab("employee-data")}>{headquarters ? "직원자료 처리 결과" : "직원자료 요청"}</button>}
      <details className="business-extended-tools" open={!["consulting", "settlement", "employee-data", "communications"].includes(tab)}><summary>본사·조사 도구</summary><div>{[['headquarters', '본사·매장 연결'], ...(api.directory ? [['directory', '매장·직원 관리']] : []), ...(headquarters && api.websiteAdministration ? [['website-members', '사이트 회원·매장']] : []), ...(api.documents ? [['documents', '안내 문서·확인']] : []), ...(headquarters && api.communications ? [['communications', '공지·실적 피드백']] : []), ...(api.support ? [['support', '불편·개선 제보']] : []), ...(headquarters && api.closeRedelivery ? [['close-redelivery', '마감 전달 재확인']] : []), ...(headquarters && api.releaseRegistration ? [['releases', '배포본 확인·제보 연결']] : []), ...(api.updateReviews ? [['update-reviews', '시험 업데이트 검토']] : []), ['sources', '외부 조사 자료']].map(([id, label]) => <button key={id} disabled={!!draft || busy || connectionDirty} aria-pressed={tab === id} className={tab === id ? 'active' : ''} onClick={() => changeTab(id)}>{label}</button>)}<button className="secondary-button" disabled={busy || !!draft || connectionDirty} onClick={() => work(syncSelected, syncMessage, { useDailyDisplay: dailyRead })}>본사 연결·전달 확인</button></div><small>서버 연결과 외부 자료는 별도 설정이 필요합니다. 매장 분석은 연결 없이 사용할 수 있습니다.</small></details>
    </nav></>}
    {error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    {entryBlocked && <p role="status">작성 중인 내용이나 진행 중인 작업을 마친 뒤 ‘{navigationItems.find(item => item.id === entryBlocked)?.label ?? "선택한 업무"}’를 다시 열어주세요.</p>}
    {parentDataVisible && (busy || recordsLoading || !data && !error) && <ConnectionProgress label={busy
      ? "요청한 작업과 결과 조회를 진행하고 있습니다."
      : headquarters ? "본사 권한과 마감 자료를 확인하고 있습니다." : "매장 운영 기록을 불러오고 있습니다."} />}
    {tab === "employee-data" && api.employeeData && <EmployeeDataCasesPanel key={`employee-data:${actor.id}:${actor.storeId}`} api={api.employeeData} actor={actor} headquarters={headquarters} onDirtyChange={setEmployeeDataDirty} />}
    {tab === "settlement" && !headquarters && api.staffSettlement && <StaffSettlementPanel key={`settlement:${actor.id}:${actor.storeId}`} api={api.staffSettlement} actor={actor} onDirtyChange={setSettlementDirty} />}
    {tab === "directory" && <HeadquartersDirectoryPanel key={`directory:${actor.id}:${actor.storeId}`} api={api.directory}
      initialSection={directoryEntry} onDirtyChange={setDirectoryDirty} onOpenConnection={() => changeTab("headquarters")} />}
    {tab === "website-members" && headquarters && api.websiteAdministration && <HeadquartersWebsiteMembers key={`website-members:${actor.id}:${actor.storeId}:${actor.authGrantId ?? ""}`} api={api.websiteAdministration} onDirtyChange={setWebsiteMembersDirty} />}
    {tab === "ai-credits" && api.directory && <AiCreditDirectoryPanel key={`ai-credits:${actor.id}:${actor.storeId}:${actor.authGrantId ?? ""}`}
      api={api.directory} actor={actor} headquarters={headquarters} onOpenPlans={() => { setDirectoryEntry("subscription-price"); changeTab("directory"); }}
      onOpenConnection={() => changeTab("headquarters")} />}
    {tab === 'program-design' && headquarters && isHeadquartersActor(actor) && <HeadquartersProgramDesign
      actor={actor} active={active} programs={programs} directory={api.directory} programCopyApi={api.programCopy ?? null} onDirtyChange={setDesignDirty} onPrepareExitChange={registerDesignExit} />}
    {tab === "documents" && <HeadquartersDocumentsPanel key={`documents:${actor.id}:${actor.storeId}`} api={api.documents} onDirtyChange={setDocumentsDirty} />}
    {tab === "support" && api.support && <HeadquartersSupportPanel key={`support:${actor.id}:${actor.storeId}`} api={api.support} onDirtyChange={setSupportDirty}
      lockedMenu={supportEntry?.scope === JSON.stringify([actor?.id ?? "", actor?.storeId ?? "", actor?.authGrantId ?? ""]) ? supportEntry.lockedMenu : null}
      onMenuConsumed={() => setSupportEntry(null)} />}
    {tab === "communications" && headquarters && api.communications && <HeadquartersCommunicationsPanel key={`communications:${actor.id}:${actor.storeId}`} api={api.communications} onDirtyChange={setCommunicationsDirty} pageTitle="공지사항" />}
    {tab === "close-redelivery" && headquarters && api.closeRedelivery && <HeadquartersCloseRedeliveryPanel key={`close-redelivery:${actor.id}:${actor.storeId}`} api={api.closeRedelivery} onDirtyChange={setCloseRedeliveryDirty} />}
    {tab === "releases" && headquarters && api.releaseRegistration && <HeadquartersReleasePanel key={`releases:${actor.id}:${actor.storeId}`} api={api.releaseRegistration} supportApi={api.support} onDirtyChange={setReleaseDirty} />}
    {tab === "update-reviews" && api.updateReviews && <UpdateReviewPanel key={`update-reviews:${actor.id}:${actor.storeId}`} api={api.updateReviews} supportApi={api.support} transferApi={api.releaseTransfers} onDirtyChange={setUpdateReviewDirty} />}
    {tab === "consulting" && data && headquarters && <HeadquartersStoreReview data={data} month={month} disabled={staleMutationData || !!draft || busy || connectionDirty}
      onPropose={beginProposal} onSources={() => changeTab("sources")} />}
    {tab === "consulting" && data && !headquarters && <>
      {data.businessReportAccess?.level === "none" && <HardNotice message="현재 기간 집계를 확인하지 못했습니다." detail="이용 가능 범위를 다시 확인해주세요. 기존 목표·가격·조사 원문은 그대로 보관됩니다." />}
      <section className="business-metrics" aria-label="이번 달 운영 요약"><Metric label="내부 판매 기록" value={businessMoney(data.report.total.amount)} /><Metric label="판매 기록 고객" value={businessPeople(data.report.total.customers)} /><Metric label="예약" value={businessCount(data.report.reservations.booked)} /><Metric label="취소" value={businessCount(data.report.reservations.cancelled)} /></section>
      <small>이 PC에 보관된 자료 기준입니다. 카드 승인액·정산액이 아니며 다른 매장 기록은 포함하지 않습니다.</small>
      <section className="settings-card"><header className="business-heading"><h2>목표와 필요한 방문 수</h2><button className="secondary-button" disabled={staleMutationData || !!draft || busy || connectionDirty || !canUseGoals} onClick={newPlan}>목표·운영 여건 설정</button></header>
        {!canUseGoals && <HardNotice message={hardMessage(data)} detail={plan ? "저장된 목표 원문은 보관되어 있지만 새 목표 계산·수정은 하드 확인 뒤 사용할 수 있습니다." : "하드 확인 뒤 목표 금액·객단가·영업일을 정하면 필요한 방문 수를 계산합니다."} />}
        {capacity ? <><div className="business-metrics"><Metric label="월 목표" value={money(plan.revenueTarget)} /><Metric label="목표에 필요한 방문" value={`${capacity.targetVisits}회 · 하루 ${capacity.dailyTarget}회`} /><Metric label="남은 목표 금액" value={money(capacity.remainingRevenue)} /><Metric label="시간상 수용 상한" value={`${capacity.maximumVisits}회`} /></div><p>{capacity.capacityExceeded ? "현재 인원·시간으로는 목표 방문 수를 수용하기 어렵습니다. 평균 객단가 또는 운영 여건을 함께 조정해주세요." : "입력한 객단가·관리시간으로 계산한 계획입니다. 실제 수요나 매출을 예측한 수치는 아닙니다."}</p></> : canUseGoals && <p>목표 금액·객단가·영업일을 정하면 필요한 방문 수를 계산합니다.</p>}
        {!canUseGoals && plan && <><div className="business-table"><table className="data-table"><thead><tr><th>기준 지역</th><th>월 목표</th><th>방문당 예상 객단가</th><th>마지막 수정</th></tr></thead><tbody><tr><td>{plan.region}</td><td>{money(plan.revenueTarget)}</td><td>{money(plan.expectedSpend)}</td><td>{new Date(plan.updatedAt).toLocaleString("ko-KR")}</td></tr></tbody></table></div>
          <div className="business-metrics" aria-label="보관된 운영 여건">
            <Metric label="월 영업일" value={plan.workingDays == null ? "기록 없음" : `${plan.workingDays}일`} />
            <Metric label="하루 실제 관리 가능 시간" value={plan.workingMinutes == null ? "기록 없음" : `${plan.workingMinutes}분`} />
            <Metric label="동시 관리 가능 인원·공간" value={plan.resources == null ? "기록 없음" : `${plan.resources}`} />
            <Metric label="평균 1회 시간" value={plan.averageDuration == null ? "기록 없음" : `${plan.averageDuration}분`} />
          </div></>}
      </section>
      {canUseHardMarket ? <ProgramConsultingPanel plan={plan} programs={programs} activity={data.programActivity} prices={data.prices} storeId={actor.storeId} />
        : <section className="settings-card"><h2>어떤 프로그램의 방문이 더 필요한가요?</h2><HardNotice message={hardMessage(data)} detail="프로그램별 목표·방문·주변 가격을 결합한 운영 제안은 하드 확인 뒤 계산합니다. 관리 기록과 기존 가격 원문은 보관됩니다." />
          {plan?.programTargets?.length > 0 && <div className="business-table"><table className="data-table"><thead><tr><th>프로그램</th><th>보관된 목표 횟수</th><th>1회 예상 금액</th></tr></thead><tbody>{plan.programTargets.map(row => {
            const program = programs.find(p => p.id === row.programId);
            return <tr key={row.programId}><th scope="row">{program?.name ?? row.programId}</th><td>{row.targetVisits}회</td><td>{money(row.expectedSpend)}</td></tr>;
          })}</tbody></table></div>}
        </section>}
      <section className="settings-card"><h2>프로그램 구성과 빈 시간</h2>{canUseDetailedReport ? <div className="business-split"><ShareBars rows={data.report.programs} /><div><h3>예약 시작 시간</h3><div className="business-hours">{data.report.reservations.hours.filter(h => h.hour >= 8 && h.hour <= 22).map(h => <div key={h.hour}><span>{h.hour}시</span><meter min="0" max={Math.max(1, ...data.report.reservations.hours.map(x => x.booked))} value={h.booked} aria-label={`${h.hour}시 예약 ${h.booked}건`} /><span>{h.booked}건</span></div>)}</div><small>예약 건수이며 해당 시간의 수익·관리 완료 수가 아닙니다.</small></div></div>
        : <HardNotice message={data.businessReportAccess?.level === "none" ? "현재 상세 분석 이용 범위를 확인하지 못했습니다." : "프로그램별 상세 분석은 미들3 이상에서 사용할 수 있습니다."}
          detail={data.businessReportAccess?.level === "none" ? "기존 목표·가격·조사 원문은 그대로 보관됩니다. 집계와 상세 분석은 이용 가능 범위를 확인한 뒤 표시합니다." : "현재 기간 합계와 보관 원문은 유지됩니다. 상세 계산은 이용 가능 범위를 확인한 뒤 표시합니다."} />}</section>
      <section className="settings-card"><header className="business-heading"><h2>주변 프로그램 가격 비교</h2><button className="secondary-button" disabled={staleMutationData || !!draft || busy || connectionDirty || !canUseRegionalPrice} onClick={() => canUseRegionalPrice && setDraft({ kind: "price", region: plan?.region ?? "범서읍 굴화리", businessName: "", programName: "", category: "", price: "", duration: 60, observedDate: shopDateKey(), sourceUrl: "", promotion: false })}>확인한 가격 등록</button></header>
        {!canUseRegionalPrice && <HardNotice message={hardMessage(data)} detail="새 가격 기록·비교 계산은 하드 확인 뒤 사용할 수 있습니다. 기존에 직접 확인한 가격 원문은 아래에서 확인할 수 있습니다." />}
        <label><input type="checkbox" checked={showHiddenPrices} onChange={e => setShowHiddenPrices(e.target.checked)} /> 숨긴 가격 포함</label>
        <div className="business-table"><table className="data-table"><thead><tr><th>업체·프로그램</th><th>시간·가격</th><th>확인일·출처</th><th>자료 관리</th></tr></thead><tbody>{data.prices.filter(p => showHiddenPrices || p.active !== false).map(p => <tr key={p.id}>
          <td>{p.businessName}<small>{p.region} · {p.programName}{p.promotion ? " · 행사 가격" : ""}{p.active === false ? " · 비교 제외" : ""}</small></td>
          <td>{p.duration}분 · {money(p.price)}{canUseRegionalPrice && <small>60분 환산 {money(Math.round(p.price * 60 / p.duration))}</small>}</td>
          <td>{p.observedDate}<small><a href={p.sourceUrl} target="_blank" rel="noopener noreferrer">공개 출처</a></small></td>
          <td><div className="business-actions"><button type="button" className="secondary-button" disabled={staleMutationData || !!draft || busy || connectionDirty || !canUseRegionalPrice} onClick={() => setDraft({ ...p })}>가격 수정</button>
            <button type="button" className="secondary-button" disabled={staleMutationData || !!draft || busy || connectionDirty || !canUseRegionalPrice} onClick={() => work(() => apiRef.current.save({ ...p, active: p.active === false }), p.active === false ? "가격을 비교 목록으로 복원했습니다." : "가격을 숨겼습니다. 이전 기록은 보관됩니다.")}>{p.active === false ? "복원" : "숨김"}</button></div></td>
        </tr>)}</tbody></table>{!data.prices.some(p => showHiddenPrices || p.active !== false) && <p>표시할 지역 가격이 없습니다. 직접 확인한 가격을 등록하거나 숨긴 가격을 확인해주세요.</p>}</div>
        <small>프로그램별 가격 비교에는 운영 목표의 지역과 일치하고 숨기지 않은 자료만 사용합니다. 가격을 수정해도 이전 내용은 이력으로 보관됩니다.</small>
      </section>
    </>}
    {tab === "headquarters" && api.connection && api.directory && <HeadquartersStartGuide key={`start:${actor.id}:${actor.storeId}`} api={api.connection} directoryApi={api.directory}
      preparedConnection={headquarters && isHeadquartersActor(actor)} disabled={Boolean(busy || draft || dailyDirty || catalogDirty || restoreDirty)} onDirtyChange={setConnectionDirty} onOpenDirectory={() => changeTab("directory")} />}
    {tab === "headquarters" && headquarters && !sidebarNavigation && api.connection && api.directory && <section className="settings-card">
      <button type="button" className="secondary-button" aria-expanded={headquartersRecordsOpen}
        disabled={!!draft || busy || connectionDirty} onClick={() => setHeadquartersRecordsOpen(value => !value)}>
        {headquartersRecordsOpen ? "마감·공유 자료 접기" : "마감·공유 자료 보기"}</button>
      <p>연결을 확인한 뒤 매장에서 받은 마감과 공유 설정을 볼 수 있습니다.</p>
    </section>}
    {tab === "headquarters" && !headquarters && parentDataVisible && api.dailyClose && <DailyClosePanel key={`daily:${actor.id}:${actor.storeId}:${actor.authGrantId ?? ""}:${generation.current}`} api={api.dailyClose} actor={actor} disabled={Boolean(busy || draft || connectionFormDirty || catalogDirty || restoreDirty)} onDirtyChange={setDailyDirty} onConfirmed={() => { reload(generation.current, true).catch(e => setError(e.message)); }} />}
    {(tab === "headquarters" || headquarters && tab === "records") && parentDataVisible && data && <>
      {data.connection.central && !data.businessBinding && <p role="status">본사 계정 연결이 필요합니다. 다른 계정의 자료는 표시하지 않으며, 기존 마감과 매장 기록은 이 PC에 그대로 보관됩니다.</p>}
      {data.unmatchedBusinessRequests > 0 && <p role="status">이전 계정·연결에서 승인한 요청 {data.unmatchedBusinessRequests}건은 원본 그대로 보관 중입니다. 현재 본사로 자동 전환하지 않습니다.</p>}
      {headquarters && data.businessBinding && <p role="status" className="business-record-freshness">
        {recordsLoading || busy ? "이전에 확인한 자료를 표시하고 있습니다 · 새 결과 확인 중"
          : recordsCheck.state === "failed" ? "새 결과를 확인하지 못했습니다 · 이전에 확인한 자료를 표시합니다"
          : "이 PC에 받은 마감 자료"}
        {recordsCheck.at && <> · 계정·매장 권한 확인 {new Date(recordsCheck.at).toLocaleString("ko-KR")}</>}
      </p>}
      {headquarters && <HeadquartersDailyCloses rows={data.remoteDailyCloses} month={month} stores={visibleStores} />}
      {headquarters && api.cashSummaries && <HeadquartersCashSummaries api={api.cashSummaries} actor={actor} month={month}
        businessBinding={data.businessBinding} dailyCloses={data.remoteDailyCloses} disabled={Boolean(busy || recordsLoading || connectionDirty)} />}
      {headquarters && <HeadquartersDailyReports rows={data.remoteDailyCloses} month={month} stores={visibleStores} knownStoreIds={visibleStoreIds} />}
      <section className="settings-card"><header className="business-heading"><h2>{headquarters ? "매장 마감 받기" : "확정 마감 전달"}</h2></header>
      {headquarters && data.connection?.central ? <p>{data.businessBinding && !recordsLoading && !busy && recordsCheck.state === "confirmed" ? "이번 조회의 본사 계정·매장 권한 확인됨" : "현재 본사 계정·매장 권한 확인 필요"} · 이 PC에서 확인할 수 있는 마감 {(data.remoteDailyCloses ?? []).length}건</p>
        : <p>{{ connected: "본사 연결 확인", not_configured: "본사 연결 미설정", waiting: "본사 연결 대기 · 로컬 업무 가능" }[data.connection?.status] ?? "본사 확인 전"} · 전달 대기 {(data.dailyCloses ?? []).filter(r => r.state === "pending").length}건 · 수신 확인 {(data.dailyCloses ?? []).filter(r => r.state === "acknowledged").length}건</p>}
      <small>매출·프로그램·예약 빈도와 직원 이름/실적만 포함합니다. 고객 이름·연락처·차트·녹음은 보내지 않습니다.</small>
      <div className="business-actions"><label><input type="checkbox" checked={data.automation.enabled} disabled={staleMutationData || busy || !!draft || connectionDirty} onChange={e => work(async () => {
        await apiRef.current.save({ ...data.automation, enabled: e.target.checked }); window.dispatchEvent(new Event("bc-business-automation"));
      }, "자동 확인 설정을 저장했습니다.")} />관리자 로그인 중 {headquarters ? "매장 마감 자동 수신" : "본사 새 소식 자동 확인"}</label><label>확인 간격<select value={data.automation.intervalMinutes} disabled={staleMutationData || busy || !!draft || connectionDirty} onChange={e => work(() => apiRef.current.save({ ...data.automation, intervalMinutes: Number(e.target.value) }), "확인 간격을 저장했습니다.")}>{[5, 15, 30].map(n => <option value={n} key={n}>{n}분</option>)}</select></label></div>
      <small>이 설정은 새 소식 확인용입니다. 확정하여 PC 전달 대기함에 맡긴 마감은 별도로 전달을 이어갑니다. 새 마감·과거 월 집계는 자동 생성하거나 보내지 않습니다.</small>
      {data.connection.dailyDelivery?.awaitingAuthority > 0 && <p role="status">아직 대기함에 맡기지 못한 {data.connection.dailyDelivery.awaitingAuthority}건은 확정한 관리자로 로그인해 전달을 확인해주세요. 원본은 이 PC에 보관되어 있습니다.</p>}
      {data.connection.dailyDelivery?.held > 0 && <p role="status">확인이 필요한 전달 {data.connection.dailyDelivery.held}건 · 해당 날짜의 마감에서 사유를 확인해주세요.</p>}
      {data.connection.dailyDelivery?.centralTransitionPending && <p role="status">중앙 계정용 자동 마감 전송은 연결 작업 중입니다. 확정 마감 원본은 PC에 보관되며 기존 대기건을 새 본사로 자동 전환하지 않습니다.</p>}
      <small>{headquarters && data.connection?.central ? "전체 자료 연결의 마지막 확인 (위 마감 조회와 별도)" : "확정 마감 전달 상태의 마지막 확인"} {(headquarters ? data.connection.checkedAt : data.connection.closeCheckedAt ?? data.connection.checkedAt) ? new Date(headquarters ? data.connection.checkedAt : data.connection.closeCheckedAt ?? data.connection.checkedAt).toLocaleString("ko-KR") : "아직 없음"}</small>
      <BusinessServerStatus connection={data.connection} />
      {api.connection && !api.directory && <HeadquartersConnectionPanel key={`${actor.id}:${actor.storeId}`} api={api.connection} disabled={Boolean(busy || draft || dailyDirty || catalogDirty || restoreDirty)} onDirtyChange={setConnectionDirty} onApplied={() => { setMessage("본사 연결 설정 보관 완료 · 실제 연결은 별도 확인해주세요."); }} />}
      {data.report.staff.length > 0 && <div className="business-table"><table className="data-table"><thead><tr><th>직원</th><th>판매 기록 수</th><th>내부 판매 금액</th></tr></thead><tbody>{data.report.staff.map(s => <tr key={s.staffId}><td>{s.name}</td><td>{s.records}건{s.records < 10 && <small>자료 적음</small>}</td><td>{money(s.amount)}</td></tr>)}</tbody></table></div>}</section>
      {isHeadquartersActor(actor) && <><div aria-label="이 본사 PC의 실적 사본 정리 반영 결과">
        {(data.financialCopyResults ?? []).map(result => <div key={result.id}>
          <p role={result.status === "applied" ? "status" : "alert"}>{storeLabel(result.sourceStoreId)} · {result.financialKind === "monthly" ? "월별 보고" : "일별 마감"} · {result.status === "applied" ? `매장 처리 증명 확인 · 이 PC 사본 ${result.updatedCopies}개 반영` : result.status === "failed" ? "증명 확인 또는 PC 저장 실패 · 사본 반영 미확인" : `사본 반영 미확인 ${result.unverified}개 · 출처 또는 저장 상태를 별도 확인해주세요.`} · {new Date(result.checkedAt).toLocaleString("ko-KR")}</p>
          {result.status !== "applied" && typeof api.recheckFinancialCopy === "function" && data.businessBinding && data.centralRole === "hq" && <button className="secondary-button"
            aria-label={`${storeLabel(result.sourceStoreId)} ${result.financialKind === "monthly" ? "월별 보고" : "일별 마감"} 처리 결과 다시 확인`}
            disabled={Boolean(busy || recordsLoading || draft || connectionDirty)}
            onClick={() => work(() => apiRef.current.recheckFinancialCopy({ sourceStoreId: result.sourceStoreId, financialKind: result.financialKind }), "선택한 자료의 확인 결과를 갱신했습니다.")}>{busy ? "작업 처리 중…" : recordsLoading ? "결과 확인 중…" : "다시 확인"}</button>}
        </div>)}
        <small>매장의 명시 실행 증명을 다음 정상 연결에서 확인해 이 PC 사본에 반영합니다. 다른 계정 원문은 표시하지 않으며, 접속하지 않은 PC·다른 출처·외부 사본은 처리 완료로 확인하지 않습니다.</small>
      </div><details><summary>이전 방식의 월 집계 · 별도 참고</summary><small>일별 확정 마감과 합산하지 않습니다.</small><HeadquartersReports reports={data.remoteReports} month={month} /></details></>}
      <StoreCatalogSharePanel key={`catalog:${actor.id}:${actor.storeId}`} api={api.catalog} actor={actor} rows={data.catalogShares} catalogs={data.remoteCatalogs} stores={data.connection.stores} storeLabel={storeLabel}
        disabled={Boolean(busy || draft || dailyDirty || connectionFormDirty || restoreDirty)} onDirtyChange={setCatalogDirty} onChanged={() => reload(generation.current, true).catch(e => setError(e.message))} />
      <StoreCatalogRestorePanel key={`restore:${actor.id}:${actor.storeId}`} api={api.catalogRestore} actor={actor} rows={data.catalogRestores}
        disabled={Boolean(busy || draft || dailyDirty || connectionFormDirty || catalogDirty)} onDirtyChange={setRestoreDirty} onChanged={() => reload(generation.current, true).catch(e => setError(e.message))} />
      <section className="settings-card"><header className="business-heading"><h2>프로그램 제안 · 매장 확인</h2>{isHeadquartersActor(actor) && <button className="secondary-button" disabled={staleMutationData || busy || !!draft || connectionDirty || data.connection.central && data.centralRole !== "hq"} onClick={() => {
        const entry = [...policyCatalogs].find(([, items]) => items.length);
        if (entry) beginProposal(entry[0], entry[1][0]);
        else setError("매장에서 공유한 프로그램 설정을 먼저 받아주세요.");
      }}>본사 제안 작성</button>}</header>
        {!data.policies.length && <p>받은 제안이 없습니다. 기존 매장 가격·행사는 그대로 유지됩니다.</p>}
        {data.policies.map(p => <article className="business-policy" key={p.id}><div><strong>{p.programName}</strong><p>{money(p.price)} · {p.duration}분</p><small>{storeLabel(p.targetStoreId ?? actor.storeId)} · {p.reason} · {labels[p.status]}{p.syncState === "pending" ? " · 전달 대기" : p.syncState === "held" ? " · 공유 설정 변경으로 전달 보류 · 최신 목록으로 새 제안 작성" : ""}</small></div>{p.status === "offered" && (!p.targetStoreId || p.targetStoreId === (data.ownStoreId ?? actor.storeId)) && (!data.connection.central || data.centralRole === "director") && <button className="secondary-button" disabled={staleMutationData || !!draft || busy || connectionDirty} onClick={() => setDraft({ kind: "decision", id: p.id, revision: p.revision, programName: p.programName, price: p.price, duration: p.duration, decision: "decline", reason: "", confirmed: false, businessBinding: data.businessBinding })}>매장에서 확인</button>}</article>)}
      </section>
    </>}
    {tab === "sources" && data && <ConsultingSources plans={data.connection?.plans} research={data.research} busy={busy || !!draft}
      canFetch={headquarters || canUsePublicAdvice} unavailableMessage={hardMessage(data)}
      onFetch={(planId, options) => work(() => apiRef.current.fetchResearch(planId, options), "출처와 조회 조건을 함께 보관했습니다. 이전 결과도 유지됩니다.")}>{children}</ConsultingSources>}
    {draft && <section ref={editorRef} className="settings-card business-editor" aria-label="운영 설정 작성"><h2>{{ plan: "운영 목표", price: "공개 가격 기록", policy: "본사 프로그램 제안", decision: "매장 적용 확인" }[draft.kind]}</h2>
      <form onSubmit={e => { e.preventDefault(); work(() => draft.kind === "decision" ? apiRef.current.decidePolicy(draft) : apiRef.current.save(draft), draft.kind === "decision" ? "매장 확인 결과를 보관했습니다." : "운영 내용을 이 PC에 보관했습니다."); }}>
      <div className="business-fields">
        {draft.kind === "plan" && <><Text label="기준 지역" field="region" draft={draft} set={setDraft} /><Won label="월 목표 금액" field="revenueTarget" draft={draft} set={setDraft} /><Won label="방문당 예상 객단가" field="expectedSpend" draft={draft} set={setDraft} />{[["workingDays", "월 영업일"], ["workingMinutes", "하루 실제 관리 가능 시간(분)"], ["resources", "동시 관리 가능 인원·공간"], ["averageDuration", "평균 1회 시간(분)"]].map(([field, label]) => <Text key={field} type="number" {...{field,label,draft}} set={setDraft} />)}</>}
        {draft.kind === "price" && <>{[["region", "지역"], ["businessName", "공개 업체명"], ["programName", "프로그램"], ["sourceUrl", "공개 출처 주소"], ["observedDate", "확인일"]].map(([field,label]) => <Text key={field} {...{field,label,draft}} type={field === "observedDate" ? "date" : "text"} set={setDraft} />)}<Won label="확인 가격" field="price" draft={draft} set={setDraft} /><Text label="시간(분)" field="duration" type="number" draft={draft} set={setDraft} /><label><input type="checkbox" checked={draft.promotion} onChange={e => setDraft({ ...draft, promotion: e.target.checked })} />행사 가격</label></>}
        {draft.kind === "policy" && <><label>제안을 받을 매장<select value={draft.targetStoreId} onChange={e => setDraft({ ...draft, ...proposalFields(e.target.value, policyCatalogs.get(e.target.value)?.[0]) })}>{[...policyCatalogs].map(([storeId, items]) => <option key={storeId} value={storeId} disabled={!items.length}>{storeLabel(storeId)}{!items.length ? " · 프로그램 없음" : ""}</option>)}</select></label>
          <label>프로그램<select required value={draft.programId} onChange={e => setDraft({ ...draft, ...proposalFields(draft.targetStoreId, policyPrograms.find(p => p.id === e.target.value)) })}>{policyPrograms.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select></label><Won label="제안 가격" field="price" draft={draft} set={setDraft} /><Text label="제안 시간(분)" type="number" field="duration" draft={draft} set={setDraft} /><Text label="제안 사유" field="reason" draft={draft} set={setDraft} /><p>받은 프로그램 버전을 기준으로 제안합니다. 실제 변경은 해당 매장에서 확인한 뒤 적용됩니다.</p></>}
        {draft.kind === "decision" && <><p>{draft.programName} · {money(draft.price)} · {draft.duration}분</p><label>매장 결정<select value={draft.decision} onChange={e => setDraft({ ...draft, decision: e.target.value, confirmed: false })}><option value="decline">현재 매장 설정 유지</option><option value="apply">제안 가격·시간 적용</option></select></label><Text label="확인 사유" field="reason" draft={draft} set={setDraft} /><label><input type="checkbox" checked={draft.confirmed} onChange={e => setDraft({ ...draft, confirmed: e.target.checked })} />현재 행사와 가격을 확인했습니다.</label></>}
        {draft.kind === "price" && <label>비교할 우리 프로그램<select value={draft.programId ?? ""} onChange={e => setDraft({ ...draft, programId: e.target.value })}><option value="">가격만 보관</option>{programs.filter(p => p.storeId === actor.storeId && !p.deletedAt).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      </div>{draft.kind === "plan" && <ProgramTargetEditor draft={draft} setDraft={setDraft} programs={programs.filter(p => p.storeId === actor.storeId)} disabled={busy} />}
      <div className="business-actions"><button type="button" disabled={busy} className="secondary-button" onClick={() => setDraft(null)}>작성 취소</button><button className="primary-button" disabled={busy || (draft.kind === "decision" && !draft.confirmed)}>{busy ? "저장 중…" : draft.kind === "policy" ? "매장 확인 제안으로 저장" : "확인하고 저장"}</button></div></form>
    </section>}
  </div>;
}
function Metric({ label, value }) { return <div><small>{label}</small><strong>{value}</strong></div>; }
function HardNotice({ message, detail }) {
  return <div className="business-source-note" role="status"><strong>{message}</strong>{detail && <p>{detail}</p>}</div>;
}
function Text({ label, field, draft, set, type = "text" }) { return <label>{label}<input type={type} required value={draft[field]} onChange={e => set({ ...draft, [field]: e.target.value })} /></label>; }
function Won({ label, field, draft, set }) { return <MoneyField label={label} value={draft[field]} onChange={value => set({ ...draft, [field]: value })} />; }
function ShareBars({ rows }) { const total = rows.reduce((sum, r) => sum + r.amount, 0); return <div><h3>프로그램별 내부 판매 비중</h3>{rows.length ? rows.map(r => <div className="business-share" key={r.programId}><span>{r.name}</span><meter min="0" max={total || 1} value={r.amount} aria-label={`${r.name} ${total ? Math.round(r.amount / total * 100) : 0}%`} /><span>{money(r.amount)}</span></div>) : <p>판매 기록이 아직 없습니다.</p>}</div>; }
