import { useEffect, useRef } from "react";
import { X } from "@phosphor-icons/react";
import "./chartUtilityDialog.css";

// A modal dialog makes the background inert, contains keyboard focus and
// returns focus to the opening control. Escape follows the same cancel path.
export function ChartUtilityDialog({ title, onClose, children }) {
  const dialog = useRef(null);
  const opener = useRef(null);
  const backdropPointer = useRef(null);
  useEffect(() => {
    const node = dialog.current;
    if (!opener.current) opener.current = document.activeElement;
    if (!node.open) node.showModal();
    node.querySelector("button")?.focus();
    return () => { node.close(); if (opener.current?.isConnected) opener.current.focus(); };
  }, []);
  const onBackdrop = (event) => {
    if (event.target !== event.currentTarget) return false;
    const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  };
  return <dialog ref={dialog} className="chart-utility-dialog" aria-label={title}
    onPointerDown={(event) => { backdropPointer.current = event.button === 0 && onBackdrop(event) ? event.pointerId : null; }}
    onPointerCancel={() => { backdropPointer.current = null; }}
    onPointerUp={(event) => {
      const pressed = backdropPointer.current === event.pointerId;
      backdropPointer.current = null;
      if (pressed && onBackdrop(event)) onClose();
    }}
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose(); }} onKeyDown={(event) => {
    if (event.key !== "Tab") return;
    const controls = [...dialog.current.querySelectorAll("button, input, select, textarea, a[href], [tabindex='0']")].filter((node) => !node.matches(":disabled") && node.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }}>
    <header><h2>{title}</h2><button type="button" className="icon-button" onClick={onClose} aria-label="보조 패널 닫기"><X size={20} /></button></header>
    <div className="chart-utility-content">{children}</div>
  </dialog>;
}
