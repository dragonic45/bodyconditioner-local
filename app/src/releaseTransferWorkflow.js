import { releaseTransferSame as same, releaseTransferFileValid, releaseTransferVerificationValid } from "./domain/headquartersReleaseTransfer.js";
import { validateReceivedFileVerification } from "./domain/headquartersReceivedFileVerification.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const scopeError = code => ["HQ_FORBIDDEN", "HQ_BUSINESS_SCOPE_CHANGED", "HQ_AUTHORITY_REVIEW_CHANGED", "HQ_RELEASE_TRANSFER_SCOPE_CHANGED", "HQ_RELEASE_TRANSFER_CHANGED", "HQ_RELEASE_TRANSFER_OWNER_CHANGED", "BENEFIT_SESSION_CHANGED"].includes(code)
  || /^HQ_(?:PC_|AUTH_|DIRECTORY_|MASTER_)/u.test(code ?? "");
const messages = {
  HQ_RELEASE_TRANSFER_CONFIGURATION_REQUIRED: "파일 전달 보관 설정이 필요합니다. 원작업은 보존하며 본사에서 설정을 확인한 뒤 진행해주세요.",
  HQ_RELEASE_STORAGE_CONFIGURATION_REQUIRED: "파일 전달 보관 설정이 필요합니다. 원작업은 보존하며 본사에서 설정을 확인한 뒤 진행해주세요.",
  HQ_RELEASE_STORAGE_PRIVATE_BUCKET_REQUIRED: "파일 전달 보관함의 비공개 설정을 본사에서 확인해야 합니다. 설정을 확인하기 전에는 재전송하지 마세요.",
  HQ_RELEASE_STORAGE_UNAVAILABLE: "파일 전달 보관함의 현재 연결을 확인하지 못했습니다. 원작업을 보존하며 연결 확인 뒤 같은 작업을 이어갈 수 있습니다.",
  HQ_RELEASE_STORAGE_OBJECT_INVALID: "보관된 파일이 원등록과 일치하는지 확인하지 못했습니다. 완료로 표시하지 않으며 본사에서 원자료를 확인해주세요.",
  HQ_RELEASE_STORAGE_RESPONSE_INVALID: "보관함의 응답을 확인하지 못했습니다. 원작업은 보존하며 현재 연결과 결과를 다시 확인해주세요.",
  HQ_RELEASE_TRANSFER_STALE: "검토 요청의 상태가 바뀌어 전송을 준비하지 못했습니다. 이전 기록은 보존하며 최신 내용을 다시 확인해주세요.",
  HQ_RELEASE_TRANSFER_CURRENT_TRUST_REQUIRED: "현재 원검사 근거의 신뢰를 확인하지 못했습니다. 원등록의 현재 상태를 먼저 확인해주세요.",
  HQ_RELEASE_TRANSFER_FILE_MISMATCH: "등록한 파일과 전체 크기 또는 지문이 맞지 않습니다. 전달 완료로 표시하지 않습니다.",
  HQ_RELEASE_TRANSFER_OBJECT_UNAVAILABLE: "전달할 파일을 현재 확인하지 못했습니다. 같은 작업의 원결과를 다시 확인해주세요.",
  HQ_RELEASE_TRANSFER_STORAGE_CHANGED: "전달 보관 위치가 변경되었습니다. 원작업을 보존하며 담당자의 확인이 필요합니다.",
  HQ_RELEASE_TRANSFER_REFERENCE_CHANGED: "원등록 정보가 바뀌어 진행하지 않았습니다. 기존 요청을 보존하고 원등록을 다시 확인해주세요.",
  HQ_RELEASE_TRANSFER_ALREADY_COMPLETED: "이미 완료한 원작업입니다. 같은 작업 결과를 조회해 확인해주세요.",
  HQ_RELEASE_TRANSFER_UPLOAD_REQUIRED: "본사 업로드 완료를 먼저 확인해야 합니다. 수신을 시작하지 않았습니다.",
  HQ_RELEASE_TRANSFER_HASH_MISMATCH: "받은 파일의 전체 지문이 원등록과 맞지 않습니다. 수신 완료로 표시하지 않으며 본사에서 원파일을 확인해주세요.",
  HQ_RELEASE_TRANSFER_SIZE_MISMATCH: "파일 전체 크기가 원등록과 맞지 않습니다. 완료로 표시하지 않으며 본사에서 원파일을 확인해주세요.",
  HQ_RELEASE_TRANSFER_FILE_CHANGED: "검사한 파일이 변경되어 전달을 멈췄습니다. 본사에서 원검사 작업과 파일을 확인해주세요.",
  HQ_RELEASE_TRANSFER_SPACE_LOW: "이 PC의 저장 공간이 부족합니다. 공간을 확보한 뒤 같은 작업을 이어가세요.",
  HQ_RELEASE_TRANSFER_CANCELLED: "사용자가 전송을 중단했습니다. 같은 원작업을 이어갈 수 있습니다.",
  HQ_RELEASE_TRANSFER_ALREADY_RUNNING: "같은 작업이 진행 중입니다. 새로 시작하지 않고 현재 결과를 확인해주세요.",
  HQ_RELEASE_TRANSFER_VERIFICATION_REQUIRED: "이 PC에서 해당 원등록을 검사한 완료 작업을 확인하지 못했습니다. 기존 배포자료 등록에서 정확한 검사 작업을 먼저 확인해주세요.",
  HQ_RELEASE_TRANSFER_PENDING: "아직 결과를 확인하지 못한 원작업이 있습니다. 보관된 같은 요청부터 확인해주세요.",
  HQ_RELEASE_TRANSFER_ORIGINAL_EXISTS: "이 파일의 원작업이 이미 보관되어 있습니다. 아래 원작업을 선택해 결과를 확인하거나 이어가세요.",
  HQ_RELEASE_TRANSFER_RESPONSE_INVALID: "같은 파일 전달 작업의 응답인지 확인하지 못했습니다. 원작업을 바꾸지 않고 다시 조회해주세요.",
  HQ_ID_REUSED: "원래 요청과 다른 내용이어서 이어가지 않았습니다. 보관된 원작업을 확인해주세요.",
};
export const releaseTransferWorkflowError = error => scopeError(error?.code)
  ? "계정이나 PC 권한이 바뀌어 이전 전달 자료를 닫았습니다. 현재 계정으로 다시 확인해주세요."
  : messages[error?.code] ?? "파일 전달 결과를 확인하지 못했습니다. 보관된 같은 요청으로 다시 확인할 수 있습니다.";
const page = () => ({ items: [], nextCursor: null, loaded: false, failed: false });
const empty = () => ({ loaded: false, available: false, workspace: null, context: null, list: page(), detail: null,
  detailFailed: false, verifications: [], verificationsLoaded: false, verificationError: "", verificationId: "",
  selectedJobId: "", job: null, replacementIds: [], confirmation: null, pendingSave: false, fileCheckRequest: null, fileCheckError: "", busy: false, error: "", notice: "" });
export const releaseTransferRows = state => (state.workspace?.jobs ?? []).filter(row => row.input.request.storeId === state.context?.review.storeId && row.input.request.requestId === state.context?.review.requestId);
export const releaseTransferBlockingRows = state => releaseTransferRows(state).filter(row => !(state.replacementIds ?? []).includes(row.id));
const selectedRow = state => releaseTransferRows(state).find(row => row.id === state.selectedJobId) ?? null;
export const releaseTransferFileChecks = state => selectedRow(state)?.checks ?? [];
export const canVerifyReceivedFile = state => state.workspace?.role === "director" && selectedRow(state)?.input.direction === "download"
  && selectedRow(state)?.jobId === state.job?.jobId && state.job?.state === "completed" && state.job.acknowledged
  && ["windows_installer", "android_apk"].includes(state.job.file?.kind);
export function receivedFileVerificationMessage(code) {
  if (code === "HQ_RELEASE_TRANSFER_FILE_MISSING") return "확인할 때 받은 파일을 찾지 못했습니다. 이전 수신 완료 기록은 그대로 보존합니다.";
  if (["HQ_RELEASE_TRANSFER_FILE_CHANGED", "HQ_RELEASE_TRANSFER_HASH_MISMATCH", "HQ_RELEASE_TRANSFER_SIZE_MISMATCH", "HQ_RELEASE_TRANSFER_PART_CHANGED"].includes(code)) return "확인할 때 파일이 등록한 내용과 일치하지 않았습니다. 이전 수신 완료 기록은 그대로 보존합니다.";
  if (["HQ_RELEASE_TRANSFER_PATH_INVALID", "HQ_RELEASE_TRANSFER_FILE_INVALID", "HQ_RELEASE_TRANSFER_RECEIPT_CHANGED"].includes(code)) return "이 PC에 보관한 정확한 파일인지 확인하지 못했습니다. 파일을 다시 받거나 설치하지 않았습니다.";
  return "최근 검사 결과를 확인하지 못했습니다. 같은 검사 결과를 다시 조회할 수 있으며 파일을 다시 받거나 설치하지 않습니다.";
}
const activeDirection = state => state.workspace?.role === "hq" ? "upload" : "download";
const trustworthy = state => state.context?.currentTrust?.status === "trusted" && (!state.detail || state.detail.transfer.currentTrust.status === "trusted");
const terminalVerified = state => ["verified", "completed"].includes(state);
export function releaseTransferRegistrationFile(row) {
  const evidence = row?.result?.receipt?.evidence, android = evidence?.product?.platform === "android";
  const original = android ? evidence?.artifact?.files?.length === 1 && evidence.artifact.files[0] : evidence?.installerFile;
  if (!original || typeof original.path !== "string") return null;
  const file = { kind: android ? "android_apk" : "windows_installer", name: original.path.split(/[\\/]/u).at(-1), bytes: original.bytes, sha256: original.sha256 };
  return releaseTransferFileValid(file) ? file : null;
}

// Sequencing only. Exact-file/PC/permission checks and transfer work stay in
// the native worker; no file bytes, URL, token or local path enter this view.
export function createReleaseTransferWorkflow({ getServices, getContext, makeId = () => globalThis.crypto.randomUUID() }) {
  let state = empty(), generation = 0, disposed = false;
  const listeners = new Set();
  const patch = value => { state = { ...state, ...value }; if (!disposed) for (const listener of listeners) listener(); };
  const clear = () => { generation++; state = empty(); if (!disposed) for (const listener of listeners) listener(); };
  const binding = () => ({ binding: structuredClone(state.workspace.binding) });
  const originalMatches = () => {
    const latest = getContext();
    return latest?.detail?.review?.requestId === state.context?.review.requestId && latest.detail.review.storeId === state.context.review.storeId
      && same(latest.workspace?.binding, state.workspace?.binding) && latest.workspace.role === state.workspace.role;
  };
  async function work(action) {
    if (disposed || state.busy) return null;
    const token = generation, services = getServices(), check = () => { if (disposed || token !== generation) fail("TRANSFER_SCREEN_CHANGED"); if (state.workspace && !originalMatches()) fail("HQ_BUSINESS_SCOPE_CHANGED"); };
    const op = { ...services, check, call: async promise => { const result = await promise; check(); return result; } };
    patch({ busy: true, error: "", notice: "" });
    try { return await action(op); }
    catch (error) { if (token === generation && !disposed) { if (scopeError(error?.code)) { clear(); patch({ loaded: true, error: releaseTransferWorkflowError(error) }); }
      else patch({ error: releaseTransferWorkflowError(error) }); } return null; }
    finally { if (token === generation && !disposed) patch({ busy: false }); }
  }
  async function loadWorkspace(op) {
    const value = await op.call(op.api.load()), expected = getContext();
    if (!value.available || !["hq", "director"].includes(value.role) || !same(value.binding, expected.workspace.binding)
      || value.role !== expected.workspace.role || !value.stores.some(item => item.id === expected.detail.review.storeId)) fail("HQ_BUSINESS_SCOPE_CHANGED");
    if (state.workspace && !same(value.binding, state.workspace.binding)) fail("HQ_BUSINESS_SCOPE_CHANGED");
    patch({ loaded: true, available: true, workspace: value, context: state.context ?? structuredClone(expected.detail) });
    return value;
  }
  async function list(op, more = false) {
    const previous = state.list;
    try {
      const result = await op.call(op.api.read({ ...binding(), request: { action: "release.transfer.list", storeId: state.context.review.storeId,
        requestId: state.context.review.requestId, cursor: more ? previous.nextCursor : null } }));
      patch({ list: { ...result, items: more ? [...previous.items, ...result.items] : result.items, loaded: true, failed: false } });
    } catch (error) { op.check(); patch({ list: { ...previous, failed: true } }); throw error; }
  }
  async function detail(op, transferId, more = false) {
    const previous = state.detail;
    try {
      const result = await op.call(op.api.read({ ...binding(), request: { action: "release.transfer.get", storeId: state.context.review.storeId,
        requestId: state.context.review.requestId, transferId, beforeRevision: more ? previous.nextBeforeRevision : null } }));
      patch({ detail: { ...result, events: more ? [...previous.events, ...result.events] : result.events }, detailFailed: false });
    } catch (error) { op.check(); patch({ detailFailed: true }); throw error; }
  }
  function acceptJob(value, row) {
    const keys = ["jobId", "direction", "state", "code", "bytes", "totalBytes", "receipt"];
    if (!value || Object.keys(value).sort().join() !== keys.sort().join() || !/^[a-f0-9]{64}$/u.test(value.jobId)
      || row.jobId && row.jobId !== value.jobId || value.direction !== row.input.direction
      || !["prepared", "running", "paused", "verified", "completed", "cancelled", "unknown"].includes(value.state)
      || !Number.isSafeInteger(value.bytes) || value.bytes < 0 || (value.totalBytes === null ? value.bytes !== 0 : !Number.isSafeInteger(value.totalBytes) || value.totalBytes < 1 || value.bytes > value.totalBytes)
      || value.code !== null && (typeof value.code !== "string" || !/^[A-Z_0-9]+$/u.test(value.code))) fail("HQ_RELEASE_TRANSFER_RESPONSE_INVALID");
    const receipt = value.receipt?.receipt;
    const acknowledged = value.receipt?.acknowledged === true && receipt?.transferId === row.input.request.transferId
      && receipt?.requestId === row.input.request.requestId && receipt?.storeId === row.input.request.storeId && receipt?.jobId === value.jobId
      && receipt?.type === (value.direction === "upload" ? "uploaded" : "received_verified") && releaseTransferFileValid(receipt.file)
      && releaseTransferVerificationValid(receipt.verification, receipt.file) && receipt.file.bytes === value.totalBytes;
    if (value.state === "completed" && !acknowledged || terminalVerified(value.state) && (value.bytes !== value.totalBytes || value.totalBytes < 1)) fail("HQ_RELEASE_TRANSFER_RESPONSE_INVALID");
    // Only a definitive revision rejection before prepare created any transfer
    // can be replaced. Lost replies, unknown state and partial files cannot.
    const rejectedBeforeTransfer = value.state === "paused" && value.code === "HQ_RELEASE_TRANSFER_STALE" && value.bytes === 0 && value.totalBytes === null && value.receipt === null;
    patch({ job: { jobId: value.jobId, direction: value.direction, state: value.state, code: value.code,
      bytes: value.bytes, totalBytes: value.totalBytes, acknowledged, rejectedBeforeTransfer, file: acknowledged ? structuredClone(receipt.file) : null }, selectedJobId: row.id });
  }
  async function remember(op, value, row) {
    acceptJob(value, row);
    if (row.jobId !== value.jobId) await op.call(op.api.remember({ ...binding(), id: row.id, jobId: value.jobId }));
    await loadWorkspace(op);
  }
  async function begin(op, row) {
    const { direction, ...input } = row.input;
    const value = await op.call(op.api.native[direction === "upload" ? "upload" : "receive"]({ ...binding(), ...structuredClone(input) }));
    await remember(op, value, row); return value;
  }
  async function observe(op, row) {
    if (!row.jobId) return begin(op, row);
    let value = await op.call(op.api.native.status({ ...binding(), jobId: row.jobId }));
    acceptJob(value, row);
    if (terminalVerified(value.state)) { value = await op.call(op.api.native.result({ ...binding(), jobId: row.jobId })); acceptJob(value, row); }
    return value;
  }
  async function refreshResults(op, transferId) { await list(op); if (state.list.items.some(item => item.transferId === transferId)) await detail(op, transferId); }
  function requireStart(direction) {
    if (!state.available || direction !== activeDirection(state) || !trustworthy(state)) fail("HQ_RELEASE_TRANSFER_CURRENT_TRUST_REQUIRED");
    if (releaseTransferBlockingRows(state).some(row => row.jobId === null)) fail("HQ_RELEASE_TRANSFER_PENDING");
    if (state.context.revision !== getContext().detail.revision) fail("HQ_RELEASE_TRANSFER_STALE");
  }
  const fileCheckWork = action => work(async op => {
    patch({ fileCheckError: "" });
    try { return await action(op); }
    catch (error) { op.check(); if (scopeError(error?.code)) throw error; patch({ fileCheckError: receivedFileVerificationMessage(error?.code) }); return null; }
  });
  async function rememberFileCheck(op, row, operationId) {
    const saved = await op.call(op.api.rememberFileVerification({ ...binding(), id: row.id, operationId }));
    const check = saved.checks?.find(item => item.operationId === operationId);
    if (saved.id !== row.id || saved.jobId !== row.jobId || !check?.result) fail("HQ_RECEIVED_FILE_VERIFICATION_RESPONSE_INVALID");
    validateReceivedFileVerification(check.result, { jobId: row.jobId, operationId });
    if (state.job?.file && !same(check.result.file, state.job.file)) fail("HQ_RECEIVED_FILE_VERIFICATION_RESPONSE_INVALID");
    await loadWorkspace(op);
  }
  async function recoverFileCheckRequest(op) {
    const request = state.fileCheckRequest; if (!request) return;
    await loadWorkspace(op);
    const row = releaseTransferRows(state).find(item => item.id === request.id), saved = row?.checks?.some(check => check.operationId === request.operationId);
    if (!row || row.jobId !== request.jobId) fail("HQ_BUSINESS_SCOPE_CHANGED");
    patch({ fileCheckRequest: null, notice: saved ? "검사 요청 기록을 확인했습니다. 같은 검사 결과를 조회해주세요." : "검사 요청은 보관되지 않았고 파일 검사를 시작하지 않았습니다. 다시 확인하려면 직접 시작해주세요." });
  }
  const actions = {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    load() { disposed = false; clear(); return work(async op => { await loadWorkspace(op); await list(op); }); },
    refresh() { if (!state.confirmation) return work(async op => { await loadWorkspace(op); await list(op); if (state.detail) await detail(op, state.detail.transfer.transferId); }); },
    more() { if (state.list.nextCursor) return work(op => list(op, true)); },
    selectTransfer(transferId) { if (!state.busy && !state.confirmation) { patch({ detail: null, detailFailed: false }); return work(op => detail(op, transferId)); } },
    moreHistory() { if (state.detail?.nextBeforeRevision) return work(op => detail(op, state.detail.transfer.transferId, true)); },
    loadVerifications() { return work(async op => {
      if (state.workspace.role !== "hq") fail("HQ_FORBIDDEN");
      try {
        const value = await op.call(op.api.verificationLoad()); if (!value.available || value.role !== "hq" || !same(value.binding, state.workspace.binding)) fail("HQ_BUSINESS_SCOPE_CHANGED");
        const reference = state.context.releaseReference;
        const verifications = value.registrations.filter(row => row.state === "acknowledged" && row.verification?.state === "completed" && row.verification.jobId
          && row.prepareRequest?.releaseId === reference.releaseId && row.targetStoreId === reference.storeId && row.proofHash === reference.proofHash && releaseTransferRegistrationFile(row));
        patch({ verifications, verificationsLoaded: true, verificationId: "", verificationError: "" });
      } catch (error) { op.check(); if (scopeError(error?.code)) throw error; patch({ verifications: [], verificationsLoaded: false, verificationError: releaseTransferWorkflowError(error) }); }
    }); },
    chooseVerification(id) { if (!state.busy && !state.confirmation && (!id || state.verifications.some(row => row.id === id))) patch({ verificationId: id }); },
    prepareUpload() {
      if (state.busy || state.confirmation) return;
      try {
        requireStart("upload"); if (releaseTransferBlockingRows(state).some(row => row.input.direction === "upload")) fail("HQ_RELEASE_TRANSFER_ORIGINAL_EXISTS");
        const row = state.verifications.find(item => item.id === state.verificationId); if (!row) fail("HQ_RELEASE_TRANSFER_VERIFICATION_REQUIRED");
        patch({ confirmation: { direction: "upload", request: { storeId: state.context.review.storeId, requestId: state.context.review.requestId,
          transferId: makeId(), operationId: makeId(), release: structuredClone(state.context.releaseReference), reviewRevision: state.context.revision },
        verificationJobId: row.verification.jobId, candidateId: row.verification.candidate.candidateId }, error: "" });
      } catch (error) { patch({ error: releaseTransferWorkflowError(error) }); }
    },
    prepareReceive() {
      if (state.busy || state.confirmation) return;
      try {
        requireStart("download"); if (!state.detail || state.detail.transfer.upload.status !== "uploaded") fail("HQ_RELEASE_TRANSFER_OBJECT_UNAVAILABLE");
        if (releaseTransferBlockingRows(state).some(row => row.input.direction === "download" && row.input.request.transferId === state.detail.transfer.transferId)) fail("HQ_RELEASE_TRANSFER_ORIGINAL_EXISTS");
        patch({ confirmation: { direction: "download", request: { storeId: state.context.review.storeId, requestId: state.context.review.requestId,
          transferId: state.detail.transfer.transferId, receiveId: makeId(), operationId: makeId(), reviewRevision: state.context.revision } }, error: "" });
      } catch (error) { patch({ error: releaseTransferWorkflowError(error) }); }
    },
    cancelConfirmation() { if (!state.busy && !state.pendingSave) patch({ confirmation: null }); },
    confirm() { return work(async op => {
      if (!state.confirmation) return;
      const input = structuredClone(state.confirmation); patch({ pendingSave: true });
      let row;
      try {
        row = await op.call(op.api.queue({ ...binding(), ...input }));
        patch({ confirmation: null, pendingSave: false, verificationId: "", selectedJobId: row.id, job: null });
        await loadWorkspace(op); await begin(op, row); await refreshResults(op, row.input.request.transferId);
      } finally {
        try {
          await loadWorkspace(op); const saved = releaseTransferRows(state).find(item => item.input.request.operationId === input.request.operationId);
          if (saved) { if (!same(saved.input, input)) fail("HQ_ID_REUSED"); patch({ confirmation: null, pendingSave: false, verificationId: "", selectedJobId: saved.id }); }
          else patch({ pendingSave: false });
        } catch (error) { if (scopeError(error?.code) || error?.code === "TRANSFER_SCREEN_CHANGED") throw error; }
      }
    }); },
    selectJob(id) { if (state.busy || state.confirmation || state.fileCheckRequest) return; const row = releaseTransferRows(state).find(item => item.id === id); if (row) patch({ selectedJobId: id, job: null, fileCheckError: "" }); },
    inspect() { return work(async op => { const row = selectedRow(state); if (!row) return; await observe(op, row); await refreshResults(op, row.input.request.transferId); }); },
    verifyReceivedFile() {
      if (!canVerifyReceivedFile(state) || state.busy || state.confirmation || state.fileCheckRequest
        || ["prepared", "running"].includes(releaseTransferFileChecks(state).at(-1)?.result?.state)) return;
      const row = selectedRow(state), operationId = makeId();
      return fileCheckWork(async op => {
        patch({ fileCheckRequest: { id: row.id, jobId: row.jobId, operationId } });
        try {
          await op.call(op.api.queueFileVerification({ ...binding(), id: row.id, operationId }));
          await loadWorkspace(op); patch({ fileCheckRequest: null });
          const result = await op.call(op.api.native.verifyReceived({ ...binding(), jobId: row.jobId, operationId }));
          validateReceivedFileVerification(result, { jobId: row.jobId, operationId });
          if (!same(result.file, state.job.file)) fail("HQ_RECEIVED_FILE_VERIFICATION_RESPONSE_INVALID");
          await rememberFileCheck(op, row, operationId);
        } finally {
          if (state.fileCheckRequest) {
            try { await recoverFileCheckRequest(op); }
            catch (error) { if (scopeError(error?.code) || error?.code === "TRANSFER_SCREEN_CHANGED") throw error; }
          }
        }
      });
    },
    inspectFileVerification() { return fileCheckWork(async op => {
      const row = selectedRow(state), check = releaseTransferFileChecks(state).at(-1);
      if (!row?.jobId || !check || state.fileCheckRequest) return;
      await rememberFileCheck(op, row, check.operationId);
    }); },
    recoverFileVerification() { if (state.fileCheckRequest) return fileCheckWork(recoverFileCheckRequest); },
    prepareReplacement() {
      const row = selectedRow(state);
      if (state.busy || state.confirmation || !row?.jobId || row.jobId !== state.job?.jobId || !state.job?.rejectedBeforeTransfer
        || state.context.revision <= row.input.request.reviewRevision || state.context.revision !== getContext().detail.revision) return;
      patch({ replacementIds: [...new Set([...state.replacementIds, row.id])], verificationId: "", error: "",
        notice: "이전 거절 기록은 보존했습니다. 최신 검토 내용에서 새 전달 내용을 확인한 뒤 직접 시작해주세요." });
    },
    resume() { return work(async op => {
      const row = selectedRow(state); if (!row?.jobId || state.job?.rejectedBeforeTransfer || !["paused", "cancelled", "verified"].includes(state.job?.state)) return;
      const value = await op.call(op.api.native.resume({ ...binding(), jobId: row.jobId })); await remember(op, value, row); await refreshResults(op, row.input.request.transferId);
    }); },
    cancel() { return work(async op => {
      const row = selectedRow(state); if (!row?.jobId || !["prepared", "running", "unknown"].includes(state.job?.state)) return;
      const value = await op.call(op.api.native.cancel({ ...binding(), jobId: row.jobId })); await remember(op, value, row);
    }); },
    dispose() { disposed = true; generation++; state = empty(); listeners.clear(); },
  };
  return actions;
}
