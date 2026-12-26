import { assertBusinessActor } from "../domain/businessOperations.js";
import { DIRECTORY_SCHEMA, directoryId } from "../domain/headquartersDirectory.js";
import { directoryBinding } from "./headquartersDirectoryDb.js";
import { validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { isMasterStoreActor, directoryWorkRole, directoryWorkStoreId } from "../domain/masterStoreAccess.js";
import { validateDailyCloseBatch } from "./protectedDailyCloseRead.js";

const error = (code = "HQ_DIRECTORY_LOGIN_REQUIRED") => Object.assign(new Error("본사 계정의 연결을 먼저 확인해주세요. 매장 로컬 업무는 계속 사용할 수 있습니다."), { code });

// One operation captures one central account/destination. Every request still
// revalidates it in native code; a failed central login never falls back to RPC.
export async function prepareBusinessSession(context, rawExchange, { readOnly = false, resumeConnection = null } = {}) {
  const actor = assertBusinessActor(context);
  const unavailable = code => ({ context: { ...context, centralBusiness: { binding: null, storeIds: [] } },
    status: { configured: false, central: true, code }, exchange: async () => { throw error(code); } });
  let status;
  try { status = await rawExchange({ action: "status", storeId: actor.storeId }); context.assertCurrent?.(); }
  catch (e) { context.assertCurrent?.(); if (readOnly) return unavailable(e.code ?? "HQ_CONNECTION_FAILED"); throw e; }
  if (!status.directoryBusiness) return { context, exchange: rawExchange, status };
  try {
    let connection = await rawExchange({ action: "directory.connection.status", storeId: actor.storeId, includeStores: true }); context.assertCurrent?.();
    if (!connection?.authenticated && connection?.protectedLoginExpired === true && !isMasterStoreActor(actor)
      && typeof resumeConnection === "function") {
      // Separate native calls retain the existing protected-login timeout and
      // the business timeout. No business request has been dispatched yet.
      await resumeConnection(); context.assertCurrent?.();
      connection = await rawExchange({ action: "directory.connection.status", storeId: actor.storeId, includeStores: true }); context.assertCurrent?.();
    }
    if (!connection?.authenticated) { if (readOnly) return unavailable(connection?.code); throw error(connection?.code); }
    const master = isMasterStoreActor(actor), access = connection.access, localMaster = actor.masterStoreContext;
    if (master) {
      if (directoryWorkRole(connection) !== "director" || access?.kind !== "master_store"
        || connection.account.id !== actor.id || connection.organizationId !== localMaster.organizationId
        || access.actingStoreId !== localMaster.centralStoreId || access.pcId !== localMaster.pcId
        || access.designationRevision !== localMaster.designationRevision || access.pinVersion !== localMaster.pinVersion
        || access.centralSessionId !== localMaster.centralSessionId) throw error("HQ_BUSINESS_SCOPE_CHANGED");
    } else if (access?.kind === "master_store") throw error("HQ_BUSINESS_SCOPE_CHANGED");
    const binding = directoryBinding(connection), stores = [], ids = new Set();
    let afterId = null, directoryRevision = connection.directoryRevision;
    // Reuse only the first page returned with THIS fresh authority response.
    // Later pages and later operations still perform their own current reads.
    let firstPage = Object.hasOwn(connection, "firstStorePage");
    do {
      const page = firstPage ? connection.firstStorePage : await rawExchange({ action: "directory.request", storeId: actor.storeId, expectedDirectory: binding,
        request: { schema: DIRECTORY_SCHEMA, action: "directory.stores", organizationId: binding.organizationId, afterId, directoryRevision } });
      firstPage = false;
      context.assertCurrent?.();
      if (!Array.isArray(page?.items) || page.items.length > 50 || page.directoryRevision !== directoryRevision
        || !(page.nextAfterId === null || directoryId(page.nextAfterId))) throw error("HQ_BUSINESS_RESPONSE_INVALID");
      for (const store of page.items) {
        if (!directoryId(store.id) || ids.has(store.id) || store.organizationId !== binding.organizationId) throw error("HQ_BUSINESS_RESPONSE_INVALID");
        if (master && store.id !== localMaster.centralStoreId) throw error("HQ_BUSINESS_SCOPE_CHANGED");
        ids.add(store.id); if (store.state === "active") stores.push({ id: store.id, name: store.displayName });
      }
      if (page.nextAfterId !== null && (!page.items.length || page.items.at(-1).id !== page.nextAfterId || page.nextAfterId === afterId)) throw error("HQ_BUSINESS_RESPONSE_INVALID");
      afterId = page.nextAfterId;
    } while (afterId !== null);
    const central = { binding, role: directoryWorkRole(connection), storeId: directoryWorkStoreId(connection), storeIds: stores.map(s => s.id), stores,
      ...(master ? { actualRole: connection.account.role, masterStoreContext: structuredClone(localMaster) } : {}) };
    const scoped = { ...context, centralBusiness: central };
    const currentStatus = { configured: true, central: true, directoryBusiness: true, destinationId: binding.destinationId,
      storeIds: central.storeIds, stores, catalogSharing: true, dailyCloseCustody: !!status.dailyCloseCustody,
      dailyCloseTarget: status.dailyCloseTarget ?? null, dailyCloseTargetCode: status.dailyCloseTargetCode ?? null,
      centralRole: central.role, businessBinding: binding };
    const exchange = async request => {
      context.assertCurrent?.();
      if (request.action === "status") return currentStatus;
      if (request.action.startsWith("close.custody.")) {
        if (request.storeId !== actor.storeId) throw error("HQ_FORBIDDEN");
        const result = await rawExchange(request); context.assertCurrent?.(); return result;
      }
      const storeId = request.storeId === actor.storeId && central.role === "director" ? central.storeId : request.storeId;
      if (!central.storeIds.includes(storeId)) throw error("HQ_FORBIDDEN");
      const batch = request.action === "closes.list" && Object.hasOwn(request, "storeIds");
      if (batch && (central.role !== "hq" || !Array.isArray(request.storeIds) || !request.storeIds.length || request.storeIds.length > 3
        || new Set(request.storeIds).size !== request.storeIds.length || request.storeIds[0] !== storeId
        || request.storeIds.some(id => !central.storeIds.includes(id)))) throw error("HQ_FORBIDDEN");
      const result = await rawExchange({ action: "directory.business", storeId: actor.storeId, expectedDirectory: binding, request: { ...request, storeId } });
      context.assertCurrent?.();
      if (batch) validateDailyCloseBatch(result, request.storeIds, scoped);
      else validateBusinessScope(result?.scope, scoped, storeId);
      return result;
    };
    return { context: scoped, exchange, status: currentStatus };
  } catch (e) { context.assertCurrent?.(); if (readOnly) return unavailable(e.code ?? "HQ_CONNECTION_FAILED"); throw e; }
}
