import { useEffect, useId, useRef, useState } from "react";
import { dueScheduledNotices } from "./scheduledNoticeLifecycle.js";
import "./storeNoticeStatus.css";

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const checkedTime = value => typeof value === "string" && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : null;

export function ScheduledNoticeDialog({ scheduled, items, onClose, onRefresh }) {
  const dialog = useRef(null), heading = useRef(null), readerHeading = useRef(null), listButtons = useRef(new Map());
  const titleId = useId();
  const [selectedId, setSelectedId] = useState(null);
  const selected = items.find(item => item.scheduleId === selectedId);
  useEffect(() => {
    const node = dialog.current;
    node.showModal(); heading.current?.focus();
    return () => { if (node.open) node.close(); };
  }, []);
  useEffect(() => { if (selectedId) (readerHeading.current ?? heading.current)?.focus(); }, [selectedId, selected?.revision]);
  const back = () => { const previous = selectedId; setSelectedId(null); requestAnimationFrame(() => listButtons.current.get(previous)?.focus()); };
  const checked = checkedTime(scheduled.reception?.checkedAt);
  return <dialog ref={dialog} className="scheduled-notice-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <header><div><span className="scheduled-notice-kicker">이 PC에 미리 보관한 공지</span><h2 id={titleId} ref={heading} tabIndex={-1}>미리 받은 예약 공지</h2></div>
      <button type="button" className="secondary-button" onClick={onClose}>닫기</button></header>
    <p className="scheduled-notice-explanation">예약 시각이 지난 보관본입니다. 온라인에서 다시 확인하기 전에는 본사의 취소·수정이 반영되지 않은 이전 원문일 수 있습니다.</p>
    <div className="scheduled-notice-check"><p>{checked ? `마지막 온라인 확인 ${checked}` : "이번 온라인 확인 시각은 아직 없습니다."} {scheduled.reception?.state !== "ready" && "최신 변경은 아직 확인하지 못했습니다."}</p>
      {onRefresh && <button type="button" className="secondary-button" onClick={onRefresh}>보관 공지 다시 확인</button>}</div>
    {selectedId ? <>
      <button type="button" className="secondary-button scheduled-notice-back" onClick={back}>예약 공지 목록으로</button>
      {selected ? <article className="scheduled-notice-reader"><h3 ref={readerHeading} tabIndex={-1}>{selected.document.title}</h3>
        <dl><div><dt>예약 시각</dt><dd>{checkedTime(selected.publishAt)}</dd></div><div><dt>이 원문 확인</dt><dd>{checkedTime(selected.checkedAt) ?? "확인 시각 미상"}</dd></div></dl>
        {selected.source === "publication" && <p>정식 게시본을 이 PC에 보관했습니다. 인터넷 없이도 여기에서 다시 열 수 있습니다.</p>}
        <div className="scheduled-notice-body">{selected.document.body}</div></article>
        : <p ref={readerHeading} tabIndex={-1} role="status">이 공지는 현재 보관 목록에서 제외되었습니다. 목록을 다시 확인해주세요.</p>}
    </> : scheduled.state !== "ready" ? <p role="status">보관한 예약 공지를 아직 확인하지 못했습니다. 다시 확인하거나 잠시 뒤 열어주세요.</p>
      : items.length === 0 ? <p role="status">현재 열 수 있는 예약 공지가 없습니다.</p>
        : <ul className="scheduled-notice-list">{items.map(item => <li key={item.scheduleId}>
          <button type="button" ref={node => { if (node) listButtons.current.set(item.scheduleId, node); else listButtons.current.delete(item.scheduleId); }} onClick={() => setSelectedId(item.scheduleId)}>
            <strong>{item.document.title}</strong><span>예약 시각 {checkedTime(item.publishAt)}</span><small>원문 확인 {checkedTime(item.checkedAt) ?? "시각 미상"}</small>
          </button></li>)}</ul>}
    <footer><p>열어보는 동작은 본사 게시·읽음·동의 완료로 기록되지 않습니다.</p><button type="button" className="secondary-button" onClick={onClose}>공지 닫기</button></footer>
  </dialog>;
}

export function StoreNoticeStatus({ reception, scheduled = null, onOpen, onRefreshScheduled, disabled = false, scheduledDisabled = false }) {
  const [scheduledOpen, setScheduledOpen] = useState(false), opener = useRef(null), statusSection = useRef(null);
  const items = dueScheduledNotices(scheduled?.items);
  const close = () => { setScheduledOpen(false); requestAnimationFrame(() => {
    if (opener.current?.isConnected && !opener.current.disabled) opener.current.focus(); else statusSection.current?.focus();
  }); };
  if (!reception && !scheduled) return null;
  const stored = count(reception?.storedCount), pending = count(reception?.pendingCount), time = checkedTime(reception?.checkedAt);
  const ready = reception?.state === "ready";
  const current = ready;
  const label = reception?.state === "checking" ? "받은 공지를 확인하는 중입니다."
    : ready ? reception.cycleComplete === true ? "게시된 공지 조회를 마쳤습니다." : "게시된 공지 일부를 확인했습니다. 조회가 아직 남아 있습니다."
      : "이번 수신 상태를 확인하지 못했습니다.";
  return <section ref={statusSection} tabIndex={-1} className="store-notice-status" aria-label="받은 본사 공지">
    {reception && <div className="store-notice-published"><div><strong>받은 본사 공지</strong><p role="status">{label}</p>
      {stored !== null && (current || time) ? <small>{!current && "이전 확인: "}이 PC에 보관한 공지 {stored}건{time && ` · ${time} 기준`}</small>
        : <small>이 PC의 공지 보관 수는 아직 확인하지 못했습니다.</small>}
      {ready && pending !== null && pending > 0 && <small>본사 수신 확인 대기 {pending}건</small>}
      <small>보관 수는 전체 공지 수나 읽지 않은 공지 수가 아닙니다.</small>
      </div><button type="button" className="secondary-button" disabled={disabled} onClick={onOpen}>받은 공지 열기</button></div>}
    {scheduled && <div className="store-notice-scheduled"><div><strong>미리 받은 예약 공지</strong>
      <p role="status">{scheduled.state === "ready" ? `지금 열 수 있는 예약 공지 ${items.length}건` : "보관한 예약 공지를 확인하는 중이거나 아직 확인하지 못했습니다."}</p>
      <small>미리 받은 공지는 예약 시각 이후, 정식 게시본을 받은 뒤에도 여기에서 오프라인으로 열 수 있습니다. 받지 못했거나 앱이 꺼져 있으면 정시 표시를 보장하지 않습니다.</small>
      <small>오프라인에서는 취소·수정 전 원문일 수 있습니다. 최신 변경은 온라인에서 다시 확인합니다.</small>
      {checkedTime(scheduled.reception?.checkedAt) && <small>마지막 온라인 확인 {checkedTime(scheduled.reception.checkedAt)}</small>}
      </div><button ref={opener} type="button" className="secondary-button" disabled={scheduledDisabled || scheduled.state !== "ready" || items.length === 0}
        onClick={() => setScheduledOpen(true)}>예약 공지 열기</button></div>}
    {scheduledOpen && scheduled && !scheduledDisabled && <ScheduledNoticeDialog scheduled={scheduled} items={items} onClose={close} onRefresh={onRefreshScheduled} />}
  </section>;
}
