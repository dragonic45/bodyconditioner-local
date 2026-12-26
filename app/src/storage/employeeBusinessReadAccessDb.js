import { assertSettlementActor } from "../domain/staffSettlement.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { businessBinding, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { dataCaseFail as fail } from "../domain/employeeDataCases.js";
import { EMPLOYEE_BUSINESS_READ_ACCESS, validateEmployeeBusinessReadAccessPage,
  validateEmployeeBusinessReadCollection } from "../domain/employeeBusinessReadAccess.js";

// Individually scoped and in memory. No raw multi-person audit is cached, and
// the request does not upload the employee's name, case text or compensation.
export async function collectEmployeeBusinessReadAccess(document, context, exchange) {
  const actor = assertSettlementActor(context), central = context.centralBusiness, binding = businessBinding(context);
  context.assertCurrent?.();
  if (!binding || central?.role !== "director" || !central.storeIds.includes(central.storeId) || typeof exchange !== "function")
    fail("설정의 중앙 관리에서 매장관리자 계정을 연결한 뒤 다시 조회해주세요. PC 자료만 모으기는 그대로 사용할 수 있습니다.", "DATA_BUSINESS_READ_LOGIN_REQUIRED");
  if (document.storeId !== actor.storeId || !document.selection.groups.includes("receipts")) fail("접수한 업무 이력의 범위를 확인해주세요.");
  const bindingKey = canonicalizeJson(binding), items = [];
  let target = null, total = null, afterHash = null, snapshotHash = null;
  do {
    context.assertCurrent?.();
    const request = { action: EMPLOYEE_BUSINESS_READ_ACCESS, storeId: central.storeId, localStoreId: actor.storeId, staffId: document.subject.id,
      fromMonth: document.selection.fromMonth, toMonth: document.selection.toMonth, afterHash, snapshotHash };
    const page = await exchange(request); context.assertCurrent?.();
    const scope = validateBusinessScope(page?.scope, context, central.storeId);
    if (scope.sourceStoreId !== actor.storeId || canonicalizeJson(businessBinding(context)) !== bindingKey)
      fail("매장 연결이 바뀌었습니다. 다시 조회해주세요.", "DATA_BUSINESS_READ_CHANGED");
    validateEmployeeBusinessReadAccessPage(page, request);
    if (target && (canonicalizeJson(target) !== canonicalizeJson(page.target) || total !== page.total))
      fail("직원 연결이나 조회 범위가 바뀌었습니다. 다시 조회해주세요.", "DATA_BUSINESS_READ_CHANGED");
    target = page.target; total = page.total; snapshotHash = page.snapshotHash;
    items.push(...page.items); afterHash = page.nextAfterHash;
    if (items.length > total || afterHash !== null && items.length >= total)
      fail("실적 조회 기록의 조회 범위를 확인할 수 없습니다.", "DATA_BUSINESS_READ_INVALID");
  } while (afterHash !== null);
  if (items.length !== total) fail("실적 조회 기록을 모두 받지 못했습니다. 다시 조회해주세요.", "DATA_BUSINESS_READ_INVALID");
  const history = { target, fromMonth: document.selection.fromMonth, toMonth: document.selection.toMonth, items, snapshotHash };
  await validateEmployeeBusinessReadCollection(history); context.assertCurrent?.();
  return { binding: structuredClone(binding), storeId: central.storeId, history };
}
