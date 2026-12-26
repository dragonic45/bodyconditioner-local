import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CustomerPaperDocument } from "./CustomerPaperDocument.jsx";
import { ConnectionProgress } from "./ConnectionProgress.jsx";
import { defaultPaperPolicyView, emptyPaperFields, paperMode, paperFieldsDirty, paperFieldsForStore, paperOperatorForStore, paperOperatorComplete, prepareCustomerPaper } from "./domain/customerPaper.js";
import { validatePaperPolicyView } from "./domain/customerPaperPolicy.js";
import { LOCAL_DISTRIBUTION } from "./domain/appEdition.js";
import "./customerPaper.css";

export function CustomerPaperWorkspace({ api, active, storeId, storeName, onDirtyChange, children, print = () => window.print() }) {
  const [view, setView] = useState(defaultPaperPolicyView), [stage, setStage] = useState("entry"), [prepared, setPrepared] = useState(null);
  const [fields, setFields] = useState(emptyPaperFields), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const current = useRef({}); current.current = { api, active, prepared, stage, print, storeId };
  const sequence = useRef(0), working = useRef(false), heading = useRef(null), nameInput = useRef(null), entryButton = useRef(null);
  const previousStage = useRef("entry"), modeFocus = useRef(false), noticeRef = useRef(null);
  const dirty = paperFieldsDirty(fields);
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const guard = event => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  const load = async () => validatePaperPolicyView(await current.current.api.loadPolicy());
  useEffect(() => {
    const token = ++sequence.current;
    setBusy(false); working.current = false;
    if (active && api) void load().then(value => { if (token === sequence.current && current.current.active) setView(value); })
      .catch(() => { if (token === sequence.current && current.current.active) setError(LOCAL_DISTRIBUTION ? "현재 직원의 로그인 상태를 다시 확인해 주세요." : "본사 출력 방식을 확인하지 못했습니다. 준비할 때 다시 확인합니다."); });
    return () => { sequence.current++; working.current = false; };
  }, [active, !!api, storeId]);
  useEffect(() => {
    if (!active || stage === previousStage.current) return;
    previousStage.current = stage;
    if (stage === "entry") entryButton.current?.focus();
    else if (stage === "edit") nameInput.current?.focus();
    else heading.current?.focus();
  }, [stage, active]);
  useEffect(() => {
    if (!modeFocus.current) return;
    modeFocus.current = false;
    if (active && stage === "entry" && document.activeElement === document.body) (entryButton.current ?? noticeRef.current)?.focus();
  }, [view, error, active, stage]);
  async function prepare(customer = null) {
    if (!current.current.active || !current.current.api || working.current) return;
    const trigger = entryButton.current, restoreModeFocus = document.activeElement === trigger;
    working.current = true; setBusy(true); setError(""); const token = ++sequence.current;
    // Capture the explicit customer's approved fields before any network wait.
    const captured = customer ? Object.fromEntries(["id", "name", "birth", "phone", "storeId", "deletedAt"].map(k => [k, customer[k]])) : null;
    try {
      // The entry screen refreshes HQ policy in the background. Preparing a
      // sheet uses the protected local policy and current employee/store checks,
      // so a slow refresh cannot hold the editor. Its snapshot stays unchanged.
      const source = current.current.api;
      const next = validatePaperPolicyView(await (source.preparePolicy ?? source.loadPolicy)());
      if (token !== sequence.current || !current.current.active) return;
      setView(next);
      if (paperMode(next) === "customer_basic" && !captured) {
        modeFocus.current = restoreModeFocus && [document.body, trigger].includes(document.activeElement);
        throw new Error("본사 설정이 고객 정보 채움 방식입니다. 고객을 선택한 뒤 요약판에서 준비해주세요.");
      }
      setPrepared(prepareCustomerPaper({ view: next, customer: captured, storeId, storeName }));
      setFields(old => paperFieldsForStore(old, storeId)); setStage("edit");
    } catch (e) { if (token === sequence.current && current.current.active) setError(e.message?.startsWith("HQ_") ? "현재 매장 권한과 출력 설정을 확인하지 못했습니다. 다시 연결한 뒤 준비해주세요." : e.message); }
    finally { if (token === sequence.current) { working.current = false; setBusy(false); } }
  }
  async function openPrint() {
    if (!current.current.active || stage !== "preview" || prepared?.storeId !== current.current.storeId || working.current) return;
    const token = sequence.current, original = prepared; working.current = true; setBusy(true); setError("");
    try {
      await current.current.api.checkCurrent();
      if (!current.current.active || token !== sequence.current || current.current.prepared !== original || current.current.stage !== "preview" || original.storeId !== current.current.storeId) return;
      current.current.print();
    } catch { if (token === sequence.current && current.current.active) setError("현재 직원·매장 확인 또는 인쇄 창 열기에 실패했습니다. 인쇄 완료로 기록하지 않았습니다."); }
    finally { if (token === sequence.current) { working.current = false; setBusy(false); } }
  }
  const status = view.freshness === "last_confirmed" ? "이 PC의 마지막 확인 설정을 사용합니다."
    : view.status?.revision ? `본사 확인 설정 · 기준 ${view.status.revision}` : view.freshness === "current" ? "본사 저장 설정 없음 · 기본 A 빈 양식으로 준비합니다."
      : "본사 설정을 아직 확인하지 못해 기본 A 빈 양식으로 준비합니다.";
  const mode = paperMode(view), target = prepared?.customer ? `B · ${prepared.customer.name} 고객용 양식` : "A · 인적사항이 빈 공통 양식";
  const entry = { mode, busy, enabled: active && !!api, prepare, entryButton,
    notice: <>{busy && <ConnectionProgress label="종이 양식의 출력 설정을 확인하고 있습니다." />}{error && <p ref={noticeRef} tabIndex={-1} className="business-error" role="alert">{error}</p>}<p className="customer-paper-policy">{LOCAL_DISTRIBUTION ? "이 PC에서 인적사항이 빈 공통 양식을 준비합니다." : status + " 설정은 다음에 준비하는 양식부터 적용하며 현재 편집값은 유지합니다."}</p></> };
  const set = (key, value) => setFields(old => ({ ...old, [key]: value }));
  const operator = paperOperatorForStore(fields, prepared?.storeId ?? storeId), operatorReady = paperOperatorComplete(operator);
  const setOperator = (key, value) => setFields(old => ({ ...old, operator: { ...paperFieldsForStore(old, storeId).operator, [key]: value } }));
  if (!active) return children({ ...entry, enabled: false });
  if (stage === "entry" || prepared?.storeId !== storeId) return children(entry);
  return <section className="customer-paper-workspace" aria-label="종이 양식 준비" aria-busy={busy}>
    {error && <p className="business-error" role="alert">{error}</p>}
    <p className="eyebrow">{stage === "edit" ? "1 · 출력 전 편집" : "2 · 인쇄 전 내용 확인"}</p>
    <h2 ref={heading} tabIndex={-1}>{stage === "edit" ? "관리 내용을 확인해 주세요" : "출력 내용 미리보기"}</h2>
    <div className="customer-paper-target"><strong>{target}</strong><p>{prepared.customer ? `기존 정보: ${prepared.customer.name} / ${prepared.customer.birth || "생년월일 미입력"} / ${prepared.customer.phone || "연락처 미입력"}. 올바른 고객인지 확인해주세요.` : "이름·생년월일·연락처는 종이에 직접 작성하도록 비웁니다."}</p>
      {prepared.policy.freshness === "last_confirmed" && <p>이 PC의 마지막 확인 설정으로 준비했습니다.</p>}</div>
    <aside className="customer-paper-note"><strong>종이에서 설명·선택·서명을 확인하는 공통 양식</strong>{LOCAL_DISTRIBUTION ? <p>고객 정보가 비어 있는 양식입니다. 인쇄해도 서명이나 동의가 완료되지는 않습니다.</p> : <><p>직업군·방문 경로의 보관 기준은 이 양식을 준비할 때 확인한 본사 설정을 따릅니다. 별도 설정이 없으면 기본 보관 기준을 사용합니다. 현재 양식과 기존 자료는 설정 변경으로 바뀌지 않습니다.</p><p>금액·횟수·환불은 별도 계약에서 다룹니다. 인쇄는 서명·동의 완료를 기록하지 않으며 고객자료를 본사로 보내지 않습니다.</p></>}</aside>
    {stage === "edit" ? <>
      <section className="customer-paper-operator"><h3>이 매장의 운영자·문의처</h3><p>확인한 사실만 입력해 주세요. 이 양식에만 사용하며, 비워 둔 내용은 고객에게 안내하고 선택을 받기 전에 종이에 직접 적습니다.</p>
        <div className="customer-paper-fields"><label className="wide">운영 사업체명<input value={operator.businessName} maxLength={120} onChange={e => setOperator("businessName", e.target.value)} /></label>
          <label>대표 성명<input value={operator.representative} maxLength={80} onChange={e => setOperator("representative", e.target.value)} /></label><label>개인정보 문의 담당<input value={operator.contactName} maxLength={80} onChange={e => setOperator("contactName", e.target.value)} /></label>
          <label className="wide">개인정보 문의 연락처<input value={operator.contact} maxLength={180} onChange={e => setOperator("contact", e.target.value)} /><small>이 매장의 전화번호 또는 이메일 등 실제 연락할 수 있는 방법을 적습니다.</small></label></div>
      </section>
      <div className="customer-paper-fields"><fieldset><legend>이용 관리</legend>{["피부", "바디", "운동"].map(type => <label key={type}><input type="checkbox" checked={fields.types.includes(type)} onChange={e => set("types", e.target.checked ? [...fields.types, type] : fields.types.filter(t => t !== type))} />{type}</label>)}</fieldset>
        <label className="wide">관리명<input ref={nameInput} value={fields.name} maxLength={120} onChange={e => set("name", e.target.value)} /><small>원하는 이름으로 수정합니다. 실제 프로그램 목록은 바뀌지 않습니다.</small></label>
        <label className="wide">수기·운동 내용 / 사용할 제품·기기 등<textarea value={fields.content} rows={3} maxLength={600} onChange={e => set("content", e.target.value)} /></label>
        <label>관리 부위·운동 형태<input value={fields.area} maxLength={160} onChange={e => set("area", e.target.value)} /></label><label>이 안내가 적용되는 관리일·기간<input value={fields.day} maxLength={50} onChange={e => set("day", e.target.value)} /></label>
      </div><div className="business-actions"><button className="primary-button" onClick={() => setStage("preview")}>출력 내용 미리보기</button><button className="secondary-button" onClick={() => setStage("entry")}>고객 관리로 돌아가기</button></div><p>이 탭 안에서는 편집값을 유지합니다. 저장하거나 서명 완료로 처리하지 않습니다.</p>
    </> : <><p className="customer-paper-operator-status" role="status">{operatorReady ? "운영자·문의처 입력됨 · 실제 매장 정보와 일치하는지 확인해 주세요." : "운영자·문의처 직접 기입용 · 빈칸이 남아 있습니다. 고객에게 안내하고 선택을 받기 전에 종이에 모두 기입해 주세요."}</p>
      {busy && <ConnectionProgress label="현재 직원·매장과 인쇄 준비를 확인하고 있습니다." />}
      <div className="business-actions"><button className="primary-button" aria-disabled={busy} onClick={() => void openPrint()}>{operatorReady ? "인쇄 창 열기" : "직접 기입용 인쇄 창 열기"}</button><button className="secondary-button" disabled={busy} onClick={() => setStage("edit")}>편집으로 돌아가기</button></div>
      <CustomerPaperDocument customer={prepared.customer} fields={fields} storeId={prepared.storeId} storeName={prepared.storeName} retention={prepared.policy.effective.ancillaryRetention} policy={prepared.policy} wordingVersion={prepared.wordingVersion} titleId="customer-paper-screen-title" />
      {createPortal(<div className="customer-paper-print-root"><CustomerPaperDocument customer={prepared.customer} fields={fields} storeId={prepared.storeId} storeName={prepared.storeName} retention={prepared.policy.effective.ancillaryRetention} policy={prepared.policy} wordingVersion={prepared.wordingVersion} titleId="customer-paper-print-title" /></div>, document.body)}
    </>}
  </section>;
}
