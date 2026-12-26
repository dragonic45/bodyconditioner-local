import { useMemo, useState } from "react";
import { buildHeadquartersStoreReview } from "./domain/headquartersStoreReview.js";
import { formatWon } from "./money.js";
import { shopDateKey } from "./shopDate.js";

const amount = value => value === null ? "마감 미수신" : formatWon(value);
const count = value => value === null ? "마감 미수신" : `${value.toLocaleString("ko-KR")}건`;
const time = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("ko-KR") : "확인 기록 없음";

export function HeadquartersStoreReview({ data, month, disabled = false, onPropose, onSources, today = shopDateKey() }) {
  const [selection, setSelection] = useState("");
  const allowed = !data.connection.central || data.businessBinding && data.centralRole === "hq";
  const ids = allowed ? [...new Set(data.connection.storeIds ?? [])] : [];
  const storeId = ids.includes(selection) ? selection : ids[0] ?? "";
  const label = id => data.connection.stores?.find(store => store.id === id)?.name || `연결 매장 ${ids.indexOf(id) + 1}`;
  const view = useMemo(() => {
    if (!storeId) return null;
    try { return buildHeadquartersStoreReview({ storeId, month, today, knownStoreIds: ids,
      rows: data.remoteDailyCloses, catalogs: data.remoteCatalogs }); }
    catch (error) { return { error: error.message }; }
  }, [storeId, month, today, data.remoteDailyCloses, data.remoteCatalogs, ids.join("\n")]);
  return <section className="settings-card headquarters-store-review" aria-label="본사 매장 검토">
    <header className="business-heading"><div><h2>매장 검토 · 제안 준비</h2><small>매장에서 확인해 보낸 마감과 프로그램 사본만 사용합니다.</small></div>
      <label>검토할 매장<select value={storeId} disabled={disabled || !ids.length} onChange={event => setSelection(event.target.value)}>
        {!ids.length && <option value="">연결된 매장 없음</option>}{ids.map(id => <option value={id} key={id}>{label(id)}</option>)}
      </select></label></header>
    {!allowed ? <p role="status">본사 계정으로 연결한 뒤 매장 자료를 확인해주세요.</p> : !view ? <p>‘본사 연결·전달 확인’에서 승인된 매장 목록을 먼저 받아주세요. 이 PC의 빈 자료를 매장 실적으로 표시하지 않습니다.</p> : view.error ? <p role="alert">{view.error}</p> : <>
      <div className="hq-review-basis"><strong>{label(storeId)} · {month}</strong><span>{view.received}/{view.expected}일 마감 수신</span>
        <small>{view.fullPeriod ? "선택한 달의 모든 날짜가 확정됐습니다." : "받은 날짜만 포함한 부분 자료입니다. 미수신일·미래 날짜는 0으로 계산하지 않습니다."}</small></div>
      <div className="business-metrics"><Metric label="받은 내부 판매 금액" value={amount(view.amount)} /><Metric label="받은 예약 건수" value={count(view.booked)} />
        <Metric label="받은 취소 건수" value={count(view.cancelled)} /><Metric label="최근 수신 영업일" value={view.days[0]?.date ?? "마감 미수신"} /></div>
      <div className="business-heading"><div><h3>프로그램 확인 후 제안</h3><small>{view.catalog ? `공유 설정 ${view.catalog.share.revision}차 · 매장 확인 ${time(view.catalog.share.confirmedAt)}` : "프로그램 사본 미수신 · 매장에서 설정을 공유하면 제안할 수 있습니다."}</small></div>
        <button className="secondary-button" type="button" disabled={disabled} onClick={onSources}>공개 조사 자료 보기</button></div>
      <p className="business-source-note">현재 공유 가격과 과거 판매 금액은 서로 다른 기준입니다. 이용권 판매 수량을 방문·관리 완료 수로 바꾸지 않습니다.</p>
      <ul className="hq-review-programs">{view.programs.map(row => <li key={row.key}><div><strong>{row.name}</strong>
        {!row.catalogProgram ? <small>현재 공유 사본에 연결되지 않은 과거 판매 항목</small> : <small>{row.catalogProgram.active ? "공유 설정 기준 운영 중" : "공유 설정 기준 운영 중지"}</small>}
        {row.saleNames.some(name => name !== row.name) && <small>판매 당시 이름: {row.saleNames.join(", ")}</small>}</div>
        <div><small>공유 가격 · 관리시간</small><strong>{row.catalogProgram ? `${formatWon(row.catalogProgram.price)} · ${row.catalogProgram.duration}분` : "연결된 설정 없음"}</strong></div>
        <div><small>수신된 판매</small><strong>{amount(row.soldAmount)}</strong><small>{row.soldQuantity === null ? "수량 확인 전" : `판매 수량 ${row.soldQuantity.toLocaleString("ko-KR")}`}</small></div>
        <button type="button" className="secondary-button" disabled={disabled || !row.catalogProgram?.active} onClick={() => onPropose(storeId, row.catalogProgram)} aria-label={`${row.name} 제안 작성`}>제안 작성</button>
      </li>)}</ul>
      {!view.programs.length && <p>받은 프로그램·판매 항목이 없습니다. 설정 사본과 해당 기간의 마감을 확인해주세요.</p>}
      <small>제안은 작성·저장·전달 후 매장에서 선택합니다. 이 화면에서 매장 가격이나 기존 행사·구매 조건을 바로 바꾸지 않습니다.</small>
      <details className="hq-review-details"><summary>예약 시작 시간대 · 받은 날짜 확인</summary>
        {view.received ? <><p>예약 시작 시각별 건수입니다. 고객정보·예약 상세·미래 예약·실제 공간 점유시간은 받지 않으며, 건수가 적다는 이유만으로 ‘빈 시간’이라고 단정하지 않습니다.</p>
          <div className="hq-review-hours">{view.hours.map(hour => <div key={hour.hour}><span>{String(hour.hour).padStart(2, "0")}시</span><meter min="0" max={Math.max(1, ...view.hours.map(item => item.booked))} value={hour.booked} aria-label={`${hour.hour}시 시작 예약 ${hour.booked}건`} /><span>{hour.booked}건{hour.cancelled > 0 && ` · 취소 ${hour.cancelled}`}</span></div>)}</div>
          <div className="business-table"><table className="data-table"><caption>이 검토에 포함한 최신 확정 마감</caption><thead><tr><th>영업일</th><th>버전</th><th>내부 판매</th><th>본사 수신</th></tr></thead>
            <tbody>{view.days.map(day => <tr key={day.date}><th scope="row">{day.date}</th><td>{day.revision}차</td><td>{formatWon(day.amount)}</td><td>{time(day.receivedAt)}</td></tr>)}</tbody></table></div></> : <p>마감을 받기 전에는 시간대별 예약을 0건으로 표시하지 않습니다.</p>}
      </details>
    </>}
  </section>;
}
function Metric({ label, value }) { return <div><small>{label}</small><strong>{value}</strong></div>; }
