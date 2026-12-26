const messages = {
  candidate_installed: ['선택한 시험 버전이 설치됐습니다.', '앱 파일·기기 연결과 기본 저장 형식을 확인했습니다. 실제 기록 열람·전송은 별도로 확인해주세요.'],
  previous_version: ['아직 이전 버전으로 실행 중입니다.', '설치 완료는 확인되지 않았습니다. 설치를 취소했거나 완료하지 않은 경우 기존 앱을 계속 사용할 수 있습니다.'],
  different_package: ['선택한 시험 버전과 다른 앱 파일입니다.', '설치된 파일이 안내받은 시험 버전과 일치하지 않습니다. 앱이나 기록을 삭제하지 말고 매장관리자에게 확인해주세요.'],
  awaiting_restart: ['다시 연 뒤 설치 결과를 확인합니다.', 'Android 설치 화면을 열어 둔 상태만으로 설치 완료를 기록하지 않습니다. 설치를 마친 뒤 앱을 다시 열어주세요.'],
  unknown: ['설치 결과를 아직 확인하지 못했습니다.', '현재 기기 연결이나 저장 자료의 형식을 확인하지 못했습니다. 앱과 기록을 그대로 두고 다시 확인해주세요.'],
};

export function AndroidTrialInstallResult({ view, disabled = false }) {
  if (!view?.available || (!view.checking && !view.error && (!view.result || view.result.state === 'none'))) return null;
  const [title, description] = view.checking ? ['설치 결과를 확인하고 있습니다…', '현재 기기에 설치된 앱과 기본 저장 형식을 확인합니다.']
    : view.error ? messages.unknown : messages[view.result?.state] ?? messages.unknown;
  const expected = view.result?.expected?.package;
  return <section className="android-trial-install-result" aria-label="시험 업데이트 설치 결과" aria-busy={view.checking === true}>
    <div role="status" aria-live="polite"><strong>{title}</strong><p>{description}</p></div>
    {expected && <p>확인 대상: {expected.versionName} · 앱 코드 {expected.versionCode}</p>}
    <small>이 기기에서 확인한 결과입니다. 본사 접수나 매장 업무의 최종 확인을 뜻하지 않습니다.</small>
    <button type="button" disabled={disabled || view.checking || typeof view.refresh !== 'function'} onClick={() => { void view.refresh(); }}>설치 결과 다시 확인</button>
  </section>;
}
