const failure = () => Object.assign(new Error("본사 계정의 연결을 다시 확인해주세요."), { code: "HQ_DIRECTORY_SESSION_CHANGED" });

// A delayed automatic continuation must never become a new manual login when
// another request has already consumed or cleared the expiry marker.
export async function runProtectedLoginRequest({ input, login, ...context }) {
  if (!Object.hasOwn(input, "resumeExpiredOnly")) return login(input);
  if (input.resumeExpiredOnly !== true || input.action !== "protected-login"
    || Object.keys(input).some(key => !["action", "staffId", "resumeExpiredOnly"].includes(key))
    || input.staffId !== context.actor?.id) throw failure();
  const resumed = await resumeExpiredCentralLogin({ ...context, action: input.action, login });
  if (!resumed) throw failure();
  return resumed.result;
}

// Run only on the existing protected-login route (with its own native timeout),
// never inside a business request. No replay, TTL change or resume after logout
// or a rejected/revoked session. Secrets remain in native custody.
export async function resumeExpiredCentralLogin({ action, actor, binding, credentials, assertCurrent, login }) {
  if (action !== "protected-login"
    || !["director", "hq"].includes(actor?.role) || actor.authorizationSource === "paired-native-master-pin") return;
  assertCurrent();
  const expired = credentials?.takeExpiredProtectedLogin?.(binding);
  if (!expired) return;
  const result = await login({ action: "protected-login", staffId: actor.id });
  assertCurrent();
  const current = credentials.getAccess(binding), before = expired.account, after = current?.account;
  if (!current || current.master || current.organizationId !== expired.organizationId
    || current.destinationId !== expired.destinationId || !after
    || !["id", "organizationId", "role", "storeId", "authorizationVersion"].every(key => after[key] === before[key])) {
    credentials.invalidate();
    throw failure();
  }
  return { result };
}
