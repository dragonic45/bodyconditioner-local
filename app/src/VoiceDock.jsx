import { useEffect, useId, useRef, useState } from "react";
import { Check, Microphone, PauseCircle, Play, ShieldCheck, Trash, Waveform, X, ArrowsClockwise } from "@phosphor-icons/react";
import { sameVoiceScope } from "./voiceWorkflow.js";
import { voiceEngineLabel, voiceSegmentState } from "./voicePresentation.js";
import { useSettingsConfirmation } from "./SettingsConfirmation.jsx";
import "./voiceRecording.css";

const formatTime = (seconds = 0) => [Math.floor(seconds / 60), Math.floor(seconds % 60)].map((part) => String(part).padStart(2, "0")).join(":");

export function VoiceDock({ voice, scope = null, compact = false, reviewOnly = false }) {
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [deleteJob, setDeleteJob] = useState(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [requestConfirmation, confirmation] = useSettingsConfirmation({ resetKey: voice.sessionKey });
  const sessionRef = useRef(voice.sessionKey);
  sessionRef.current = voice.sessionKey;
  const confirm = async (message) => {
    const key = sessionRef.current;
    return await requestConfirmation(message) && sessionRef.current === key;
  };
  const dialogRef = useRef(null);
  const triggerRef = useRef(null);
  const pending = voice.jobs.filter((job) => !job.appliedReceiptId).length;
  const jobs = scope && !showAll ? voice.jobs.filter((job) => sameVoiceScope(job.scope, scope)) : voice.jobs;
  const otherRecording = voice.recording && scope && !sameVoiceScope(voice.session?.scope, scope);

  useEffect(() => {
    if (open && voice.enabled) dialogRef.current?.showModal();
    else if (dialogRef.current?.open) dialogRef.current.close();
  }, [open, voice.enabled]);
  useEffect(() => { setOpen(false); setDeleteJob(null); setDeleteReason(""); }, [voice.sessionKey]);

  const close = () => {
    setOpen(false); setDeleteJob(null);
    void voice.stopPlayback();
    triggerRef.current?.focus();
  };
  const remove = async () => {
    if (!deleteJob || !deleteReason.trim()) return;
    const removalSession = sessionRef.current;
    const request = { segments: [{ segmentId: deleteJob.segmentId, expectedRevision: deleteJob.serverRevision }], reason: deleteReason.trim() };
    const preview = await voice.previewDelete(request);
    if (!preview || removalSession !== sessionRef.current) return;
    const accepted = await confirm((preview.segments.some((item) => !item.receiptId) ? "PC에 아직 수신되지 않은 원음이 있습니다. 삭제하면 다른 기기에 사본이 없을 수 있습니다. " : "") + "이 보관함의 선택한 원음 1구간을 삭제합니다. 되돌릴 수 없으며 다른 기기의 사본과 이미 반영한 관리기록은 삭제하지 않습니다. 계속할까요?");
    if (!accepted || removalSession !== sessionRef.current) return;
    if (!preview.previewId) return;
    const result = await voice.deleteConfirmed(preview);
    if (result) { setDeleteJob(null); setDeleteReason(""); }
  };
  const apply = async (job) => {
    if (job.scope?.kind !== "visit") return;
    if (scope && !sameVoiceScope(job.scope, scope) && !await confirm(job.scopeLabel + "의 원래 방문 관리기록에 반영합니다. 현재 화면의 다른 방문에는 반영하지 않습니다. 계속할까요?")) return;
    await voice.apply(job, job.scope);
  };
  const recoverBinding = async (job) => {
    if (job.scope?.kind !== "intake_draft") return;
    try { await voice.bind(job.scope.intakeDraftId); } catch { /* Only the original durable target may be retried. */ }
  };

  return <>
    <section className={"voice-dock voice-dock-live" + (voice.recording ? " is-recording" : "") + (compact ? " compact" : "")} aria-label="상담 음성 기록">
      <div className="voice-live-state">
        <span className="voice-live-icon">{voice.recording ? <Waveform size={21} /> : <Microphone size={21} />}</span>
        <div><strong>{voice.recording ? "녹음 중 · " + formatTime(voice.elapsed) : "상담 녹음"}</strong>
          <small>{voice.recording ? voice.sessionLabel : voice.platform === "windows" ? "휴대폰에서 녹음 · PC에서 확인" : "5분 단위 저장 · 상담은 계속"}</small></div>
      </div>
      <div className="voice-actions">
        <button ref={triggerRef} className="voice-queue-button" type="button" disabled={!voice.enabled} onClick={() => { setOpen(true); void voice.refresh(); }}>보관함 {pending > 0 && <b>{pending}</b>}</button>
        {voice.recording && <button className="voice-chunk-button" type="button" disabled={voice.busy} onClick={() => voice.flush()}>구간 저장</button>}
        {(!reviewOnly || voice.recording) && <button className={voice.recording ? "voice-stop-button" : "voice-start-button"} type="button"
          disabled={voice.busy || (!voice.recording && (!voice.canRecord || !scope))} onClick={() => voice.recording ? voice.stop() : voice.start(scope)}>
          {voice.recording ? <><PauseCircle size={20} /> 종료</> : <><Microphone size={19} /> 녹음 시작</>}
        </button>}
      </div>
      {otherRecording && <p className="voice-scope-warning">다른 방문 녹음이 계속 중입니다. 현재 화면으로 대상이 바뀌지 않습니다.</p>}
      {voice.inputSilenced && <p className="voice-scope-warning" role="alert">마이크 입력이 차단되었습니다. 통화·다른 앱의 마이크 사용과 시스템 마이크 설정을 확인해주세요.</p>}
      {!voice.supported && <small className="voice-scope-warning">실제 녹음은 설치형 스마트폰 앱에서 사용할 수 있습니다.</small>}
      {(voice.error || voice.notice) && !open && <p className="voice-scope-warning" role={voice.error ? "alert" : "status"}>{voice.error || voice.notice}</p>}
    </section>

    <dialog ref={dialogRef} className="voice-review-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); close(); }}>
      <header><div><h2 id={titleId}>상담 음성 보관함</h2><p>원래 녹음한 방문에 요약을 확인하고 반영합니다.</p></div><button type="button" className="icon-button" aria-label="음성 보관함 닫기" onClick={close}><X size={22} /></button></header>
      <div className="voice-review-toolbar">
        {scope && <button type="button" className="secondary-button" onClick={() => setShowAll(!showAll)}>{showAll ? "현재 상담만 보기" : "전체 녹음 보기"}</button>}
        <button type="button" className="secondary-button" disabled={voice.busy} onClick={() => voice.refresh()}><ArrowsClockwise size={18} /> 새로고침</button>
        <button type="button" className="secondary-button" disabled={voice.busy || voice.transferring} onClick={() => voice.sync()}>{voice.transferring ? "PC 전달 중" : "PC 전달 다시 시도"}</button>
      </div>
      <div className="voice-policy-note"><strong>{voiceEngineLabel(voice.engine)}</strong><p>원음 자동삭제: {voice.policy?.mode === "off" ? "사용 안 함" : "녹음 시작 당시 설정"} · 미확인·미수신·보호 자료는 유지</p></div>
      {(voice.error || voice.notice) && <p className={"voice-feedback" + (voice.error ? " is-error" : "")} role={voice.error ? "alert" : "status"}>{voice.error || voice.notice}</p>}
      <div className="voice-job-list">
        {!jobs.length && <div className="voice-empty"><Waveform size={32} /><strong>저장된 구간이 없습니다.</strong><span>녹음 중에는 5분 경과 또는 구간 저장·종료 후 나타납니다.</span></div>}
        {jobs.map((job) => <article className="voice-job" key={job.segmentId}>
          <div className="voice-job-title"><div><span>{job.scopeLabel}</span><strong>{voiceSegmentState(job)}</strong><small>{new Date(job.startedAt).toLocaleString("ko-KR")} · 구간 {job.sequence + 1} · {formatTime(job.seconds)}</small></div>{job.protected && <ShieldCheck size={23} aria-label="보호된 원음" />}</div>
          <div className="voice-job-controls">
            <button type="button" className="secondary-button" disabled={voice.busy || Boolean(job.audioDeletedAt)} onClick={() => voice.playingId === job.segmentId ? voice.stopPlayback() : voice.play(job)}>{voice.playingId === job.segmentId ? <><PauseCircle size={17} /> 재생 중지</> : <><Play size={17} /> 원음 듣기</>}</button>
            <button type="button" className="secondary-button" disabled={voice.busy || Boolean(job.audioDeletedAt)} aria-pressed={job.protected} onClick={() => voice.protect(job)}>{job.protected ? "보호 해제" : "원음 보호"}</button>
          </div>
          {job.rawTranscript && <details><summary>변환 원문 보기</summary><p>{job.rawTranscript}</p></details>}
          <label><span>확인할 요약 · 주의사항 / 선호·비선호 / 다음 관리</span><textarea value={job.draft} disabled={voice.busy || Boolean(job.confirmedSummaryId)} onChange={(event) => voice.revise(job.segmentId, event.target.value)} placeholder="대화 전체를 옮기지 않아도 됩니다. 필요한 내용만 기록해주세요." /></label>
          {(job.conflicted || job.serverRevision !== job.revision) && <p className="voice-feedback is-error">다른 기기에서 이 구간을 변경했습니다. 입력 중인 초안은 유지하며 최신 내용을 덮어쓰지 않습니다.<button type="button" className="text-button" onClick={async () => { if (await confirm("이 입력 초안을 버리고 최신 저장 내용을 다시 읽을까요?")) voice.resetDraft(job.segmentId); }}>최신 내용 다시 읽기</button></p>}
          {job.scope?.kind === "intake_draft" && <p className="voice-feedback">문진 저장 전 녹음입니다. 원래 상담의 문진을 먼저 저장해주세요.<button type="button" className="text-button" disabled={voice.busy} onClick={() => recoverBinding(job)}>저장한 방문 연결 재시도</button></p>}
          <div className="voice-job-actions">
            <button type="button" className="text-button danger" disabled={voice.busy || Boolean(job.audioDeletedAt)} onClick={() => { setDeleteJob(job); setDeleteReason(""); }}><Trash size={16} /> 원음 삭제</button>
            {!job.confirmedSummaryId && <button type="button" className="secondary-button" disabled={voice.busy || !job.draft.trim()} onClick={() => voice.saveDraft(job)}>초안 저장</button>}
            {!job.appliedReceiptId && <button type="button" className="primary-button compact" disabled={voice.busy || job.conflicted || !job.draft.trim() || job.scope?.kind !== "visit"} onClick={() => apply(job)}><Check size={17} /> {job.appliedRecordId ? "기록 반영 다시 확인" : "방문 관리기록에 반영"}</button>}
          </div>
          {deleteJob?.segmentId === job.segmentId && <div className="voice-delete-confirm"><strong>선택 원음 1구간 삭제</strong><p>이 보관함의 원음 삭제는 되돌릴 수 없습니다. 이미 저장한 관리기록은 유지합니다.</p><label>삭제 사유<input value={deleteReason} maxLength={300} onChange={(event) => setDeleteReason(event.target.value)} /></label><div><button type="button" className="secondary-button" onClick={() => setDeleteJob(null)}>취소</button><button type="button" className="secondary-button danger" disabled={voice.busy || !deleteReason.trim()} onClick={remove}>삭제 대상 확인</button></div></div>}
        </article>)}
        {voice.nextCursor && <button type="button" className="secondary-button" disabled={voice.busy} onClick={() => voice.loadMore()}>이전 녹음 더 보기</button>}
      </div>
    </dialog>
    {confirmation}
  </>;
}
