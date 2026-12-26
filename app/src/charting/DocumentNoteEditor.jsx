import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarPlus, ArrowClockwise, ArrowCounterClockwise, MagicWand, TextB, TextAa, FloppyDisk } from "@phosphor-icons/react";
import { blockAt, expandMacro, fontSize, fontPoints, fontPixels, formatRange, INK, macroCandidates, replaceRange, textOf } from "./textTools.js";

const unique = () => crypto.randomUUID();
const escapeHtml = (text) => text.replace(/[&<>"']/g, (value) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[value]));
const html = (blocks) => blocks.map((block) => `<p data-note-block="${escapeHtml(block.id)}" data-bold="${!!block.bold}" data-color="${INK[block.color] ? block.color : "ink"}" data-size="${fontSize(block.size)}" style="font-weight:${block.bold ? 700 : 400};color:${INK[block.color] ?? INK.ink};font-size:${fontSize(block.size)}px">${escapeHtml(block.text) || "<br>"}</p>`).join("");
const nodeText = (node) => {
  if (node.nodeType === 3) return node.textContent.replaceAll("\u00a0", " ");
  if (node.nodeName === "BR") return "\n";
  if (node.childNodes.length === 1 && node.firstChild.nodeName === "BR") return "";
  return [...node.childNodes].map(nodeText).join("");
};
function readBlocks(root, fallback) {
  const seen = new Set();
  const blocks = [...root.childNodes].flatMap((node) => nodeText(node).split("\n").map((text, index) => {
    let id = index === 0 && node.dataset?.noteBlock;
    if (!id || seen.has(id)) id = unique();
    seen.add(id);
    return { id, text, kind: "paragraph", bold: node.dataset ? node.dataset.bold === "true" : fallback.bold,
      color: INK[node.dataset?.color] ? node.dataset.color : fallback.color ?? "ink", size: fontSize(node.dataset?.size ?? fallback.size) };
  }));
  return blocks.length ? blocks : [{ id: unique(), text: "", kind: "paragraph", bold: false, color: "ink", size: 16 }];
}
function selectionOffsets(root, previous) {
  const selection = window.getSelection();
  if (!selection.rangeCount || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return previous;
  function point(node, offset) {
    if (node === root) return [...root.childNodes].slice(0, offset).reduce((sum, child) => sum + nodeText(child).length + 1, 0);
    let top = node;
    while (top.parentNode !== root) top = top.parentNode;
    const prior = [...root.childNodes].slice(0, [...root.childNodes].indexOf(top)).reduce((sum, child) => sum + nodeText(child).length + 1, 0);
    const range = document.createRange(); range.selectNodeContents(top); range.setEnd(node, offset);
    return prior + range.toString().length;
  }
  const a = point(selection.anchorNode, selection.anchorOffset), b = point(selection.focusNode, selection.focusOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}
function restoreSelection(root, selection) {
  function point(offset) {
    const nodes = [...root.children];
    for (let i = 0; i < nodes.length; i++) {
      const length = nodes[i].textContent.length;
      if (offset <= length || i === nodes.length - 1) return [nodes[i].firstChild?.nodeType === 3 ? nodes[i].firstChild : nodes[i], Math.min(offset, length)];
      offset -= length + 1;
    }
    return [root, 0];
  }
  const range = document.createRange(); range.setStart(...point(selection.start)); range.setEnd(...point(selection.end));
  const current = window.getSelection(); current.removeAllRanges(); current.addRange(range);
}

function revealCaret(root) {
  const selection = window.getSelection(), scroller = root.closest('[data-chart-text-scroll]') ?? root.closest('main');
  if (!selection?.rangeCount || !scroller || !root.contains(selection.focusNode)) return;
  const range = selection.getRangeAt(0).cloneRange(); range.collapse(false);
  let caret = range.getBoundingClientRect();
  if (!caret.height) caret = (selection.focusNode.nodeType === 3 ? selection.focusNode.parentElement : selection.focusNode).getBoundingClientRect();
  const bounds = scroller.getBoundingClientRect(), margin = 24;
  if (caret.bottom > bounds.bottom - margin) scroller.scrollBy({ top: caret.bottom - bounds.bottom + margin, behavior: 'auto' });
  else if (caret.top < bounds.top + margin) scroller.scrollBy({ top: caret.top - bounds.top - margin, behavior: 'auto' });
}

export function DocumentNoteEditor({ ref, blocks, onChange, macros, context, onMacros, onSave, onUndo, canUndo, canRedo, onDate, toolbarTarget, initialSelection, onSelection, onFocus, mobile = false, compact = false, saving = false }) {
  const root = useRef(null), latest = useRef(blocks), emitted = useRef(""), bookmark = useRef(initialSelection ?? { start: 0, end: 0 });
  const composing = useRef(false);
  const [active, setActive] = useState(0), [candidate, setCandidate] = useState(null), [highlight, setHighlight] = useState(-1);
  const [size, setSize] = useState(String(compact ? fontPoints(blocks[0].size) : fontSize(blocks[0].size)));
  const [formatOpen, setFormatOpen] = useState(false);
  const current = blocks[Math.min(active, blocks.length - 1)];
  latest.current = blocks;
  function remember(suggest = false) {
    bookmark.current = selectionOffsets(root.current, bookmark.current);
    onSelection?.(bookmark.current);
    setActive(blockAt(latest.current, bookmark.current.start).index);
    if (suggest && bookmark.current.start === bookmark.current.end) {
      setCandidate(macroCandidates(textOf(latest.current), bookmark.current.start, macros, composing.current));
      setHighlight(-1);
    }
  }
  function commit(next, selection = bookmark.current, focus = true) {
    latest.current = next; emitted.current = JSON.stringify(next);
    root.current.innerHTML = html(next);
    bookmark.current = selection;
    if (focus) { root.current.focus({ preventScroll: true }); restoreSelection(root.current, selection); revealCaret(root.current); }
    onChange(next); setActive(blockAt(next, selection.start).index); setCandidate(null);
  }
  function insert(text, range = bookmark.current) {
    const result = replaceRange(latest.current, range, text, unique);
    commit(result.blocks, { start: result.caret, end: result.caret });
  }
  useImperativeHandle(ref, () => ({ insert, format, toggleBold: () => format({ bold: !latest.current[blockAt(latest.current, bookmark.current.start).index].bold }),
    selectedText: () => { if (composing.current) return ''; remember(); return textOf(latest.current).slice(bookmark.current.start, bookmark.current.end); },
    capture: () => { remember(); return { ...bookmark.current }; }, focus: (selection = bookmark.current) => { const target = { ...selection }; root.current.focus({ preventScroll: true }); bookmark.current = target; restoreSelection(root.current, target); revealCaret(root.current); } }));
  useLayoutEffect(() => {
    const next = JSON.stringify(blocks);
    if (next === emitted.current || composing.current) return;
    emitted.current = next;
    setCandidate(null);
    const focused = document.activeElement === root.current;
    root.current.innerHTML = html(blocks);
    const max = textOf(blocks).length;
    bookmark.current = { start: Math.min(bookmark.current.start, max), end: Math.min(bookmark.current.end, max) };
    if (focused) restoreSelection(root.current, bookmark.current);
    setActive(blockAt(blocks, bookmark.current.start).index);
  }, [blocks]);
  useEffect(() => setSize(String(compact ? fontPoints(current.size) : fontSize(current.size))), [current.id, current.size, compact]);
  useEffect(() => {
    if (!mobile) return;
    let frame;
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (root.current === document.activeElement) revealCaret(root.current); });
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(root.current.closest('main'));
    document.addEventListener('selectionchange', reveal);
    window.visualViewport?.addEventListener('resize', reveal);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); document.removeEventListener('selectionchange', reveal); window.visualViewport?.removeEventListener('resize', reveal); };
  }, [mobile]);
  function publish() {
    const next = readBlocks(root.current, current);
    latest.current = next; emitted.current = JSON.stringify(next);
    remember(!composing.current); onChange(next);
    // Some IMEs update the caret just after input/compositionend. Observe that
    // final position without re-rendering the composing DOM or expanding text.
    queueMicrotask(() => { if (root.current && document.activeElement === root.current && !composing.current) remember(true); });
  }
  function format(patch) { commit(formatRange(latest.current, bookmark.current, patch)); }
  function accept(item) { insert(expandMacro(item.text, context()), { start: candidate.start, end: candidate.end }); }
  function key(event) {
    if (event.isComposing || event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return;
    remember();
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === "d") { event.preventDefault(); if (event.shiftKey) insert(context().시간); else onDate(); return; }
    if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") { event.preventDefault(); if (!event.repeat) onSave(); return; }
    if (modifier && event.key.toLowerCase() === "b") { event.preventDefault(); format({ bold: !current.bold }); return; }
    if (modifier && ["z", "y"].includes(event.key.toLowerCase())) { event.preventDefault(); setCandidate(null); onUndo(event.shiftKey || event.key.toLowerCase() === "y" ? "redo" : "undo"); return; }
    if (candidate && event.key === "Escape") { event.preventDefault(); setCandidate(null); return; }
    if (candidate && event.key === "ArrowDown") { event.preventDefault(); setHighlight((value) => (value + 1) % candidate.items.length); return; }
    if (candidate && highlight >= 0 && event.key === "Enter") { event.preventDefault(); accept(candidate.items[highlight]); return; }
    if (event.key === "Enter") { event.preventDefault(); insert("\n"); }
  }
  const keepCursor = (event) => event.preventDefault();
  const toolbar = <div className={`dn-editor-tools ${mobile ? 'dn-mobile-tools' : ''} ${compact ? 'dn-compact-text-tools' : ''} ${formatOpen ? 'dn-format-open' : ''}`}>
    {mobile && <div className="dn-quick-tools" role="toolbar" aria-label="빠른 작성 도구">
      <button type="button" onMouseDown={keepCursor} onClick={onDate}><CalendarPlus size={19} />날짜</button>
      <button type="button" onMouseDown={keepCursor} onClick={onMacros}><MagicWand size={19} />매크로</button>
      <button type="button" aria-expanded={formatOpen} aria-label="글 서식 펼치기" onMouseDown={keepCursor} onClick={() => setFormatOpen(value => !value)}><TextAa size={19} />서식</button>
      <button type="button" className="dc-primary dn-writing-save" disabled={saving} onMouseDown={keepCursor} onClick={onSave}><FloppyDisk size={19} />{saving ? '저장 중' : '저장'}</button>
    </div>}
    <div className="tl-format" role="toolbar" aria-label="커서 문단 서식" hidden={mobile && !formatOpen}>
      <button type="button" aria-label="문단 굵게" title="문단 굵게 (Ctrl+B)" aria-pressed={!!current.bold} onMouseDown={keepCursor} onClick={() => format({ bold: !current.bold })}><TextB size={21} /></button>
      <select aria-label="문단 글자 색상" value={current.color} onChange={(event) => format({ color: event.target.value })}><option value="ink">기본색</option><option value="blue">파랑</option><option value="red">빨강</option></select>
      <label className="tl-font-size" title={compact ? "선택한 문단의 글자 크기 · 9–24 pt" : "선택한 문단의 글자 크기"}><input aria-label="문단 글자 크기" type="number" min={compact ? 9 : 12} max={compact ? 24 : 32} step={compact ? 0.5 : 1} value={size}
        onChange={(event) => { const value = event.target.value; setSize(value); if (value !== '' && Number(value) >= (compact ? 9 : 12) && Number(value) <= (compact ? 24 : 32)) { const next = formatRange(latest.current, bookmark.current, { size: compact ? fontPixels(value) : fontSize(value) }); commit(next, bookmark.current, false); } }}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); root.current.focus({ preventScroll: true }); restoreSelection(root.current, bookmark.current); } }}
        onBlur={() => { const next = size === '' ? fontSize(current.size) : compact ? fontPixels(size) : fontSize(size); setSize(String(compact ? fontPoints(next) : next)); if (next !== fontSize(current.size)) commit(formatRange(latest.current, bookmark.current, { size: next }), bookmark.current, false); }} />{compact ? 'pt' : 'px'}</label>
      <button aria-label="되돌리기" title="되돌리기 (Ctrl+Z)" disabled={!canUndo} onMouseDown={keepCursor} onClick={() => onUndo("undo")}><ArrowCounterClockwise size={21} /></button>
      <button aria-label="다시 실행" title="다시 실행 (Ctrl+Y)" disabled={!canRedo} onMouseDown={keepCursor} onClick={() => onUndo("redo")}><ArrowClockwise size={21} /></button>
      {!mobile && <button className="tl-macro-trigger" aria-label="문구·매크로" title="문구·매크로" onMouseDown={keepCursor} onClick={onMacros}><MagicWand size={20} />{!compact && '매크로'}</button>}
      {!mobile && !compact && <button className="dc-date-macro" onMouseDown={keepCursor} onClick={onDate}><CalendarPlus size={20} />오늘 날짜<kbd>Ctrl+D</kbd></button>}
    </div></div>;
  return <div className="tl-editor-frame dn-editor-frame">
    {toolbarTarget ? createPortal(toolbar, toolbarTarget) : toolbar}
    <div ref={root} className="tl-editor" role="textbox" aria-label="글 차트 본문 입력" data-placeholder="여기서 이어 작성하세요." aria-multiline="true" contentEditable suppressContentEditableWarning spellCheck={false}
      onFocus={onFocus} onPointerDown={onFocus} onInput={publish} onKeyDown={key} onSelect={() => remember(true)} onKeyUp={(event) => remember(!event.ctrlKey && !event.metaKey && !["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key))} onMouseUp={() => remember(false)} onBlur={() => { remember(); setCandidate(null); }}
      onCompositionStart={() => { composing.current = true; setCandidate(null); }} onCompositionEnd={() => { composing.current = false; publish(); }}
      onPaste={(event) => { event.preventDefault(); remember(); insert(event.clipboardData.getData("text/plain")); }}
      onDrop={(event) => event.preventDefault()} />
    {candidate && <div className="tl-candidates" aria-label="약어 후보"><small>약어 선택 · ↓ 후 Enter</small>{candidate.items.map((item, index) => <button key={item.id} className={highlight === index ? "is-highlighted" : ""} onMouseDown={keepCursor} onClick={() => accept(item)}><strong>{item.alias}</strong><span>{expandMacro(item.text, context())}</span></button>)}</div>}
  </div>;
}
