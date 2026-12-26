import { useState } from 'react';
import './pcAccountPolicy.css';

export const PC_POLICY_DOCUMENTS = Object.freeze({
  privacy: { title: '프로그램 개인정보 처리방침', url: 'https://bodyconditioner.kr/charting/privacy' },
  terms: { title: '프로그램 이용약관', url: 'https://bodyconditioner.kr/charting/terms' },
});

export function PcPolicyLinks() {
  const [error, setError] = useState('');
  async function open(event, document) {
    if (!globalThis.__TAURI_INTERNALS__ && !globalThis.__TAURI__) return;
    event.preventDefault(); setError('');
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('desktop_first_run', { action: 'pc-policy', input: { document } });
    } catch { setError('안내 페이지를 열지 못했습니다. 인터넷 연결을 확인한 뒤 다시 눌러주세요.'); }
  }
  return <><div className="pc-policy-links">{Object.entries(PC_POLICY_DOCUMENTS).map(([document, policy]) =>
    <a key={document} href={policy.url} target="_blank" rel="noopener noreferrer" onClick={event => open(event, document)}>{policy.title} 보기</a>)}</div>
    {error && <p role="alert" className="pc-policy-error">{error}</p>}</>;
}

export function PcSignupConsent({ value = {}, onChange, disabled = false }) {
  return <fieldset className="pc-signup-consent" disabled={disabled}>
    <legend>가입 전 안내 확인</legend>
    <p>프로그램 계정의 가입·로그인·해지와 개인정보 처리 기준입니다. 홈페이지 회원 약관과 구분해 확인해 주세요.</p>
    <PcPolicyLinks />
    <label><input type="checkbox" checked={value.privacy === true} onChange={event => onChange?.({ ...value, privacy: event.target.checked })} />
      <span>프로그램 개인정보 처리방침을 확인하고 동의합니다. (필수)</span></label>
    <label><input type="checkbox" checked={value.terms === true} onChange={event => onChange?.({ ...value, terms: event.target.checked })} />
      <span>프로그램 이용약관에 동의합니다. (필수)</span></label>
  </fieldset>;
}
