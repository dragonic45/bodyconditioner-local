import { validatePayrollBasisManifest } from "./domain/headquartersPayrollBasis.js";
import "./payrollBasisEvidence.css";

const basisName = {
  withheldOn: "원천징수일", paidOn: "지급일", coverageMonth: "보험 적용 월",
  selected_wage_rule: "선택한 월급 세금 기준", declared_bonus_period: "확인한 상여 대상기간",
};

export function payrollBasisPeriodLabel(period) {
  const basis = basisName[period.basis] ?? "해당 계산 기준";
  if (period.endBoundary === "inherited_from_dependency") return `${basis}의 적용기간을 따름`;
  if (!period.from && !period.until) return `${basis}에 따라 계산 · 별도 종료일 미정`;
  const start = period.from ? `${period.from}부터` : "시작일 별도 확인";
  const end = period.until
    ? `${period.until}${period.endBoundary === "exclusive" ? " 전까지" : "까지"}`
    : "종료일이 정해지지 않은 수록 기준";
  return `${basis} · ${start} ${end}`;
}

// Read-only information from the exact verified package. Applying the program
// update is the only way to replace these rules; this view cannot change rates.
export function PayrollBasisEvidence({ verification, version }) {
  if (!verification) return null;
  let manifest;
  try { manifest = validatePayrollBasisManifest(verification.manifest); }
  catch { return <p className="payroll-basis-notice" role="alert">이 파일의 세금·보험 기준 목록을 확인하지 못했습니다.</p>; }
  const entries = manifest.catalog.entries;
  return <section className="payroll-basis-evidence" aria-label="업데이트에 포함된 세금·보험 기준">
    <h5>함께 제공되는 세금·보험 계산 기준</h5>
    <p>프로그램 {version}에 포함된 기준입니다. 프로그램을 업데이트하면 함께 반영되며, 과거에 확정한 정산을 다시 계산하지 않습니다.</p>
    <details>
      <summary>적용기간·공식 출처 보기 ({entries.length}개 기준)</summary>
      <p className="payroll-basis-notice">확인일은 이 기준을 준비할 때 출처를 확인한 날짜입니다. 지금 법령을 다시 확인했다는 뜻은 아닙니다. 이전 계산을 확인하는 데 필요한 과거 판본도 포함되어 있습니다.</p>
      <ul className="payroll-basis-list">{entries.map(entry => <li key={entry.id}>
        <strong>{entry.label}</strong>
        <p>{payrollBasisPeriodLabel(entry.applicability)}</p>
        <p>출처 확인일 {entry.verifiedOn}{entry.usage === "historical_replay_and_current_fallback" ? " · 과거 계산 확인 및 해당 조건의 계산용" : ""}</p>
        <div className="payroll-basis-sources">{entry.sources.map((source, index) => <a key={`${source.purpose}:${index}`} href={source.url} target="_blank" rel="noopener noreferrer">공식 출처 {entry.sources.length > 1 ? index + 1 : ""}</a>)}</div>
        <details><summary>판본 확인</summary><p>{entry.id}</p><code>{entry.dataSha256}</code></details>
      </li>)}</ul>
      <details><summary>업데이트 목록 식별정보</summary><p>이 파일에 포함된 계산 기준 목록의 지문입니다.</p><code>{manifest.manifestSha256}</code></details>
    </details>
  </section>;
}
