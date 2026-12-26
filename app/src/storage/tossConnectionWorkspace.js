import { validateTossConnectionSettings } from '../domain/tossConnectionSettings.js';
import { validateBusinessScope } from '../domain/headquartersBusinessScope.js';

const actions = new Set(['status', 'start', 'verify', 'cancel', 'stop']);
const fail = () => { throw Object.assign(new Error('현재 계정의 매장 연결 범위를 확인해 주세요.'), { code: 'TOSS_CONNECTION_FORBIDDEN' }); };

// Fix the target to the authenticated central manager's store. A local display
// name, a supplied merchant ID, or another store's old UI cannot select it.
export async function exchangeTossConnection(input, context, exchange) {
  context.assertCurrent?.();
  const central = context.centralBusiness;
  if (!central?.binding || !['director', 'hq'].includes(central.role) || !actions.has(input?.action)
    || central.role === 'hq' && input.action !== 'status') fail();
  const storeId = central.role === 'hq' ? input.storeId : central.storeId;
  if (!storeId || !central.storeIds.includes(storeId) || central.role === 'director' && input.storeId !== undefined && input.storeId !== storeId) fail();
  const result = await exchange({ ...input, action: `toss.connection.${input.action}`, storeId });
  context.assertCurrent?.();
  validateBusinessScope(result?.scope, context, storeId);
  return validateTossConnectionSettings(result, { storeId,
    ...(central.role === 'director' ? { sourceStoreId: context.actor.storeId } : {}) });
}
