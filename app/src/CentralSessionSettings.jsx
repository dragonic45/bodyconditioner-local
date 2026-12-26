import { normalizePcSessionHours, MIN_PC_SESSION_HOURS, MAX_CENTRAL_SESSION_HOURS } from "./domain/centralSessionPolicy.js";

export function CentralSessionSettings({ settings, setSettings }) {
  return <label><span>PC 로그인 유지시간</span>
    <select aria-label="PC 로그인 유지시간" value={normalizePcSessionHours(settings.security?.centralSessionHours)}
      onChange={event => setSettings(current => ({ ...current, security: { ...current.security, centralSessionHours: Number(event.target.value) } }))}>
      {Array.from({ length: MAX_CENTRAL_SESSION_HOURS - MIN_PC_SESSION_HOURS + 1 }, (_, i) => i + MIN_PC_SESSION_HOURS).map(hours => <option key={hours} value={hours}>{hours}시간{hours === 8 ? " (기본)" : ""}</option>)}
    </select>
    <small>잠시 자리를 비워도 자동으로 잠기지 않습니다. 로그인한 뒤 선택한 시간이 지나면 PIN으로 다시 확인합니다. 변경은 다음 로그인부터 적용하며, 직접 잠금·로그아웃·전체 종료는 언제든 가능합니다. 저장하지 않은 입력은 잠금으로 지워지지 않습니다.</small>
  </label>;
}
