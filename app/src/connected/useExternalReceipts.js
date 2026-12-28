import { useCallback } from "react";
import { withDesktopWorkspaceLock } from "../desktopWorkWindow.js";
import { createBusinessNativeExchange } from "../native/businessNativeClient.js";
import { loadCashLedger } from "../storage/cashLedgerDb.js";
import {
  previewCashSummary, sendCashSummary, readHeadquartersCashSummaries as readCentralCashSummaries,
} from "../storage/cashSummaryDb.js";
import { exchangeTossConnection } from "../storage/tossConnectionWorkspace.js";
import { prepareTossLiveComparisonReadContext } from "../storage/tossLiveComparisonContext.js";
import { loadTossLiveComparison, receiveTossLiveComparison } from "../storage/tossLiveComparisonDb.js";
import { loadTossLiveHistory, receiveTossLiveHistory } from "../storage/tossLiveHistoryDb.js";
import { loadTossLiveReceiptLinks, postTossLiveReceipt } from "../storage/tossLiveReceiptPosting.js";
import { loadTossReceiptInbox, receiveTossReceiptInbox, postTossReceipt } from "../storage/tossReceiptInboxDb.js";

export function useExternalReceipts({
  businessContext, businessSession, customerDataRequestContext, dbRef, pairedHubRef,
  recordCashLedger, withBusinessForeground,
}) {
  const cashSummarySession = useCallback(async actor => {
    const local = customerDataRequestContext(actor);
    const { context, exchange } = await businessSession(actor);
    local.assertCurrent();
    return { exchange, context: { ...context, ...local, centralBusiness: context.centralBusiness,
      assertCurrent() { local.assertCurrent(); context.assertCurrent(); } } };
  }, [customerDataRequestContext, businessSession]);
  const previewCashSummaryTransfer = useCallback((date, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await cashSummarySession(actor);
    return previewCashSummary(dbRef.current, date, context, exchange);
  }), [cashSummarySession, withBusinessForeground]);
  const sendCashSummaryTransfer = useCallback((prepared, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await cashSummarySession(actor), db = dbRef.current;
    return withDesktopWorkspaceLock(db.name, 'cash-summary', () => sendCashSummary(db, prepared, context, exchange));
  }), [cashSummarySession, withBusinessForeground]);
  const readHeadquartersCashSummaries = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor);
    return readCentralCashSummaries(input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const manageTossConnection = useCallback((input, actor) => withBusinessForeground(async () => {
    const { context, exchange } = await businessSession(actor);
    return exchangeTossConnection(input, context, exchange);
  }), [businessSession, withBusinessForeground]);
  const readTossReceiptInbox = useCallback(async actor => {
    const context = customerDataRequestContext(actor), db = dbRef.current;
    const [inbox, ledger] = await Promise.all([loadTossReceiptInbox(db, context), loadCashLedger(db, context)]);
    context.assertCurrent(); return { inbox, entries: ledger.entries };
  }, [customerDataRequestContext]);
  const syncTossReceiptInbox = useCallback((input, actor) => withBusinessForeground(async () => {
    const local = customerDataRequestContext(actor), db = dbRef.current;
    const { context, exchange } = await businessSession(actor);
    local.assertCurrent();
    const request = input?.refresh === true
      ? { action: 'toss.receipts.refresh', storeId: actor.storeId, from: input.from, to: input.to }
      : { action: 'toss.receipts.list', storeId: actor.storeId };
    const received = await exchange(request);
    const current = { ...context, ...local, centralBusiness: context.centralBusiness,
      assertCurrent() { local.assertCurrent(); context.assertCurrent(); } };
    current.assertCurrent();
    const inbox = await receiveTossReceiptInbox(db, received, current);
    const ledger = await loadCashLedger(db, current); return { inbox, entries: ledger.entries };
  }), [customerDataRequestContext, businessSession, withBusinessForeground]);
  const applyTossReceipt = useCallback((input, actor) => {
    const context = customerDataRequestContext(actor), db = dbRef.current;
    return withDesktopWorkspaceLock(db.name, 'toss-receipts', () => postTossReceipt(db, input, context, command => recordCashLedger(command, actor)));
  }, [customerDataRequestContext, recordCashLedger]);
  const readTossLiveComparison = useCallback(async actor => {
    const local = customerDataRequestContext(actor), business = businessContext(actor), hub = pairedHubRef.current;
    const assertCurrent = () => { local.assertCurrent(); business.assertCurrent(); };
    const context = await prepareTossLiveComparisonReadContext({ ...local, assertCurrent },
      hub.nativeAvailable && hub.platform === 'windows' ? createBusinessNativeExchange(() => pairedHubRef.current, { assertCurrent }) : null, hub.deviceId);
    const comparison = await loadTossLiveComparison(dbRef.current, context);
    context.assertCurrent(); return { comparison };
  }, [customerDataRequestContext, businessContext]);
  const syncTossLiveComparison = useCallback((input, actor) => withBusinessForeground(async () => {
    const local = customerDataRequestContext(actor), db = dbRef.current;
    const { context, exchange } = await businessSession(actor);
    local.assertCurrent();
    const request = input?.refresh === true
      ? { action: 'toss.comparison.refresh', storeId: actor.storeId, from: input.from, to: input.to }
      : { action: 'toss.comparison.list', storeId: actor.storeId };
    const received = await exchange(request);
    const current = { ...context, ...local, centralBusiness: context.centralBusiness,
      assertCurrent() { local.assertCurrent(); context.assertCurrent(); } };
    current.assertCurrent();
    return { comparison: await receiveTossLiveComparison(db, received, current) };
  }), [customerDataRequestContext, businessSession, withBusinessForeground]);
  const readTossLiveHistory = useCallback(async (input, actor) => {
    const local = customerDataRequestContext(actor), business = businessContext(actor), hub = pairedHubRef.current;
    const assertCurrent = () => { local.assertCurrent(); business.assertCurrent(); };
    const context = await prepareTossLiveComparisonReadContext({ ...local, assertCurrent },
      hub.nativeAvailable && hub.platform === 'windows' ? createBusinessNativeExchange(() => pairedHubRef.current, { assertCurrent }) : null, hub.deviceId);
    const history = await loadTossLiveHistory(dbRef.current, context, input);
    const { links } = await loadTossLiveReceiptLinks(dbRef.current, context);
    context.assertCurrent(); return { history, links };
  }, [customerDataRequestContext, businessContext]);
  const syncTossLiveHistory = useCallback((input, actor) => withBusinessForeground(async () => {
    const local = customerDataRequestContext(actor), db = dbRef.current;
    const { context, exchange } = await businessSession(actor);
    local.assertCurrent();
    const request = input?.sync === true ? { action: 'toss.comparison.sync', storeId: actor.storeId }
      : { action: 'toss.comparison.history', storeId: actor.storeId, offset: input?.offset ?? 0, limit: input?.limit ?? 100,
        ...(Number.isSafeInteger(input?.expectedVersion) ? { expectedVersion: input.expectedVersion } : {}) };
    const received = await exchange(request);
    const current = { ...context, ...local, centralBusiness: context.centralBusiness,
      assertCurrent() { local.assertCurrent(); context.assertCurrent(); } };
    current.assertCurrent();
    const history = await receiveTossLiveHistory(db, received, current);
    const { links } = await loadTossLiveReceiptLinks(db, current);
    current.assertCurrent(); return { history, links };
  }), [customerDataRequestContext, businessSession, withBusinessForeground]);
  const applyTossLiveReceipt = useCallback(async (input, actor) => {
    const local = customerDataRequestContext(actor), business = businessContext(actor), hub = pairedHubRef.current, db = dbRef.current;
    const assertCurrent = () => { local.assertCurrent(); business.assertCurrent(); };
    const context = await prepareTossLiveComparisonReadContext({ ...local, assertCurrent },
      hub.nativeAvailable && hub.platform === 'windows' ? createBusinessNativeExchange(() => pairedHubRef.current, { assertCurrent }) : null, hub.deviceId);
    return withDesktopWorkspaceLock(db.name, 'toss-live-receipt', async () => {
      const result = await postTossLiveReceipt(db, input, context, command => recordCashLedger(command, actor));
      const { links } = await loadTossLiveReceiptLinks(db, context);
      context.assertCurrent(); return { ...result, links };
    });
  }, [customerDataRequestContext, businessContext, recordCashLedger]);

  return {
    previewCashSummaryTransfer,
    sendCashSummaryTransfer,
    readHeadquartersCashSummaries,
    manageTossConnection,
    readTossReceiptInbox,
    syncTossReceiptInbox,
    applyTossReceipt,
    readTossLiveComparison,
    syncTossLiveComparison,
    readTossLiveHistory,
    syncTossLiveHistory,
    applyTossLiveReceipt,
  };
}
