import { useEffect, useRef, useState } from "react";
import { createUuidV4 } from "./domain/clinic.js";
import { DIRECTORY_SCHEMA } from "./domain/headquartersDirectory.js";
import { validateDirectoryChallenge, validateDirectorySourcePacket } from "./domain/headquartersDirectorySource.js";
import { ConnectionProgress } from "./ConnectionProgress.jsx";

const roles = { hq: "본사 관리자", director: "매장 관리자", therapist: "관리사" };
const states = { active: "근무 중", leave: "휴직", departed: "퇴사" };
export const identityErrorText = error => ({
  HQ_SIGNED_PC_RESPONSE_UNCONFIRMED: "서버 응답을 끝까지 받지 못했습니다. 기존 연결은 유지됩니다. 저장을 요청했다면 미확인 요청의 결과부터 확인해주세요.",
  HQ_SOURCE_CHALLENGE_INVALID: "직원 연결 요청 파일인지 확인해주세요.",
  HQ_LOCAL_DIRECTORY_UNVERIFIED: "매장 승인 파일을 확인하지 못했습니다. 원본을 다시 받아주세요.",
  HQ_SOURCE_DESTINATION_CHANGED: "이 PC에 지정된 본사·매장과 다른 요청입니다. 연결 대상을 확인해주세요.",
  HQ_SOURCE_CHALLENGE_CHANGED: "다른 담당자의 요청이거나 새 요청으로 바뀌었습니다. 본사에서 새 연결 요청을 만들어주세요.",
  HQ_SOURCE_APPROVAL_EXPIRED: "10분의 연결 승인 시간이 지났습니다. 미처리 요청이 있다면 취소 확인 후 새로 준비해주세요.",
  HQ_SOURCE_APPROVAL_USED: "이미 사용한 승인입니다. 최신 연결 내역을 확인해주세요.",
  HQ_SOURCE_AUTHORITY_CHANGED: "매장 PC의 승인 상태가 바뀌었습니다. 본사에서 해당 PC 승인을 확인해주세요.",
  HQ_LOCAL_DIRECTORY_CHANGED: "확인한 뒤 직원 목록이 바뀌었습니다. 다시 불러와 승인해주세요.",
  HQ_IDENTITY_LINK_REVISION_CONFLICT: "다른 연결 변경이 먼저 반영됐습니다. 미처리 요청 취소 확인 후 최신 연결을 검토해주세요.",
  HQ_IDENTITY_LINK_ACCOUNT_CHANGED: "직원 계정이 바뀌었습니다. 검토를 닫고 최신 목록으로 다시 준비해주세요.",
  HQ_IDENTITY_LINK_AUTHORITY_DIFFERS: "기존 직원과 중앙 계정의 역할·근무 상태가 다릅니다. 연결 전에 명단을 확인해주세요.",
  HQ_IDENTITY_LINK_REVIEW_CHANGED: "검토한 연결 내용이 바뀌었습니다. 다시 확인해주세요.",
  HQ_IDENTITY_LINK_SOURCE_ALREADY_USED: "다른 매장에 연결된 PC 직원 목록입니다. 자동 이전하지 않습니다.",
  HQ_IDENTITY_LINK_AUTHORITY_REPLACEMENT_REQUIRED: "기존 매장 PC와 자료 기준이 다릅니다. PC 교체·복구 절차가 필요합니다.",
  HQ_IDENTITY_LINK_INVALID: "한 직원과 한 중앙 계정이 각각 한 번만 연결되도록 확인해주세요.",
})[error?.code];
const message = error => identityErrorText(error) ?? "연결·현재 권한을 확인하지 못했습니다. 새로고침하거나 미확인 요청의 결과를 확인해주세요.";
function download(value, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const link = document.createElement("a"); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function readFile(input, validate) {
  const file = input.files?.[0]; input.value = ""; if (!file) return null;
  if (file.size > 800000) throw Object.assign(new Error("invalid source file"), { code: "HQ_LOCAL_DIRECTORY_UNVERIFIED" });
  try { return validate(JSON.parse(await file.text())); }
  catch (error) { throw Object.assign(error, { code: error.code ?? "HQ_LOCAL_DIRECTORY_UNVERIFIED" }); }
}

export function HeadquartersIdentityReview({ link, before = null, source = link.source }) {
  const localName = id => source?.staff.find(staff => staff.staffId === id)?.displayName
    ?? before?.pairs.find(pair => pair.staffId === id)?.localDisplayName ?? "이전 직원";
  const previous = id => before?.pairs.find(pair => pair.staffId === id)?.centralDisplayName ?? "이전 중앙 계정";
  return <div className="hq-link-review">
    <div className="hq-link-pairs" aria-label="직원 연결 내용">{link.pairs.map(pair => <div key={pair.staffId}>
      <span><strong>{pair.localDisplayName}</strong><small>기존 매장 · {roles[pair.role]} · {states[pair.employmentState]}</small></span><span aria-hidden="true">→</span>
      <span><strong>{pair.centralDisplayName}</strong><small>중앙 계정{pair.identityState !== "ready" ? " · 최초 활성화 대기" : ""}</small></span>
    </div>)}</div>
    {!link.pairs.length && <p>연결할 직원이 없습니다. 현재 연결이 있었다면 모두 해제되는 변경입니다.</p>}
    {!!link.differentNameStaffIds.length && <p className="hq-link-warning">이름이 다른 연결: {link.differentNameStaffIds.map(localName).join(" · ")} — 같은 사람인지 확인해주세요.</p>}
    {!!link.unmappedStaffIds.length && <p>이번에 연결하지 않는 직원: {link.unmappedStaffIds.map(localName).join(" · ")}</p>}
    {!!link.removed.length && <p className="hq-link-warning">기존 연결 해제: {link.removed.map(pair => `${localName(pair.staffId)} → ${previous(pair.staffId)}`).join(" · ")}</p>}
    {!!link.reassigned.length && <p className="hq-link-warning">대응 계정 변경: {link.reassigned.map(pair => `${localName(pair.staffId)} · ${previous(pair.staffId)} → ${link.pairs.find(next => next.staffId === pair.staffId)?.centralDisplayName}`).join(" · ")}</p>}
    <small>연결표만 저장합니다. 기존 PIN·직원 권한·차트 작성자·고객자료는 바꾸지 않습니다.</small>
  </div>;
}

export function HeadquartersIdentityPanel({ api, connection, storeId, storeName, accounts, disabled, onSubmit, onDirtyChange }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [link, setLink] = useState(null), [history, setHistory] = useState(null), [hqAccounts, setHqAccounts] = useState([]);
  const [challenge, setChallenge] = useState(null), [packet, setPacket] = useState(null), [mapping, setMapping] = useState({});
  const [review, setReview] = useState(null), [confirmed, setConfirmed] = useState(false);
  const alive = useRef(0), working = useRef(false), apiRef = useRef(api); apiRef.current = api;
  const request = (action, fields = {}) => ({ schema: DIRECTORY_SCHEMA, organizationId: connection.organizationId, action, ...fields });
  async function work(task, label = "직원 연결 내역과 현재 계정을 확인하고 있습니다.") {
    if (working.current) return; working.current = true; setProgress(label); setBusy(true); setError(""); const ticket = alive.current;
    try { await task(ticket); } catch (e) { if (ticket === alive.current) setError(message(e)); }
    finally { if (ticket === alive.current) { working.current = false; setBusy(false); } }
  }
  async function load(ticket) {
    const latest = await apiRef.current.read({ connection, request: request("directory.link.get", { storeId, revision: null }) });
    const list = []; let afterId = null, directoryRevision = null; const cursors = new Set();
    do {
      const page = await apiRef.current.read({ connection, request: request("directory.accounts", { storeId: null, afterId, directoryRevision }) });
      if (ticket !== alive.current) return;
      if (!Array.isArray(page.items) || cursors.has(page.nextAfterId) || directoryRevision !== null && page.directoryRevision !== directoryRevision) throw new Error("changed list");
      list.push(...page.items.filter(person => person.scope.allStores || person.scope.storeIds.includes(storeId)));
      afterId = page.nextAfterId; directoryRevision = page.directoryRevision; if (afterId) cursors.add(afterId);
    } while (afterId);
    if (ticket === alive.current) { setLink(latest.link); setHqAccounts(list); setHistory(null); }
  }
  useEffect(() => {
    alive.current++; setLink(null); setPacket(null); setReview(null); setChallenge(null); setHistory(null); setError(""); setConfirmed(false);
    if (open) void work(load);
    return () => { alive.current++; working.current = false; };
  }, [storeId, connection.account.id, connection.directoryRevision, open]);
  useEffect(() => { onDirtyChange?.(!!packet || busy); return () => onDirtyChange?.(false); }, [packet, busy, onDirtyChange]);
  const locked = disabled || busy, candidates = [...accounts, ...hqAccounts];
  const clear = () => { setPacket(null); setReview(null); setConfirmed(false); setMapping({}); setError(""); };
  return <section className="hq-pc-panel" aria-label="기존 직원 연결" aria-busy={busy}>
    <button className="secondary-button" aria-expanded={open} disabled={locked || !!packet} onClick={() => setOpen(value => !value)}>기존 직원 연결 {open ? "닫기" : "열기"}</button>
    {open && <div className="hq-pc-content"><header className="business-heading"><div><h3>{storeName} · 기존 직원 연결</h3><small>이름 자동 병합 없이, 기존 직원과 중앙 계정을 직접 확인합니다.</small></div>
      <button className="secondary-button" disabled={locked || !!packet} onClick={() => void work(load)}>연결 내역 새로고침</button></header>
      {error && <p className="business-error" role="alert">{error}</p>}
      {busy && <ConnectionProgress label={progress} />}
      {!packet && <>{!busy && !error && <p>{link ? `현재 연결 ${link.pairs.length}명 · ${link.revision}번째 확정본` : "아직 저장된 연결표가 없습니다."}</p>}
        {link && <details><summary>현재 연결표</summary><HeadquartersIdentityReview link={link} />
          {link.revision > 1 && <label>이전 확정본<select aria-label="이전 직원 연결 확정본" value={history?.revision ?? ""} disabled={locked} onChange={event => {
            const revision = Number(event.target.value); if (!revision) { setHistory(null); return; }
            void work(async ticket => { const result = await apiRef.current.read({ connection, request: request("directory.link.get", { storeId, revision }) });
              if (ticket === alive.current) setHistory(result.link); });
          }}><option value="">선택해주세요</option>{Array.from({ length: link.revision - 1 }, (_, i) => link.revision - i - 1).map(revision => <option key={revision} value={revision}>{revision}번째 확정본</option>)}</select></label>}
          {history && <section aria-label="이전 직원 연결 내역"><h4>{history.revision}번째 확정본</h4><HeadquartersIdentityReview link={history} /></section>}
        </details>}
        <div className="business-actions"><button className="secondary-button" disabled={locked} onClick={() => void work(async ticket => {
          const result = await apiRef.current.read({ connection, request: request("directory.link.challenge", { storeId }) });
          if (ticket === alive.current) setChallenge(result.challenge);
        }, "매장에 보낼 직원 연결 요청을 준비하고 있습니다.")}>매장에 보낼 연결 요청 만들기</button>
          <label className="hq-pc-file">매장 승인 파일 열기<input type="file" accept=".json,application/json" aria-label="매장 직원 승인 파일" disabled={locked} onChange={event => {
            const input = event.currentTarget; void work(async ticket => {
              const next = await readFile(input, validateDirectorySourcePacket); if (!next || ticket !== alive.current) return;
              const target = next.approval.payload.challenge;
              if (target.organizationId !== connection.organizationId || target.storeId !== storeId) throw Object.assign(new Error("different store"), { code: "HQ_SOURCE_DESTINATION_CHANGED" });
              if (target.reviewerId !== connection.account.id) throw Object.assign(new Error("different reviewer"), { code: "HQ_SOURCE_CHALLENGE_CHANGED" });
              // Verify the PC signature/server approval BEFORE offering names to link.
              await apiRef.current.read({ connection, sourceApproval: next.approval, request: request("directory.link.preview", { storeId, source: next.source, pairs: [], expectedLinkRevision: link?.revision ?? 0 }) });
              if (ticket !== alive.current) return;
              setPacket(next); setMapping(Object.fromEntries((link?.pairs ?? []).filter(pair => next.source.staff.some(staff => staff.staffId === pair.staffId)
                && candidates.some(account => account.id === pair.accountId)).map(pair => [pair.staffId, pair.accountId]))); setHistory(null);
            }, "매장 승인 파일과 연결 대상을 확인하고 있습니다.");
          }} /></label></div>
        {challenge && <div className="hq-pc-invitation"><p>매장 PC의 ‘이 PC 직원 목록 준비’에서 요청 파일을 여세요. 목록 승인과 본사 연결 확정은 {new Date(challenge.expiresAt).toLocaleTimeString("ko-KR")}까지 마쳐주세요.</p>
          <button className="secondary-button" onClick={() => download(challenge, "바디컨디셔너-직원연결-요청.json")}>직원 연결 요청 파일 받기</button></div>}
      </>}
      {packet && !review && <div className="hq-directory-editor" aria-label="직원 대응 선택"><h3>누구의 계정을 연결할까요?</h3>
        <p>동일한 역할·근무 상태만 선택할 수 있습니다. 선택하지 않은 직원의 기존 PIN 업무는 유지됩니다.</p>
        <div className="hq-link-choices">{packet.source.staff.map(staff => <label key={staff.staffId}><span><strong>{staff.displayName}</strong><small>{roles[staff.role]} · {states[staff.employmentState]}</small></span>
          <select aria-label={`${staff.displayName}의 중앙 계정`} disabled={locked} value={mapping[staff.staffId] ?? ""} onChange={event => setMapping(old => ({ ...old, [staff.staffId]: event.target.value }))}>
            <option value="">이번에는 연결 안 함</option>{candidates.filter(account => account.role === staff.role && account.employmentState === staff.employmentState).map(account => <option key={account.id} value={account.id}
              disabled={Object.entries(mapping).some(([id, selected]) => id !== staff.staffId && selected === account.id)}>{account.displayName} · {account.loginName}{account.identityState !== "ready" ? " · 활성화 대기" : ""}</option>)}
          </select></label>)}</div>
        <div className="business-actions"><button className="secondary-button" disabled={locked} onClick={clear}>연결 검토 취소</button><button className="primary-button" disabled={locked} onClick={() => void work(async ticket => {
          const input = { storeId, source: packet.source, expectedLinkRevision: link?.revision ?? 0,
            pairs: Object.entries(mapping).filter(([, id]) => id).map(([staffId, id]) => ({ staffId, accountId: id, expectedAccountRevision: candidates.find(account => account.id === id).revision })) };
          const preview = await apiRef.current.read({ connection, sourceApproval: packet.approval, request: request("directory.link.preview", input) });
          if (ticket === alive.current) { setReview({ input, preview }); setConfirmed(false); }
        }, "직원 연결의 변경 내용을 확인하고 있습니다.")}>연결 차이 확인</button></div>
      </div>}
      {review && <section className="hq-directory-editor" aria-label="직원 연결 최종 확인"><h3>직원 연결 확정 전 확인</h3>
        <HeadquartersIdentityReview link={review.preview} before={link} source={packet.source} />
        <label className="hq-pc-check"><input type="checkbox" checked={confirmed} disabled={locked} onChange={event => setConfirmed(event.target.checked)} />대응 직원과 연결 변경 내용을 확인했습니다.</label>
        <div className="business-actions"><button className="secondary-button" disabled={locked} onClick={() => setReview(null)}>선택으로 돌아가기</button><button className="primary-button" disabled={locked || !confirmed} onClick={() => void work(async ticket => {
          const command = request("directory.link.commit", { ...review.input, operationId: createUuidV4(), confirmed: true, previewHash: review.preview.previewHash });
          await onSubmit(command, packet.approval, () => { if (ticket === alive.current) clear(); });
        }, "확인한 직원 연결표를 저장하고 있습니다.")}>확인 · 직원 연결표 저장</button></div>
      </section>}
    </div>}
  </section>;
}

export function HeadquartersSourcePreparation({ api, disabled, onDirtyChange }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [captured, setCaptured] = useState(null), [packet, setPacket] = useState(null), [confirmed, setConfirmed] = useState(false);
  const alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { onDirtyChange?.(busy || !!captured && !packet); return () => onDirtyChange?.(false); }, [busy, captured, packet, onDirtyChange]);
  const locked = disabled || busy;
  return <section className="hq-pc-panel" aria-label="이 PC 직원 목록 준비" aria-busy={busy}><button className="secondary-button" disabled={locked} aria-expanded={open} onClick={() => {
    setOpen(value => !value); setCaptured(null); setPacket(null); setConfirmed(false); setError("");
  }}>이 PC 직원 목록 준비 {open ? "닫기" : "열기"}</button>
    {open && <div className="hq-pc-content"><h3>매장 관리자 확인</h3><p>본사의 연결 요청을 열면 이 PC의 직원만 표시합니다. 승인 파일에는 직원 이름·역할·근무 상태와 연결용 내부 식별값이 포함되며, 고객자료·PIN·비밀번호는 넣지 않습니다.</p>
      <label className="hq-pc-file">본사 직원 연결 요청 선택<input type="file" accept=".json,application/json" aria-label="직원 연결 요청 파일" disabled={locked} onChange={async event => {
        const input = event.currentTarget; setBusy(true); setError(""); setCaptured(null); setPacket(null); setConfirmed(false);
        try { const challenge = await readFile(input, validateDirectoryChallenge); if (!challenge || !alive.current) return;
          const result = await api.prepareSource({ mode: "capture", challenge }); if (alive.current) setCaptured({ ...result, challenge });
        } catch (e) { if (alive.current) setError(message(e)); } finally { if (alive.current) setBusy(false); }
      }} /></label>
      {error && <p className="business-error" role="alert">{error}</p>}
      {busy && <ConnectionProgress label={captured ? "확인한 직원 목록의 승인 파일을 준비하고 있습니다." : "이 PC의 직원 목록과 본사 연결 요청을 확인하고 있습니다."} />}
      {captured && <><h4>{captured.storeName}에 연결할 직원 {captured.source.staff.length}명</h4><ul className="hq-link-source-list">{captured.source.staff.map(staff => <li key={staff.staffId}><strong>{staff.displayName}</strong><span>{roles[staff.role]} · {states[staff.employmentState]}</span></li>)}</ul>
        {!packet && <><label className="hq-pc-check"><input type="checkbox" disabled={locked} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />이 직원 목록을 본사에 전달하는 데 동의합니다.</label>
          <button className="primary-button" disabled={locked || !confirmed} onClick={async () => {
            setBusy(true); setError(""); try { const result = await api.prepareSource({ mode: "approve", challenge: captured.challenge, expectedSourceHash: captured.sourceHash, confirmed: true });
              if (alive.current) setPacket(validateDirectorySourcePacket(result));
            } catch (e) { if (alive.current) setError(message(e)); } finally { if (alive.current) setBusy(false); }
          }}>확인 · 직원 목록 승인 파일 만들기</button></>}
      </>}
      {packet && <div className="hq-pc-invitation"><p>본사 담당자에게만 전달해주세요. 아직 중앙에 전송하거나 기존 계정을 변경하지 않았습니다. 연결을 마친 뒤 전달용 파일은 안전하게 정리해주세요.</p>
        <button className="secondary-button" onClick={() => download(packet, "바디컨디셔너-직원연결-매장승인.json")}>직원 목록 승인 파일 받기</button></div>}
    </div>}
  </section>;
}
