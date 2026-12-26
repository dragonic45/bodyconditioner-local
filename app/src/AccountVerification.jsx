import { useEffect, useRef } from 'react';
import { verificationStep } from './domain/accountJourney.js';

const messages = Object.freeze({
  checking: '같은 요청의 발송과 확인 결과를 조회해 주세요. 새 메일을 보내지 않습니다.',
  sending: '메일을 보내고 있습니다. 발송 접수가 확인되면 번호 입력란이 열립니다.',
  failed: '메일 발송을 확인하지 못했습니다. 이 요청의 번호는 사용할 수 없습니다.',
  exhausted: '입력 횟수를 모두 사용했습니다. 이 번호는 더 쓸 수 없습니다.',
  superseded: '다른 요청으로 교체된 번호입니다. 이전 메일의 번호는 더 쓸 수 없습니다.',
  expired: '번호의 유효시간이 지났습니다.',
  cancelled: '중단된 인증입니다. 현재 로그인 상태를 확인해 주세요.',
  verified: '번호를 확인했습니다. 다음 단계로 넘어갔는지 확인해 주세요.',
  consumed: '이미 사용한 번호입니다. 같은 요청의 처리 결과를 확인해 주세요.',
  unknown: '유효한 번호인지 확인되지 않았습니다. 발송 상태를 다시 확인해 주세요.',
});

export function AccountVerification({ id, view, step, disabled, busy, needsStatus, code, setCode, run, error }) {
  const input = useRef(null);
  const heading = useRef(null);
  const focused = useRef(null);
  const { state, address, expiresAt, signup, retrySeconds, canEnter, canReplace, offerReplacement } = step;
  const operationId = view.verification?.operationId;
  const scope = signup ? '새 매장 등록용' : '소속 확인용';
  useEffect(() => {
    if (disabled || busy || focused.current?.state === state && focused.current?.operationId === operationId) return;
    const next = canEnter ? input.current : heading.current;
    if (next) { next.focus(); focused.current = { state, operationId }; }
  }, [state, operationId, busy, disabled, canEnter]);
  // Re-evaluate at the instant of dispatch, including form.requestSubmit and
  // a sleeping PC resumed between two ticks of the countdown.
  const allowed = () => !disabled && !busy && !needsStatus && verificationStep(view, Date.now());
  return <section className="social-login-email account-mail" data-mail-state={state} aria-labelledby={id + '-mail-purpose'}>
    <h3 ref={heading} tabIndex={-1} id={id + '-mail-purpose'}>{scope} 번호</h3>
    {address && <p className="account-mail-address"><bdi>{address}</bdi>
      {canEnter && <span>한국 시간 <time dateTime={new Date(expiresAt).toISOString()}>
        {new Date(expiresAt).toLocaleTimeString('ko-KR', { timeZone:'Asia/Seoul', hour:'2-digit', minute:'2-digit', second:'2-digit' })}
      </time>까지</span>}
    </p>}
    <p id={id + '-mail-explanation'} role="status">{canEnter
      ? signup ? '같은 이메일로 받은 새 번호를 입력하세요. 처음 받은 번호는 사용할 수 없습니다.'
        : '메일 서비스가 요청을 접수했습니다. 소속을 확인할 번호를 입력하세요.'
      : messages[state]}</p>
    {error && <p className="social-login-error" role="alert">{error}</p>}
    {canEnter && <form onSubmit={event => {
      event.preventDefault();
      if (allowed()?.canEnter && /^\d{6}$/.test(code)) void run(signup ? 'confirmSignup' : 'confirmEmailLink', { code });
    }}>
      <label htmlFor={id + '-code'}>이메일의 6자리 인증번호</label>
      <input id={id + '-code'} ref={input} type="text" inputMode="numeric" autoComplete="one-time-code"
        aria-describedby={id + '-mail-purpose ' + id + '-mail-explanation'} maxLength={6} pattern="[0-9]{6}"
        value={code} disabled={disabled || busy} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
      <button type="submit" className="social-login-primary" disabled={disabled || busy || !/^\d{6}$/.test(code)}>인증번호 확인</button>
    </form>}
    {offerReplacement && <button type="button" className="account-mail-resend" disabled={disabled || busy || !canReplace}
      onClick={() => {
        if (allowed()?.canReplace) void run(signup ? 'resendSignup' : 'resendEmailLink', { emailOperationId: operationId });
      }}>{retrySeconds > 0 ? '인증메일 다시 받기 · ' + retrySeconds + '초 후' : '인증메일 다시 받기'}</button>}
    {offerReplacement && !canEnter && <p className="social-login-help">다시 받기를 누르면 같은 주소로 새 번호를 요청합니다.</p>}
    {canEnter && <details className="account-mail-help">
      <summary>메일이 안 왔어요</summary>
      <p>위 주소와 스팸함을 확인해 주세요. 메일 제목은 ‘[바디컨디셔너] {signup ? '간편로그인 새 계정 가입' : '기존 계정 간편로그인 연결'} 인증번호’입니다.</p>
      <p>메일 발송 상태를 확인해도 메일은 다시 오지 않습니다. 다시 받기를 누르면 이전 번호는 사용할 수 없습니다.</p>
      <p>주소를 잘못 입력했다면 현재 인증을 취소하고 같은 계정으로 로그인해 다시 입력하세요.</p>
    </details>}
  </section>;
}
