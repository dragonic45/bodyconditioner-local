import { isMasterStoreActor } from "./domain/masterStoreAccess.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowsClockwise,
  CalendarCheck,
  CheckCircle,
  ClockCounterClockwise,
  Coins,
  Eye,
  LockKey,
  PencilSimple,
  Plus,
  Receipt,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Ticket,
  UserCircle,
  Wallet,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  BENEFIT_ACTION_LABELS,
  BENEFIT_REASON_OPTIONS,
  BENEFIT_TYPE_META,
  EXTRA_CARE_RULE_OPTIONS,
  buildMileageUiContract,
  buildMixedDeductionPreview,
  buildSafeCustomerBenefitStatement,
  calculateExtraCareGuidance,
  calculateMembershipUsage,
  createBenefitIntentId,
  describeExtraCareRule,
  filterBenefitCustomers,
  filterCustomerBenefitAccounts,
  filterCustomerBenefitLedger,
  formatBenefitDate,
  formatBenefitPeriod,
  formatBenefitValue,
  formatBenefitRemaining,
  getBenefitAvailability,
  getBenefitErrorMessage,
  getBenefitTypeMeta,
  getLedgerEntryActions,
  getProgramLabel,
  isBenefitManager,
} from "./benefits.js";
import { CustomerSalesPanel } from "./CustomerSalesPanel.jsx";
import { BenefitSyncStatus } from "./BenefitSyncStatus.jsx";
import { BENEFIT_USAGE_WARNING_POLICY, isBenefitUsageEntry } from "./domain/benefitUsagePolicy.js";
import { MoneyField } from "./MoneyField.jsx";
import { formatWonWithHint } from "./money.js";
import "./benefits.css";

const NOOP = () => {};

const TYPE_ICONS = {
  balance: Wallet,
  pass: Ticket,
  membership: CalendarCheck,
  mileage: Star,
};

function BenefitTypeIcon({ type, size = 22 }) {
  const Icon = TYPE_ICONS[type] ?? Coins;
  return <Icon size={size} weight="duotone" aria-hidden="true" />;
}

function NumberField({ label, value, onChange, unit, min, step = "any", required = false, disabled = false, hint = null }) {
  if (unit === "원") {
    return (
      <MoneyField
        label={label}
        draft={value}
        min={Number(min ?? 0)}
        required={required}
        disabled={disabled}
        className="benefit-field"
        note={hint}
        onDraftChange={(nextDraft) => onChange(nextDraft)}
      />
    );
  }

  return (
    <label className="benefit-field">
      <span>{label}{required && <em>필수</em>}</span>
      <span className="benefit-number-input">
        <input
          type="number"
          inputMode="decimal"
          min={min}
          step={step}
          value={value}
          required={required}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        {unit && <small>{unit}</small>}
      </span>
      {hint && <small className="benefit-field-hint">{hint}</small>}
    </label>
  );
}

function MutationMessage({ error, message }) {
  if (!error && !message) return null;
  return (
    <div className={`benefit-form-message ${error ? "error" : "success"}`} role={error ? "alert" : "status"}>
      {error ? <WarningCircle size={19} weight="fill" /> : <CheckCircle size={19} weight="fill" />}
      <span>{error || message}</span>
    </div>
  );
}

function useBenefitMutation({ onSuccess = NOOP, refresh = null } = {}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function run(work, successMessage) {
    if (saving) return false;
    setSaving(true);
    setError("");
    try {
      await work();
      onSuccess(successMessage);
      return true;
    } catch (caught) {
      setError(getBenefitErrorMessage(caught));
      if (caught?.code === "STALE_REVISION" && typeof refresh === "function") {
        try {
          await refresh();
        } catch {
          // The original mutation error remains the actionable message.
        }
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  return { saving, error, setError, run };
}

function BenefitDialog({ title, eyebrow, children, onClose, saving = false }) {
  const closeButtonRef = useRef(null);
  const dialogRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const savingRef = useRef(saving);
  onCloseRef.current = onClose;
  savingRef.current = saving;

  useEffect(() => {
    closeButtonRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !savingRef.current) onCloseRef.current();
      if (event.key === "Tab") {
        const focusable = [...(dialogRef.current?.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])") ?? [])]
          .filter((element) => element.getClientRects().length > 0);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="benefit-drawer-backdrop" role="presentation" onMouseDown={() => !saving && onClose()}>
      <section
        ref={dialogRef}
        className="benefit-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="benefit-drawer-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="benefit-drawer-header">
          <div><span className="eyebrow">{eyebrow}</span><h2 id="benefit-drawer-title">{title}</h2></div>
          <button ref={closeButtonRef} className="benefit-icon-button" type="button" onClick={onClose} disabled={saving} aria-label={`${title} 닫기`}><X size={22} /></button>
        </header>
        <div className="benefit-drawer-body">{children}</div>
      </section>
    </div>
  );
}

/**
 * 원장·실장 전용 전역 정책 편집기입니다. 저장 권한은 UI와 데이터 계층에서 모두 확인합니다.
 */
export function BenefitPolicySettings({
  role = "therapist",
  actor = null,
  settings = {},
  saveReturnBenefitSettings = null,
  notify = NOOP,
  onSaved = NOOP,
}) {
  const effectiveRole = actor?.role ?? role;
  const canManage = isBenefitManager(effectiveRole);
  const longAbsenceDays = settings?.returnCycles?.longAbsenceDays ?? 90;
  const mixedDeductionEnabled = settings?.benefits?.mixedDeductionEnabled ?? true;
  const [draft, setDraft] = useState({ longAbsenceDays, mixedDeductionEnabled });
  const { saving, error, setError, run } = useBenefitMutation({
    onSuccess: (message) => notify(message),
  });

  useEffect(() => {
    setDraft({ longAbsenceDays, mixedDeductionEnabled });
  }, [longAbsenceDays, mixedDeductionEnabled]);

  if (!canManage) return null;
  const connected = Boolean(actor?.id && typeof saveReturnBenefitSettings === "function");

  async function submit(event) {
    event.preventDefault();
    const days = Number(draft.longAbsenceDays);
    if (!Number.isInteger(days) || days <= 0) {
      setError("장기 미방문 기준은 1일 이상의 정수로 입력하세요.");
      return;
    }
    await run(async () => {
      const result = await saveReturnBenefitSettings({
        longAbsenceDays: days,
        mixedDeductionEnabled: draft.mixedDeductionEnabled,
      }, actor);
      onSaved(result?.settings ?? null);
    }, "재방문·혜택 운영 정책을 저장했습니다.");
  }

  return (
    <section className="settings-card benefit-policy-card">
      <div className="settings-card-heading">
        <SlidersHorizontal size={23} />
        <div><h2>재방문·혜택 운영 정책</h2><p>전 매장에 적용되는 기준이며 원장·실장만 변경할 수 있습니다.</p></div>
        <span className="benefit-manager-badge"><ShieldCheck size={16} /> 원장·실장 전용</span>
      </div>
      <form onSubmit={submit}>
        <div className="benefit-policy-grid">
          <NumberField
            label="장기 미방문 추천 기준"
            value={draft.longAbsenceDays}
            min="1"
            step="1"
            unit="일"
            required
            disabled={saving}
            onChange={(value) => setDraft((current) => ({ ...current, longAbsenceDays: value }))}
            hint="고객 상태를 자동 변경하지 않고 새 관리주기 추천에만 사용합니다."
          />
          <label className="benefit-policy-toggle">
            <input
              type="checkbox"
              checked={draft.mixedDeductionEnabled}
              disabled={saving}
              onChange={(event) => setDraft((current) => ({ ...current, mixedDeductionEnabled: event.target.checked }))}
            />
            <span><strong>한 방문 복합차감 허용</strong><small>이용권·마일리지·내부 잔액 등 여러 출처를 원자적으로 함께 차감합니다.</small></span>
          </label>
        </div>
        <div className="benefit-policy-note">
          <CalendarCheck size={20} />
          <p><strong>기간정액제 규칙은 고객별 정액제 등록 화면에서 설정합니다.</strong><span>포함 프로그램, 유효기간, 월·기간 이용 한도와 추가관리 규칙이 각 계정에 저장됩니다.</span></p>
        </div>
        {!connected && <div className="benefit-connection-note"><LockKey size={18} /><span>정책 저장 연결 전입니다. 공통 진입부에서 직원 actor와 저장 함수를 전달하면 활성화됩니다.</span></div>}
        <MutationMessage error={error} />
        <div className="benefit-policy-actions">
          <span>{draft.mixedDeductionEnabled ? "복합차감 허용" : "단일 출처만 허용"} · 장기 공백 {draft.longAbsenceDays || "—"}일</span>
          <button className="primary-button compact" type="submit" disabled={!connected || saving}>{saving ? "저장 중" : "운영 정책 저장"}</button>
        </div>
      </form>
    </section>
  );
}

function AccountConditions({ account, programs, accounts, ledgerEntries }) {
  const availability = getBenefitAvailability(account, { ledgerEntries });
  const usage = account.type === "membership" ? calculateMembershipUsage(account, ledgerEntries) : null;
  return (
    <div className="benefit-account-conditions">
      {["pass", "membership"].includes(account.type) && (
        <p><span>포함 관리</span><strong>{account.programIds?.length ? account.programIds.map((id) => getProgramLabel(programs, id, id)).join(" · ") : "모든 프로그램"}</strong></p>
      )}
      {(account.validFrom || account.validUntil) && <p><span>유효기간</span><strong>{formatBenefitPeriod(account)}</strong></p>}
      {account.type === "membership" && (
        <>
          <p><span>월 이용</span><strong>{usage.monthly}회 / {account.monthlyLimit ?? "제한 없음"}{account.monthlyLimit !== null && account.monthlyLimit !== undefined ? "회" : ""}</strong></p>
          <p><span>기간 이용</span><strong>{usage.period}회 / {account.periodLimit ?? "제한 없음"}{account.periodLimit !== null && account.periodLimit !== undefined ? "회" : ""}</strong></p>
          <p className="extra-rule"><span>추가관리</span><strong>{describeExtraCareRule(account.extraCareRule, accounts)}</strong></p>
        </>
      )}
      <span className={`benefit-state-chip ${availability.available ? "available" : "unavailable"}`}>
        {availability.available ? <CheckCircle size={15} weight="fill" /> : <WarningCircle size={15} weight="fill" />}{availability.label}
      </span>
    </div>
  );
}

function BenefitAccountCard({ account, accounts, ledgerEntries, programs, onAdjust }) {
  const meta = getBenefitTypeMeta(account.type);
  const recentEntry = ledgerEntries.find((entry) => entry.accountId === account.id);
  const adjustLabel = account.type === "mileage" ? "마일리지 지급·조정" : "지급·조정";
  return (
    <article className={`benefit-account-card type-${account.type}`}>
      <header>
        <span className="benefit-type-icon"><BenefitTypeIcon type={account.type} /></span>
        <div><small>{meta.label}</small><h3>{account.name}</h3></div>
        <button type="button" disabled={account.syncWritable === false} onClick={() => onAdjust(account.id)}><PencilSimple size={17} /> {adjustLabel}</button>
      </header>
      <div className="benefit-current-value">
        <span>현재 잔여</span><strong>{formatBenefitRemaining(account, account.currentValue)}</strong>
        <small>등록 {formatBenefitValue(account, account.initialValue)}</small>
      </div>
      <AccountConditions account={account} programs={programs} accounts={accounts} ledgerEntries={ledgerEntries} />
      <footer>
        <span>최근 변동</span>
        <strong>{recentEntry ? `${formatBenefitDate(recentEntry.occurredAt ?? recentEntry.createdAt, "날짜 없음")} · ${BENEFIT_ACTION_LABELS[recentEntry.action] ?? recentEntry.action}` : "내역 없음"}</strong>
      </footer>
    </article>
  );
}

function CustomerBenefitStatement({ customer, statement, onExit }) {
  return (
    <section className="customer-benefit-statement" aria-label={`${customer?.name ?? "고객"} 이용 혜택 확인`}>
      <header className="customer-statement-header">
        <button type="button" onClick={onExit}><ArrowLeft size={20} /> 직원 화면으로 돌아가기</button>
        <div><span className="eyebrow">BODY CONDITIONER</span><h1>{customer?.name ? `${customer.name} 고객님 이용 혜택` : "이용 혜택 확인"}</h1><p>현재 남은 이용 혜택과 날짜별 이용 내역입니다.</p></div>
        <span className="customer-readonly-chip"><Eye size={17} /> 읽기 전용</span>
      </header>
      <div className="customer-statement-notice"><Receipt size={20} /><strong>{statement.notice}</strong></div>

      <section className="customer-statement-section">
        <div className="customer-section-title"><h2>현재 이용 혜택</h2><span>{statement.benefits.length}개</span></div>
        {statement.benefits.length === 0 ? (
          <div className="benefit-empty compact"><Wallet size={30} weight="duotone" /><strong>현재 표시할 혜택이 없습니다.</strong></div>
        ) : (
          <div className="customer-benefit-grid">
            {statement.benefits.map((benefit) => (
              <article key={benefit.id} className={`type-${benefit.type}`}>
                <span className="benefit-type-icon"><BenefitTypeIcon type={benefit.type} /></span>
                <small>{getBenefitTypeMeta(benefit.type).label}</small>
                <h3>{benefit.name}</h3>
                <strong>{formatBenefitValue(benefit, benefit.currentValue)}</strong>
                {(benefit.validFrom || benefit.validUntil) && <p>{formatBenefitPeriod(benefit)}</p>}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="customer-statement-section">
        <div className="customer-section-title"><h2>날짜별 이용 내역</h2><span>{statement.deductions.length}건</span></div>
        {statement.deductions.length === 0 ? (
          <div className="benefit-empty compact"><ClockCounterClockwise size={30} weight="duotone" /><strong>표시할 이용 내역이 없습니다.</strong></div>
        ) : (
          <div className="customer-deduction-list">
            {statement.deductions.map((deduction) => (
              <article key={deduction.id}>
                <time dateTime={deduction.date}>{formatBenefitDate(deduction.date, "날짜 없음")}</time>
                <div><strong>{deduction.programName || "관리 프로그램"}</strong><span>{getBenefitTypeMeta(deduction.benefitType).shortLabel}</span></div>
                <strong>-{formatBenefitValue({ type: deduction.benefitType, unit: deduction.unit }, deduction.quantity)}</strong>
              </article>
            ))}
          </div>
        )}
      </section>
    </section>
  );
}

function CustomerMasterList({
  customers,
  selectedCustomerId,
  query,
  onQueryChange,
  onSelect,
  visits,
  benefitAccounts,
  benefitSync,
}) {
  const filteredCustomers = useMemo(() => filterBenefitCustomers(customers, query), [customers, query]);
  const hasCustomers = customers.length > 0;
  const [open, setOpen] = useState(false);
  const selectedCustomer = customers.find(row => String(row.id) === selectedCustomerId);
  return (
    <aside className="benefit-customer-master" aria-label="이용 혜택 고객 목록">
      <button type="button" className="benefit-customer-switch" aria-expanded={open || !selectedCustomer} onClick={() => setOpen(value => !value)}><span><strong>{selectedCustomer?.name ?? '고객 선택'}</strong><small>{selectedCustomer?.phone ?? ''}</small></span><span>{open ? '검색 닫기' : '고객 검색·변경'}</span></button>
      <div hidden={!open && !!selectedCustomer}>
      <div className="benefit-customer-search">
        <label>
          <span>고객 검색</span>
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="이름 또는 전화번호"
            aria-label="이름 또는 전화번호로 고객 검색"
          />
        </label>
      </div>
      {!hasCustomers ? (
        <div className="benefit-customer-empty">
          <UserCircle size={30} weight="duotone" />
          <strong>표시할 고객이 없습니다.</strong>
          <span>고객 목록 연결 후 이 화면 안에서 독립 조회할 수 있습니다.</span>
        </div>
      ) : filteredCustomers.length === 0 ? (
        <div className="benefit-customer-empty">
          <UserCircle size={30} weight="duotone" />
          <strong>검색 결과가 없습니다.</strong>
          <span>이름이나 전화번호 숫자를 다시 확인하세요.</span>
        </div>
      ) : (
        <div className="benefit-customer-list" role="listbox" aria-label="혜택 조회 고객 선택">
          {(query.trim() ? filteredCustomers : []).map((candidate) => {
            const id = String(candidate.id ?? "");
            const selected = id === selectedCustomerId;
            const visitCount = visits.filter((visit) => !visit.deletedAt && String(visit.customerId) === id).length;
            // Use the same read projection as the detail. A missing view is not
            // zero, and received accounts must not be added to their local copies.
            const source = benefitSync ? benefitSync.views?.[id]?.accounts : benefitAccounts;
            const accountCount = Array.isArray(source) ? filterCustomerBenefitAccounts(source, id).length : null;
            return (
              <button
                key={id}
                type="button"
                role="option"
                aria-selected={selected}
                className={selected ? "selected" : ""}
                onClick={() => { onSelect(id); setOpen(false); onQueryChange(''); }}
              >
                <span>
                  <strong>{candidate.name ?? "이름 없음"}</strong>
                  <small>{candidate.phone ?? candidate.phoneNormalized ?? "전화번호 없음"}</small>
                </span>
                <em>{visitCount}방문 · {accountCount === null ? "혜택 확인 전" : `혜택 ${accountCount}`}</em>
              </button>
            );
          })}
          {!query.trim() && <p className="benefit-customer-empty">이름·연락처로 찾으세요. 전체 목록은 ‘고객’ 메뉴에 있습니다.</p>}
        </div>
      )}
      </div>
    </aside>
  );
}

function makeRegistrationDraft(initialType = "balance") {
  const type = BENEFIT_TYPE_META[initialType] ? initialType : "balance";
  return {
    intentId: createBenefitIntentId("register-benefit"),
    type,
    name: type === "mileage" ? "마일리지" : "",
    initialValue: "",
    programIds: [],
    validFrom: "",
    validUntil: "",
    monthlyLimit: "",
    periodLimit: "",
    extraCareType: "none",
    extraCareValue: "",
    extraCareSourceAccountId: "",
    reasonNote: "",
  };
}

function RegisterBenefitForm({
  customerId,
  programs,
  accounts,
  actor,
  registerBenefitAccount,
  initialType = "balance",
  onSuccess,
  onDirtyChange,
}) {
  const [draft, setDraft] = useState(() => makeRegistrationDraft(initialType));
  const { saving, error, setError, run } = useBenefitMutation({ onSuccess });
  const connected = Boolean(customerId && actor?.id && typeof registerBenefitAccount === "function");
  const visiblePrograms = programs.filter((program) => !program.deletedAt && program.active !== false);
  const balanceAccounts = accounts.filter((account) => account.type === "balance" && account.status === "active");

  function patch(field, value) {
    onDirtyChange(true);
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function toggleProgram(programId) {
    onDirtyChange(true);
    setDraft((current) => ({
      ...current,
      programIds: current.programIds.includes(String(programId))
        ? current.programIds.filter((id) => id !== String(programId))
        : [...current.programIds, String(programId)],
    }));
  }

  function validate() {
    if (!draft.name.trim()) return "혜택 이름을 입력하세요.";
    const initialValue = Number(draft.initialValue);
    if (draft.initialValue === "" || !Number.isFinite(initialValue) || initialValue < 0) return "등록 금액·횟수·마일리지는 0 이상으로 입력하세요.";
    if (["pass", "membership"].includes(draft.type) && draft.programIds.length === 0) return "사용 가능한 프로그램을 한 개 이상 선택하세요.";
    if (draft.validFrom && draft.validUntil && draft.validFrom > draft.validUntil) return "유효기간 시작일은 종료일보다 늦을 수 없습니다.";
    if (draft.type === "membership" && (!draft.validFrom || !draft.validUntil)) return "기간정액제의 시작일과 종료일을 모두 입력하세요.";
    if (draft.monthlyLimit !== "" && (!Number.isInteger(Number(draft.monthlyLimit)) || Number(draft.monthlyLimit) < 0)) return "월 이용 한도는 0 이상의 정수로 입력하세요.";
    if (draft.periodLimit !== "" && (!Number.isInteger(Number(draft.periodLimit)) || Number(draft.periodLimit) < 0)) return "기간 이용 한도는 0 이상의 정수로 입력하세요.";
    if (draft.extraCareType !== "none") {
      const value = Number(draft.extraCareValue);
      if (draft.extraCareValue === "" || !Number.isFinite(value) || value < 0) return "추가관리 할인·차감 값을 입력하세요.";
      if (draft.extraCareType === "percentage_discount" && value > 100) return "정률 할인은 0~100%로 입력하세요.";
      if (draft.extraCareType === "balance_deduction" && !draft.extraCareSourceAccountId) return "추가관리 차감에 사용할 내부 잔액을 선택하세요.";
    }
    return "";
  }

  async function submit(event) {
    event.preventDefault();
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    const extraCareRule = draft.type === "membership"
      ? {
          type: draft.extraCareType,
          ...(draft.extraCareType === "none" ? {} : { value: Number(draft.extraCareValue) }),
          ...(draft.extraCareType === "balance_deduction" ? { sourceAccountId: draft.extraCareSourceAccountId } : {}),
        }
      : null;
    await run(() => registerBenefitAccount({
      customerId,
      intentId: draft.intentId,
      type: draft.type,
      name: draft.name.trim(),
      initialValue: Number(draft.initialValue),
      programIds: ["pass", "membership"].includes(draft.type) ? draft.programIds : [],
      validFrom: draft.validFrom || null,
      validUntil: draft.validUntil || null,
      monthlyLimit: draft.type === "membership" && draft.monthlyLimit !== "" ? Number(draft.monthlyLimit) : null,
      periodLimit: draft.type === "membership" && draft.periodLimit !== "" ? Number(draft.periodLimit) : null,
      extraCareRule,
      reasonCode: "registration",
      reasonNote: draft.reasonNote.trim(),
    }, actor), `${draft.name.trim()} 혜택을 등록했습니다.`);
  }

  const unit = getBenefitTypeMeta(draft.type).unit === "session" ? "회" : draft.type === "mileage" ? "P" : "원";
  return (
    <form className="benefit-action-form" onSubmit={submit}>
      <section className="benefit-form-section">
        <div className="benefit-form-section-title"><span>1</span><div><h3>혜택 유형</h3><p>고객에게 적용할 내부 이용 혜택을 선택합니다.</p></div></div>
        <div className="benefit-type-options">
          {Object.entries(BENEFIT_TYPE_META).map(([type, meta]) => (
            <button key={type} type="button" className={draft.type === type ? "selected" : ""} aria-pressed={draft.type === type} onClick={() => patch("type", type)}>
              <BenefitTypeIcon type={type} /><span><strong>{meta.shortLabel}</strong><small>{meta.label}</small></span>{draft.type === type && <CheckCircle size={18} weight="fill" />}
            </button>
          ))}
        </div>
      </section>

      <section className="benefit-form-section">
        <div className="benefit-form-section-title"><span>2</span><div><h3>기본 조건</h3><p>등록값은 변경 내역에 남고 직접 덮어쓰지 않습니다.</p></div></div>
        <div className="benefit-form-grid">
          <label className="benefit-field full"><span>혜택 이름<em>필수</em></span><input value={draft.name} onChange={(event) => patch("name", event.target.value)} placeholder={getBenefitTypeMeta(draft.type).label} /></label>
          <NumberField label="최초 등록값" value={draft.initialValue} min="0" unit={unit} required disabled={saving} onChange={(value) => patch("initialValue", value)} />
          <label className="benefit-field"><span>시작일</span><input type="date" value={draft.validFrom} onChange={(event) => patch("validFrom", event.target.value)} /></label>
          <label className="benefit-field"><span>종료일</span><input type="date" value={draft.validUntil} onChange={(event) => patch("validUntil", event.target.value)} /></label>
          <label className="benefit-field full"><span>등록 메모</span><textarea value={draft.reasonNote} onChange={(event) => patch("reasonNote", event.target.value)} placeholder="필요한 경우에만 짧게 기록" /></label>
        </div>
      </section>

      {["pass", "membership"].includes(draft.type) && (
        <section className="benefit-form-section">
          <div className="benefit-form-section-title"><span>3</span><div><h3>포함 프로그램</h3><p>전역 프로그램이나 가격을 바꾸지 않고 이 혜택에 포함할 기존 프로그램만 선택합니다.</p></div></div>
          {visiblePrograms.length === 0 ? <div className="benefit-inline-empty">선택 가능한 프로그램이 없습니다.</div> : (
            <div className="benefit-program-options">
              {visiblePrograms.map((program) => {
                const selected = draft.programIds.includes(String(program.id));
                return <button key={program.id} type="button" className={selected ? "selected" : ""} aria-pressed={selected} onClick={() => toggleProgram(program.id)}><span>{program.category || "관리"}</span><strong>{program.name}</strong>{selected && <CheckCircle size={17} weight="fill" />}</button>;
              })}
            </div>
          )}
        </section>
      )}

      {draft.type === "membership" && (
        <section className="benefit-form-section">
          <div className="benefit-form-section-title"><span>4</span><div><h3>기간정액제 규칙</h3><p>이 고객의 포함 범위, 이용 한도와 추가관리 적용 기준을 기록합니다.</p></div></div>
          <div className="benefit-form-grid">
            <NumberField label="월 이용 한도" value={draft.monthlyLimit} min="0" step="1" unit="회" onChange={(value) => patch("monthlyLimit", value)} hint="비워두면 월 한도를 적용하지 않습니다." />
            <NumberField label="전체 기간 이용 한도" value={draft.periodLimit} min="0" step="1" unit="회" onChange={(value) => patch("periodLimit", value)} hint="비워두면 기간 한도를 적용하지 않습니다." />
            <label className="benefit-field full"><span>한도 초과 추가관리 규칙</span><select value={draft.extraCareType} onChange={(event) => patch("extraCareType", event.target.value)}>{EXTRA_CARE_RULE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            {draft.extraCareType !== "none" && <NumberField label={draft.extraCareType === "percentage_discount" ? "할인율" : "차감 기준"} value={draft.extraCareValue} min="0" unit={draft.extraCareType === "percentage_discount" ? "%" : "원"} required onChange={(value) => patch("extraCareValue", value)} />}
            {draft.extraCareType === "balance_deduction" && <label className="benefit-field"><span>차감할 내부 잔액<em>필수</em></span><select value={draft.extraCareSourceAccountId} onChange={(event) => patch("extraCareSourceAccountId", event.target.value)}><option value="">선택하세요</option>{balanceAccounts.map((account) => <option key={account.id} value={account.id}>{account.name} · {formatBenefitValue(account, account.currentValue)}</option>)}</select></label>}
          </div>
        </section>
      )}

      <MutationMessage error={error} />
      {!connected && <div className="benefit-connection-note"><LockKey size={18} /> 고객·직원·등록 저장 함수 연결 후 사용할 수 있습니다.</div>}
      <div className="benefit-form-actions"><span>저장 실패 시 입력값과 동일 intent를 유지해 중복 등록을 막습니다.</span><button className="primary-button" type="submit" disabled={!connected || saving}>{saving ? "저장 중" : "혜택 등록"}</button></div>
    </form>
  );
}

function makeAdjustmentDraft(initialAccountId = "") {
  return {
    intentId: createBenefitIntentId("adjust-benefit"),
    accountId: initialAccountId,
    action: "grant",
    direction: "increase",
    amount: "",
    reasonCode: "service-discretion",
    reasonNote: "",
    approveNegative: false,
    approvalReason: "",
  };
}

function AdjustmentForm({
  customerId,
  accounts,
  actor,
  initialAccountId,
  postBenefitAdjustment,
  onSuccess,
  onDirtyChange,
  refresh,
}) {
  const [draft, setDraft] = useState(() => makeAdjustmentDraft(initialAccountId || accounts[0]?.id || ""));
  const { saving, error, setError, run } = useBenefitMutation({ onSuccess, refresh });
  const selectedAccount = accounts.find((account) => account.id === draft.accountId) ?? null;
  const manager = isBenefitManager(actor?.role);
  const amount = Number(draft.amount);
  const delta = draft.action === "grant" || draft.direction === "increase" ? amount : -amount;
  const afterValue = selectedAccount && Number.isFinite(delta) ? Number(selectedAccount.currentValue) + delta : null;
  const needsApproval = afterValue !== null && afterValue < 0;
  const approvalReady = needsApproval && manager && draft.approveNegative && draft.approvalReason.trim();
  const connected = Boolean(customerId && actor?.id && typeof postBenefitAdjustment === "function");

  function patch(field, value) {
    onDirtyChange(true);
    setDraft((current) => ({ ...current, [field]: value }));
  }

  async function submit(event) {
    event.preventDefault();
    if (!selectedAccount) return setError("지급·조정할 혜택을 선택하세요.");
    if (draft.amount === "" || !Number.isFinite(amount) || amount <= 0) return setError("0보다 큰 지급·조정량을 입력하세요.");
    if (draft.action === "adjust" && !draft.reasonCode) return setError("조정 사유를 선택하세요.");
    if (draft.action === "adjust" && draft.reasonCode === "other" && !draft.reasonNote.trim()) return setError("기타 조정 사유의 메모를 입력하세요.");
    if (needsApproval && !approvalReady) return setError(manager ? "음수 예외 승인과 승인 사유를 확인하세요." : "잔여량이 부족하여 원장·실장 승인이 필요합니다.");
    await run(() => postBenefitAdjustment({
      customerId,
      accountId: selectedAccount.id,
      intentId: draft.intentId,
      expectedRevision: selectedAccount.revision,
      action: draft.action,
      delta,
      reasonCode: draft.action === "grant" ? "service-discretion" : draft.reasonCode,
      reasonNote: draft.reasonNote.trim(),
      ...(needsApproval ? {
        allowNegative: true,
        negativeApproval: { approver: actor, reason: draft.approvalReason.trim() },
      } : {}),
    }, actor), `${selectedAccount.name}에 ${formatBenefitValue(selectedAccount, delta, { signed: true })} ${draft.action === "grant" ? "지급" : "조정"}했습니다.`);
  }

  return (
    <form className="benefit-action-form" onSubmit={submit}>
      <section className="benefit-form-section">
        <div className="benefit-form-section-title"><span>1</span><div><h3>대상과 동작</h3><p>지급은 추가만, 조정은 운영상 증감 모두 변경 기록로 남깁니다.</p></div></div>
        {accounts.length === 0 ? <div className="benefit-inline-empty">먼저 혜택 계정을 등록하세요.</div> : (
          <div className="benefit-form-grid">
            <label className="benefit-field full"><span>혜택 계정<em>필수</em></span><select value={draft.accountId} onChange={(event) => patch("accountId", event.target.value)}>{accounts.map((account) => <option key={account.id} value={account.id}>{getBenefitTypeMeta(account.type).shortLabel} · {account.name} · {formatBenefitValue(account, account.currentValue)}</option>)}</select></label>
            <label className="benefit-field"><span>동작</span><select value={draft.action} onChange={(event) => patch("action", event.target.value)}><option value="grant">지급</option><option value="adjust">조정</option></select></label>
            {draft.action === "adjust" && <label className="benefit-field"><span>증감 방향</span><select value={draft.direction} onChange={(event) => patch("direction", event.target.value)}><option value="increase">증액·추가</option><option value="decrease">감액·회수</option></select></label>}
            <NumberField label={draft.action === "grant" ? "지급량" : "조정량"} value={draft.amount} min="0" unit={selectedAccount?.unit === "session" ? "회" : selectedAccount?.unit === "point" ? "P" : "원"} required onChange={(value) => patch("amount", value)} />
          </div>
        )}
      </section>

      {selectedAccount && (
        <section className="benefit-change-preview" aria-label="지급 조정 미리보기">
          <div><span>변경 전</span><strong>{formatBenefitValue(selectedAccount, selectedAccount.currentValue)}</strong></div>
          <ArrowsClockwise size={22} />
          <div className={needsApproval ? "negative" : ""}><span>변경 후</span><strong>{afterValue === null ? "—" : formatBenefitValue(selectedAccount, afterValue)}</strong></div>
        </section>
      )}

      {draft.action === "adjust" && (
        <section className="benefit-form-section">
          <div className="benefit-form-section-title"><span>2</span><div><h3>조정 사유</h3><p>게시된 값을 덮어쓰지 않고 사유를 가진 새 변동으로 기록합니다.</p></div></div>
          <div className="benefit-form-grid">
            <label className="benefit-field"><span>사유<em>필수</em></span><select value={draft.reasonCode} onChange={(event) => patch("reasonCode", event.target.value)}>{BENEFIT_REASON_OPTIONS.map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}</select></label>
            <label className="benefit-field full"><span>{draft.reasonCode === "other" ? "기타 사유 메모" : "추가 메모"}{draft.reasonCode === "other" && <em>필수</em>}</span><textarea value={draft.reasonNote} onChange={(event) => patch("reasonNote", event.target.value)} /></label>
          </div>
        </section>
      )}

      {needsApproval && (
        <section className={`negative-approval-card ${manager ? "manager" : "waiting"}`}>
          <WarningCircle size={24} weight="fill" />
          <div><h3>{manager ? "음수 예외 승인" : "원장 승인 필요"}</h3><p>변경 후 잔여량이 {formatBenefitValue(selectedAccount, afterValue)}입니다. 일반 관리사는 이 예외를 승인할 수 없습니다.</p></div>
          {manager && (
            <div className="negative-approval-controls">
              <label><input type="checkbox" checked={draft.approveNegative} onChange={(event) => patch("approveNegative", event.target.checked)} /><span>원장·실장 권한으로 음수 예외 승인</span></label>
              <label className="benefit-field"><span>승인 사유<em>필수</em></span><textarea value={draft.approvalReason} onChange={(event) => patch("approvalReason", event.target.value)} placeholder="예외를 허용하는 운영 사유" /></label>
            </div>
          )}
        </section>
      )}

      <MutationMessage error={error} />
      {!connected && <div className="benefit-connection-note"><LockKey size={18} /> 고객·직원·지급/조정 저장 함수 연결 후 사용할 수 있습니다.</div>}
      <div className="benefit-form-actions"><span>저장 실패나 버전 충돌 시 입력값을 유지합니다.</span><button className="primary-button" type="submit" disabled={!connected || saving || accounts.length === 0 || (needsApproval && !approvalReady)}>{saving ? "저장 중" : draft.action === "grant" ? "지급 게시" : "조정 게시"}</button></div>
    </form>
  );
}

function makeConsumptionDraft() {
  return {
    intentId: createBenefitIntentId("consume-benefit"),
    programId: "",
    expectedTotalValue: "",
    sources: {},
    reasonNote: "",
    approveNegative: false,
    approvalReason: "",
  };
}

function defaultSourceDraft(account, program) {
  const quantity = ["pass", "membership"].includes(account.type) ? "1" : "";
  const appliedValue = ["pass", "membership"].includes(account.type) && Number.isFinite(Number(program?.price))
    ? String(program.price)
    : "";
  return { selected: true, quantity, appliedValue };
}

function ConsumptionForm({
  customerId,
  visitId,
  visit,
  visitSequence = null,
  accounts,
  ledgerEntries,
  programs,
  settings,
  actor,
  consumeBenefits,
  onSuccess,
  onDirtyChange,
  refresh,
}) {
  const [draft, setDraft] = useState(makeConsumptionDraft);
  const { saving, error, setError, run } = useBenefitMutation({ onSuccess, refresh });
  const visiblePrograms = programs.filter((program) => !program.deletedAt && program.active !== false);
  const selectedProgram = visiblePrograms.find((program) => String(program.id) === draft.programId) ?? null;
  const mixedEnabled = settings?.benefits?.mixedDeductionEnabled ?? true;
  const selectedSources = Object.entries(draft.sources)
    .filter(([, value]) => value.selected)
    .map(([accountId, value]) => ({ accountId, quantity: value.quantity, appliedValue: value.appliedValue }));
  const preview = buildMixedDeductionPreview({
    accounts,
    ledgerEntries,
    sources: selectedSources,
    programId: draft.programId,
    expectedTotalValue: draft.expectedTotalValue,
    mixedDeductionEnabled: mixedEnabled,
    usageWarning: true,
  });
  const connected = Boolean(customerId && visitId && actor?.id && typeof consumeBenefits === "function");
  const membershipGuidance = accounts
    .filter((account) => account.type === "membership" && account.status === "active")
    .filter((account) => !account.programIds?.length || !draft.programId || account.programIds.map(String).includes(draft.programId))
    .filter((account) => account.extraCareRule?.type && account.extraCareRule.type !== "none")
    .map((account) => ({ account, guidance: calculateExtraCareGuidance(account.extraCareRule, selectedProgram?.price, accounts) }));

  function patch(field, value) {
    onDirtyChange(true);
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function selectProgram(programId) {
    const program = visiblePrograms.find((item) => String(item.id) === String(programId));
    onDirtyChange(true);
    setDraft((current) => ({
      ...current,
      programId: String(programId),
      expectedTotalValue: Number.isFinite(Number(program?.price)) ? String(program.price) : current.expectedTotalValue,
      sources: {},
    }));
  }

  function toggleSource(account) {
    const selectedCount = selectedSources.length;
    const currentlySelected = draft.sources[account.id]?.selected;
    if (!mixedEnabled && !currentlySelected && selectedCount >= 1) {
      setError("현재 운영 설정에서는 출처 하나만 선택할 수 있습니다.");
      return;
    }
    onDirtyChange(true);
    setError("");
    setDraft((current) => ({
      ...current,
      sources: {
        ...current.sources,
        [account.id]: currentlySelected
          ? { ...current.sources[account.id], selected: false }
          : defaultSourceDraft(account, selectedProgram),
      },
    }));
  }

  function patchSource(accountId, field, value) {
    onDirtyChange(true);
    setDraft((current) => ({
      ...current,
      sources: {
        ...current.sources,
        [accountId]: { ...(current.sources[accountId] ?? {}), selected: true, [field]: value },
      },
    }));
  }

  async function submit(event) {
    event.preventDefault();
    if (!visitId) return setError("차감은 실제 방문에 연결해야 합니다. 현재 방문을 먼저 선택하세요.");
    if (!preview.canSubmit) {
      setError(preview.errors[0]?.message ?? (preview.requiresApproval ? "원장·실장 승인이 필요합니다." : "차감 미리보기를 다시 확인하세요."));
      return;
    }
    const useValuation = selectedSources.length > 1;
    await run(() => consumeBenefits({
      customerId,
      visitId,
      programId: draft.programId,
      programNameSnapshot: selectedProgram?.name ?? null,
      categorySnapshot: selectedProgram?.category ?? "미분류",
      intentId: draft.intentId,
      sources: preview.rows.map((row) => ({
        accountId: row.account.id,
        quantity: Number(row.quantity),
        expectedRevision: row.account.revision,
        ...(useValuation ? { appliedValue: Number(row.appliedValue) } : {}),
      })),
      ...(useValuation ? { expectedTotalValue: Number(draft.expectedTotalValue) } : {}),
      reasonCode: "visit-use",
      reasonNote: draft.reasonNote.trim(),
      usagePolicy: BENEFIT_USAGE_WARNING_POLICY,
    }, actor), `${selectedProgram?.name ?? "관리 프로그램"} 혜택 ${selectedSources.length}개 출처를 함께 차감했습니다.`);
  }

  return (
    <form className="benefit-action-form consumption-form" onSubmit={submit}>
      <section className="benefit-form-section">
        <div className="benefit-form-section-title"><span>1</span><div><h3>방문·프로그램</h3><p>한 방문의 한 프로그램에 차감 내역을 연결합니다.</p></div></div>
        {!visitId && <div className="benefit-form-message error"><WarningCircle size={19} weight="fill" /><span>현재 방문 ID가 연결되지 않았습니다. 방문을 선택한 뒤 차감할 수 있습니다.</span></div>}
        {visitId && <div className="benefit-selected-visit"><CalendarCheck size={19} weight="duotone" /><span><strong>{formatBenefitDate(visit?.date)} · {visitSequence ? `${visitSequence}회차` : visit?.round || "방문"}</strong><small>{visit?.round || "방문"} 기록에만 차감 내역이 연결됩니다.</small></span></div>}
        <label className="benefit-field full"><span>관리 프로그램<em>필수</em></span><select value={draft.programId} onChange={(event) => selectProgram(event.target.value)}><option value="">프로그램을 선택하세요</option>{visiblePrograms.map((program) => <option key={program.id} value={program.id}>{program.name}{program.duration ? ` · ${program.duration}분` : ""}</option>)}</select></label>
      </section>

      <section className="benefit-form-section">
        <div className="benefit-form-section-title"><span>2</span><div><h3>차감 출처</h3><p>출처는 자동 확정하지 않습니다. 잔여량과 조건을 보고 직접 선택하세요.</p></div></div>
        <div className={`mixed-policy-banner ${mixedEnabled ? "enabled" : "disabled"}`}>
          {mixedEnabled ? <CheckCircle size={19} weight="fill" /> : <LockKey size={19} />}
          <span><strong>{mixedEnabled ? "복합차감 허용" : "복합차감 사용 안 함"}</strong>{mixedEnabled ? "여러 출처가 모두 성공할 때만 내역에 함께 저장됩니다." : "현재는 혜택 출처 하나만 선택할 수 있습니다."}</span>
        </div>
        {accounts.length === 0 ? <div className="benefit-inline-empty">차감할 수 있는 등록 혜택이 없습니다.</div> : (
          <div className="benefit-source-list">
            {accounts.map((account) => {
              const source = draft.sources[account.id] ?? {};
              const selected = source.selected === true;
              const availability = getBenefitAvailability(account, { programId: draft.programId, ledgerEntries });
              const selectable = availability.available || ["INSUFFICIENT_BENEFIT", "LIMIT_EXCEEDED"].includes(availability.code);
              return (
                <article key={account.id} className={`${selected ? "selected" : ""} ${!selectable ? "unavailable" : ""}`}>
                  <button type="button" disabled={!selectable || !draft.programId} aria-pressed={selected} onClick={() => toggleSource(account)}>
                    <span className="benefit-type-icon"><BenefitTypeIcon type={account.type} /></span>
                    <span><small>{getBenefitTypeMeta(account.type).shortLabel}</small><strong>{account.name}</strong><em>{availability.label}</em></span>
                    <b>{formatBenefitValue(account, account.currentValue)}</b>
                    {selected && <CheckCircle size={20} weight="fill" />}
                  </button>
                  {selected && (
                    <div className="benefit-source-inputs">
                      <NumberField label="실제 차감량" value={source.quantity ?? ""} min="0" unit={account.unit === "session" ? "회" : account.unit === "point" ? "P" : "원"} required onChange={(value) => patchSource(account.id, "quantity", value)} />
                      {selectedSources.length > 1 && <NumberField label="총 이용분에 반영할 환산액" value={source.appliedValue ?? ""} min="0" unit="원" required onChange={(value) => patchSource(account.id, "appliedValue", value)} />}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {selectedSources.length > 1 && (
        <section className="benefit-form-section">
          <div className="benefit-form-section-title"><span>3</span><div><h3>복합차감 총 이용분</h3><p>총 이용분과 출처별 환산액 합계가 정확히 일치해야 합니다.</p></div></div>
          <NumberField label="총 이용분" value={draft.expectedTotalValue} min="0" unit="원" required onChange={(value) => patch("expectedTotalValue", value)} />
        </section>
      )}

      {membershipGuidance.length > 0 && draft.programId && (
        <section className="membership-extra-guidance">
          <div className="benefit-form-section-title"><span><CalendarCheck size={18} /></span><div><h3>기간정액제 추가관리 기준</h3><p>저장된 고객별 규칙과 현재 프로그램 기준 결과입니다. 실제 차감 출처는 위에서 직접 선택하세요.</p></div></div>
          {membershipGuidance.map(({ account, guidance }) => <article key={account.id}><strong>{account.name} · {guidance.label}</strong><span>{guidance.calculation}</span></article>)}
        </section>
      )}

      <section className="benefit-form-section preview-section">
        <div className="benefit-form-section-title"><span>{selectedSources.length > 1 ? "4" : "3"}</span><div><h3>게시 전 미리보기</h3><p>출처별 차감 전·후 값과 오류를 확인합니다.</p></div></div>
        {preview.rows.length === 0 ? <div className="benefit-inline-empty">차감 출처를 선택하면 미리보기가 표시됩니다.</div> : (
          <div className="deduction-preview-list">
            {preview.rows.map((row) => <article key={row.accountId} className={row.status}><div><BenefitTypeIcon type={row.account?.type} size={19} /><strong>{row.account?.name ?? "알 수 없는 혜택"}</strong></div><span>{formatBenefitRemaining(row.account, row.before)} → <b>{formatBenefitRemaining(row.account, row.after)}</b></span><em>{row.message}</em></article>)}
          </div>
        )}
        {selectedSources.length > 1 && <div className={`deduction-total ${preview.totalsMatch ? "match" : "mismatch"}`}><span>출처 환산액 합계 <strong>{formatWonWithHint(preview.totalAppliedValue, "미입력")}</strong></span><span>총 이용분 <strong>{preview.expectedTotalValue === null ? "미입력" : formatWonWithHint(preview.expectedTotalValue, "미입력")}</strong></span><b>{preview.totalsMatch ? "합계 일치" : "합계 확인 필요"}</b></div>}
        {preview.errors.length > 0 && <ul className="benefit-validation-list">{preview.errors.map((item, index) => <li key={`${item.code}-${item.accountId ?? index}`}><WarningCircle size={16} />{item.message}</li>)}</ul>}
      </section>


      <label className="benefit-field full"><span>차감 메모</span><textarea value={draft.reasonNote} onChange={(event) => patch("reasonNote", event.target.value)} placeholder="필요한 경우에만 짧게 기록" /></label>
      <MutationMessage error={error} />
      {!connected && <div className="benefit-connection-note"><LockKey size={18} /> 고객·방문·직원·차감 저장 함수 연결 후 사용할 수 있습니다.</div>}
      <div className="benefit-form-actions"><span>한 출처라도 실패하면 모두 미반영되며 입력은 유지됩니다.</span><button className="primary-button" type="submit" disabled={!connected || saving || !preview.canSubmit}>{saving ? "원자적 저장 중" : "차감 게시"}</button></div>
    </form>
  );
}

function makeLedgerActionDraft(entry, mode) {
  const replacementDelta = Number(entry?.delta) || 0;
  return {
    intentId: createBenefitIntentId(`${mode}-benefit-entry`),
    reasonCode: mode === "restore" ? "care-cancelled" : "wrong-amount",
    reasonNote: "",
    direction: replacementDelta < 0 ? "decrease" : "increase",
    amount: String(Math.abs(replacementDelta) || ""),
    approveNegative: false,
    approvalReason: "",
  };
}

function LedgerActionForm({
  customerId,
  entry,
  mode,
  accounts,
  actor,
  reverseBenefitEntry,
  correctBenefitEntry,
  onSuccess,
  onDirtyChange,
  refresh,
}) {
  const [draft, setDraft] = useState(() => makeLedgerActionDraft(entry, mode));
  const { saving, error, setError, run } = useBenefitMutation({ onSuccess, refresh });
  const account = accounts.find((item) => item.id === entry?.accountId) ?? null;
  const manager = isBenefitManager(actor?.role);
  const replacementDelta = (draft.direction === "decrease" ? -1 : 1) * Number(draft.amount);
  const usageWarning = isBenefitUsageEntry(entry) && (mode !== "correct" || replacementDelta < 0);
  const afterValue = account
    ? Number(account.currentValue) - Number(entry?.delta || 0) + (mode === "correct" && Number.isFinite(replacementDelta) ? replacementDelta : 0)
    : null;
  const needsApproval = afterValue !== null && afterValue < 0 && !usageWarning;
  const approvalReady = needsApproval && manager && draft.approveNegative && draft.approvalReason.trim();
  const mutation = mode === "correct" ? correctBenefitEntry : reverseBenefitEntry;
  const connected = Boolean(customerId && entry?.id && account?.revision && actor?.id && typeof mutation === "function");

  function patch(field, value) {
    onDirtyChange(true);
    setDraft((current) => ({ ...current, [field]: value }));
  }

  async function submit(event) {
    event.preventDefault();
    if (!account) return setError("현재 혜택 계정을 찾을 수 없습니다.");
    if (!usageWarning && !draft.reasonCode) return setError("사유를 선택하세요.");
    if (!usageWarning && draft.reasonCode === "other" && !draft.reasonNote.trim()) return setError("기타 사유 메모를 입력하세요.");
    if (mode === "correct" && (draft.amount === "" || !Number.isFinite(replacementDelta) || replacementDelta === 0)) return setError("정정할 변동량은 0이 아닌 값으로 입력하세요.");
    if (needsApproval && !approvalReady) return setError(manager ? "음수 예외 승인과 승인 사유를 확인하세요." : "원장·실장 승인이 필요한 정정입니다.");
    const approval = approvalReady ? {
      allowNegative: true,
      negativeApproval: { approver: actor, reason: draft.approvalReason.trim() },
    } : {};
    if (mode === "correct") {
      await run(() => correctBenefitEntry({
        customerId,
        originalEntryId: entry.id,
        intentId: draft.intentId,
        expectedRevision: account.revision,
        replacementDelta,
        usagePolicy: BENEFIT_USAGE_WARNING_POLICY,
        reasonCode: draft.reasonCode,
        reasonNote: draft.reasonNote.trim(),
        ...approval,
      }, actor), `${account.name} 변경 내역을 원본 취소와 대체 항목으로 정정했습니다.`);
      return;
    }
    await run(() => reverseBenefitEntry({
      customerId,
      originalEntryId: entry.id,
      intentId: draft.intentId,
      expectedRevision: account.revision,
      action: mode,
      usagePolicy: BENEFIT_USAGE_WARNING_POLICY,
      reasonCode: draft.reasonCode,
      reasonNote: draft.reasonNote.trim(),
      ...approval,
    }, actor), `${account.name} ${mode === "restore" ? "차감분을 복원" : "변경 기록를 취소"}했습니다.`);
  }

  return (
    <form className="benefit-action-form" onSubmit={submit}>
      <section className="benefit-original-entry">
        <div><span>원본 내역</span><strong>{formatBenefitDate(entry?.occurredAt ?? entry?.createdAt, "날짜 없음")} · {BENEFIT_ACTION_LABELS[entry?.action] ?? entry?.action}</strong></div>
        <div><span>혜택</span><strong>{account?.name ?? entry?.accountId}</strong></div>
        <div><span>원본 변동</span><strong>{formatBenefitValue(account ?? entry?.benefitType, entry?.delta, { signed: true })}</strong></div>
        <div><span>현재 잔여</span><strong>{account ? formatBenefitValue(account, account.currentValue) : "확인 불가"}</strong></div>
      </section>

      {mode === "correct" && (
        <section className="benefit-form-section">
          <div className="benefit-form-section-title"><span>1</span><div><h3>올바른 대체 변동</h3><p>원본을 취소한 뒤 아래 값의 새 대체 이벤트를 함께 게시합니다.</p></div></div>
          <div className="benefit-form-grid">
            <label className="benefit-field"><span>변동 방향</span><select value={draft.direction} onChange={(event) => patch("direction", event.target.value)}><option value="increase">지급·증액 (+)</option><option value="decrease">차감·감액 (-)</option></select></label>
            <NumberField label="대체 변동량" value={draft.amount} min="0" unit={account?.unit === "session" ? "회" : account?.unit === "point" ? "P" : "원"} required onChange={(value) => patch("amount", value)} />
          </div>
          <section className="benefit-change-preview"><div><span>현재 잔여</span><strong>{account ? formatBenefitValue(account, account.currentValue) : "—"}</strong></div><ArrowsClockwise size={22} /><div className={needsApproval ? "negative" : ""}><span>정정 게시 후</span><strong>{afterValue === null ? "—" : formatBenefitValue(account, afterValue)}</strong></div></section>
        </section>
      )}

      <section className="benefit-form-section">
        <div className="benefit-form-section-title"><span>{mode === "correct" ? "2" : "1"}</span><div><h3>{usageWarning ? "추가 메모 (선택)" : "변경 사유"}</h3><p>원본과 담당자·시간은 자동으로 남습니다.</p></div></div>
        <div className="benefit-form-grid">
          {!usageWarning && <label className="benefit-field"><span>사유<em>필수</em></span><select value={draft.reasonCode} onChange={(event) => patch("reasonCode", event.target.value)}>{BENEFIT_REASON_OPTIONS.map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}</select></label>}
          <label className="benefit-field full"><span>메모{!usageWarning && draft.reasonCode === "other" && <em>필수</em>}</span><textarea value={draft.reasonNote} onChange={(event) => patch("reasonNote", event.target.value)} /></label>
        </div>
      </section>

      {usageWarning && afterValue < 0 && <p className="benefit-usage-warning" role="status">{formatBenefitRemaining(account, afterValue)} · 기록은 저장되며, 이용내역에서 다시 정정할 수 있습니다.</p>}

      {needsApproval && (
        <section className={`negative-approval-card ${manager ? "manager" : "waiting"}`}>
          <WarningCircle size={24} weight="fill" />
          <div><h3>{manager ? "음수 예외 승인" : "원장 승인 필요"}</h3><p>이 동작 뒤 잔여량이 음수가 됩니다. 입력은 승인 전까지 게시되지 않습니다.</p></div>
          {manager && <div className="negative-approval-controls"><label><input type="checkbox" checked={draft.approveNegative} onChange={(event) => patch("approveNegative", event.target.checked)} /><span>원장·실장 권한으로 음수 예외 승인</span></label><label className="benefit-field"><span>승인 사유<em>필수</em></span><textarea value={draft.approvalReason} onChange={(event) => patch("approvalReason", event.target.value)} /></label></div>}
        </section>
      )}

      <MutationMessage error={error} />
      {!connected && <div className="benefit-connection-note"><LockKey size={18} /> 업무 기록 저장 기능 연결 후 사용할 수 있습니다.</div>}
      <div className="benefit-form-actions"><span>원본은 삭제되지 않으며 새 연결 이벤트가 추가됩니다.</span><button className="primary-button" type="submit" disabled={!connected || saving || (needsApproval && !approvalReady)}>{saving ? "저장 중" : `${mode === "restore" ? "복원" : mode === "cancel" ? "취소" : "정정"} 게시`}</button></div>
    </form>
  );
}

function BenefitLedger({ entries, accounts, staffMembers, supportingAuthors, actor, onEntryAction }) {
  if (entries.length === 0) return <div className="benefit-empty compact"><ClockCounterClockwise size={30} weight="duotone" /><strong>아직 게시된 혜택 내역이 없습니다.</strong></div>;
  return (
    <div className="benefit-ledger" role="table" aria-label="고객 혜택 내역">
      <div className="benefit-ledger-head" role="row"><span role="columnheader">발생일·동작</span><span role="columnheader">혜택·프로그램</span><span role="columnheader">변동·잔여</span><span role="columnheader">담당·사유</span><span role="columnheader">내역 관리</span></div>
      {entries.map((entry) => {
        const account = accounts.find((item) => item.id === entry.accountId);
        const actions = getLedgerEntryActions(entry, entries);
        // HQ is absent from the ordinary login roster. The session can label
        // only an exact author match, never an unknown employee's original.
        const isAuthor = staff => entry.actorId && staff?.id
          && String(staff.id) === String(entry.actorId)
          && (!entry.storeId || !staff.storeId || entry.storeId === staff.storeId);
        const support = supportingAuthors.find(staff => staff.type === "hq_master" && staff.role === "hq"
          && entry.storeId && staff.storeId === entry.storeId && isAuthor(staff));
        const author = staffMembers.find(isAuthor) ?? support ?? (isAuthor(actor) ? actor : null);
        const authorName = author?.name || author?.displayName || (entry.actorId ? "이전 직원" : "담당자 미확인");
        const authorLabel = author?.type === "hq_master" || isMasterStoreActor(author) ? `${authorName} · 본사 마스터` : authorName;
        const reasonLabel = BENEFIT_REASON_OPTIONS.find(reason => reason.value === entry.reasonCode)?.label
          ?? ({ registration: "혜택 등록", grant: "혜택 지급", "visit-use": "방문 사용" })[entry.reasonCode]
          ?? entry.reasonCode ?? "사유 없음";
        return (
          <article key={entry.id} className={`benefit-ledger-row action-${entry.action}`} role="row">
            <div role="cell"><time dateTime={entry.occurredAt ?? entry.createdAt}>{formatBenefitDate(entry.occurredAt ?? entry.createdAt, "날짜 없음")}</time><span className={`ledger-action-chip ${entry.action}`}>{BENEFIT_ACTION_LABELS[entry.action] ?? entry.action}</span>{entry.originalEntryId && <small title={entry.originalEntryId}>원본 연결 · {entry.originalEntryId.slice(-10)}</small>}</div>
            <div role="cell"><strong>{account?.name ?? getBenefitTypeMeta(entry.benefitType).label}</strong><span>{entry.programNameSnapshot || (entry.programId ? entry.programId : "프로그램 연결 없음")}</span><small title={entry.groupId}>묶음 {String(entry.groupId ?? "").slice(-10) || "—"}</small></div>
            <div role="cell"><strong className={Number(entry.delta) < 0 ? "negative" : "positive"}>{formatBenefitValue(account ?? entry.benefitType, entry.delta, { signed: true })}</strong><span>{formatBenefitValue(account ?? entry.benefitType, entry.balanceBefore)} → {formatBenefitValue(account ?? entry.benefitType, entry.balanceAfter)}</span></div>
            <div role="cell"><strong title={entry.actorId}>{authorLabel}</strong><span>{reasonLabel}</span>{entry.reasonNote && <span className="ledger-reason-note">{entry.reasonNote}</span>}{entry.approval && <small className="ledger-approval"><ShieldCheck size={13} /> 음수 승인 기록</small>}</div>
            <div className="benefit-ledger-actions" role="cell">
              {actions.canReverse && <button type="button" onClick={() => onEntryAction(entry, actions.reverseAction)}><ClockCounterClockwise size={16} />{actions.reverseAction === "restore" ? "복원" : "취소"}</button>}
              {actions.canCorrect && <button type="button" onClick={() => onEntryAction(entry, "correct")}><PencilSimple size={16} />정정</button>}
              {!actions.canReverse && !actions.canCorrect && <span><LockKey size={14} /> 게시 완료</span>}
            </div>
          </article>
        );
      })}
    </div>
  );
}

/**
 * 고객 상세 전용 혜택 패널.
 *
 * 연결 계약:
 * - customer 또는 customerId, visitId, programs, settings, role, actor
 * - staffMembers
 * - benefitAccounts, benefitLedgerEntries, ready, storageError
 * - useClinicStore의 registerBenefitAccount, postBenefitAdjustment, consumeBenefits,
 *   reverseBenefitEntry, correctBenefitEntry, getCustomerBenefitStatement, refresh
 *
 * 모든 저장 prop은 선택적이며, 연결 전에는 빈 상태와 비활성 안내로 안전하게 렌더링됩니다.
 */
export function BenefitsPanel({
  customer = null,
  customers = [],
  customerId: providedCustomerId = null,
  visits = [],
  visitId: providedVisitId = null,
  programs = [],
  settings = {},
  role = "therapist",
  actor = null,
  staffMembers = [],
  supportingAuthors = [],
  benefitAccounts = [],
  benefitLedgerEntries = [],
  benefitSync = null,
  salesLedgerEntries = [],
  ready = true,
  storageError = null,
  registerBenefitAccount = null,
  postBenefitAdjustment = null,
  consumeBenefits = null,
  reverseBenefitEntry = null,
  correctBenefitEntry = null,
  recordInternalSale = null,
  reverseInternalSale = null,
  correctInternalSale = null,
  getCustomerBenefitStatement = null,
  refresh = null,
  notify = NOOP,
  onDirtyChange = NOOP,
  onSelectionChange = null,
  renderWorkflow = null,
  onOpenSignatures = null,
}) {
  const initialCustomerId = String(providedCustomerId ?? customer?.id ?? "");
  const [selectedCustomerId, setSelectedCustomerId] = useState(initialCustomerId);
  const [customerQuery, setCustomerQuery] = useState("");
  const acceptedInitialCustomerRef = useRef(Boolean(initialCustomerId));
  const availableCustomers = useMemo(() => {
    const source = Array.isArray(customers) && customers.length > 0 ? customers : (customer ? [customer] : []);
    const byId = new Map();
    source.filter(Boolean).forEach((item) => byId.set(String(item.id ?? ""), item));
    if (customer?.id && !byId.has(String(customer.id))) byId.set(String(customer.id), customer);
    return [...byId.values()].filter((item) => item.id && !item.deletedAt);
  }, [customers, customer]);
  const selectedCustomer = useMemo(
    () => availableCustomers.find((item) => String(item.id) === String(selectedCustomerId)) ?? null,
    [availableCustomers, selectedCustomerId],
  );
  const customerId = String(selectedCustomer?.id ?? selectedCustomerId ?? "");
  const syncValue = benefitSync?.views?.[customerId];
  const syncApi = useRef(benefitSync); syncApi.current = benefitSync;
  useEffect(() => {
    if (ready && customerId && syncApi.current?.load) void syncApi.current.load(customerId).catch(() => {});
  }, [ready, customerId, actor?.id, actor?.authGrantId]);
  const customerVisits = useMemo(() => visits
    .filter((visit) => !visit.deletedAt && String(visit.customerId) === customerId)
    .sort((a, b) => (
      String(b.date ?? "").localeCompare(String(a.date ?? ""))
      || String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))
      || String(b.id ?? "").localeCompare(String(a.id ?? ""))
    )), [customerId, visits]);
  const accounts = useMemo(
    () => filterCustomerBenefitAccounts(syncValue?.accounts ?? benefitAccounts, customerId),
    [benefitAccounts, customerId, syncValue?.accounts],
  );
  const entries = useMemo(
    () => filterCustomerBenefitLedger(syncValue?.entries ?? benefitLedgerEntries, customerId),
    [benefitLedgerEntries, customerId, syncValue?.entries],
  );
  const [mode, setMode] = useState("staff");
  const [dialog, setDialog] = useState(null);
  const [dialogDirty, setDialogDirty] = useState(false);
  const [salesDirty, setSalesDirty] = useState(false);
  const [reviewDirty, setReviewDirty] = useState(false);
  const [linkedVisitId, setLinkedVisitId] = useState("");
  const visitSelectionContextRef = useRef(null);
  const [announcement, setAnnouncement] = useState("");
  const triggerRef = useRef(null);
  const dirtyCallbackRef = useRef(onDirtyChange);
  const linkedVisit = customerVisits.find((visit) => String(visit.id) === linkedVisitId) ?? null;
  const linkedVisitIndex = customerVisits.findIndex((visit) => String(visit.id) === linkedVisitId);
  const linkedVisitSequence = linkedVisitIndex >= 0 ? customerVisits.length - linkedVisitIndex : null;
  const combinedDirty = dialogDirty || salesDirty || reviewDirty;
  const writableAccounts = accounts.filter(a => a.syncWritable !== false);
  const mileageContract = useMemo(
    () => buildMileageUiContract({ accounts: accounts.filter(a => a.syncWritable !== false), customerId }),
    [accounts, customerId],
  );

  useEffect(() => {
    if (!initialCustomerId || (acceptedInitialCustomerRef.current && !onSelectionChange)) return;
    setSelectedCustomerId(initialCustomerId);
    acceptedInitialCustomerRef.current = true;
  }, [initialCustomerId, !!onSelectionChange]);

  useEffect(() => {
    setMode("staff");
    setDialog(null);
    setDialogDirty(false);
    setSalesDirty(false);
    setReviewDirty(false);
    setAnnouncement("");
  }, [actor?.id, actor?.role, customerId]);

  useEffect(() => {
    if (!ready) return;
    const requestedId = String(providedVisitId ?? "");
    const previous = visitSelectionContextRef.current;
    const changedContext = !previous || previous.customerId !== customerId || previous.requestedId !== requestedId;
    visitSelectionContextRef.current = { customerId, requestedId };
    // A received snapshot creates a new visits array; it is not a new selection.
    // Retain the explicit choice (including blank), but reject removed/foreign visits.
    setLinkedVisitId(current => {
      const targetId = changedContext ? requestedId : current;
      return customerVisits.some(visit => String(visit.id) === targetId) ? targetId : "";
    });
  }, [ready, customerId, customerVisits, providedVisitId]);

  useEffect(() => {
    dirtyCallbackRef.current = onDirtyChange;
    onDirtyChange(combinedDirty);
  }, [combinedDirty, onDirtyChange]);

  useEffect(() => {
    if (!combinedDirty) return undefined;
    const protectUnsavedWork = (event) => {
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", protectUnsavedWork);
    return () => window.removeEventListener("beforeunload", protectUnsavedWork);
  }, [combinedDirty]);

  useEffect(() => () => dirtyCallbackRef.current?.(false), []);

  const rawStatement = useMemo(() => {
    if (syncValue?.accounts || !customerId || typeof getCustomerBenefitStatement !== "function") return null;
    try {
      return getCustomerBenefitStatement(customerId);
    } catch {
      return null;
    }
  }, [customerId, getCustomerBenefitStatement, benefitAccounts, benefitLedgerEntries, programs, syncValue?.accounts]);
  const statement = useMemo(() => buildSafeCustomerBenefitStatement({
    customerId,
    statement: rawStatement,
    accounts,
    entries,
    programs,
  }), [customerId, rawStatement, accounts, entries, programs]);

  function openDialog(next, event = null) {
    triggerRef.current = event?.currentTarget ?? document.activeElement;
    setDialogDirty(false);
    setDialog(next);
  }

  function closeDialog(force = false) {
    if (!force && dialogDirty && !window.confirm("입력 중인 내용이 저장되지 않았습니다. 닫으시겠습니까?")) return;
    setDialog(null);
    setDialogDirty(false);
    requestAnimationFrame(() => triggerRef.current?.focus?.());
  }

  function completeMutation(message) {
    setAnnouncement(message);
    notify(message);
    closeDialog(true);
  }

  function openEntryAction(entry, action, event = null) {
    if (accounts.find(account => account.id === entry.accountId)?.syncWritable === false) { setAnnouncement("이 혜택은 양쪽 원본을 먼저 확인해주세요. 기존 사용 기록은 보관되어 있습니다."); return; }
    openDialog({ type: "ledger", entry, action }, event);
  }

  function selectBenefitCustomer(nextCustomerId) {
    const normalizedNextId = String(nextCustomerId ?? "");
    if (!normalizedNextId || normalizedNextId === customerId) return;
    if (combinedDirty && !window.confirm("현재 고객의 혜택 또는 내부판매 입력이 저장되지 않았습니다. 고객을 전환하시겠습니까?")) return;
    if (onSelectionChange?.({ customerId: normalizedNextId, visitId: null }) === false) return;
    setMode("staff");
    setDialog(null);
    setDialogDirty(false);
    setSalesDirty(false);
    setLinkedVisitId("");
    setAnnouncement("");
    setSelectedCustomerId(normalizedNextId);
  }

  if (!ready) {
    return <section className="benefits-panel"><div className="benefit-loading" role="status"><ArrowsClockwise size={25} className="spin" /><strong>로컬 혜택 기록을 불러오는 중입니다.</strong></div></section>;
  }

  if (mode === "customer" && customerId) {
    return <CustomerBenefitStatement customer={selectedCustomer} statement={statement} onExit={() => setMode("staff")} />;
  }

  const effectiveRole = actor?.role ?? role;
  const actorConnected = Boolean(actor?.id);
  return (
    <section className="benefits-panel" aria-label={`${selectedCustomer?.name ?? "고객"} 내부 이용 혜택`}>
      <div className="benefit-workspace">
        <CustomerMasterList
          customers={availableCustomers}
          selectedCustomerId={customerId}
          query={customerQuery}
          onQueryChange={setCustomerQuery}
          onSelect={selectBenefitCustomer}
          visits={visits}
          benefitAccounts={benefitAccounts}
          benefitSync={benefitSync}
        />
        <main className="benefit-customer-detail" aria-label="선택 고객 혜택 상세">
          {!customerId ? (
            <div className="benefit-empty benefit-unbound"><UserCircle size={46} weight="duotone" /><h2>고객을 선택하면 이용 혜택을 확인할 수 있습니다.</h2><p>이 화면의 고객 선택은 차팅 화면이나 주소의 전역 고객을 변경하지 않습니다.</p></div>
          ) : (
            <>
      <header className="benefits-panel-header compact-page-header">
        <div className="page-heading-copy">
          <span className="eyebrow">CUSTOMER LEDGER</span>
          <h1>{selectedCustomer?.name ? `${selectedCustomer.name} · 충전·횟수권·포인트` : "장부 · 충전·횟수권·포인트"}</h1>
          <p>기존 충전 잔금·횟수권·포인트와 사용·정정 기록을 확인합니다.</p>
        </div>
        <div className="benefits-header-actions">
          {renderWorkflow?.(selectedCustomer, linkedVisitId || null)}
          {onOpenSignatures && <button type="button" className="secondary-button compact" disabled={combinedDirty} onClick={() => onOpenSignatures(selectedCustomer, linkedVisitId || null)}>이용 확인 서명·내역</button>}
          <span className="page-context-chip"><UserCircle size={17} /> {selectedCustomer?.name ?? "고객 미선택"}</span>
          <span className={`benefit-role-chip ${isBenefitManager(effectiveRole) ? "manager" : "therapist"}`}><ShieldCheck size={16} />{isBenefitManager(effectiveRole) ? "원장·실장 고객별 운영" : "관리사 고객별 운영"}</span>
          <button className="secondary-button compact" type="button" onClick={() => setMode("customer")}><Eye size={17} /> 고객 확인 모드</button>
          <button className="primary-button compact" type="button" onClick={(event) => openDialog({ type: "register" }, event)}><Plus size={17} /> 혜택 등록</button>
        </div>
      </header>

      {benefitSync && <BenefitSyncStatus key={`${actor?.id}:${customerId}`} value={syncValue} onRefresh={() => benefitSync.load(customerId, { sync: true })}
        onPrepare={decision => benefitSync.prepare(customerId, syncValue.comparison, decision)} onResolve={benefitSync.resolve ? (candidate, decision) => benefitSync.resolve(customerId, candidate, decision) : null} canManage={isBenefitManager(effectiveRole)} onDirtyChange={setReviewDirty} />}
      <p className="benefit-boundary-note">{benefitSync ? "이용혜택은 저장 후 전달합니다. 아래 내부판매 내역은 아직 이 기기에서 관리합니다." : "혜택·내부판매 내역은 이 기기에 보관됩니다."}</p>

      <section className={`benefit-mileage-quick ${mileageContract.hasMileageAccount ? "ready" : "empty"}`} aria-label="마일리지 빠른 작업">
        <div>
          <span className="benefit-type-icon"><BenefitTypeIcon type="mileage" /></span>
          <span>
            <strong>{mileageContract.hasMileageAccount ? `${mileageContract.accountName} · ${formatBenefitValue("mileage", mileageContract.currentValue)}` : "마일리지 계정 없음"}</strong>
            <small>마일리지는 항상 {mileageContract.unitLabel} 단위로 관리하며 내부판매의 마일리지 사용액({mileageContract.internalSaleMileageUnitLabel})과 자동 연결하지 않습니다.</small>
          </span>
        </div>
        {mileageContract.hasMileageAccount ? (
          <button type="button" onClick={(event) => openDialog({ type: "adjust", accountId: mileageContract.accountId }, event)}><Star size={17} /> {mileageContract.adjustmentActionLabel}</button>
        ) : (
          <button type="button" onClick={(event) => openDialog({ type: "register", initialType: "mileage" }, event)}><Plus size={17} /> {mileageContract.registrationActionLabel}</button>
        )}
      </section>

      <CustomerSalesPanel
        customer={selectedCustomer}
        visits={visits}
        programs={programs}
        actor={actor}
        staffMembers={staffMembers}
        salesLedgerEntries={salesLedgerEntries}
        recordInternalSale={recordInternalSale}
        reverseInternalSale={reverseInternalSale}
        correctInternalSale={correctInternalSale}
        notify={notify}
        onDirtyChange={setSalesDirty}
      />

      <section className="benefit-visit-context" aria-labelledby="benefit-visit-context-title">
        <div><CalendarCheck size={22} weight="duotone" /><span><strong id="benefit-visit-context-title">차감 연결 방문</strong><small>혜택 조회·등록·조정은 방문 없이 가능하며, 차감만 명시적으로 선택한 방문에 연결됩니다.</small></span></div>
        <label><span className="sr-only">차감할 방문 선택</span><select value={linkedVisitId} onChange={(event) => {
          const visitId = event.target.value;
          if (onSelectionChange?.({ customerId, visitId: visitId || null }) !== false) setLinkedVisitId(visitId);
        }}><option value="">방문을 선택하세요</option>{customerVisits.map((visit, index) => <option key={visit.id} value={visit.id}>{formatBenefitDate(visit.date)} · {customerVisits.length - index}회차 · {visit.round || "방문"}</option>)}</select></label>
      </section>

      {storageError && <div className="benefit-storage-state error" role="alert"><WarningCircle size={19} weight="fill" /><span>로컬 저장소를 사용할 수 없습니다. {getBenefitErrorMessage(storageError)}</span></div>}
      {!actorConnected && <div className="benefit-storage-state warning"><LockKey size={19} /><span>직원 actor가 아직 연결되지 않아 조회만 가능합니다. 역할 선택만으로 저장 권한을 가장하지 않습니다.</span></div>}
      <div className="benefit-live-region" aria-live="polite" aria-atomic="true">{announcement}</div>

      <section className="benefit-overview-section">
        <div className="benefit-section-heading">
          <div><span className="eyebrow">CURRENT BENEFITS</span><h2>현재 혜택</h2><p>유형별 잔여량과 사용할 수 없는 이유를 함께 확인합니다.</p></div>
          <div><span>{accounts.length}개 등록</span><button type="button" onClick={(event) => openDialog({ type: "consume" }, event)} disabled={writableAccounts.length === 0 || !linkedVisit} title={!linkedVisit ? "차감할 방문을 먼저 선택하세요." : undefined}><Wallet size={17} /> 방문 혜택 차감</button></div>
        </div>
        {accounts.length === 0 ? (
          <div className="benefit-empty"><Wallet size={42} weight="duotone" /><h3>등록된 이용 혜택이 없습니다.</h3><p>내부 이용잔액, 이용권, 기간정액제 또는 마일리지를 등록하세요.</p><button className="primary-button compact" type="button" onClick={(event) => openDialog({ type: "register" }, event)}><Plus size={17} /> 혜택 등록</button></div>
        ) : (
          <div className="benefit-account-grid">{accounts.map((account) => <BenefitAccountCard key={account.id} account={account} accounts={accounts} ledgerEntries={entries} programs={programs} onAdjust={(accountId) => openDialog({ type: "adjust", accountId })} />)}</div>
        )}
      </section>

      <section className="benefit-ledger-section">
        <div className="benefit-section-heading">
          <div><span className="eyebrow">IMMUTABLE LEDGER</span><h2>혜택 내역</h2><p>게시된 행은 수정·삭제하지 않고 원본에 연결된 취소·복원·정정 항목을 추가합니다.</p></div>
          <span className="ledger-count"><Receipt size={17} /> {entries.length}건</span>
        </div>
        <BenefitLedger entries={entries} accounts={accounts} staffMembers={staffMembers} supportingAuthors={supportingAuthors} actor={actor} onEntryAction={openEntryAction} />
      </section>

      {dialog?.type === "register" && (
        <BenefitDialog title="고객 혜택 등록" eyebrow="REGISTER BENEFIT" onClose={() => closeDialog()}>
          <RegisterBenefitForm customerId={customerId} programs={programs} accounts={accounts} actor={actor} registerBenefitAccount={registerBenefitAccount} initialType={dialog.initialType} onSuccess={completeMutation} onDirtyChange={setDialogDirty} />
        </BenefitDialog>
      )}
      {dialog?.type === "adjust" && (
        <BenefitDialog title="혜택 지급·조정" eyebrow="GRANT & ADJUST" onClose={() => closeDialog()}>
          <AdjustmentForm customerId={customerId} accounts={writableAccounts} actor={actor} initialAccountId={dialog.accountId} postBenefitAdjustment={postBenefitAdjustment} onSuccess={completeMutation} onDirtyChange={setDialogDirty} refresh={refresh} />
        </BenefitDialog>
      )}
      {dialog?.type === "consume" && (
        <BenefitDialog title="방문 혜택 차감" eyebrow="ATOMIC CONSUMPTION" onClose={() => closeDialog()}>
          <ConsumptionForm customerId={customerId} visitId={linkedVisit?.id ?? ""} visit={linkedVisit} visitSequence={linkedVisitSequence} accounts={writableAccounts} ledgerEntries={entries} programs={programs} settings={settings} actor={actor} consumeBenefits={consumeBenefits} onSuccess={completeMutation} onDirtyChange={setDialogDirty} refresh={refresh} />
        </BenefitDialog>
      )}
      {dialog?.type === "ledger" && (
        <BenefitDialog title={`변경 내역 ${dialog.action === "restore" ? "복원" : dialog.action === "cancel" ? "취소" : "정정"}`} eyebrow="LINKED LEDGER EVENT" onClose={() => closeDialog()}>
          <LedgerActionForm customerId={customerId} entry={dialog.entry} mode={dialog.action} accounts={accounts} actor={actor} reverseBenefitEntry={reverseBenefitEntry} correctBenefitEntry={correctBenefitEntry} onSuccess={completeMutation} onDirtyChange={setDialogDirty} refresh={refresh} />
        </BenefitDialog>
      )}
            </>
          )}
        </main>
      </div>
    </section>
  );
}

export default BenefitsPanel;
