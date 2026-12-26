import { useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { prepareBundleExchange } from "./domain/bundleExchange.js";
import { formatWonWithHint } from "./money.js";

export function BundleExchangeForm({ purchase, accounts, programs, onSave, onClose }) {
  const intentId = useRef(createUuidV4()), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const available = programs.filter(p => p.storeId === purchase.storeId && !p.deletedAt && p.active !== false);
  const [draft, setDraft] = useState(() => ({ purchaseId: purchase.id, customerId: purchase.customerId, expected: Object.fromEntries(purchase.lines.map(l => {
    const a = accounts.find(a => a.id === l.benefitAccountId); return [l.benefitAccountId, { revision: a?.revision, currentValue: a?.currentValue }];
  })), lines: purchase.lines.filter(l => accounts.some(a => a.id === l.benefitAccountId && a.currentValue > 0)).map(l => ({
    programId: l.programId, quantity: accounts.find(a => a.id === l.benefitAccountId)?.currentValue ?? 0,
    programRevision: available.find(p => p.id === l.programId)?.revision ?? 0 })), priceDifference: 0, reason: "", confirmed: false }));
  const patch = value => { setDraft(old => ({ ...old, ...value, confirmed: false })); setError(""); };
  const change = (index, value) => patch({ lines: draft.lines.map((l, i) => i === index ? { ...l, ...value } : l) });
  return <form onSubmit={async e => {
    e.preventDefault(); if (busy) return;
    setError(""); setBusy(true);
    try {
      const input = { ...draft, intentId: intentId.current };
      prepareBundleExchange(purchase, input, accounts, programs, purchase.storeId);
      await onSave(input);
    } catch (err) { setError(err.message || "변경을 저장하지 못했습니다. 입력은 유지됩니다."); }
    finally { setBusy(false); }
  }}>
    <h2 id="bundle-heading">남은 구성 변경 · {purchase.customerName}</h2>
    <p>이미 사용한 내역은 남겨 둡니다. 결제·환불 처리는 별도입니다.</p>
    <ul>{purchase.lines.map(l => <li key={l.slotId}>{l.name} · 최초 {l.quantity}회 → 현재 잔여 {draft.expected[l.benefitAccountId]?.currentValue ?? "확인 필요"}회</li>)}</ul>
    <fieldset className="bundle-fields" disabled={busy}>
      {draft.lines.map((l, i) => <div className="bundle-grid" key={i}>
        <label className="field">변경 후 프로그램<select value={l.programId} onChange={e => change(i, { programId: e.target.value, programRevision: available.find(p => p.id === e.target.value)?.revision ?? 0 })}>{available.map(p => <option key={p.id} value={p.id}>{p.name} · {p.duration}분</option>)}</select></label>
        <label className="field">남길 횟수<input type="number" min="1" max="999" required value={l.quantity} onChange={e => change(i, { quantity: Number(e.target.value) })} /></label>
        <button type="button" className="secondary-button" disabled={draft.lines.length === 1} onClick={() => patch({ lines: draft.lines.filter((_, j) => i !== j) })}>구성 제거</button>
      </div>)}
      <button type="button" className="secondary-button" disabled={draft.lines.length >= 12 || !available.length} onClick={() => patch({ lines: [...draft.lines, { programId: available[0].id, programRevision: available[0].revision ?? 0, quantity: 1 }] })}>구성 추가</button>
      <label className="field">차액 (추가 금액은 +, 돌려줄 금액은 −)<input type="number" required step="1" min="-1000000000" max="1000000000" value={draft.priceDifference} onChange={e => patch({ priceDifference: e.target.value === "" ? "" : Number(e.target.value) })} /></label>
      <strong>변경 후 약정 {formatWonWithHint(purchase.agreedPrice + Number(draft.priceDifference), "0원")}</strong>
      <label className="field">변경 사유<textarea value={draft.reason} required maxLength={1000} rows={2} onChange={e => patch({ reason: e.target.value })} /></label>
      <label className="bundle-confirm"><input type="checkbox" checked={draft.confirmed} onChange={e => setDraft({ ...draft, confirmed: e.target.checked })} />사용 이력 보존·남은 구성·차액을 확인했습니다.</label>
    </fieldset>
    {error && <p role="alert" className="bundle-error">{error}</p>}
    <footer className="bundle-footer"><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>닫기</button><button type="submit" className="primary-button" disabled={busy || !draft.confirmed}>{busy ? "저장 중" : "잔여 구성 변경"}</button></footer>
  </form>;
}
