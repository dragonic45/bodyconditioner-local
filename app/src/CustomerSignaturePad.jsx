import { forwardRef, useImperativeHandle, useRef, useState } from "react";

// A fixed bitmap preserves ink when the tablet rotates. Pointer samples are used
// only for the current line; pressure, velocity and biometric features are not read.
export const CustomerSignaturePad = forwardRef(function CustomerSignaturePad({ disabled = false, onChange, label = "서명 입력 공간" }, ref) {
  const canvasRef = useRef(null);
  const activeRef = useRef(null);
  const inkRef = useRef(false);
  const [hasInk, setHasInk] = useState(false);

  function clear() {
    const canvas = canvasRef.current;
    if (canvas) canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    activeRef.current = null;
    inkRef.current = false;
    setHasInk(false);
    onChange?.(false);
  }
  useImperativeHandle(ref, () => ({
    clear,
    isBlank: () => !inkRef.current,
    getSignaturePng: () => inkRef.current ? canvasRef.current?.toDataURL("image/png") ?? null : null,
  }));

  function point(event) {
    const canvas = canvasRef.current;
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    return {
      x: Math.max(0, Math.min(canvas.width, (event.clientX - bounds.left) * canvas.width / bounds.width)),
      y: Math.max(0, Math.min(canvas.height, (event.clientY - bounds.top) * canvas.height / bounds.height)),
      inside: event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom,
    };
  }
  function markInk() {
    if (inkRef.current) return;
    inkRef.current = true;
    setHasInk(true);
    onChange?.(true);
  }
  function begin(event) {
    if (disabled || activeRef.current || (event.pointerType === "mouse" && event.button !== 0)) return;
    const start = point(event);
    if (!start?.inside) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const context = canvasRef.current.getContext("2d");
    context.fillStyle = "#15263c";
    context.beginPath(); context.arc(start.x, start.y, 2.8, 0, Math.PI * 2); context.fill();
    activeRef.current = { pointerId: event.pointerId, point: start };
    markInk();
  }
  function move(event) {
    const active = activeRef.current;
    if (disabled || !active || active.pointerId !== event.pointerId) return;
    event.preventDefault();
    const next = point(event);
    if (!next) return;
    if (!next.inside) { active.point = null; return; }
    if (active.point) {
      const context = canvasRef.current.getContext("2d");
      context.strokeStyle = "#15263c"; context.lineWidth = 5.6; context.lineCap = "round"; context.lineJoin = "round";
      context.beginPath(); context.moveTo(active.point.x, active.point.y); context.lineTo(next.x, next.y); context.stroke();
    }
    active.point = next;
  }
  function end(event) {
    if (activeRef.current?.pointerId !== event.pointerId) return;
    activeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return <div className="customer-signature-pad">
    <div className="customer-signature-pad-label"><strong>{label}</strong><span>손가락이나 터치펜으로 적어 주세요.</span></div>
    <div className={`customer-signature-canvas-wrap${disabled ? " is-disabled" : ""}`}>
      <canvas ref={canvasRef} width="1200" height="650" role="img" aria-label={label} aria-disabled={disabled}
        onPointerDown={begin} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} />
      {!hasInk && <span className="customer-signature-pad-placeholder" aria-hidden="true">여기에 서명해 주세요</span>}
    </div>
    <div className="customer-signature-pad-tools"><span aria-live="polite">{hasInk ? "서명이 입력되었습니다." : "서명 전입니다."}</span><button type="button" disabled={disabled || !hasInk} onClick={clear}>서명 지우기</button></div>
  </div>;
});
