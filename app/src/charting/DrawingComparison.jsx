import { useState } from "react";
import { Drawing } from "./TimelineDrawing.jsx";
import { canonicalizeJson } from "../domain/deviceSync.js";

const signature = mark => canonicalizeJson(Object.fromEntries(Object.entries(mark).filter(([key]) => !["id", "createdAt", "updatedAt"].includes(key))));
const originLabel = { pc: "PC", mobile: "휴대폰" };
export function DrawingComparison({ records, views, currentView }) {
  const days = [...new Set(records.filter(r => ["pc", "mobile"].includes(r.origin)).map(r => r.date))].sort().reverse();
  const [chosenDate, setDate] = useState(days[0] ?? ""), [selected, setSelected] = useState({}), [viewId, setViewId] = useState(currentView.id);
  const [onlyDifferent, setOnlyDifferent] = useState(false), [zoom, setZoom] = useState(1);
  const [position, setPosition] = useState({ x: .5, y: 0 }), [narrowSide, setNarrowSide] = useState("pc");
  const date = days.includes(chosenDate) ? chosenDate : days[0];
  const view = views.find(v => v.id === viewId) ?? currentView;
  const candidates = type => records.filter(r => r.origin === type && r.date === date).sort((a, b) => b.at.localeCompare(a.at));
  const find = type => candidates(type).find(r => r.id === selected[type]) ?? candidates(type)[0];
  const pc = find("pc"), mobile = find("mobile");
  const marks = r => r?.draft.content.drawings[view.id] ?? [];
  const otherMarks = type => new Set(marks(type === "pc" ? mobile : pc).map(signature));
  return <section className="dn-picture-compare" aria-label="PC·휴대폰 그림 원문 비교">
    <div className="dc-image-options"><label>비교 날짜<select value={date ?? ""} onChange={e => { setDate(e.target.value); setSelected({}); }}>{days.map(d => <option key={d}>{d}</option>)}</select></label>
      <label>같은 방향<select value={view.id} onChange={e => { setViewId(e.target.value); setPosition({ x: .5, y: 0 }); }}>{views.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}</select></label>
      <label>확대<select value={zoom} onChange={e => setZoom(Number(e.target.value))}><option value="1">맞춤</option><option value="1.5">150%</option><option value="2">200%</option></select></label>
      <label><input type="checkbox" checked={onlyDifferent} onChange={e => setOnlyDifferent(e.target.checked)} disabled={!pc || !mobile} />다른 표시만</label>
      <button type="button" className="quiet-button" onClick={() => { setZoom(1); setPosition({ x: .5, y: 0 }); }}>전체 맞춤</button>
    </div>
    <div className="dn-picture-narrow-switch" role="group" aria-label="비교 원본 선택">{["pc", "mobile"].map(type => <button type="button" key={type} aria-pressed={narrowSide === type} onClick={() => setNarrowSide(type)}>{originLabel[type]} 원본</button>)}</div>
    <div className="dn-picture-comparison-columns">{["pc", "mobile"].map(type => {
      const record = find(type), original = marks(record), differences = original.filter(m => !otherMarks(type).has(signature(m)));
      const shown = onlyDifferent && pc && mobile ? differences : original;
      return <section key={type} className={narrowSide === type ? "is-narrow-active" : ""}><header><h3>{originLabel[type]}</h3><select aria-label={`${originLabel[type]} 작성본 선택`} value={record?.id ?? ""} disabled={!record}
        onChange={e => setSelected({ ...selected, [type]: e.target.value })}>{!record && <option value="">받은 작성본 없음</option>}{candidates(type).map(r => <option key={r.id} value={r.id}>{r.author} · {new Date(r.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}{r.draft.baseRevision === 0 ? " · 저장 전" : ""}</option>)}</select></header>
        {record ? <><small>전체 {original.length}개{pc && mobile ? ` · 다른 표시 ${differences.length}개` : " · 반대쪽 기록 미수신"}</small><div className="dn-picture-comparison-canvas"><Drawing view={view} content={{ drawings: { [view.id]: shown } }} tool="pan" zoom={zoom} viewportPosition={position} onViewportPosition={setPosition} /></div></>
          : <p className="dn-empty">이 날짜의 {originLabel[type]} 작성본을 아직 받지 못했습니다.</p>}
      </section>;
    })}</div>
    <small>양쪽 방향·확대·이동 위치가 함께 바뀝니다. 원본과 작성 중 내용은 변경하지 않습니다.</small>
  </section>;
}
