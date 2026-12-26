import { isHeadquartersActor } from "./domain/masterStoreAccess.js";
import { useEffect, useRef, useState } from "react";
import { formatWon } from "./money.js";
import { minuteLabel } from "./domain/localAppointments.js";

const when = value => new Date(value).toLocaleString("ko-KR");
export function StoreCatalogSharePanel({ api, actor, rows = [], catalogs = [], stores = [], storeLabel, disabled, onDirtyChange, onChanged }) {
  const [preview, setPreview] = useState(null), [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  const generation = useRef(0);
  useEffect(() => { generation.current++; setPreview(null); setConfirmed(false); setError(""); return () => { generation.current++; }; }, [actor.id, actor.storeId]);
  useEffect(() => { onDirtyChange?.(!!preview || busy); return () => onDirtyChange?.(false); }, [!!preview, busy, onDirtyChange]);
  async function work(action) {
    if (busy || disabled) return;
    const token = generation.current; setBusy(true); setError(""); setMessage("");
    try { await action(() => token === generation.current); }
    catch (e) { if (token === generation.current) setError(e.message); }
    finally { if (token === generation.current) setBusy(false); }
  }
  const hq = isHeadquartersActor(actor);
  const pending = rows.some(row => row.state === "pending" && row.connectionMatches !== false);
  return <section className="settings-card catalog-share-panel" aria-label="매장 설정 공유">
    <header className="business-heading"><div><h2>{hq ? "매장이 공유한 설정" : "설정 사본을 본사에 공유"}</h2>
      <small>프로그램 기본정보 · 결합상품 구성 · 예약 운영 설정</small></div>
      {!hq && api && <button className="secondary-button" disabled={disabled || busy || !!preview || pending} onClick={() => work(async current => {
        const next = await api.preview(); if (current()) { setPreview(next); setConfirmed(false); }
      })}>{busy ? "확인 중…" : "보낼 내용 미리보기"}</button>}
    </header>
    <p>고객·차트·구매·결제·예약 내역과 계정·PIN은 보내지 않습니다. 매장에서 공유한 시점의 사본이며, 설정을 바꿔도 자동으로 새 사본을 만들지 않습니다.</p>
    {error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    {preview && <div className="catalog-share-review">
      <h3>공유 전 확인 · {preview.revision}번째 사본</h3>
      <p>마지막 공유 대비 프로그램 추가 {preview.difference.programs.added} · 변경 {preview.difference.programs.changed} · 목록 제외 {preview.difference.programs.absent}개 / 결합상품 추가 {preview.difference.bundles.added} · 변경 {preview.difference.bundles.changed} · 목록 제외 {preview.difference.bundles.absent}개</p>
      <small>{preview.difference.bookingChanged ? "예약 운영 설정도 달라졌습니다." : "예약 운영 설정은 이전과 같습니다."} 목록 제외는 본사의 이전 사본이나 매장 기록을 삭제하지 않습니다.</small>
      <CatalogContents snapshot={preview.snapshot} />
      <label className="catalog-share-confirm"><input type="checkbox" checked={confirmed} disabled={busy || disabled} onChange={e => setConfirmed(e.target.checked)} />표시된 이름·설정에 고객정보가 없으며, 승인된 본사 서버로 이 사본을 보내는 것을 확인했습니다.</label>
      <div className="business-actions"><button className="secondary-button" disabled={busy || disabled} onClick={() => { setPreview(null); setConfirmed(false); }}>공유 취소</button>
        <button className="primary-button" disabled={busy || disabled || !confirmed} onClick={() => work(async current => {
          await api.confirm({ ...preview, confirmed: true });
          if (current()) { setPreview(null); setConfirmed(false); setMessage("이 사본의 공유를 확정했습니다. 아래 전달 상태를 확인해주세요."); onChanged?.(); }
        })}>{busy ? "처리 중…" : "확인한 사본 공유"}</button></div>
    </div>}
    {!hq && <>
      {pending && <p role="status">전달 대기 중입니다. 공유를 확정한 관리자로 ‘본사 연결·전달 확인’을 눌러주세요. 자동 확인을 켰다면 해당 관리자 로그인 중 다시 전달합니다.</p>}
      <small>설정 공유는 일별 마감 전달과 별개입니다. 아직 잠금·로그아웃 후의 자동 전달 대상에는 포함되지 않습니다.</small>
      {rows.slice().sort((a, b) => b.share.confirmedAt.localeCompare(a.share.confirmedAt)).slice(0, 5).map(row => <p key={row.id}>
        {when(row.share.confirmedAt)} · {row.share.revision}번째 사본 · {row.connectionMatches === false && row.state === "pending" ? "이전 계정·연결의 승인 · 원본 보관" : { pending: "전달 대기", acknowledged: "본사 수신 확인", held: "다시 확인 필요" }[row.state]}
        {row.state === "held" && <small>{row.code === "HQ_DESTINATION_CHANGED" ? "승인한 연결 대상이 바뀌었습니다." : "본사에 더 최신 공유 설정이 있습니다."} 새 미리보기에서 다시 확인해주세요. 이 요청의 원문은 보관됩니다.</small>}
      </p>)}
    </>}
    {catalogs.slice().sort((a, b) => a.sourceStoreId.localeCompare(b.sourceStoreId)).map((row, index) => <details key={row.id} className="catalog-share-copy">
      <summary>{hq ? storeLabel?.(row.sourceStoreId) ?? stores.find(s => s.id === row.sourceStoreId)?.name ?? `연결 매장 ${index + 1}` : "본사에 보관된 최근 사본"} · {when(row.share.confirmedAt)} · 프로그램 {row.share.snapshot.programs.length}개</summary>
      <small>본사 수신 {when(row.receivedAt)} · 현재 매장의 최신 설정과는 다를 수 있습니다. 이 사본을 보는 것만으로 매장 설정이 바뀌지 않습니다.</small>
      <CatalogContents snapshot={row.share.snapshot} />
    </details>)}
    {hq && !catalogs.length && <p>아직 매장에서 공유한 설정이 없습니다. 매장 관리자가 확인해 보낸 사본을 받은 뒤 프로그램 제안을 작성할 수 있습니다.</p>}
  </section>;
}

function CatalogContents({ snapshot }) {
  const programs = new Map(snapshot.programs.map(p => [p.id, p]));
  return <div className="catalog-share-contents">
    <div className="business-table"><table className="data-table"><caption>프로그램 기본정보</caption><thead><tr><th>프로그램</th><th>분류</th><th>시간</th><th>가격</th><th>상태</th></tr></thead>
      <tbody>{snapshot.programs.map(p => <tr key={p.id}><td>{p.name}</td><td>{p.category}</td><td>{p.duration}분</td><td>{formatWon(p.price)}</td><td>{p.active ? "사용" : "숨김"}</td></tr>)}</tbody></table></div>
    {!snapshot.programs.length && <p>공유할 프로그램이 없습니다.</p>}
    <details><summary>결합상품 {snapshot.bundles.length}개</summary>{snapshot.bundles.map(b => <article key={b.id}><strong>{b.name} · {formatWon(b.price)}</strong><small>{b.kind === "fixed" ? "고정형" : "선택형"} · {b.active ? "사용" : "숨김"}</small>
      <ul>{b.slots.map(s => <li key={s.id}>{s.name} {s.quantity}회 · {s.programIds.map(id => programs.get(id)?.name ?? "현재 목록에 없는 프로그램").join(" / ")}</li>)}</ul></article>)}</details>
    <details><summary>예약 운영시간·담당자·관리실·색상</summary>{!snapshot.booking ? <p>보관된 예약 운영 설정이 없습니다.</p> : <>
      <p>시간 눈금 {snapshot.booking.slotMinutes}분 · 테마 {snapshot.booking.accent ?? "기본색"}</p>
      <ul>{snapshot.booking.week.map(d => <li key={d.day}>{["일", "월", "화", "수", "목", "금", "토"][d.day]} · {d.closed ? "휴무" : `${minuteLabel(d.open)}–${minuteLabel(d.close)}`}{!d.closed && d.breakStart !== null ? ` / 휴게 ${minuteLabel(d.breakStart)}–${minuteLabel(d.breakEnd)}` : ""}</li>)}</ul>
      <p>별도 휴무 {snapshot.booking.closedDates.join(", ") || "없음"}</p>
      {[["담당자", snapshot.booking.therapists], ["관리실", snapshot.booking.rooms]].map(([title, items]) => <div key={title}><h4>{title}</h4><ul>{items.map(r => <li key={r.id}>{r.color && <span className="catalog-color-dot" style={{ backgroundColor: r.color }} />} {r.name} · {r.active ? "사용" : "숨김"}{r.days ? ` · ${r.days.map(d => ["일", "월", "화", "수", "목", "금", "토"][d]).join(",")} ${minuteLabel(r.from)}–${minuteLabel(r.to)}` : ""}</li>)}</ul></div>)}
    </>}</details>
  </div>;
}
