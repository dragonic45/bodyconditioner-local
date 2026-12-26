import { voiceProblemNumber } from "../voicePresentation.js";

const messages = {
  VOICE_NATIVE_REQUIRED: "설치된 앱에서 녹음·음성 보관함을 사용할 수 있습니다.",
  VOICE_ANDROID_REQUIRED: "녹음은 스마트폰·태블릿 앱에서 시작하고, PC에서는 수신한 음성을 확인합니다.",
  VOICE_PERMISSION_REQUIRED: "마이크 사용을 허용한 뒤 녹음을 시작해주세요.",
  VOICE_MICROPHONE_DENIED: "마이크 권한이 없습니다. 앱 권한에서 마이크를 허용해주세요.",
  VOICE_STORAGE_FAILED: "녹음 저장에 실패했습니다. 저장공간을 확인해주세요. 기존 녹음은 유지합니다.",
  VOICE_STORAGE_UNAVAILABLE: "녹음 보관함을 준비하지 못했습니다. 문진·차팅은 계속 사용할 수 있습니다. 잠시 후 다시 시도해주세요.",
  VOICE_REVISION_CONFLICT: "다른 기기에서 변경된 음성입니다. 새로고침 후 다시 확인해주세요.",
  VOICE_SCOPE_MISMATCH: "녹음한 방문과 반영 대상이 다릅니다. 원래 방문에서 확인해주세요.",
  VOICE_BIND_REQUIRED: "먼저 문진을 저장해 녹음을 고객 방문에 연결해주세요.",
  VOICE_PC_CONFIRMATION_PENDING: "관리기록은 기기에 저장됐습니다. PC 반영 확인까지 원음을 보관합니다.",
  VOICE_PLAYBACK_UNAVAILABLE: "이 기기에서 원음을 재생할 수 없습니다. PC 수신 상태를 확인해주세요.",
  VOICE_AUTH_REQUIRED: "직원 PIN으로 잠금을 해제한 뒤 다시 이용해주세요.",
  VOICE_SEGMENT_PROTECTED: "보호한 원음입니다. 보호를 해제한 뒤 삭제 여부를 다시 확인해주세요.",
  VOICE_DELETE_NOT_ALLOWED: "선택한 원음을 삭제할 수 없습니다. 보호 여부와 처리 상태, 삭제 권한을 확인해주세요. 원음은 유지됩니다.",
  VOICE_DELETE_PREVIEW_EXPIRED: "삭제 확인 시간이 지났습니다. 삭제 대상 확인부터 다시 진행해주세요.",
  VOICE_BIND_INTENT_NOT_FOUND: "저장된 문진의 연결 정보를 찾지 못했습니다. 원래 상담 문진을 저장해주세요. 다른 방문에 자동 연결하지 않습니다.",
  AUTHOR_AUTHORIZATION_REVIEW_REQUIRED: "녹음 작성 직원의 권한 확인이 필요합니다. 원음은 그대로 보관하며 관리자 확인 후 전송을 다시 시도해주세요.",
};

function voiceErrorText(error) {
  const code = String(error?.code ?? "").toUpperCase();
  if (messages[code]) return messages[code];
  if (/AUTH|UNAUTHORIZED|SESSION|LOGOUT/.test(code)) return messages.VOICE_AUTH_REQUIRED;
  if (/PERMISSION|MICROPHONE/.test(code)) return messages.VOICE_MICROPHONE_DENIED;
  if (/REVISION|CONFLICT/.test(code)) return messages.VOICE_REVISION_CONFLICT;
  if (/HUB_UNREACHABLE|NETWORK|TRANSPORT|OFFLINE|WIFI|TRANSFER_DEFERRED/.test(code)) return "PC 연결을 기다리고 있습니다. 기기에 저장한 음성은 유지됩니다.";
  return "음성 작업을 완료하지 못했습니다. 저장된 내용은 유지하며 다시 시도할 수 있습니다.";
}

export function voiceErrorMessage(error) {
  const code = String(error?.code ?? "").toUpperCase();
  if (["VOICE_NATIVE_REQUIRED", "VOICE_ANDROID_REQUIRED"].includes(code)) return voiceErrorText(error);
  return `${voiceErrorText(error)} (문제번호 ${voiceProblemNumber(code)})`;
}

function voiceError(error) {
  let value = error;
  if (typeof error === "string") {
    try { value = JSON.parse(error); } catch { value = { code: error }; }
  }
  const code = String(value?.code ?? "VOICE_REQUEST_FAILED").toUpperCase();
  return Object.assign(new Error(voiceErrorMessage({ code })), { code });
}

export function createVoiceClient(invoke) {
  const call = async (command, input = {}) => {
    if (typeof invoke !== "function") throw voiceError({ code: "VOICE_NATIVE_REQUIRED" });
    try { return await invoke(`voice_${command}`, { input }); }
    catch (error) { throw voiceError(error); }
  };
  return Object.freeze({
    status: () => call("status"),
    start: (scope) => call("start", { scope }),
    stop: (recordingId) => call("stop", { recordingId }),
    flush: (recordingId) => call("flush", { recordingId }),
    list: (input = {}) => call("list", input),
    sync: () => call("sync"),
    play: (segmentId) => call("play", { segmentId }),
    stopPlayback: () => call("stop_playback"),
    readChunk: (segmentId, index) => call("read_chunk", { segmentId, index }),
    update: (input) => call("update", input),
    bind: (intakeDraftId, scope) => call("bind", { intakeDraftId, customerId: scope.customerId, visitId: scope.visitId }),
    policy: (policy) => call("policy", policy ? { policy } : {}),
    deletePreview: (input) => call("delete_preview", input),
    deleteApply: (input) => call("delete_apply", input),
  });
}

async function nativeInvoke(command, args) {
  if (!globalThis.__TAURI_INTERNALS__ && !globalThis.__TAURI__) throw { code: "VOICE_NATIVE_REQUIRED" };
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke(command, args);
}

export const voiceClient = createVoiceClient(nativeInvoke);

// Windows receives only bounded PCM blocks through the authenticated bridge.
// No temporary plaintext file, data URL, arbitrary path or complete audio blob.
export function createVoicePlayback(client, makeContext = () => new (globalThis.AudioContext ?? globalThis.webkitAudioContext)()) {
  let generation = 0;
  let context = null;
  const sources = new Set();
  const stop = async () => {
    generation += 1;
    for (const source of sources) { try { source.stop(); } catch { /* Already ended. */ } }
    sources.clear();
    const previous = context;
    context = null;
    if (previous) await previous.close();
  };
  const play = async (segment) => {
    await stop();
    const run = generation;
    const audio = makeContext();
    context = audio;
    await audio.resume();
    let nextTime = audio.currentTime + 0.06;
    let offset = 0;
    try {
      for (let index = 0; offset < segment.byteLength; index += 1) {
        if (generation !== run) return;
        while (nextTime > audio.currentTime + 10) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (generation !== run) return;
        }
        const block = await client.readChunk(segment.segmentId, index);
        if (generation !== run) return;
        if (typeof block?.dataBase64 !== "string" || block.dataBase64.length > 349528
          || !/^[A-Za-z0-9+/]*={0,2}$/.test(block.dataBase64)
          || !Number.isSafeInteger(block.byteLength) || block.byteLength <= 0 || block.byteLength > 262144
          || block.index !== index || block.sampleRate !== segment.sampleRate || block.channels !== 1) {
          throw { code: "VOICE_PLAYBACK_UNAVAILABLE" };
        }
        const bytes = Uint8Array.from(atob(block.dataBase64), (character) => character.charCodeAt(0));
        if (block.index !== index || bytes.length === 0 || bytes.length > 262144 || bytes.length % 2
          || bytes.length !== block.byteLength || offset + bytes.length > segment.byteLength
          || ![16000, 44100, 48000].includes(segment.sampleRate) || segment.channels !== 1) {
          throw { code: "VOICE_PLAYBACK_UNAVAILABLE" };
        }
        const buffer = audio.createBuffer(1, bytes.length / 2, segment.sampleRate);
        const samples = buffer.getChannelData(0);
        const view = new DataView(bytes.buffer);
        for (let i = 0; i < samples.length; i += 1) samples[i] = view.getInt16(i * 2, true) / 32768;
        const source = audio.createBufferSource();
        source.buffer = buffer;
        source.connect(audio.destination);
        sources.add(source);
        source.onended = () => sources.delete(source);
        nextTime = Math.max(nextTime, audio.currentTime + 0.02);
        source.start(nextTime);
        nextTime += buffer.duration;
        offset += bytes.length;
      }
      while (generation === run && audio.currentTime < nextTime) await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
      if (generation === run) await stop();
    }
  };
  return { play, stop };
}
