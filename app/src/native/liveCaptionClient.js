async function invokeCaption(input) {
  if (!globalThis.__TAURI_INTERNALS__ && !globalThis.__TAURI__) throw { code: 'LIVE_CAPTION_CONNECTION' };
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('hub_live_caption', { input });
}

export const liveCaptionClient = Object.freeze({
  desk: request => invokeCaption({ lane: 'desk', request }),
  capture: request => invokeCaption({ lane: 'capture', request }),
  mobile: request => invokeCaption(request),
});

export function liveCaptionError(error) {
  let code = error?.code ?? error?.name;
  if (typeof error === 'string') {
    try { code = JSON.parse(error).code; } catch { code = error; }
  }
  if (code === 'LIVE_CAPTION_TABLET_BUSY') return '태블릿 녹음이 완전히 종료된 뒤 다시 시도해 주세요.';
  if (code === 'LIVE_CAPTION_TABLET_NOT_READY') return '현재 방문의 설문과 태블릿 상담 대기 화면을 확인해 주세요.';
  if (code === 'LIVE_CAPTION_DEVICE_BUSY') return '이미 녹음에 선택된 기기가 있습니다. 기존 녹음을 먼저 끝내 주세요.';
  if (code === 'LIVE_CAPTION_AUDIO_PENDING') return '이전 녹음의 원음 보관을 먼저 다시 확인해 주세요.';
  if (code === 'LIVE_CAPTION_MODEL_STARTING') return '자막을 준비하고 있습니다. 준비가 끝나면 다시 시작해 주세요.';
  if (code === 'LIVE_CAPTION_MODEL_REQUIRED' || code === 'LIVE_CAPTION_ENGINE_FAILED') return '매장 PC의 로컬 자막 모델을 확인해 주세요.';
  if (code === 'LIVE_CAPTION_VISIT_REQUIRED') return '현재 고객의 방문을 먼저 저장해 주세요.';
  if (code === 'VOICE_FOREGROUND_REQUIRED') return '이 기기에서 앱을 화면에 열어 둔 상태로 다시 시도해 주세요.';
  if (code === 'NotAllowedError' || /MICROPHONE|Foreground/.test(code ?? '')) return '이 기기의 마이크 권한과 화면 상태를 확인해 주세요.';
  return '녹음 상태를 확인할 수 없습니다. 매장 PC와 연결을 확인해 주세요.';
}
