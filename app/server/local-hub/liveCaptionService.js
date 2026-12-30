import { createHash, randomUUID } from 'node:crypto';
import { LOCAL_RUNTIME, PC_STT_PREVIEW } from '../../src/domain/localRuntime.js';
export { createLiveCaptionEngine } from './recordingBackend.js';
import { AUDIO_MAX_CHUNK_BYTES } from './audioStore.js';

const leaseMs = 9000, offerMs = 120_000, reviewMs = 30 * 60_000;
const maxPcmBytes = 16_000 * 2;
// Count only new, accepted 16 kHz PCM. A network stall is never a quiet period.
// Short windows let even a brief word in a large packet restart the timer.
const quietLimit = 120 * 16_000;
function checkForSilence(session, buffer) {
  for (let i = 0; i < buffer.length; i += 2) {
    const sample = buffer.readInt16LE(i);
    session.windowPower += sample * sample;
    if (++session.windowSamples < 320) continue;
    session.quietSamples = session.windowPower < 320 * 120 ** 2 ? session.quietSamples + 320 : 0;
    session.windowPower = session.windowSamples = 0;
  }
  // Device packets need not end on a 20 ms boundary. Honour speech that
  // resumed in a partial trailing window before returning the stop request.
  if (session.quietSamples >= quietLimit && session.windowPower <= session.windowSamples * 120 ** 2) {
    session.silencePaused = true;
    session.pauseRequested = true;
    session.phase = 'stopping';
  }
}
// An encrypted five-minute flush can block the hub past the PC microphone's
// 16-frame backlog. Persist shorter segments without resetting either recognizer.
const segmentBytes = 300 * maxPcmBytes;
const captionSegmentBytes = 30 * maxPcmBytes;
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('base64url')}`;
const fail = (code, statusCode = 409) => { throw Object.assign(new Error(code), { code, statusCode }); };
const stamp = ms => new Date(ms).toISOString();
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value);

function requestParts(input, action, fields) {
  if (!input || input.action !== action || Object.keys(input).sort().join(',') !== ['action', ...fields].sort().join(',')) {
    fail('LIVE_CAPTION_INVALID', 400);
  }
}

// The PC chooses the mode once for the whole recording, including resumes.
// Check the request shape even when the packaged runtime forces audio-only.
function transcriptionOption(input, fields) {
  const specified = Object.hasOwn(input, 'transcriptionEnabled');
  requestParts(input, input.action, specified ? [...fields, 'transcriptionEnabled'] : fields);
  if (specified && typeof input.transcriptionEnabled !== 'boolean') fail('LIVE_CAPTION_INVALID', 400);
  return LOCAL_RUNTIME ? PC_STT_PREVIEW && specified && input.transcriptionEnabled : (!specified || input.transcriptionEnabled);
}

export function archiveLiveCaptionAudio(audioStore, session, final) {
  const pcm = Buffer.concat(session.pcm, session.pcmBytes);
  const recording = { ...session.recording, state: final ? (session.interrupted ? 'interrupted' : 'stopped') : 'recording',
    stoppedAt: final ? stamp(session.stoppedAt) : null };
  const startSample = session.archivedSamples;
  const endSample = startSample + pcm.length / 2;
  const segment = pcm.length ? {
    segmentId: `voice_segment_${session.id}_${session.segments.length}`, recordingId: recording.recordingId,
    sequence: session.segments.length, startSample, endSample, sampleRate: 16000, channels: 1, codec: 'pcm_s16le',
    startedAt: stamp(session.startedAt + Math.floor(startSample / 16)),
    endedAt: stamp(session.startedAt + Math.ceil(endSample / 16)),
    byteLength: pcm.length, contentHash: digest(pcm),
  } : session.segments.at(-1);
  if (!segment) return;
  const { uploadId, nextChunkIndex, chunkSize } = audioStore.begin({ recording, segment, chunkSize: AUDIO_MAX_CHUNK_BYTES });
  for (let i = nextChunkIndex, offset = i * chunkSize; offset < pcm.length; i++, offset += chunkSize) {
    const bytes = pcm.subarray(offset, offset + chunkSize);
    audioStore.putChunk({ uploadId, segmentId: segment.segmentId, chunkIndex: i, offset, byteLength: bytes.length,
      chunkHash: digest(bytes), dataBase64: bytes.toString('base64') });
  }
  audioStore.commit({ uploadId, segmentId: segment.segmentId, contentHash: segment.contentHash,
    byteLength: segment.byteLength, endSample: segment.endSample });
  if (pcm.length) {
    session.segments.push(segment); session.archivedSamples = endSample; session.pcm = []; session.pcmBytes = 0;
  }
}

function replayLine(audioStore, session, lineId) {
  const line = session.rows.find(row => row.id === lineId);
  if (!line || session.phase !== 'stopped' || session.audioState !== 'saved') fail('LIVE_CAPTION_AUDIO_UNAVAILABLE');
  const first = Math.max(0, (line.startMs - 150) * 16);
  const last = Math.min((line.endMs + 150) * 16, first + 8 * 16000);
  const snippets = [];
  for (const segment of session.segments) {
    const from = 2 * (Math.max(first, segment.startSample) - segment.startSample);
    const to = 2 * (Math.min(last, segment.endSample) - segment.startSample);
    for (let offset = from; offset < to;) {
      const index = Math.floor(offset / AUDIO_MAX_CHUNK_BYTES), chunkStart = index * AUDIO_MAX_CHUNK_BYTES;
      const chunk = Buffer.from(audioStore.readChunk({ segmentId: segment.segmentId, index }).dataBase64, 'base64');
      const end = Math.min(to, chunkStart + chunk.length);
      if (end <= offset) fail('LIVE_CAPTION_AUDIO_UNAVAILABLE');
      snippets.push(chunk.subarray(offset - chunkStart, end - chunkStart));
      offset = end;
    }
  }
  if (!snippets.length) fail('LIVE_CAPTION_AUDIO_UNAVAILABLE');
  return { sampleRate: 16_000, pcm: Buffer.concat(snippets).toString('base64') };
}

export function createLiveCaptionService({ engine, openAi = null, audioStore, realmId, now = Date.now, readTabletReceipt = () => null }) {
  // A stored preference, older client or injected engine cannot enable speech in a LAN package.
  engine = LOCAL_RUNTIME && !PC_STT_PREVIEW ? null : engine?.pipeline ?? engine;
  const streaming = typeof engine?.correct === 'function';
  let closed = false;
  let active = null;
  const reviews = new Map();
  const resumedCaptures = new Map();
  const tabletWaiting = new Map();
  const tabletCapturing = new Map();
  const retiredActivations = new Map();
  const receiptVisits = new Map();
  const tabletKey = (storeId, deviceId) => JSON.stringify([storeId, deviceId]);
  const activationKey = (key, activationId) => JSON.stringify([key, activationId]);

  function retireActivation(key, activationId) {
    retiredActivations.set(activationKey(key, activationId), now() + offerMs + leaseMs);
  }

  function waitingReceipt(wait) {
    return wait && now() < wait.expires && readTabletReceipt(wait);
  }

  function stopTabletOffer(wait) {
    if (active?.tablet === wait && active.phase === 'offered') expireOffer(active);
  }

  function expireOffer(session) {
    if (session.recording) {
      session.phase = 'paused';
      session.expires = session.pausedUntil;
    } else void finish(session, true);
  }

  function releaseTablet(session) {
    if (!session.tablet) return;
    session.deviceStopped = true;
    const key = tabletKey(session.storeId, session.targetDeviceId);
    if (tabletCapturing.get(key) === session) {
      tabletCapturing.delete(key);
      if (tabletWaiting.get(key) === session.tablet) session.tablet.expires = now() + leaseMs;
    }
  }

  function beforeTabletOfferRemoval(wait, key) {
    retireActivation(key, wait.activationId);
    tabletWaiting.delete(key);
    stopTabletOffer(wait);
  }

  function beforeTabletHandoff({ storeId, deviceId }) {
    const key = tabletKey(storeId, deviceId);
    if (tabletCapturing.has(key)) fail('LIVE_CAPTION_TABLET_BUSY');
    const wait = tabletWaiting.get(key);
    if (wait) beforeTabletOfferRemoval(wait, key);
    if (active && (active.phase === 'paused' || active.pauseWork) && active.storeId === storeId && active.targetDeviceId === deviceId) void finish(active, true);
  }

  function tabletStatus({ customerId, visitId, targetDeviceId, receiptId }, context) {
    const key = tabletKey(context.storeId, targetDeviceId);
    if (tabletCapturing.has(key)) return { state: 'busy' };
    const wait = tabletWaiting.get(key);
    const receipt = waitingReceipt(wait);
    if (!receipt) return { state: 'waiting' };
    if (receiptId && wait.receiptId !== receiptId) return { state: 'different-survey' };
    if (receipt.customerId !== customerId || (context.role !== 'director' && context.actorId !== receipt.actorId)) {
      return { state: 'survey' };
    }
    const binding = receiptVisits.get(tabletKey(context.storeId, wait.receiptId));
    if (binding && binding.visitId !== visitId) return { state: 'visit' };
    return { state: wait.microphoneReady ? 'ready' : 'permission' };
  }

  function validTabletStart(session) {
    const wait = session.tablet;
    const receipt = waitingReceipt(wait);
    return !!receipt && tabletWaiting.get(tabletKey(session.storeId, session.targetDeviceId)) === wait
      && wait.microphoneReady && receipt.customerId === session.scope.customerId;
  }

  // Correction is ordered but independent of capture and partial recognition.
  // A lost correction leaves a reviewable draft, never a fake confirmed fact.
  function fallback(session, provisional) {
    session.engineError = true;
    session.rows.push({ ...provisional, final: true, needsReview: true, refinementFailed: true });
  }

  async function correctPending(session) {
    while (!closed && active === session && session.correcting.size) {
      const entry = session.correcting.values().next().value;
      const { segment, provisional } = entry;
      const current = () => !closed && active === session && session.correcting.get(segment.id) === entry;
      try {
        const fixed = await engine.correct(session.id, segment);
        if (!current()) continue;
        if (fixed.row) {
          if (fixed.row.id !== segment.id || !fixed.row.final) throw new Error('LIVE_CAPTION_CORRECTION_ID');
          session.rows.push(fixed.row);
        } else if (fixed.referenceStatus !== 'ready') {
          throw new Error('LIVE_CAPTION_CORRECTION_MISSING');
        }
        if (fixed.referenceStatus) session.referenceStatus = fixed.referenceStatus;
      } catch {
        if (current()) fallback(session, provisional);
      } finally {
        if (current()) session.correcting.delete(segment.id);
      }
    }
    session.correctionWork = null;
  }

  function update(session, delta) {
    if (closed || active !== session) return;
    if (delta?.row) session.rows.push(delta.row);
    session.partial = delta?.partial ?? null;
    if (delta?.referenceStatus) session.referenceStatus = delta.referenceStatus;
    const segment = delta?.segment;
    if (!segment) return;
    // The input worker limits each segment to twelve seconds. Bound the queue
    // during cold start. Expire in order so a late reply cannot cross 'since'.
    if (session.correcting.size >= 24) {
      for (const entry of session.correcting.values()) fallback(session, entry.provisional);
      session.correcting.clear();
    }
    const { id, draft: text, startMs, endMs } = segment;
    const provisional = { id, text, startMs, endMs, speaker: 'unknown', final: false };
    session.lastSegment = id;
    session.correcting.set(id, { segment, provisional });
    session.correctionWork ??= Promise.resolve().then(() => correctPending(session));
  }

  function enqueue(session, buffer) {
    // Backpressure applies to the transcription copy only. The archive already
    // owns this PCM. On a gap, start a fresh listener at its true sample offset.
    if (session.queueSize >= 48 || session.queueBytes + buffer.length > 8 * maxPcmBytes) {
      session.engineError = true;
      session.gap = true;
      return;
    }
    const gap = session.gap;
    session.gap = false;
    const start = session.archivedSamples + (session.pcmBytes - buffer.length) / 2;
    session.queueSize++;
    session.queueBytes += buffer.length;
    const next = async () => {
      try {
        if (closed || active !== session) return;
        if (gap || session.resetNeeded) {
          session.resetNeeded = false;
          await engine.reset?.(session.id, start, session.lastSegment);
          if (closed || active !== session) return;
        }
        update(session, await engine.call('push', session.id, buffer));
      } catch {
        session.engineError = true;
        session.partial = null;
        session.resetNeeded = true;
      } finally {
        session.queueSize--;
        session.queueBytes -= buffer.length;
      }
    };
    session.frameWork = session.queueSize === 1 ? next() : session.frameWork.then(next);
  }

  async function drain(session, action) {
    if (!session.transcriptionEnabled) return;
    if (streaming ? session.queueSize : session.frameWork) await session.frameWork.catch(() => {});
    if (closed || active !== session) return;
    try { update(session, await engine.call(action, session.id)); }
    catch { session.engineError = true; session.partial = null; }
    // A pause can be resumed while the previous utterance is being corrected.
    if (action === 'finish') {
      if (session.correctionWork) await session.correctionWork;
      if (!closed && engine.release) {
        try { await engine.release(session.id); }
        catch { session.engineError = true; }
      }
    }
  }

  function archive(session, final) {
    try {
      archiveLiveCaptionAudio(audioStore, session, final);
      session.audioState = session.segments.length ? 'saved' : 'empty';
    } catch {
      session.audioState = 'retry';
      if (!final) session.phase = 'stopping';
    }
  }

  function settlePause(session) {
    if (session.pauseWork) return session.pauseWork;
    session.pauseWork = (async () => {
      archive(session, false);
      session.api?.pause();
      await drain(session, 'flush');
      if (closed) return;
      if (session.pauseRequested) {
        session.pauseRequested = false;
        session.phase = 'paused';
        session.pausedUntil = session.expires = now() + reviewMs;
      }
    })().finally(() => { session.pauseWork = null; });
    return session.pauseWork;
  }

  function saveReview(session) {
    if (!LOCAL_RUNTIME || !session.api?.closed || session.phase!=='stopped' || session.historySaved) return;
    try { audioStore.history?.saveLive(session); session.reviewSaveFailed=false; }
    catch { session.reviewSaveFailed=true; }
  }

  function finish(session, interrupted = false) {
    if (session.finishing) return session.finishing;
    session.interrupted = interrupted;
    session.pauseRequested = false;
    session.phase = 'stopping';
    session.finishing = (async () => {
      if (session.pauseWork) await session.pauseWork;
      if (closed) return status(session);
      session.stoppedAt = Math.max(now(), session.startedAt + Math.ceil((session.archivedSamples + session.pcmBytes / 2) / 16));
      archive(session, true);
      if (interrupted) session.api?.cancel();
      else session.api?.end();
      await drain(session, 'finish');
      session.phase = 'stopped';
      saveReview(session);
      if (active === session && session.audioState !== 'retry') active = null;
      return status(session);
    })();
    return session.finishing;
  }

  function sweep() {
    const time = now();
    if (active?.phase === 'offered' && (time >= active.expires || active.tablet && !validTabletStart(active))) expireOffer(active);
    if (active && !active.pauseWork && ['recording', 'stopping', 'paused'].includes(active.phase) && time >= active.expires) void finish(active, true);
    for (const [key, wait] of tabletWaiting) {
      if (time >= wait.expires) beforeTabletOfferRemoval(wait, key);
    }
    for (const [key, expires] of retiredActivations) if (time >= expires) retiredActivations.delete(key);
    for (const [key, binding] of receiptVisits) if (time >= binding.expires) receiptVisits.delete(key);
    for (const [key, session] of reviews) {
      if (!session.reviewSaveFailed) saveReview(session);
      if (session.phase === 'stopped' && session.audioState !== 'retry' && time - session.stoppedAt >= reviewMs) {
        session.api?.cancel();
        reviews.delete(key);
        resumedCaptures.delete(session.resumeCaptureId);
      }
    }
  }
  const timer = setInterval(sweep, 1000);
  timer.unref();

  const deviceStatus = session => ({ id: session.id, phase: session.phase, sequence: session.sequence, audioState: session.audioState });
  const status = session => ({ ...deviceStatus(session), transcriptionEnabled: session.transcriptionEnabled });
  const captureId = session => session.resumeCaptureId ?? session.id;
  const captureStatus = session => ({ ...deviceStatus(session), id: captureId(session), phase: session.phase === 'paused' ? 'stopped' : session.phase });
  function owned(session, context) {
    return session?.storeId === context.storeId && session.ownerId === context.actorId
      && session.ownerDeviceId === context.deviceId && session.generation === context.generation;
  }
  function captured(session, context) {
    return session?.storeId === context.storeId && session.targetDeviceId === context.deviceId;
  }
  const localPc = session => LOCAL_RUNTIME && !session.tablet && session.ownerDeviceId === session.targetDeviceId;
  function draft(session, since) {
    return { ...status(session), rows: session.rows.filter(row => row.id > since).slice(0, 50), lastRowId: session.rows.at(-1)?.id ?? 0, partial: session.partial,
      ...(streaming ? { correcting: Array.from(session.correcting.values(), entry => entry.provisional) } : {}),
      referenceStatus: session.referenceStatus, interrupted: session.interrupted === true, engineError: session.engineError === true,
      ...(LOCAL_RUNTIME ? { silencePaused: session.silencePaused, quietWarning: session.phase === 'recording' && session.quietSamples >= quietLimit - 15 * 16_000 } : {}),
      ...(localPc(session) && session.resumeCaptureId ? { captureId: captureId(session) } : {}),
      ...(session.tablet ? { tablet: true, deviceStopped: session.deviceStopped, pausing: session.pauseRequested === true } : {}) };
  }

  // The microphone has already been released. Return within the PC bridge
  // budget while the existing desktop poll observes the remaining corrections.
  async function waitForSettlement(session, work) {
    if (!streaming) return work;
    let timer;
    try {
      await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
      return status(session);
    } finally { clearTimeout(timer); }
  }

  async function desk(input, context) {
    if (closed && input?.action !== 'read') fail('LIVE_CAPTION_STOPPED');
    sweep();
    if (typeof input?.action==='string' && input.action.startsWith('history-')) {
      if (!LOCAL_RUNTIME || PC_STT_PREVIEW || !audioStore.history) fail('LIVE_CAPTION_FORBIDDEN',403);
      return audioStore.history.handle(input,context,openAi);
    }
    if (['api-status','api-budget','api-demo','api-demo-read','api-demo-stop'].includes(input?.action)) {
      if (!openAi || !LOCAL_RUNTIME || PC_STT_PREVIEW) fail('LIVE_CAPTION_FORBIDDEN', 403);
      return openAi.desk(input,context);
    }
    if (input?.action === 'ready') {
      const transcriptionEnabled = transcriptionOption(input, []);
      if (!transcriptionEnabled) {
        if (!active) engine?.suspend?.();
        return { available: true, transcriptionEnabled };
      }
      const result = { available: engine?.available() ?? false };
      if (Object.hasOwn(input, 'transcriptionEnabled')) result.transcriptionEnabled = true;
      if (result.available && streaming && engine.prepare?.() === true) result.preparing = true;
      return result;
    }
    if (input?.action === 'tablet-status') {
      const wantsReceipt = Object.hasOwn(input, 'receiptId');
      requestParts(input, 'tablet-status', ['customerId', 'visitId', 'targetDeviceId', ...(wantsReceipt ? ['receiptId'] : [])]);
      if (!id(input.customerId) || !id(input.visitId) || !id(input.targetDeviceId) || wantsReceipt && !id(input.receiptId)) fail('LIVE_CAPTION_INVALID', 400);
      return tabletStatus(input, context);
    }
    if (input?.action === 'open' || input?.action === 'open-tablet') {
      const tablet = input.action === 'open-tablet';
      const requiresConsent = LOCAL_RUNTIME || tablet;
      const useApi = Object.hasOwn(input, 'api');
      if (useApi && (!openAi || !LOCAL_RUNTIME || PC_STT_PREVIEW || input.transcriptionEnabled !== false)) fail('LIVE_CAPTION_FORBIDDEN', 403);
      const wantsReceipt = tablet && Object.hasOwn(input, 'receiptId');
      const transcriptionEnabled = transcriptionOption(input, ['customerId', 'visitId', 'targetDeviceId',
        ...(useApi ? ['api'] : []), ...(requiresConsent ? ['consentConfirmed'] : []), ...(wantsReceipt ? ['receiptId'] : [])]);
      if (!id(input.customerId) || !id(input.visitId) || !id(input.targetDeviceId)
        || requiresConsent && input.consentConfirmed !== true || wantsReceipt && !id(input.receiptId)) {
        fail('LIVE_CAPTION_INVALID', 400);
      }
      if (LOCAL_RUNTIME && transcriptionEnabled && (tablet || input.targetDeviceId !== context.deviceId)) fail('LIVE_CAPTION_FORBIDDEN', 403);
      if (transcriptionEnabled && !engine?.available()) fail('LIVE_CAPTION_MODEL_REQUIRED', 503);
      const key = tabletKey(context.storeId, input.targetDeviceId);
      if (tabletCapturing.size) fail('LIVE_CAPTION_TABLET_BUSY');
      if (tablet && tabletStatus(input, context).state !== 'ready') fail('LIVE_CAPTION_TABLET_NOT_READY');
      if (active?.audioState === 'retry' && active.phase === 'stopped') {
        archive(active, true);
        if (active.audioState === 'retry') fail('LIVE_CAPTION_AUDIO_PENDING');
        active = null;
      }
      if (active) fail('LIVE_CAPTION_DEVICE_BUSY');
      if (!transcriptionEnabled) engine?.suspend?.();
      const startedAt = now();
      const session = {
        id: randomUUID(), phase: 'preparing', storeId: context.storeId, ownerId: context.actorId,
        ownerDeviceId: context.deviceId, targetDeviceId: input.targetDeviceId, generation: context.generation,
        authorizationId: context.authorizationId, assertOwner: context.assertCurrent,
        scope: { kind: 'visit', customerId: input.customerId, visitId: input.visitId },
        startedAt, expires: startedAt + offerMs, sequence: 0, rows: [], partial: null,
        transcriptionEnabled, referenceStatus: transcriptionEnabled ? 'waiting' : 'disabled',
        queueSize: 0, queueBytes: 0, frameWork: null, lastSegment: 0, correcting: new Map(), correctionWork: null,
        pcm: [], pcmBytes: 0, archivedSamples: 0, segments: [], audioState: 'empty',
        quietSamples: 0, windowPower: 0, windowSamples: 0, silencePaused: false,
        tablet: tablet ? tabletWaiting.get(key) : null, deviceStopped: true,
      };
      active = session;
      try {
        if (useApi) session.api = openAi.start(input.api, context);
        if (transcriptionEnabled) await engine.call('open', session.id);
        if (closed || active !== session) fail('LIVE_CAPTION_INVALID', 400);
        context.assertCurrent?.();
        if (tablet && !validTabletStart(session)) fail('LIVE_CAPTION_TABLET_NOT_READY');
        if (session.tablet) {
          receiptVisits.set(tabletKey(context.storeId, session.tablet.receiptId), { visitId: input.visitId, expires: now() + reviewMs });
        }
        session.phase = 'offered'; session.expires = now() + (tablet ? leaseMs : offerMs);
        reviews.set(session.id, session);
        return draft(session, 0);
      } catch (error) {
        session.api?.cancel();
        if (active === session) active = null;
        if (transcriptionEnabled && !closed) void engine.call('forget', session.id).catch(() => {});
        throw error;
      }
    }
    const session = reviews.get(input?.id);
    if (!owned(session, context)) fail('LIVE_CAPTION_FORBIDDEN', 403);
    if (input.action === 'api-read' || input.action === 'api-stop') {
      if (!session.api || context.role!=='director' || !Number.isSafeInteger(input.since) || input.since<0) fail('LIVE_CAPTION_FORBIDDEN',403);
      const after = input.afterCheckpoint ?? 0;
      if (!Number.isSafeInteger(after) || after<0) fail('LIVE_CAPTION_INVALID',400);
      context.assertCurrent();
      if (input.action === 'api-stop') session.api.cancel();
      saveReview(session);
      return {...session.api.view(input.since,after),...(session.historySaved?{archived:true}:{}),
        ...(session.reviewSaveFailed?{archiveFailed:true}:{})};
    }
    if (input.action === 'read') {
      requestParts(input, 'read', ['id', 'since']);
      if (!Number.isSafeInteger(input.since) || input.since < 0) fail('LIVE_CAPTION_INVALID', 400);
      return draft(session, input.since);
    }
    if (input.action === 'retry-audio') {
      requestParts(input, 'retry-audio', ['id']);
      if (!['stopped', 'paused'].includes(session.phase) || session.audioState !== 'retry') fail('LIVE_CAPTION_INVALID', 400);
      const final = session.phase === 'stopped';
      archive(session, final);
      if (!final) session.phase = 'paused';
      if (final && active === session && session.audioState !== 'retry') active = null;
      return draft(session, session.rows.at(-1)?.id ?? 0);
    }
    if (input.action === 'pause') {
      requestParts(input, 'pause', ['id']);
      if (active !== session || (!session.tablet && !localPc(session)) || session.phase !== 'recording') fail('LIVE_CAPTION_INVALID', 400);
      context.assertCurrent?.();
      session.pauseRequested = true;
      session.phase = 'stopping';
      return draft(session, session.rows.at(-1)?.id ?? 0);
    }
    if (input.action === 'resume') {
      requestParts(input, 'resume', ['id']);
      if (active !== session || (!session.tablet && !localPc(session)) || session.phase !== 'paused' || !session.deviceStopped) fail('LIVE_CAPTION_INVALID', 400);
      if (session.audioState === 'retry') fail('LIVE_CAPTION_AUDIO_PENDING');
      const waiting = session.tablet && tabletWaiting.get(tabletKey(session.storeId, session.targetDeviceId));
      if (session.tablet && (!waiting || waiting.receiptId !== session.tablet.receiptId
        || tabletStatus({ ...session.scope, targetDeviceId: session.targetDeviceId }, context).state !== 'ready')) {
        fail('LIVE_CAPTION_TABLET_NOT_READY');
      }
      context.assertCurrent?.();
      resumedCaptures.delete(session.resumeCaptureId);
      // A resumed microphone gets a fresh stream ID. Review and archive retain the recording ID.
      session.resumeCaptureId = randomUUID();
      resumedCaptures.set(session.resumeCaptureId, session);
      session.tablet = waiting;
      session.sequence = 0;
      session.silencePaused = false;
      session.quietSamples = session.windowPower = session.windowSamples = 0;
      session.frameHash = null;
      session.phase = 'offered';
      session.expires = now() + leaseMs;
      return draft(session, session.rows.at(-1)?.id ?? 0);
    }
    if (input.action === 'replay') {
      requestParts(input, 'replay', ['id', 'lineId']);
      return replayLine(audioStore, session, input.lineId);
    }
    requestParts(input, 'end', ['id']);
    if (session.phase === 'offered' || session.phase === 'paused' || session.pauseWork) {
      return waitForSettlement(session, finish(session));
    }
    session.pauseRequested = false;
    if (session.phase === 'recording') session.phase = 'stopping';
    return status(session);
  }

  async function capture(input, context) {
    if (closed) fail('LIVE_CAPTION_STOPPED');
    sweep();
    if (input?.action === 'tablet-idle') {
      requestParts(input, 'tablet-idle', []);
      const ended = tabletCapturing.get(tabletKey(context.storeId, context.deviceId));
      if (ended?.phase === 'stopped') releaseTablet(ended);
      beforeTabletHandoff(context);
      return { offer: null };
    }
    if (input?.action === 'tablet-wait' || input?.action === 'tablet-leave') {
      const key = tabletKey(context.storeId, context.deviceId);
      const previous = tabletWaiting.get(key);
      if (input.action === 'tablet-leave') {
        requestParts(input, 'tablet-leave', ['activationId']);
        if (!id(input.activationId)) fail('LIVE_CAPTION_INVALID', 400);
        retireActivation(key, input.activationId);
        if (previous?.activationId === input.activationId) beforeTabletOfferRemoval(previous, key);
        const claim = tabletCapturing.get(key);
        if (claim?.tablet.activationId === input.activationId) {
          releaseTablet(claim);
          if (claim.phase !== 'stopped') await waitForSettlement(claim, finish(claim, true));
        }
        return { offer: null };
      }
      requestParts(input, 'tablet-wait', ['receiptId', 'activationId', 'microphoneReady']);
      if (!id(input.receiptId) || !id(input.activationId) || typeof input.microphoneReady !== 'boolean') fail('LIVE_CAPTION_INVALID', 400);
      const candidate = { storeId: context.storeId, deviceId: context.deviceId, receiptId: input.receiptId, activationId: input.activationId };
      if (retiredActivations.has(activationKey(key, input.activationId)) || !readTabletReceipt(candidate)) {
        fail('LIVE_CAPTION_TABLET_NOT_READY');
      }
      // Native only announces waiting when its recorder has released. A
      // signed fresh activation can confirm a teardown whose reply was lost.
      const ended = tabletCapturing.get(key);
      if (ended?.phase === 'stopped' && ended.tablet.activationId !== input.activationId) releaseTablet(ended);
      const same = previous?.activationId === input.activationId && previous.receiptId === input.receiptId;
      if (!same && previous) beforeTabletOfferRemoval(previous, key);
      const wait = same ? previous : candidate;
      wait.expires = now() + leaseMs;
      wait.microphoneReady = input.microphoneReady;
      tabletWaiting.set(key, wait);
      const offer = active?.tablet === wait && active.phase === 'offered' && wait.microphoneReady ? active : null;
      offer?.assertOwner?.();
      return { offer: offer ? captureStatus(offer) : null };
    }
    if (input?.action === 'offer') {
      requestParts(input, 'offer', []);
      const offer = captured(active, context) && active.phase === 'offered' && !active.tablet ? active : null;
      offer?.assertOwner?.();
      return { offer: offer ? captureStatus(offer) : null };
    }
    const session = reviews.get(input?.id) ?? resumedCaptures.get(input?.id);
    if (!captured(session, context)) fail('LIVE_CAPTION_FORBIDDEN', 403);
    if (input.id !== captureId(session)) return { ...captureStatus(session), id: input.id, phase: 'stopped' };
    if (input.action === 'claim' || input.action === 'tablet-claim') {
      const tablet = input.action === 'tablet-claim';
      requestParts(input, input.action, tablet ? ['id', 'activationId'] : ['id']);
      if (active !== session || session.phase !== 'offered') fail('LIVE_CAPTION_DEVICE_BUSY');
      if (tablet !== !!session.tablet || tablet && (input.activationId !== session.tablet.activationId || !validTabletStart(session))) {
        fail('LIVE_CAPTION_TABLET_NOT_READY');
      }
      session.assertOwner?.();
      if (!session.recording) {
        session.startedAt = now();
        session.recording = { recordingId: `voice_recording_${session.id}`, realmId, storeId: session.storeId,
          deviceId: session.ownerDeviceId, actorId: session.ownerId, offlineAuthorizationId: session.authorizationId,
          scope: session.scope, startedAt: stamp(session.startedAt), retentionPolicy: audioStore.policy(session.storeId) };
      }
      if (tablet) {
        session.deviceStopped = false;
        tabletCapturing.set(tabletKey(session.storeId, session.targetDeviceId), session);
      }
      session.phase = 'recording'; session.expires = now() + (session.ownerDeviceId === session.targetDeviceId ? 30_000 : leaseMs);
      return captureStatus(session);
    }
    if (input.action === 'release') {
      requestParts(input, 'release', ['id']);
      releaseTablet(session);
      if (session.phase === 'stopped' || session.phase === 'paused') return captureStatus(session);
      if (active !== session || !['recording', 'stopping'].includes(session.phase)) fail('LIVE_CAPTION_INVALID', 400);
      const settled = session.pauseRequested || session.pauseWork ? settlePause(session) : finish(session);
      await waitForSettlement(session, settled);
      return captureStatus(session);
    }
    if (input.action === 'heartbeat') {
      requestParts(input, 'heartbeat', ['id']);
      if (active === session && session.phase === 'recording' && session.sequence === 0) {
        session.assertOwner?.();
        if (session.tablet && !validTabletStart(session)) {
          session.phase = 'stopping';
          return captureStatus(session);
        }
        session.expires = now() + leaseMs;
      }
      return captureStatus(session);
    }
    requestParts(input, 'frame', ['id', 'sequence', 'pcm']);
    if (active !== session || session.phase !== 'recording') return captureStatus(session);
    try { session.assertOwner?.(); }
    catch { session.phase = 'stopping'; return captureStatus(session); }
    if (typeof input.pcm !== 'string' || input.pcm.length > Math.ceil(maxPcmBytes / 3) * 4
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.pcm)) fail('LIVE_CAPTION_INVALID', 400);
    const buffer = Buffer.from(input.pcm, 'base64');
    if (!buffer.length || buffer.length > maxPcmBytes || buffer.length % 2 || buffer.toString('base64') !== input.pcm
      || !Number.isSafeInteger(input.sequence)) fail('LIVE_CAPTION_INVALID', 400);
    const hash = digest(buffer);
    if (input.sequence === session.sequence && hash === session.frameHash) {
      if (!streaming) await session.frameWork?.catch(() => {});
      return captureStatus(session);
    }
    if (input.sequence !== session.sequence + 1 || !streaming && session.frameWork) fail('LIVE_CAPTION_SEQUENCE');
    const archiveLimit = PC_STT_PREVIEW && session.transcriptionEnabled ? captionSegmentBytes : segmentBytes;
    if (session.pcmBytes + buffer.length > archiveLimit) archive(session, false);
    if (session.phase !== 'recording') return captureStatus(session);
    session.pcm.push(buffer); session.pcmBytes += buffer.length;
    session.sequence = input.sequence; session.frameHash = hash; session.expires = now() + leaseMs;
    if (session.tablet && tabletWaiting.get(tabletKey(session.storeId, session.targetDeviceId)) === session.tablet) {
      session.tablet.expires = session.expires;
    }
    session.api?.push(buffer);
    if (LOCAL_RUNTIME && (session.tablet || localPc(session))) checkForSilence(session, buffer);
    if (!session.transcriptionEnabled) return captureStatus(session);
    if (streaming) enqueue(session, buffer);
    else {
      session.frameWork = engine.call('push', session.id, buffer).then(delta => update(session, delta));
      try { await session.frameWork; }
      catch { session.engineError = true; session.phase = 'stopping'; }
      finally { session.frameWork = null; }
    }
    return captureStatus(session);
  }

  // A field login must never cancel, take over or re-arm a consultation.
  function staffFieldIdle({storeId, deviceId}) {
    const key = tabletKey(storeId, deviceId);
    return !closed && !tabletCapturing.has(key) && !tabletWaiting.has(key)
      && !(active && active.storeId === storeId && active.targetDeviceId === deviceId);
  }
  return { desk, capture, beforeTabletHandoff, staffFieldIdle, close() {
    closed = true;
    clearInterval(timer);
    if (active?.recording && active.stoppedAt == null) {
      active.interrupted = true;
      active.stoppedAt = Math.max(now(), active.startedAt + Math.ceil((active.archivedSamples + active.pcmBytes / 2) / 16));
      archive(active, true);
    }
    else if (active?.audioState === 'retry') archive(active, true);
    for (const review of reviews.values()) {
      review.api?.cancel();
      if (review.stoppedAt!=null) { review.phase='stopped'; saveReview(review); }
    }
    audioStore.history?.close();
    openAi?.close();
    active?.correcting.clear();
    engine?.close();
  } };
}
