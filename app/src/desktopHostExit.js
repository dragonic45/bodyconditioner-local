const REQUEST_ID = /^exit_[a-f0-9]{32}$/;

export function isDesktopHostExitRequest(value) {
  return value?.contractVersion === 1 && REQUEST_ID.test(String(value.requestId ?? ''))
    && Object.keys(value).every(key => ['contractVersion', 'requestId'].includes(key));
}

export function createDesktopHostExitController({ confirmExit, notify, respond, onExiting }) {
  let busy = false;
  let disposed = false;
  return {
    dispose() { disposed = true; },
    async request(payload) {
      if (disposed || busy || !isDesktopHostExitRequest(payload)) return { state: 'ignored' };
      busy = true;
      let exiting = false;
      try {
        const confirmed = confirmExit('프로그램을 전체 종료할까요?\n\n작성 중인 차트의 임시 보관을 확인하고 종료합니다. 차트를 정식 기록으로 확정하지 않습니다. 보관하지 못한 입력이 있으면 종료 전에 따로 알려드립니다.\n\nPC를 다시 열기 전까지 휴대폰의 전송 대기 기록은 기기에 남습니다.');
        if (!confirmed || disposed) {
          await respond({ requestId: payload.requestId, confirmed: false });
          return { state: 'cancelled' };
        }
        onExiting(true);
        const result = await respond({ requestId: payload.requestId, confirmed: true });
        if (result?.state === 'cancelled') {
          onExiting(false);
          return { state: 'cancelled' };
        }
        if (result?.state !== 'exiting') throw new Error('DESKTOP_HOST_EXIT_RESPONSE_INVALID');
        exiting = true;
        return { state: 'exiting' };
      } catch (error) {
        if (!disposed) {
          onExiting(false);
          notify(error?.code === 'DESKTOP_HOST_EXIT_WORK_WINDOWS_OPEN'
            ? '별도 실행 중인 프로그램을 닫는 중입니다. 잠시 뒤 전체 종료를 다시 눌러 주세요.'
            : error?.code === 'DESKTOP_HOST_EXIT_REQUEST_INVALID'
              ? '종료 확인 시간이 지났거나 요청이 바뀌었습니다. 프로그램은 종료되지 않았습니다. 왼쪽 메뉴의 프로그램 전체 종료 또는 오른쪽 아래 바디컨디셔너 아이콘의 전체 종료를 다시 눌러주세요.'
              : '전체 종료를 완료하지 못했습니다. 잠시 후 다시 눌러주세요. 계속되면 문제번호 923을 알려주세요.');
        }
        return { state: 'failed' };
      } finally {
        busy = exiting;
      }
    },
  };
}
