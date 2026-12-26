import { createDirectoryAiCreditClient } from '../ai-credit/directoryAiCreditClient.js';
import { isProgramCopyCreditResult } from '../domain/aiCreditView.js';
import { programCopySnapshot, validateProgramCopyInput } from './programCopyContract.js';

const terminal = state => ['succeeded', 'failed', 'cancelled'].includes(state);
const fail = code => { throw Object.assign(new Error(code), { code }); };

// Uses the same store ledger as sales advice. Only request IDs and hashes are
// retained by the transport; program text stays out of browser session storage.
export function createStoreProgramCopyClient({ api, connection, storage, online }) {
  const accountId = connection.account.id;
  const credits = createDirectoryAiCreditClient({ api, connection, storeId: connection.account.storeId, storage, online });
  const accept = view => {
    const pending = credits.getPendingRequest();
    if (pending && view.requests.some(job => job.id === pending.requestId && terminal(job.state))) credits.forgetPendingRequest(pending.requestId);
    return view;
  };
  const response = (view, requestId) => {
    accept(view);
    const job = view.requests.find(row => row.id === requestId && row.actorId === accountId && row.feature === 'program_copy');
    if (!job) fail('AI_CREDIT_RESULT_NOT_FOUND');
    return { requestId, snapshotId: job.snapshotId,
      status: ({ succeeded: 'completed', failed: 'failed', cancelled: 'failed', reserved: 'pending', processing: 'pending', unknown: 'unknown' })[job.state],
      source: job.result?.source, code: terminal(job.state) && job.state !== 'succeeded' ? 'AI_CREDIT_COPY_RETURNED' : null,
      output: job.result?.programCopy };
  };
  return {
    accountId, billingKind: 'store',
    notice: '문구 제안 1회(최대 3개 후보)에 1크레딧을 사용합니다. 성공한 제안에만 확정하고, 확인된 실패는 반환합니다. 현재 이용 범위는 서버 안내를 확인해주세요.',
    async list({ signal } = {}) {
      signal?.throwIfAborted();
      const view = accept(await credits.status()); signal?.throwIfAborted();
      const requests = view.requests.filter(job => job.feature === 'program_copy').map(job => ({
        requestId: job.id, actorId: job.actorId, snapshotId: job.snapshotId, programName: '프로그램 문구',
        createdAt: job.createdAt, credits: job.credits, source: job.result?.source,
        status: ({ succeeded: 'completed', failed: 'failed', cancelled: 'failed', reserved: 'pending', processing: 'pending', unknown: 'unknown' })[job.state],
      }));
      const pending = credits.getPendingRequest();
      if (pending?.feature === 'program_copy' && !requests.some(row => row.requestId === pending.requestId))
        requests.push({ requestId: pending.requestId, actorId: accountId, snapshotId: pending.snapshotId,
          programName: '전송 확인 중인 문구', createdAt: null, credits: 1, status: 'unknown' });
      return { offered: view.features.program_copy?.allowed === true, adviceMemorySupported: view.adviceMemorySupported === true,
        enabled: view.trialEnabled && view.canExecute !== false && view.features.program_copy?.allowed === true && view.balance.available >= 1
          && (!view.programCopyPolicy || view.programCopyPolicy.remainingCalls > 0 && view.programCopyPolicy.remainingMicrousd > 0),
        syntheticOnly: view.syntheticOnly, programCopyPolicy: view.programCopyPolicy ?? null, trialNotice: view.trialNotice,
        balance: view.balance, requests, totals: { requestCount: requests.length,
          consumed: requests.filter(row => row.status === 'completed').length,
          returned: requests.filter(row => row.status === 'failed').length,
          unresolvedCount: requests.filter(row => ['pending', 'unknown'].includes(row.status)).length },
        notice: !view.features.program_copy?.allowed ? '현재 상품·권한에서 새 문구 제안을 사용할 수 없습니다. 이전 이용내역은 유지됩니다.'
          : view.balance.available < 1 ? '사용 가능한 크레딧이 부족합니다. 기존 제작·저장은 계속 사용할 수 있습니다.' : '',
      };
    },
    async read({ requestId, signal }) {
      signal?.throwIfAborted();
      const view = await credits.reconcile(requestId); signal?.throwIfAborted();
      return response(view, requestId);
    },
    async generate({ requestId, snapshotId, input, signal }) {
      let normalized;
      try {
        signal?.throwIfAborted();
        normalized = validateProgramCopyInput(input);
        if (await programCopySnapshot(normalized) !== snapshotId) fail('ADVICE_SNAPSHOT_MISMATCH');
        // This is price metadata, not an authorization/balance cache. Execute
        // still checks the current account, scope, price and funds on the server.
        if (credits.getTariffVersion() === undefined) accept(await credits.status());
        signal?.throwIfAborted();
      } catch (error) {
        // No execute has been sent here. An older unresolved ID, if present,
        // keeps its unknown outcome; a new request may safely be tried later.
        if (credits.getPendingRequest()?.requestId !== requestId) error.requestAccepted = false;
        throw error;
      }
      const pending = credits.getPendingRequest();
      if (pending && pending.requestId !== requestId) throw Object.assign(new Error('AI_CREDIT_ALREADY_STARTED'), { code: 'AI_CREDIT_ALREADY_STARTED', requestAccepted: false });
      const result = await credits.execute({ requestId, feature: 'program_copy', priceVersion: credits.getTariffVersion(), input: normalized, snapshotId });
      signal?.throwIfAborted();
      return response(result, requestId);
    },
    validateOutput(output, input, snapshotId) {
      // The central executor has already validated and rendered provider slots.
      // Validate its separate, strict result contract; do not render slots twice.
      if (!isProgramCopyCreditResult({ source: 'recorded', snapshotId, programCopy: output }, snapshotId)
        || output.candidates.some(row => row.evidenceIds.some(id => !input.program[id]))) fail('ADVICE_OUTPUT_INVALID');
      return output;
    },
  };
}
