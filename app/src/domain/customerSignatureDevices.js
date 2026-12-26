export function signatureDeviceLabel(device) {
  const kind=device.deviceKind==='tablet'?'태블릿':device.deviceKind==='phone'?'스마트폰':device.customerOnly?'고객용 기기':'휴대기기';
  const seen=Date.parse(device.lastResponseAt),age=Date.now()-seen;
  const status=Number.isFinite(seen)?age>=0&&age<=120000?'최근 응답':'연결 다시 확인':'연결 확인 전';
  return `${kind} · ${device.displayName}${device.customerOnly?' · 고객용':''} · ${status}`;
}
export function preferredSignatureDevice(devices) {
  const current=devices.filter(device=>device.customerOnly===true&&device.deviceKind==='tablet'
    &&Number.isFinite(Date.parse(device.lastResponseAt))&&Date.now()-Date.parse(device.lastResponseAt)>=0&&Date.now()-Date.parse(device.lastResponseAt)<=120000);
  return current.length===1?current[0].deviceId:'';
}
