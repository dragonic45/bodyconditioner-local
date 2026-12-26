import { DIRECTORY_SCHEMA } from '../domain/headquartersDirectory.js';
import { validateProgramCopyView } from '../domain/programCopyUsage.js';

// Uses the current protected PC directory connection. No key, offline spending
// queue or new central login. History/results live on the central repository.
export function createDirectoryProgramCopyClient({ api, connection, online = () => navigator.onLine !== false }) {
  const accountId = connection.account.id, organizationId = connection.organizationId;
  const reads = new Map();
  let generation = null, legacyList = false;
  const exchange = async (action, fields = {}, signal) => {
    if (!online()) throw Object.assign(new Error('HQ_PROGRAM_COPY_ONLINE_REQUIRED'), { code: 'HQ_PROGRAM_COPY_ONLINE_REQUIRED' });
    signal?.throwIfAborted();
    const request = { schema: DIRECTORY_SCHEMA, organizationId, action, ...fields };
    const wantsMemory = action === 'directory.programCopy.list' && !legacyList;
    let view;
    try { view = await api.read({ connection, request: { ...request, ...(wantsMemory ? { adviceMemoryVersion: 1 } : {}) } }); }
    catch (error) {
      // Read-only capability negotiation. Never resend a generation request.
      if (!wantsMemory || error.code !== 'HQ_DIRECTORY_REQUEST_INVALID') throw error;
      signal?.throwIfAborted(); legacyList = true;
      view = await api.read({ connection, request });
    }
    signal?.throwIfAborted();
    return validateProgramCopyView(view, { organizationId, accountId, action, requestId: fields.requestId, input: fields.input });
  };
  const response = view => ({ requestId: view.job.requestId, snapshotId: view.job.snapshotId,
    status: view.job.status, source: view.job.source, code: view.job.code, output: view.output });
  const sharedRead = async (action, fields, signal) => {
    signal?.throwIfAborted();
    const key = JSON.stringify([action, fields]);
    let promise = reads.get(key);
    if (!promise) {
      promise = exchange(action, fields);
      reads.set(key, promise);
      const clear = () => { if (reads.get(key) === promise) reads.delete(key); };
      promise.then(clear, clear);
    }
    const view = await promise;
    signal?.throwIfAborted();
    return view;
  };
  return {
    accountId,
    notice: '본사 자체 사용으로 기록하며 매장 크레딧은 차감하지 않습니다. 현재 이용 범위는 서버 안내를 확인해주세요.',
    list: ({ signal } = {}) => sharedRead('directory.programCopy.list', {}, signal),
    read: async ({ requestId, signal }) => {
      signal?.throwIfAborted();
      const value = generation?.requestId === requestId ? await generation.promise
        : response(await sharedRead('directory.programCopy.get', { requestId }, signal));
      signal?.throwIfAborted();
      return value;
    },
    async generate({ requestId, snapshotId, input, signal }) {
      signal?.throwIfAborted();
      const signature = JSON.stringify([requestId, snapshotId, input]);
      if (generation && generation.signature !== signature) throw Object.assign(new Error('HQ_PROGRAM_COPY_PENDING'), {
        code: 'HQ_PROGRAM_COPY_PENDING', requestAccepted: false,
      });
      if (!generation) {
        const promise = exchange('directory.programCopy.execute', { requestId, snapshotId, input }).then(response);
        generation = { requestId, signature, promise };
        const clear = () => { if (generation?.promise === promise) generation = null; };
        promise.then(clear, clear);
      }
      try { const value = await generation.promise; signal?.throwIfAborted(); return value; }
      catch (error) {
        // These rejections happen before a new job is accepted. Timeout,
        // cancellation and generic auth/transport errors stay unresolved.
        if (['HQ_PROGRAM_COPY_DISABLED', 'HQ_PROGRAM_COPY_BUDGET_EXCEEDED', 'HQ_PROGRAM_COPY_SYNTHETIC_REQUIRED',
          'ADVICE_PROGRAM_PRIVACY_REQUIRED', 'ADVICE_BUDGET_EXCEEDED', 'ADVICE_REFERENCE_INVALID', 'ADVICE_REFERENCE_PRIVACY_REQUIRED'].includes(error.code))
          error.requestAccepted = false;
        throw error;
      }
    },
  };
}
