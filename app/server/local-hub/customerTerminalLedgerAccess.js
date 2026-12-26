import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { isStaffLedgerPortalOperation, permitsTerminalLedgerEntry, STAFF_LEDGER_PORTAL } from '../../src/domain/customerLedger.js';
import { signatureFail } from '../../src/domain/customerSignatures.js';
import { createPcLocalWorkCredentials } from './pcLocalWorkCredentials.js';

const CODE_LIFETIME = 2 * 60_000;
const WORK_LIFETIME = 10 * 60_000;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join() === keys;
const isUuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const isPassword = value => typeof value === 'string' && /^\d{8,12}$/.test(value);
const fail = (code, message) => signatureFail(`CUSTOMER_TERMINAL_LEDGER_${code}`, message);
const sameOwner = (a, b) => a?.actorId === b?.actorId && a?.pcDeviceId === b?.pcDeviceId
  && a?.sessionRevision === b?.sessionRevision;

// Authorizes only ledger jobs. The customer-mode registration and device
// authentication remain in force, and the tablet receives no staff session.
export function createCustomerTerminalLedgerAccess({ portal, authorizeDevice, authorizeApproval, passwordStorage, realmId,
  now = Date.now, secretProtection }) {
  const tickets = new Map();
  const passwordOperations = new Set();
  let closed = false;
  const credentials = createPcLocalWorkCredentials({ storage: passwordStorage, realmId, deviceId: 'customer-terminal-ledger', now, ...secretProtection });
  const credentialSubject = (deviceId, storeId, owner) => ({ staffId: deviceId, storeId, pcDeviceId: owner.pcDeviceId, managerId: owner.actorId });
  const approval = row => ({
    token: row.token, actorId: row.owner.actorId, storeId: row.storeId,
    validForMs: row.expiresAt - now(), requestId: row.unlockRequestId,
  });
  async function processPassword(deviceId, owner, checkOwner, work) {
    if (closed || passwordOperations.has(deviceId)) fail('PASSWORD_BUSY', '앞서 요청한 장부 비밀번호 확인을 기다려 주세요.');
    const current = () => {
      if (closed || !sameOwner(owner, checkOwner())) fail('EXPIRED', '매장 PC의 관리자 로그인을 다시 확인해 주세요.');
    };
    passwordOperations.add(deviceId);
    try { current(); return await work(current); }
    finally { passwordOperations.delete(deviceId); }
  }
  async function managePassword(input, context) {
    if (!exact(input, input?.operation === 'set' ? 'operation,password,targetDeviceId' : 'operation,targetDeviceId')
      || !['status', 'set', 'clear'].includes(input.operation) || typeof input.targetDeviceId !== 'string'
      || !input.targetDeviceId || input.targetDeviceId.length > 256) fail('INVALID', '장부 비밀번호를 설정할 태블릿을 선택해 주세요.');
    const deviceId = input.targetDeviceId;
    const checkOwner = () => authorizeApproval(deviceId, context, { idle: false });
    const owner = checkOwner();
    if (input.operation === 'status') return { deviceId, configured: !!passwordStorage.read(deviceId) };
    if (input.operation === 'set' && !isPassword(input.password)) fail('INVALID', '장부 비밀번호는 숫자 8~12자리로 설정해 주세요.');
    return processPassword(deviceId, owner, checkOwner, async current => {
      try {
        if (input.operation === 'set') await credentials.configure(credentialSubject(deviceId, context.storeId, owner), input.password, current);
        else passwordStorage.remove(deviceId);
      } catch (error) {
        if (error instanceof Error && error.code?.startsWith('CUSTOMER_TERMINAL_')) throw error;
        fail('PASSWORD_UNAVAILABLE', '태블릿의 장부 비밀번호 설정을 저장하지 못했습니다. 다시 확인해 주세요.');
      }
      current();
      tickets.delete(deviceId);
      return { deviceId, configured: input.operation === 'set' };
    });
  }
  function approve(input, context) {
    if (!exact(input, 'targetDeviceId') || typeof input.targetDeviceId !== 'string'
      || !input.targetDeviceId || input.targetDeviceId.length > 256) {
      fail('INVALID', '장부 작성을 승인할 고객용 태블릿을 선택해 주세요.');
    }
    const owner = authorizeApproval(input.targetDeviceId, context);
    const at = now();
    for (const [deviceId, row] of tickets) if ((row.token ? row.expiresAt : row.codeExpiresAt) <= at) tickets.delete(deviceId);
    const issued = new Set([...tickets.values()].filter(row => row.codeExpiresAt > at).map(row => row.code));
    let code;
    do { code = String(randomInt(0, 1_000_000)).padStart(6, '0'); } while (issued.has(code));
    tickets.set(input.targetDeviceId, { owner, code, storeId: context.storeId, codeExpiresAt: now() + CODE_LIFETIME,
      attempts: 0, token: null, expiresAt: 0 });
    return { deviceId: input.targetDeviceId, code, validForSeconds: CODE_LIFETIME / 1_000 };
  }
  function requirePermit(context, token) {
    const row = tickets.get(context.deviceId);
    if (!row?.token || row.token !== token || row.expiresAt <= now() || row.storeId !== context.storeId
      || !sameOwner(row.owner, authorizeDevice(context))) {
      fail('EXPIRED', '장부 작성 승인이 끝났습니다. 매장 PC에서 다시 승인해 주세요.');
    }
    return row;
  }
  function openPermit(row, input) {
    row.unlockRequestId = input.requestId;
    row.token = randomUUID();
    row.expiresAt = now() + WORK_LIFETIME;
    return approval(row);
  }
  async function unlockWithPassword(input, context) {
    if (!isPassword(input.payload.password)) fail('INVALID', '숫자 8~12자리 장부 비밀번호를 입력해 주세요.');
    const deviceId = context.deviceId;
    const checkOwner = () => authorizeDevice(context);
    const owner = checkOwner();
    return processPassword(deviceId, owner, checkOwner, async current => {
      try { await credentials.verify(credentialSubject(deviceId, context.storeId, owner), input.payload.password, current); }
      catch (error) {
        switch (error.code) {
          case 'PC_LOCAL_WORK_PASSWORD_INVALID': fail('PASSWORD_INVALID', '장부 비밀번호를 다시 확인해 주세요.'); break;
          case 'PC_LOCAL_WORK_TRY_LATER': fail('PASSWORD_TRY_LATER', '다섯 번 틀렸습니다. 30초 뒤 다시 입력해 주세요.'); break;
          case 'PC_LOCAL_WORK_NOT_CONFIGURED':
          case 'PC_LOCAL_WORK_CREDENTIAL_CHANGED': fail('PASSWORD_UNAVAILABLE', '매장 PC에서 이 태블릿의 장부 비밀번호를 먼저 설정해 주세요.'); break;
          default: throw error;
        }
      }
      current();
      const previous = tickets.get(deviceId);
      if (previous?.method === 'password' && previous.unlockRequestId === input.requestId && previous.expiresAt > now()
        && sameOwner(previous.owner, owner)) return approval(previous);
      const row = { owner, storeId: context.storeId, method: 'password', codeExpiresAt: 0 };
      tickets.set(deviceId, row);
      return openPermit(row, input);
    });
  }
  function unlock(input, context) {
    if (!exact(input.payload, 'code') || typeof input.payload.code !== 'string' || !/^\d{6}$/.test(input.payload.code)) {
      fail('INVALID', '매장 PC에서 표시한 6자리 승인 번호를 입력해 주세요.');
    }
    const owner = authorizeDevice(context);
    const row = tickets.get(context.deviceId);
    if (!row || row.codeExpiresAt <= now() || row.storeId !== context.storeId || !sameOwner(row.owner, owner)) {
      fail('EXPIRED', '매장 PC에서 새 장부 작성 승인을 열어 주세요.');
    }
    if (row.attempts >= 5 || !timingSafeEqual(Buffer.from(row.code), Buffer.from(input.payload.code))) {
      row.attempts++;
      fail('CODE', '승인 번호를 확인해 주세요. 다섯 번 틀리면 PC에서 다시 승인해야 합니다.');
    }
    if (row.token) {
      if (row.unlockRequestId !== input.requestId) fail('EXPIRED', '이미 사용한 번호입니다. PC에서 다시 승인해 주세요.');
      requirePermit(context, row.token);
      return approval(row);
    }
    return openPermit(row, input);
  }
  function handle(input, context) {
    if (!exact(input, 'operation,payload,requestId') || !isUuid(input.requestId)) {
      fail('INVALID', '태블릿 장부 요청을 다시 확인해 주세요.');
    }
    if (input.operation === 'unlock') return exact(input.payload, 'password') ? unlockWithPassword(input, context) : unlock(input, context);
    const ledgerJob = isStaffLedgerPortalOperation(input.operation);
    if (!exact(input.payload, ledgerJob ? 'input,token' : 'token') || !isUuid(input.payload.token)) {
      fail('INVALID', '태블릿 장부 요청을 다시 확인해 주세요.');
    }
    const token = input.payload.token;
    if (input.operation === 'lock') {
      context.assertCurrent?.();
      const current = tickets.get(context.deviceId);
      if (current?.token === token && current.storeId === context.storeId) tickets.delete(context.deviceId);
      return { requestId: input.requestId, closed: true };
    }
    const row = requirePermit(context, token);
    if (input.operation === 'check') return { requestId: input.requestId, validForMs: row.expiresAt - now() };
    const scoped = { ...context, actorId: row.owner.actorId, role: 'director', authGrantId: token,
      customerTerminal: true, customerTerminalLedger: true, customerTerminalPcDeviceId: row.owner.pcDeviceId,
      assertCurrent: () => requirePermit(context, token) };
    if (input.operation === 'status') return portal.status({ requestId: input.requestId }, scoped);
    if (!ledgerJob) fail('INVALID', '지원되는 장부 작업을 선택해 주세요.');
    if (input.operation === STAFF_LEDGER_PORTAL.save && !permitsTerminalLedgerEntry(input.payload.input?.input)) {
      fail('INVALID', '고객용 태블릿에서는 관리금, 충전금, 미수금 수납을 입력할 수 있습니다. 반환과 정정은 매장 PC에서 진행해 주세요.');
    }
    return portal.start({ requestId: input.requestId, operation: input.operation, payload: input.payload.input }, scoped);
  }
  function staffFieldIdle(deviceId) {
    const permit = tickets.get(deviceId);
    return !closed && (!permit?.token || permit.expiresAt <= now());
  }
  return { approve, managePassword, handle, staffFieldIdle, end: deviceId => tickets.delete(deviceId), close() { closed = true; tickets.clear(); } };
}
