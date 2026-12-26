export const SMARTPLACE_URL = 'https://new.smartplace.naver.com/';

export const hasNativeSmartPlace = () => Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__);

// The native command accepts no URL, account, customer or reservation input.
export async function openSmartPlaceInDefaultBrowser() {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke('desktop_open_smartplace');
    if (result?.state !== 'requested') throw new Error('Unconfirmed browser request');
  } catch {
    throw new Error('기본 브라우저에 열기를 요청하지 못했습니다. 공식 주소를 복사해 브라우저 주소창에 붙여 넣어 주세요.');
  }
}
