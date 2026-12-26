const clone = value => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fail = code => { throw Object.assign(new Error(code), { code }); };
export function androidReleaseTargetsMessage(error) {
  if (/FORBIDDEN|AUTH|SCOPE|OWNER|DIRECTORY|GRANT/u.test(error?.code ?? "")) return "현재 매장관리자와 연결 권한을 다시 확인해주세요. 이전 선택은 보관됩니다.";
  if (/CHANGED|STALE|REGISTER|DEVICE|TARGET/u.test(error?.code ?? "")) return "기기 등록이나 시험 버전이 바뀌었습니다. 현재 상태를 다시 확인하고 선택해주세요.";
  return "기기 안내 결과를 확인하지 못했습니다. 아래에서 현재 상태를 다시 확인해주세요.";
}
export function checkedAndroidReleaseTargets(value) {
  if (value?.ok !== true || !Array.isArray(value.devices) || value.devices.length > 1000) fail("ANDROID_TRIAL_RESPONSE_INVALID");
  const ids = new Set();
  for (const device of value.devices) {
    if (!device || typeof device.deviceId !== "string" || !device.deviceId || ids.has(device.deviceId)
      || typeof device.displayName !== "string" || typeof device.deviceSummary !== "string"
      || !["android", "foldable"].includes(device.platform) || device.registrationState !== "active" || typeof device.selected !== "boolean") fail("ANDROID_TRIAL_RESPONSE_INVALID");
    ids.add(device.deviceId);
  }
  const offer = value.offer;
  if (offer !== null && (!offer || typeof offer.offerId !== "string" || !offer.offerId || typeof offer.jobId !== "string"
    || !Array.isArray(offer.deviceIds) || !offer.deviceIds.every(id => typeof id === "string")
    || new Set(offer.deviceIds).size !== offer.deviceIds.length || typeof offer.active !== "boolean"
    || typeof offer.versionName !== "string" || !Number.isSafeInteger(offer.versionCode) || offer.versionCode < 1
    || !/^[a-f0-9]{64}$/iu.test(offer.sha256 ?? ""))) fail("ANDROID_TRIAL_RESPONSE_INVALID");
  return clone(value);
}
const initial = () => ({ loaded: false, busy: false, fresh: false, status: null, selected: [], dirty: false,
  confirmation: null, uncertain: false, error: "", notice: "" });

// The native host owns selection persistence and current authority. This view
// retains a failed request's original input, never an APK path or secret.
export function createAndroidReleaseTargetsWorkflow({ getApi, getContext, makeId = () => globalThis.crypto.randomUUID() }) {
  let state = initial(), epoch = 0, alive = true, pending = null;
  const listeners = new Set();
  const update = patch => { state = { ...state, ...patch }; for (const listener of listeners) listener(); };
  const currentKey = () => JSON.stringify(getContext());
  const call = async work => {
    if (state.busy || !alive) return;
    const key = currentKey(), generation = epoch, api = getApi();
    const current = () => { if (!alive || generation !== epoch || key !== currentKey()) fail("HQ_BUSINESS_SCOPE_CHANGED"); };
    update({ busy: true, error: "", notice: "" });
    try { await work(async input => { current(); const result = await api(input); current(); return checkedAndroidReleaseTargets(result); }); }
    catch (error) { if (alive && generation === epoch && key === currentKey()) update({ error: androidReleaseTargetsMessage(error), fresh: false }); }
    finally { if (alive && generation === epoch && key === currentKey()) update({ busy: false }); }
  };
  const adopt = (status, message = "") => {
    const context = getContext();
    update({ loaded: true, fresh: true, status, selected: status.offer?.active && status.offer.jobId === context.jobId
      ? status.devices.filter(device => status.offer.deviceIds.includes(device.deviceId)).map(device => device.deviceId) : [],
      dirty: false, confirmation: null, uncertain: false, notice: message });
    pending = null;
  };
  const controller = {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    load() { alive = true; return call(async request => adopt(await request({ action: "status", binding: clone(getContext().binding) }))); },
    change(deviceId, checked) {
      if (state.busy || !state.fresh || state.confirmation || state.uncertain || !state.status?.devices.some(device => device.deviceId === deviceId)) return;
      const selected = new Set(state.selected); if (checked) selected.add(deviceId); else selected.delete(deviceId);
      const next = [...selected].sort(), original = state.status.offer?.active && state.status.offer.jobId === getContext().jobId
        ? state.status.devices.filter(device => state.status.offer.deviceIds.includes(device.deviceId)).map(device => device.deviceId).sort() : [];
      update({ selected: next, dirty: !same(next, original), notice: "" });
    },
    review() {
      if (state.busy || !state.fresh || state.uncertain || !state.selected.length) return;
      const context = getContext();
      update({ confirmation: { action: "select", binding: clone(context.binding), jobId: context.jobId, deviceIds: [...state.selected], operationId: makeId() } });
    },
    reviewWithdrawal() {
      if (state.busy || !state.fresh || state.uncertain || !state.status?.offer?.active || state.status.offer.jobId !== getContext().jobId) return;
      update({ confirmation: { action: "withdraw", binding: clone(getContext().binding), offerId: state.status.offer.offerId, operationId: makeId() } });
    },
    cancel() { if (!state.busy && !state.uncertain) update({ confirmation: null }); },
    confirm() {
      if (!state.confirmation || state.busy) return;
      pending = clone(state.confirmation);
      return call(async request => {
        update({ uncertain: true });
        const status = await request(pending);
        adopt(status, pending.action === "withdraw" ? "이 시험 버전의 새 받기·설치 안내를 중단했습니다. 이미 보관한 기록은 유지됩니다." : "선택한 기기에 시험 버전을 안내했습니다. 기기에서 직접 받기와 설치를 진행합니다.");
      });
    },
    reset() { epoch++; pending = null; update(initial()); },
    dispose() { alive = false; epoch++; pending = null; },
  };
  return controller;
}
