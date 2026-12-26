import { useEffect, useRef, useState } from "react";
import { createSyncDiagnostics, safeSyncDiagnosticCode } from "./syncDiagnostics.js";
import { describeSyncRecovery, describeSyncRecoveryResult } from "./syncRecovery.js";
import { getOperatorConnectionMessage } from "./operatorConnectionHelp.js";
import { useAppVersion } from "./AppVersion.jsx";
import "./syncSupportDetails.css";

export function SyncSupportDetails({ error, activity, status, summary, onCheckConnection, onRetry, disabled = false, sessionKey = "" }) {
  const { version } = useAppVersion();
  const [feedback, setFeedback] = useState({ sessionKey });
  const guard = useRef({ sessionKey, sessionToken: {}, token: null, mounted: true });
  if (guard.current.sessionKey !== sessionKey) {
    guard.current.sessionKey = sessionKey;
    guard.current.sessionToken = {};
    guard.current.token = null;
  }
  useEffect(() => {
    guard.current.mounted = true;
    return () => { guard.current.mounted = false; guard.current.token = null; };
  }, []);
  useEffect(() => { setFeedback({ sessionKey }); }, [sessionKey]);
  const current = feedback.sessionKey === sessionKey ? feedback : {};
  const busy = Boolean(guard.current.token);
  const view = describeSyncRecovery({ status, activity, summary, error, canRetry: typeof onRetry === "function" && !disabled });
  const update = changes => setFeedback(previous => ({ ...(previous.sessionKey === sessionKey ? previous : {}), sessionKey, ...changes }));
  const isCurrent = token => guard.current.mounted && guard.current.sessionKey === sessionKey && guard.current.token === token;
  async function run(kind) {
    if (disabled || guard.current.token || (kind === "retry" && !view.retry.allowed)) return;
    const operation = kind === "check" ? onCheckConnection : onRetry;
    if (typeof operation !== "function") return;
    const token = {};
    guard.current.token = token;
    update({ running: kind, result: null });
    try {
      const result = await operation();
      if (kind === "check" && (!result || typeof result !== "object" || result.statusError)) {
        throw { code: safeSyncDiagnosticCode(result?.statusError?.code ?? result?.statusError ?? "SYNC_QUEUE_STATUS_FAILED") };
      }
      if (isCurrent(token)) update({ result: kind === "check"
        ? { label: "연결 상태를 다시 읽었습니다", detail: "이 기기의 연결 상태를 다시 읽었습니다. 실제 전송 결과는 기록 맞추기에서 확인하세요." }
        : describeSyncRecoveryResult(result) });
    } catch (next) {
      if (isCurrent(token)) update({ result: { label: "요청을 완료하지 못했습니다", detail: getOperatorConnectionMessage({ code: safeSyncDiagnosticCode(next?.code) }, { platform: status?.platform }).replaceAll("동기화 새로고침", "저장된 기록 맞추기") } });
    } finally {
      if (isCurrent(token)) { guard.current.token = null; update({ running: null }); }
    }
  }
  async function copyDiagnostics() {
    const copySession = guard.current.sessionToken;
    const report = createSyncDiagnostics({ error, activity, status, summary, version: version ?? "unknown" });
    update({ text: report, notice: "" });
    try {
      await navigator.clipboard.writeText(report);
      if (guard.current.mounted && guard.current.sessionToken === copySession) update({ notice: "진단정보를 복사했습니다. 문의할 때 붙여넣어주세요." });
    } catch {
      if (guard.current.mounted && guard.current.sessionToken === copySession) update({ notice: "아래 내용을 길게 누르거나 선택해 복사해주세요." });
    }
  }
  return <details className="workspace-sync-enrol sync-support-details"><summary>연결 복구 도우미 · 진단정보</summary>
    <div className="sync-support-body">
    <p className="sync-support-intro">현재 상태를 살펴보고 저장된 기록을 매장 PC와 다시 맞출 수 있습니다.</p>
    <p className="sync-support-muted">이미 해본 조치라면 반복하지 않고 결과를 제보에 남길 수 있습니다.</p>
    <dl className="sync-support-status">
      {[["연결 상태", view.connection], ["이 기기 업무", view.localWork], ["저장된 기록", view.records]].map(([title, item]) => <div key={title}>
        <dt>{title}</dt><dd><strong>{item.label}</strong><p>{item.detail}</p></dd>
      </div>)}
    </dl>
    {view.issue && <div className="sync-support-issue"><strong>문제번호 {view.issue.number} · {view.issue.title}</strong><p>{view.issue.action}</p></div>}
    <div className="sync-support-actions">
      {typeof onCheckConnection === "function" && <button type="button" className="secondary-button" disabled={disabled || busy} onClick={() => run("check")}>{current.running === "check" ? "연결 상태 확인 중…" : "연결 상태 다시 확인"}</button>}
      {typeof onRetry === "function" && <button type="button" className="secondary-button sync-support-retry" disabled={disabled || busy || !view.retry.allowed} onClick={() => run("retry")}>{current.running === "retry" ? "저장된 기록 맞추는 중…" : "저장된 기록 맞추기"}</button>}
    </div>
    {typeof onRetry === "function" && !view.retry.allowed && <p className="sync-support-muted">{view.retry.reason}</p>}
    <p className="sync-support-muted">기록 맞추기는 기존 매장 PC 연결을 사용합니다. 본사로 고객정보를 보내는 기능이 아닙니다.</p>
    {current.result && <div className="sync-support-result" role="status"><strong>{current.result.label}</strong><p>{current.result.detail}</p></div>}
    <div className="sync-support-diagnostics">
    <p>문제번호와 전송 단계·건수만 담습니다. 고객정보·직원 이름·PIN·Wi-Fi 비밀번호는 포함하지 않습니다.</p>
    <button type="button" className="secondary-button" onClick={copyDiagnostics}>진단정보 복사</button>
    {current.notice && <p role="status">{current.notice}</p>}
    {current.text && <textarea readOnly rows={8} aria-label="지원용 진단정보" value={current.text} />}
    </div></div>
  </details>;
}
