import { useState } from "react";
import { WINDOWS_RUNTIME_NOTICE, WINDOWS_RUNTIME_TERMS } from "./domain/windowsRuntimeNotice.js";

export function WindowsRuntimeNotice() {
  const [message, setMessage] = useState("");
  const [terms, setTerms] = useState(null), [termsError, setTermsError] = useState(false);
  const loadTerms = async () => {
    if (terms !== null) return;
    setTermsError(false);
    try {
      const module = await import("../licenses/native/webview2-evergreen-terms-20260929.txt?raw");
      setTerms(module.default);
    } catch { setTermsError(true); }
  };
  const copy = async source => {
    try {
      await navigator.clipboard.writeText(source.url);
      setMessage(`${source.title} 주소를 복사했습니다.`);
    } catch {
      setMessage("주소를 자동으로 복사하지 못했습니다. 아래 주소를 선택해 직접 복사해 주세요.");
    }
  };
  return <section className="windows-runtime-notice" aria-label={WINDOWS_RUNTIME_NOTICE.title}>
    <h3>{WINDOWS_RUNTIME_NOTICE.title}</h3>
    {WINDOWS_RUNTIME_NOTICE.sections.map(section => <p key={section.title}><strong>{section.title}</strong> {section.text}</p>)}
    <details onToggle={event => { if (event.currentTarget.open) void loadTerms(); }}>
      <summary>앱에 보관된 Microsoft 이용·배포 조건</summary>
      <p>{WINDOWS_RUNTIME_TERMS.capturedOn} 공식 화면에서 확인한 원문입니다. 인터넷 연결 없이 읽을 수 있으며, 열어 보는 것만으로 앱에서 동의 절차를 처리하지 않습니다. 최신 조건은 아래 공식 주소에서 확인해 주세요.</p>
      {terms !== null ? <pre className="windows-runtime-terms">{terms}</pre>
        : termsError ? <div role="alert"><p>보관된 원문을 열지 못했습니다.</p><button type="button" onClick={loadTerms}>다시 열기</button></div>
          : <p role="status">보관된 원문을 여는 중입니다.</p>}
    </details>
    <details>
      <summary>Microsoft 공식 원문 주소</summary>
      <p>주소를 복사해 사용하시는 웹브라우저에서 열어 주세요.</p>
      {WINDOWS_RUNTIME_NOTICE.sources.map(source => <div className="windows-runtime-source" key={source.id}>
        <label htmlFor={`windows-runtime-source-${source.id}`}>{source.title}</label>
        <div><input id={`windows-runtime-source-${source.id}`} readOnly value={source.url} onFocus={event => event.currentTarget.select()} />
          <button type="button" onClick={() => copy(source)} aria-label={`${source.title} 주소 복사`}>주소 복사</button></div>
        {source.help && <small>{source.help}</small>}
      </div>)}
      <p role="status">{message}</p>
    </details>
    <p className="third-party-notices-scope">{WINDOWS_RUNTIME_NOTICE.scope}</p>
  </section>;
}
