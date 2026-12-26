// Original anatomy assets, normalized coordinates and masking renderer.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChartDrawingCanvas } from "../ChartWorkspace.jsx";
import { surveyDrawingMarks } from './chartSurveyReference.js';

export function Drawing({ view, content, change, tool, setTool, symptom, severity, textDraft, onTextPlaced, zoom, brushSize = 24, viewportPosition, onViewportPosition, surveyForm = null }) {
  const area = useRef(null);
  const [box, setBox] = useState({ width: 440, height: 620 });
  const [ratio, setRatio] = useState(2 / 3);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(area.current);
    return () => observer.disconnect();
  }, []);
  const width = Math.max(120, Math.min(box.width - 32, (box.height - 32) * ratio)) * zoom;
  const height = width / ratio;
  const annotations = content.drawings[view.id] ?? [];
  const surveyMarks = surveyDrawingMarks(surveyForm, view.id);
  useLayoutEffect(() => {
    const element = area.current;
    if (!element || !viewportPosition) return;
    element.scrollLeft = viewportPosition.x * Math.max(0, element.scrollWidth - element.clientWidth);
    element.scrollTop = viewportPosition.y * Math.max(0, element.scrollHeight - element.clientHeight);
  }, [viewportPosition, width, height, box.width, box.height]);
  const moved = event => {
    if (!onViewportPosition) return;
    const element = event.currentTarget, horizontal = element.scrollWidth - element.clientWidth, vertical = element.scrollHeight - element.clientHeight;
    // A hidden narrow-screen lane must not reset the shared position to zero.
    if (!element.clientWidth || !element.clientHeight) return;
    const x = horizontal > 0 ? element.scrollLeft / horizontal : viewportPosition?.x ?? 0;
    const y = vertical > 0 ? element.scrollTop / vertical : viewportPosition?.y ?? 0;
    if (Math.abs(x - (viewportPosition?.x ?? 0)) > .002 || Math.abs(y - (viewportPosition?.y ?? 0)) > .002) onViewportPosition({ x, y });
  };
  return <div className={`dc-drawing-viewport ${tool === "pan" ? "is-reading" : "is-drawing"}`} ref={area}
    tabIndex={onViewportPosition ? 0 : undefined} aria-label={onViewportPosition ? `${view.label} 비교 그림 · 방향키로 이동` : undefined} onScroll={moved}>
    <div className="dc-image-scroll" style={{ minWidth: Math.max(box.width, width + 32), minHeight: Math.max(box.height, height + 32) }}>
      <div className="dc-image-plane" style={{ width, height }}>
        <img src={view.image} alt={view.label} draggable={false} onLoad={(event) => setRatio(event.target.naturalWidth / event.target.naturalHeight)} />
        <ChartDrawingCanvas view={view} tool={tool} annotations={annotations}
          setAnnotations={(updater, historyGroup) => {
            const transform = doc => ({ ...doc, drawings: { ...doc.drawings,
              [view.id]: typeof updater === "function" ? updater(doc.drawings[view.id] ?? []) : updater } });
            // Keep publishing recoverable drafts during a drag; only its undo
            // boundary is grouped. This metadata never enters chart content.
            transform.historyGroup = historyGroup;
            change(transform);
          }}
          symptom={symptom} severity={severity} brushSize={brushSize} textDraft={textDraft}
          onTextPlaced={() => { onTextPlaced?.(); setTool("pan"); }} hiddenSymptoms={[]} readOnly={tool === "pan"} />
        {surveyMarks.length > 0 && <div className="dc-survey-mark-layer" role="img" aria-label={`${view.label} 설문 표시 ${surveyMarks.length}곳`}>
          {surveyMarks.map((mark, index) => <span key={index} style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%` }} />)}
        </div>}
      </div>
    </div>
  </div>;
}
