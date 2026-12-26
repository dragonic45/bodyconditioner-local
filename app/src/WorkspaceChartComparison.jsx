import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Minus, Plus } from "@phosphor-icons/react";
import { chartViews } from "./data.js";
import { chartAnnotations, chartComparisonViews, differentChartAnnotations } from "./workspaceChartComparison.js";
import "./workspaceChartComparison.css";

// Keep the production chart editor lazily loaded, just as in the main workspace.
const ChartDrawingCanvas = lazy(() => import("./ChartWorkspace.jsx").then((module) => ({ default: module.ChartDrawingCanvas })));

export function WorkspaceChartComparison({ local, hub, title }) {
  const rootRef = useRef(null);
  const [wide, setWide] = useState(false);
  const [side, setSide] = useState("auto");
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const [viewId, setViewId] = useState("");
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const root = rootRef.current;
    const update = () => setWide(root.getBoundingClientRect().width >= 700);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  const views = chartComparisonViews(chartViews, local, hub);
  const view = views.find((item) => item.id === viewId) ?? views[0];
  const localAnnotations = chartAnnotations(local, view?.id);
  const hubAnnotations = chartAnnotations(hub, view?.id);
  const different = differentChartAnnotations(localAnnotations, hubAnnotations);
  const visibleSide = side === "auto" ? (wide ? "both" : "local") : !wide && side === "both" ? "local" : side;
  const sides = visibleSide === "both" ? ["local", "hub"] : [visibleSide];
  return <section ref={rootRef} className="workspace-chart-comparison" aria-label="겹친 차팅 그림 비교">
    {title && <h4 className="workspace-chart-record-title">{title}</h4>}
    <div className="workspace-chart-controls">
      <div className="workspace-chart-switch" aria-label="비교할 기기">
        {wide && <button type="button" aria-pressed={visibleSide === "both"} onClick={() => setSide("both")}>나란히</button>}
        <button type="button" aria-pressed={visibleSide === "local"} onClick={() => setSide("local")}>이 기기</button>
        <button type="button" aria-pressed={visibleSide === "hub"} onClick={() => setSide("hub")}>PC 기록</button>
      </div>
      <button type="button" className="workspace-chart-difference" aria-pressed={differencesOnly} onClick={() => setDifferencesOnly((value) => !value)}>차이만 보기{differencesOnly ? " 켜짐" : ""}</button>
    </div>
    <p className="workspace-chart-explanation">조회 전용입니다. {differencesOnly ? "동일한 표시는 숨기고 다른 표시만 원래 색으로 보여줍니다. 어느 쪽이 최신인지를 뜻하지는 않습니다." : "양쪽 원본의 위치·색·강도를 그대로 비교합니다."}</p>
    <div className="workspace-chart-controls">
      <label>그림 방향<select value={view?.id ?? ""} onChange={(event) => setViewId(event.target.value)}>{views.map((item) => <option value={item.id} key={item.id}>{item.label}</option>)}</select></label>
      <div className="workspace-chart-zoom"><button type="button" disabled={zoom <= 1} onClick={() => setZoom((value) => Math.max(1, value - 0.5))} aria-label="비교 그림 축소"><Minus size={17} /></button><span>{Math.round(zoom * 100)}%</span><button type="button" disabled={zoom >= 2} onClick={() => setZoom((value) => Math.min(2, value + 0.5))} aria-label="비교 그림 확대"><Plus size={17} /></button></div>
    </div>
    <div className={`workspace-chart-pair${sides.length === 2 && wide ? " is-wide" : ""}`}>
      {sides.map((key) => {
        const record = key === "local" ? local : hub;
        const annotations = differencesOnly ? different[key] : key === "local" ? localAnnotations : hubAnnotations;
        const title = key === "local" ? "이 기기의 그림" : "PC에 보관된 그림";
        return <section key={key} className="workspace-chart-side" aria-label={title}>
          <h4>{title}<small>{record ? `${annotations.length}개 표시` : "이쪽에는 기록 없음"}</small></h4>
          {view && record ? <>
            <div className="workspace-chart-scroll" tabIndex={0} aria-label={`${title} 확대 영역 · 스크롤로 이동`}>
              <div className="workspace-chart-plane" style={{ width: `${zoom * 100}%` }}>
                <img src={view.image} alt={`${view.label} 기준도`} />
                <Suspense fallback={<span className="workspace-chart-loading" role="status">저장된 표시를 불러오는 중입니다.</span>}><ChartDrawingCanvas key={view.id} view={view} annotations={annotations} tool="pan" readOnly hiddenSymptoms={[]} readOnlyLabel={`${title} ${view.label} · ${annotations.length}개 표시 · 조회 전용`} /></Suspense>
              </div>
            </div>
            <details className="workspace-chart-annotation-list"><summary>표시 내용 읽기 · {annotations.length}개</summary>{annotations.length ? <ul>{annotations.map((item, index) => <li key={`${item.id}:${index}`}>{item.label || item.text || "차팅 표시"}{item.severity ? ` · 강도 ${item.severity}` : ""}{item.tool === "text" && item.text !== item.label ? ` · ${item.text}` : ""}</li>)}</ul> : <p>{differencesOnly ? "이 방향에는 서로 다른 표시가 없습니다." : "이 방향에 저장된 표시가 없습니다."}</p>}</details>
          </> : <p>비교할 그림이 없습니다. 기록 추가·삭제 여부를 아래 내용에서 확인해주세요.</p>}
        </section>;
      })}
    </div>
  </section>;
}
