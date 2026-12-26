import { DIRECTORY_SCHEMA } from '../domain/headquartersDirectory.js';
import { validateAdviceSummaryInput, validateAdviceSummaryRow, validateAdviceSummaryView } from './approvedSummaryContract.js';

export function createAdviceSummaryClient({ api, connection, storeId, online = () => navigator.onLine !== false }) {
  const scope = { organizationId: connection.organizationId, storeId };
  let reading = null, writing = null;
  const exchange = async (action, fields = {}) => {
    if (!online()) throw Object.assign(new Error('인터넷 연결 후 확인한 요약을 전달해 주세요. 전체 기록은 이 PC에 보존됩니다.'), { code: 'ADVICE_SUMMARY_OFFLINE' });
    try { return await api.read({ connection, request: { schema: DIRECTORY_SCHEMA, ...scope, action, ...fields } }); }
    catch (error) {
      const message = {
        ADVICE_SUMMARY_INVALID: '요약과 활용 결과의 내용·길이를 확인해 주세요. 개인정보는 포함하지 않습니다.',
        ADVICE_SUMMARY_CONFLICT: '앞서 전달한 요약과 현재 내용이 다릅니다. 기존 기록을 보존했으니 전달 내역을 먼저 확인해 주세요.',
        ADVICE_SUMMARY_STORAGE_INVALID: '본사의 요약 기록을 확인하지 못했습니다. 이 PC의 원 기록은 보존됩니다.',
      }[error.code];
      if (message) error.message = message;
      throw error;
    }
  };
  return {
    list() {
      if (reading) return reading;
      const promise = exchange('directory.adviceSummaries.list').then(value => validateAdviceSummaryView(value, scope));
      reading = promise; const clear = () => { if (reading === promise) reading = null; }; promise.then(clear, clear); return promise;
    },
    publish(input, expectedRevision = 0) {
      const checked = validateAdviceSummaryInput(input), signature = JSON.stringify([checked, expectedRevision]);
      if (writing) return writing.signature === signature ? writing.promise : Promise.reject(Object.assign(new Error('앞선 요약 전달을 확인한 뒤 진행해 주세요.'), { code: 'ADVICE_SUMMARY_BUSY' }));
      const promise = exchange('directory.adviceSummaries.publish', { input: checked, expectedRevision, confirmed: true })
        .then(value => {
          const row = validateAdviceSummaryRow(value, scope);
          if (Object.keys(checked).some(key => row[key] !== checked[key]) || row.revision !== expectedRevision + 1 || row.confirmedBy !== connection.account.id)
            throw Object.assign(new Error('전달한 내용과 서버 확인 결과가 다릅니다. 원 요약을 보존했습니다.'), { code: 'ADVICE_SUMMARY_RESPONSE_INVALID' });
          return row;
        });
      writing = { signature, promise }; const clear = () => { if (writing?.promise === promise) writing = null; }; promise.then(clear, clear); return promise;
    },
  };
}
