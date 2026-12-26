import { useEffect, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { COMMUNICATION_KINDS, communicationBasisSummary, communicationSame, communicationToday } from "./domain/headquartersCommunications.js";
import { ConnectionProgress } from "./ConnectionProgress.jsx";
import "./headquartersCommunications.css";

const date = value => value ? new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) + " (한국시간)" : "미확인";
export function communicationScheduleUtc(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value ?? "");
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59) return null;
  const local = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (local.getUTCFullYear() !== year || local.getUTCMonth() !== month - 1 || local.getUTCDate() !== day) return null;
  return new Date(local.getTime() - 9 * 60 * 60 * 1000).toISOString();
}
export function communicationScheduleInput(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return "";
  return new Date(Date.parse(value) + 9 * 60 * 60 * 1000).toISOString().slice(0, 16);
}
const scheduleDate = value => {
  const input = communicationScheduleInput(value);
  return input ? `${input.slice(0, 10)} ${input.slice(11)} (한국시간 · UTC+9)` : "시각 미확인";
};
const money = value => `${value.toLocaleString("ko-KR")}원`;
const errors = {
  HQ_COMMUNICATION_INVALID: "제목·본문·안내 종류와 대상 매장을 확인해주세요.",
  HQ_COMMUNICATION_BASIS_REQUIRED: "이 기간에는 재사용할 확정 마감이 없습니다. 매장 마감을 받은 뒤 다른 기간을 확인해주세요. 미수신은 실적 0이 아닙니다.",
  HQ_COMMUNICATION_SOURCE_CHANGED: "검토한 실적 근거가 바뀌었습니다. 원요청은 보류로 보관합니다. 현재 마감을 다시 확인하고 새 버전을 작성해주세요.",
  HQ_COMMUNICATION_DRAFT_CHANGED: "다른 작업에서 초안이 바뀌었습니다. 저장된 초안을 다시 열어주세요.",
  HQ_COMMUNICATION_REVIEW_REQUIRED: "저장한 내용과 대상을 다시 확인해주세요.",
  HQ_COMMUNICATION_PENDING: "이 안내의 미확인 요청부터 같은 요청으로 확인해주세요. 원문과 대상을 바꾸어 다시 보내지 않습니다.",
  HQ_COMMUNICATION_SCHEDULE_INVALID: "예약 게시 시각을 한국시간으로 정확하게 입력해주세요. 존재하는 날짜와 시각을 확인합니다.",
  HQ_COMMUNICATION_SCHEDULE_PENDING: "예약 중인 매장의 결과를 먼저 확인해주세요. 예약을 취소하거나 게시 결과가 확인된 뒤 새 버전을 작성할 수 있습니다.",
  HQ_SCHEDULE_TIME_INVALID: "예약 시각을 한국시간으로 확인해주세요. 새 예약은 현재보다 뒤의 시각으로 지정합니다.",
  HQ_SCHEDULE_ALREADY_PUBLISHED: "이미 게시되어 예약 취소를 확정하지 못했습니다. 매장별 게시 결과를 확인해주세요. 게시한 원문과 읽음은 보존됩니다.",
  HQ_DOCUMENT_STALE: "매장의 문서 판본이 바뀌었습니다. 원요청을 보존하고 최신 원문을 확인한 새 버전으로 진행해주세요.",
  HQ_FORBIDDEN: "현재 본사 권한과 대상 매장을 다시 확인해주세요.",
  HQ_BUSINESS_SCOPE_CHANGED: "계정 또는 대상 매장 범위가 바뀌었습니다. 원래 요청은 해당 계정에 보관됩니다.",
  HQ_AUTH_LOGIN_REQUIRED: "본사 로그인 유효 시간이 끝났거나 접근이 해제되었습니다. 본사 연결에서 현재 계정을 다시 확인해주세요.",
  HQ_MASTER_LOGIN_REQUIRED: "본사 로그인 유효 시간이 끝났거나 접근이 해제되었습니다. 본사 연결에서 현재 계정을 다시 확인해주세요.",
  HQ_DIRECTORY_LOGIN_REQUIRED: "본사 연결에서 현재 계정의 로그인을 확인한 뒤 공지를 다시 불러와주세요.",
  HQ_DIRECTORY_LIST_CHANGED: "확인하는 동안 매장 목록이 바뀌었습니다. ‘다시 불러오기’로 현재 목록을 확인해주세요. 저장한 공지는 유지됩니다.",
  HQ_SIGNED_PC_RESPONSE_UNCONFIRMED: "본사 서버의 응답을 끝까지 받지 못했습니다. ‘다시 불러오기’로 재확인해주세요. 계정이나 연결 파일을 새로 만들 필요는 없습니다.",
  HQ_CONNECTION_FAILED: "본사 서버에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 ‘다시 불러오기’를 눌러주세요. 저장한 공지는 유지됩니다.",
  HQ_BUSINESS_RESPONSE_INVALID: "본사 서버의 매장 목록을 확인하지 못했습니다. ‘다시 불러오기’로 재확인해주세요. 계속되면 프로그램 개선 제보로 알려주세요.",
};
const errorText = error => errors[error?.code] ?? "결과를 확인하지 못했습니다. 저장한 초안과 확정 요청은 그대로 보관되며 같은 요청으로 다시 확인할 수 있습니다.";
const identityErrors = new Set(["HQ_FORBIDDEN", "HQ_BUSINESS_SCOPE_CHANGED", "HQ_AUTH_LOGIN_REQUIRED", "HQ_MASTER_LOGIN_REQUIRED", "HQ_DIRECTORY_LOGIN_REQUIRED"]);

export function CommunicationBasis({ basis }) {
  if (!basis) return null;
  const summary = communicationBasisSummary(basis);
  return <section className="hq-communication-basis" aria-label="피드백 당시 실적 근거">
    <h4>피드백 당시 실적 근거</h4>
    <p>{basis.month} · {basis.throughDate}까지 확정 마감 {summary.received}/{summary.expected}일 · 수신된 내부 매출 {money(summary.observedAmount)}</p>
    <p>확인 시각 {date(basis.observedAt)}. {summary.complete ? "표시 기간의 모든 날짜에 확정 마감이 있습니다." : `미수신 ${summary.missingDates.length}일은 합계에 포함하지 않았습니다. 실적 0이나 매장의 전체 실적을 뜻하지 않습니다.`}</p>
    <details><summary>당시 마감 날짜와 판본 확인</summary><ul>{basis.days.map(day => <li key={day.businessDate}>
      {day.businessDate} · {day.revision}판 · {day.variant === "retained" ? "직원정보 정리 후 매장 집계" : "확정 마감"} · 내부 매출 {money(day.amount)}
      <small>확정 {date(day.confirmedAt)} · 중앙 수신 {date(day.receivedAt)}</small>
    </li>)}</ul>{summary.missingDates.length > 0 && <p>마감 수신 미확인: {summary.missingDates.join(", ")}</p>}</details>
  </section>;
}
export function CommunicationReview({ review }) {
  return <section className="hq-communication-review" aria-label="게시 전 전체 원문과 대상 확인">
    <p className="hq-communication-tag">{COMMUNICATION_KINDS[review.draft.kind]} · 안내 {review.batchRevision}판</p>
    <h3>{review.draft.title}</h3><div className="hq-communication-body">{review.draft.body}</div>
    <div className="hq-communication-schedule-summary"><h4>게시 시점</h4>
      <p>{review.draft.publishAt ? `예약 게시 · ${scheduleDate(review.draft.publishAt)}` : "확인 후 즉시 게시"}</p>
      {review.draft.publishAt && <p>서버가 예약을 확정하면 본사 PC를 닫아도 처리합니다. 장애로 제때 게시하지 못한 안내는 서버 복구 후 같은 원문·대상으로 자동 게시합니다. 게시 당시 권한·원문 판본·실적 근거가 바뀌면 보류합니다.</p>}
    </div>
    <h4>이번에 게시할 대상 {review.targets.length}곳</h4><ul>{review.targets.map(target => <li key={target.storeId}>
      {target.name} · 이 매장 문서 {target.request.document.revision}판
    </li>)}</ul>
    <CommunicationBasis basis={review.targets[0]?.request.document.communication.basis} />
    <p>등록 결과와 매장 PC 전달·매장관리자 읽음은 각각 확인합니다. 읽음이 가격·정책의 수락이나 업데이트 설치를 뜻하지 않습니다.</p>
  </section>;
}
export function CommunicationResults({ batch, busy = false, onRetry, onRead, onPreview, onSchedule, onCancel }) {
  const [cancelTarget, setCancelTarget] = useState(null);
  const cancelPanel = useRef(null), cancelReturnFocus = useRef(null);
  const cancelling = batch.targets.find(target => target.storeId === cancelTarget && !target.cancelRequest && (target.state === "scheduled" || (target.state === "held" && target.schedule)));
  useEffect(() => { if (cancelling) cancelPanel.current?.querySelector("button")?.focus(); }, [cancelTarget]);
  return <div className="hq-communication-results" aria-label="매장별 게시 결과"><table>
    <thead><tr><th scope="col">당시 대상 매장</th><th scope="col">서버 등록·예약</th><th scope="col">매장 PC 전달</th><th scope="col">매장관리자 읽음</th><th scope="col">확인</th></tr></thead>
    <tbody>{batch.targets.map(target => <tr key={target.storeId}>
      <th scope="row">{target.name}</th>
      <td>{target.state === "acknowledged" ? <>서버 게시 확인<small>{date(target.result.publication.publishedAt)}</small></>
        : target.state === "scheduled" ? "예약 확정 · 중앙 보관" : target.state === "cancelled" ? "예약 취소 확인 · 게시하지 않음"
        : target.state === "held" ? "보류 · 새 원문 확인 필요" : target.lastAttempt ? (batch.draft?.publishAt ? "예약 접수 결과 미확인" : "등록 결과 미확인") : "저장됨 · 전송 대기"}
        {target.state === "scheduled" && <><small>예약 시각 {scheduleDate(target.schedule?.publishAt ?? batch.draft?.publishAt)}</small><small>실제 게시 전입니다.</small></>}
        {target.cancelRequest && (target.state === "scheduled" || target.state === "held") && <small>취소 결과 미확인 · 예약이 유지될 수 있습니다. 같은 취소 요청으로 확인해주세요.</small>}
        {target.scheduleCheckFailed && <small>이번 예약 조회 실패 · 이전 확인만 표시</small>}</td>
      <td>{target.state !== "acknowledged" ? "게시 전 · 전달 조회 대상 아님" : target.deliveryReceipt ? <>매장 PC에 원문 보관 확인<small>본사 확인 {date(target.deliveryReceipt.receivedAt)}</small></>
        : target.deliveryCheckedAt ? "이번 조회에 수신 기록 없음" : "전달 미확인"}
        {target.state === "acknowledged" && target.deliveryCheckFailed && <small>{target.deliveryReceipt || target.deliveryCheckedAt ? "이번 전달 조회 실패 · 이전 확인 근거만 표시" : "이번 전달 조회 실패 · 확인된 수신 근거 없음"}</small>}
        {target.state === "acknowledged" && target.deliveryCheckedAt && <small>조회 {date(target.deliveryCheckedAt)}</small>}</td>
      <td>{target.state !== "acknowledged" ? "게시 전 · 읽음 조회 대상 아님" : target.receipt ? <>명시 읽음 기록<small>{target.receipt.actor.name} · {date(target.receipt.receivedAt)}</small></>
        : target.receiptCheckedAt ? "확인 시점에 읽음 기록 없음" : "읽음 미확인"}
      {target.state === "acknowledged" && target.receiptCheckFailed && <small>이번 조회 실패 · 이전 확인만 표시</small>}
      {target.state === "acknowledged" && target.receiptCheckedAt && <small>조회 {date(target.receiptCheckedAt)}</small>}</td>
      <td><div className="hq-communication-row-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={event => onPreview?.(target, event.currentTarget)}>이 매장 원문</button>
        {target.state === "pending" && <button type="button" className="secondary-button" disabled={busy} onClick={() => onRetry?.(target)}>같은 요청 결과 확인</button>}
        {target.state === "acknowledged" && <button type="button" className="secondary-button" disabled={busy} onClick={() => onRead?.(target)}>전달·읽음 다시 확인</button>}
        {(target.state === "scheduled" || (target.state === "held" && target.schedule)) && <><button type="button" className="secondary-button" disabled={busy} onClick={() => onSchedule?.(target)}>예약 결과 확인</button>
          {target.cancelRequest ? <button type="button" className="secondary-button" disabled={busy} onClick={() => onCancel?.(target)}>같은 취소 결과 확인</button>
            : <button type="button" className="secondary-button" disabled={busy} onClick={event => { cancelReturnFocus.current = event.currentTarget; setCancelTarget(target.storeId); }}>이 매장 예약 취소</button>}
        </>}
      </div></td>
    </tr>)}</tbody>
  </table><p className="hq-communication-boundary">매장 PC의 원문 보관 확인과 매장관리자의 명시 읽음은 각각 확인합니다. 읽음이 동의·정책 수락이나 설치 완료를 뜻하지 않습니다.</p>{cancelling && <section className="hq-communication-cancel-confirm" role="group" aria-label={`${cancelling.name} 예약 취소 확인`} ref={cancelPanel}>
    <h4>{cancelling.name} 예약 취소 확인</h4><p>{scheduleDate(cancelling.schedule?.publishAt ?? batch.draft?.publishAt)} 예약을 취소할까요? 서버가 취소를 확정한 대상만 게시되지 않습니다. 이미 게시됐다면 원문과 읽음은 보존됩니다.</p>
    <div className="business-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => { setCancelTarget(null); cancelReturnFocus.current?.focus(); }}>예약 유지</button>
      <button type="button" className="primary-button" disabled={busy} onClick={() => { setCancelTarget(null); onCancel?.(cancelling); }}>확인하고 취소 요청</button></div>
  </section>}</div>;
}

export function HeadquartersCommunicationsPanel({ api, onDirtyChange, pageTitle = null }) {
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), working = useRef(false), modal = useRef(null), returnFocus = useRef(null);
  const [workspace, setWorkspace] = useState(null), [editor, setEditor] = useState(null), [saved, setSaved] = useState(null);
  const [step, setStep] = useState("edit"), [checked, setChecked] = useState(false), [selectedBatch, setSelectedBatch] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState(""), [preview, setPreview] = useState(null);
  const [publicationMode, setPublicationMode] = useState("immediate"), [scheduleInput, setScheduleInput] = useState("");
  const scheduleInvalid = publicationMode === "scheduled" && !communicationScheduleUtc(scheduleInput);
  const unsaved = !!editor && (scheduleInvalid || !saved || !communicationSame(editor, saved.draft));
  const selected = workspace?.batches.find(batch => batch.batchId === selectedBatch);
  const binding = workspace?.binding;
  async function reload(client, token) {
    const next = await client.load(); if (token !== generation.current) return;
    setWorkspace(next);
    if (!next.available) { setEditor(null); setSaved(null); setSelectedBatch(null); setChecked(false); setPreview(null); }
  }
  function reflectBatch(batch, token) {
    if (token !== generation.current) return;
    setWorkspace(current => !current || token !== generation.current ? current : { ...current,
      drafts: current.drafts.filter(row => row.draft.id !== batch.draft.id || row.revision !== batch.draftRevision),
      batches: [...current.batches.filter(row => row.batchId !== batch.batchId), batch]
        .sort((a, b) => b.approvedAt.localeCompare(a.approvedAt)) });
  }
  async function updateTarget(client, token, method, input) {
    try {
      const batch = await client[method](input);
      // These operations return the exact locally committed batch after their
      // authority/result checks. Do not gate its display on another HQ query.
      reflectBatch(batch, token);
    } catch (error) {
      // Recover a persisted pending/held state when possible, preserving the
      // original failure if that separate workspace read also fails.
      try { if (token === generation.current) await reload(client, token); } catch {}
      throw error;
    }
  }
  async function work(task) {
    if (working.current) return;
    working.current = true; setBusy(true); setError(""); setMessage("");
    const token = generation.current, client = apiRef.current;
    try { await task(client, token); }
    catch (e) { if (token === generation.current) {
      setError(errorText(e));
      if (identityErrors.has(e?.code)) { setWorkspace(null); setEditor(null); setSaved(null); setSelectedBatch(null); setChecked(false); setPreview(null); }
    } }
    finally { if (token === generation.current) { working.current = false; setBusy(false); } }
  }
  useEffect(() => {
    const changed = () => {
      generation.current++; working.current = false; setBusy(false); setWorkspace(null); setEditor(null); setSaved(null);
      setSelectedBatch(null); setChecked(false); setPreview(null); setError("");
      setMessage("중앙 계정이 바뀌었습니다. 다시 불러와주세요. 원래 초안과 확정 요청은 해당 계정에 보관됩니다.");
    };
    void work(reload); window.addEventListener("bc-business-identity-changed", changed);
    return () => { generation.current++; working.current = false; window.removeEventListener("bc-business-identity-changed", changed); };
  }, []);
  useEffect(() => { onDirtyChange?.(unsaved || busy); return () => onDirtyChange?.(false); }, [unsaved, busy, onDirtyChange]);
  useEffect(() => { if (preview && modal.current && !modal.current.open) modal.current.showModal(); }, [preview]);
  function edit(patch) { setEditor(old => ({ ...old, ...patch })); setChecked(false); }
  function openDraft(row) { setSaved(row); setEditor(structuredClone(row.draft)); setPublicationMode(row.draft.publishAt ? "scheduled" : "immediate"); setScheduleInput(communicationScheduleInput(row.draft.publishAt)); setSelectedBatch(null); setStep("edit"); setChecked(false); setError(""); }
  function newDraft(kind) {
    setSaved(null); setEditor({ id: createUuidV4(), kind, title: "", body: "", targetStoreIds: [],
      month: kind === "feedback" ? communicationToday().slice(0, 7) : null, previousBatchId: null, publishAt: null });
    setPublicationMode(kind === "notice" ? "scheduled" : "immediate"); setScheduleInput("");
    setSelectedBatch(null); setStep("edit"); setChecked(false); setError("");
  }
  async function save(client, token) {
    if (scheduleInvalid) { const error = new Error("Invalid schedule"); error.code = "HQ_COMMUNICATION_SCHEDULE_INVALID"; throw error; }
    const row = await client.saveDraft({ binding, draft: editor, expectedRevision: saved?.revision ?? 0 });
    if (token !== generation.current) return null;
    setSaved(row); setEditor(structuredClone(row.draft)); setChecked(false); await reload(client, token); return row;
  }
  function revise(batch) {
    const current = workspace.drafts.find(row => row.draft.id === batch.draft.id);
    if (current) { openDraft(current); return; }
    setSaved({ draft: batch.draft, revision: batch.draftRevision });
    setEditor({ ...structuredClone(batch.draft), previousBatchId: batch.batchId });
    setPublicationMode(batch.draft.publishAt ? "scheduled" : "immediate"); setScheduleInput(communicationScheduleInput(batch.draft.publishAt));
    setSelectedBatch(null); setStep("edit"); setChecked(false);
  }
  async function transmit(client, token, batch) {
    let unconfirmed = false;
    for (const target of batch.targets.filter(target => target.state === "pending")) {
      if (token !== generation.current) return;
      try { await updateTarget(client, token, "settle", { binding, batchId: batch.batchId, targetStoreId: target.storeId }); }
      catch (error) { if (identityErrors.has(error?.code)) throw error; unconfirmed = true; }
      if (token !== generation.current) return;
    }
    if (token === generation.current) setMessage(unconfirmed ? "일부 매장의 결과를 확인하지 못했습니다. 아래에서 매장별 원요청을 확인해주세요."
      : "대상별 서버 등록·예약 결과를 확인했습니다. 예약 확정과 실제 게시, 매장 PC 전달과 읽음은 각각 구분합니다.");
  }
  const latestForSelected = selected && !workspace.batches.some(batch => batch.draft.id === selected.draft.id && batch.batchRevision > selected.batchRevision);
  return <section className="hq-communications" aria-label="본사 공지와 피드백" aria-busy={busy}>
    <header className="business-heading"><div>{pageTitle ? <h1>{pageTitle}</h1> : <h2>공지·피드백</h2>}<p>초안과 대상을 확인한 뒤 게시하고, 매장별 등록과 읽음을 따로 봅니다.</p></div>
      <button type="button" className="secondary-button" disabled={busy || unsaved} onClick={() => work(reload)}>다시 불러오기</button></header>
    {busy && <div className="hq-communication-progress"><ConnectionProgress label={workspace ? "공지 처리 결과를 확인하는 중입니다." : "현재 본사 연결과 공지 목록을 확인하는 중입니다."} /></div>}
    {error && <p className="business-error" role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {!workspace ? !error && !busy && <p role="status">현재 본사 연결을 확인해주세요.</p> : !workspace.available ? <p>현재 본사 계정 연결 후 사용할 수 있습니다.</p> : <>
      <div className="hq-communication-layout"><nav className="hq-communication-list" aria-label="안내 초안과 게시 이력">
        <h3>새 안내 작성</h3>{Object.entries(COMMUNICATION_KINDS).map(([kind, label]) => <button type="button" className="secondary-button" key={kind} disabled={busy || !!editor} onClick={() => newDraft(kind)}>{label}</button>)}
        <h3>보관한 초안</h3>{workspace.drafts.length ? workspace.drafts.map(row => <button type="button" className="secondary-button" key={row.id} disabled={busy || unsaved} onClick={() => openDraft(row)}>
          {row.draft.title || "제목 없는 초안"}<small>{COMMUNICATION_KINDS[row.draft.kind]}</small>
        </button>) : <p>보관한 초안이 없습니다.</p>}
        <h3>게시 요청·이전 원문</h3>{workspace.batches.map(batch => <button type="button" className="secondary-button" key={batch.batchId} disabled={busy} aria-pressed={selectedBatch === batch.batchId} onClick={() => { setSelectedBatch(batch.batchId); setChecked(false); }}>
          {batch.draft.title}<small>안내 {batch.batchRevision}판 · 등록 {batch.targets.filter(target => target.state === "acknowledged").length}/{batch.targets.length}{batch.draft.publishAt && ` · 예약 중 ${batch.targets.filter(target => target.state === "scheduled").length}곳`}</small>
        </button>)}
        <small>이 PC·현재 계정에서 보관한 초안과 게시 묶음입니다. 매장별 중앙 원문·읽음 이력은 기존 안내 문서에서도 확인할 수 있습니다.</small>
      </nav><div className="hq-communication-detail">
        {selected ? <article className="settings-card">
          <p>{COMMUNICATION_KINDS[selected.draft.kind]} · 안내 {selected.batchRevision}판</p><h3>{selected.draft.title}</h3>
          <p>내용·대상 확인 후 게시 요청 {date(selected.approvedAt)}</p><div className="hq-communication-body">{selected.draft.body}</div>
          {selected.draft.publishAt && <p className="hq-communication-schedule-summary">승인한 예약 시각 {scheduleDate(selected.draft.publishAt)}. 장애 복구 후 같은 원문·대상으로 자동 게시하며 게시 당시 조건이 바뀌면 보류합니다.</p>}
          <CommunicationBasis basis={selected.targets[0]?.request.document.communication.basis} />
          <CommunicationResults batch={selected} busy={busy} onPreview={(target, button) => { returnFocus.current = button; setPreview(target); }}
            onSchedule={target => work((client, token) => updateTarget(client, token, "refreshSchedule", { binding, batchId: selected.batchId, targetStoreId: target.storeId }))}
            onCancel={target => work((client, token) => updateTarget(client, token, "cancelSchedule", { binding, batchId: selected.batchId, targetStoreId: target.storeId }))}
            onRetry={target => work((client, token) => updateTarget(client, token, "settle", { binding, batchId: selected.batchId, targetStoreId: target.storeId }))}
            onRead={target => work((client, token) => updateTarget(client, token, "refreshReceipts", { binding, batchId: selected.batchId, targetStoreId: target.storeId }))} />
          <p>서버 등록은 매장 PC 도착·자동 다운로드·설치 성공의 증거가 아닙니다. 원문을 열기만 해서는 읽음이 기록되지 않습니다.</p>
          <div className="business-actions">{editor && <button type="button" className="secondary-button" disabled={busy} onClick={() => setSelectedBatch(null)}>작성 중 초안으로</button>}
            {latestForSelected && !editor && <button type="button" className="primary-button" disabled={busy || selected.targets.some(target => target.state === "pending" || target.state === "scheduled")} onClick={() => revise(selected)}>원문 보존하고 새 버전 작성</button>}</div>
          {selected.targets.some(target => target.state === "scheduled") && <p>예약 중인 매장은 결과 확인 또는 취소 확정 후 새 버전을 작성할 수 있습니다.</p>}
        </article> : editor ? <section className="settings-card">
          <p className="hq-communication-steps">초안·게시 시점 → 대상 매장 → 원문·대상·시각 확인 → 명시 게시 또는 예약</p>
          {step === "edit" && <form onSubmit={event => { event.preventDefault(); void work(async (client, token) => { if (await save(client, token)) setStep("targets"); }); }}>
            <h3>{editor.previousBatchId ? "새 버전 초안" : "안내 초안"}</h3>
            <label>안내 종류<select value={editor.kind} disabled={busy} onChange={event => edit({ kind: event.target.value,
              month: event.target.value === "feedback" ? communicationToday().slice(0, 7) : null,
              targetStoreIds: event.target.value === "feedback" ? editor.targetStoreIds.slice(0, 1) : editor.targetStoreIds })}>
              {Object.entries(COMMUNICATION_KINDS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label>
            <label>제목<input value={editor.title} maxLength={120} disabled={busy} onChange={event => edit({ title: event.target.value })} /></label>
            <label>전체 원문<textarea rows={12} value={editor.body} maxLength={48000} disabled={busy} onChange={event => edit({ body: event.target.value })} /></label>
            <fieldset className="hq-communication-schedule-editor" disabled={busy}><legend>게시 시점</legend>
              <label className="hq-communication-check"><input type="radio" name="communication-publication-mode" checked={publicationMode === "immediate"} onChange={() => { setPublicationMode("immediate"); edit({ publishAt: null }); }} />확인 후 즉시 게시</label>
              <label className="hq-communication-check"><input type="radio" name="communication-publication-mode" checked={publicationMode === "scheduled"} onChange={() => { setPublicationMode("scheduled"); edit({ publishAt: communicationScheduleUtc(scheduleInput) }); }} />시각을 정해 예약 게시</label>
              {publicationMode === "scheduled" && <><label>예약 게시 시각 (한국시간 · UTC+9)<input type="datetime-local" value={scheduleInput} required aria-describedby="communication-schedule-help" onChange={event => { setScheduleInput(event.target.value); edit({ publishAt: communicationScheduleUtc(event.target.value) }); }} /></label>
                <p id="communication-schedule-help">서버가 예약을 확정한 뒤 본사 PC를 닫아도 처리합니다. 서버 장애가 생기면 복구 후 같은 원문·대상으로 자동 게시합니다. 초안 저장만으로는 예약되지 않습니다.</p></>}
            </fieldset>
            <p>원문은 직접 준비합니다. 업데이트 설치·가격·설정·정책 수락은 이 게시로 실행되지 않습니다.</p>
            <div className="business-actions"><button type="button" className="secondary-button" disabled={busy || scheduleInvalid} onClick={() => work(async (client, token) => { if (await save(client, token)) { setEditor(null); setSaved(null); setMessage("초안을 보관했습니다. 아직 게시 또는 예약하지 않았습니다."); } })}>초안 저장하고 닫기</button>
              <button className="primary-button" disabled={busy || scheduleInvalid || !editor.title.trim() || !editor.body.trim()}>저장하고 대상 확인으로</button></div>
          </form>}
          {step === "targets" && <section><h3>대상 매장 확인</h3><p>{editor.kind === "feedback" ? "실적 피드백은 선택한 한 매장의 확정 마감만 근거로 사용합니다." : "이 원문을 게시할 매장을 직접 선택해주세요."}</p>
            {editor.kind === "feedback" ? <><label>피드백 대상<select disabled={busy} value={editor.targetStoreIds[0] ?? ""} onChange={event => edit({ targetStoreIds: event.target.value ? [event.target.value] : [] })}>
              <option value="">매장 선택</option>{workspace.stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label>
              <label>확정 마감 기간<input type="month" value={editor.month} disabled={busy} onChange={event => edit({ month: event.target.value })} /></label></>
              : <fieldset disabled={busy}><legend>선택한 매장 {editor.targetStoreIds.length}곳</legend>{workspace.stores.map(store => <label className="hq-communication-check" key={store.id}>
                <input type="checkbox" checked={editor.targetStoreIds.includes(store.id)} onChange={event => edit({ targetStoreIds: (event.target.checked ? [...editor.targetStoreIds, store.id] : editor.targetStoreIds.filter(id => id !== store.id)).sort() })} />{store.name}</label>)}</fieldset>}
            <div className="business-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => { setStep("edit"); setChecked(false); }}>원문으로 돌아가기</button>
              <button type="button" className="primary-button" disabled={busy || !editor.targetStoreIds.length} onClick={() => work(async (client, token) => {
                const row = await save(client, token); if (!row || token !== generation.current) return;
                const reviewed = await client.review({ binding, draftId: row.draft.id, revision: row.revision });
                if (token !== generation.current) return; setSaved(reviewed); setStep("review"); setChecked(false); await reload(client, token);
              })}>원문·대상 함께 검토</button></div>
          </section>}
          {step === "review" && saved?.review && <><CommunicationReview review={saved.review} />
            <label className="hq-communication-check hq-communication-confirm"><input type="checkbox" checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)} />{saved.draft.publishAt ? "전체 원문·대상 매장·한국시간 게시 시각·장애 복구 후 자동 게시·표시된 실적 근거를 확인했고 예약합니다." : "전체 원문·대상 매장·표시된 실적 근거를 확인했고 지금 게시합니다."}</label>
            <div className="business-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => { setStep("edit"); setChecked(false); }}>내용 또는 대상 수정</button>
              <button type="button" className="primary-button" disabled={busy || !checked || unsaved} onClick={() => work(async (client, token) => {
                const batch = await client.prepare({ binding, draftId: saved.draft.id, revision: saved.revision, reviewHash: saved.review.hash, confirmed: true });
                if (token !== generation.current) return; setEditor(null); setSaved(null); setChecked(false); setSelectedBatch(batch.batchId);
                reflectBatch(batch, token); await transmit(client, token, batch);
              })}>{saved.draft.publishAt ? "확인한 안내 예약" : "확인한 안내 게시"}</button></div>
          </>}
        </section> : <p>안내 종류를 선택해 초안을 작성하거나 보관한 원문을 열어주세요.</p>}
      </div></div>
      <p className="hq-communication-boundary">서버 예약 확정과 실제 게시, 매장 PC 전달과 명시 읽음은 각각 확인합니다. 읽음은 약정 수락·가격 변경·업데이트 설치 결과와 다릅니다.</p>
    </>}
    {preview && <dialog className="hq-communication-preview" aria-labelledby="hq-communication-preview-title" ref={modal} onCancel={() => { setPreview(null); returnFocus.current?.focus(); }} onClose={() => { setPreview(null); returnFocus.current?.focus(); }}>
      <h3 id="hq-communication-preview-title">{preview.name}에 {preview.state === "acknowledged" ? "게시한" : "보낼"} 원문</h3>
      <p>{COMMUNICATION_KINDS[preview.request.document.communication.kind]} · 이 매장 문서 {preview.request.document.revision}판</p>
      {preview.request.publishAt && <p>승인한 예약 시각 {scheduleDate(preview.request.publishAt)}</p>}
      <h4>{preview.request.document.title}</h4><div className="hq-communication-body">{preview.request.document.body}</div>
      <CommunicationBasis basis={preview.request.document.communication.basis} /><p>이 미리보기는 매장관리자의 읽음 확인을 만들지 않습니다.</p>
      <button type="button" className="primary-button" onClick={() => modal.current?.close()}>원래 화면으로</button>
    </dialog>}
  </section>;
}
