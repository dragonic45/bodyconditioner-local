import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeVoiceScope, validateVoiceListDto, validateVoiceStatusDto, validateVoiceRecordingDto } from "./domain/voiceRecording.js";
import { createVoicePlayback, voiceClient, voiceErrorMessage } from "./native/voiceClient.js";
import { applyVoiceSummary, describeVoiceScope, sameVoiceScope, validateVoiceDeletePreview, validateVoiceDeleteReceipt } from "./voiceWorkflow.js";

const emptyStatus = () => ({ recording: null, elapsed: 0, inputSilenced: false, storedCount: 0, pendingCount: 0, engine: { state: "engine_required" } });
const emptyList = () => ({ recordings: [], segments: [], nextCursor: null, policy: { version: 1, mode: "off", days: null }, engine: { state: "engine_required" } });

export function useVoicePipeline({ actor = null, sessionGeneration = 0, nativeAvailable = false, canSync = false, backgroundOwner = true, platform = "browser", customers = [], visits = [], saveSummary = null, bindIntents = null } = {}) {
  const [status, setStatus] = useState(emptyStatus);
  const [list, setList] = useState(emptyList);
  const [busy, setBusy] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [playingId, setPlayingId] = useState(null);
  const [drafts, setDrafts] = useState({});
  const enabled = nativeAvailable && Boolean(actor?.id);
  const identity = [enabled, actor?.storeId ?? "", actor?.id ?? "", actor?.role ?? "", sessionGeneration].join(":");
  const previousIdentityRef = useRef(identity);
  const identityRef = useRef(0);
  if (previousIdentityRef.current !== identity) {
    previousIdentityRef.current = identity;
    identityRef.current += 1;
  }
  const actorRef = useRef(actor);
  actorRef.current = actor;
  const saveRef = useRef(saveSummary);
  saveRef.current = saveSummary;
  const bindIntentsRef = useRef(bindIntents);
  bindIntentsRef.current = bindIntents;
  const bindRecoveryRef = useRef(null);
  const listRef = useRef(list);
  listRef.current = list;
  const statusRef = useRef(status);
  statusRef.current = status;
  const operationRef = useRef(false);
  const automaticSyncRef = useRef(null);
  const refreshRef = useRef(null);
  const playerRef = useRef(null);
  if (!playerRef.current) playerRef.current = createVoicePlayback(voiceClient);

  const refresh = useCallback(async ({ more = false, poll = false } = {}) => {
    if (!enabled) return;
    const runIdentity = identityRef.current;
    if (refreshRef.current?.identity === runIdentity) return refreshRef.current.promise;
    const pending = (async () => {
      const [nextStatus, nextList] = await Promise.all([
        voiceClient.status(),
        voiceClient.list({ limit: 50, ...(more && listRef.current.nextCursor ? { cursor: listRef.current.nextCursor } : {}) }),
      ]);
      const safeStatus = validateVoiceStatusDto(nextStatus);
      const safeList = validateVoiceListDto(nextList);
      if (identityRef.current !== runIdentity) return;
      setStatus(safeStatus);
      setList((current) => (more || poll) ? {
        ...safeList,
        nextCursor: poll ? current.nextCursor : safeList.nextCursor,
        recordings: [...new Map([...current.recordings, ...safeList.recordings].map((item) => [item.recordingId, item])).values()],
        segments: [...new Map([...current.segments, ...safeList.segments].map((item) => [item.segmentId, item])).values()],
      } : safeList);
    })();
    refreshRef.current = { identity: runIdentity, promise: pending };
    try { await pending; }
    finally { if (refreshRef.current?.promise === pending) refreshRef.current = null; }
  }, [enabled]);

  useEffect(() => {
    setList(emptyList()); setStatus(emptyStatus()); setDrafts({}); setError(""); setNotice(""); setPlayingId(null); setTransferring(false);
    void playerRef.current.stop();
    if (!enabled) return undefined;
    let active = true;
    const update = (poll = false) => refresh({ poll }).catch((failure) => { if (active) setError(voiceErrorMessage(failure)); });
    void update();
    // Native owns capture and segmentation; hidden WebView timers are not required.
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !operationRef.current) void update(true);
    }, 10_000);
    const resume = () => { if (document.visibilityState === "visible") void update(true); };
    document.addEventListener("visibilitychange", resume);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", resume); };
  }, [enabled, identity, refresh]);

  useEffect(() => () => { void playerRef.current.stop(); }, []);

  useEffect(() => {
    if (!enabled || !canSync || busy || !backgroundOwner) return;
    let active = true;
    const update = async () => {
      if (!active || document.visibilityState !== "visible" || operationRef.current || automaticSyncRef.current) return;
      const startedAs = identityRef.current;
      const pending = voiceClient.sync();
      setTransferring(true);
      automaticSyncRef.current = pending;
      try {
        await pending;
        if (active && identityRef.current === startedAs) await refresh({ poll: true });
      } catch { /* Local audio and actions stay queued; manual retry exposes the failure. */ }
      finally {
        if (automaticSyncRef.current === pending) automaticSyncRef.current = null;
        if (identityRef.current === startedAs) setTransferring(false);
      }
    };
    void update();
    const timer = window.setInterval(update, 30000);
    document.addEventListener("visibilitychange", update);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, [enabled, canSync, identity, refresh, status.pendingCount, busy, backgroundOwner]);

  const run = useCallback(async (work) => {
    if (!enabled) { setError(voiceErrorMessage({ code: nativeAvailable ? "VOICE_AUTH_REQUIRED" : "VOICE_NATIVE_REQUIRED" })); return null; }
    if (operationRef.current) return null;
    operationRef.current = true;
    setBusy(true); setError(""); setNotice("");
    const startedAs = identityRef.current;
    const assertCurrent = () => {
      if (identityRef.current !== startedAs || !actorRef.current?.id) throw { code: "VOICE_AUTH_REQUIRED" };
    };
    try {
      const result = await work(assertCurrent);
      assertCurrent();
      await refresh();
      assertCurrent();
      return result;
    } catch (failure) {
      if (identityRef.current === startedAs) setError(voiceErrorMessage(failure));
      // Confirmation can be durable even when subsequent clinical save fails.
      // Reload its revision/ID so retry never produces a second confirmation.
      if (identityRef.current === startedAs) await refresh().catch(() => {});
      return null;
    } finally { operationRef.current = false; setBusy(false); }
  }, [enabled, nativeAvailable, refresh]);

  const jobs = useMemo(() => list.segments.map((segment) => {
    const recording = list.recordings.find((item) => item.recordingId === segment.recordingId);
    const draft = drafts[segment.segmentId];
    const confirmedConflict = Boolean(segment.confirmedSummaryId && draft && draft.text !== segment.summaryDraft);
    return { ...segment, scope: recording?.scope ?? null, actorId: recording?.actorId, retentionPolicy: recording?.retentionPolicy,
      revision: segment.confirmedSummaryId && !confirmedConflict ? segment.revision : draft?.baseRevision ?? segment.revision,
      serverRevision: segment.revision,
      conflicted: confirmedConflict,
      scopeLabel: describeVoiceScope(recording?.scope, customers, visits),
      draft: draft?.text ?? segment.summaryDraft ?? "",
      seconds: Math.floor((segment.endSample - segment.startSample) / segment.sampleRate),
    };
  }), [list, drafts, customers, visits]);

  const start = (scope) => run(() => voiceClient.start(normalizeVoiceScope(scope)));
  const stop = () => run(() => voiceClient.stop(statusRef.current.recording?.recordingId));
  const flush = () => run(() => voiceClient.flush(statusRef.current.recording?.recordingId));
  const revise = (id, text) => setDrafts((current) => ({ ...current, [id]: {
    text, baseRevision: current[id]?.baseRevision ?? listRef.current.segments.find((item) => item.segmentId === id)?.revision,
  } }));
  const resetDraft = (id) => setDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
  const saveDraft = (job) => run(async () => {
    const result = await voiceClient.update({ action: "draft", segmentId: job.segmentId, expectedRevision: job.revision, text: job.draft });
    setDrafts((current) => { const next = { ...current }; delete next[job.segmentId]; return next; });
    setNotice("요약 초안을 저장했습니다. 아직 관리기록에 반영하지 않았습니다.");
    return result;
  });
  const apply = (job, scope) => run(async (assertCurrent) => {
    if (job.conflicted) throw { code: "VOICE_SUMMARY_CONFLICT" };
    const result = await applyVoiceSummary({ client: voiceClient, job, text: job.draft, scope, saveSummary: (input) => saveRef.current(input, actorRef.current), assertCurrent });
    setDrafts((current) => { const next = { ...current }; delete next[job.segmentId]; return next; });
    setNotice(result.pcConfirmed ? "방문 관리기록과 PC 반영을 확인했습니다." : "방문 관리기록에 저장했습니다. PC 확인까지 원음을 보관합니다.");
    return result;
  });
  const bind = useCallback(async (draftId) => {
    if (!enabled || !bindIntentsRef.current) throw { code: "VOICE_AUTH_REQUIRED" };
    const startedAs = identityRef.current;
    const actorAtStart = actorRef.current;
    const current = () => { if (identityRef.current !== startedAs) throw { code: "VOICE_AUTH_REQUIRED" }; };
    try {
      const intent = await bindIntentsRef.current.get(draftId, actorAtStart);
      current();
      if (!intent || intent.actorId !== actorAtStart.id || intent.storeId !== actorAtStart.storeId) throw { code: "VOICE_BIND_INTENT_NOT_FOUND" };
      const scope = { kind: "visit", customerId: intent.customerId, visitId: intent.visitId };
      const result = await voiceClient.bind(draftId, scope);
      current();
      if (result.intakeDraftId !== draftId || !sameVoiceScope(result.scope, scope) || !Array.isArray(result.recordings)
        || result.recordings.some((item) => !sameVoiceScope(validateVoiceRecordingDto(item).scope, scope))) throw { code: "VOICE_SCOPE_MISMATCH" };
      await bindIntentsRef.current.complete({ draftId, customerId: intent.customerId, visitId: intent.visitId }, actorAtStart);
      current();
      await refresh(); return result;
    } catch (failure) {
      if (identityRef.current === startedAs) setError("문진은 저장됐지만 녹음 연결이 대기 중입니다. 저장 당시의 방문으로만 연결을 다시 시도할 수 있습니다.");
      throw failure;
    }
  }, [enabled, refresh]);
  useEffect(() => {
    if (!enabled || !backgroundOwner || !bindIntentsRef.current || bindRecoveryRef.current === identity) return;
    bindRecoveryRef.current = identity;
    let active = true;
    void (async () => {
      const intents = await bindIntentsRef.current.list(actorRef.current);
      for (const intent of intents) { if (!active) return; await bind(intent.draftId); }
    })().catch(() => { /* Exact durable targets remain pending for explicit retry. */ });
    return () => { active = false; };
  }, [enabled, identity, bind, backgroundOwner]);
  const play = async (job) => {
    if (!enabled) return;
    const startedAs = identityRef.current;
    setError(""); setPlayingId(job.segmentId);
    try {
      if (platform === "windows") await playerRef.current.play(job);
      else await voiceClient.play(job.segmentId);
    } catch (failure) { if (startedAs === identityRef.current) setError(voiceErrorMessage(failure)); }
    finally { if (platform === "windows" && startedAs === identityRef.current) setPlayingId(null); }
  };
  const stopPlayback = async () => {
    await playerRef.current.stop();
    if (platform !== "windows" && enabled) await voiceClient.stopPlayback().catch((failure) => setError(voiceErrorMessage(failure)));
    setPlayingId(null);
  };

  return {
    supported: nativeAvailable, canRecord: enabled && platform === "android", enabled, platform, sessionKey: identity,
    recording: status.recording?.state === "recording", session: status.recording,
    elapsed: status.elapsed, inputSilenced: status.inputSilenced, pendingCount: status.pendingCount,
    storedCount: status.storedCount, engine: list.engine, policy: list.policy,
    sessionLabel: describeVoiceScope(status.recording?.scope, customers, visits),
    jobs: enabled ? jobs : [], nextCursor: list.nextCursor, busy, transferring, error, notice, playingId,
    start, stop, flush, revise, resetDraft, saveDraft, apply, bind, play, stopPlayback,
    refresh: () => run(() => Promise.resolve(true)),
    loadMore: () => refresh({ more: true }).catch((failure) => setError(voiceErrorMessage(failure))),
    sync: () => run(() => voiceClient.sync()),
    protect: (job) => run(() => voiceClient.update({ action: "protect", segmentId: job.segmentId, expectedRevision: job.serverRevision, protected: !job.protected })),
    savePolicy: (policy) => run(async () => { const result = await voiceClient.policy(policy); setNotice("앞으로 시작할 녹음의 보관 설정을 저장했습니다. 기존 원음은 변경하지 않았습니다."); return result; }),
    previewDelete: (input) => run(async () => validateVoiceDeletePreview(await voiceClient.deletePreview(input), input)),
    deleteConfirmed: (preview) => run(async () => validateVoiceDeleteReceipt(await voiceClient.deleteApply({ previewId: preview.previewId, confirmed: true }), preview)),
    clearMessage: () => { setError(""); setNotice(""); },
  };
}
