// Read-only disclosure of the already-used scanner, not an acceptance record.
export const ANDROID_RUNTIME_NOTICE = Object.freeze({
  title: "Android QR 읽기·실행환경 안내",
  sections: Object.freeze([
    { title: "QR 읽기", text: "이 앱은 Google 코드 스캐너를 사용합니다. 공식 안내에 따르면 이미지 처리는 기기 안에서 이루어지고 스캔 결과가 앱으로 돌아옵니다. Google은 스캔 이미지와 결과를 저장하지 않는다고 설명합니다." },
    { title: "실행환경·지표", text: "스캐너 실행 모듈은 Google Play 서비스가 별도로 내려받거나 갱신할 수 있습니다. Google의 안내에는 기기·앱 정보, 성능·사용 지표 등이 진단과 사용 분석을 위해 전송될 수 있다고 되어 있습니다. 기기 내 이미지 처리와 모든 외부 통신이 없다는 뜻은 다릅니다." },
    { title: "조건과 고지의 구분", text: "Google 제공 SDK의 이용 조건과 그 안에 포함된 오픈소스 고지는 서로 다릅니다. 아래에 오픈소스 원문이 있다는 이유만으로 Google SDK 전체가 같은 조건인 것은 아닙니다." },
  ]),
  sources: Object.freeze([
    { title: "Google 코드 스캐너", url: "https://developers.google.com/ml-kit/vision/barcode-scanning/code-scanner" },
    { title: "ML Kit 이용 조건·정보 처리", url: "https://developers.google.com/ml-kit/terms" },
    { title: "Google의 Android 데이터 공개 안내", url: "https://developers.google.com/ml-kit/android-data-disclosure" },
    { title: "Android SDK 이용 조건", url: "https://developer.android.com/studio/terms" },
  ]),
  scope: "이 안내는 기존 구성요소 설명입니다. 열어도 외부 접속·설치·약관 동의·추가 자료 전송을 실행하지 않으며, 고객자료나 본사 전송에 대한 동의를 대신하지 않습니다.",
});

export function androidRuntimeNoticePlainText() {
  const { title, sections, sources, scope } = ANDROID_RUNTIME_NOTICE;
  return [title, ...sections.map(item => `${item.title}\n${item.text}`),
    ...sources.map(item => `${item.title}\n${item.url}`), scope].join("\n\n") + "\n";
}
