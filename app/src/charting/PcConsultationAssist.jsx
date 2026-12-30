import ConsultationAssistPanel from './ConsultationAssistPanel.jsx';
import { conversationCues } from './consultationCues.js';
import { managementCaseCanOpen } from './managementCaseDraft.js';
import './pcTranscriptReview.css';

const names = {quote:'고객이 말한 내용',answer:'추가 문진 답변',direction:'검토한 관리 방향'};

export default function PcConsultationAssist({source, enabled, disabled, onOpenDraft, onOpenTranscript, onFindLine, existing, pairedView = false}) {
  if (!enabled) return null;
  const rows = source?.lines ?? [];
  const open = !disabled && managementCaseCanOpen(source);
  const {question, excerpts} = conversationCues(rows);
  const recordingId = source?.recordingId;
  const active = source?.phase === 'recording';
  async function send(payload) {
    if (!open || existing || payload.recordingId !== recordingId || !payload.entries.length) return false;
    const entries = payload.entries.map(({kind,text,sourceIds}) => ({label:names[kind],text,sourceIds}));
    return onOpenDraft({source,entries});
  }
  return <div className="pc-assist-view">
    <header>
      {!pairedView && question && <p className="pc-cue"><strong>다음 질문 후보 · 미확인</strong><br />{question}</p>}
      <p>{existing ? '이 녹음으로 이미 만든 초안은 차트에서 이어서 수정하세요.'
        : !source ? '저장된 방문에서 PC 자막을 켜고 녹음을 시작하세요.'
        : open ? '선택한 내용을 한 번에 초안으로 엽니다. 저장 전까지 수정할 수 있습니다.'
        : '질문과 답을 검토한 뒤 일시정지하거나 종료하면 초안으로 옮길 수 있습니다.'}</p>
      {excerpts.length > 0 && <details className="pc-extract">
        <summary>주제별 발언 {excerpts.length}개 · 원문 확인</summary>
        <p>같은 주제에서 한 구간씩 골랐습니다. 자동 선별한 발언은 초안에 들어가지 않습니다.</p>
        {excerpts.map(({id,name,text,at,confirmed}) =>
          <button type="button" onClick={() => onFindLine(id)} key={id}>
            <b>{name} · {Math.floor(at/60000)}:{String(Math.floor(at/1000)%60).padStart(2,'0')} · {confirmed ? '고객 확인' : '미확인'}</b>
            <span>{text}</span>
          </button>)}
      </details>}
      {!pairedView && <button type="button" onClick={onOpenTranscript}>자막에서 발언 확인</button>}
      {existing && <button type="button" onClick={() => onOpenDraft({source,entries:[]})} disabled={!open}>이 녹음의 초안 다시 열기</button>}
    </header>
    <ConsultationAssistPanel {...{rows, recordingId, active}} onDraft={open && !existing ? send : undefined} />
  </div>;
}
