import { useCallback } from "react";
import {
  listStoreCatalogCopies, requestStoreCatalogCopy, previewStoreCatalogRestore,
  applyStoreCatalogRestore,
} from "../storage/storeCatalogRestoreDb.js";
import {
  prepareStoreCatalogShare, confirmStoreCatalogShare, syncStoreCatalogShares, receiveStoreCatalog,
} from "../storage/storeCatalogShareDb.js";

export function useCatalogExchange({
  businessSession, cloudConnectionRef, dbRef, pairedHubRef, refresh, scheduleProgramSync,
  syncAppointments,
}) {
  const previewCatalogShare = useCallback(async actor => {
    const { context, exchange } = await businessSession(actor); return prepareStoreCatalogShare(dbRef.current, context, exchange);
  }, [businessSession]);
  const listCatalogCopies = useCallback(async (beforeRevision, actor) => {
    const { context, exchange } = await businessSession(actor); return listStoreCatalogCopies(context, exchange, beforeRevision);
  }, [businessSession]);
  const requestCatalogCopy = useCallback(async (input, actor) => {
    const { context, exchange } = await businessSession(actor); return requestStoreCatalogCopy(dbRef.current, input, context, exchange);
  }, [businessSession]);
  const previewCatalogRestore = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    return previewStoreCatalogRestore(dbRef.current, input, {
      ...context, newProgramSynthetic: pairedHubRef.current.nativeAvailable && !cloudConnectionRef.current.available,
    });
  }, [businessSession]);
  const applyCatalogRestore = useCallback(async (input, actor) => {
    const { context } = await businessSession(actor);
    const result = await applyStoreCatalogRestore(dbRef.current, input, context);
    await refresh(); scheduleProgramSync(actor); void syncAppointments(actor);
    window.dispatchEvent(new Event("bc-business-updated")); window.dispatchEvent(new Event("bc-appointments-updated"));
    return result;
  }, [businessSession, refresh, scheduleProgramSync, syncAppointments]);
  const confirmCatalogShare = useCallback(async (input, actor) => {
    const db = dbRef.current, { context, exchange } = await businessSession(actor);
    const result = await confirmStoreCatalogShare(db, input, context, exchange);
    try {
      await syncStoreCatalogShares(db, context, exchange, await exchange({ action: "status", storeId: actor.storeId }));
      await receiveStoreCatalog(db, actor.storeId, context, exchange);
    }
    catch { /* Approved local original is retained; UI shows pending/held until exact receipt. */ }
    window.dispatchEvent(new Event("bc-business-updated")); return result;
  }, [businessSession]);

  return {
    previewCatalogShare,
    listCatalogCopies,
    requestCatalogCopy,
    previewCatalogRestore,
    applyCatalogRestore,
    confirmCatalogShare,
  };
}
