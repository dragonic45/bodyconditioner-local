import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle, LockKey, Plus } from "@phosphor-icons/react";
import { getStaffAuthErrorMessage, normalizePinInput } from "./staffIdentityUi.js";
import "./headquartersSetup.css";

function setupError(error) {
  if (error?.code === "HQ_ALREADY_CONFIGURED") return "본사 계정이 이미 설정되었습니다. 상태를 다시 확인해 주세요.";
  if (["AUTH_CANCELLED", "AUTH_SUPERSEDED", "INVALID_AUTH_GRANT", "AUTH_REQUIRED", "AUTH_GRANT_EXPIRED"].includes(error?.code)) return "현재 관리자 로그인을 다시 확인해야 합니다. 다시 로그인한 뒤 본사 설정을 열어 주세요.";
  if (["ROLE_NOT_ALLOWED", "PC_MANAGER_REQUIRED"].includes(error?.code)) return "이 PC에 로그인한 실장·원장만 최초 본사를 설정할 수 있습니다.";
  if (["INVALID_PIN", "PIN_INVALID", "PIN_LOCKED", "PIN_RATE_LIMITED"].includes(error?.code)) return getStaffAuthErrorMessage(error);
  return "PC에서 본사 계정 설정을 확인하지 못했습니다. ‘상태 다시 확인’을 누른 뒤 진행해 주세요.";
}

// This is only mounted on the authenticated Windows settings surface. The PC
// bridge independently enforces the caller, PIN, zero-HQ and atomic-write rules.
export function HeadquartersSetup({ actor, loadStatus, createHeadquarters, onDirtyChange, notify = () => {} }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [opened, setOpened] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [createdName, setCreatedName] = useState("");
  const [name, setName] = useState("");
  const [managerPin, setManagerPin] = useState("");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const flight = useRef(false);
  const epoch = useRef(0);
  const formRef = useRef(null);
  const dirty = saving || Boolean(opened && (name || managerPin || pin || confirmPin || confirmed));

  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => { epoch.current += 1; onDirtyChange?.(false); }, [onDirtyChange]);

  const refreshStatus = useCallback(async () => {
    const request = ++epoch.current;
    setLoading(true); setError("");
    try {
      const result = await loadStatus();
      if (request !== epoch.current) return;
      if (result?.ok !== true || typeof result.configured !== "boolean" || typeof result.available !== "boolean") throw new Error("Invalid headquarters status");
      setStatus(result);
      if (!result.available) {
        setOpened(false); setManagerPin(""); setPin(""); setConfirmPin(""); setConfirmed(false);
      }
    } catch (nextError) {
      if (request !== epoch.current) return;
      setStatus(null); setError(setupError(nextError));
    } finally { if (request === epoch.current) setLoading(false); }
  }, [loadStatus]);

  useEffect(() => { refreshStatus(); }, [refreshStatus]);
  useEffect(() => { if (opened) formRef.current?.querySelector("input")?.focus({ preventScroll: true }); }, [opened]);

  async function submit(event) {
    event.preventDefault();
    if (flight.current || loading || !status?.available) return;
    if (!name.trim() || managerPin.length !== 6 || pin.length !== 6 || !confirmed) { setError("이름, 관리자 PIN, 본사 PIN과 계정 생성 확인을 입력해 주세요."); return; }
    if (pin !== confirmPin) { setError("본사 PIN과 확인 입력이 다릅니다."); return; }
    const request = ++epoch.current;
    flight.current = true; setSaving(true); setError("");
    try {
      const result = await createHeadquarters({ displayName: name.trim(), pin, managerPin, confirmed: true });
      if (request !== epoch.current) return;
      if (result?.ok !== true || result.staff?.role !== "hq") throw new Error("Invalid headquarters result");
      setCreatedName(result.staff.displayName || name.trim());
      setStatus({ ok: true, available: false, configured: true });
      setOpened(false); setName(""); setManagerPin(""); setPin(""); setConfirmPin(""); setConfirmed(false);
      notify("별도 본사 계정을 만들었습니다. 기존 원장 계정과 로그인은 유지됩니다.");
    } catch (nextError) {
      if (request !== epoch.current) return;
      // A lost response may follow a committed creation. Do not infer failure
      // or silently retry a privilege-changing request; recheck the PC first.
      setError(setupError(nextError));
      if (!["INVALID_PIN", "PIN_INVALID", "PIN_LOCKED", "PIN_RATE_LIMITED", "INVALID_REQUEST"].includes(nextError?.code)) setStatus(null);
      setManagerPin(""); setPin(""); setConfirmPin(""); setConfirmed(false);
    } finally {
      flight.current = false;
      if (request === epoch.current) setSaving(false);
    }
  }

  function cancel() {
    if (flight.current) return;
    setOpened(false); setName(""); setManagerPin(""); setPin(""); setConfirmPin(""); setConfirmed(false); setError("");
  }

  return <section className="settings-card headquarters-setup" aria-label="본사 계정 설정">
    <div className="hq-setup-heading">
      <LockKey size={22} />
      <div><h2>{status?.configured ? "본사 계정 설정됨" : "최초 본사 계정 설정"}</h2>
        <p>{loading ? "PC의 본사 계정 상태를 확인하고 있습니다." : status?.configured ? "본사 권한은 유지됩니다. 상위 직원·권한 관리는 본사로 로그인해 진행합니다." : "기존 원장 계정은 그대로 두고, 전체 직원·권한을 관리할 본사 계정을 별도로 만듭니다."}</p>
      </div>
      {!opened && status?.available && <button type="button" className="primary-button compact" disabled={loading || saving} onClick={() => setOpened(true)}><Plus size={18} /> 본사 계정 설정</button>}
    </div>
    <p className="hq-role-summary">본사 · 전체 직원·역할 관리　/　실장·원장 · 매장 운영·일반 직원 관리　/　관리사 · 상담·차팅·고객 기록</p>
    {createdName && <div className="hq-setup-success" role="status"><CheckCircle size={20} /><p><strong>{createdName} · 본사 계정 생성 완료</strong><span>현재 원장 로그인은 유지됩니다. 본사 기능을 사용하려면 로그아웃 후 새 본사 계정과 방금 정한 PIN으로 로그인하세요. Fold에서는 명단이 자동 갱신됩니다.</span></p></div>}
    {error && <p className="hq-setup-error" role="alert">{error}</p>}
    {!loading && !saving && (!status || error) && <button type="button" className="secondary-button compact" onClick={refreshStatus}>상태 다시 확인</button>}
    {opened && <form ref={formRef} onSubmit={submit} className="hq-setup-form">
      <fieldset disabled={saving || loading || !status?.available} className="settings-edit-fields">
        <label><span>본사 계정 이름</span><input autoComplete="off" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} required placeholder="예: 본사 관리자" /></label>
        <label><span>현재 관리자 PIN</span><input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={managerPin} onChange={(event) => setManagerPin(normalizePinInput(event.target.value))} required /><small>{actor?.displayName || actor?.name || "현재 로그인한 관리자"}의 기존 6자리 PIN을 확인합니다.</small></label>
        <label><span>새 본사 PIN</span><input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={pin} onChange={(event) => setPin(normalizePinInput(event.target.value))} required /><small>본사 로그인에 사용할 숫자 6자리를 직접 정하세요.</small></label>
        <label><span>새 본사 PIN 확인</span><input type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={confirmPin} onChange={(event) => setConfirmPin(normalizePinInput(event.target.value))} required /></label>
        <label className="hq-setup-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />기존 원장을 유지하고 별도의 본사 계정을 생성합니다.</label>
      </fieldset>
      <div className="hq-setup-actions"><button type="button" className="secondary-button" disabled={saving} onClick={cancel}>취소</button><button type="submit" className="primary-button" disabled={saving || loading || !status?.available || !confirmed}>{saving ? "본사 계정 생성 중" : "본사 계정 생성"}</button></div>
    </form>}
  </section>;
}
