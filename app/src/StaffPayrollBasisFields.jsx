import { MoneyField } from "./MoneyField.jsx";
import { formatWon } from "./money.js";
import "./staffPayrollBasis.css";

const relationships = { unknown: "확인 중", employee: "근로계약", independent_contractor: "독립 프리랜서·위탁 계약" };
const agreements = { unknown: "확인 중", gross: "세전 금액 약정", net: "실수령 금액 약정 · 네트제" };
const netScopes = { unknown: "목표 범위 확인 중", regular: "정기 월급 기준 · 성과수당 별도", whole_month: "월 전체 기준 · 성과수당 포함" };
const incomes = { resident_monthly_salary: "근로소득 · 거주자 일반 월 급여", resident_personal_service: "거주자 인적용역 사업소득 · 원천징수 대상" };
const money = value => value == null ? "미확인" : formatWon(value);

export function emptyStaffPayrollBasis(amountWon = null) {
  return { relationship: "unknown", contractPeriod: { type: "unknown", from: null, through: null },
    workingTime: { type: "unknown", weeklyHours: null }, amountAgreement: { type: "unknown", amountWon },
    withholding: { incomeType: null, familyCount: null, childCount: null, withholdingPercent: null } };
}

export function payrollBasisForSave(value) {
  return { relationship: value.relationship,
    contractPeriod: { type: value.contractPeriod.type, from: value.contractPeriod.from, through: value.contractPeriod.type === "indefinite" ? null : value.contractPeriod.through },
    workingTime: { type: value.workingTime.type, weeklyHours: value.workingTime.weeklyHours },
    amountAgreement: { type: value.amountAgreement.type, amountWon: value.amountAgreement.amountWon,
      ...(value.amountAgreement.type === "net" ? { netTargetScope: value.amountAgreement.netTargetScope ?? "unknown" } : {}) },
    withholding: { incomeType: value.withholding.incomeType,
      familyCount: value.withholding.incomeType === "resident_monthly_salary" ? value.withholding.familyCount : null,
      childCount: value.withholding.incomeType === "resident_monthly_salary" ? value.withholding.childCount : null,
      withholdingPercent: value.withholding.incomeType === "resident_monthly_salary" ? value.withholding.withholdingPercent : null } };
}

export function payrollBasisGrossAmount(draft) {
  return draft.payrollBasis ? draft.payrollBasis.amountAgreement.type === "gross" ? draft.payrollBasis.amountAgreement.amountWon : null : draft.defaultFixedPayWon;
}

export function staffPayrollBasisText(basis, legacyFixedPayWon = null) {
  if (!basis) return `기존 고정급 숫자 ${money(legacyFixedPayWon)} · 계약·약정 기준 확인 중`;
  const scope = basis.amountAgreement.type === "net" ? ` · ${netScopes[basis.amountAgreement.netTargetScope ?? "unknown"]}` : "";
  return `${relationships[basis.relationship]} · ${agreements[basis.amountAgreement.type]} ${money(basis.amountAgreement.amountWon)}${scope} · 소득 구분 ${incomes[basis.withholding.incomeType] ?? "확인 중"}`;
}

export function StaffPayrollBasisFields({ value, effective, currentPayWon, busy, onChange, onEffectiveChange }) {
  const change = (key, patch) => onChange({ ...value, [key]: { ...value[key], ...patch } });
  const agreement = value.amountAgreement, salary = value.withholding.incomeType === "resident_monthly_salary";
  return <div className="staff-payroll-basis">
    <section className="staff-payroll-section"><h3><span aria-hidden="true">1</span>계약·근무 조건</h3>
      <label>계약관계<select value={value.relationship} disabled={busy} onChange={event => onChange({ ...value, relationship: event.target.value })}>{Object.entries(relationships).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      {value.relationship === "employee" && <>
        <div className="staff-payroll-fields"><label>계약기간<select value={value.contractPeriod.type} disabled={busy} onChange={event => change("contractPeriod", { type: event.target.value })}><option value="unknown">확인 중</option><option value="indefinite">기간을 정하지 않음</option><option value="fixed">기간을 정함</option></select></label>
          <label>근무시간 형태<select value={value.workingTime.type} disabled={busy} onChange={event => change("workingTime", { type: event.target.value })}><option value="unknown">확인 중</option><option value="regular">통상 근무시간</option><option value="part_time">단시간 근무</option></select></label></div>
        {value.contractPeriod.type === "fixed" && <div className="staff-payroll-fields"><label>계약 시작일<input type="date" value={value.contractPeriod.from ?? ""} disabled={busy} onChange={event => change("contractPeriod", { from: event.target.value || null })} /></label><label>계약 끝일<input type="date" value={value.contractPeriod.through ?? ""} disabled={busy} onChange={event => change("contractPeriod", { through: event.target.value || null })} /></label></div>}
        {value.workingTime.type === "part_time" && <label>주에 정한 근무시간<input type="number" inputMode="decimal" min="0" max="168" step="any" value={value.workingTime.weeklyHours ?? ""} disabled={busy} onChange={event => change("workingTime", { weeklyHours: event.target.value === "" ? null : Number(event.target.value) })} /><small>시간 · 계약기간과 근무시간은 각각 선택합니다.</small></label>}
      </>}
    </section>
    <section className="staff-payroll-section"><header><h3><span aria-hidden="true">2</span>정기 급여의 금액 기준</h3><button type="button" className="secondary-button" disabled={busy || currentPayWon == null} onClick={() => change("amountAgreement", { amountWon: currentPayWon })}>정산 금액 불러오기</button></header>
      <div className="staff-payroll-fields"><label>약정 기준<select value={agreement.type} disabled={busy} onChange={event => change("amountAgreement", { type: event.target.value })}>{Object.entries(agreements).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <MoneyField label={agreement.type === "net" ? "월급 실수령 목표" : agreement.type === "gross" ? "월급 세전 약정액" : "정기 급여 약정액"} value={agreement.amountWon} disabled={busy} onChange={amountWon => change("amountAgreement", { amountWon })} /></div>
      {agreement.type === "net" && <fieldset className="staff-payroll-net-scope" disabled={busy}><legend>월급 실수령 목표에 포함할 범위</legend>
        <div className="staff-payroll-net-scope-options">
          <label><input type="radio" name="staff-payroll-net-target-scope" value="regular" checked={agreement.netTargetScope === "regular"} onChange={() => change("amountAgreement", { netTargetScope: "regular" })} /><span><strong>A · 정기 월급 기준</strong><small>정기 급여의 실수령 목표를 맞추고 성과수당은 별도로 더합니다.</small></span></label>
          <label><input type="radio" name="staff-payroll-net-target-scope" value="whole_month" checked={agreement.netTargetScope === "whole_month"} onChange={() => change("amountAgreement", { netTargetScope: "whole_month" })} /><span><strong>B · 월 전체 기준</strong><small>성과수당까지 포함한 이번 달 급여로 하나의 실수령 목표를 맞춥니다.</small></span></label>
          <label className="staff-payroll-net-scope-unknown"><input type="radio" name="staff-payroll-net-target-scope" value="unknown" checked={!agreement.netTargetScope || agreement.netTargetScope === "unknown"} onChange={() => change("amountAgreement", { netTargetScope: "unknown" })} /><span>확인 중 · 목표 범위를 아직 정하지 않음</span></label>
        </div>
        <p className="settlement-note">직원별 약정에 맞춰 처음 정한 범위를 적용 기간 안에서 다음 달에도 이어 씁니다. 확인 중인 범위로는 월급 실수령 계산을 진행하지 않습니다. 추가 상여 목표는 두 범위 모두 별도로 유지합니다.</p>
      </fieldset>}
      <p className="settlement-note">{agreement.type === "net" ? "매달 받기로 한 월급 목표입니다. 추가 상여 목표와 구분하며 세전 고정급이나 보험 계산용 보수로 복사하지 않습니다." : agreement.type === "gross" ? "공제 전 정기 급여 약정액입니다. 저장한 세전 약정액은 새 정산의 기본값으로 이어 쓸 수 있습니다." : "기존 고정급 숫자가 있으면 참고값으로 표시합니다. 세전·실수령 기준은 확인한 내용으로 선택합니다."} 정산 금액 불러오기는 숫자만 가져옵니다.</p>
      <div className="staff-payroll-fields"><label>기준 적용 시작월<input type="month" value={effective.fromMonth ?? ""} disabled={busy} onChange={event => onEffectiveChange({ ...effective, fromMonth: event.target.value || null })} /></label><label>끝월 · 정해진 경우<input type="month" value={effective.throughMonth ?? ""} disabled={busy} onChange={event => onEffectiveChange({ ...effective, throughMonth: event.target.value || null })} /></label></div>
      <p className="settlement-note">끝월을 비우면 변경 전까지 적용합니다. 기준 적용월은 계약기간과 구분하며, 저장해도 작성 중인 정산 금액을 바꾸지 않습니다.</p>
    </section>
    <section className="staff-payroll-section"><h3><span aria-hidden="true">3</span>세금 계산에 사용할 정보</h3>
      <label>확인한 소득 구분<select value={value.withholding.incomeType ?? ""} disabled={busy} onChange={event => change("withholding", { incomeType: event.target.value || null })}><option value="">확인 중</option>{Object.entries(incomes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      {salary && <div className="staff-payroll-fields staff-payroll-fields-three"><label>본인 포함 공제대상 가족 수<input type="number" inputMode="numeric" min="1" step="1" value={value.withholding.familyCount ?? ""} disabled={busy} onChange={event => change("withholding", { familyCount: event.target.value === "" ? null : Number(event.target.value) })} /></label>
        <label>그중 8세 이상 20세 이하 자녀 수<input type="number" inputMode="numeric" min="0" step="1" value={value.withholding.childCount ?? ""} disabled={busy} onChange={event => change("withholding", { childCount: event.target.value === "" ? null : Number(event.target.value) })} /></label>
        <label>원천징수 비율<select value={value.withholding.withholdingPercent ?? ""} disabled={busy} onChange={event => change("withholding", { withholdingPercent: event.target.value === "" ? null : Number(event.target.value) })}><option value="">확인한 비율 선택</option>{[80, 100, 120].map(ratio => <option key={ratio} value={ratio}>{ratio}%</option>)}</select></label></div>}
      <p className="settlement-note">계약관계와 소득 구분은 각각 확인한 값을 사용합니다. 보험 가입·계산 기준은 아래에서 따로 유지합니다. 지급일과 이번 과세액은 세금 계산 창에서 입력합니다.</p>
    </section>
  </div>;
}
