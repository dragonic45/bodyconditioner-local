import { ANDROID_RUNTIME_NOTICE as notice } from "./domain/androidRuntimeNotice.js";

export function AndroidRuntimeNotice() {
  return <section className="windows-runtime-notice" aria-label={notice.title}>
    <h3>{notice.title}</h3>
    {notice.sections.map(item => <p key={item.title}><strong>{item.title}</strong> {item.text}</p>)}
    <details><summary>Google 공식 안내 주소</summary>
      <p>주소를 길게 누르거나 선택해 복사한 뒤 사용하시는 웹브라우저에서 열어 주세요.</p>
      {notice.sources.map(item => <label className="android-notice-source" key={item.url}>{item.title}
        <input readOnly value={item.url} onFocus={event => event.currentTarget.select()} /></label>)}
    </details>
    <p className="third-party-notices-scope">{notice.scope}</p>
  </section>;
}
