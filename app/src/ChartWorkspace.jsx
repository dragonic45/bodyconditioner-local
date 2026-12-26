import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowCounterClockwise,
  ArrowRight,
  ArrowUpRight,
  ArrowsIn,
  ArrowsOut,
  Check,
  CheckCircle,
  Eraser,
  Eye,
  EyeSlash,
  MapPin,
  Minus,
  NotePencil,
  PaintBrushBroad,
  Plus,
  Ruler,
  SidebarSimple,
  SlidersHorizontal,
  Sparkle,
  TextT,
  LockSimple,
  UserCircle,
  X,
} from "@phosphor-icons/react";
import { chartDomains, chartViews, symptomPalettes } from "./data.js";
import { VoiceDock } from "./VoiceDock.jsx";
import { RecordEditBar } from "./RecordEditBar.jsx";
import { ChartMeasurements } from "./ChartMeasurements.jsx";
import { ChartUtilityDialog } from "./ChartUtilityDialog.jsx";
import { measurementRows, resetQuickRecordsForView } from "./chartMeasurements.js";
import { useRecordEditing } from "./useRecordEditing.js";
import { useExitDraftPreparation } from './useExitDraftPreparation.js';
import { isSyncEligibleCustomer } from "./domain/customerWorkspaceSync.js";
import {
  buildChartSessionDraft,
  createChartWorkspaceInitialState,
  createSingleFlight,
  decideDraftHydration,
  getChartInitializationKey,
  getChartSessionRemoteSignature,
  getChartSessionRemoteVersion,
  isIncomingChartRemoteOlder,
  serializeChartSessionDraft,
  shouldReplaceDraftAfterSave,
} from "./chartWorkspaceState.js";
import "./chartWorkspaceUsability.css";
import "./chartEditing.css";
import { BODY_CHART_COMPARE_MIN_WIDTH, fitBodyChartOverviewImage, getBodyChartOverviewViews, resolveBodyChartPresentation } from "./chartMultiView.js";
import { annotationArrowHead, annotationTextBox, findErasedAnnotation } from './charting/drawingInteractions.js';
import "./chartMultiView.css";

const formatMoney = (value) => `${new Intl.NumberFormat("ko-KR").format(Number(value) || 0)}원`;

const toolOptions = [
  { id: "pan", label: "화면 이동", Icon: ArrowsOut },
  { id: "point", label: "포인트", Icon: MapPin },
  { id: "brush", label: "영역 브러시", Icon: PaintBrushBroad },
  { id: "line", label: "선·방향", Icon: ArrowUpRight },
  { id: "text", label: "텍스트", Icon: TextT },
  { id: "eraser", label: "지우개", Icon: Eraser },
];

const toolHelp = {
  pan: "확대 후 차트 화면을 손으로 끌어 이동합니다.",
  point: "국소 부위를 1~5 강도로 표시하고, 다시 끌어 위치를 조정합니다.",
  brush: "방사통·광범위 영역을 칠합니다. 해부도 마스크 밖 배경은 칠하지 않습니다.",
  line: "진행 방향이나 방사 방향을 화살표로 기록합니다.",
  text: "직접 쓴 메모를 차트 위에 배치하고 우측 메모 목록에서 수정합니다.",
  eraser: "지울 표시를 클릭하거나 끌어 닿으면 표시 하나를 제거합니다. 전체 삭제는 아래 버튼을 사용합니다.",
};

const symptomTools = ["point", "brush", "line", "text"];

const initialAnnotations = {
  front: [
    { id: "sample-1", tool: "brush", symptom: "tension", severity: 3, color: "#2877cc", label: "긴장·경직", size: 30, points: [{ x: 0.41, y: 0.26 }, { x: 0.43, y: 0.29 }, { x: 0.46, y: 0.31 }] },
    { id: "sample-2", tool: "point", symptom: "pain", severity: 4, color: "#e45d65", label: "통증·압통", size: 30, points: [{ x: 0.43, y: 0.29 }] },
    { id: "sample-3", tool: "line", symptom: "radiating", severity: 2, color: "#e68a35", label: "방사통", size: 30, points: [{ x: 0.43, y: 0.31 }, { x: 0.35, y: 0.43 }] },
  ],
  face: [
    { id: "sample-face-1", tool: "brush", symptom: "acne", severity: 3, color: "#df606b", label: "여드름·트러블", size: 24, points: [{ x: 0.43, y: 0.48 }, { x: 0.46, y: 0.51 }, { x: 0.49, y: 0.52 }] },
    { id: "sample-face-2", tool: "brush", symptom: "scar", severity: 2, color: "#a36b50", label: "흉터·색소", size: 16, points: [{ x: 0.45, y: 0.49 }, { x: 0.48, y: 0.51 }] },
  ],
};

const statusAlpha = (severity) => 0.16 + severity * 0.1;

function buildAnatomyMask(image, width, height) {
  const pixelWidth = Math.max(1, Math.round(width));
  const pixelHeight = Math.max(1, Math.round(height));
  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = pixelWidth;
  maskCanvas.height = pixelHeight;
  const maskContext = maskCanvas.getContext("2d", { willReadFrequently: true });
  maskContext.drawImage(image, 0, 0, pixelWidth, pixelHeight);
  const source = maskContext.getImageData(0, 0, pixelWidth, pixelHeight);
  const background = new Uint8Array(pixelWidth * pixelHeight);
  const stack = new Int32Array(pixelWidth * pixelHeight);
  // Bottom corners can contain shoulders or side-view bodies. The two top
  // corners are the stable background samples across all five chart assets.
  const cornerIndexes = [0, pixelWidth - 1];
  const corner = cornerIndexes.reduce((sum, index) => {
    const offset = index * 4;
    return [sum[0] + source.data[offset], sum[1] + source.data[offset + 1], sum[2] + source.data[offset + 2]];
  }, [0, 0, 0]).map((value) => value / cornerIndexes.length);
  let stackSize = 0;

  const isBackground = (index) => {
    const offset = index * 4;
    const r = source.data[offset];
    const g = source.data[offset + 1];
    const b = source.data[offset + 2];
    const alpha = source.data[offset + 3];
    const distance = Math.hypot(r - corner[0], g - corner[1], b - corner[2]);
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    return alpha < 16 || (distance < 30 && spread < 15 && (r + g + b) / 3 > 238);
  };
  const pushBackground = (index) => {
    if (index < 0 || index >= background.length || background[index] || !isBackground(index)) return;
    background[index] = 1;
    stack[stackSize] = index;
    stackSize += 1;
  };

  for (let x = 0; x < pixelWidth; x += 1) {
    pushBackground(x);
    pushBackground((pixelHeight - 1) * pixelWidth + x);
  }
  for (let y = 1; y < pixelHeight - 1; y += 1) {
    pushBackground(y * pixelWidth);
    pushBackground(y * pixelWidth + pixelWidth - 1);
  }
  while (stackSize > 0) {
    stackSize -= 1;
    const index = stack[stackSize];
    const x = index % pixelWidth;
    if (x > 0) pushBackground(index - 1);
    if (x < pixelWidth - 1) pushBackground(index + 1);
    if (index >= pixelWidth) pushBackground(index - pixelWidth);
    if (index < pixelWidth * (pixelHeight - 1)) pushBackground(index + pixelWidth);
  }

  const mask = maskContext.createImageData(pixelWidth, pixelHeight);
  for (let index = 0; index < background.length; index += 1) {
    if (background[index]) continue;
    const offset = index * 4;
    mask.data[offset] = 255;
    mask.data[offset + 1] = 255;
    mask.data[offset + 2] = 255;
    mask.data[offset + 3] = 255;
  }
  maskContext.putImageData(mask, 0, 0);
  return { canvas: maskCanvas, pixels: mask.data, width: pixelWidth, height: pixelHeight };
}

function drawArrow(ctx, start, end, color, width, alpha) {
  const head = annotationArrowHead(start, end, width);
  ctx.save();
  ctx.globalAlpha = Math.min(alpha + 0.28, 0.95);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(end.x, end.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(end.x, end.y);
  ctx.lineTo(head[1].x, head[1].y);
  ctx.lineTo(head[2].x, head[2].y);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function ChartDrawingCanvas({ view, annotations, setAnnotations, tool, symptom, severity, brushSize, textDraft, onTextPlaced, hiddenSymptoms, readOnly = false, readOnlyLabel }) {
  const canvasRef = useRef(null);
  const activeRef = useRef(null);
  const imageRef = useRef(null);
  const maskRef = useRef(null);
  const [imageVersion, setImageVersion] = useState(0);
  useEffect(() => { if (readOnly) activeRef.current = null; }, [readOnly]);
  useEffect(() => {
    if (activeRef.current?.id && !annotations.some(item => item.id === activeRef.current.id)) activeRef.current = null;
  }, [annotations]);

  useEffect(() => {
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      imageRef.current = image;
      maskRef.current = null;
      setImageVersion((current) => current + 1);
    };
    image.src = view.image;
    return () => { cancelled = true; };
  }, [view.image]);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * ratio));
    canvas.height = Math.max(1, Math.round(rect.height * ratio));
    const context = canvas.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);

    if (imageRef.current && (!maskRef.current || maskRef.current.width !== Math.round(rect.width) || maskRef.current.height !== Math.round(rect.height))) {
      maskRef.current = buildAnatomyMask(imageRef.current, rect.width, rect.height);
    }

    const visible = annotations.filter((item) => !hiddenSymptoms.includes(item.symptom));
    const brushCanvas = document.createElement("canvas");
    brushCanvas.width = canvas.width;
    brushCanvas.height = canvas.height;
    const brushContext = brushCanvas.getContext("2d");
    brushContext.setTransform(ratio, 0, 0, ratio, 0, 0);

    visible.filter((item) => item.tool === "brush").forEach((item) => {
      const points = item.points.map((point) => ({ x: point.x * rect.width, y: point.y * rect.height }));
      brushContext.save();
      brushContext.globalAlpha = statusAlpha(item.severity);
      brushContext.strokeStyle = item.color;
      brushContext.lineWidth = item.size ?? 28;
      brushContext.lineCap = "round";
      brushContext.lineJoin = "round";
      brushContext.beginPath();
      points.forEach((point, index) => index === 0 ? brushContext.moveTo(point.x, point.y) : brushContext.lineTo(point.x, point.y));
      if (points.length === 1) brushContext.lineTo(points[0].x + 0.1, points[0].y + 0.1);
      brushContext.stroke();
      brushContext.restore();
    });

    if (maskRef.current) {
      brushContext.save();
      brushContext.setTransform(1, 0, 0, 1, 0, 0);
      brushContext.globalCompositeOperation = "destination-in";
      brushContext.drawImage(maskRef.current.canvas, 0, 0, brushCanvas.width, brushCanvas.height);
      brushContext.restore();
    }
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.drawImage(brushCanvas, 0, 0);
    context.restore();
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    visible.filter((item) => item.tool !== "brush").forEach((item) => {
      const points = item.points.map((point) => ({ x: point.x * rect.width, y: point.y * rect.height }));
      const alpha = statusAlpha(item.severity);
      if (item.tool === "point") {
        const point = points[0];
        context.save();
        context.globalAlpha = Math.min(alpha + 0.35, 1);
        context.fillStyle = item.color;
        context.strokeStyle = "#ffffff";
        context.lineWidth = 3;
        context.beginPath();
        context.arc(point.x, point.y, 9 + item.severity * 1.5, 0, Math.PI * 2);
        context.fill();
        context.stroke();
        context.fillStyle = "white";
        context.font = "700 10px Noto Sans KR";
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(String(item.severity), point.x, point.y + 0.5);
        context.restore();
      }
      if (item.tool === "line" && points.length > 1) drawArrow(context, points[0], points[points.length - 1], item.color, 2 + item.severity * 0.7, alpha);
      if (item.tool === "text") {
        context.save();
        context.font = "600 11px Noto Sans KR";
        const { lines, width, height, x: boxX, y: boxY } = annotationTextBox(item, rect, text => context.measureText(text).width);
        context.globalAlpha = 0.96;
        context.fillStyle = "#ffffff";
        context.strokeStyle = item.color;
        context.lineWidth = 1.5;
        context.beginPath();
        context.roundRect(boxX, boxY, width, height, 6);
        context.fill();
        context.stroke();
        context.fillStyle = "#17324f";
        context.textAlign = "left";
        context.textBaseline = "top";
        lines.forEach((line, index) => context.fillText(line, boxX + 10, boxY + 8 + index * 15));
        context.restore();
      }
    });
  }, [annotations, hiddenSymptoms, imageVersion]);

  useEffect(() => {
    redraw();
    const observer = new ResizeObserver(redraw);
    if (canvasRef.current) observer.observe(canvasRef.current);
    return () => observer.disconnect();
  }, [redraw, view.id]);

  const getPoint = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
  };
  const isAnatomyPoint = (point) => {
    const mask = maskRef.current;
    if (!mask) return false;
    const x = Math.max(0, Math.min(mask.width - 1, Math.floor(point.x * mask.width)));
    const y = Math.max(0, Math.min(mask.height - 1, Math.floor(point.y * mask.height)));
    return mask.pixels[(y * mask.width + x) * 4 + 3] > 0;
  };

  const patchAnnotation = (id, updater, historyGroup) => setAnnotations((current) => current.map((item) => item.id === id ? updater(item) : item), historyGroup);
  const eraseAt = (from, point, gesture) => {
    if (gesture.erased) return;
    const canvas = canvasRef.current, rect = canvas.getBoundingClientRect(), context = canvas.getContext('2d');
    context.save(); context.font = '600 11px Noto Sans KR';
    const hit = findErasedAnnotation(annotations, from, point, { width: rect.width, height: rect.height, hiddenSymptoms,
      measureText: text => context.measureText(text).width, brushVisibleAt: isAnatomyPoint });
    context.restore();
    if (hit) { gesture.erased = true; setAnnotations(current => current.filter(item => item.id !== hit.id), gesture.historyGroup); }
  };
  const pointerDown = (event) => {
    if (readOnly || tool === "pan" || activeRef.current) return;
    event.preventDefault();
    const point = getPoint(event);
    if (tool === "brush" && !isAnatomyPoint(point)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const gesture = { pointerId: event.pointerId, tool, historyGroup: `drawing-${crypto.randomUUID()}`, point };
    if (tool === "eraser") {
      activeRef.current = gesture;
      eraseAt(point, point, gesture);
      return;
    }
    if (tool === "point" || tool === "text") {
      const movable = [...annotations].reverse().find((item) => item.tool === tool && Math.hypot(item.points[0].x - point.x, item.points[0].y - point.y) < (tool === "text" ? 0.085 : 0.045));
      if (movable) {
        activeRef.current = { ...gesture, id: movable.id };
        patchAnnotation(movable.id, (item) => ({ ...item, points: [point] }), gesture.historyGroup);
        return;
      }
    }
    if (tool === "text" && !textDraft.trim()) return;
    const id = `annotation-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const next = { id, tool, symptom: symptom.id, severity, color: symptom.color, label: symptom.label, size: brushSize, text: tool === "text" ? textDraft.trim() : symptom.label, points: tool === "line" ? [point, point] : [point] };
    setAnnotations((current) => [...current, next], gesture.historyGroup);
    if (tool === "text") onTextPlaced?.();
    else activeRef.current = { ...gesture, id };
  };

  const pointerMove = (event) => {
    if (readOnly || !activeRef.current || event.pointerId !== activeRef.current.pointerId) return;
    event.preventDefault();
    const point = getPoint(event);
    const gesture = activeRef.current, { id, tool: activeTool, historyGroup } = gesture;
    if (activeTool === 'eraser') { eraseAt(gesture.point, point, gesture); gesture.point = point; return; }
    if (activeTool === "brush" && !isAnatomyPoint(point)) return;
    patchAnnotation(id, (item) => {
      if (activeTool === "brush") return { ...item, points: [...item.points, point] };
      if (activeTool === "line") return { ...item, points: [item.points[0], point] };
      if (activeTool === "point" || activeTool === "text") return { ...item, points: [point] };
      return item;
    }, historyGroup);
  };

  const pointerUp = event => { if (event.pointerId === activeRef.current?.pointerId) activeRef.current = null; };

  return <canvas ref={canvasRef} className={`chart-drawing-canvas tool-${tool}`} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onLostPointerCapture={pointerUp} aria-label={readOnly ? (readOnlyLabel || `${view.label} 차팅 조회 · 편집 시작 후 수정 가능`) : `${view.label} 위에 ${symptom.label} 표시`} />;
}

function BodyChartOverviewCard({ view, annotations, hiddenSymptoms, onOpenView }) {
  const frameRef = useRef(null);
  const [viewport, setViewport] = useState({ width: 300, height: 460 });
  const [assetSize, setAssetSize] = useState({ width: 1024, height: 1536 });
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const update = () => {
      const bounds = frame.getBoundingClientRect();
      setViewport({ width: bounds.width, height: bounds.height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);
  const plane = fitBodyChartOverviewImage(assetSize, viewport);
  const visibleCount = annotations.filter((annotation) => !hiddenSymptoms.includes(annotation.symptom)).length;
  return (
    <article className={`body-chart-overview-card overview-${view.id}`} data-chart-view={view.id}>
      <header><h3>{view.label}</h3><span>{visibleCount}개 표시{visibleCount !== annotations.length && ` · ${annotations.length - visibleCount}개 숨김`}</span></header>
      <button ref={frameRef} className="body-chart-overview-image" type="button" onClick={() => onOpenView(view.id)} aria-label={`${view.label} 그림 선택 · 크게 보기`}>
        <span className="body-chart-overview-plane" style={plane}>
          <img src={view.image} alt={`${view.label} 전체 비교 기준 이미지`} onLoad={(event) => setAssetSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
          <ChartDrawingCanvas view={view} annotations={annotations} tool="pan" readOnly readOnlyLabel={`${view.label} 전체 비교 · 조회 전용 표시 레이어`} hiddenSymptoms={hiddenSymptoms} />
        </span>
      </button>
      <button type="button" className="body-chart-overview-open" onClick={() => onOpenView(view.id)}>{view.label} 크게 보기 <ArrowRight size={17} /></button>
    </article>
  );
}

function BodyChartOverview({ views, annotationsByView, hiddenSymptoms, onOpenView, workspaceWidth }) {
  const [expanded, setExpanded] = useState(false);
  const overviewRef = useRef(null);
  const [overviewWidth, setOverviewWidth] = useState(workspaceWidth);
  useEffect(() => {
    const overview = overviewRef.current;
    if (!overview) return undefined;
    const update = () => setOverviewWidth(overview.getBoundingClientRect().width);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(overview);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!expanded) return undefined;
    const closeOnEscape = (event) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [expanded]);
  return (
    <section ref={overviewRef} className={`body-chart-overview ${overviewWidth >= BODY_CHART_COMPARE_MIN_WIDTH ? "is-wide" : "is-stacked"} ${expanded ? "is-expanded" : ""}`} aria-label="체형 전체 비교">
      <header className="body-chart-overview-heading">
        <div><strong>전체 비교 · 조회용</strong></div>
        <button type="button" onClick={() => setExpanded((current) => !current)}>{expanded ? <ArrowsIn size={18} /> : <ArrowsOut size={18} />}{expanded ? "전체 비교 화면 닫기" : "전체 비교 전체 화면"}</button>
      </header>
      <div className="body-chart-overview-grid" tabIndex={0} aria-label="전면·후면·좌우 측면 비교 목록">
        {getBodyChartOverviewViews(views, annotationsByView).map(({ view, annotations }) => <BodyChartOverviewCard key={view.id} view={view} annotations={annotations} hiddenSymptoms={hiddenSymptoms} onOpenView={onOpenView} />)}
      </div>
    </section>
  );
}

function QuickRecordPanel({ view, records, setRecords, customFields, setCustomFields, memo, setMemo }) {
  const [customDraft, setCustomDraft] = useState("");
  const fields = [...view.fields, ...customFields];
  const getRecord = (field) => records[`${view.id}-${field}`] ?? { side: "없음", severity: 0 };
  const update = (field, patch) => setRecords((current) => ({ ...current, [`${view.id}-${field}`]: { ...getRecord(field), ...patch } }));
  const addCustom = () => {
    const value = customDraft.trim();
    if (!value || customFields.includes(value)) return;
    setCustomFields((current) => [...current, value]);
    setCustomDraft("");
  };

  return (
    <section className="priority-quick-panel">
      <div className="panel-heading"><div><h2>빠른 기록</h2><p>{view.label} · 좌우와 강도</p></div><button className="text-button" type="button" onClick={() => setRecords((current) => resetQuickRecordsForView(current, view.id, fields))}>이 방향 초기화</button></div>
      <div className="quick-record-table">
        {fields.map((field) => {
          const value = getRecord(field);
          return (
            <article className="quick-record-row" key={field}>
              <div><strong>{field}</strong>{customFields.includes(field) && <button type="button" aria-label={`${field} 삭제`} onClick={() => setCustomFields((current) => current.filter((item) => item !== field))}><X size={13} /></button>}</div>
              <div className="quick-row-controls">
                <div className="side-choice">{["좌", "양쪽", "우", "없음"].map((side) => <button type="button" key={side} className={value.side === side ? "selected" : ""} onClick={() => update(field, { side })}>{side}</button>)}</div>
                <div className="severity-five" aria-label={`${field} 강도 1에서 5`}>{[1, 2, 3, 4, 5].map((level) => <button type="button" key={level} className={value.severity === level ? `selected level-${level}` : ""} onClick={() => update(field, { severity: value.severity === level ? 0 : level })}>{level}</button>)}</div>
              </div>
            </article>
          );
        })}
      </div>
      <div className="custom-quick-field"><input value={customDraft} onChange={(event) => setCustomDraft(event.target.value)} onKeyDown={(event) => event.key === "Enter" && addCustom()} placeholder="기타 빠른 기록 항목" /><button type="button" onClick={addCustom}>추가</button></div>
      <label className="memo-field desktop-note"><span>상담·특이사항</span><textarea value={memo} onChange={(event) => setMemo(event.target.value)} placeholder="음성 보정 결과나 세부 메모는 PC에서 정리합니다." /><small>{memo.length} / 500</small></label>
    </section>
  );
}

function ChartPanel({ view, annotations, setAnnotations, domain, hiddenSymptoms, setHiddenSymptoms, textDraft, setTextDraft, immersive = false, readOnly = false }) {
  const palette = symptomPalettes[domain];
  const [tool, setTool] = useState("brush");
  const [symptomId, setSymptomId] = useState(palette[0].id);
  const [severity, setSeverity] = useState(3);
  const [brushSize, setBrushSize] = useState(30);
  const [zoom, setZoom] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const [viewport, setViewport] = useState({ width: 720, height: 520 });
  const [assetSize, setAssetSize] = useState({ width: 1024, height: 1536 });
  const stageRef = useRef(null);
  const panRef = useRef(null);
  const symptom = palette.find((item) => item.id === symptomId) ?? palette[0];
  const effectiveTool = readOnly ? "pan" : tool;
  const activeTool = toolOptions.find((item) => item.id === effectiveTool) ?? toolOptions[0];
  const usesSymptomOptions = symptomTools.includes(effectiveTool);

  useEffect(() => setSymptomId(symptomPalettes[domain][0].id), [domain]);
  useEffect(() => setZoom(1), [view.id]);
  useEffect(() => {
    if (!expanded) return undefined;
    const closeOnEscape = (event) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [expanded]);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const update = () => {
      const rect = stage.getBoundingClientRect();
      setViewport({ width: rect.width, height: rect.height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const counts = palette.map((item) => ({ ...item, count: annotations.filter((annotation) => annotation.symptom === item.id).length }));
  const textNotes = annotations.filter((item) => item.tool === "text");
  const availableWidth = Math.max(220, viewport.width - 36);
  const availableHeight = Math.max(300, viewport.height - 32);
  const fitScale = Math.min(availableWidth / assetSize.width, availableHeight / assetSize.height);
  const planeWidth = Math.max(180, Math.round(assetSize.width * fitScale * zoom));
  const planeHeight = Math.max(260, Math.round(assetSize.height * fitScale * zoom));
  const stageWidth = Math.max(viewport.width, planeWidth + 36);
  const stageHeight = Math.max(viewport.height, planeHeight + 32);
  const setZoomLevel = (next) => setZoom(Math.max(1, Math.min(2.25, Number(next.toFixed(2)))));
  const patchTextNote = (id, text) => setAnnotations((current) => current.map((item) => item.id === id ? { ...item, text } : item));
  const removeAnnotation = (id) => setAnnotations((current) => current.filter((item) => item.id !== id));
  const beginPan = (event) => {
    if (effectiveTool !== "pan" || !stageRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    panRef.current = { x: event.clientX, y: event.clientY, left: stageRef.current.scrollLeft, top: stageRef.current.scrollTop };
  };
  const movePan = (event) => {
    if (!panRef.current || !stageRef.current) return;
    event.preventDefault();
    stageRef.current.scrollLeft = panRef.current.left - (event.clientX - panRef.current.x);
    stageRef.current.scrollTop = panRef.current.top - (event.clientY - panRef.current.y);
  };
  const endPan = () => { panRef.current = null; };

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (!stageRef.current) return;
      stageRef.current.scrollLeft = Math.max(0, (stageRef.current.scrollWidth - stageRef.current.clientWidth) / 2);
      stageRef.current.scrollTop = Math.max(0, (stageRef.current.scrollHeight - stageRef.current.clientHeight) / 2);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [zoom, view.id, planeWidth, planeHeight]);

  return (
    <section className={`advanced-chart-panel ${immersive ? "immersive" : ""} ${expanded ? "is-expanded" : ""} ${readOnly ? "is-readonly" : ""}`}>
      <div className="chart-toolbar chart-compact-toolbar">
        <div className="chart-tool-intro"><strong>차팅 도구</strong></div>
        <div className="tool-row">{toolOptions.map(({ id, label, Icon }) => <button type="button" key={id} disabled={readOnly && id !== "pan"} className={effectiveTool === id ? "active" : ""} onClick={() => setTool(id)} title={label}><Icon size={18} /><span>{label}</span></button>)}</div>
        {readOnly && <span className="chart-readonly-hint">편집을 시작하면 표시·메모 도구가 열립니다.</span>}
        <div className={`annotation-options active-tool-options ${usesSymptomOptions ? "has-mark-options" : "is-navigation-tool"}`}>
          <div className="active-tool-summary">
            <span className="active-tool-icon"><activeTool.Icon size={18} /></span>
            <div>
              <strong>{activeTool.label}</strong>
              <small>{readOnly ? "조회 중" : toolHelp[effectiveTool]}</small>
            </div>
          </div>
          {usesSymptomOptions && (
            <>
              <div className="option-group symptom-option-group">
                <span className="option-group-label">증상</span>
                <div className="symptom-palette">{palette.map((item) => <button key={item.id} type="button" className={symptomId === item.id ? "active" : ""} onClick={() => setSymptomId(item.id)}><i style={{ background: item.color }} />{item.label}</button>)}</div>
              </div>
              <div className="option-group severity-option-group">
                <div className="severity-control"><span>강도</span>{[1, 2, 3, 4, 5].map((level) => <button type="button" key={level} className={severity === level ? `active level-${level}` : ""} onClick={() => setSeverity(level)}>{level}</button>)}</div>
              </div>
            </>
          )}
          {effectiveTool === "brush" && <label className="brush-size tool-specific-option"><span>범위</span><input type="range" min="14" max="58" value={brushSize} onChange={(event) => setBrushSize(Number(event.target.value))} /></label>}
          {effectiveTool === "text" && <label className="chart-text-draft tool-specific-option"><span>직접 메모</span><textarea rows="2" value={textDraft} onChange={(event) => setTextDraft(event.target.value)} placeholder="예: 왼쪽 어깨 거상 시 당김" /><small>입력한 뒤 차트에서 위치를 누르세요.</small></label>}
        </div>
        <div className="chart-history-actions"><button type="button" disabled={readOnly || !annotations.length} onClick={() => setAnnotations((current) => current.slice(0, -1))}><ArrowCounterClockwise size={17} /> 실행 취소</button><button type="button" disabled={readOnly || !annotations.length} onClick={() => setAnnotations([])}><Eraser size={17} /> 전체 지우기</button></div>
      </div>
      <div className="chart-visual-area">
        <div className="chart-visual-heading"><div><h2>{view.label}</h2></div><button className="chart-compact-expand" type="button" onClick={() => setExpanded((current) => !current)}>{expanded ? <ArrowsIn size={16} /> : <ArrowsOut size={16} />}{expanded ? "큰 차트 닫기" : "차트 크게 열기"}</button></div>
        <div className={`chart-drawing-stage view-${view.id} ${effectiveTool === "pan" ? "is-panning" : ""}`}>
          <div ref={stageRef} className="chart-stage-scroll" onPointerDown={beginPan} onPointerMove={movePan} onPointerUp={endPan} onPointerCancel={endPan}>
            <div className="chart-stage-content" style={{ width: stageWidth, height: stageHeight }}>
              <div className="chart-image-plane" style={{ width: planeWidth, height: planeHeight }}>
                <img src={view.image} alt={`${view.label} 차팅 기준 이미지`} onLoad={(event) => setAssetSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
                <ChartDrawingCanvas view={view} annotations={annotations} setAnnotations={setAnnotations} tool={effectiveTool} readOnly={readOnly} symptom={symptom} severity={severity} brushSize={brushSize} textDraft={textDraft} onTextPlaced={() => setTextDraft("")} hiddenSymptoms={hiddenSymptoms} />
              </div>
            </div>
          </div>
          <div className="chart-zoom-controls" aria-label="차트 확대 및 축소"><button type="button" disabled={zoom <= 1} onClick={() => setZoomLevel(zoom - 0.25)} aria-label="축소"><Minus size={16} /></button><strong>{Math.round(zoom * 100)}%</strong><button type="button" disabled={zoom >= 2.25} onClick={() => setZoomLevel(zoom + 0.25)} aria-label="확대"><Plus size={16} /></button><button type="button" onClick={() => setZoom(1)}><ArrowsOut size={16} /> 전체 맞춤</button><button type="button" onClick={() => setExpanded((current) => !current)}>{expanded ? <ArrowsIn size={16} /> : <ArrowsOut size={16} />}{expanded ? "전체 화면 닫기" : "차팅 전체 화면"}</button></div>
        </div>
      </div>
      <aside className="layer-strip">
        <div className="layer-strip-heading"><span><SlidersHorizontal size={17} /> 표시 레이어</span></div>
        <div className="layer-buttons">{counts.map((item) => { const hidden = hiddenSymptoms.includes(item.id); return <button key={item.id} type="button" className={hidden ? "hidden" : ""} onClick={() => setHiddenSymptoms((current) => hidden ? current.filter((id) => id !== item.id) : [...current, item.id])}><i style={{ background: item.color }} />{item.label}<b>{item.count}</b>{hidden ? <EyeSlash size={15} /> : <Eye size={15} />}</button>; })}</div>
        <div className="chart-note-inspector"><div><NotePencil size={17} /><span>차트 메모</span><b>{textNotes.length}</b></div>{textNotes.length ? textNotes.map((note, index) => <label key={note.id}><span>메모 {index + 1}</span><textarea rows="2" value={note.text} readOnly={readOnly} onChange={(event) => patchTextNote(note.id, event.target.value)} /><button type="button" disabled={readOnly} onClick={() => removeAnnotation(note.id)} aria-label={`메모 ${index + 1} 삭제`}><X size={15} /></button></label>) : <p>텍스트 도구에서 문구를 입력한 뒤 차트에 배치할 수 있습니다.</p>}</div>
      </aside>
    </section>
  );
}

function RecommendationRail({ programs, selected, setSelected, role, onShowCustomer, onSave, readOnly = false }) {
  const isTherapist = role === "therapist";
  const visible = programs.filter((program) => program.active).slice(0, 4);
  const toggle = (id) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  return (
    <aside className="recommendation-rail">
      <div className="panel-heading"><div><h2>제안할 프로그램</h2></div></div>
      <div className="recommendation-list">{visible.map((program) => { const chosen = selected.includes(program.id); return <button key={program.id} type="button" disabled={readOnly} className={chosen ? "selected" : ""} onClick={() => toggle(program.id)}><span className="proposal-check">{chosen && <Check size={14} weight="bold" />}</span><div><small>{program.category || "프로그램"}</small><strong>{program.name}</strong><p>{program.description}</p><em>{program.duration}분 · {program.sessions}회{!isTherapist && ` · ${formatMoney(program.price)}`}</em></div></button>; })}</div>
      {isTherapist ? <button className="primary-button" type="button" disabled={readOnly || !selected.length || !onSave} onClick={onSave}>추천 후보 저장 <CheckCircle size={18} /></button> : <button className="primary-button" type="button" disabled={!selected.length} onClick={onShowCustomer}>고객 제안 보기 <ArrowRight size={18} /></button>}
    </aside>
  );
}

function CustomerProposal({ customer, programs, selected, onClose }) {
  const [mode, setMode] = useState("compare");
  const chosen = programs.filter((program) => selected.includes(program.id));
  const base = chosen[0] ?? programs[0];
  const plans = base ? [
    { label: "1회 관리", sessions: 1, cadence: "현재 상태 확인 중심", total: base.price },
    { label: "단기 집중", sessions: 4, cadence: "주 1회 권장", total: Math.round(base.price * 4 * 0.95 / 1000) * 1000 },
    { label: "정기 관리", sessions: base.sessions, cadence: "초기 집중 후 간격 조정", total: Math.round(base.price * base.sessions * 0.9 / 1000) * 1000 },
  ] : [];
  return (
    <div className="customer-mode-overlay" role="presentation" onMouseDown={onClose}>
      <section className="customer-proposal-sheet" role="dialog" aria-modal="true" aria-labelledby="customer-proposal-title" onMouseDown={(event) => event.stopPropagation()}>
        <header><div><span className="wordmark">BODY CONDITIONER</span><small>고객 설명 모드</small></div><button className="icon-button" type="button" onClick={onClose} aria-label="고객 설명 닫기"><X size={22} /></button></header>
        <div className="customer-proposal-heading"><span>{customer.name} 고객님을 위한 관리 방향</span><h2 id="customer-proposal-title">과장 없이 필요한 선택지만 설명드립니다.</h2><p>오늘 확인한 고민과 차팅 기록을 기준으로, 반응에 따라 관리 간격을 조정합니다.</p></div>
        <div className="proposal-mode-switch"><button type="button" className={mode === "single" ? "active" : ""} onClick={() => setMode("single")}>추천 프로그램</button><button type="button" className={mode === "compare" ? "active" : ""} onClick={() => setMode("compare")}>1회·집중·정기 비교</button></div>
        {mode === "single" ? <div className="customer-program-list">{chosen.map((program) => <article key={program.id}><span>{program.category}</span><h3>{program.name}</h3><p>{program.description}</p><dl><div><dt>시간</dt><dd>{program.duration}분</dd></div><div><dt>권장 횟수</dt><dd>{program.sessions}회</dd></div><div><dt>총 안내 금액</dt><dd>{formatMoney(program.price * program.sessions)}</dd></div></dl></article>)}</div> : <div className="dry-plan-grid">{plans.map((plan) => <article key={plan.label}><span>{plan.label}</span><strong>{plan.sessions}회</strong><p>{plan.cadence}</p><dl><div><dt>총 안내 금액</dt><dd>{formatMoney(plan.total)}</dd></div><div><dt>회당 환산</dt><dd>{formatMoney(Math.round(plan.total / plan.sessions))}</dd></div></dl></article>)}</div>}
        <div className="dry-proposal-note"><Sparkle size={20} /><p>위 구성은 시안용 예시입니다. 할인율이나 마감 문구 대신 관리 목적과 총 비용을 동일한 기준으로 보여줍니다.</p></div>
        <button className="primary-button" type="button" onClick={onClose}>관리사 화면으로 돌아가기</button>
      </section>
    </div>
  );
}

export function ChartWorkspace(props) {
  const initializationKey = getChartInitializationKey({
    customerId: props.customer?.id,
    visitId: props.visitId,
    chartSession: props.chartSession,
  });
  return <ChartWorkspaceSession key={initializationKey} {...props} />;
}

function ChartWorkspaceSession({ customer, visitId, programs, role, chartLayout, setChartLayout, voice, notify, chartSession, onSaveChartSession, onSaveProgramProposal, onDirtyChange, onPrepareExitChange, onNavigationSaveChange, editSessions = null, pcCompact = false }) {
  const initialStateRef = useRef(null);
  if (!initialStateRef.current) {
    initialStateRef.current = createChartWorkspaceInitialState({
      customer,
      visitId,
      chartSession,
      programs,
      demoMemo: "좌측 어깨 긴장과 아침 시간대 악관절 뻐근함을 호소함.",
      demoAnnotationsByView: initialAnnotations,
    });
  }
  const initialState = initialStateRef.current;
  const baselineRemoteSignatureRef = useRef(null);
  const baselineRemoteVersionRef = useRef(null);
  const baselineRecordRef = useRef(chartSession && (!chartSession.customerId || chartSession.customerId === customer.id) && (chartSession.visitId ?? null) === (visitId ?? null) ? chartSession : null);
  const mutationAllowedRef = useRef(true);
  const currentDraftRef = useRef(null);
  const dirtyRef = useRef(false);
  const saveFlightRef = useRef(null);
  if (!saveFlightRef.current) saveFlightRef.current = createSingleFlight();

  const [domain, setDomain] = useState(initialState.domain);
  const [activeViewId, setActiveViewId] = useState(initialState.activeViewId);
  const [records, setRecords] = useState(initialState.records);
  const [customFields, setCustomFields] = useState(initialState.customFields);
  const [memo, setMemo] = useState(initialState.memo);
  const [annotationsByView, setAnnotationsByView] = useState(initialState.annotationsByView);
  const [hiddenSymptoms, setHiddenSymptoms] = useState([]);
  const [selectedPrograms, setSelectedPrograms] = useState(initialState.selectedPrograms);
  const [customerMode, setCustomerMode] = useState(false);
  const [focusStep, setFocusStep] = useState("chart");
  const [utilityPanel, setUtilityPanel] = useState(null);
  const [measurementDirty, setMeasurementDirty] = useState(false);
  const [drawingTextDraft, setDrawingTextDraft] = useState("");
  const [assessment, setAssessment] = useState(initialState.assessment);
  const [saving, setSaving] = useState(false);
  const [pendingRemoteRefresh, setPendingRemoteRefresh] = useState(false);
  const workspaceRef = useRef(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [bodyViewPreference, setBodyViewPreference] = useState(null);
  // Choose the first measured default once. Fold/unfold only reflows the same
  // surface; it never replaces a therapist's presentation choice or draft.
  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return undefined;
    const update = () => {
      const width = workspace.getBoundingClientRect().width;
      if (width <= 0) return;
      setWorkspaceWidth(width);
      setBodyViewPreference((current) => current ?? resolveBodyChartPresentation(null, width));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);
  const bodyChartMode = resolveBodyChartPresentation(bodyViewPreference, workspaceWidth);
  const showBodyOverview = domain === "body" && bodyChartMode === "compare";

  const views = chartViews.filter((view) => view.domain === domain);
  const activeView = views.find((view) => view.id === activeViewId) ?? views[0];
  const activeAnnotations = annotationsByView[activeView.id] ?? [];
  const setActiveAnnotations = (updater) => {
    if (!mutationAllowedRef.current) return;
    setAnnotationsByView((current) => ({ ...current, [activeView.id]: typeof updater === "function" ? updater(current[activeView.id] ?? []) : updater }));
  };

  const currentDraft = useMemo(() => buildChartSessionDraft({
    visitId,
    domain,
    activeViewId,
    assessment,
    records,
    customFields,
    memo,
    annotationsByView,
    selectedPrograms,
  }), [activeViewId, annotationsByView, assessment, customFields, domain, memo, records, selectedPrograms, visitId]);
  // The saved baseline participates in rendering/dirty notifications. A mutable
  // ref here can skip the clean notification after consecutive async saves.
  const [baselineDraft, setBaselineDraft] = useState(currentDraft);
  if (!baselineRemoteSignatureRef.current) {
    baselineRemoteSignatureRef.current = getChartSessionRemoteSignature({
      customer,
      visitId,
      chartSession,
      programs,
      demoMemo: "좌측 어깨 긴장과 아침 시간대 악관절 뻐근함을 호소함.",
      demoAnnotationsByView: initialAnnotations,
    });
  }
  if (!baselineRemoteVersionRef.current) baselineRemoteVersionRef.current = getChartSessionRemoteVersion(chartSession);
  currentDraftRef.current = currentDraft;
  // Navigating between anatomy views is available to readers and is not an edit.
  const dirty = serializeChartSessionDraft(baselineDraft) !== serializeChartSessionDraft({ ...currentDraft, domain: baselineDraft.domain, activeViewId: baselineDraft.activeViewId });
  const workDirty = dirty || measurementDirty || !!drawingTextDraft.trim() || saving;
  dirtyRef.current = workDirty;

  const hydrateChartState = useCallback((state) => {
    setDomain(state.domain);
    setActiveViewId(state.activeViewId);
    setRecords(state.records);
    setCustomFields(state.customFields);
    setMemo(state.memo);
    setAnnotationsByView(state.annotationsByView);
    setSelectedPrograms(state.selectedPrograms);
    setAssessment(state.assessment);
    setHiddenSymptoms([]);
  }, []);

  const loadRecord = (record) => {
    // Acquiring the latest PC record must not jump away from the direction the
    // therapist just chose in the overview. Navigation is not record content.
    const nextState = {
      ...createChartWorkspaceInitialState({ customer, visitId, chartSession: record, programs }),
      domain: currentDraftRef.current.domain,
      activeViewId: currentDraftRef.current.activeViewId,
    };
    const nextDraft = buildChartSessionDraft({ visitId, ...nextState });
    baselineRecordRef.current = record;
    setBaselineDraft(nextDraft); currentDraftRef.current = nextDraft;
    baselineRemoteSignatureRef.current = getChartSessionRemoteSignature({ customer, visitId, chartSession: record, programs });
    baselineRemoteVersionRef.current = getChartSessionRemoteVersion(record);
    hydrateChartState(nextState); setPendingRemoteRefresh(false);
  };
  const resource = { customerId: customer.id, recordKind: "chartSession", recordId: visitId ? (baselineRecordRef.current?.id || `CHART-${visitId}`) : null };
  const editing = useRecordEditing({ api: visitId ? editSessions : null, resource,
    customerSyncEligible: isSyncEligibleCustomer(customer),
    draft: currentDraft, baseRecord: baselineRecordRef.current, dirty,
    onLoadRecord: loadRecord,
    onRestoreDraft: (saved) => {
      // Ordinary local recovery retains its original base; only a reviewed
      // comparison supplied by the shared bar may rebase against PC latest.
      const restoredBase = saved.baseRecord ?? null;
      const baseState = createChartWorkspaceInitialState({ customer, visitId, chartSession: restoredBase, programs });
      baselineRecordRef.current = restoredBase;
      setBaselineDraft(buildChartSessionDraft({ visitId, ...baseState }));
      baselineRemoteSignatureRef.current = getChartSessionRemoteSignature({ customer, visitId, chartSession: restoredBase, programs });
      baselineRemoteVersionRef.current = getChartSessionRemoteVersion(restoredBase);
      const recovered = buildChartSessionDraft({ ...saved.draft, visitId });
      currentDraftRef.current = recovered;
      hydrateChartState(recovered); setPendingRemoteRefresh(false);
    },
  });
  const editable = editing.editable && !saving;
  useExitDraftPreparation(onPrepareExitChange, async () => {
    if (saving || measurementDirty || drawingTextDraft.trim()) return false;
    return !dirty || await editing.prepareExitDraft() === true;
  });
  mutationAllowedRef.current = editable && !saveFlightRef.current.isActive();
  const guardedSetter = (setter) => (value) => { if (mutationAllowedRef.current) setter(value); };

  useEffect(() => {
    onDirtyChange?.(workDirty);
  }, [workDirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    if (!workDirty) return undefined;
    const preventUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [workDirty]);

  useEffect(() => {
    const incomingSignature = getChartSessionRemoteSignature({
      customer,
      visitId,
      chartSession,
      programs,
      demoMemo: "좌측 어깨 긴장과 아침 시간대 악관절 뻐근함을 호소함.",
      demoAnnotationsByView: initialAnnotations,
    });
    const incomingVersion = getChartSessionRemoteVersion(chartSession);
    if (isIncomingChartRemoteOlder(incomingVersion, baselineRemoteVersionRef.current)) return;
    const decision = decideDraftHydration({
      incomingSignature,
      baselineSignature: baselineRemoteSignatureRef.current,
      dirty: dirtyRef.current,
      saving,
    });
    if (decision === "ignore") return;
    if (decision === "defer") {
      setPendingRemoteRefresh(true);
      return;
    }
    const nextState = createChartWorkspaceInitialState({
      customer,
      visitId,
      chartSession,
      programs,
      demoMemo: "좌측 어깨 긴장과 아침 시간대 악관절 뻐근함을 호소함.",
      demoAnnotationsByView: initialAnnotations,
    });
    const nextDraft = buildChartSessionDraft({ visitId, ...nextState });
    hydrateChartState(nextState);
    baselineRecordRef.current = chartSession;
    setBaselineDraft(nextDraft);
    baselineRemoteSignatureRef.current = incomingSignature;
    baselineRemoteVersionRef.current = incomingVersion;
    setPendingRemoteRefresh(false);
  }, [chartSession, customer, dirty, hydrateChartState, programs, saving, visitId]);

  const saveChart = async ({ navigationCurrent } = {}) => {
    if (!onSaveChartSession || saving || navigationCurrent && !navigationCurrent()) return false;
    const draftToSave = currentDraftRef.current;
    const baseRecordToSave = baselineRecordRef.current;
    const draftToSaveSignature = serializeChartSessionDraft(draftToSave);
    let localCanonicalSave = false;
    const saveRequest = saveFlightRef.current.start(async () => {
      const fence = await editing.prepareSave();
      localCanonicalSave = fence?.localOperation === true;
      if (navigationCurrent && !navigationCurrent()) return false;
      if (editing.enabled && !fence) {
        if (navigationCurrent) throw new Error("차팅 저장 권한을 확인한 뒤 다시 시도해 주세요.");
        const local = await editing.saveSeparate();
        notify("차팅 별도 초안을 이 기기에 보관했습니다. PC 기록은 변경하지 않았습니다.");
        return local;
      }
      const saved = await onSaveChartSession({
        ...draftToSave,
        expectedRevision: Number(baseRecordToSave?.revision ?? 0),
        ...(fence && !fence.localOperation ? { editFence: fence } : {}),
      });
      if (!saved) throw new Error("차팅 저장 결과를 확인하지 못했습니다. 입력은 유지됩니다.");
      return saved;
    });
    if (!saveRequest) return false;
    mutationAllowedRef.current = false;
    setSaving(true);
    try {
      const saved = await saveRequest;
      if (!saved || saved.localDraftOnly) return saved;
      if (shouldReplaceDraftAfterSave({
        savedDraftSignature: draftToSaveSignature,
        currentDraftSignature: serializeChartSessionDraft(currentDraftRef.current),
      })) {
        setBaselineDraft(currentDraftRef.current);
        setPendingRemoteRefresh(false);
      } else {
        setBaselineDraft(draftToSave);
      }
      if (saved) {
        baselineRecordRef.current = saved;
        baselineRemoteSignatureRef.current = getChartSessionRemoteSignature({
          customer,
          visitId,
          chartSession: saved,
          programs,
          demoMemo: "좌측 어깨 긴장과 아침 시간대 악관절 뻐근함을 호소함.",
          demoAnnotationsByView: initialAnnotations,
        });
        baselineRemoteVersionRef.current = getChartSessionRemoteVersion(saved);
      }
      notify("차팅 기록을 이 기기에 저장했습니다.");
      if (draftToSave.selectedPrograms.length && onSaveProgramProposal && (!navigationCurrent || navigationCurrent())) {
        try {
          await Promise.all(draftToSave.selectedPrograms.map((programId) => {
            const program = programs.find((item) => String(item.id) === String(programId));
            if (!program) return Promise.resolve(null);
            return onSaveProgramProposal({ customerId: customer.id, visitId, programId: String(program.id),
              programNameSnapshot: program.name, programCategorySnapshot: program.category,
              durationSnapshot: program.duration, listPriceSnapshot: program.price,
              concernSnapshot: customer.concern, goalSnapshot: draftToSave.assessment, status: "presented" });
          }));
        } catch { notify("차팅은 저장됐지만 추천 프로그램 기록은 저장하지 못했습니다. 추천을 다시 확인해 주세요."); }
      }
      if (editing.enabled) {
        if (localCanonicalSave) {
          await editing.saved(draftToSave);
        } else {
          try {
            const latest = await editSessions.synchronize(resource);
            if (latest?.ack?.ready) await editing.saved(draftToSave);
          } catch { notify("기기 저장 완료 · PC 반영은 연결 후 확인합니다. 별도 초안도 유지합니다."); }
        }
      }
      return saved;
    } catch (error) {
      notify(error?.message ?? "차팅 저장 중 오류가 발생했습니다.");
      return false;
    } finally {
      setSaving(false);
    }
  };
  const navigationSave = useRef(null);
  navigationSave.current = async navigationCurrent => {
    if (!editable || measurementDirty || drawingTextDraft.trim()) return false;
    const before = serializeChartSessionDraft(currentDraftRef.current);
    const saved = await saveChart({ navigationCurrent });
    return !!saved && !saved.localDraftOnly && navigationCurrent()
      && before === serializeChartSessionDraft(currentDraftRef.current);
  };
  useLayoutEffect(() => {
    if (!onNavigationSaveChange) return;
    onNavigationSaveChange(current => navigationSave.current(current));
    return () => onNavigationSaveChange(null);
  }, [onNavigationSaveChange]);

  const changeDomain = (next) => {
    setDomain(next);
    setActiveViewId(chartViews.find((view) => view.domain === next)?.id ?? "front");
    setHiddenSymptoms([]);
  };
  const openBodyView = (viewId) => {
    setActiveViewId(viewId);
    setBodyViewPreference("single");
  };

  const quickPanel = <fieldset className="record-edit-fields" disabled={!editable}><QuickRecordPanel view={activeView} records={records} setRecords={guardedSetter(setRecords)} customFields={customFields} setCustomFields={guardedSetter(setCustomFields)} memo={memo} setMemo={guardedSetter(setMemo)} /></fieldset>;
  // Keep the one editing panel mounted while comparing, including its unplaced
  // text, active tool and zoom. The overview has no mutation callback.
  const chartPanel = <div className="chart-body-surface" data-body-chart-mode={domain === "body" ? bodyChartMode : undefined}>
    <div className="chart-single-surface" hidden={showBodyOverview} aria-hidden={showBodyOverview || undefined}>
      <ChartPanel view={activeView} annotations={activeAnnotations} setAnnotations={setActiveAnnotations} domain={domain} hiddenSymptoms={hiddenSymptoms} setHiddenSymptoms={setHiddenSymptoms} textDraft={drawingTextDraft} setTextDraft={setDrawingTextDraft} immersive readOnly={!editable} />
    </div>
    {showBodyOverview && <BodyChartOverview views={views} annotationsByView={annotationsByView} hiddenSymptoms={hiddenSymptoms} onOpenView={openBodyView} workspaceWidth={workspaceWidth} />}
  </div>;
  const recommendation = <RecommendationRail programs={programs} selected={selectedPrograms} setSelected={guardedSetter(setSelectedPrograms)} role={role} onShowCustomer={() => { setUtilityPanel(null); setCustomerMode(true); }} onSave={saveChart} readOnly={!editable} />;

  useEffect(() => {
    if (chartLayout === "all") setChartLayout("detail");
  }, [chartLayout, setChartLayout]);

  return (
    <div ref={workspaceRef} className={`chart-workspace-v2 layout-${chartLayout === "all" ? "detail" : chartLayout} ${domain === "body" ? "has-body-chart-mode" : ""}${pcCompact ? " pc-compact-detail" : ""}`}>
      <header className="customer-context-header chart-v2-header">
        <div className="customer-context"><span className="avatar"><UserCircle size={38} weight="light" /></span><div><h1>{customer.name} · {customer.visit}</h1><p>{customer.gender} · {customer.age}세 <i /> {customer.birth}</p></div></div>
        <div className="chart-header-actions"><label className="assessment-select"><span>기록 구분</span><select value={assessment} disabled={!editable} onChange={(event) => guardedSetter(setAssessment)(event.target.value)}><option>일반 기록</option><option>최초 평가</option><option>중간 평가</option><option>최종 평가</option></select></label>{pendingRemoteRefresh && <span className="history-dirty-badge" role="status">PC 변경 수신 · 내 초안 유지</span>}<button className="secondary-button compact chart-measurement-action" type="button" onClick={() => setUtilityPanel("measurements")}><Ruler size={18} /> 측정값{measurementRows(records).length ? ` ${measurementRows(records).length}` : ""}</button><button className="primary-button compact" type="button" disabled={!editable} onClick={saveChart}><CheckCircle size={18} /> {saving ? "저장 중" : editing.mode === "local" ? "별도 초안 보관" : "차팅 저장"}</button>{chartLayout !== "focus" && <div className="header-chart-utilities"><button type="button" onClick={() => setUtilityPanel("quick")}><NotePencil size={17} /> 요약</button><button type="button" onClick={() => setUtilityPanel("recommend")}><SidebarSimple size={17} /> 추천</button></div>}<div className="layout-quick-switch"><button type="button" className={chartLayout !== "focus" ? "active" : ""} onClick={() => setChartLayout("detail")}>상세 차팅</button><button type="button" className={chartLayout === "focus" ? "active" : ""} onClick={() => setChartLayout("focus")}>단계형</button></div></div>
      </header>
      <div className="chart-edit-coordination">
        <VoiceDock voice={voice} scope={visitId ? { kind: "visit", customerId: customer.id, visitId } : null} compact reviewOnly={pcCompact && !voice.canRecord} />
        <RecordEditBar editing={{ ...editing, busy: editing.busy || saving }} recordKind="chartSession" onHandoff={() => dirtyRef.current ? saveChart() : Promise.resolve({ unchanged: true })} />
      </div>
      <div className="domain-view-nav">
        <nav className="domain-tabs" aria-label="관리 분야">{chartDomains.map((item) => <button key={item.id} type="button" className={domain === item.id ? "active" : ""} onClick={() => changeDomain(item.id)}><strong>{item.label}</strong><small>{item.helper}</small></button>)}</nav>
        {domain === "body" ? <div className="body-chart-view-controls">
          <nav className="body-chart-mode-switch" aria-label="체형 보기 방식">
            <button type="button" className={showBodyOverview ? "active" : ""} aria-pressed={showBodyOverview} onClick={() => setBodyViewPreference("compare")}>전체 비교</button>
            <button type="button" className={!showBodyOverview ? "active" : ""} aria-pressed={!showBodyOverview} onClick={() => setBodyViewPreference("single")}>한 부위 크게</button>
          </nav>
          {!showBodyOverview && <nav className="view-tabs" aria-label="차트 방향">{views.map((view) => <button key={view.id} type="button" className={activeView.id === view.id ? "active" : ""} onClick={() => openBodyView(view.id)}>{view.label}</button>)}</nav>}
        </div> : <nav className="view-tabs" aria-label="차트 방향">{views.map((view) => <button key={view.id} type="button" className={activeView.id === view.id ? "active" : ""} onClick={() => setActiveViewId(view.id)}>{view.label}</button>)}</nav>}
      </div>

      {chartLayout !== "focus" ? (
        <div className="detail-chart-layout">
          {chartPanel}
        </div>
      ) : (
        <div className="focused-chart-layout">
          <nav className="focus-step-nav">{[{ id: "chart", label: "1. 상세 차팅" }, { id: "quick", label: "2. 요약·메모" }, { id: "proposal", label: "3. 프로그램 추천" }].map((item) => <button key={item.id} type="button" className={focusStep === item.id ? "active" : ""} onClick={() => setFocusStep(item.id)}>{item.label}</button>)}</nav>
          <div className={`focus-surface ${focusStep === "chart" ? "chart-step" : ""}`}>{focusStep === "chart" && chartPanel}{focusStep === "quick" && quickPanel}{focusStep === "proposal" && recommendation}</div>
          <footer className="focus-footer"><span className="chart-step-position">{focusStep === "chart" ? "1 / 3 · 차팅" : focusStep === "quick" ? "2 / 3 · 요약·메모" : "3 / 3 · 프로그램 추천"}</span><button className="primary-button" type="button" onClick={() => setFocusStep((current) => current === "chart" ? "quick" : current === "quick" ? "proposal" : "chart")}>{focusStep === "proposal" ? "처음으로" : "다음 단계"} <ArrowRight size={18} /></button></footer>
        </div>
      )}

      {utilityPanel && <ChartUtilityDialog title={utilityPanel === "measurements" ? "방문 측정값" : utilityPanel === "quick" ? "요약 기록·상담 메모" : "프로그램 제안"} onClose={() => setUtilityPanel(null)}>
        {utilityPanel === "measurements" ? <ChartMeasurements records={records} viewId={activeView.id} editable={editable} onDirtyChange={setMeasurementDirty} onCancel={() => setUtilityPanel(null)} onApply={(next) => { guardedSetter(setRecords)(next); setMeasurementDirty(false); setUtilityPanel(null); }} /> : utilityPanel === "quick" ? quickPanel : recommendation}
      </ChartUtilityDialog>}
      {customerMode && <CustomerProposal customer={customer} programs={programs} selected={selectedPrograms} onClose={() => setCustomerMode(false)} />}
    </div>
  );
}
