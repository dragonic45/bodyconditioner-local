const native = () => Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__);
async function invoke(command, payload) {
  if (!native()) throw Object.assign(new Error('PC 설치 프로그램에서 사용할 수 있습니다.'), { code: 'PLATFORM_NOT_SUPPORTED' });
  return (await import('@tauri-apps/api/core')).invoke(command, payload);
}
export const activeStorageApi = {
  status: ({ fresh = false } = {}) => native() ? invoke('desktop_storage_status', { fresh }) : Promise.resolve({ available: false, ready: true, mode: 'browser' }),
  prepare: destination => invoke('desktop_storage_prepare', { destination }),
  chooseFolder: () => invoke('desktop_storage_choose_folder'),
  finishCleanup: () => invoke('desktop_storage_finish_cleanup', { confirmed: true }),
  approveProbe: destination => invoke('desktop_storage_approve_probe', { destination }),
  schedule: planId => invoke('desktop_storage_schedule', { planId, confirmed: true }),
  restart: () => invoke('desktop_storage_restart'),
  edit: input => invoke('desktop_storage_edit', { input }),
};
const labels = {
  STORAGE_EDIT_NEWER_DRAFT: '더 최근에 작성한 초안이 있습니다. 양쪽 원문을 확인한 뒤 필요한 내용을 옮겨주세요.',
  STALE_REVISION: '원래 기록이 다른 내용으로 바뀌었습니다. 임시 원문은 보관되며 자동으로 덮어쓰지 않습니다.',
  STALE: '내용이나 구성이 바뀌어 자동 반영을 멈췄습니다. 임시 원문을 확인해주세요.',
  STORAGE_SOURCE_CLEANUP_FAILED: 'DAS의 이전용 복구 사본은 보관됐지만 PC 사본 정리가 일부 남아 있습니다. 파일을 직접 지우지 말고 다시 확인해주세요.',
  STORAGE_SOURCE_CHANGED: 'PC 사본의 내용이 달라 정리를 멈췄습니다. 자료를 지우지 말고 문제번호 927을 알려주세요.',
  STORAGE_EDIT_AUTH_REQUIRED: '직원 잠금이 만료되었습니다. 임시 원본은 보관됩니다. DAS 연결 후 평소 PIN으로 다시 로그인해주세요.',
  STORAGE_EDIT_PENDING: '새 작성분을 이 PC에 암호화해 보관했습니다. 아직 DAS에 반영되지 않았습니다. 연결을 복구한 뒤 반영 상태를 확인해주세요.',
  STORAGE_EDIT_PROTECTION_FAILED: '암호화 임시 보관을 완료하지 못했습니다. 작성 화면을 닫지 말고 저장장치 연결을 확인해주세요.',
  STORAGE_EDIT_WRITE_FAILED: '임시 저장 공간을 확인해주세요. 저장되지 않았으므로 작성 화면을 닫지 마세요.',
  STORAGE_EDIT_ACK_MISMATCH: '저장 확인 내용이 달라 임시 원본을 보관했습니다. 문제번호 926을 알려주세요.',
  STORAGE_EDIT_CLEANUP_FAILED: 'DAS 반영 후 PC 임시 사본 정리가 남아 있습니다. 다음 연결 확인에서 다시 정리합니다.',
  STORAGE_PROBE_APPROVAL_REQUIRED: '드라이브 상태 확인에 Windows 승인이 필요합니다. 고객자료나 복구키는 읽지 않고 암호화 설정도 바꾸지 않습니다.',
  STORAGE_PROBE_APPROVAL_CANCELLED: 'Windows 상태 확인 승인을 취소했습니다. 기존 자료와 암호화 설정은 바뀌지 않았습니다.',
  STORAGE_PROTECTION_UNVERIFIED: 'Windows에서 암호화 상태를 확인할 권한이 없거나 지원 여부를 확인하지 못했습니다. BitLocker 상태를 확인해주세요.',
  STORAGE_PROTECTION_REQUIRED: '드라이브 암호화를 완료하고 보호를 켜 주세요. 복구키는 다른 안전한 곳에 보관해주세요.',
  STORAGE_VOLUME_LOCKED: 'Windows에서 이 드라이브의 잠금을 먼저 풀어주세요.',
  STORAGE_LOCAL_VOLUME_REQUIRED: '암호화된 로컬 NTFS 드라이브를 선택해주세요. NAS·네트워크 공유 폴더는 사용할 수 없습니다.',
  STORAGE_EMPTY_FOLDER_REQUIRED: 'DAS에 새 빈 폴더를 만든 뒤 그 폴더를 선택해주세요. 기존 파일은 덮어쓰지 않습니다.',
  STORAGE_FOLDER_REQUIRED: '먼저 DAS에 빈 폴더를 만들고 해당 경로를 입력해주세요.',
  STORAGE_WRONG_VOLUME: '등록한 저장장치와 다릅니다. 원래 DAS를 연결해주세요.',
  STORAGE_VOLUME_UNAVAILABLE: 'DAS 연결과 Windows의 드라이브 잠금 상태를 확인해주세요.',
  STORAGE_WORKSPACE_INCOMPLETE: '작업자료 일부를 찾지 못했습니다. 파일을 지우지 말고 복구 사본을 확인해주세요.',
  STORAGE_WORKSPACE_MISMATCH: '이 저장장치의 작업자료가 등록 정보와 다릅니다. 원래 DAS를 연결해주세요.',
  STORAGE_SOURCE_STILL_OPEN: '이전 프로그램이나 연결 서비스가 자료를 사용 중입니다. 전체 종료 후 이전 준비부터 다시 진행해주세요.',
  STORAGE_MANAGER_REQUIRED: '매장 관리자 계정으로 로그인한 뒤 진행해주세요.',
  STORAGE_EDIT_CUSTOMER_CLEANUP: '고객정보 정리 대상인 이전 작성분입니다. 고객 요청의 처리 현황을 확인하고, 새 내용은 현재 업무 화면에서 작성해주세요.',
  WORK_WINDOWS_STORAGE_BUSY: '추가 업무 창의 작성을 저장하고 전체 종료한 뒤, 본체 창만 열어 진행해주세요.',
  DESKTOP_HOST_EXIT_WORK_WINDOWS_OPEN: '작성 중인 내용이나 녹음을 먼저 저장하고 종료해주세요.',
  STORAGE_PLAN_EXPIRED: '로그인 또는 이전 준비 상태가 달라졌습니다. 저장 위치 확인부터 다시 진행해주세요.',
  STORAGE_PROBE_TIMEOUT: 'Windows의 저장장치 확인이 지연됐습니다. 연결 상태를 확인하고 다시 시도해주세요.',
};
export function storageErrorMessage(error) {
  return labels[error?.code ?? error] ?? '저장 위치를 확인하지 못했습니다. 기존 자료는 지우지 말고 문제번호 925를 알려주세요.';
}
