import { useEffect, useRef, useState } from 'react';
import { createWorkbook, XLSX_MEDIA_TYPE } from './domain/workbookExport.js';

export async function saveWorkbook({ bytes, filename }, assertCurrent = () => {}) {
  assertCurrent();
  if (window.__TAURI_INTERNALS__) {
    const { invoke } = await import('@tauri-apps/api/core');
    assertCurrent();
    const result = await invoke('save_workbook_file', { action:'select', filename, bytes:Array.from(bytes) });
    if (result?.status === 'cancelled') throw new DOMException('파일 저장 취소','AbortError');
    if (result?.status !== 'selected' || typeof result.ticket !== 'string') throw new Error('WORKBOOK_SAVE_FAILED');
    try {
      assertCurrent();
      const saved = await invoke('save_workbook_file', { action:'write', ticket:result.ticket });
      if (saved?.status !== 'saved') throw new Error('WORKBOOK_SAVE_FAILED');
      return 'saved';
    } finally {
      await invoke('save_workbook_file', { action:'cancel', ticket:result.ticket }).catch(() => {});
    }
  }
  if (typeof window.showSaveFilePicker === 'function') {
    const handle = await window.showSaveFilePicker({ suggestedName: filename, types: [{ description: 'Excel 통합 문서', accept: { [XLSX_MEDIA_TYPE]: ['.xlsx'] } }] });
    assertCurrent();
    const writable = await handle.createWritable();
    try { assertCurrent(); await writable.write(bytes); await writable.close(); }
    catch (error) { await writable.abort().catch(() => {}); throw error; }
    return 'saved';
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: XLSX_MEDIA_TYPE })), link = document.createElement('a');
  try { assertCurrent(); link.href = url; link.download = filename; document.body.append(link); link.click(); }
  finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
  return 'download';
}

export function WorkbookExportButton({ allowed, disabled = false, build, label = 'Excel 내려받기', scopeKey = '', save = saveWorkbook }) {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState('');
  const flight = useRef(false), mounted = useRef(true), current = useRef(); current.current = { allowed, disabled, scopeKey };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const run = async () => {
    if (flight.current || !allowed || disabled) return;
    flight.current = true; setBusy(true); setNotice(''); setError('');
    const started = scopeKey;
    try {
      const workbook = createWorkbook(build());
      const assertCurrent = () => { if (!mounted.current || !current.current?.allowed || current.current.disabled || current.current.scopeKey !== started) throw new Error('조회 범위 또는 권한이 바뀌었습니다. 현재 화면에서 다시 내려받아주세요.'); };
      assertCurrent();
      const result = await save(workbook, assertCurrent);
      if (current.current?.scopeKey === started) setNotice(result === 'saved' ? 'Excel 파일을 저장했습니다.' : 'Excel 파일 내려받기를 요청했습니다. 브라우저의 저장 결과를 확인해주세요.');
    } catch (failure) {
      if (current.current?.scopeKey === started) {
        if (failure?.name === 'AbortError') setNotice('파일 저장을 취소했습니다. 원본 자료는 유지됩니다.');
        else setError('Excel 파일 저장을 완료하지 못했습니다. 선택한 위치에 빈 파일이나 일부 파일이 생겼을 수 있으니 확인한 뒤 다시 시도해주세요. 프로그램의 원본 자료는 유지됩니다.');
      }
    } finally { flight.current = false; setBusy(false); }
  };
  if (!allowed) return null;
  return <div className="workbook-export"><button type="button" className="secondary-button" disabled={disabled || busy} onClick={() => void run()}>{busy ? 'Excel 준비·저장 중…' : label}</button>{notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}</div>;
}
