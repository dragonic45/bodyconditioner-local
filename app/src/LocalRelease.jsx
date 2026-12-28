import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { DownloadSimple } from '@phosphor-icons/react';
import { ChartUtilityDialog } from './ChartUtilityDialog.jsx';
import { createReleaseController } from './localRelease.js';
import './localRelease.css';

const Update = createContext(null);
async function nativeInvoke(command, input) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(command, input);
}

export function LocalReleaseProvider({ children, invoke = nativeInvoke }) {
  const [client] = useState(() => createReleaseController(invoke));
  const value = useSyncExternalStore(client.subscribe, client.get);
  useEffect(() => { void client.start(); }, [client]);
  const available = ['available', 'ready', 'permission'].includes(value.state);
  return <Update.Provider value={{ value, available, run:client.run }}>{children}</Update.Provider>;
}

export function ReleaseDot() {
  const update = useContext(Update);
  return update?.available ? <span className="release-dot" role="img" aria-label="새 업데이트 있음" /> : null;
}

export function ReleaseButton({ blocked = false, menu = false }) {
  const update = useContext(Update);
  const [opened, open] = useState(false);
  if (!update) return null;
  const { value, available, run } = update;
  const { state, current, version, bytes, platform, pending } = value;
  const pc = platform === 'windows';
  const ready = state === 'ready' || state === 'permission';
  const action = ready ? 'install' : available ? 'download' : 'check';
  const label = pending === 'download' ? '다운로드 및 검증 중…' : pending === 'install' ? '설치 준비 중…'
    : pending ? '버전 확인 중…' : ready ? (pc ? '종료 확인 후 설치' : '설치 계속')
    : available ? '업데이트 다운로드' : '다시 확인';
  const title = available ? (menu ? '새 업데이트' : '새 버전 ' + version + ' · 업데이트') : '업데이트 확인';
  const close = () => { if (pending !== 'install') open(false); };
  return <>
    <button type="button" className={'release-button' + (available ? ' has-release' : '')}
      title={title} aria-label={title} aria-haspopup="dialog" onClick={() => {
        open(true);
        if (!available && !pending && state !== 'installing') void run('check');
      }}>
      <DownloadSimple size={19} aria-hidden="true" /><span aria-live="polite">{title}</span>
    </button>
    {opened && createPortal(<ChartUtilityDialog title="프로그램 업데이트" onClose={close}>
      <section className="release-info">
        <div role="status" aria-live="polite">
          {pending === 'check' ? <strong>공식 배포 정보를 확인하고 있습니다.</strong>
            : state === 'error' ? <p role="alert">{value.message}</p>
            : state === 'installing' ? <p>{pc ? '전체 종료를 확인해 주세요. 종료를 취소했다면 다시 확인할 수 있습니다.' : 'Android 설치 화면에서 업데이트를 확인해 주세요. 설치를 취소했다면 다시 확인할 수 있습니다.'}</p>
            : available ? <>
              <strong>{ready ? '설치 파일 확인 완료' : '새 버전을 사용할 수 있습니다'}</strong>
              <p>{pc ? 'Windows' : 'Android'}　{current} → {version} · {(bytes / 1048576).toFixed(1)} MiB</p>
              {state === 'permission' && <p>Android의 이 앱 설치 허용 설정을 확인한 뒤 ‘설치 계속’을 누르세요.</p>}
            </> : state === 'current' && <strong>설치된 {current} 버전은 최신 상태입니다.</strong>}
        </div>
        {available && <>
          <p>{ready ? '자료와 등록된 기기를 유지하려면 기존 앱을 삭제하지 말고 그대로 업데이트하세요.'
            : 'GitHub에서 설치 파일을 받은 뒤 전용 서명과 파일을 확인합니다. 설치 전에 한 번 더 묻습니다.'}</p>
          {pc && <p>프로그램을 종료하기 전에 다른 기기의 저장과 전송을 마치세요. 설치 후 다시 열 때까지 PC 연결이 끊깁니다.</p>}
          {!pc && !ready && <p>모바일 데이터 요금이 발생할 수 있습니다.</p>}
          {blocked && <p role="alert">작성 중인 내용과 진행 중인 작업을 마친 뒤 설치해 주세요.</p>}
        </>}
        <div className="release-actions">
          <button type="button" disabled={!!pending || (ready && blocked)} onClick={() => void run(action)}>{label}</button>
          <button type="button" disabled={pending === 'install'} onClick={close}>{pending === 'download' ? '받는 동안 닫기' : available ? '나중에' : '닫기'}</button>
        </div>
      </section>
    </ChartUtilityDialog>, document.getElementById('root'))}
  </>;
}
