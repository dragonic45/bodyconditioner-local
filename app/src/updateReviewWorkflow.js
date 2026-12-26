import { releaseCatalogReference } from "./domain/headquartersReleaseCatalog.js";
import { validateUpdateReviewRequest, updateReviewSame as same, updateReviewError as fail } from "./domain/headquartersUpdateReview.js";

const denied = code => ["HQ_FORBIDDEN", "HQ_BUSINESS_SCOPE_CHANGED", "HQ_AUTHORITY_REVIEW_CHANGED", "HQ_AUTHORITY_LINK_REQUIRED", "HQ_FEATURE_CONFIGURATION_INVALID"].includes(code)
  || /^HQ_(AUTH_|DIRECTORY_LOGIN|MASTER_|PC_)/u.test(code ?? "");
const messages = {
  HQ_UPDATE_REVIEW_STALE: "다른 회신이 먼저 기록되었습니다. 최신 요청과 이력을 읽은 뒤 다시 검토해주세요.",
  HQ_UPDATE_REVIEW_PENDING: "같은 요청에 결과 미확인 작업이 남아 있습니다. 저장된 원작업의 결과부터 확인해주세요.",
  HQ_UPDATE_REVIEW_CURRENT_TRUST_REQUIRED: "현재 원검증 생산자의 신뢰를 확인하지 못해 새 검토 요청을 기록하지 않았습니다.",
  HQ_UPDATE_REVIEW_REFERENCE_CHANGED: "선택한 원등록과 근거가 맞지 않습니다. 원등록을 다시 확인해주세요.",
  HQ_UPDATE_REVIEW_EXISTS: "이미 기록된 요청입니다. 원요청을 다시 열어 확인해주세요.",
  HQ_UPDATE_REVIEW_NOT_FOUND: "현재 범위에서 요청을 확인하지 못했습니다. 목록을 다시 조회해주세요.",
  HQ_UPDATE_REVIEW_INVALID: "검토할 원등록, 대상 매장, 제목과 안내 내용을 확인해주세요.",
  HQ_UPDATE_REVIEW_DRAFT_ACTIVE: "작성 중인 요청이 있습니다. 작성 취소 뒤 다른 대상을 선택해주세요.",
  HQ_ID_REUSED: "원래 작업과 다른 내용이 확인되어 변경하지 않았습니다. 저장된 원작업을 확인해주세요.",
};
export const updateReviewWorkflowError = error => denied(error?.code)
  ? "계정이나 PC의 현재 권한이 바뀌어 이전 자료를 닫았습니다. 현재 계정으로 다시 조회해주세요."
  : messages[error?.code] ?? "결과를 확인하지 못했습니다. 원작업을 보존하며 같은 요청의 결과를 다시 확인할 수 있습니다.";
const page = () => ({ items: [], nextCursor: null, loaded: false, failed: false });
const empty = () => ({ loaded: false, available: false, workspace: null, storeId: "", sourceStoreId: "", list: page(), catalog: page(),
  candidate: null, detail: null, history: null, draft: { title: "", body: "" }, review: null, reviewPending: false, busy: false, error: "", notice: "" });

// This controller sequences explicit review operations only. The independent
// storage and current server authority own exact request/result validation.
export function createUpdateReviewWorkflow({ getServices, makeId = () => globalThis.crypto.randomUUID() }) {
  let state = empty(), generation = 0, disposed = false;
  const listeners = new Set(), publish = patch => { state = { ...state, ...patch }; if (!disposed) for (const fn of listeners) fn(); };
  const clear = () => { generation++; state = empty(); if (!disposed) for (const fn of listeners) fn(); };
  const bound = () => ({ binding: structuredClone(state.workspace.binding) });
  const dirty = () => state.review || state.draft.title || state.draft.body;
  function accept(workspace) {
    if (state.workspace && !same(state.workspace.binding, workspace.binding)) fail("HQ_BUSINESS_SCOPE_CHANGED");
    if (!workspace.available || !["hq", "director"].includes(workspace.role)) { publish({ loaded: true, available: false, workspace: null }); return false; }
    const storeId = workspace.role === "director" ? workspace.storeId : workspace.stores.some(s => s.id === state.storeId) ? state.storeId : workspace.stores[0]?.id ?? "";
    publish({ loaded: true, available: true, workspace, storeId, sourceStoreId: workspace.stores.some(s => s.id === state.sourceStoreId) ? state.sourceStoreId : storeId }); return true;
  }
  async function work(action) {
    if (disposed || state.busy) return null;
    const token = generation, services = getServices(), check = () => { if (disposed || token !== generation) fail("UPDATE_REVIEW_SCREEN_CHANGED"); };
    const op = { ...services, check, call: async promise => { const value = await promise; check(); return value; } };
    publish({ busy: true, error: "", notice: "" });
    try { return await action(op); }
    catch (error) { if (token === generation && !disposed) { if (denied(error?.code)) { clear(); publish({ loaded: true, error: updateReviewWorkflowError(error) }); }
      else publish({ error: updateReviewWorkflowError(error), ...(error?.code === "HQ_UPDATE_REVIEW_STALE" ? { detail: null, history: null } : {}) }); } return null; }
    finally { if (token === generation && !disposed) publish({ busy: false }); }
  }
  const read = (op, request) => op.call(op.api.read({ ...bound(), request }));
  async function refreshRows(op) {
    if (!accept(await op.call(op.api.load()))) fail("HQ_DIRECTORY_LOGIN_REQUIRED");
    if (state.reviewPending && state.review) {
      const saved = state.workspace.requests.find(r => r.request.operationId === state.review.operationId);
      if (saved && !same(saved.request, state.review)) fail("HQ_ID_REUSED");
      publish({ reviewPending: false, ...(saved ? { review: null, draft: { title: "", body: "" }, candidate: null } : {}) });
    }
  }
  async function list(op, more = false) {
    if (!state.storeId || more && !state.list.nextCursor) return;
    const previous = state.list;
    try { const value = await read(op, { action: "update.review.list", storeId: state.storeId, cursor: more ? previous.nextCursor : null });
      publish({ list: { items: more ? [...previous.items, ...value.items] : value.items, nextCursor: value.nextCursor, loaded: true, failed: false } }); return value;
    } catch (error) { op.check(); publish({ list: { ...previous, failed: true } }); throw error; }
  }
  async function detail(op, requestId) {
    const value = await read(op, { action: "update.review.get", storeId: state.storeId, requestId }); publish({ detail: value, history: null }); return value;
  }
  async function settled(op, row) {
    const result = await op.call(op.api.settle({ ...bound(), id: row.id }));
    await refreshRows(op);
    if (result.state !== "acknowledged") fail(result.code ?? "HQ_UPDATE_REVIEW_RETRY_REQUIRED");
    publish({ review: null, draft: { title: "", body: "" }, candidate: null,
      notice: result.request.action === "update.review.create" ? "검토 요청을 기록했습니다. 파일 전달이나 설치 승인은 기록하지 않았습니다." : "검토 회신을 기록했습니다. 설치 동의나 업무 저장 완료를 뜻하지 않습니다." });
    await list(op); await detail(op, result.request.requestId); return result;
  }
  const controller = {
    getSnapshot: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    load() { disposed = false; clear(); return work(async op => { await refreshRows(op); await list(op); }); },
    setStore(id) {
      if (state.busy || dirty()) { publish({ error: updateReviewWorkflowError({ code: "HQ_UPDATE_REVIEW_DRAFT_ACTIVE" }) }); return; }
      if (!state.workspace?.stores.some(s => s.id === id) || state.workspace.role === "director" && id !== state.workspace.storeId) return;
      generation++; publish({ storeId: id, list: page(), detail: null, history: null, error: "", notice: "" }); return work(op => list(op));
    },
    setSourceStore(id) {
      if (state.busy || dirty()) { publish({ error: updateReviewWorkflowError({ code: "HQ_UPDATE_REVIEW_DRAFT_ACTIVE" }) }); return; }
      if (state.workspace?.role !== "hq" || !state.workspace.stores.some(s => s.id === id)) return;
      generation++; publish({ sourceStoreId: id, catalog: page(), candidate: null, error: "", notice: "" });
    },
    refresh: () => work(async op => { await refreshRows(op); return list(op); }),
    more: () => work(op => list(op, true)),
    loadCatalog(more = false) { return work(async op => {
      if (state.workspace?.role !== "hq" || more && !state.catalog.nextCursor) return;
      const previous = state.catalog;
      try { const value = await op.call(op.supportApi.read({ ...bound(), request: { action: "release.catalog.list", storeId: state.sourceStoreId, cursor: more ? previous.nextCursor : null } }));
        publish({ catalog: { items: (more ? [...previous.items, ...value.items] : value.items).filter(e => e.product.edition === "store" && ["windows", "android"].includes(e.product.platform)), nextCursor: value.nextCursor, loaded: true, failed: false } });
      } catch (error) { op.check(); publish({ catalog: { ...previous, failed: true } }); throw error; }
    }); },
    selectRelease(entry) { return work(async op => {
      if (dirty()) fail("HQ_UPDATE_REVIEW_DRAFT_ACTIVE");
      if (state.workspace?.role !== "hq" || entry.product.edition !== "store" || !state.workspace.stores.some(s => s.id === entry.storeId)) fail("HQ_FORBIDDEN");
      const value = await op.call(op.supportApi.read({ ...bound(), request: { action: "release.catalog.get", storeId: entry.storeId, releaseId: entry.releaseId } }));
      if (!same(releaseCatalogReference(value.entry), releaseCatalogReference(entry)) || value.entry.product.edition !== "store") fail("HQ_UPDATE_REVIEW_REFERENCE_CHANGED");
      publish({ candidate: value }); return value;
    }); },
    setDraft(value) { if (!state.busy && !state.review && !state.reviewPending) publish({ draft: { ...state.draft, ...value }, error: "" }); },
    prepareCreate() {
      if (state.busy || state.reviewPending) return;
      try {
        if (state.workspace?.role !== "hq" || !state.candidate) fail("HQ_UPDATE_REVIEW_INVALID");
        if (state.candidate.currentTrust.status !== "trusted") fail("HQ_UPDATE_REVIEW_CURRENT_TRUST_REQUIRED");
        const request = validateUpdateReviewRequest({ action: "update.review.create", storeId: state.storeId, requestId: makeId(), operationId: makeId(),
          release: releaseCatalogReference(state.candidate.entry), title: state.draft.title, body: state.draft.body });
        publish({ review: request, error: "" }); return request;
      } catch (error) { publish({ error: updateReviewWorkflowError(error) }); }
    },
    prepareRespond(decision) {
      if (state.busy || state.reviewPending) return;
      try {
        if (state.workspace?.role !== "director" || !state.detail) fail("HQ_FORBIDDEN");
        const request = validateUpdateReviewRequest({ action: "update.review.respond", storeId: state.storeId, requestId: state.detail.review.requestId,
          operationId: makeId(), expectedRevision: state.detail.revision, decision }); publish({ review: request, error: "" }); return request;
      } catch (error) { publish({ error: updateReviewWorkflowError(error) }); }
    },
    cancelReview() { if (!state.busy && !state.reviewPending) publish({ review: null }); },
    submit() { return work(async op => {
      const request = structuredClone(state.review); if (!request) fail("HQ_UPDATE_REVIEW_INVALID");
      let row;
      publish({ reviewPending: true });
      try { row = await op.call(op.api.queue({ ...bound(), request })); publish({ review: null, reviewPending: false, draft: { title: "", body: "" }, candidate: null }); return await settled(op, row); }
      finally {
        try { await refreshRows(op); const saved = state.workspace.requests.find(r => r.request.operationId === request.operationId);
          if (saved) { if (!same(saved.request, request)) fail("HQ_ID_REUSED"); publish({ review: null, reviewPending: false, draft: { title: "", body: "" }, candidate: null }); } }
        catch (error) { if (denied(error?.code) || error?.code === "UPDATE_REVIEW_SCREEN_CHANGED") throw error; }
      }
    }); },
    selectRequest(requestId) { if (dirty()) { publish({ error: updateReviewWorkflowError({ code: "HQ_UPDATE_REVIEW_DRAFT_ACTIVE" }) }); return; }
      return work(op => detail(op, requestId)); },
    loadHistory(more = false) { return work(async op => {
      if (!state.detail || more && !state.history?.nextBeforeRevision) return;
      const value = await read(op, { action: "update.review.history", storeId: state.storeId, requestId: state.detail.review.requestId,
        beforeRevision: more ? state.history.nextBeforeRevision : null });
      if (more && value.revision !== state.history.revision) fail("HQ_UPDATE_REVIEW_STALE");
      publish({ history: { ...value, events: more ? [...state.history.events, ...value.events] : value.events } }); return value;
    }); },
    retry(id) { return work(async op => {
      const row = state.workspace?.requests.find(r => r.id === id); if (!row || row.state !== "pending" || row.request.storeId !== state.storeId) fail("HQ_UPDATE_REVIEW_NOT_FOUND");
      try { return await settled(op, row); } finally { await refreshRows(op); }
    }); },
    reset() { if (state.reviewPending) { publish({ error: updateReviewWorkflowError({ code: "HQ_UPDATE_REVIEW_PENDING" }) }); return; }
      generation++; publish({ candidate: null, detail: null, history: null, draft: { title: "", body: "" }, review: null, reviewPending: false, busy: false, error: "", notice: "" }); },
    dispose() { disposed = true; generation++; state = empty(); listeners.clear(); },
  };
  return controller;
}
