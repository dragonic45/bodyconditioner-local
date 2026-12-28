import { getMobilePinPreparation } from './localOperationUi.js';

// Only the shop login goes through this gate. Offline field work has its own
// device-bound credential and must never become a full shop session.
export function entryMode(device, staff) {
  return getMobilePinPreparation(device, staff, { refreshRequested: true }).mode;
}

// Phone width does not express a request to fill in a customer questionnaire.
// An explicit intake route still works, including on a PC.
export function initialWorkspaceMode({edition, local, search, width}) {
  if (edition === 'headquarters') return 'staff';
  const requested = new URLSearchParams(search).get('mode');
  if (requested === 'intake' || requested === 'staff') return requested;
  return local || width >= 900 ? 'staff' : 'intake';
}

export function openCustomerListOnLogin({local, device, dirty, recording}) {
  return local && device?.platform === 'android' && device.paired === true
    && !device.localCustomerTablet && !device.customerHandoffActive && !device.customerOnly
    && !dirty && !recording;
}

const failure = code => Object.assign(new Error(code), { code });

export async function syncBeforeEntry(pull, isCurrent, timeout = 45000) {
  let timer;
  try {
    if (!isCurrent()) throw failure('AUTH_SUPERSEDED');
    const result = await Promise.race([pull(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(failure('STORE_PULL_REQUIRED')), timeout);
    })]);
    if (!isCurrent()) throw failure('AUTH_SUPERSEDED');
    if (result?.configured !== true || result.hubReachable !== true ||
        ['blocked','failed'].includes(result.cycleStatus) ||
        result.stageResults?.pull?.status !== 'success' || result.stageResults.pull.errorCode ||
        !Number.isSafeInteger(result.lastPulledServerSeq) || result.lastPulledServerSeq < 0) {
      throw failure('STORE_PULL_REQUIRED');
    }
  } catch (error) {
    if (!isCurrent() || error?.code === 'AUTH_SUPERSEDED') throw failure('AUTH_SUPERSEDED');
    throw failure('STORE_PULL_REQUIRED');
  } finally { clearTimeout(timer); }
}
