import { useEffect, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { DIRECTORY_SCHEMA } from "./domain/headquartersDirectory.js";
import { validatePcInvitation, validatePcRegistration } from "./domain/headquartersPc.js";
import { PC_RENEWAL_SCHEMA, PC_RENEWAL_INVITATION_SCHEMA, validatePcRenewal } from "./domain/headquartersPcRenewal.js";
import { PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA, validatePcEnrollmentInvitationBundle } from "./domain/headquartersPcEnrollment.js";

export const pcErrorText = error => ({
  HQ_DIRECTORY_LOGIN_REQUIRED: "본사 로그인 확인이 필요합니다. 상단의 ‘새로고침’을 누른 뒤 ‘내 본사 연결 확인’으로 이어가 주세요. 기존 등록 요청은 유지됩니다.",
  HQ_AUTH_LOGIN_REQUIRED: "본사 로그인 확인이 필요합니다. 상단의 ‘새로고침’을 누른 뒤 ‘내 본사 연결 확인’으로 이어가 주세요. 기존 등록 요청은 유지됩니다.",
  HQ_DIRECTORY_SESSION_CHANGED: "본사 계정의 연결 상태가 바뀌었습니다. 상단의 ‘새로고침’으로 현재 연결을 확인해 주세요. 기존 등록 요청은 유지됩니다.",
  HQ_SIGNED_PC_RESPONSE_UNCONFIRMED: "서버의 응답을 끝까지 받지 못했습니다. 등록 요청은 유지됩니다. 새 등록을 만들지 말고 ‘진행 중 등록 이어가기’ 또는 같은 요청의 상태 확인을 이용해 주세요.",
  HQ_SIGNED_PC_REQUEST_CANCELLED: "응답 확인이 중단됐습니다. 기존 등록 요청은 유지되므로 같은 요청의 상태를 다시 확인해 주세요.",
  HQ_SIGNED_PC_RESPONSE_INVALID: "서버 응답을 확인할 수 없습니다. 기존 자료와 등록 요청은 유지됩니다. 담당자에게 연결 점검을 요청해 주세요.",
  HQ_PC_CONFIGURATION_REQUIRED: "이 연결의 PC 등록 절차가 아직 준비되지 않았습니다. 기존 매장 업무는 그대로 사용할 수 있습니다.",
  HQ_PC_REQUEST_INVALID: "바디컨디셔너에서 만든 등록 파일인지 확인해주세요.",
  HQ_PC_PROOF_INVALID: "요청 파일이 바뀌었거나 PC 확인에 실패했습니다. 해당 PC에서 다시 만들어주세요.",
  HQ_PC_CERTIFICATE_INVALID: "이 PC의 연결 인증서를 확인하지 못했습니다. 연결 준비 상태를 확인해주세요.",
  HQ_PC_DESTINATION_CHANGED: "다른 본사 또는 매장용 초대입니다. 이 PC의 연결 대상에 맞는 초대를 사용해주세요.",
  HQ_PC_INVITATION_CHANGED: "새 초대나 권한 변경으로 이전 초대가 무효가 됐습니다. 새 초대로 다시 진행해주세요.",
  HQ_PC_INVITATION_EXPIRED: "등록 초대의 10분 유효시간이 지났습니다. 새 초대를 만들어주세요.",
  HQ_PC_REVIEW_CHANGED: "검토한 요청이나 확인 숫자가 달라졌습니다. 양쪽 PC를 다시 확인해주세요.",
  HQ_PC_ALREADY_APPROVED: "이미 승인된 PC입니다. 새로고침으로 목록을 확인해주세요.",
  HQ_PC_ALREADY_REVOKED: "이미 승인이 해제된 PC입니다. 새로고침해주세요.",
  HQ_PC_SCOPE_REPLACEMENT_REQUIRED: "이미 다른 소속으로 등록된 PC입니다. 소속 이전 절차가 필요하며 자동으로 바꾸지 않습니다.",
  HQ_PC_SOURCE_REPLACEMENT_REQUIRED: "기존 매장 PC의 연결 기준과 다릅니다. PC 교체·복구 절차로 확인해야 합니다.",
  HQ_PC_CURRENT_DEVICE_REQUIRED: "현재 중앙 관리에 사용 중인 PC입니다. 다른 승인 본사 PC에서 해제해주세요.",
  HQ_PC_LAST_HEADQUARTERS_REQUIRED: "본사를 관리할 승인 PC가 최소 한 대 필요합니다.",
  HQ_PC_RENEWAL_INVALID: "인증 갱신 요청 파일인지 확인해주세요. 인증키 원본은 선택하지 마세요.",
  HQ_PC_RENEWAL_UNAVAILABLE: "이 서버의 인증 갱신 준비가 아직 완료되지 않았습니다. 담당자에게 확인해주세요.",
  HQ_PC_RENEWAL_CHANGED: "해당 PC의 승인 상태가 바뀌었습니다. 목록을 새로 확인하고 갱신 초대를 만들어주세요.",
  HQ_PC_RENEWAL_CERTIFICATE_INVALID: "새 인증 자료의 발급처·용도·유효기간을 확인하지 못했습니다. 기존 승인은 유지됩니다.",
  HQ_PC_CERTIFICATE_ALREADY_USED: "이미 사용한 인증 자료입니다. 해당 PC 전용 새 인증 자료를 준비해주세요.",
  HQ_PC_CERTIFICATE_RETIRED: "교체된 이전 인증 자료입니다. 새 연결 파일을 사용해주세요.",
  HQ_PC_RENEWAL_RESULT_UNCONFIRMED: "이 연결에서 갱신 완료를 확인하지 못했습니다. 원래 요청은 보존하며 다시 승인하지 않습니다.",
  HQ_PC_ENROLLMENT_DESTINATION_INVALID: "초대의 본사·매장 연결 대상이 이 PC 연결 준비와 맞지 않습니다. 본사에서 새 초대 묶음을 받아주세요.",
  HQ_PC_ENROLLMENT_RESPONSE_CHANGED: "본사 등록 응답이 달라졌습니다. 같은 요청으로 다시 확인하거나 본사에서 상태를 확인해주세요.",
  HQ_PC_ENROLLMENT_CONNECTION_EXISTS: "이미 이 PC에 연결 설정이 있습니다. 기존 연결을 보존하고 새 등록을 자동으로 덮어쓰지 않습니다.",
  HQ_PC_ENROLLMENT_LOCAL_INVALID: "이 PC의 등록 대기자료를 확인하지 못했습니다. 기존 자료를 보존하고 담당자에게 확인해주세요.",
  HQ_PC_ENROLLMENT_LOCAL_CHANGED: "이 PC의 등록 대기자료가 바뀌었습니다. 새 등록을 반복하지 말고 담당자에게 확인해주세요.",
  HQ_EMPLOYEE_BACKUP_PRIVATE_PARENT_REQUIRED: "이 PC의 등록자료 보관 폴더를 보호할 수 없습니다. 기존 자료는 유지됩니다. 담당자에게 폴더 접근 권한 확인을 요청해주세요.",
})[error?.code];
const message = error => pcErrorText(error) ?? "연결·권한 또는 처리 결과를 확인하지 못했습니다. 미확인 요청이 있으면 같은 요청을 확인해주세요.";
function download(value, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const link = document.createElement("a"); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function readFile(input, validate) {
  const file = input.files?.[0]; input.value = "";
  if (!file) return null;
  if (file.size > 20000) throw Object.assign(new Error("file too large"), { code: "HQ_PC_REQUEST_INVALID" });
  try { return validate(JSON.parse(await file.text())); }
  catch (error) { throw Object.assign(error, { code: "HQ_PC_REQUEST_INVALID" }); }
}

export function HeadquartersPcPanel({ api, connection, storeId, storeName, disabled, onSubmit, onDirtyChange }) {
  const [open, setOpen] = useState(false), [pcs, setPcs] = useState([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [pcListState, setPcListState] = useState("idle");
  const [invitation, setInvitation] = useState(null), [review, setReview] = useState(null), [matched, setMatched] = useState(false);
  const [enrollment, setEnrollment] = useState(null), [replacementReady, setReplacementReady] = useState(false), [notice, setNotice] = useState("");
  const alive = useRef(0), working = useRef(false), current = useRef(api); current.current = api;
  const request = (action, fields = {}) => ({ schema: DIRECTORY_SCHEMA, organizationId: connection.organizationId, action, ...fields });
  async function work(task) {
    if (working.current) return; working.current = true; setBusy(true); setError(""); const ticket = alive.current;
    try { await task(ticket); } catch (error) { if (ticket === alive.current) setError(message(error)); }
    finally { if (ticket === alive.current) { working.current = false; setBusy(false); } }
  }
  async function load(ticket) {
    setPcListState("loading");
    try {
      const rows = [], seen = new Set(); let afterId = null, directoryRevision = null;
      do {
        const result = await current.current.read({ connection, request: request("directory.pcs", { storeId, afterId, directoryRevision }) });
        if (ticket !== alive.current) return;
        if (!Array.isArray(result.items) || seen.has(result.nextAfterId) || directoryRevision !== null && result.directoryRevision !== directoryRevision) throw new Error("changed list");
        rows.push(...result.items); afterId = result.nextAfterId; directoryRevision = result.directoryRevision; if (afterId) seen.add(afterId);
      } while (afterId);
      setPcs(rows); setPcListState("ready");
    } catch (error) {
      if (ticket === alive.current) setPcListState("failed");
      throw error;
    }
  }
  useEffect(() => { alive.current++; setPcs([]); setPcListState("idle"); setReview(null); setInvitation(null); setEnrollment(null); setMatched(false); setReplacementReady(false); setNotice(""); setError("");
    if (open) void work(load); return () => { alive.current++; working.current = false; };
  }, [storeId, connection.account.id, connection.directoryRevision, open]);
  useEffect(() => { onDirtyChange?.(!!review || busy); return () => onDirtyChange?.(false); }, [review, busy, onDirtyChange]);
  async function openEnrollmentForFinalApproval(ticket, value, received = null) {
    if (!value || value.state !== "registration_submitted") return;
    const result = received ?? await current.current.read({ connection, request: request("directory.pc.enrollment.get", { requestId: value.requestId, requestHash: value.requestHash }) });
    if (ticket !== alive.current) return;
    if (!result.registration) { setEnrollment(result.enrollment); return; }
    const preview = result.preview ?? await current.current.read({ connection, request: request("directory.pc.preview", { registration: result.registration }) });
    if (ticket === alive.current) { setMatched(false); setReplacementReady(false); setReview({ registration: result.registration, preview }); setEnrollment(null); setNotice(""); }
  }
  async function refreshEnrollment(ticket, invitationValue = invitation) {
    const value = invitationValue?.schema === PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA ? invitationValue.invitation : invitationValue;
    if (!value || value.schema !== "BC-HQ-PC-INVITATION-1") return;
    const result = await current.current.read({ connection, request: request("directory.pc.enrollment.pending", { storeId, invitationId: value.id }) });
    if (ticket !== alive.current) return;
    setEnrollment(result.enrollment ?? null);
    if (result.enrollment) { setNotice(""); await openEnrollmentForFinalApproval(ticket, result.enrollment, result.registration ? result : null); }
    else setNotice("아직 새 PC의 등록 요청이 도착하지 않았습니다. 새 PC에서 초대 묶음을 선택해 등록 준비를 시작해주세요.");
  }
  const locked = disabled || busy;
  return <section className="hq-pc-panel" aria-label="승인 PC 관리">
    <button className="secondary-button" disabled={locked || !!review} aria-expanded={open} onClick={() => setOpen(value => !value)}>승인 PC {open ? "닫기" : "관리"}</button>
    {open && <div className="hq-pc-content"><header className="business-heading"><div><h3>{storeName} · 승인 PC</h3><small>PC 승인은 중앙 접근 허용입니다. 고객자료를 전송하지 않습니다.</small></div><button className="secondary-button" disabled={locked || !!review} onClick={() => void work(load)}>PC 목록 새로고침</button></header>
      {error && <p className="business-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="hq-pc-list">{pcs.map(pc => <article key={pc.id}><div><strong>{pc.displayName}</strong><small>{pc.state === "active" ? "승인됨" : "승인 해제"} · {pc.storeId === null ? "본사 관리 PC" : "매장 업무 PC"}</small></div>
        {pc.state === "active" && <div className="business-actions"><button className="secondary-button" disabled={locked || !!review} onClick={() => void work(async ticket => {
          const result = await current.current.read({ connection, request: request("directory.pc.renewal.invite", { pcId: pc.id, expectedRevision: pc.revision }) });
          if (ticket === alive.current) { setInvitation(result.invitation); setNotice(""); }
        })}>인증 갱신 준비</button><button className="secondary-button" disabled={locked || !!review} onClick={() => { setReview({ pc }); setMatched(false); }}>승인 해제</button></div>}</article>)}</div>
      {pcListState === "loading" && <p role="status">PC 목록 확인 중…</p>}
      {pcListState === "failed" && <p role="status">{pcs.length ? "PC 목록을 다시 확인하지 못했습니다. 마지막으로 확인한 목록을 표시합니다." : "PC 목록을 확인하지 못했습니다. 새로고침으로 다시 확인해주세요."}</p>}
      {pcListState === "ready" && !pcs.length && <p>등록된 PC가 없습니다.</p>}
      {!review && <><div className="business-actions"><button className="secondary-button" disabled={locked} onClick={() => void work(async ticket => {
        const result = await current.current.read({ connection, request: request("directory.pc.invite", { storeId }) });
        if (ticket === alive.current) { setInvitation(result.enrollmentBundle ?? result.invitation); setEnrollment(null); }
      })}>등록 초대 만들기</button><label className="hq-pc-file">등록 초대 묶음 다시 열기<input type="file" accept=".json,application/json" disabled={locked} aria-label="등록 초대 묶음" onChange={event => {
        const input = event.currentTarget;
        void work(async ticket => { const value = await readFile(input, validatePcEnrollmentInvitationBundle); if (!value || ticket !== alive.current) return;
          setInvitation(value); setEnrollment(null); setNotice(""); await refreshEnrollment(ticket, value);
        });
      }} /></label><label className="hq-pc-file">PC 요청 파일 열기<input type="file" accept=".json,application/json" disabled={locked} aria-label="PC 요청 파일" onChange={event => {
        const input = event.currentTarget;
        void work(async ticket => { const value = await readFile(input, value => value?.payload?.schema === PC_RENEWAL_SCHEMA ? validatePcRenewal(value) : validatePcRegistration(value)); if (!value || ticket !== alive.current) return;
          if (value.payload.invitation.storeId !== storeId || value.payload.invitation.organizationId !== connection.organizationId) throw Object.assign(new Error("different target"), { code: "HQ_PC_DESTINATION_CHANGED" });
          const renewal = value.payload.schema === PC_RENEWAL_SCHEMA;
          const preview = await current.current.read({ connection, request: request(renewal ? "directory.pc.renewal.preview" : "directory.pc.preview", renewal ? { renewal: value } : { registration: value }) });
          if (ticket === alive.current) {
            setMatched(false); setReplacementReady(false);
            if (preview.alreadyApplied) { setReview(null); setNotice("이미 승인된 갱신 요청입니다. 다시 갱신하지 않았습니다. 해당 PC의 새 연결로 중앙 로그인을 확인해주세요."); }
            else { setReview({ ...(renewal ? { renewal: value } : { registration: value }), preview }); setNotice(""); }
          }
        });
      }} /></label></div>
      {invitation && (() => { const invitationValue = invitation.schema === PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA ? invitation.invitation : invitation;
        return <div className="hq-pc-invitation"><p>{invitationValue.schema === PC_RENEWAL_INVITATION_SCHEMA
          ? `${invitationValue.pcName}에서 담당자용 인증 갱신 도구로 이 초대와 새 인증 자료를 확인해주세요. 새 연결 파일을 준비한 후에만 승인합니다.`
          : invitation.schema === PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA
            ? "‘등록 초대 내용 복사’를 눌러 새 PC의 ‘이 PC 등록 준비’에 붙여넣어 주세요. PC 인증키와 연결 설정은 Windows 사용자 보호 저장소에 저장됩니다. 요청이 도착하면 이 본사 PC에서 인증서를 발급한 뒤 기존 확인 숫자로 최종 승인합니다."
            : "새 PC에서 ‘이 PC 등록 준비’를 열어 초대 파일을 선택해주세요."} {new Date(invitationValue.expiresAt).toLocaleTimeString("ko-KR")}까지 유효합니다.</p>
          <div className="business-actions"><button className="secondary-button" onClick={() => download(invitation, invitationValue.schema === PC_RENEWAL_INVITATION_SCHEMA ? "바디컨디셔너-PC-갱신초대.json" : invitation.schema === PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA ? "바디컨디셔너-PC-등록초대묶음.json" : "바디컨디셔너-PC-등록초대.json")}>초대 파일 받기</button>
          {invitation.schema === PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA && <button className="secondary-button" disabled={locked} onClick={() => void work(async ticket => {
            try {
              if (!globalThis.navigator?.clipboard?.writeText) throw new Error('clipboard unavailable');
              await navigator.clipboard.writeText(JSON.stringify(invitation));
              if (ticket === alive.current) setNotice('등록 초대 내용을 복사했습니다. 새 PC의 ‘이 PC 등록 준비’에 붙여넣어 주세요. 유효시간 안에 사용할 PC에만 전달하세요.');
            } catch { if (ticket === alive.current) setNotice('클립보드에 복사하지 못했습니다. ‘초대 파일 받기’로 같은 초대를 전달할 수 있습니다.'); }
          })}>등록 초대 내용 복사</button>}
          {invitation.schema === PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA && <button className="secondary-button" disabled={locked} onClick={() => void work(ticket => refreshEnrollment(ticket, invitation))}>새 PC 요청 확인</button>}</div>
          {enrollment && <div className="hq-pc-invitation"><p><strong>{enrollment.displayName}</strong> · {enrollment.state === "pending_certificate" ? "인증서 발급 대기" : enrollment.state === "certificate_published" ? "새 PC 등록요청 전송 대기" : enrollment.state === "registration_submitted" ? "최종 승인 대기" : enrollment.state === "approved" ? "승인됨" : enrollment.state}</p>
            {enrollment.state === "pending_certificate" && <button className="primary-button" disabled={locked || !api.issuePcEnrollment} onClick={() => void work(async ticket => {
              const result = await current.current.issuePcEnrollment({ connection, requestId: enrollment.requestId, requestHash: enrollment.requestHash });
              if (ticket !== alive.current) return; setEnrollment(result.enrollment); setNotice("PC 인증서를 발급했습니다. 새 PC에서 상태를 다시 확인하면 등록 요청을 보냅니다.");
              await openEnrollmentForFinalApproval(ticket, result.enrollment);
            })}>인증서 발급</button>}
            {enrollment.state === "certificate_published" && <button className="secondary-button" disabled={locked} onClick={() => void work(ticket => refreshEnrollment(ticket, invitation))}>상태 다시 확인</button>}
            {enrollment.state === "registration_submitted" && <button className="primary-button" disabled={locked} onClick={() => void work(ticket => openEnrollmentForFinalApproval(ticket, enrollment))}>확인 숫자로 최종 승인</button>}
          </div>}</div>;
      })()}</>}
      {review && <div className="hq-directory-editor" aria-label="PC 승인 확인"><h3>{review.pc ? "PC 승인 해제" : review.renewal ? "같은 PC의 인증 갱신" : "등록할 PC 확인"}</h3>
        <p><strong>{review.pc?.displayName ?? review.preview.displayName}</strong> · {storeName}</p>
        {review.pc ? <p>이 PC의 중앙 로그인과 새 관리 요청을 차단합니다. 기존 로컬 업무·차트·계정·PIN·휴대폰 연결은 지우지 않습니다.</p> : <><strong className="hq-pc-code">{review.preview.comparisonCode.slice(0, 4)} {review.preview.comparisonCode.slice(4)}</strong><label className="hq-pc-check"><input type="checkbox" checked={matched} onChange={e => setMatched(e.target.checked)} />해당 PC의 준비 결과에도 같은 숫자가 표시되는 것을 확인했습니다.</label></>}
        {review.renewal && <><p>매장 소속·기존 직원 연결·작성 이력을 유지합니다. 승인 즉시 이전 중앙 연결은 차단됩니다. 이 PC 자신을 갱신할 때도 매장 PIN 로그인과 연결 파일 등록은 사용할 수 있습니다.</p>
          {storeId !== null && <p>승인 후 매장 PC에서 새 연결 파일을 등록·재실행하고 중앙 관리에 로그인해 주세요. ‘이 PC의 직원 정보 반영’에서 인증 갱신 내용을 확인·적용하면 자동 반영이 다시 시작됩니다.</p>}
          <p>새 인증 만료: {new Date(review.preview.certificateExpiresAt).toLocaleDateString("ko-KR")}</p>
          <label className="hq-pc-check"><input type="checkbox" checked={replacementReady} onChange={e => setReplacementReady(e.target.checked)} />준비 완료 파일과 암호화된 새 연결 파일을 확보했고, 해당 PC에서 등록할 수 있습니다.</label></>}
        <div className="business-actions"><button className="secondary-button" disabled={locked} onClick={() => setReview(null)}>검토 닫기</button><button className="primary-button" disabled={locked || !review.pc && !matched || !!review.renewal && !replacementReady} onClick={() => void work(async ticket => {
          const command = review.pc ? request("directory.pc.revoke", { operationId: createUuidV4(), confirmed: true, pcId: review.pc.id, expectedRevision: review.pc.revision })
            : review.renewal ? request("directory.pc.renewal.approve", { operationId: review.renewal.payload.operationId, confirmed: true, renewal: review.renewal, previewHash: review.preview.previewHash, comparisonCode: review.preview.comparisonCode })
            : request("directory.pc.approve", { operationId: createUuidV4(), confirmed: true, registration: review.registration, previewHash: review.preview.previewHash, comparisonCode: review.preview.comparisonCode });
          // Parent persists the exact command before attempting transmission.
          await onSubmit(command, () => { if (ticket === alive.current) setReview(null); });
        })}>{review.pc ? "확인 · 승인 해제" : review.renewal ? "확인 · 인증 갱신" : "확인 · PC 승인"}</button></div>
      </div>}
    </div>}
  </section>;
}

export function HeadquartersPcPreparation({ api, disabled, onDirtyChange }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [displayName, setDisplayName] = useState("");
  const [prepared, setPrepared] = useState(null), [selectedBundle, setSelectedBundle] = useState(null), [error, setError] = useState(""), [notice, setNotice] = useState(""); const alive = useRef(true);
  const [invitationText, setInvitationText] = useState('');
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { onDirtyChange?.(busy); return () => onDirtyChange?.(false); }, [busy, onDirtyChange]);
  const runPrepared = async input => {
    const result = await api.preparePc(input);
    if (alive.current) { setNotice(""); setPrepared(result); }
  };
  const resumePrepared = async () => {
    const result = await api.preparePc({ resume: true });
    if (!alive.current) return;
    if (result.pending) { setNotice(""); setSelectedBundle(null); setPrepared(result.pending); }
    else { setPrepared(null); setNotice("이 PC에서 이어갈 등록 요청이 없습니다."); }
  };
  const enrollment = prepared?.jobId && prepared?.state;
  return <section className="hq-pc-panel" aria-label="이 PC 등록 준비"><button className="secondary-button" disabled={disabled || busy} aria-expanded={open} onClick={() => setOpen(value => !value)}>이 PC 등록 준비 {open ? "닫기" : "열기"}</button>
    {open && <div className="hq-pc-content"><p>최초 연결 준비용입니다. 본사에서 받은 등록 초대 내용을 붙여넣거나 파일을 선택해 요청을 만들고, 본사 승인 후 중앙 로그인할 수 있습니다. 비밀번호·PIN·API 키를 붙여넣지 마세요.</p>
      <label>PC 이름<input aria-label="등록할 PC 이름" maxLength={80} value={displayName} disabled={disabled || busy} placeholder="예: 굴화점 접수 PC" onChange={e => { setDisplayName(e.target.value); setPrepared(null); setSelectedBundle(null); }} /></label>
      <div className="business-actions"><label className="hq-pc-file">등록 초대 파일 선택<input type="file" accept=".json,application/json" aria-label="등록 초대 파일" disabled={disabled || busy || !displayName.trim()} onChange={async event => {
        const input = event.currentTarget; setBusy(true); setError(""); setNotice(""); setPrepared(null);
        try {
          const value = await readFile(input, raw => raw?.schema === PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA ? validatePcEnrollmentInvitationBundle(raw) : validatePcInvitation(raw));
          if (!value || !alive.current) return;
          if (value.schema === PC_ENROLLMENT_INVITATION_BUNDLE_SCHEMA) setSelectedBundle(value);
          else await runPrepared({ invitation: value, displayName: displayName.trim() });
        } catch (error) { if (alive.current) setError(message(error)); }
        finally { if (alive.current) setBusy(false); }
      }} /></label><button className="secondary-button" disabled={disabled || busy} onClick={async () => { setBusy(true); setError(""); try { await resumePrepared(); } catch (error) { if (alive.current) setError(message(error)); } finally { if (alive.current) setBusy(false); } }}>진행 중 등록 이어가기</button></div>
      <label>등록 초대 내용<textarea aria-label="등록 초대 내용" rows={4} maxLength={65536} value={invitationText} disabled={disabled || busy || !displayName.trim()}
        autoComplete="off" spellCheck={false} onChange={event => { setInvitationText(event.target.value); setSelectedBundle(null); }} /></label>
      <button type="button" className="secondary-button" disabled={disabled || busy || !displayName.trim() || !invitationText.trim()} onClick={() => {
        setError(''); setNotice('');
        try {
          const value = validatePcEnrollmentInvitationBundle(JSON.parse(invitationText));
          setSelectedBundle(value); setPrepared(null); setInvitationText('');
        } catch { setSelectedBundle(null); setError('본사에서 받은 등록 초대 내용 전체를 붙여넣어 주세요. 비밀번호·PIN·API 키나 수정된 초대는 사용할 수 없습니다.'); }
      }}>붙여넣은 초대 확인</button>
      {error && <p role="alert" className="business-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {selectedBundle && !prepared && <div className="hq-pc-invitation"><p><strong>{selectedBundle.destination.storeName}</strong> · {selectedBundle.destination.endpoint}</p>
        <p>본사에서 만든 초대 묶음입니다. 이 PC 이름과 매장이 맞는지 확인한 뒤 등록 준비를 시작하세요. 시작하면 이 PC에서 보호 키를 만들고 본사 승인 상태를 확인합니다.</p>
        <button className="primary-button" disabled={disabled || busy} onClick={async () => { setBusy(true); setError(""); try { await runPrepared({ bundle: selectedBundle, displayName: displayName.trim() }); } catch (error) { if (alive.current) setError(message(error)); } finally { if (alive.current) setBusy(false); } }}>확인 · 등록 준비 시작</button>
      </div>}
      {prepared && (enrollment ? <div className="hq-pc-invitation"><p><strong>{prepared.storeName}</strong> · {prepared.displayName}</p>
        <p>{prepared.state === "approved" && prepared.configured ? "본사 승인이 끝났고 이 PC에 연결 설정을 저장했습니다. 작성 중인 내용을 저장한 뒤 프로그램을 완전히 종료하고 다시 열어주세요."
          : prepared.state === "registration_submitted" ? "PC 인증서와 등록 요청을 본사에 보냈습니다. 본사 PC에서 8자리 숫자를 확인해 최종 승인해주세요."
          : prepared.state === "certificate_published" ? "본사가 PC 인증서를 발급했습니다. 등록 요청을 전송하고 있습니다. 잠시 뒤 상태를 다시 확인해주세요."
          : prepared.state === "local_pending" ? "이 PC에 저장된 등록 요청을 찾았습니다. 상태를 다시 확인하면 같은 요청으로 이어갑니다."
          : "등록 요청을 본사에 보냈습니다. 본사 PC에서 이 초대의 요청을 확인하고 인증서를 발급해주세요."}</p>
        {prepared.comparisonCode && <strong className="hq-pc-code">{prepared.comparisonCode.slice(0, 4)} {prepared.comparisonCode.slice(4)}</strong>}
        {prepared.restartRequired && <p role="status">연결을 적용했습니다. 안전하게 전체 재시작한 뒤 중앙 로그인 상태를 확인해주세요.</p>}
        {prepared.state !== "approved" && <button className="secondary-button" disabled={disabled || busy} onClick={async () => { setBusy(true); setError(""); try { await runPrepared({ jobId: prepared.jobId }); } catch (error) { if (alive.current) setError(message(error)); } finally { if (alive.current) setBusy(false); } }}>상태 다시 확인</button>}
      </div> : <><strong className="hq-pc-code">{prepared.comparisonCode.slice(0, 4)} {prepared.comparisonCode.slice(4)}</strong><p>요청 파일을 본사에서 열고 양쪽 숫자가 같을 때만 승인해주세요. 비밀번호·PIN·개인키·고객자료는 포함되지 않습니다.</p>
        <button className="primary-button" onClick={() => download(prepared.registration, "바디컨디셔너-PC-등록요청.json")}>PC 요청 파일 받기</button></>)}
    </div>}
  </section>;
}
