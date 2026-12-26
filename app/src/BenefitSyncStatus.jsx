import { useState } from "react";
import { BenefitBaselineReview } from "./BenefitBaselineReview.jsx";
import { BenefitTransactionReview } from "./BenefitTransactionReview.jsx";
import { benefitSyncFailureMessage } from "./domain/benefitSyncFeedback.js";
import { formatBenefitValue, formatBenefitRemaining } from "./benefits.js";

const labels = { local: "이 기기에 보관", sending: "PC에 전달 중", pending: "전달 대기 · 기기에 보관됨", waiting: "연결되면 다시 전달", confirmed: "받은 잔여분과 기기 사용분을 반영함", review: "이용 기록 확인 필요" };
export function BenefitSyncStatus({ value, onRefresh, onPrepare, onResolve, canManage, onDirtyChange }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  return <section className="benefit-sync-status" aria-label="혜택 연동 상태">
    <div className="benefit-boundary-note"><strong role="status">{labels[value?.state] ?? "혜택 원본 확인 전"}{value?.reviewCount > 0 ? ` · ${value.reviewCount}건` : ""}</strong>
      {onRefresh && <button type="button" className="secondary-button compact" disabled={busy || value?.running} onClick={async () => { setBusy(true); setError(""); try { await onRefresh(); } catch (error) { setError(benefitSyncFailureMessage(error)); } finally { setBusy(false); } }}>{busy ? "확인 중…" : "혜택 다시 확인"}</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {value?.view?.accounts?.some(account => account.usageSummary?.excess > 0 || account.usageSummary?.warnings?.length > 0) && <p className="benefit-usage-warning" role="status">잔여·한도를 넘긴 사용 기록이 있습니다. 사용 내역은 보존되며, 아래에서 기기별 사용을 확인하거나 해당 내역을 정정할 수 있습니다.</p>}
    {value?.view?.accounts?.length > 0 && <details className="benefit-usage-comparison"><summary>기기별 사용 확인</summary>
      {value.view.accounts.map(account => {
        const usage = account.usageSummary;
        if (!usage) return null;
        return <section key={account.accountId}><h4>{account.originalAccount.name}</h4>
          <dl><div><dt>{usage.common ? "양쪽이 확인한 동일 기준" : "마지막 PC 확인 기준"}</dt><dd>{formatBenefitRemaining(account.originalAccount, usage.baselineValue)}</dd></div>
            {usage.deviceChanges.map((device, index) => <div key={device.deviceId}><dt>{value.deviceKinds?.[device.deviceId] === "pc" ? "PC" : value.deviceKinds?.[device.deviceId] === "mobile" ? "휴대폰" : `기기 ${index + 1}`} 추가 사용</dt><dd>{device.usage < 0 ? `복원 ${formatBenefitValue(account.originalAccount, -device.usage)}` : formatBenefitValue(account.originalAccount, device.usage)}</dd></div>)}
            <div><dt>현재 잔여</dt><dd>{formatBenefitRemaining(account.originalAccount, account.provisionalValue)}</dd></div></dl>
          {usage.partial && <p>아직 받지 못한 기록이 있을 수 있습니다. 미확인 사용을 0으로 간주하지 않습니다.</p>}
          {usage.reviewCount > 0 && <p>별도 선택이 필요한 원본 {usage.reviewCount}건</p>}
          {usage.warnings?.map(warning => <p key={`${warning.kind}-${warning.month ?? "all"}`} className="benefit-usage-warning">{warning.kind === "monthly" ? `${warning.month} 월 한도` : "전체 이용 한도"} {warning.limit}회 · 실제 사용 {warning.used}회</p>)}
        </section>;
      })}
    </details>}
    {value?.comparison && value.reviewCount > 0 && <details><summary>기기별 원본 비교·기준 확인</summary><BenefitBaselineReview input={value.comparison} canManage={canManage} onPrepare={onPrepare} onDirtyChange={onDirtyChange} /></details>}
    {value?.view?.reviewItems?.length > 0 && <BenefitTransactionReview items={value.view.reviewItems} onResolve={onResolve} canManage={canManage} onDirtyChange={onDirtyChange} />}
  </section>;
}
