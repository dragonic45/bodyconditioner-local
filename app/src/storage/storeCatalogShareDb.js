import { isStoreManagerActor, isHeadquartersActor } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { projectStoreCatalog, validateCatalogShare, catalogHash, catalogDifference } from "../domain/storeCatalogShare.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { businessBinding, businessCacheId, businessOwnership, businessOwnStore, businessRowVisible,
  requireBusinessBinding, requireBusinessRow, validateBusinessOrigin } from "../domain/headquartersBusinessScope.js";

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const sources = [S.programs, S.programBundles, S.localAppointmentSettings];
const cacheId = (storeId, sourceStoreId) => `hq-catalog:${JSON.stringify([storeId, sourceStoreId])}`;
async function run(db, context, mode, names, work) {
  const actor = assertBusinessActor(context);
  const tx = db.transaction([...new Set([S.businessOperations, ...names])], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx, actor); context.assertCurrent?.(); await done; return result; }
  catch (e) { try { tx.abort(); } catch {} await done.catch(() => {}); throw e; }
}
function director(context) {
  const actor = assertBusinessActor(context);
  if (!isStoreManagerActor(actor)) fail("HQ_STORE_CONFIRMATION_REQUIRED", "매장 실장·원장이 공유할 설정을 확인해주세요.");
  return actor;
}
async function project(tx, storeId) {
  const [programs, bundles, booking] = await Promise.all([
    requestToPromise(tx.objectStore(S.programs).getAll()), requestToPromise(tx.objectStore(S.programBundles).getAll()),
    requestToPromise(tx.objectStore(S.localAppointmentSettings).get(storeId)),
  ]);
  return projectStoreCatalog({ storeId, programs, bundles, booking });
}
export async function receiveStoreCatalog(db, sourceStoreId, context, exchange) {
  const actor = assertBusinessActor(context);
  if (context.centralBusiness?.role === "director" && sourceStoreId === actor.storeId) sourceStoreId = businessOwnStore(context);
  if (!isHeadquartersActor(actor) && sourceStoreId !== businessOwnStore(context)) fail("HQ_FORBIDDEN", "현재 매장 설정만 확인할 수 있습니다.");
  const result = await exchange({ action: "catalog.latest", storeId: sourceStoreId }); context.assertCurrent?.();
  if (!Object.hasOwn(result ?? {}, "current")) fail("HQ_CATALOG_RESPONSE_INVALID", "공유 설정 응답을 확인해주세요.");
  const current = result.current;
  if (current) {
    validateCatalogShare(current.share);
    if (context.centralBusiness) validateBusinessOrigin(current.origin, context, sourceStoreId, current.share.storeId, current.hash);
    if ((!context.centralBusiness && current.share.storeId !== sourceStoreId) || current.hash !== await catalogHash(current.share) || !Number.isFinite(Date.parse(current.receivedAt))) fail("HQ_CATALOG_RESPONSE_INVALID", "공유 설정 원문이 일치하지 않습니다.");
  } else if (current !== null) fail("HQ_CATALOG_RESPONSE_INVALID", "공유 설정 응답을 확인해주세요.");
  return run(db, context, "readwrite", [], async tx => {
    const store = tx.objectStore(S.businessOperations), id = businessBinding(context) ? businessCacheId("hq-catalog", context, sourceStoreId)
      : cacheId(actor.storeId, sourceStoreId), old = await requestToPromise(store.get(id));
    if (old && (!current || old.share.revision > current.share.revision || old.share.revision === current.share.revision && old.hash !== current.hash)) fail("HQ_CATALOG_RESPONSE_INVALID", "받은 설정이 이전 사본보다 오래되거나 다릅니다. 연결 대상을 확인해주세요.");
    if (!current) return null;
    const row = { ...current, id, kind: "remote-catalog", storeId: actor.storeId, sourceStoreId, ...businessOwnership(context) };
    store.put(row); return row;
  });
}
export async function prepareStoreCatalogShare(db, context, exchange) {
  const actor = director(context), status = await exchange({ action: "status", storeId: actor.storeId }); context.assertCurrent?.();
  if (!status.configured || !status.catalogSharing || !/^[0-9a-f]{64}$/.test(status.destinationId ?? "")) fail("HQ_CATALOG_CONNECTION_REQUIRED", "승인된 본사 연결을 먼저 설정해주세요.");
  const previous = await receiveStoreCatalog(db, actor.storeId, context, exchange);
  const snapshot = await run(db, context, "readonly", sources, tx => project(tx, actor.storeId));
  return { id: createUuidV4(), snapshot, destinationId: status.destinationId, businessBinding: businessBinding(context), previousShareId: previous?.share.id ?? null,
    revision: (previous?.share.revision ?? 0) + 1, difference: catalogDifference(previous?.share.snapshot, snapshot) };
}
export async function confirmStoreCatalogShare(db, input, context, exchange) {
  const actor = director(context);
  requireBusinessBinding(input.businessBinding, context);
  if (context.centralBusiness && context.centralBusiness.role !== "director") fail("HQ_STORE_CONFIRMATION_REQUIRED", "해당 매장 계정으로 확인해주세요.");
  if (input.confirmed !== true) fail("HQ_CATALOG_CONFIRM_REQUIRED", "보낼 프로그램·설정과 제외 항목을 확인해주세요.");
  const status = await exchange({ action: "status", storeId: actor.storeId }); context.assertCurrent?.();
  if (!status.configured || input.destinationId !== status.destinationId) fail("HQ_DESTINATION_CHANGED", "본사 연결 대상이 바뀌었습니다. 공유 내용을 다시 확인해주세요.");
  return run(db, context, "readwrite", sources, async tx => {
    const snapshot = await project(tx, actor.storeId), store = tx.objectStore(S.businessOperations);
    if (canonicalizeJson(snapshot) !== canonicalizeJson(input.snapshot)) fail("HQ_CATALOG_SOURCE_CHANGED", "미리보기 이후 매장 설정이 바뀌었습니다. 다시 확인한 뒤 공유해주세요.");
    const share = validateCatalogShare({ schema: "BC-STORE-CATALOG-SHARE-1", id: input.id, storeId: actor.storeId, revision: input.revision,
      previousShareId: input.previousShareId, confirmedBy: actor.id, confirmedAt: new Date().toISOString(), destinationId: input.destinationId, snapshot });
    const id = `catalog-share:${share.id}`, old = await requestToPromise(store.get(id));
    if (old) {
      requireBusinessRow(old, context);
      if (old.share.confirmedBy !== actor.id || canonicalizeJson({ ...old.share, confirmedAt: share.confirmedAt }) !== canonicalizeJson(share)) fail("HQ_ID_REUSED", "다른 설정의 공유 요청입니다. 미리보기를 다시 열어주세요.");
      return old;
    }
    const all = await requestToPromise(store.index("storeId").getAll(actor.storeId));
    if (all.some(row => row.kind === "catalog-share" && row.state === "pending" && businessRowVisible(row, context))) fail("HQ_CATALOG_PENDING", "이미 확정한 설정이 전달 대기 중입니다. 먼저 해당 요청을 전달해주세요.");
    const row = { id, kind: "catalog-share", storeId: actor.storeId, share, state: "pending", ...businessOwnership(context) };
    context.assertCurrent?.(); store.add(row); return row;
  });
}
export async function syncStoreCatalogShares(db, context, exchange, status) {
  const actor = assertBusinessActor(context);
  if (!isStoreManagerActor(actor) || !status.configured || !status.catalogSharing) return;
  const rows = await run(db, context, "readonly", [], tx => requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId)));
  for (const row of rows.filter(r => r.kind === "catalog-share" && r.state === "pending" && r.share.confirmedBy === actor.id && businessRowVisible(r, context))) {
    const update = patch => run(db, context, "readwrite", [], async tx => {
      const store = tx.objectStore(S.businessOperations), old = await requestToPromise(store.get(row.id));
      if (old?.state === "pending") store.put({ ...old, ...patch });
    });
    try {
      validateCatalogShare(row.share);
      if (row.share.destinationId !== status.destinationId) fail("HQ_DESTINATION_CHANGED", "공유를 승인한 본사 연결과 다릅니다.");
      const receipt = await exchange({ action: "catalog.share", storeId: actor.storeId, share: row.share }); context.assertCurrent?.();
      if (receipt?.acknowledged !== true || receipt.id !== row.share.id || receipt.revision !== row.share.revision
        || receipt.hash !== await catalogHash(row.share) || !Number.isFinite(Date.parse(receipt.receivedAt))) fail("HQ_CATALOG_RECEIPT_INVALID", "공유 설정의 수신 확인이 일치하지 않습니다.");
      await update({ state: "acknowledged", receipt });
    } catch (error) {
      // Authoritative stale/destination errors never silently rebase an approval.
      // Other failures retain the same immutable request for exact-ID retry.
      if (["HQ_CATALOG_STALE", "HQ_DESTINATION_CHANGED"].includes(error.code)) await update({ state: "held", code: error.code });
      throw error;
    }
  }
}
