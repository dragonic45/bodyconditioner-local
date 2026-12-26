import { useCallback, useEffect, useRef, useState } from "react";
import { pairedHubClient } from "./native/pairedHubClient.js";
import { getOperatorConnectionMessage } from "./operatorConnectionHelp.js";
import { describeDeviceSyncRequest } from "./deviceSyncRequestUi.js";
import { formatDeviceOperationDateTime } from "./deviceOperationsUi.js";
import "./deviceSyncRequests.css";

export function DeviceSyncRequests({ client = pairedHubClient }) {
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const alive = useRef(false);
  const loadingRef = useRef(false);
  const requestRef = useRef(false);
  const pendingIntents = useRef(new Map());
  const refresh = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    try {
      const response = await client.deviceSyncStatus();
      if (!Array.isArray(response?.devices)) throw { code: "DEVICE_SYNC_STATUS_FAILED" };
      if (alive.current) { setDevices(response.devices); setError(""); }
    } catch (next) { if (alive.current) setError(getOperatorConnectionMessage(next, { platform: "windows" })); }
    finally { loadingRef.current = false; if (alive.current) setLoading(false); }
  }, [client]);
  useEffect(() => {
    alive.current = true;
    refresh();
    const timer = setInterval(() => { if (document.visibilityState !== "hidden") refresh(); }, 5_000);
    return () => { alive.current = false; clearInterval(timer); };
  }, [refresh]);
  async function request(device) {
    if (requestRef.current) return;
    requestRef.current = true; setBusy(device.deviceId); setError(""); setNotice("");
    let idempotencyKey = pendingIntents.current.get(device.deviceId);
    if (!idempotencyKey) {
      idempotencyKey = globalThis.crypto.randomUUID();
      pendingIntents.current.set(device.deviceId, idempotencyKey);
    }
    try {
      const result = await client.requestDeviceSync({ deviceId: device.deviceId, idempotencyKey });
      if (result?.accepted !== true || !result.request?.requestId) throw { code: "DEVICE_SYNC_REQUEST_FAILED" };
      pendingIntents.current.delete(device.deviceId);
      if (alive.current) {
        setDevices(current => current.map(item => item.deviceId === device.deviceId ? { ...item, request: result.request } : item));
        setNotice("PC에 요청을 접수했습니다. 전송 완료는 아래 결과에서 확인해주세요.");
      }
    } catch (next) { if (alive.current) setError(getOperatorConnectionMessage(next, { platform: "windows" })); }
    finally { requestRef.current = false; if (alive.current) setBusy(null); }
  }
  return <section className="device-sync-requests" aria-label="휴대폰 동기화 요청">
    <div className="device-sync-requests-heading"><div><h3>휴대폰 동기화 요청</h3><p>등록된 휴대폰에 요청을 남깁니다. 휴대폰이 꺼져 있거나 연결되지 않으면 요청을 보관합니다.</p></div>
      <button type="button" className="secondary-button" disabled={loading || busy !== null} onClick={refresh}>요청 상태 확인</button></div>
    {loading ? <p role="status">등록된 휴대폰을 확인하고 있습니다.</p> : devices.length === 0 && !error ? <p>등록된 휴대폰이 없습니다. 위의 휴대폰 연결 안내에서 먼저 연결해주세요.</p> : null}
    <div className="device-sync-request-list">{devices.map(device => {
      const presentation = describeDeviceSyncRequest(device.request);
      const waiting = ["queued", "received"].includes(device.request?.state);
      return <article key={device.deviceId} className="device-sync-request-row">
        <div><strong>{device.displayName || "등록된 휴대폰"}</strong><p>{presentation.label}</p><small>{presentation.detail}</small>
          {device.request?.acceptedAt && <small>요청 {formatDeviceOperationDateTime(device.request.acceptedAt)}</small>}
          {device.request?.pcAcknowledgedAt && <small>전송 확인 {formatDeviceOperationDateTime(device.request.pcAcknowledgedAt)}</small>}</div>
        <button type="button" className="secondary-button" disabled={busy !== null || waiting || device.registrationState !== "active"} onClick={() => request(device)}>{busy === device.deviceId ? "요청 중" : waiting ? "요청 대기 중" : "지금 동기화 요청"}</button>
      </article>;
    })}</div>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    <p>휴대폰 앱이 요청을 받으면 앱 화면에 표시합니다. 최신 앱은 PC에서 받을 수 있는 버전도 확인합니다. 휴대폰에서 앱을 열면 보관된 요청을 받을 수 있습니다.</p>
  </section>;
}
