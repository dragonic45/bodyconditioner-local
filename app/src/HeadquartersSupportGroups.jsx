import { useEffect, useId, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { SUPPORT_CATEGORIES, SUPPORT_STATUSES } from "./domain/headquartersSupport.js";
import { validateSupportGroupRequest } from "./domain/headquartersSupportGroups.js";
import "./headquartersSupportGroups.css";

const date = value => value ? new Date(value).toLocaleString("ko-KR") : "미확인";
const referenceKey = row => JSON.stringify([row.storeId, row.ticketId]);
const actionLabel = action => ({ "support.group.create": "묶음 생성", "support.group.rename": "이름 변경", "support.group.link": "제보 연결", "support.group.unlink": "연결 해제" })[action] ?? "묶음 작업";
const eventLabel = type => ({ created: "묶음 생성", renamed: "이름 변경", linked: "제보 연결", unlinked: "연결 해제" })[type] ?? "변경";
const blankPage = () => ({ items: [], nextCursor: null, loaded: false, failed: false });
const messages = {
  HQ_SUPPORT_GROUP_INVALID: "묶음 이름과 선택한 대상을 확인해주세요. 이름은 한 줄, 120자까지 적을 수 있습니다.",
  HQ_SUPPORT_GROUP_PENDING: "이 묶음에 수신을 확인하지 못한 요청이 있습니다. 같은 요청의 결과를 먼저 확인해주세요.",
  HQ_SUPPORT_GROUP_STALE: "묶음에 다른 변경이 도착했습니다. 최신 구성과 이력을 읽고 대상을 다시 선택해주세요.",
  HQ_SUPPORT_GROUP_NOT_FOUND: "현재 권한 범위에서 이 묶음을 확인하지 못했습니다. 목록을 다시 확인해주세요.",
  HQ_SUPPORT_GROUP_EXISTS: "이미 등록된 묶음이어서 새로 만들지 않았습니다. 최신 목록에서 확인해주세요.",
  HQ_SUPPORT_GROUP_LINK_EXISTS: "이 제보는 이미 해당 묶음에 연결되어 있습니다. 최신 구성을 확인해주세요.",
  HQ_SUPPORT_GROUP_LINK_NOT_FOUND: "이 제보의 연결을 찾지 못해 해제하지 않았습니다. 최신 구성을 확인해주세요.",
  HQ_SUPPORT_NOT_FOUND: "현재 범위에서 해당 제보를 확인하지 못했습니다. 매장과 접수를 다시 조회해주세요.",
  HQ_ID_REUSED: "원래 요청과 다른 내용이 확인되어 반영하지 않았습니다. 최신 내용을 읽고 새로 선택해주세요.",
  HQ_FORBIDDEN: "현재 본사 계정으로 이 작업을 처리할 권한을 확인하지 못했습니다.",
  HQ_SUPPORT_CONTEXT_CHANGED: "계정이나 권한 범위가 바뀌었습니다. 창을 닫고 현재 계정으로 다시 확인해주세요.",
  HQ_SUPPORT_GROUP_LIST_UNAVAILABLE: "묶음 목록을 확인하지 못했습니다. 앞서 읽은 목록은 유지되며 다시 조회할 수 있습니다.",
  HQ_SUPPORT_GROUP_REFRESH_UNAVAILABLE: "변경 수신은 확인했지만 최신 목록이나 구성을 읽지 못했습니다. 최신 구성을 다시 확인해주세요.",
};
const errorText = cause => messages[cause?.code] ?? "처리 결과를 확인하지 못했습니다. 전송 대기는 완료가 아니며 같은 요청으로 결과를 다시 확인할 수 있습니다.";
const fail = code => Object.assign(new Error(code), { code });

export function HeadquartersSupportGroups({ api, workspace, initialStoreId, onBusyChange, onDirtyChange }) {
  const titleId = useId(), apiRef = useRef(api), callbacks = useRef({ onBusyChange, onDirtyChange });
  apiRef.current = api; callbacks.current = { onBusyChange, onDirtyChange };
  const mounted = useRef(false), generation = useRef(0), working = useRef(false), ticketNames = useRef(new Map());
  const detailHeading = useRef(null), originalHeading = useRef(null), originalTrigger = useRef(null), reviewHeading = useRef(null), nameInput = useRef(null);
  const stores = workspace?.stores ?? [], baseStoreId = stores.some(row => row.id === initialStoreId) ? initialStoreId : stores[0]?.id ?? "";
  const scopeKey = JSON.stringify([workspace?.binding, workspace?.role, stores.map(row => row.id)]);
  const [available, setAvailable] = useState(workspace?.role === "hq");
  const [groupList, setGroupList] = useState(blankPage), [selected, setSelected] = useState(null), [history, setHistory] = useState(null);
  const [requests, setRequests] = useState([]), [nameDraft, setNameDraft] = useState(null), [review, setReview] = useState(null);
  const [adding, setAdding] = useState(false), [candidateStore, setCandidateStore] = useState(baseStoreId), [candidateQuery, setCandidateQuery] = useState("");
  const [candidates, setCandidates] = useState(() => ({ ...blankPage(), storeId: baseStoreId, query: "" })), [candidate, setCandidate] = useState(null), [original, setOriginal] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const dirty = !!review || !!candidate || !!nameDraft && (nameDraft.name !== nameDraft.originalName || nameDraft.storeId !== nameDraft.originalStoreId);
  const locked = busy || dirty, pending = requests.filter(row => row.state === "pending"), rejected = requests.filter(row => row.state === "rejected");
  const current = token => mounted.current && generation.current === token;
  const storeName = id => stores.find(row => row.id === id)?.name ?? "매장 이름 미확인";
  const pendingFor = groupId => pending.some(row => row.request.groupId === groupId);
  const read = (client, action, fields = {}, storeId = baseStoreId) => client.read({ binding: workspace.binding, request: { action, storeId, ...fields } });
  const groupName = row => row.request.name ?? groupList.items.find(item => item.groupId === row.request.groupId)?.name ?? (selected?.group.groupId === row.request.groupId ? selected.group.name : "선택한 묶음");

  function clearEditing() {
    setNameDraft(null); setReview(null); setAdding(false); setCandidate(null); setOriginal(null);
    setCandidateStore(baseStoreId); setCandidateQuery(""); setCandidates({ ...blankPage(), storeId: baseStoreId, query: "" });
  }
  function replaceRequest(row) { setRequests(old => [...old.filter(item => item.id !== row.id), row].sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))); }
  async function queue(client, token) {
    const loaded = await client.load(); if (!current(token)) return [];
    if (!loaded.available || loaded.role !== "hq" || JSON.stringify(loaded.binding) !== JSON.stringify(workspace.binding)) {
      setAvailable(false); setRequests([]); setSelected(null); setHistory(null); setGroupList(blankPage()); clearEditing(); ticketNames.current.clear();
      throw fail("HQ_SUPPORT_CONTEXT_CHANGED");
    }
    const rows = (loaded.groupRequests ?? []).filter(row => stores.some(store => store.id === row.request.storeId));
    setRequests(rows); return rows;
  }
  async function list(client, token, more = false) {
    try {
      const page = await read(client, "support.group.list", { cursor: more ? groupList.nextCursor : null });
      if (!current(token)) return;
      setGroupList(old => ({ items: more ? [...old.items, ...page.items.filter(row => !old.items.some(item => item.groupId === row.groupId))] : page.items, nextCursor: page.nextCursor, loaded: true, failed: false }));
    } catch (cause) {
      if (current(token)) setGroupList(old => ({ ...old, failed: true }));
      throw fail(cause?.code === "HQ_FORBIDDEN" ? "HQ_FORBIDDEN" : "HQ_SUPPORT_GROUP_LIST_UNAVAILABLE");
    }
  }
  async function names(client, token, references) {
    const unique = [...new Map(references.map(row => [referenceKey(row), row])).values()];
    const missing = unique.filter(row => !ticketNames.current.has(referenceKey(row)));
    for (let offset = 0; offset < missing.length; offset += 4) {
      await Promise.all(missing.slice(offset, offset + 4).map(async row => {
        try {
          const response = await read(client, "support.get", { ticketId: row.ticketId }, row.storeId);
          if (current(token)) ticketNames.current.set(referenceKey(row), { title: response.ticket.title, receiptNumber: response.ticket.receiptNumber });
        } catch { /* The reference stays visible as unverified; it is not a missing member. */ }
      }));
      if (!current(token)) return [];
    }
    return references.map(row => ({ ...row, ticket: ticketNames.current.get(referenceKey(row)) ?? null }));
  }
  async function openGroup(client, token, groupId, withHistory = false) {
    const page = await read(client, "support.group.get", { groupId, cursor: null });
    if (!current(token)) return;
    const events = withHistory ? await read(client, "support.group.history", { groupId, beforeRevision: null }) : null;
    if (!current(token)) return;
    if (events && page.group.revision !== events.group.revision) throw fail("HQ_SUPPORT_GROUP_STALE");
    const members = await names(client, token, page.members);
    const annotated = events ? await names(client, token, events.events.filter(row => "ticketId" in row)) : [];
    if (!current(token)) return;
    setSelected({ ...page, members });
    setHistory(events ? { ...events, events: events.events.map(row => ({ ...row, ticket: annotated.find(item => referenceKey(item) === referenceKey(row))?.ticket ?? null })) } : null);
    clearEditing();
  }
  async function moreMembers(client, token) {
    const page = await read(client, "support.group.get", { groupId: selected.group.groupId, cursor: selected.nextCursor });
    if (!current(token)) return;
    if (page.group.revision !== selected.group.revision) {
      await openGroup(client, token, selected.group.groupId, !!history);
      if (current(token)) setNotice("조회 중 묶음이 바뀌어 최신 구성부터 다시 표시했습니다."); return;
    }
    const members = await names(client, token, page.members); if (!current(token)) return;
    setSelected(old => ({ ...page, members: [...old.members, ...members.filter(row => !old.members.some(item => referenceKey(item) === referenceKey(row)))] }));
  }
  async function readHistory(client, token, more = false) {
    const page = await read(client, "support.group.history", { groupId: selected.group.groupId, beforeRevision: more ? history.nextBeforeRevision : null });
    if (!current(token)) return;
    if (page.group.revision !== selected.group.revision) {
      await openGroup(client, token, selected.group.groupId, true);
      if (current(token)) setNotice("새 변경이 있어 구성과 이력을 최신 내용부터 다시 표시했습니다."); return;
    }
    const annotated = await names(client, token, page.events.filter(row => "ticketId" in row)); if (!current(token)) return;
    const events = page.events.map(row => ({ ...row, ticket: annotated.find(item => referenceKey(item) === referenceKey(row))?.ticket ?? null }));
    setHistory(old => ({ ...page, events: more ? [...old.events, ...events] : events }));
  }
  async function readCandidates(client, token, more = false) {
    const target = more ? candidates.storeId : candidateStore, query = more ? candidates.query : candidateQuery.trim();
    try {
      const page = await read(client, "support.list", { cursor: more ? candidates.nextCursor : null, ...(query ? { filters: { query, category: null, status: null, assignment: "all" } } : {}) }, target);
      if (!current(token)) return;
      setCandidates(old => ({ items: more ? [...old.items, ...page.items] : page.items, nextCursor: page.nextCursor, loaded: true, failed: false, storeId: target, query }));
      if (!more) { setCandidateStore(target); setCandidateQuery(query); }
    } catch (cause) { if (current(token)) setCandidates(old => ({ ...old, failed: true })); throw cause; }
  }
  async function readOriginal(client, token, row, forConnection = false) {
    const response = await read(client, "support.get", { ticketId: row.ticketId }, row.storeId);
    if (!current(token)) return;
    const next = { storeId: row.storeId, ticket: response.ticket };
    ticketNames.current.set(referenceKey(row), { title: response.ticket.title, receiptNumber: response.ticket.receiptNumber });
    if (forConnection) setCandidate(next);
    else { setOriginal(next); setSelected(old => old ? { ...old, members: old.members.map(member => referenceKey(member) === referenceKey(row) ? { ...member, ticket: ticketNames.current.get(referenceKey(row)) } : member) } : old); }
  }
  async function settle(client, token, row) {
    let result = row, failure = null;
    try { result = await client.settle({ binding: workspace.binding, id: row.id }); if (current(token)) replaceRequest(result); }
    catch (cause) {
      failure = cause;
      const rows = await queue(client, token); if (!current(token)) return;
      result = rows.find(item => item.id === row.id) ?? row;
    }
    if (!current(token)) return;
    if (result.state === "acknowledged") {
      setNotice("묶음 작업의 서버 수신을 확인했습니다. 각 매장의 제보 원문·답변·해결 확인은 그대로입니다.");
      try { await list(client, token); if (current(token)) await openGroup(client, token, row.request.groupId, true); }
      catch { throw fail("HQ_SUPPORT_GROUP_REFRESH_UNAVAILABLE"); }
    } else if (result.state === "rejected") {
      if (selected?.group.groupId === row.request.groupId) { setSelected(null); setHistory(null); setOriginal(null); }
      setNotice("이번 요청은 반영되지 않아 보류됐습니다. 원래 요청은 보존했고 최신 내용을 읽은 뒤 다시 선택할 수 있습니다.");
    }
    else setNotice("전송 대기 요청을 보존했습니다. 아직 서버 수신을 확인하지 못했으니 같은 요청으로 결과를 확인해주세요.");
    if (failure && result.state !== "acknowledged") throw failure;
  }
  async function transmit(client, token) {
    const request = validateSupportGroupRequest(review.request);
    const row = await client.prepare({ binding: workspace.binding, request }); if (!current(token)) return;
    replaceRequest(row); clearEditing(); setNotice("묶음 작업을 전송 대기에 보관했습니다. 서버 수신은 아직 확인되지 않았습니다.");
    await settle(client, token, row);
  }
  async function work(task) {
    if (working.current || !apiRef.current || workspace?.role !== "hq" || !baseStoreId) return;
    working.current = true; setBusy(true); setError(""); setNotice("");
    const token = generation.current, client = apiRef.current;
    try { await task(client, token); }
    catch (cause) { if (current(token)) setError(errorText(cause)); }
    finally { if (current(token)) { working.current = false; setBusy(false); } }
  }
  useEffect(() => {
    mounted.current = true; generation.current++; working.current = false;
    setAvailable(workspace?.role === "hq"); setBusy(false); setError(""); setNotice(""); setGroupList(blankPage()); setSelected(null); setHistory(null); setRequests([]); clearEditing(); ticketNames.current.clear();
    if (workspace?.role === "hq" && baseStoreId) void work(async (client, token) => { await queue(client, token); if (current(token)) await list(client, token); });
    return () => { mounted.current = false; generation.current++; working.current = false; ticketNames.current.clear(); callbacks.current.onBusyChange?.(false); callbacks.current.onDirtyChange?.(false); };
  }, [scopeKey]);
  useEffect(() => { if (mounted.current) onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => { if (mounted.current) onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  const panelMode = review ? "review" : nameDraft ? "name" : candidate ? "candidate" : "detail";
  useEffect(() => {
    if (panelMode === "review") reviewHeading.current?.focus();
    else if (panelMode === "name") nameInput.current?.focus();
    else if (panelMode === "candidate") originalHeading.current?.focus();
    else if (selected) detailHeading.current?.focus();
  }, [panelMode, selected?.group.groupId]);
  useEffect(() => { if (original || candidate) originalHeading.current?.focus(); }, [original?.ticket.ticketId, candidate?.ticket.ticketId]);

  function beginName(kind) {
    clearEditing();
    setNameDraft({ kind, groupId: kind === "create" ? createUuidV4() : selected.group.groupId, storeId: baseStoreId, originalStoreId: baseStoreId, name: kind === "create" ? "" : selected.group.name, originalName: kind === "create" ? "" : selected.group.name });
  }
  function confirmConnection(action, row) {
    setReview({ request: { action, storeId: row.storeId, operationId: createUuidV4(), groupId: selected.group.groupId, expectedRevision: selected.group.revision, ticketId: row.ticket.ticketId ?? row.ticketId }, groupName: selected.group.name, title: row.ticket.title, receiptNumber: row.ticket.receiptNumber });
  }
  const originalContent = value => <section className="hqsg-original" aria-label="제보 원문 확인"><h5 tabIndex={-1} ref={originalHeading}>{value.ticket.title}</h5><p>{storeName(value.storeId)} · 접수 번호 {value.ticket.receiptNumber}</p><p className="hqsg-meta">{SUPPORT_CATEGORIES[value.ticket.category]} · {SUPPORT_STATUSES[value.ticket.status]}</p><div className="hq-support-original">{value.ticket.body}</div></section>;

  if (!available || workspace?.role !== "hq" || !baseStoreId) return <div className="hq-support-groups"><p role="status">현재 허용 매장이 있는 본사 계정으로 다시 확인해주세요. 매장 역할에서는 묶음을 관리할 수 없습니다.</p>{error && <p role="alert">{error}</p>}</div>;
  return <div className="hq-support-groups">
    <p className="hqsg-intro">여러 매장의 같은 문제를 묶어 확인합니다. 연결·해제는 묶음 구성만 바꾸며 각 제보의 원문·답변·해결 확인은 유지됩니다. 이 화면은 본사 전용입니다.</p>
    {error && <p className="hq-support-error" role="alert">{error}</p>}{notice && <p className="hq-support-notice" role="status">{notice}</p>}
    <div className="hq-support-actions"><button type="button" disabled={locked} onClick={() => beginName("create")}>새 문제 묶음</button><button type="button" disabled={locked} onClick={() => work(async (client, token) => { await queue(client, token); if (current(token)) await list(client, token); })}>{busy ? "확인 중…" : "묶음 목록 새로 확인"}</button></div>
    {dirty && <p className="hqsg-meta">작성하거나 선택한 내용이 있습니다. 작업을 확인해 보내거나 아래 취소 버튼으로 돌아갈 수 있습니다.</p>}
    {requests.length > 0 && <details className="hq-support-delivery" open={pending.length > 0 || rejected.length > 0}><summary>묶음 전송 내역 · 대기 {pending.length}건{rejected.length ? ` · 보류 ${rejected.length}건` : ""}</summary><p>전송 대기는 반영 완료가 아닙니다. 원래 요청으로 수신 결과를 확인합니다.</p><ul>{[...requests].reverse().map(row => <li key={row.id}><div><strong>{actionLabel(row.request.action)} · {groupName(row)}</strong><span>{storeName(row.request.storeId)} · {row.state === "acknowledged" ? "서버 수신 확인" : row.state === "rejected" ? "보류 · 최신 내용 확인 필요" : "전송 대기 · 수신 미확인"}</span><small>{date(row.result?.receipt?.at ?? row.queuedAt)}</small>{row.state === "rejected" && <span>{errorText({ code: row.code })}</span>}</div>
      {row.state === "pending" && <button type="button" disabled={locked} onClick={() => work((client, token) => settle(client, token, row))}>같은 요청 결과 확인</button>}
      {row.state === "rejected" && <button type="button" disabled={locked} onClick={() => work(async (client, token) => { await openGroup(client, token, row.request.groupId, true); if (current(token)) setNotice("최신 구성을 불러왔습니다. 보류된 요청을 다시 보내지 않고 이름이나 연결 대상을 새로 확인해주세요."); })}>최신 묶음 확인</button>}</li>)}</ul></details>}
    <div className="hqsg-grid"><section className="hqsg-list" aria-label="문제 묶음 목록"><h4>문제 묶음</h4><p className="hqsg-meta">{groupList.loaded ? `${groupList.failed ? "마지막 확인" : "불러온"} ${groupList.items.length}개${groupList.nextCursor ? " · 더 있음" : ""}` : busy ? "목록 확인 중…" : "목록 미확인"}</p><ul>{groupList.items.map(group => <li key={group.groupId}><button type="button" disabled={locked} aria-current={selected?.group.groupId === group.groupId ? "true" : undefined} onClick={() => work((client, token) => openGroup(client, token, group.groupId))}><strong>{group.name}</strong><small>최근 변경 {date(group.updatedAt)}</small></button></li>)}</ul>
      {groupList.loaded && !groupList.items.length && <p>현재 본사가 조회할 수 있는 묶음이 없습니다.</p>}{groupList.nextCursor && <button type="button" disabled={locked} onClick={() => work((client, token) => list(client, token, true))}>묶음 더 보기</button>}</section>
      <div className="hqsg-detail">
        {review ? <section className="hqsg-review" aria-labelledby={`${titleId}-review`}><h4 id={`${titleId}-review`} ref={reviewHeading} tabIndex={-1}>{actionLabel(review.request.action)} 내용 확인</h4><dl><div><dt>문제 묶음</dt><dd>{review.groupName}</dd></div>{review.request.name && <div><dt>{review.request.action === "support.group.create" ? "만들 이름" : "변경할 이름"}</dt><dd>{review.request.name}</dd></div>}<div><dt>{review.request.action === "support.group.create" ? "생성 작업의 기준 매장" : "작업 매장"}</dt><dd>{storeName(review.request.storeId)}</dd></div>{review.title && <div><dt>선택한 제보</dt><dd>{review.title}<small>접수 번호 {review.receiptNumber}</small></dd></div>}</dl>
          <p>{review.request.action === "support.group.unlink" ? "이 묶음과의 연결만 해제합니다. 제보 원문·답변·해결 확인과 다른 묶음의 연결은 그대로 남습니다." : review.request.action === "support.group.link" ? "이 제보를 묶음에 연결합니다. 다른 매장의 원문을 매장에 공개하거나 제보 상태를 바꾸지 않습니다." : "묶음 정보만 기록하며 제보 원문·답변·해결 확인을 바꾸지 않습니다."}</p><div className="hq-support-actions"><button type="button" disabled={busy} onClick={() => setReview(null)}>돌아가서 수정</button><button type="button" className="primary-button" disabled={busy || pendingFor(review.request.groupId)} onClick={() => work(transmit)}>{actionLabel(review.request.action)} 요청 보내기</button><button type="button" disabled={busy} onClick={clearEditing}>작업 취소</button></div></section>
        : nameDraft ? <form className="hqsg-name-form" onSubmit={event => { event.preventDefault(); const name = nameDraft.name.trim(); if (!name || name.length > 120) return;
          setReview({ request: { action: nameDraft.kind === "create" ? "support.group.create" : "support.group.rename", storeId: nameDraft.storeId, operationId: createUuidV4(), groupId: nameDraft.groupId, name, ...(nameDraft.kind === "rename" ? { expectedRevision: selected.group.revision } : {}) }, groupName: nameDraft.kind === "create" ? name : selected.group.name }); }}>
          <h4>{nameDraft.kind === "create" ? "새 문제 묶음 만들기" : "묶음 이름 변경"}</h4><label>묶음 이름<input ref={nameInput} required maxLength={120} value={nameDraft.name} disabled={busy} onChange={event => setNameDraft(old => ({ ...old, name: event.target.value }))} /></label>
          {nameDraft.kind === "create" && <><label>생성 작업의 기준 매장<select value={nameDraft.storeId} disabled={busy} onChange={event => setNameDraft(old => ({ ...old, storeId: event.target.value }))}>{stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label><p className="hqsg-meta">선택한 매장은 생성 이력에 남습니다. 묶음을 만든 뒤 다른 허용 매장의 제보도 한 건씩 연결할 수 있습니다.</p></>}
          <div className="hq-support-actions"><button className="primary-button" disabled={busy || !nameDraft.name.trim() || nameDraft.kind === "rename" && nameDraft.name.trim() === nameDraft.originalName || pendingFor(nameDraft.groupId)}>이름 확인</button><button type="button" disabled={busy} onClick={clearEditing}>이름 입력 취소</button></div></form>
        : selected ? <><header className="hqsg-detail-heading"><h4 ref={detailHeading} tabIndex={-1}>{selected.group.name}</h4><p className="hqsg-meta">최근 변경 {date(selected.group.updatedAt)}</p><div className="hq-support-actions"><button type="button" disabled={locked} onClick={() => work((client, token) => openGroup(client, token, selected.group.groupId, true))}>최신 구성·이력 확인</button><button type="button" disabled={locked || pendingFor(selected.group.groupId)} onClick={() => beginName("rename")}>이름 변경</button><button type="button" disabled={locked || pendingFor(selected.group.groupId)} onClick={() => { setAdding(true); setOriginal(null); }}>제보 추가</button></div></header>
          {adding && <section className="hqsg-add" aria-label="연결할 제보 선택"><h5>연결할 제보 선택</h5><p className="hqsg-meta">본사에서 확인할 수 있는 매장의 접수만 찾습니다. 한 제보를 여러 묶음에 연결할 수 있습니다.</p>
            {candidate ? <>{originalContent(candidate)}<div className="hq-support-actions"><button type="button" className="primary-button" disabled={busy || pendingFor(selected.group.groupId) || selected.members.some(row => row.storeId === candidate.storeId && row.ticketId === candidate.ticket.ticketId)} onClick={() => confirmConnection("support.group.link", candidate)}>연결 내용 확인</button><button type="button" disabled={busy} onClick={() => setCandidate(null)}>제보 선택 취소</button></div>{selected.members.some(row => row.storeId === candidate.storeId && row.ticketId === candidate.ticket.ticketId) && <p>이미 불러온 묶음 구성에 포함된 제보입니다.</p>}</>
            : <><form onSubmit={event => { event.preventDefault(); void work(readCandidates); }}><label>찾을 매장<select value={candidateStore} disabled={busy} onChange={event => setCandidateStore(event.target.value)}>{stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label><label>제목·접수번호·담당 이름<input type="search" maxLength={120} disabled={busy} value={candidateQuery} onChange={event => setCandidateQuery(event.target.value)} /></label><button type="submit" disabled={busy}>제보 조회</button></form>
              <p className="hqsg-meta">{candidates.loaded ? `${candidates.failed ? "마지막 확인" : "불러온"} ${candidates.items.length}건 · ${storeName(candidates.storeId)}${candidates.query ? ` · 검색어 ‘${candidates.query}’` : " · 전체 접수"}${candidates.nextCursor ? " · 더 있음" : ""}` : candidates.failed ? "제보 목록을 확인하지 못했습니다. 다시 조회해주세요." : "매장과 검색 조건을 고른 뒤 조회해주세요."}</p>
              <ul className="hqsg-candidates">{candidates.items.map(ticket => <li key={ticket.ticketId}><button type="button" disabled={busy} onClick={() => work((client, token) => readOriginal(client, token, ticket, true))}><strong>{ticket.title}</strong><small>{storeName(ticket.storeId)} · {ticket.receiptNumber}</small><span>{SUPPORT_CATEGORIES[ticket.category]} · {SUPPORT_STATUSES[ticket.status]}</span></button></li>)}</ul>{candidates.loaded && !candidates.items.length && <p>현재 조회 조건에 맞는 접수가 없습니다.</p>}{candidates.nextCursor && <button type="button" disabled={busy} onClick={() => work((client, token) => readCandidates(client, token, true))}>제보 더 보기</button>}</>}
            <button type="button" disabled={busy} onClick={() => { setAdding(false); setCandidate(null); }}>제보 추가 취소</button></section>}
          <section className="hqsg-section"><h5>현재 묶음 구성</h5><p className="hqsg-meta">불러온 구성 {selected.members.length}건{selected.nextCursor ? " · 더 있음" : ""} · 현재 허용된 매장 범위</p><ul className="hqsg-members">{selected.members.map((member, index) => <li key={referenceKey(member)}><div><strong>{member.ticket?.title ?? "제보 제목을 확인하지 못했습니다"}</strong><span>{storeName(member.storeId)}</span>{member.ticket && <small>접수 번호 {member.ticket.receiptNumber}</small>}</div><div className="hq-support-actions"><button type="button" disabled={locked} onClick={event => { originalTrigger.current = event.currentTarget; void work((client, token) => readOriginal(client, token, member)); }}>{member.ticket ? "원문 확인" : `제보 ${index + 1} 다시 확인`}</button><button type="button" disabled={locked || !member.ticket || pendingFor(selected.group.groupId)} onClick={() => confirmConnection("support.group.unlink", member)}>연결 해제</button></div></li>)}</ul>{!selected.members.length && <p>현재 허용 범위에서 연결된 제보가 없습니다. 묶음은 제보 없이도 유지할 수 있습니다.</p>}{selected.nextCursor && <button type="button" disabled={locked} onClick={() => work(moreMembers)}>묶음 구성 더 보기</button>}</section>
          {original && <>{originalContent(original)}<button type="button" disabled={busy} onClick={() => { setOriginal(null); if (originalTrigger.current?.isConnected) originalTrigger.current.focus(); }}>원문 확인 닫기</button></>}
          <section className="hqsg-section"><h5>묶음 변경 이력</h5>{history ? <><p className="hqsg-meta">불러온 이력 {history.events.length}건{history.nextBeforeRevision ? " · 더 있음" : ""} · 최근순 · 현재 허용된 매장 범위</p><ol className="hqsg-history">{history.events.map(event => <li key={event.revision}><strong>{eventLabel(event.type)}</strong><span>{event.actor.name} · {date(event.at)}</span><p>{"name" in event ? `당시 묶음 이름 · ${event.name}` : event.ticket?.title ?? "해당 제보 제목을 확인하지 못했습니다"}</p><small>{storeName(event.storeId)}{"ticketId" in event && event.ticket ? ` · 접수 번호 ${event.ticket.receiptNumber}` : ""}</small></li>)}</ol>{!history.events.length && <p>현재 허용 범위에서 불러온 변경 이력이 없습니다.</p>}{history.nextBeforeRevision && <button type="button" disabled={locked} onClick={() => work((client, token) => readHistory(client, token, true))}>이전 이력 더 보기</button>}</> : <button type="button" disabled={locked} onClick={() => work(readHistory)}>변경 이력 조회</button>}</section>
        </> : <div className="hqsg-empty"><h4>문제 묶음을 선택해주세요</h4><p>묶음의 구성과 변경 이력을 확인하거나 새 묶음을 만들 수 있습니다.</p></div>}
      </div>
    </div>
  </div>;
}
