import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { pairedActorMatchesStatus } from '../domain/offlineAuthorization.js';
import { createAdviceSummaryClient } from '../ai-advice/adviceSummaryClient.js';
import { createSajuTrialNativeClient } from './sajuTrialNativeClient.js';
import { SajuAiTrialPanel } from './SajuAiTrialPanel.jsx';

const scopeOf = (actor, status) => JSON.stringify([actor?.id, actor?.storeId, actor?.role, actor?.authenticated,
  actor?.authGrantId, actor?.authorizationSource, status?.realmId, status?.deviceId,
  status?.benefitSessionGeneration, status?.localAuthorizationId, status?.attributionAuthGrantId]);

function TrialDialog({ actor, api, directory, onClose }) {
  const dialog = useRef(null), title = useId(), [summaryClient, setSummaryClient] = useState(null);
  const [summaryMessage, setSummaryMessage] = useState(''), [attempt, setAttempt] = useState(0);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let cancelled = false; setSummaryClient(null); setSummaryMessage('');
    if (!directory?.load || !directory?.read) return;
    // Checking HQ is optional and never delays the local trial or archive.
    (async () => {
      const { connection } = await directory.load();
      if (cancelled) return;
      if (connection?.authenticated !== true || connection.account?.role !== 'director' || !connection.account?.storeId)
        throw new Error('HQ_AUTH_LOGIN_REQUIRED');
      setSummaryClient(createAdviceSummaryClient({ api:directory, connection, storeId:connection.account.storeId }));
    })().catch(() => { if (!cancelled) setSummaryMessage('본사 요약 전달 연결을 확인하지 못했습니다. AI 시험과 전체 기록 보관은 이 PC에서 계속할 수 있습니다.'); });
    return () => { cancelled = true; };
  }, [directory, attempt]);
  return <dialog ref={dialog} className="saju-ai-trial-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2 id={title}>가상 사주 AI 시험</h2><button type="button" onClick={onClose} aria-label="가상 사주 AI 시험 닫기">닫기</button></header>
    <div className="saju-ai-trial-dialog-body">
      {summaryMessage && <p role="status">{summaryMessage} <button type="button" onClick={() => setAttempt(value => value + 1)}>본사 요약 연결 다시 확인</button></p>}
      <SajuAiTrialPanel actor={actor} api={api} summaryClient={summaryClient} />
    </div>
  </dialog>;
}

export function SajuTrialNativeEntry({ actor, status, directory, active = true, client: suppliedClient }) {
  const [ready, setReady] = useState(false), [open, setOpen] = useState(false), opener = useRef(null);
  const current = useRef(), mounted = useRef(false), wasOpen = useRef(false);
  const scope = scopeOf(actor, status); current.current = { scope, status, active };
  const allowed = active && actor?.authenticated === true && getStaffWorkRole(actor) === 'director'
    && status?.platform === 'windows' && status?.nativeAvailable === true && pairedActorMatchesStatus(actor, status);
  const api = useMemo(() => suppliedClient ?? createSajuTrialNativeClient({ getStatus:() => current.current.status,
    assertCurrent:() => {
      if (!mounted.current || !current.current.active || current.current.scope !== scope)
        throw new Error('현재 매장 계정으로 다시 열어 주세요.');
    } }), [scope, suppliedClient]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false; setReady(false); setOpen(false);
    if (allowed) api.status().then(value => { if (!cancelled && current.current.scope === scope) setReady(value?.enabled === true || value?.aiPlanRequired === true); }).catch(() => {});
    return () => { cancelled = true; };
  }, [scope, allowed, api]);
  useEffect(() => { if (!open && wasOpen.current) opener.current?.focus({ preventScroll:true }); wasOpen.current = open; }, [open]);
  if (!allowed || !ready) return null;
  return <><button ref={opener} type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>가상 사주 AI 시험</button>
    {open && createPortal(<TrialDialog key={scope} actor={actor} api={api} directory={directory} onClose={() => setOpen(false)} />, document.body)}</>;
}
