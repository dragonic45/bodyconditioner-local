const states = ['unconfigured', 'connected', 'stopped', 'revoked'];
const requestStates = ['pending', 'checking', 'verified', 'expired', 'cancelled', 'blocked'];
const fail = () => { throw Object.assign(new Error('토스 연결 상태를 확인하지 못했습니다. 기존 연결은 유지합니다.'), { code: 'TOSS_CONNECTION_DATA_INVALID' }); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const ref = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(value);
const label = value => value === null || typeof value === 'string' && value.trim().length > 0 && value.length <= 250 && !/[\u0000-\u001f\u007f]/.test(value);
const stamp = value => value === null || typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value);
function fields(value, names) {
  if (!object(value) || names.some(name => !Object.hasOwn(value, name)) || Object.keys(value).some(name => !names.includes(name))) fail();
}

export function tossConnectionBusinessNumber(value) {
  const digits = typeof value === 'string' ? value.trim().replace(/[\s-]/g, '') : '';
  if (!/^\d{10}$/.test(digits)) throw Object.assign(new Error('사업자등록번호 10자리를 확인해 주세요.'), { code: 'TOSS_CONNECTION_BUSINESS_NUMBER_INVALID' });
  return digits;
}

export function validateTossConnectionSettings(value, expected = {}) {
  fields(value, ['schema', 'organizationId', 'storeId', 'available', 'serviceCode', 'connection', 'request', 'scope']);
  if (value.schema !== 'BC-TOSS-CONNECTION-1' || !ref(value.organizationId) || !ref(value.storeId)
    || typeof value.available !== 'boolean' || value.serviceCode !== null && !/^[A-Za-z0-9_-]{4,80}$/.test(value.serviceCode)
    || expected.storeId !== undefined && value.storeId !== expected.storeId) fail();
  fields(value.connection, ['state', 'revision', 'merchantName', 'merchantId', 'connectionId', 'lastConfirmedAt', 'lastReceivedAt']);
  const connection = value.connection;
  if (!states.includes(connection.state) || !Number.isSafeInteger(connection.revision) || connection.revision < 0
    || !label(connection.merchantName) || connection.merchantId !== null && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(connection.merchantId)
    || connection.connectionId !== null && !ref(connection.connectionId)
    || !stamp(connection.lastConfirmedAt) || !stamp(connection.lastReceivedAt)
    || connection.state === 'connected' && (!connection.connectionId || !connection.merchantId)
    || connection.state === 'unconfigured' && [connection.connectionId, connection.merchantId, connection.merchantName].some(item => item !== null)) fail();
  if (value.request !== null) {
    fields(value.request, ['id', 'revision', 'state', 'expiresAt', 'challengeTitle']);
    const request = value.request;
    if (!uuid(request.id) || !Number.isSafeInteger(request.revision) || request.revision < 1
      || !requestStates.includes(request.state) || request.expiresAt === null || !stamp(request.expiresAt)
      || request.challengeTitle !== null && (!/^BC-LINK-[a-f0-9]{32}$/.test(request.challengeTitle) || !['pending', 'checking'].includes(request.state))) fail();
  }
  fields(value.scope, ['schema', 'organizationId', 'storeId', 'sourceStoreId']);
  if (value.scope.schema !== 'BC-HQ-BUSINESS-SCOPE-1' || value.scope.organizationId !== value.organizationId
    || value.scope.storeId !== value.storeId || value.scope.sourceStoreId !== null && !ref(value.scope.sourceStoreId)
    || expected.sourceStoreId !== undefined && value.scope.sourceStoreId !== expected.sourceStoreId) fail();
  return { ...value, connection: { ...connection }, request: value.request && { ...value.request }, scope: { ...value.scope } };
}

export function tossConnectionErrorMessage(error) {
  if (/^HQ_.*(?:LOGIN_REQUIRED|AUTH_REQUIRED|SESSION_EXPIRED)$/.test(error?.code ?? '')) return '현재 중앙 계정의 로그인을 확인한 뒤 연결 상태를 다시 확인해 주세요.';
  switch (error?.code) {
    case 'TOSS_CONNECTION_BUSINESS_NUMBER_INVALID': return '사업자등록번호 10자리를 확인해 주세요.';
    case 'TOSS_CONNECTION_FORBIDDEN': return '현재 계정·PC에서는 이 연결을 변경할 수 없습니다. 연결을 시작한 관리자와 PC를 확인해 주세요.';
    case 'TOSS_CONNECTION_CHANGED': return '연결 상태가 바뀌었습니다. 상태를 다시 확인한 뒤 이어가세요.';
    case 'TOSS_CONNECTION_BUSY': return '이미 진행 중인 확인이 있습니다. 새 요청을 만들지 말고 연결 상태를 다시 확인해 주세요.';
    case 'TOSS_CONNECTION_EXPIRED': return '확인 문구가 만료됐습니다. 상태를 확인한 뒤 새 확인 문구로 다시 시작하세요.';
    case 'TOSS_CONNECTION_PROOF_NOT_FOUND': return '토스 POS의 서비스 코드 연결과 사업자등록번호를 확인한 뒤 다시 시작해 주세요. 아직 설치 알림이 도착하지 않았다면 잠시 뒤 확인해 주세요.';
    case 'TOSS_CONNECTION_PROOF_AMBIGUOUS': return '같은 확인 문구가 여러 곳에서 발견됐습니다. 이 요청을 취소하고 새 확인 문구를 한 매장에만 등록한 뒤 확인해 주세요.';
    case 'TOSS_CONNECTION_PROOF_VISIBILITY_UNCONFIRMED': return '확인용 상품은 찾았지만 토스 응답으로 고객 비노출 상태를 확인하지 못했습니다. 고객용 채널 노출을 껐어도 생길 수 있는 차이입니다. 상품을 다시 만들거나 확인을 반복하지 말고 연결 지원을 요청해 주세요. 기존 연결은 유지됩니다.';
    case 'TOSS_CONNECTION_ALREADY_CLAIMED': return '이 토스 매장은 이미 다른 매장에 연결돼 있습니다. 기존 연결을 확인해 주세요.';
    case 'TOSS_CONNECTION_ALREADY_CONNECTED': return '이미 연결된 매장입니다. 연결 상태를 다시 확인해 주세요.';
    case 'TOSS_CONNECTION_MERCHANT_REPLACEMENT_REQUIRED': return '기존 매장 내역을 보존하기 위해 다른 토스 매장으로 자동 변경하지 않습니다. 연결 대상을 확인해 주세요.';
    case 'TOSS_CONNECTION_INSTALLATION_CHANGED': return '토스 POS의 서비스 연결이 바뀌었습니다. 서비스 코드 연결과 현재 상태를 다시 확인해 주세요.';
    case 'TOSS_CONNECTION_CONFIGURATION_REQUIRED': return '이 PC의 중앙 연결을 확인한 뒤 다시 열어 주세요.';
    case 'TOSS_CONNECTION_RATE_LIMITED': return '요청이 잠시 많습니다. 잠시 후 같은 연결 상태를 다시 확인해 주세요.';
    case 'TOSS_CONNECTION_PROVIDER_FAILED': return '토스 응답을 확인하지 못했습니다. 기존 연결을 유지하며 상태를 다시 확인할 수 있습니다.';
    case 'TOSS_CONNECTION_REQUEST_INVALID': return '확인할 정보를 다시 확인해 주세요. 기존 연결은 유지합니다.';
    default: return '요청 결과를 확인하지 못했습니다. 새 요청을 만들기 전에 연결 상태를 다시 확인해 주세요.';
  }
}

// These are the fixed status request's contractual old-server/route rejection
// codes. Authentication, network and storage failures must remain visible.
export function isTossConnectionSettingsUnsupported(error) {
  return ['HQ_BUSINESS_REQUEST_INVALID', 'HQ_REQUEST_INVALID', 'HQ_SIGNED_PC_ROUTE_UNAVAILABLE'].includes(error?.code);
}
