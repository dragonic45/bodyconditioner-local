/** Keep one unresolved request per operation/payload. A timeout can be retried
 * without preparing another document or running a financial command. */
export function createCustomerPortalClient({ client, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 24 }) {
  const pending = new Map();
  return Object.freeze({
    async run(operation, payload = {}) {
      const key = JSON.stringify([operation, payload]);
      let requestId = pending.get(key);
      if (!requestId) { requestId = crypto.randomUUID(); pending.set(key, requestId); }
      const forget = () => { if (pending.get(key) === requestId) pending.delete(key); };
      const verified = response => {
        if (response?.requestId !== requestId || !['queued','processing','complete','failed'].includes(response.state)) {
          throw Object.assign(new Error('같은 고객 작업의 결과를 확인하지 못했습니다. 같은 버튼으로 다시 확인해 주세요.'), { code: 'CUSTOMER_PORTAL_INVALID_RESPONSE' });
        }
        return response;
      };
      try {
        const started=verified(await client.portalRequest({ requestId, operation, payload }));
        if(started.state==='complete') {
          if(!started.result||typeof started.result!=='object'||Array.isArray(started.result))throw Object.assign(new Error('고객 작업의 완료 내용을 다시 확인해 주세요.'),{code:'CUSTOMER_PORTAL_INVALID_RESPONSE'});
          forget();return started.result;
        }
        for (let attempt = 0; attempt < attempts; attempt++) {
          const response = verified(await client.portalStatus(requestId));
          if (response.state === 'complete') {
            if (!response.result || typeof response.result !== 'object' || Array.isArray(response.result)) throw Object.assign(new Error('고객 작업의 완료 내용을 다시 확인해 주세요.'), { code: 'CUSTOMER_PORTAL_INVALID_RESPONSE' });
            forget(); return response.result;
          }
          if (response.state === 'failed') { forget(); throw Object.assign(new Error(response.error?.message || '매장 PC의 연결을 확인해 주세요.'), { code: response.error?.code }); }
          await sleep(500);
        }
        throw Object.assign(new Error('매장 PC의 응답을 기다리고 있습니다. 같은 버튼으로 결과를 다시 확인해 주세요.'), { code: 'CUSTOMER_PORTAL_WAITING' });
      } catch (error) {
        // Definite server rejections have no outstanding request; network and
        // unknown responses keep the request ID for safe reconciliation.
        if (['CUSTOMER_PORTAL_AUTH_CHANGED','CUSTOMER_PORTAL_PC_ACCOUNT_CHANGED','CUSTOMER_PORTAL_REQUEST_NOT_FOUND','CUSTOMER_TERMINAL_CHANGED','CUSTOMER_TERMINAL_NOT_ASSIGNED','CUSTOMER_TERMINAL_FORBIDDEN'].includes(error.code)) forget();
        throw error;
      }
    },
  });
}
