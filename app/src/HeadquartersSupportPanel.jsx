import { useEffect, useId, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { SUPPORT_CATEGORIES, SUPPORT_STATUSES, validateSupportRequest } from "./domain/headquartersSupport.js";
import { validateSupportDiagnostics } from "./domain/headquartersSupportDiagnostics.js";
import { SUPPORT_ATTACHMENT_MAX_COUNT } from "./domain/headquartersSupportAttachments.js";
import { prepareSupportImage, redactSupportImage, supportUploadBlob, readSupportAttachment } from "./supportImagePreparation.js";
import { HeadquartersSupportGroups } from "./HeadquartersSupportGroups.jsx";
import { HeadquartersSupportTriage } from "./HeadquartersSupportTriage.jsx";
import { SupportReleaseInfoCard } from "./SupportReleaseInfoCard.jsx";
import { ConnectionProgress } from "./ConnectionProgress.jsx";
import "./headquartersSupport.css";
import { SupportTopics } from "./SupportTopics.jsx";
import { lockedSupportTitle } from "./domain/supportTopics.js";

const date = value => value ? new Date(value).toLocaleString("ko-KR") : "확인되지 않음";
const sizeLabel = size => `${Math.max(1, Math.round(size / 1024)).toLocaleString("ko-KR")} KB`;
const reachability = value => value === true ? "연결 확인" : value === false ? "연결하지 못함" : "미확인";
const platform = value => ({ windows: "Windows PC", android: "Android", browser: "브라우저", unknown: "미확인" })[value] ?? "미확인";
const storeStatus = status => ({ received: "해결 확인 전", awaiting_confirmation: "확인 대기", unresolved: "미해결", resolved: "해결 확인" })[status] ?? "미확인";
const headquartersStatus = status => status === "received" ? "접수 · 확인 전" : ["awaiting_confirmation", "unresolved", "resolved"].includes(status) ? "답변 안내" : "접수 미확인";
const actionLabel = action => ({ "support.submit": "제보", "support.reply": "본사 답변", "support.confirm": "매장 해결 확인", "support.assign": "담당 지정·변경" })[action] ?? "전달 요청";
const assigneeLabel = assignee => assignee?.name ?? "아직 지정하지 않음";
const candidateLabel = candidate => `${candidate.name} · ${candidate.loginName}`;
const emptyListFilters = Object.freeze({ query: "", category: null, status: null, assignment: "all" });
const hasListFilters = filters => !!filters.query || filters.category !== null || filters.status !== null || filters.assignment !== "all";
const listFields = (cursor, filters) => ({ cursor, ...(hasListFilters(filters) ? { filters } : {}) });
const listFilterLabel = filters => [filters.query ? `검색어 ‘${filters.query}’` : null, SUPPORT_CATEGORIES[filters.category],
  SUPPORT_STATUSES[filters.status], filters.assignment === "assigned" ? "담당 지정됨" : filters.assignment === "unassigned" ? "담당 미정" : null].filter(Boolean).join(" · ") || "전체 접수";
const errorMessages = {
  HQ_SIGNED_PC_RESPONSE_UNCONFIRMED: "서버 응답을 끝까지 확인하지 못했습니다. 기존 로그인과 기록은 유지됩니다. 잠시 뒤 ‘새로 확인’을 눌러주세요.",
  HQ_CONNECTION_TIMEOUT: "서버 응답이 늦어 확인을 마치지 못했습니다. 기존 로그인과 기록은 유지됩니다. 잠시 뒤 ‘새로 확인’을 눌러주세요.",
  HQ_STORE_SUPPORT_SITE_OPEN_FAILED: "홈페이지 제보창을 열지 못했습니다. 이 앱의 ‘새 제보 작성’으로도 보낼 수 있습니다.",
  HQ_STORE_SUPPORT_SITE_INVALID_RESPONSE: "홈페이지 연결 결과를 확인하지 못했습니다. 현재 계정으로 다시 확인해주세요.",
  HQ_DIRECTORY_LOGIN_REQUIRED: "현재 매장의 본사 연결을 먼저 확인해주세요. 기존에 작성한 내용은 그대로 유지됩니다.",
  HQ_SUPPORT_CENTRAL_REQUIRED: "중앙 계정 연결 후 사용할 수 있습니다. 기존 매장 업무는 계속할 수 있습니다.",
  HQ_SUPPORT_CONTEXT_CHANGED: "계정 또는 매장이 바뀌어 이전 작업을 표시하지 않습니다. 현재 계정으로 다시 확인해주세요.",
  HQ_SUPPORT_PENDING: "전송 대기 중인 같은 요청의 결과를 먼저 확인해주세요.",
  HQ_SUPPORT_DRAFT_EXISTS: "이 매장에 저장한 초안이 있습니다. 새로 작성하기 전에 저장한 초안을 이어서 확인해주세요.",
  HQ_SUPPORT_STALE: "새 처리 이력이 도착해 이번 요청을 반영하지 않았습니다. 보류된 요청을 보존했으니 최신 이력을 다시 읽은 뒤 확인해주세요.",
  HQ_SUPPORT_ASSIGNEE_INVALID: "선택한 담당자의 현재 자격을 확인하지 못해 변경하지 않았습니다. 최신 후보를 읽고 담당자를 다시 선택해주세요.",
  HQ_SUPPORT_ASSIGNEES_UNAVAILABLE: "본사 담당 후보를 확인하지 못했습니다. 담당 후보를 다시 조회해주세요.",
  HQ_SUPPORT_LIST_UNAVAILABLE: "접수 목록을 새로 확인하지 못했습니다. 이전에 확인한 목록은 유지되며, 다시 조회할 수 있습니다.",
  HQ_SUPPORT_INVALID: "제목과 내용을 확인해주세요. 제목은 120자, 본문은 8,000자까지 적을 수 있습니다.",
  HQ_SUPPORT_IMAGE_FORMAT: "PNG·JPEG·WebP 정지 이미지만 선택해주세요. 파일의 실제 형식도 같아야 합니다.",
  HQ_SUPPORT_IMAGE_ANIMATED: "움직이는 이미지나 여러 장을 담은 파일은 첨부할 수 없습니다. 정지 이미지 한 장으로 저장해 선택해주세요.",
  HQ_SUPPORT_ATTACHMENT_LIMIT: "이미지는 최대 5개, 각 5 MiB까지 첨부할 수 있습니다. 사본을 준비한 뒤의 크기도 이 범위여야 합니다.",
  HQ_SUPPORT_IMAGE_DIMENSIONS: "이 이미지는 안전하게 처리할 수 있는 크기를 넘습니다. 가로·세로 16,384픽셀 이내, 전체 4천만 화소 이하의 사본을 선택해주세요.",
  HQ_SUPPORT_IMAGE_INVALID: "이미지를 읽지 못했습니다. 다른 정지 이미지 사본을 선택해주세요.",
  HQ_SUPPORT_IMAGE_UNAVAILABLE: "이 환경에서 이미지 사본을 만들지 못했습니다. 원본 파일은 변경되지 않았습니다.",
  HQ_SUPPORT_IMAGE_REDACTION_INVALID: "가릴 영역의 위치와 크기를 확인해주세요. 이미지 안의 사각형을 지정해야 합니다.",
  HQ_SUPPORT_ATTACHMENT_HASH_MISMATCH: "첨부 이미지가 받은 내용과 일치하지 않아 표시하지 않았습니다. 같은 첨부를 다시 확인해주세요.",
  HQ_SUPPORT_ATTACHMENT_INVALID: "첨부 이미지를 확인하지 못해 표시하지 않았습니다. 같은 첨부를 다시 확인해주세요.",
  HQ_SUPPORT_ATTACHMENT_CONTENT_INVALID: "첨부 이미지 내용을 확인하지 못했습니다. 다른 정지 이미지 사본을 선택해주세요.",
  HQ_SUPPORT_ATTACHMENT_ANIMATION_UNSUPPORTED: "움직이는 이미지는 첨부할 수 없습니다. 정지 이미지 사본을 선택해주세요.",
  HQ_SUPPORT_ATTACHMENT_DIMENSIONS_INVALID: "첨부 이미지의 가로·세로 또는 전체 화소가 안전하게 처리할 수 있는 범위를 넘습니다.",
  HQ_SUPPORT_ATTACHMENT_CHUNK_INVALID: "첨부 이미지 일부가 올바르지 않아 표시하지 않았습니다. 같은 요청의 결과를 다시 확인해주세요.",
  HQ_SUPPORT_ATTACHMENT_INCOMPLETE: "첨부 이미지의 전송이 아직 끝나지 않았습니다. 같은 요청으로 결과를 확인해주세요.",
  HQ_SUPPORT_DIAGNOSTICS_INVALID: "기본 진단정보를 확인하지 못했습니다. 진단정보를 제외하거나 다시 확인해주세요.",
};
const errorText = error => errorMessages[error?.code] ?? "연결 또는 처리 결과를 확인하지 못했습니다. 전송 대기는 접수 완료가 아니며, 같은 요청으로 결과를 다시 확인할 수 있습니다.";

function Diagnostics({ value }) {
  const attempt = value?.syncAttempt;
  const attemptStates = { running: "진행 중 · 결과 확인 전", success: "성공", partial_success: "일부 성공", failed: "실패", blocked: "보류" };
  const stageNames = { prepare: "연결 준비", resultCollection: "이전 결과 확인", enqueue: "보낼 기록 준비", retry: "전송 결과 재확인", pull: "새 기록 받기", receiptAck: "수신 확인 전달", requestProgress: "요청 처리 확인" };
  const stageStates = { success: "성공", failed: "실패", skipped: "진행하지 않음" };
  const count = (label, number) => `${label} ${number === null || number === undefined ? "미확인" : `${number.toLocaleString("ko-KR")}건`}`;
  return value ? <><dl className="hq-support-diagnostics">
    <div><dt>앱 버전</dt><dd>{value.version === "unknown" ? "미확인" : value.version}</dd></div>
    <div><dt>사용 환경</dt><dd>{platform(value.platform)}</dd></div>
    <div><dt>문제 코드</dt><dd>{value.errorCode === "NONE" ? "표시된 코드 없음" : value.errorCode === "UNCLASSIFIED" ? "분류되지 않은 문제" : value.errorCode}</dd></div>
    <div><dt>매장 PC 연결</dt><dd>{reachability(value.hubReachable)}</dd></div>
    <div><dt>본사 연결</dt><dd>{reachability(value.headquartersReachable)}</dd></div>
  </dl>{attempt && <details className="hq-support-section"><summary>마지막 기록 맞추기 결과 · {attemptStates[attempt.state] ?? "미확인"}</summary>
    <p className="hq-support-muted">이 앱에 남은 기록을 읽어 표시합니다. 새 전송·재시작·복구를 실행하지 않습니다.</p>
    {attempt.state === "running" ? <p>현재 기록 맞추기가 진행 중이며 단계별 결과는 아직 확인되지 않았습니다.</p>
      : !attempt.stages.length ? <p>단계별 세부 기록 없음</p> : <ul>{attempt.stages.map(stage => <li key={stage.stage}><strong>{stageNames[stage.stage] ?? "단계 미확인"} · {stageStates[stage.status] ?? "결과 미확인"}</strong>
        <p>{[count("시도", stage.attempted), count("성공", stage.succeeded), count("보존", stage.preserved)].join(" · ")}</p>
        {stage.errorCode !== "NONE" && <small>{stage.errorCode === "UNCLASSIFIED" ? "문제 코드 · 분류되지 않은 문제" : `문제 코드 · ${stage.errorCode}`}</small>}
      </li>)}</ul>}
  </details>}</> : <p className="hq-support-muted">기본 진단정보를 포함하지 않습니다.</p>;
}

function StatusPair({ status }) {
  return <div className="hq-support-status-pair"><div><small>본사 처리</small><strong>{headquartersStatus(status)}</strong></div>
    <div><small>매장 해결 확인</small><strong>{storeStatus(status)}</strong></div></div>;
}

function useUploadUrl(upload) {
  const [state, setState] = useState({ url: "", error: "" });
  useEffect(() => {
    let active = true, url = ""; setState({ url: "", error: "" });
    void supportUploadBlob(upload).then(blob => {
      if (!active) return; url = URL.createObjectURL(blob); setState({ url, error: "" });
    }).catch(error => { if (active) setState({ url: "", error: errorText(error) }); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [upload]);
  return state;
}

function UploadPreview({ upload, index, onEdit, onRemove, busy }) {
  const { url, error } = useUploadUrl(upload);
  return <figure className="hq-support-image-card">
    {url ? <img src={url} alt={`직접 선택한 첨부 이미지 ${index + 1}`} /> : <p role={error ? "alert" : "status"}>{error || "이미지 확인 중…"}</p>}
    <figcaption><strong>이미지 {index + 1}</strong><span>{sizeLabel(upload.attachment.size)}</span></figcaption>
    {onEdit && <div className="hq-support-actions"><button type="button" disabled={busy || !url} onClick={onEdit}>크게 보기·개인정보 가리기</button>
      <button type="button" disabled={busy} onClick={onRemove}>이미지 {index + 1} 제외</button></div>}
  </figure>;
}

function Modal({ title, children, onClose, busy = false, fallbackFocusRef }) {
  const dialog = useRef(null), titleId = useId();
  useEffect(() => {
    const before = document.activeElement, element = dialog.current; element.showModal();
    return () => { element.close(); if (before?.isConnected) before.focus(); else fallbackFocusRef?.current?.focus(); };
  }, []);
  return <dialog className="hq-support-modal" ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><h3 id={titleId}>{title}</h3><button type="button" disabled={busy} onClick={onClose} aria-label="닫기">닫기</button></header>{children}
  </dialog>;
}

function RedactionEditor({ upload, onApply, onClose, fallbackFocusRef }) {
  const { url, error } = useUploadUrl(upload), start = useRef(null), alive = useRef(true);
  const [rectangles, setRectangles] = useState([]), [area, setArea] = useState({ x: 10, y: 10, width: 30, height: 20 });
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState("");
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const point = event => { const box = event.currentTarget.getBoundingClientRect(); return { x: Math.max(0, Math.min(100, (event.clientX - box.left) / box.width * 100)), y: Math.max(0, Math.min(100, (event.clientY - box.top) / box.height * 100)) }; };
  const valid = [area.x, area.y, area.width, area.height].every(Number.isFinite) && area.x >= 0 && area.y >= 0 && area.width > 0 && area.height > 0 && area.x + area.width <= 100 && area.y + area.height <= 100;
  return <Modal title="이미지 확인·개인정보 가리기" onClose={onClose} busy={busy} fallbackFocusRef={fallbackFocusRef}>
    <p>원본 파일은 그대로 두고 보낼 사본에 검은 영역을 씌웁니다. 이름·연락처·차트 내용 등은 직접 확인해주세요. 자동으로 찾아 가리지 않습니다.</p>
    {(error || failure) && <p role="alert" className="hq-support-error">{error || failure}</p>}
    {url && <div className="hq-support-redaction-canvas" aria-label="가릴 영역 선택용 이미지. 아래 숫자 입력으로도 지정할 수 있습니다."
      onPointerDown={event => { if (busy || event.button !== 0) return; start.current = point(event); event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => { if (!start.current || busy) return; const next = point(event), from = start.current;
        setArea({ x: Math.min(from.x, next.x), y: Math.min(from.y, next.y), width: Math.abs(next.x - from.x), height: Math.abs(next.y - from.y) }); }}
      onPointerUp={() => { start.current = null; }} onPointerCancel={() => { start.current = null; }}>
      <img src={url} alt="보낼 이미지 사본. 검은 영역은 가릴 위치입니다." draggable="false" />
      {rectangles.map((rect, i) => <span key={i} className="hq-support-redaction-applied" aria-hidden="true" style={{ left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.width}%`, height: `${rect.height}%` }} />)}
      {valid && <span className="hq-support-redaction-selection" aria-hidden="true" style={{ left: `${area.x}%`, top: `${area.y}%`, width: `${area.width}%`, height: `${area.height}%` }} />}
    </div>}
    <fieldset disabled={busy}><legend>가릴 영역 지정</legend><p>이미지 위를 끌거나 위치와 크기를 입력한 뒤 ‘이 영역 가리기’를 누르세요. 숫자는 이미지 전체에 대한 백분율입니다.</p>
      <div className="hq-support-redaction-fields">{[["x", "왼쪽 위치 (%)"], ["y", "위쪽 위치 (%)"], ["width", "너비 (%)"], ["height", "높이 (%)"]].map(([key, label]) => <label key={key}>{label}<input type="number" min="0" max="100" step="0.1" value={Number.isFinite(area[key]) ? Math.round(area[key] * 10) / 10 : ""} onChange={event => setArea(old => ({ ...old, [key]: event.target.value === "" ? NaN : Number(event.target.value) }))} /></label>)}</div>
      <div className="hq-support-actions"><button type="button" disabled={!valid || !url} onClick={() => { setRectangles(old => [...old, { ...area }]); setFailure(""); }}>이 영역 가리기</button>
        <button type="button" disabled={!rectangles.length} onClick={() => setRectangles(old => old.slice(0, -1))}>마지막 가리기 취소</button></div>
    </fieldset>
    <p role="status">가린 영역 {rectangles.length}개. 사본 적용 전에 검은 영역이 가릴 내용을 충분히 덮었는지 확인해주세요.</p>
    <div className="hq-support-actions"><button type="button" disabled={busy} onClick={onClose}>적용하지 않고 닫기</button>
      <button type="button" className="primary-button" disabled={busy || !rectangles.length || !url} onClick={async () => {
        setBusy(true); setFailure("");
        try { const next = await redactSupportImage(upload, rectangles); if (alive.current) { onApply(next); onClose(); } }
        catch (cause) { if (alive.current) setFailure(errorText(cause)); }
        finally { if (alive.current) setBusy(false); }
      }}>{busy ? "사본 준비 중…" : "가린 사본 적용"}</button></div>
  </Modal>;
}

export function HeadquartersSupportPanel({ api, onDirtyChange, lockedMenu = null, onMenuConsumed }) {
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), working = useRef(false), mounted = useRef(false), scope = useRef(""), viewerUrl = useRef("");
  const heading = useRef(null), detailHeading = useRef(null), listHeading = useRef(null), editorHeading = useRef(null);
  const [workspace, setWorkspace] = useState(null), [storeId, setStoreId] = useState("");
  const [items, setItems] = useState([]), [cursor, setCursor] = useState(null), [view, setView] = useState(null);
  const [listFilters, setListFilters] = useState(emptyListFilters), [listFilterDraft, setListFilterDraft] = useState(emptyListFilters);
  const [listLoaded, setListLoaded] = useState(false), [listRefreshFailed, setListRefreshFailed] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false), [groupsBusy, setGroupsBusy] = useState(false), [groupsDirty, setGroupsDirty] = useState(false);
  const [defaultsOpen, setDefaultsOpen] = useState(false), [defaultsBusy, setDefaultsBusy] = useState(false), [defaultsDirty, setDefaultsDirty] = useState(false);
  const [triageBusy, setTriageBusy] = useState(false), [triageDirty, setTriageDirty] = useState(false);
  const [triageTicketId, setTriageTicketId] = useState(null);
  const [draft, setDraft] = useState(null), [dirty, setDirty] = useState(false), [review, setReview] = useState(false);
  const [diagnosticsIncluded, setDiagnosticsIncluded] = useState(false), [imageEditor, setImageEditor] = useState(null), [viewer, setViewer] = useState(null);
  const [reply, setReply] = useState(""), [resolution, setResolution] = useState(null), [resolutionNote, setResolutionNote] = useState(""), [actionReview, setActionReview] = useState(null);
  const [assignmentOpen, setAssignmentOpen] = useState(false), [assignees, setAssignees] = useState([]), [assigneeCursor, setAssigneeCursor] = useState(null), [assigneeChoice, setAssigneeChoice] = useState(null);
  const [assigneesLoaded, setAssigneesLoaded] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const hq = workspace?.role === "hq", storeName = workspace?.stores.find(row => row.id === storeId)?.name ?? "매장";
  const requests = workspace?.requests.filter(row => row.targetStoreId === storeId) ?? [], pending = requests.filter(row => row.state === "pending"), rejected = requests.filter(row => row.state === "rejected");
  const pendingFor = ticketId => pending.some(row => row.request.ticketId === ticketId);
  const triagePendingFor = ticketId => workspace?.triageRequests?.some(row => row.state === "pending"
    && row.targetStoreId === storeId && row.request.ticketId === ticketId);
  const savedDraft = workspace?.drafts.find(row => row.targetStoreId === storeId)?.draft;
  const edited = dirty || !!reply || resolution !== null || !!resolutionNote || !!assigneeChoice || !!actionReview || groupsDirty || defaultsDirty || triageDirty;
  const locked = busy || edited || groupsOpen || defaultsOpen || defaultsBusy || triageBusy;
  const current = ticket => mounted.current && generation.current === ticket;
  const command = (action, fields = {}, target = storeId) => ({ action, storeId: target, ...fields });
  const read = (client, binding, action, fields = {}, target = storeId) => client.read({ binding, request: command(action, fields, target) });
  function closeViewer() { if (viewerUrl.current) URL.revokeObjectURL(viewerUrl.current); viewerUrl.current = ""; setViewer(null); }
  function clearAssignment() { setAssignmentOpen(false); setAssignees([]); setAssigneeCursor(null); setAssigneeChoice(null); setAssigneesLoaded(false); }
  function clearContent() {
    setItems([]); setCursor(null); setView(null); setDraft(null); setDirty(false); setReview(false);
    setListFilters(emptyListFilters); setListFilterDraft(emptyListFilters); setListLoaded(false); setListRefreshFailed(false);
    setGroupsOpen(false); setGroupsBusy(false); setGroupsDirty(false);
    setDefaultsOpen(false); setDefaultsBusy(false); setDefaultsDirty(false); setTriageBusy(false); setTriageDirty(false); setTriageTicketId(null);
    setDiagnosticsIncluded(false); setImageEditor(null); closeViewer(); setReply(""); setResolution(null); setResolutionNote(""); setActionReview(null); clearAssignment();
  }
  async function readList(client, ticket, binding, target, filters, nextCursor = null) {
    try {
      const page = await read(client, binding, "support.list", listFields(nextCursor, filters), target);
      if (current(ticket)) setListRefreshFailed(false);
      return page;
    } catch (cause) {
      if (current(ticket)) setListRefreshFailed(true);
      if (["HQ_SUPPORT_CONTEXT_CHANGED", "HQ_SUPPORT_CENTRAL_REQUIRED"].includes(cause?.code)) throw cause;
      throw Object.assign(new Error("HQ_SUPPORT_LIST_UNAVAILABLE", { cause }), { code: "HQ_SUPPORT_LIST_UNAVAILABLE" });
    }
  }
  async function reload(client, ticket, prefer = storeId) {
    const loaded = await client.load(); if (!current(ticket)) return null;
    if (!loaded.available || !["hq", "director"].includes(loaded.role)) { clearContent(); setWorkspace(loaded); setStoreId(""); return loaded; }
    const target = loaded.stores.some(row => row.id === prefer) ? prefer : loaded.storeId ?? loaded.stores[0]?.id ?? "";
    const nextScope = JSON.stringify([loaded.binding, target, loaded.role]);
    let filters = listFilters;
    if (scope.current !== nextScope) { clearContent(); scope.current = nextScope; filters = emptyListFilters; }
    setWorkspace(loaded); setStoreId(target);
    if (!target) { setItems([]); setView(null); return loaded; }
    const page = await readList(client, ticket, loaded.binding, target, filters);
    if (!current(ticket)) return null;
    setItems(page.items); setCursor(page.nextCursor); setListLoaded(true); return loaded;
  }
  async function applyListFilters(client, ticket, filters) {
    const selected = { ...filters, query: filters.query.trim() };
    const page = await readList(client, ticket, workspace.binding, storeId, selected);
    if (!current(ticket)) return;
    setListFilters(selected); setListFilterDraft(selected); setItems(page.items); setCursor(page.nextCursor); setListLoaded(true);
    setView(null); clearAssignment(); closeViewer(); setActionReview(null);
    setMessage("선택한 매장의 전체 접수에서 조건에 맞는 내역을 조회했습니다.");
  }
  async function work(task) {
    if (working.current || !apiRef.current) return;
    working.current = true; setBusy(true); setError(""); setMessage("");
    const ticket = generation.current, client = apiRef.current;
    try { await task(client, ticket); }
    catch (cause) { if (current(ticket)) setError(errorText(cause)); }
    finally { if (current(ticket)) { working.current = false; setBusy(false); } }
  }
  useEffect(() => {
    mounted.current = true;
    const identity = () => {
      generation.current++; working.current = false; scope.current = ""; setBusy(false); setWorkspace(null); setStoreId(""); clearContent(); setError("");
      setMessage("계정 또는 권한이 바뀌었습니다. 현재 계정으로 다시 확인해주세요. 저장한 초안과 전송 대기는 원래 계정에 보관됩니다.");
    };
    void work(reload); window.addEventListener("bc-business-identity-changed", identity);
    return () => { mounted.current = false; generation.current++; working.current = false; window.removeEventListener("bc-business-identity-changed", identity); };
  }, []);
  useEffect(() => { onDirtyChange?.(edited || busy || groupsBusy || defaultsBusy || triageBusy); return () => onDirtyChange?.(false); }, [edited, busy, groupsBusy, defaultsBusy, triageBusy, onDirtyChange]);
  useEffect(() => {
    if (!edited) return;
    const warn = event => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, [edited]);
  useEffect(() => { if (view) detailHeading.current?.focus(); }, [view?.ticket.ticketId]);
  useEffect(() => { if (draft) editorHeading.current?.focus(); }, [draft?.ticketId, review]);
  useEffect(() => () => { if (viewerUrl.current) URL.revokeObjectURL(viewerUrl.current); viewerUrl.current = ""; }, []);

  const updateDraft = fields => { setDraft(old => ({ ...old, ...fields })); setDirty(true); setReview(false); };
  async function open(client, ticket, row) {
    const result = await read(client, workspace.binding, "support.get", { ticketId: row.ticketId });
    if (!current(ticket)) return;
    setView(result); setDraft(null); setReview(false); setReply(""); setResolution(null); setResolutionNote(""); setActionReview(null); clearAssignment();
    setTriageTicketId(null);
  }
  async function loadAssignees(client, ticket, more = false) {
    if (!hq) return;
    if (!more) { setAssignees([]); setAssigneeCursor(null); setAssigneeChoice(null); setActionReview(null); setAssignmentOpen(true); setAssigneesLoaded(false); }
    let page;
    try { page = await read(client, workspace.binding, "support.assignees", { cursor: more ? assigneeCursor : null }); }
    catch (cause) { throw Object.assign(new Error("HQ_SUPPORT_ASSIGNEES_UNAVAILABLE", { cause }), { code: "HQ_SUPPORT_ASSIGNEES_UNAVAILABLE" }); }
    if (!current(ticket)) return;
    setAssignees(old => more ? [...old, ...page.items.filter(row => !old.some(item => item.accountId === row.accountId))] : page.items);
    setAssigneeCursor(page.nextCursor); setAssigneesLoaded(true);
  }
  async function startDraft(client, ticket) {
    const menuTitle = lockedSupportTitle(lockedMenu);
    if (lockedMenu) onMenuConsumed?.();
    setView(null); setReply(""); setResolution(null); setResolutionNote(""); setActionReview(null); setReview(false); clearAssignment();
    if (savedDraft) { setDraft({ ...structuredClone(savedDraft), impact: savedDraft.impact ?? "", reproductionSteps: savedDraft.reproductionSteps ?? "", attemptedActions: savedDraft.attemptedActions ?? "" }); setDiagnosticsIncluded(savedDraft.diagnostics !== null); setDirty(false); return; }
    const next = { ticketId: createUuidV4(), operationId: createUuidV4(), category: menuTitle ? "bug" : "inconvenience", title: menuTitle, body: "", impact: "", reproductionSteps: "", attemptedActions: "", uploads: [], diagnostics: null };
    setDraft(next); setDirty(false); setDiagnosticsIncluded(false);
    if (typeof client.diagnostics === "function") {
      const value = validateSupportDiagnostics(await client.diagnostics()); if (!current(ticket)) return;
      setDraft(old => old?.ticketId === next.ticketId ? { ...old, diagnostics: value } : old); setDiagnosticsIncluded(value !== null);
    }
  }
  async function save(client, ticket, close = false) {
    const next = { ...draft, diagnostics: diagnosticsIncluded ? draft.diagnostics : null };
    await client.saveDraft({ binding: workspace.binding, storeId, draft: next });
    if (!current(ticket)) return;
    setDraft(close ? null : next); setDirty(false); setReview(false);
    await reload(client, ticket);
    if (current(ticket)) { setMessage("초안을 이 PC에 저장했습니다. 본사로 보내지 않았습니다."); if (close) listHeading.current?.focus(); }
  }
  async function transmit(client, ticket, request, uploads) {
    validateSupportRequest(request);
    const binding = workspace.binding, queued = await client.prepare({ binding, request, ...(uploads ? { uploads } : {}) });
    if (!current(ticket)) return;
    setDraft(null); setDirty(false); setReview(false); setReply(""); setResolution(null); setResolutionNote(""); setActionReview(null); clearAssignment();
    setMessage("전송 대기 요청을 저장했습니다. 본사 수신은 아직 확인되지 않았습니다.");
    if (!current(ticket)) return;
    try { await client.settle({ binding, id: queued.id }); }
    finally {
      if (current(ticket)) {
        const loaded = await reload(client, ticket);
        if (current(ticket) && loaded?.requests.some(row => row.id === queued.id && row.state === "rejected")) {
          setMessage("이번 요청은 반영되지 않아 보류됐습니다. 원래 요청은 전송 내역에 보존했습니다. 최신 내용을 확인한 뒤 다시 작성하거나 선택해주세요.");
        }
        if (current(ticket) && loaded?.requests.some(row => row.id === queued.id && row.state === "acknowledged")) {
          setMessage(request.action === "support.submit" ? "본사 실제 접수를 확인했습니다. 접수 내역에서 원문과 답변을 확인할 수 있습니다." : request.action === "support.assign" ? "담당 변경의 서버 수신을 확인했습니다. 본사 답변과 매장 해결 상태는 그대로입니다." : "보낸 내용의 서버 수신을 확인했습니다. 최신 처리 이력을 다시 확인할 수 있습니다.");
          const result = await read(client, binding, "support.get", { ticketId: request.ticketId }, request.storeId);
          if (current(ticket)) setView(result);
        }
      }
    }
  }

  return <section className={draft && !hq ? "hq-support has-support-draft" : "hq-support"} aria-busy={busy} aria-label={hq ? "매장 제보" : "불편·개선 제보"}>
    <header className="business-heading"><div><p className="hq-support-eyebrow">{hq ? "본사 관리 / 지원" : "매장 관리 / 지원"}</p><h2 ref={heading} tabIndex={-1}>{hq ? "매장 제보" : "불편·개선 제보"}</h2>
      <p>{hq ? "매장의 프로그램 오류·불편·개선 제안을 확인하고, 답변과 처리 결과를 주고받습니다." : "프로그램을 쓰며 겪은 오류·불편이나 원하는 기능·개선 방향을 본사에 제보합니다."}</p></div>
      <button type="button" className="secondary-button" disabled={locked} onClick={() => work(reload)}>{busy ? "확인 중…" : "새로 확인"}</button></header>
    {error && <p role="alert" className="hq-support-error">{error}</p>}{message && <p role="status" className="hq-support-notice">{message}</p>}
    {busy && <ConnectionProgress label="본사와 연결하여 요청을 처리하고 있습니다" />}
    {!workspace ? !busy && <p>현재 계정으로 새로 확인해주세요.</p> : !workspace.available || !["hq", "director"].includes(workspace.role) ? <p role={workspace.connectionCode ? "alert" : undefined}>{workspace.connectionCode ? errorText({ code: workspace.connectionCode }) : "중앙 계정에 연결한 매장관리자 또는 본사 담당자가 사용할 수 있습니다. 기존 매장 업무는 계속할 수 있습니다."}</p> : <>
      <div className="hq-support-toolbar"><label>확인할 매장<select value={storeId} disabled={locked || !hq} onChange={event => {
        const target = event.target.value; generation.current++; scope.current = ""; clearContent(); setWorkspace(null); setError(""); setMessage("");
        void work((client, ticket) => reload(client, ticket, target));
      }}>{workspace.stores.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        {!hq && <button type="button" className="primary-button" disabled={locked || !!draft || !storeId} onClick={() => work(startDraft)}>{savedDraft ? "저장한 초안 이어 쓰기" : "새 제보 작성"}</button>}
        {!hq && api.openWebsite && <button type="button" className="secondary-button" disabled={locked || !!draft || !storeId} onClick={() => work(async (client, ticket) => {
          await client.openWebsite();
          if (current(ticket)) setMessage("홈페이지 제보창을 열었습니다. 작성 내용을 확인한 뒤 보내주세요. 답변은 이 화면에서 새로 확인할 수 있습니다.");
        })}>홈페이지에서 제보 작성</button>}
        {hq && <button type="button" disabled={locked || !storeId} onClick={() => setGroupsOpen(true)}>문제 묶음 관리</button>}
        {hq && !defaultsOpen && <button type="button" disabled={locked || !storeId} onClick={() => setDefaultsOpen(true)}>조직 기본 담당 설정</button>}
        {edited && <p className="hq-support-muted">작성하거나 선택한 내용이 있습니다. 저장·전송을 마치거나 선택을 취소한 뒤 이동해주세요.</p>}
      </div>
      {hq && defaultsOpen && <div><HeadquartersSupportTriage key={`defaults-${JSON.stringify([workspace.binding, storeId])}`} api={api} binding={workspace.binding} storeId={storeId}
        onDirtyChange={setDefaultsDirty} onBusyChange={setDefaultsBusy} /><button type="button" disabled={defaultsDirty || defaultsBusy} onClick={() => setDefaultsOpen(false)}>기본 담당 설정 닫기</button></div>}
      {!draft && <form className="hq-support-filters" aria-label="접수 목록 검색" onSubmit={event => { event.preventDefault(); if (!locked && !draft) void work((client, ticket) => applyListFilters(client, ticket, listFilterDraft)); }}>
        <fieldset disabled={locked || !!draft || !storeId}><legend>접수 목록 찾기</legend>
          <div className="hq-support-filter-fields"><label className="hq-support-query">제목·접수번호·담당 이름<input type="search" maxLength={120} value={listFilterDraft.query} placeholder="찾을 내용을 입력해주세요" onChange={event => setListFilterDraft(old => ({ ...old, query: event.target.value }))} /></label>
            <label>제보 종류<select value={listFilterDraft.category ?? ""} onChange={event => setListFilterDraft(old => ({ ...old, category: event.target.value || null }))}><option value="">전체 종류</option>{Object.entries(SUPPORT_CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label>처리·확인 상태<select value={listFilterDraft.status ?? ""} onChange={event => setListFilterDraft(old => ({ ...old, status: event.target.value || null }))}><option value="">전체 상태</option>{Object.entries(SUPPORT_STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label>담당 지정<select value={listFilterDraft.assignment} onChange={event => setListFilterDraft(old => ({ ...old, assignment: event.target.value }))}><option value="all">전체</option><option value="unassigned">담당 미정</option><option value="assigned">담당 지정됨</option></select></label></div>
          <div className="hq-support-actions"><button type="submit" className="primary-button">목록 조회</button><button type="button" onClick={() => work((client, ticket) => applyListFilters(client, ticket, emptyListFilters))}>전체 접수 보기</button></div>
          <p className="hq-support-muted">선택한 매장의 전체 접수에서 찾습니다. 조건을 입력한 뒤 ‘목록 조회’를 눌러주세요.</p>
        </fieldset>
      </form>}
      {requests.length > 0 && <details className="hq-support-delivery" open={pending.length > 0 || rejected.length > 0}><summary>전송 내역 · 대기 {pending.length}건{rejected.length > 0 ? ` · 보류 ${rejected.length}건` : ""}</summary>
        <p>전송 대기는 실제 접수와 다릅니다. 대기 요청은 내용을 바꾸거나 새 번호를 만들지 않고 같은 요청으로 결과를 확인합니다.</p>
        <ul>{[...requests].reverse().map(row => <li key={row.id}><div><strong>{actionLabel(row.request.action)} · {row.request.title ?? items.find(item => item.ticketId === row.request.ticketId)?.title ?? "선택한 제보"}</strong>
          <span>{row.state === "acknowledged" ? "서버 수신 확인" : row.state === "rejected" ? "보류 · 최신 이력 확인 필요" : "전송 대기 · 수신 미확인"}</span>
          {row.state === "rejected" && row.code === "HQ_SUPPORT_ASSIGNEE_INVALID" && <span>담당자 자격 변경 · 최신 후보에서 다시 선택해주세요.</span>}
          {row.state === "acknowledged" && row.request.action === "support.assign" && <small>변경한 담당 · {assigneeLabel(row.result?.ticket?.assignee)}</small>}
          {row.state === "acknowledged" && row.result?.ticket?.receiptNumber && <small>접수 번호 {row.result.ticket.receiptNumber}</small>}</div>
          {row.state === "pending" && <button type="button" disabled={locked} onClick={() => work(async (client, ticket) => {
            try { await client.settle({ binding: workspace.binding, id: row.id }); }
            finally { if (current(ticket)) {
              const loaded = await reload(client, ticket);
              if (current(ticket) && row.request.action === "support.assign" && loaded?.requests.some(item => item.id === row.id && item.state === "acknowledged")) {
                await open(client, ticket, { ticketId: row.request.ticketId });
                if (current(ticket)) setMessage("담당 변경의 서버 수신을 확인했습니다. 최신 담당과 변경 이력을 표시합니다.");
              }
            } }
          })}>같은 요청 결과 확인</button>}
          {row.state === "rejected" && ["HQ_SUPPORT_STALE", "HQ_SUPPORT_ASSIGNEE_INVALID"].includes(row.code) && <button type="button" disabled={locked} onClick={() => work(async (client, ticket) => {
            await open(client, ticket, { ticketId: row.request.ticketId }); if (!current(ticket)) return;
            if (row.request.action === "support.assign") {
              await loadAssignees(client, ticket); if (!current(ticket)) return;
              setMessage("이전 담당 변경 요청은 보존했습니다. 최신 이력과 후보를 확인하고 담당자를 새로 선택해주세요."); return;
            } else if (row.request.action === "support.reply") setReply(row.request.body);
            else { setResolution(row.request.resolved); setResolutionNote(row.request.body ?? ""); }
            setMessage("최신 이력을 불러오고 보류된 작성 내용을 되살렸습니다. 변경된 이력을 읽고 다시 확인해 보내주세요.");
          })}>{row.request.action === "support.assign" ? "최신 이력·후보 읽고 다시 선택" : "최신 이력 읽고 다시 작성"}</button>}</li>)}</ul></details>}
      <div className={`hq-support-grid${draft ? " is-composing" : ""}`}>
        {!draft && <section className="hq-support-surface hq-support-list" aria-labelledby="hq-support-list-title"><header><h3 id="hq-support-list-title" ref={listHeading} tabIndex={-1}>접수 내역</h3><span>{listLoaded ? `${listRefreshFailed ? "마지막 확인" : "불러온"} ${items.length}건${cursor ? " · 더 있음" : ""}` : "목록 미확인"}</span><p className="hq-support-filter-summary">{listLoaded ? "현재 목록 조건" : "조회 조건"} · {listFilterLabel(listFilters)}</p></header>
          <ul>{items.map(row => <li key={row.ticketId}><button type="button" disabled={locked} aria-current={view?.ticket.ticketId === row.ticketId ? "true" : undefined} onClick={() => work((client, ticket) => open(client, ticket, row))}>
            <small>{date(row.submittedAt)} · {SUPPORT_CATEGORIES[row.category]}</small><strong>{row.title}</strong>{row.impact?.trim() && <span className="hq-support-impact">업무 영향 · {row.impact}</span>}<span className="hq-support-assignee">담당 · {assigneeLabel(row.assignee)}</span><span className="hq-support-chips"><span>본사 · {headquartersStatus(row.status)}</span><span>매장 · {storeStatus(row.status)}</span></span></button></li>)}</ul>
          {!items.length && <p className="hq-support-empty">{!listLoaded ? busy ? "접수 목록을 확인하고 있습니다." : "접수 목록을 확인하지 못했습니다. 다시 조회해주세요." : hasListFilters(listFilters) ? "현재 조건에 맞는 접수 내역이 없습니다. 전송 대기는 위에서 별도로 확인합니다." : "이 매장에서 불러온 접수 내역이 없습니다. 전송 대기는 위에서 별도로 확인합니다."}</p>}
          {cursor && <button type="button" disabled={locked} onClick={() => work(async (client, ticket) => {
            const page = await readList(client, ticket, workspace.binding, storeId, listFilters, cursor);
            if (current(ticket)) { setItems(old => [...old, ...page.items]); setCursor(page.nextCursor); }
          })}>접수 내역 더 보기</button>}
        </section>}
        {draft ? <section className="hq-support-surface hq-support-editor" aria-labelledby="hq-support-editor-title">
          <h3 id="hq-support-editor-title" ref={editorHeading} tabIndex={-1}>{review ? "본사로 보낼 내용을 확인해주세요" : "어떤 점을 바꾸면 좋을까요?"}</h3>
          <p className="hq-support-muted">고객정보·카드번호·PIN·비밀번호는 글이나 이미지에 넣지 마세요.</p>
          {review ? <>
            <dl className="hq-support-review"><div><dt>보내는 매장</dt><dd>{storeName}</dd></div><div><dt>제보 종류</dt><dd>{SUPPORT_CATEGORIES[draft.category]}</dd></div><div><dt>제목</dt><dd>{draft.title}</dd></div><div><dt>내용</dt><dd>{draft.body}</dd></div>
              {draft.impact?.trim() && <div><dt>업무에 미치는 영향</dt><dd>{draft.impact}</dd></div>}
              {draft.reproductionSteps?.trim() && <div><dt>현상이 나타난 순서</dt><dd>{draft.reproductionSteps}</dd></div>}
              {draft.attemptedActions?.trim() && <div><dt>이미 해본 조치와 결과</dt><dd>{draft.attemptedActions}</dd></div>}
            </dl>
            {draft.uploads.length > 0 && <><h4>보낼 이미지 · {draft.uploads.length}개</h4><div className="hq-support-images">{draft.uploads.map((upload, index) => <UploadPreview key={upload.attachment.id} upload={upload} index={index} />)}</div></>}
            {diagnosticsIncluded && draft.diagnostics && <><h4>함께 보낼 프로그램 정보</h4><Diagnostics value={draft.diagnostics} /></>}
            <div className="hq-support-actions"><button type="button" disabled={busy} onClick={() => setReview(false)}>돌아가서 수정</button>
              <button type="button" className="primary-button" disabled={busy || pendingFor(draft.ticketId)} onClick={() => work((client, ticket) => transmit(client, ticket,
                command("support.submit", { operationId: draft.operationId, ticketId: draft.ticketId, category: draft.category, title: draft.title.trim(), body: draft.body.trim(), impact: draft.impact ?? "", reproductionSteps: draft.reproductionSteps ?? "", ...(draft.attemptedActions?.trim() ? { attemptedActions: draft.attemptedActions } : {}), attachments: draft.uploads.map(upload => upload.attachment), diagnostics: diagnosticsIncluded ? draft.diagnostics : null }), draft.uploads))}>본사로 보내기</button></div>
          </> : <form onSubmit={event => { event.preventDefault(); setReview(true); }}>
            <SupportTopics key={draft.ticketId} draft={draft} updateDraft={updateDraft} disabled={busy} />
            <div className="hq-support-subject">
              <label>제보 종류<select value={draft.category} disabled={busy} onChange={event => updateDraft({ category: event.target.value })}>{Object.entries(SUPPORT_CATEGORIES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
              <label>제목<input required maxLength={120} value={draft.title} disabled={busy} onChange={event => updateDraft({ title: event.target.value })} /></label>
            </div>
            <label>내용<textarea aria-label="내용" required rows={3} maxLength={8000} value={draft.body} disabled={busy} placeholder="불편한 점이나 필요한 기능을 편하게 적어주세요." onChange={event => updateDraft({ body: event.target.value })} /></label>
            <div className="hq-support-actions"><button type="button" disabled={busy || pendingFor(draft.ticketId)} onClick={() => work((client, ticket) => save(client, ticket))}>초안 저장</button>
              <button type="button" disabled={busy || pendingFor(draft.ticketId)} onClick={() => work((client, ticket) => save(client, ticket, true))}>초안 저장하고 닫기</button>
              <button className="primary-button" disabled={busy || !draft.title.trim() || !draft.body.trim() || pendingFor(draft.ticketId)}>보내기 전 내용 확인</button></div>
            <small>확인 화면에서 ‘본사로 보내기’를 눌러야 접수됩니다. 사진과 추가 설명은 선택 사항입니다.</small>
            <section className="hq-support-section"><h4>사진·화면 캡처 <small>선택 사항</small></h4><p>PNG·JPEG·WebP 이미지 최대 5개, 각 5 MiB까지 첨부할 수 있습니다.</p>
              <label>첨부할 이미지 고르기<input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy || draft.uploads.length >= SUPPORT_ATTACHMENT_MAX_COUNT} onChange={event => {
                const files = [...event.target.files]; event.target.value = "";
                if (!files.length) return;
                void work(async (_, ticket) => {
                  if (draft.uploads.length + files.length > SUPPORT_ATTACHMENT_MAX_COUNT) throw Object.assign(new Error("HQ_SUPPORT_ATTACHMENT_LIMIT"), { code: "HQ_SUPPORT_ATTACHMENT_LIMIT" });
                  const prepared = [];
                  for (const file of files) { prepared.push(await prepareSupportImage(file)); if (!current(ticket)) return; }
                  updateDraft({ uploads: [...draft.uploads, ...prepared] });
                });
              }} /></label>
              <div className="hq-support-images">{draft.uploads.map((upload, index) => <UploadPreview key={upload.attachment.id} upload={upload} index={index} busy={busy}
                onEdit={() => setImageEditor(upload.attachment.id)} onRemove={() => updateDraft({ uploads: draft.uploads.filter(item => item.attachment.id !== upload.attachment.id) })} />)}</div>
            </section>
            <details className="hq-support-section hq-support-optional"><summary>추가 설명 · 선택 사항{[draft.impact, draft.reproductionSteps, draft.attemptedActions].some(value => value?.trim()) ? " · 작성된 내용 있음" : ""}</summary>
              <div className="hq-support-optional-fields">
                <label>업무에 미치는 영향 <small>선택 사항 · 최대 1,000자</small><textarea rows={2} maxLength={1000} value={draft.impact ?? ""} disabled={busy} placeholder="예: 예약 시간을 한 번 더 확인하고 있습니다." onChange={event => updateDraft({ impact: event.target.value })} /></label>
                <label>현상이 나타난 순서 <small>선택 사항 · 최대 2,000자</small><textarea rows={3} maxLength={2000} value={draft.reproductionSteps ?? ""} disabled={busy} placeholder="예: 예약 시간을 변경한 뒤 목록으로 돌아왔습니다." onChange={event => updateDraft({ reproductionSteps: event.target.value })} /></label>
                <label>이미 해본 조치와 결과 <small>선택 사항 · 최대 2,000자</small><textarea rows={3} maxLength={2000} value={draft.attemptedActions ?? ""} disabled={busy} aria-describedby="hq-support-attempted-actions-help" placeholder="예: 앱을 다시 열었지만 같은 표시가 남았습니다." onChange={event => updateDraft({ attemptedActions: event.target.value })} /></label>
                <p id="hq-support-attempted-actions-help" className="hq-support-muted">이미 해본 내용이 있으면 적어주세요. 제보를 위해 같은 조치를 다시 할 필요는 없습니다.</p>
              </div>
            </details>
            <details className="hq-support-section hq-support-optional"><summary>프로그램 정보 · {diagnosticsIncluded && draft.diagnostics ? "전송 포함" : "전송 안 함"}</summary><div className="hq-support-optional-fields"><p>앱 버전·사용 환경·문제 코드·연결 상태를 확인해 함께 보낼 수 있습니다. 고객자료나 전체 로그는 포함하지 않습니다.</p>
              <Diagnostics value={draft.diagnostics} />
              {draft.diagnostics && <label className="hq-support-check"><input type="checkbox" checked={diagnosticsIncluded} disabled={busy} onChange={event => { setDiagnosticsIncluded(event.target.checked); setDirty(true); }} />위 기본 진단정보를 함께 보냅니다.</label>}
              {typeof api?.diagnostics === "function" && <button type="button" disabled={busy} onClick={() => work(async (client, ticket) => {
                const value = validateSupportDiagnostics(await client.diagnostics()); if (!current(ticket)) return;
                updateDraft({ diagnostics: value }); setDiagnosticsIncluded(value !== null);
              })}>진단정보 다시 확인</button>}
            </div></details>
            <button type="button" className="hq-support-review-link" onClick={() => editorHeading.current?.focus()}>작성한 내용으로 돌아가기</button>
          </form>}
        </section> : view ? <article className="hq-support-surface hq-support-detail" aria-labelledby="hq-support-detail-title">
          <small>{SUPPORT_CATEGORIES[view.ticket.category]} · 접수 번호 {view.ticket.receiptNumber}</small><h3 id="hq-support-detail-title" ref={detailHeading} tabIndex={-1}>{view.ticket.title}</h3>
          <button type="button" className="hq-support-list-return" disabled={locked} onClick={() => listHeading.current?.focus()}>접수 목록으로 이동</button>
          <button type="button" disabled={busy} onClick={() => work(async (client, ticket) => {
            const latest = await read(client, workspace.binding, "support.get", { ticketId: view.ticket.ticketId });
            if (!current(ticket)) return;
            setView(latest); setActionReview(null);
            if (assignmentOpen) { await loadAssignees(client, ticket); if (current(ticket)) setMessage("최신 이력과 담당 후보를 불러왔습니다. 담당자를 새로 선택해주세요."); }
            else setMessage("최신 처리 이력을 불러왔습니다. 작성 중인 답변·확인 메모는 유지했습니다.");
          })}>최신 이력 확인</button>
          <dl className="hq-support-diagnostics"><div><dt>보낸 매장</dt><dd>{storeName}</dd></div><div><dt>본사 접수 시각</dt><dd>{date(view.ticket.submittedAt)}</dd></div><div><dt>작성자</dt><dd>{view.ticket.submittedBy.name}{view.ticket.submissionCapacity === "hq_master_store_representative" ? " · 본사 매장 대표 자격" : " · 매장관리자"}</dd></div><div><dt>현재 본사 담당</dt><dd>{assigneeLabel(view.ticket.assignee)}</dd></div></dl>
          <StatusPair status={view.ticket.status} /><p className="hq-support-muted">본사 답변과 매장의 해결 확인은 따로 기록됩니다.</p>
          {hq && (triageTicketId === view.ticket.ticketId || triagePendingFor(view.ticket.ticketId)
            ? <HeadquartersSupportTriage key={`triage-${JSON.stringify([workspace.binding, storeId, view.ticket.ticketId])}`} api={api} binding={workspace.binding} storeId={storeId} ticketId={view.ticket.ticketId}
              onDirtyChange={setTriageDirty} onBusyChange={setTriageBusy} />
            : <div className="hq-support-actions"><button type="button" disabled={busy} onClick={() => setTriageTicketId(view.ticket.ticketId)}>본사 내부 검토 열기</button></div>)}
          {hq && !assignmentOpen && <div className="hq-support-actions"><button type="button" disabled={locked || pendingFor(view.ticket.ticketId)} onClick={() => work(loadAssignees)}>{view.ticket.assignee ? "본사 담당 변경" : "본사 담당 지정"}</button></div>}
          {hq && assignmentOpen && !actionReview && <form className="hq-support-section hq-support-assignment" onSubmit={event => { event.preventDefault(); if (!assigneeChoice) return;
            setActionReview(command("support.assign", { operationId: createUuidV4(), ticketId: view.ticket.ticketId, expectedRevision: view.ticket.revision, assigneeAccountId: assigneeChoice.accountId })); }}>
            <h4>본사 담당 선택</h4><p>현재 담당 · {assigneeLabel(view.ticket.assignee)}. 이름과 로그인 아이디를 확인한 뒤 선택해주세요.</p>
            <label>변경할 담당<select value={assigneeChoice?.accountId ?? ""} disabled={busy || pendingFor(view.ticket.ticketId)} onChange={event => setAssigneeChoice(assignees.find(row => row.accountId === event.target.value) ?? null)}>
              <option value="">담당자를 선택해주세요</option>{assignees.map(candidate => <option key={candidate.accountId} value={candidate.accountId} disabled={candidate.accountId === view.ticket.assignee?.accountId}>{candidateLabel(candidate)}{candidate.accountId === view.ticket.assignee?.accountId ? " (현재 담당)" : ""}</option>)}</select></label>
            {!assignees.length && <p>{busy ? "담당 후보를 확인하고 있습니다." : assigneesLoaded ? "현재 지정할 수 있는 본사 담당 후보가 없습니다." : "담당 후보를 확인하지 못했습니다. ‘담당 후보 새로 확인’을 눌러 다시 조회해주세요."}</p>}
            <div className="hq-support-actions">{assigneeCursor && <button type="button" disabled={busy} onClick={() => work((client, ticket) => loadAssignees(client, ticket, true))}>담당 후보 더 보기</button>}
              <button type="button" disabled={busy} onClick={() => work(loadAssignees)}>담당 후보 새로 확인</button></div>
            <div className="hq-support-actions"><button className="primary-button" disabled={busy || !assigneeChoice || pendingFor(view.ticket.ticketId)}>선택한 담당 확인</button><button type="button" disabled={busy} onClick={clearAssignment}>담당 선택 취소</button></div>
          </form>}
          {hq && actionReview?.action === "support.assign" && <section className="hq-support-section hq-support-action-review" aria-label="담당 변경 내용 확인"><h4>담당 변경 내용 확인</h4>
            <dl className="hq-support-review"><div><dt>현재 담당</dt><dd>{assigneeLabel(view.ticket.assignee)}</dd></div><div><dt>변경할 담당</dt><dd>{assigneeChoice ? candidateLabel(assigneeChoice) : "선택되지 않음"}</dd></div></dl>
            <p>이 담당으로 지정하고 변경 이력을 남깁니다. 본사 답변과 매장 해결 상태는 바뀌지 않습니다.</p>
            <div className="hq-support-actions"><button type="button" disabled={busy} onClick={() => setActionReview(null)}>돌아가서 담당 수정</button><button type="button" className="primary-button" disabled={busy || !assigneeChoice || pendingFor(view.ticket.ticketId)} onClick={() => work((client, ticket) => transmit(client, ticket, actionReview))}>담당 변경 저장</button></div>
          </section>}
          <section className="hq-support-section"><h4>매장이 보낸 원문</h4><div className="hq-support-original">{view.ticket.body}</div></section>
          {view.ticket.impact?.trim() && <section className="hq-support-section"><h4>업무에 미치는 영향</h4><div className="hq-support-original">{view.ticket.impact}</div></section>}
          {view.ticket.reproductionSteps?.trim() && <section className="hq-support-section"><h4>현상이 나타난 순서</h4><div className="hq-support-original">{view.ticket.reproductionSteps}</div></section>}
          {view.ticket.attemptedActions?.trim() && <section className="hq-support-section"><h4>이미 해본 조치와 결과</h4><div className="hq-support-original">{view.ticket.attemptedActions}</div><p className="hq-support-muted">매장관리자가 직접 남긴 내용입니다. 같은 조치를 반복 안내하지 않도록 참고하며, 자동 진단이나 프로그램 복구 완료 기록을 뜻하지 않습니다.</p></section>}
          <section className="hq-support-section"><h4>접수한 이미지 · {view.ticket.attachments.length}개</h4><div className="hq-support-actions">{view.ticket.attachments.map((attachment, index) => <button type="button" key={attachment.id} disabled={busy} onClick={() => work(async (client, ticket) => {
            const blob = await readSupportAttachment({ attachment, ticketId: view.ticket.ticketId, isCurrent: () => current(ticket), read: fields => read(client, workspace.binding, "support.attachment.get", { ticketId: view.ticket.ticketId, ...fields }) });
            if (current(ticket)) { closeViewer(); const url = URL.createObjectURL(blob); viewerUrl.current = url; setViewer({ url, label: `접수한 이미지 ${index + 1}` }); }
          })}>이미지 {index + 1} 보기 · {sizeLabel(attachment.size)}</button>)}</div>{!view.ticket.attachments.length && <p>접수한 이미지가 없습니다.</p>}</section>
          <details className="hq-support-section"><summary>함께 보낸 기본 진단정보</summary><Diagnostics value={view.ticket.diagnostics} /></details>
          <section className="hq-support-section"><h4>담당·답변·해결 확인 이력 <small>최근순</small></h4>
            {!view.events.length && <p>담당 변경·본사 답변·매장 해결 확인 이력이 아직 없습니다.</p>}
            <ol className="hq-support-history">{view.events.map(event => <li key={event.revision}><strong>{event.type === "assignment" ? "본사 담당 지정·변경" : event.type === "reply" ? "본사 답변" : event.resolved ? "매장 · 해결 확인" : "매장 · 아직 해결되지 않음"}</strong>
              <small>{event.actor.name} · {date(event.at)}</small><p>{event.type === "assignment" ? `당시 지정한 담당 · ${assigneeLabel(event.assignee)}` : event.body || "별도 메모 없음"}</p></li>)}</ol>
            {view.nextBeforeRevision && <button type="button" disabled={locked} onClick={() => work(async (client, ticket) => {
              const page = await read(client, workspace.binding, "support.get", { ticketId: view.ticket.ticketId, beforeRevision: view.nextBeforeRevision });
              if (!current(ticket)) return;
              if (page.ticket.revision !== view.ticket.revision) {
                const latest = await read(client, workspace.binding, "support.get", { ticketId: view.ticket.ticketId });
                if (current(ticket)) { setView(latest); setMessage("조회 중 새 처리 이력이 도착해 최신 내용부터 다시 표시합니다."); }
              } else setView(old => ({ ...page, events: [...old.events, ...page.events] }));
            })}>이전 이력 더 보기</button>}
          </section>
          {!hq && <SupportReleaseInfoCard key={`release-info-${JSON.stringify([workspace.binding, storeId, view.ticket.ticketId])}`} api={api} binding={workspace.binding} storeId={storeId} ticketId={view.ticket.ticketId} />}
          {actionReview && actionReview.action !== "support.assign" ? <section className="hq-support-section hq-support-action-review"><h4>{hq ? "보낼 답변 확인" : "해결 확인 내용"}</h4>
            {!hq && <strong>{actionReview.resolved ? "해결됐습니다" : "아직 해결되지 않았습니다"}</strong>}<p className="hq-support-original">{actionReview.body || "별도 메모 없음"}</p>
            <p>{hq ? "이 답변을 보내도 매장 해결 확인이 자동으로 완료되지는 않습니다." : "이 선택과 메모를 본사에 보냅니다."}</p>
            <div className="hq-support-actions"><button type="button" disabled={busy} onClick={() => setActionReview(null)}>돌아가서 수정</button><button type="button" className="primary-button" disabled={busy || pendingFor(view.ticket.ticketId)} onClick={() => work((client, ticket) => transmit(client, ticket, actionReview))}>{hq ? "답변 보내기" : "확인 내용 보내기"}</button></div>
          </section> : hq ? !assignmentOpen && <form className="hq-support-section" onSubmit={event => { event.preventDefault(); setActionReview(command("support.reply", { operationId: createUuidV4(), ticketId: view.ticket.ticketId, expectedRevision: view.ticket.revision, body: reply.trim() })); }}>
            <label>매장에 보낼 답변<textarea required rows={4} maxLength={8000} value={reply} disabled={busy || pendingFor(view.ticket.ticketId)} onChange={event => setReply(event.target.value)} /></label>
            <p className="hq-support-muted">매장의 해결 여부는 매장관리자가 별도로 확인합니다.</p><div className="hq-support-actions"><button className="primary-button" disabled={busy || pendingFor(view.ticket.ticketId) || !reply.trim()}>답변 내용 확인</button><button type="button" disabled={busy || !reply} onClick={() => setReply("")}>작성한 답변 비우기</button></div>
          </form> : view.ticket.status !== "received" && <form className="hq-support-section" onSubmit={event => { event.preventDefault(); if (resolution === null) return;
            setActionReview(command("support.confirm", { operationId: createUuidV4(), ticketId: view.ticket.ticketId, expectedRevision: view.ticket.revision, resolved: resolution, body: resolutionNote.trim() })); }}>
            <fieldset disabled={busy || pendingFor(view.ticket.ticketId)}><legend>매장에서 해결 여부를 확인해주세요</legend><label className="hq-support-check"><input type="radio" name="support-resolution" checked={resolution === true} onChange={() => setResolution(true)} />해결됐습니다</label><label className="hq-support-check"><input type="radio" name="support-resolution" checked={resolution === false} onChange={() => setResolution(false)} />아직 해결되지 않았습니다</label></fieldset>
            <label>함께 보낼 메모 <small>선택 사항</small><textarea rows={3} maxLength={2000} value={resolutionNote} disabled={busy || pendingFor(view.ticket.ticketId)} onChange={event => setResolutionNote(event.target.value)} /></label>
            <div className="hq-support-actions"><button className="primary-button" disabled={busy || pendingFor(view.ticket.ticketId) || resolution === null}>확인 내용 검토</button><button type="button" disabled={busy || resolution === null} onClick={() => setResolution(null)}>해결 여부 선택 취소</button></div>
          </form>}
        </article> : <div className="hq-support-surface hq-support-empty"><h3>{hq ? "접수한 제보를 선택해주세요" : "내용을 적고, 확인한 뒤 보냅니다"}</h3>
          <p>{hq ? "목록에서 원문과 첨부, 답변 이력을 함께 볼 수 있습니다. 본사 답변만으로 매장 해결을 완료 처리하지 않습니다." : "새 제보를 작성하거나 저장한 초안을 이어 쓸 수 있습니다. 전송 대기와 실제 접수는 별도로 표시합니다."}</p></div>}
      </div>
    </>}
    {imageEditor && draft?.uploads.find(upload => upload.attachment.id === imageEditor) && <RedactionEditor key={imageEditor} upload={draft.uploads.find(upload => upload.attachment.id === imageEditor)} fallbackFocusRef={editorHeading} onClose={() => setImageEditor(null)} onApply={next => updateDraft({ uploads: draft.uploads.map(upload => upload.attachment.id === imageEditor ? next : upload) })} />}
    {viewer && <Modal title={viewer.label} onClose={closeViewer}><img className="hq-support-full-image" src={viewer.url} alt={viewer.label} /></Modal>}
    {groupsOpen && hq && workspace && <Modal title="문제 묶음 관리" busy={groupsBusy || groupsDirty} onClose={() => setGroupsOpen(false)}>
      <HeadquartersSupportGroups api={api} workspace={workspace} initialStoreId={storeId} onBusyChange={setGroupsBusy} onDirtyChange={setGroupsDirty} />
    </Modal>}
  </section>;
}
