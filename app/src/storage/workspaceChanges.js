// Same-origin invalidations only. Never transport records, credentials or an
// actor in this channel; recipients reload through their own current authority.
let channel;
const listeners = new Set();
const kinds = new Set(['data', 'sync', 'auth', 'visit-groups']);
function connect() {
  if (channel || typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return channel;
  try {
    channel = new BroadcastChannel('bc-local-workspaces-v1');
    channel.onmessage = ({ data }) => {
      if (!kinds.has(data?.kind) || (data.database !== null && typeof data.database !== 'string')) return;
      for (const listener of listeners) listener({ kind: data.kind, database: data.database });
    };
  } catch { /* Durable local writes are independent of the advisory channel. */ }
  return channel;
}
export function publishWorkspaceChange(kind, database = null) {
  if (!kinds.has(kind)) return;
  try { connect()?.postMessage({ kind, database }); } catch { /* Focus refresh remains available. */ }
}
export function subscribeWorkspaceChanges(listener) {
  connect(); listeners.add(listener);
  return () => { listeners.delete(listener); };
}
