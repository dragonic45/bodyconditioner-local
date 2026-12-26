const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

// Keep the existing workspace mounted but inert while an install is prepared
// and handed to Android. A failed/cancelled native call always releases it.
export function createAndroidTrialUpdatePreparation({ current, freeze }) {
  let installing = false;
  return async (stage, action) => {
    if (!['check', 'download', 'install'].includes(stage) || typeof action !== 'function' || installing) {
      fail('ANDROID_RUNTIME_CONTEXT_CHANGED', '현재 매장 연결과 진행 중인 작업을 다시 확인해주세요.');
    }
    const identity = current().identity;
    const assertCurrent = () => {
      const value = current();
      if (!value.available || value.identity !== identity) fail('ANDROID_RUNTIME_CONTEXT_CHANGED', '현재 매장 연결과 로그인을 다시 확인해주세요.');
      if (stage === 'install' && value.unfinished) fail('WORKSPACE_DIRTY', '열린 작업을 저장하고 진행 중인 전송이 끝난 뒤 설치해주세요.');
    };
    assertCurrent();
    const isInstall = stage === 'install';
    if (isInstall) { installing = true; freeze(true); }
    try {
      const context = await current().read();
      assertCurrent(); context.assertCurrent();
      const result = await action(context);
      // Opening Android's consent screen can legitimately lock our private
      // surface. The native install boundary owns the final authority check.
      if (!isInstall) { assertCurrent(); context.assertCurrent(); }
      return result;
    } finally { if (isInstall) { installing = false; freeze(false); } }
  };
}
