import { useEffect, useSyncExternalStore } from "react";
import { version } from "../package.json";
import { appVersionLabel, createAppVersionStore } from "./appVersion.js";
import { ThirdPartyNotices } from "./ThirdPartyNotices.jsx";
import { PROGRAM_CREATION_NOTICE } from "./domain/programCreationNotice.js";
import "./appVersion.css";

const store = createAppVersionStore({
  native: Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__), buildVersion: version,
  invoke: async (command) => (await import("@tauri-apps/api/core")).invoke(command),
});

export function useAppVersion() {
  const value = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => { void store.load(); }, []);
  return value;
}

export function AppVersionBadge() {
  const info = useAppVersion();
  return <small className="app-version-badge" aria-label={`앱 버전: ${appVersionLabel(info)}`}>{appVersionLabel(info)}</small>;
}

export function AppVersionDetails() {
  const info = useAppVersion();
  let loginTiming, localTiming, chartTiming;
  try {
    loginTiming = sessionStorage.getItem("bc-pc-login-work-ms");
    localTiming = sessionStorage.getItem("bc-pc-local-work-ms");
    const savedChartTiming = JSON.parse(sessionStorage.getItem("bc-chart-last-save-timing") ?? "null");
    if (savedChartTiming?.schema === 1 && ["saved", "failed", "unchanged", "interrupted"].includes(savedChartTiming.state)
      && ["recordCount", "preparationMs", "commitMs", "totalMs"].every(key => Number.isSafeInteger(savedChartTiming[key]) && savedChartTiming[key] >= 0)) chartTiming = savedChartTiming;
  } catch { /* Timing is available only for the current window. */ }
  return <section className="settings-card app-version-details" aria-label="앱 정보">
    <h2>앱 정보</h2><p><strong>이 기기</strong> <span>{appVersionLabel(info)}</span></p>
    {info.versionCode && <small>설치 식별번호 {info.versionCode}</small>}
    {loginTiming !== null && loginTiming !== undefined && <p>간편로그인 서버 응답부터 업무 화면까지 {Number(loginTiming).toLocaleString("ko-KR")}ms</p>}
    {localTiming !== null && localTiming !== undefined && <p>이 PC 업무 로그인부터 업무 화면까지 {Number(localTiming).toLocaleString("ko-KR")}ms</p>}
    {chartTiming && <p>마지막 차트 저장 처리 {chartTiming.totalMs.toLocaleString("ko-KR")}ms · {chartTiming.state === "saved" ? `${chartTiming.recordCount}건 저장` : chartTiming.state === "unchanged" ? "변경 없음" : "저장 결과 확인 필요"}<br /><small>준비 {chartTiming.preparationMs.toLocaleString("ko-KR")}ms · 기록 확정·새로고침 {chartTiming.commitMs.toLocaleString("ko-KR")}ms. 화면 그리기 시간은 포함하지 않습니다.</small></p>}
    {info.source === "unavailable" && <button type="button" className="secondary-button" onClick={() => store.load({ retry: true })}>버전 다시 확인</button>}
    {info.source === "web_build" && <small>설치된 PC·휴대폰 앱의 버전과는 다릅니다.</small>}
    <details className="program-creation-notice">
      <summary>{PROGRAM_CREATION_NOTICE.title}</summary>
      <p><strong>제작·운영: {PROGRAM_CREATION_NOTICE.publisher}</strong><br />{PROGRAM_CREATION_NOTICE.copyright}</p>
      {PROGRAM_CREATION_NOTICE.paragraphs.map(text => <p key={text}>{text}</p>)}
    </details>
    <ThirdPartyNotices platform={info.platform} />
  </section>;
}
