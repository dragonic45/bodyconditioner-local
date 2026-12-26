// Navigation guidance only: it cannot grant central access or replace any
// native/server authorization check. Never persist a "setup complete" flag.
export function headquartersOnboardingState(connection, { loading = false, failed = false, prepared = null } = {}) {
  if (loading) return { kind: "checking", completed: 0, title: "이 PC의 연결 상태를 확인하고 있습니다", action: null };
  if (failed) return { kind: "unknown", completed: 0, title: "연결 상태를 확인하지 못했습니다", action: "refresh" };
  const login = connection?.configured === true && connection.authenticated === false && connection.code === "HQ_DIRECTORY_LOGIN_REQUIRED"
    && Array.isArray(connection.loginScopes) && connection.loginScopes.length > 0;
  const unconfigured = connection?.configured === false && connection.authenticated === false && connection.code === "HQ_DIRECTORY_NOT_CONFIGURED";
  if (connection?.configured === true && connection.authenticated === true && !connection.code
    && typeof connection.organizationId === "string" && connection.organizationId
    && /^[a-f0-9]{64}$/.test(connection.destinationId ?? "") && connection.account?.id && connection.account.organizationId === connection.organizationId
    && ["hq", "director"].includes(connection.account.role) && connection.account.employmentState === "active"
    && connection.account.identityState === "ready" && Number.isSafeInteger(connection.account.authorizationVersion)
    && connection.account.authorizationVersion > 0) return {
    kind: "authenticated", completed: 3, title: "현재 중앙 로그인을 확인했습니다", action: "directory",
  };
  if (prepared !== null) {
    if (prepared.available === false && prepared.state === "unavailable") {
      if (unconfigured) return { kind: "prepared-unavailable", completed: 0, title: "이 PC의 자동 연결 준비를 확인해 주세요", action: "refresh" };
    } else if (prepared.available === true && prepared.authenticated === false) {
      if (prepared.state === "ready" && prepared.configured === false && prepared.restartRequired === false && unconfigured)
        return { kind: "prepared-ready", completed: 0, title: "이 PC에서 본사 연결을 준비할 수 있습니다", action: "prepared-apply" };
      if (prepared.state === "restart_required" && prepared.configured === true && prepared.restartRequired === true)
        return { kind: "restart", completed: 1, title: "본사 연결 준비됨 · 프로그램 재실행이 필요합니다", action: null, automatic: true };
      if (prepared.state === "login_ready" && prepared.configured === true && prepared.restartRequired === false && login)
        return { kind: "prepared-login", completed: 2, title: "이 PC의 본사 연결을 이어갈 수 있습니다", action: "prepared-login" };
      return { kind: "unknown", completed: 0, title: "본사 연결 설정 확인이 필요합니다", action: "refresh" };
    } else return { kind: "unknown", completed: 0, title: "본사 연결 설정 확인이 필요합니다", action: "refresh" };
  }
  if (connection?.code === "HQ_CONNECTION_RESTART_REQUIRED") return {
    kind: "restart", completed: 1, title: "본사 연결 준비됨 · 프로그램 재실행이 필요합니다", action: null,
  };
  if (unconfigured) return {
    kind: "unconfigured", completed: 0, title: "본사 연결 파일부터 등록해 주세요", action: "connection",
  };
  if (login) return {
    kind: "login", completed: 2, title: "연결 설정 준비됨 · 중앙 로그인이 필요합니다", action: "directory",
  };
  return { kind: "unknown", completed: 0, title: "본사 연결 설정 확인이 필요합니다", action: "refresh" };
}
