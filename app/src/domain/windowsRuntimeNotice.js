// Read-only disclosure, not a licence acceptance or a claim that redistribution
// review is complete. Reviewed against Microsoft's Evergreen terms 2026-09-28.
export const WINDOWS_RUNTIME_TERMS = Object.freeze({
  capturedOn: "2026-09-29",
  file: "licenses/native/webview2-evergreen-terms-20260929.txt",
  assetPath: "third-party/webview2-evergreen-terms-20260929.txt",
  sha256: "d2a828775facd36d4ffd3792fb64f569907b00e0196c5ad9a5efcd4c7719ae01",
  sourceUrl: "https://developer.microsoft.com/en-us/microsoft-edge/webview2",
});

export const WINDOWS_RUNTIME_NOTICE = Object.freeze({
  title: "Windows 화면 실행환경 안내",
  sections: Object.freeze([
    Object.freeze({ title: "Microsoft Edge WebView2", text: "PC 앱의 화면은 Microsoft Edge WebView2 런타임을 사용합니다. 앱 버전과 실행환경 버전은 서로 다릅니다." }),
    Object.freeze({ title: "정보 처리·SmartScreen", text: "이 실행환경에는 Microsoft Defender SmartScreen이 포함됩니다. 사용자의 정보가 Microsoft의 개인정보처리방침과 Edge 개인정보 백서에 설명된 방식으로 수집되어 Microsoft로 전송될 수 있습니다." }),
    Object.freeze({ title: "실행환경 업데이트", text: "Evergreen 런타임은 앱 업데이트와 별도로 업데이트를 확인·설치할 수 있습니다. 이미 설치된 버전, Windows 관리 설정과 연결 상태에 따라 동작이 달라질 수 있습니다." }),
  ]),
  scope: "이 안내를 열어도 외부 접속·설치·동의 처리는 하지 않습니다. 본사 자료 전송이나 고객자료 제공에 대한 동의를 대신하지 않습니다.",
  sources: Object.freeze([
    Object.freeze({ id: "terms", title: "WebView2 이용·배포 조건", url: "https://developer.microsoft.com/en-us/microsoft-edge/webview2", help: "공식 페이지의 Evergreen Standalone Installer에서 약관을 확인할 수 있습니다." }),
    Object.freeze({ id: "privacy", title: "Microsoft 개인정보처리방침", url: "https://privacy.microsoft.com/privacystatement" }),
    Object.freeze({ id: "smartscreen", title: "SmartScreen 정보 처리", url: "https://learn.microsoft.com/en-us/microsoft-edge/privacy-whitepaper#smartscreen" }),
    Object.freeze({ id: "distribution", title: "WebView2 설치·업데이트 안내", url: "https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution" }),
  ]),
});

export function windowsRuntimeNoticePlainText() {
  const { title, sections, scope, sources } = WINDOWS_RUNTIME_NOTICE;
  return [title, ...sections.map(section => `${section.title}\n${section.text}`), scope,
    ...sources.map(source => `${source.title}\n${source.url}${source.help ? `\n${source.help}` : ""}`)].join("\n\n") + "\n";
}
