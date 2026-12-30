import { useEffect, useRef, useState } from 'react';
import { LockKey } from '@phosphor-icons/react';
import { managePcKey, pcKeyStatus } from './pcApiVault.js';
import { PcApiControls, PcKeyHelp } from './PcApiControls.jsx';
import './pcApiKeySettings.css';

const messages = {
  locked: '보관 비밀번호가 다르거나 저장한 키를 열 수 없습니다. 저장 내용은 유지됩니다.',
  password: '키와 다른 비밀번호를 12자 이상 입력해 주세요.',
  key: 'sk-로 시작하는 OpenAI API 키를 확인해 주세요.',
  changed: '다른 창에서 설정이 변경됐습니다. API 키 탭을 다시 열어 주세요.',
};

// The parent remounts this section on actor or session change. Never put a
// secret in React state, the settings object, a URL or a form submission.
export function PcApiKeySettings({ actor }) {
  const form = useRef(null);
  const pending = useRef(null);
  const [revision, setRevision] = useState(undefined);
  const [mode, setMode] = useState('check');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    let live = true;
    const fields = form.current;
    const clear = () => fields?.reset();
    const hidden = () => { if (document.hidden) clear(); };
    document.addEventListener('visibilitychange', hidden);
    pcKeyStatus(actor).then(value => {
      if (!live) return;
      setRevision(value);
      setMode(value ? 'check' : 'save');
    }).catch(() => {
      if (live) setNotice({error:true, text:'이 PC에서 키 보관함을 열 수 없습니다. 저장 공간을 확인해 주세요.'});
    });
    return () => {
      live = false;
      pending.current?.abort();
      document.removeEventListener('visibilitychange', hidden);
      clear();
    };
  }, [actor.id, actor.storeId, actor.authGrantId]);

  function switchMode(next) {
    if (pending.current) return;
    form.current.reset();
    setNotice(null);
    setMode(next);
  }

  async function submit(event) {
    event.preventDefault();
    if (pending.current || revision === undefined) return;
    const fields = form.current.elements;
    const token = fields.token?.value.trim();
    const newPassword = fields.secret?.value;
    if (mode === 'save' && newPassword !== fields.repeat.value) {
      setNotice({error:true, text:'두 비밀번호가 다릅니다. 다시 확인해 주세요.'});
      fields.repeat.value = '';
      fields.repeat.focus();
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      const result = await managePcKey(actor, {action:mode, expected:revision, token, newPassword,
        password:fields.currentSecret?.value, signal:controller.signal});
      if (controller.signal.aborted) return;
      form.current.reset();
      setRevision(result);
      setMode(result ? 'check' : 'save');
      setNotice({text:mode === 'check' ? '비밀번호로 저장된 키를 열 수 있습니다. API 연결은 검사하지 않았습니다.'
        : mode === 'remove' ? '이 PC의 보관함에서 키를 삭제했습니다. 발급받은 키는 계속 유효합니다.'
        : '키를 암호화해 이 PC에 저장했습니다.'});
    } catch (error) {
      if (controller.signal.aborted) return;
      form.current.reset();
      setNotice({error:true,text:messages[error.message] || '보관함을 변경하지 못했습니다. 설정을 다시 열어 확인해 주세요.'});
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section className="settings-card pc-api-key" aria-label="OpenAI API 키">
    <div className="settings-card-heading">
      <LockKey size={24} aria-hidden="true" />
      <div><h2>OpenAI API 키</h2><p>이 PC의 현재 원장 계정에서만 보관합니다. 다른 기기와 동기화하지 않습니다.</p></div>
      <strong className="pc-api-state">{revision === undefined ? notice ? '확인 불가' : '확인 중' : revision ? '저장됨' : '미등록'}</strong>
    </div>
    <p className="pc-api-info">저장만으로는 비용이 발생하지 않습니다. 이번 녹음에서 동의하고 선택한 경우에만 음성을 전송합니다.</p>
    <PcKeyHelp />
    <form ref={form} autoComplete="off" onSubmit={submit} onKeyDown={event => event.stopPropagation()}>
      {revision !== undefined && <fieldset disabled={busy}>
        {revision && <label>현재 보관 비밀번호<input name="currentSecret" type="password" autoComplete="new-password" required maxLength={256} /></label>}
        {mode === 'save' && <>
          <label>{revision ? '새 API 키' : 'API 키'}<input name="token" placeholder="sk-…" type="password" autoComplete="new-password"
            required spellCheck={false} maxLength={512} /></label>
          <p>키를 잠글 전용 비밀번호를 만드세요. OpenAI 로그인 비밀번호나 직원 PIN은 입력하지 마세요.</p>
          <div className="pc-api-pair">
            <label>보관 비밀번호<input name="secret" type="password" autoComplete="new-password" required minLength={12} maxLength={256} placeholder="12자 이상" /></label>
            <label>비밀번호 확인<input name="repeat" type="password" autoComplete="new-password" required maxLength={256} /></label>
          </div>
        </>}
        {mode === 'remove' && <p>이 PC에서 저장한 키를 삭제할까요? 삭제 후에는 다시 입력해야 합니다.</p>}
        <div className="pc-api-actions">
          <button type="submit" className="primary-button">{busy ? '처리 중…' : mode === 'check' ? '보관 확인' : mode === 'remove' ? '삭제 확정' : '암호화 저장'}</button>
          {mode === 'check' ? <>
            <button type="button" className="secondary-button" onClick={() => switchMode('save')}>키 교체</button>
            <button type="button" className="secondary-button" onClick={() => switchMode('remove')}>키 삭제</button>
          </> : <button type="button" className="secondary-button" onClick={() => switchMode(revision ? 'check' : 'save')}>{revision ? '취소' : '입력 지우기'}</button>}
        </div>
      </fieldset>}
    </form>
    {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    <PcApiControls actor={actor} revision={revision}/>
  </section>;
}
