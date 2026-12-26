// Window identity separates local drafts, never grants employee/store authority.
export const WORK_WINDOW_PAGES = Object.freeze(['customers', 'chart', 'records', 'appointments', 'benefits', 'programs', 'sales']);
export const SURVEY_WINDOW_LABEL = 'work-surveys';
let context = Object.freeze({ label: 'main', secondary: false, available: false, surveySelection: null });

export function normalizeWorkWindowLabel(label = 'main') {
  if (label === 'main' || label === SURVEY_WINDOW_LABEL || WORK_WINDOW_PAGES.some(page => label === `work-${page}`)) return label;
  throw Object.assign(new Error('업무 창을 확인하지 못했습니다. 기존 작성 내용은 유지됩니다.'), { code: 'WORK_WINDOW_INVALID' });
}
export const getWorkWindowContext = () => context;
export async function initializeWorkWindowContext() {
  if (!globalThis.__TAURI_INTERNALS__ && !globalThis.__TAURI__) return context;
  const { invoke } = await import('@tauri-apps/api/core');
  const result = await invoke('desktop_work_window_context');
  const label = normalizeWorkWindowLabel(result?.label);
  context = Object.freeze({ label, secondary: label !== 'main', available: result.available === true
    && typeof navigator.locks?.request === 'function' && typeof BroadcastChannel === 'function',
    surveySelection: validSurveySelection(result?.surveySelection) ? result.surveySelection : null });
  return context;
}
export async function openDesktopWorkWindow({ page, customerId = null, visitId = null }) {
  if (!context.available || !WORK_WINDOW_PAGES.includes(page)) throw new Error('PC 업무 창에서 사용할 수 있습니다.');
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('desktop_work_window_open', { page, customerId, visitId });
}
export async function showDesktopMainWindow() {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('desktop_charting_window_show');
}

// Separate transports use separate locks, so a benefit transfer can first
// ensure its customer's record without recursively acquiring its own lock.
export async function withDesktopWorkspaceLock(database, kind, operation) {
  if (!context.available) return operation();
  return navigator.locks.request(`bc-workspace:${JSON.stringify([database, kind])}`, operation);
}

// A lookup window receives identifiers only. This is never staff/store authority.
const surveyId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value);
export function validSurveySelection(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join() === 'actorId,customerId,intakeId,requestId,role,storeId'
    && /^survey_[a-f0-9]{32}$/.test(value.requestId) && surveyId(value.intakeId)
    && (value.customerId === null || surveyId(value.customerId))
    && typeof value.actorId === 'string' && value.actorId.trim().length > 0
    && typeof value.storeId === 'string' && value.storeId.trim().length > 0
    && ['director', 'therapist', 'hq'].includes(value.role);
}
export async function openDesktopSurveyWindow({ intakeId, customerId = null }) {
  if (!context.available || !surveyId(intakeId) || customerId !== null && !surveyId(customerId)) throw Error('설문 조회 창을 열 수 없습니다. 현재 PC 연결과 선택 내역을 확인해 주세요.');
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('desktop_work_window_open', { page: 'surveys', customerId, visitId: null, intakeId });
}
export async function closeDesktopSurveyWindow(requestId = null) {
  if (context.label !== SURVEY_WINDOW_LABEL) return;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('desktop_work_window_open', { page: 'surveys', customerId: null, visitId: null, intakeId: null, closeViewer: true, surveyRequestId: requestId });
}
export async function listenDesktopSurveySelection(receive) {
  let live = true, revision = 0;
  const [{ listen }, { invoke }] = await Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')]);
  const releases = [];
  const accept = (value, event = false) => { if (live && (value === null || validSurveySelection(value))) { if (event) revision++; receive(value); } };
  releases.push(await listen('desktop-survey-selection', event => accept(event.payload, true)));
  releases.push(await listen('desktop-survey-closed', () => accept(null, true)));
  // An event received during the initial read is newer than its eventual reply.
  const readingAt = revision;
  try { const value = await invoke('desktop_work_window_context'); if (revision === readingAt) accept(value?.surveySelection ?? null); }
  catch { if (revision === readingAt) accept(null); }
  return () => { live = false; releases.forEach(release => release()); };
}
