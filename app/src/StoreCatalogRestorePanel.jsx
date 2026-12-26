import { isStoreManagerActor } from "./domain/masterStoreAccess.js";
import { useEffect, useRef, useState } from "react";
import { emptyCatalogSelection } from "./domain/storeCatalogRestore.js";
import { canonicalizeJson } from "./domain/deviceSync.js";
import { minuteLabel } from "./domain/localAppointments.js";
import { formatWon } from "./money.js";

const when = value => new Date(value).toLocaleString("ko-KR");
const dayNames = ["일", "월", "화", "수", "목", "금", "토"];
const equal = (a, b) => canonicalizeJson(a ?? null) === canonicalizeJson(b ?? null);
export function StoreCatalogRestorePanel({ api, actor, rows = [], disabled, onDirtyChange, onChanged }) {
  const [copies, setCopies] = useState(null), [cursor, setCursor] = useState(null), [copy, setCopy] = useState(null);
  const [selection, setSelection] = useState(emptyCatalogSelection), [preview, setPreview] = useState(null), [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const generation = useRef(0), reviewHeading = useRef(null);
  useEffect(() => { generation.current++; return () => { generation.current++; }; }, [actor.id, actor.storeId]);
  useEffect(() => { onDirtyChange?.(!!copy || busy); return () => onDirtyChange?.(false); }, [!!copy, busy, onDirtyChange]);
  useEffect(() => { if (preview) reviewHeading.current?.focus(); }, [preview]);
  if (!api || !isStoreManagerActor(actor)) return null;
  const locked = busy || disabled;
  async function work(action) {
    if (locked) return;
    const token = generation.current; setBusy(true); setError(""); setMessage("");
    try { await action(() => token === generation.current); }
    catch (e) { if (token === generation.current) setError(e.message); }
    finally { if (token === generation.current) setBusy(false); }
  }
  const list = (next = null) => work(async current => {
    const page = await api.list(next);
    if (current()) { setCopies(old => next === null ? page.copies : [...(old ?? []), ...page.copies]); setCursor(page.nextBeforeRevision); }
  });
  const choose = (key, value) => { setSelection(old => ({ ...old, [key]: value })); setPreview(null); setConfirmed(false); };
  const close = () => { setCopy(null); setPreview(null); setConfirmed(false); setSelection(emptyCatalogSelection()); setError(""); };
  const hasSelection = selection.schedule || selection.appearance || [selection.programIds, selection.bundleIds, selection.therapistIds, selection.roomIds].some(ids => ids.length);
  const programs = new Map([...(copy?.current.programs ?? []), ...(copy?.share.snapshot.programs ?? [])].map(p => [p.id, p.name]));
  return <section className="settings-card catalog-restore-panel" aria-label="설정 사본 요청·복원">
    <header className="business-heading"><div><h2>필요한 설정만 다시 가져오기</h2><small>매장에서 공유한 사본 · PC에서 비교 후 적용</small></div>
      <button className="secondary-button" disabled={locked || !!copy} onClick={() => list()}>보관 사본 찾기</button></header>
    <p>고객자료 복구와는 별개입니다. 선택하지 않은 설정·새 항목·기존 예약·판매한 이용권은 그대로 유지합니다.</p>
    {error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    {busy && <p role="status">확인 중…</p>}
    {!copy && copies && <div className="catalog-copy-list">
      {!copies.length && <p>보관된 사본이 없습니다. 매장 관리자가 먼저 설정 사본을 공유해야 합니다.</p>}
      {copies.map(row => <article key={row.id}><div><strong>{when(row.confirmedAt)}</strong><small>{row.revision}번째 사본 · 프로그램 {row.programs}개 · 결합상품 {row.bundles}개{row.booking ? " · 예약 설정 포함" : ""}</small></div>
        <button className="secondary-button" disabled={locked} onClick={() => work(async current => {
          const received = await api.request({ id: row.id, hash: row.hash });
          if (current()) { setCopy(received); setSelection(emptyCatalogSelection()); setPreview(null); setConfirmed(false); }
        })}>사본 요청·항목 선택</button></article>)}
      {cursor !== null && <button className="secondary-button" disabled={locked} onClick={() => list(cursor)}>이전 사본 더 보기</button>}
    </div>}
    {copy && <div className="catalog-restore-review">
      <h3>{when(copy.share.confirmedAt)} · {copy.share.revision}번째 사본</h3>
      {!preview ? <>
        <p>복원할 항목을 선택해주세요. 다음 단계에서 현재 값과 바뀔 값을 비교합니다.</p>
        <RestoreChoices title="프로그램 기본정보" items={copy.share.snapshot.programs} selected={selection.programIds} disabled={locked}
          describe={p => `${formatWon(p.price)} · ${p.duration}분 · ${p.active ? "사용" : "숨김"}`} onChange={ids => choose("programIds", ids)} />
        <RestoreChoices title="결합상품 구성·가격" items={copy.share.snapshot.bundles} selected={selection.bundleIds} disabled={locked}
          describe={b => `${formatWon(b.price)} · ${b.kind === "fixed" ? "고정형" : "선택형"} · ${b.slots.reduce((sum, s) => sum + s.quantity, 0)}회`} onChange={ids => choose("bundleIds", ids)} />
        {copy.share.snapshot.booking && <>
          <fieldset className="catalog-restore-options" disabled={locked}><legend>예약 운영·매장 테마</legend>
            <label><input type="checkbox" checked={selection.schedule} onChange={e => choose("schedule", e.target.checked)} />영업·휴게시간, 휴무일, 시간 눈금</label>
            <label><input type="checkbox" checked={selection.appearance} onChange={e => choose("appearance", e.target.checked)} />매장 테마 색상</label></fieldset>
          <RestoreChoices title="예약 담당자" items={copy.share.snapshot.booking.therapists} selected={selection.therapistIds} disabled={locked}
            describe={r => `${r.active ? "사용" : "숨김"} · ${r.days.map(d => dayNames[d]).join(", ")} · ${minuteLabel(r.from)}–${minuteLabel(r.to)}`} onChange={ids => choose("therapistIds", ids)} />
          <RestoreChoices title="관리실" items={copy.share.snapshot.booking.rooms} selected={selection.roomIds} disabled={locked}
            describe={r => r.active ? "사용" : "숨김"} onChange={ids => choose("roomIds", ids)} />
        </>}
        <small>프로그램의 별도 메모·태그와 로그인 계정은 복원하지 않습니다. 담당자의 현재 직원 연결은 유지하고, 새 담당자는 계정을 연결하지 않은 채 추가합니다. 사본에 지정 색이 없으면 현재 색을 유지합니다.</small>
        <div className="business-actions"><button className="secondary-button" disabled={locked} onClick={close}>선택 닫기</button>
          <button className="primary-button" disabled={locked || !hasSelection} onClick={() => work(async current => {
            const next = await api.preview({ copyId: copy.id, selection }); if (current()) { setPreview(next); setConfirmed(false); }
          })}>선택 항목 변경 비교</button></div>
      </> : <>
        <h4 ref={reviewHeading} tabIndex={-1}>적용 전 비교 · {preview.changes.length}항목</h4>
        {preview.changes.map(change => <article className="catalog-restore-change" key={`${change.kind}:${change.id}`}>
          <strong>{change.name}{change.restoredDeleted ? " · 삭제했던 프로그램 목록 복원" : ""}</strong>
          {change.kind === "booking" ? <BookingChanges before={change.before} after={change.after} newSettings={change.newSettings} /> : <div className="catalog-restore-comparison">
            <div><h5>현재 설정</h5><ConfigFacts kind={change.kind} value={change.before} programs={programs} /></div>
            <div><h5>적용할 설정</h5><ConfigFacts kind={change.kind} value={change.after} programs={programs} /></div></div>}
        </article>)}
        {preview.affectedAppointments > 0 && <p role="status">기존 예약 {preview.affectedAppointments}건이 변경할 운영시간·담당자·관리실과 맞지 않을 수 있습니다. 예약은 이동·취소하지 않으니 적용 후 예약 달력에서 확인해주세요.</p>}
        <label className="catalog-share-confirm"><input type="checkbox" checked={confirmed} disabled={locked} onChange={e => setConfirmed(e.target.checked)} />위 변경을 확인했습니다. 선택한 설정만 현재 매장에 적용합니다.</label>
        <div className="business-actions"><button className="secondary-button" disabled={locked} onClick={() => { setPreview(null); setConfirmed(false); }}>항목 다시 선택</button>
          <button className="primary-button" disabled={locked || !confirmed} onClick={() => work(async current => {
            const receipt = await api.apply({ id: preview.id, confirmed: true });
            if (current()) { close(); setMessage(`설정 적용 완료 · 프로그램 ${receipt.programCount}개 · 결합상품 ${receipt.bundleCount}개${receipt.bookingChanged ? " · 예약 운영 설정" : ""}. 고객자료와 판매한 이용권은 변경하지 않았습니다.`); onChanged?.(); }
          })}>확인한 설정 적용</button></div>
      </>}
    </div>}
    <small>프로그램·예약 설정은 기존 기기 연결 대기함으로 전달합니다. 결합상품 판매 구성은 PC에서 관리하며, 이 복원으로 기존 구매의 구성·잔여 횟수를 바꾸지 않습니다.</small>
    {!!rows.length && <details><summary>이 PC에서 적용한 설정 복원</summary>{rows.slice().sort((a, b) => b.receipt.appliedAt.localeCompare(a.receipt.appliedAt)).slice(0, 10).map(row => <p key={row.id}>{when(row.receipt.appliedAt)} · 프로그램 {row.receipt.programCount}개 · 결합상품 {row.receipt.bundleCount}개{row.receipt.bookingChanged ? " · 예약 설정" : ""}</p>)}</details>}
  </section>;
}
function RestoreChoices({ title, items, selected, onChange, describe, disabled }) {
  if (!items.length) return null;
  return <fieldset className="catalog-restore-options" disabled={disabled}><legend>{title}</legend>{items.map(row => <label key={row.id}>
    <input type="checkbox" checked={selected.includes(row.id)} onChange={e => onChange(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
    <span>{row.color && <span className="catalog-color-dot" style={{ backgroundColor: row.color }} />}<strong>{row.name}</strong><small>{describe(row)}</small></span>
  </label>)}</fieldset>;
}
function ConfigFacts({ kind, value, programs }) {
  if (!value) return <p>현재 없음 · 새 항목으로 추가</p>;
  return <><p>{value.name} · {formatWon(value.price)} · {value.active ? "사용" : "숨김"}</p>
    {kind === "program" ? <small>{value.category} · {value.duration}분</small> : <><small>{value.kind === "fixed" ? "고정형" : "선택형"}</small><ul>{value.slots.map(s => <li key={s.id}>{s.name} {s.quantity}회 · {s.programIds.map(id => programs.get(id) ?? "현재 목록에 없는 프로그램").join(" / ")}</li>)}</ul></>}
  </>;
}
function BookingChanges({ before, after, newSettings }) {
  const schedule = b => ({ week: b.week, closedDates: b.closedDates, slotMinutes: b.slotMinutes });
  const parts = [];
  if (!equal(schedule(before), schedule(after))) parts.push(["영업·휴게시간·휴무", b => <><small>눈금 {b.slotMinutes}분 · 별도 휴무 {b.closedDates.join(", ") || "없음"}</small><ul>{b.week.map(d => <li key={d.day}>{dayNames[d.day]} · {d.closed ? "휴무" : `${minuteLabel(d.open)}–${minuteLabel(d.close)}`}{!d.closed && d.breakStart !== null ? ` · 휴게 ${minuteLabel(d.breakStart)}–${minuteLabel(d.breakEnd)}` : ""}</li>)}</ul></>]);
  if (before.accent !== after.accent) parts.push(["매장 테마", b => <p>{b.accent && <span className="catalog-color-dot" style={{ backgroundColor: b.accent }} />}{b.accent ?? "기본색"}</p>]);
  for (const [key, label] of [["therapists", "예약 담당자"], ["rooms", "관리실"]]) {
    const changed = new Set(after[key].filter(r => !equal(r, before[key].find(p => p.id === r.id))).map(r => r.id));
    if (changed.size) parts.push([label, b => <ul>{b[key].filter(r => changed.has(r.id)).map(r => <li key={r.id}>{r.color && <span className="catalog-color-dot" style={{ backgroundColor: r.color }} />}{r.name} · {r.active ? "사용" : "숨김"}{r.days ? ` · ${r.days.map(d => dayNames[d]).join(", ")} ${minuteLabel(r.from)}–${minuteLabel(r.to)}` : ""}</li>)}</ul>]);
  }
  return <>{newSettings && <p>현재 등록된 운영 설정이 없습니다. 선택한 항목과 앱 기본값으로 새 운영 설정을 만듭니다.</p>}{parts.map(([label, render]) => <div key={label}><h5>{label}</h5><div className="catalog-restore-comparison"><div><small>{newSettings ? "앱 기본값 · 미등록" : "현재 설정"}</small>{render(before)}</div><div><small>적용할 설정</small>{render(after)}</div></div></div>)}</>;
}
