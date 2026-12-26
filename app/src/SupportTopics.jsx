import { useState } from "react";
import { supportTopics, applySupportTopic } from "./domain/supportTopics.js";
import "./supportTopics.css";

export function SupportTopics({ draft, updateDraft, disabled = false }) {
  const [selected, setSelected] = useState(() => draft && supportTopics.find(item => item.title === draft.title));
  const active = draft && draft.category !== selected?.category ? null : selected;
  return <div className="support-topics">
    <div className="support-topic-buttons" role="group" aria-label={draft ? "제보 주제" : "관리자에게 알릴 주제"}>
      {supportTopics.map(topic => <button key={topic.id} type="button" disabled={disabled} aria-pressed={active === topic}
        onClick={() => {
          setSelected(topic);
          if (draft) updateDraft(applySupportTopic(draft, topic));
        }}>{topic.label}</button>)}
    </div>
    <p className="support-topic-hint" role="status">
      {draft ? active?.prompt ?? "주제를 고르면 제목과 종류를 채웁니다. 직접 작성한 제목은 유지됩니다."
        : active?.cue ?? "주제를 고르면 원장에게 알릴 내용을 볼 수 있습니다."}
    </p>
  </div>;
}
