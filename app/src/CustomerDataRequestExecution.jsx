import {
  customerDataRequestAreaCounts, customerDataRequestCopyCounts,
  customerDataRequestScopeLabel, customerDataRequestTime,
  customerDataRequestDeviceView, customerDataRequestDeviceAreaLabels, customerDataRequestDeviceReasonLabels,
  customerDataRequestGeneralFieldLabels, customerDataRequestSourceLabel, customerDataRequestTargetLabel,
} from "./domain/customerDataRequestPresentation.js";
import { isCustomerGeneralInformationScope } from "./domain/customerDataRequestGeneralInformation.js";

const copyLabels = { pending:"저장 대기", recovered:"복구 보관", retained:"별도 보관" };
const pendingReasons = {
  target_stale:"선택 당시와 내용이 달라 보존",
  local_changed:"현재 앱의 내용이 달라 보존",
  copy_changed:"사본의 내용이 달라 보존",
  not_in_ledger:"원장의 해당 원문 확인 필요",
  not_in_workspace:"PC가 받은 원문 확인 필요",
  scope_mismatch:"고객·매장 연결 확인 필요",
  area_unverified:"해당 영역의 처리 근거 확인 필요",
};

export function CustomerDataRequestFrozenScope({ request }) {
  const general = isCustomerGeneralInformationScope(request.scope);
  const visits = new Map();
  for (const target of request.targets ?? []) {
    if (target.visitId && request.scope.visitIds?.includes(target.visitId)) visits.set(target.visitId,target.visitDate);
  }
  return <section className="customer-request-review customer-request-frozen-scope" aria-label="접수한 대상">
    <h3>접수한 대상</h3>
    <p><strong>{customerDataRequestScopeLabel(request.scope)}</strong>{!general && ` · 추가 메모 ${request.scope.memoTargets?.length ?? 0}개`}</p>
    {request.scope.kind === "all_general" && <p>정리 항목: {customerDataRequestGeneralFieldLabels(request.scope).join(" · ")}</p>}
    {visits.size > 0 && <p>선택 방문: {[...visits.values()].map((date,index) => date ? String(date).slice(0,10) : `날짜 미기록 ${index + 1}`).join(" · ")}</p>}
    <dl>{Object.entries(request.counts ?? {}).filter(([,value]) => value > 0).map(([kind,value]) => <div key={kind}><dt>{customerDataRequestSourceLabel(kind, request)}</dt><dd>{value}{general ? "개 항목" : "건"}</dd></div>)}</dl>
    <p>{general ? "고객 기본정보와 문진에서 접수할 때 확인한 값만 대상입니다. 빈 값은 제외하며, 선택하지 않은 항목과 이후 새로 작성하거나 바뀐 값은 보존합니다." : "접수할 때 확인한 대상입니다. 선택하지 않은 메모나 이후 새 기록은 포함하지 않습니다."}</p>
  </section>;
}

export function CustomerDataRequestPreservation({ request } = {}) {
  if (request?.scope?.kind === 'all_customer') return <section className="customer-request-preservation" aria-label="자료 정리의 영향">
    <h3>고객·문진·차트 원문을 삭제합니다</h3><p>복구 가능한 보관과 다릅니다. 원문은 앱에서 다시 열 수 없습니다.</p>
    <div><strong>그대로 보존</strong><p>수납·환급·이용권 등 금액 원장 · 계약·결제 증빙 · 연결 번호와 처리 이력</p></div>
    <p>연결되지 않은 기기와 보관 사본은 실제 처리 결과가 들어오기 전까지 미완료로 남습니다.</p>
  </section>;
  const general = isCustomerGeneralInformationScope(request?.scope);
  return <section className="customer-request-preservation" aria-label="자료 정리의 영향">
    <h3>{general ? "선택한 일반정보 항목을 정리합니다" : "선택한 건강기록과 메모 본문을 정리합니다"}</h3>
    <p>{general ? "고객 기본정보와 문진의 선택 항목 중 요청 대상과 일치하는 값만 처리합니다. 정리된 값은 다시 열어볼 수 없습니다." : "요청 대상과 일치하는 내용만 처리합니다. 정리된 본문은 다시 열어볼 수 없습니다."}</p>
    <div><strong>그대로 보존</strong><p>{general ? <>건강기록·상담 메모 · 계약·결제 증빙 · 거래 금액·횟수<br />예약·이용권과 고객의 연결 · 선택하지 않은 일반정보 · 이후 새로 작성하거나 바뀐 값</> : <>기본정보 · 계약·결제 증빙 · 거래 금액·횟수<br />선택하지 않은 기록과 메모 · 이후 새로 작성한 내용</>}</p></div>
    <p>고객 목록에서 숨기는 기능과 다릅니다. 미전송 자료와 연결되지 않은 기기는 확인 결과가 들어오기 전까지 미완료로 남습니다.</p>
  </section>;
}

function Area({ title, summary, request, children }) {
  const counts = customerDataRequestAreaCounts(summary);
  return <article className="customer-request-status-row"><div className="customer-request-status-heading"><h4>{title}</h4><span className={`customer-request-badge ${counts && counts.pending === 0 ? "verified" : "pending"}`}>{counts ? counts.pending ? "일부 확인" : "이 영역 처리 확인" : "미확인"}</span></div>
    <p className="customer-request-count">{counts ? `요청 항목 ${counts.total}개 중 ${counts.processed}개 처리 확인` : "처리 건수를 아직 확인하지 못했습니다."}</p>
    {counts?.pending > 0 && <p>남은 항목 {counts.pending}개는 미완료입니다.</p>}{children}
    {Array.isArray(summary?.pendingTargets) && summary.pendingTargets.length > 0 && <details><summary>확인할 항목 보기</summary><ul>{summary.pendingTargets.map((target,index) => <li key={`${target.storeName}:${target.recordId}:${target.field}:${index}`}>{customerDataRequestTargetLabel(target, request)} · {pendingReasons[target.reason] ?? "처리 근거 확인 필요"}</li>)}</ul></details>}
  </article>;
}

export function CustomerDataRequestExecutionResult({ request, uncertain = false, headingRef }) {
  const general = isCustomerGeneralInformationScope(request.scope);
  const result = request.result ?? {}, copies = customerDataRequestCopyCounts(result.managedEditCopies);
  const managed = customerDataRequestDeviceView(request), managedComplete = managed?.state === "complete" && !uncertain;
  const hasEvidence = Boolean(result.pcHubReceipt || result.pcAreaSummary || result.indexedDbAreaSummary || result.managedEditCopies);
  return <section className="customer-request-execution-result" aria-labelledby="customer-request-result-title">
    <div className="customer-request-result-banner"><span className={`customer-request-badge ${managedComplete ? "verified" : "pending"}`}>{managedComplete ? "확인된 관리 기기 처리 확인" : "확인할 자료·기기 남음"}</span>
      <h3 id="customer-request-result-title" ref={headingRef} tabIndex={-1}>{uncertain ? "같은 요청의 결과를 다시 확인해주세요" : hasEvidence ? "확인된 처리 결과" : general ? "일반정보 정리 요청을 접수했습니다" : "삭제 요청을 접수했습니다"}</h3>
      <p>{customerDataRequestTime(request.createdAt)} · {customerDataRequestScopeLabel(request.scope)}{!general && ` · 추가 메모 ${request.scope.memoTargets?.length ?? 0}개`}</p>
      <p>{uncertain ? "응답을 확인하지 못해 이번 처리가 어디까지 진행됐는지 알 수 없습니다. 기존 결과와 같은 요청부터 확인합니다." : managedComplete ? "표시한 관리 기기의 앱 자료와 관리 사본 처리 결과를 PC에서 확인했습니다." : hasEvidence ? "확인된 처리 결과는 유지됩니다. 남은 자료와 연결 기기는 계속 확인해야 합니다." : "접수한 대상은 고정되어 있습니다. 자료 정리 완료는 아직 확인되지 않았습니다."}</p>
    </div>
    {(hasEvidence || uncertain) && <>
      {uncertain && hasEvidence && <p className="customer-request-previous-result">아래는 마지막으로 확인한 결과입니다. 이번 시도의 완료를 뜻하지 않습니다.</p>}
      <div className="customer-request-status-list">
        <Area title="PC 연결 서비스" summary={result.pcAreaSummary} request={request}><p>PC가 확인한 처리 근거입니다. 앱 저장본과 연결 기기의 결과는 따로 확인합니다.</p></Area>
        <Area title="현재 PC의 앱 저장본" summary={result.indexedDbAreaSummary} request={request} />
        <article className="customer-request-status-row"><div className="customer-request-status-heading"><h4>PC의 사본 탐색 기록</h4><span className="customer-request-badge">후보 탐색 정보</span></div>
          <p className="customer-request-count">{copies ? copies.cleaned == null ? `발견된 사본 후보 ${copies.total}개 · 정리 건수 미확인` : `발견된 사본 후보 ${copies.total}개 중 ${copies.cleaned}개 정리 확인` : "사본의 처리 건수를 아직 확인하지 못했습니다."}</p>
          {copies && <><p>{copies.inspected ? "후보 탐색 결과를 확인했습니다." : "후보 탐색도 아직 완료되지 않았습니다."} {copies.unresolved == null ? "미확인 항목 수는 확인이 필요합니다." : `확인 필요 항목 ${copies.unresolved}개.`}</p><details><summary>사본 종류별 결과 보기</summary><ul>{copies.areas.map(area => <li key={area.area}>{copyLabels[area.area]} · 후보 {area.total}개 · {area.cleaned == null ? "정리 건수 미확인" : `${area.cleaned}개 정리 확인`}</li>)}</ul></details></>}
          <p>발견한 후보의 보조 정보입니다. PC가 확인한 사본 처리 결과는 아래 기기별 영역에서 확인합니다.</p>
        </article>
        <article className="customer-request-status-row"><div className="customer-request-status-heading"><h4>확인된 관리 기기</h4><span className={`customer-request-badge ${managedComplete ? "verified" : "pending"}`}>{managedComplete ? "표시한 영역 처리 확인" : "확인 필요"}</span></div>
          <p>요청 때 PC가 알고 있던 기기와 이후 확인된 기기를 보존합니다. 등록 해제나 권한 교체만으로 미확인 기기가 사라지지 않습니다.</p>
          {managed?.devices.length ? <ul>{managed.devices.map(device => <li key={`${device.deviceId}:${device.bindingHash}`}>
            <strong>{device.name}</strong> · {device.state === "complete" ? "표시한 영역 처리 확인" : "미완료"}
            {device.registrationState !== "active" && " · 등록 해제 이력"}
            <details><summary>영역별 결과 보기</summary><ul>{device.areas.map(area => <li key={`${area.source}:${area.area}`}>
              {customerDataRequestDeviceAreaLabels[area.area] ?? "저장 영역"} · {area.area === "otherQueues" && area.reason === "area_unverified"
                ? `선택 대상 ${area.pendingCount}개 · 해당 대기 영역은 미확인 (남은 사본 수 미확인)`
                : area.state === "complete" ? `${area.processedCount}개 처리 확인${area.processedCount === 0 ? " (해당 사본 없음)" : ""}`
                : ["not_reported", "device_unavailable", "registration_changed", "area_unverified", "inspection_incomplete"].includes(area.reason)
                  ? customerDataRequestDeviceReasonLabels[area.reason]
                  : `${area.processedCount}개 확인 · 남은 ${area.pendingCount}개 · ${area.area === "otherQueues" && area.reason === "original_not_confirmed" ? "선택 본문이 남아 있어 확인 필요" : customerDataRequestDeviceReasonLabels[area.reason] ?? "확인 필요"}`}
              {area.receivedAt && <small> · PC 확인 {customerDataRequestTime(area.receivedAt)}</small>}
            </li>)}</ul></details>
          </li>)}</ul> : <p>기기별 처리 결과가 아직 도착하지 않았습니다.</p>}
          <p>여기 표시한 앱 자료와 관리 사본의 결과입니다. 별도 PC·DAS·휴대폰 백업 등 표시 범위 밖 사본의 전체 완료를 뜻하지 않습니다.</p>
        </article>
      </div>
      <p className="customer-request-retry-note">같은 요청의 PC 결과를 확인하고, 확인된 근거가 있는 미완료 사본만 이어서 처리합니다. 바뀐 원문이나 다른 요청까지 넓히지 않습니다.</p>
    </>}
  </section>;
}
