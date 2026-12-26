import { useEffect, useId, useRef, useState } from 'react';
import { invoke as invokeNative } from '@tauri-apps/api/core';
import { Desktop } from '@phosphor-icons/react';
import {accountLoginButtons, PC_IN_USE_MESSAGE} from './domain/accountLoginPresentation.js';
import {copyWebsiteMemberProfile} from './domain/websiteMemberProfile.js';
import { centralLoginEmail } from './domain/headquartersAuthentication.js';
import { centralNativeActor } from './domain/centralNativeActor.js';
import { pcSignupConsent } from './domain/pcAccountLifecycle.js';
import { APP_EDITION } from './domain/appEdition.js';
import { PcSignupConsent } from './PcSignupConsent.jsx';
import { AccountVerification } from './AccountVerification.jsx';
import { accountStep, verificationStep, isMailCommand, mailFailureText, unresolvedDelivery, sameDeliveryStage, supportProgress } from './domain/accountJourney.js';
import googleLogo from './assets/social-login/google-g.png';
import naverLoginButton from './assets/social-login/naver-login-green-narrow-48.png';
import './socialLogin.css';
import './firstRunWebsiteOwner.css';
import './accountJourney.css';

const LABELS = Object.freeze({ bodyconditioner: '바디컨디셔너 계정', google: 'Google', naver: '네이버' });
const WAITING = new Set(['preparing', 'pending', 'exchanging', 'completing']);
const ACTIVE = new Set([...WAITING, 'email-required', 'email-sent', 'ready', 'account-selected', 'signup-email-sent', 'signup-ready']);
const STATES = new Set(['idle', ...ACTIVE, 'completed', 'failed', 'cancelled', 'expired', 'login-required', 'signup-completed']);
const POLL_MS = 1000;
const STATUS_RETRY_MS = [1000, 3000, 7000];
const PROVIDER_RETRY_MS = [1000, 3000];
const COMMIT_ACTIONS = new Set(['finish', 'finishSignup', 'selectExisting', 'connect', 'resume-entry']);
// The Windows bridge can spend up to 180 s waiting for an entry response.
// Keep the original commit in charge through that wait, with a finite UI fallback.
const ENTRY_COMMIT_WAIT_MS = 190000;
// A saved sign-in may need to finish a 30 s native poll before cancellation.
const PC_CANCEL_WAIT_MS = 45000;
const PROVIDER_TRANSIENT_CODES = new Set(['HUB_RESPONSE_UNCONFIRMED', 'HUB_READINESS_TIMEOUT',
  'DESKTOP_BRIDGE_UNAVAILABLE', 'DESKTOP_BRIDGE_READ_FAILED', 'HQ_DIRECTORY_TRANSPORT_FAILED',
  'HQ_CENTRAL_SOCIAL_TRANSPORT_FAILED']);
const RECOVERABLE_ERROR = /_(?:TRANSPORT(?:_FAILED)?|UNCONFIRMED|(?:OBSERVATION_)?TIMEOUT|UNAVAILABLE)$/;
const MUTATION_RESULT_STATES = Object.freeze({
  begin: ['pending', 'exchanging', 'email-required', 'ready'], beginEmailLink: ['email-sent'], confirmEmailLink: ['ready'],
  beginSignup: ['signup-email-sent', 'signup-ready'], confirmSignup: ['signup-ready'],
  finish: ['completed'], finishSignup: ['signup-completed'],
  selectExisting: ['account-selected', 'completed'],
});
const ROLE_LABELS = Object.freeze({ hq: '본사', director: '매장관리자', therapist: '관리사' });
const CONNECTION_FAILURES = new Set(['HQ_DIRECTORY_TRANSPORT_FAILED', 'HQ_CENTRAL_SOCIAL_TRANSPORT_FAILED',
  'HQ_CENTRAL_SOCIAL_ENTRY_TRANSPORT_FAILED', 'SOCIAL_LOGIN_TRANSPORT_FAILED']);
const nativeDesktop = () => Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__);
const connectionFailed = value => CONNECTION_FAILURES.has(value?.code);
function loginSupportExample(context = {}) {
  const kind = context.kind === 'hq' ? 'hq' : context.kind === 'store' ? 'store' : APP_EDITION === 'headquarters' ? 'hq' : 'store';
  const version = /^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})$/.test(context.version ?? '') ? context.version : null;
  const url = new URL('https://bodyconditioner.kr/charting/support');
  url.searchParams.set('example', 'network-check'); url.searchParams.set('kind', kind);
  if (version) url.searchParams.set('version', version);
  return { url: url.href, title: '통신 확인 실패', body: `사용 프로그램: ${kind === 'hq' ? '본사관리' : '차팅 프로그램'}\n프로그램 버전: ${version || '확인 필요'}\n\n간편로그인 결과를 확인하는 중에 통신을 확인하지 못했습니다.\n\n발생한 순서와 프로그램에 표시된 안내를 개인정보 없이 적어 주세요.` };
}

export async function desktopSocialLogin(action, input = {}) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('desktop_first_run', { action: 'social-login', input: { action, ...input } });
}

// Match the existing email login's verified native grant contract. A provider
// profile or a roster entry alone can never be handed to the application.
function nativeActor(result) {
  return centralNativeActor(result);
}
function problemCode(error) {
  return typeof error?.code === 'string' && /^(?:HQ_|HUB_|DESKTOP_|STORAGE_|ARCHIVE_)[A-Z0-9_]{1,100}$/.test(error.code) ? error.code : '';
}
const CONNECT_REASONS = new Map([
  ['DESKTOP_BRIDGE_CONNECT_REFUSED', 'PC 내부 연결 서비스가 연결을 받지 않았습니다. 프로그램이 열려 있는지 확인해 주세요.'],
  ['DESKTOP_BRIDGE_CONNECT_DENIED', 'Windows에서 PC 내부 연결이 거부됐습니다. 보안 설정을 유지하고 관리자에게 문제번호를 알려 주세요.'],
  ['DESKTOP_BRIDGE_CONNECT_TIMEOUT', 'PC 내부 연결 서비스가 제시간에 응답하지 않았습니다. 잠시 뒤 다시 확인해 주세요.'],
]);
const AUTH_STORAGE_ERRORS = new Set([
  'HQ_CENTRAL_SOCIAL_LOCAL_STORAGE_UNAVAILABLE', 'HQ_CENTRAL_EMAIL_LOCAL_STORAGE_UNAVAILABLE',
  'HQ_CENTRAL_SOCIAL_LOCAL_INVALID', 'HQ_CENTRAL_SOCIAL_ENTRY_LOCAL_INVALID',
]);
function localLoginIssue(error) {
  const code = error?.code;
  if (code === 'DESKTOP_BRIDGE_UNAVAILABLE' && CONNECT_REASONS.has(error.reasonCode)) {
    return CONNECT_REASONS.get(error.reasonCode) + ' (문제번호 ' + error.reasonCode + ')';
  }
  if (['HUB_START_FAILED', 'HUB_PREPARATION_FAILED', 'HUB_LOG_UNAVAILABLE'].includes(code)) return 'PC 내부 연결 서비스를 시작하지 못했습니다. 앱의 실행과 저장 위치를 확인해 주세요.';
  if (code === 'DESKTOP_BRIDGE_AUTH_FAILED') return 'PC 내부 연결의 인증을 확인하지 못했습니다. 프로그램의 실행 상태를 확인해 주세요.';
  if (['HUB_RESPONSE_UNCONFIRMED', 'HUB_READINESS_TIMEOUT', 'HUB_BRIDGE_TOKEN_UNAVAILABLE', 'HUB_STATE_UNAVAILABLE',
    'DESKTOP_BRIDGE_UNAVAILABLE', 'DESKTOP_BRIDGE_READ_FAILED', 'DESKTOP_BRIDGE_WRITE_FAILED', 'DESKTOP_BRIDGE_INVALID_RESPONSE',
    'DESKTOP_BRIDGE_TASK_FAILED'].includes(code)) return 'PC 내부 연결 서비스의 응답을 확인하지 못했습니다.';
  return '';
}
function shouldObserveStatus(code) {
  if (['HQ_SELF_REGISTRATION_PC_UNAVAILABLE', 'HQ_CENTRAL_SOCIAL_LOCAL_STORAGE_UNAVAILABLE', 'HQ_CENTRAL_EMAIL_LOCAL_STORAGE_UNAVAILABLE'].includes(code)) return false;
  return RECOVERABLE_ERROR.test(code ?? '') || ['DESKTOP_BRIDGE_READ_FAILED', 'DESKTOP_BRIDGE_WRITE_FAILED',
    'DESKTOP_BRIDGE_INVALID_RESPONSE', 'HQ_CONNECTION_FAILED', 'HQ_SELF_REGISTRATION_PC_PENDING'].includes(code);
}
function recoveryHint(action) {
  if (['beginEmailLink', 'resendEmailLink', 'resendSignup'].includes(action)) return '인증메일을 다시 보내기 전에 같은 요청의 발송 결과를 확인해 주세요.';
  if (['confirmEmailLink', 'confirmSignup'].includes(action)) return '인증번호를 다시 입력하기 전에 같은 요청의 확인 결과를 조회해 주세요.';
  if (['beginSignup', 'finishSignup'].includes(action)) return '가입을 다시 신청하지 말고 같은 요청의 가입 결과를 확인해 주세요.';
  if (['selectExisting', 'connect'].includes(action)) return '같은 요청의 PC 등록 결과를 확인한 뒤 연결을 이어가세요. 새로 가입할 필요는 없습니다.';
  if (action === 'resume-entry') return '이 PC의 연결 결과를 확인한 뒤 연결한 계정으로 업무를 시작해 주세요.';
  return '같은 요청의 결과를 다시 확인해주세요.';
}
function errorText(error, action = 'status') {
  if (error?.code === 'HQ_AUTH_PC_IN_USE') return PC_IN_USE_MESSAGE;
  if (error?.code === 'HQ_MOBILE_PC_UPDATE_REQUIRED') return '매장 PC를 최신 버전으로 업데이트한 뒤 다시 로그인해주세요. 휴대폰 기록은 유지됩니다.';
  const code = error?.code ?? '';
  if (/(?:CANCELLED|ACCESS_DENIED)$/.test(code)) return '간편인증이 취소되었거나 접근 동의가 거절되었습니다. 다시 로그인하려면 인증을 새로 시작해주세요.';
  if (/PROVIDER_REJECTED$/.test(code)) return '인증 제공자가 요청을 완료하지 못했습니다. 인증 화면의 안내를 확인한 뒤 다시 시작해주세요.';
  if (code === 'SOCIAL_LOGIN_PROVIDER_UNAVAILABLE') return '인증 제공자에 연결하거나 응답을 확인하지 못했습니다. 인증 화면의 안내를 확인한 뒤 다시 시작해주세요.';
  if (/HQ_SIGNUP_CONSENT_/.test(code)) return '가입 전 개인정보 처리방침과 이용약관을 확인하고 동의한 뒤 다시 완료해주세요.';
  const hint = recoveryHint(action);
  const local = localLoginIssue(error);
  if (local) return local + (code === 'HUB_RESPONSE_UNCONFIRMED' ? ' 로그인 응답을 아직 확인하지 못했습니다. 새 로그인 요청을 자동으로 다시 보내지 않습니다.' : '')
    + ' ' + hint + (CONNECT_REASONS.has(error?.reasonCode) && code === 'DESKTOP_BRIDGE_UNAVAILABLE' ? '' : ' (문제번호: ' + code + ')');
  if (/OBSERVATION_TIMEOUT/.test(code)) return '응답을 제시간에 확인하지 못했습니다. ' + hint;
  const mailError = mailFailureText(code);
  if (mailError) return mailError;
  if (['HQ_SELF_REGISTRATION_PC_ISSUER_REQUIRED', 'HQ_SELF_REGISTRATION_PC_UNAVAILABLE'].includes(code)) return '중앙 PC 등록 서비스를 사용할 수 없습니다. 새 가입을 하지 말고 매장 관리자에게 PC 등록 상태를 확인해 주세요.';
  if (['HQ_SELF_REGISTRATION_PC_PENDING', 'HQ_CENTRAL_SOCIAL_ENTRY_PC_CONNECTION_REQUIRED'].includes(code)) return '이 PC의 등록 완료를 확인하지 못했습니다. ' + recoveryHint('connect');
  if (code === 'HQ_CENTRAL_SOCIAL_ACCOUNT_REQUIRED') return '연결할 업무 계정을 선택해야 합니다. 같은 요청의 결과를 확인한 뒤 이름과 소속을 보고 선택해 주세요.';
  if (code === 'HQ_CENTRAL_SOCIAL_EXISTING_ACCOUNT_REQUIRED') return '기존 업무 계정으로 연결해야 합니다. 새 가입을 중단하고 매장 관리자에게 소속을 확인해 주세요.';
  if (['HQ_DIRECTORY_FORBIDDEN', 'HQ_AUTH_FORBIDDEN', 'HQ_FORBIDDEN', 'ROLE_NOT_ALLOWED',
    'HQ_CENTRAL_SOCIAL_OPERATION_FORBIDDEN', 'HQ_CENTRAL_SOCIAL_PC_FORBIDDEN'].includes(code)) return '현재 계정으로 이 작업을 진행할 권한이 없습니다. 매장 관리자에게 계정 소속과 PC 등록 권한을 확인해 주세요.';
  if (['HQ_CENTRAL_SOCIAL_ENTRY_NEW_PC_REQUIRED', 'HQ_CENTRAL_EMAIL_NEW_PC_REQUIRED', 'HQ_SELF_REGISTRATION_NOT_EMPTY'].includes(code)) return '기존 업무 공간을 유지합니다. 새 매장을 등록하기 전에 이 PC의 매장 연결을 확인해 주세요.';
  if (code === 'HQ_CENTRAL_SOCIAL_ENTRY_NOT_FOUND') return '이 PC에 남은 로그인 요청을 본사에서 찾지 못했습니다. 같은 요청을 다시 확인해 주세요. 계속되면 고객지원에 ‘로그인 요청 조회 실패’로 문의해 주세요. 새 가입이나 메일 발송은 진행하지 않습니다.';
  if (code === 'HQ_CENTRAL_SOCIAL_ENTRY_IN_PROGRESS') return '이 PC에서 먼저 시작한 인증이 있습니다. 같은 요청의 결과를 확인해 주세요.';
  if (['HQ_CENTRAL_SOCIAL_UNAVAILABLE', 'HQ_CENTRAL_SOCIAL_ENTRY_UNAVAILABLE'].includes(code)) return '로그인 처리 결과를 확인하지 못했습니다. 이 PC의 매장 연결과 계정 소속을 확인해 주세요. ' + hint;
  if (AUTH_STORAGE_ERRORS.has(code)) return '이 PC의 인증 기록을 읽거나 보관하지 못했습니다. Windows 사용자 폴더의 여유 공간과 접근 권한을 확인해 주세요. 계속되면 고객지원에 ‘인증 저장소 오류’로 문의해 주세요. 기존 계정과 자료는 유지됩니다.';
  if (['HQ_CENTRAL_SOCIAL_SOURCE_CHANGED', 'HQ_CENTRAL_SOCIAL_ENTRY_SOURCE_CHANGED', 'HQ_CENTRAL_SOCIAL_ENTRY_LOCAL_CHANGED'].includes(code)) return '진행 중 계정 또는 PC의 연결 정보가 바뀌었습니다. 현재 업무 공간과 매장 소속을 확인해 주세요.';
  if (/CODE_INVALID/.test(code)) return '인증번호가 맞지 않습니다. 가장 최근 메일의 여섯 자리 번호를 확인해주세요.';
  if (/EMAIL_DAILY_LIMIT/.test(code)) return '오늘의 메일 발송 한도에 도달했습니다. 한국 시간 다음 오전 9시 이후 다시 시도해주세요. 다른 로그인 방법이 있다면 이용할 수 있습니다.';
  if (/EMAIL_MONTHLY_LIMIT/.test(code)) return '최근 31일의 메일 발송 한도에 도달했습니다. 시간이 지나 이전 발송분이 한도에서 빠지면 다시 보낼 수 있습니다. 다른 로그인 방법이 있다면 이용해주세요.';
  if (/TRY_LATER|RATE_LIMIT|BUSY/.test(code)) return '이전 확인이 진행 중이거나 시도가 많습니다. 잠시 뒤 같은 요청의 결과를 확인해주세요.';
  if (/EXPIRED|EXHAUSTED|SUPERSEDED/.test(code)) return '인증 유효시간이 끝났습니다. 상태를 확인한 뒤 다시 시작해주세요.';
  if (code === 'HQ_CENTRAL_SOCIAL_ACCOUNT_STORE_MISMATCH') return '기존 계정의 매장과 이 PC에 연결된 매장이 다릅니다. 이메일을 다시 인증하거나 새로 가입할 필요가 없습니다.';
  if (code === 'HQ_CENTRAL_SOCIAL_ENTRY_PC_AUTHORITY_CHANGED') return '연결 중 계정 정보가 바뀌었습니다. 간편로그인을 취소한 뒤 다시 본인 인증을 해주세요. 현재 업무 공간과 기존 자료는 유지됩니다.';
  if (/ACCOUNT_NOT_FOUND|AMBIGUOUS/.test(code)) return '현재 매장 또는 본사에서 연결할 기존 계정을 확인하지 못했습니다. 가입한 이메일과 소속을 확인해주세요.';
  if (/CONFLICT|ALREADY_LINKED/.test(code)) return '이미 다른 계정과 연결된 간편로그인입니다. 기존 연결을 덮어쓰지 않았습니다.';
  if (/ACCOUNT_CHANGED|SCOPE|REVOKED|STAFF_LINK_REQUIRED/.test(code)) return '계정 또는 PC의 연결 상태가 바뀌었습니다. 기존 자료는 유지되며, 현재 소속을 확인해야 합니다.';
  if (/BROWSER/.test(code)) {
    const issue = Number.isSafeInteger(error?.windowsCode) ? ` (Windows 문제번호 ${error.windowsCode})` : '';
    if ([27, 31].includes(error?.windowsCode)) return `Windows에서 사용할 기본 브라우저를 찾지 못했습니다. 기본 브라우저 설정을 확인한 뒤 같은 요청의 브라우저를 다시 열어주세요.${issue}`;
    return `인증 브라우저를 열지 못했습니다. 같은 요청의 결과를 확인한 뒤 브라우저를 다시 열어주세요.${issue}`;
  }
  const issue = problemCode(error) ? ` (문제번호: ${problemCode(error)})` : '';
  if (code === 'HQ_CONNECTION_FAILED' || code === 'HQ_SIGNED_PC_RESPONSE_UNCONFIRMED' || code === 'HQ_DIRECTORY_TRANSPORT_FAILED') return '중앙 서버의 로그인 응답을 아직 확인하지 못했습니다. ' + hint + ' 새 로그인 요청을 자동으로 다시 보내지 않습니다.' + issue;
  if (/TRANSPORT|UNCONFIRMED/.test(code) || connectionFailed(error)) return `로그인 응답을 아직 확인하지 못했습니다. ${hint} 새 로그인 요청을 자동으로 다시 보내지 않습니다.${issue}`;
  return `간편로그인 처리 결과를 확인하지 못했습니다. ${hint}${issue}`;
}
function providerErrorText(error) {
  if (error?.code === 'HQ_AUTH_PC_IN_USE') return PC_IN_USE_MESSAGE;
  const code = problemCode(error);
  const local = localLoginIssue(error);
  if (local && code === 'DESKTOP_BRIDGE_UNAVAILABLE' && CONNECT_REASONS.has(error.reasonCode)) return local;
  let message = '로그인 방법을 확인하지 못했습니다. 잠시 뒤 간편로그인 다시 확인을 눌러 주세요.';
  if (local) message = local + ' 잠시 뒤 다시 확인해주세요.';
  else if (['HQ_DIRECTORY_FORBIDDEN', 'HQ_AUTH_FORBIDDEN', 'HQ_CENTRAL_SOCIAL_OPERATION_FORBIDDEN',
    'HQ_CENTRAL_SOCIAL_PC_FORBIDDEN', 'HQ_CENTRAL_SOCIAL_ENTRY_NEW_PC_REQUIRED', 'HQ_SELF_REGISTRATION_NOT_EMPTY'].includes(code)) message = errorText(error);
  else if (code === 'HQ_CENTRAL_SOCIAL_ENTRY_UNCONFIRMED') message = '이 PC에서 사용할 로그인 방법을 본사 서버에 확인하지 못했습니다. 새로 가입하지 말고 인터넷 연결을 확인한 뒤 ‘간편로그인 다시 확인’을 눌러 주세요.';
  else if (['HQ_SIGNED_PC_RESPONSE_UNCONFIRMED', 'HQ_CONNECTION_FAILED'].includes(code)) message = '중앙 서버의 응답을 확인하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 확인해 주세요.';
  else if (/SOURCE_|AUTHORITY_|SCOPE|SOCIAL_(?:ENTRY_)?UNAVAILABLE|CONFIGURATION_REQUIRED/.test(code)) message = '이 PC의 매장 연결 상태를 확인하지 못했습니다. 기존 계정과 자료는 유지됩니다.';
  else if (AUTH_STORAGE_ERRORS.has(code)) message = errorText(error);
  else if (/STORAGE|LOCAL_INVALID|PRIVATE_|ARCHIVE_/.test(code)) message = '이 PC의 로그인 기록을 읽지 못했습니다. 기존 계정과 자료는 유지됩니다.';
  else if (/TRANSPORT|TIMEOUT/.test(code)) message = '로그인 서버의 응답을 받지 못했습니다. 인터넷 연결을 확인한 뒤 다시 확인해주세요.';
  return message + (code ? ` (문제번호: ${code})` : '');
}
const publicProviders = value => Array.isArray(value?.providers)
  ? [...new Set(value.providers.filter(item => item?.enabled === true && Object.hasOwn(LABELS, item.provider)).map(item => item.provider))] : [];
const validExpiry = value => Number.isSafeInteger(value) && value > 0;
const accountOptions = value => Array.isArray(value) ? value.filter(item => typeof item?.accountId === 'string'
  && item.accountId.length > 0 && typeof item.displayName === 'string' && ['director', 'hq', 'therapist'].includes(item.role)) : [];

/** Only public operation status and a verified local actor cross this boundary.
 * Poll secrets, provider codes/tokens and authorization URLs stay in the native bridge. */
export function SocialLoginOptions({ api = desktopSocialLogin, onAuthenticated, onBusyChange, onInteractionChange, onStepChange, onOwnerLookupChange,
  disabled = false, sessionKey = '', centralSessionHours = 8, entry = false, onConnected, onAlternativeEntry,
  mobile = false, onOpenStoreWorkspace, compact = false, accountEntry = false, entryPurpose = '', onChooseEntryPurpose, onSiteSignup, onResumeCancelled }) {
  const id = useId();
  const [providers, setProviders] = useState([]), [providerPhase, setProviderPhase] = useState('loading');
  const [providerEntry, setProviderEntry] = useState(false);
  const [providerRetry, setProviderRetry] = useState(null);
  const [providerError, setProviderError] = useState(''), [snapshot, setSnapshot] = useState({ state: 'idle' });
  const [email, setEmail] = useState(''), [code, setCode] = useState(''), [selected, setSelected] = useState('');
  const [linkOpen, setLinkOpen] = useState(false), [signupKind, setSignupKind] = useState('');
  const [displayName, setDisplayName] = useState(''), [storeName, setStoreName] = useState('');
  const [consent, setConsent] = useState({ privacy: false, terms: false });
  const [busy, setBusy] = useState(false), [needsStatus, setNeedsStatus] = useState(false), [error, setError] = useState('');
  const [websiteSignup, setWebsiteSignup] = useState(false);
  const [storageCheck, setStorageCheck] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [signupWindow, setSignupWindow] = useState('');
  const signupGate = useRef(null);
  const [emailTouched, setEmailTouched] = useState(false);
  const deliveryIssue = useRef(null);
  const deliveryWatch = useRef({ id: null, reads: 0 });
  const [connectionFailure, setConnectionFailure] = useState(null), [supportExample, setSupportExample] = useState(loginSupportExample);
  const [supportOpening, setSupportOpening] = useState(false), [supportNotice, setSupportNotice] = useState(''), [returnNotice, setReturnNotice] = useState('');
  const [clock, setClock] = useState(Date.now), [statusRetry, setStatusRetry] = useState(null);
  const recoveryAction = useRef(null);
  const requestSequence = useRef(0), commandSequence = useRef(0), acceptedSequence = useRef(0), pendingMutation = useRef(null);
  const mounted = useRef(false), generation = useRef(0), requestGate = useRef(null), providerGate = useRef(null);
  const snapshotRef = useRef(snapshot), startedAt = useRef(Date.now()), boundary = useRef(sessionKey);
  const accountHeading = useRef(null), hasUserCommand = useRef(false), entryResumeAttempted = useRef(false);
  const initialOwnerRead = useRef(false);
  const returnedToApp = useRef({}), supportAttempted = useRef(false), supportPrepared = useRef(false), supportGate = useRef(null);
  if (boundary.current !== sessionKey) { boundary.current = sessionKey; generation.current++; }
  const callbacks = useRef({}), disabledRef = useRef(disabled), pendingHandoff = useRef(false);
  callbacks.current = { onAuthenticated, onBusyChange, onInteractionChange, onConnected, onStepChange }; disabledRef.current = disabled;
  const current = ticket => mounted.current && generation.current === ticket;
  function returnToProgram(stage, explicit = false) {
    if (mobile || !nativeDesktop() || !current(generation.current) || returnedToApp.current[stage] && !explicit) return;
    const ticket = generation.current, command = commandSequence.current; returnedToApp.current[stage] = true;
    // Window restoration is separate from authentication. A rejected focus
    // request must neither invalidate the grant nor restart a login request.
    void invokeNative('desktop_first_run', { action: 'social-return', input: {} }).then(value => {
      if (current(ticket) && commandSequence.current === command) setReturnNotice(value?.restored === true ? '' : '프로그램을 앞으로 가져오지 못했습니다. 작업 표시줄에서 프로그램을 선택해주세요.');
    }).catch(() => { if (current(ticket) && commandSequence.current === command) setReturnNotice('프로그램을 앞으로 가져오지 못했습니다. 작업 표시줄에서 프로그램을 선택해주세요.'); });
  }
  async function openLoginSupport(open = true) {
    if (mobile || !nativeDesktop()) return;
    const ticket = generation.current, token = {}; supportGate.current = token;
    const ownsHelp = () => current(ticket) && supportGate.current === token;
    supportPrepared.current = true; setSupportOpening(true); setSupportNotice('');
    try {
      const value = await invokeNative('desktop_first_run', { action: 'pc-login-support', input: { open } });
      if (!ownsHelp()) return;
      setSupportExample(loginSupportExample(value));
      if (open) setSupportNotice(value?.opened === true ? '문의 예시 페이지를 브라우저로 열었습니다. 문의는 아직 접수되지 않았습니다.' : '문의 페이지를 열지 못했습니다. 아래 예시를 보관하고 연결이 되면 다시 열어주세요.');
    } catch {
      if (ownsHelp()) setSupportNotice('문의 페이지를 열지 못했습니다. 아래 예시를 보관하고 연결이 되면 다시 열어주세요.');
    } finally { if (ownsHelp()) { supportGate.current = null; setSupportOpening(false); } }
  }
  async function observe(promise, timeout = 30000) {
    let timer;
    try { return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject({ code: 'HQ_CENTRAL_SOCIAL_OBSERVATION_TIMEOUT' }), timeout);
    })]); } finally { clearTimeout(timer); }
  }
  function accept(value, mutationConfirmed = false) {
    // A new-PC bridge restores closed requests locally without an expiry.
    // These cannot grant a session or resume authentication; they only let
    // the user start again. Active requests still require a valid expiry.
    const restoredEntryTerminal = value?.entry === true && ['expired', 'failed', 'login-required'].includes(value.state);
    if (!value || !STATES.has(value.state) || !['idle', 'cancelled'].includes(value.state) && !restoredEntryTerminal && !(value.state === 'completed' && value.entry === true && value.pcConnected === true) && !validExpiry(value.expiresAt)) {
      throw { code: 'HQ_CENTRAL_SOCIAL_RESPONSE_INVALID' };
    }
    initialOwnerRead.current = false;
    if (mutationConfirmed) pendingMutation.current = null;
    // An omitted or invalid account list is not proof of an empty result.
    const next = { ...value, accounts: accountOptions(value.accounts), memberships: accountOptions(value.memberships),
      emptyStoreList: Array.isArray(value.accounts) && !value.accounts.length
        && (value.memberships === undefined || (Array.isArray(value.memberships) && !value.memberships.length)) };
    const previousState = snapshotRef.current.state;
    const prior = snapshotRef.current.verification;
    if (prior?.operationId !== next.verification?.operationId || next.verification?.state !== 'sent') setCode('');
    if (!sameDeliveryStage(deliveryIssue.current, next)) deliveryIssue.current = null;
    if (!['idle','preparing','pending','exchanging','completing','cancelled','expired','failed'].includes(next.state)) setWebsiteSignup(false);
    snapshotRef.current = next; setSnapshot(next); setClock(Date.now()); setNeedsStatus(Boolean(pendingMutation.current));
    setConnectionFailure(next.state === 'failed' && connectionFailed(next) ? { automatic: hasUserCommand.current } : null);
    if (!pendingMutation.current) {
      setStatusRetry(null);
      setError(storageCheck && next.state === 'idle'
        ? '이 PC에서 진행 중인 인증 요청을 찾지 못했습니다. 다시 시작하기 전에 Windows 사용자 폴더의 여유 공간과 접근 권한을 확인해 주세요. 계속되면 고객지원에 ‘인증 저장소 오류’로 문의해 주세요.'
        : deliveryIssue.current ? errorText(deliveryIssue.current) : '');
      setStorageCheck(false);
    }
    setProviderError(''); setProviderPhase('ready');
    setSelected(previous => [...next.accounts, ...next.memberships].some(item => item.accountId === previous) ? previous : '');
    if (next.state === 'ready' && previousState !== 'ready') { setLinkOpen(false); setSignupKind(''); }
  }
  async function loadProviders(ticket = generation.current, automatic = false) {
    if (disabledRef.current || providerGate.current || requestGate.current) return;
    const token = {}; providerGate.current = token; setProviderPhase('loading'); setProviderError('');
    setStorageBlocked(false);
    if (automatic) setProviderRetry(attempt => attempt === null ? null : attempt + 1);
    else setProviderRetry(null);
    // Keep observing the same native read after the screen's waiting deadline.
    // A late success must restore the buttons, not leave a false offline state.
    const completion = Promise.resolve().then(() => api('providers')).then(async value => {
      if (!current(ticket) || providerGate.current !== token) return;
      if (!value || !Array.isArray(value.providers)) throw { code: 'HQ_CENTRAL_SOCIAL_RESPONSE_INVALID' };
      // The hub only marks an unavailable store for a fresh start. Reading
      // the status still takes priority for any already protected request.
      const unavailable = firstRunAccount && value.localReadiness === 'storage-unavailable';
      if (unavailable) {
        setProviders([]); setProviderRetry(null); setProviderError('');
        setStorageBlocked(true); setProviderPhase('storage');
        return;
      }
      setProviderEntry(value.entry === true);
      const enabled = publicProviders(value); setProviders(enabled); setProviderRetry(null); setProviderError('');
      if (enabled.length) {
        providerGate.current = null;
        initialOwnerRead.current = value.entry !== true && value.entryResumeAvailable !== true;
        const observed = await run('status');
        if (value.entryResumeAvailable === true && observed?.state === 'completed' && observed.pcConnected === true && current(ticket)) accept({ ...snapshotRef.current, entry: true, pcConnected: true, state: 'completed', entryResumeAvailable: true });
        if (!current(ticket)) return;
      }
      setProviderPhase('ready');
    }).catch(failure => {
      if (current(ticket) && providerGate.current === token) {
        setProviderPhase('error');
        setProviderError(providerErrorText(failure));
        setConnectionFailure(connectionFailed(failure) ? { automatic: false } : null);
        setProviderRetry(attempt => PROVIDER_TRANSIENT_CODES.has(failure?.code) ? attempt ?? 0 : null);
      }
    }).finally(() => {
      if (mounted.current && providerGate.current === token) {
        providerGate.current = null;
        if (!current(ticket)) {
          setProviderPhase('error'); setProviderError('간편로그인 연결 상태가 바뀌었습니다. 다시 확인해주세요.');
        }
      }
    });
    try { await observe(completion); }
    catch (failure) {
      if (current(ticket) && providerGate.current === token && failure?.code === 'HQ_CENTRAL_SOCIAL_OBSERVATION_TIMEOUT') {
        setProviderPhase('waiting');
        setProviderError('간편로그인 연결 확인이 지연되고 있습니다. 진행 중인 응답이 도착하면 자동으로 이어집니다.');
      }
    }
  }
  useEffect(() => {
    mounted.current = true; recoveryAction.current = null; hasUserCommand.current = false; entryResumeAttempted.current = false; initialOwnerRead.current = false; const ticket = ++generation.current;
    returnedToApp.current = {}; supportAttempted.current = false; supportPrepared.current = false; supportGate.current = null;
    setConnectionFailure(null); setSupportExample(loginSupportExample()); setSupportOpening(false); setSupportNotice(''); setReturnNotice('');
    requestGate.current = null; providerGate.current = null; pendingHandoff.current = false; pendingMutation.current = null; setStatusRetry(null); setProviderRetry(null);
    setProviders([]); setSnapshot({ state: 'idle' }); snapshotRef.current = { state: 'idle' };
    setBusy(false); setNeedsStatus(false); setError(''); setEmail(''); setCode(''); setSelected(''); setWebsiteSignup(false);
    setStorageCheck(false); setStorageBlocked(false); setEmailTouched(false); deliveryIssue.current = null;
    setSignupWindow(''); signupGate.current = null;
    deliveryWatch.current = { id: null, reads: 0 };
    setLinkOpen(false); setSignupKind(''); setDisplayName(''); setStoreName('');
    setConsent({ privacy: false, terms: false });
    void loadProviders(ticket);
    return () => {
      mounted.current = false; generation.current++; requestGate.current = null; providerGate.current = null;
      callbacks.current.onBusyChange?.(false); callbacks.current.onInteractionChange?.(false); callbacks.current.onStepChange?.('entry');
    };
  }, [api, sessionKey]);
  // Logout can briefly fence the native service. Start discovery when that
  // existing fence clears instead of turning it into a connection error.
  useEffect(() => {
    if (!disabled && providerPhase === 'loading') void loadProviders();
  }, [disabled, providerPhase]);
  useEffect(() => {
    if (disabled || providerPhase !== 'error' || providerRetry === null || providerRetry >= PROVIDER_RETRY_MS.length) return;
    const ticket = generation.current;
    const timer = setTimeout(() => { if (current(ticket)) void loadProviders(ticket, true); }, PROVIDER_RETRY_MS[providerRetry]);
    return () => clearTimeout(timer);
  }, [disabled, providerPhase, providerRetry]);
  const terminal = ['completed', 'cancelled', 'signup-completed'].includes(snapshot.state);
  // Once the server has accepted the account/source selection, connection is
  // durable. A short-lived browser proof expiring must not strand its recovery.
  const durableSelection = snapshot.entry === true && snapshot.existingAccount === true && snapshot.state === 'account-selected';
  const expired = !terminal && !durableSelection && validExpiry(snapshot.expiresAt) && clock >= snapshot.expiresAt;
  const active = ACTIVE.has(snapshot.state) && !expired;
  const firstRunAccount = entry && accountEntry && !mobile && ['new-store', 'existing-store', 'resume'].includes(entryPurpose);
  useEffect(() => {
    if (active && ['ready', 'email-required'].includes(snapshot.state)) returnToProgram('authentication');
  }, [snapshot.state, active, mobile]);
  useEffect(() => {
    if (!connectionFailure || mobile || !nativeDesktop()) return;
    const open = connectionFailure.automatic && !supportAttempted.current;
    if (open) supportAttempted.current = true;
    if (open || !supportPrepared.current) void openLoginSupport(open);
  }, [connectionFailure, mobile]);
  const direct = firstRunAccount && typeof onSiteSignup === 'function';
  // An unselected purpose on the new home also uses 'resume'. Only the
  // dedicated saved-request screen must never start a new authentication.
  const resumeOnly = firstRunAccount && typeof onResumeCancelled === 'function';
  const directPc = direct || resumeOnly;
  const cancelUnconfirmed = directPc && needsStatus && recoveryAction.current === 'cancel';
  const cancelling = directPc && busy && requestGate.current?.action === 'cancel';
  const openingSignup = direct && signupWindow === 'opening';
  const interacting = busy || active || needsStatus || openingSignup || direct && (storageCheck || providerPhase === 'loading'
    || snapshot.entryResumeAvailable === true || snapshot.state === 'signup-completed');
  // Only a registered store PC with a local employee picker opts in. A
  // restored operation, any command, or a pending write keeps the normal fence.
  const ownerLookup = Boolean(onOwnerLookupChange && accountEntry && !mobile && !entry && !providerEntry && !disabled
    && initialOwnerRead.current && !hasUserCommand.current && snapshot.state === 'idle'
    && !snapshot.entryResumeAvailable && !pendingMutation.current && !pendingHandoff.current
    && (busy ? requestGate.current?.backgroundStatus : needsStatus));
  useEffect(() => {
    onOwnerLookupChange?.(ownerLookup);
    return () => { if (ownerLookup) onOwnerLookupChange?.(false); };
  }, [ownerLookup, onOwnerLookupChange]);
  // Browser/status waiting blocks other sign-ins, but not closing the app.
  const committing = busy && COMMIT_ACTIONS.has(requestGate.current?.action);
  const pendingEntryCommit = () => firstRunAccount && COMMIT_ACTIONS.has(pendingMutation.current?.action)
    && !pendingMutation.current.settled;
  const cancelBlocked = () => disabledRef.current || storageCheck || pendingEntryCommit() || cancelUnconfirmed
    || requestGate.current?.action === 'cancel' || COMMIT_ACTIONS.has(requestGate.current?.action);
  useEffect(() => { callbacks.current.onInteractionChange?.(interacting); }, [interacting]);
  useEffect(() => { callbacks.current.onBusyChange?.(committing); }, [committing]);
  useEffect(() => {
    if (!busy && !validExpiry(snapshot.expiresAt)) return;
    const timer = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(timer);
  }, [busy, snapshot.expiresAt]);
  async function run(action, input = {}, automatic = false, signupEntry = false) {
    if (disabledRef.current || requestGate.current || providerGate.current || action !== 'status' && pendingMutation.current) return;
    if (action === 'begin' && (storageBlocked || resumeOnly)) return;
    // A new user command fences older observations. Status reads share the same
    // operation, and may only advance the most recently accepted observation.
    if (automatic && action !== 'status') return;
    if (action !== 'status') {
      hasUserCommand.current = true;
      recoveryAction.current = null;
      deliveryIssue.current = null;
      if (action === 'begin' || action === 'connect') entryResumeAttempted.current = false;
    }
    const ticket = generation.current, command = action === 'status' ? commandSequence.current : ++commandSequence.current;
    const token = { action, sequence: ++requestSequence.current, verificationId: snapshotRef.current.verification?.operationId,
      backgroundStatus: action === 'status' && (!needsStatus || automatic) };
    if (!['status', 'open-browser'].includes(action)) pendingMutation.current = token;
    requestGate.current = token; startedAt.current = Date.now(); setClock(Date.now()); setBusy(true); setError('');
    if (automatic) setStatusRetry(attempt => attempt === null ? null : attempt + 1);
    else setStatusRetry(null);
    if (/^(begin|confirm|resend)/.test(action)) setCode('');
    if (action === 'begin') {
      setStorageCheck(false);
      setEmailTouched(false); setEmail(''); deliveryWatch.current = { id: null, reads: 0 };
      setWebsiteSignup(signupEntry);
      setLinkOpen(false); setSignupKind(''); setSelected(''); returnedToApp.current = {};
      supportAttempted.current = false; supportPrepared.current = false; setConnectionFailure(null); setSupportNotice(''); setReturnNotice('');
      supportGate.current = null; setSupportOpening(false); setSupportExample(loginSupportExample());
    }
    const ownsResult = () => current(ticket) && commandSequence.current === command && !pendingHandoff.current
      && (token.sequence >= acceptedSequence.current || pendingMutation.current === token || ['finish', 'resume-entry'].includes(action));
    const failed = failure => {
      if (!ownsResult()) return;
      if (pendingMutation.current === token && token.settled) pendingMutation.current = null;
      if (action !== 'status') {
        recoveryAction.current = action;
        deliveryIssue.current = unresolvedDelivery(action, failure?.code, snapshotRef.current);
      }
      // After an uncertain command only observe. Starting a verified session
      // from a recovered PC registration requires the user's explicit action.
      if (action === 'connect' || action === 'resume-entry') entryResumeAttempted.current = true;
      pendingHandoff.current = false; setError(errorText(failure, recoveryAction.current ?? action));
      if (firstRunAccount && action === 'begin' && AUTH_STORAGE_ERRORS.has(failure?.code)) setStorageCheck(true);
      setConnectionFailure(connectionFailed(failure) ? { automatic: hasUserCommand.current && (action === 'begin' || ACTIVE.has(snapshotRef.current.state)) } : null);
      setNeedsStatus(!/CODE_INVALID|ACCOUNT_STORE_MISMATCH|ACCOUNT_NOT_FOUND/.test(failure?.code ?? ''));
      // This lookup is user-initiated. Keep recovery of uncertain writes separate.
      const manualOwnerLookup = action === 'status' && ownerReference && verifiedWithoutStore && !pendingMutation.current;
      const stillCommitting = pendingEntryCommit();
      setStatusRetry(attempt => !manualOwnerLookup && !stillCommitting && shouldObserveStatus(failure?.code) ? attempt ?? 0 : null);
    };
    // Observe the actual completion before applying the UI deadline. Timing out
    // ends only this caller's wait/one-click chain, never the result listener.
    const operation = Promise.resolve().then(() => api(action, input));
    token.completion = operation.then(async value => {
      token.settled = true;
      if (!ownsResult()) return;
      const ownsMutation = pendingMutation.current === token;
      const pending = action === 'status' ? pendingMutation.current : null;
      const mutationConfirmed = ownsMutation || pending && (MUTATION_RESULT_STATES[pending.action]?.includes(value?.state)
        || pending.action === 'connect' && value?.state === 'completed' && value.entry === true && value.pcConnected === true
        || /^(resendEmailLink|resendSignup)$/.test(pending.action) && value?.verification?.operationId && value.verification.operationId !== pending.verificationId
        || ['failed', 'cancelled', 'expired', 'login-required'].includes(value?.state));
      if (['finish', 'resume-entry'].includes(action) && value?.ok === true) {
        const actor = nativeActor(value);
        returnToProgram('completion');
        if (ownsMutation) pendingMutation.current = null;
        acceptedSequence.current = Math.max(acceptedSequence.current, token.sequence);
        token.handoff = true; pendingHandoff.current = true;
        const accepted = await callbacks.current.onAuthenticated?.(actor);
        if (accepted === false) { pendingHandoff.current = false; throw { code: 'AUTH_RESULT_INVALID' }; }
        if (current(ticket)) {
          const next = { ...snapshotRef.current, state: 'completed' };
          snapshotRef.current = next; setSnapshot(next); setNeedsStatus(false); setStatusRetry(null); setError('');
        }
      } else {
        if (action === 'status' && (automatic || needsStatus) && value?.pcConnected) entryResumeAttempted.current = true;
        accept(value?.state === 'completed' && value.entry === true && value.pcConnected === true && value.restartRequired === false
          ? { ...value, entryResumeAvailable: true } : value, mutationConfirmed);
        acceptedSequence.current = Math.max(acceptedSequence.current, token.sequence);
        if (action === 'status' && !pendingMutation.current) recoveryAction.current = null;
        if (value?.entry && !value.pcConnected && ['account-selected', 'signup-completed'].includes(value.state)
          && (action === 'connect' || ['HQ_SELF_REGISTRATION_PC_ISSUER_REQUIRED', 'HQ_SELF_REGISTRATION_PC_UNAVAILABLE'].includes(value.code))) {
          throw { code: value.code || 'HQ_SELF_REGISTRATION_PC_PENDING' };
        }
        if (value?.state === 'completed' && value.entry === true && value.pcConnected === true) {
          if (value.restartRequired) { token.handoff = true; pendingHandoff.current = true; }
          await callbacks.current.onConnected?.(value);
        }
      }
      if (current(ticket)) return value;
    }).catch(failure => {
      token.settled = true;
      if (current(ticket) && commandSequence.current === command && token.handoff) pendingHandoff.current = false;
      failed(failure);
    }).finally(() => {
      if (Object.hasOwn(input, 'code')) input.code = '';
      if (mounted.current && requestGate.current === token) { requestGate.current = null; setBusy(false); }
    });
    const entryCommit = firstRunAccount && COMMIT_ACTIONS.has(action);
    try { await observe(operation, entryCommit ? ENTRY_COMMIT_WAIT_MS : undefined); return await token.completion; }
    catch (failure) {
      if (failure?.code === 'HQ_CENTRAL_SOCIAL_OBSERVATION_TIMEOUT') failed(failure);
      else return await token.completion;
    }
    finally {
      if (mounted.current && requestGate.current === token) { requestGate.current = null; setBusy(false); }
    }
  }
  async function cancel(explicit = false) {
    if (cancelBlocked()) return;
    initialOwnerRead.current = false;
    // A cancel can supersede the first status read after providers succeeded.
    // That read no longer owns the loading flag or the recheck button.
    if (directPc && providerPhase === 'loading' && providers.length && requestGate.current?.action === 'status') {
      setProviderPhase('ready');
    }
    const ticket = ++generation.current, token = { action: 'cancel' };
    requestGate.current = token; providerGate.current = null; pendingMutation.current = null; setStatusRetry(null); startedAt.current = Date.now();
    deliveryIssue.current = null; setEmailTouched(false);
    setBusy(true); setCode(''); setError(''); pendingHandoff.current = false;
    setConnectionFailure(null); setSupportNotice(''); setReturnNotice('');
    supportGate.current = null; setSupportOpening(false);
    try {
      // Native cancellation fences outside the authentication lane.
      // Late start/status results cannot restore this UI.
      token.completion = Promise.resolve().then(() => api('cancel'));
      const value = await observe(token.completion, directPc ? PC_CANCEL_WAIT_MS : undefined);
      if (current(ticket) && requestGate.current === token) {
        accept(value);
        if (value.state === 'cancelled') {
          setEmail(''); setSignupKind(''); setLinkOpen(false);
          if (explicit && resumeOnly) await onResumeCancelled();
          return true;
        }
      }
    } catch (failure) {
      if (current(ticket) && requestGate.current === token) {
        if (directPc) recoveryAction.current = 'cancel';
        setError(errorText(failure)); setNeedsStatus(true);
        setConnectionFailure(connectionFailed(failure) ? { automatic: false } : null);
        setStatusRetry(shouldObserveStatus(failure?.code) ? 0 : null);
      }
    } finally {
      if (mounted.current && requestGate.current === token) { requestGate.current = null; setBusy(false); }
    }
  }
  useEffect(() => {
    if (disabled || busy || expired || providerPhase !== 'ready') return;
    if (needsStatus) {
      if (statusRetry === null || statusRetry >= STATUS_RETRY_MS.length) return;
      const timer = setTimeout(() => { void run('status', {}, true); }, STATUS_RETRY_MS[statusRetry]);
      return () => clearTimeout(timer);
    }
    // Only observe the current delivery. An unanswered provider call must
    // never turn into a loop, another verification, or an automatic resend.
    const delivery = verificationStep(snapshot, Date.now());
    if (delivery?.state === 'sending') {
      const id = snapshot.verification.operationId;
      if (deliveryWatch.current.id !== id) deliveryWatch.current = { id, reads: 0 };
      const watch = deliveryWatch.current;
      if (watch.reads >= STATUS_RETRY_MS.length) return;
      const ticket = generation.current;
      const timer = setTimeout(() => {
        if (!current(ticket) || snapshotRef.current !== snapshot || verificationStep(snapshot, Date.now())?.state !== 'sending') return;
        watch.reads++;
        void run('status');
      }, STATUS_RETRY_MS[watch.reads]);
      return () => clearTimeout(timer);
    }
    if (!WAITING.has(snapshot.state)) return;
    const timer = setTimeout(() => { void run('status'); }, POLL_MS);
    if (!firstRunAccount || snapshot.provider !== 'bodyconditioner' || !hasUserCommand.current) return () => clearTimeout(timer);
    const ticket = generation.current;
    function checkOnReturn() {
      if (document.visibilityState !== 'visible' || !current(ticket) || snapshotRef.current !== snapshot || Date.now() >= snapshot.expiresAt) return;
      void run('status');
      if (requestGate.current?.action === 'status') clearTimeout(timer);
    }
    window.addEventListener('focus', checkOnReturn);
    document.addEventListener('visibilitychange', checkOnReturn);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', checkOnReturn);
      document.removeEventListener('visibilitychange', checkOnReturn);
    };
  }, [snapshot, disabled, busy, needsStatus, expired, providerPhase, statusRetry, firstRunAccount]);

  useEffect(() => {
    if (needsStatus || !snapshot.entryResumeAvailable || disabled || busy || providerPhase !== 'ready' || entryResumeAttempted.current) return;
    entryResumeAttempted.current = true;
    void run('resume-entry');
  }, [snapshot.entryResumeAvailable, needsStatus, disabled, busy, providerPhase]);

  const provider = LABELS[snapshot.provider] ?? '간편로그인', blocked = disabled || busy || providerPhase === 'loading';
  const websiteEntry = accountEntry && providers.includes('bodyconditioner');
  const firstRunWebsite = firstRunAccount && websiteEntry;
  const providerOptions = accountEntry
    ? accountLoginButtons(providers, { siteFirst: true })
    : [...providers].sort((left, right) => left === 'bodyconditioner' ? -1 : right === 'bodyconditioner' ? 1 : 0)
      .map(provider => ({ provider, route: provider, enabled: true }));
  const websiteLogin = snapshot.provider === 'bodyconditioner' || providers.length === 1 && providers[0] === 'bodyconditioner';
  const websiteMemberProfile = !mobile && snapshot.provider === 'bodyconditioner'
    && ['email-required','email-sent','ready','account-selected'].includes(snapshot.state)
    ? copyWebsiteMemberProfile(snapshot.websiteMemberProfile) : null;
  const verification = snapshot.verification;
  const retrySeconds = validExpiry(verification?.retryAt) ? Math.max(0, Math.ceil((verification.retryAt - clock) / 1000)) : 0;
  const verificationExpired = validExpiry(verification?.expiresAt) && clock >= verification.expiresAt;
  const canBegin = !active && (!needsStatus || snapshot.entryResumeAvailable) && !pendingMutation.current && !blocked && !openingSignup && providerPhase === 'ready';
  // Opening the public signup page never starts a PC sign-in or creates a store.
  const offerSiteSignup = direct && !active && !needsStatus && !storageCheck && !pendingMutation.current
    && !snapshot.entryResumeAvailable && !snapshot.pcConnected && ['idle', 'cancelled'].includes(snapshot.state)
    && (storageBlocked || websiteEntry && providerPhase === 'ready');
  async function openSignup() {
    if (!offerSiteSignup || disabledRef.current || signupGate.current || requestGate.current || providerGate.current) return;
    const ticket = generation.current;
    signupGate.current = ticket;
    setSignupWindow('opening');
    try {
      const response = await observe(Promise.resolve().then(() => onSiteSignup()));
      if (current(ticket)) setSignupWindow(response?.opened === true ? 'opened' : 'unknown');
    } catch {
      if (current(ticket)) setSignupWindow('unknown');
    } finally {
      if (signupGate.current === ticket) signupGate.current = null;
    }
  }
  const entryMode = entry || providerEntry || snapshot.entry === true;
  const newPcEntry = entryMode && !mobile;
  // A completed request restored on restart is history, not a failed handoff
  // from this screen. Keep live completions and first-PC connection results.
  const restoredCompleted = snapshot.state === 'completed' && !entryMode && !hasUserCommand.current;
  const mailStep = verificationStep(snapshot, clock, needsStatus);
  const needsAccount = snapshot.state === 'email-required' || snapshot.state === 'ready' && !snapshot.accounts?.length;
  const legacyOtherAccounts = snapshot.accountScope?.state === 'different-store' ? accountOptions(snapshot.accountScope.accounts) : [];
  // The server's current-scope candidates include accounts just confirmed by
  // email. Discovery can still contain only earlier links until login finishes.
  const currentAccounts = accountOptions(snapshot.accounts).map(item => ({ ...item,
    scope: entryMode ? 'unregistered-source' : 'current-store' }));
  const currentAccountIds = new Set(currentAccounts.map(item => item.accountId));
  const discoveredMemberships = snapshot.memberships?.length ? snapshot.memberships
    : legacyOtherAccounts.map(item => ({ ...item, scope: 'other-store' }));
  const memberships = [...currentAccounts,
    ...discoveredMemberships.filter(item => !currentAccountIds.has(item.accountId) && !(newPcEntry && item.role === 'hq'))];
  const differentStore = memberships.length > 0 && memberships.every(item => item.scope === 'other-store');
  const choosingAccount = ['ready', 'email-required'].includes(snapshot.state) && memberships.length > 0;
  const verifiedWithoutStore = newPcEntry && snapshot.state === 'ready' && snapshot.accountMatch === 'no-store'
    && verification?.state === 'verified' && !choosingAccount;
  const websitePc = firstRunAccount && snapshot.provider === 'bodyconditioner';
  const websiteOwner = websitePc && entryPurpose === 'new-store';
  const lookupStore = websitePc && snapshot.state === 'email-required' && !choosingAccount;
  const hasOwnerGrant = websitePc && verifiedWithoutStore && snapshot.entry === true && snapshot.emptyStoreList
    && snapshot.signupOptions?.newStore === true && !snapshot.existingAccount && !snapshot.pcConnected
    && validExpiry(verification.expiresAt) && validExpiry(verification.retryAt) && !verificationExpired && !expired;
  const ownerOffer = websiteOwner && hasOwnerGrant;
  const siteEntry = newPcEntry && (websiteLogin || (firstRunWebsite && !snapshot.provider));
  const canStartNewStore = siteEntry ? ownerOffer
    : !mobile && entryPurpose !== 'existing-store' && snapshot.signupOptions?.newStore === true;
  const effectiveSignupKind = signupKind || (!websitePc && entryPurpose === 'new-store' && canStartNewStore ? 'new-store' : '');
  const ownerForm = ownerOffer && signupKind === 'new-store';
  const offerAlternative = firstRunAccount && verifiedWithoutStore && snapshot.emptyStoreList
    && typeof onAlternativeEntry === 'function' && (!websiteOwner || snapshot.signupOptions?.newStore !== true);
  const canChooseGoal = websitePc && verifiedWithoutStore && snapshot.emptyStoreList && !verificationExpired && !expired
    && !snapshot.pcConnected && !snapshot.existingAccount && typeof onChooseEntryPurpose === 'function';
  const ownerReference = websiteOwner && snapshot.entry === true && !expired
    && !snapshot.pcConnected && !snapshot.existingAccount && !memberships.length && !snapshot.signupOptions
    && !verificationExpired && verifiedWithoutStore && snapshot.emptyStoreList
    && typeof snapshot.ownerReference === 'string' && /^[a-f0-9]{16}$/.test(snapshot.ownerReference)
    ? snapshot.ownerReference.match(/.{4}/g).join('-') : '';
  const checkOwnerOffer = Boolean(ownerReference && !needsStatus);
  const ownerHeading = useRef(null);
  useEffect(() => {
    if (ownerForm) ownerHeading.current?.focus();
  }, [ownerForm]);
  useEffect(() => {
    if (firstRunAccount && ['pending', 'cancelled', 'expired', 'failed'].includes(snapshot.state)) {
      setDisplayName(''); setStoreName(''); setConsent({ privacy: false, terms: false });
    }
  }, [firstRunAccount, snapshot.state]);
  const checkingConnection = firstRunAccount && ['account-selected', 'signup-completed'].includes(snapshot.state)
    && (requestGate.current?.action === 'connect' || recoveryAction.current === 'connect' && needsStatus);
  const selectedMembership = memberships.find(item => item.accountId === selected);
  // Presentation only: the native request, proof and account selection stay mounted.
  const focusedTask = accountEntry && (resumeOnly || active || (needsStatus && !ownerLookup) || busy && hasUserCommand.current);
  const presentationStep = focusedTask ? choosingAccount && !linkOpen ? 'account' : 'verification' : 'entry';
  const AccountHeading = accountEntry ? 'h1' : 'h3';
  useEffect(() => { callbacks.current.onStepChange?.(presentationStep); }, [presentationStep]);
  useEffect(() => { if (choosingAccount && !linkOpen) accountHeading.current?.focus(); }, [Boolean(choosingAccount), linkOpen]);
  const signupOptions = snapshot.signupOptions ?? {}, signup = snapshot.signup ?? {}, result = snapshot.signupResult;
  const signupRequest = snapshot.signupRequest;
  const validName = value => value.trim().length > 0 && value.trim().length <= 80 && !/[\u0000-\u001f\u007f]/.test(value);
  const recoveringMail = needsStatus && isMailCommand(recoveryAction.current);
  const journey = accountStep(snapshot, { storageBlocked, expired, recovering: needsStatus, ownerForm, choosing: choosingAccount, linkOpen,
    action: needsStatus ? recoveryAction.current : requestGate.current?.action });
  const checkLabel = snapshot.state === 'signup-completed' && result?.state === 'approval-required' && !needsStatus ? '참여 신청 상태 확인'
    : firstRunAccount && (mailStep || recoveringMail || deliveryIssue.current) ? journey === 'checking-code' ? '인증 결과 확인' : '메일 발송 상태 확인'
    : websiteSignup ? needsStatus ? '같은 회원가입 요청 다시 확인' : '회원가입 결과 확인'
    : needsStatus ? '같은 요청의 결과 다시 확인' : '로그인 결과 확인';
  const addressInput = useRef(null);
  const focusedAddress = useRef(null);
  const emailInvalid = emailTouched && email.trim() !== '' && !centralLoginEmail(email.trim());
  const showAddress = !expired && !verifiedWithoutStore && (lookupStore && snapshot.emailLinkSupported !== false
    || needsAccount && !choosingAccount && effectiveSignupKind === 'existing' || choosingAccount && linkOpen);
  useEffect(() => {
    // A manual browser return can mount the field disabled until the
    // status command settles. Focus the usable control once per visit.
    if (!firstRunAccount || !showAddress) { focusedAddress.current = null; return; }
    const field = addressInput.current;
    if (blocked || needsStatus || !field || field.disabled || focusedAddress.current === field) return;
    field.focus();
    if (field.ownerDocument.activeElement === field) focusedAddress.current = field;
  }, [firstRunAccount, showAddress, needsStatus, blocked]);
  useEffect(() => { if (!mailStep?.canEnter) setCode(''); }, [mailStep?.canEnter]);
  const browserWaitText = websiteSignup
    ? '브라우저에서 회원가입과 이메일 확인을 마쳐 주세요. 사이트에서 닉네임 설정과 앱 연결까지 마치면 이 창에서 이어집니다.'
    : firstRunAccount && snapshot.provider === 'bodyconditioner'
    ? '브라우저에서 로그인을 마쳐주세요. 앱으로 돌아오면 같은 요청의 결과를 바로 확인합니다.'
    : provider + ' 인증을 브라우저에서 완료한 뒤 이 화면으로 돌아오세요.';
  const statusText = ownerLookup ? busy ? '원장 계정을 확인하고 있습니다. 직원은 이 PC의 PIN으로 로그인할 수 있습니다.'
    : '원장 계정 상태를 확인하지 못했습니다. 직원 로그인은 사용할 수 있습니다.'
    : storageCheck && !busy ? '다시 가입하거나 로그인하기 전에 아래 버튼으로 기존 요청을 먼저 확인해 주세요.'
    : !busy && cancelUnconfirmed ? '취소 결과를 확인하지 못했습니다. 같은 로그인 요청의 결과를 다시 확인해 주세요.'
    : !busy && needsStatus && pendingEntryCommit() ? '처리 결과를 아직 받지 못했습니다. 같은 요청의 결과만 다시 확인해 주세요.'
    : checkingConnection && committing && clock - startedAt.current >= 30000
      ? '이 PC에 매장 연결을 진행하고 있습니다. 시간이 더 걸려도 다시 가입할 필요가 없습니다.'
    : checkingConnection ? '이 PC에 매장이 연결됐는지 확인 중입니다.'
    : firstRunAccount && committing && clock - startedAt.current >= 10000
      ? '업무 계정 처리를 마치는 중입니다. 이 창을 열어 두세요.'
    : busy ? requestGate.current?.action === 'cancel' ? websiteSignup ? '회원가입 확인을 취소하는 중입니다.' : '간편로그인을 취소하는 중입니다.'
    : clock - startedAt.current >= 10000 ? '응답을 기다리고 있습니다. 취소하거나 프로그램을 종료할 수 있습니다.' : '확인 중…'
    : expired || snapshot.state === 'expired' ? websiteSignup ? '회원가입 확인 시간이 지났습니다. 앱에서 회원가입을 다시 열어 주세요.' : '로그인 확인 시간이 지났습니다. 간편로그인을 다시 시작해주세요.'
      : recoveringMail ? journey === 'checking-code' ? '인증 결과를 확인해 주세요.' : '메일 발송 상태가 아직 확인되지 않았습니다.'
      : needsStatus ? websitePc && ['signup-email-sent', 'signup-ready'].includes(snapshot.state) ? '새 매장 등록 결과를 확인해 주세요.'
        : websiteSignup ? '회원가입 결과를 아직 확인하지 못했습니다.' : '처리 결과를 아직 확인하지 못했습니다. 계정 유무는 확인 후 안내합니다.'
      : WAITING.has(snapshot.state) ? browserWaitText
        : differentStore ? '기존 계정을 찾았습니다. 이 PC에 연결된 매장과 다릅니다.'
        : lookupStore ? '매장 등록 여부 확인'
        : ownerOffer ? '이메일을 확인했습니다. 연결된 매장이 없습니다.'
        : verifiedWithoutStore ? '이메일 확인을 마쳤지만 연결할 매장 업무계정이 없습니다.'
        : websitePc && snapshot.state === 'signup-ready' ? '이름과 매장, 약관 동의를 확인해 주세요.'
        : needsAccount ? websiteLogin && !(newPcEntry && canStartNewStore) ? '사이트 계정을 기존 프로그램 계정에 처음 한 번 연결해주세요.' : mobile || entryPurpose === 'existing-store' ? '이 매장에서 사용하는 본인 계정을 연결해주세요.' : effectiveSignupKind === 'new-store' ? '매장 이름과 관리자 이름을 입력해주세요.' : '기존 계정을 연결하거나 새 매장을 만들어주세요.'
            : choosingAccount ? '이름·매장·역할을 확인한 뒤 사용할 계정을 선택해주세요.'
              : snapshot.state === 'account-selected' ? '기존 계정으로 이 업무 공간에 매장을 연결합니다.'
              : snapshot.state === 'signup-ready' ? '가입 내용을 확인해주세요.'
                : snapshot.state === 'signup-completed' ? result?.state === 'approval-required' ? '직원 참여 신청을 접수했습니다.' : '새 매장 계정을 만들었습니다.'
                  : snapshot.state === 'cancelled' ? websiteSignup ? '앱의 회원가입 확인을 취소했습니다.' : '간편로그인을 취소했습니다.'
                    : snapshot.state === 'failed' && snapshot.code ? errorText(snapshot)
                    : snapshot.state === 'completed' ? entryMode && snapshot.pcConnected === true ? (snapshot.restartRequired ? '이 업무 공간에 매장을 연결했습니다. 프로그램을 다시 열어주세요.' : '이 업무 공간에 매장을 연결했습니다.') : '로그인 처리를 마쳤습니다. 앱에 들어가지 못했다면 간편로그인을 다시 시작해주세요.'
                      : '로그인을 마치지 못했습니다. 상태를 확인하거나 다시 시작해주세요.';
  return <section className={`social-login-panel${compact ? " is-recent-compact" : ""}${accountEntry ? " is-account-entry" : ""}${focusedTask ? " is-focused-task" : ""}`} data-login-step={presentationStep} data-step={journey} aria-labelledby={focusedTask && choosingAccount && !linkOpen ? id + '-account-title' : id + '-title'}>
    <header className="login-method-heading" hidden={focusedTask}><h2 id={id + '-title'}>{accountEntry ? '온라인 로그인' : websiteLogin ? '사이트 계정으로 로그인' : mobile ? '간편로그인' : '간편로그인 · 회원가입'}</h2>{!accountEntry && <p>{websiteLogin ? '사이트 회원으로 인증한 뒤 기존 프로그램 계정에 연결합니다.' : mobile ? '인증 후 이 매장에서 사용할 본인 계정을 선택하세요.' : '인증 후 사용할 계정을 선택하거나 새 매장을 시작하세요.'}</p>}</header>
    <ol className="social-login-steps" aria-label="로그인 순서" hidden={focusedTask}><li aria-current={!active || WAITING.has(snapshot.state) ? 'step' : undefined}>1. 간편인증</li><li aria-current={active && !WAITING.has(snapshot.state) ? 'step' : undefined}>{websiteLogin ? '2. 기존 계정 연결·선택' : mobile ? '2. 계정 선택' : '2. 계정 선택·가입'}</li><li>3. 업무 시작</li></ol>
    {providerPhase === 'loading' && <div className="social-login-provider-status" role="status">사용할 수 있는 간편로그인을 확인하고 있습니다…</div>}
    {storageBlocked && <div className="account-storage-blocked" role="alert">
      <strong>이 PC에 인증 기록을 안전하게 보관할 수 없습니다</strong>
      <p>{direct ? '새 매장과 기존 매장 모두 이 PC에서 로그인할 수 없습니다.' : '로그인 브라우저를 열기 전 단계입니다. 메일은 아직 요청하지 않았습니다.'}</p>
      <p>Windows 사용자 폴더의 저장 공간과 접근 상태를 확인하세요. 보안 설정은 그대로 두세요.</p>
      {direct && <p>문제가 계속되면 ‘문의할 때 알려줄 내용’을 펼쳐 주세요.</p>}
      <button type="button" disabled={disabled || busy || openingSignup} onClick={() => loadProviders()}>저장 위치 다시 확인</button>
    </div>}
    {providerError && <div className="social-login-error" role="alert"><p>{providerError}</p>
      <button type="button" disabled={disabled || busy || providerPhase === 'waiting'} onClick={() => loadProviders()}>{providerPhase === 'waiting' ? '연결 확인 중…' : '간편로그인 다시 확인'}</button></div>}
    {providerPhase === 'ready' && !providers.length && <div className="social-login-provider-status">
      <p>{accountEntry ? '공통 계정 연결을 아직 확인하지 못했습니다. 연결 상태를 다시 확인해 주세요.' : mobile ? '매장 PC와 인터넷 연결을 확인해주세요. 이미 로그인했다면 현재 계정으로 이어서 사용할 수 있습니다.' : entryMode ? '현재 간편로그인을 사용할 수 없습니다. 연결 상태를 다시 확인해주세요.' : '이 PC에서 사용할 수 있는 간편로그인이 없습니다. 아래 이메일 로그인을 이용해주세요.'}</p>
      <button type="button" disabled={disabled || busy} onClick={() => loadProviders()}>간편로그인 다시 확인</button></div>}
    {websiteEntry && !focusedTask && <p className="social-login-help" id={id + '-site-login-help'}>{direct
      ? <>원장님이 사이트 계정으로 매장을 연결해 주세요.<br />직원은 회원가입 없이 등록된 PC에서 PIN으로 로그인합니다.</>
      : '브라우저에서 이메일과 비밀번호, Google 또는 네이버로 로그인하세요.'}</p>}
    {!storageBlocked&&!focusedTask&&(accountEntry||providers.length>0)&&!(entryMode&&snapshot.pcConnected&&!snapshot.entryResumeAvailable&&hasUserCommand.current)&&<div className="social-login-providers">
      {providerOptions.map(({provider:item,route,enabled})=><button key={item} type="button" disabled={!canBegin||!enabled}
        className={'social-login-provider social-login-provider--'+item}
        aria-describedby={websiteEntry ? id + '-site-login-help' : undefined}
        aria-label={item==='bodyconditioner'?'바디컨디셔너 계정으로 로그인':item==='naver'?'네이버 로그인':'Google로 로그인'}
        onClick={()=>run('begin',{provider:route,centralSessionHours})}>
        {item==='bodyconditioner'?<span>바디컨디셔너 계정으로 로그인</span>:item==='google'?<><img className="social-login-google-logo" src={googleLogo} alt=""/><span>Google로 로그인</span></>:<img className="social-login-naver-button" src={naverLoginButton} alt=""/>}
      </button>)}
    </div>}
    {offerSiteSignup && !focusedTask && <div className="social-login-common-account">
      {storageBlocked && <p className="first-run-signup-warning" id={id + '-site-signup-warning'}>이미 회원이면 다시 가입할 필요가 없습니다. 처음 가입해도 이 PC의 저장 문제를 해결한 뒤 로그인할 수 있습니다.</p>}
      <button type="button" disabled={disabled || busy || openingSignup}
        aria-describedby={storageBlocked ? id + '-site-signup-warning' : signupWindow && !openingSignup ? id + '-site-signup-help' : undefined}
        onClick={openSignup}>
        {openingSignup ? '가입 창 여는 중…' : signupWindow === 'opened' ? '가입 창 다시 열기' : '이메일로 회원가입'}
      </button>
      {signupWindow && !openingSignup && <p role="status" id={id + '-site-signup-help'}>{signupWindow === 'opened'
        ? storageBlocked ? '가입과 이메일 확인을 마친 뒤 PC 저장 상태를 다시 확인하고 이 창에서 로그인하세요. 가입만으로 매장에 연결되지는 않습니다.'
          : '가입과 이메일 확인을 마친 뒤 이 창에서 로그인하세요. 가입만으로 매장에 연결되지는 않습니다.'
        : '가입 창이 열렸는지 확인하지 못했습니다. 브라우저를 먼저 확인해 주세요.'}</p>}
    </div>}
    {!direct && websiteEntry && !focusedTask && <>
      <div className="social-login-common-account"><button type="button" disabled={!canBegin}
        aria-describedby={firstRunWebsite ? id + '-site-signup-help' : undefined} onClick={() => run('begin', { provider: 'bodyconditioner', centralSessionHours }, false, true)}>
        {firstRunWebsite ? '계정이 없어요 · 회원가입' : '사이트 회원가입'}
      </button></div>
      {firstRunWebsite && <p className="social-login-help" id={id + '-site-signup-help'}>브라우저에서 회원가입과 이메일 확인을 마친 뒤 앱으로 돌아오세요. {entryPurpose === 'new-store' ? '새 매장은 앱에서 따로 등록합니다.' : '이미 가입했다면 위 로그인 버튼을 이용하세요.'}</p>}
    </>}
    {!accountEntry && providers.length > 0 && !active && !busy && snapshot.state === 'idle' && <p className="social-login-help">{websiteLogin || providers.includes('bodyconditioner') ? '사이트에서 사용하는 바디컨디셔너 계정으로 시작하세요. 기존 프로그램 계정은 처음 한 번 연결하며 매장과 직원 권한을 유지합니다.' : entryMode ? '간편인증 후 기존 매장을 선택하거나 새 매장을 시작하세요.' : '연결된 계정 또는 확인된 이메일과 일치하는 계정을 표시합니다.'}</p>}
    {(active || busy || expired || needsStatus || snapshot.state !== 'idle' && !restoredCompleted) && <div className="social-login-progress" aria-busy={busy}>
      {websiteMemberProfile && !expired && !needsStatus && <p className="social-login-help">회원 닉네임 <strong>{websiteMemberProfile.nickname}</strong>{choosingAccount && <><br/>아래 업무계정의 이름·매장·역할을 확인해 주세요.</>}</p>}
      {websitePc && !expired && !needsStatus && (lookupStore || verifiedWithoutStore || mailStep || choosingAccount)
        && <small className="account-journey-done">사이트 로그인 완료</small>}
      {(cancelling || cancelUnconfirmed || !mailStep || expired) && <p className="social-login-step-status" role="status" hidden={!cancelling && !cancelUnconfirmed && (error === PC_IN_USE_MESSAGE || (!expired && accountEntry && choosingAccount && !linkOpen))}>{statusText}</p>}
      {ownerReference && !needsStatus && <div className="social-login-help">
        <strong>개설 문의번호 {ownerReference}</strong>
        <p>매장 개설을 문의할 때는 이 번호만 본사에 알려 주세요. 이메일이나 인증번호는 보내지 마세요.</p>
      </div>}
      {!expired && !needsStatus && differentStore && <div className="social-login-account-entry">
        {snapshot.accountScope?.currentStoreName && <p>현재 업무 공간: <strong>{snapshot.accountScope.currentStoreName}</strong></p>}
        <p className="social-login-help">{mobile ? '현재 연결한 매장과 소속이 다릅니다. 이 계정을 사용하려면 해당 매장의 PC에서 기기 연결을 확인해주세요.' : '원하는 기존 계정이 목록에 없으면 아래 “기존 계정 추가 연결”에서 그 프로그램 계정의 이메일을 한 번 확인하세요. 다른 매장은 별도 업무 공간으로 열며, 현재 자료와 권한은 유지합니다.'}</p>
      </div>}
      {!expired && !needsStatus && ownerOffer && !ownerForm && <div className="social-login-account-entry first-run-owner">
        <p>처음 매장을 여는 원장님은 본인 이름과 매장 이름을 등록하세요. 직원은 원장님께 소속 등록을 요청하세요.</p>
        <button type="button" className="social-login-primary" disabled={blocked} onClick={() => setSignupKind('new-store')}>새 매장 등록</button>
      </div>}
      {!expired && !needsStatus && verifiedWithoutStore && !ownerOffer && <div className="social-login-account-entry first-run-owner">
        {checkOwnerOffer ? <>
          <p>현재 사이트 계정으로 계속하려면 본사에 문의한 뒤 개설 가능 여부를 다시 확인하세요.</p>
          <button type="button" className="social-login-primary" disabled={blocked} onClick={() => run('status')}>매장 개설 가능 여부 다시 확인</button>
          {offerAlternative && <p>이메일 가입으로 이동하면 현재 로그인이 취소됩니다. 별도 업무 계정으로 가입할 때만 선택하세요.</p>}
        </> : entryPurpose === 'new-store' ? <p>{offerAlternative
          ? '이 PC에서는 별도 이메일 가입을 이용하세요. 지금 진행 중인 로그인을 취소한 뒤 이메일을 다시 확인합니다.'
          : '이 PC에서 새 매장 등록을 시작할 수 없습니다. 로그인을 취소하고 PC 준비를 다시 확인하세요.'}</p>
          : direct && entryPurpose === 'resume' && canChooseGoal ? <p id={id + '-staff-store-help'}>이미 사이트 계정에 연결한 직원은 ‘기존 매장 소속 확인’을 선택하세요. 매장 PC에서 일할 직원은 원장님께 등록을 요청하세요. 이메일 가입 없이 PIN으로 로그인할 수 있습니다.</p>
          : direct && entryPurpose === 'existing-store' ? <>
            <p>직원은 원장님께 매장 PC의 ‘설정 → 직원·권한 → 직원 추가’를 요청하세요. 등록한 PC에서 ‘직원 로그인’을 선택하고 이름과 PIN으로 시작합니다.</p>
            <p>아래의 매장 개설과 PC 등록 초대는 원장님이 사용합니다.</p>
          </>
          : <><p>직원은 원장님께 본인의 업무계정과 소속 등록을 요청하세요.</p>
            <p>원장님은 본사에서 받은 PC 등록 초대가 있을 때만 이 PC를 추가하세요.</p></>}
        {canChooseGoal && !websiteOwner && <button type="button" className={hasOwnerGrant ? 'social-login-primary' : undefined} disabled={blocked}
          aria-describedby={direct && entryPurpose === 'resume' ? id + '-staff-store-help' : undefined}
          onClick={() => onChooseEntryPurpose('new-store')}>{hasOwnerGrant ? '새 매장 개설로 계속' : '원장님 · 개설 가능 여부 확인'}</button>}
        {canChooseGoal && entryPurpose === 'resume' && <button type="button" disabled={blocked} aria-describedby={direct ? id + '-staff-store-help' : undefined}
          onClick={() => onChooseEntryPurpose('existing-store')}>기존 매장 소속 확인</button>}
        {offerAlternative && <button type="button" disabled={blocked}
          onClick={async () => { if (await cancel()) onAlternativeEntry(); }}>
          {entryPurpose === 'new-store' ? '별도 이메일 가입으로 이동' : 'PC 등록 초대 사용하기'}
        </button>}
      </div>}
      {!expired && !needsStatus && lookupStore && <div className="social-login-account-entry first-run-owner">
        <p>{snapshot.emailLinkSupported === false ? '지금은 업무 이메일을 확인할 수 없습니다. 로그인을 취소한 뒤 PC 준비를 다시 확인하세요.'
          : entryPurpose === 'existing-store' ? '기존 매장에 등록한 본인 이메일로 소속을 확인하세요.'
          : '처음이라면 업무에 쓸 이메일을 입력하세요. 이미 등록된 매장이 있으면 먼저 보여드립니다.'}</p>
        {snapshot.emailLinkSupported !== false && <p className="social-login-help">소속 확인용 번호는 사이트 가입 메일과 별도로 요청합니다.</p>}
        <p className="social-login-help">사이트 가입만으로 매장 권한이 생기거나 다른 PC의 자료가 복사되지 않습니다.</p>
      </div>}
      {!expired && needsAccount && !verifiedWithoutStore && !lookupStore && !choosingAccount && !needsStatus && <div className="social-login-account-entry">
        <div className="social-login-paths" aria-label="계정 연결 또는 가입 방법">
          {snapshot.emailLinkSupported !== false && <button type="button" aria-pressed={signupKind === 'existing'} disabled={blocked || needsStatus} onClick={() => setSignupKind('existing')}><strong>기존 계정 연결</strong><span>{newPcEntry ? '이 PC에서 사용할 매장·직원 확인' : '이미 사용하던 자료로 들어가기'}</span></button>}
          {canStartNewStore && <button type="button" aria-pressed={effectiveSignupKind === 'new-store'} disabled={blocked || needsStatus} onClick={() => setSignupKind('new-store')}><strong>새 매장 가입</strong><span>새 매장 관리자 계정 만들기</span></button>}
        </div>
        {websiteLogin && newPcEntry && <p className="social-login-help">사이트 계정만으로 매장에 연결되거나 이전 PC의 고객 기록을 가져오지는 않습니다.</p>}
        <p className="social-login-help">{websiteLogin ? '기존 프로그램 계정에 등록된 이메일로 한 번 확인합니다. 연결을 마치면 같은 사이트 계정으로 로그인하며, 이름·매장·역할과 기존 자료를 유지합니다.' : mobile ? '아직 매장 직원으로 등록되지 않았다면 매장 PC에서 관리자에게 계정 등록을 요청해주세요. 기존 계정은 본인 이메일로 처음 한 번 연결할 수 있습니다.' : snapshot.provider === 'naver' ? '네이버 인증은 완료됐지만 이 PC의 매장에서 사용할 연결 계정을 확인하지 못했습니다. 이미 사용하던 계정이 있다면 소속 매장을 먼저 확인해주세요.' : '이 PC의 매장에서 사용할 연결 계정을 확인하지 못했습니다. 다른 PC에서 가입했다면 기존 계정의 매장 연결을 먼저 확인해주세요.'}</p>
        {!mobile && <p className="social-login-help">본사는 기존 본사 계정에 연결해 사용합니다.</p>}
      </div>}
      {!expired && choosingAccount && !linkOpen && <form className="social-login-account-form" onSubmit={async event => {
        event.preventDefault(); if (blocked || needsStatus || !selectedMembership) return;
        if (selectedMembership.scope === 'other-store') {
          if (!mobile) onOpenStoreWorkspace?.({ storeId: selectedMembership.storeId, storeName: selectedMembership.storeName,
            accountId: selectedMembership.accountId, provider: snapshot.provider });
          return;
        }
        if (!snapshot.accounts.some(item => item.accountId === selected)) return;
        if (!entryMode) { await run('finish', { accountId: selected }); return; }
        const ticket = generation.current, selectedResult = await run('selectExisting', { accountId: selected });
        if (current(ticket) && selectedResult?.state === 'account-selected') await run('connect');
      }}>
        <AccountHeading id={id + '-account-title'} ref={accountHeading} className={accountEntry ? 'social-login-account-title' : undefined} tabIndex={-1}>사용할 계정을 선택하세요</AccountHeading>
        {accountEntry && <p className="social-login-choice-help">이름·매장·역할을 확인하고 사용할 계정을 선택해 주세요.</p>}
        <fieldset className="social-login-account-list" disabled={blocked || needsStatus}><legend className={accountEntry ? 'social-login-account-legend' : undefined}>이름 · 매장 · 역할</legend>
          {accountEntry && <div className="social-login-account-columns" aria-hidden="true"><span>이름</span><span>매장</span><span>역할</span></div>}
          {memberships.map(item => <label key={item.accountId} className={'social-login-account-card' + (selected === item.accountId ? ' is-selected' : '')}>
            <input type="radio" name={id + '-account'} value={item.accountId} checked={selected === item.accountId} onChange={() => setSelected(item.accountId)} />
            <span className="social-login-account-identity"><strong>{websiteMemberProfile?'업무 표시명: ':''}{item.displayName}</strong><span>{item.storeName || (item.role === 'hq' ? '본사' : '등록 매장')}</span><small>{ROLE_LABELS[item.role]}</small></span>
          </label>)}
        </fieldset>
        <p className="social-login-help">{direct ? '기존 계정과 권한으로 이 PC를 연결합니다. 다른 PC의 고객 기록은 자동으로 복사되지 않습니다.'
          : entryMode ? '기존 계정과 권한으로 이 업무 공간을 연결합니다. 다른 PC의 고객 원문은 자동으로 복사되지 않습니다.' : '선택한 계정의 기존 자료와 권한을 그대로 사용합니다.'}</p>
        {selectedMembership?.scope === 'other-store' && mobile && <p className="social-login-help">이 계정의 매장 PC에 휴대폰을 연결한 뒤 사용해주세요. 현재 매장의 자료와 권한은 그대로입니다.</p>}
        <button type="submit" className="social-login-primary" disabled={blocked || needsStatus || !selected || selectedMembership?.scope === 'other-store' && (mobile || typeof onOpenStoreWorkspace !== 'function' || !selectedMembership.storeId)}>{selectedMembership?.scope === 'other-store' ? '이 매장을 별도 업무 공간에서 열기' : entryMode ? '기존 계정으로 이 PC 연결' : '이 계정으로 로그인'}</button>
        {!entryMode && snapshot.emailLinkSupported !== false && <button type="button" disabled={blocked || needsStatus} onClick={() => { setLinkOpen(true); setSignupKind(''); }}>기존 계정 추가 연결</button>}
      </form>}
      {!expired && snapshot.state === 'account-selected' && <div className="social-login-signup-review">
        <div className="social-login-summary"><strong>{snapshot.selectedAccount?.displayName}</strong><span>{snapshot.selectedAccount?.storeName}</span></div>
        <p>기존 계정과 매장을 새로 만들지 않고 이 업무 공간만 연결합니다. 다른 PC의 자료와 권한은 유지됩니다.</p>
        <button type="button" className="social-login-primary" disabled={blocked || needsStatus} onClick={() => run('connect')}>기존 매장 연결 이어서 완료</button>
      </div>}
      {showAddress && <form className="social-login-email" noValidate onSubmit={event => {
        event.preventDefault();
        setEmailTouched(true);
        if (!blocked && !needsStatus && centralLoginEmail(email.trim())) void run('beginEmailLink', { email: email.trim() });
      }}>
        <label htmlFor={id + '-email'}>{lookupStore && entryPurpose !== 'existing-store' ? '업무 이메일' : '기존 계정 이메일'}</label>
        <input ref={addressInput} id={id + '-email'} type="email" maxLength={254} autoComplete="username" value={email}
          disabled={blocked || needsStatus} aria-invalid={emailInvalid} aria-describedby={emailInvalid ? id + '-bad-address' : undefined}
          onKeyDown={event => { if (event.key === 'Tab') setEmailTouched(true); }}
          onBlur={event => {
            // A pointer press blurs the field before click. Don't move the button under the pointer.
            if (!event.relatedTarget?.closest?.('button, a')) setEmailTouched(true);
          }} onChange={event => setEmail(event.target.value)} required />
        {emailInvalid && <p role="alert" id={id + '-bad-address'} className="social-login-error">이메일 주소 형식을 확인해 주세요. 주소에 공백이 있거나 @ 뒤에 도메인이 빠지면 발송할 수 없습니다.</p>}
        {error && <p className="social-login-error" role="alert">{error}</p>}
        <button type="submit" className="social-login-primary" disabled={blocked || needsStatus || !centralLoginEmail(email.trim())}>{lookupStore && entryPurpose !== 'existing-store' ? '인증번호 받기' : '연결 인증메일 받기'}</button>
        {!lookupStore && <p className="social-login-help">사용하던 업무 계정에 등록한 이메일을 입력하세요. 연결 후에는 같은 사이트 계정으로 로그인할 수 있습니다.</p>}
        {choosingAccount && <button type="button" disabled={blocked || needsStatus} onClick={() => setLinkOpen(false)}>연결된 계정 선택으로 돌아가기</button>}
      </form>}
      {!expired && (!verifiedWithoutStore || ownerForm) && needsAccount && !choosingAccount && canStartNewStore && effectiveSignupKind === 'new-store' && <form className="social-login-email" onSubmit={async event => {
        event.preventDefault();
        if (blocked || needsStatus || !validName(displayName) || !validName(storeName) || !consent.privacy || !consent.terms) return;
        if (ownerForm && (Date.now() < verification.retryAt || Date.now() >= Math.min(verification.expiresAt, snapshot.expiresAt))) return;
        const ticket = generation.current;
        const prepared = await run('beginSignup', { kind: 'new-store', displayName: displayName.trim(), storeName: storeName.trim() });
        // A recovered website operation still requires the final explicit review.
        if (ownerForm || !current(ticket) || prepared?.state !== 'signup-ready') return;
        const created = await run('finishSignup', { consent: pcSignupConsent() });
        if (current(ticket) && entryMode && created?.state === 'signup-completed' && created.signupResult?.state === 'created') await run('connect');
      }}>
        <h3 ref={ownerHeading} tabIndex={-1}>새 매장 관리자 가입</h3>
        <label htmlFor={id + '-signup-name'}>관리자 이름</label>
        <input id={id + '-signup-name'} value={displayName} maxLength={80} autoComplete="name" disabled={blocked || needsStatus} onChange={event => setDisplayName(event.target.value)} required />
        {effectiveSignupKind === 'new-store' && <><label htmlFor={id + '-signup-store'}>새 매장 이름</label><input id={id + '-signup-store'} value={storeName} maxLength={80} autoComplete="organization" disabled={blocked || needsStatus} onChange={event => setStoreName(event.target.value)} required /></>}
        {ownerForm ? <p className="social-login-help">개설용 번호는 이름과 매장을 확인하는 데 씁니다. 앞에서 확인한 같은 주소로 새 번호를 요청하세요.{retrySeconds > 0 && ' 소속 확인 메일을 요청한 뒤 1분이 지나야 받을 수 있습니다.'}</p>
          : <><p className="social-login-help">인증한 간편로그인 계정으로 가입합니다.</p>
            <p className="social-login-help">{entryMode ? '새 매장 계정을 만든 뒤 이 PC에 연결합니다.' : '현재 PC의 자료·소속은 바뀌지 않습니다. 만든 매장을 사용하려면 별도 PC 연결이 필요합니다.'}</p></>}
        <PcSignupConsent value={consent} onChange={setConsent} disabled={blocked || needsStatus} />
        <button type="submit" className="social-login-primary" disabled={blocked || needsStatus || !validName(displayName) || !validName(storeName) || !consent.privacy || !consent.terms || ownerForm && retrySeconds > 0}>
          {ownerForm ? retrySeconds ? '새 인증번호 받기 · ' + retrySeconds + '초 후' : '새 인증번호 받기' : entryMode ? '가입 완료하고 이 PC 연결' : '새 매장 가입 완료'}</button>
      </form>}
      {!expired && mailStep && <AccountVerification id={id} view={snapshot} step={mailStep} needsStatus={needsStatus}
        disabled={disabled} busy={busy} code={code} setCode={setCode} run={run} error={error} />}
      {!expired && snapshot.state === 'signup-ready' && <div className="social-login-signup-review">
        <dl className="social-login-summary"><div><dt>이름</dt><dd>{signup.displayName}</dd></div><div><dt>매장</dt><dd>{signup.storeName || signupOptions.storeName}</dd></div><div><dt>가입 형태</dt><dd>{signup.kind === 'join-store' ? '직원 참여 · 관리자 승인 필요' : '새 매장 관리자'}</dd></div></dl>
        <p>{signup.kind === 'join-store' ? '신청을 보내면 매장 관리자가 확인합니다. 승인 전에는 매장 자료를 볼 수 없습니다.' : entryMode ? '새 매장 관리자 계정을 만듭니다. 완료 후 이 PC에 연결합니다.' : '새 매장 계정을 만듭니다. 현재 PC의 자료·직원·소속은 그대로 유지됩니다.'}</p>
        <PcSignupConsent value={consent} onChange={setConsent} disabled={blocked || needsStatus} />
        <button type="button" className="social-login-primary" disabled={blocked || needsStatus || !consent.privacy || !consent.terms} onClick={async () => {
          if (!consent.privacy || !consent.terms) return;
          const ticket = generation.current, created = await run('finishSignup', { consent: pcSignupConsent() });
          if (current(ticket) && entryMode && created?.state === 'signup-completed' && created.signupResult?.state === 'created') await run('connect');
        }}>{signup.kind === 'join-store' ? '직원 참여 신청 보내기' : entryMode ? '이 내용으로 가입하고 이 PC 연결' : '이 내용으로 가입 완료'}</button>
      </div>}
      {snapshot.state === 'signup-completed' && <div className="social-login-signup-result">
        <div className="social-login-summary"><strong>{result?.displayName}</strong><span>{result?.storeName || signup.storeName || signupOptions.storeName}</span></div>
        {result?.state === 'approval-required' ? <p>{signupRequest?.state === 'approved' ? '매장 관리자가 승인했습니다. 위의 Google·네이버 버튼으로 다시 인증한 뒤 계정을 선택해주세요.'
          : signupRequest?.state === 'rejected' ? '매장 관리자가 참여 신청을 승인하지 않았습니다. 해당 매장 관리자에게 확인해주세요.'
            : signupRequest?.state === 'withdrawn' ? '직원 참여 신청이 철회됐습니다.' : '매장 관리자 승인을 기다리고 있습니다. 승인 후 간편로그인으로 다시 인증해주세요.'}</p>
          : <p>{checkingConnection ? '새 매장 계정을 만들었습니다.' : entryMode ? '새 매장 계정을 만들었습니다. 아래에서 이 PC에 새 매장을 연결해주세요.' : '현재 PC의 자료·소속은 그대로입니다. 새 매장을 사용하려면 별도 PC 연결을 진행해주세요.'}</p>}
        {entryMode && result?.state === 'created' && snapshot.pcConnected !== true && <button type="button" className="social-login-primary" disabled={blocked || needsStatus} onClick={() => run('connect')}>이 PC에 새 매장 연결</button>}
      </div>}
      <div className="social-login-actions">
        {snapshot.entryResumeAvailable && <button type="button" className="social-login-primary" disabled={blocked || Boolean(pendingMutation.current && !pendingMutation.current.settled)} onClick={() => { pendingMutation.current = null; void run('resume-entry'); }}>연결한 계정으로 업무 시작</button>}
        {!checkOwnerOffer && (active || needsStatus || snapshot.state === 'signup-completed' && result?.state === 'approval-required') && <button type="button" disabled={blocked} onClick={() => run('status')}>{checkLabel}</button>}
        {!expired && snapshot.state === 'pending' && !needsStatus && <button type="button" disabled={blocked} onClick={() => run('open-browser')}>{websiteSignup ? '회원가입 브라우저 다시 열기' : '인증 브라우저 다시 열기'}</button>}
        {!storageCheck && !cancelUnconfirmed && (active || needsStatus || busy) && <button type="button" disabled={cancelBlocked()} onClick={() => cancel(true)}>{websiteSignup ? '회원가입 확인 취소' : '간편로그인 취소'}</button>}
      </div>
    </div>}
    {error && (!mailStep || expired) && !showAddress && <p className="social-login-error" role="alert">{error}</p>}
    {firstRunAccount && !busy && !connectionFailure && (storageBlocked || providerError || error || needsStatus
      || !expired && mailStep && !mailStep.canEnter) && <details className="account-mail-help account-support-progress">
      <summary>문의할 때 알려줄 내용</summary>
      <p>{supportProgress(journey, { delivery: !expired && mailStep?.state, blocked: storageBlocked || storageCheck,
        uncertain: needsStatus, rejected: Boolean(deliveryIssue.current) })}</p>
      <p>위 단계와 앱 버전만 알려 주세요. 전체 화면이나 메일 주소, 인증번호는 보내지 마세요.</p>
    </details>}
    {returnNotice && <div className="social-login-provider-status"><p role="status">{returnNotice}</p><button type="button" onClick={() => returnToProgram('authentication', true)}>프로그램 앞으로 가져오기</button></div>}
    {connectionFailure && !mobile && <section className="social-login-provider-status social-login-connection-help" aria-label="로그인 연결 문의 도움">
      <h3>{supportExample.title}</h3><p>문의에 쓸 예시입니다. 문의는 자동으로 접수되지 않으며, 사이트에서 로그인한 뒤 내용을 확인하고 직접 보내야 합니다.</p>
      {supportExample.body.split('\n').filter(Boolean).map((line, index) => <p key={index}>{line}</p>)}
      <p>고객정보·비밀번호·인증번호는 적지 마세요.</p>
      <a href={supportExample.url} target="_blank" rel="noopener noreferrer" aria-disabled={supportOpening || undefined} onClick={event => {
        if (nativeDesktop()) { event.preventDefault(); if (!supportOpening) void openLoginSupport(); }
      }}>문의 예시 페이지 열기</a>
      {supportNotice && <p role="status">{supportNotice}</p>}
    </section>}
    {!direct && !focusedTask && providers.length > 0 && <details className="social-login-session-note"><summary>{mobile ? '함께 쓰는 휴대폰 안내' : '공용 PC 사용 안내'}</summary><p>사용을 마친 뒤 프로그램에서 로그아웃하고, 공용 브라우저의 사이트·Google·네이버 계정도 로그아웃해주세요.</p></details>}
  </section>;
}
