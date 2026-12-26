import { isStoreManagerActor } from "./domain/masterStoreAccess.js";
import { useEffect, useRef, useState } from "react";
import { MoneyField } from "./MoneyField.jsx";
import { formatWon } from "./money.js";
import { shopDateKey } from "./shopDate.js";
import { applySettlementWithholding, settlementDeductionLines } from "./domain/staffSettlement.js";
import { canonicalizeJson } from "./domain/deviceSync.js";
import { calculateStaffWithholding } from "./domain/staffWithholding.js";
import { StaffWithholdingDialog, StaffWithholdingResult, initialStaffWithholdingDraft, StaffMonthlyNetContent, StaffMonthlyNetReceipt } from "./StaffWithholdingDialog.jsx";
import { initialStaffMonthlyNetDraft, refreshStaffMonthlyNetBasis, staffMonthlyNetRequest, reuseMonthlyNetTaxableFact,
  monthlyNetBasisChanged, canApplyStaffMonthlyNet } from "./staffMonthlyNetTargetUi.js";
import { StaffPaymentRecordsPanel } from "./StaffPaymentRecordsPanel.jsx";
import { StaffInsuranceProfilePanel, reuseStaffFixedPayDefault } from "./StaffInsuranceProfilePanel.jsx";
import { StaffInsuranceApplyDialog, StaffInsuranceAppliedReceipt, insuranceDeductionReviewIndices, canApplyInsuranceSuggestion } from "./StaffInsuranceApplyReview.jsx";
import { StaffBonusNetTargetPanel, StaffBonusNetReceipt } from "./StaffBonusNetTargetDialog.jsx";
import "./staffSettlement.css";

const emptyRules = () => ({ mode: "", salesRateBps: null, careMethod: "per_item", careRateBps: null, careUnitWon: null });
const blank = preference => ({ fixedPay: null, allowances: [], deductions: [], useStoreRules: preference?.useStoreRules ?? true,
  rules: preference?.rules ?? emptyRules(), correctionReason: "" });
const modes = { none: "인센티브 없음", sales: "판매 실적", care: "실제 관리", both: "판매 + 실제 관리 (각각 계산)" };
const stamp = value => new Date(value).toLocaleString("ko-KR");
const withholdingBasis = snapshot => ({ storeId: snapshot.storeId, month: snapshot.month, staff: snapshot.staff, basis: snapshot.basis,
  rules: snapshot.rules, ruleOrigin: snapshot.ruleOrigin, gross: snapshot.calculation.gross });

export function staffStatementDisplayDefaults({ issuerName, staff, profile, month, storeId }) {
  const defaults = { issuerName: issuerName ?? "", recipientName: staff?.name ?? "" };
  if (profile?.status === "available" && profile.staffId === staff?.id && profile.storeId === storeId && profile.coverageMonth === month
    && ["employee", "independent_contractor"].includes(profile.payrollBasis?.relationship))
    defaults.relationshipCandidate = { relationship: profile.payrollBasis.relationship, effectiveMonth: month };
  return defaults;
}

export function SettlementRulesEditor({ value, onChange, disabled = false, prefix = "정산" }) {
  const update = (name, next) => onChange({ ...value, [name]: next });
  const rate = (label, name) => <label>{label}<input aria-label={`${prefix} ${label}`} type="number" min="0" max="100" step="0.01"
    value={value[name] == null ? "" : value[name] / 100} disabled={disabled} onChange={e => update(name, e.target.value === "" ? null : Number((Number(e.target.value) * 100).toFixed(6)))} /><small>% · 소수 둘째 자리까지</small></label>;
  return <div className="settlement-fields">
    <label>인센티브 기준<select aria-label={`${prefix} 인센티브 기준`} value={value.mode} disabled={disabled} onChange={e => update("mode", e.target.value)}>
      <option value="">기준 선택</option>{Object.entries(modes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    {["sales", "both"].includes(value.mode) && rate("판매 수당률", "salesRateBps")}
    {["care", "both"].includes(value.mode) && <><label>관리 수당 계산<select aria-label={`${prefix} 관리 수당 계산`} value={value.careMethod} disabled={disabled} onChange={e => update("careMethod", e.target.value)}>
      <option value="per_item">완료한 관리 항목당 금액</option><option value="snapshot_percent">완료 관리의 저장 당시 기준가 × 비율</option></select></label>
      {value.careMethod === "per_item" ? <MoneyField label="관리 1항목당 수당" aria-label={`${prefix} 관리 1항목당 수당`} value={value.careUnitWon} disabled={disabled} onChange={next => update("careUnitWon", next)} /> : rate("관리 수당률", "careRateBps")}</>}
    <small className="settlement-wide">판매는 원래 판매일, 관리는 완료된 방문일 기준입니다. 이용권 판매와 관리 횟수를 서로 대체하지 않습니다. 비율 수당은 각 기준의 월 합계에서 원 미만을 버립니다.</small>
  </div>;
}
function AmountLines({ title, rows, onChange, disabled, classifyDeductions = false, managedInsurance = false, automaticTax = false }) {
  return <section className="settlement-lines"><header><h3>{title}</h3><button type="button" className="secondary-button" disabled={disabled || rows.length >= 50}
    onClick={() => onChange([...rows, { label: "", amount: null }])}>{title} 추가</button></header>
    {!rows.length && <small>등록된 항목 없음 · 0원</small>}
    {rows.map((row, index) => managedInsurance && row.kind === "social_insurance" && Array.isArray(row.insuranceItems) ? <div className="settlement-insurance-planned" key={index}><strong>{row.label} · {formatWon(row.amount)}</strong><p className="settlement-note">보험 계산 결과에서 가져온 예정 공제입니다. 금액을 바꾸려면 보험 계산 결과 창에서 이번 지급을 다시 대조합니다.</p></div> : <div className={`settlement-line${classifyDeductions ? " settlement-classified-line" : ""}`} key={index}>
      <label>{title} {index + 1} 이름<input aria-label={`${title} ${index + 1} 이름`} value={row.label} maxLength={160} disabled={disabled}
        onChange={e => onChange(rows.map((item, at) => at === index ? { ...item, label: e.target.value } : item))} /></label>
      <MoneyField label={`${title} ${index + 1} 금액`} value={row.amount} disabled={disabled} onChange={amount => onChange(rows.map((item, at) => at === index ? { ...item, amount } : item))} />
      {classifyDeductions && <label>{title} {index + 1} 종류<select value={row.kind ?? ""} disabled={disabled} onChange={e => onChange(rows.map((item, at) => { if (at !== index) return item; const next = { ...item }; if (e.target.value) next.kind = e.target.value; else delete next.kind; return next; }))}><option value="">공제 종류 선택</option>{!automaticTax && <><option value="income_tax">소득세</option><option value="local_income_tax">지방소득세</option></>}<option value="social_insurance">사회보험료</option><option value="other">기타 공제</option></select></label>}
      <button type="button" className="secondary-button" aria-label={`${title} ${index + 1} 제거`} disabled={disabled} onClick={() => onChange(rows.filter((_, at) => at !== index))}>제거</button>
    </div>)}
  </section>;
}
export function SettlementSummary({ snapshot }) {
  const c = snapshot.calculation, basis = snapshot.basis;
  return <div className="settlement-summary">
    <dl>{[["고정급·고정보수", c.fixedPay], ["판매 인센티브", c.salesIncentive], ["관리 인센티브", c.careIncentive], ["추가 수당", c.allowanceTotal], ["공제 합계", c.deductionTotal], [c.currentPayableWon == null ? "최종 지급예정액" : "이번 지급예정액", c.currentPayableWon ?? c.payable]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{formatWon(value)}</dd></div>)}</dl>
    <p><strong>{modes[snapshot.rules.mode]}</strong> · 실제 지급·송금 완료가 아닙니다.</p>
    {snapshot.withholding && <StaffWithholdingResult result={snapshot.withholding} basisGrossWon={snapshot.terms.withholding?.basisGrossWon} />}
    <StaffMonthlyNetReceipt receipt={snapshot.terms.monthlyNetTarget} />
    <StaffBonusNetReceipt receipt={snapshot.terms.bonusSettlement?.netTarget} />
    <StaffInsuranceAppliedReceipt terms={snapshot.terms} snapshot={snapshot} />
    <details><summary>실적 근거와 입력 내역</summary>
      <p>판매 {basis.sales.length}건 · {formatWon(basis.salesAmount)} / 완료 관리 {basis.careCount}항목 · 저장 당시 기준가 {formatWon(basis.careSnapshotAmount)}</p>
      {(basis.salesMissing > 0 || basis.careMissing > 0) && <p>금액 근거 없음: 판매 {basis.salesMissing}건 · 관리 {basis.careMissing}항목. 누락 금액을 판매액이나 현재 가격으로 채우지 않습니다.</p>}
      <p>{["sales", "both"].includes(snapshot.rules.mode) && `판매 ${snapshot.rules.salesRateBps / 100}% `}{["care", "both"].includes(snapshot.rules.mode) && (snapshot.rules.careMethod === "per_item" ? `관리 항목당 ${formatWon(snapshot.rules.careUnitWon)}` : `저장 당시 관리 기준가 ${snapshot.rules.careRateBps / 100}%`)} · 비율별 원 미만 버림</p>
      {snapshot.terms.allowances.map((row, index) => <p key={`allowances:${index}`}>추가 수당 · {row.label} · {formatWon(row.amount)}</p>)}
      {settlementDeductionLines(snapshot).map((row, index) => <p key={`deductions:${index}`}>공제 · {row.label} · {formatWon(row.amount)}</p>)}
      <div className="business-table"><table className="data-table"><thead><tr><th>기준</th><th>원래 일자</th><th>내용</th><th>근거 금액</th></tr></thead><tbody>
        {basis.sales.map(row => <tr key={`sale:${row.id}`}><td>판매</td><td>{row.date}</td><td>판매 기록</td><td>{row.amount == null ? "금액 미기록" : formatWon(row.amount)}</td></tr>)}
        {basis.care.map(row => <tr key={`care:${row.id}:${row.itemIndex}`}><td>관리 완료</td><td>{row.date}</td><td>{row.name}</td><td>{row.amount == null ? "기준가 미기록" : formatWon(row.amount)}</td></tr>)}
      </tbody></table></div>
    </details>
  </div>;
}

export function StaffSettlementPanel({ api, actor, onDirtyChange }) {
  const apiRef = useRef(api); apiRef.current = api;
  const [month, setMonth] = useState(shopDateKey().slice(0, 7)), [data, setData] = useState(null), [staffId, setStaffId] = useState("");
  const [terms, setTerms] = useState(blank), [editing, setEditing] = useState(false), [dirty, setDirty] = useState(false);
  const [rulesEditing, setRulesEditing] = useState(false), [rules, setRules] = useState(emptyRules);
  const [prepared, setPrepared] = useState(null), [checked, setChecked] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [selectedRevision, setSelectedRevision] = useState(null);
  const [withholdingOpen, setWithholdingOpen] = useState(false), [withholdingPrepared, setWithholdingPrepared] = useState(null);
  const [withholdingDraft, setWithholdingDraft] = useState(null), [withholdingError, setWithholdingError] = useState("");
  const [withholdingMode, setWithholdingMode] = useState("tax"), [monthlyNetDraft, setMonthlyNetDraft] = useState(null);
  const [monthlyNetResult, setMonthlyNetResult] = useState(null), [monthlyNetRequest, setMonthlyNetRequest] = useState(null);
  const [monthlyNetSource, setMonthlyNetSource] = useState(null), [monthlyNetNeedsRefresh, setMonthlyNetNeedsRefresh] = useState(false);
  const [monthlyNetFocusVersion, setMonthlyNetFocusVersion] = useState(0);
  const monthlySequence = useRef(0), monthlyNetOpener = useRef(null), calculationOpener = useRef(null);
  const [paymentGuard, setPaymentGuard] = useState(false);
  const [insuranceGuard, setInsuranceGuard] = useState(false);
  const [bonusGuard, setBonusGuard] = useState(false);
  const [payrollProfile, setPayrollProfile] = useState(null);
  const [insuranceFlow, setInsuranceFlow] = useState(null), [insuranceOpen, setInsuranceOpen] = useState(false), [insuranceView, setInsuranceView] = useState("result");
  const [insuranceProposal, setInsuranceProposal] = useState(null), [insuranceRecords, setInsuranceRecords] = useState([]), [insuranceSourceLoaded, setInsuranceSourceLoaded] = useState(false);
  const [insuranceProposalFresh, setInsuranceProposalFresh] = useState(false);
  const [insuranceLoading, setInsuranceLoading] = useState(false), [insuranceError, setInsuranceError] = useState(""), [insuranceMessage, setInsuranceMessage] = useState(""), [insuranceRefresh, setInsuranceRefresh] = useState(0);
  const insuranceSequence = useRef(0), insuranceReturnFocus = useRef(null), restoreInsuranceFocus = useRef(false);
  const generation = useRef(0), pending = useRef(false), intent = useRef(crypto.randomUUID()), withholdingOpener = useRef(null);
  const restoreWithholdingFocus = useRef(false);
  const canUse = actor?.authenticated && isStoreManagerActor(actor);
  const history = (data?.sheets ?? []).filter(row => row.staffId === staffId).sort((a, b) => a.revision - b.revision), latest = history.at(-1);
  const draft = data?.drafts.find(row => row.staffId === staffId);
  const shown = history.find(row => row.revision === selectedRevision) ?? latest;
  async function reload(token = generation.current) {
    const next = await apiRef.current.load(month);
    if (token === generation.current) setData(next);
    return next;
  }
  useEffect(() => {
    const token = ++generation.current; setData(null); setStaffId(""); setPrepared(null); setChecked(false); setEditing(false); setDirty(false); setRulesEditing(false); setError(""); setMessage(""); setWithholdingOpen(false); setWithholdingPrepared(null); setWithholdingDraft(null); setWithholdingError(""); setInsuranceOpen(false); setInsuranceFlow(null); setInsuranceProposal(null); setInsuranceProposalFresh(false); setInsuranceLoading(false); setInsuranceSourceLoaded(false); setPayrollProfile(null); insuranceSequence.current++;
    monthlySequence.current++; setMonthlyNetDraft(null); setMonthlyNetResult(null); setMonthlyNetRequest(null); setMonthlyNetSource(null); setMonthlyNetNeedsRefresh(false);
    if (canUse) reload(token).catch(e => { if (token === generation.current) setError(e.message); });
    return () => { generation.current += 1; };
  }, [month, actor?.id, actor?.storeId, canUse]);
  const insuranceApplyGuard = insuranceOpen || insuranceLoading || !!insuranceFlow?.changed;
  useEffect(() => { onDirtyChange?.(dirty || rulesEditing || busy || !!prepared || withholdingOpen || paymentGuard || insuranceGuard || insuranceApplyGuard || bonusGuard); return () => onDirtyChange?.(false); }, [dirty, rulesEditing, busy, !!prepared, withholdingOpen, paymentGuard, insuranceGuard, insuranceApplyGuard, bonusGuard, onDirtyChange]);
  useEffect(() => {
    if (withholdingOpen) restoreWithholdingFocus.current = true;
    else if (!busy && restoreWithholdingFocus.current) {
      restoreWithholdingFocus.current = false;
      (calculationOpener.current ?? withholdingOpener.current)?.focus();
    }
  }, [withholdingOpen, busy]);
  useEffect(() => {
    if (insuranceOpen) restoreInsuranceFocus.current = true;
    else if (!busy && restoreInsuranceFocus.current) { restoreInsuranceFocus.current = false; insuranceReturnFocus.current?.focus({ preventScroll: true }); }
  }, [insuranceOpen, busy]);
  useEffect(() => {
    const changed = () => { generation.current++; insuranceSequence.current++; monthlySequence.current++; setMonthlyNetResult(null); setMonthlyNetRequest(null); setMonthlyNetSource(null); setMonthlyNetNeedsRefresh(true); setInsuranceOpen(false); setInsuranceProposal(null); setInsuranceLoading(false); setPayrollProfile(null); setPrepared(null); setChecked(false); setWithholdingOpen(false); setWithholdingPrepared(null); setWithholdingDraft(null); setWithholdingError(""); setBusy(false); setError("로그인 연결이 바뀌었습니다. 입력은 유지했습니다. 최신 내용을 다시 대조한 뒤 계산해주세요."); };
    window.addEventListener("bc-business-identity-changed", changed);
    return () => window.removeEventListener("bc-business-identity-changed", changed);
  }, []);
  useEffect(() => {
    const changed = () => { insuranceSequence.current++; monthlySequence.current++; setMonthlyNetResult(null); setMonthlyNetRequest(null); setMonthlyNetSource(null); setInsuranceProposal(null); setInsuranceProposalFresh(false); setInsuranceLoading(false); setInsuranceSourceLoaded(false); setPayrollProfile(null); setInsuranceRefresh(value => value + 1); };
    window.addEventListener("bc-business-updated", changed); return () => window.removeEventListener("bc-business-updated", changed);
  }, []);
  function selectStaff(id) {
    generation.current++; insuranceSequence.current++; setInsuranceOpen(false); setInsuranceFlow(null); setInsuranceProposal(null); setInsuranceLoading(false); setPayrollProfile(null); setStaffId(id); setEditing(false); setDirty(false); setPrepared(null); setChecked(false); setSelectedRevision(null); setError(""); setMessage(""); setWithholdingOpen(false); setWithholdingPrepared(null); setWithholdingDraft(null);
    monthlySequence.current++; setMonthlyNetDraft(null); setMonthlyNetResult(null); setMonthlyNetRequest(null); setMonthlyNetSource(null); setMonthlyNetNeedsRefresh(false);
  }
  async function begin(useDraft = false) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(""); setMessage(""); const token = generation.current;
    try {
      let initial = useDraft ? draft.terms : latest ? { ...latest.snapshot.terms, correctionReason: "" } : blank(data.staffRules[staffId]);
      if (!useDraft && !latest && !draft && apiRef.current.insurance) {
        const profile = await apiRef.current.insurance.load({ staffId, coverageMonth: month });
        if (token !== generation.current) return;
        if (profile.staffId !== staffId || profile.storeId !== actor.storeId || profile.coverageMonth !== month) throw new Error("선택한 직원·월의 정기고정급 기본값을 다시 확인해주세요.");
        initial = reuseStaffFixedPayDefault(initial, profile);
        if (initial.fixedPay != null) setMessage("이 월에 유효한 직원 정기고정급 기본값을 새 정산 입력으로 가져왔습니다. 실제 지급·보험 가입·공제 완료를 뜻하지 않습니다.");
      }
      if (token !== generation.current) return;
      setTerms(structuredClone(initial)); setEditing(true); setPrepared(null); setChecked(false); setDirty(false); setWithholdingDraft(null); setWithholdingPrepared(null); setWithholdingError(""); intent.current = crypto.randomUUID();
      monthlySequence.current++; setMonthlyNetDraft(null); setMonthlyNetResult(null); setMonthlyNetRequest(null); setMonthlyNetSource(null); setMonthlyNetNeedsRefresh(false);
    } catch (e) { if (token === generation.current) setError(e.message); }
    finally { pending.current = false; if (token === generation.current) setBusy(false); }
  }
  function edit(next) { monthlySequence.current++; setMonthlyNetResult(null); setMonthlyNetRequest(null); setMonthlyNetSource(null); setTerms(next); setDirty(true); setPrepared(null); setChecked(false); intent.current = crypto.randomUUID(); }
  const input = () => ({ month, staffId, terms, expectedRevision: latest?.revision ?? 0, expectedDraftRevision: draft?.revision ?? 0 });
  function editMonthlyNet(next) { monthlySequence.current++; setMonthlyNetDraft(next); setMonthlyNetResult(null); setMonthlyNetRequest(null); setWithholdingError(""); setDirty(true); }
  async function workMonthlyNet(action) {
    if (pending.current || !apiRef.current.monthlyNetTarget) return;
    pending.current = true; setBusy(true); setWithholdingError("");
    const token = generation.current, sequence = ++monthlySequence.current, current = input();
    const active = () => token === generation.current && sequence === monthlySequence.current;
    try {
      if (action === "apply") {
        if (!canApplyStaffMonthlyNet(monthlyNetResult, monthlyNetRequest, current, monthlyNetDraft)) throw new Error("입력이나 정산이 달라졌습니다. 월급 실수령을 다시 계산해주세요.");
        const checkedResult = await apiRef.current.monthlyNetTarget.assertCurrent(monthlyNetResult);
        if (!active()) return;
        const next = checkedResult ?? monthlyNetResult;
        if (next.status !== "ready" || !next.terms || !next.prepared) throw new Error("가져올 계산 결과를 다시 확인해주세요.");
        edit(next.terms); setPrepared(next.prepared); setChecked(false); setMonthlyNetDraft(null); setWithholdingOpen(false);
        setMessage("계산된 세전 기본급과 공제 근거를 현재 초안으로 가져왔습니다. 약정 실수령 목표와 과거 확정표·실제 지급은 바꾸지 않았습니다.");
        return;
      }
      let nextDraft = monthlyNetDraft, profile = payrollProfile;
      if (action === "open" || action === "refresh-basis") {
        profile = await apiRef.current.insurance.load({ staffId, coverageMonth: month });
        if (!active()) return;
        const context = { staffId, storeId: actor.storeId, month };
        nextDraft = action === "refresh-basis" && monthlyNetDraft ? refreshStaffMonthlyNetBasis(monthlyNetDraft, profile, context)
          : initialStaffMonthlyNetDraft({ previous: monthlyNetDraft, terms, profile, ...context });
        setPayrollProfile(profile); setMonthlyNetDraft(nextDraft); setMonthlyNetNeedsRefresh(monthlyNetBasisChanged(nextDraft, profile));
        setWithholdingMode("monthly"); setWithholdingOpen(true); setPrepared(null); setChecked(false);
        if (!withholdingOpen) calculationOpener.current = monthlyNetOpener.current;
        if (action === "refresh-basis") { setDirty(true); setMonthlyNetResult(null); setMonthlyNetRequest(null); setMonthlyNetSource(null); }
        if (monthlyNetBasisChanged(nextDraft, profile)) { setWithholdingError("저장한 당시 기준과 현재 직원 기준이 다릅니다. 입력 유지 · 최신 직원 기준 대조로 목표와 범위를 확인해주세요."); return; }
      }
      if (!nextDraft) return;
      const request = staffMonthlyNetRequest(current, nextDraft), result = await apiRef.current.monthlyNetTarget.prepare(request);
      if (!active()) return;
      const reusable = reuseMonthlyNetTaxableFact(nextDraft, terms, result.sourceSummary);
      setMonthlyNetSource(result.sourceSummary); setMonthlyNetNeedsRefresh(false);
      if (reusable !== nextDraft) { setMonthlyNetDraft(reusable); setMonthlyNetResult(null); setMonthlyNetRequest(null); }
      else { setMonthlyNetResult(result); setMonthlyNetRequest(request); }
      if (action !== "open") setMonthlyNetFocusVersion(value => value + 1);
    } catch (e) {
      if (active()) {
        setWithholdingError(e.message); setMonthlyNetResult(null); setMonthlyNetRequest(null);
        if (action !== "open") setMonthlyNetFocusVersion(value => value + 1);
        if (action === "open" && !monthlyNetDraft) setError(e.message);
        if (/STALE|PROFILE/.test(e.code ?? "")) setMonthlyNetNeedsRefresh(true);
      }
    } finally { pending.current = false; if (token === generation.current) setBusy(false); }
  }
  async function openInsurance(calculation, returnFocus, nextView = "result") {
    if (pending.current || !editing) return;
    pending.current = true; setBusy(true); setError(""); const token = generation.current;
    try {
      const issued = calculation ?? await apiRef.current.insurance.prepare({ staffId, coverageMonth: month });
      const current = await apiRef.current.insurance.assertCurrent(issued);
      if (token !== generation.current) return;
      const baseKey = canonicalizeJson(terms), sameScope = insuranceFlow?.calculation.coverageMonth === current.coverageMonth;
      const previous = sameScope ? insuranceFlow.draft : null;
      const sameDeductions = insuranceFlow?.deductionsKey === canonicalizeJson(terms.deductions);
      const savedEntry = terms.insurance?.entries.findLast(row => row.coverageMonth === current.coverageMonth && row.suggestion);
      const savedSituation = savedEntry?.suggestion.paymentSituation;
      const paidOn = previous?.paymentSituation.paidOn ?? savedSituation?.paidOn ?? current.paymentFacts?.paidOn ?? current.result.facts.employment.basis.paidOn ?? terms.withholding?.facts.paidOn ?? null;
      setInsuranceFlow({ calculation: current, baseKey, deductionsKey: canonicalizeJson(terms.deductions), changed: sameScope && insuranceFlow.changed,
        draft: { paymentSituation: structuredClone(previous?.paymentSituation ?? savedSituation ?? { state: "unknown", paidOn, recordIds: [] }), overrides: structuredClone(previous?.overrides ?? savedEntry?.suggestion.overrides ?? []),
          wholeTaxableAmountWon: terms.withholding?.facts.taxableAmountWon ?? previous?.wholeTaxableAmountWon ?? terms.paymentComposition?.whole.taxableAmountWon ?? null, taxableFromWithholding: terms.withholding?.facts.taxableAmountWon != null,
          deductions: structuredClone(sameDeductions && previous ? previous.deductions : terms.deductions),
          reviewIndices: sameDeductions && previous ? previous.reviewIndices : insuranceDeductionReviewIndices(terms.deductions) } });
      insuranceReturnFocus.current = returnFocus; setInsuranceView(nextView); setInsuranceOpen(true); setInsuranceProposal(null); setInsuranceProposalFresh(false); setInsuranceRecords([]); setInsuranceSourceLoaded(false); setInsuranceError(""); setInsuranceMessage("");
    } catch (e) { if (token === generation.current) setError(e.message); }
    finally { pending.current = false; if (token === generation.current) setBusy(false); }
  }
  function insuranceRequest(flow = insuranceFlow) {
    return { ...input(), terms: { ...terms, deductions: flow.draft.deductions }, expectedDeductions: flow.draft.deductions, coverageMonth: flow.calculation.coverageMonth,
      ...(flow.calculation.paymentFacts ? { paymentFacts: flow.calculation.paymentFacts } : {}), paymentSituation: flow.draft.paymentSituation,
      ...(flow.draft.wholeTaxableAmountWon != null ? { wholeTaxableAmountWon: flow.draft.wholeTaxableAmountWon } : {}), overrides: flow.draft.overrides };
  }
  function changeInsurance(next) {
    insuranceSequence.current++; if (next.paymentSituation.paidOn !== insuranceFlow.draft.paymentSituation.paidOn) setInsuranceSourceLoaded(false);
    setInsuranceFlow(previous => ({ ...previous, draft: next, changed: true })); setInsuranceProposalFresh(false); setInsuranceLoading(true); setInsuranceError(""); setInsuranceMessage("");
  }
  async function refreshInsurance() {
    const token = generation.current, sequence = ++insuranceSequence.current;
    if (!insuranceFlow?.draft.paymentSituation.paidOn || insuranceFlow.draft.overrides.some(item => item.amountWon == null)) { setInsuranceLoading(false); return; }
    setInsuranceLoading(true); setInsuranceProposalFresh(false); setInsuranceError("");
    try {
      const result = await apiRef.current.insurance.suggest(insuranceRequest());
      if (token !== generation.current || sequence !== insuranceSequence.current) return;
      setInsuranceProposal(result); setInsuranceProposalFresh(true); setInsuranceRecords(result.records); setInsuranceSourceLoaded(true);
    } catch (e) {
      if (token !== generation.current || sequence !== insuranceSequence.current) return;
      setInsuranceError(e.message);
      if (e.code === "INSURANCE_SUGGESTION_FIRST_PAYMENT_CONFLICT") {
        try {
          const request = insuranceRequest();
          const sources = await apiRef.current.insurance.suggest({ ...request, paymentSituation: { ...request.paymentSituation, state: "unknown", recordIds: [] }, overrides: [] });
          if (token === generation.current && sequence === insuranceSequence.current) { setInsuranceRecords(sources.records); setInsuranceSourceLoaded(true); }
        } catch { /* Keep the original conflict and the visible input; an unknown scope never authorizes importing. */ }
      }
    }
    finally { if (token === generation.current && sequence === insuranceSequence.current) setInsuranceLoading(false); }
  }
  useEffect(() => {
    if (!insuranceOpen || insuranceView !== "review" || !insuranceFlow) return;
    const timer = window.setTimeout(() => refreshInsurance(), 180);
    return () => { window.clearTimeout(timer); insuranceSequence.current++; };
  }, [insuranceOpen, insuranceView, insuranceFlow, insuranceRefresh]);
  async function applyInsurance() {
    if (pending.current || insuranceLoading || !canApplyInsuranceSuggestion(insuranceProposal, insuranceProposalFresh, insuranceFlow.draft)) return;
    pending.current = true; setBusy(true); setInsuranceError(""); setInsuranceMessage(""); const token = generation.current;
    try {
      const next = await apiRef.current.insurance.suggest(insuranceRequest());
      if (token !== generation.current) return;
      const display = value => ({ items: value.items, records: value.records, comparison: value.comparison, comparisonInsurance: value.comparisonInsurance, insurance: value.insurance, terms: value.terms });
      if (!canApplyInsuranceSuggestion(next, true, insuranceFlow.draft) || canonicalizeJson(display(next)) !== canonicalizeJson(display(insuranceProposal))) {
        setInsuranceProposal(next); setInsuranceProposalFresh(true); setInsuranceRecords(next.records); setInsuranceSourceLoaded(true); setInsuranceMessage("원기록이나 적용 기준이 바뀌었습니다. 새 비교 금액을 확인한 뒤 가져오기를 다시 선택해주세요."); return;
      }
      edit(next.terms); setInsuranceOpen(false); setInsuranceFlow(previous => ({ ...previous, baseKey: canonicalizeJson(next.terms), deductionsKey: canonicalizeJson(next.terms.deductions), changed: false,
        draft: { ...previous.draft, deductions: structuredClone(next.terms.deductions), reviewIndices: insuranceDeductionReviewIndices(next.terms.deductions) } }));
      setMessage("보험 예정 공제를 현재 정산 입력으로 가져왔습니다. 포함한 앞선 지급과 이번 지급을 한 번씩 반영했으며 실제 지급·공제 기록은 바꾸지 않았습니다. 계산 검토 후 초안 저장이나 확정을 이어갈 수 있습니다.");
    } catch (e) { if (token === generation.current) { setInsuranceError(e.message); setInsuranceProposalFresh(false); } }
    finally { pending.current = false; if (token === generation.current) setBusy(false); }
  }
  async function work(action, withholdingInput) {
    if (pending.current) return; pending.current = true; setBusy(true); setError(""); setMessage(""); const token = generation.current;
    try {
      if (action === "refresh") {
        await reload(token);
        if (token !== generation.current) return; setPrepared(null); setChecked(false); intent.current = crypto.randomUUID();
        setMessage("입력한 금액은 유지하고 최신 저장 상태를 불러왔습니다. 새 실적과 확정 이력을 확인한 뒤 계산을 다시 검토해주세요.");
      } else if (action === "rules") {
        await apiRef.current.saveRules({ rules, expectedRevision: data.storeRules?.revision ?? 0, intentId: intent.current });
        if (token !== generation.current) return; setRulesEditing(false); await reload(token); setMessage("매장 기본 기준을 이 PC에 저장했습니다. 기존 확정표는 바뀌지 않습니다.");
      } else if (action === "preview") {
        const result = await apiRef.current.prepare(input());
        if (token !== generation.current) return; setPrepared(result); setChecked(false); intent.current = crypto.randomUUID();
      } else if (action === "withholding") {
        let profile = null;
        if (!withholdingDraft && !terms.withholding && apiRef.current.insurance) {
          profile = await apiRef.current.insurance.load({ staffId, coverageMonth: month });
          if (token !== generation.current) return;
          if (profile.staffId !== staffId || profile.storeId !== actor.storeId || profile.coverageMonth !== month) throw new Error("선택한 직원·월의 급여 기준을 다시 확인해주세요.");
        }
        const manualTerms = { ...terms }; delete manualTerms.withholding; delete manualTerms.monthlyNetTarget;
        const result = await apiRef.current.prepare({ ...input(), terms: manualTerms });
        if (token !== generation.current) return;
        const deductionsKey = canonicalizeJson(terms.deductions);
        setWithholdingDraft(previous => initialStaffWithholdingDraft({ previous, terms, profile, deductionsKey }));
        setWithholdingPrepared(result); setWithholdingError(""); setWithholdingMode("tax");
        if (!withholdingOpen) calculationOpener.current = withholdingOpener.current;
        setWithholdingOpen(true); setPrepared(null); setChecked(false);
      } else if (action === "apply-withholding" && withholdingPrepared) {
        const nextTerms = applySettlementWithholding(terms, withholdingInput);
        delete nextTerms.monthlyNetTarget;
        const result = await apiRef.current.prepare({ ...input(), terms: nextTerms });
        if (token !== generation.current) return;
        if (canonicalizeJson(withholdingBasis(withholdingPrepared.snapshot)) !== canonicalizeJson(withholdingBasis(result.snapshot)))
          throw Object.assign(new Error("계산 중 실적이나 지급 기준이 바뀌었습니다."), { code: "SETTLEMENT_WITHHOLDING_BASIS_CHANGED" });
        edit(nextTerms); setWithholdingOpen(false); setWithholdingError("");
        setMessage("계산한 소득세·지방소득세를 현재 초안으로 가져왔습니다. 보험료와 기타 공제는 유지했습니다. 계산 검토 후 초안 저장이나 확정을 이어갈 수 있습니다.");
      } else if (action === "draft") {
        await apiRef.current.saveDraft({ ...input(), intentId: intent.current });
        if (token !== generation.current) return; await reload(token); setDirty(false); setPrepared(null); setChecked(false); intent.current = crypto.randomUUID(); setMessage("초안을 이 PC에 저장했습니다. 아직 확정하지 않았습니다.");
      } else if (action === "confirm" && prepared && checked) {
        await apiRef.current.confirm({ prepared, confirmed: true, intentId: intent.current });
        if (token !== generation.current) return; setDirty(false); setPrepared(null); setChecked(false); setEditing(false); setSelectedRevision(null); await reload(token); setMessage("정산표 확정본을 이 PC에 보관했습니다. 본사·휴대폰 전송이나 실제 지급은 하지 않습니다.");
      }
    } catch (e) { if (token === generation.current) {
      if (action === "apply-withholding") {
        const changed = ["SETTLEMENT_WITHHOLDING_BASIS_CHANGED", "WITHHOLDING_GROSS_CHANGED", "SETTLEMENT_STALE"].includes(e.code);
        const message = changed ? "계산 중 실적이나 지급 기준이 바뀌었습니다. 계산 창을 닫고 ‘입력 유지 · 최신 내용 다시 대조’를 누른 뒤 계산 창에서 다시 계산해주세요." : e.message;
        setWithholdingError(message); if (changed) setError(message);
      } else setError(e.message);
      setChecked(false); if (e.code === "SETTLEMENT_PREVIEW_STALE") setPrepared(null);
    } }
    finally { pending.current = false; if (token === generation.current) setBusy(false); }
  }
  if (!canUse) return <section className="settings-card"><h2>관리사 정산</h2><p>해당 매장의 매장관리자가 PC에서 확인합니다.</p></section>;
  const locked = busy || dirty || !!prepared || rulesEditing || withholdingOpen || paymentGuard || insuranceGuard || insuranceApplyGuard || bonusGuard;
  const automaticTax = terms.withholding ? calculateStaffWithholding(terms.withholding.facts) : null;
  return <section className="settings-card staff-settlement" aria-label="관리사 정산">
    <header className="business-heading"><div><h2>관리사 정산</h2><small>매장 PC에만 보관 · 본사에는 기존 직원별 실적만 전달</small></div><label>정산 월<input type="month" aria-label="정산 월" value={month} max={shopDateKey().slice(0, 7)} disabled={locked} onChange={e => setMonth(e.target.value)} /></label></header>
    {error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    {error && (editing || rulesEditing) && <button type="button" className="secondary-button" disabled={busy} onClick={() => work("refresh")}>입력 유지 · 최신 내용 다시 대조</button>}
    {!data && !error && <p>이 PC의 정산 기록을 불러오는 중입니다.</p>}
    {data && <>
      <div className="settlement-select"><label>관리사<select aria-label="정산 관리사" value={staffId} disabled={locked} onChange={e => selectStaff(e.target.value)}><option value="">관리사 선택</option>{data.staff.map(row => <option key={row.id} value={row.id}>{row.name}{row.employmentState === "departed" ? " · 퇴사" : ""}</option>)}</select></label>
        <button type="button" className="secondary-button" disabled={locked || editing} onClick={() => { setRules(structuredClone(data.storeRules?.rules ?? emptyRules())); setRulesEditing(true); intent.current = crypto.randomUUID(); }}>매장 기본 기준 설정</button>
        <button type="button" className="secondary-button" disabled={locked || editing} onClick={() => { setError(""); reload().catch(e => setError(e.message)); }}>새 내용 확인</button>
      </div>
      {rulesEditing && <section className="settlement-rule-card"><h3>매장 기본 인센티브</h3><SettlementRulesEditor prefix="매장 기본" value={rules} disabled={busy} onChange={next => { setRules(next); intent.current = crypto.randomUUID(); }} />
        <div className="business-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => setRulesEditing(false)}>기준 설정 취소</button><button type="button" className="primary-button" disabled={busy} onClick={() => work("rules")}>매장 기준 저장</button></div></section>}
      {staffId && !rulesEditing && api.insurance && <StaffInsuranceProfilePanel key={`${actor.id}:${actor.storeId}:${staffId}:${month}`} api={api.insurance} actor={actor} staffId={staffId} staffName={data.staff.find(row => row.id === staffId)?.name} coverageMonth={month}
        currentPayWon={editing ? terms.fixedPay : shown?.snapshot.calculation.fixedPay ?? draft?.terms.fixedPay ?? null} disabled={busy || !!prepared || withholdingOpen || paymentGuard || insuranceOpen} onGuardChange={setInsuranceGuard}
        onProfileLoaded={setPayrollProfile}
        onOpenResults={editing && api.insurance.suggest ? returnFocus => openInsurance(null, returnFocus) : undefined}
        onRequestApply={editing && api.insurance.suggest ? (calculation, returnFocus) => openInsurance(calculation, returnFocus, "review") : undefined} />}
      {!insuranceOpen && insuranceFlow?.changed && <div className="business-actions"><p>저장하지 않은 보험 가져오기 입력을 유지하고 있습니다.</p><button type="button" className="secondary-button" disabled={busy || insuranceLoading} onClick={() => { insuranceSequence.current++; setInsuranceFlow(null); setInsuranceProposal(null); setInsuranceLoading(false); }}>저장하지 않은 가져오기 입력 비우기</button></div>}
      {staffId && !editing && !rulesEditing && <>
        <div className="business-actions"><button type="button" className="primary-button" disabled={busy || paymentGuard || insuranceGuard || insuranceApplyGuard} onClick={() => begin()}>{latest ? "정정본 작성" : "정산표 작성"}</button>
          {draft && !draft.confirmedBySheetId && <button type="button" className="secondary-button" disabled={busy || paymentGuard || insuranceGuard || insuranceApplyGuard} onClick={() => begin(true)}>저장한 초안 이어쓰기</button>}</div>
        {shown ? <section className="settlement-confirmed"><header><h3>{shown.snapshot.staff.name} · {shown.revision}차 확정</h3><label>확정 이력<select aria-label="정산 확정 이력" value={shown.revision} disabled={paymentGuard || insuranceGuard || busy} onChange={e => setSelectedRevision(Number(e.target.value))}>{[...history].reverse().map(row => <option key={row.id} value={row.revision}>{row.revision}차 · {stamp(row.confirmedAt)}</option>)}</select></label></header>
          <p>{stamp(shown.confirmedAt)} · 확정 원문 · 실제 지급 기록은 별도 보관</p>{shown.snapshot.terms.correctionReason && <p>정정 이유: {shown.snapshot.terms.correctionReason}</p>}<SettlementSummary snapshot={shown.snapshot} />
          {api.payments && <StaffPaymentRecordsPanel key={`${actor.id}:${actor.storeId}:${shown.id}`} api={api.payments} payStatements={api.payStatements}
            displayDefaults={staffStatementDisplayDefaults({ issuerName: api.statementIssuerName, staff: data.staff.find(row => row.id === staffId), profile: payrollProfile, month, storeId: actor.storeId })}
            actor={actor} settlement={shown} onGuardChange={setPaymentGuard} />}</section>
          : <p>이 관리사의 {month} 확정표가 없습니다. 다른 직원의 정산액과 합산하지 않습니다.</p>}
      </>}
      {editing && <section aria-label="정산표 작성" className="settlement-editor">
        <header><h3>{data.staff.find(row => row.id === staffId)?.name} · {month}{latest ? ` · ${latest.revision + 1}차 정정 작성` : " · 새 정산표"}</h3></header>
        <div className="settlement-fields"><MoneyField label="고정급·고정보수" value={terms.fixedPay} disabled={busy} onChange={fixedPay => edit({ ...terms, fixedPay })} />
          <label>계산 기준<select aria-label="정산 기준 적용" value={terms.useStoreRules ? "store" : "staff"} disabled={busy} onChange={e => edit({ ...terms, useStoreRules: e.target.value === "store", rules: terms.rules ?? emptyRules() })}><option value="store">매장 기본 기준 사용</option><option value="staff">이 관리사 기준 직접 설정</option></select></label></div>
        {terms.useStoreRules ? <p>매장 기본: {data.storeRules ? modes[data.storeRules.rules.mode] : "아직 설정하지 않았습니다. 기본 기준을 저장하거나 관리사 기준을 선택해주세요."}</p> : <SettlementRulesEditor value={terms.rules} disabled={busy} onChange={rules => edit({ ...terms, rules })} />}
        <AmountLines title="추가 수당" rows={terms.allowances} disabled={busy} onChange={allowances => edit({ ...terms, allowances })} />
        <AmountLines title="공제" rows={terms.deductions} disabled={busy} classifyDeductions={!!terms.withholding || !!terms.insurance || !!terms.bonusSettlement} automaticTax={!!terms.withholding || !!terms.bonusSettlement} managedInsurance={!!terms.insurance} onChange={deductions => edit({ ...terms, deductions })} />
        <StaffInsuranceAppliedReceipt terms={terms} />
        <section className="settlement-withholding-entry" aria-label="자동 계산 공제"><header><div><h3>자동 계산 공제</h3><p>별도 창에서 필요한 정보를 입력하고 소득세·지방소득세를 현재 초안으로 가져옵니다.</p></div><div className="business-actions"><button ref={withholdingOpener} type="button" className="primary-button" aria-haspopup="dialog" aria-expanded={withholdingOpen && withholdingMode === "tax"} disabled={busy} onClick={() => work("withholding")}>자동 공제 계산 창 열기</button>{api.monthlyNetTarget && api.insurance && <button ref={monthlyNetOpener} type="button" className="primary-button" aria-haspopup="dialog" aria-expanded={withholdingOpen && withholdingMode === "monthly"} disabled={busy} onClick={() => workMonthlyNet("open")}>월급 실수령 맞추기</button>}</div></header>
          {automaticTax ? <><StaffWithholdingResult result={automaticTax} basisGrossWon={terms.withholding.basisGrossWon} /><p className="settlement-note">위 금액은 가져올 당시 기준입니다. 지급 구성이나 실적이 바뀌었다면 계산 창에서 다시 계산합니다. 추가하는 수동 공제는 보험료 또는 기타로 구분합니다.</p><button type="button" className="secondary-button" disabled={busy} onClick={() => { const next = { ...terms }; delete next.withholding; edit(next); setWithholdingDraft(null); }}>자동 계산 공제 제외</button></> : terms.bonusSettlement ? <p>상여 계산의 세금을 반영했습니다. 상여 금액이나 지급 구성이 바뀌면 아래 상여 창에서 다시 계산합니다.</p> : <p>자동 공제 미반영 · 소득 구분을 확인하기 전 세액을 0원으로 채우지 않습니다.</p>}
        </section>
        <StaffMonthlyNetReceipt receipt={terms.monthlyNetTarget} />
        <StaffBonusNetReceipt receipt={terms.bonusSettlement?.netTarget} />
        {api.bonus && <StaffBonusNetTargetPanel key={`${actor.id}:${actor.storeId}:${staffId}:${month}`} api={api} actor={actor} input={input} staffName={data.staff.find(row => row.id === staffId)?.name}
          disabled={busy || withholdingOpen || insuranceOpen || insuranceGuard} onGuardChange={setBonusGuard}
          onInsurance={api.insurance?.suggest ? returnFocus => openInsurance(null, returnFocus) : undefined}
          onApply={next => { edit(next.terms); setPrepared(next.prepared); setChecked(false); setMessage("추가 상여와 세금·이번 공제를 현재 정산으로 가져왔습니다. 아래 계산 검토에서 초안 저장·확정을 이어갈 수 있습니다. 실제 지급 기록은 바뀌지 않았습니다."); }} />}
        <p className="settlement-note">보험료는 보험 계산 결과에서 가져오고, 그 밖의 공제는 확인한 금액을 입력합니다. 실제 송금·세금 신고는 실행하지 않습니다.</p>
        {latest && <label>정정 이유<textarea aria-label="정산 정정 이유" maxLength={1000} value={terms.correctionReason} disabled={busy} onChange={e => edit({ ...terms, correctionReason: e.target.value })} /></label>}
        <div className="business-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => work("draft")}>초안 저장</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => work("preview")}>계산 검토</button>
          <button type="button" className="secondary-button" disabled={busy || insuranceApplyGuard || bonusGuard} onClick={() => { if (dirty && !window.confirm("저장하지 않은 정산 입력을 버리고 닫을까요? 저장한 초안과 확정본은 남습니다.")) return; setEditing(false); setDirty(false); setPrepared(null); setChecked(false); }}>작성 닫기</button></div>
        {prepared && <section className="settlement-review" aria-label="정산 계산 검토"><h3>확정 전 검토</h3><SettlementSummary snapshot={prepared.snapshot} />
          <label className="settlement-check"><input type="checkbox" checked={checked} disabled={busy} onChange={e => setChecked(e.target.checked)} />실적 반영 상태·수당 기준·공제액을 확인했습니다.</label>
          <button type="button" className="primary-button" disabled={busy || !checked} onClick={() => work("confirm")}>{busy ? "처리 중…" : latest ? "정정표 확정" : "정산표 확정"}</button>
        </section>}
      </section>}
      {withholdingOpen && (withholdingMode === "monthly" ? monthlyNetDraft : withholdingPrepared && withholdingDraft) && <StaffWithholdingDialog staffName={data.staff.find(row => row.id === staffId)?.name} month={month} basisGrossWon={withholdingPrepared?.snapshot.calculation.gross} deductions={terms.deductions} draft={withholdingDraft} busy={busy} error={withholdingError} returnFocusRef={calculationOpener}
        mode={withholdingMode} onModeChange={api.monthlyNetTarget && api.insurance ? mode => { if (mode !== withholdingMode) mode === "monthly" ? workMonthlyNet("open") : work("withholding"); } : undefined}
        monthlyContent={({ firstInput }) => <StaffMonthlyNetContent draft={monthlyNetDraft} terms={terms} result={monthlyNetResult} sourceSummary={monthlyNetSource} busy={busy} error={withholdingError} firstInput={firstInput} focusVersion={monthlyNetFocusVersion}
          basisChanged={monthlyNetNeedsRefresh || monthlyNetBasisChanged(monthlyNetDraft, payrollProfile)} canApply={canApplyStaffMonthlyNet(monthlyNetResult, monthlyNetRequest, input(), monthlyNetDraft)}
          onChange={editMonthlyNet} onCalculate={() => workMonthlyNet("calculate")} onApply={() => workMonthlyNet("apply")} onRefreshBasis={() => workMonthlyNet("refresh-basis")}
          onOpenInsurance={api.insurance?.suggest ? () => { setWithholdingOpen(false); openInsurance(null, calculationOpener.current); } : undefined} />}
        onChange={next => { setWithholdingDraft(next); setWithholdingError(""); setDirty(true); }} onClose={() => setWithholdingOpen(false)} onApply={value => work("apply-withholding", value)} />}
      {insuranceOpen && insuranceFlow && <StaffInsuranceApplyDialog staffName={data.staff.find(row => row.id === staffId)?.name} month={month} calculation={insuranceFlow.calculation} view={insuranceView} draft={insuranceFlow.draft} proposal={insuranceProposal}
        records={insuranceRecords} sourceLoaded={insuranceSourceLoaded} proposalFresh={insuranceProposalFresh} busy={busy} refreshing={insuranceLoading} error={insuranceError} message={insuranceMessage}
        onClose={() => { insuranceSequence.current++; setInsuranceOpen(false); setInsuranceLoading(false); }} onView={view => { insuranceSequence.current++; setInsuranceLoading(false); setInsuranceView(view); }} onChange={changeInsurance} onRefresh={refreshInsurance} onApply={applyInsurance} />}
    </>}
  </section>;
}
