import { useCallback, useEffect, useRef, useState } from "react";
import { isSyntheticSyncCustomerId } from "./domain/clinic.js";
import { createRecordEditSession } from "./recordEditSession.js";

const initial = { mode: "view", snapshot: null, busy: false, error: null, waiting: false };

export function useRecordEditing({ api, resource, customerSyncEligible = false, draft, baseRecord, dirty, onLoadRecord, onRestoreDraft }) {
  const enabled = Boolean(api?.enabled && resource?.recordId && (customerSyncEligible || isSyntheticSyncCustomerId(resource.customerId)));
  const key = `${api?.identity}:${resource?.customerId}:${resource?.recordKind}:${resource?.recordId}`;
  const [state, setState] = useState(initial);
  const [recovery, setRecovery] = useState(null);
  const [draftError, setDraftError] = useState(null);
  const [draftSavedAt, setDraftSavedAt] = useState(null);
  const current = useRef({ draft, baseRecord, dirty, onLoadRecord, onRestoreDraft });
  current.current = { draft, baseRecord, dirty, onLoadRecord, onRestoreDraft };
  const controllerRef = useRef(null);
  const intentRef = useRef(0);
  const apiRef = useRef(api);
  apiRef.current = api;
  const keyRef = useRef(key);
  keyRef.current = key;
  const recoveryWrite = useRef(Promise.resolve());
  const durableDraft = useRef(null);

  const acquire = useCallback(async () => {
    const intent = ++intentRef.current;
    const controller = controllerRef.current;
    const capturedApi = apiRef.current;
    const stillCurrent = () => intentRef.current === intent && keyRef.current === key && controller === controllerRef.current;
    setState((previous) => ({ ...previous, busy: true }));
    try {
      // Keep unsaved text before loading the acknowledged PC version.
      if (current.current.dirty) {
        const saved = await capturedApi.saveDraft(resource, { draft: current.current.draft, baseRecord: current.current.baseRecord });
        if (!stillCurrent()) return null;
        setRecovery(saved);
      }
      const latest = await controller?.acquire();
      if (!stillCurrent()) return null;
      if (latest) current.current.onLoadRecord?.(latest.record);
      return latest;
    } catch { return null; }
    finally { if (stillCurrent()) setState(controller?.getState() ?? initial); }
  }, [key]);

  useEffect(() => {
    ++intentRef.current;
    durableDraft.current = null;
    setState(initial); setRecovery(null); setDraftError(null); setDraftSavedAt(null);
    if (!enabled) { controllerRef.current = null; return undefined; }
    let alive = true;
    const capturedApi = apiRef.current;
    const controller = createRecordEditSession({ resource,
      request: (input) => capturedApi.request(input),
      synchronize: (input) => capturedApi.synchronize(input),
      canUseLocalOperation: () => keyRef.current === key && apiRef.current?.localCanonical?.available === true,
      startInLocalOperation: capturedApi.startInLocalOperation,
      onChange: (next) => { if (alive) setState(next); },
    });
    controllerRef.current = controller;
    setState(controller.getState());
    capturedApi.loadDraft(resource).then((saved) => { if (alive && saved) setRecovery(saved); })
      .catch((error) => { if (alive) setDraftError(error.message); });
    const poll = async () => {
      if (globalThis.document?.visibilityState === "hidden") return;
      const snapshot = await controller.refresh();
      if (alive && snapshot?.state === "available" && controller.getState().waiting) await acquire();
    };
    void poll();
    const timer = setInterval(poll, 10000);
    globalThis.window?.addEventListener("online", poll);
    globalThis.document?.addEventListener("visibilitychange", poll);
    return () => {
      alive = false; controller.dispose(); clearInterval(timer);
      globalThis.window?.removeEventListener("online", poll);
      globalThis.document?.removeEventListener("visibilitychange", poll);
    };
  }, [enabled, key, acquire]);

  useEffect(() => {
    if (!enabled || !dirty || !["editing", "local", "local_operation"].includes(state.mode)) return;
    let alive = true;
    // Persist each meaningful React draft commit; no delayed timer is lost on backgrounding.
    const snapshot = JSON.stringify({ key, draft, baseRecord });
    const write = apiRef.current.saveDraft(resource, { draft, baseRecord });
    recoveryWrite.current = write;
    write.then((saved) => {
      if (recoveryWrite.current === write && keyRef.current === key) durableDraft.current = snapshot;
      if (alive) { setDraftSavedAt(saved.updatedAt); setDraftError(null); }
    }).catch((error) => { if (alive) setDraftError(error.message); });
    return () => { alive = false; };
  }, [enabled, key, draft, baseRecord, dirty, state.mode]);

  const saveSeparate = async () => {
    if (keyRef.current !== key) throw new Error("편집 대상이 바뀌었습니다. 현재 기록에서 다시 시도해 주세요.");
    const capturedApi = apiRef.current;
    const saved = await capturedApi.saveDraft(resource, { draft: current.current.draft, baseRecord: current.current.baseRecord });
    if (keyRef.current === key) { setRecovery(saved); setDraftSavedAt(saved.updatedAt); setDraftError(null); }
    return { localDraftOnly: true };
  };
  return {
    enabled, ...state, recovery, draftError, draftSavedAt,
    prepareExitDraft: async () => {
      const write = recoveryWrite.current;
      await write;
      return enabled && keyRef.current === key && write === recoveryWrite.current
        && durableDraft.current === JSON.stringify({ key, draft: current.current.draft, baseRecord: current.current.baseRecord });
    },
    editable: !enabled || (!state.busy && (["editing", "local"].includes(state.mode)
      || (state.mode === "local_operation" && api?.localCanonical?.available === true))),
    localOperationAvailable: api?.localCanonical?.available === true,
    acquire,
    useLocal: () => { ++intentRef.current; controllerRef.current?.useLocalDraft(); },
    useLocalOperation: () => { ++intentRef.current; controllerRef.current?.useLocalOperation(); },
    requestHandoff: async () => { try { await controllerRef.current?.requestHandoff(); } catch { /* banner keeps the error */ } },
    prepareSave: async () => {
      if (!enabled) return undefined;
      if (keyRef.current !== key) return null;
      const controller = controllerRef.current;
      const fence = await controller?.validateSave();
      return keyRef.current === key && controllerRef.current === controller ? fence ?? null : null;
    },
    saveSeparate,
    saved: async (savedDraft) => {
      if (!enabled || keyRef.current !== key) return;
      const capturedApi = apiRef.current;
      if (await capturedApi.clearDraft(resource, savedDraft) && keyRef.current === key) { setRecovery(null); setDraftSavedAt(null); }
    },
    handoff: async (save) => { try { await controllerRef.current?.handoff(save); } catch { /* banner keeps the failure; no release */ } },
    restore: async () => {
      if (!recovery) return;
      ++intentRef.current;
      controllerRef.current?.useLocalDraft();
      current.current.onRestoreDraft?.(recovery);
    },
    reviewDraft: async () => {
      if (!recovery) return;
      const savedRecovery = recovery;
      const latest = await acquire();
      if (latest) return { ...savedRecovery, latestRecord: latest.record, leaseId: controllerRef.current?.getState().snapshot?.lease?.leaseId, key };
      return null;
    },
    applyReviewedDraft: async (review) => {
      if (!review || review.key !== keyRef.current) return false;
      const fence = await controllerRef.current?.validateSave();
      if (!fence || fence.leaseId !== review.leaseId || review.key !== keyRef.current) return false;
      current.current.onRestoreDraft?.({ ...review, baseRecord: review.latestRecord, reviewedAgainstLatest: true });
      return true;
    },
  };
}
