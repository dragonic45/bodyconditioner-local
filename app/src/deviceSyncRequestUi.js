const states = Object.freeze({
  queued: { label: "휴대폰 접속 대기", detail: "PC가 요청을 보관했습니다. 휴대폰 앱을 열면 연결 가능한 경로에서 확인합니다." },
  received: { label: "휴대폰이 요청 확인", detail: "요청을 받았습니다. 기록 반영 완료는 아직 확인 중입니다." },
  pc_acknowledged: { label: "요청한 전송 확인됨", detail: "휴대폰의 전송·받기 결과를 PC가 확인했습니다. 이후 새로 작성한 내용은 다음 동기화에 포함됩니다." },
  needs_attention: { label: "남은 기록 확인 필요", detail: "휴대폰에서 동기화 결과와 문제번호를 확인해주세요. 입력 기록은 지우지 않습니다." },
  cancelled: { label: "요청 중단", detail: "이 기기의 등록이 해제되어 요청을 중단했습니다." },
});
export function describeDeviceSyncRequest(request) {
  if (!request) return { label: "요청 전", detail: "이 휴대폰에 확인 요청을 남길 수 있습니다." };
  return states[request.state] ?? { label: "요청 결과 확인 필요", detail: "상태를 다시 확인해주세요. 완료로 확인되기 전에는 전송 성공으로 보지 않습니다." };
}
