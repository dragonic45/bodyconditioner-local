import { LocalReleaseProvider } from './LocalRelease.jsx';
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.jsx";
import "@fontsource/noto-sans-kr/400.css";
import "@fontsource/noto-sans-kr/500.css";
import "@fontsource/noto-sans-kr/600.css";
import "@fontsource/noto-sans-kr/700.css";
import "./styles.css";
import "./foldable.css";
import { registerServiceWorker } from "./registerServiceWorker.js";
import { LOCAL_DISTRIBUTION } from './domain/appEdition.js';
import { getWorkWindowContext, initializeWorkWindowContext } from "./desktopWorkWindow.js";
import { DeviceAccountHost } from './DeviceAccountEntry.jsx';
import { ActiveStorageBootGate } from './ActiveStoragePanel.jsx';
import { initializeShopPrivacy } from './shopPrivacy.js';

const root = createRoot(document.getElementById("root"));
Promise.all([initializeWorkWindowContext(), initializeShopPrivacy()]).then(() => {
  const checkUpdates = LOCAL_DISTRIBUTION && !getWorkWindowContext().secondary &&
    !!globalThis.__TAURI_INTERNALS__?.invoke;
  const content = <ActiveStorageBootGate>{LOCAL_DISTRIBUTION ? <DeviceAccountHost><App /></DeviceAccountHost> : <App />}</ActiveStorageBootGate>;
  root.render(
  <React.StrictMode>
    {checkUpdates ? <LocalReleaseProvider>{content}</LocalReleaseProvider> : content}
  </React.StrictMode>,
);

window.requestAnimationFrame(() => {
  window.requestAnimationFrame(() => {
    window.dispatchEvent(new CustomEvent("bodyconditioner:app-ready"));
  });
});

registerServiceWorker({
  onError: (error) => console.warn("오프라인 앱 준비에 실패했습니다.", error),
});
}).catch(() => {
  root.render(<main className="workspace-page"><h1>업무 창을 준비하지 못했습니다.</h1><p>기존 기록은 유지됩니다. 다시 시도해 주세요. 계속되면 문제번호 924를 알려주세요.</p><button type="button" onClick={() => location.reload()}>다시 시도</button></main>);
});
