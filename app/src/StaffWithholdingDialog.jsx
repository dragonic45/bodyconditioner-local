import { useEffect, useId, useRef, useState } from "react";
import { MoneyField } from "./MoneyField.jsx";
import { formatWon } from "./money.js";
import { calculateStaffWithholding } from "./domain/staffWithholding.js";
import { STAFF_INSURANCE_DEDUCTION_LABELS } from "./domain/staffInsuranceDeductions.js";
import { monthlyNetScopeLabels, monthlyNetDeductionLabels, monthlyNetMissingText } from "./staffMonthlyNetTargetUi.js";

export const WITHHOLDING_INCOME_LABELS = {
  resident_monthly_salary: "거주자 일반 월 급여",
  resident_personal_service: "거주자 인적용역 사업소득 · 원천징수 대상",
};
const deductionKinds = { income_tax: "소득세 · 계산한 세액으로 대체", local_income_tax: "지방소득세 · 계산한 세액으로 대체", social_insurance: "사회보험료 · 그대로 유지", other: "기타 공제 · 그대로 유지" };
const missingLabels = { incomeType: "소득 구분", taxableAmountWon: "과세 대상 금액", withheldOn: "원천징수일", paidOn: "실제 지급일", familyCount: "공제대상 가족 수", childCount: "공제대상 자녀 수", withholdingPercent: "원천징수 비율", applicableRule: "해당 날짜에 적용할 계산 기준" };
const sourceLabels = { salaryRatio: "월 급여 표·원천징수 비율", businessRate: "사업소득 원천징수", nationalMinimum: "소액 부징수", businessMinimumException: "인적용역 소액 기준", nationalRounding: "소득세 끝수 처리", localRate: "지방소득세", localRounding: "지방세 끝수 처리" };
const knownMoney = value => value == null ? "미확인" : formatWon(value);
const signedMoney = value => value < 0 ? `-${formatWon(-value)}` : formatWon(value);

export function StaffMonthlyNetResult({ result, headingRef }) {
  if (!result) return null;
  const comparison = result.comparison, ready = result.status === "ready" && comparison;
  const missing = [...new Set([...(result.missing ?? []), ...(result.reviewReasons ?? []), ...(result.calculation?.unconfirmedRules ?? [])].map(monthlyNetMissingText))];
  return <section className="settlement-monthly-net-result" aria-label="월급 실수령 계산 결과">
    <h3 ref={headingRef} tabIndex={-1}>{ready ? "계산된 기본급과 실수령액 비교" : result.status === "review_required" ? "이번 지급 구성 확인 필요" : "계산에 필요한 정보 확인"}</h3>
    {!ready ? <p role="status">{missing.join(" · ") || "직원 기준과 이번 지급·공제 사실을 확인해주세요."} 미확인 금액을 0원으로 채우지 않습니다.</p> : <>
      <dl className="settlement-tax-amounts"><div><dt>현재 세전 기본급</dt><dd>{comparison.currentFixedPayWon == null ? "아직 입력하지 않음" : formatWon(comparison.currentFixedPayWon)}</dd></div><div><dt>계산된 세전 기본급</dt><dd>{knownMoney(comparison.proposedFixedPayWon)}</dd></div><div><dt>기본급 차이</dt><dd>{comparison.fixedPayDifferenceWon == null ? "현재 금액 입력 전" : signedMoney(comparison.fixedPayDifferenceWon)}</dd></div></dl>
      <dl className="settlement-tax-amounts"><div><dt>목표 범위의 실수령액</dt><dd>{knownMoney(comparison.targetScopeNetWon)}</dd></div><div><dt>성과를 반영한 월 전체 실수령액</dt><dd>{knownMoney(comparison.wholeMonthNetWon)}</dd></div><div><dt>성과 반영에 따른 순액 차이</dt><dd>{comparison.wholeMonthNetWon == null || comparison.targetScopeNetWon == null ? "미확인" : signedMoney(comparison.wholeMonthNetWon - comparison.targetScopeNetWon)}</dd></div></dl>
      <p className="settlement-note">{result.sourceSummary?.netTargetScope === "regular" ? "정기 월급 목표와 성과 반영 후 월 전체 금액을 구분했습니다. 성과에 따른 순액 차이는 전체 공제에 따라 달라집니다." : "성과수당을 포함한 월 전체 실수령액을 저장된 목표에 맞췄습니다."} 추가 상여는 별도로 계산합니다.</p>
      <details><summary>월 전체 지급·공제와 계산 근거 보기</summary><dl className="settlement-monthly-net-facts">{[["공제 전 월 전체 급여", comparison.wholeMonthGrossWon], ["월 전체 과세액", comparison.wholeMonthTaxableWon], ["소득세", comparison.nationalTaxWon], ["지방소득세", comparison.localIncomeTaxWon], ["보험 예정 공제", comparison.insuranceWon], ["기타 공제", comparison.otherDeductionWon]].map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{knownMoney(amount)}</dd></div>)}</dl>
        {Object.hasOwn(comparison, "targetEmploymentWon") && <><dl className="settlement-monthly-net-facts">{[["목표 범위 고용보험 예정액", comparison.targetEmploymentWon], ["월 전체 고용보험 예정액", comparison.wholeEmploymentWon], ["이번 지급 고용보험 예정액", comparison.currentEmploymentWon]].map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{knownMoney(amount)}</dd></div>)}</dl>
          <p className="settlement-note">{result.sourceSummary?.netTargetScope === "regular" ? "정기 목표 금액과 성과를 포함한 월 전체 금액에서 고용보험을 각각 계산했습니다." : "월 전체 목표의 과세금액으로 고용보험을 함께 계산했습니다."} 앞선 실제 공제가 있으면 대조한 뒤 이번 지급 몫을 구분합니다. 실제 지급·공제 완료는 아닙니다.</p></>}
        {result.prepared?.snapshot.withholding && <StaffWithholdingResult result={result.prepared.snapshot.withholding} basisGrossWon={comparison.wholeMonthGrossWon} />}
        {comparison.payment && <p>앞선 지급을 포함한 정산입니다. 이번 지급예정액은 {knownMoney(comparison.payment.current?.paidAmountWon)}이며 앞선 실제 기록은 바꾸지 않습니다.</p>}
      </details>
    </>}
  </section>;
}

export function StaffMonthlyNetReceipt({ receipt }) {
  if (!receipt) return null;
  const source = receipt.sourceSummary, c = receipt.comparison;
  return <details className="settlement-monthly-net-receipt"><summary>월급 실수령 목표를 가져온 당시 근거</summary><p>{monthlyNetScopeLabels[source?.netTargetScope] ?? "목표 범위 확인 중"} · 약정 목표 {knownMoney(source?.netTargetWon)}</p>
    {c && <p>계산한 세전 기본급 {knownMoney(c.proposedFixedPayWon)} · 목표 범위 실수령액 {knownMoney(c.targetScopeNetWon)} · 월 전체 실수령액 {knownMoney(c.wholeMonthNetWon)}</p>}
    {c && Object.hasOwn(c, "targetEmploymentWon") && <p>당시 고용보험 예정액 · 목표 범위 {knownMoney(c.targetEmploymentWon)} · 월 전체 {knownMoney(c.wholeEmploymentWon)} · 이번 지급 {knownMoney(c.currentEmploymentWon)}</p>}
    <p>당시 입력과 계산 근거를 보관했습니다. 현재 직원 약정과 실제 지급·송금 완료를 바꾸지 않습니다.</p></details>;
}

export function StaffMonthlyNetContent({ draft, terms, result, sourceSummary, busy, error, basisChanged, canApply, focusVersion = 0, firstInput, onChange, onCalculate, onApply, onRefreshBasis, onOpenInsurance }) {
  const resultHeading = useRef(null), errorRef = useRef(null), focused = useRef(focusVersion);
  const source = draft.source, summary = result?.sourceSummary ?? sourceSummary, regular = source.netTargetScope === "regular", tax = source.taxFacts ?? {};
  const insurance = draft.insuranceDeduction, insuranceMode = insurance?.mode ?? "reuse";
  const paymentFacts = summary?.insurance?.paymentFacts, paymentSituation = summary?.insurance?.paymentSituation;
  const fixedInsuranceItems = summary?.insurance?.items ?? [];
  const insuranceItems = result?.status === "ready" && insuranceMode === "dynamic_payment_remuneration" && result.comparison?.wholeEmploymentWon != null
    ? [...fixedInsuranceItems.filter(item => item.insurance !== "employment" || item.coverageMonth !== source.month),
      { insurance: "employment", coverageMonth: source.month, amountWon: result.comparison.wholeEmploymentWon }]
    : fixedInsuranceItems;
  const uncertainInsurance = summary?.insurance?.amountWon == null;
  const update = patch => onChange({ ...draft, ...patch, changed: true });
  useEffect(() => {
    if (busy) return;
    if ((!error && !result) || focusVersion === focused.current) return;
    focused.current = focusVersion;
    const id = requestAnimationFrame(() => (error ? errorRef.current : resultHeading.current)?.focus());
    return () => cancelAnimationFrame(id);
  }, [result, error, busy, focusVersion]);
  return <>
    <section className="settlement-monthly-net-basis" aria-label="월급 목표로 사용할 직원 기준"><h3>저장된 월급 실수령 목표</h3><dl className="settlement-monthly-net-facts"><div><dt>약정 실수령 목표</dt><dd>{knownMoney(source.netTargetWon)}</dd></div><div><dt>포함 범위</dt><dd>{monthlyNetScopeLabels[source.netTargetScope] ?? monthlyNetScopeLabels.unknown}</dd></div></dl>
      <p className="settlement-note">{draft.initialSource === "settlement" ? "이 정산에 보관된 당시 기준과 입력을 이어 표시합니다." : "선택한 직원과 월에 적용되는 저장 기준입니다."} 목표액과 범위를 바꾸려면 정산표의 급여·보험 기준에서 수정합니다. 이 창에서 직원 약정을 바꾸지 않습니다.</p>
      <p>{WITHHOLDING_INCOME_LABELS[tax.incomeType] ?? "소득 구분 확인 중"}{tax.incomeType === "resident_monthly_salary" && ` · 본인 포함 가족 ${tax.familyCount ?? "미확인"}명 · 적용 자녀 ${tax.childCount ?? "미확인"}명 · 비율 ${tax.withholdingPercent == null ? "미확인" : `${tax.withholdingPercent}%`}`}</p>
      {basisChanged && <p role="alert">표시한 직원 기준이 달라졌습니다. 작성한 지급 사실은 유지하고 최신 목표·범위·세금 기준을 대조한 뒤 계산해주세요.</p>}
      <button type="button" className="secondary-button" disabled={busy} onClick={onRefreshBasis}>입력 유지 · 최신 직원 기준 대조</button>
    </section>
    <form onSubmit={event => { event.preventDefault(); onCalculate(); }}><fieldset disabled={busy}><legend>이번 계산에 필요한 지급 사실</legend>
      <div className="settlement-fields"><label>{tax.incomeType === "resident_personal_service" ? "지급일" : "원천징수일"}<input ref={firstInput} type="date" value={draft.taxDate ?? ""} onChange={event => update({ taxDate: event.target.value || null })} /><small>귀속월로 대신 정하지 않고 이번 계산에 적용할 날짜를 사용합니다.</small></label>
        <MoneyField label={regular ? "정기 목표에 포함한 비과세 금액" : "월 전체 비과세 금액"} value={draft.nonTaxableWon} disabled={busy} onChange={nonTaxableWon => update({ nonTaxableWon, nonTaxableWritten: true, nonTaxableOrigin: null })} note={draft.nonTaxableOrigin ?? "확인한 비과세 지급분만 입력합니다. 없다고 확인한 경우 0원을 입력합니다."} /></div>
      {regular && terms.allowances.length > 0 && <section className="settlement-monthly-net-allowances"><h4>수동 수당의 목표 포함 범위</h4><p className="settlement-note">이름으로 정기·성과를 추정하지 않습니다. 확인한 구분을 이 계산과 함께 보관합니다.</p>{terms.allowances.map((row, index) => <label key={index}>{row.label || `${index + 1}번째 수당`} · {knownMoney(row.amount)}<select aria-label={`${index + 1}번째 수당의 목표 포함 범위`} value={draft.allowanceScopes[index] ?? ""} onChange={event => update({ allowanceScopes: draft.allowanceScopes.map((value, at) => at === index ? event.target.value || null : value) })}><option value="">정기·성과 구분 선택</option><option value="regular">정기 월급 목표에 포함</option><option value="performance">성과수당 · 목표와 별도</option></select></label>)}</section>}
      {regular && (!summary || summary.excludedAllowanceWon == null || summary.excludedIncentiveWon == null || summary.excludedAllowanceWon + summary.excludedIncentiveWon > 0) && <MoneyField label="목표 밖 성과수당의 비과세 금액" value={draft.excludedNonTaxableWon} disabled={busy} onChange={excludedNonTaxableWon => update({ excludedNonTaxableWon })} note="별도 성과분에 실제 비과세 지급이 있는지 확인합니다. 확인된 비과세가 없으면 0원입니다." />}
      {summary && <p className="settlement-note">현재 세전 기본급 {summary.currentFixedPayWon == null ? "입력 전 · 계산할 금액" : formatWon(summary.currentFixedPayWon)} · 판매 성과 {knownMoney(summary.salesIncentiveWon)} · 관리 성과 {knownMoney(summary.careIncentiveWon)}. 수당과 성과의 원금액을 이 창에서 바꾸지 않습니다.</p>}
      {terms.deductions.length > 0 && <section className="settlement-deduction-kinds"><h4>기존 공제 종류</h4><p className="settlement-note">확인된 구분은 이어 쓰며 이름으로 세금·보험을 판정하지 않습니다.</p>{terms.deductions.map((row, index) => <label key={index}>{row.label || `${index + 1}번째 공제`} · {knownMoney(row.amount)}<select aria-label={`월급 계산 기존 공제 ${index + 1} 종류`} value={draft.deductionKinds[index] ?? ""} onChange={event => update({ deductionKinds: draft.deductionKinds.map((value, at) => at === index ? event.target.value || null : value) })}><option value="">공제 종류 선택</option>{Object.entries(monthlyNetDeductionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>)}</section>}
      <section className="settlement-monthly-net-deductions"><h4>이번 보험·기타 공제</h4><dl className="settlement-monthly-net-facts"><div><dt>보험 예정 공제 제안</dt><dd>{knownMoney(summary?.insurance?.amountWon)}</dd></div><div><dt>기존 기타 공제</dt><dd>{knownMoney(summary?.otherDeductionWon)}</dd></div></dl>
        {insuranceItems.length > 0 && <p className="settlement-note">{insuranceItems.map(item => `${STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance] ?? "보험"} ${knownMoney(item.amountWon)}`).join(" · ")}</p>}
        <details open={uncertainInsurance || insuranceMode !== "reuse"}><summary>보험 공제에서 필요한 항목만 수정</summary><p className="settlement-note">현재 정산의 명시한 보험 공제나 해당 월 직원 기준을 먼저 사용합니다. 가입 미확인이나 지급 보수에 따라 달라지는 공제는 0원으로 만들지 않습니다.</p>
          <label>이번 보험 공제 사용 방법<select value={insuranceMode} onChange={event => update({ insuranceDeduction: event.target.value === "reuse" ? undefined : event.target.value === "confirmed_planned_amount" ? { mode: "confirmed_planned_amount", amountWon: null } : { mode: event.target.value } })}><option value="reuse">기존 공제·저장 기준의 제안 사용</option><option value="confirmed_planned_amount">확인한 이번 보험 합계 직접 입력</option><option value="unknown">이번 보험 공제 미확인</option><option value="dynamic_payment_remuneration">이번 급여에 따라 고용보험 함께 계산</option></select></label>
          {insuranceMode === "confirmed_planned_amount" && <MoneyField label="확인한 이번 보험 예정 공제 합계" value={insurance.amountWon} disabled={busy} onChange={amountWon => update({ insuranceDeduction: { mode: insuranceMode, amountWon } })} note="실제 공제 완료가 아닌 이번 정산의 예정 금액입니다." />}
          {insuranceMode === "dynamic_payment_remuneration" && <>
            <label>고용보험에 사용할 정기 지급 범위<select value={insurance.remunerationScope ?? ""} onChange={event => update({ insuranceDeduction: { mode: insuranceMode,
              ...(event.target.value ? { remunerationScope: event.target.value } : {}), ...(insurance.irregularRelation ? { irregularRelation: insurance.irregularRelation } : {}) } })}><option value="">같은 지급 범위인지 선택</option><option value="same_taxable_regular_payment">이번 정산의 월급·수당과 같은 정기 지급 범위</option></select></label>
            <p className="settlement-note">같은 일반 근로소득 지급 범위이면 이번 계산의 과세금액을 고용보험 보수로 사용합니다. 기본급과 수당의 보험 금액을 따로 다시 입력하지 않습니다. 연금·건강보험의 저장 기준은 그대로 사용합니다.</p>
            {paymentFacts && <p>저장된 지급일 {paymentFacts.paidOn ?? "미확인"} · 직전 정기 지급일 {paymentFacts.previousRegularPaidOn ?? "미확인"} · 직전 지급 이후 부정기 보수 {knownMoney(paymentFacts.irregularRemunerationWon)}</p>}
            {paymentFacts?.irregularRemunerationWon > 0 && <label>기존 부정기 보수의 포함 범위<select value={insurance.irregularRelation ?? ""} onChange={event => { const next = { ...insurance };
              if (event.target.value) next.irregularRelation = event.target.value; else delete next.irregularRelation;
              update({ insuranceDeduction: next }); }}><option value="">이번 월급과의 관계 선택</option><option value="outside_current_payroll">이번 월급에 포함하지 않은 별도 보수</option></select></label>}
            {!paymentFacts || paymentFacts.irregularRemunerationWon == null || !paymentSituation ? <p className="settlement-note">이번 지급일·부정기 범위·앞선 지급 사실 중 부족한 정보는 기존 보험 계산에서 확인해주세요. 기록이 없다는 이유로 0원이나 첫 지급으로 정하지 않습니다.</p>
              : <p className="settlement-note">{paymentSituation.state === "first_payment" ? "기존에 확인한 첫 지급 사실을 재사용합니다." : paymentSituation.state === "all_prior_records_included" ? "기존에 포함한 앞선 실제 지급을 다시 대조합니다." : "지급 상황은 기존 보험 계산에서 확인해주세요."}</p>}
            {insurance.knownAmountWon != null && !insurance.remunerationScope && <p className="settlement-note">이전에 입력한 보험 소계 {knownMoney(insurance.knownAmountWon)}만으로 지급 범위를 확정하지 않습니다.</p>}
          </>}
          {onOpenInsurance && <button type="button" className="secondary-button" onClick={onOpenInsurance}>기존 보험 계산 결과에서 확인</button>}
        </details>
        {(draft.otherDeductionWon !== undefined || summary?.otherDeductionWon == null) ? <><MoneyField label="확인한 이번 기타 공제 합계" value={draft.otherDeductionWon ?? null} disabled={busy} onChange={otherDeductionWon => update({ otherDeductionWon })} note="보험·세금과 별개입니다. 없다고 확인한 경우 0원을 입력합니다." />{draft.otherDeductionWon !== undefined && <button type="button" className="secondary-button" onClick={() => update({ otherDeductionWon: undefined })}>기존 기타 공제 다시 사용</button>}</> : <p className="settlement-note">종류가 확인된 기존 기타 공제를 이어 사용합니다.</p>}
      </section>
      <button type="submit" className="primary-button" disabled={basisChanged}>월급 실수령 계산</button>
    </fieldset></form>
    {error && <p ref={errorRef} tabIndex={-1} role="alert" className="business-error">{error}</p>}
    <StaffMonthlyNetResult result={result} headingRef={resultHeading} />
    <footer className="settlement-withholding-actions"><p>가져오기는 계산된 세전 기본급과 공제 근거를 현재 초안에만 반영합니다. 약정 목표·과거 확정표·실제 지급은 바꾸지 않습니다.</p><button type="button" className="primary-button" disabled={busy || basisChanged || !canApply} onClick={onApply}>계산된 세전 기본급 가져오기</button></footer>
  </>;
}

export function initialStaffWithholdingDraft({ previous, terms, profile, deductionsKey }) {
  let facts, initialSource = null;
  if (previous) { facts = structuredClone(previous.facts); initialSource = previous.initialSource ?? null; }
  else if (terms.withholding) { facts = structuredClone(terms.withholding.facts); initialSource = { kind: "settlement" }; }
  else {
    const defaults = profile?.status === "available" ? profile.payrollBasis?.withholding : null;
    facts = { incomeType: defaults?.incomeType ?? null, taxableAmountWon: null };
    if (facts.incomeType === "resident_monthly_salary") {
      facts.familyCount = defaults.familyCount; facts.childCount = defaults.childCount; facts.withholdingPercent = defaults.withholdingPercent;
    }
    if (defaults?.incomeType) initialSource = { kind: "profile", revision: profile.profileRevision, coverageMonth: profile.coverageMonth };
  }
  return { facts, initialSource, deductionKinds: previous?.deductionsKey === deductionsKey ? [...previous.deductionKinds] : terms.deductions.map(row => row.kind ?? ""), deductionsKey };
}

export function StaffWithholdingResult({ result, basisGrossWon }) {
  if (!result || result.status !== "ready") return <p role="status" className="settlement-note">확인 필요{result?.missing?.length ? `: ${result.missing.map(key => missingLabels[key] ?? "계산 정보").join(" · ")}` : ": 소득 구분과 계산 정보를 입력해주세요"}. 미확인 세액은 0원으로 표시하지 않습니다.</p>;
  const facts = result.facts, rule = result.rule;
  return <section className="settlement-withholding-result" aria-label="자동 공제 계산 결과">
    <dl className="settlement-tax-amounts">{[["소득세", result.nationalTaxWon], ["지방소득세", result.localIncomeTaxWon], ["자동 공제 합계", result.totalTaxWon]].map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{formatWon(amount)}</dd></div>)}</dl>
    <details><summary>적용 근거·입력 내역 보기</summary>
      <p>{WITHHOLDING_INCOME_LABELS[facts.incomeType]} · 과세 대상 {formatWon(facts.taxableAmountWon)}</p>
      {basisGrossWon != null && <p>계산 당시 공제 전 정산합계 {formatWon(basisGrossWon)}</p>}
      <p>{facts.incomeType === "resident_monthly_salary" ? `원천징수일 ${facts.withheldOn} · 본인 포함 가족 ${facts.familyCount}명 · 공제대상 자녀 ${facts.childCount}명 · 원천징수 비율 ${facts.withholdingPercent}%` : `실제 지급일 ${facts.paidOn}`}</p>
      <p>계산 기준 적용 시작일 {rule.effectiveFrom}{rule.effectiveUntil ? ` · ${rule.effectiveUntil} 이전까지` : ""} · 공식 근거 확인일 {rule.verifiedOn}</p>
      <p>소득세와 지방소득세를 각각 계산한 뒤 10원 미만 끝수를 제외합니다. 실제 지급·신고 완료를 뜻하지 않습니다.</p>
      <ul>{rule.source?.url && <li><a href={rule.source.url} target="_blank" rel="noreferrer">근로소득 간이세액표 · {rule.source.amendedOn} 개정</a></li>}
        {Object.entries(rule.sources ?? {}).filter(([key]) => facts.incomeType === "resident_monthly_salary" ? !["businessRate", "businessMinimumException"].includes(key) : key !== "salaryRatio").map(([key, url]) => <li key={key}><a href={url} target="_blank" rel="noreferrer">{sourceLabels[key] ?? "공식 계산 근거"}</a></li>)}</ul>
    </details>
  </section>;
}

export function StaffWithholdingDialog({ staffName, month, basisGrossWon, deductions, draft, busy, error, returnFocusRef, onChange, onApply, onClose,
  mode = "tax", onModeChange, monthlyContent }) {
  const dialog = useRef(null), firstInput = useRef(null), focusedMode = useRef(null), titleId = useId();
  const [result, setResult] = useState(null), [calculationError, setCalculationError] = useState("");
  const facts = draft?.facts ?? {}, salary = facts.incomeType === "resident_monthly_salary", monthly = mode === "monthly";
  useEffect(() => {
    const opener = returnFocusRef?.current ?? document.activeElement, node = dialog.current;
    node.showModal(); firstInput.current?.focus();
    return () => { node.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => { setResult(null); setCalculationError(""); }, [mode]);
  useEffect(() => { if (!busy && focusedMode.current !== mode) { firstInput.current?.focus(); focusedMode.current = mode; } }, [mode, busy]);
  const edit = patch => { onChange({ ...draft, facts: { ...facts, ...patch } }); setResult(null); setCalculationError(""); };
  const classify = (index, kind) => onChange({ ...draft, deductionKinds: draft.deductionKinds.map((value, at) => at === index ? kind : value) });
  const kindsReady = deductions.length === draft?.deductionKinds?.length && draft.deductionKinds.every(kind => Object.hasOwn(deductionKinds, kind));
  const canApply = result?.status === "ready" && kindsReady;
  function calculate(event) {
    event.preventDefault(); setResult(null); setCalculationError("");
    try {
      if (facts.taxableAmountWon != null && facts.taxableAmountWon > basisGrossWon) throw new Error("과세 대상 금액이 공제 전 정산합계보다 큽니다. 지급 항목과 금액을 확인해주세요.");
      setResult(calculateStaffWithholding(facts));
    } catch (e) { setCalculationError(e.message); }
  }
  return <dialog ref={dialog} className="settlement-withholding-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className="settlement-withholding-heading"><div><p>{staffName} · {month} 정산</p><h2 id={titleId}>{monthly ? "월급 실수령 맞추기" : "자동 공제 계산"}</h2></div><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>반영 없이 정산표로 돌아가기</button></header>
    {onModeChange && <div className="settlement-calculation-modes" role="group" aria-label="계산할 항목"><button type="button" className="secondary-button" aria-pressed={!monthly} disabled={busy} onClick={() => onModeChange("tax")}>현재 금액의 세금 계산</button><button type="button" className="secondary-button" aria-pressed={monthly} disabled={busy} onClick={() => onModeChange("monthly")}>월급 실수령 맞추기</button></div>}
    {monthly ? monthlyContent?.({ firstInput }) : <><p>공제 전 정산합계 <strong>{formatWon(basisGrossWon)}</strong> · 과세 대상 금액은 확인한 지급 항목을 기준으로 입력합니다.</p>
    {draft.initialSource?.kind === "profile" && <p className="settlement-note">{draft.initialSource.coverageMonth}에 유효한 직원 급여 기준 {draft.initialSource.revision}차의 세금 정보를 초기값으로 불러왔습니다. 달라진 항목만 수정하고 지급일·이번 과세액을 입력합니다.</p>}
    {draft.initialSource?.kind === "settlement" && <p className="settlement-note">이 정산에 보관된 당시 세금 입력을 이어 씁니다. 현재 직원 기준으로 덮어쓰지 않습니다.</p>}
    <form onSubmit={calculate}><fieldset disabled={busy}><legend>소득 구분과 지급 정보</legend><div className="settlement-fields">
      <label className="settlement-wide">직원별 소득 구분<select ref={firstInput} value={facts.incomeType ?? ""} onChange={event => edit({ incomeType: event.target.value || null })}>
        <option value="">확인한 소득 구분 선택</option>{Object.entries(WITHHOLDING_INCOME_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select><small>관리사 명칭·계약 이름으로 자동 선택하지 않습니다.</small></label>
      {facts.incomeType && <><label>{salary ? "원천징수일" : "실제 지급일"}<input type="date" value={(salary ? facts.withheldOn : facts.paidOn) ?? ""} onChange={event => edit({ [salary ? "withheldOn" : "paidOn"]: event.target.value || null })} />
        <small>{salary ? "일반 월 급여의 세액표는 원천징수일을 기준으로 적용합니다. 귀속월로 대신 정하지 않습니다." : "실제로 지급하는 날짜를 입력합니다. 귀속월로 대신 정하지 않습니다."}</small></label>
        <MoneyField label={salary ? "과세 월 급여액" : "원천징수 대상 지급금액"} value={facts.taxableAmountWon} onChange={taxableAmountWon => edit({ taxableAmountWon })} onInvalidInput={e => { setResult(null); setCalculationError(e.message); }} disabled={busy} note={salary ? "비과세 소득·학자금을 제외한 확인 금액을 입력합니다." : "필요경비를 빼기 전 이번 원천징수 대상 지급금액을 입력합니다."} />
      </>}
      {salary && <><label>본인 포함 공제대상 가족 수<input type="number" inputMode="numeric" min="1" step="1" value={facts.familyCount ?? ""} onChange={event => edit({ familyCount: event.target.value === "" ? null : Number(event.target.value) })} /></label>
        <label>가족 중 8세 이상 20세 이하 자녀 수<input type="number" inputMode="numeric" min="0" step="1" value={facts.childCount ?? ""} onChange={event => edit({ childCount: event.target.value === "" ? null : Number(event.target.value) })} /></label>
        <label>원천징수 비율<select value={facts.withholdingPercent ?? ""} onChange={event => edit({ withholdingPercent: event.target.value === "" ? null : Number(event.target.value) })}><option value="">확인한 비율 선택</option><option value="80">80%</option><option value="100">100%</option><option value="120">120%</option></select><small>기본은 100%이며 신청으로 변경된 비율은 실제 적용 내용을 확인해 선택합니다.</small></label></>}
    </div><p className="settlement-note">이 창은 거주자의 일반 월 급여와 원천징수 대상 인적용역 사업소득을 계산합니다. 상여·일용·비거주자·보험료·연말정산은 이 계산에 포함하지 않습니다.</p>
      <button type="submit" className="primary-button">세금 계산</button>
    </fieldset></form>
    {deductions.length > 0 && <fieldset disabled={busy} className="settlement-deduction-kinds"><legend>기존 공제 종류 확인</legend><p>공제 이름만으로 세금인지 판단하지 않습니다. 소득세·지방소득세로 고른 항목만 계산한 세액으로 바꾸고, 보험료·기타 공제는 그대로 유지합니다.</p>
      {deductions.map((row, index) => <label key={index}>{row.label} · {formatWon(row.amount)}<select aria-label={`기존 공제 ${index + 1} 종류`} value={draft.deductionKinds[index] ?? ""} onChange={event => classify(index, event.target.value)}><option value="">공제 종류 선택</option>{Object.entries(deductionKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>)}
    </fieldset>}
    {(calculationError || error) && <p role="alert" className="business-error">{calculationError || error}</p>}
    <StaffWithholdingResult result={result} basisGrossWon={basisGrossWon} />
    {result?.status === "ready" && !kindsReady && <p role="status">기존 공제의 종류를 모두 선택하면 계산한 세금을 가져올 수 있습니다.</p>}
    <footer className="settlement-withholding-actions"><p>가져오기는 현재 작성 중인 초안에만 반영합니다. 초안 저장·정산표 확정·송금·신고는 실행하지 않습니다.</p><button type="button" className="primary-button" disabled={busy || !canApply} onClick={() => onApply({ facts: result.facts, basisGrossWon, deductionKinds: draft.deductionKinds })}>현재 초안으로 가져오기</button></footer></>}
  </dialog>;
}
