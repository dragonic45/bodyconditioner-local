import { useRef, useState } from "react";
import { CustomerSignatureDocument, signatureDocumentChoices } from "./CustomerSignatureDocument.jsx";
import { CustomerSignaturePad } from "./CustomerSignaturePad.jsx";
import { CustomerSelfIntakeScreen } from './CustomerSelfIntakeScreen.jsx';
import { selfIntakeCopy,SELF_INTAKE_LANGUAGES } from './domain/customerSelfIntakePresentation.js';
import "./customerSignatures.css";

function requestId() {
  return `signature-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

function Waiting({ completed = false, declined = false, onRefresh }) {
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  async function refresh() {
    setRefreshing(true); setFailed(false);
    try { await onRefresh?.(); } catch { setFailed(true); } finally { setRefreshing(false); }
  }
  return <main className="customer-signature-screen"><section className="customer-signature-wait" role="status">
    <span className="customer-signature-status-mark" aria-hidden="true">{completed ? "✓" : "…"}</span>
    <h1>{completed ? (declined ? "확인 결과가 전달되었습니다" : "서명이 완료되었습니다") : "직원이 문서를 준비하고 있습니다"}</h1>
    <p>{completed ? "매장 PC에서 저장을 확인했습니다. 기기를 직원에게 돌려주고 안내를 기다려 주세요." : "이 화면에서 잠시 기다려 주세요. 직원이 준비한 문서만 표시됩니다."}</p>
    {!completed && onRefresh && <button type="button" onClick={refresh} disabled={refreshing}>{refreshing ? "문서 확인 중…" : "문서 다시 확인"}</button>}
    {failed && <p className="customer-signature-error">문서를 확인하지 못했습니다. 직원에게 연결 확인을 요청해 주세요.</p>}
  </section></main>;
}

function SignatureForm({ handoff, api, compactLedger }) {
  const document = handoff.document;
  const padRef = useRef(null);
  const requestRef = useRef(requestId());
  const pendingRef = useRef(null);
  const submittingRef = useRef(false);
  const [choices, setChoices] = useState({});
  const [guardian, setGuardian] = useState({ name: "", relationship: "", contact: "" });
  const [status, setStatus] = useState("pending");
  const [error, setError] = useState("");
  const [hasInk, setHasInk] = useState(false);
  const frozen = status === "busy" || Boolean(pendingRef.current);

  async function submit(event) {
    event.preventDefault();
    if (submittingRef.current || status === "saved") return;
    setError("");
    let payload = pendingRef.current;
    if (!payload) {
      const missing = signatureDocumentChoices(document).find(choice => !["agree", "decline"].includes(choices[choice.id]));
      if (missing) { setError(`‘${missing.label}’의 선택을 표시해 주세요. ${document.kind === "benefit_ack" ? "확인하지 않습니다" : "동의하지 않음"}도 선택할 수 있습니다.`); return; }
      if (document.requiresGuardian && Object.values(guardian).some(value => !value.trim())) { setError("법정대리인의 성명·고객과의 관계·연락처를 모두 적어 주세요."); return; }
      const signaturePng = padRef.current?.getSignaturePng();
      if (!signaturePng) { setError("서명 공간에 서명해 주세요."); return; }
      const signer = document.requiresGuardian ? { role: "guardian", ...Object.fromEntries(Object.entries(guardian).map(([key, value]) => [key, value.trim()])) } : { role: "customer", name: document.customer.name };
      payload = { id: handoff.id, requestId: requestRef.current, signaturePng, choices: { ...choices }, signer };
      pendingRef.current = payload;
    }
    submittingRef.current = true;
    setStatus("busy");
    try {
      const result = await api.submit(payload);
      if (result?.id !== payload.id || result?.requestId !== payload.requestId || result?.status !== "signed" || !result?.receipt) {
        throw new Error("매장 PC의 저장 확인을 받지 못했습니다.");
      }
      pendingRef.current = null;
      padRef.current?.clear();
      setChoices({}); setGuardian({ name: "", relationship: "", contact: "" });
      setStatus("saved");
    } catch {
      setStatus("failed");
      setError("매장 PC의 저장 확인을 아직 받지 못했습니다. 입력한 서명과 선택은 이 화면에 유지됩니다. 직원에게 연결 확인을 요청한 뒤 다시 보내 주세요.");
    } finally { submittingRef.current = false; }
  }

  if (status === "saved") return <Waiting completed />;
  return <main className="customer-signature-screen"><form className="customer-signature-form" onSubmit={submit} noValidate>
    <p className="customer-signature-private-note">고객 확인 화면 · 문서 내용이 다르면 직원에게 알려 주세요.</p>
    <CustomerSignatureDocument document={document} choices={choices} onChoiceChange={(id, value) => { if (!frozen) setChoices(previous => ({ ...previous, [id]: value })); }} disabled={frozen} compactLedger={compactLedger} />
    <section className="customer-signature-signing" aria-labelledby="customer-signature-signing-title">
      <h2 id="customer-signature-signing-title">{document.requiresGuardian ? "법정대리인 선택 확인·서명" : "선택 확인·서명"}</h2>
      {document.requiresGuardian && <div className="customer-signature-guardian">
        <p>만 14세 미만 고객의 법정대리인이 직접 입력하고 서명해 주세요.</p>
        {[["name", "법정대리인 성명"], ["relationship", "고객과의 관계"], ["contact", "법정대리인 연락처"]].map(([key, label]) => <label key={key}>{label}<input value={guardian[key]} disabled={frozen} onChange={event => setGuardian(previous => ({ ...previous, [key]: event.target.value }))} type={key === "contact" ? "tel" : "text"} autoComplete="off" maxLength={key === "contact" ? 80 : 100} /></label>)}
      </div>}
      <CustomerSignaturePad ref={padRef} disabled={frozen} onChange={setHasInk} label={document.requiresGuardian ? "법정대리인 서명 입력 공간" : "고객 서명 입력 공간"} />
      <p>{document.kind === "benefit_ack" ? "서명은 위에 표시한 이용 내역 확인 결과를 남기는 것입니다. 내용이 다르면 ‘확인하지 않습니다’를 선택하고 직원에게 알려 주세요." : "서명은 위에 표시한 선택을 확인하는 것입니다. 원하지 않는 항목은 ‘동의하지 않음’을 선택할 수 있습니다."}</p>
      <p className="customer-signature-memory-note">이 기기에 서명 파일을 따로 저장하지 않습니다. 매장 PC 저장 확인 전에 화면을 닫거나 앱을 종료하면 입력을 다시 해야 할 수 있습니다.</p>
    </section>
    <div className="customer-signature-submit-area">
      {error && <p className="customer-signature-error" role="alert">{error}</p>}
      {status === "busy" && <p role="status">매장 PC에서 저장했는지 확인하고 있습니다. 잠시 기다려 주세요.</p>}
      <button type="submit" className="customer-signature-submit" disabled={status === "busy"}>{status === "busy" ? "매장 PC 저장 확인 중…" : status === "failed" ? "같은 서명 다시 보내기" : "선택 내용과 서명 보내기"}</button>
      {status === "pending" && <span className="customer-signature-submit-hint">{hasInk ? "보낸 뒤 매장 PC의 저장 확인까지 기다려 주세요." : "각 항목을 선택하고 서명해 주세요."}</span>}
    </div>
  </form></main>;
}

export function CustomerSignatureCustomerScreen({ handoff, api, onRefresh, compactLedger = false }) {
  if(handoff?.state==='answered'){
    const language=SELF_INTAKE_LANGUAGES.includes(handoff.receipt?.language)?handoff.receipt.language:'ko',words=selfIntakeCopy(language);
    return <main className="customer-self-intake" lang={language}><h1>{words.saved}</h1><p>{words.savedHelp}</p></main>;
  }
  if (handoff?.state === "signed" || handoff?.state === "declined") return <Waiting completed declined={handoff.state === "declined"} />;
  if (!handoff?.document || handoff.state !== "prepared") return <Waiting onRefresh={onRefresh} />;
  if(handoff.document.kind==='self_intake')return <CustomerSelfIntakeScreen key={handoff.id} document={handoff.document} api={api} onRefresh={onRefresh}/>;
  return <SignatureForm key={handoff.id} handoff={handoff} api={api} compactLedger={compactLedger} />;
}
