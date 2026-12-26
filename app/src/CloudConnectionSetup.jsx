import { useMemo, useState } from "react";
import {
  CheckCircle,
  CloudArrowUp,
  DeviceMobile,
  LockKey,
  Monitor,
  WarningCircle,
} from "@phosphor-icons/react";
import "./cloudConnectionSetup.css";

function cleanDeviceCode(value) {
  return String(value ?? "").replace(/\D/gu, "").slice(0, 6);
}

function publicSetupError(error) {
  return error?.message || "연결을 완료하지 못했습니다. 인터넷을 확인한 뒤 다시 시도해 주세요.";
}

export function CloudConnectionSetup({
  cloudConnection = {},
  deviceKind = "desktop_client",
  storageReady = false,
  storageError = null,
  activateCloudStore,
  enrollCloudDevice,
}) {
  const isFold = deviceKind === "android_foldable";
  const [activationCode, setActivationCode] = useState("");
  const [deviceCode, setDeviceCode] = useState("");
  const [displayName, setDisplayName] = useState(isFold ? "상담 폴더폰" : "매장 PC");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const submitReady = useMemo(() => (
    storageReady
    && !submitting
    && displayName.trim()
    && (isFold ? deviceCode.length === 6 : activationCode.trim().length >= 12)
  ), [activationCode, deviceCode, displayName, isFold, storageReady, submitting]);

  async function submit(event) {
    event.preventDefault();
    if (!submitReady) return;
    setSubmitting(true);
    setError(null);
    try {
      if (isFold) {
        await enrollCloudDevice({ deviceCode, displayName: displayName.trim() });
      } else {
        await activateCloudStore({ activationCode: activationCode.trim(), displayName: displayName.trim() });
      }
    } catch (nextError) {
      setError(nextError);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="cloud-setup-shell">
      <section className="cloud-setup-card" aria-labelledby="cloud-setup-title">
        <header className="cloud-setup-brand">
          <span className="cloud-setup-logo">BC</span>
          <div>
            <span>BODY CONDITIONER</span>
            <strong>바디컨디셔너</strong>
          </div>
        </header>

        <div className="cloud-setup-intro">
          <span className="cloud-setup-icon" aria-hidden="true">
            {isFold ? <DeviceMobile size={30} weight="duotone" /> : <Monitor size={30} weight="duotone" />}
          </span>
          <p className="cloud-setup-step">처음 한 번만 진행합니다</p>
          <h1 id="cloud-setup-title">{isFold ? "매장 기기에 연결" : "매장 사용 시작"}</h1>
          <p>
            {isFold
              ? "매장 PC에 표시된 6자리 코드만 입력하면 연결됩니다."
              : "설치 안내와 함께 받은 활성화 코드를 입력하면 준비가 끝납니다."}
          </p>
        </div>

        <form className="cloud-setup-form" onSubmit={submit}>
          <label>
            <span>기기 이름</span>
            <input
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value.slice(0, 40))}
              autoComplete="off"
              placeholder={isFold ? "예: 상담 폴더폰" : "예: 매장 PC"}
              disabled={submitting}
            />
          </label>

          {isFold ? (
            <label>
              <span>6자리 기기 추가 코드</span>
              <input
                className="cloud-device-code-input"
                value={deviceCode}
                onChange={(event) => setDeviceCode(cleanDeviceCode(event.target.value))}
                inputMode="numeric"
                pattern="[0-9]{6}"
                autoComplete="one-time-code"
                enterKeyHint="done"
                maxLength={6}
                placeholder="000000"
                aria-describedby="cloud-device-code-help"
                disabled={submitting}
                autoFocus
              />
              <small id="cloud-device-code-help">코드는 5분 동안 사용할 수 있습니다.</small>
            </label>
          ) : (
            <label>
              <span>매장 활성화 코드</span>
              <input
                value={activationCode}
                onChange={(event) => setActivationCode(event.target.value)}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck="false"
                autoComplete="off"
                placeholder="안내받은 코드를 붙여넣으세요"
                disabled={submitting}
                autoFocus
              />
              <small>이 코드는 첫 PC에서 한 번만 사용합니다.</small>
            </label>
          )}

          {(storageError || cloudConnection.statusError || error) && (
            <div className="cloud-setup-error" role="alert">
              <WarningCircle size={21} weight="fill" />
              <span>{publicSetupError(error ?? storageError ?? cloudConnection.statusError)}</span>
            </div>
          )}

          {!storageReady && !storageError && (
            <div className="cloud-setup-preparing" role="status">
              <CloudArrowUp size={21} /> 이 기기의 안전한 저장공간을 준비하고 있습니다.
            </div>
          )}

          <button type="submit" className="cloud-setup-submit" disabled={!submitReady}>
            {submitting ? "연결하는 중…" : isFold ? "연결하고 시작" : "활성화하고 시작"}
          </button>
        </form>

        <footer className="cloud-setup-assurance">
          <span><CheckCircle size={18} weight="fill" /> 이후에는 자동으로 연결됩니다</span>
          <span><LockKey size={18} /> 인터넷이 없어도 입력은 이 기기에 저장됩니다</span>
        </footer>

        <p className="cloud-setup-safety">현재 연결 검증판은 합성 프로그램만 동기화하며 실고객 정보는 전송하지 않습니다.</p>
      </section>
    </main>
  );
}

export default CloudConnectionSetup;

