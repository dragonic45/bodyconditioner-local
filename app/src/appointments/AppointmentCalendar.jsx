import { WorkbookExportButton } from '../WorkbookExportButton.jsx';
import { appointmentWorkbook } from '../domain/businessWorkbookReports.js';
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { STORE_DEVELOPMENT_DISTRIBUTION } from "../domain/appEdition.js";
import { ArrowClockwise, CaretLeft, CaretRight, GearSix, MapPinLine, Plus, X } from "@phosphor-icons/react";
import { addDays, appointmentTargets, calendarDays, dateKey, dayOfWeek, minuteLabel, parseTime } from "../domain/localAppointments.js";
import { shopDateKey } from "../shopDate.js";
import { isStaffManager } from "../staffRoute.js";
import { isCustomerListArchived } from "../domain/customerListArchive.js";
import { AppointmentSettings } from "./AppointmentSettings.jsx";
import { useAppointmentData } from "./useAppointmentData.js";
import "./appointments.css";
import { bundleAppointmentSegments } from "../domain/bundleExchange.js";
import { detectDeviceKind } from "../deviceKind.js";
import { AppointmentReview } from "./AppointmentReview.jsx";
import { AppointmentInspection, CompactCalendar, MonthCalendar, TimeCalendar } from "./AppointmentViews.jsx";
import { LOCAL_DISTRIBUTION } from "../domain/appEdition.js";
import { SmartPlaceShortcut } from "./SmartPlaceShortcut.jsx";
import { useAppointmentCreationAvailability } from "./useAppointmentCreationAvailability.js";
import { CustomerBasicRegistration } from "../CustomerBasicRegistration.jsx";
import { appointmentDurationLabel } from './calendarPresentation.js';
import { DEVELOPMENT_FIELD_VISITS } from '../domain/appEdition.js';
import { canonicalFieldVisitNaverUrl } from '../domain/fieldVisit.js';
import { FieldVisitAddressFields, FieldVisitSchedule } from './FieldVisitSchedule.jsx';

const BookingButton = STORE_DEVELOPMENT_DISTRIBUTION ? lazy(() => import("./BookingButton.jsx")) : null;
const dayNames = ["일", "월", "화", "수", "목", "금", "토"];
const dateLabel = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))} ${dayNames[dayOfWeek(date)]}`;
const fieldNumber = (value) => value === "" ? "" : Number(value);
const scopedRevisions = (records, selected, scope) => Object.fromEntries(appointmentTargets(records, selected, scope).map((r) => [r.id, r.revision]));
const segmentDraft = (program, settings) => ({ programId: program?.id ?? "", duration: Number(program?.duration) || 60,
  buffer: Number(program?.preparationMinutes) || 0, therapistId: settings.therapists.find((r) => r.active)?.id ?? "", roomId: settings.rooms.find((r) => r.active)?.id ?? "" });
const creationUnknownMessages = {
  session: "현재 로그인 또는 매장 연결 정보가 바뀌었습니다. 로그인 상태를 확인한 뒤 이용 상태를 다시 확인해주세요.",
  connection: "본사 연결 또는 현재 PC 인증을 확인하지 못했습니다. 연결 상태를 확인한 뒤 ‘이용 상태 확인’을 눌러주세요.",
  delayed: "이용 상태 확인 응답이 늦어 완료 여부를 확인하지 못했습니다. 잠시 뒤 ‘이용 상태 확인’을 눌러주세요.",
  permission: "현재 로그인 권한으로 이용 상태 확인을 완료하지 못했습니다. 매장관리자에게 확인해주세요.",
  response: "이용 상태 응답을 검증하지 못했습니다. 현재 PC 연결을 확인한 뒤 이용 상태를 다시 확인해주세요.",
  clock: "PC 시각과 이용 상태의 확인 시각이 맞지 않아 현재 이용 가능 여부를 확인하지 못했습니다. PC 시각과 연결 상태를 확인해주세요.",
  expired: "이용 상태의 마지막 확인 시간이 지났습니다. 현재 신규 예약 가능 여부는 미확인입니다. 저장 전에 이용 상태를 다시 확인해주세요.",
};
function creationMessage(creation) {
  if (creation.checking) return creation.slow ? "확인이 예상보다 오래 걸리고 있습니다. 같은 확인 요청을 기다리는 중이며 완료되면 결과를 표시합니다." : "신규 예약 이용 상태를 확인하고 있습니다.";
  if (creation.kind === "allowed") return "신규 예약을 추가할 수 있습니다.";
  if (creation.kind === "plan_limited") return `현재 ${creation.planId === "light" ? "라이트" : "무료 기본형"}에서는 신규 예약을 추가할 수 없습니다. 신규 예약은 미들1 이상에서 사용할 수 있습니다. 기존 예약은 열어 수정·취소할 수 있습니다.`;
  if (creation.kind === "restricted") return "현재 확인된 이용 상태로는 신규 예약을 추가할 수 없습니다. 이용 상태를 다시 확인해주세요. 기존 예약은 열어 수정·취소할 수 있습니다.";
  return creationUnknownMessages[creation.reason] ?? "신규 예약 이용 상태를 아직 확인하지 못했습니다. ‘이용 상태 확인’을 눌러주세요. 입력은 가능하며 저장할 때 다시 확인합니다.";
}

export function AppointmentCalendar({ deviceKind = detectDeviceKind(), api, actor, role, customers, programs, staffMembers, ready, onDirtyChange, widgetTarget, onWidgetHandled, onCustomerWorkflow = null, saveCustomerBasic = null, archivedCustomers = [], registrationScope = "", initialDate = null, onDateChange = null, fieldVisitActive = false }) {
  const model = useAppointmentData(api, `${actor?.storeId}:${actor?.id}:${actor?.authGrantId}`, ready);
  const creation = useAppointmentCreationAvailability(api, actor, ready);
  const creationBlocked = creation.checking || creation.blocked;
  const creationNoticeId = useId();
  const creationDescriptionId = creation.visible ? creationNoticeId : undefined;
  const [day, setDay] = useState(() => { try { return initialDate ? dateKey(initialDate) : shopDateKey(new Date()); } catch { return shopDateKey(new Date()); } });
  useEffect(() => { onDateChange?.(day); }, [day, onDateChange]);
  const [view, setView] = useState(() => window.matchMedia?.("(max-width: 700px)")?.matches ? "day" : "week");
  const [visitView, setVisitView] = useState(() => Boolean(api?.fieldVisitPreview));
  const phoneVisit = deviceKind === 'android_foldable';
  const desktopVisit = ['desktop_client', 'windows_tablet'].includes(deviceKind);
  const visitsAvailable = DEVELOPMENT_FIELD_VISITS && fieldVisitActive && actor?.authenticated === true
    && ['director', 'therapist'].includes(actor.role) && (desktopVisit || phoneVisit);
  const editVisits = visitsAvailable && desktopVisit && actor.role === 'director';
  const showVisits = visitsAvailable && visitView;
  const [group, setGroup] = useState("therapists");
  const [filter, setFilter] = useState("");
  const [showCancelled, setShowCancelled] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const [inspection, setInspection] = useState(null);
  const pageRef = useRef(null), calendarRef = useRef(null);
  const [calendarSize, setCalendarSize] = useState({ width: 1024, height: 440 });
  const [editor, setEditor] = useState(null);
  const currentEditorRef = useRef(editor); currentEditorRef.current = editor;
  const registrationOpener = useRef(null), registrationButton = useRef(null), registrationEditor = useRef(null);
  const setRegistrationOpener = useCallback(open => { registrationOpener.current = open; }, []);
  const [registrationDirty, setRegistrationDirty] = useState(false);
  const customerRegistrationScope = JSON.stringify([registrationScope, actor?.storeId, actor?.id, actor?.authGrantId, role, !!ready]);
  const registrationScopeRef = useRef(customerRegistrationScope); registrationScopeRef.current = customerRegistrationScope;
  useEffect(() => { registrationEditor.current = null; setRegistrationDirty(false); }, [customerRegistrationScope]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [reviewDirty, setReviewDirty] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [bookingDirty,setBookingDirty] = useState(false);
  const dirty = settingsDirty || reviewDirty || registrationDirty || !!editor?.dirty || busy || bookingDirty;
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const guard = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  const discard = () => !busy && (!dirty || window.confirm("저장하지 않은 예약 변경을 버리고 이동할까요?"));
  const data = model.data;
  useLayoutEffect(() => {
    const page = pageRef.current, calendar = calendarRef.current;
    if (!page || !calendar) return;
    let frame;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const pageRect = page.getBoundingClientRect(), rect = calendar.getBoundingClientRect();
        // Content-relative top stays stable when the page is scrolled to an editor.
        const top = rect.top - pageRect.top + page.scrollTop;
        const height = Math.max(280, Math.floor(Math.min(pageRect.height, window.innerHeight - pageRect.top) - top - 24));
        const width = Math.floor(rect.width);
        setCalendarSize(old => old.width === width && old.height === height ? old : { width, height });
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(page); observer.observe(calendar);
    for (const child of page.children) if (!child.classList.contains("appointment-layout")) observer.observe(child);
    window.addEventListener("resize", measure); window.visualViewport?.addEventListener("resize", measure); measure();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener("resize", measure); window.visualViewport?.removeEventListener("resize", measure); };
  }, [!!data, data?.settings.configured, settingsOpen, showVisits, !!editor, view, message, data?.exchange?.review, creation.kind, creation.checking]);
  useEffect(() => {
    if (!widgetTarget || !data || dirty) return;
    if (widgetTarget.action === "create" && creation.checking) return;
    try {
      const date = dateKey(widgetTarget.date);
      setDay(date); setView("day"); setVisitView(false);
      if (widgetTarget.action === "create" && data.settings.configured && !creation.blocked) {
        const customer = widgetTarget.customerId ? customers.find(c => c.id === widgetTarget.customerId && c.storeId === actor.storeId && !c.deletedAt && !isCustomerListArchived(c)) : null;
        if (widgetTarget.customerId && !customer) throw new Error("고객 확인 필요");
        const program = programs.find(p => p.storeId === actor.storeId && !p.deletedAt && p.active !== false);
        setSettingsOpen(false);
        setEditor({ date, start: data.settings.week[dayOfWeek(date)].open, customerId: customer?.id ?? "", segments: [segmentDraft(program, data.settings)],
          repeatCount: 1, intervalWeeks: 1, note: "", reason: "", scope: "one", settingsRevision: data.settings.revision, dirty: false });
      }
    } catch { setMessage("선택한 날짜와 고객을 다시 확인해주세요."); }
    onWidgetHandled?.();
  }, [widgetTarget, data, dirty, programs, customers, actor.storeId, onWidgetHandled, creation.checking, creation.blocked]);
  const days = useMemo(() => calendarDays(day, view), [day, view]);
  const smartPlace = !LOCAL_DISTRIBUTION && ["desktop_client", "windows_tablet"].includes(deviceKind)
    ? <SmartPlaceShortcut key={`${actor?.storeId}:${actor?.id}:${actor?.authGrantId}`} /> : null;
  if (!data) return <div className="workspace-page appointments-page"><p role={model.error ? "alert" : "status"}>{model.error ? "예약을 불러오지 못했습니다. 저장된 내용은 유지됩니다." : "예약 달력 준비 중…"}</p><div className="appointment-toolbar-actions"><button className="secondary-button" onClick={model.refresh} disabled={model.loading}>다시 확인</button>{smartPlace}</div></div>;
  const { settings, records, events } = data;
  const catalog = programs.filter((p) => !p.deletedAt && p.active !== false && p.storeId === actor.storeId);
  const localCustomers = customers.filter((c) => !c.deletedAt && !isCustomerListArchived(c) && c.storeId === actor.storeId);
  const openCustomerRegistration = () => {
    if (!ready || busy || registrationDirty || !saveCustomerBasic || !editor || editor.status === "cancelled") return;
    registrationEditor.current = editor;
    registrationOpener.current?.();
  };
  const selectRegisteredCustomer = (customer) => {
    if (registrationScopeRef.current !== customerRegistrationScope || currentEditorRef.current !== registrationEditor.current
      || !customer || customer.storeId !== actor.storeId || customer.deletedAt || isCustomerListArchived(customer)) return false;
    const target = registrationEditor.current;
    setEditor(current => current === target ? { ...current, customerId: customer.id, customerName: customer.name, dirty: true } : current);
    return true;
  };
  const validDay = (date) => { try { dateKey(date); return true; } catch (error) { setMessage(error.message); return false; } };
  const selectDay = (date) => { if (validDay(date)) setDay(date); };
  const openNew = (date, start = settings.week[dayOfWeek(date)].open, resourceId = "", visit = false) => {
    if (creationBlocked) return false;
    if (!validDay(date) || !discard()) return false;
    const first = segmentDraft(catalog[0], settings);
    if (resourceId) first[group === "therapists" ? "therapistId" : "roomId"] = resourceId;
    if (visit) first.therapistId = settings.therapists.find(person => person.active && person.staffId)?.id ?? first.therapistId;
    setEditor({ date, start, customerId: "", segments: [first], repeatCount: 1, intervalWeeks: 1, note: "", reason: "", scope: "one", settingsRevision: settings.revision, dirty: false,
      ...(visit ? { fieldVisit: { address: '', point: null }, fieldVisitEdited: true } : {}) });
    setMessage(""); return true;
  };
  const openRecord = (record) => {
    if (!discard()) return false;
    setEditor({ ...structuredClone(record), settingsRevision: settings.revision, sourceRecord: structuredClone(record), sourceRecords: structuredClone(records.filter((r) => r.seriesId === record.seriesId)), scope: "one", reason: "", dirty: false }); setMessage(""); return true;
  };
  const inspectRecord = record => setInspection({ id: record.id });
  const inspectDay = (date, resourceId) => setInspection({ date, resourceId, resourceKey: group === "therapists" ? "therapistId" : "roomId" });
  const editFromInspection = action => {
    if (!action()) return;
    setInspection(null);
    requestAnimationFrame(() => pageRef.current?.querySelector('.appointment-editor > header > button')?.focus());
  };
  const compact = calendarSize.width < 720;
  const save = async (input) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      if (input.fieldVisit) {
        const { naverMapUrl, ...destination } = input.fieldVisit;
        const pasted = naverMapUrl?.trim();
        if (pasted) {
          let mapUrl = canonicalFieldVisitNaverUrl(pasted);
          if (!mapUrl && /^https:\/\/naver\.me\/[A-Za-z0-9]{1,24}\/?$/.test(pasted) && !api.fieldVisitPreview) {
            const { invoke } = await import('@tauri-apps/api/core');
            mapUrl = canonicalFieldVisitNaverUrl(await invoke('resolve_field_visit_naver_link', { link: pasted }).catch(() => null));
          }
          if (!mapUrl) throw new Error('네이버지도에서 장소 공유 링크를 다시 복사해 주세요.');
          destination.naverMapUrl = mapUrl;
        }
        input = { ...input, fieldVisit: destination };
      }
      const result = await model.commit(input);
      const savedVisit = input.action !== 'cancel' && result.records.some(record => record.fieldVisit);
      if (savedVisit && editVisits) { setVisitView(true); setDay(result.records[0].date); }
      setEditor(null); setMessage(`${result.records.length}건 ${input.action === "cancel" ? "취소" : "저장"} 완료 · 이 기기에 보관됨`);
    } finally { busyRef.current = false; setBusy(false); }
  };
  const filtered = records.filter((r) => (showCancelled || r.status !== "cancelled") && (!filter || r.segments.some((p) => p[group === "therapists" ? "therapistId" : "roomId"] === filter)));
  const periodRecords = filtered.filter((r) => view === "month" ? r.date.slice(0, 7) === day.slice(0, 7) : days.includes(r.date));
  const movePeriod = (direction) => {
    if (showVisits) selectDay(addDays(day, direction));
    else if (view === "month") { const date = new Date(`${day.slice(0, 7)}-01T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() + direction); selectDay(date.toISOString().slice(0, 10)); }
    else selectDay(addDays(day, direction * (view === "week" ? 7 : 1)));
  };
  return <div ref={pageRef} className="workspace-page appointments-page">
    <header className="appointment-toolbar"><div className="appointment-date-controls"><button type="button" aria-label="이전 기간" onClick={() => movePeriod(-1)}><CaretLeft /></button><button type="button" onClick={() => setDay(shopDateKey(new Date()))}>오늘</button><button type="button" aria-label="다음 기간" onClick={() => movePeriod(1)}><CaretRight /></button><input aria-label="예약 기준일" type="date" min="2000-01-01" max="2199-12-31" value={day} onChange={(e) => e.target.value && e.target.validity.valid && selectDay(e.target.value)} /></div>
      {visitsAvailable && <div className="appointment-view-switch" role="group" aria-label="예약 종류 보기">
        <button type="button" aria-pressed={!showVisits} onClick={() => { if (discard()) { setEditor(null); setInspection(null); setSettingsOpen(false); setVisitView(false); } }}>예약 달력</button>
        <button type="button" aria-pressed={showVisits} onClick={() => { if (discard()) { setEditor(null); setInspection(null); setSettingsOpen(false); setVisitView(true); } }}><MapPinLine aria-hidden="true" />{phoneVisit ? '내 방문' : '방문 일정'}</button>
      </div>}
      {!showVisits && <div className="appointment-view-switch" role="group" aria-label="달력 보기">{[["day", "일간"], ["week", "주간"], ["month", "월간"]].map(([id, label]) => <button type="button" key={id} aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}</div>}
      <div className="appointment-toolbar-actions">{!showVisits && smartPlace}
        {!showVisits && desktopVisit && BookingButton && api?.bookingInbox && <Suspense fallback={null}>
          <BookingButton key={customerRegistrationScope} client={api.bookingInbox} settings={settings} records={records}
            customers={localCustomers} programs={catalog} onDirtyChange={setBookingDirty}
            disabled={!ready || !!editor || settingsOpen || registrationDirty || busy || reviewDirty} />
        </Suspense>}
        <button type="button" aria-label="예약 새로고침" onClick={model.sync} disabled={model.loading}><ArrowClockwise /></button>{(!showVisits || editVisits) && isStaffManager(role) && <button type="button" className="secondary-button" onClick={() => { if (discard()) { setEditor(null); setSettingsOpen((v) => !v); } }}><GearSix />운영 설정</button>}
        {(!showVisits || editVisits) && <button type="button" className="primary-button" disabled={!settings.configured || settingsOpen || creationBlocked} aria-describedby={creationDescriptionId} onClick={() => openNew(day, undefined, '', showVisits)}><Plus />{showVisits ? '방문 예약 추가' : '예약 추가'}</button>}
      </div>
    </header>
    {!editor && creation.visible && <CreationNotice creation={creation} id={creationNoticeId} />}
    {model.error && <p className="appointment-error" role="alert">최신 목록 확인이 안 됐습니다. 입력·저장한 내용은 유지됩니다. ‘예약 새로고침’을 눌러주세요.</p>}
    {message && <p className="appointment-success" role="status">{message}</p>}
    {data.exchange?.code === "APPOINTMENT_DEPENDENCY_PENDING" && <p className="appointment-hint">새 고객·프로그램을 먼저 전달 중입니다. 예약은 보관되어 있으며 이후 자동으로 다시 전달합니다.</p>}
    {data.migration?.required && <section className="appointment-warning"><strong>업데이트 전 예약의 연결 기준 확인</strong><p>기존 예약 {data.migration.legacyIds.length}건은 원본을 보관하고 있습니다. 최초 기준은 PC에서 등록하며, 휴대폰의 다른 예약을 자동으로 덮어쓰지 않습니다.</p>
      {isStaffManager(role) && ["desktop_client", "windows_tablet"].includes(detectDeviceKind()) && <button type="button" className="secondary-button" disabled={busy || dirty || !data.migration.canStart} onClick={async () => {
        if (!window.confirm("현재 PC의 예약·운영 설정을 최초 연결 기준으로 등록할까요? 기존 변경 이력은 보관됩니다.")) return;
        setBusy(true); try {
          await model.adoptBaseline({ records, settings, cursor: data.migration.cursor, confirmed: true, reason: "기존 PC 예약·운영 설정을 최초 연결 기준으로 확인" });
          setMessage("PC 기준 등록 요청을 보관했습니다. 수신 결과는 예약 새로고침으로 확인할 수 있습니다.");
        } catch (error) { setMessage(error.message); } finally { setBusy(false); }
      }}>현재 PC 예약으로 연결 시작</button>}
      {!data.migration.canStart && <small>{data.migration.pendingBaseline ? "PC 기준 등록 전달 대기" : "새로고침으로 PC 연결 상태를 확인해주세요. 이미 연결된 예약과 다른 원본은 별도로 조정합니다."}</small>}
    </section>}
    {data.exchange?.review > 0 && <AppointmentReview data={data} onReview={model.review} onDirtyChange={setReviewDirty} disabled={busy || settingsDirty || !!editor?.dirty} />}
    {data.migration?.canReconcile && isStaffManager(role) && <AppointmentReview legacy data={data} onReview={model.adoptLegacy} onDirtyChange={setReviewDirty} disabled={busy || settingsDirty || !!editor?.dirty || data.exchange?.review > 0} />}
    {data.retainedOriginals?.length > 0 && <details className="appointment-hint"><summary>달력에서 분리 보관한 원본 {data.retainedOriginals.length}건</summary>{data.retainedOriginals.map(r => <p key={r.id}>{r.date} {minuteLabel(r.start)} · {r.customerName} · {r.segments.map(s => s.programName).join(" → ")}</p>)}</details>}
    {settingsOpen ? <AppointmentSettings allowColors={["desktop_client", "windows_tablet"].includes(deviceKind)} settings={settings} records={records} staffMembers={staffMembers} onSave={(input) => model.commit(input, true)} onDirtyChange={setSettingsDirty} onClose={() => { if (discard()) setSettingsOpen(false); }} /> : showVisits ?
      <FieldVisitSchedule records={records} settings={settings} actor={actor} date={day} phone={phoneVisit} preview={api.fieldVisitPreview} onEdit={editVisits ? openRecord : null} /> : <>
      <div className="appointment-subtoolbar"><div className="appointment-period-title"><strong>{view === "month" ? `${day.slice(0, 4)}년 ${Number(day.slice(5, 7))}월` : view === "week" ? `${dateLabel(days[0])} – ${dateLabel(days[6])}` : dateLabel(day)} <span>예약 {periodRecords.filter((r) => r.status !== "cancelled").length}건</span></strong>
        <p role="status" className="appointment-hint appointment-sync-status">{data.exchange?.status === "sending" ? "예약을 전달하고 있습니다." : data.exchange?.pending ? `전달 대기 ${data.exchange.pending}건 · 기기에 보관됨` : data.exchange?.status === "confirmed" ? "연결된 PC 예약을 확인했습니다." : "이 기기에 저장된 예약입니다."}{data.exchange?.code ? " 연결되면 다시 전달합니다." : ""}</p></div>
        <div className="appointment-display-controls">{view !== "month" && !compact && <div className="appointment-scale-switch" role="group" aria-label="시간표 크기"><button type="button" aria-pressed={!enlarged} onClick={() => setEnlarged(false)}>한눈에 보기</button><button type="button" aria-pressed={enlarged} onClick={() => setEnlarged(true)}>크게 보기</button></div>}
        <select aria-label="예약 배치 기준" value={group} onChange={(e) => { setGroup(e.target.value); setFilter(""); }}><option value="therapists">담당자별</option><option value="rooms">관리실별</option></select><select aria-label="예약 자원 필터" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">전체 {group === "therapists" ? "담당자" : "관리실"}</option>{settings[group].map((r) => <option key={r.id} value={r.id}>{r.name}{r.active ? "" : " · 사용 중지"}</option>)}</select><label><input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />취소 포함</label>
      <WorkbookExportButton allowed={isStaffManager(role)} disabled={!ready || model.loading || !!model.error || busy} scopeKey={JSON.stringify([actor?.id,actor?.authGrantId,actor?.storeId,role,day,view,group,filter,showCancelled])} build={() => appointmentWorkbook({records:periodRecords,role,storeId:actor.storeId,scope:`${view === 'month' ? day.slice(0,7) : `${days[0]} ~ ${days.at(-1)}`} · ${view === 'month' ? '월' : view === 'week' ? '주' : '일'} 보기 · ${filter ? settings[group].find(r => r.id === filter)?.name ?? filter : '자원 전체'} · ${showCancelled ? '취소 포함' : '취소 제외'}`})} />
        </div></div>
      {!settings.configured ? <section className="appointment-empty"><h2>우리 매장의 예약 운영시간을 확인해주세요</h2><p>관리사 2명·관리실 2개가 초기 설정입니다. 실제 이름·근무시간과 공간 수로 변경할 수 있습니다.</p>{isStaffManager(role) ? <button type="button" className="primary-button" onClick={() => setSettingsOpen(true)}>예약 운영 설정</button> : <p>실장·원장·본사에서 운영 설정을 저장하면 예약을 시작할 수 있습니다.</p>}</section> : <div className="appointment-layout">
        <div ref={calendarRef} className="appointment-calendar-region">
          {view === "month" ? <MonthCalendar days={days} day={day} settings={settings} records={filtered} onOpen={inspectRecord} onDay={inspectDay} height={calendarSize.height} compact={compact} />
            : compact ? <CompactCalendar days={days} day={day} view={view} settings={settings} records={filtered} onDay={selectDay} onNew={openNew} newDisabled={creationBlocked} newDescriptionId={creationDescriptionId} onOpen={inspectRecord} />
            : <TimeCalendar days={days} view={view} settings={settings} records={filtered} group={group} filter={filter} onNew={openNew} newDisabled={creationBlocked} newDescriptionId={creationDescriptionId} onOpen={inspectRecord} onDay={inspectDay} height={Math.max(240, calendarSize.height)} enlarged={enlarged} />}
        </div>
      </div>}
    </>}
    {!settingsOpen && editor && <AppointmentEditor key={editor.id ?? "new"} draft={editor} setDraft={setEditor} settings={settings} records={records} events={events} customers={localCustomers} programs={catalog} purchases={data.purchases ?? []} benefitAccounts={data.benefitAccounts ?? []} busy={busy || registrationDirty} creationBlocked={creationBlocked} creation={creation} creationNoticeId={creationNoticeId} onSave={save} onClose={() => { if (discard()) setEditor(null); }} onNewCustomer={saveCustomerBasic ? openCustomerRegistration : null} newCustomerButtonRef={registrationButton} editVisits={editVisits} fieldVisitPreview={api.fieldVisitPreview}>
      {saveCustomerBasic && <CustomerBasicRegistration key={customerRegistrationScope} triggerHidden onOpenReady={setRegistrationOpener} returnFocusRef={registrationButton}
        storeId={actor.storeId} registrationScope={customerRegistrationScope} customers={localCustomers} archivedCustomers={archivedCustomers}
        saveCustomerBasic={saveCustomerBasic} onRegistered={selectRegisteredCustomer} onSelectCustomer={selectRegisteredCustomer}
        onDirtyChange={setRegistrationDirty} disabled={!ready || busy || editor.status === "cancelled"} />}
    </AppointmentEditor>}
    {inspection && <AppointmentInspection inspection={inspection} records={filtered} settings={settings} onOpen={inspectRecord} onClose={() => setInspection(null)} onEdit={record => editFromInspection(() => openRecord(record))} onNew={date => editFromInspection(() => openNew(date))} newDisabled={creationBlocked} newDescriptionId={creationDescriptionId}
      onCustomerWorkflow={onCustomerWorkflow ? (record, target) => {
        if (!localCustomers.some(c => c.id === record.customerId) || !discard()) return;
        if (onCustomerWorkflow(record, target) !== false) setInspection(null);
      } : null} />}
  </div>;
}


function CreationNotice({ creation, id }) {
  return <section id={id} className={creation.blocked ? "appointment-warning" : "appointment-hint"} aria-label="신규 예약 이용 안내"><p role="status">{creationMessage(creation)}</p>{!creation.checking && creation.publicCode && <p>확인번호: {creation.publicCode}</p>}{creation.lastConfirmed && <p>마지막 확인 상품: {creation.lastConfirmed.planLabel} · {new Date(creation.lastConfirmed.checkedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} (한국시간). 현재 이용 가능 여부는 저장 전에 다시 확인합니다.</p>}<button type="button" className="secondary-button" disabled={creation.checking} onClick={() => void creation.refresh(true)}>이용 상태 확인</button></section>;
}

function AppointmentEditor({ draft, setDraft, settings, events, customers, programs, purchases, benefitAccounts, busy, creationBlocked, creation, creationNoticeId, onSave, onClose, onNewCustomer = null, newCustomerButtonRef = null, editVisits = false, fieldVisitPreview, children }) {
  const modal=useRef(null),opener=useRef(null);
  useEffect(()=>{const node=modal.current;if(!opener.current)opener.current=document.activeElement;if(!node.open)node.showModal();return()=>{node.close();if(opener.current?.isConnected)opener.current.focus();};},[]);
  const [error, setError] = useState(null);
  const [customerSearch, setCustomerSearch] = useState("");
  const cancel = draft.status === "cancelled";
  const patch = (value) => { setDraft((old) => ({ ...old, ...value, dirty: true })); setError(null); };
  const parts = (index, value) => patch({ segments: draft.segments.map((s, i) => i === index ? { ...s, ...value } : s) });
  const submit = async (event, action = "save") => {
    event?.preventDefault(); if (busy || !draft.id && creationBlocked) return;
    const { fieldVisit, fieldVisitEdited, ...rest } = draft;
    if (fieldVisitEdited && !editVisits) { setError(new Error('방문지를 변경하려면 매장관리자로 다시 확인해 주세요.')); return; }
    const input = { ...rest, ...(fieldVisitEdited && action === 'save' ? { fieldVisit } : {}), action,
      expectedRevisions: draft.id ? scopedRevisions(draft.sourceRecords, draft.sourceRecord, draft.scope) : {} };
    try { await onSave(input); } catch (failure) { setError(failure); }
  };
  const candidates = customers.filter((c) => !customerSearch || `${c.name} ${c.phone ?? ""}`.includes(customerSearch));
  const history = draft.id ? events.filter((e) => e.after.some((r) => r.id === draft.id)).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)) : [];
  const validDurations=draft.segments.every(part=>Number.isInteger(part.duration)&&part.duration>0&&Number.isInteger(part.buffer)&&part.buffer>=0);
  const duration=validDurations?draft.segments.reduce((sum,part)=>sum+part.duration+part.buffer,0):null;
  const end=duration!==null&&Number.isInteger(draft.start)?draft.start+duration:null;
  const buffer=validDurations?draft.segments.reduce((sum,part)=>sum+part.buffer,0):0;
  let minute = Number(draft.start);
  return <dialog ref={modal} className="appointment-editor appointment-editor-dialog" aria-label="예약 편집" onCancel={event=>{event.preventDefault();if(!busy)onClose();}}><header><h2>{cancel ? "취소된 예약" : draft.id ? "예약 상세·변경" : draft.fieldVisit ? '새 방문 예약' : "새 예약"}</h2><button type="button" aria-label="예약 편집 닫기" disabled={busy} onClick={onClose}><X /></button></header>
    {creation.visible && <CreationNotice creation={creation} id={creationNoticeId} />}
    <form onSubmit={submit}><fieldset disabled={busy || cancel}>
      <label>고객 검색 <input type="search" value={customerSearch} onChange={(e) => setCustomerSearch(e.target.value)} placeholder="이름 또는 연락처" /></label>
      <label>예약 고객 <select required value={draft.customerId} onChange={(e) => patch({ customerId: e.target.value })}><option value="">고객 선택</option>{draft.customerId && !candidates.some((c) => c.id === draft.customerId) && <option value={draft.customerId}>{draft.customerName ?? customers.find((c) => c.id === draft.customerId)?.name ?? "선택한 고객"}</option>}{candidates.map((c) => <option value={c.id} key={c.id}>{c.name}{c.phone ? ` · ${c.phone.slice(-4)}` : ""}</option>)}</select></label>
      {onNewCustomer && <button ref={newCustomerButtonRef} type="button" className="secondary-button" onClick={onNewCustomer}>새 고객 등록</button>}
      <div className="appointment-inline-fields"><label>예약일 <input required type="date" value={draft.date} onChange={(e) => patch({ date: e.target.value })} /></label><label>시작 <input required type="time" step="60" title="14:20처럼 분 단위로 입력할 수 있습니다." value={Number.isInteger(draft.start) ? minuteLabel(draft.start) : ""} onChange={(e) => patch({ start: e.target.value ? parseTime(e.target.value) : "" })} /></label></div>
      {editVisits && !cancel && <><label className="field-visit-toggle"><input type="checkbox" checked={!!draft.fieldVisit} onChange={event => patch({ fieldVisit: event.target.checked ? { address: '', point: null } : null, fieldVisitEdited: true })} /> 방문 예약</label>
        {draft.fieldVisit && <FieldVisitAddressFields value={draft.fieldVisit} preview={fieldVisitPreview} onChange={fieldVisit => patch({ fieldVisit, fieldVisitEdited: true })} />}
      </>}
      <div className="appointment-time-summary" aria-label="예약 시간 요약">{end!==null&&end<=1440?<><strong>{minuteLabel(draft.start)}–{minuteLabel(end)}</strong><span>총 {appointmentDurationLabel(duration)}{buffer>0?` · 정리 ${appointmentDurationLabel(buffer)} 포함`:''}</span></>:<span>시작 시각과 관리 시간을 확인해 주세요.</span>}</div>
      {purchases.some(p => p.customerId === draft.customerId) && <label>구매한 결합상품에서 순서·시간 넣기<select value="" onChange={e => {
        const purchase = purchases.find(p => p.id === e.target.value && p.customerId === draft.customerId);
        if (!purchase) return;
        try {
          const segments = bundleAppointmentSegments(purchase, benefitAccounts, programs, settings);
          if (!segments.length) throw new Error("예약에 넣을 잔여 구성이 없습니다.");
          patch({ segments, note: `${draft.note ? draft.note + "\n" : ""}구매 구성 참고: ${purchase.bundleName}` });
        } catch (err) { setError(err); }
      }}><option value="">상품 선택</option>{purchases.filter(p => p.customerId === draft.customerId).map(p => <option key={p.id} value={p.id}>{p.bundleName} · {p.lines.map(l => l.name).join(" → ")}</option>)}</select><small>순서·시간만 불러옵니다. 예약 저장으로 이용권이 차감되지는 않습니다.</small></label>}
      <div className="appointment-programs">{draft.segments.map((part, index) => { const start = minute; minute += Number(part.duration) + Number(part.buffer); return <section key={index} className="appointment-program-segment"><div className="appointment-segment-heading"><strong>{index + 1}. {Number.isFinite(start) && Number.isFinite(minute) ? `${minuteLabel(start)}–${minuteLabel(minute)}` : "시간 입력"}</strong>{draft.segments.length > 1 && <button type="button" aria-label={`${index + 1}번 프로그램 제거`} onClick={() => patch({ segments: draft.segments.filter((_, i) => i !== index) })}>제거</button>}</div>
        <label>프로그램 <select required value={part.programId} onChange={(e) => { const program = programs.find((p) => p.id === e.target.value); parts(index, { programId: e.target.value, duration: Number(program?.duration) || 60, buffer: Number(program?.preparationMinutes) || 0 }); }}><option value="">프로그램 선택</option>{!programs.some((p) => p.id === part.programId) && part.programId && <option value={part.programId}>{part.programName ?? "이전 프로그램"}</option>}{programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <div className="appointment-inline-fields"><label>관리 시간(분)<input type="number" step="1" required min="1" max="720" value={part.duration} onChange={(e) => parts(index, { duration: fieldNumber(e.target.value) })} /></label><label>정리 시간(분)<input type="number" step="1" required min="0" max="240" value={part.buffer} onChange={(e) => parts(index, { buffer: fieldNumber(e.target.value) })} /></label></div>
        <div className="appointment-duration-presets" aria-label={`${index+1}번 관리 시간 선택`}>{[30,60,90,120].map(value=><button type="button" key={value} aria-pressed={part.duration===value} onClick={()=>parts(index,{duration:value})}>{appointmentDurationLabel(value)}</button>)}</div>
        <div className="appointment-inline-fields">{[["therapists", "therapistId", "담당자"], ["rooms", "roomId", "관리실"]].map(([key, id, label]) => <label key={key}>{label}<select required value={part[id]} onChange={(e) => parts(index, { [id]: e.target.value })}><option value="">선택</option>{settings[key].filter((r) => r.active || r.id === part[id]).map((r) => <option key={r.id} value={r.id} disabled={!r.active}>{r.name}{r.active ? "" : " · 사용 중지"}</option>)}</select></label>)}</div>
      </section>; })}</div>
      <button type="button" className="secondary-button" disabled={draft.segments.length >= 12} onClick={() => patch({ segments: [...draft.segments, segmentDraft(programs[0], settings)] })}><Plus />연속 프로그램 추가</button>
      {!draft.id && <div className="appointment-inline-fields"><label>예약 횟수<input type="number" min="1" max="52" required value={draft.repeatCount} onChange={(e) => patch({ repeatCount: fieldNumber(e.target.value) })} /></label>{Number(draft.repeatCount) > 1 && <label>반복 간격<select value={draft.intervalWeeks} onChange={(e) => patch({ intervalWeeks: Number(e.target.value) })}>{[1, 2, 3, 4, 6, 8, 12].map((n) => <option key={n} value={n}>{n}주마다</option>)}</select></label>}</div>}
      {!draft.id && Number(draft.repeatCount) > 1 && <p className="appointment-repeat-preview">{draft.date}부터 {draft.repeatCount}회 · {draft.intervalWeeks}주 간격. 모든 날짜의 겹침을 함께 확인합니다.</p>}
      {draft.seriesId && <label>변경·취소 범위<select value={draft.scope} onChange={(e) => patch({ scope: e.target.value })}><option value="one">이번 예약만</option><option value="future">이 예약과 이후 예약</option><option value="all">전체 반복 예약</option></select><small>선택 범위 {scopedRevisions(draft.sourceRecords, draft.sourceRecord, draft.scope) && appointmentTargets(draft.sourceRecords, draft.sourceRecord, draft.scope).length}건 · 날짜 이동 시 같은 일수만큼 이동합니다.</small></label>}
      <label>예약 메모<textarea maxLength={1000} value={draft.note} onChange={(e) => patch({ note: e.target.value })} rows={2} /></label>
      {draft.id && <label>변경·취소 사유<textarea required maxLength={500} value={draft.reason} onChange={(e) => patch({ reason: e.target.value })} rows={2} /></label>}
    </fieldset>
      {cancel && <p className="appointment-warning">취소 사유: {draft.cancellationReason}</p>}
      {error && <div className="appointment-error" role="alert"><strong>{error.message || "저장하지 못했습니다. 입력은 유지됩니다."}</strong>{error.details?.length > 0 && <ul>{error.details.slice(0, 12).map((item, i) => <li key={i}>{item.date} · {item.message}</li>)}{error.details.length > 12 && <li>외 {error.details.length - 12}건</li>}</ul>}</div>}
      {!cancel && <footer className="appointment-editor-footer"><span>{busy ? "저장 중…" : draft.dirty ? "저장 전 변경 있음" : "이 PC의 예약"}</span><div><button type="button" disabled={busy} onClick={onClose}>닫기</button>{draft.id && <button type="button" className="secondary-button danger" disabled={busy || !draft.reason.trim()} onClick={() => { if (window.confirm("선택 범위의 예약을 취소할까요? 취소 사유와 이력은 보관됩니다.")) submit(null, "cancel"); }}>예약 취소</button>}<button type="submit" className="primary-button" disabled={busy || !draft.id && creationBlocked}>{draft.id ? "예약 변경 저장" : "예약 저장"}</button></div></footer>}
    </form>
    {history.length > 0 && <details className="appointment-history"><summary>변경 이력 {history.length}건</summary>{history.map((e) => <article key={e.id}><strong>{e.action === "create" ? "예약 등록" : e.action === "cancel" ? "예약 취소" : "예약 변경"} · {e.actorName}</strong><time>{new Date(e.occurredAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}</time><p>{e.reason}</p>{e.before.filter((r) => r.id === draft.id).map((r) => <p key={r.id}>변경 전: {r.date} {minuteLabel(r.start)}–{minuteLabel(r.end)} · {r.segments.map((s) => `${s.programName}/${s.therapistName}/${s.roomName}`).join(" → ")}</p>)}{e.after.filter((r) => r.id === draft.id).map((r) => <p key={r.id}>변경 후: {r.date} {minuteLabel(r.start)}–{minuteLabel(r.end)} · {r.status === "cancelled" ? "취소" : r.segments.map((s) => `${s.programName}/${s.therapistName}/${s.roomName}`).join(" → ")}</p>)}</article>)}</details>}
    {children}
  </dialog>;
}
