import { useEffect, useId, useRef, useState } from "react";
import { MoneyField } from "./MoneyField.jsx";
import { formatWon } from "./money.js";
import { canonicalizeJson } from "./domain/deviceSync.js";
import { StaffInsuranceDeductionReview, insuranceDeductionReviewIndices } from "./StaffInsuranceApplyReview.jsx";
import { isStaffEmploymentPaymentEstimate } from "./StaffInsuranceProfilePanel.jsx";
import { initialBonusNetDraft, bonusNetRequest, bonusNetApplication, bonusPeriodsForDraft, reuseDerivedBonusPeriod,
  bonusSourcesQuery, bonusKnownDeductions, bonusMissingText, bonusInsuranceLabels, bonusPartLabels, newBonusPart, newBonusWagePeriod, changeBonusOtherDeduction } from "./staffBonusNetTargetUi.js";
import { processedBonusPaymentCandidates, connectProcessedBonusPayment, processedBonusPeriod, reuseProcessedBonusBasis } from "./staffBonusNetTargetUi.js";
import "./staffBonusNetTarget.css";

const money = value => value == null ? "미확인" : formatWon(value);
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const updateAt = (rows, index, patch) => rows.map((row, at) => at === index ? { ...row, ...patch } : row);
const periodName = row => `${row.from ?? "시작 미입력"} ~ ${row.through ?? "끝 미입력"}`;
const recordName = row => `${row.facts.paidOn} · 과세 ${money(row.facts.taxableAmountWon)} · 실제 소득세 ${money(row.facts.nationalTaxWon)}`;
const noWageLabels = { no_employment: "이 기간에 근로 없음", unpaid_leave: "이 기간 무급휴직", no_regular_wage_income: "이 기간에 일반급여 소득 없음" };

function BonusPeriodFields({ value, onChange, prefix }) {
  const kind = value.state === "specified" ? value.unit : value.state;
  return <div className="bonus-net-fields"><label>{prefix} 대상기간<select value={kind} onChange={event => onChange(["month", "inclusive_day"].includes(event.target.value)
    ? { state: "specified", unit: event.target.value, ...(event.target.value === "month" ? { fromMonth: "", throughMonth: "" } : { from: "", through: "" }) }
    : { state: event.target.value })}><option value="unknown">확인 중</option><option value="month">월로 정한 기간</option><option value="inclusive_day">시작일과 끝일로 정한 기간</option><option value="none">따로 정한 대상기간 없음</option></select></label>
    {kind === "month" && <><label>{prefix} 시작월<input type="month" value={value.fromMonth} onChange={event => onChange({ ...value, fromMonth: event.target.value })} /></label><label>{prefix} 끝월<input type="month" value={value.throughMonth} onChange={event => onChange({ ...value, throughMonth: event.target.value })} /></label></>}
    {kind === "inclusive_day" && <><label>{prefix} 시작일<input type="date" value={value.from} onChange={event => onChange({ ...value, from: event.target.value })} /></label><label>{prefix} 끝일<input type="date" value={value.through} onChange={event => onChange({ ...value, through: event.target.value })} /></label><small>시작일 0시부터 끝일 마지막까지 포함한 기간입니다.</small></>}
  </div>;
}

function PeriodSelect({ value, periods, label, onChange }) {
  return <label>{label}<select value={value ?? ""} onChange={event => onChange(event.target.value)}><option value="">귀속기간 선택</option>{periods.map(row => <option key={row.id} value={row.id}>{periodName(row)}</option>)}</select></label>;
}

export function ProcessedBonusPaymentFields({ draft, index, sources, sourcesFresh, onChange }) {
  const row = draft.items[index], records = processedBonusPaymentCandidates(draft, sources), source = records.find(record => record.id === row.processing.recordId);
  const standalone = source?.reference.incomeType === "resident_regular_bonus", basis = source?.bonusBasis;
  return <section className="bonus-net-processed"><p>이미 지급한 상여의 기록을 불러와 이번 추가 상여를 계산합니다.</p>
    <label>이 상여의 실제 지급 기록<select value={row.processing.recordId ?? ""} disabled={!sourcesFresh} onChange={event => { const record = records.find(value => value.id === event.target.value); if (record) onChange(reuseDerivedBonusPeriod(connectProcessedBonusPayment(draft, index, record))); }}>
      <option value="">현재 원지급 기록 선택</option>{row.processing.recordId && !source && <option value={row.processing.recordId}>앞서 연결한 기록 · 최신 원문 확인 필요</option>}
      {records.map(record => <option key={record.id} value={record.id} disabled={draft.items.some((item, at) => at !== index && item.paymentId === record.paymentId)}>{recordName(record)} · {record.reference.incomeType === "resident_regular_bonus" ? "단독 상여" : record.reference.incomeType === "resident_salary_with_bonus" ? "급여·상여 함께" : "지급 내용 확인"}</option>)}
    </select></label>
    {!sourcesFresh && <p role="status">지급일과 조회 범위에 맞는 최신 원기록을 아래에서 다시 읽어주세요. 작성한 금액은 유지합니다.</p>}
    {sourcesFresh && !records.length && <p role="status">이 지급월의 원기록이 없습니다. 기처리 상여 세액을 0원으로 정한 상태는 아닙니다.</p>}
    {source ? <><p className="settlement-note">원지급 {source.facts.paidOn} · 공제 전 {money(source.facts.grossWon)} · 과세 {money(source.facts.taxableAmountWon)} · 실제 소득세 {money(source.facts.nationalTaxWon)} · 지방소득세 {money(source.facts.localIncomeTaxWon)} · 실제 지급 {money(source.facts.paidAmountWon)}. 원기록은 바꾸지 않습니다.</p>
      {standalone ? <><p>단독 상여이므로 기록한 과세액과 두 세액을 그대로 사용합니다.</p><dl className="bonus-net-amounts">{[["이 상여 과세액", row.taxableWon], ["이 상여 실제 소득세", row.processing.nationalTaxWon], ["이 상여 실제 지방소득세", row.processing.localIncomeTaxWon]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl></>
        : <><p>한 지급에 월급이나 다른 항목이 함께 있으면 상여에 해당하는 과세액과 두 세액만 입력합니다. 원지급 전체 세액을 상여 몫으로 나누어 채우지 않습니다.</p><div className="bonus-net-fields"><MoneyField label="이 상여에 해당하는 실제 소득세" value={row.processing.nationalTaxWon} onChange={nationalTaxWon => onChange({ ...draft, items: updateAt(draft.items, index, { processing: { ...row.processing, nationalTaxWon } }) })} />
          <MoneyField label="이 상여에 해당하는 실제 지방소득세" value={row.processing.localIncomeTaxWon} onChange={localIncomeTaxWon => onChange({ ...draft, items: updateAt(draft.items, index, { processing: { ...row.processing, localIncomeTaxWon } }) })} /></div></>}
      {basis && <><p className="settlement-note">당시 대상기간 {basis.appliedPeriod ? `${basis.appliedPeriod.from} ~ ${basis.appliedPeriod.through}` : "하나의 동일 기간으로 확인할 수 없음"} · 가족 {basis.taxFacts.familyCount ?? "미확인"}명 · 자녀 {basis.taxFacts.childCount ?? "미확인"}명 · 비율 {basis.taxFacts.withholdingPercent == null ? "미확인" : `${basis.taxFacts.withholdingPercent}%`}.</p>
        {basis.appliedPeriod && <button type="button" className="secondary-button" disabled={!sourcesFresh} onClick={() => onChange(reuseDerivedBonusPeriod(reuseProcessedBonusBasis(draft, source)))}>이번에도 같은 기간·세금 기준 사용</button>}</>}
      {!basis && <p className="settlement-note">원상여에 보관된 기간·세금 기준을 확인할 수 없습니다. 이번 입력만으로 원근거를 대신 확정하지 않습니다.</p>}
    </> : row.processing.recordId && <p role="alert">앞서 연결한 원지급이 최신 목록에 없습니다. 금액을 유지한 채 현재 기록을 다시 선택해주세요.</p>}
  </section>;
}

export function StaffBonusNetResult({ result, application, headingRef }) {
  if (!result) return null;
  const ready = result.status === "ready", solved = result.solution;
  return <section className="bonus-net-result" aria-label="추가 상여 계산 결과"><h3 ref={headingRef} tabIndex={-1}>{ready ? "상여만 추가로 받을 금액" : "상여 계산에 확인이 필요합니다"}</h3>
    {ready ? <><dl className="bonus-net-amounts">{[["공제 전 추가 상여", solved.bonusGrossWon], ["추가 소득세", solved.additionalNationalTaxWon], ["추가 지방소득세", solved.additionalLocalIncomeTaxWon],
      ["추가 직원 보험 공제", solved.additionalInsuranceWon], ["추가 기타 공제", solved.additionalOtherDeductionWon], ["예상 추가 실수령액", solved.additionalNetWon]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>
      <p>목표 {money(result.target.netTargetWon)} · 차액 {money(solved.differenceWon)}. 같은 급여·기간에서 이번 상여만 0원일 때와 비교한 증가분입니다.</p>
      {isStaffEmploymentPaymentEstimate(result.insurance?.withTarget?.insurances?.employment) && <p>고용보험은 상여를 포함한 이번 지급 기준 예정액으로 비교했습니다. 실제 공제액은 지급 기록에서 확인합니다.</p>}
    </> : <ul>{[...new Set([...(result.missing ?? []), ...(result.reviewReasons ?? [])].map(bonusMissingText))].map(text => <li key={text}>{text}</li>)}</ul>}
    <p className="settlement-note">매장 총비용은 미산출입니다. 월급의 실수령 약정이나 실제 지급 완료를 뜻하지 않습니다.</p>
    {application?.status === "ready" && <div className="bonus-net-application"><h4>가져올 정산 금액</h4><dl className="bonus-net-amounts">{[["정산표 전체 공제 전", application.snapshot.calculation.gross],
      ["전체 지급예정액", application.snapshot.calculation.payable], ["이번 지급예정액", application.snapshot.calculation.currentPayableWon]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl><p>위 정산 금액에는 연결한 일반급여와 앞선 지급이 포함됩니다. 상여의 추가 목표액과 구분합니다.</p></div>}
    <details><summary>계산 기간·당시 기준 보기</summary><p>적용 월수 {result.calculation?.basis.periodMonthCount ?? result.baseline?.basis.periodMonthCount ?? "미확인"}개월 · 기간 일반급여 {money(result.calculation?.basis.regularTaxableTotalWon ?? result.baseline?.basis.regularTaxableTotalWon)} · 실제 기공제 소득세 {money(result.calculation?.basis.creditedNationalTaxWon ?? result.baseline?.basis.creditedNationalTaxWon)}</p>
      {isStaffEmploymentPaymentEstimate(result.insurance?.withTarget?.insurances?.employment) && <p>고용보험 예정액은 확인한 정기·부정기 보수 합계의 직원분 0.9%에서 10원 미만을 제외합니다. 상여 없는 예정액 {money(result.insurance.baseline.insurances.employment.employeeAmountWon)} → 상여 포함 예정액 {money(result.insurance.withTarget.insurances.employment.employeeAmountWon)}. 모든 실제 공제에 같은 끝수 처리가 의무라고 뜻하지 않습니다.</p>}</details>
  </section>;
}

export function StaffBonusNetReceipt({ receipt }) {
  if (!receipt) return null;
  return <details className="bonus-net-receipt"><summary>가져온 추가 상여 · 목표 {money(receipt.request.target.netTargetWon)}</summary>
    <p>공제 전 상여 {money(receipt.solution.bonusGrossWon)} · 추가 소득세 {money(receipt.solution.additionalNationalTaxWon)} · 추가 지방소득세 {money(receipt.solution.additionalLocalIncomeTaxWon)} · 추가 보험 {money(receipt.solution.additionalInsuranceWon)} · 추가 기타 공제 {money(receipt.solution.additionalOtherDeductionWon)}</p>
    <p>예상 추가 실수령액 {money(receipt.solution.additionalNetWon)} · 목표와 차액 {money(receipt.solution.differenceWon)}. 가져온 당시 근거이며 실제 지급 완료가 아닙니다.</p>
    {isStaffEmploymentPaymentEstimate(receipt.insurance?.withTarget?.insurances?.employment) && <p>고용보험은 가져올 당시의 이번 지급 기준 예정액을 보관했습니다.</p>}
  </details>;
}

export function StaffBonusNetTargetDialog({ staffName, draft, profile, sources, sourcesFresh, result, application, busy, loading, error, message, onChange, onClose, onCalculate, onApply, onRefresh, onInsurance }) {
  const dialog = useRef(null), first = useRef(null), resultHeading = useRef(null), errorArea = useRef(null), titleId = useId();
  const initialFocus = useRef(true), focusedOutcome = useRef({ result: null, error: "" });
  const [detailsOpen, setDetailsOpen] = useState(() => !draft.reusedBasis);
  useEffect(() => { const node = dialog.current; node.showModal(); return () => node.close(); }, []);
  useEffect(() => { if (result) setDetailsOpen(result.status !== "ready"); }, [result]);
  useEffect(() => {
    if (busy || loading) return;
    const frame = window.requestAnimationFrame(() => {
      if (initialFocus.current) { initialFocus.current = false; first.current?.focus(); }
      else if ((result || error) && (focusedOutcome.current.result !== result || focusedOutcome.current.error !== error)) {
        focusedOutcome.current = { result, error };
        (error ? errorArea.current : resultHeading.current)?.focus();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [busy, loading, result, error, detailsOpen]);
  const change = patch => onChange(reuseDerivedBonusPeriod({ ...draft, ...patch }));
  const targetAt = draft.items.findIndex(row => row.paymentId === draft.target.paymentId), target = draft.items[targetAt];
  const periods = bonusPeriodsForDraft(draft), records = (sources?.records ?? []).filter(row => row.eligibility === "eligible");
  const otherBonuses = draft.items.filter(row => row.paymentId !== draft.target.paymentId);
  const needsPrevious = target?.specifiedPeriod.state === "none" || periods?.items.some(row => row.missing.includes("previousBonusBeforeMonth"));
  const known = bonusKnownDeductions(draft.deductions, draft.coverageMonth);
  const setInsurance = (index, next) => change({ insurance: draft.insurance.map((row, at) => at === index ? next : row) });
  const changePart = (componentAt, partAt, patch) => change({ components: draft.components.map((row, at) => at === componentAt ? { ...row, parts: updateAt(row.parts, partAt, patch) } : row) });
  return <dialog ref={dialog} className="bonus-net-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className="bonus-net-heading"><div><p>{staffName} · {draft.month}</p><h2 id={titleId}>상여 추가 실수령 계산</h2><p>월급과 별도로 상여 때문에 추가로 받을 금액을 계산합니다.</p></div><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>입력 유지하고 돌아가기</button></header>
    <form onSubmit={event => { event.preventDefault(); onCalculate(); }}><fieldset disabled={busy}>
      <div className="bonus-net-fields"><MoneyField ref={first} label="상여만 추가로 받을 금액" value={draft.target.netTargetWon} onChange={netTargetWon => change({ target: { ...draft.target, netTargetWon } })} />
        <label>상여 지급일<input type="date" value={draft.paidOn ?? ""} onChange={event => change({ paidOn: event.target.value || null })} /></label></div>
      <section className="bonus-net-source"><h3>이어 쓰는 자료</h3><p>{draft.taxSource ?? "세금 기준 확인 중"} · 가족 {draft.taxFacts.familyCount ?? "미확인"}명 / 자녀 {draft.taxFacts.childCount ?? "미확인"}명 / 비율 {draft.taxFacts.withholdingPercent == null ? "미확인" : `${draft.taxFacts.withholdingPercent}%`}</p>
        <p>{profile?.status === "available" ? `${profile.coverageMonth}에 유효한 ${profile.profileRevision}차 보험 기준` : "저장된 보험 기준 확인 필요"} · {loading ? "실제 지급 자료 확인 중" : sourcesFresh ? `조회한 최신 실제 지급 ${records.length}건` : "지급일·조회 범위를 정하면 실제 기록을 확인합니다."}</p>
        <p className="settlement-note">기록이 없다는 이유로 첫 지급·상여 없음·0원 공제를 선택하지 않습니다. 원 지급일과 금액은 그대로 읽습니다.</p></section>
      <details className="bonus-net-details" open={detailsOpen} onToggle={event => setDetailsOpen(event.currentTarget.open)}><summary>계산에 필요한 정보 · 부족한 사실만 보완</summary>
        <section className="bonus-net-section"><h3>상여의 기간과 구성</h3><label>이번 상여의 소득 구분<select value={target?.incomeType ?? ""} onChange={event => change({ items: updateAt(draft.items, targetAt, { incomeType: event.target.value || null }) })}><option value="">확인 중</option><option value="resident_regular_bonus">거주자 일반 근로소득 상여</option></select><small>계약 이름으로 소득 종류를 판정하지 않습니다.</small></label>
          <BonusPeriodFields value={target.specifiedPeriod} prefix="이번 상여" onChange={specifiedPeriod => change({ items: updateAt(draft.items, targetAt, { specifiedPeriod }) })} />
          <label>같은 달의 상여 범위<select value={draft.sameMonthState} onChange={event => change({ sameMonthState: event.target.value })}><option value="unknown">확인 중</option><option value="complete">이번 상여와 아래 표시한 상여가 같은 지급월의 전부</option></select></label>
          {otherBonuses.map((row, index) => { const at = draft.items.indexOf(row), source = records.find(record => record.id === row.processing.recordId), processed = row.processing.state === "processed"; return <details key={row._uiKey ?? row.paymentId} className="bonus-net-card"><summary>같은 달 다른 상여 {index + 1} · {money(row.taxableWon)}</summary>
            <div className="bonus-net-fields"><label>다른 상여 {index + 1} 지급일<input type="date" value={row.paidOn ?? ""} readOnly={processed && !!row.processing.recordId} onChange={event => change({ items: updateAt(draft.items, at, { paidOn: event.target.value || null }) })} /></label><MoneyField label={`다른 상여 ${index + 1} ${processed ? "상여 과세 몫" : "과세금액"}`} value={row.taxableWon} disabled={processed && source?.reference.incomeType === "resident_regular_bonus"} onChange={taxableWon => change({ items: updateAt(draft.items, at, { taxableWon }) })} />
              <label>다른 상여 {index + 1} 소득 구분<select value={row.incomeType ?? ""} onChange={event => change({ items: updateAt(draft.items, at, { incomeType: event.target.value || null }) })}><option value="">확인 중</option><option value="resident_regular_bonus">거주자 일반 근로소득 상여</option></select></label>
              <label>다른 상여 {index + 1} 처리 상태<select value={row.processing.state} onChange={event => change({ items: updateAt(draft.items, at, { processing: event.target.value === "processed" ? { state: "processed", nationalTaxWon: null, localIncomeTaxWon: null } : { state: event.target.value } }) })}><option value="unknown">확인 중</option><option value="unprocessed">이번에 함께 계산·지급 예정</option><option value="processed">이미 원천징수 처리함</option></select></label></div>
            {processed && <ProcessedBonusPaymentFields draft={draft} index={at} sources={sources} sourcesFresh={sourcesFresh} onChange={onChange} />}
            {!(processed && processedBonusPeriod(source)) && <BonusPeriodFields value={row.specifiedPeriod} prefix={`다른 상여 ${index + 1}`} onChange={specifiedPeriod => change({ items: updateAt(draft.items, at, { specifiedPeriod }) })} />}
            <button type="button" className="secondary-button" onClick={() => change({ items: draft.items.filter(item => item !== row) })}>이 상여 입력 제거</button></details>; })}
          <button type="button" className="secondary-button" onClick={() => change({ items: [...draft.items, { paymentId: crypto.randomUUID(), paidOn: null, taxableWon: null, incomeType: null, specifiedPeriod: { state: "unknown" }, processing: { state: "unknown" } }] })}>같은 달 다른 상여 추가</button>
          {needsPrevious && <div className="bonus-net-fields"><label>해당 연도에서 이번 달보다 앞선 상여<select value={draft.previousBonus.state} onChange={event => change({ previousBonus: event.target.value === "known" ? { state: "known", paidOn: "" } : { state: event.target.value } })}><option value="unknown">확인 중</option><option value="none_in_payment_year">해당 연도에 앞선 상여 없음</option><option value="known">앞선 상여 있음</option></select></label>{draft.previousBonus.state === "known" && <label>마지막 앞선 상여 지급일<input type="date" value={draft.previousBonus.paidOn} onChange={event => change({ previousBonus: { state: "known", paidOn: event.target.value } })} /></label>}</div>}
          <p className="settlement-note">적용 월수 {periods?.periodMonthCount == null ? "확인 필요" : `${periods.periodMonthCount}개월`}. 월수는 확인한 상여 기간에서 계산합니다.</p>
        </section>
        <section className="bonus-net-section"><h3>기간 전체의 일반급여</h3><p>실제 지급한 일반급여와 이번에 함께 지급할 일반급여를 연결합니다. 지급 기록이 없는 기간은 급여가 없었던 이유를 직접 구분합니다.</p>
          {draft.periods.map((period, index) => <div className="bonus-net-card" key={period.id}><div className="bonus-net-fields"><label>급여 귀속 시작일 {index + 1}<input type="date" value={period.from ?? ""} onChange={event => change({ periods: updateAt(draft.periods, index, { from: event.target.value || null }) })} /></label><label>급여 귀속 끝일 {index + 1}<input type="date" value={period.through ?? ""} onChange={event => change({ periods: updateAt(draft.periods, index, { through: event.target.value || null }) })} /></label></div>
            <label>기간 {index + 1}의 일반급여 범위<select value={period.state} onChange={event => change({ periods: updateAt(draft.periods, index, { state: event.target.value }) })}><option value="unknown">확인 중</option><option value="allocated">아래 연결한 실제 지급·이번 급여가 이 기간의 전부</option>{Object.entries(noWageLabels).map(([value, text]) => <option value={value} key={value}>{text}</option>)}</select></label>
            <button type="button" className="secondary-button" onClick={() => change({ periods: draft.periods.filter(row => row !== period) })}>기간 {index + 1} 제거</button></div>)}
          <button type="button" className="secondary-button" onClick={() => change({ periods: [...draft.periods, newBonusWagePeriod()] })}>급여 귀속기간 추가</button>
          <details><summary>실제 지급 기록 조회·연결</summary><div className="bonus-net-fields"><label>조회 정산 시작월<input type="month" value={draft.fromMonth} onChange={event => change({ fromMonth: event.target.value })} /></label><label>조회 정산 끝월<input type="month" value={draft.toMonth} onChange={event => change({ toMonth: event.target.value })} /></label></div><button type="button" className="secondary-button" disabled={loading || !draft.paidOn} onClick={onRefresh}>최신 실제 지급 기록 확인</button>
            {!records.length && <p>{sourcesFresh ? "조회한 실제 지급 기록이 없습니다. 기간 급여나 실제 공제액을 0원으로 확정한 상태는 아닙니다." : "지급일과 조회 범위를 정한 뒤 실제 지급 기록을 확인합니다."}</p>}
            {records.map(row => <div className="bonus-net-record" key={row.id}><strong>{recordName(row)}</strong><p>공제 전 {money(row.facts.grossWon)} · 실제 지급 {money(row.facts.paidAmountWon)} · 지방소득세 {money(row.facts.localIncomeTaxWon)} · {row.revision}차 최신 기록</p>
              <button type="button" className="secondary-button" disabled={!sourcesFresh} onClick={() => change({ actualWages: [...draft.actualWages, { id: crypto.randomUUID(), recordId: row.id, periodId: "", taxableWon: null, withheldNationalWon: null, beforeBonusPaymentIds: [] }] })}>이 기록의 일반급여 연결</button></div>)}
          </details>
          {draft.actualWages.map((row, index) => { const source = records.find(item => item.id === row.recordId); return <div className="bonus-net-card" key={row.id}><h4>실제 일반급여 연결 {index + 1}</h4><p>{source ? recordName(source) : "연결했던 원 지급 기록을 최신 자료에서 다시 확인해주세요."}</p><PeriodSelect label={`실제 급여 ${index + 1} 귀속기간`} value={row.periodId} periods={draft.periods} onChange={periodId => change({ actualWages: updateAt(draft.actualWages, index, { periodId }) })} />
            <div className="bonus-net-fields"><MoneyField label={`실제 급여 ${index + 1} 기간 과세액`} value={row.taxableWon} onChange={taxableWon => change({ actualWages: updateAt(draft.actualWages, index, { taxableWon }) })} /><MoneyField label={`실제 급여 ${index + 1} 이미 공제한 소득세`} value={row.withheldNationalWon} onChange={withheldNationalWon => change({ actualWages: updateAt(draft.actualWages, index, { withheldNationalWon }) })} /></div>
            <button type="button" className="secondary-button" disabled={!source || !sourcesFresh} onClick={() => change({ actualWages: updateAt(draft.actualWages, index, { taxableWon: source.facts.taxableAmountWon, withheldNationalWon: source.facts.nationalTaxWon }) })}>이 기록 전액을 일반급여로 가져오기</button>
            {draft.items.filter(bonus => (bonus.paymentId === draft.target.paymentId ? draft.paidOn : bonus.paidOn) === source?.facts.paidOn).map(bonus => <label key={bonus.paymentId}>같은 날 상여보다 먼저 공제했나요?<select value={row.beforeBonusPaymentIds.includes(bonus.paymentId) ? "before" : "unknown"} onChange={event => change({ actualWages: updateAt(draft.actualWages, index, { beforeBonusPaymentIds: event.target.value === "before" ? [...new Set([...row.beforeBonusPaymentIds, bonus.paymentId])] : row.beforeBonusPaymentIds.filter(id => id !== bonus.paymentId) }) })}><option value="unknown">선후 확인 중</option><option value="before">이 일반급여에서 먼저 공제함</option></select></label>)}
            <button type="button" className="secondary-button" onClick={() => change({ actualWages: draft.actualWages.filter(item => item !== row) })}>이 급여 연결 제거</button></div>; })}
        </section>
        <section className="bonus-net-section"><h3>이번 정산에 담을 항목</h3><label>계산한 상여를 넣을 위치<select value={draft.targetAllowance} onChange={event => change({ targetAllowance: event.target.value })}><option value="new">새 추가 상여 수당으로 넣기</option>{draft.components.filter(row => row.componentId.startsWith("allowance:")).map(row => <option key={row.componentId} value={row.componentId}>{row.label} · 이 항목을 이번 상여로 바꾸기</option>)}</select></label>
          {draft.targetAllowance === "new" && <label>상여 수당 이름<input value={draft.targetLabel} maxLength={160} onChange={event => change({ targetLabel: event.target.value })} /></label>}
          <p>기존 항목의 이름만으로 일반급여·상여·비과세를 판단하지 않습니다. 이미 지급한 기록은 같은 월의 기록 전체를 한 번씩 연결합니다.</p>
          {draft.components.map((component, componentAt) => component.componentId === draft.targetAllowance || component.amount === 0 && !component.parts.length ? null : <div className="bonus-net-card" key={component.componentId}><h4>{component.label} · {money(component.amount)}</h4>
            {component.parts.map((part, partAt) => <div className="bonus-net-part" key={part.id}><div className="bonus-net-fields"><label>{component.label} 연결 {partAt + 1}<select value={part.kind} onChange={event => changePart(componentAt, partAt, { kind: event.target.value })}><option value="">성질 선택</option>{Object.entries(bonusPartLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><MoneyField label={`${component.label} 연결 ${partAt + 1} 금액`} value={part.grossWon} onChange={grossWon => changePart(componentAt, partAt, { grossWon })} /></div>
              {part.kind === "regular_current" && <PeriodSelect label={`${component.label} 연결 ${partAt + 1} 귀속기간`} value={part.periodId} periods={draft.periods} onChange={periodId => changePart(componentAt, partAt, { periodId })} />}
              {part.kind === "paid_included" && <><label>{component.label} 포함한 실제 지급<select value={part.recordId ?? ""} onChange={event => changePart(componentAt, partAt, { recordId: event.target.value })}><option value="">같은 월의 실제 지급 선택</option>{records.filter(row => row.month === draft.month).map(row => <option key={row.id} value={row.id}>{recordName(row)}</option>)}</select></label><MoneyField label={`${component.label} 이미 지급한 과세 몫`} value={part.taxableWon} onChange={taxableWon => changePart(componentAt, partAt, { taxableWon })} /></>}
              {part.kind === "bonus_current" && <label>{component.label} 연결할 상여<select value={part.paymentId ?? ""} onChange={event => changePart(componentAt, partAt, { paymentId: event.target.value })}><option value="">다른 상여 선택</option>{otherBonuses.map((row, at) => <option key={row.paymentId} value={row.paymentId}>다른 상여 {at + 1} · {row.paidOn ?? "지급일 미입력"} · {money(row.taxableWon)}</option>)}</select></label>}
              {component.parts.length > 1 && <button type="button" className="secondary-button" onClick={() => change({ components: draft.components.map((row, at) => at === componentAt ? { ...row, parts: row.parts.filter(item => item !== part) } : row) })}>이 연결 제거</button>}</div>)}
            <button type="button" className="secondary-button" onClick={() => change({ components: draft.components.map((row, at) => at === componentAt ? { ...row, parts: [...row.parts, newBonusPart()] } : row) })}>이 항목 나눠 연결</button></div>)}
        </section>
        <section className="bonus-net-section"><h3>이번 보험·기타 공제의 차이</h3><p>상여 없이 지급할 때와 상여를 포함해 지급할 때를 비교합니다. 보험의 월 계산액을 이번 공제액으로 자동 채택하지 않습니다.</p>
          <label>보험 적용월<input type="month" value={draft.coverageMonth} onChange={event => change({ coverageMonth: event.target.value, insurance: draft.insurance.map(row => row.origin ? { insurance: row.insurance, mode: "unknown" } : row), paymentFacts: null })} /></label>
          <StaffInsuranceDeductionReview deductions={draft.deductions} indices={insuranceDeductionReviewIndices(draft.deductions)} coverageMonth={draft.coverageMonth} busy={busy} onChange={deductions => change({ deductions })} />
          {draft.insurance.map((row, index) => <details className="bonus-net-card" key={row.insurance}><summary>{bonusInsuranceLabels[row.insurance]} · 현재 정산 공제 {money(known.insurance[row.insurance])} · {row.origin?.type === "not_applicable_profile" ? "저장된 적용 대상 아님 기준 재사용" : row.mode === "unknown" ? "차이 확인 필요" : row.mode === "unchanged" ? "기존 공제 유지" : row.mode === "fixed" ? `상여 포함 ${money(row.withTargetWon)}` : "이번 지급보수에 연결"}</summary>
            <label>{bonusInsuranceLabels[row.insurance]} 이번 공제<select value={row.mode} onChange={event => setInsurance(index, event.target.value === "fixed" ? { insurance: row.insurance, mode: "fixed", withoutTargetWon: known.insurance[row.insurance], withTargetWon: null }
              : event.target.value === "same_payment_remuneration" ? { insurance: row.insurance, mode: event.target.value, remunerationField: "irregularRemunerationWon" } : { insurance: row.insurance, mode: event.target.value })}><option value="unknown">확인 중</option><option value="unchanged">상여 때문에 이번 공제가 달라지지 않음</option><option value="fixed">확인한 전후 공제액 입력</option>{row.insurance === "employment" && <option value="same_payment_remuneration">상여를 이번 고용보험 지급보수에 포함</option>}</select></label>
            {row.mode === "fixed" && <div className="bonus-net-fields"><MoneyField label={`${bonusInsuranceLabels[row.insurance]} 상여 없는 이번 공제`} value={row.withoutTargetWon} onChange={withoutTargetWon => setInsurance(index, { ...row, withoutTargetWon })} /><MoneyField label={`${bonusInsuranceLabels[row.insurance]} 상여 포함 이번 공제`} value={row.withTargetWon} onChange={withTargetWon => setInsurance(index, { ...row, withTargetWon })} /></div>}
            {row.mode === "same_payment_remuneration" && <><label>상여가 들어갈 이번 보수<select value={row.remunerationField} onChange={event => setInsurance(index, { ...row, remunerationField: event.target.value })}><option value="irregularRemunerationWon">부정기 보수</option><option value="regularRemunerationWon">정기 보수</option></select></label><p>저장된 고용보험 지급일·범위·기준으로 대조합니다. {isStaffEmploymentPaymentEstimate(result?.insurance?.withTarget?.insurances?.employment) ? "상여를 포함한 이번 지급 기준 예정액을 계산했습니다." : "확인한 보수로 예정액을 계산하며 빠진 사실이 있으면 확인 필요로 표시합니다."}</p></>}
          </details>)}
          <button type="button" className="secondary-button" disabled={!onInsurance} onClick={onInsurance}>입력 유지하고 보험 계산 결과 보기</button>
          <div className="bonus-net-fields"><MoneyField label="상여 없는 이번 기타 공제" value={draft.otherDeductions.withoutTargetWon} onChange={withoutTargetWon => change({ otherDeductions: { ...draft.otherDeductions, withoutTargetWon } })} /><div className="bonus-net-source"><strong>상여 포함 이번 기타 공제 {money(draft.otherDeductions.withTargetWon)}</strong><p>아래 ‘이번 기타 공제 항목 수정’에서 원래 항목을 수정하면 합계가 함께 바뀝니다.</p></div></div>
          <button type="button" className="secondary-button" disabled={known.otherWon == null} onClick={() => change({ otherDeductions: { withoutTargetWon: known.otherWon, withTargetWon: known.otherWon } })}>현재 정산의 기타 공제 {money(known.otherWon)} 그대로 사용</button>
          <details><summary>이번 기타 공제 항목 수정</summary>{draft.deductions.flatMap((row, index) => row.kind === "other" ? [<MoneyField key={index} label={`${row.label} 이번 공제`} value={row.amount} onChange={amount => onChange(changeBonusOtherDeduction(draft, index, amount))} />] : [])}
            <button type="button" className="secondary-button" onClick={() => change({ deductions: [...draft.deductions, { label: "이번 추가 기타 공제", kind: "other", amount: null }], otherDeductions: { ...draft.otherDeductions, withTargetWon: null } })}>기타 공제 항목 추가</button></details>
          <p className="settlement-note">상여 포함 기타 공제액은 아래 항목 합계와 같아야 합니다. 미분류 공제는 자동으로 삭제하지 않습니다.</p>
        </section>
        <details className="bonus-net-section" open={Object.values(draft.taxFacts).some(value => value == null)}><summary>세금 기준 확인·변경</summary><div className="bonus-net-fields"><label>본인 포함 공제대상 가족 수<input type="number" min="1" value={draft.taxFacts.familyCount ?? ""} onChange={event => change({ taxFacts: { ...draft.taxFacts, familyCount: event.target.value === "" ? null : Number(event.target.value) } })} /></label><label>가족 중 8세 이상 20세 이하 자녀 수<input type="number" min="0" value={draft.taxFacts.childCount ?? ""} onChange={event => change({ taxFacts: { ...draft.taxFacts, childCount: event.target.value === "" ? null : Number(event.target.value) } })} /></label><label>원천징수 비율<select value={draft.taxFacts.withholdingPercent ?? ""} onChange={event => change({ taxFacts: { ...draft.taxFacts, withholdingPercent: event.target.value === "" ? null : Number(event.target.value) } })}><option value="">확인한 비율 선택</option>{[80, 100, 120].map(value => <option value={value} key={value}>{value}%</option>)}</select></label></div></details>
      </details>
      <div className="business-actions"><button type="submit" className="primary-button" disabled={loading}>{busy ? "계산 중…" : "추가 실수령 계산"}</button><button type="button" className="secondary-button" disabled={loading} onClick={onRefresh}>입력 유지 · 최신 자료 다시 대조</button></div>
    </fieldset></form>
    {error && <p ref={errorArea} tabIndex={-1} role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    <StaffBonusNetResult result={result} application={application} headingRef={resultHeading} />
    <footer className="bonus-net-actions"><p>가져오기는 현재 정산 작성값에만 반영합니다. 초안 저장·확정과 실제 지급은 기존 흐름에서 이어갑니다.</p><button type="button" className="primary-button" disabled={busy || loading || !sourcesFresh || application?.status !== "ready"} onClick={onApply}>현재 정산으로 가져오기</button></footer>
  </dialog>;
}

export function StaffBonusNetTargetPanel({ api, actor, input, staffName, disabled, onGuardChange, onApply, onInsurance }) {
  const apiRef = useRef(api), inputRef = useRef(input); apiRef.current = api; inputRef.current = input;
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(null), [base, setBase] = useState(null), [profile, setProfile] = useState(null);
  const [sources, setSources] = useState(null), [sourcesFresh, setSourcesFresh] = useState(false), [result, setResult] = useState(null), [application, setApplication] = useState(null);
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), [changed, setChanged] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const generation = useRef(0), sourceSequence = useRef(0), operation = useRef(false), opener = useRef(null), restoreFocus = useRef(false), draftRef = useRef(draft); draftRef.current = draft;
  const guard = open || changed || busy || loading;
  useEffect(() => { onGuardChange?.(guard); return () => onGuardChange?.(false); }, [guard, onGuardChange]);
  useEffect(() => { if (open) restoreFocus.current = true; else if (!busy && restoreFocus.current) { restoreFocus.current = false; opener.current?.focus(); } }, [open, busy]);
  useEffect(() => {
    const updated = () => { generation.current++; sourceSequence.current++; setResult(null); setApplication(null); setSourcesFresh(false); setLoading(false); setBusy(false); operation.current = false; };
    const identity = () => { updated(); setOpen(false); setBase(null); setError("로그인 연결이 바뀌었습니다. 상여 입력은 유지하고 계산 근거를 다시 읽습니다."); };
    window.addEventListener("bc-business-updated", updated); window.addEventListener("bc-business-identity-changed", identity);
    return () => { generation.current++; sourceSequence.current++; window.removeEventListener("bc-business-updated", updated); window.removeEventListener("bc-business-identity-changed", identity); };
  }, []);
  useEffect(() => { if (!guard) return; const leave = event => { event.preventDefault(); event.returnValue = ""; }; window.addEventListener("beforeunload", leave); return () => window.removeEventListener("beforeunload", leave); }, [guard]);
  async function refreshSources(value = draftRef.current) {
    if (!value?.paidOn) { setSourcesFresh(false); return null; }
    const token = generation.current, seq = ++sourceSequence.current; setLoading(true); setSourcesFresh(false);
    try {
      const next = await apiRef.current.bonus.loadSources(bonusSourcesQuery(value));
      if (token !== generation.current || seq !== sourceSequence.current) return null;
      if (next.staffId !== value.staffId || next.storeId !== actor.storeId) throw new Error("선택한 직원의 실제 지급 자료를 다시 확인해주세요.");
      setSources(next); setSourcesFresh(true); return next;
    } catch (e) { if (token === generation.current && seq === sourceSequence.current) setError(e.message); return null; }
    finally { if (token === generation.current && seq === sourceSequence.current) setLoading(false); }
  }
  async function openBonus() {
    if (operation.current) return; operation.current = true; setBusy(true); setError(""); setMessage(""); const token = generation.current, current = inputRef.current();
    try {
      const plainTerms = { ...current.terms }; for (const field of ["withholding", "bonusSettlement", "monthlyNetTarget", "insurance", "paymentComposition"]) delete plainTerms[field];
      const [prepared, loaded] = await Promise.all([apiRef.current.prepare({ ...current, terms: plainTerms }), apiRef.current.insurance?.load({ staffId: current.staffId, coverageMonth: current.month }) ?? null]);
      if (token !== generation.current) return;
      if (loaded && (loaded.staffId !== current.staffId || loaded.storeId !== actor.storeId || loaded.coverageMonth !== current.month)) throw new Error("선택한 직원의 기준을 다시 확인해주세요.");
      const snapshot = { ...prepared.snapshot, terms: current.terms }, next = initialBonusNetDraft({ previous: draftRef.current, snapshot, profile: loaded, month: current.month, staffId: current.staffId });
      setBase({ snapshot, termsKey: canonicalizeJson(current.terms) }); setProfile(loaded); setDraft(next); draftRef.current = next; setResult(null); setApplication(null); setOpen(true);
      await refreshSources(next);
    } catch (e) { if (token === generation.current) setError(e.message); }
    finally { if (token === generation.current) { operation.current = false; setBusy(false); } }
  }
  function edit(next) { sourceSequence.current++; setLoading(false); if (!equal(bonusSourcesQuery(next), bonusSourcesQuery(draft))) setSourcesFresh(false); setDraft(next); draftRef.current = next; setChanged(true); setResult(null); setApplication(null); setError(""); setMessage(""); }
  async function calculate(apply = false) {
    if (operation.current || !base) return; operation.current = true; setBusy(true); setError(""); setMessage(""); const token = generation.current;
    try {
      const current = inputRef.current();
      if (canonicalizeJson(current.terms) !== base.termsKey) throw new Error("정산 작성값이 바뀌었습니다. 입력을 유지하고 창을 다시 열어 최신 정산과 연결해주세요.");
      const request = bonusNetRequest(draftRef.current), actual = await refreshSources(draftRef.current);
      if (!actual || token !== generation.current) return;
      const next = apply ? await apiRef.current.bonus.assertNetTargetCurrent(result) : await apiRef.current.bonus.prepareNetTarget(request);
      if (token !== generation.current) return; setResult(next); setApplication(null);
      if (next.status !== "ready") return;
      setDraft(previous => ({ ...previous, reusedBasis: true })); draftRef.current = { ...draftRef.current, reusedBasis: true };
      const shaped = bonusNetApplication({ draft: draftRef.current, terms: current.terms, snapshot: base.snapshot, sources: actual, result: next });
      const connected = await apiRef.current.bonus.prepareNetSettlement({ ...current, ...shaped, insuranceBaseTerms: current.terms, netTargetInput: request, netTarget: next });
      if (token !== generation.current) return; setApplication(connected);
      if (connected.status !== "ready") { setMessage("정산으로 가져오기 전에 표시된 지급 구성과 공제를 보완해주세요."); return; }
      if (apply) {
        if (!equal(connected.snapshot, application?.snapshot)) { setMessage("최신 정산 결과가 달라졌습니다. 새 금액을 확인한 뒤 가져오기를 다시 선택해주세요."); return; }
        onApply(connected); setChanged(false); setOpen(false); setBase({ snapshot: connected.snapshot, termsKey: canonicalizeJson(connected.terms) });
        setDraft(null); draftRef.current = null;
      }
    } catch (e) { if (token === generation.current) setError(e.message); }
    finally { if (token === generation.current) { operation.current = false; setBusy(false); } }
  }
  if (!api.bonus?.prepareNetTarget || !api.bonus?.prepareNetSettlement) return null;
  return <section className="bonus-net-entry" aria-label="추가 상여"><header><div><h3>추가 상여</h3><p>상여만 추가로 받을 금액을 계산해 현재 정산에 가져옵니다.</p></div><button ref={opener} type="button" className="secondary-button" aria-haspopup="dialog" aria-expanded={open} disabled={disabled || busy} onClick={openBonus}>상여 계산 창 열기</button></header>
    {!open && error && <p role="alert" className="business-error">{error}</p>}{!open && changed && <div className="business-actions"><p>작성 중인 상여 입력을 유지하고 있습니다.</p><button type="button" className="secondary-button" disabled={busy} onClick={() => { setDraft(null); draftRef.current = null; setChanged(false); setBase(null); setError(""); }}>저장하지 않은 상여 입력 비우기</button></div>}
    {open && draft && <StaffBonusNetTargetDialog staffName={staffName} draft={draft} profile={profile} sources={sources} sourcesFresh={sourcesFresh} result={result} application={application} busy={busy} loading={loading} error={error} message={message}
      onChange={edit} onClose={() => setOpen(false)} onCalculate={() => calculate()} onApply={() => calculate(true)} onRefresh={() => { setResult(null); setApplication(null); refreshSources(); }}
      onInsurance={onInsurance ? () => { setOpen(false); onInsurance(opener.current); } : undefined} />}
  </section>;
}
