import { useRef, useState } from 'react';
import { ArrowSquareOut, X } from '@phosphor-icons/react';
import { SMARTPLACE_URL, hasNativeSmartPlace, openSmartPlaceInDefaultBrowser } from '../native/smartPlaceClient.js';

export function SmartPlaceShortcut() {
  const [state, setState] = useState(''), [copyState, setCopyState] = useState('');
  const pending = useRef(false), trigger = useRef(null);
  const native = hasNativeSmartPlace();
  const close = () => { setState(''); setCopyState(''); trigger.current?.focus(); };
  const openNative = async () => {
    if (pending.current) return;
    pending.current = true; setState('requesting'); setCopyState('');
    try { await openSmartPlaceInDefaultBrowser(); setState('requested'); }
    catch { setState('failed'); }
    finally { pending.current = false; }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(SMARTPLACE_URL); setCopyState('공식 주소를 복사했습니다.'); }
    catch { setCopyState('복사하지 못했습니다. 아래 주소를 선택해 직접 복사해 주세요.'); }
  };
  const content = <><ArrowSquareOut aria-hidden="true" />{state === 'requesting' ? '브라우저 여는 중…' : '네이버 예약 관리'}</>;
  const title = '기본 브라우저에서 스마트플레이스를 엽니다. 업체 선택과 예약 관리는 네이버에서 진행합니다.';
  return <div className="appointment-smartplace" onKeyDown={event => { if (event.key === 'Escape' && state && state !== 'requesting') { event.stopPropagation(); close(); } }}>
    {native ? <button ref={trigger} type="button" className="secondary-button" title={title} disabled={state === 'requesting'} onClick={openNative}>{content}</button>
      : <a ref={trigger} className="secondary-button" href={SMARTPLACE_URL} target="_blank" rel="noopener noreferrer" title={title}
        onClick={() => { setState('requested'); setCopyState(''); }}>{content}</a>}
    {state && state !== 'requesting' && <div className="appointment-smartplace-feedback">
      <button type="button" className="appointment-smartplace-close" aria-label="네이버 예약 안내 닫기" onClick={close}><X /></button>
      <p role={state === 'failed' ? 'alert' : 'status'}>{state === 'failed' ? '기본 브라우저를 열지 못했습니다.' : '브라우저에 열기를 요청했습니다. 열린 화면에서 업체를 선택해 주세요.'}</p>
      <p>작성 중인 예약은 유지됩니다. 네이버 예약은 이 달력에 자동 반영되지 않습니다.</p>
      <details open={state === 'failed'}><summary>브라우저가 열리지 않을 때</summary>
        <p>공식 주소를 복사해 브라우저 주소창에 붙여 넣어 주세요.</p>
        <input aria-label="스마트플레이스 공식 주소" readOnly value={SMARTPLACE_URL} onFocus={event => event.currentTarget.select()} />
        <button type="button" className="secondary-button" onClick={copy}>공식 주소 복사</button>
        {copyState && <p role="status">{copyState}</p>}
      </details>
    </div>}
  </div>;
}
