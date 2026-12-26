import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChartUtilityDialog } from './ChartUtilityDialog.jsx';
import { DocumentNoteEditor } from './charting/DocumentNoteEditor.jsx';
import { Drawing } from './charting/TimelineDrawing.jsx';
import { chartViews, symptomPalettes } from './data.js';
import './mobileChartDemo.css';

const views = chartViews.filter(item => item.id === 'front' || item.id === 'back');
const tools = [['point', '점'], ['brush', '그리기'], ['eraser', '지우개']];
const initial = () => ({
  blocks: [{ id: 'sample', text: '예시 · 어깨를 가볍게 움직여 봅니다.', color: 'ink', size: 17, bold: false }],
  drawings: {},
});

// No clinic, session, storage or sync input. The entire draft belongs to this dialog.
function PracticeChart({ onClose }) {
  const editor = useRef(null);
  const [mode, setMode] = useState('write');
  const [view, setView] = useState(views[0]);
  const [tool, setTool] = useState('point');
  const [history, setHistory] = useState(() => ({ items: [initial()], index: 0 }));
  const [hint, setHint] = useState(false);
  const content = history.items[history.index];
  function change(transform) {
    setHistory(previous => {
      const items = previous.items.slice(0, previous.index + 1).slice(-29);
      items.push(transform(items.at(-1)));
      return { items, index: items.length - 1 };
    });
  }
  function undo(direction) {
    setHistory(prev => ({ ...prev, index: Math.max(0, Math.min(prev.items.length - 1,
      prev.index + (direction === 'undo' ? -1 : 1))) }));
  }
  return <ChartUtilityDialog title="가상 차팅 체험" onClose={onClose}>
    <section className="mobile-practice">
      <p>가상 고객 · 연습용입니다. 실제 개인정보를 입력하지 마세요. 닫으면 글과 그림이 모두 지워집니다.</p>
      <div className="practice-options" role="group" aria-label="차팅 방식">
        <button type="button" aria-pressed={mode === 'write'} onClick={() => setMode('write')}>글</button>
        <button type="button" aria-pressed={mode === 'draw'} onClick={() => setMode('draw')}>그림</button>
      </div>
      {mode === 'write' ? <>
        <DocumentNoteEditor ref={editor} compact blocks={content.blocks} macros={[]}
          context={() => ({ 시간: new Date().toLocaleTimeString('ko-KR') })}
          onChange={blocks => change(doc => ({ ...doc, blocks }))} onUndo={undo}
          canUndo={history.index > 0} canRedo={history.index < history.items.length - 1}
          onDate={() => editor.current?.insert(new Date().toLocaleDateString('ko-KR'))}
          onMacros={() => editor.current?.insert('예시 · 가벼운 스트레칭')} onSave={() => setHint(true)} />
        {hint && <small role="status">체험에서는 실제로 저장되지 않습니다.</small>}
      </> : <>
        <div className="practice-options" role="group" aria-label="그림 방향">
          {views.map(item => <button type="button" key={item.id} aria-pressed={view === item}
            onClick={() => setView(item)}>{item.label}</button>)}
        </div>
        <div className="practice-options" role="group" aria-label="그림 도구">
          {tools.map(([id, name]) => <button type="button" key={id} aria-pressed={tool === id}
            onClick={() => setTool(id)}>{name}</button>)}
          <button type="button" disabled={!history.index} onClick={() => undo('undo')}>되돌리기</button>
        </div>
        <Drawing key={view.id} view={view} content={content} change={change} tool={tool} setTool={setTool}
          symptom={symptomPalettes.body[0]} severity={2} zoom={1} />
        <small aria-live="polite">{view.label} 표시 {content.drawings[view.id]?.length ?? 0}개</small>
      </>}
      <button type="button" className="secondary-button" onClick={onClose}>체험 끝내기</button>
    </section>
  </ChartUtilityDialog>;
}

export function MobileChartDemo() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="mobile-practice-start" onClick={() => setOpen(true)}>PC 연결 없이 가상 차팅 체험</button>
    {open && createPortal(<PracticeChart onClose={() => setOpen(false)} />, document.body)}
  </>;
}

// Only a temporary handoff can request native staff confirmation.
// A registered home can enter the independently locked field workspace without releasing customer mode.
export function MobileDeviceSettings({ onStaffReturn, onStaffField, disabled = false }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <button type="button" className="mobile-mode-settings" disabled={disabled} onClick={() => setOpen(true)}>설정</button>
    {open && createPortal(<ChartUtilityDialog title="설정 · 직원 차팅" onClose={close}>
      <section className="mobile-mode-info">
        {onStaffReturn ? <>
          <p>기기 잠금을 확인하고 매장 PC에서 고객 화면 종료를 확인한 뒤, 등록된 본인 계정의 권한으로 차팅을 이용하세요.</p>
          <button type="button" className="primary-button" disabled={disabled}
            onClick={() => { close(); onStaffReturn(); }}>직원 차팅으로 돌아가기</button>
        </> : onStaffField ? <>
          <p>직원 ID와 직원 PIN으로 담당 차트와 내 초안만 엽니다. 장부 비밀번호는 사용할 수 없습니다.</p>
          <button type="button" className="primary-button" disabled={disabled}
            onClick={() => { close(); onStaffField(); }}>직원 차팅 열기</button>
          <MobileChartDemo />
        </> : <>
          <p>이 기기는 고객 전용입니다. 직원 장부 비밀번호로는 차팅을 열 수 없습니다.</p>
          <p>직원용 기기에서 매장 PC 연결을 승인받고, 매장에 등록된 본인 계정으로 로그인하세요.</p>
          <MobileChartDemo />
        </>}
        <button type="button" className="secondary-button" onClick={close}>고객 화면으로 돌아가기</button>
      </section>
    </ChartUtilityDialog>, onStaffField ? document.getElementById('root') ?? document.body : document.body)}
  </>;
}
