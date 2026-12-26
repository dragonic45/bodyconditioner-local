import { useEffect, useRef, useState } from 'react';
import { directoryLogin } from './domain/headquartersDirectory.js';

export function CentralAccountLogin({ scopes, disabled, scopeKey, onLogin }) {
  const [selected, setSelected] = useState('0'), [loginName, setLoginName] = useState(''), [password, setPassword] = useState('');
  const submitting = useRef(false), generation = useRef(0);
  useEffect(() => { generation.current++; submitting.current = false; setPassword(''); setLoginName(''); setSelected('0'); return () => { generation.current++; }; }, [scopeKey]);
  if (!scopes?.length) return null;
  return <details className="hq-directory-login"><summary>기존 중앙 아이디·비밀번호로 로그인</summary>
    <p>이 PC에 승인된 소속의 기존 중앙 계정으로 연결합니다. 아래 비밀번호는 6자리 직원 PIN과 다릅니다. 새 계정이나 권한을 만들지 않습니다.</p>
    <form onSubmit={async event => {
      event.preventDefault(); const scope = scopes[Number(selected)];
      if (disabled || submitting.current || !scope || !directoryLogin(loginName.trim()) || !password || [...password].length > 128) return;
      submitting.current = true; const ticket = generation.current;
      const credentials = { storeId: scope.storeId, loginName: loginName.trim(), password };
      setPassword('');
      try { await onLogin(credentials); }
      finally { credentials.password = ''; if (ticket === generation.current) submitting.current = false; }
    }}>
      <label>로그인할 소속<select aria-label="중앙 로그인 소속" value={selected} disabled={disabled} onChange={event => { setSelected(event.target.value); setPassword(''); }}>
        {scopes.map((scope, index) => <option key={scope.storeId ?? 'headquarters'} value={String(index)}>{scope.displayName}{scope.storeId ? ` · ${scope.storeId}` : ' · 본사'}</option>)}
      </select></label>
      <label>중앙 로그인 아이디<input autoComplete="username" maxLength={64} value={loginName} disabled={disabled} onChange={event => setLoginName(event.target.value)} /></label>
      <label>중앙 비밀번호<input type="password" autoComplete="current-password" maxLength={128} value={password} disabled={disabled} onChange={event => setPassword(event.target.value)} /></label>
      <button type="submit" className="primary-button" disabled={disabled || !directoryLogin(loginName.trim()) || !password}>기존 중앙 계정으로 로그인</button>
    </form>
    <small>비밀번호는 이번 로그인에만 전달하며 업무 기록·전송 대기열에 저장하지 않습니다. 자동 가입과 비밀번호 재발급은 별도 본인확인이 필요합니다.</small>
  </details>;
}
