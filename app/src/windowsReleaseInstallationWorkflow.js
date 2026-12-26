import { releaseTransferSame as same } from "./domain/headquartersReleaseTransfer.js";
import { validateReleaseInstallationEvidence } from "./domain/headquartersReleaseInstallation.js";
import { validateWindowsInstallationStatus } from "./domain/windowsInstallationResult.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const scopeError = code => /^(?:HQ_(?:FORBIDDEN|BUSINESS_SCOPE_CHANGED|RELEASE_TRANSFER_OWNER_CHANGED|PC_|AUTH_|DIRECTORY_|MASTER_)|BENEFIT_SESSION_CHANGED)/u.test(code ?? "");
const initial = () => ({ busy: false, loaded: false, statusFresh: false, status: null, confirmation: null, handingOff: false, uncertain: false, recoveryState: null, error: "", notice: "" });
const identity = context => ({ binding: context.binding, role: context.role, jobId: context.job.jobId, request: context.row.input.request });
const evidenceIdentity = value => { const { observedAt: _observedAt, ...rest } = value; return rest; };
export const windowsInstallationPending = state => !state.handingOff && (state.busy || !!state.confirmation);
export const canPrepareWindowsInstallation = state => state.loaded && state.statusFresh && !state.busy && !state.handingOff && !state.uncertain
  && (state.status?.latest === null || state.status?.latest?.result?.state === "not_started");

export function windowsInstallationMessage(code) {
  if (/^INSTALL_STARTUP_/u.test(code ?? "")) return "새 프로그램의 기본 준비를 확인하지 못했습니다. 현재 화면과 연결 상태를 확인해주세요. 설치를 자동으로 다시 실행하거나 자료를 덮어쓰지 않습니다.";
  if (scopeError(code)) return "계정이나 PC 권한이 바뀌었습니다. 현재 계정으로 다시 열어주세요.";
  if (["HQ_RELEASE_INSTALL_PROTOCOL_REQUIRED", "HQ_RELEASE_INSTALL_FORMATS_REQUIRED"].includes(code)) return "이 파일에는 앱에서 설치할 때 필요한 확인 정보가 없습니다. 본사에서 새 설치본을 준비해야 합니다.";
  if (["HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE", "WINDOWS_INSTALL_FORMAT_CONVERSION_REQUIRED"].includes(code)) return "현재 자료와 설치본의 저장 형식을 확인하지 못했거나 서로 다릅니다. 설치하지 않았으며 본사에서 호환성을 확인해야 합니다.";
  if (/DIRTY|UNSAVED|BUSY|QUIESCENCE|EXIT_PROBE|WINDOW.*REPLY/u.test(code ?? "")) return "열린 창의 미저장 내용이나 진행 중인 작업을 먼저 확인해주세요. 설치를 위해 내용을 버리거나 강제로 종료하지 않습니다.";
  if (/SIGNATURE|SIGNER|AUTHENTICODE|HASH|FILE_CHANGED|FILE_MISMATCH|TRUST/u.test(code ?? "")) return "받은 설치파일의 출처나 현재 내용이 확인되지 않아 설치를 진행하지 않았습니다. 본사에서 해당 파일을 확인해주세요.";
  if (["WINDOWS_INSTALL_IN_PROGRESS", "WINDOWS_INSTALL_ATTEMPT_PENDING", "HQ_RELEASE_INSTALL_ATTEMPT_PENDING", "INSTALL_ATTEMPT_EXISTS"].includes(code)) return "앞선 설치 요청의 결과를 먼저 확인해야 합니다. 설치를 중복해서 시작하지 않습니다.";
  if (code === "WINDOWS_INSTALL_CONFIRMATION_CHANGED") return "확인하던 설치 대상이나 이전 실행 결과가 달라졌습니다. 최신 결과를 확인한 뒤 설치 내용을 다시 열어주세요.";
  if (code === "WINDOWS_INSTALL_UNAVAILABLE") return "이 설치형 매장 프로그램에서 사용할 수 있는 업데이트인지 확인해주세요.";
  if (code === "INSTALL_PRECOMMIT_FAILED") return "설치 전 확인에서 중단됐습니다. 열린 창의 작업과 받은 설치파일을 확인한 뒤 설치 내용을 다시 열어주세요.";
  return "설치 준비나 실행 결과를 확인하지 못했습니다. 아래에서 같은 설치 결과를 확인해주세요. 프로그램을 강제로 종료하지 마세요.";
}

export function createWindowsReleaseInstallationWorkflow({ getApi, getContext, beforeHandoff = () => {}, makeId = () => globalThis.crypto.randomUUID() }) {
  let state = initial(), original = null, generation = 0, disposed = false;
  const listeners = new Set();
  const patch = value => { state = { ...state, ...value }; if (!disposed) for (const fn of listeners) fn(); };
  const reset = () => { generation++; state = initial(); original = null; if (!disposed) for (const fn of listeners) fn(); };
  const current = () => {
    const c = getContext();
    if (c?.role !== "director" || c.row?.input.direction !== "download" || c.job?.state !== "completed" || !c.job.acknowledged
      || c.job.file?.kind !== "windows_installer" || c.row.jobId !== c.job.jobId || !same(original, identity(c))) fail("HQ_BUSINESS_SCOPE_CHANGED");
    return c;
  };
  const input = () => { const c = current(); return { binding: structuredClone(c.binding), jobId: c.job.jobId }; };
  async function work(action) {
    if (disposed || state.busy || state.handingOff) return;
    const token = generation, api = getApi();
    const check = () => { if (disposed || generation !== token) fail("INSTALLATION_SCREEN_CHANGED"); current(); };
    const op = { api, check, call: async promise => { const value = await promise; check(); return value; } };
    patch({ busy: true, error: "", notice: "" });
    try { return await action(op); }
    catch (e) {
      if (!disposed && generation === token) {
        if (scopeError(e?.code)) { reset(); patch({ loaded: true, error: windowsInstallationMessage(e.code) }); }
        else patch({ error: windowsInstallationMessage(e?.code) });
      }
    } finally { if (!disposed && generation === token) patch({ busy: false }); }
  }
  async function observe(op) {
    patch({ statusFresh: false });
    const request = input(), value = await op.call(op.api.installationStatus(request));
    validateWindowsInstallationStatus(value, request.jobId);
    // Status observation never restarts an installer. Missing result is unknown.
    patch({ loaded: true, status: structuredClone(value), statusFresh: true });
    return value;
  }
  async function evidence(op) {
    const c = current(), r = c.row.input.request, value = await op.call(op.api.installEvidence(input()));
    validateReleaseInstallationEvidence({ action: "release.transfer.installEvidence", storeId: r.storeId,
      requestId: r.requestId, transferId: r.transferId, receiveId: r.receiveId, jobId: c.job.jobId }, value);
    if (value.installerFile.path !== c.job.file.name || value.installerFile.bytes !== c.job.file.bytes || value.installerFile.sha256 !== c.job.file.sha256
      || !same(value.registration, c.releaseReference)) fail("WINDOWS_INSTALL_CONFIRMATION_CHANGED");
    if (!value.installationProtocol) fail("HQ_RELEASE_INSTALL_PROTOCOL_REQUIRED");
    if (!value.formatDeclarations || !value.clientFormats) fail("HQ_RELEASE_INSTALL_FORMATS_REQUIRED");
    return value;
  }
  const actions = {
    getSnapshot: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    load() { disposed = false; reset(); original = structuredClone(identity(getContext())); return work(observe); },
    inspect() { if (!state.confirmation) return work(async op => {
      const value = await observe(op);
      if (value.latest?.result?.state === "not_started") patch({ uncertain: false });
    }); },
    prepare() {
      if (!canPrepareWindowsInstallation(state) || state.confirmation) return;
      return work(async op => {
        const status = await observe(op);
        if (status.latest !== null && status.latest.result?.state !== "not_started") fail("WINDOWS_INSTALL_ATTEMPT_PENDING");
        const candidate = await evidence(op);
        patch({ confirmation: { evidence: structuredClone(candidate), previous: structuredClone(status.latest), operationId: makeId() } });
      });
    },
    cancel() { if (!state.busy && !state.handingOff) patch({ confirmation: null, error: "" }); },
    confirm() {
      if (!state.confirmation) return;
      return work(async op => {
        const confirmation = structuredClone(state.confirmation);
        const status = await observe(op), candidate = await evidence(op);
        if (!same(status.latest, confirmation.previous) || !same(evidenceIdentity(candidate), evidenceIdentity(confirmation.evidence))) {
          patch({ confirmation: null }); fail("WINDOWS_INSTALL_CONFIRMATION_CHANGED");
        }
        const request = { ...input(), operationId: confirmation.operationId, confirmed: true };
        // The confirmation itself is not an unsaved chart. Flush its parent
        // navigation marker before native asks every window about real edits.
        patch({ confirmation: null, handingOff: true, busy: false, statusFresh: false, recoveryState: null });
        let invoked = false;
        try {
          await beforeHandoff(); op.check(); invoked = true;
          const result = await op.call(op.api.install(request));
          if (result?.state !== "exiting" || result.installation !== "not_confirmed") fail("WINDOWS_INSTALL_RESULT_UNKNOWN");
          patch({ notice: "정상 종료 후 설치를 이어갑니다. 프로그램이 다시 열릴 때까지 잠시 기다려주세요. 아직 설치 성공을 확인한 상태는 아닙니다." });
        } catch (e) {
          op.check();
          patch({ handingOff: false, uncertain: invoked && e?.installation !== "not_started",
            recoveryState: ["restored", "pending"].includes(e?.recoveryState) ? e.recoveryState : null,
            error: windowsInstallationMessage(e?.code) });
          try {
            const value = await observe(op);
            if (value.latest?.result?.state === "not_started") patch({ uncertain: false });
          } catch (readError) { op.check(); if (scopeError(readError?.code)) throw readError; }
        }
      });
    },
    dispose() { disposed = true; generation++; state = initial(); original = null; listeners.clear(); },
  };
  return actions;
}
