// Coordination is advisory for viewing, but each canonical save validates the
// current fence. Device-local operation is a separate revision-checked mode;
// it never invents a fence or implies a PC acknowledgement.
export function editFenceFromLease(lease) {
  if (!lease?.leaseId || !Number.isInteger(lease.generation) || !lease.holder?.deviceId || !lease.holder?.staffId) return null;
  return { leaseId: lease.leaseId, generation: lease.generation, resourceKey: lease.resourceKey,
    deviceId: lease.holder.deviceId, staffId: lease.holder.staffId };
}

export function canPersistLocalEditDraft(status, identity) {
  return Boolean(status?.paired && identity?.realmId && identity?.deviceId && identity?.staffId
    && status.realmId === identity.realmId && (status.actorId || status.lastActorId) === identity.staffId
    && !status.logoutPending && !status.unpairConfirmationPending && !status.networkCleanupPending);
}

export function acknowledgedHeadMatches(ack, head) {
  return Boolean(ack?.ready && head && ack.acknowledgedOperationId === head.operationId
    && Number(ack.recordRevision) === Number(head.recordRevision)
    && Number(ack.serverSeq) === Number(head.serverSeq)
    && ack.payloadHash === head.payloadHash);
}

export function createRecordEditSession({ resource, request, synchronize, canUseLocalOperation = () => false,
  startInLocalOperation = canUseLocalOperation(), onChange = () => {} }) {
  let generation = 0;
  let disposed = false;
  let operation = null;
  let refreshInFlight = null;
  const pendingWaits = new Set();
  let state = { mode: startInLocalOperation && canUseLocalOperation() ? "local_operation" : "view", snapshot: null, busy: false, error: null, waiting: false };
  const current = (token) => !disposed && token === generation;
  const emit = (patch) => {
    if (disposed) return;
    state = { ...state, ...patch };
    onChange(state);
  };
  // Cancel the UI wait, not the native request or its server-side lease. Late
  // replies stay observed but cannot replace a deliberate local choice. Any
  // no-fence upload is still checked by the hub against its head/active lease.
  const waitForIntentResult = (task) => new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, failed = false) => {
      if (settled) return;
      settled = true;
      pendingWaits.delete(interrupt);
      if (failed) reject(value); else resolve(value);
    };
    const interrupt = () => finish(null);
    pendingWaits.add(interrupt);
    try { Promise.resolve(task()).then((value) => finish(value), (error) => finish(error, true)); }
    catch (error) { finish(error, true); }
  });
  const nextIntent = () => {
    ++generation;
    for (const interrupt of [...pendingWaits]) interrupt();
    return generation;
  };
  const send = (action, extra = {}) => waitForIntentResult(() => request({ ...resource, action, ...extra }));
  const leaseArgs = () => ({ leaseId: state.snapshot?.lease?.leaseId, generation: state.snapshot?.lease?.generation });
  async function run(task) {
    if (operation) return operation;
    const token = nextIntent();
    emit({ busy: true, error: null });
    operation = (async () => {
      try { return await task(token); }
      catch (error) { if (current(token)) emit({ error: error?.message || "PC 편집 상태를 확인하지 못했습니다.", mode: "local" }); throw error; }
      finally { operation = null; if (current(token)) emit({ busy: false }); }
    })();
    return operation;
  }
  async function refresh() {
    if (operation || disposed || state.mode === "local_operation") return state.snapshot;
    if (refreshInFlight) return refreshInFlight;
    const pending = refreshOnce();
    refreshInFlight = pending;
    void pending.finally(() => { if (refreshInFlight === pending) refreshInFlight = null; });
    return pending;
  }
  async function refreshOnce() {
    const token = generation;
    try {
      const snapshot = await send(state.mode === "editing" ? "heartbeat" : "presence", state.mode === "editing" ? leaseArgs() : {});
      if (token !== generation || disposed) return null;
      const lost = state.mode === "editing" && (snapshot.state !== "owned"
        || snapshot.lease?.generation !== state.snapshot?.lease?.generation);
      emit({ snapshot, ...(lost ? { mode: "local", error: "작성권이 변경됐습니다. 입력은 별도 초안으로 보관합니다." } : {}) });
      return snapshot;
    } catch (error) {
      if (current(token)) emit({ error: canUseLocalOperation()
        ? "PC 응답 대기 · ‘PC 대기 없이 이 기기에서 작성’으로 계속할 수 있습니다."
        : "PC 연결 대기 · 입력은 이 기기의 별도 초안에 보관됩니다.", ...(state.mode === "editing" ? { mode: "local" } : {}) });
      return null;
    }
  }
  async function acquire() {
    return run(async (token) => {
      const snapshot = await send("acquire");
      if (!current(token)) return null;
      emit({ snapshot, mode: "view" });
      if (snapshot.state !== "owned") return null;
      const latest = await waitForIntentResult(() => synchronize(resource));
      if (!current(token)) return null;
      const confirmed = await send("heartbeat", { leaseId: snapshot.lease.leaseId, generation: snapshot.lease.generation });
      if (token !== generation || disposed) return null;
      if (confirmed.state !== "owned" || confirmed.lease?.leaseId !== snapshot.lease.leaseId
        || confirmed.lease?.generation !== snapshot.lease.generation || !acknowledgedHeadMatches(latest?.ack, confirmed.head)) {
        throw new Error("PC 최신 반영을 확인하지 못했습니다. 대기·충돌 내역을 확인해주세요. 별도 초안은 유지됩니다.");
      }
      emit({ snapshot: confirmed, mode: "editing", waiting: false });
      return latest;
    });
  }
  async function validateSave() {
    if (state.mode === "local_operation") return canUseLocalOperation() ? { localOperation: true } : null;
    if (state.mode !== "editing") return null;
    const token = generation;
    const changedModePermission = () => !disposed && state.mode === "local_operation" && canUseLocalOperation() ? { localOperation: true } : null;
    const expected = state.snapshot?.lease;
    try {
      const snapshot = await send("heartbeat", leaseArgs());
      if (!current(token) || state.mode !== "editing") return changedModePermission();
      if (disposed || snapshot.state !== "owned" || snapshot.lease?.leaseId !== expected?.leaseId
        || snapshot.lease?.generation !== expected?.generation) {
        emit({ snapshot, mode: "local", error: "다른 기기의 작성권을 확인했습니다. 별도 초안만 저장합니다." });
        return null;
      }
      emit({ snapshot });
      return editFenceFromLease(snapshot.lease);
    } catch {
      if (!current(token) || state.mode !== "editing") return changedModePermission();
      emit({ mode: "local", error: "PC 연결을 확인하지 못해 별도 초안으로 보관합니다." });
      return null;
    }
  }
  async function handoff(save) {
    return run(async (token) => {
      if (state.mode !== "editing") throw new Error("현재 기기의 작성권을 먼저 확인해주세요.");
      const expectedLease = leaseArgs();
      const saved = await save();
      if (!current(token)) return null;
      if (!saved) throw new Error("작성 내용을 저장하지 못해 이어주기를 중단했습니다.");
      if (saved?.localDraftOnly) throw new Error("초안은 기기에만 보관됐습니다. PC 연결 후 다시 이어주세요.");
      const latest = await waitForIntentResult(() => synchronize(resource));
      if (!current(token)) return null;
      if (!latest?.ack?.ready || !latest.ack.acknowledgedOperationId) {
        throw new Error("PC 반영이 아직 확인되지 않았습니다. 입력을 보관했고 작성권은 넘기지 않았습니다.");
      }
      const snapshot = await send("release", { ...expectedLease, acknowledgedOperationId: latest.ack.acknowledgedOperationId });
      if (!current(token)) return null;
      emit({ snapshot, mode: "view", waiting: false });
      return snapshot;
    });
  }
  return {
    getState: () => state, refresh, acquire, validateSave, handoff,
    requestHandoff: () => run(async (token) => {
      const snapshot = await send("request-handoff", leaseArgs());
      if (!current(token)) return null;
      emit({ snapshot, waiting: true, mode: "view" });
      return snapshot;
    }),
    useLocalDraft: () => { nextIntent(); emit({ mode: "local", busy: false, waiting: false, error: null }); },
    useLocalOperation: () => {
      if (!canUseLocalOperation()) return false;
      nextIntent(); emit({ mode: "local_operation", busy: false, waiting: false, error: null });
      return true;
    },
    dispose: () => { disposed = true; nextIntent(); },
  };
}
