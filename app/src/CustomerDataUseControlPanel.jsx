import { useEffect, useRef, useState } from "react";
import { isCustomerUseTarget } from "./domain/customerDataUseControl.js";
import { customerDataRequestLabels, customerDataRequestTime } from "./domain/customerDataRequestPresentation.js";
import "./CustomerDataUseControlPanel.css";
import { Drawing } from "./charting/TimelineDrawing.jsx";
import { chartViews } from "./data.js";
import { fontSize, INK } from "./charting/textTools.js";
import "./charting/chartDocument.css";

const fresh = () => crypto.randomUUID();
const labels = { concern: "고민", goals: "목표", bodyAreas: "관리 부위", text: "내용", memo: "메모", note: "메모", "draft.note": "문의 글",
  answers: "문진 답변", assessment: "확인 내용", summary: "요약", document: "글 차트", content: "내용", blocks: "내용",
  chiefComplaint: "주요 고민", precautions: "주의사항", symptoms: "상태", pain: "불편감", medications: "복용약",
  medicalHistory: "건강 이력", treatment: "관리 내용", recommendations: "안내", plan: "다음 관리", sections: "항목",
  title: "제목", value: "내용", label: "항목", voiceSummaryRefs: "확정 요약", body: "본문", fields: "기록 항목" };
const hidden = /^(id|.*Id|.*Ids|.*Hash|.*Fingerprint|.*Revision|revision|storeName|customerUseRestricted|synthetic|editFence|dataRequest.*|createdBy.*|updatedBy.*|schema.*|version|kind|type|status|deletedAt)$/;
function Reading({ value, depth = 0 }) {
  if (value == null || value === "" || depth > 8) return null;
  if (typeof value !== "object") return <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{String(value)}</span>;
  if (Array.isArray(value)) return <ul>{value.map((item, index) => <li key={index}><Reading value={item} depth={depth + 1} /></li>)}</ul>;
  return <dl>{Object.entries(value).filter(([key, item]) => !hidden.test(key) && item != null && item !== "").map(([key, item]) => <div key={key}><dt>{labels[key] ?? (key.endsWith("At") || key === "date" ? "기록 시각" : "세부 내용")}</dt><dd><Reading value={item} depth={depth + 1} /></dd></div>)}</dl>;
}

export function CustomerUseRecordReading({ item }) {
  if (!item.record) return <p>{item.noteState === "redacted" ? "이미 정리된 문의 글입니다. 본문을 복원하지 않습니다." : "현재 원 기록을 확인할 수 없습니다."}</p>;
  if (item.target.storeName !== "chartSessions") return <Reading value={item.record} />;
  const payload = item.record.payload ?? {}, document = payload.document;
  const pictures = (drawings, key) => chartViews.filter(view => drawings?.[view.id]?.length).map(view => <section key={`${key}:${view.id}`} aria-label={`${view.label} 읽기 전용 그림 차트`}>
    <h5>{view.label}</h5><div className="customer-use-drawing"><Drawing view={view} content={{ drawings }} tool="pan" zoom={1} /></div>
  </section>);
  const text = blocks => (blocks ?? []).map((block, index) => <p key={block.id ?? index} style={{ whiteSpace: "pre-wrap", color: INK[block.color] ?? INK.ink, fontSize: fontSize(block.size), fontWeight: block.bold ? 700 : 400 }}>{block.text}</p>);
  return <>
    {document && <p>{document.date} · {document.authorName} · {customerDataRequestTime(document.at)}</p>}
    {text(document?.blocks)}{pictures(payload.annotationsByView, "current")}
    {(document?.originals ?? []).map((original, index) => <details key={index}><summary>수정 전 원본 · {customerDataRequestTime(original.at)}</summary>{text(original.blocks)}{pictures(original.annotationsByView, `original-${index}`)}</details>)}
    <Reading value={{ ...item.record, payload: { ...payload, document: null, annotationsByView: null } }} />
  </>;
}

export function CustomerDataUseControlPanel({ customer, api, preview, onChanged, disabled = false, onBusyChange }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false), [review, setReview] = useState(null), [resume, setResume] = useState(null);
  const [purpose, setPurpose] = useState("request_handling"), [confirmedAt, setConfirmedAt] = useState("");
  const [method, setMethod] = useState("in_person"), [person, setPerson] = useState("customer"), [reference, setReference] = useState("");
  const alive = useRef(true), currentApi = useRef(api), stopId = useRef(fresh()), actionId = useRef(fresh()), pending = useRef(false);
  currentApi.current = api;
  useEffect(() => { alive.current = true; return () => { alive.current = false; onBusyChange?.(false); }; }, []);
  useEffect(() => { setConfirmStop(false); stopId.current = fresh(); }, [preview?.targetHash]);
  async function run(input) {
    if (pending.current || disabled || !currentApi.current?.useExchange) return;
    pending.current = true; setBusy(true); onBusyChange?.(true); setError(""); setReview(null);
    try {
      const value = await currentApi.current.useExchange({ ...input, customerId: customer.id });
      if (!alive.current) return;
      if (value.customerId !== customer.id || value.storeId !== customer.storeId) throw new Error("요청한 고객의 활용 상태와 다릅니다.");
      const { records: privateRecords, ...status } = value;
      setData(status);
      if (input.action === "use-review") setReview(privateRecords ?? []);
      if (["use-restrict", "use-resume"].includes(input.action)) { setConfirmStop(false); setResume(null); onChanged?.(); }
    } catch (caught) { if (alive.current) setError(caught.message || "확인하지 못했습니다. 같은 요청의 현재 상태를 다시 확인해주세요."); }
    finally { pending.current = false; if (alive.current) { setBusy(false); onBusyChange?.(false); } }
  }
  useEffect(() => { void run({ action: "use-list", requestId: "use-status" }); }, []);
  const available = preview?.targets?.length > 0 && preview.targets.every(isCustomerUseTarget);
  const ownerOf = control => control.owner === "local_customer_note" ? "local" : "pc";
  const head = control => ({ requestId: control.requestId, owner: ownerOf(control), expectedRevision: control.revision, authorityHash: control.authorityHash });
  return <section className="customer-request-review customer-use-control" aria-labelledby="customer-use-heading">
    <h3 id="customer-use-heading">기록·문의 글 활용 중단·재개</h3>
    <p>중단한 기록은 관리자도 일반 상담·차팅에서 보지 않습니다. 원문 삭제와 다르며, 이 고객의 새 관리는 계속할 수 있습니다.</p>
    {error && <p role="alert" className="customer-request-error">{error}</p>}
    <div className="customer-request-secondary-actions">
      <button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => void run({ action: "use-list", requestId: "use-status" })}>현재 활용 상태 확인</button>
      <button type="button" className="secondary-button" disabled={busy || disabled || !available} onClick={() => { setConfirmStop(true); setResume(null); setReview(null); }}>위에서 확인한 기록 활용 중단</button>
    </div>
    {!preview && <p>위에서 방문·독립 차트·건강 관련 공통 메모 또는 문의 글을 선택하고 ‘요청 대상 확인’을 눌러주세요.</p>}
    {preview && !available && <p>판매·혜택 메모는 활용 중단 대상에 포함되지 않습니다. 건강 기록과 공통 메모만 선택해주세요.</p>}
    {confirmStop && <div className="customer-request-person"><strong>{customer.name} · 확인한 기록 {preview.targets.length}건</strong>
      <p>문의 글은 이 앱에 저장된 정확한 판본에서, PC 기록은 PC의 같은 원문과 대조해서 처리합니다. 함께 선택한 범위는 차례로 처리하며, 각 결과를 따로 보여드립니다. 원문 삭제는 별도로 진행합니다.</p>
      <button type="button" className="primary-button" disabled={busy || disabled} onClick={() => void run({ action: "use-restrict", requestId: stopId.current, preview })}>선택 기록 활용 중단 확정</button>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirmStop(false)}>취소</button>
    </div>}
    {data?.pcState === "unverified" && <p role="status">PC의 현재 활용 상태는 확인하지 못했습니다. 이 앱의 문의 글 결과와 저장된 마지막 PC 상태를 보여드립니다. PC 기록이 없거나 모두 처리되었다는 뜻은 아닙니다.</p>}
    {data?.controls?.length === 0 && <p>{data.pcState === "confirmed" ? "확인된 활용 중단 요청이 없습니다." : "이 앱에 확인된 문의 글 활용 중단 요청이 없습니다."}</p>}
    {data?.pendingRequests?.map(item => <article key={`pending:${item.requestId}`} className="customer-request-person">
      <strong>함께 선택한 범위의 확인이 남아 있습니다.</strong>
      <ul>{item.parts.map(part => <li key={part.owner}>{part.owner === "local" ? "이 앱의 문의 글" : "PC 기록"} · {part.count}건 · {part.state === "applied" ? "처리 확인" : "처리 미확인"}</li>)}</ul>
      <p>확인된 부분은 유지합니다. 같은 대상의 남은 부분만 다시 확인·처리합니다.</p>
      <button type="button" className="secondary-button" disabled={busy || disabled || !item.retryAllowed} onClick={() => void run({ action: "use-restrict", requestId: item.requestId })}>같은 대상의 남은 처리 다시 시도</button>
      {!item.retryAllowed && <p>{item.profileChanged ? "처음 요청한 PC 연결 대상이 바뀌었습니다. 원래 PC의 연결을 확인해야 이 요청을 이어 처리할 수 있습니다." : "처음 요청한 관리자와 기기에서 같은 요청을 이어 처리해주세요."}</p>}
    </article>)}
    {data?.controls?.map(control => <article key={`${ownerOf(control)}:${control.requestId}`} className="customer-request-person">
      <strong>{ownerOf(control) === "local" ? "이 앱의 문의 글" : "PC 기록"} · {control.state === "restricted" ? "일반 활용 중단" : "고객 새 확인 후 재개"} · {control.selection.targets.length}건</strong>
      <span>{customerDataRequestTime(control.updatedAt)}</span>
      {ownerOf(control) === "local" && <p>이 앱의 저장소에서 적용했습니다. PC나 다른 기기의 수신 확인을 뜻하지 않습니다.</p>}
      {ownerOf(control) === "pc" && <ul>{(data.devices?.find(item => item.requestId === control.requestId)?.devices ?? []).map(device => <li key={`${device.deviceId}:${device.bindingHash}`}>
        {device.name} · {device.state === "applied" ? "앱 일반 조회에 반영 확인" : "이 회차 반영 미확인"}
      </li>)}</ul>}
      {control.state === "restricted" && <>
        <label>별도 열람 목적 <select value={purpose} disabled={busy || disabled} onChange={event => { setPurpose(event.target.value); setReview(null); }}><option value="request_handling">고객 요청 처리</option><option value="retention_review">별도 보존 사유 확인</option></select></label>
        <div className="customer-request-secondary-actions"><button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => void run({ action: "use-review", ...head(control), purpose })}>이 목적의 관리자 별도 열람</button>
          <button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => { setResume(control); setReview(null); setConfirmedAt(""); setReference(""); actionId.current = fresh(); }}>고객 새 확인 후 재개 준비</button></div>
      </>}
    </article>)}
    {review && <section aria-label="관리자 목적별 별도 열람"><h4>{purpose === "request_handling" ? "고객 요청 처리" : "별도 보존 사유 확인"}를 위한 열람</h4>
      <p>이 열람은 상담용 재개가 아닙니다. 창을 닫으면 이 화면의 열람 내용을 비웁니다.</p>
      {review.map((item, index) => <article key={index}><h4>{item.target.storeName === "syncMeta" ? "문의 글" : customerDataRequestLabels[item.target.storeName] ?? "선택 기록"} {index + 1}</h4><CustomerUseRecordReading item={item} /></article>)}
      <button type="button" className="secondary-button" onClick={() => setReview(null)}>별도 열람 닫기</button>
    </section>}
    {resume && <fieldset className="customer-request-scope" disabled={busy || disabled}><legend>재개할 새 고객 확인 근거</legend>
      <p>이 요청을 중단한 뒤 고객이 새로 확인한 의사만 기록해주세요. 건강 내용은 입력하지 않습니다.</p>
      <label>확인 일시 <input type="datetime-local" value={confirmedAt} onChange={event => setConfirmedAt(event.target.value)} /></label>
      <label>확인 방법 <select value={method} onChange={event => setMethod(event.target.value)}><option value="in_person">대면 확인</option><option value="paper">새 종이 확인</option><option value="phone">전화 확인</option></select></label>
      <label>확인한 사람 <select value={person} onChange={event => setPerson(event.target.value)}><option value="customer">고객 본인</option><option value="legal_guardian">법정대리인</option></select></label>
      <label>확인 문서 번호 (있는 경우) <input value={reference} maxLength={80} onChange={event => setReference(event.target.value)} placeholder="영문·숫자 번호" /></label>
      <div className="customer-request-secondary-actions"><button type="button" className="primary-button" disabled={!confirmedAt || !!reference && !/^[A-Za-z0-9._:/-]{1,80}$/.test(reference)} onClick={() => void run({ action: "use-resume", ...head(resume), actionId: actionId.current,
        confirmation: { confirmedAt: new Date(confirmedAt).toISOString(), method, person, reference: reference || null } })}>새 확인 근거를 남기고 명시 재개</button>
        <button type="button" className="secondary-button" onClick={() => setResume(null)}>취소</button></div>
    </fieldset>}
    {busy && <p role="status">선택한 범위의 활용 상태를 확인하고 있습니다.</p>}
    <p>PC 기록의 기기 표시는 확인된 관리 기기의 앱 일반 조회 반영 결과입니다. 연결하지 않은 기기와 아직 보내지 않은 원본은 확인이 남아 있으며, 별도 보관 사본의 삭제 완료를 뜻하지 않습니다.</p>
  </section>;
}
