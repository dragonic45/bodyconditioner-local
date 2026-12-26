import { useEffect, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { ConnectionProgress } from "./ConnectionProgress.jsx";

const role = { hq: "본사 관리자", director: "매장 관리자", therapist: "관리사" };
const employment = { active: "근무 중", leave: "업무 일시 중지", departed: "퇴사" };
const errors = {
  HQ_AUTHORITY_PC_REQUIRED: "연결 승인된 매장 PC에서 확인해 주세요.",
  HQ_AUTHORITY_LINK_REQUIRED: "본사에서 기존 직원 연결을 먼저 확정해 주세요.",
  HQ_SOURCE_AUTHORITY_CHANGED: "PC 승인 또는 연결 정보가 바뀌었습니다. 본사에서 확인해 주세요.",
  HQ_SOURCE_DEVICE_CHANGED: "이 PC와 연결된 매장의 직원 목록이 아닙니다. 올바른 매장을 선택해 주세요.",
  HQ_AUTHORITY_DESTINATION_CHANGED: "기존과 다른 본사·매장으로 자동 전환하지 않습니다. 연결 정보를 확인해 주세요.",
  HQ_AUTHORITY_RENEWAL_UNAVAILABLE: "이 PC에 대한 본사의 인증 갱신 승인을 확인하지 못했습니다. 본사에서 승인 상태를 확인해 주세요.",
  HQ_AUTHORITY_RENEWAL_INVALID: "인증 갱신 확인 내용이 올바르지 않습니다. 연결을 변경하지 않았습니다. 담당자에게 확인해 주세요.",
  HQ_CONNECTION_SERVER_RENEWAL_EXPIRED: "서버 인증 갱신의 확인 기한이 지났습니다. 담당자에게 인계 자료를 다시 확인해 주세요. 기존 PIN과 기록은 유지됩니다.",
  HQ_AUTHORITY_REVIEW_CHANGED: "비교 후 직원 정보가 바뀌었습니다. 변경 내용 다시 확인을 눌러 주세요.",
  HQ_AUTHORITY_STALE: "이전에 적용한 내용보다 오래된 목록입니다. 본사 연결을 확인해 주세요.",
  HQ_AUTHORITY_LOCAL_STAFF_MISSING: "이 PC에 없는 직원입니다. 기존 계정 연결부터 확인해 주세요.",
  HQ_AUTHORITY_REASSIGNMENT_REQUIRED: "이전과 다른 중앙 계정에 연결됐습니다. 기록 소유자가 바뀌지 않도록 별도 이관 확인이 필요합니다.",
  HQ_AUTHORITY_NEW_LINK_REVIEW: "새로 연결된 직원은 관리자 확인 후 반영합니다.",
  HQ_AUTHORITY_LAST_MANAGER_REQUIRED: "이 변경을 적용하면 사용 가능한 매장 관리자가 없어집니다. 다른 관리자를 먼저 준비해 주세요.",
  HQ_AUTHORITY_MANAGED_STAFF: "본사 연결 직원의 이름·직책·재직 상태는 중앙 직원 관리에서 변경한 뒤 이 PC에 적용해 주세요. PIN 복구는 매장에서 가능합니다.",
};
export const authorityErrorText = error => errors[error?.code] ?? null;

export function StoreAuthorityFollowStatus({ status }) {
  if (!status?.enabled && !status?.code) return null;
  return <div className="hq-directory-notice" role="status">
    <strong>{status.code ? "직원 정보 자동 반영 · 연결 확인 필요" : "연결된 직원 정보 자동 반영 중"}</strong>
    <p>{status.code === "HQ_AUTHORITY_DESTINATION_CHANGED"
      ? "연결이 바뀌어 자동 반영을 멈췄습니다. 담당자 안내에 따라 PC 또는 서버 인증을 갱신했다면 중앙 관리에 로그인한 뒤 ‘이 PC의 직원 정보 반영’에서 변경 내용을 확인해 주세요. 확인 전에는 마지막 권한과 기존 PIN을 유지합니다."
      : status.code ? "최신 변경을 받지 못했습니다. 마지막으로 확인한 권한은 유지하며 연결을 다시 시도합니다." : "PC 연결 서비스가 실행 중이면 약 1분마다 확인합니다. 중앙 관리 로그아웃 후에도 계속됩니다."}</p>
    {status.lastCheckedAt && <small>마지막 확인: {new Date(status.lastCheckedAt).toLocaleString("ko-KR")}</small>}
    {status.reviewCount > 0 && <p>새 연결·계정 재배정 등 {status.reviewCount}건은 관리자 확인이 필요합니다. 기존 직원의 권한 변경은 별도로 반영합니다.</p>}
  </div>;
}

export function StoreAuthorityReview({ preview }) {
  return <div className="hq-link-review">
    {preview.connectionRenewal && <div className="hq-directory-notice" role="status">
      <strong>{preview.connectionRenewal.kind === "server" ? "같은 본사 서버의 인증 갱신" : "본사에서 승인한 이 PC의 인증 갱신"}</strong>
      <p>{preview.connectionRenewal.kind === "server" ? "이전·새 서버가 서명한 인계 자료 · 발급" : `${preview.connectionRenewal.pcName} · 승인`} {new Date(preview.connectionRenewal.approvedAt).toLocaleString("ko-KR")}</p>
      <p>같은 본사·매장·PC인지 확인했습니다. 아래 내용을 적용하면 새 인증으로 직원 정보 자동 반영을 다시 시작합니다.</p>
      <p>기존 PIN과 작성 기록은 유지합니다. 이전 연결에 남은 미전송 요청은 자동으로 옮기거나 다시 보내지 않습니다.</p>
    </div>}
    <p>기존 PIN과 차트 작성 기록은 유지합니다. 아래 이름·권한·근무 상태만 이 PC에 반영합니다.</p>
    <p>확인한 직원은 이후 본사의 이름·권한·재직 상태 변경을 자동으로 받습니다. 접근 권한이 회수되면 기존 로그인도 해제됩니다. 새 직원 연결·계정 재배정은 자동 적용하지 않습니다.</p>
    <div className="hq-link-pairs">{preview.changes.map(change => <div key={change.staffId}>
      <span><strong>{change.before.displayName}</strong><small>{role[change.before.role]} · {employment[change.before.employmentState]}</small></span>
      <span aria-label="변경 후">→</span>
      <span><strong>{change.after.displayName}</strong><small>{role[change.after.role]} · {employment[change.after.employmentState]}</small>
        <small>{change.firstLink ? "중앙 관리 연결" : change.changed ? "변경 반영" : "현재와 같음"}{change.permissionChanged ? " · 기존 로그인 해제" : ""}</small>
        {change.reason !== "linked" && <small>{change.reason === "link-removed" ? "본사 연결 해제" : change.reason === "store-inactive" ? "매장 운영 중지" : "매장 접근 해제"}</small>}</span>
    </div>)}</div>
    {!preview.changes.length && <p>연결된 직원이 없습니다. 본사에서 기존 직원 연결을 먼저 확인해 주세요.</p>}
    {!!preview.unchanged.length && <details><summary>이번에 변경하지 않는 현장 직원 {preview.unchanged.length}명</summary>
      <p>{preview.unchanged.map(s => s.displayName).join(" · ")}</p></details>}
    {preview.blockers.map((b, i) => <p className="hq-link-warning" key={i}>{b.displayName ? `${b.displayName} · ` : ""}{errors[b.code] ?? "연결 정보를 먼저 확인해 주세요."}</p>)}
  </div>;
}

export function StoreAuthorityPanel({ api, connection, storeId, storeName, disabled = false, onDirtyChange }) {
  const [preview, setPreview] = useState(null), [approved, setApproved] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [pending, setPending] = useState(null);
  const ticket = useRef(0), working = useRef(false), apiRef = useRef(api); apiRef.current = api;
  useEffect(() => { ticket.current++; setPreview(null); setApproved(false); setPending(null); setError(""); setMessage("");
    return () => { ticket.current++; }; }, [storeId, connection.organizationId, connection.destinationId, connection.account.id, connection.account.authorizationVersion]);
  useEffect(() => { onDirtyChange?.(!!preview || busy || !!pending); return () => onDirtyChange?.(false); }, [preview, busy, pending, onDirtyChange]);
  async function run(task) {
    if (working.current) return;
    working.current = true; setBusy(true); setError(""); const current = ticket.current;
    try { await task(current); }
    catch (e) { if (ticket.current === current) setError(authorityErrorText(e) ?? "처리 결과를 확인하지 못했습니다. 연결 상태를 확인해 주세요."); }
    finally { working.current = false; setBusy(false); }
  }
  async function load(current) {
    const value = await apiRef.current.authority({ mode: "preview", connection, centralStoreId: storeId });
    if (ticket.current !== current) return;
    setPreview(value); setApproved(false); setPending(null); setMessage(value.lastApplied ? `마지막 적용: ${new Date(value.lastApplied.appliedAt).toLocaleString("ko-KR")}` : "");
  }
  return <section className="hq-pc-panel" aria-label="이 PC 직원 권한 반영" aria-busy={busy}>
    <header className="business-heading"><div><h3>이 PC의 직원 정보 반영</h3><small>{storeName} · 최초 확인 후 변경 자동 반영</small></div>
      <button className="secondary-button" disabled={disabled || busy} onClick={() => void run(load)}>{busy && !pending ? "직원 정보 확인 중…" : preview ? "변경 내용 다시 확인" : "변경 내용 확인"}</button></header>
    {busy && <ConnectionProgress label={pending ? "확인한 직원 정보를 PC에 반영하고 있습니다" : "본사 직원 정보와 이 PC의 정보를 비교하고 있습니다"} />}
    {error && <p role="alert" className="business-error">{error} {pending ? "동일 요청으로 결과를 다시 확인하거나 최신 내용과 비교해 주세요." : ""}</p>}
    {message && <p role="status" className="hq-directory-notice">{message}</p>}
    {preview && <div className="hq-pc-content"><StoreAuthorityReview preview={preview} />
      {preview.canApply && !!preview.changes.length && <label className="hq-pc-check"><input type="checkbox" checked={approved} disabled={busy || !!pending} onChange={e => setApproved(e.target.checked)} />{preview.connectionRenewal ? "확인한 인증 갱신과 아래 직원 정보·권한 자동 반영을 적용합니다." : "직원 정보와 이후 권한 변경의 자동 반영·로그인 해제를 확인했습니다."}</label>}
      <div className="business-actions"><button className="primary-button" disabled={busy || disabled || !preview.canApply || !preview.changes.length || !approved} onClick={() => void run(async current => {
        const request = pending ?? { mode: "apply", connection, centralStoreId: storeId, operationId: createUuidV4(), expectedPreviewHash: preview.previewHash, confirmed: true };
        setPending(request);
        const result = await apiRef.current.authority(request);
        if (ticket.current !== current) return;
        setPending(null); setPreview(null); setApproved(false);
        setMessage(`${result.connectionRenewal ? "갱신된 연결로 직원 정보 자동 반영을 다시 시작했습니다. " : ""}직원 ${result.linkedCount}명 연결 · ${result.changedCount}명 변경을 반영했습니다. ${result.loginRequired ? "현재 계정의 권한이 변경돼 다시 로그인해야 합니다." : "기존 PIN과 기록은 유지됩니다."}`);
      })}>{pending ? "같은 요청 결과 확인" : preview.connectionRenewal ? "갱신된 연결로 반영" : "확인한 내용 적용"}</button>
      <button className="secondary-button" disabled={busy} onClick={() => { setPreview(null); setApproved(false); setPending(null); setError(""); setMessage("비교를 닫았습니다. 이미 이 PC에 적용된 변경을 되돌리지는 않습니다. 다시 비교하면 마지막 적용 결과를 확인할 수 있습니다."); }}>비교 닫기</button></div>
    </div>}
  </section>;
}
