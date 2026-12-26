import { useEffect, useRef, useState } from 'react';
import { ProgramDesignWorkspace } from './ProgramDesignWorkspace.jsx';
import { createDirectoryProgramCopyClient } from './directoryProgramCopyClient.js';

export function HeadquartersProgramDesign({ directory, programCopyApi, actor, active, ...props }) {
  const api = useRef(directory); api.current = directory;
  const [client, setClient] = useState(null);
  const scope = JSON.stringify([actor.id, actor.storeId, actor.authGrantId]);
  useEffect(() => {
    let cancelled = false;
    setClient(null);
    if (!active || programCopyApi || !api.current) return;
    (async () => {
      const { connection } = await api.current.load();
      if (cancelled || !connection?.authenticated || connection.account?.role !== 'hq' || connection.access?.kind === 'master_store') return;
      const value = createDirectoryProgramCopyClient({ api: { read: input => api.current.read(input) }, connection });
      const view = await value.list();
      if (!cancelled && (view.enabled || view.requests.length || view.programCopyPolicy)) setClient({ scope, value });
    })().catch(() => { /* Designer remains usable; unavailable AI stays hidden. */ });
    return () => { cancelled = true; };
  }, [scope, active, programCopyApi]);
  return <ProgramDesignWorkspace {...props} actor={actor} active={active} edition="headquarters"
    programCopyApi={programCopyApi ?? (client?.scope === scope ? client.value : null)} />;
}
