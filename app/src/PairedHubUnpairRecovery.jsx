import { useState } from "react";
import { ArrowClockwise, LockKey, WarningCircle } from "@phosphor-icons/react";
import "./staffLogin.css";

export function PairedHubUnpairRecovery({
  storageReady = false,
  storageError = null,
  retryConfirmation,
}) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);

  async function retry() {
    if (checking || typeof retryConfirmation !== "function") return;
    setChecking(true);
    setError(null);
    try {
      await retryConfirmation();
    } catch (nextError) {
      setError(nextError);
    } finally {
      setChecking(false);
    }
  }

  return (
    <main className="staff-login-screen">
      <section className="staff-login-card" aria-labelledby="unpair-confirmation-title">
        <div className="staff-login-copy">
          <span className="eyebrow">DEVICE CHECK</span>
          <h1 id="unpair-confirmation-title">PC 해제 결과 확인 중</h1>
          <p>PC가 연결 해제 요청을 처리했는지 아직 확정되지 않았습니다. 확인이 끝날 때까지 고객 작업과 동기화를 잠시 잠급니다.</p>
        </div>

        <div className="staff-login-boundary">
          <LockKey size={19} />
          <span>기존 연결정보와 기기 기록은 보존됨</span>
          <small>새 QR을 만들거나 앱 데이터를 지우지 마세요.</small>
        </div>

        <div className="staff-login-state error" role="status">
          <WarningCircle size={19} weight="fill" />
          <span>PC 앱을 켠 뒤 다시 확인하면, 연결 유지 또는 해제 완료 상태로 안전하게 전환합니다.</span>
        </div>

        {storageError && (
          <div className="staff-login-state error" role="alert">
            <WarningCircle size={19} weight="fill" />
            <span>기기 기록을 읽지 못했습니다. 앱을 삭제하지 말고 문제번호 198을 알려주세요.</span>
          </div>
        )}
        {error && (
          <div className="staff-login-state error" role="alert">
            <WarningCircle size={19} weight="fill" />
            <span>PC 프로그램을 켠 뒤 ‘PC 해제 결과 다시 확인’을 눌러주세요. 계속되면 문제번호 107을 알려주세요.</span>
          </div>
        )}

        <button
          className="primary-button staff-login-submit"
          type="button"
          onClick={retry}
          disabled={!storageReady || checking || typeof retryConfirmation !== "function"}
        >
          <ArrowClockwise size={18} weight="bold" />
          {checking ? "확인 중" : "PC 해제 결과 다시 확인"}
        </button>
      </section>
    </main>
  );
}
