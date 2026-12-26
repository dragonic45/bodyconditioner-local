import { useEffect, useRef, useState } from "react";
import { getOperatorConnectionMessage } from "./operatorConnectionHelp.js";
import { describePcConnectionPreparation } from "./domain/pcConnectionPreparation.js";
import "./firstRunSetup.css";

export function PcConnectionPreparation({ children, autoCheck = false }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const active = useRef(false), mounted = useRef(true);
  const view = describePcConnectionPreparation(status);
  async function request(action) {
    if (active.current) return;
    active.current = true;
    setBusy(true); setError(null);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const next = await invoke("desktop_connection_preparation", { action, confirmed: action === "prepare" && confirmed });
      if (mounted.current && action !== "network-settings") { setStatus(next); setConfirmed(false); }
    } catch (next) { if (mounted.current) { setError(next); if (action !== "network-settings") setStatus(null); } }
    finally { active.current = false; if (mounted.current) setBusy(false); }
  }
  useEffect(() => { mounted.current = true; if (autoCheck) void request("check"); return () => { mounted.current = false; }; }, [autoCheck]);
  return <section className="first-run-setup pc-connection-preparation" aria-label="새 PC·휴대폰 연결 준비" aria-busy={busy}>
    <header><h2>새 PC·휴대폰 연결 준비</h2><button type="button" className="secondary-button" disabled={busy} onClick={() => request("check")}>{busy ? "확인 중…" : status ? "다시 점검" : "PC 연결 준비 확인"}</button></header>
    <p>PC는 랜선 또는 매장 Wi-Fi, 휴대폰은 같은 매장 Wi-Fi를 사용하세요. PC에 Wi-Fi 카드가 없어도 됩니다.</p>
    <p role="status" aria-live="polite">{busy ? "PC를 확인하고 있습니다. Windows 승인창이 나타나면 내용을 확인해주세요." : status ? view.summary : "점검은 공유기·계정·기록을 바꾸지 않습니다."}</p>
    {status && <>
      <p className="pc-preparation-stamp">마지막 점검 {new Date(status.checkedAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })} · 연결 환경이 바뀌면 다시 점검하세요.</p>
      <dl className="pc-preparation-checks">
        <div><dt>① PC 연결</dt><dd>{view.network}</dd>{view.paths.length > 0 && <ul className="pc-preparation-paths" aria-label="연결별 Windows 상태">{view.paths.map((path, index) => <li key={index}>{path.kind} · {path.label}</li>)}</ul>}</div>
        <div><dt>② 내부 서비스</dt><dd>{view.service}</dd></div>
        <div><dt>③ Windows 통신 허용</dt><dd>{view.firewall}</dd></div>
      </dl>
      <p className="pc-preparation-next"><strong>다음 확인</strong> · {view.nextStep}</p>
      {view.needsNetworkSettings && <button type="button" className="secondary-button" disabled={busy} onClick={() => request("network-settings")}>Windows 연결 설정 열기</button>}
      {status.paths?.length > 1 && <p>유선랜과 Wi-Fi를 함께 확인했습니다. 주소가 비슷해도 서로 통하는 망인지는 휴대폰에서 확인해야 합니다.</p>}
      {status.firewall?.network === "not_private" || status.firewall?.network === "mixed" ? <p className="pc-preparation-notice">Windows가 일부 연결을 공용 또는 회사 관리망으로 표시하고 있습니다. 이 설치본의 허용 규칙은 ‘개인 네트워크’에서만 작동합니다. 본인이 관리하는 매장망인지 확인하고 Windows 설정에서 선택하세요. 회사 관리망은 담당자에게 요청하세요.</p> : null}
      {status.firewall?.rules === "different" && <p>이 앱 이름의 기존 규칙이 달라 자동 변경하지 않습니다. 다른 차단 규칙도 그대로 유지합니다.</p>}
      {view.canPrepare && status.firewall?.rules !== "different" && <div className="pc-preparation-consent">
        <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />이 PC의 매장 내부 연결을 위해 바디컨디셔너 통신 허용을 준비합니다.</label>
        <p>Windows 승인 후 이 앱의 통신만 허용합니다. 방화벽을 끄거나 공유기·Wi-Fi·공용망 설정을 바꾸지 않습니다.</p>
        <button type="button" className="primary-button" disabled={!confirmed || busy} onClick={() => request("prepare")}>이 PC 연결 허용 준비</button>
      </div>}
      {!status.canPrepare && !view.prepared && view.hasLan && <p>허용 준비는 실장·원장으로 로그인한 뒤 이 화면에서 진행할 수 있습니다.</p>}
      {!status.servicesReady && <p>내부 서비스를 준비하지 못했습니다. 앱을 삭제하거나 새 계정을 만들지 말고 문제번호 331을 알려주세요.</p>}
      <p className="pc-preparation-phone">휴대폰 연결: <strong>별도 확인 필요</strong> · PC 준비만으로 동기화 완료가 되지는 않습니다.</p>
    </>}
    {error && <p role="alert">{getOperatorConnectionMessage(error, { platform: "windows", context: "setup" })}</p>}
    <details><summary>다음 순서 · 연결이 안 될 때</summary>
      <ol><li>휴대폰에 앱이 없으면 ‘휴대폰 앱 설치·업데이트’를 엽니다.</li><li>처음 연결할 때만 PC에서 ‘새 기기 승인 시작’, 휴대폰에서 ‘PC 자동 찾기’를 누르고 양쪽 숫자가 같을 때 승인합니다.</li><li>이미 승인한 휴대폰은 다시 등록하지 말고 저장 후 양쪽 기록 반영을 확인하세요.</li></ol>
      <p>PC 랜선은 휴대폰 Wi-Fi를 제공하는 공유기의 LAN 쪽에 연결하는 것이 기본입니다. 중계기·메시도 같은 내부망으로 연결돼 있으면 사용할 수 있습니다. 게스트 Wi-Fi나 기기 간 통신 차단, 서로 분리된 공유기 망은 앱에서 우회하지 않습니다.</p>
      {!view.needsNetworkSettings && <button type="button" className="secondary-button" disabled={busy} onClick={() => request("network-settings")}>Windows 연결 설정 열기</button>}
      <p>휴대폰에서 설치 페이지가 열리지 않으면 문제번호 302를, 동기화 오류는 ‘진단정보 복사’를 알려주세요. 공유기 초기화나 앱 삭제는 하지 마세요.</p>
    </details>
    {children}
  </section>;
}
