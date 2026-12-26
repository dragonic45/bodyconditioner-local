import { useEffect, useRef, useState } from "react";

const errorText = error => {
  const code = error?.code ?? error?.errorCode;
  return ({ HQ_CONNECTION_PASSWORD_REQUIRED: "연결 파일의 비밀번호를 12자 이상 입력해주세요.",
    HQ_CONNECTION_PASSWORD_OR_FILE_INVALID: "파일 또는 비밀번호를 확인해주세요. 현재 연결은 바뀌지 않았습니다.",
    HQ_CONNECTION_STORE_MISMATCH: "이 파일은 현재 매장·계정용이 아닙니다. 담당자에게 해당 매장 연결 파일을 요청해주세요.",
    HQ_CONNECTION_REVIEW_EXPIRED: "확인 시간이 지났거나 로그인이 바뀌었습니다. 연결 파일을 다시 확인해주세요.",
    HQ_CONNECTION_REVIEW_CHANGED: "검토하는 동안 연결 설정이 바뀌었습니다. 파일을 다시 열어 확인해주세요.",
    HQ_CONNECTION_CENTRAL_REQUIRED: "중앙 계정용 연결은 이전 방식의 파일로 바꿀 수 없습니다. 본사에서 새 중앙 연결 파일을 받아주세요.",
    HQ_DIRECTORY_CONFIGURATION_REQUIRED: "중앙 연결 파일의 본사·매장 범위를 확인해주세요.",
    HQ_CONNECTION_CERTIFICATE_INVALID: "연결 파일의 인증서를 사용할 수 없습니다. 새 파일을 요청해주세요.",
    HQ_LOCAL_PC_KEY_PROTECT_FAILED: "이 PC에 연결 정보를 안전하게 보관하지 못했습니다. 기존 연결과 매장 기록은 유지됩니다. 본사에 연결 준비 오류를 알려주세요.",
    HQ_LOCAL_PC_KEY_WINDOWS_USER_MISMATCH: "연결을 준비했던 Windows 사용자로 앱을 열어주세요. Windows 계정이나 PC를 바꿨다면 본사에서 이 PC의 연결을 다시 확인해야 합니다.",
    HQ_LOCAL_PC_KEY_UNPROTECT_FAILED: "이 Windows 사용자로 저장된 연결 정보를 열지 못했습니다. 매장 기록은 유지됩니다. 본사에 PC 연결 복구를 요청해주세요.",
    HQ_CONNECTION_SERVER_RENEWAL_BASE_REQUIRED: "현재 PC 연결과 일치하는 서버 갱신 파일이 아닙니다. 기존 파일은 유지됩니다. 이 PC용으로 다시 준비해 주세요.",
    HQ_CONNECTION_SERVER_RENEWAL_INVALID: "이전 서버와 새 서버 인증의 인계를 확인하지 못했습니다. 담당자에게 갱신 파일을 확인해 주세요.",
    HQ_CONNECTION_SERVER_RENEWAL_CERTIFICATE_INVALID: "같은 서버·발급기관의 유효한 갱신 인증서가 아닙니다. 현재 연결은 바뀌지 않았습니다.",
    HQ_CONNECTION_SERVER_RENEWAL_EXPIRED: "서버 갱신 확인 기한이 지났습니다. 담당자에게 새 갱신 파일을 요청해 주세요.",
    HQ_CONNECTION_LAN_REQUIRED: "내부망용 파일에 외부 서버 주소가 있습니다. 본사에서 클라우드용 연결 파일을 다시 받아주세요.",
    HQ_CONNECTION_NETWORK_INVALID: "연결 파일의 접속 범위를 확인할 수 없습니다. 본사에서 새 연결 파일을 받아주세요.",
    HQ_CONNECTION_PUBLIC_ENDPOINT_INVALID: "클라우드 서버 주소 형식이 맞지 않습니다. 본사에서 새 연결 파일을 받아주세요.",
    HQ_CONNECTION_PACKAGE_INVALID: "연결 파일 형식 또는 사용 기한을 확인해주세요." })[code]
    ?? "본사 연결 설정을 마치지 못했습니다. 현재 매장 기록은 유지됩니다. ‘본사 연결 설정 실패’라고 알려주세요.";
};

const signedPcScopeText = routes => {
  const labels = ["로그인", "매장/직원 권한", "PC 승인", "체험 상태"];
  if (Array.isArray(routes) && routes.includes("store-plan")) labels.push("무료 이용권 발급");
  if (Array.isArray(routes) && routes.includes("store-work-entitlement")) labels.push("업무 이용권 확인");
  return `본사 온라인 연결(지원 범위: ${labels.join("·")})`;
};

export function HeadquartersConnectionPanel({ api, disabled, onDirtyChange, onApplied, title = "본사 서버 연결 설정" }) {
  const [file, setFile] = useState(null), [password, setPassword] = useState(""), [review, setReview] = useState(null);
  const [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const mounted = useRef(true), apiRef = useRef(api); apiRef.current = api;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { onDirtyChange?.(busy || !!file || !!password || !!review); return () => onDirtyChange?.(false); }, [busy, file, password, review, onDirtyChange]);
  const reset = () => { setFile(null); setPassword(""); setReview(null); setConfirmed(false); };
  async function perform(action) {
    if (disabled || busy) return; setBusy(true); setError(""); setMessage("");
    try { await action(); } catch (next) { if (mounted.current) setError(errorText(next)); } finally { if (mounted.current) setBusy(false); }
  }
  const inspect = () => perform(async () => {
    if (!file || file.size > 256 * 1024) throw Object.assign(new Error(), { code: "HQ_CONNECTION_PACKAGE_INVALID" });
    const next = await apiRef.current({ action: "connection.inspect", serialized: await file.text(), password });
    if (mounted.current) { setReview(next); setPassword(""); setConfirmed(false); }
  });
  const apply = () => perform(async () => {
    if (!confirmed || !review) return;
    const result = await apiRef.current({ action: "connection.apply", jobId: review.jobId, ...(review.confirmationValue ? { confirmationValue: review.confirmationValue } : { serverFingerprint256: review.serverFingerprint256 }), confirmed: true });
    if (mounted.current) { reset(); setMessage(result.restartRequired
      ? "중앙 연결을 등록했습니다. 모든 업무 내용을 저장한 뒤 바디컨디셔너를 ‘전체 종료’하고 다시 열어주세요. 이후 ‘매장·직원 관리’에서 중앙 로그인할 수 있습니다. 단순히 창을 닫는 것과 전체 종료는 다릅니다."
      : "연결 설정을 보관했습니다. ‘본사 연결·전달 확인’을 눌러 실제 연결을 확인해주세요."); onApplied?.({ restartRequired: result.restartRequired === true }); }
  });
  return <details className="business-connection-setup"><summary>{title}</summary>
    <p>본사 담당자가 준비한 연결 파일을 등록합니다. 직원 PIN이나 Wi-Fi 설정은 바뀌지 않습니다.</p>
    {!review ? <div className="business-fields"><label>연결 파일<input type="file" accept=".bchqlink" disabled={disabled || busy} onChange={e => { setFile(e.target.files?.[0] ?? null); setError(""); setMessage(""); }} /></label>
      <label>연결 파일 비밀번호<input type="password" maxLength="256" autoComplete="off" value={password} disabled={disabled || busy} onChange={e => setPassword(e.target.value)} /></label>
      <button type="button" className="secondary-button" disabled={disabled || busy || !file || password.length < 12} onClick={inspect}>등록할 연결 확인</button></div>
      : <div className="business-link-review"><h3>{review.label}</h3><dl><dt>연결할 서버</dt><dd>{review.endpoint}</dd><dt>{review.directory ? "중앙 로그인 소속" : "사용 매장"}</dt><dd>{review.directory ? review.directory.loginScopes.map(scope => scope.displayName).join(" · ") : review.storeIds.join(" · ")}</dd><dt>권한</dt><dd>{review.directory ? "본사 승인된 PC에서 중앙 계정으로 확인" : review.roles.includes("hq") ? "본사 관리" : "매장 운영"}</dd><dt>{review.transport === "signed_pc" ? "연결 확인값" : "서버 확인값"}</dt><dd className="business-fingerprint">{review.confirmationValue ?? review.serverFingerprint256}</dd><dt>파일 등록 기한</dt><dd>{new Date(review.expiresAt).toLocaleString("ko-KR")}</dd></dl>
        <p>연결 방식: {review.transport === "signed_pc" ? signedPcScopeText(review.supportedRoutes) : review.networkScope === "public_https" ? "클라우드 본사 서버" : "매장 내부망 본사 서버"}</p>
        {review.serverRenewal && <div className="hq-directory-notice" role="status"><strong>같은 본사 서버의 인증 갱신</strong>
          <p>이전·새 서버 인증의 인계를 확인했습니다. 서버 주소·매장·PC 인증은 그대로 유지합니다. 담당자와 정한 교체 시간에 등록해 주세요.</p>
          <details><summary>이전 서버 확인값</summary><p className="business-fingerprint">{review.serverRenewal.previousFingerprint256}</p></details>
          <p>재실행·중앙 로그인 후 ‘이 PC의 직원 정보 반영’에서 자동 반영 재개를 확인합니다. 미확인 전송 요청은 자동으로 옮기거나 다시 보내지 않습니다.</p></div>}
        {review.networkScope === "public_https" && <p>중앙 관리에 인터넷 연결을 사용합니다. 평소 직원 PIN·PC–휴대폰 차팅은 기존 방식을 유지하며, 고객 차트 전송이나 서버 공개 설정을 켜는 작업이 아닙니다.</p>}
        {review.directory && <p>등록 후 프로그램을 전체 종료하고 다시 엽니다. 기존 직원·PIN·고객자료는 유지되며, 직원 계정 연결은 이후 별도로 확인합니다. 새 PC는 본사의 PC 승인도 필요합니다.</p>}
        {review.replacing && <p>확인 후 현재 본사 연결을 이 서버로 바꿉니다. 이전 설정 파일과 매장 기록은 보존됩니다.</p>}
        <label><input type="checkbox" checked={confirmed} disabled={busy || disabled} onChange={e => setConfirmed(e.target.checked)} />담당자에게 받은 서버·매장·확인값과 일치합니다.</label>
        <button type="button" className="primary-button" disabled={disabled || busy || !confirmed} onClick={apply}>확인한 본사 연결 등록</button>
      </div>}
    {(file || password || review) && <button type="button" className="secondary-button" disabled={busy} onClick={reset}>설정 작성 취소</button>}
    {busy && <p role="status">연결 파일을 확인하는 중입니다.</p>}{error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    <small>파일을 등록하는 것만으로 집계가 전송되거나 서버·계정이 새로 만들어지지는 않습니다. 파일 비밀번호는 저장하지 않습니다.</small>
  </details>;
}
