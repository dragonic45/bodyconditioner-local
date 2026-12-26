import { useState } from "react";

export function DesktopRecoveryGate({ recovery, actor, storageError, onComplete, onCancel, onLogout, inline = false }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [accepted, setAccepted] = useState(false);
  const manager = actor?.authenticated && ["director", "hq"].includes(actor.role);
  async function run(action) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); }
    catch { setError("복구 전환을 마치지 못했습니다. 기존 자료는 보존되어 있습니다. 원래 자료로 돌아가거나 지원을 요청해주세요."); }
    finally { setBusy(false); }
  }
  const content = recovery.restartRequired ? <>
    <h1>자료 전환을 준비했습니다</h1>
    <p>바디컨디셔너의 모든 창에서 ‘프로그램 종료’를 선택한 뒤 다시 실행해주세요. 현재 기록과 복구 사본은 각각 보존됩니다.</p>
    <p>다른 PC로 옮기는 중이라면 이전 PC의 바디컨디셔너는 종료한 상태로 두세요.</p>
  </> : <>
    <h2>복구 자료 확인</h2>
    <p>{actor ? "아직 휴대폰에는 연결하지 않았습니다. 아래 자료를 확인한 뒤 사용을 시작해주세요." : "복구 파일에 있던 실장·원장·본사 계정의 PIN으로 로그인해주세요. 확인 전에는 휴대폰 동기화를 시작하지 않습니다."}</p>
    {actor && <>
      <p>{recovery.selection ? `보관 시각 ${new Date(recovery.selection.createdAt).toLocaleString("ko-KR")} · 매장 ${recovery.selection.storeId}` : "이전에 사용하던 자료로 돌아갑니다."}</p>
      {recovery.selection && <p>고객 {recovery.selection.client.counts?.customers ?? 0}명 · 방문 {recovery.selection.client.counts?.visits ?? 0}건 · 예약 {recovery.selection.client.counts?.localAppointments ?? 0}건</p>}
      {manager ? <>
        <label><input type="checkbox" checked={accepted} disabled={busy} onChange={event => setAccepted(event.target.checked)} />이 자료를 사용할 것이며, 같은 매장의 이전 PC 프로그램은 종료했습니다.</label>
        <button type="button" className="primary-button" disabled={busy || !accepted} onClick={() => run(onComplete)}>확인한 자료로 사용 시작</button>
      </> : <p>사용 시작은 운영 관리 계정으로 확인해주세요.</p>}
      <button type="button" className="secondary-button" disabled={busy} onClick={() => run(onLogout)}>다른 직원으로 로그인</button>
    </>}
    <button type="button" className="secondary-button" disabled={busy} onClick={() => run(onCancel)}>전환 취소 · 기존 자료로 돌아가기</button>
    {(error || storageError) && <p role="alert">{error || "복구할 기록을 준비하지 못했습니다. 기존 자료로 돌아갈 수 있습니다."}</p>}
  </>;
  return inline ? <section className="settings-card" aria-label="복구 자료 확인">{content}</section>
    : <main className="staff-login-screen is-desktop"><section className="staff-login-card">{content}</section></main>;
}
