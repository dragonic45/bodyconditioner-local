// One controller for the main native WebView. It survives route changes and
// StrictMode effect replay. No durable state or identifiers cross the bridge.
const errors = {
  UPDATE_BUSY: '설치 요청을 취소했거나 다른 작업이 진행 중입니다. 필요할 때 다시 확인하세요.',
  UPDATE_OFFLINE: '업데이트 서버에 연결할 수 없습니다. 인터넷 연결 후 다시 확인하세요.',
  UPDATE_CHANGED: '배포 버전이 바뀌었습니다. 새 버전을 다시 확인하세요.',
  UPDATE_SPACE: '설치 파일을 받을 저장 공간이 부족합니다.',
  UPDATE_DOWNLOAD_FAILED: '다운로드를 마치지 못했습니다. 네트워크와 저장 공간을 확인하세요.',
  UPDATE_INSTALL_FAILED: '설치 화면을 열지 못했습니다. 진행 중인 작업을 마치고 다시 확인하세요.',
  UPDATE_INVALID: '공식 배포 정보나 파일을 확인할 수 없어 업데이트를 중단했습니다.',
};
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
function compare(a, b) {
  const right = b.split('.');
  for (const [i, value] of a.split('.').entries()) {
    const difference = Number(value) - Number(right[i]);
    if (difference) return difference;
  }
  return 0;
}

function verifiedResult(action, result, old) {
  const { platform, current, version, bytes, state } = result ?? {};
  if (!['windows', 'android'].includes(platform) ||
      ![current, version].every(s => typeof s === 'string' && versionPattern.test(s)) ||
      !Number.isSafeInteger(bytes) || bytes <= 0) return false;
  const newer = compare(version, current) > 0;
  if (action === 'check') return state === (newer ? 'available' : 'current');
  if (!newer || platform !== old.platform || current !== old.current ||
      version !== old.version || bytes !== old.bytes) return false;
  return action === 'download' ? state === 'ready'
    : state === 'installing' || (state === 'permission' && platform === 'android');
}

export function createReleaseController(invoke) {
  const listeners = new Set();
  let snapshot = { state: 'idle' }, started = false;
  const publish = value => {
    snapshot = Object.freeze(value);
    listeners.forEach(listener => listener());
  };
  async function run(action) {
    const old = snapshot;
    if (old.pending || !['check', 'download', 'install'].includes(action)) return;
    if (action === 'download' && old.state !== 'available') return;
    if (action === 'install' && !['ready', 'permission'].includes(old.state)) return;
    publish({ ...old, pending: action });
    try {
      const result = await invoke('local_release_update', { action, version: action === 'check' ? '' : old.version });
      if (!verifiedResult(action, result, old)) throw new Error('invalid');
      const { platform, current, version, bytes, state } = result;
      publish({ platform, current, version, bytes, state });
    } catch (error) {
      const code = typeof error === 'string' ? error : error?.code;
      publish({ state: 'error', message: Object.hasOwn(errors, code) ? errors[code] : errors.UPDATE_INVALID });
    }
  }
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    get: () => snapshot,
    start() { if (!started) { started = true; return run('check'); } },
    run,
  };
}
