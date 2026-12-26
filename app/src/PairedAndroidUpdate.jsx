import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { mobileInstallerClient } from './native/mobileInstallerClient.js';
import { androidSyncCompatibility, isSamePairedAndroidPackage, pairedAndroidCandidate } from './pairedAndroidUpdate.js';
import { getOperatorConnectionMessage } from './operatorConnectionHelp.js';
import './mobileInstaller.css';

export const PairedAndroidUpdateContext = createContext(null);
const empty = { status: null, downloaded: null, busy: false, message: '', error: null };
const checkInterval = 5 * 60_000;

export function usePairedAndroidUpdate({ scope, connected, prepareInstall }) {
  const current = useRef(null), running = useRef(null);
  const [stored, setStored] = useState(null);
  const view = scope && stored?.scope === scope ? stored : empty;
  current.current = { scope, view, prepareInstall };

  const run = useCallback(async (stage, automatic = false) => {
    const context = current.current;
    if (!context.scope || running.current?.scope === context.scope) return;
    const { status, downloaded } = context.view;
    const candidate = pairedAndroidCandidate(status);
    if (stage === 'download' && !candidate) return;
    if ((stage === 'install' || stage === 'permission') && !isSamePairedAndroidPackage(candidate, downloaded)) return;
    const task = { scope: context.scope };
    running.current = task;
    const update = patch => {
      if (current.current.scope !== task.scope || running.current !== task) return;
      setStored(previous => ({ ...(previous?.scope === task.scope ? previous : empty), scope: task.scope, ...patch }));
    };
    update({ busy: true, ...(automatic ? {} : { error: null, message: stage === 'check' ? 'PC에서 앱 버전을 확인하고 있습니다.' : '' }) });
    try {
      if (stage === 'check') {
        const next = await mobileInstallerClient.checkUpdate();
        const nextCandidate = pairedAndroidCandidate(next);
        update({ status: next, downloaded: isSamePairedAndroidPackage(nextCandidate, downloaded) ? downloaded : null,
          error: !automatic && next?.updateErrorCode ? { code: next.updateErrorCode } : null,
          message: automatic || nextCandidate || next?.updateErrorCode ? '' : '연결된 PC에 이 휴대폰에 설치할 새 버전이 없습니다.' });
      } else if (stage === 'download') {
        update({ downloaded: null, message: 'PC에서 새 앱을 받아 설치 파일을 확인하고 있습니다.' });
        const result = await mobileInstallerClient.download(candidate);
        if (!isSamePairedAndroidPackage(candidate, result)) throw { code: 'ANDROID_UPDATE_PACKAGE_MISMATCH' };
        update({ downloaded: result, message: '설치 파일 확인 완료. 작업을 저장한 뒤 설치를 승인해 주세요.' });
      } else if (stage === 'install') {
        const result = await context.prepareInstall(() => mobileInstallerClient.install(downloaded));
        update(result.status === 'consent_required'
          ? { downloaded: { ...downloaded, requiresUnknownAppConsent: true }, message: '휴대폰 설정에서 앱 설치를 허용한 뒤 설치 승인을 다시 눌러 주세요.' }
          : { message: '휴대폰에 설치 확인 화면을 열었습니다. 승인한 뒤 앱을 다시 열어 주세요.' });
      } else {
        await mobileInstallerClient.openSettings();
        update({ message: '휴대폰에서 앱 설치를 허용한 뒤 돌아와 설치 승인을 눌러 주세요.' });
      }
    } catch (error) {
      if (!automatic) update({ error, message: '' });
    } finally {
      update({ busy: false });
      if (running.current === task) running.current = null;
    }
  }, []);

  useEffect(() => {
    if (!scope || !connected) return;
    let last = null;
    const check = () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false || running.current?.scope === scope) return;
      if (last !== null && Date.now() - last < checkInterval) return;
      last = Date.now();
      void run('check', true);
    };
    const initial = setTimeout(check, 900);
    const interval = setInterval(check, 30_000);
    document.addEventListener('visibilitychange', check);
    return () => { clearTimeout(initial); clearInterval(interval); document.removeEventListener('visibilitychange', check); };
  }, [scope, connected, run]);

  return { ...view, scope, connected, run };
}

export function AndroidUpdateControls({ update: supplied = null }) {
  const context = useContext(PairedAndroidUpdateContext);
  const update = supplied ?? context;
  if (!update?.scope) return <p>PC에 연결한 뒤 직원으로 로그인하면 앱 버전을 확인할 수 있습니다.</p>;
  const { status, downloaded, busy, message, error, run } = update;
  const candidate = pairedAndroidCandidate(status);
  const installed = status?.currentVersionName || status?.currentVersionCode;
  return <div className="paired-android-update-controls">
    {installed && <p>내 휴대폰 {installed}{status.metadata?.versionName && ` · PC 제공 Android ${status.metadata.versionName}`}</p>}
    <button type="button" disabled={busy} onClick={() => run('check')}>PC의 새 버전 확인</button>
    {candidate && !downloaded && <button type="button" disabled={busy} onClick={() => run('download')}>PC에서 업데이트 받기</button>}
    {downloaded?.requiresUnknownAppConsent && <button type="button" disabled={busy} onClick={() => run('permission')}>설치 허용 설정 열기</button>}
    {downloaded && <button type="button" disabled={busy} onClick={() => run('install')}>설치 승인 화면 열기</button>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{getOperatorConnectionMessage(error, { context: 'update', platform: 'android' })}</p>}
  </div>;
}

export function PairedAndroidNotice({ update, requestId }) {
  const [request, setRequest] = useState(null);
  const [dismissed, setDismissed] = useState(null);
  const [open, setOpen] = useState(false);
  const { scope, connected, status, run } = update;
  useEffect(() => {
    if (!scope || !requestId || (request?.scope === scope && request.id === requestId)) return;
    setRequest({ scope, id: requestId });
    if (connected && status) void run('check', true);
  }, [scope, requestId, request, connected, status, run]);
  const pending = scope && request?.scope === scope && request.id !== dismissed;
  const compatibility = androidSyncCompatibility(status?.syncFormats);
  const candidate = pairedAndroidCandidate(status);
  const guidance = compatibility === 'pc' ? '휴대폰의 기록 형식이 더 새롭습니다. 매장 PC를 먼저 업데이트해 주세요.'
    : compatibility === 'both' ? 'PC와 휴대폰의 기록 형식이 서로 다릅니다. 두 기기에 맞는 설치본을 확인해 주세요.'
      : compatibility === 'phone' ? '휴대폰의 기록 형식이 이전 버전입니다. 업데이트 후 동기화 결과를 확인해 주세요.' : '';
  if (!scope || (!pending && (!connected || (!candidate && !guidance)))) return null;
  return <aside className="paired-android-notice" aria-label="매장 PC 연결과 앱 업데이트">
    {pending && <div className="paired-android-notice-row"><p role="status">매장 PC의 동기화 요청을 받았습니다. 전송 결과는 연결 상태에서 확인할 수 있습니다.</p>
      <button type="button" onClick={() => setDismissed(request.id)}>확인</button></div>}
    {connected && (guidance || candidate) && <div className="paired-android-notice-row"><p role="status">
      {guidance}{guidance && candidate && ' '}{candidate && `PC에서 Android ${candidate.versionName} 업데이트를 받을 수 있습니다.`}</p>
      {candidate && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '접기' : '업데이트 열기'}</button>}</div>}
    {connected && open && candidate && <AndroidUpdateControls update={update} />}
  </aside>;
}
