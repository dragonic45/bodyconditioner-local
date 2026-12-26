import { useEffect, useId, useRef, useState } from 'react';
import './storeWorkspace.css';

export async function desktopStoreWorkspace(action, input = {}) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('desktop_store_workspace', { input: { action, ...input } });
}
function message(error) {
  const code = error?.code ?? '';
  if (code === 'STORE_WORKSPACE_LOGOUT_REQUIRED') return '현재 계정에서 로그아웃한 뒤 매장 업무 공간을 바꿔주세요.';
  if (code === 'STORE_WORKSPACE_MISSING') return '선택한 매장의 자료 위치를 확인하지 못했습니다. 연결된 저장 장치를 확인해주세요. 기존 자료는 그대로입니다.';
  if (/IN_PROGRESS|BUSY/.test(code)) return '업무 공간 전환을 준비하고 있습니다. 완료를 기다리거나 전환을 취소해주세요.';
  return '업무 공간을 바꾸지 못했습니다. 기존 자료와 연결은 그대로입니다. 다시 확인해주세요.';
}
function checked(value) {
  if (value?.available === false) return value;
  if (value?.available !== true || typeof value.activeId !== 'string' || !Array.isArray(value.entries)
    || value.entries.some(entry => typeof entry?.id !== 'string' || typeof entry.label !== 'string' || typeof entry.current !== 'boolean')
    || value.entries.filter(entry => entry.current && entry.id === value.activeId).length !== 1
    || value.pending !== null && (typeof value.pending?.id !== 'string' || typeof value.pending?.label !== 'string')) throw { code: 'STORE_WORKSPACE_RESPONSE_INVALID' };
  return value;
}

export function StoreWorkspaceChooser({ api = desktopStoreWorkspace, onRequestHostExit, disabled = false, proposedLabel = '', proposedMembership = null }) {
  const id = useId(), heading = useRef(null), mounted = useRef(false), running = useRef(false);
  const attemptedMembership = useRef(null);
  const [status, setStatus] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(Boolean(proposedLabel)), [label, setLabel] = useState(proposedLabel);
  async function load() {
    if (running.current) return;
    running.current = true;
    try { const value = checked(await api('status')); if (mounted.current) { setStatus(value); setError(''); } }
    catch (failure) { if (mounted.current) setError(message(failure)); }
    finally { running.current = false; }
  }
  useEffect(() => {
    mounted.current = true; void load();
    const refresh = () => { void load(); }; window.addEventListener('focus', refresh);
    let dispose, cancelled = false;
    if (api === desktopStoreWorkspace) void import('@tauri-apps/api/event').then(({ listen }) => listen('desktop-store-workspace-changed', refresh))
      .then(unlisten => { if (cancelled) unlisten(); else dispose = unlisten; }).catch(() => {});
    return () => { mounted.current = false; cancelled = true; dispose?.(); window.removeEventListener('focus', refresh); };
  }, [api]);
  useEffect(() => {
    if (proposedLabel) { setLabel(proposedLabel.slice(0, 80)); setOpen(true); }
  }, [proposedLabel]);
  useEffect(() => { if (open && proposedLabel) heading.current?.focus(); }, [open, proposedLabel]);
  useEffect(() => {
    if (!proposedMembership?.storeId || !status?.available || status.pending || disabled || running.current || typeof onRequestHostExit !== 'function') return;
    const key = proposedMembership.storeId + ':' + proposedMembership.accountId;
    if (attemptedMembership.current === key) return;
    attemptedMembership.current = key; setOpen(true);
    void prepare('prepare-store', { storeId: proposedMembership.storeId, label: proposedMembership.storeName });
  }, [proposedMembership, status, disabled, onRequestHostExit]);
  async function prepare(action, input) {
    if (disabled || running.current || status?.pending || typeof onRequestHostExit !== 'function') return;
    running.current = true; setBusy(true); setError('');
    try {
      const next = checked(await api(action, input));
      if (mounted.current) setStatus(next);
      if (!next.pending) throw { code: 'STORE_WORKSPACE_RESPONSE_INVALID' };
      // The ordinary application exit flow confirms unsaved work and drains
      // open work windows. Native selects the new root only after that passes.
      if (await onRequestHostExit() === false) {
        const cancelled = checked(await api('cancel')); if (mounted.current) setStatus(cancelled);
      }
    } catch (failure) {
      try { const next = checked(await api('cancel')); if (mounted.current) setStatus(next); } catch { /* Keep the original failure visible. */ }
      if (mounted.current) setError(message(failure));
    } finally { running.current = false; if (mounted.current) setBusy(false); }
  }
  async function cancel() {
    if (running.current || disabled) return;
    running.current = true; setBusy(true);
    try { const next = checked(await api('cancel')); if (mounted.current) { setStatus(next); setError(''); } }
    catch (failure) { if (mounted.current) setError(message(failure)); }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  }
  if (status?.available === false) return null;
  const blocked = disabled || busy || !status || Boolean(status.pending) || typeof onRequestHostExit !== 'function';
  return <details className="store-workspace-chooser" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>다른 매장 업무 공간</summary>
    <div className="store-workspace-body">
      <h3 ref={heading} tabIndex={-1}>사용할 매장을 선택하세요</h3>
      <p>매장별로 자료와 로그인을 따로 보관합니다. 공간을 바꾸면 앱이 다시 열립니다.</p>
      {status && <ul className="store-workspace-list">{status.entries.map(entry => <li key={entry.id}>
        <span>{entry.label}{entry.current && <strong> · 현재 사용</strong>}</span>
        {!entry.current && <button type="button" disabled={blocked} onClick={() => prepare('prepare-select', { workspaceId: entry.id })}>이 공간 열기</button>}
      </li>)}</ul>}
      {proposedMembership?.storeId ? <div className="store-workspace-proposal"><strong>{proposedMembership.storeName}</strong>
        <p>선택한 매장의 업무 공간으로 연결합니다. 기존 매장 자료와 권한은 그대로 보관합니다.</p>
        {!status?.pending && <button type="button" disabled={blocked} onClick={() => prepare('prepare-store', { storeId: proposedMembership.storeId, label: proposedMembership.storeName })}>선택한 매장 열기</button>}
      </div> : <form onSubmit={event => { event.preventDefault(); if (label.trim()) void prepare('prepare-create', { label: label.trim() }); }}>
        <label htmlFor={id + '-label'}>별도 업무 공간 이름</label>
        <input id={id + '-label'} value={label} maxLength={80} disabled={blocked} onChange={event => setLabel(event.target.value)} placeholder="예: 가상 원장 매장" />
        <button type="submit" disabled={blocked || !label.trim()}>별도 업무 공간 만들어 열기</button>
      </form>}
      <p className="store-workspace-note">기존 자료는 그대로 남습니다. 새 공간에서 기존 계정으로 로그인하며, 다른 PC의 고객자료와 휴대폰 연결은 자동으로 가져오지 않습니다.</p>
      {status?.pending && <div role="status"><p>‘{status.pending.label}’로 전환을 준비했습니다. 앱의 종료 확인을 마치면 다시 열립니다.</p>
        <button type="button" disabled={disabled || busy} onClick={cancel}>전환 취소</button></div>}
      {error && <div role="alert"><p>{error}</p><button type="button" disabled={disabled || busy} onClick={load}>업무 공간 다시 확인</button></div>}
    </div>
  </details>;
}
