import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Microphone, Pause, Play, Stop } from '@phosphor-icons/react';
import { ChartUtilityDialog } from '../ChartUtilityDialog.jsx';
import { STAFF_CAPTION_REFERENCE } from '../domain/liveCaption.js';
import { liveCaptionClient, liveCaptionError } from '../native/liveCaptionClient.js';
import { openPcCaptionMicrophone } from './liveCaptionMicrophone.js';
import { speakerLabels } from './liveCaptionReview.js';
import { LOCAL_DISTRIBUTION, STORE_DEVELOPMENT_DISTRIBUTION } from '../domain/appEdition.js';
import { visibleCaption } from './pcTranscriptSafety.js';
import { PC_STT_PREVIEW } from '../domain/localRuntime.js';
import { pcKeyScope, openPcApi, pcKeyStatus } from '../pcApiVault.js';
import { PcApiReview } from './PcApiReview.jsx';
import { RecordingHistory } from './RecordingHistory.jsx';
import './liveCaption.css';

const PcTranscriptReview = PC_STT_PREVIEW ? lazy(() => import('./PcTranscriptReview.jsx')) : null;
const CaptionDictionary = STORE_DEVELOPMENT_DISTRIBUTION ? lazy(() => import('./CaptionDictionary.jsx')) : null;
const ContinuousTranscript = STORE_DEVELOPMENT_DISTRIBUTION ? lazy(() => import('./ContinuousTranscript.jsx')) : null;
const panelTitle = LOCAL_DISTRIBUTION && !PC_STT_PREVIEW ? '상담 녹음' : '상담 녹음과 자막';
const triggerLabel = LOCAL_DISTRIBUTION && !PC_STT_PREVIEW ? '녹음' : '녹음·자막';

function recordingError(error) {
  const message = liveCaptionError(error);
  return LOCAL_DISTRIBUTION && !PC_STT_PREVIEW && message.includes('자막') ? '원음 녹음을 시작하지 못했습니다. PC 연결을 확인해 주세요.' : message;
}

function audioStatus(update) {
  if (!LOCAL_DISTRIBUTION || (PC_STT_PREVIEW && update?.transcriptionEnabled === true)) return update;
  const status = { transcriptionEnabled: false };
  for (const key of ['id', 'phase', 'tablet', 'sequence', 'deviceStopped', 'pausing', 'audioState', 'silencePaused', 'quietWarning']) {
    if (Object.hasOwn(update, key)) status[key] = update[key];
  }
  return status;
}

const phaseLabels = { offered: '선택한 기기가 시작하기를 기다립니다', recording: '녹음 중', stopping: '녹음 종료 중', stopped: '녹음 종료' };
const tabletReadyLabels = {
  ready: '태블릿 마이크 준비됨',
  waiting: '등록된 태블릿에서 설문을 제출한 뒤 같은 매장 Wi-Fi에서 상담 대기 화면을 열어 두세요.',
  survey: '이 방문에 태블릿에서 제출한 설문을 연결해 주세요.',
  'different-survey': '태블릿이 다른 설문으로 상담 대기 중입니다. 이번 상담의 설문을 다시 확인해 주세요.',
  visit: '이 설문으로 녹음을 시작한 방문을 다시 열어 주세요.',
  permission: '태블릿 설정 → 애플리케이션 → 바디컨디셔너 로컬 → 권한 → 마이크에서 앱 사용 중에만 허용을 선택하세요. 상담 대기 화면으로 돌아오면 다시 확인합니다.',
  busy: '태블릿 마이크의 이전 사용이 끝나기를 기다리고 있습니다.',
};
function initialMicrophone(devices, preference) {
  const tablets = devices.filter(device => device.kind === 'tablet');
  if (preference === 'choose') return '';
  if (preference === 'tablet' || (preference === 'auto' && tablets.length)) {
    return tablets.length === 1 ? tablets[0].id : '';
  }
  return devices.find(device => device.kind === 'pc')?.id ?? (LOCAL_DISTRIBUTION ? '' : devices[0]?.id ?? '');
}
function captionStatus(session) {
  if (!session) return '';
  if (session.phase === 'paused' && session.silencePaused) return '2분간 소리가 작아 자동 일시정지 · 다시 말하기 전에 녹음 재개를 누르세요.';
  if (session.phase === 'recording' && session.quietWarning) return '작은 소리가 계속되면 곧 녹음이 자동 일시정지됩니다.';
  if (LOCAL_DISTRIBUTION && !session.tablet && session.phase === 'paused') return '일시정지 · PC 마이크 꺼짐';
  if (!session.tablet && session.phase === 'stopped' && (PC_STT_PREVIEW || session.transcriptionEnabled === false) && session.audioState === 'saved') {
    return '녹음 종료 · PC에 원음 보관됨';
  }
  if (!session.tablet) return phaseLabels[session.phase];
  if (session.phase === 'offered' || session.phase === 'recording' && !session.sequence) return '태블릿 마이크 연결 확인 중';
  if (session.phase === 'recording') return 'PC에서 녹음 중 · 태블릿 마이크';
  if (session.phase === 'stopping' && session.pausing) return '일시정지 중 · 태블릿 마이크 종료 확인 중';
  if (session.phase === 'paused') return '일시정지 · 태블릿 마이크 꺼짐';
  if (session.phase === 'stopped' && !session.deviceStopped) return 'PC 수신 중단 · 태블릿 마이크 종료 확인 중';
  if (session.phase === 'stopped' && session.audioState === 'saved') return '녹음 종료 · PC에 원음 보관됨';
  if (session.phase === 'stopped' && session.audioState === 'empty') return '녹음 종료 · PC에서 받은 음성 없음';
  return phaseLabels[session.phase];
}
const clock = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

function useCaptionReadback(enabled, setMessage) {
  const active = useRef(null);
  const [speakingRow, setSpeakingRow] = useState(null);
  const stop = useCallback(() => {
    if (!active.current) return;
    active.current = null;
    globalThis.speechSynthesis.cancel();
    setSpeakingRow(null);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    globalThis.speechSynthesis?.getVoices();
    return stop;
  }, [enabled, stop]);

  function read(rowId, text) {
    if (!enabled || !text) return;
    const togglingOff = active.current?.rowId === rowId;
    stop();
    if (togglingOff) return;

    const synthesis = globalThis.speechSynthesis;
    const voice = synthesis?.getVoices().find(item => item.localService === true && /^ko(?:-|$)/i.test(item.lang));
    if (!voice || !globalThis.SpeechSynthesisUtterance) {
      setMessage('이 PC에서 사용할 수 있는 오프라인 한국어 음성을 찾지 못했습니다.');
      return;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    const pending = { rowId, utterance };
    const finish = failed => {
      if (active.current !== pending) return;
      active.current = null;
      setSpeakingRow(null);
      if (failed) setMessage('이 PC에서 자막을 읽지 못했습니다.');
    };
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.onend = () => finish(false);
    utterance.onerror = () => finish(true);
    active.current = pending;
    setSpeakingRow(rowId);
    setMessage('');
    try { synthesis.speak(utterance); }
    catch { finish(true); }
  }
  return { speakingRow, read, stop };
}

export function LiveCaptionPanel({ apiActor, historyVisits, customerId, visitId, onUse, onDraftChange, onReviewChange, recovery: savedReview, blocked = false,
  reviewStorage, onRetryReview, client = liveCaptionClient, openMicrophone = openPcCaptionMicrophone, dockHost = null,
  workspaceDock, visitLabel = null, receiptId = null, storeId, onManagementChange, microphonePreference = 'pc',
  recordingEnabled = true, transcriptionEnabled: requestedTranscription = !LOCAL_DISTRIBUTION, assistanceEnabled = false, onAssist, cueFocus }) {
  const recovery = LOCAL_DISTRIBUTION ? null : savedReview;
  const transcriptionEnabled = (!LOCAL_DISTRIBUTION || (PC_STT_PREVIEW && !!workspaceDock)) && requestedTranscription === true;
  const continuous = (STORE_DEVELOPMENT_DISTRIBUTION || PC_STT_PREVIEW) && !!workspaceDock;
  const [speakers, setSpeakers] = useState({});
  const reviewVersion = useRef(0);
  const [panelOpen, setPanelOpen] = useState(false);
  const open = workspaceDock?.visible ?? panelOpen;
  const [prepared, setPrepared] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [target, setTarget] = useState('');
  const [tabletReady, setTabletReady] = useState(null);
  const [recordingConsent, setRecordingConsent] = useState(false);
  const canUseApi=!!(LOCAL_DISTRIBUTION && !PC_STT_PREVIEW && pcKeyScope(apiActor) && workspaceDock);
  const [apiReady,setApiReady]=useState(false);
  useEffect(()=>{
    if(!open || !canUseApi)return;
    let live=true;
    pcKeyStatus(apiActor).then(rev=>{if(live)setApiReady(Boolean(rev));}).catch(()=>{if(live)setApiReady(false);});
    return ()=>{live=false;};
  },[open,canUseApi,apiActor?.authGrantId,apiActor?.storeId,apiActor?.id]);
  const [apiMode,setApiMode]=useState(false);
  const [apiConsent,setApiConsent]=useState(false);
  const [apiAdvice,setApiAdvice]=useState(true);
  const [apiReview,setApiReview]=useState('');
  const [historyOpen,setHistoryOpen]=useState(false);
  const [historyDirty,setHistoryDirty]=useState(false);
  const liveScope=useMemo(()=>({customerId,visitId,recordingId:'voice_recording_'+apiReview}),[customerId,visitId,apiReview]);
  const [dismiss,setDismiss]=useState(false);
  const apiPassword=useRef(null);
  const wantsApi=canUseApi && apiReady && apiMode;
  useEffect(()=>{
    if (!open || !canUseApi) {
      setApiMode(false);setApiConsent(false);
      if(apiPassword.current)apiPassword.current.value='';
    }
  },[open,canUseApi,apiActor?.authGrantId]);
  const trigger = useRef(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [session, setSession] = useState(() => recovery ? { id: recovery.recordingId, rows: recovery.lines, phase: 'stopped', restored: true } : null);
  const recording = !!session && session.phase !== 'stopped';
  // Keep the current recording and its review independent of next-start settings.
  const sessionTranscribes = PC_STT_PREVIEW ? session?.transcriptionEnabled === true
    : !LOCAL_DISTRIBUTION && session?.transcriptionEnabled !== false;
  const [finishReview, setFinishReview] = useState(false);
  // null locks new starts, false allows audio only, true also prepares local captions.
  const mode = recording ? sessionTranscribes : recordingEnabled ? transcriptionEnabled : null;
  const localMic = LOCAL_DISTRIBUTION && !PC_STT_PREVIEW;
  const preference = localMic ? microphonePreference : 'pc';
  const devices = mode !== null && prepared?.transcribe === mode &&
    (recording || preference === prepared.preference) ? prepared.devices : null;
  const isTablet = devices?.find(device => device.id === target)?.kind === 'tablet';
  const consentRequired = isTablet || LOCAL_DISTRIBUTION;
  const [recordingScope, setRecordingScope] = useState(() => recovery ? { customerId, visitId } : null);
  const [hidden, setHidden] = useState(false);
  const [edits, setEdits] = useState(() => Object.fromEntries((recovery?.lines ?? []).filter(row => row.edited).map(row => [row.id, row.text])));
  const [choices, setChoices] = useState(() => Object.fromEntries((recovery?.lines ?? []).map(row => [row.id, row.included])));
  const [focused, setFocused] = useState(null);
  const [inserted, setInserted] = useState(false);
  const [applying, setApplying] = useState(false);
  const [audioReviewId, setAudioReviewId] = useState(null);
  const applyingRef = useRef(false);
  const active = useRef(session);
  const mic = useRef(null);
  const playback = useRef(null);
  const intent = useRef(null);
  const mount = useRef(null);
  const cursor = useRef(0);

  const stopOriginalPlayback = useCallback(() => {
    const current = playback.current;
    if (!current) return;
    playback.current = null;
    void current.close().catch(() => {});
  }, []);

  useEffect(() => {
    const owned = new AbortController();
    mount.current = owned;
    return () => {
      owned.abort();
      stopOriginalPlayback();
      intent.current?.abort();
      if (mic.current) void mic.current();
      else if (active.current?.phase !== 'stopped' && active.current?.id) void client.desk({ action: 'end', id: active.current.id }).catch(() => {});
    };
  }, [client, stopOriginalPlayback]);

  // Saved transcripts and unaccepted edits have separate lifetimes.
  const reportDirty = PC_STT_PREVIEW ? sessionTranscribes
    : historyDirty || Boolean(apiReview) || !inserted && (Object.keys(edits).length > 0 || Object.keys(speakers).length > 0);
  useEffect(() => { onDraftChange?.(reportDirty); }, [onDraftChange, reportDirty]);
  useEffect(() => () => { onDraftChange?.(false); }, [onDraftChange]);

  function accept(update) {
    if (!update?.id || active.current?.id !== update.id) return;
    if (LOCAL_DISTRIBUTION && (!PC_STT_PREVIEW || active.current.transcriptionEnabled !== true)) {
      const status = audioStatus(update);
      active.current = status;
      setSession(prior => ({ ...prior, ...status }));
      return;
    }
    for (const row of update.rows ?? []) cursor.current = Math.max(cursor.current, row.id);
    active.current = PC_STT_PREVIEW ? { ...active.current, ...update } : update;
    setSession(prior => ({ ...prior, ...update,
      // Do not invalidate an open review on empty polls or changes to a partial.
      rows: update.rows?.length
        ? [...new Map([...(prior?.rows ?? []), ...update.rows].map(row => [row.id, row])).values()].sort((a,b) => a.id - b.id)
        : prior?.rows }));
  }

  useEffect(() => {
    const id = session?.id;
    if (!id || session.phase === 'stopped' && session.deviceStopped !== false && cursor.current >= (session.lastRowId ?? 0)) return;
    let disposed = false, reading = false;
    const check = async () => {
      if (disposed || reading) return;
      reading = true;
      try {
        const next = await client.desk({ action: 'read', id, since: cursor.current });
        if (disposed) return;
        accept(next);
        if (next.phase === 'stopped' && mic.current) { void mic.current(); mic.current = null; }
      } catch (error) { if (!disposed) setMessage(recordingError(error)); }
      finally { reading = false; }
    };
    const interval = setInterval(check, 350);
    void check();
    return () => { disposed = true; clearInterval(interval); };
  }, [session?.id, session?.phase, session?.lastRowId, session?.deviceStopped, client]);

  const tabletChecking = !!(isTablet && open && visitId && session?.phase !== 'offered' && session?.phase !== 'recording'
    && session?.phase !== 'stopping' && session?.deviceStopped !== false);
  useEffect(() => {
    setTabletReady(null);
    if (!tabletChecking) return;
    let disposed = false, inFlight = false;
    async function checkTablet() {
      if (disposed || inFlight) return;
      inFlight = true;
      try {
        const next = await client.desk({ action: 'tablet-status', customerId, visitId, targetDeviceId: target, ...(receiptId ? {receiptId} : {}) });
        if (!disposed) {
          setTabletReady(next.state);
          if (next.state !== 'ready') { setRecordingConsent(false); setApiConsent(false); }
        }
      } catch {
        if (!disposed) { setTabletReady('waiting'); setRecordingConsent(false); setApiConsent(false); }
      } finally { inFlight = false; }
    }
    void checkTablet();
    const timer = setInterval(checkTablet, 1200);
    return () => { disposed = true; clearInterval(timer); };
  }, [tabletChecking, client, customerId, visitId, target, receiptId]);

  useEffect(() => {
    if (!blocked || !active.current || active.current.phase === 'stopped') return;
    intent.current?.abort();
    if (mic.current) { void mic.current(); mic.current = null; }
    else void client.desk({ action: 'end', id: active.current.id }).catch(() => {});
  }, [blocked, client]);

  useEffect(() => {
    // An earlier readiness result, consent or pending open cannot authorize a different mode.
    if (!active.current || active.current.phase === 'stopped') {
      intent.current?.abort();
      setPrepared(null);
      setPreparing(false);
      setRecordingConsent(false);
      setMessage('');
    }
  }, [mode]);

  useEffect(() => {
    if (!open || mode === null || recording || busy || devices !== null) return;
    let disposed = false, retry;
    async function loadDevices() {
      try {
        const availability = await client.desk({ action: 'ready', ...(PC_STT_PREVIEW || !mode ? { transcriptionEnabled: mode } : {}) });
        if (disposed) return;
        if (PC_STT_PREVIEW && mode && availability.transcriptionEnabled !== true) {
          setPreparing(false);
          setMessage('이 PC에서 자막 모델을 준비할 수 없습니다. 설정에서 실시간 자막을 끄면 원음만 녹음할 수 있습니다.');
          return;
        }
        if (!mode && availability.transcriptionEnabled !== false) {
          setPreparing(false);
          setMessage('원음 전용 녹음을 확인하지 못했습니다. 매장 PC 연결을 다시 확인해 주세요.');
          return;
        }
        if (!availability.available) throw { code: 'LIVE_CAPTION_MODEL_REQUIRED' };
        if (mode && availability.preparing) {
          setPreparing(true);
          setMessage('');
          retry = setTimeout(loadDevices, 1000);
          return;
        }
        const result = await client.desk({ action: 'devices' });
        if (disposed) return;
        setPreparing(false);
        const availableDevices = PC_STT_PREVIEW && mode ? result.devices.filter(device => device.kind === 'pc') : LOCAL_DISTRIBUTION ? result.devices.filter(device => ['pc', 'tablet'].includes(device.kind)) : result.devices;
        setPrepared({ devices: availableDevices, transcribe: mode, preference });
        setRecordingConsent(false); setApiConsent(false); setApiMode(false); setTabletReady(null);
        setTarget(initialMicrophone(availableDevices, preference));
        setMessage('');
      } catch (error) {
        if (!disposed) { setPreparing(false); setMessage(recordingError(error)); }
      }
    }
    void loadDevices();
    return () => { disposed = true; clearTimeout(retry); };
  }, [client, devices, open, refresh, mode, recording, preference, busy]);

  function show() {
    if (workspaceDock) workspaceDock.open();
    else setPanelOpen(true);
  }

  async function claimPc(offer, controller) {
    const id = offer.captureId ?? offer.id;
    const claimed = await client.capture({ action: 'claim', id });
    if (controller.signal.aborted) { await client.capture({ action: 'release', id }); return; }
    // Read and archive use the original recording ID, including after a fresh microphone claim.
    accept({ ...claimed, id: offer.id });
    mic.current = await openMicrophone({ client, id, signal: controller.signal, onEnded: issue => {
      if (issue && issue.code !== 'LIVE_CAPTION_STOPPED' && !mount.current?.signal.aborted) setMessage(recordingError(issue));
      mic.current = null;
    } });
  }

  async function start() {
    const selected = devices?.find(device => device.id === target);
    if (!selected || !canStart || intent.current) return;
    setAudioReviewId(null);
    readback.stop();
    stopOriginalPlayback();
    const controller = new AbortController();
    intent.current = controller;
    setBusy(true); setMessage('');
    try {
      const request = { action: isTablet ? 'open-tablet' : 'open', customerId, visitId, targetDeviceId: selected.id,
        ...(PC_STT_PREVIEW || !transcriptionEnabled ? { transcriptionEnabled } : {}),
        ...(consentRequired ? { consentConfirmed: recordingConsent } : {}),
        ...(isTablet && receiptId ? { receiptId } : {}) };
      const password=apiPassword.current?.value;
      if(apiPassword.current)apiPassword.current.value='';
      const started = wantsApi ? await openPcApi(apiActor,password,client,request,apiAdvice,controller.signal) : await client.desk(request);
      if (controller.signal.aborted) { await client.desk({ action: 'end', id: started.id }); return; }
      if (LOCAL_DISTRIBUTION && started.transcriptionEnabled !== transcriptionEnabled) {
        await client.desk({ action: 'end', id: started.id });
        setMessage(PC_STT_PREVIEW && transcriptionEnabled ? '선택한 자막 모드로 녹음을 시작하지 못했습니다.' : '원음 전용 녹음을 확인하지 못했습니다. 매장 PC 연결을 다시 확인해 주세요.');
        return;
      }
      if(wantsApi){setApiReview(started.id);setDismiss(false);}
      setApiMode(false);setApiConsent(false);
      cursor.current = 0; active.current = audioStatus(started);
      setRecordingScope({ customerId, visitId });
      setSession({ transcriptionEnabled, ...active.current }); setEdits({}); setChoices({}); setSpeakers({}); setFocused(null); setInserted(false); setRecordingConsent(false);
      if (selected.kind === 'pc') await claimPc(started, controller);
    } catch (error) {
      if (wantsApi && !controller.signal.aborted && !active.current?.id) {
        setMessage(error?.message==='locked' ? '키를 열지 못했습니다. 설정에서 키를 저장했는지, 보관 비밀번호가 맞는지 확인하세요.'
          : '시작 상태를 확인해 주세요. 설정 → API 키에서 월 한도와 연결을 확인하세요.');
      } else if ((!LOCAL_DISTRIBUTION || PC_STT_PREVIEW) && !controller.signal.aborted && error?.code === 'LIVE_CAPTION_MODEL_STARTING') {
        setPrepared(null);
        setPreparing(true);
        setRecordingConsent(false);
        setMessage('자막 준비가 끝나면 녹음을 시작해 주세요.');
      } else if (!controller.signal.aborted) setMessage(recordingError(error));
    } finally {
      if (intent.current === controller) intent.current = null;
      if (!mount.current?.signal.aborted) setBusy(false);
    }
  }

  async function stop() {
    if (!active.current || active.current.phase === 'stopped') return;
    try {
      if (mic.current) { const close = mic.current; mic.current = null; await close(); }
      else await client.desk({ action: 'end', id: active.current.id });
    } catch (error) { setMessage(recordingError(error)); }
  }

  async function controlRecording(action) {
    if (busy || !active.current) return;
    const session = active.current;
    const pc = LOCAL_DISTRIBUTION && !session.tablet;
    const controller = new AbortController();
    if (pc) intent.current = controller;
    setBusy(true); setMessage('');
    try {
      const request = async () => {
        const update = await client.desk({ action, id: session.id });
        accept(update);
        return update;
      };
      if (pc && action === 'pause') {
        const close = mic.current;
        if (!close) return;
        mic.current = null;
        await close(request);
      } else {
        const update = await request();
        if (pc) {
          if (controller.signal.aborted || update.phase !== 'offered' || !update.captureId || update.captureId === session.id
              || update.transcriptionEnabled !== sessionTranscribes) {
            await client.desk({ action: 'end', id: session.id });
            return;
          }
          await claimPc(update, controller);
        }
      }
    }
    catch (error) { setMessage(recordingError(error)); }
    finally {
      if (intent.current === controller) intent.current = null;
      if (!mount.current?.signal.aborted) setBusy(false);
    }
  }

  function edit(row, text) { if (PC_STT_PREVIEW) choose(row, false); setEdits(prior => ({ ...prior, [row.id]: text })); }
  function choose(row, value) { setChoices(prior => ({ ...prior, [row.id]: value })); }
  function assignSpeaker(row, role) {
    if (!row.final || row.speaker === role || !Object.hasOwn(speakerLabels, role)) return;
    setSpeakers(prior => ({ ...prior, [row.id]: role }));
    choose(row, false);
  }

  const paused = session?.phase === 'paused';
  const capturing = session?.phase === 'recording' && (!session.tablet || session.sequence > 0);
  const canStart = recordingEnabled && !!devices && !preparing && !!target && !!visitId && !recording && !busy && !applying && !reportDirty
    && !blocked && session?.deviceStopped !== false && (!isTablet || tabletReady === 'ready')
    && (!consentRequired || recordingConsent) && (!apiMode || wantsApi && apiConsent);
  const finalRows = useMemo(() => (session?.rows ?? []).map((original,index,all) => {
    const row = PC_STT_PREVIEW ? visibleCaption(original,all[index-1]) : original;
    return Object.hasOwn(speakers, row.id) ? { ...row, speaker:speakers[row.id] } : row;
  }), [session?.rows, speakers]);
  const rows = finalRows.filter(row => !hidden || row.speaker !== 'staff');
  const partial = PC_STT_PREVIEW && session?.partial ? visibleCaption(session.partial) : session?.partial;
  const correctingIds = new Set();
  if (continuous) {
    for (const pending of session?.correcting ?? []) {
      if (finalRows.some(row => row.id === pending.id) || correctingIds.has(pending.id)) continue;
      correctingIds.add(pending.id);
      if (!hidden || pending.speaker === 'other') rows.push(PC_STT_PREVIEW ? visibleCaption(pending) : pending);
    }
  }
  if (partial && !correctingIds.has(partial.id) && !finalRows.some(row => row.id === partial.id) && (!hidden || partial.speaker === 'other')) rows.push(partial);
  const included = row => choices[row.id] ?? (!PC_STT_PREVIEW && row.speaker === 'other' && !row.needsReview);
  const reviewLine = row => ({ id: row.id, startMs: row.startMs, speaker: row.speaker,
    ...(PC_STT_PREVIEW ? { endMs: row.endMs, final: row.final === true, confirmed: !!included(row) } : {}),
    text: (edits[row.id] ?? row.text).trim(), included: included(row), edited: Object.hasOwn(edits, row.id), needsReview: row.needsReview === true });
  const approved = finalRows.map(reviewLine).filter(row => row.text && row.included);
  const sameVisit = recordingScope?.customerId === customerId && recordingScope?.visitId === visitId;
  // Only final, editable text reaches the local interview helper. No audio,
  // partials or transcripts are sent out of the current desktop workspace.
  useEffect(() => {
    if (!continuous || !onManagementChange) return;
    if (!sessionTranscribes || !sameVisit || !storeId || !session?.id || !visitId || !customerId) {
      onManagementChange(null);
      return;
    }
    onManagementChange({
      customerId, storeId, visitId, recordingId: session.id, phase: session.phase,
      lines: finalRows.filter(row => !PC_STT_PREVIEW || row.final === true && !row.calibration && (!row.held || Object.hasOwn(edits,row.id))).map(reviewLine).filter(row => row.text),
      revision: String(++reviewVersion.current),
    });
  }, [continuous, onManagementChange, sameVisit, storeId, visitId, customerId, session?.id,
    session?.phase, sessionTranscribes, finalRows, edits, choices]);
  useEffect(() => () => { if (continuous) onManagementChange?.(null); }, [continuous, onManagementChange]);
  const canResume = paused && sameVisit && (session.tablet ? tabletReady === 'ready' : LOCAL_DISTRIBUTION)
    && session.audioState !== 'retry' && !busy && !blocked;
  const canEnableAudio = !PC_STT_PREVIEW && sessionTranscribes && open && sameVisit && session?.phase === 'stopped'
    && session.deviceStopped !== false && !blocked && !applying && finalRows.some(row => row.final);
  const canPlayAudio = canEnableAudio && audioReviewId === session.id;
  const readback = useCaptionReadback(canPlayAudio, setMessage);
  useEffect(() => {
    if (!canEnableAudio) setAudioReviewId(null);
  }, [canEnableAudio]);
  useEffect(() => {
    if (canPlayAudio) return stopOriginalPlayback;
  }, [canPlayAudio, stopOriginalPlayback]);
  useEffect(() => {
    if (PC_STT_PREVIEW || !sessionTranscribes || !onReviewChange || !session?.id || !sameVisit || inserted
      || recording && !Object.keys(edits).length && !Object.keys(choices).length) return;
    const lines = finalRows.map(reviewLine);
    if (partial && !finalRows.some(row => row.id === partial.id) && Object.hasOwn(edits, partial.id)) {
      lines.push(reviewLine(partial));
    }
    onReviewChange(recordingScope, session.id, lines.filter(row => row.text));
  }, [session, sessionTranscribes, sameVisit, inserted, recording, edits, choices, onReviewChange]);

  async function useDraft() {
    if (!sameVisit || blocked || applyingRef.current) return;
    const text = approved.map(row => `[${speakerLabels[row.speaker]}] ${row.text}`).join('\n');
    if (!inserted && !text) return;
    applyingRef.current = true;
    setApplying(true); setMessage('');
    try {
      if (await onUse(inserted ? '' : text, recordingScope, session.id) === false) {
        setMessage('현재 방문의 차트에 자막을 넣지 못했습니다. 초안 상태를 확인해 주세요.');
        return;
      }
      setInserted(true);
      closePanel();
    } catch {
      setMessage('차트 초안을 보관하지 못했습니다. 자막을 확인한 뒤 다시 시도해 주세요.');
    } finally {
      applyingRef.current = false;
      if (!mount.current?.signal.aborted) setApplying(false);
    }
  }

  function closePanel() {
    setAudioReviewId(null);
    stopOriginalPlayback();
    readback.stop();
    setFocused(null);
    if (workspaceDock) workspaceDock.close();
    else setPanelOpen(false);
  }

  async function replay(row) {
    if (!canPlayAudio || session.audioState !== 'saved') return;
    readback.stop();
    stopOriginalPlayback();
    const audio = new AudioContext();
    playback.current = audio;
    try {
      await audio.resume();
      if (playback.current !== audio) return;
      const reply = await client.desk({ action: 'replay', id: session.id, lineId: row.id });
      if (playback.current !== audio || audio.state === 'closed') return;
      const pcm = Uint8Array.from(atob(reply.pcm), char => char.charCodeAt(0));
      if (reply.sampleRate !== 16000 || !pcm.length || pcm.length > 256000 || pcm.length % 2) throw new Error('Invalid audio clip');
      const bytes = new DataView(pcm.buffer);
      const buffer = audio.createBuffer(1, pcm.length / 2, reply.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = bytes.getInt16(i * 2, true) / 32768;
      const source = audio.createBufferSource(); source.buffer = buffer; source.connect(audio.destination);
      source.onended = () => { if (playback.current === audio) playback.current = null; void audio.close().catch(() => {}); };
      source.start();
    } catch (error) {
      if (playback.current === audio) { playback.current = null; setMessage('보관한 녹음 구간을 재생하지 못했습니다.'); }
      void audio.close().catch(() => {});
    }
  }

  const currentStatus = captionStatus(session);
  const showingHistory=historyOpen && canUseApi && !recording && !apiReview;
  const content = showingHistory ? <section className="live-caption-panel">
    <RecordingHistory key={JSON.stringify([customerId,visitId,apiActor.authGrantId])}
      actor={apiActor} visits={historyVisits} {...{customerId,visitId,client,apiReady,blocked,onUse}}
      onDirty={setHistoryDirty} onClose={()=>setHistoryOpen(false)} visible={open}/>
  </section> : <section className="live-caption-panel">
        {canUseApi && !recording && !apiReview && <button type="button" className="rh-entry"
          disabled={busy||blocked||session?.audioState==='retry'} onClick={()=>{
            setHistoryOpen(true);setApiMode(false);setApiConsent(false);setRecordingConsent(false);
          }}>이전 녹음 다시 보기</button>}
        {mode === null ? <p role="status">녹음을 껐습니다. 설정 → {LOCAL_DISTRIBUTION ? '녹음·보관' : '녹음·AI'}에서 켤 수 있어요.</p> : <>
        <div className="live-caption-controls">
          <label>마이크 입력 <select value={target} onChange={event => {
            setTabletReady(null); setRecordingConsent(false); setApiConsent(false); setApiMode(false); setTarget(event.target.value);
          }} disabled={recording || busy || !devices || session?.deviceStopped === false}>
            {!devices && <option value="">{preparing ? '자막 준비 중' : '기기 확인 중'}</option>}
            {devices && !target && <option disabled value="">마이크를 선택하세요</option>}
            {(devices ?? []).map(device => <option key={device.id} value={device.id}>{device.kind === 'pc' ? device.label : `${device.kind === 'tablet' ? '태블릿 마이크' : '휴대전화 마이크'} · ${device.label}`}</option>)}
          </select></label>
          {localMic && !recording && devices && <button type="button" disabled={busy || session?.deviceStopped === false}
            onClick={() => {
              setRecordingConsent(false); setApiConsent(false); setApiMode(false);
              setTabletReady(null); setTarget(''); setPrepared(null);
            }}>마이크 다시 찾기</button>}
        </div>
        {localMic && devices && !recording && !target && <p role="status" className="live-caption-local">{
          devices.filter(item => item.kind === 'tablet').length > 1
            ? '이번 상담에 사용하는 태블릿을 목록에서 선택하세요.'
            : '연결된 태블릿을 확인한 뒤 마이크 다시 찾기를 누르거나, 마이크를 직접 선택하세요.'
        }</p>}
        {localMic && isTablet && !recording && <p className="live-caption-local">태블릿에서 소리를 받아 이 PC에 저장합니다. PC 마이크는 켜지지 않습니다.</p>}
        {preparing && <p role="status">이 PC에서 자막을 준비하고 있습니다. 아직 녹음을 시작하지 않았습니다.</p>}
        {!devices && !preparing && message && <button type="button" onClick={() => {
          setMessage(''); setRefresh(value => value + 1);
        }}>기기 다시 확인</button>}
        {canUseApi && apiReady && !recording && !apiReview && visitId && devices?.length>0 &&
          <div className="pc-api-opt">
            <label><input type="checkbox" disabled={busy} checked={apiMode} onChange={event=>{setApiMode(event.target.checked);setApiConsent(false);}} /> 이번 녹음에 OpenAI 실시간 자막 사용</label>
            {apiMode && <>
              <label><input type="checkbox" disabled={busy} checked={apiAdvice} onChange={event=>{setApiAdvice(event.target.checked);setApiConsent(false);}} /> 추가 문진과 관리 방향 제안</label>
              <p>원음과 자막·제안을 PC의 이전 녹음에 보관합니다. 이 방문의 {apiAdvice?'음성과 확정 자막 일부를':'음성을'} OpenAI에 보냅니다. 월 한도에서 비용이 발생합니다. 설정 → API 키에서 먼저 준비하세요.</p>
              <label><input type="checkbox" disabled={busy} checked={apiConsent} onChange={event=>setApiConsent(event.target.checked)}/> 이번 상담의 외부 전송 동의와 비용을 확인했습니다.</label>
              <label>보관 비밀번호<input type="password" ref={apiPassword} autoComplete="new-password" disabled={busy} onKeyDown={e=>e.stopPropagation()} /></label>
            </>}
          </div>}
        {wantsApi || apiReview ? null : !mode ? <p className="live-caption-local">이 PC에 원음만 보관합니다.</p>
          : continuous ? <p className="live-caption-local">이 PC에서 녹음 · 자막 처리</p>
          : <p>매장 PC에서 원음을 보관하고 자동 자막을 만듭니다.</p>}
        {LOCAL_DISTRIBUTION && !isTablet && !recording && visitId && devices?.length > 0 &&
          <label className="live-caption-filter"><input type="checkbox" checked={recordingConsent} disabled={busy}
            onChange={event => setRecordingConsent(event.target.checked)} /> 이번 상담의 녹음 동의를 확인했습니다.</label>}
        {tabletChecking && <div className="live-caption-tablet">
          {visitLabel && <strong>{visitLabel}</strong>}
          <p role="status">{tabletReadyLabels[tabletReady] || '태블릿 상담 대기 확인 중'}</p>
          {!paused && <label className="live-caption-filter"><input type="checkbox" checked={recordingConsent} disabled={tabletReady !== 'ready' || busy}
            onChange={event => setRecordingConsent(event.target.checked)} /> 이번 상담의 녹음 동의를 확인했습니다.</label>}
        </div>}
        {!visitId && <p>녹음할 방문을 먼저 열어 주세요. 방문 이력이 비어 있으면 이번 방문을 먼저 저장해 주세요.</p>}
        {LOCAL_DISTRIBUTION && visitId && !recording && <p className="live-caption-local">2분간 소리가 계속 작으면 자동으로 일시정지합니다. 재개는 직접 눌러 주세요.</p>}
        {paused && session.silencePaused && <p role="alert">마이크가 꺼졌습니다. 상담이 끝났다면 녹음 종료를 눌러 주세요.</p>}
        <div className="live-caption-controls">
          {paused && <button type="button" className="dc-primary" disabled={!canResume}
            onClick={() => controlRecording('resume')}><Microphone size={17} aria-hidden="true" /> 녹음 재개</button>}
          {(session?.tablet || LOCAL_DISTRIBUTION) && capturing && <button type="button" disabled={busy || blocked}
            onClick={() => controlRecording('pause')}><Pause size={17} aria-hidden="true" /> 일시정지</button>}
          {recording
            ? <button type="button" disabled={session.phase === 'stopping' || busy} onClick={stop}><Stop size={17} aria-hidden="true" /> {session.phase === 'stopping' ? '종료 확인 중' : paused ? '녹음 종료' : '종료'}</button>
            : <button type="button" className="dc-primary" disabled={!canStart}
              onClick={start}><Microphone size={17} aria-hidden="true" /> {busy ? '준비 중…' : session?.phase === 'stopped' ? '새 녹음 시작' : '녹음 시작'}</button>}
        </div>
        {!apiReview && !PC_STT_PREVIEW && session?.phase === 'stopped' && reportDirty && <p>자막 수정을 차트 초안에 추가한 뒤 새 녹음을 시작할 수 있습니다.</p>}
        </>}
        <p role="status" className="live-caption-status">{message || currentStatus}</p>
        {!LOCAL_DISTRIBUTION && session?.phase === 'offered' && !session.tablet && <p>휴대전화에서 ‘PC 녹음 참여’를 열어 주세요.</p>}
        {sessionTranscribes && session?.phase === 'recording' && (!session.tablet || session.sequence > 0) && session.referenceStatus !== 'ready' &&
          <p>직원이 “{STAFF_CAPTION_REFERENCE}”이라고 한 번 말하고 잠시 멈춰 주세요. 기준을 잡을 때까지 발언은 화자 확인 필요로 표시됩니다.</p>}
        {apiReview && canUseApi && sameVisit && session?.id===apiReview && <>
          <PcApiReview key={apiReview} id={apiReview} client={client} stopped={session.phase==='stopped'}
            archive={{scope:liveScope}}
            onUse={(text,id)=>onUse(text,recordingScope,id)} blocked={blocked || session.audioState==='retry'}
            onDismiss={()=>setDismiss(true)} />
          {dismiss && <div className="pc-api-opt">
            <p>자막 검토를 닫을까요? 따로 저장하지 않은 수정 내용은 사라집니다. 원음과 보관된 자막, 이미 연 초안은 유지합니다.</p>
            <button type="button" onClick={()=>setDismiss(false)}>계속 검토</button>
            <button type="button" onClick={()=>{setApiReview('');setDismiss(false);}}>검토 종료 확인</button>
          </div>}
        </>}
        {session?.restored && <p>이 방문의 임시 자막을 복구했습니다. 보관된 원음은 녹음 보관함에서 확인할 수 있습니다.</p>}
        {!LOCAL_DISTRIBUTION && reviewStorage === 'unavailable' && <p role="alert">이 방문의 임시 자막을 불러오지 못했습니다. 현재 자막은 차트 초안에 넣어 보관할 수 있습니다.</p>}
        {!LOCAL_DISTRIBUTION && reviewStorage === 'failed' && <div role="alert">임시 자막을 기기에 보관하지 못했습니다. {onRetryReview &&
          <button type="button" onClick={() => { void onRetryReview().catch(() => {}); }}>임시 보관 다시 시도</button>}</div>}
        {sessionTranscribes && session?.engineError && <p role="alert">자동 자막 처리 중 문제가 생겼습니다. 보관 상태와 이미 표시된 자막을 확인해 주세요.</p>}
        {sessionTranscribes && continuous && capturing && <div className="live-caption-running">
          <span aria-hidden="true" />{session.engineError ? '자막 확인 필요' :
            partial?.text ? '받아쓰는 중' : correctingIds.size ? '앞 문장 확인 중' : '다음 말을 기다리는 중'}
          <small>{finalRows.length}개 발언</small>
        </div>}
        {session?.audioState === 'retry' && <div role="alert">원음 보관을 확인해야 합니다. {(session.phase === 'stopped' || paused) &&
          <button type="button" onClick={async () => {
            try { accept(await client.desk({ action: 'retry-audio', id: session.id })); }
            catch (error) { setMessage(recordingError(error)); }
          }}>원음 보관 다시 시도</button>}</div>}
        {PC_STT_PREVIEW && sessionTranscribes && sameVisit && <>
          {session.phase === 'stopped' && session.audioState !== 'retry' && cursor.current >= (session.lastRowId ?? 0) &&
            (finishReview ? <div className="live-caption-controls">
              <p>보관된 원음과 이미 만든 차트 초안은 유지됩니다. 이 창에서 검토하던 자막과 입력한 답변을 닫을까요?</p>
              <button type="button" onClick={() => setFinishReview(false)}>계속 검토</button>
              <button type="button" onClick={() => {
                active.current = null; cursor.current = 0; setSession(null); setRecordingScope(null);
                setFinishReview(false); setRecordingConsent(false); setEdits({}); setSpeakers({}); setChoices({});
              }}>검토 내용 닫기</button>
            </div> : <button type="button" onClick={() => setFinishReview(true)}>검토 마치고 새 녹음 준비</button>)}
          <Suspense fallback={<p>자막을 여는 중입니다.</p>}>
            <PcTranscriptReview key={session.id} cueFocus={cueFocus?.recordingId === session.id ? cueFocus : null} rows={finalRows} live={rows.filter(row => !row.final)}
              {...{edits, choices, edit, choose, assignSpeaker, blocked, assistanceEnabled, onAssist}} />
          </Suspense>
        </>}
        {!PC_STT_PREVIEW && session && sessionTranscribes && <>
          <label className="live-caption-filter"><input type="checkbox" checked={hidden} onChange={event => setHidden(event.target.checked)} /> 내 발언 숨기기</label>
          {canEnableAudio && <label className="live-caption-filter">
            <input type="checkbox" checked={canPlayAudio} onChange={event => {
              const enabled = event.target.checked;
              if (!enabled) {
                stopOriginalPlayback();
                readback.stop();
              }
              setAudioReviewId(enabled ? session.id : null);
            }} /> 이 창에서 소리 재생 허용
          </label>}
          {canPlayAudio && <p className="live-caption-pending">원음과 자막 읽기는 PC의 현재 출력 장치로 재생됩니다.</p>}
          {hidden && partial?.speaker === 'unknown' && <p className="live-caption-pending">발언을 받아쓰고 있습니다. 화자를 확인하면 표시합니다.</p>}
          {continuous ? <Suspense fallback={<p>자막 화면 준비 중…</p>}>
            <CaptionDictionary key={'dictionary-' + session.id} storeId={storeId} recordingId={session.id} rows={finalRows}
              hideStaff={hidden} edits={edits} disabled={blocked || busy || applying || inserted} onEdit={edit} />
            <ContinuousTranscript key={session.id} rows={rows} edits={edits} included={included} onInclude={choose}
              onEdit={edit} onSpeaker={assignSpeaker} locked={blocked || applying || inserted} recording={capturing}
              correctingIds={correctingIds} canPlayAudio={canPlayAudio} onStopAudio={stopOriginalPlayback}
              onReplay={session.audioState === 'saved' ? replay : undefined}
              readback={{...readback, read: (id, text) => { stopOriginalPlayback(); readback.read(id, text); }}} />
          </Suspense> : <div className="live-caption-lines" aria-label="상담 자막">
            {rows.map(row => <div className="live-caption-line" key={row.id}>
              <div className="live-caption-line-heading">
                <span>{row.final && canPlayAudio && session.audioState === 'saved' ? <button type="button"
                  aria-label={`${clock(row.startMs)} 녹음 다시 듣기`} onClick={() => replay(row)}><Play size={15} aria-hidden="true" /> {clock(row.startMs)}</button> : clock(row.startMs)} · {row.final ? speakerLabels[row.speaker] : '받아쓰는 중'}
                  {row.needsReview && <strong className="live-caption-review-flag" title="두 자막의 좌우, 부정 또는 숫자 표현이 다릅니다.">원음 확인</strong>}
                </span>
                {row.final && <label className="live-caption-filter">
                  <input type="checkbox" checked={included(row)} disabled={inserted || applying}
                    aria-label={`${clock(row.startMs)} ${speakerLabels[row.speaker]} 차트에 넣기`}
                    onChange={event => { const checked = event.target.checked; setChoices(prior => ({ ...prior, [row.id]: checked })); }} /> 차트에 넣기
                </label>}
              </div>
              <textarea rows={1} lang="ko" spellCheck={false} aria-label={`${clock(row.startMs)} ${speakerLabels[row.speaker]} 자막`}
                readOnly={inserted || applying}
                value={edits[row.id] ?? (!row.final && focused?.id === row.id ? focused.text : row.text)}
                onFocus={() => setFocused({ id: row.id, text: row.text })}
                onBlur={() => setFocused(current => current?.id === row.id ? null : current)} onChange={event => edit(row, event.target.value)} />
              {canPlayAudio && row.final && <button className="live-caption-readback" type="button"
                aria-label={`${clock(row.startMs)} ${readback.speakingRow === row.id ? '자막 읽기 중지' : '자막 읽기'}`}
                disabled={!reviewLine(row).text} onClick={() => {
                  stopOriginalPlayback();
                  readback.read(row.id, reviewLine(row).text);
                }}>{readback.speakingRow === row.id ? '읽기 중지' : '자막 읽기'}</button>}
            </div>)}
          </div>}
          {session.phase === 'stopped' && <div className="live-caption-actions">
            <span>{!sameVisit ? '자막을 넣으려면 녹음을 시작한 방문을 다시 열어 주세요.' : inserted ? '반영한 차트에서 이어서 고칠 수 있습니다.'
              : `${approved.length}줄 선택 · 숫자, 좌우, 부정 표현을 확인해 주세요.`}</span>
            <button type="button" className="dc-primary" disabled={(!inserted && !approved.length) || !sameVisit || blocked || applying}
              onClick={useDraft}>{applying ? '보관 중…' : inserted ? '반영한 차트 열기' : '차트 초안에 추가'}</button>
          </div>}
        </>}
      </section>;
  return <>
    <button type="button" className="live-caption-trigger" ref={trigger} disabled={blocked} onClick={show}
      aria-label={panelTitle} aria-expanded={dockHost ? open : undefined}
      title={currentStatus || triggerLabel} data-capturing={capturing ? 'true' : undefined}>
      <Microphone size={19} aria-hidden="true" /> <span>{paused && session.silencePaused ? '자동 일시정지' : !dockHost && capturing ? '녹음 중' : triggerLabel}</span>
    </button>
    {workspaceDock && !open && recording && session.phase !== 'stopping' &&
      <button className="live-caption-trigger" type="button" title="상담 녹음 종료" aria-label="상담 녹음 종료" onClick={stop}>
        <Stop size={19} aria-hidden="true" />
      </button>}
    {dockHost && workspaceDock ? (open || apiReview || showingHistory || (PC_STT_PREVIEW && sessionTranscribes)) && createPortal(content, dockHost) : dockHost ? (open || recording || session?.deviceStopped === false) && createPortal(<>
      <header className="live-caption-dock-header"><h2>{triggerLabel}</h2>
        <button type="button" onClick={() => { if (open) { closePanel(); trigger.current?.focus(); } else void show(); }}>
          {open ? '접기' : '펼치기'}
        </button>
      </header>
      {open ? content : <div className="live-caption-dock-summary"><p role="status">{currentStatus}</p>
        {recording && session.phase !== 'stopping' && <button type="button" onClick={stop}>녹음 종료</button>}
      </div>}
    </>, dockHost) : open && <ChartUtilityDialog title={panelTitle} onClose={closePanel}>{content}</ChartUtilityDialog>}
  </>;
}

export function LiveCaptionRemoteControl({ label = 'PC 녹음 참여', client = liveCaptionClient }) {
  const [open, setOpen] = useState(false);
  const [offer, setOffer] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => () => { void client.mobile({ action: 'release' }).catch(() => {}); }, [client]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false, inFlight = false;
    async function poll() {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const current = await client.mobile({ action: 'status' });
        if (cancelled) return;
        setStatus(current);
        if (!current.capturing && !current.closing) {
          const result = await client.mobile({ action: 'offer' });
          if (!cancelled) { setOffer(result.offer); setConnectionError(''); }
        }
      } catch (failure) {
        if (!cancelled) { setOffer(null); setConnectionError(liveCaptionError(failure)); }
      }
      finally { inFlight = false; }
    }
    void poll();
    const timer = setInterval(poll, 1200);
    return () => { cancelled = true; clearInterval(timer); };
  }, [client, open]);

  async function act(action) {
    setBusy(true); setError('');
    try { setStatus(await client.mobile(action === 'claim' ? { action, id: offer.id } : { action })); }
    catch (failure) { setError(liveCaptionError(failure)); }
    finally { setBusy(false); }
  }

  return <><button type="button" className="live-caption-trigger" onClick={() => { setError(''); setConnectionError(''); setOffer(null); setOpen(true); }}><Microphone size={19} aria-hidden="true" /> {label}</button>
    {open && <ChartUtilityDialog title="PC 녹음 참여" onClose={() => { void act('release'); setOpen(false); }}>
      <div className="live-caption-panel">
        <p role="status">{status?.capturing ? '이 기기에서 녹음 중입니다.' : status?.closing ? '이 기기의 녹음을 끝내는 중입니다.'
          : error || connectionError || (status?.interrupted ? '녹음이 중단됐습니다. 매장 PC에서 확인해 주세요.' : offer ? '이 기기로 녹음을 시작할 수 있습니다.' : '매장 PC에서 이 기기를 선택해 주세요.')}</p>
        {status?.capturing ? <button type="button" disabled={busy} onClick={() => act('release')}>녹음 종료</button>
          : <button type="button" className="dc-primary" disabled={busy || !offer || !!status?.closing} onClick={() => act('claim')}>이 기기에서 녹음 시작</button>}
      </div>
    </ChartUtilityDialog>}
  </>;
}
