import { isStoreManagerActor } from "./domain/masterStoreAccess.js";
import { useEffect, useId, useRef, useState } from "react";
import { MoneyField } from "./MoneyField.jsx";
import { formatWon } from "./money.js";
import { normalizeStaffSocialInsuranceFacts } from "./domain/staffSocialInsurance.js";
import { StaffPayrollBasisFields, emptyStaffPayrollBasis, payrollBasisForSave, payrollBasisGrossAmount, staffPayrollBasisText } from "./StaffPayrollBasisFields.jsx";
import "./staffInsuranceProfile.css";

export const STAFF_INSURANCE_LABELS = { pension: "국민연금", health: "건강보험", employment: "고용보험", longTermCare: "장기요양보험" };
const allCodes = [...Object.keys(STAFF_INSURANCE_LABELS), "industrialAccident"];
const assessmentKinds = { ordinary_month: "일반 월 고지", leave: "휴직", acquisition_or_loss: "취득·상실", support_or_reduction: "지원·감면", additional_adjustment: "추가 정산", other_assessed: "그 밖의 확인된 개인 고지" };
const missingLabels = { coverageMonth: "적용 월", applicationType: "일반 근로자 적용 구분", enrollment: "가입 상태", basis: "계산방법", "basis.month": "기준 적용 월", month: "적용 월", amountType: "연금 기준액 종류", amountWon: "연금 결정 기준액", remunerationMonthlyWon: "건강보험 보수월액", ordinary_health_premium_basis: "통상 건강보험 기준", monthlyAverageRemunerationWon: "공단 월평균보수", employeeAmountWon: "개인 고지 직원 부담액", assessmentKind: "고지 종류", individual_employee_assessment: "예외에 대한 개인 고지액", matching_assessment_month: "이번 월 개인 고지액", matching_basis_month: "이번 월 기준", regularRemunerationWon: "이번 정기 지급 보수", irregularRemunerationWon: "직전 정기 지급 이후 부정기 보수", irregular_remuneration_scope: "부정기 보수 범위", paidOn: "이번 지급일", previousRegularPaidOn: "직전 정기 지급일", matching_regular_payment_month: "지급일과 적용 월" };
const methodLabels = { ordinary_month: "확인한 통상 기준", assessed_employee_amount: "특정 월 개인 고지액", payment_remuneration: "실제 지급일의 지급 보수", monthly_average_notice: "공단 월평균보수", exception: "개인 고지 확인이 필요한 예외", unknown: "계산방법 미정" };
const money = value => value == null ? "미확인" : formatWon(value);
const within = (period, month) => period.fromMonth <= month && (!period.throughMonth || month <= period.throughMonth);
const nextMonth = month => { const [year, number] = month.split("-").map(Number); return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`; };
const periodText = period => !period.fromMonth ? "시작월 미입력" : period.throughMonth ? `${period.fromMonth} ~ ${period.throughMonth}` : `${period.fromMonth}부터 변경 전까지`;

export function insuranceProfileDraft(profile, coverageMonth) {
  const facts = structuredClone(profile.facts);
  delete facts.coverageMonth;
  if (profile.status === "not_configured") facts.longTermCare.basis = { type: "ordinary_month", month: coverageMonth };
  const period = profile.effectivePeriods.find(row => within(row, coverageMonth));
  return { expectedRevision: profile.revision, effective: { fromMonth: coverageMonth, throughMonth: period?.throughMonth ?? null },
    defaultFixedPayWon: profile.defaultFixedPayWon, payrollBasis: structuredClone(profile.payrollBasis ?? emptyStaffPayrollBasis(profile.defaultFixedPayWon)), facts };
}

export function insuranceDraftAfterReload(previous, profile, coverageMonth, dirty) {
  if (!previous || dirty || previous.expectedRevision === profile.revision) return previous;
  return insuranceProfileDraft(profile, coverageMonth);
}

export function insuranceProfileSaveFacts(facts) {
  const result = { applicationType: facts.applicationType };
  for (const code of allCodes) {
    result[code] = structuredClone(facts[code]);
    if (result[code].basis.type === "ordinary_month" || code === "employment" && result[code].basis.type === "monthly_average_notice") delete result[code].basis.month;
  }
  return result;
}

export function reuseStaffFixedPayDefault(terms, profile) {
  if (terms.fixedPay != null || profile?.status !== "available" || profile.settlementFixedPayDefaultWon == null) return terms;
  return { ...terms, fixedPay: profile.settlementFixedPayDefaultWon };
}

export function insuranceBasisAmount(code, insurance) {
  const basis = insurance.basis;
  if (basis.type === "assessed_employee_amount") return basis.employeeAmountWon;
  if (code === "pension") return basis.amountWon;
  if (code === "health") return basis.remunerationMonthlyWon;
  if (basis.type === "monthly_average_notice") return basis.monthlyAverageRemunerationWon;
  if (basis.type === "payment_remuneration") return basis.regularRemunerationWon;
  return null;
}

export function insuranceItemStatus(code, facts) {
  const item = facts[code], basis = item.basis;
  if (item.enrollment === "not_applicable") return "대상 아님 입력";
  if (item.enrollment === "unknown") return "가입 미확인";
  if (basis.type === "unknown") return "계산방법 미정";
  if (basis.type === "exception") return "개인 고지 확인 필요";
  if (code === "longTermCare" && basis.type === "ordinary_month") return facts.health.enrollment === "enrolled"
    && facts.health.basis.type === "ordinary_month" && facts.health.basis.remunerationMonthlyWon != null ? "건강 기준 연결" : "건강 기준 미확인";
  if (insuranceBasisAmount(code, item) == null) return "기준액 미확인";
  if (code === "pension" && basis.type === "ordinary_month" && !basis.amountType) return "기준액 종류 미확인";
  if (basis.type === "assessed_employee_amount" && (!basis.month || !basis.assessmentKind)) return "고지 정보 미확인";
  if (basis.type === "payment_remuneration" && (!basis.paidOn || basis.irregularRemunerationWon == null || basis.irregularScope !== "complete_since_previous_regular_payment"
    || basis.irregularRemunerationWon > 0 && !basis.previousRegularPaidOn)) return "지급 정보 미확인";
  return "입력한 기준";
}

function methodOptions(code) {
  return code === "employment" ? [["payment_remuneration", "실제 지급일의 지급 보수"], ["monthly_average_notice", "공단 월평균보수"], ["assessed_employee_amount", "특정 월 개인 고지액"], ["exception", "휴직·감면 등 예외 확인 필요"]]
    : [["ordinary_month", code === "pension" ? "확인한 기준소득월액·결정 소득월액" : code === "health" ? "확인한 보수월액" : "건강보험 기준에서 자동 계산"], ["assessed_employee_amount", "특정 월 개인 고지액"], ["exception", "휴직·감면 등 예외 확인 필요"]];
}

function newBasis(code, type, month) {
  return normalizeStaffSocialInsuranceFacts({ coverageMonth: month, [code]: { basis: { type, month } } })[code].basis;
}

export function StaffInsuranceProfileEditor({ draft, coverageMonth, currentPayWon, detail, busy, onChange, onDetail }) {
  const detailHeading = useRef(null), previousDetail = useRef(null), itemButtons = useRef({});
  const [insuranceExpanded, setInsuranceExpanded] = useState(false);
  useEffect(() => {
    if (detail) detailHeading.current?.focus();
    else if (previousDetail.current) itemButtons.current[previousDetail.current]?.focus();
    previousDetail.current = detail;
  }, [detail]);
  const setInsurance = (code, next) => onChange({ ...draft, facts: { ...draft.facts, [code]: next } });
  const item = detail ? draft.facts[detail] : null, basis = item?.basis;
  const updateBasis = patch => setInsurance(detail, { ...item, basis: { ...basis, ...patch } });
  const grossAmount = payrollBasisGrossAmount(draft);
  const amountField = basis?.type === "assessed_employee_amount" ? "employeeAmountWon" : basis?.type === "payment_remuneration" ? "regularRemunerationWon"
    : basis?.type === "monthly_average_notice" ? "monthlyAverageRemunerationWon" : detail === "pension" ? "amountWon" : "remunerationMonthlyWon";
  return <fieldset disabled={busy} className="insurance-profile-editor">
    {!detail ? <>
      <StaffPayrollBasisFields value={draft.payrollBasis} effective={draft.effective} currentPayWon={currentPayWon} busy={busy}
        onChange={payrollBasis => onChange({ ...draft, payrollBasis })} onEffectiveChange={effective => onChange({ ...draft, effective })} />
      <section className="staff-payroll-section staff-payroll-insurance"><h3><span aria-hidden="true">4</span>보험 기준 이어 쓰기</h3><details open={insuranceExpanded} onToggle={event => setInsuranceExpanded(event.currentTarget.open)}><summary>저장된 보험 기준 확인·필요 항목 수정</summary>
        <label>직원 적용 구분<select value={draft.facts.applicationType ?? ""} onChange={event => onChange({ ...draft, facts: { ...draft.facts, applicationType: event.target.value || null } })}><option value="">미확인</option><option value="general_employee_workplace">일반 근로자 사업장 적용</option></select><small>적용 구분과 각 보험의 가입 상태는 별도로 선택합니다.</small></label>
      <div className="insurance-profile-list">{Object.entries(STAFF_INSURANCE_LABELS).map(([code, label]) => {
        const insurance = draft.facts[code], status = insuranceItemStatus(code, draft.facts);
        return <button ref={node => { itemButtons.current[code] = node; }} type="button" className="insurance-profile-row" key={code} disabled={busy} onClick={() => { setInsuranceExpanded(true); onDetail(code); }}>
          <span className="insurance-profile-row-title"><strong>{label}</strong><span className="insurance-profile-status">{status}</span></span>
          <span className="insurance-profile-row-info">{insurance.enrollment === "enrolled" ? code === "longTermCare" && insurance.basis.type === "ordinary_month" ? "가입 중 · 통상 적용" : "가입 중" : insurance.enrollment === "not_applicable" ? "적용 대상 아님" : "가입 정보를 입력해주세요."}<span>{methodLabels[insurance.basis.type]}</span></span>
          <span className="insurance-profile-row-right"><strong>{insurance.enrollment === "not_applicable" ? "대상 아님" : status === "건강 기준 연결" ? "건강 기준 연결" : money(insuranceBasisAmount(code, insurance))}</strong><span>항목 설정 →</span></span>
        </button>;
      })}</div></details></section>
    </> : <section className="insurance-profile-detail"><header><h3 ref={detailHeading} tabIndex={-1}>{STAFF_INSURANCE_LABELS[detail]} 기준</h3><button type="button" className="secondary-button" onClick={() => onDetail(null)}>보험 목록으로 돌아가기</button></header>
      <div className="insurance-profile-detail-card"><p className="insurance-profile-source">확인한 세전 정기급여 {money(grossAmount)} · 적용 {periodText(draft.effective)}</p>
        <label>가입 상태<select value={item.enrollment} onChange={event => setInsurance(detail, { enrollment: event.target.value, basis: event.target.value === "not_applicable" ? { type: "unknown" } : basis })}><option value="unknown">미확인</option><option value="enrolled">가입 중</option><option value="not_applicable">적용 대상 아님</option></select></label>
        {item.enrollment !== "not_applicable" && <><label>계산방법<select value={basis.type} onChange={event => setInsurance(detail, { ...item, basis: newBasis(detail, event.target.value, coverageMonth) })}><option value="unknown">계산방법 선택</option>{methodOptions(detail).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          {basis.type === "ordinary_month" && detail === "longTermCare" ? <p className="insurance-profile-source">{draft.facts.health.enrollment === "enrolled" && draft.facts.health.basis.type === "ordinary_month" && draft.facts.health.basis.remunerationMonthlyWon != null ? `함께 쓰는 건강보험 보수월액 ${money(draft.facts.health.basis.remunerationMonthlyWon)}` : "건강보험 항목에서 가입 정보와 보수월액을 입력해주세요."}</p>
            : !["unknown", "exception"].includes(basis.type) && <>
              {detail === "pension" && basis.type === "ordinary_month" && <label>확인한 연금 기준액 종류<select value={basis.amountType ?? ""} onChange={event => updateBasis({ amountType: event.target.value || null })}><option value="">기준액 종류 선택</option><option value="decided_standard_monthly_income">기준소득월액</option><option value="decided_monthly_income">결정 소득월액</option></select></label>}
              <MoneyField label={basis.type === "assessed_employee_amount" ? "고지된 직원 개인 부담액" : basis.type === "payment_remuneration" ? "이번 정기 지급 보수" : basis.type === "monthly_average_notice" ? "공단 결정 월평균보수" : detail === "pension" ? "확인한 연금 결정 기준액" : "확인한 건강보험 보수월액"} value={basis[amountField]} disabled={busy} onChange={amount => updateBasis({ [amountField]: amount })} />
              {basis.type !== "assessed_employee_amount" && <div className="insurance-profile-import"><button type="button" className="secondary-button" disabled={busy || grossAmount == null} onClick={() => updateBasis({ [amountField]: grossAmount })}>정기급여 금액 가져오기</button><p>{basis.type === "payment_remuneration" ? "이번 실제 지급 보수가 확인한 세전 정기급여와 같을 때 사용하세요." : "확인한 공단 결정 기준액이 세전 정기급여와 같을 때 사용하세요."} 실수령 약정액은 가져오지 않습니다.</p></div>}
            </>}
          {basis.type === "assessed_employee_amount" && <div className="settlement-fields"><label>이 개인 고지액의 적용월<input type="month" value={basis.month ?? ""} onChange={event => updateBasis({ month: event.target.value || null })} /></label><label>개인 고지 종류<select value={basis.assessmentKind ?? ""} onChange={event => updateBasis({ assessmentKind: event.target.value || null })}><option value="">고지 종류 선택</option>{Object.entries(assessmentKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>}
          {basis.type === "exception" && <div className="settlement-fields"><label>예외 적용월<input type="month" value={basis.month ?? ""} onChange={event => updateBasis({ month: event.target.value || null })} /></label><label>확인할 예외 종류<select value={basis.exceptionKind ?? ""} onChange={event => updateBasis({ exceptionKind: event.target.value || null })}><option value="">예외 종류 선택</option>{Object.entries(assessmentKinds).filter(([key]) => key !== "ordinary_month").map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>}
          {basis.type === "payment_remuneration" && <><p className="settlement-note">지급 보수 적용월 {coverageMonth} · 지급일은 이 월에 속해야 합니다.</p><div className="settlement-fields">
            <label>이번 정기 지급일<input type="date" value={basis.paidOn ?? ""} onChange={event => updateBasis({ paidOn: event.target.value || null, month: coverageMonth })} /></label>
            <MoneyField label="직전 정기 지급 이후 부정기 보수" value={basis.irregularRemunerationWon} disabled={busy} onChange={irregularRemunerationWon => updateBasis({ irregularRemunerationWon })} note="해당 범위에 없음을 확인한 경우에만 0원을 입력합니다." />
            <label>부정기 보수 범위<select value={basis.irregularScope ?? "unknown"} onChange={event => updateBasis({ irregularScope: event.target.value })}><option value="unknown">범위 미확인</option><option value="complete_since_previous_regular_payment">직전 정기 지급 이후의 부정기 보수를 모두 포함</option></select></label>
            {(basis.irregularRemunerationWon > 0 || basis.previousRegularPaidOn) && <label>직전 정기 지급일<input type="date" value={basis.previousRegularPaidOn ?? ""} onChange={event => updateBasis({ previousRegularPaidOn: event.target.value || null })} /></label>}
          </div></>}
          <p className="insurance-profile-method-note">{basis.type === "assessed_employee_amount" ? "개인 고지액은 지정한 월에만 사용합니다." : basis.type === "payment_remuneration" ? "다음 달에는 새 지급일과 실제 보수·범위를 입력합니다." : basis.type === "exception" ? "이 예외는 개인 고지액을 확인하기 전까지 계산을 완료하지 않습니다." : basis.type === "ordinary_month" && detail === "longTermCare" ? "가입·통상 적용 시 건강보험 기준으로 함께 계산합니다." : ["ordinary_month", "monthly_average_notice"].includes(basis.type) ? "유효한 적용기간 안에서 다음 달에도 사용합니다. 결정 기준액이 바뀌면 수정합니다." : "사용할 계산방법을 선택해주세요."}</p>
        </>}
        <p role="status" className="insurance-profile-detail-status">{insuranceItemStatus(detail, draft.facts)}</p>
      </div>
    </section>}
  </fieldset>;
}

export const isStaffEmploymentPaymentEstimate = row => row?.status === "ready" && row.method === "payment_remuneration_employee_calculation"
  && row.rule?.id === "kr-employment-employee-2026-r3";

export function StaffInsuranceCalculationResult({ prepared, onImport, importDisabled = false, historical = false }) {
  if (!prepared) return null;
  const { result } = prepared;
  return <section className="insurance-profile-result" aria-label="보험 계산 결과"><h3>{prepared.coverageMonth} 보험 계산 결과</h3>
    <p className="insurance-profile-source">{historical ? `가져올 당시 직원 기준 ${prepared.profileRevision}차 · 보관한 계산 결과` : prepared.profileId ? `저장된 ${prepared.profileRevision}차 기준 · ${staffPayrollBasisText(prepared.payrollBasis, prepared.defaultFixedPayWon)}` : "이 월에 적용되는 저장 기준이 없습니다. 이전 금액을 자동 적용하지 않습니다."}</p>
    {Object.entries({ ...STAFF_INSURANCE_LABELS, industrialAccident: "산재보험" }).map(([code, label]) => {
      const row = result.insurances[code];
      const status = row.status === "not_applicable" ? "입력한 적용 대상 아님" : row.status === "pending" ? "확인 필요" : code === "industrialAccident" ? "일반 근로자 직원 부담 없음" : row.method === "assessed_employee_amount" ? "확인한 개인 고지액" : isStaffEmploymentPaymentEstimate(row) ? "이번 지급 기준 예정액" : row.method === "monthly_average_notice_employee_calculation" && row.rule.id === "kr-employment-employee-2026-r2" ? "월 기준 모의·예정액" : "계산한 직원 부담액";
      const missing = row.missing.map(key => missingLabels[key] ?? "해당 항목의 계산 정보");
      const rules = row.unconfirmedRules.map(key => key === "coverage_month_outside_confirmed_2026_rules" ? "해당 연도의 적용 규칙 확인" : "직원 개인 부담액의 끝수 기준 확인");
      return <div className="insurance-profile-result-row" key={code}><strong>{label}</strong><span>{status}{missing.length + rules.length > 0 && <small>{[...missing, ...rules].join(" · ")}</small>}{code === "industrialAccident" && row.status === "ready" && <small>가입 여부를 계산으로 판정하지 않습니다.</small>}</span><strong>{row.status === "pending" ? "미확인" : row.status === "not_applicable" ? "대상 아님" : money(row.employeeAmountWon)}</strong></div>;
    })}
    <p className="insurance-profile-total">{isStaffEmploymentPaymentEstimate(result.insurances.employment) ? "전체 직원 부담 예정액" : "전체 직원 부담액"} <strong>{result.employeeTotalWon == null ? "확인 필요" : money(result.employeeTotalWon)}</strong></p>
    <p className="settlement-note">계산 결과 보기입니다. 정산 공제·실제 지급·신고·납부에 자동 반영하지 않습니다.</p>
    <details><summary>적용 기준·공식 근거 보기</summary>{Object.entries({ ...STAFF_INSURANCE_LABELS, industrialAccident: "산재보험" }).map(([code, label]) => {
      const row = result.insurances[code];
      return <section key={code}><h4>{label}</h4><p>규칙 적용 {row.rule.effectiveFromMonth} ~ {row.rule.effectiveThroughMonth} · 공식 근거 확인 {row.rule.verifiedOn}</p>
        {code !== "industrialAccident" && <p>{methodLabels[result.facts[code].basis.type]} · 기준 금액 {code === "longTermCare" && result.facts[code].basis.type === "ordinary_month" ? "건강 기준 연결" : money(insuranceBasisAmount(code, result.facts[code]))}</p>}
        {isStaffEmploymentPaymentEstimate(row) && <p>확인한 정기·부정기 보수 합계에 직원분 0.9%를 적용하고 10원 미만을 제외한 예정액입니다. 실제 공제액은 지급 기록에서 확인하며 모든 실제 공제에 같은 끝수 처리가 의무라고 뜻하지 않습니다.</p>}
        <ul>{Object.values(row.rule.sources).map((url, index) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{label} 공식 근거 {index + 1}</a></li>)}</ul></section>;
    })}</details>
    {onImport && <div className="business-actions"><button type="button" className="primary-button" disabled={importDisabled} onClick={onImport}>정산표에 가져오기</button></div>}
  </section>;
}

export function StaffInsuranceProfileDialog({ staffName, coverageMonth, currentPayWon, loaded, draft, detail, reviewMonth, prepared, busy, loading, fresh, dirty, error, message,
  onClose, onRefresh, onChange, onDetail, onSave, onReviewMonth, onCalculate, onImport }) {
  const dialog = useRef(null), title = useRef(null), titleId = useId();
  useEffect(() => { const node = dialog.current; node.showModal(); title.current?.focus(); return () => node.close(); }, []);
  const stale = !!draft && !!loaded && draft.expectedRevision !== loaded.revision;
  return <dialog ref={dialog} className="insurance-profile-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className="insurance-profile-heading"><div><p>{staffName} · 현재 정산 {coverageMonth} · 고정급·고정보수 {money(currentPayWon)}</p><h2 ref={title} tabIndex={-1} id={titleId}>급여·보험 기준 설정</h2><p>계약·금액·세금 기준을 한 번 보관하고, 필요한 보험만 이어 설정합니다.</p></div><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>입력 유지하고 돌아가기</button></header>
    {loading && <p role="status">저장된 직원 기준을 불러오는 중입니다.</p>}
    {error && <p className="business-error" role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {(!fresh || stale || error) && !loading && <button type="button" className="secondary-button" disabled={busy} onClick={onRefresh}>입력 유지 · 최신 기준 대조</button>}
    {stale && <p role="alert">다른 창에서 보험 기준이 바뀌어 지금 입력으로 저장할 수 없습니다. 입력을 유지하고 돌아간 뒤 ‘저장하지 않은 기준 입력 비우기’를 누르고 다시 열면 최신 기준으로 시작합니다.</p>}
    {draft && <StaffInsuranceProfileEditor draft={draft} coverageMonth={coverageMonth} currentPayWon={currentPayWon} detail={detail} busy={busy || loading} onChange={onChange} onDetail={onDetail} />}
    <footer className="insurance-profile-actions"><p>{dirty ? "입력 중입니다. 저장하면 적용 기간 안에서 이어 쓸 수 있습니다." : "미확인인 항목은 확인 필요로 남깁니다. 금액을 가져오거나 저장해도 가입·실제 공제가 자동 확정되지 않습니다."}</p><div><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>입력 유지하고 돌아가기</button><button type="button" className="primary-button" disabled={busy || loading || !fresh || stale || !draft} onClick={onSave}>기준 저장</button></div></footer>
    {loaded && <section className="insurance-profile-review"><header><h3>저장한 기준으로 확인</h3><label>확인할 월<input type="month" value={reviewMonth} disabled={busy || dirty} onChange={event => onReviewMonth(event.target.value)} /></label><button type="button" className="secondary-button" disabled={busy || dirty || !reviewMonth || !fresh} onClick={onCalculate}>보험 계산 결과 보기</button></header><p className="settlement-note">다음 달의 유효 기준과 계산을 확인할 수 있습니다. 특정 월의 개인 고지액·지급일·실제 보수는 다음 달에 복사하지 않습니다.</p><StaffInsuranceCalculationResult prepared={prepared} onImport={onImport} importDisabled={busy || loading || dirty || stale || !fresh} /></section>}
    {loaded?.records.length > 0 && <details className="insurance-profile-history"><summary>저장된 기준 이력 보기</summary>{[...loaded.records].reverse().map(row => <p key={row.id}>{row.revision}차 · {row.effectivePeriods.map(periodText).join(" / ")} · {staffPayrollBasisText(row.payrollBasis, row.defaultFixedPayWon)} · {new Date(row.recordedAt).toLocaleString("ko-KR")}</p>)}</details>}
  </dialog>;
}

export function StaffInsuranceProfilePanel({ api, actor, staffId, staffName, coverageMonth, currentPayWon, disabled = false, onGuardChange, onOpenResults, onRequestApply, onProfileLoaded }) {
  const apiRef = useRef(api); apiRef.current = api;
  const [loaded, setLoaded] = useState(null), [draft, setDraft] = useState(null), [open, setOpen] = useState(false), [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [fresh, setFresh] = useState(false), [dirty, setDirty] = useState(false);
  const [reviewMonth, setReviewMonth] = useState(() => nextMonth(coverageMonth)), [prepared, setPrepared] = useState(null), [error, setError] = useState(""), [message, setMessage] = useState("");
  const generation = useRef(0), loadSequence = useRef(0), operation = useRef(false), draftRef = useRef(draft), dirtyRef = useRef(dirty), intent = useRef(crypto.randomUUID()), opener = useRef(null), restoreFocus = useRef(false);
  draftRef.current = draft; dirtyRef.current = dirty;
  const canUse = actor?.authenticated && isStoreManagerActor(actor), guard = open || dirty || busy;
  async function refresh() {
    const token = generation.current, sequence = ++loadSequence.current; setLoading(true); setFresh(false); setError("");
    onProfileLoaded?.(null);
    try {
      const next = await apiRef.current.load({ staffId, coverageMonth });
      if (token !== generation.current || sequence !== loadSequence.current) return null;
      if (next.staffId !== staffId || next.storeId !== actor.storeId || next.coverageMonth !== coverageMonth) throw new Error("선택한 직원·월의 보험 기준인지 확인하지 못했습니다.");
      setLoaded(next); setFresh(true); onProfileLoaded?.(next);
      const updated = insuranceDraftAfterReload(draftRef.current, next, coverageMonth, dirtyRef.current);
      if (updated !== draftRef.current) { draftRef.current = updated; setDraft(updated); intent.current = crypto.randomUUID(); }
      return next;
    } catch (e) { if (token === generation.current && sequence === loadSequence.current) setError(e.message); return null; }
    finally { if (token === generation.current && sequence === loadSequence.current) setLoading(false); }
  }
  useEffect(() => {
    if (canUse) refresh();
    const changed = () => { setPrepared(null); if (canUse && !operation.current) refresh(); };
    const identityChanged = () => { generation.current++; loadSequence.current++; setOpen(false); setPrepared(null); setLoaded(null); setFresh(false); setLoading(false); setBusy(false); setError("로그인 연결이 바뀌었습니다. 입력은 유지했으며 최신 기준을 다시 대조합니다."); };
    window.addEventListener("bc-business-updated", changed); window.addEventListener("bc-business-identity-changed", identityChanged);
    return () => { generation.current++; loadSequence.current++; window.removeEventListener("bc-business-updated", changed); window.removeEventListener("bc-business-identity-changed", identityChanged); };
  }, []);
  useEffect(() => { onGuardChange?.(guard); return () => onGuardChange?.(false); }, [guard, onGuardChange]);
  useEffect(() => { if (open) restoreFocus.current = true; else if (!busy && restoreFocus.current) { restoreFocus.current = false; opener.current?.focus({ preventScroll: true }); } }, [open, busy]);
  useEffect(() => { if (!guard) return; const leave = event => { event.preventDefault(); event.returnValue = ""; }; window.addEventListener("beforeunload", leave); return () => window.removeEventListener("beforeunload", leave); }, [guard]);
  async function openProfile() {
    setOpen(true); setDetail(null); setMessage(""); setPrepared(null);
    const next = await refresh();
    if (next && !dirtyRef.current) { const updated = insuranceProfileDraft(next, coverageMonth); draftRef.current = updated; setDraft(updated); intent.current = crypto.randomUUID(); }
  }
  function edit(next) { draftRef.current = next; dirtyRef.current = true; setDraft(next); setDirty(true); intent.current = crypto.randomUUID(); setPrepared(null); setError(""); setMessage(""); }
  async function calculate(month, token = generation.current) {
    const issued = await apiRef.current.prepare({ staffId, coverageMonth: month });
    if (token !== generation.current) return;
    const current = await apiRef.current.assertCurrent(issued);
    if (token === generation.current) setPrepared(current);
  }
  async function work(action) {
    if (operation.current || !fresh || loading) return;
    operation.current = true; setBusy(true); setError(""); setMessage(""); setPrepared(null); const token = generation.current;
    try {
      if (action === "save") {
        if (!draft || draft.expectedRevision !== loaded.revision) throw new Error("최신 기준을 대조한 뒤 저장해주세요.");
        const row = await apiRef.current.save({ intentId: intent.current, staffId, expectedRevision: draft.expectedRevision, effective: draft.effective,
          facts: insuranceProfileSaveFacts(draft.facts), defaultFixedPayWon: draft.defaultFixedPayWon, payrollBasis: payrollBasisForSave(draft.payrollBasis) });
        if (token !== generation.current) return;
        const savedDraft = { ...draftRef.current, expectedRevision: row.revision, payrollBasis: structuredClone(row.payrollBasis ?? draft.payrollBasis) };
        draftRef.current = savedDraft; dirtyRef.current = false; setDraft(savedDraft); setDirty(false); intent.current = crypto.randomUUID();
        setMessage("직원 급여·보험 기준을 저장했습니다. 작성 중인 정산 금액과 공제·실제 지급 기록은 바꾸지 않았습니다.");
        const refreshed = await refresh();
        if (!refreshed || token !== generation.current) return;
      } else if (dirtyRef.current) throw new Error("입력한 기준을 저장한 뒤 계산 결과를 확인해주세요.");
      await calculate(reviewMonth, token);
    } catch (e) { if (token === generation.current) { setError(e.message); if (["INSURANCE_PROFILE_STALE", "INSURANCE_PROFILE_CLEANED", "INSURANCE_PROFILE_SESSION_CHANGED", "INSURANCE_PROFILE_REPREPARE_REQUIRED"].includes(e.code)) setFresh(false); } }
    finally { operation.current = false; if (token === generation.current) setBusy(false); }
  }
  if (!canUse) return null;
  return <section className="insurance-profile-entry" aria-label="급여·보험 기준"><header><div><h3>급여·보험 기준</h3><p>{loaded?.status === "available" ? `저장된 ${loaded.profileRevision}차 기준 · ${staffPayrollBasisText(loaded.payrollBasis, loaded.defaultFixedPayWon)}` : loading ? "직원 기준 확인 중" : "한 번 입력한 유효 기준을 다음 달에도 이어 씁니다."}</p></div><div className="business-actions"><button ref={opener} type="button" className="secondary-button" aria-haspopup="dialog" aria-expanded={open} disabled={disabled || busy} onClick={openProfile}>{loaded?.status === "available" ? "급여·보험 기준 열기" : "처음 기준 설정"}</button>{onOpenResults && <button type="button" className="primary-button" aria-haspopup="dialog" disabled={disabled || busy || dirty} onClick={event => onOpenResults(event.currentTarget)}>보험 계산 결과 보기</button>}</div></header>
    {loaded?.status === "available" && <p className="settlement-note">{loaded.effectivePeriods.map(periodText).join(" / ")}</p>}
    {!open && error && <p role="alert" className="business-error">{error}</p>}
    {!open && dirty && <div className="business-actions"><p>저장하지 않은 기준 입력을 유지하고 있습니다.</p><button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => { draftRef.current = null; dirtyRef.current = false; setDraft(null); setDirty(false); setError(""); intent.current = crypto.randomUUID(); }}>저장하지 않은 기준 입력 비우기</button></div>}
    {open && <StaffInsuranceProfileDialog staffName={staffName} coverageMonth={coverageMonth} currentPayWon={currentPayWon} loaded={loaded} draft={draft} detail={detail} reviewMonth={reviewMonth} prepared={prepared} busy={busy} loading={loading} fresh={fresh} dirty={dirty} error={error} message={message}
      onClose={() => setOpen(false)} onRefresh={refresh} onChange={edit} onDetail={setDetail} onSave={() => work("save")} onReviewMonth={month => { setReviewMonth(month); setPrepared(null); }} onCalculate={() => work("calculate")}
      onImport={onRequestApply ? () => { setOpen(false); onRequestApply(prepared, opener.current); } : undefined} />}
  </section>;
}
