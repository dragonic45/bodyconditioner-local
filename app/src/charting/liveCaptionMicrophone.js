// Keep the packaged worklet on the WebView's own origin for its script policy.
import workletUrl from './liveCaptionWorklet.js?url&no-inline';

function toPcm(samples) {
  const bytes = new DataView(new ArrayBuffer(samples.length * 2));
  for (let i = 0; i < samples.length; i++) bytes.setInt16(i * 2, samples[i], true);
  return btoa(String.fromCharCode(...new Uint8Array(bytes.buffer)));
}

export async function openPcCaptionMicrophone({ client, id, onEnded, signal }) {
  let media, context, node, source, muted, watchdog, heartbeat, stopping, flushReply;
  let sent = 0, inFlight = 0;
  let recentReply = performance.now();
  let sendFailure = false;
  let capturing = false;
  let queue = Promise.resolve();

  function closeInput() {
    for (const track of media?.getTracks() ?? []) track.stop();
    source?.disconnect(); node?.disconnect(); muted?.disconnect();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  }

  function stop(error = null, beforeRelease) {
    return stopping ??= (async () => {
      clearInterval(watchdog);
      clearInterval(heartbeat);
      signal?.removeEventListener('abort', abort);
      if (!error && node) await new Promise(resolve => {
        const timer = setTimeout(resolve, 250);
        flushReply = () => { clearTimeout(timer); resolve(); };
        node.port.postMessage('finish');
      });
      closeInput();
      if (!error) await Promise.race([queue, new Promise(resolve => setTimeout(resolve, 3500))]);
      let issue = error;
      // Pause only after the last microphone frame, before the hub settles the stream.
      if (!issue && beforeRelease) {
        try { await beforeRelease(); }
        catch (failure) { issue = failure; }
      }
      try { await client.capture({ action: 'release', id }); }
      catch (failure) { issue ??= failure; }
      onEnded?.(issue);
    })();
  }
  const abort = () => { void stop({ code: 'LIVE_CAPTION_CONNECTION' }); };
  let checking = false;
  async function checkCapture() {
    const response = await client.capture({ action: 'heartbeat', id });
    if (response.phase !== 'recording') throw { code: 'LIVE_CAPTION_STOPPED' };
  }

  try {
    signal?.throwIfAborted();
    await checkCapture();
    heartbeat = setInterval(() => {
      if (checking) return;
      checking = true;
      void checkCapture().catch(() => { void stop({ code: 'LIVE_CAPTION_CONNECTION' }); }).finally(() => { checking = false; });
    }, 2000);
    media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false });
    for (const track of media.getAudioTracks()) track.enabled = false;
    signal?.throwIfAborted();
    if (stopping) throw { code: 'LIVE_CAPTION_STOPPED' };
    await checkCapture();
    context = new AudioContext({ sampleRate: 16_000 });
    await context.audioWorklet.addModule(workletUrl);
    signal?.throwIfAborted();
    if (context.sampleRate !== 16_000) throw { code: 'LIVE_CAPTION_MICROPHONE_UNAVAILABLE' };
    node = new AudioWorkletNode(context, 'live-caption-pcm', { channelCount: 1, channelCountMode: 'explicit' });
    source = context.createMediaStreamSource(media);
    muted = context.createGain(); muted.gain.value = 0;
    node.port.onmessage = ({ data }) => {
      if (data.finished) { flushReply?.(); return; }
      if (!data.samples || !capturing || sendFailure) return;
      if (inFlight >= 16) { sendFailure = true; void stop({ code: 'LIVE_CAPTION_CONNECTION' }); return; }
      const frame = { action: 'frame', id, sequence: ++sent, pcm: toPcm(data.samples) };
      inFlight++;
      queue = queue.then(async () => {
        if (sendFailure) return;
        const reply = await client.capture(frame);
        if (reply.phase !== 'recording') { sendFailure = true; void stop({ code: 'LIVE_CAPTION_STOPPED' }); return; }
        if (reply.sequence !== frame.sequence) throw { code: 'LIVE_CAPTION_CONNECTION' };
        recentReply = performance.now();
      }).catch(error => { sendFailure = true; void stop(error); }).finally(() => { inFlight--; });
    };
    source.connect(node).connect(muted).connect(context.destination);
    await context.resume();
    signal?.throwIfAborted();
    if (stopping) throw { code: 'LIVE_CAPTION_STOPPED' };
    await checkCapture();
    signal?.throwIfAborted();
    if (stopping) throw { code: 'LIVE_CAPTION_STOPPED' };
    clearInterval(heartbeat);
    capturing = true;
    for (const track of media.getAudioTracks()) track.enabled = true;
    recentReply = performance.now();
    signal?.addEventListener('abort', abort, { once: true });
    watchdog = setInterval(() => {
      if (performance.now() - recentReply >= 6000) {
        sendFailure = true; void stop({ code: 'LIVE_CAPTION_CONNECTION' });
      }
    }, 400);
    return beforeRelease => stop(null, beforeRelease);
  } catch (error) {
    clearInterval(heartbeat);
    closeInput();
    await client.capture({ action: 'release', id }).catch(() => {});
    throw error;
  }
}
