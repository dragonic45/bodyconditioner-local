import { useEffect, useState } from "react";
import { Microphone } from "@phosphor-icons/react";
import { VoiceDock } from "./VoiceDock.jsx";
import { voiceEngineLabel } from "./voicePresentation.js";

export function VoiceSettings({ voice, canManage = false, separateCapture = false }) {
  const [mode, setMode] = useState(voice.policy?.mode ?? "off");
  const [days, setDays] = useState(String(voice.policy?.days ?? 30));
  useEffect(() => { setMode(voice.policy?.mode ?? "off"); setDays(String(voice.policy?.days ?? 30)); }, [voice.policy?.mode, voice.policy?.days]);
  const validDays = Number.isSafeInteger(Number(days)) && Number(days) > 0;
  return <section className="settings-card voice-settings">
    <div className="settings-card-heading"><Microphone size={23} /><div>
      {separateCapture ? <h2>휴대폰 녹음 보관함</h2> : <><h2>상담 녹음·원음 보관</h2><p>{voiceEngineLabel(voice.engine)}</p></>}
    </div></div>
    <VoiceDock voice={voice} compact reviewOnly />
    {canManage && <form className="settings-inline-fields" onSubmit={(event) => {
      event.preventDefault();
      if (mode === "days_after_confirmation" && !validDays) return;
      void voice.savePolicy({ version: 1, mode, days: mode === "days_after_confirmation" ? Number(days) : null });
    }}>
      <label><span>앞으로 시작할 녹음의 원음 자동삭제</span><select disabled={!voice.enabled || voice.busy} value={mode} onChange={(event) => setMode(event.target.value)}>
        <option value="off">사용 안 함 · 직접 삭제</option>
        <option value="after_confirmation">직원 확인·PC 반영 완료 후</option>
        <option value="days_after_confirmation">직원 확인 후 지정 일수 보관</option>
      </select></label>
      {mode === "days_after_confirmation" && <label><span>보관 일수</span><input aria-label="보관 일수" inputMode="numeric" type="text" value={days} onChange={(event) => setDays(event.target.value.replace(/\D/g, ""))} required aria-invalid={!validDays} /><small>원하는 일수를 입력해주세요.</small></label>}
      <button className="primary-button" type="submit" disabled={!voice.enabled || voice.busy || (mode === "days_after_confirmation" && !validDays)}>보관 설정 저장</button>
    </form>}
    <p className="voice-feedback">새 녹음부터 적용 · 기존 원음 유지 · 미확인·미수신·보호 원음은 자동삭제하지 않음</p>
  </section>;
}
