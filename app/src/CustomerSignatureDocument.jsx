import { useId } from "react";
import { shopDateKey } from "./shopDate.js";
import { CustomerAccountOverview } from './CustomerAccountOverview.jsx';
import { customerSignatureConsentSummary } from './domain/customerSignatureConsentSummary.js';

const operatorFields = [["businessName", "운영 사업체"], ["representative", "대표 성명"], ["contactName", "개인정보 문의 담당"], ["contact", "개인정보 문의 연락처"]];

export function signatureDocumentChoices(document) {
  const byId = new Map();
  for (const section of document?.sections ?? []) if (section.choice?.id) byId.set(section.choice.id, section.choice);
  for (const choice of document?.choices ?? []) if (choice?.id) byId.set(choice.id, choice);
  return [...byId.values()];
}

function quantity(value, unit) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "확인 필요";
  const suffix = unit === "KRW" || unit === "won" || unit === "amount" ? "원" : unit === "count" || unit === "session" ? "회" : unit === "point" ? "점" : unit || "";
  return `${value.toLocaleString("ko-KR")}${suffix ? ` ${suffix}` : ""}`;
}

function occurrenceDate(value) {
  const day = shopDateKey(value);
  return day ? day.replaceAll("-", ".") : "이용일 확인 필요";
}

function ConsentSummary({ value, id }) {
  return <div className="customer-signature-consent-summary" id={id}>
    <dl>{value.rows.map(row => <div key={row.id}><dt>{row.label}</dt><dd>{row.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</dd></div>)}</dl>
    {value.conditions.map((paragraph, index) => <p className="customer-signature-consent-boundary" key={index}>{paragraph}</p>)}
    {value.missing.length > 0 && <p className="customer-signature-consent-missing">{value.missing.join('·')} 내용은 이 문서의 전문을 펼쳐 확인해 주세요.</p>}
  </div>;
}

function Choice({ choice, value, onChange, disabled, readOnly, prefix, acknowledgement, consentSummary }) {
  return <fieldset className="customer-signature-choice" disabled={disabled} aria-describedby={consentSummary ? `${prefix}-${choice.id}-summary` : undefined}>
    <legend>{choice.label}</legend>
    {consentSummary && <ConsentSummary value={consentSummary} id={`${prefix}-${choice.id}-summary`} />}
    {readOnly ? <p>{value === "agree" ? (acknowledgement ? "확인함" : "동의") : value === "decline" ? (acknowledgement ? "확인하지 않음" : "동의하지 않음") : "선택하지 않음"}</p> : <div className="customer-signature-choice-options">
      {[["agree", acknowledgement ? "확인합니다" : "동의"], ["decline", acknowledgement ? "확인하지 않습니다" : "동의하지 않음"]].map(([option, label]) => <label key={option}>
        <input type="radio" name={`${prefix}-${choice.id}`} value={option} checked={value === option} onChange={() => onChange?.(choice.id, option)} />
        <span>{label}</span>
      </label>)}
    </div>}
  </fieldset>;
}

function PrivacyDisclosureOrOriginal({ collapsed, title, children }) {
  return collapsed ? <PrivacyDisclosure title={title}>{children}</PrivacyDisclosure> : children;
}

function PrivacyDisclosure({ title, children }) {
  return <details className="customer-signature-disclosure"><summary><span>{title}</span><span className="signature-disclosure-more" aria-hidden="true">자세히 보기</span><span className="signature-disclosure-less" aria-hidden="true">접기</span></summary><div>{children}</div></details>;
}

export function CustomerSignatureDocument({ document, choices = {}, onChoiceChange, disabled = false, readOnly = false, compactLedger = false }) {
  const prefix = useId();
  if (!document) return null;
  const allChoices = signatureDocumentChoices(document);
  const collapsedPrivacy = document.kind === "privacy_consent" && !readOnly;
  const compact=compactLedger&&document.kind==='ledger_ack';
  const sectionChoiceIds = new Set((document.sections ?? []).flatMap(section => section.choice?.id ? [section.choice.id] : []));
  return <article className={`customer-signature-document${compact?' is-terminal-ledger':''}`} aria-labelledby={`${prefix}-title`}>
    <header><p className="customer-signature-store">{document.storeName}</p><h1 id={`${prefix}-title`}>{document.title}</h1><p className="customer-signature-customer">{document.customer?.name} 고객님</p></header>
    {document.notice && <p className="customer-signature-notice">{document.notice}</p>}
    {collapsedPrivacy && operatorFields.some(([key]) => typeof document.operator?.[key] === 'string' && document.operator[key].trim()) && <div className="customer-signature-consent-summary customer-signature-consent-operator"><dl>
      {operatorFields.filter(([key]) => typeof document.operator?.[key] === 'string' && document.operator[key].trim()).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{document.operator[key]}</dd></div>)}
    </dl></div>}
    {document.operator && <PrivacyDisclosureOrOriginal collapsed={collapsedPrivacy} title="운영 사업체·개인정보 문의 안내"><dl className="customer-signature-operator">
      {operatorFields.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{document.operator[key]}</dd></div>)}
    </dl></PrivacyDisclosureOrOriginal>}
    {document.kind === 'ledger_ack' && <section className="customer-signature-benefits" aria-label="관리금·잔금 확인">
      <h2>{document.ledger.date} · {document.ledger.label}</h2>
      {compact?<><dl className="customer-signature-balances terminal-signature-key-amounts">{[
        ['관리금',document.ledger.managementAmount],['추가 마일리지',document.customerStatement?.creditSummary?.bonusAmount],['현재 잔금',document.ledger.remainingBalance]
      ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{quantity(value,'amount')}</dd></div>)}</dl><PrivacyDisclosure title="충전금·미수금과 차감 상세"><dl className="customer-signature-balances">{[
        ['충전금',document.customerStatement?.creditSummary?.paidTopups],['사용한 충전금·이용권',document.ledger.balanceUsed],['별도로 받은 돈',document.ledger.cashPaid],['미수금',document.ledger.outstanding]
      ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{quantity(value,'amount')}</dd></div>)}</dl></PrivacyDisclosure></>:<dl className="customer-signature-balances">{[
        ['관리금', document.ledger.managementAmount], ['사용한 충전금·이용권', document.ledger.balanceUsed], ['별도로 받은 돈', document.ledger.cashPaid],
        ['잔금', document.ledger.remainingBalance], ['미수금', document.ledger.outstanding]
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{quantity(value, 'amount')}</dd></div>)}</dl>}
    </section>}
    {document.kind === "benefit_ack" && <section className="customer-signature-benefits" aria-label="확정된 이용 내역">
      <h2>확정된 이용 내역</h2><p>이미 처리된 이용 내역의 확인입니다. 서명으로 추가 차감하거나 카드 결제하지 않습니다.</p>
      {(document.items ?? []).map((item, index) => <article className="customer-signature-benefit-item" key={item.entryId || index}>
        <h3>{item.accountName || "이용권"}</h3><p>{item.programName || "프로그램 확인 필요"}{item.occurredAt ? ` · ${occurrenceDate(item.occurredAt)}` : ""}</p>
        <dl className="customer-signature-balances"><div><dt>사용 전</dt><dd>{quantity(item.balanceBefore, item.unit)}</dd></div><div><dt>이번 사용</dt><dd>{quantity(typeof item.usageDelta === "number" && item.usageDelta > 0 ? item.usageDelta : typeof item.delta === "number" ? Math.abs(item.delta) : null, item.unit)}</dd></div><div><dt>사용 후</dt><dd>{quantity(item.balanceAfter, item.unit)}</dd></div></dl>
      </article>)}
    </section>}
    {document.customerStatement&&<PrivacyDisclosureOrOriginal collapsed={compact} title="전체 이용 내역 보기"><CustomerAccountOverview overview={document.customerStatement} selectedId={document.kind==='ledger_ack'?`charge:${document.ledger.chargeId}`:null}/></PrivacyDisclosureOrOriginal>}
    {(document.sections ?? []).map(section => <section className="customer-signature-section" key={section.id}>
      {collapsedPrivacy||compact ? <PrivacyDisclosure title={section.title}>{(section.paragraphs ?? []).map((paragraph, index) => <p key={index}>{paragraph}</p>)}</PrivacyDisclosure> : <><h2>{section.title}</h2>{(section.paragraphs ?? []).map((paragraph, index) => <p key={index}>{paragraph}</p>)}</>}
      {section.choice && <Choice choice={allChoices.find(choice => choice.id === section.choice.id) ?? section.choice} value={choices[section.choice.id]} onChange={onChoiceChange} disabled={disabled} readOnly={readOnly} prefix={prefix} acknowledgement={document.kind !== "privacy_consent"} consentSummary={collapsedPrivacy ? customerSignatureConsentSummary(document, section.id) : null} />}
    </section>)}
    {allChoices.filter(choice => !sectionChoiceIds.has(choice.id)).map(choice => <Choice key={choice.id} choice={choice} value={choices[choice.id]} onChange={onChoiceChange} disabled={disabled} readOnly={readOnly} prefix={prefix} acknowledgement={document.kind !== "privacy_consent"} consentSummary={collapsedPrivacy ? customerSignatureConsentSummary(document, null) : null} />)}
    {document.wordingVersion && <p className="customer-signature-version">문구 버전 {document.wordingVersion}</p>}
  </article>;
}
