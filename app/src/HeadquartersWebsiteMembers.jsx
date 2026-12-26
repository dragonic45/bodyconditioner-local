import { useEffect, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { validateWebsiteAdministrationResult } from "./domain/websiteAdministration.js";
import "./headquartersWebsiteMembers.css";

const roles = { viewer: "열람", editor: "운영정보", manager: "매장총괄" };
const states = { active: "사용 중", pending: "확인 대기", disabled: "비활성", uploading: "업로드 중", submitted: "검수 대기", needs_info: "보완 요청", approving: "승인 처리 중", approved: "승인", rejected: "반려", withdrawn: "철회", expired: "기간 만료" };
const decisions = { approved: "승인", needs_info: "보완 요청", rejected: "반려" };
const blankReview = () => ({ businessMatch: false, relationshipMatch: false, roleKey: "viewer", note: "" });
const invalid = () => Object.assign(new Error("HQ_WEBSITE_ADMIN_RESPONSE_INVALID"), { code: "HQ_WEBSITE_ADMIN_RESPONSE_INVALID" });
function errorText(error) {
  const code = error?.code ?? "";
  if (/NOT_CONFIGURED|CONFIGURATION/.test(code)) return "사이트 관리 연결 설정이 필요합니다. 담당자에게 연결 상태를 확인해주세요.";
  if (/SITE_LOGIN_REQUIRED/.test(code)) return "사이트 계정으로 본사에 로그인한 뒤 확인해주세요.";
  if (/SITE_LINK|WEBSITE_LINK|ACCOUNT_LINK/.test(code)) return "본사 운영 계정과 사이트 계정을 먼저 연결해주세요.";
  if (/LOGIN|SESSION|AUTHORIZATION_CHANGED/.test(code)) return "본사 관리 계정으로 다시 로그인한 뒤 확인해주세요.";
  if (/FORBIDDEN|OPERATOR_REQUIRED|PERMISSION/.test(code)) return "기존 사이트 운영자 권한이 있는 계정에서 사용할 수 있습니다.";
  if (/REVISION|CONFLICT/.test(code)) return "다른 변경이 먼저 반영됐습니다. 최신 내역을 다시 확인해주세요.";
  if (code === "HQ_WEBSITE_ADMIN_IN_PROGRESS") return "처리 중입니다. 같은 요청의 결과를 다시 확인해 주세요.";
  if (/DOCUMENT/.test(code)) return "원본 서류를 확인하지 못했습니다. 다시 조회해주세요.";
  if (/RESPONSE_INVALID/.test(code)) return "응답 내용을 확인하지 못했습니다. 다시 확인해주세요.";
  return "사이트 관리 요청을 확인하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해주세요.";
}
async function checkedDocument(document) {
  const binary = atob(document.base64), bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  if (bytes.length !== document.size || btoa(binary) !== document.base64) throw invalid();
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join("");
  const signature = document.mediaType === "image/png" ? bytes[0] === 137 && String.fromCharCode(...bytes.slice(1, 4)) === "PNG"
    : document.mediaType === "image/jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  if (digest !== document.sha256 || !signature) throw invalid();
  return new Blob([bytes], { type: document.mediaType });
}
function Pager({ page, hasMore, disabled, onChange, unit = "명" }) {
  return <div className="website-member-pager"><button type="button" className="secondary-button" disabled={disabled || page === 1} onClick={() => onChange(page - 1)}>이전 25{unit}</button><span>{page}페이지 · 최대 25{unit}</span><button type="button" className="secondary-button" disabled={disabled || !hasMore} onClick={() => onChange(page + 1)}>다음 25{unit}</button></div>;
}
function RoleSelect({ value, onChange, disabled }) {
  return <label>사이트 매장 역할<select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>{Object.entries(roles).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>;
}

export function HeadquartersWebsiteMembers({ api, onDirtyChange }) {
  const [status, setStatus] = useState(null), [tab, setTab] = useState("members");
  const [query, setQuery] = useState(""), [members, setMembers] = useState(null), [search, setSearch] = useState("");
  const [member, setMember] = useState(null), [memberId, setMemberId] = useState(null), [stores, setStores] = useState([]);
  const [storeId, setStoreId] = useState(""), [roleKey, setRoleKey] = useState("viewer");
  const [applications, setApplications] = useState(null), [filter, setFilter] = useState("pending"), [application, setApplication] = useState(null);
  const [review, setReview] = useState(blankReview), [documentUrl, setDocumentUrl] = useState(null), [documentRead, setDocumentRead] = useState(false);
  const [loading, setLoading] = useState({}), [errors, setErrors] = useState({}), [message, setMessage] = useState("");
  const [preview, setPreview] = useState(null), [pending, setPending] = useState(null), [writing, setWriting] = useState(false);
  const alive = useRef(true), session = useRef(0), slots = useRef({}), documentRef = useRef(null), writeRef = useRef(null), pendingRef = useRef(null);
  const apiRef = useRef(api); apiRef.current = api;
  const ownedApi = useRef(api);
  if (ownedApi.current !== api) { ownedApi.current = api; session.current += 1; }
  const scopedApi = api;
  const assignmentDirty = Boolean(storeId), reviewDirty = review.businessMatch || review.relationshipMatch || review.roleKey !== "viewer" || Boolean(review.note);
  const dirty = assignmentDirty || reviewDirty || Boolean(preview || pending || writing);
  const locked = dirty || writing;
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  function clearDocument() {
    slots.current.document = (slots.current.document ?? 0) + 1;
    if (documentRef.current) URL.revokeObjectURL(documentRef.current);
    documentRef.current = null; setDocumentUrl(null); setDocumentRead(false);
    setLoading(old => ({ ...old, document: false }));
  }
  async function load(action, request, slot, apply) {
    const version = session.current, token = (slots.current[slot] ?? 0) + 1; slots.current[slot] = token;
    const current = () => alive.current && apiRef.current === scopedApi && session.current === version && slots.current[slot] === token;
    setLoading(old => ({ ...old, [slot]: true })); setErrors(old => ({ ...old, [slot]: "" }));
    let timer;
    try {
      const input = { action, request };
      const result = await Promise.race([scopedApi.load(input), new Promise((_, reject) => { timer = setTimeout(() => reject({ code: "HQ_WEBSITE_ADMIN_TIMEOUT" }), 20000); })]);
      if (!current()) return;
      validateWebsiteAdministrationResult(input, result);
      if (action === "document") {
        const blob = await checkedDocument(result.document);
        if (!current()) return;
        if (documentRef.current) URL.revokeObjectURL(documentRef.current);
        const url = URL.createObjectURL(blob); documentRef.current = url; setDocumentUrl(url); setDocumentRead(true);
      } else apply(result);
    } catch (error) { if (current()) setErrors(old => ({ ...old, [slot]: errorText(error) })); }
    finally { clearTimeout(timer); if (current()) setLoading(old => ({ ...old, [slot]: false })); }
  }
  function loadMembers(page = 1, name = search) {
    setMember(null); setMemberId(null); slots.current.member = (slots.current.member ?? 0) + 1;
    setLoading(old => ({ ...old, member: false }));
    setErrors(old => ({ ...old, member: "" })); setMembers(null);
    void load("members", { query: name, page }, "members", setMembers);
  }
  function loadApplications(page = 1, state = filter) {
    setApplication(null); setReview(blankReview()); clearDocument(); setApplications(null);
    setErrors(old => ({ ...old, document: "" }));
    void load("applications", { status: state, page }, "applications", setApplications);
  }
  function selectMember(item) {
    setMember(null); setMemberId(item.id); setStoreId(""); setRoleKey("viewer"); setMessage("");
    void load("member", { memberId: item.id }, "member", result => setMember(result.member));
  }
  function selectApplication(item) {
    clearDocument(); setApplication(item); setReview(blankReview()); setMessage(""); setErrors(old => ({ ...old, document: "", write: "" }));
  }
  useEffect(() => {
    alive.current = true; setStatus(null); setMembers(null); setMember(null); setMemberId(null); setApplications(null); setApplication(null);
    setQuery(""); setSearch(""); setFilter("pending"); setTab("members");
    setStores([]); setStoreId(""); setRoleKey("viewer"); setReview(blankReview()); setPreview(null); setPending(null); pendingRef.current = null;
    writeRef.current = null; setWriting(false); setErrors({}); setMessage(""); setLoading({}); clearDocument();
    if (typeof api?.load !== "function" || typeof api?.submit !== "function") { setErrors({ status: errorText({ code: "HQ_WEBSITE_ADMIN_NOT_CONFIGURED" }) }); return; }
    void load("status", {}, "status", setStatus);
    return () => { alive.current = false; session.current += 1; if (documentRef.current) URL.revokeObjectURL(documentRef.current); documentRef.current = null; };
  }, [api]);
  useEffect(() => {
    if (!status?.available) return;
    loadMembers(1, search); void load("stores", {}, "stores", result => setStores(result.items));
    loadApplications(1, filter);
  }, [status]);
  function resetDraft() { setStoreId(""); setRoleKey("viewer"); setReview(blankReview()); setPreview(null); setErrors(old => ({ ...old, write: "" })); }
  async function submit(input) {
    if (writeRef.current || apiRef.current !== scopedApi) return;
    const original = pendingRef.current ?? input;
    if (!original) return;
    pendingRef.current = original; setPending(original); setPreview(null);
    const token = {}, version = session.current; writeRef.current = token; setWriting(true); setErrors(old => ({ ...old, write: "" })); setMessage("");
    const current = () => alive.current && apiRef.current === scopedApi && session.current === version && writeRef.current === token;
    let timer;
    try {
      const result = await Promise.race([scopedApi.submit(original), new Promise((_, reject) => { timer = setTimeout(() => reject({ code: "HQ_WEBSITE_ADMIN_TIMEOUT" }), 20000); })]);
      if (!current()) return;
      validateWebsiteAdministrationResult(original, result);
      pendingRef.current = null; setPending(null); resetDraft();
      if (original.action === "assign") {
        setMessage(result.preservedExisting ? "기존 사이트 매장 역할을 유지했습니다." : "사이트 회원의 매장 연결을 확인했습니다.");
        void load("member", { memberId: original.request.memberId }, "member", value => setMember(value.member));
        void load("members", { query: search, page: members?.page ?? 1 }, "members", setMembers);
      } else {
        setMessage(`서류 ${decisions[original.request.decision]} 결과를 확인했습니다.`); setApplication(result.application); clearDocument();
        void load("applications", { status: filter, page: applications?.page ?? 1 }, "applications", setApplications);
      }
    } catch (error) {
      if (current()) {
        // CONFLICT is the server's confirmed rejection without a mutation.
        // In-progress, unconfirmed and malformed responses keep the original operation.
        if (error?.code === "HQ_WEBSITE_ADMIN_CONFLICT") {
          pendingRef.current = null; setPending(null); resetDraft();
          if (original.action === "assign") loadMembers(members?.page ?? 1, search);
          else loadApplications(applications?.page ?? 1, filter);
        }
        setErrors(old => ({ ...old, write: errorText(error) }));
      }
    }
    finally { clearTimeout(timer); if (current()) { writeRef.current = null; setWriting(false); } }
  }
  const chosenStore = stores.find(item => item.id === storeId), existing = member?.stores.find(item => item.id === storeId);
  const editableApplication = application && ["submitted", "needs_info"].includes(application.status);
  const showError = slot => errors[slot] && <p role="alert" className="website-member-alert">{errors[slot]}</p>;
  return <section className="hq-website-members" aria-label="사이트 회원·매장">
    <header><div><h2>사이트 회원·매장</h2><p>사이트 회원의 매장 연결과 제출 서류를 확인합니다.</p></div>
      <button type="button" className="secondary-button" disabled={locked || Object.values(loading).some(Boolean)} onClick={() => { setStatus(null); void load("status", {}, "status", setStatus); }}>운영 권한 다시 확인</button></header>
    {showError("status")}{loading.status && <p role="status">사이트 운영 권한을 확인하고 있습니다…</p>}
    {status && !status.available && <p role="status" className="website-member-alert">사이트 관리 연결이 준비되지 않았습니다.</p>}
    {status?.available && <>
      <p className="website-member-account">사이트 운영자 · {status.operator.displayName}</p>
      <nav aria-label="사이트 관리 구분"><button type="button" className="secondary-button" disabled={locked} aria-pressed={tab === "members"} onClick={() => { setTab("members"); clearDocument(); setMessage(""); }}>회원·매장 연결</button><button type="button" className="secondary-button" disabled={locked} aria-pressed={tab === "applications"} onClick={() => { setTab("applications"); setMessage(""); }}>서류 검수</button></nav>
      {message && <p role="status" className="website-member-notice">{message}</p>}
      {showError("write")}
      {pending && <div className="website-member-confirm" role="region" aria-label="기존 요청 확인"><h3>기존 요청 확인 필요</h3><p>처리 결과가 확인될 때까지 새 요청을 만들지 않습니다. 같은 내용으로 결과를 다시 확인합니다.</p><button type="button" className="primary-button" disabled={writing} onClick={() => void submit()}>같은 요청 결과 확인</button></div>}
      {writing && <p role="status">요청 결과를 확인하고 있습니다…</p>}
      {tab === "members" ? <>
        <form className="website-member-search" onSubmit={event => { event.preventDefault(); if (locked) return; setSearch(query.trim()); loadMembers(1, query.trim()); }}><label>회원 이름 검색<input value={query} maxLength={80} disabled={locked} onChange={event => setQuery(event.target.value)} placeholder="이름 또는 닉네임" /></label><button type="submit" className="primary-button" disabled={locked}>회원 검색</button></form>
        {showError("members")}{loading.members && <p role="status">회원 목록을 불러오고 있습니다…</p>}
        <div className="website-member-columns"><div className="website-member-list" aria-label="사이트 회원 목록">
          {members?.items.length === 0 && <p>검색 조건에 맞는 회원이 없습니다.</p>}
          {members?.items.map(item => <button type="button" className="website-member-row" key={item.id} disabled={locked} aria-pressed={memberId === item.id} onClick={() => selectMember(item)}><strong>{item.nickname || "이름 미등록"}</strong><span>{states[item.status] ?? "회원 상태 확인 필요"}</span><small>{item.stores.length ? item.stores.map(store => `${store.name} · ${roles[store.roleKey]}`).join(" / ") : "연결된 매장 없음"}</small></button>)}
          {members && <Pager page={members.page} hasMore={members.hasMore} disabled={locked || loading.members} onChange={page => loadMembers(page)} />}
        </div><div className="website-member-detail" aria-label="선택 회원 상세">
          {showError("member")}{loading.member && <p role="status">회원 상세를 확인하고 있습니다…</p>}
          {!member && !loading.member && <p>회원을 선택하면 확인된 이메일과 매장 연결을 볼 수 있습니다.</p>}
          {member && <><h3>{member.nickname || "이름 미등록"}</h3><p>확인된 이메일 · {member.emailConfirmed && member.email ? member.email : "확인된 이메일 없음"}</p><h4>현재 사이트 매장 역할</h4>{member.stores.length ? <ul>{member.stores.map(store => <li key={store.id}>{store.name} · {roles[store.roleKey]}</li>)}</ul> : <p>연결된 매장이 없습니다.</p>}
            {showError("stores")}<label>연결할 매장<select value={storeId} disabled={!!preview || !!pending || writing || loading.stores} onChange={event => { setStoreId(event.target.value); setMessage(""); }}><option value="">매장 선택</option>{stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label>
            {existing ? <p>이미 {roles[existing.roleKey]} 역할로 연결되어 있습니다. 기존 역할을 유지합니다.</p> : <RoleSelect value={roleKey} disabled={!!preview || !!pending || writing} onChange={setRoleKey} />}
            <button type="button" className="primary-button" disabled={!chosenStore || !!existing || !!preview || !!pending || writing} onClick={() => setPreview({ action: "assign", request: { memberId: member.id, businessId: storeId, roleKey, confirmed: true }, title: `${member.nickname || "선택 회원"} → ${chosenStore.name}`, detail: roles[roleKey] })}>매장 연결 검토</button>
          </>}
        </div></div>
      </> : <>
        <label className="website-member-filter">서류 목록<select aria-label="서류 목록" value={filter} disabled={locked} onChange={event => { setFilter(event.target.value); loadApplications(1, event.target.value); }}><option value="pending">검수 대기</option><option value="all">전체</option></select></label>
        {showError("applications")}{loading.applications && <p role="status">서류 신청을 불러오고 있습니다…</p>}
        <div className="website-member-columns"><div className="website-member-list" aria-label="서류 신청 목록">
          {applications?.items.length === 0 && <p>해당하는 서류 신청이 없습니다.</p>}
          {applications?.items.map(item => <button type="button" className="website-member-row" key={item.id} disabled={locked} aria-pressed={application?.id === item.id} onClick={() => selectApplication(item)}><strong>{item.businessName}</strong><span>{item.memberName || "탈퇴 회원"} · {states[item.status]}</span></button>)}
          {applications && <Pager unit="건" page={applications.page} hasMore={applications.hasMore} disabled={locked || loading.applications} onChange={page => loadApplications(page)} />}
        </div><div className="website-member-detail" aria-label="선택 서류 검수">
          {!application && <p>신청을 선택한 뒤 원본 서류를 열어 확인해주세요.</p>}
          {application && <><h3>{application.businessName}</h3><p>신청 회원 · {application.memberName || "탈퇴 회원"}</p><p>신청 관계 · {{ owner: "대표자", employee: "직원", manager: "관리자" }[application.relation] ?? "제출 서류에서 확인"} · {states[application.status]}</p>
            <p>원본 보관 기한 · {new Date(application.deleteAfter).toLocaleDateString("ko-KR")}</p>
            <button type="button" className="secondary-button" disabled={!application.documentAvailable || loading.document || !!pending || writing} onClick={() => void load("document", { applicationId: application.id, expectedRevision: application.revision }, "document", null)}>원본 서류 보기</button>
            {!application.documentAvailable && <p>원본을 조회할 수 없는 신청입니다.</p>}{showError("document")}{loading.document && <p role="status">원본 서류를 검증하고 있습니다…</p>}
            {documentUrl && <div className="website-member-document"><img src={documentUrl} alt={`${application.businessName} 제출 원본 서류`} /><button type="button" className="secondary-button" onClick={clearDocument}>원본 서류 닫기</button></div>}
            {editableApplication && <fieldset disabled={!!preview || !!pending || writing}><legend>서류 확인</legend><label className="website-member-check"><input type="checkbox" checked={review.businessMatch} onChange={event => setReview({ ...review, businessMatch: event.target.checked })} />상호·사업자 정보가 서류와 일치합니다</label><label className="website-member-check"><input type="checkbox" checked={review.relationshipMatch} onChange={event => setReview({ ...review, relationshipMatch: event.target.checked })} />신청 회원과 매장의 관계를 확인했습니다</label><RoleSelect value={review.roleKey} onChange={value => setReview({ ...review, roleKey: value })} /><label>검수 메모<textarea maxLength={500} value={review.note} onChange={event => setReview({ ...review, note: event.target.value })} placeholder="보완 요청·반려 시 이유를 입력해주세요" /></label><div className="website-member-actions">{Object.entries(decisions).map(([decision, label]) => <button key={decision} type="button" className={decision === "approved" ? "primary-button" : "secondary-button"} disabled={decision === "approved" ? !review.businessMatch || !review.relationshipMatch || !documentRead : !review.note.trim()} onClick={() => setPreview({ action: "review", request: { applicationId: application.id, expectedRevision: application.revision, decision, ...review, note: review.note.trim(), confirmed: true }, title: `${application.businessName} · ${label}`, detail: `${application.memberName || "탈퇴 회원"} · ${roles[review.roleKey]}` })}>{label} 검토</button>)}</div></fieldset>}
            <p className="website-member-note">서류 승인으로 고객 설문 원문 열람 권한이 자동으로 부여되지는 않습니다.</p>
          </>}
        </div></div>
      </>}
      {preview && <div className="website-member-confirm" role="region" aria-label="최종 변경 확인"><h3>변경 전 최종 확인</h3><strong>{preview.title}</strong><p>{preview.detail}</p>{preview.request.note && <p>{preview.request.note}</p>}<p>사이트 매장 역할에 반영합니다. 기존에 연결된 역할은 유지합니다.</p><button type="button" className="primary-button" onClick={() => void submit({ action: preview.action, request: { ...preview.request, operationId: createUuidV4() } })}>확인하고 반영</button><button type="button" className="secondary-button" onClick={() => setPreview(null)}>계속 수정</button></div>}
      {dirty && !pending && !writing && <button type="button" className="secondary-button" onClick={resetDraft}>변경 취소</button>}
      <p className="website-member-note">프로그램 직원 권한은 기존 매장·직원 관리에서 유지됩니다.</p>
    </>}
  </section>;
}
