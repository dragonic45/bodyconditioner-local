import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Eraser, Hand, PaintBrushBroad, Plus, TextT } from '@phosphor-icons/react';
import { Drawing } from './TimelineDrawing.jsx';

const tools = [['pan', '보기', Hand], ['point', '포인트', Plus], ['brush', '그리기', PaintBrushBroad], ['line', '화살표', ArrowUpRight], ['text', '그림 메모', TextT], ['eraser', '지우개', Eraser]];

// All directions share the approved renderer and one authored-record draft.
export function DocumentDrawingWorkspace({ views, view, onSelectView, content, change, tool, setTool, symptom, severity, textDraft, onTextPlaced, onTextEdit, zoom, setZoom, controlsTarget = null, toolsTarget = null, pairedBodyViews = false, surveyForm = null }) {
  const root = useRef(null);
  const [wide, setWide] = useState(false);
  const [pairFits, setPairFits] = useState(false);
  const [preferAll, setPreferAll] = useState(true);
  const [brushSize, setBrushSize] = useState(24);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      // Measure usable space, not device identity; narrow/folded windows keep
      // one large editable image without changing the draft or chosen tool.
      setWide(entry.contentRect.width >= 900);
      setPairFits(entry.contentRect.width >= 480);
    });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  const pair = pairedBodyViews && !wide && pairFits && view.domain === 'body';
  const canShowAll = (wide || pair) && view.domain === 'body';
  const showAll = canShowAll && preferAll;
  const shown = showAll ? pair ? views.filter(item => ['front', 'back'].includes(item.id)) : views : [view];
  const label = (item) => item.label.replace('체형 ', '');
  const choose = (id) => { if (canShowAll) setPreferAll(false); onSelectView(id); setZoom(1); };
  const controls = content => controlsTarget ? createPortal(content, controlsTarget) : content;
  const toolControls = <div className="dc-drawing-tools" role="toolbar" aria-label="그림 도구">{tools.map(([value, title, Icon]) => <button type="button" key={value} aria-label={title} title={title} aria-pressed={tool === value} onClick={() => { setTool(value); if (value === 'text') onTextEdit?.(); }}><Icon size={23} /><span>{title}</span></button>)}
    <label className="dn-brush-width">브러시 굵기<select aria-label="브러시 굵기" disabled={tool !== 'brush'} value={brushSize} onChange={event => setBrushSize(Number(event.target.value))}>{[8, 16, 24, 36, 48, 58].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
  </div>;

  return <div className="dn-drawing-editor" ref={root}>
    {controls(<div className="dc-image-options">
      <div className="dc-views" role="group" aria-label="그림 방향">
        {canShowAll && <button aria-pressed={showAll} onClick={() => { setPreferAll(true); setZoom(1); }}>{pair ? '앞·뒤 함께' : '전체 방향'}</button>}
        {views.map((item) => <button key={item.id} aria-pressed={!showAll && view.id === item.id} onClick={() => choose(item.id)}>{label(item)}</button>)}
      </div>
      <label>확대<select aria-label="그림 확대" value={zoom} onChange={(event) => setZoom(Number(event.target.value))}><option value="1">맞춤</option><option value="1.5">150%</option><option value="2">200%</option></select></label>
    </div>)}
    <div className="dc-drawing-workspace">
      {toolsTarget ? createPortal(toolControls, toolsTarget) : controls(toolControls)}
      <div className={`dn-drawing-panes ${showAll ? 'is-multiview' : 'is-single'}${showAll && pair ? ' is-front-back' : ''}`} aria-label={showAll ? pair ? '체형 앞·뒤 함께 편집' : '체형 전체 방향 편집' : `${view.label} 편집`}>
        {shown.map((item) => <section key={item.id} className={`dn-drawing-pane pane-${item.id}`} aria-label={`${item.label} 작업 영역`}>
          {showAll && <header><h3>{label(item)}</h3><small>{(content.drawings[item.id] ?? []).length}개 표시</small></header>}
          <Drawing view={item} content={content} change={change} tool={tool} setTool={setTool} symptom={symptom} severity={severity} textDraft={textDraft} onTextPlaced={onTextPlaced} zoom={zoom} brushSize={brushSize} surveyForm={surveyForm} />
        </section>)}
      </div>
    </div>
  </div>;
}
