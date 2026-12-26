// Only known transport failures get a recovery explanation. Business validation
// and permission errors keep their established handling at the caller.
export function businessConnectionErrorText(error) {
  const code = error?.code ?? error?.message;
  if (["HQ_EMPLOYEE_BACKUP_REMOTE_BUSY", "HQ_EMPLOYEE_BACKUP_LOCK_BUSY"].includes(code)) {
    return "본사 서버가 다른 자료 확인을 처리하고 있어 이번 조회를 마치지 못했습니다. 기존 자료는 유지됩니다. 잠시 뒤 다시 확인해 주세요.";
  }
  if (code === "HQ_EMPLOYEE_BACKUP_REMOTE_UNCONFIRMED") {
    return "본사 서버의 자료 보호 확인 응답을 끝까지 받지 못했습니다. 기존 자료는 유지되며 새 수신은 완료되지 않았습니다. 잠시 뒤 다시 확인해 주세요.";
  }
  return null;
}
