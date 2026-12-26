const messages = {
  MEMBER_AUTH_REQUIRED: '인증 시간이 끝났습니다. 같은 회원으로 다시 로그인해 주세요.',
  MEMBER_NOT_AVAILABLE: '본사에서 회원 소속을 확인하지 못했습니다. 인터넷과 앱 버전을 확인해 주세요.',
  MEMBER_BROWSER_ERROR: '로그인 페이지를 열지 못했습니다. 기본 브라우저와 인터넷 연결을 확인해 주세요.',
  MEMBER_PROOF_INVALID: '본사 응답을 확인할 수 없습니다. 기기의 날짜와 시간, 앱 버전을 확인해 주세요.',
  MEMBER_TIMEOUT: '응답이 지연되고 있습니다. 인터넷 연결을 확인해 주세요.',
  FIELD_BUSY: '기기에서 진행 중인 업무를 마치고 다시 열어 주세요.',
  FIELD_ACCESS_DENIED: '기기 등록 상태를 확인해 주세요. 다른 업무를 마치고 다시 로그인할 수 있습니다.',
  FIELD_MEMBER_MISMATCH: '이 회원과 매장 직원의 연결을 확인해 주세요.',
};
const failure = code => Object.assign(new Error(code), { code });
const requireLive = ok => { if (!ok) throw failure('MEMBER_AUTH_REQUIRED'); };
export const memberNotice = reason => messages[reason?.code ?? reason] ?? messages.MEMBER_NOT_AVAILABLE;
const states = new Set(['pending','exchanging','personal','store','failed','login-required','cancelled','expired','idle','completed']);
async function nativeCall(command, args) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(command, args);
}

// Account IDs, links and storage keys never come from, or go to, the UI.
// A missing or unrecognized status cannot unlock either set of documents.
export function createMemberSession({ invoke = nativeCall, onLock, now = Date.now, timeout = 24000 } = {}) {
  const sessionId = crypto.randomUUID();
  let begun = false, done = false, checking = null, mode = null, until = null;
  const send = (action, fields) => invoke('hub_mobile_workspace', { input:{ action, sessionId, ...fields } });
  const release = action => void Promise.resolve().then(() => send(action)).catch(() => {});
  function close() {
    if (done) return;
    done = true;
    release(mode ? 'close' : 'cancel');
  }
  function valid() { return !done && (!until || now() < until); }
  async function call(action, fields) {
    requireLive(valid());
    let timer;
    try {
      const result = send(action,fields);
      if (action === 'begin') Promise.resolve(result).then(() => { if (done) release('cancel'); }, () => {});
      const reply = await Promise.race([result, new Promise((_, reject) => {
        timer = setTimeout(() => reject(failure('MEMBER_TIMEOUT')),timeout);
      })]);
      requireLive(valid() && reply?.ok === true && reply.sessionId === sessionId);
      return reply;
    } catch (err) {
      const code = typeof err === 'string' ? err : err?.code;
      throw failure(Object.hasOwn(messages,code) || /^PERSONAL_[A-Z_]+$/.test(code ?? '') ? code : 'MEMBER_NOT_AVAILABLE');
    } finally { clearTimeout(timer); }
  }
  function lock(error) {
    if (done) return;
    close();
    onLock?.(error?.code ?? 'MEMBER_AUTH_REQUIRED');
  }
  async function vault(request) {
    requireLive(mode === 'personal');
    try {
      return await call('vault',{request});
    } catch (error) {
      if (['MEMBER_AUTH_REQUIRED','FIELD_ACCESS_DENIED'].includes(error.code)) lock(error);
      throw error;
    }
  }
  const api = Object.freeze({
    async list() { return (await vault({action:'list'})).items; },
    async read(id) { return (await vault({action:'read',id})).chart; },
    async save({id,expectedRevision,title,date,blocks,annotationsByView,pendingDrawingText}) {
      return (await vault({ action:'save',id,expectedRevision,title,date,blocks,annotationsByView,pendingDrawingText })).chart;
    },
  });
  async function begin() {
    requireLive(!begun && !done);
    begun = true;
    const reply = await call('begin');
    requireLive(reply.state === 'pending');
    return { state:reply.state };
  }
  async function poll() {
    requireLive(begun && !mode);
    const reply = await call('status');
    requireLive(states.has(reply.state));
    if (reply.state !== 'personal' && reply.state !== 'store') return {state:reply.state};
    requireLive(Number.isSafeInteger(reply.expiresAt) && reply.expiresAt > now()
      && reply.expiresAt <= now() + 8 * 3600000 && typeof reply.paired === 'boolean' && typeof reply.remote === 'boolean'
      && (!reply.remote || (reply.paired && reply.state === 'store')));
    mode = reply.state;
    until = reply.expiresAt;
    return Object.freeze({state:mode, expiresAt:until, paired:reply.paired, remote:reply.remote,
      ...(mode === 'personal' ? {api} : {workspaceId:sessionId})});
  }
  function status() {
    if (!checking) checking = poll().finally(() => { checking = null; });
    return checking;
  }
  async function inspect() {
    try {
      requireLive(!!mode);
      const result = await call('inspect');
      requireLive(result.state === mode && result.expiresAt === until);
    } catch (reason) { lock(reason); throw reason; }
  }
  return Object.freeze({begin,status,inspect,close});
}
