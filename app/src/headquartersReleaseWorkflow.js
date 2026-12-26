import { canonicalizeJson } from "./domain/deviceSync.js";
import { releaseCatalogReference } from "./domain/headquartersReleaseCatalog.js";

const same = (left, right) => canonicalizeJson(left) === canonicalizeJson(right);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const scopeErrors = new Set(["HQ_BUSINESS_SCOPE_CHANGED", "HQ_AUTHORITY_REVIEW_CHANGED", "HQ_RELEASE_JOB_SCOPE_CHANGED",
  "HQ_DIRECTORY_LOGIN_REQUIRED", "HQ_AUTH_LOGIN_REQUIRED", "HQ_AUTH_FORBIDDEN", "HQ_FORBIDDEN", "HQ_PC_REQUEST_HOST_CHANGED", "BENEFIT_SESSION_CHANGED"]);
const messages = {
  HQ_RELEASE_JOB_CONFIGURATION_REQUIRED: "이 본사 PC에 검사할 자료와 검사 도구 설정을 먼저 준비해야 합니다. 기존 내부 등록 기록은 따로 조회할 수 있습니다.",
  HQ_RELEASE_JOB_CONFIGURATION_INVALID: "이 PC의 검사 설정을 확인하지 못했습니다. 관리 담당자가 준비한 설정을 확인해주세요.",
  HQ_RELEASE_JOB_CONFIGURATION_CHANGED: "검사 설정이 바뀌었습니다. 원래 작업은 보존하며 현재 설정을 다시 확인해주세요.",
  HQ_RELEASE_REGISTRATION_CONFIGURATION_REQUIRED: "중앙의 검사 결과 신뢰 설정을 준비해야 합니다. 아직 내부 등록을 완료하지 않았습니다.",
  HQ_RELEASE_CHALLENGE_EXPIRED: "등록 준비의 유효 시간이 지났습니다. 원래 기록을 남긴 채 자료를 다시 선택해 새 검사를 준비해주세요.",
  HQ_RELEASE_CURRENT_TRUST_REQUIRED: "등록 당시 기록은 볼 수 있지만 현재 검사 결과의 신뢰를 확인하지 못해 새 제보 연결을 하지 않았습니다.",
  HQ_RELEASE_JOB_CANDIDATE_REQUIRED: "이전 준비 기록에는 선택한 검사 자료가 없습니다. 원기록은 보존하고 준비된 자료에서 새 작업을 시작해주세요.",
  HQ_RELEASE_JOB_CANDIDATE_INVALID: "선택한 자료와 현재 검사 설정이 맞지 않습니다. 원작업을 바꾸지 않고 준비된 자료를 다시 확인해주세요.",
  HQ_RELEASE_CATALOG_INDEX_REQUIRED: "등록 목록의 일부 색인을 확인하지 못했습니다. 빈 목록으로 표시하지 않으며 기존 등록 기록에서 원결과를 다시 확인할 수 있습니다.",
  HQ_RELEASE_LINK_STALE: "제보의 수정본 연결이 바뀌었습니다. 현재 연결을 다시 읽고 새 요청을 검토해주세요.",
  HQ_RELEASE_LINK_EXISTS: "이미 연결된 수정본입니다. 제보의 현재 연결 목록을 다시 확인해주세요.",
  HQ_RELEASE_LINK_REFERENCE_CHANGED: "선택한 등록 자료의 원결과와 맞지 않아 연결하지 않았습니다. 등록 상세를 다시 읽어주세요.",
  HQ_RELEASE_LINK_PENDING: "이 제보에 결과 미확인 요청이 남아 있습니다. 같은 요청의 결과를 먼저 확인해주세요.",
  HQ_RELEASE_PRODUCER_UNTRUSTED: "현재 중앙 설정에서 이 검사 결과를 신뢰하지 않아 내부 등록을 완료하지 않았습니다. 관리 담당자에게 검사 설정 확인을 요청해주세요.",
  HQ_RELEASE_JOB_RESPONSE_CHANGED: "원래 검사 작업과 다른 응답이어서 사용하지 않았습니다. 저장된 같은 작업으로 결과를 다시 확인해주세요.",
  HQ_RELEASE_JOB_CHALLENGE_CHANGED: "원래 등록 준비와 검사 작업이 맞지 않아 진행하지 않았습니다. 원기록은 보존합니다.",
  HQ_FORBIDDEN: "현재 본사 계정으로 이 자료나 제보를 처리할 권한을 확인하지 못했습니다.",
  HQ_ID_REUSED: "원래 작업과 다른 내용이 확인되어 변경하지 않았습니다. 원기록을 다시 확인해주세요.",
};
export const releaseWorkflowError = error => scopeErrors.has(error?.code)
  ? "계정이나 PC 권한이 바뀌어 이전 화면의 결과를 닫았습니다. 현재 본사 계정으로 다시 조회해주세요."
  : messages[error?.code] ?? "결과를 확인하지 못했습니다. 저장된 원작업은 유지하며 같은 작업의 결과를 다시 확인할 수 있습니다.";
const page = () => ({ items: [], nextCursor: null, loaded: false, failed: false });
const initial = () => ({ loaded: false, available: false, workspace: null, storeId: "", candidates: [], candidateId: "",
  selectedId: null, pendingPrepare: null, phase: "select", detail: null, catalog: page(),
  ticketStoreId: "", ticketQuery: "", tickets: page(), ticket: null, links: null, history: null,
  requests: [], review: null, busy: false, error: "", notice: "", candidateError: "" });
export const releaseWorkflowRow = state => state.workspace?.registrations.find(row => row.id === state.selectedId) ?? null;
export const releaseWorkflowEvidence = state => state.detail?.registration.receipt.evidence
  ?? releaseWorkflowRow(state)?.submitRequest?.proof.payload.evidence ?? null;

// Owns screen sequencing only. Storage/native/central boundaries remain the
// authority for identities, immutable requests, proof validity and acceptance.
export function createReleaseWorkflowController({ getServices, makeId = () => globalThis.crypto.randomUUID() }) {
  let state = initial(), generation = 0;
  const listeners = new Set();
  const patch = value => { state = { ...state, ...value }; for (const notify of listeners) notify(); };
  const reset = () => { generation++; state = initial(); for (const notify of listeners) notify(); };
  const selected = () => releaseWorkflowRow(state);
  const boundInput = () => ({ binding: state.workspace.binding });
  function updateRow(row) {
    patch({ workspace: { ...state.workspace, registrations: [...state.workspace.registrations.filter(item => item.id !== row.id), row] }, selectedId: row.id });
  }
  async function work(action) {
    if (state.busy) return null;
    const token = generation, services = getServices();
    const check = () => { if (token !== generation) fail("RELEASE_SCREEN_CHANGED"); };
    const op = { ...services, check, call: async value => { const result = await value; check(); return result; } };
    patch({ busy: true, error: "", notice: "" });
    try { return await action(op); }
    catch (error) {
      if (token === generation) {
        if (scopeErrors.has(error?.code)) { reset(); patch({ loaded: true, error: releaseWorkflowError(error) }); }
        else patch({ error: releaseWorkflowError(error) });
      }
      return null;
    } finally { if (token === generation) patch({ busy: false }); }
  }
  function acceptWorkspace(workspace) {
    if (state.workspace?.binding && !same(workspace.binding, state.workspace.binding)) fail("HQ_BUSINESS_SCOPE_CHANGED");
    const available = workspace.available === true && workspace.role === "hq";
    if (!available) { patch({ loaded: true, available: false, workspace: null, candidates: [], selectedId: null, detail: null }); return false; }
    const storeId = workspace.stores.some(store => store.id === state.storeId) ? state.storeId : workspace.stores[0]?.id ?? "";
    patch({ loaded: true, available, workspace, storeId, ticketStoreId: state.ticketStoreId || storeId });
    return true;
  }
  async function refreshRows(op) {
    const workspace = await op.call(op.api.load());
    if (!acceptWorkspace(workspace)) fail("HQ_DIRECTORY_LOGIN_REQUIRED");
    const operationId = state.pendingPrepare?.request.operationId;
    if (operationId) {
      const found = workspace.registrations.find(row => row.prepareRequest.operationId === operationId);
      if (found) patch({ selectedId: found.id, pendingPrepare: null });
    }
  }
  async function refreshCandidates(op) {
    if (!state.storeId) return;
    try {
      const value = await op.call(op.api.candidates({ ...boundInput(), storeId: state.storeId }));
      patch({ candidates: value.items.filter(item => ["windows", "android"].includes(item.product.platform)), candidateError: "" });
    } catch (error) {
      op.check();
      if (scopeErrors.has(error?.code)) throw error;
      patch({ candidates: [], candidateError: releaseWorkflowError(error) });
    }
  }
  const read = (op, action, fields, storeId = state.storeId) => op.call(op.supportApi.read({ ...boundInput(), request: { action, storeId, ...fields } }));
  async function refreshRequests(op) {
    const workspace = await op.call(op.supportApi.load());
    if (!workspace.available || workspace.role !== "hq" || !same(workspace.binding, state.workspace.binding)) fail("HQ_BUSINESS_SCOPE_CHANGED");
    const requests = workspace.releaseRequests ?? [];
    const recovered = state.review && requests.find(row => row.request.operationId === state.review.operationId);
    if (recovered && !same(recovered.request, state.review)) fail("HQ_ID_REUSED");
    patch({ requests, ...(recovered ? { review: null } : {}) });
  }
  async function detail(op, entry) {
    const value = await read(op, "release.catalog.get", { releaseId: entry.releaseId }, entry.storeId);
    patch({ detail: value, ticketStoreId: entry.storeId, ticket: null, tickets: page(), links: null, history: null, review: null });
    return value;
  }
  async function refreshLinks(op) {
    if (!state.ticket) return;
    const value = await read(op, "support.release.list", { ticketId: state.ticket.ticketId, cursor: null }, state.ticket.storeId);
    patch({ links: value, history: null });
  }
  const pendingForTicket = () => state.requests.some(row => row.state === "pending" && row.request.storeId === state.ticket?.storeId && row.request.ticketId === state.ticket?.ticketId);
  async function recover(op, action) {
    try { return await action(); }
    finally { await refreshRows(op).catch(error => { if (scopeErrors.has(error?.code)) throw error; }); }
  }
  const controller = {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose() { generation++; },
    initialize() { reset(); return work(async op => { if (acceptWorkspace(await op.call(op.api.load()))) await refreshCandidates(op); }); },
    reload() { return work(async op => { await refreshRows(op); await refreshCandidates(op); }); },
    selectStore(storeId) {
      if (state.busy || !state.workspace?.stores.some(store => store.id === storeId)) return;
      patch({ storeId, candidateId: "", candidates: [], selectedId: null, pendingPrepare: null, detail: null, phase: "select", catalog: page(), review: null });
      return work(refreshCandidates);
    },
    chooseCandidate(candidateId) {
      if (state.busy || !state.candidates.some(item => item.candidateId === candidateId)) return;
      patch({ candidateId, selectedId: null, pendingPrepare: null, detail: null, phase: "select", review: null, error: "", notice: "" });
    },
    clearSelection() {
      if (!state.busy) patch({ candidateId: "", selectedId: null, pendingPrepare: null, detail: null, phase: "select", review: null, error: "", notice: "" });
    },
    openSaved(id) {
      if (state.busy) return;
      const row = state.workspace?.registrations.find(item => item.id === id); if (!row) return;
      patch({ selectedId: id, storeId: row.targetStoreId, candidateId: row.verification?.candidate.candidateId ?? "", pendingPrepare: null, detail: null,
        phase: "evidence", ticket: null, links: null, review: null, error: "", notice: "" });
      if (row.state === "acknowledged") return work(op => detail(op, { storeId: row.targetStoreId, releaseId: row.prepareRequest.releaseId }));
    },
    inspect() { return work(async op => recover(op, async () => {
      let row = selected();
      patch({ phase: "evidence", detail: null });
      if (!row || row.state === "prepare_pending") {
        const candidate = row?.verification?.candidate ?? state.pendingPrepare?.candidate ?? state.candidates.find(item => item.candidateId === state.candidateId);
        if (!candidate) fail("HQ_RELEASE_JOB_CANDIDATE_REQUIRED");
        const request = row?.prepareRequest ?? state.pendingPrepare?.request ?? { action: "release.registration.prepare", storeId: state.storeId,
          operationId: makeId(), releaseId: makeId(), producerId: candidate.producerId, profileId: candidate.profileId };
        patch({ pendingPrepare: { request, candidate } });
        row = await op.call(op.api.prepare({ ...boundInput(), request, candidate })); updateRow(row); patch({ pendingPrepare: null });
      }
      row = await op.call(op.api.verify({ ...boundInput(), id: row.id })); updateRow(row);
      return row;
    })); },
    reviewRegistration() {
      if (!state.busy && ["proof_ready", "submit_pending"].includes(selected()?.state)) patch({ phase: "summary", error: "" });
    },
    back() { if (!state.busy) patch({ phase: state.phase === "summary" || state.phase === "link" ? "evidence" : "select", review: null, error: "" }); },
    register() { return work(async op => recover(op, async () => {
      const row = selected(); if (!["proof_ready", "submit_pending"].includes(row?.state) || state.phase !== "summary") fail("HQ_RELEASE_REGISTRATION_PROOF_REQUIRED");
      const result = await op.call(op.api.settle({ ...boundInput(), id: row.id })); updateRow(result);
      if (result.state !== "acknowledged") return result;
      patch({ notice: "본사 내부 등록의 원 영수증을 확인했습니다. 등록 상세는 이어서 확인합니다." });
      await detail(op, { storeId: result.targetStoreId, releaseId: result.prepareRequest.releaseId });
      patch({ phase: "link", notice: "본사 내부 등록의 원 영수증을 확인했습니다. 제보 연결은 아래에서 따로 검토해주세요." });
      await refreshRequests(op); return result;
    })); },
    listCatalog(more = false) { return work(async op => {
      try {
        const result = await read(op, "release.catalog.list", { cursor: more ? state.catalog.nextCursor : null });
        patch({ catalog: { ...result, items: more ? [...state.catalog.items, ...result.items] : result.items, loaded: true, failed: false } });
      } catch (error) { op.check(); patch({ catalog: { ...state.catalog, failed: true } }); throw error; }
    }); },
    openCatalog(entry) { return work(async op => { await detail(op, entry); patch({ selectedId: null, phase: "evidence" }); }); },
    beginLink() { return work(async op => {
      if (!state.detail) {
        const row = selected(); if (row?.state !== "acknowledged") fail("HQ_RELEASE_CATALOG_NOT_FOUND");
        await detail(op, { storeId: row.targetStoreId, releaseId: row.prepareRequest.releaseId });
      }
      await refreshRequests(op); patch({ phase: "link" });
    }); },
    selectTicketStore(storeId) {
      if (!state.busy && state.workspace?.stores.some(store => store.id === storeId)) patch({ ticketStoreId: storeId, tickets: page(), ticket: null, links: null, history: null, review: null });
    },
    setTicketQuery(ticketQuery) { if (!state.busy) patch({ ticketQuery, tickets: page() }); },
    listTickets(more = false) { return work(async op => {
      const query = state.ticketQuery.trim();
      try {
        const value = await read(op, "support.list", { cursor: more ? state.tickets.nextCursor : null,
          ...(query ? { filters: { query, category: null, status: null, assignment: "all" } } : {}) }, state.ticketStoreId);
        patch({ tickets: { ...value, items: more ? [...state.tickets.items, ...value.items] : value.items, loaded: true, failed: false } });
      } catch (error) { op.check(); patch({ tickets: { ...state.tickets, failed: true } }); throw error; }
    }); },
    chooseTicket(ticket) { return work(async op => {
      const value = await read(op, "support.get", { ticketId: ticket.ticketId }, ticket.storeId);
      patch({ ticket: value.ticket, links: null, history: null, review: null }); await refreshLinks(op); await refreshRequests(op);
    }); },
    moreLinks() { return work(async op => {
      const value = await read(op, "support.release.list", { ticketId: state.ticket.ticketId, cursor: state.links.nextCursor }, state.ticket.storeId);
      if (value.revision !== state.links.revision) { await refreshLinks(op); fail("HQ_RELEASE_LINK_STALE"); }
      patch({ links: { ...value, items: [...state.links.items, ...value.items] } });
    }); },
    readHistory(more = false) { return work(async op => {
      const value = await read(op, "support.release.history", { ticketId: state.ticket.ticketId, beforeRevision: more ? state.history.nextBeforeRevision : null }, state.ticket.storeId);
      if (value.revision !== state.links.revision) { await refreshLinks(op); fail("HQ_RELEASE_LINK_STALE"); }
      patch({ history: { ...value, events: more ? [...state.history.events, ...value.events] : value.events } });
    }); },
    reviewLink(reference = null) {
      if (state.busy || !state.ticket || !state.links || !state.detail) return;
      if (!reference && state.detail.currentTrust.status !== "trusted") { patch({ error: messages.HQ_RELEASE_CURRENT_TRUST_REQUIRED }); return; }
      if (pendingForTicket()) { patch({ error: messages.HQ_RELEASE_LINK_PENDING }); return; }
      patch({ review: { action: reference ? "support.release.unlink" : "support.release.link", storeId: state.ticket.storeId,
        ticketId: state.ticket.ticketId, operationId: makeId(), expectedRevision: state.links.revision,
        release: reference ?? releaseCatalogReference(state.detail.entry) }, error: "" });
    },
    cancelReview() { if (!state.busy) patch({ review: null }); },
    confirmLink() { return work(async op => {
      const request = state.review; if (!request) return;
      try {
        const queued = await op.call(op.supportApi.prepare({ ...boundInput(), request })); patch({ review: null });
        const result = await op.call(op.supportApi.settle({ ...boundInput(), id: queued.id }));
        if (result.state === "acknowledged") {
          patch({ notice: request.action === "support.release.link" ? "수정본 후보 연결을 확인했습니다. 제보의 해결 상태는 바뀌지 않습니다." : "수정본 연결 해제를 확인했습니다. 원등록과 연결 이력은 보존됩니다." });
          await refreshLinks(op);
        }
        return result;
      } finally { await refreshRequests(op); }
    }); },
    retryLink(id) { return work(async op => {
      const row = state.requests.find(item => item.id === id && item.state === "pending"); if (!row) return;
      try {
        const result = await op.call(op.supportApi.settle({ ...boundInput(), id }));
        if (result.state === "acknowledged") { patch({ notice: "같은 연결 요청의 원 영수증을 확인했습니다." }); await refreshLinks(op); }
        return result;
      } finally { await refreshRequests(op); }
    }); },
  };
  return Object.freeze(controller);
}
