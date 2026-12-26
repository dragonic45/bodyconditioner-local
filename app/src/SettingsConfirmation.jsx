import { useCallback, useEffect, useRef, useState } from "react";

// In-app confirmation works in both packaged WebViews and the browser preview.
export function useSettingsConfirmation({ resetKey } = {}) {
  const [request, setRequest] = useState(null);
  const resolver = useRef(null);
  const dialog = useRef(null);
  useEffect(() => {
    if (request && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [request]);
  useEffect(() => () => { resolver.current?.(false); resolver.current = null; }, []);
  const finish = useCallback((accepted) => {
    dialog.current?.close();
    const resolve = resolver.current;
    resolver.current = null;
    setRequest(null);
    resolve?.(accepted);
  }, []);
  useEffect(() => { finish(false); }, [resetKey, finish]);
  const confirm = (message) => {
    if (resolver.current) return Promise.resolve(false);
    return new Promise((resolve) => { resolver.current = resolve; setRequest(message); });
  };
  const element = request && <dialog ref={dialog} className="settings-confirm-dialog" aria-label="변경 확인" onCancel={(event) => { event.preventDefault(); finish(false); }}>
    <h3>변경 확인</h3><p>{request}</p><div><button className="secondary-button" type="button" autoFocus onClick={() => finish(false)}>돌아가기</button><button className="primary-button" type="button" onClick={() => finish(true)}>확인하고 진행</button></div>
  </dialog>;
  return [confirm, element];
}
