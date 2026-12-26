import { useEffect, useRef, useState } from 'react';
import { activeStorageApi, storageErrorMessage } from './activeStorage.js';
import './activeStorage.css';
import { StorageEditReview } from './StorageEditReview.jsx';

export function ActiveStoragePanel({ api = activeStorageApi, editsApi = null }) {
  const [status, setStatus] = useState(null), [destination, setDestination] = useState('');
  const [plan, setPlan] = useState(null), [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [approvalNeeded, setApprovalNeeded] = useState(false);
  const [cleanupConfirmed, setCleanupConfirmed] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; api.status().then(value => { if (live.current) setStatus(value); }).catch(e => { if (live.current) setError(storageErrorMessage(e)); }); return () => { live.current = false; }; }, [api]);
  async function perform(action) {
    if (busy) return; setBusy(true); setError('');
    try { await action(); } catch (e) { if (live.current) { setError(storageErrorMessage(e)); setApprovalNeeded(e?.code === 'STORAGE_PROBE_APPROVAL_REQUIRED'); } }
    finally { if (live.current) setBusy(false); }
  }
  return <section className="settings-card active-storage-panel">
    <div className="settings-card-heading"><div><h2>작업자료 저장 위치</h2><p>고객 원본은 PC 또는 연결된 DAS에 보관합니다. NAS로 보내지 않습니다.</p></div></div>
    {status && <><p><strong>{status.mode === 'das' ? 'DAS에서 사용' : '이 PC에서 사용'}</strong>{status.ready ? '' : ' · 저장장치 확인 필요'}</p>
      <p className="archive-path">{status.path}</p>
      {status.mode === 'das' && <p>Windows 드라이브 암호화 · {status.ready ? '현재 연결 확인' : '보호 상태 확인 필요'}</p>}
      {status.sourcePreserved && <details><summary>이전 PC 사본 정리 필요</summary>
        <p>새 저장 위치에서 기존 기록이 열리는지 먼저 확인해주세요. 이전 PC 사본은 암호화된 DAS에 이전용 복구 사본을 만들고 대조한 뒤 정리합니다. 별도 장치의 정기 백업을 대신하지는 않습니다.</p>
        <label><input type="checkbox" checked={cleanupConfirmed} disabled={busy} onChange={e => setCleanupConfirmed(e.target.checked)} />DAS에서 기존 기록을 확인했으며, PC의 이전 사본을 정리합니다.</label>
        <button type="button" className="secondary-button" disabled={busy || !cleanupConfirmed} onClick={() => perform(async () => {
          await api.finishCleanup(); const next = await api.status({ fresh: true }); if (live.current) { setStatus(next); setCleanupConfirmed(false); }
        })}>복구 사본 확인 후 PC 사본 정리</button>
      </details>}
      {status.migrationError && <p role="alert">이전이 완료되지 않아 기존 자료를 유지했습니다. {storageErrorMessage(status.migrationError)}</p>}
    </>}
    {status?.mode === 'das' && editsApi && <StorageEditReview api={editsApi} />}
    <details><summary>DAS로 작업자료 옮기기</summary>
      <p>Windows에서 BitLocker 암호화를 완료하고 복구키를 별도로 보관한 뒤 진행해주세요. 자료 보관 파일과는 달리 매일 사용하는 작업 위치를 바꿉니다.</p>
      <label>새 빈 폴더 경로<input type="text" value={destination} placeholder="예: E:\바디컨디셔너 자료" disabled={busy} onChange={e => { setDestination(e.target.value); setPlan(null); setConfirmed(false); setApprovalNeeded(false); }} /></label>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => perform(async () => {
        const value = await api.chooseFolder(); if (value?.path && live.current) { setDestination(value.path); setPlan(null); setConfirmed(false); setApprovalNeeded(false); }
      })}>폴더 선택</button>
      <button type="button" className="secondary-button" disabled={busy || !destination.trim()} onClick={() => perform(async () => {
        const value = await api.prepare(destination.trim()); if (live.current) { setPlan(value); setConfirmed(false); }
      })}>저장 위치·암호화 확인</button>
      {approvalNeeded && <button type="button" className="secondary-button" disabled={busy} onClick={() => perform(async () => {
        await api.approveProbe(destination.trim()); const value = await api.prepare(destination.trim());
        if (live.current) { setApprovalNeeded(false); setPlan(value); setConfirmed(false); }
      })}>Windows 승인으로 상태만 확인</button>}
      {plan && <div className="archive-review"><h3>자료 이전 준비</h3><p className="archive-path">{plan.destination}</p>
        <p>{Number(plan.files).toLocaleString()}개 파일 · 약 {Math.ceil(Number(plan.bytes) / 1024 / 1024).toLocaleString()}MB (종료 후 다시 확인)</p>
        <p>앱을 종료한 뒤 다음 실행에서 복사하고 내용을 대조합니다. 기존 원본은 바로 지우지 않습니다.</p>
        <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />모든 작성을 저장했고, 복구키를 별도로 보관했습니다.</label>
        <button type="button" className="primary-button" disabled={busy || !confirmed} onClick={() => perform(() => api.schedule(plan.planId))}>이전 준비 후 프로그램 종료</button>
      </div>}
    </details>
    {busy && <p role="status">저장 위치를 확인하는 중입니다.</p>}{error && <p role="alert">{error}</p>}
  </section>;
}

// This gate runs before App mounts, so a blocked DAS boot never initialises a
// fresh customer DB, restores a customer route, or starts frontend sync pumps.
export function ActiveStorageBootGate({ children, api = activeStorageApi }) {
  const [status, setStatus] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { let live = true; api.status().then(s => { if (live) setStatus(s); }).catch(e => { if (live) setError(storageErrorMessage(e)); }); return () => { live = false; }; }, [api]);
  if (status?.ready && !status.restartRequired) return children;
  async function recheck() {
    setBusy(true); setError('');
    try { const next = await api.status({ fresh: true }); setStatus(next); if (next.restartRequired && (next.ready || next.code === 'STORAGE_PROBE_APPROVAL_REQUIRED')) await api.restart(); }
    catch (e) { setError(storageErrorMessage(e)); } finally { setBusy(false); }
  }
  return <main className="workspace-page"><section className="settings-card"><h1>작업 저장장치 확인</h1>
    {!status && !error ? <p role="status">저장 위치를 확인하는 중입니다.</p> : <>
      <p>기존 고객자료를 보호하기 위해 업무 화면을 아직 열지 않았습니다.</p>
      <p role="alert">{error || (status?.ready && status.restartRequired ? '저장장치를 확인했습니다. 프로그램을 다시 열어 원래 자료를 사용합니다.' : storageErrorMessage(status?.code))}</p>
      <p>원래 DAS를 연결하고 Windows에서 드라이브 잠금을 풀어 주세요. 다른 위치에 빈 자료를 만들지는 않습니다.</p>
      <button type="button" className="primary-button" disabled={busy} onClick={recheck}>연결 확인 후 다시 열기</button>
    </>}
  </section></main>;
}
