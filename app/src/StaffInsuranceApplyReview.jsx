import { useEffect, useId, useRef } from "react";
import { MoneyField } from "./MoneyField.jsx";
import { formatWon } from "./money.js";
import { STAFF_INSURANCE_DEDUCTION_LABELS } from "./domain/staffInsuranceDeductions.js";
import { deriveStaffInsuranceSuggestion, staffInsuranceComparison, staffInsuranceComparisonTotals } from "./domain/staffInsuranceSuggestion.js";
import { StaffInsuranceCalculationResult, isStaffEmploymentPaymentEstimate } from "./StaffInsuranceProfilePanel.jsx";
import "./staffInsuranceApply.css";

const money = value => value == null ? "미확인" : formatWon(value);
const deductionKinds = { income_tax: "소득세", local_income_tax: "지방소득세", social_insurance: "사회보험료", other: "기타 공제" };
const visibleCodes = ["pension", "health", "employment", "longTermCare"];
const reasonLabels = {
  prior_payment_scope_unknown: "이 달의 지급 상황을 선택해주세요.", prior_latest_records_selection_required: "표시한 앞선 최신 기록의 포함 범위를 다시 선택해주세요.",
  cleaned_payment_scope_unconfirmed: "정리된 지급 자료가 있어 앞선 지급 범위를 확인하지 못했습니다.", prior_payment_breakdown_unknown: "앞선 실제 기록의 보험별 공제 내역을 정정 화면에서 보완해주세요.",
  whole_payment_amounts_unconfirmed: "정산표 전체 과세액·두 세액을 확인해주세요. 세액은 기존 세금 계산이나 공제 행의 명시한 금액을 사용합니다.",
  employment_notice_not_payment_deduction_formula: "공단 월평균보수의 계산액과 이번 실제 공제액은 구분합니다. 아래 수정 영역에서 이번 반영액을 입력해주세요.",
  employment_payment_date_mismatch: "고용보험 지급보수 기준의 지급일과 이번 지급 예정일을 맞춰주세요.", employment_irregular_prior_offset_unconfirmed: "부정기 보수의 앞선 공제 관계를 확인하고 이번 고용보험 반영액을 입력해주세요.",
  insurance_calculation_pending: "해당 보험의 가입·기준액 등 계산 정보를 확인해주세요.", selected_amount_requires_confirmed_facts: "반영 금액보다 먼저 지급 범위와 계산 기준을 확인해주세요.",
  prior_deduction_exceeds_target: "앞선 실제 공제가 대상액보다 많아 차이 검토가 필요합니다.", prior_payment_records_required: "이미 지급한 내역을 선택했지만 확인할 원기록이 없습니다. 실제 지급·공제 기록을 먼저 보완해주세요.",
};
const reasonText = code => reasonLabels[code] ?? "지급 범위와 실제 기록에서 확인되지 않은 항목을 보완해주세요.";

export const canApplyInsuranceSuggestion = (proposal, fresh, draft) => fresh && proposal?.status === "ready"
  && proposal.items.length > 0 && proposal.items.every(item => item.state === "ready" && item.selectedCurrentWon != null)
  && !draft.overrides.some(item => item.amountWon == null);

export function insurancePriorRecordIds(records, paidOn) {
  return records.filter(row => row.status === "recorded" && row.paidOn <= paidOn).map(row => row.id);
}

export function StaffInsurancePaymentSources({ records, loaded }) {
  return <details className="insurance-apply-source"><summary>{loaded ? records.length ? `이 프로그램의 실제 지급 ${records.length}건 보기` : "이 프로그램의 실제 지급 기록 없음" : "앞선 지급 내역 확인"}</summary>
    {!loaded ? <p>지급 예정일을 입력하면 앞선 원기록을 불러옵니다.</p> : !records.length ? <p>기록 없음만으로 첫 지급이나 앞선 공제 0원을 정하지 않습니다.</p> : records.map((row, index) => <section key={row.id}><h4>실제 기록 {index + 1} · {row.paidOn}</h4>
      <p>정산 {row.settlementMonth} · 참조 확정표 {row.reference.settlementRevision}차 · {row.includedInSheet ? "이 정산표에 전부 포함" : row.inclusion === "after_paid_through" ? "기준일 이후 기록" : row.inclusion === "voided" ? "잘못 기록 취소된 내역" : "보험 적용 월의 앞선 기록 대조"}</p>
      <dl>{[["총액", row.amounts.grossWon], ["과세액", row.amounts.taxableAmountWon], ["실제 지급액", row.amounts.paidAmountWon], ["소득세", row.amounts.nationalTaxWon], ["지방소득세", row.amounts.localIncomeTaxWon]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>
      {row.breakdownState === "complete" ? row.insuranceItems.map((item, at) => <p key={at}>{STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance]} · 적용 {item.coverageMonth} · 실제 공제 {money(item.amountWon)}</p>) : <p>보험별 실제 공제 내역 미확인 · 실제 기록 정정에서 내역을 보완해주세요.</p>}
    </section>)}
  </details>;
}

export function StaffInsuranceComparison({ comparison, comparisonInsurance }) {
  return <section className="insurance-apply-comparison"><h3>정산표 전체와 이번 지급</h3><div className="insurance-apply-comparison-grid">{[["whole", "정산표 전체", "wholeWon"], ["previous", "포함한 앞선 지급", "previousWon"], ["current", "이번 지급", "currentWon"]].map(([key, title, insuranceKey]) => {
    const amounts = comparison?.[key], tax = amounts?.nationalTaxWon != null && amounts?.localIncomeTaxWon != null ? amounts.nationalTaxWon + amounts.localIncomeTaxWon : null;
    return <section key={key}><h4>{title}</h4><dl>{[["총액", amounts?.grossWon], ["보험 공제", comparisonInsurance?.[insuranceKey]], ["소득세·지방소득세", tax], ["순액", amounts?.paidAmountWon]].map(([label, value]) => <div className={label === "순액" ? "insurance-apply-net" : ""} key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl></section>;
  })}</div><p className="settlement-note">{comparison?.whole?.paidAmountWon != null && comparison?.previous?.paidAmountWon != null && comparison?.current?.paidAmountWon != null
    ? `${money(comparison.whole.paidAmountWon)} = 앞선 지급 ${money(comparison.previous.paidAmountWon)} + 이번 지급 ${money(comparison.current.paidAmountWon)}`
    : "확인된 원기록은 유지하고, 새 순액은 필요한 사실을 확인한 뒤 표시합니다."}</p></section>;
}

export function StaffInsuranceAppliedReceipt({ terms, snapshot }) {
  if (!terms.insurance) return null;
  const receipt = terms.insurance, entry = receipt.entries.findLast(row => row.suggestion);
  const previous = entry ? deriveStaffInsuranceSuggestion(entry.suggestion, entry.result).sheet : [];
  let comparisonInsurance;
  if (snapshot && entry) {
    if (terms.bonusSettlement) {
      const current = staffInsuranceComparisonTotals(terms).wholeWon;
      const prior = previous.every(row => row.breakdownState === "complete") ? previous.flatMap(row => row.insuranceItems).reduce((sum, item) => sum + item.amountWon, 0) : null;
      comparisonInsurance = { currentWon: current, previousWon: prior, wholeWon: current == null || prior == null ? null : current + prior };
    } else comparisonInsurance = staffInsuranceComparisonTotals(terms, previous);
  }
  return <section className="settlement-insurance-receipt"><h3>가져온 보험 예정 공제</h3>
    <p className="settlement-note">정산표에 담은 당시 입력과 계산 근거입니다. 실제 지급·공제 기록은 별도로 남깁니다.</p>
    {snapshot && entry && <StaffInsuranceComparison comparison={staffInsuranceComparison(snapshot, previous, terms.paymentComposition?.whole.taxableAmountWon ?? null)} comparisonInsurance={comparisonInsurance} />}
    <details><summary>가져올 당시 보험 기준·반영액 보기</summary>
      {receipt.entries.map((row, index) => <section key={index}><h4>보험 적용 {row.coverageMonth} · 직원 기준 {row.source.profileRevision}차</h4>
        {row.items.map(item => <p key={`${item.insurance}:${item.coverageMonth}`}>{STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance]} · 정산표에 담은 금액 {money(item.amountWon)}</p>)}
        {row.suggestion && <p>지급 예정일 {row.suggestion.paymentSituation.paidOn} · {row.suggestion.paymentSituation.state === "first_payment" ? "확인한 첫 지급 사실" : "앞선 실제 지급 전부를 표시된 원기록으로 확인해 포함"}</p>}
        <StaffInsuranceCalculationResult historical prepared={{ coverageMonth: row.coverageMonth, profileRevision: row.source.profileRevision, result: row.result }} />
      </section>)}
    </details>
  </section>;
}

export function StaffInsuranceApplyDialog({ staffName, month, calculation, view, draft, proposal, proposalFresh = false, records = [], sourceLoaded = false, busy, refreshing, error, message,
  onClose, onView, onChange, onRefresh, onApply }) {
  const dialog = useRef(null), heading = useRef(null), titleId = useId();
  useEffect(() => { const node = dialog.current; node.showModal(); heading.current?.focus(); return () => node.close(); }, []);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); if (dialog.current) dialog.current.scrollTop = 0; }, [view]);
  const selected = new Map(draft.overrides.map(item => [item.insurance, item.amountWon]));
  const rows = visibleCodes.map(insurance => proposal?.items.find(item => item.insurance === insurance) ?? {
    insurance, targetWon: calculation.result.insurances[insurance].employeeAmountWon, knownPriorWon: null, selectedCurrentWon: null, suggestedCurrentWon: null, state: "pending", reasons: [],
  });
  const changeSituation = state => onChange({ ...draft, paymentSituation: { ...draft.paymentSituation, state,
    recordIds: state === "all_prior_records_included" ? insurancePriorRecordIds(records, draft.paymentSituation.paidOn) : [] } });
  const ready = !refreshing && canApplyInsuranceSuggestion(proposal, proposalFresh, draft);
  return <dialog ref={dialog} className="insurance-apply-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className="insurance-apply-heading"><div><p>{staffName} · 정산 {month} · 보험 적용 {calculation.coverageMonth}</p><h2 id={titleId} ref={heading} tabIndex={-1}>{view === "result" ? "보험 계산 결과" : "이번 지급 내역 확인"}</h2></div><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>입력 유지하고 돌아가기</button></header>
    {error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    {view === "result" ? <><StaffInsuranceCalculationResult prepared={calculation} /><p className="settlement-note">이번 지급에 반영할 금액은 앞선 실제 지급 내역과 함께 확인합니다.</p><footer className="insurance-apply-actions"><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>돌아가기</button><button type="button" className="primary-button" disabled={busy} onClick={() => onView("review")}>정산표에 가져오기</button></footer></>
      : <>
        <section className="insurance-apply-context"><header><h3>이번 지급</h3><span>{draft.paymentSituation.paidOn || "지급 예정일 미입력"}</span></header>
          <label>지급 예정일<input type="date" min="1900-01-01" value={draft.paymentSituation.paidOn ?? ""} disabled={busy} onChange={event => onChange({ ...draft, paymentSituation: { state: "unknown", paidOn: event.target.value || null, recordIds: [] } })} /></label>
          <label>이 달의 지급 상황<select disabled={busy} value={draft.paymentSituation.state} onChange={event => changeSituation(event.target.value)}><option value="unknown">지급 상황 선택</option><option value="first_payment">이 직원·적용 월에서 이 날짜까지 첫 지급</option><option value="all_prior_records_included" disabled={!sourceLoaded}>앞선 실제 지급은 표시된 기록이 전부이며 모두 포함</option></select></label>
          <p className="settlement-note">첫 지급은 확인한 지급 사실을 입력하는 항목입니다. ‘전부이며 모두 포함’은 표시한 기록이 이 지급일까지의 앞선 실제 지급 전부이고, 같은 날의 기록도 모두 앞선 지급인 경우에 선택합니다. 기록하지 않은 지급이 있으면 먼저 실제 기록을 확인해 보완해주세요. 원기록의 금액은 바꾸지 않습니다.</p>
          <StaffInsurancePaymentSources records={records} loaded={sourceLoaded} />
          {draft.paymentSituation.state === "all_prior_records_included" && sourceLoaded && JSON.stringify([...draft.paymentSituation.recordIds].sort()) !== JSON.stringify(insurancePriorRecordIds(records, draft.paymentSituation.paidOn).sort()) && <button type="button" className="secondary-button" disabled={busy} onClick={() => changeSituation("all_prior_records_included")}>앞선 실제 지급은 표시된 기록이 전부이며 모두 포함</button>}
          {draft.paymentSituation.state === "all_prior_records_included" && draft.wholeTaxableAmountWon == null && <p className="settlement-note">이 표의 전체 과세액이 미확인입니다. 전액 과세로 대신 정하지 않습니다.</p>}
          {draft.paymentSituation.state === "all_prior_records_included" && (draft.taxableFromWithholding ? <p>정산표 전체 과세액 {money(draft.wholeTaxableAmountWon)} · 기존 세금 계산에 입력한 사실</p>
            : <MoneyField label="정산표 전체 과세액" disabled={busy} value={draft.wholeTaxableAmountWon} note="확인한 과세액만 입력합니다. 모르는 금액을 총액과 같게 채우지 않습니다." onChange={wholeTaxableAmountWon => onChange({ ...draft, wholeTaxableAmountWon })} />)}
        </section>
        <section className="insurance-apply-amounts"><header><h3>보험별 이번 반영액</h3><span>{refreshing ? "지급 내역 대조 중" : ready ? draft.overrides.length ? "입력한 반영액" : "남은액 제안" : "확인 필요"}</span></header>
          <div className="insurance-apply-labels" aria-hidden="true"><span>보험</span><span>계산 대상액</span><span>기록된 실제 공제</span><span>이번 반영</span></div>
          {rows.map(item => <div className="insurance-apply-row" key={item.insurance}><strong>{STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance]}{item.insurance === "employment" && isStaffEmploymentPaymentEstimate(calculation.result.insurances.employment) && " · 이번 지급 기준 예정액"}</strong>{[["계산 대상액", money(item.targetWon)], ["기록된 실제 공제", !sourceLoaded ? "미확인" : !records.length ? "기록 없음" : money(item.knownPriorWon)], ["이번 반영", money(selected.has(item.insurance) ? selected.get(item.insurance) : item.selectedCurrentWon)]].map(([label, value]) => <div className="insurance-apply-cell" key={label}><span>{label}</span><strong>{value}</strong></div>)}
            {item.state === "difference_negative" && <small>앞선 실제 공제가 대상액보다 많습니다. 차이를 확인하기 전 추가 공제·환급·상계를 만들지 않습니다.</small>}
            {item.state !== "ready" && item.reasons.length > 0 && <small>{[...new Set(item.reasons.map(reasonText))].join(" ")}</small>}
          </div>)}
          <p className="insurance-apply-total">이번 보험 반영액 <strong>{money(ready ? proposal.comparisonInsurance?.currentWon : null)}</strong></p>
          <details><summary>반영 금액을 바꿀 때</summary><p className="settlement-note">이번 지급에 반영할 항목만 수정합니다. 빈칸을 0원으로 채우지 않습니다.</p><div className="settlement-fields">{rows.map(item => <MoneyField key={item.insurance} label={`${STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance]} 이번 반영액`} value={selected.has(item.insurance) ? selected.get(item.insurance) : item.selectedCurrentWon} disabled={busy || item.targetWon == null || item.confirmedPriorWon == null || item.state === "difference_negative"} note={item.suggestedCurrentWon == null ? "이번 반영액을 직접 확인해 입력합니다." : `제안 ${money(item.suggestedCurrentWon)}`} onChange={amountWon => onChange({ ...draft, overrides: [...draft.overrides.filter(row => row.insurance !== item.insurance), { insurance: item.insurance, amountWon }] })} />)}</div>
            <button type="button" className="secondary-button" disabled={busy || !draft.overrides.length} onClick={() => onChange({ ...draft, overrides: [] })}>제안액으로 되돌리기</button></details>
          <StaffInsuranceDeductionReview deductions={draft.deductions} indices={draft.reviewIndices} coverageMonth={calculation.coverageMonth} busy={busy} onChange={deductions => onChange({ ...draft, deductions })} />
          {refreshing && <p role="status">현재 원기록과 이번 입력으로 제안·비교 금액을 준비하고 있습니다.</p>}
          {!ready && !refreshing && <p className="settlement-note">지급 상황·앞선 실제 내역·기준액과 필요한 공제 정보를 확인해주세요. 기존 정산과 실제 기록은 유지합니다.</p>}
          {proposalFresh && proposal?.missing.length > 0 && <p role="status" className="settlement-note">{[...new Set(proposal.missing.map(reasonText))].join(" ")}</p>}
          {error && <button type="button" className="secondary-button" disabled={busy || refreshing} onClick={onRefresh}>입력 유지 · 제안 다시 대조</button>}
        </section>
        <StaffInsuranceComparison comparison={ready ? proposal.comparison : proposalFresh ? { whole: { grossWon: proposal?.comparison?.whole?.grossWon }, previous: draft.paymentSituation.state === "all_prior_records_included" ? proposal?.comparison?.previous : null } : null}
          comparisonInsurance={ready ? proposal.comparisonInsurance : proposalFresh && draft.paymentSituation.state === "all_prior_records_included" ? { previousWon: proposal?.comparisonInsurance?.previousWon } : null} />
        <footer className="insurance-apply-actions"><p>정산표에는 포함한 앞선 보험 몫과 이번 반영액을 한 번씩 담습니다. 실제 지급·공제 기록을 만들거나 송금하지 않습니다.</p><button type="button" className="secondary-button" disabled={busy} onClick={() => onView("result")}>보험 결과로 돌아가기</button><button type="button" className="primary-button" disabled={busy || !ready} onClick={onApply}>{busy ? "대조 중…" : "이 금액 가져오기"}</button></footer>
      </>}
  </dialog>;
}

export function insuranceDeductionReviewIndices(deductions) {
  return deductions.flatMap((row, index) => !row.kind || row.kind === "social_insurance" && !Array.isArray(row.insuranceItems) ? [index] : []);
}

export function StaffInsuranceDeductionReview({ deductions, indices, coverageMonth, busy, onChange }) {
  if (!indices.length) return null;
  const update = (index, patch) => onChange(deductions.map((row, at) => at === index ? { ...row, ...patch } : row));
  return <details className="insurance-apply-deductions"><summary>기존 공제 내역 구분 · {indices.length}항목</summary>
    <p className="settlement-note">같은 보험을 중복으로 더하지 않도록 기존 행의 내역을 확인합니다. 이름·금액·순서는 유지합니다.</p>
    {indices.map(index => {
      const row = deductions[index], items = row.insuranceItems ?? [];
      const complete = items.every(item => item.amountWon != null), sum = complete ? items.reduce((total, item) => total + item.amountWon, 0) : null;
      return <section className="insurance-apply-deduction" key={index}><h4>{row.label} · {money(row.amount)}</h4>
        <label>{row.label} 공제 종류<select disabled={busy} value={row.kind ?? ""} onChange={event => {
          const next = { ...row };
          if (event.target.value) next.kind = event.target.value; else delete next.kind;
          if (next.kind !== "social_insurance") delete next.insuranceItems;
          else if (!Array.isArray(next.insuranceItems)) next.insuranceItems = [{ insurance: "", coverageMonth, amountWon: null }];
          onChange(deductions.map((item, at) => at === index ? next : item));
        }}><option value="">공제 종류 선택</option>{Object.entries(deductionKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        {row.kind === "social_insurance" && <>
          {items.map((item, itemIndex) => <div className="insurance-apply-allocation" key={itemIndex}>
            <label>{row.label} 보험 {itemIndex + 1}<select disabled={busy} value={item.insurance} onChange={event => update(index, { insuranceItems: items.map((old, at) => at === itemIndex ? { ...old, insurance: event.target.value } : old) })}><option value="">보험 종류 선택</option>{Object.entries(STAFF_INSURANCE_DEDUCTION_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <label>{row.label} 적용 월 {itemIndex + 1}<input disabled={busy} type="month" value={item.coverageMonth ?? ""} onChange={event => update(index, { insuranceItems: items.map((old, at) => at === itemIndex ? { ...old, coverageMonth: event.target.value || null } : old) })} /></label>
            <MoneyField label={`${row.label} 보험액 ${itemIndex + 1}`} value={item.amountWon} disabled={busy} onChange={amountWon => update(index, { insuranceItems: items.map((old, at) => at === itemIndex ? { ...old, amountWon } : old) })} />
            <button type="button" className="secondary-button" disabled={busy} aria-label={`${row.label} 보험 내역 ${itemIndex + 1} 제거`} onClick={() => update(index, { insuranceItems: items.filter((_, at) => at !== itemIndex) })}>내역 제거</button>
          </div>)}
          <button type="button" className="secondary-button" disabled={busy || items.length >= 50} onClick={() => update(index, { insuranceItems: [...items, { insurance: "", coverageMonth, amountWon: null }] })}>보험 내역 추가</button>
          <p role="status" className="settlement-note">보험 내역 합계 {money(sum)} · 원래 공제액 {money(row.amount)}{sum != null && sum !== row.amount && " · 합계를 맞춰주세요."}</p>
        </>}
      </section>;
    })}
  </details>;
}
