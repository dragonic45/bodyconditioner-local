import { isStoreManagerActor } from "./domain/masterStoreAccess.js";
import { useEffect, useRef, useState } from "react";
import { shopDateKey } from "./shopDate.js";
import { formatWon } from "./money.js";
import { sameCloseDeliveryTarget } from "./domain/dailyCloseDelivery.js";
import {dailyCloseData,dailyCloseRevision} from "./domain/employeeDailyCloseCleanup.js";
import "./closeRequests.css";

const states = { unclosed: "미마감", correction_needed: "수정 확인 필요", pending_delivery: "전달 대기", received: "본사 수신 확인" };
const stamp = value => new Date(value).toLocaleString("ko-KR");
const priorConnection = (row, data) => !!row && (row.deliveryMode === "central") !== (data?.deliveryMode === "central")
  || !!row && data?.deliveryMode === "central" && !sameCloseDeliveryTarget(row.deliveryTarget, data.deliveryTarget);
const deliveryLabel = (row, data) => row.state === "acknowledged" ? priorConnection(row, data) ? "이전 연결 수신 확인" : "본사 수신 확인"
  : row.custody?.code ? "전달 확인 필요" : row.custody?.acceptedAt ? "PC 자동 전달 대기" : "전달 준비 대기";
const deliveryHint = code => ({
  HQ_NOT_CONFIGURED: "마감 원본은 보관되어 있습니다. 본사 연결을 설정한 뒤 확정한 관리자가 전달을 확인해주세요.",
  HQ_CUSTODY_DESTINATION_CHANGED: "승인된 본사 연결이 바뀌어 전송을 보류했습니다. 기존 확정본을 다른 서버에 자동으로 보내지 않습니다.",
  HQ_CUSTODY_MISSING: "맡겨 둔 전달 대기함을 찾지 못했습니다. 마감 원본은 남아 있으며 대기함 복구 확인이 필요합니다.",
  HQ_CUSTODY_INTEGRITY_FAILED: "전달 대기함의 원본 검사가 맞지 않아 보류했습니다. 마감 기록은 덮어쓰지 않습니다.",
  HQ_CUSTODY_CENTRAL_REVIEW_REQUIRED: "이전 연결에서 확정한 마감입니다. 새 본사로 자동 전송하지 않고 원본을 보관합니다. 전달 대상 재확인이 필요합니다.",
  HQ_CLOSE_DESTINATION_CHANGED: "확정할 때 승인한 본사 연결과 현재 연결이 다릅니다. 원본을 보관하고 전달을 보류했습니다.",
  HQ_CLOSE_APPROVER_CHANGED: "확정 관리자의 현재 권한이 달라져 전달을 보류했습니다. 기존 마감은 보관되어 있습니다.",
  HQ_AUTHORITY_LINK_REQUIRED: "PC와 본사 매장의 계정 연결 확인이 필요합니다. 로컬 마감 원본은 보관합니다.",
  HQ_RETAINED_DELIVERY_REVIEW_REQUIRED:"개인별 기록 정리 후 집계입니다. 미전송 이전본은 자동 승인하지 않으므로 전달 내용을 확인하고 명시 승인해주세요.",
  HQ_CUSTODY_ORIGINAL_REAPPEARED:"정리한 날짜의 원문이 다시 나타나 전달을 보류했습니다. 직원자료 요청에서 현재 결과를 확인해주세요.",
  DAILY_LOCAL_CLEANUP_IN_PROGRESS:"이 PC의 마감 정리가 진행 중입니다. 직원자료 요청에서 같은 요청을 이어가거나 현재 결과를 확인해주세요.",
})[code] || "마감 원본은 보관되어 있습니다. 본사 연결·전달 상태를 확인해주세요.";
const reviewError = error => ({
  HQ_CUSTODY_REVIEW_CHANGED: "비교 중 마감·수신·권한 정보가 바뀌었습니다. 새로 확인해주세요.",
  HQ_CUSTODY_BUSY: "PC가 마감을 전달 중입니다. 잠시 후 다시 확인해주세요.",
  HQ_CUSTODY_REVIEW_CHAIN_REQUIRED: "이 날짜의 이전 확정본 일부가 없습니다. 원본을 보존하고 이전 자료를 확인해주세요.",
  HQ_CUSTODY_REVIEW_REUSED: "같은 전환 요청의 내용이 다릅니다. 새로 확인해주세요.",
})[error.code] || (error.code?.startsWith("HQ_") ? deliveryHint(error.code) : error.message);

export function DailyClosePanel({ api, actor, disabled = false, onDirtyChange, onConfirmed }) {
  const apiRef = useRef(api); apiRef.current = api;
  const [date, setDate] = useState(shopDateKey()), [data, setData] = useState(null);
  const [requestDays, setRequestDays] = useState([]);
  const [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const [deliveryReview, setDeliveryReview] = useState(null), [reviewChecked, setReviewChecked] = useState(false);
  const generation = useRef(0), submitting = useRef(false), intent = useRef(crypto.randomUUID());
  const manager = isStoreManagerActor(actor);
  async function reload(token = generation.current) {
    const [next, inbox] = await Promise.all([apiRef.current.load(date), apiRef.current.requests?.()]);
    if (token === generation.current) { setData(next); setRequestDays(inbox?.days ?? []); setChecked(false); setDeliveryReview(null); setReviewChecked(false); intent.current = crypto.randomUUID(); }
  }
  useEffect(() => {
    const token = ++generation.current; setData(null); setChecked(false); setDeliveryReview(null); setReviewChecked(false); setError(""); setMessage("");
    if (manager) reload(token).catch(e => { if (token === generation.current) setError(e.message); });
    return () => { generation.current += 1; };
  }, [date, actor?.id, actor?.storeId, manager]);
  useEffect(() => { onDirtyChange?.(checked || busy || !!deliveryReview); return () => onDirtyChange?.(false); }, [checked, busy, deliveryReview, onDirtyChange]);
  useEffect(() => {
    const update = () => { if (!checked && !busy && !deliveryReview) reload().catch(e => setError(e.message)); };
    if (manager) window.addEventListener("bc-business-updated", update);
    return () => window.removeEventListener("bc-business-updated", update);
  }, [date, checked, busy, manager, deliveryReview]);
  async function reviewDelivery(apply = false) {
    if (disabled || submitting.current || apply && (!reviewChecked || !deliveryReview)) return;
    submitting.current = true; setBusy(true); setError(""); setMessage(""); const token = generation.current;
    try {
      if (apply) {
        await apiRef.current.approveDelivery(deliveryReview);
        if (token === generation.current) { setMessage("현재 본사 연결로 전달을 승인했습니다. 원문과 이전 수신 기록은 유지됩니다."); await reload(token); }
      } else {
        const prepared = await apiRef.current.previewDelivery(date);
        if (token === generation.current) { setDeliveryReview(prepared); setReviewChecked(false); }
      }
    } catch (e) {
      if (token === generation.current) { setError(reviewError(e)); await reload(token).catch(() => {}); }
    } finally { submitting.current = false; if (token === generation.current) setBusy(false); }
  }
  async function confirm() {
    if (!data || !checked || disabled || submitting.current) return;
    submitting.current = true; setBusy(true); setError(""); setMessage("");
    const token = generation.current;
    try {
      await apiRef.current.confirm({ businessDate: date, preview: data.snapshot, sourceBasis: data.sourceBasis,
        deliveryMode: data.deliveryMode ?? "legacy", deliveryTarget: data.deliveryTarget ?? null,
        reviewedRequestIds: data.openRequests.map(row => row.id), intentId: intent.current,
        expectedRevision: data.latest?dailyCloseRevision(data.latest):0, confirmed: true });
      if (token !== generation.current) return;
      setMessage("마감을 이 PC에 저장했습니다. 본사에 도착하면 수신 확인으로 바뀝니다.");
      await reload(token);
      onConfirmed?.();
    } catch (e) {
      if (token === generation.current) { setError(e.message); setChecked(false); await reload(token).catch(() => {}); }
    } finally { submitting.current = false; if (token === generation.current) setBusy(false); }
  }
  if (!manager) return <section className="settings-card"><h2>일별 마감</h2><p>마감은 해당 매장의 매장관리자가 확정합니다. 본사는 받은 확정본을 확인합니다.</p></section>;
  const canConfirm = data && ["unclosed", "correction_needed"].includes(data.state);
  const canReviewDelivery = data?.deliveryMode === "central" && data.deliveryTarget && api.previewDelivery
    && data.history.some(row => priorConnection(row, data) || row.state === "pending"
      && ((row.retainedView?row.confirmation?.actorId:row.close.confirmedBy.accountId) !== actor.id && !row.custody?.acceptedAt
        || /AUTHORITY|APPROVER|MISSING|CENTRAL_REVIEW|DESTINATION|RETAINED_DELIVERY_REVIEW/.test(row.custody?.code ?? "")));
  return <section className="settings-card daily-close-panel" aria-label="일별 마감">
    <header className="business-heading"><div><h2>일별 마감</h2><small>확인한 날짜의 실적만 본사에 전달</small></div><div className="business-actions">
      <label>마감 날짜<input type="date" value={date} max={shopDateKey()} disabled={disabled || checked || busy || !!deliveryReview} onChange={e => setDate(e.target.value)} /></label>
      <button type="button" className="secondary-button" disabled={disabled || busy} onClick={() => { setError(""); reload().catch(e => setError(e.message)); }}>새 내용 확인</button>
    </div></header>
    {error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    {requestDays.length > 0 && <section className="daily-close-inbox" aria-label="미확인 요청 날짜"><strong>직원 확인 요청 {requestDays.reduce((n, row) => n + row.count, 0)}건</strong>
      <div>{requestDays.map(row => <button className="secondary-button" key={row.date} type="button" aria-pressed={date === row.date}
        disabled={disabled || checked || busy || !!deliveryReview} onClick={() => setDate(row.date)}>{row.date} · {row.count}건</button>)}</div></section>}
    {!data && !error && <p>해당 날짜의 기록을 확인하고 있습니다.</p>}
    {data && <>
      <p className={`daily-close-status state-${data.state}`}><strong>{data.state === "received" && priorConnection(data.latest, data) ? "이전 연결 수신 확인" : states[data.state]}</strong>{data.latest && <span> · {dailyCloseRevision(data.latest)}차 확정 · {stamp(data.latest.retainedView?.originalRef.confirmedAt??data.latest.close.confirmedAt)}</span>}</p>
      {data.latest?.retainedView&&<p>개인별 기록 정리 후 집계 · 매장 합계와 남아 있는 다른 직원의 기록은 유지합니다. 새 정정본 수신은 중앙의 과거 원문 정리 완료를 뜻하지 않습니다.</p>}
      <div className="business-metrics"><div><small>현재 내부 판매</small><strong>{formatWon(data.snapshot.total.amount)}</strong></div><div><small>판매 기록</small><strong>{data.snapshot.total.records}건</strong></div><div><small>예약 / 취소</small><strong>{data.snapshot.reservations.booked} / {data.snapshot.reservations.cancelled}건</strong></div>
        <div><small>직전 확정 금액</small><strong>{data.latest ? formatWon(dailyCloseData(data.latest).snapshot.total.amount) : "미마감"}</strong></div></div>
      {data.state === "correction_needed" && <p>확정 후 원본 내역이 바뀌었거나 확인 요청이 있습니다. 수정 마감을 확정하기 전까지 본사의 이전 확정본은 그대로 유지됩니다.</p>}
      {data.latest?.state === "pending" && <p role="status">{deliveryLabel(data.latest, data)} · {data.latest.custody?.code ? deliveryHint(data.latest.custody.code)
        : data.latest.custody?.acceptedAt ? "PC 연결 서비스가 켜져 있으면 직원 잠금 중에도 전달을 이어갑니다." : "확정한 관리자의 전달 준비 후 자동으로 보냅니다. 아직 본사에 도착한 상태는 아닙니다."}</p>}
      {data.deliveryMode === "central" && !data.deliveryTarget && <p role="status">본사 계정 연결 확인 전입니다. 지금 확정하면 이 PC에만 보관하며 자동 전달은 시작하지 않습니다.</p>}
      {canReviewDelivery && !deliveryReview && <button type="button" className="secondary-button" disabled={disabled || busy || checked} onClick={() => reviewDelivery()}>이전 마감 · 전달 대상 확인</button>}
      {deliveryReview && <section className="settings-card" aria-label="마감 전달 전환 비교"><h3>기존 확정본 전달 승인</h3>
        <p>전달 대상: <strong>{deliveryReview.storeName}</strong> · 현재 본사 연결</p>
        <div className="business-table"><table className="data-table"><thead><tr><th>확정본</th><th>내부 판매</th><th>기존 전달 기록</th></tr></thead><tbody>
          {deliveryReview.preview.items.map(item => <tr key={item.id}><th scope="row">{item.revision}차 · {item.businessDate}</th><td>{formatWon(item.amount)}</td><td>{item.previousReceived ? "이전 수신 확인 있음" : item.previousSource === "native" ? "PC 대기함에 보관" : "로컬 확정본만 보관"}</td></tr>)}
        </tbody></table></div>
        <small>{deliveryReview.request.action.includes("retained")?"개인 연결을 제거한 별도 정리본을 새로 승인합니다. 원문 서명을 바꾸어 쓰지 않습니다. 이미 중앙에 있는 과거 원문은 별도 정리 전까지 유지하며, 없는 이전본만 순서대로 수신합니다.":"원래 확정자·내용·이전 수신 기록은 유지합니다. 수정본의 순서를 지키기 위해 이 날짜의 이전 확정본도 함께 전달합니다. 현재 본사의 중복·버전 일치 여부는 전달 시 확인합니다."}</small>
        <div className="daily-close-confirm"><label><input type="checkbox" checked={reviewChecked} disabled={disabled || busy} onChange={e => setReviewChecked(e.target.checked)} />비교한 확정본을 현재 본사 연결로 전달하는 데 동의합니다.</label>
          <div className="business-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => { setDeliveryReview(null); setReviewChecked(false); }}>취소</button>
            <button type="button" className="primary-button" disabled={disabled || busy || !reviewChecked} onClick={() => reviewDelivery(true)}>{busy ? "승인 처리 중…" : "전달 승인"}</button></div></div>
      </section>}
      {data.openRequests.length > 0 && <details open><summary>매장 내부 확인 요청 {data.openRequests.length}건</summary>{data.openRequests.map(row => <p key={row.id}><strong>{row.requestedByName || "직원"}</strong> · {stamp(row.createdAt)}<br />{row.note || "내역 재확인 요청"}</p>)}<small>이 메모는 본사에 보내지 않습니다.</small></details>}
      <details><summary>본사에 전달할 집계 확인</summary><div className="business-table"><table className="data-table"><thead><tr><th>관리사</th><th>판매 기록</th><th>내부 판매</th></tr></thead><tbody>{data.snapshot.staff.map(row => <tr key={row.staffId}><th scope="row">{row.name}</th><td>{row.records}건</td><td>{formatWon(row.amount)}</td></tr>)}</tbody></table></div><p>고객 이름·연락처·차트·예약 메모는 제외합니다. 카드 승인·정산액이 아니라 이 PC에 도착한 내부판매 기록 기준입니다.</p></details>
      {canConfirm && !deliveryReview && <div className="daily-close-confirm"><label><input type="checkbox" checked={checked} disabled={disabled || busy} onChange={e => setChecked(e.target.checked)} />{date}의 판매·예약과 휴대폰 반영 상태를 확인했습니다.</label>
        <button type="button" className="primary-button" disabled={!checked || disabled || busy} onClick={confirm}>{busy ? "마감 저장 중…" : data.latest ? "수정 마감 확정" : "일별 마감 확정"}</button></div>}
      {canConfirm && <small>확정하면 이 확정본의 자동 전달을 요청합니다. 새 통계나 수정 마감은 자동으로 만들지 않습니다.</small>}
      {data.history.length > 0 && <details><summary>확정 이력 {data.history.length}개 버전</summary><div className="business-table"><table className="data-table"><thead><tr><th>확정</th><th>내부 판매</th><th>전달 상태</th></tr></thead><tbody>{[...data.history].reverse().map(row => <tr key={row.id}><th scope="row">{dailyCloseRevision(row)}차<small>{stamp(row.retainedView?.originalRef.confirmedAt??row.close.confirmedAt)}</small>{row.retainedView&&<small>개인별 기록 정리 후 집계</small>}</th><td>{formatWon(dailyCloseData(row).snapshot.total.amount)}</td><td>{deliveryLabel(row, data)}{row.receipt?.variant==="original-reference"&&<small>중앙의 이전 원본 참조 수신 · 과거 정리 아님</small>}</td></tr>)}</tbody></table></div></details>}
    </>}
  </section>;
}

export function HeadquartersDailyCloses({ rows = [], month, stores = [] }) {
  const dataOf = row => row.retainedView ?? row.close;
  const filtered = rows.filter(row => row.businessDate.startsWith(month));
  const storeIds = [...new Set(rows.map(row => row.sourceStoreId))].sort();
  const storeLabel = id => stores.find(store => store.id === id)?.name || `매장 ${storeIds.indexOf(id) + 1} · 이름 등록 전`;
  const sum = filtered.reduce((amount, row) => amount + dataOf(row).snapshot.total.amount, 0);
  return <section className="settings-card" aria-label="본사 일별 확정 마감"><h2>받은 일별 마감</h2>
    <p>{month} · {filtered.length}개 매장·날짜 수신 · 받은 확정본 합계 {filtered.length ? formatWon(sum) : "확인 전"}</p>
    <small>아직 마감하지 않았거나 도착하지 않은 날은 0원으로 계산하지 않습니다. 같은 날짜는 최신 확정본만 합산합니다.</small>
    <div className="business-table"><table className="data-table"><thead><tr><th>매장</th><th>영업일</th><th>확정 버전</th><th>내부 판매</th><th>예약 / 취소</th></tr></thead><tbody>{[...filtered].sort((a, b) => b.businessDate.localeCompare(a.businessDate) || a.sourceStoreId.localeCompare(b.sourceStoreId)).map(row => <tr key={row.id}><th scope="row">{storeLabel(row.sourceStoreId)}</th><td>{row.businessDate}</td><td>{row.retainedView?.originalRef.revision ?? row.close.revision}차{row.retainedView && <small>개인별 기록 정리 후 집계</small>}</td><td>{formatWon(dataOf(row).snapshot.total.amount)}</td><td>{dataOf(row).snapshot.reservations.booked} / {dataOf(row).snapshot.reservations.cancelled}</td></tr>)}</tbody></table></div>
  </section>;
}
