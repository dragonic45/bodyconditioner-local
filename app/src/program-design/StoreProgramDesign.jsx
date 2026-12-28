import { LOCAL_DISTRIBUTION } from "../domain/appEdition.js";
import { useEffect, useRef, useState } from 'react';
import { ProgramDesignWorkspace } from './ProgramDesignWorkspace.jsx';
import { createStoreProgramCopyClient } from './storeProgramCopyClient.js';
import { createAdviceSummaryClient } from '../ai-advice/adviceSummaryClient.js';

export function StoreProgramDesign(props) {
  return LOCAL_DISTRIBUTION
    ? <ProgramDesignWorkspace {...props} edition="store" programCopyApi={null} adviceSummaryClient={null} programCopyConnection={null} />
    : <ConnectedProgramDesign {...props} />;
}

function ConnectedProgramDesign({ directory, actor, active = true, programCopyApi, ...props }) {
  const api = useRef(directory); api.current = directory;
  const [client, setClient] = useState(null);
  const [check, setCheck] = useState(null), [attempt, setAttempt] = useState(0);
  const checking = useRef(false);
  const scope = JSON.stringify([actor.id, actor.storeId, actor.authGrantId]);
  useEffect(() => {
    let cancelled = false; setClient(null); setCheck(null);
    if (!active || programCopyApi || !api.current) return;
    checking.current = true; setCheck({ scope, pending: true });
    (async () => {
      const { connection } = await api.current.load();
      if (cancelled) return;
      if (!connection?.authenticated) throw Object.assign(new Error('HQ_AUTH_LOGIN_REQUIRED'), { code: 'HQ_AUTH_LOGIN_REQUIRED' });
      if (connection.account?.role !== 'director' || !connection.account.storeId) { setCheck(null); return; }
      const value = createStoreProgramCopyClient({ api: { read: input => api.current.read(input) }, connection });
      const view = await value.list();
      if (!cancelled && (view.offered || view.requests.length)) setClient({ scope, value,
        summaries: view.adviceMemorySupported ? createAdviceSummaryClient({ api: { read: input => api.current.read(input) }, connection, storeId: connection.account.storeId }) : null });
      if (!cancelled) setCheck(null);
    })().catch(error => {
      if (!cancelled) setCheck({ scope, pending: false, message: error.code === 'HQ_AUTH_LOGIN_REQUIRED'
        ? '본사 연결을 확인한 뒤 문구 AI 연결을 다시 확인해 주세요. 디자인 편집·저장은 계속할 수 있습니다.'
        : '문구 AI 연결을 확인하지 못했습니다. 디자인 편집·저장은 계속할 수 있으며 새 AI 요청은 보내지 않았습니다.' });
    }).finally(() => { if (!cancelled) checking.current = false; });
    return () => { cancelled = true; checking.current = false; };
  }, [scope, active, programCopyApi, attempt]);
  const connectionStatus = check?.scope === scope ? { ...check, retry: () => {
    if (checking.current) return;
    checking.current = true; setAttempt(value => value + 1);
  } } : null;
  return <ProgramDesignWorkspace {...props} actor={actor} active={active} edition="store"
    adviceSummaryClient={client?.scope === scope ? client.summaries : null}
    programCopyConnection={connectionStatus}
    programCopyApi={programCopyApi ?? (client?.scope === scope ? client.value : null)} />;
}
