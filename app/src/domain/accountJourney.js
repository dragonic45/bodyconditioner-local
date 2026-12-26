// Treat browser approval, proof of an address, store authority and local
// installation as separate results. This presentation layer never grants any
// of them; the hub and HQ repeat all checks at each side effect.
const deliveryStates = new Set([
  'sending', 'sent', 'failed', 'exhausted', 'superseded', 'expired', 'cancelled', 'verified', 'consumed',
]);
const replaceable = new Set(['sent', 'failed', 'exhausted', 'superseded', 'expired']);
const confirmations = new Set(['confirmEmailLink', 'confirmSignup']);
const deliveries = new Set(['beginEmailLink', 'resendEmailLink', 'resendSignup', 'beginSignup']);
const date = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;
const validReference = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value);
const masked = value => typeof value === 'string' && value.length <= 320
  && /^[^@\s]\*{3}@[a-z0-9.-]+$/iu.test(value);
export const isMailCommand = action => deliveries.has(action) || confirmations.has(action);

export function accountStep(snapshot, { storageBlocked, expired, recovering, action, ownerForm, choosing, linkOpen } = {}) {
  if (storageBlocked) return 'storage';
  if (expired) return 'retry';
  if (recovering && isMailCommand(action)) return confirmations.has(action) ? 'checking-code' : 'checking-mail';
  if (action === 'connect' || action === 'resume-entry') return 'connecting';
  if (action === 'finishSignup') return 'registering';
  if (action === 'begin') return 'opening';
  switch (snapshot.state) {
    case 'pending': case 'preparing': case 'exchanging': case 'completing': return 'browser';
    case 'email-sent': return 'lookup-code';
    case 'signup-email-sent': return 'owner-code';
    case 'signup-ready': return 'review';
    case 'signup-completed': return snapshot.signupResult?.state === 'created' ? 'registered' : 'awaiting-approval';
    case 'account-selected': return 'selected';
    case 'completed': return 'connected';
    case 'failed': case 'cancelled': case 'expired': case 'login-required': return 'retry';
    case 'email-required': case 'ready':
      if (choosing && !linkOpen) return 'membership';
      if (ownerForm) return 'owner-details';
      if (snapshot.accountMatch === 'no-store' && snapshot.verification?.state === 'verified') return 'no-store';
      return 'lookup';
    default: return 'start';
  }
}

// The outer "email-sent" phase is written BEFORE the provider is called.
// Only the current generation's nested "sent" admits input. A missing or
// contradictory result must stay observable without sending a second message.
export function verificationStep(snapshot, now, recovering = false) {
  const signup = snapshot.state === 'signup-email-sent';
  if (!signup && snapshot.state !== 'email-sent') return null;
  const v = snapshot.verification;
  const complete = date(now) && date(snapshot.expiresAt) && date(v?.expiresAt) && date(v?.retryAt)
    && validReference(v?.operationId) && deliveryStates.has(v?.state) && masked(v?.maskedEmail);
  const end = complete ? Math.min(snapshot.expiresAt, v.expiresAt) : null;
  const elapsed = complete && now >= end;
  const state = recovering ? 'checking' : !complete ? 'unknown'
    : elapsed && ['sent', 'sending'].includes(v.state) ? 'expired' : v.state;
  const eligible = complete && replaceable.has(state) && now < snapshot.expiresAt
    && v.retryAt < snapshot.expiresAt && !(elapsed && v.state === 'sending');
  const retrySeconds = eligible ? Math.max(0, Math.ceil((v.retryAt - now) / 1000)) : 0;
  return {
    state, signup, expiresAt: end, address: complete ? v.maskedEmail : '',
    canEnter: state === 'sent', canReplace: eligible && retrySeconds === 0,
    offerReplacement: eligible, retrySeconds,
  };
}

export function mailFailureText(code) {
  switch (code) {
    case 'HQ_CENTRAL_EMAIL_UNAVAILABLE':
      return '현재 인증메일을 보낼 수 없습니다. 본사에서 발송 준비를 마친 뒤 다시 요청하세요. 같은 주소로 새로 가입할 필요는 없습니다.';
    case 'HQ_CENTRAL_EMAIL_DELIVERY_FAILED':
      return '인증메일 발송을 확인하지 못했습니다. 같은 요청의 발송 상태를 먼저 확인해 주세요.';
    case 'HQ_CENTRAL_SOCIAL_TRY_LATER': case 'HQ_CENTRAL_EMAIL_TRY_LATER':
      return '아직 새 번호를 요청할 수 없습니다. 마지막 요청 시각과 발송 상태를 확인해 주세요.';
    case 'HQ_CENTRAL_EMAIL_EXHAUSTED':
      return '입력 횟수를 모두 사용했습니다. 현재 번호는 더 쓸 수 없습니다.';
    case 'HQ_CENTRAL_EMAIL_SUPERSEDED':
      return '이 번호는 새 요청으로 교체됐습니다. 현재 요청을 확인해 주세요.';
    case 'HQ_CENTRAL_EMAIL_EXPIRED':
      return '번호의 유효시간이 지났습니다. 현재 요청을 확인해 주세요.';
    case 'HQ_CENTRAL_EMAIL_NOT_READY':
      return '번호를 확인할 준비가 되지 않았습니다. 발송 상태를 먼저 확인해 주세요.';
    default: return '';
  }
}

// A successful read of the unchanged pre-send state is NOT a new send.
// Keep only the safe reason for that command. Never retain the email or code.
export function unresolvedDelivery(action, code, view) {
  if (!deliveries.has(action)) return null;
  const reason = mailFailureText(code);
  if (!reason && !['HQ_CENTRAL_EMAIL_DAILY_LIMIT', 'HQ_CENTRAL_EMAIL_MONTHLY_LIMIT'].includes(code)) return null;
  return { code, phase: view.state, attempt: view.verification?.operationId, result: view.verification?.state };
}
export function sameDeliveryStage(issue, view) {
  return Boolean(issue && issue.phase === view.state && issue.attempt === view.verification?.operationId
    && issue.result === view.verification?.state);
}

// A description that can be read to support without sharing a screenshot.
// Only literals leave this function. Never format a server message or the
// account, verification, operation, membership or installation identifiers.
const steps = new Map([
  ['start', 'PC 연결 준비'], ['storage', 'PC 인증 기록 보관'], ['opening', '브라우저 열기'],
  ['browser', '사이트 로그인과 앱 복귀'], ['lookup', '업무 이메일 요청'],
  ['lookup-code', '업무 이메일로 소속 확인'], ['owner-code', '매장 등록용 번호 확인'],
  ['checking-code', '인증 결과 조회'], ['checking-mail', '메일 발송 결과 조회'],
  ['review', '가입 내용 확인'], ['owner-details', '매장 정보 입력'], ['no-store', '소속 확인 완료'],
  ['registering', '매장 등록'], ['registered', '등록한 매장 연결'], ['membership', '소속 선택'],
  ['selected', '선택한 매장 연결'], ['connecting', 'PC 연결'], ['connected', '업무 진입'],
  ['awaiting-approval', '참여 승인 대기'], ['retry', '인증 종료 확인'],
]);
const mailResults = new Map([
  ['sending', '발송 처리 중'], ['sent', '메일 서비스 접수'], ['failed', '발송 실패'],
  ['exhausted', '입력 횟수 소진'], ['superseded', '번호 교체됨'], ['expired', '번호 만료'],
  ['cancelled', '인증 중단'], ['verified', '번호 확인 완료'], ['consumed', '사용 완료'],
]);
export function supportProgress(step, { delivery, blocked, uncertain, rejected } = {}) {
  const phase = steps.get(step) || '로그인';
  const result = blocked ? 'PC 저장 준비 필요' : uncertain ? '같은 요청 확인 필요'
    : rejected ? '발송 요청 확인 필요' : mailResults.get(delivery) || '상태 확인 필요';
  return phase + ' · ' + result;
}
