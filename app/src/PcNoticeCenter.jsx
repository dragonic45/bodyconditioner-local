import { useEffect, useId, useRef } from "react";
import { StoreNoticeStatus } from "./StoreNoticeStatus.jsx";
import "./pcNoticeCenter.css";

// An explicit PC menu keeps notices out of the chart's working area. The
// underlying workspace stays mounted, including all unsaved chart inputs.
export function PcNoticeCenter({ api, reception, scheduled, onRefreshScheduled,
  onOpenPublished, ready, onClose }) {
  const dialog = useRef(null), heading = useRef(null), returnFocus = useRef(null);
  const titleId = useId();
  useEffect(() => {
    const node = dialog.current; returnFocus.current = document.activeElement;
    node.showModal(); heading.current?.focus();
    return () => {
      if (node.open) node.close();
      if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="pc-notice-center" aria-labelledby={titleId}
    onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); onClose(); }}>
    <header className="pc-notice-heading"><h1 id={titleId} ref={heading} tabIndex={-1}>공지사항</h1>
      <button type="button" onClick={onClose} className="secondary-button" aria-label="공지사항 닫기">닫기</button></header>
    <div className="pc-notice-content">
      {reception || scheduled ? <StoreNoticeStatus reception={reception} scheduled={scheduled}
          onRefreshScheduled={onRefreshScheduled} disabled={!ready || !api?.documents} scheduledDisabled={!ready}
          onOpen={() => { if (onOpenPublished()) onClose(); }} />
          : <p role="status">공지를 준비하고 있습니다. 연결 확인 후 다시 열어주세요.</p>}
    </div>
  </dialog>;
}
