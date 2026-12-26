export function validateStoreWifiSettings({ ssid = "", passphrase = "" } = {}) {
  if (typeof ssid !== "string" || !ssid.trim() || new TextEncoder().encode(ssid).length > 32 || /[\u0000-\u001f\u007f-\u009f]/u.test(ssid)) {
    return "Wi-Fi 이름은 1~32바이트로 입력해주세요. 한글은 한 글자에 보통 3바이트입니다.";
  }
  if (typeof passphrase !== "string" || !/^[\x20-\x7e]{8,63}$/.test(passphrase)) {
    return "비밀번호는 영문·숫자·기호·공백을 사용해 8~63자로 입력해주세요.";
  }
  return null;
}

export function createWifiJoinPayload(settings) {
  const error = validateStoreWifiSettings(settings);
  if (error) throw new Error(error);
  const escape = (value) => value.replace(/[\\;,:\"]/g, "\\$&");
  return `WIFI:T:WPA;S:${escape(settings.ssid)};P:${escape(settings.passphrase)};;`;
}

export function makeStoreWifiUpdate(snapshot, draft) {
  const next = { ssid: draft.ssid, passphrase: draft.passphrase === "" ? snapshot.passphrase : draft.passphrase };
  const error = validateStoreWifiSettings(next);
  if (error) throw new Error(error);
  if (!snapshot.revision) throw new Error("현재 Wi-Fi 설정을 다시 확인한 뒤 변경해주세요.");
  return { ...next, expectedRevision: snapshot.revision };
}
