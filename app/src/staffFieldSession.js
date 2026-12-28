import { createAssignedVault } from './assignedVault.js';

const TEXT = {
  MEMBER_AUTH_REQUIRED: '회원 인증을 다시 시작해 주세요.',
  MEMBER_NOT_AVAILABLE: '본사에 연결할 수 없습니다. 인터넷을 확인해 주세요.',
  MEMBER_PROOF_INVALID: '회원 인증 결과를 확인할 수 없습니다. 다시 로그인해 주세요.',
  FIELD_MEMBER_MISMATCH: '사이트 회원과 직원 계정의 연결을 확인할 수 없습니다. 매장에서 같은 직원으로 연결했는지 확인해 주세요.',
  FIELD_REMOTE_UNAVAILABLE: '외부에서 매장 PC에 연결하지 못했습니다. 로그인 화면의 직원 차팅에서 미리 준비한 차트를 열 수 있습니다.',
  FIELD_SOURCE_CHANGED: '기기 차트가 달라졌거나 확인 시간이 지났습니다. 원본을 다시 선택해 주세요.',
  FIELD_TARGET_CHANGED: '담당 고객이나 방문, PC 기록이 달라졌습니다. 담당 목록을 새로 받아 확인해 주세요.',
  FIELD_TARGET_BOUND: '이미 다른 방문으로 요청한 차트입니다. 처음 선택한 방문에서 결과를 확인해 주세요.',
  FIELD_IMPORT_UNCONFIRMED: '저장 결과를 아직 확인하지 못했습니다. 같은 요청의 결과를 먼저 확인해 주세요.',
  FIELD_EMPTY_CHART: '글을 쓰거나 그림에 표시한 다음 추가해 주세요.',
  FIELD_DRAWING_INVALID: 'PC에서 열 수 없는 그림 표시가 있습니다. 원본은 기기에 남아 있습니다.',
  PERSONAL_MISSING: '선택한 차트를 찾지 못했습니다. 기기 보관함을 다시 확인해 주세요.',
  FIELD_LOGIN_FAILED: '직원 ID 또는 이름과 6자리 PIN을 확인해 주세요.',
  PIN_LOCKED: 'PIN 입력이 잠시 잠겼습니다. 잠시 후 다시 시도해 주세요.',
  FIELD_LOCK_REQUIRED: '안드로이드 화면 잠금이 확인되지 않습니다. 기기 설정에서 PIN·패턴·비밀번호로 화면을 잠근 뒤 해제하고 다시 시도해 주세요. 직원 PIN은 앱에서만 사용합니다.',
  FIELD_NOT_PREPARED: '이 직원의 차트가 준비되지 않았습니다. 매장 Wi-Fi에서 먼저 준비해 주세요.',
  FIELD_HUB_UPDATE_REQUIRED: '직원 차팅을 지원하는 매장 PC 버전으로 업데이트한 뒤 다시 준비해 주세요.',
  FIELD_LOCAL_EXPIRED: '이 기기의 이용 시간이 끝났습니다. 매장 Wi-Fi에서 다시 준비해 주세요.',
  FIELD_STORE_UNAVAILABLE: '매장 PC에 연결되지 않습니다. 네트워크와 PC 앱을 확인해 주세요.',
  FIELD_BUSY: '진행 중인 업무가 있습니다. 마친 뒤 다시 시도해 주세요.',
  FIELD_ACCESS_DENIED: '기기 등록과 직원 권한을 확인한 뒤 매장에서 다시 준비해 주세요.',
  FIELD_TIMEOUT: '응답이 지연되어 잠갔습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
  FIELD_IDLE: '직원 화면을 잠갔습니다. 다시 로그인해 주세요.',
  ASSIGNED_TOO_LARGE: '담당 차트가 보관 용량을 초과했습니다. PC에서 담당 범위를 확인해 주세요.',
  ASSIGNED_VAULT_CONFLICT: '보관 내용이 바뀌었습니다. 다시 열어 최근 내용을 확인해 주세요.',
  FIELD_STORAGE: '보관함을 확인할 수 없습니다. 앱과 기기 저장 공간을 확인한 뒤 다시 시도해 주세요.',
};
const denial = new Set(['FIELD_ACCESS_DENIED','DEVICE_REVOKED','ASSIGNED_CHART_DENIED','ASSIGNED_SCOPE',
  'ASSIGNED_SCOPE_REQUIRED','ASSIGNED_CHANGED','FIELD_BUSY','FIELD_LOGIN_FAILED','PIN_LOCKED']);
const codeOf = error => {
  const code = typeof error === 'string' ? error : error?.code;
  if (Object.hasOwn(TEXT, code)) return code;
  if (denial.has(code)) return 'FIELD_ACCESS_DENIED';
  if (code === 'ASSIGNED_EXPIRED') return 'FIELD_LOCAL_EXPIRED';
  if (code === 'ASSIGNED_CONFLICT') return 'ASSIGNED_VAULT_CONFLICT';
  return 'FIELD_STORAGE';
};
export const fieldNotice = error => TEXT[codeOf(error)];
const failure = code => Object.assign(new Error(code), { code });
const requireLive = condition => { if (!condition) throw failure('FIELD_ACCESS_DENIED'); };
async function nativeCall(command, args) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(command, args);
}

// Each attempt owns a different native handle. No credentials or staff views live in the general app store.
// The picker owns this response in memory. Never populate the normal
// signed-in staff directory or restore the last person's selection here.
export async function requestTabletRoster(invoke = nativeCall) {
  const reply = await invoke('hub_staff_field', {input:{action:'roster',sessionId:crypto.randomUUID()}});
  return Array.isArray(reply?.staffMembers) ? reply.staffMembers : [];
}

export function createStaffFieldSession({ invoke = nativeCall, onLock, now = Date.now, timeout = 20000 } = {}) {
  const sessionId = crypto.randomUUID();
  let started = false, closed = false, actor, online, deadline, api, fieldVersion;
  const valid = () => !closed && (deadline == null || now() < deadline);
  const send = (action, values) => invoke('hub_staff_field', { input:{ action, sessionId, ...values } });
  function release() {
    void Promise.resolve().then(() => send('close')).catch(() => {});
  }
  function close() {
    if (closed) return;
    closed = true;
    release();
  }
  function lock(error) {
    if (closed) return;
    close();
    onLock?.(codeOf(error));
  }
  async function call(action, values) {
    requireLive(valid());
    let timer;
    try {
      const request = send(action, values);
      if (action === 'open') Promise.resolve(request).then(() => { if (closed) release(); }, () => {});
      const reply = await Promise.race([request, new Promise((_, reject) => {
        timer = setTimeout(() => reject(failure('FIELD_TIMEOUT')), timeout);
      })]);
      requireLive(valid());
      if (reply?.ok !== true) throw failure(codeOf(reply?.errorCode ?? reply));
      return reply;
    } catch (error) {
      throw failure(codeOf(error));
    } finally {
      clearTimeout(timer);
    }
  }
  function verify(reply) {
    const version = reply.fieldVersion ?? 1;
    requireLive((version === 1 || version === 2) && (fieldVersion === undefined || fieldVersion === version));
    fieldVersion = version;
    requireLive(reply.sessionId === sessionId && reply.online === online &&
      ['id','displayName','role','storeId','deviceId','realmId'].every(key =>
        typeof reply.actor?.[key] === 'string' && reply.actor[key].trim() &&
        (!actor || reply.actor[key] === actor[key])));
    const end = Date.parse(reply.expiresAt);
    if (!(end > now() && end <= now() + 8 * 3600000)) throw failure('FIELD_LOCAL_EXPIRED');
    deadline = Math.min(deadline ?? end, end);
  }
  async function inspect() {
    try {
      requireLive(actor && valid());
      verify(await call('inspect'));
      return deadline;
    } catch (error) {
      lock(error);
      throw error;
    }
  }
  async function checked(method, args) {
    try {
      requireLive(valid());
      if (!online && (method === 'preview' || method === 'refresh')) throw failure('FIELD_STORE_UNAVAILABLE');
      const result = await api[method](...args);
      requireLive(valid());
      if (method === 'refresh') await inspect();
      return result;
    } catch (error) {
      const code = codeOf(error);
      if (denial.has(code) || ['FIELD_TIMEOUT','FIELD_LOCAL_EXPIRED'].includes(code)
        || (method === 'refresh' && code !== 'FIELD_STORE_UNAVAILABLE')) lock(error);
      throw failure(code);
    }
  }
  function connections(workspaceId) {
    if (!online) return {};
    let sending = false;
    const checkedCall = async (action,request) => {
      try {
        requireLive(online && actor && valid());
        return await call(action,{ request });
      } catch (reason) {
        if (denial.has(reason.code) || ['MEMBER_AUTH_REQUIRED','FIELD_LOCAL_EXPIRED','FIELD_MEMBER_MISMATCH'].includes(reason.code)) lock(reason);
        throw reason;
      }
    };
    const archive = workspaceId && Object.freeze({
      async list() { return (await checkedCall('archive',{action:'list'})).items; },
      async read(id) { return (await checkedCall('archive',{action:'read',id})).chart; },
    });
    async function transfer(request) {
      if (sending) throw failure('FIELD_BUSY');
      sending = true;
      try {
        const result = await checkedCall('transfer', request);
        if (request.action === 'review') {
          requireLive(result.visitId === request.visitId && result.customerId === request.customerId &&
            ['ready','check'].includes(result.state) && typeof result.reviewId === 'string' && !!result.reviewId &&
            typeof result.name === 'string' && typeof result.date === 'string' && typeof result.sample === 'string' &&
            Number.isSafeInteger(result.marks) && result.marks >= 0 && typeof result.unplaced === 'boolean');
        } else requireLive(result.reviewId === request.reviewId &&
          (result.state === 'committed' || (request.action === 'status' && result.state === 'absent')));
        return result;
      } finally { sending = false; }
    }
    return Object.freeze({
      ...(archive ? { archive } : {}),
      review({source,id,customerId,visitId,revision}) {
        requireLive(source === 'draft' || (source === 'personal' && archive));
        return transfer({ action:'review', source,id,customerId,visitId,...(source === 'personal' ? {revision} : {}) });
      },
      status: reviewId => transfer({ action:'status', reviewId }),
      commit: reviewId => transfer({ action:'commit', reviewId, confirmed:true }),
    });
  }
  async function enter({ staffId, pin, local, workspaceId, viaRelay = false }) {
    requireLive(!started && !closed && typeof local === 'boolean' && typeof viaRelay === 'boolean'
      && (!viaRelay || (!local && !workspaceId)));
    started = true;
    online = !local || !!workspaceId;
    try {
      const reply = await call('open', { staffId, pin, local, ...(workspaceId ? {workspaceId} : {}), ...(viaRelay ? {viaRelay:true} : {}) });
      verify(reply);
      actor = Object.freeze({ ...reply.actor });
      api = createAssignedVault({ actor, assertCurrent: valid, now, localAssigned: fieldVersion === 2,
        vault: request => call('vault', { request }), exchange: request => call('exchange', { request }) });
      // An online sign-in must durably replace the assignment before showing even one cached name.
      if (online) await api.refresh();
      await api.list();
      await inspect();
      requireLive(valid());
      const wrapped = Object.fromEntries(Object.keys(api).map(method => [method, (...args) => checked(method, args)]));
      return { actor, online, api: Object.freeze(wrapped), expiresAt: deadline,
        ...(online ? { transfers:connections(workspaceId) } : {}) };
    } catch (error) {
      close();
      throw failure(codeOf(error));
    }
  }
  return Object.freeze({ enter, inspect, close });
}
