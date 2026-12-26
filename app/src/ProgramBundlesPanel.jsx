import { WorkbookExportButton } from './WorkbookExportButton.jsx';
import { bundleWorkbook } from './domain/businessWorkbookReports.js';
import { useCallback, useEffect, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { isCustomerListArchived } from "./domain/customerListArchive.js";
import { normalizeBundle, prepareBundlePurchase } from "./domain/programBundles.js";
import { MoneyField } from "./MoneyField.jsx";
import { formatWonWithHint } from "./money.js";
import "./programBundles.css";
import { currentBundlePurchases } from "./domain/bundleExchange.js";
import { BundleExchangeForm } from "./BundleExchangeForm.jsx";
import { bundlePricePreview, bundleUnitPrice } from "./domain/bundlePricePreview.js";
import { BundlePriceSummary, bundleWon, bundlePriceRange } from "./BundlePriceSummary.jsx";

const money = (v) => formatWonWithHint(v, "0원");
const makeSlot = () => ({ id: createUuidV4(), name: "", quantity: 1, programIds: [] });

function BundleDialog({ onClose, children }) {
  const dialog = useRef(null);
  useEffect(() => {
    const opener = document.activeElement;
    dialog.current?.querySelector("input:not(:disabled),select:not(:disabled),button:not(:disabled)")?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  return <div className="bundle-overlay"><section ref={dialog} className="bundle-editor" role="dialog" aria-modal="true" aria-labelledby="bundle-heading" onKeyDown={(event) => {
    if (event.key === "Escape") { event.preventDefault(); onClose(); }
    if (event.key !== "Tab") return;
    const controls = [...dialog.current.querySelectorAll("button,input,select,textarea,[tabindex='0']")].filter((node) => !node.matches(":disabled") && node.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }}>{children}</section></div>;
}

export function ProgramBundlesPanel({ api, programs = [], customers = [], benefitAccounts = [], storeId, canManage, exportRole = null, onDirtyChange }) {
  const apiRef = useRef(api); apiRef.current = api;
  const [data, setData] = useState(null), [error, setError] = useState(""), [message, setMessage] = useState("");
  const [editor, setEditor] = useState(null), [baseline, setBaseline] = useState(null), [purchase, setPurchase] = useState(null);
  const [exchange, setExchange] = useState(null);
  const exchangeSavingRef = useRef(false);
  const [busy, setBusy] = useState(false), [showHidden, setShowHidden] = useState(false), [historyCustomer, setHistoryCustomer] = useState("");
  const sequence = useRef(0), savingRef = useRef(false);
  const dirty = Boolean((editor && JSON.stringify(editor) !== JSON.stringify(baseline)) || purchase);
  const modalOpen = Boolean(editor || purchase || exchange);
  useEffect(() => { onDirtyChange?.(modalOpen); }, [modalOpen, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const load = useCallback(async () => {
    const call = ++sequence.current;
    try { const next = await apiRef.current.load(); if (sequence.current === call) { setData(next); setError(""); } }
    catch (err) { if (sequence.current === call) setError(err.message || "상품 목록을 불러오지 못했습니다. 다시 확인해주세요."); }
  }, []);
  useEffect(() => { load(); return () => { sequence.current++; }; }, [load, storeId]);
  const available = programs.filter((p) => p.storeId === storeId && !p.deletedAt && p.active !== false);
  const customerChoices = customers.filter((c) => c.storeId === storeId && !c.deletedAt && !isCustomerListArchived(c));
  const close = () => {
    if (busy || (dirty && !window.confirm("저장하지 않은 구성이 있습니다. 닫을까요?"))) return;
    setEditor(null); setBaseline(null); setPurchase(null); setError("");
  };
  const closeExchange = () => {
    if (exchangeSavingRef.current) return;
    if (window.confirm("작성 중인 구성 변경을 닫을까요? 저장하지 않은 입력은 사라집니다.")) setExchange(null);
  };
  const openEditor = (item) => {
    const draft = structuredClone(item ?? { id: `BUNDLE-${createUuidV4()}`, revision: 0, storeId, name: "", price: "", kind: "fixed", active: true, slots: [makeSlot()] });
    setEditor(draft); setBaseline(structuredClone(draft)); setError(""); setMessage("");
  };
  const openPurchase = (bundle) => {
    setPurchase({ intentId: createUuidV4(), bundleId: bundle.id, bundleRevision: bundle.revision, customerId: "", selections: {}, confirmed: false,
      confirmedPrice: bundle.price, programRevisions: Object.fromEntries(programs.map((p) => [String(p.id), p.revision ?? 0])), bundle: structuredClone(bundle) });
    setError(""); setMessage("");
  };
  let validation = "", preview = null;
  if (editor) {
    try { normalizeBundle(editor, baseline.revision ? baseline : null, programs, storeId); }
    catch (err) { validation = err.message; }
  }
  if (purchase) {
    try { preview = prepareBundlePurchase(purchase.bundle, { ...purchase, confirmed: true }, programs, customers.find((c) => c.id === purchase.customerId), storeId); }
    catch (err) { validation = err.message; }
  }
  const save = async () => {
    if (savingRef.current || validation || (purchase && !purchase.confirmed)) return;
    savingRef.current = true; setBusy(true); setError("");
    try {
      if (editor) await apiRef.current.save(editor);
      else { const { bundle: _bundle, ...input } = purchase; await apiRef.current.register(input); }
      setMessage(editor ? "결합상품을 저장했습니다. 기존 고객 구성은 그대로 유지됩니다." : "고객 구성과 프로그램별 횟수를 등록했습니다. 이용 혜택에서 확인할 수 있습니다.");
      setEditor(null); setBaseline(null); setPurchase(null); await load();
    } catch (err) { setError(err.message || "저장하지 못했습니다. 입력 내용은 유지됩니다."); }
    finally { savingRef.current = false; setBusy(false); }
  };
  const changeSlot = (index, patch) => setEditor({ ...editor, slots: editor.slots.map((slot, i) => i === index ? { ...slot, ...patch } : slot) });
  const pricePreview = editor ? bundlePricePreview(editor, programs, storeId) : null;
  return <section className="bundle-workspace" aria-label="결합상품">
    <div inert={modalOpen ? true : undefined} aria-hidden={modalOpen || undefined}>
    <div className="bundle-toolbar"><div><h2>결합상품</h2><span className="bundle-scope">이 PC · 현재 매장</span></div><div className="bundle-actions">
      <WorkbookExportButton allowed={canManage} disabled={busy || !data || !!error || modalOpen} scopeKey={JSON.stringify([storeId,showHidden,canManage,exportRole])} label="결합상품 Excel 내려받기" build={() => bundleWorkbook({bundles:data.bundles.filter(b => showHidden || b.active),programs,role:exportRole,storeId,scope:`현재 매장 · ${showHidden ? '숨김 포함' : '사용 중'}`})} />
      <label><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> 숨김 포함</label>
      <button type="button" className="secondary-button" disabled={busy || !!editor || !!purchase} onClick={load}>목록 새로고침</button>
      {canManage && <button type="button" className="primary-button" disabled={busy || !!editor || !!purchase} onClick={() => openEditor()}>결합상품 추가</button>}
    </div></div>
    {message && <p role="status" className="bundle-success">{message}</p>}
    {error && <p role="alert" className="bundle-error">{error}</p>}
    {!data ? <p>{error ? "목록을 다시 확인해주세요." : "상품 목록을 불러오는 중입니다."}</p> : <>
      <div className="bundle-list">{data.bundles.filter((b) => showHidden || b.active).map((b) => <article key={b.id} className="bundle-row">
        <div><span className="category-chip">{b.kind === "fixed" ? "고정형" : "선택형"}{!b.active && " · 숨김"}</span><h3>{b.name}</h3><p>{b.slots.map((s) => `${s.name} ${s.quantity}회${s.programIds.length > 1 ? ` (${s.programIds.length}개 중 선택)` : ""}`).join(" · ")}</p></div>
        <strong>{money(b.price)}</strong><div className="bundle-actions">{canManage && <button type="button" className="secondary-button" disabled={!!editor || !!purchase} onClick={() => openEditor(b)}>상품 수정</button>}
          <button type="button" className="primary-button" disabled={!b.active || !!editor || !!purchase} onClick={() => openPurchase(b)}>고객에게 등록</button></div>
      </article>)}</div>
      {!data.bundles.some((b) => showHidden || b.active) && <p className="bundle-empty">등록된 결합상품이 없습니다.{canManage ? " 고정형 또는 선택형으로 추가해주세요." : " 상품 구성은 실장·원장에게 요청해주세요."}</p>}
      <details className="bundle-history"><summary>고객 등록 내역 · {data.purchases.length}건</summary>
        <label className="field"><span>내역 고객</span><select value={historyCustomer} onChange={(e) => setHistoryCustomer(e.target.value)}><option value="">전체 고객</option>{[...new Map(data.purchases.map((p) => [p.customerId, p.customerName])).entries()].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        {data.purchases.filter((p) => !historyCustomer || p.customerId === historyCustomer).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((p) => <article className="bundle-row" key={p.id}><div><h3>{p.customerName} · {p.bundleName}</h3><p>{new Date(p.createdAt).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" })} · 당시 약정 {money(p.agreedPrice)}</p>
          <ul>{p.lines.map((line) => { const account = (data.benefitAccounts ?? benefitAccounts).find((a) => a.id === line.benefitAccountId && a.storeId === storeId); return <li key={line.slotId}>{line.name} · 등록 {line.quantity}회 / 현재 잔여 {account ? `${account.currentValue}회` : "확인 필요"}</li>; })}</ul>
          {p.exchange && <p>구성 변경 · 차액 {money(p.exchange.priceDifference)} · {p.exchange.reason}</p>}
          </div>{canManage && api?.exchange && currentBundlePurchases(data.purchases).some(current => current.id === p.id) && <button type="button" className="secondary-button" onClick={() => setExchange(p)}>남은 구성 변경</button>}</article>)}
      </details>
    </>}
    </div>
    {exchange && <BundleDialog onClose={closeExchange}><BundleExchangeForm purchase={exchange} accounts={data?.benefitAccounts ?? benefitAccounts} programs={programs}
      onClose={closeExchange} onSave={async input => {
        exchangeSavingRef.current = true;
        try {
          await apiRef.current.exchange(input); setExchange(null);
          setMessage("사용 이력은 보존하고 남은 구성을 변경했습니다. 결제·환불은 별도로 확인해주세요."); await load();
        } finally { exchangeSavingRef.current = false; }
      }} /></BundleDialog>}
    {(editor || purchase) && <BundleDialog onClose={close}>
      <div className="bundle-toolbar"><h2 id="bundle-heading">{editor ? (editor.revision ? "결합상품 수정" : "결합상품 추가") : "고객 구성 확인"}</h2><button type="button" className="icon-button" onClick={close} disabled={busy} aria-label="결합상품 편집 닫기">×</button></div>
      <fieldset disabled={busy} className="bundle-fields">
        {editor ? <>
          <div className="bundle-grid"><label className="field"><span>상품명</span><input autoFocus value={editor.name} maxLength={80} onChange={(e) => setEditor({ ...editor, name: e.target.value })} /></label>
            <MoneyField className="field" label="결합상품 가격" draft={editor.price} min={0} required onChange={(v) => setEditor({ ...editor, price: v ?? "" })} />
            <label className="field"><span>구성 방식</span><select value={editor.kind} onChange={(e) => setEditor({ ...editor, kind: e.target.value })}><option value="fixed">고정형 · 정해진 프로그램 묶음</option><option value="selectable">선택형 · 구성별 후보 중 선택</option></select></label>
            <label className="field"><span>판매 상태</span><select value={editor.active ? "active" : "hidden"} onChange={(e) => setEditor({ ...editor, active: e.target.value === "active" })}><option value="active">사용 중</option><option value="hidden">숨김 · 기존 고객 유지</option></select></label></div>
          <BundlePriceSummary bundle={editor} programs={programs} storeId={storeId} />
          {editor.slots.map((slot, index) => <fieldset key={slot.id} className="bundle-slot"><legend>구성 {index + 1}</legend><div className="bundle-grid">
            <label className="field"><span>구성 {index + 1} 이름</span><input value={slot.name} maxLength={60} placeholder="예: 체형관리" onChange={(e) => changeSlot(index, { name: e.target.value })} /></label>
            <label className="field"><span>구성 {index + 1} 횟수</span><input type="number" min="1" max="999" value={slot.quantity} onChange={(e) => changeSlot(index, { quantity: e.target.value })} /></label></div>
            <div className="bundle-choices">{programs.filter((p) => p.storeId === storeId && !p.deletedAt && (p.active !== false || slot.programIds.includes(String(p.id)))).map((p) => <label key={p.id}><input type="checkbox" checked={slot.programIds.includes(String(p.id))} disabled={p.active === false && !slot.programIds.includes(String(p.id))} onChange={(e) => changeSlot(index, { programIds: e.target.checked ? (editor.kind === "fixed" ? [String(p.id)] : [...slot.programIds, String(p.id)]) : slot.programIds.filter((id) => id !== String(p.id)) })} /><span>{p.name}{p.active === false && " (숨김)"} · {p.duration}분<small>1회 {bundleWon(bundleUnitPrice(p.price))}</small></span></label>)}</div>
            <p className="bundle-slot-price">구성 {index + 1} 개별 구매 소계 <strong>{pricePreview.slots[index].complete
              ? `${bundlePriceRange(pricePreview.slots[index].unitMin, pricePreview.slots[index].unitMax)} × ${pricePreview.slots[index].quantity}회 = ${bundlePriceRange(pricePreview.slots[index].min, pricePreview.slots[index].max)}`
              : "프로그램과 횟수를 확인해주세요"}</strong></p>
            <button className="secondary-button" type="button" disabled={editor.slots.length < 2} onClick={() => setEditor({ ...editor, slots: editor.slots.filter((_, i) => i !== index) })}>구성 {index + 1} 제거</button>
          </fieldset>)}
          <button type="button" className="secondary-button" disabled={editor.slots.length >= 20} onClick={() => setEditor({ ...editor, slots: [...editor.slots, makeSlot()] })}>구성 추가</button>
        </> : <>
          <h3>{purchase.bundle.name} · {money(purchase.bundle.price)}</h3>
          <label className="field"><span>등록 고객</span><select autoFocus value={purchase.customerId} onChange={(e) => setPurchase({ ...purchase, customerId: e.target.value, confirmed: false })}><option value="">고객 선택</option>{customerChoices.map((c) => <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · 끝 ${String(c.phone).replace(/\D/g, "").slice(-4)}` : ""}</option>)}</select></label>
          {purchase.bundle.slots.map((slot) => <label className="field" key={slot.id}><span>{slot.name} · {slot.quantity}회</span><select value={slot.programIds.length === 1 ? slot.programIds[0] : purchase.selections[slot.id] ?? ""} disabled={slot.programIds.length === 1} onChange={(e) => setPurchase({ ...purchase, selections: { ...purchase.selections, [slot.id]: e.target.value }, confirmed: false })}><option value="">프로그램 선택</option>{slot.programIds.map((id) => { const p = available.find((p) => String(p.id) === id); return <option key={id} value={id} disabled={!p}>{p ? `${p.name} · ${p.duration}분 · 1회 ${bundleWon(bundleUnitPrice(p.price))}` : "사용 불가 프로그램"}</option>; })}</select></label>)}
          <BundlePriceSummary bundle={purchase.bundle} programs={programs} storeId={storeId} selections={purchase.selections} />
          {preview && <div className="bundle-summary">총 {preview.lines.reduce((sum, l) => sum + l.quantity, 0)}회 · 약정 {money(preview.agreedPrice)}<ul>{preview.lines.map((l) => <li key={l.slotId}>{l.name} · 1회 {l.duration}분 × {l.quantity}회</li>)}</ul></div>}
          <p>구성과 이용 횟수만 등록합니다. 연결되면 다른 기기와 주고받으며, 결제·환불은 별도로 기록해주세요.</p>
          <label className="bundle-confirm"><input type="checkbox" checked={purchase.confirmed} onChange={(e) => setPurchase({ ...purchase, confirmed: e.target.checked })} /> 고객·구성·약정 가격을 확인했습니다.</label>
        </>}
      </fieldset>
      {validation && <p className="bundle-validation">{validation}</p>}{error && <p role="alert" className="bundle-error">{error}</p>}
      <div className="bundle-footer"><button type="button" className="secondary-button" disabled={busy} onClick={close}>취소</button><button type="button" className="primary-button" onClick={save} disabled={busy || !!validation || (purchase && !purchase.confirmed)}>{busy ? "저장 중" : editor ? "상품 저장" : "구성·횟수 등록"}</button></div>
    </BundleDialog>}
  </section>;
}
