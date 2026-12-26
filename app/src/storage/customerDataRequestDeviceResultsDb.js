import { customerGeneralInformationTargetField, hasCustomerGeneralInformationField, hasCustomerGeneralInformationValue } from "../domain/customerDataRequestGeneralInformation.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { customerDeviceArea, makeCustomerDeviceResult, validCustomerDeviceResult } from "../domain/customerDataRequestDeviceResults.js";
import { summarizeCustomerDataRequestPcAreas } from "../domain/customerDataRequestAreaSummary.js";
import { redactCustomerDataRequestRecord } from "../domain/customerDataRequestCleanup.js";
import { requestToPromise as req, transactionDone } from "./clinicDb.js";
import { loadCustomerDataRequestWriteGuards, customerDataRequestEditComparisonProjection } from "./customerDataRequestWriteGuard.js";

const META = "customer-device-result:";
const key = t => canonicalizeJson([t.storeName, t.recordId, t.field ?? null, t.hash]);
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const fail = () => { throw Object.assign(new Error("기기 처리 결과를 확인하는 중 연결 또는 요청이 바뀌었습니다."), { code: "CUSTOMER_DEVICE_RESULT_INVALID" }); };
const bound = (value, request, context) => value && value.realmId === context.realmId && value.deviceId === context.deviceId
  && ["requestId", "customerId", "storeId", "targetHash", "requestHash"].every(k => value[k] === request[k]);

function cleanedRecord(record, target, guards, request, { earlierCopy = false } = {}) {
  if (!record) return true;
  if ((record.storeId && record.storeId !== request.storeId)
    || (record.customerId && record.customerId !== request.customerId)
    || (target.storeName === S.customers && record.id !== request.customerId)) return false;
  if (target.field) return customerGeneralInformationTargetField(target.storeName, target.field)
    ? !hasCustomerGeneralInformationValue(target.storeName, record, target.field) : record[target.field] == null;
  if (customerDataRequestEditComparisonProjection(record, guards,
    { storeName: target.storeName, customerId: request.customerId, storeId: request.storeId })) return true;
  const marker = record.dataRequestRedaction;
  const proof = guards.find(g => key(g) === key(target) && g.requestId === request.requestId && g.targetHash === request.targetHash);
  const matches = value => value && value.requestId === request.requestId && value.targetHash === request.targetHash
    && value.originalHash === target.hash && value.recordId === target.recordId && value.storeName === target.storeName && value.field === null;
  const expectedRevision = proof ? proof.revision + 1 : null;
  // Historical envelopes can contain an older, already erased version. Only
  // copy inspection accepts it; current records retain the exact revision rule.
  const olderErasedCopy = earlierCopy && Number.isSafeInteger(record.revision)
    && record.revision > 0 && record.revision < expectedRevision;
  if (!proof || !matches(marker) || (record.revision !== expectedRevision && !olderErasedCopy)
    || record.dataRequestRedacted !== true) return false;
  if (record.dataRequestLocalCleanup && !matches(record.dataRequestLocalCleanup)) return false;
  const candidate = structuredClone(record); delete candidate.dataRequestLocalCleanup;
  const exact = redactCustomerDataRequestRecord({ ...candidate, revision: record.revision - 1 }, target, {
    requestId: request.requestId, targetHash: request.targetHash, originalHash: target.hash,
    processedAt: marker.processedAt, actorId: marker.actorId, deviceId: marker.deviceId });
  exact.updatedAt = candidate.updatedAt;
  return same(candidate, exact);
}

/** Inspect the existing copies without altering them. In particular, a newer
 * draft or unconfirmed envelope is pending even if a previous pass succeeded. */
function inspectCopy(row, request, guards) {
  let found = false, pending = false;
  function visit(node, storeName = null, recordId = null) {
    if (Array.isArray(node)) { node.forEach(value => visit(value, storeName, recordId)); return; }
    if (!node || typeof node !== "object") return;
    if (node.storeId && node.storeId !== request.storeId) return;
    if (node.customerId && node.customerId !== request.customerId) return;
    const store = node.storeName ?? node.collectionName ?? (node.recordKind === "careRecord" ? S.careRecords : node.recordKind === "chartSession" ? S.chartSessions : storeName);
    const id = node.recordKind && node.recordId ? node.recordId : node.id ?? recordId;
    for (const target of request.targets) {
      if (target.storeName !== store || target.recordId !== id) continue;
      // Descriptors and receipts contain IDs, but no selected body fields.
      if (target.field ? (customerGeneralInformationTargetField(target.storeName, target.field)
        ? !hasCustomerGeneralInformationField(target.storeName, node, target.field) : !Object.hasOwn(node, target.field)) : !Object.hasOwn(node, "revision") && !Object.hasOwn(node, "baseRevision")) continue;
      found = true;
      if (!cleanedRecord(node, target, guards, request, { earlierCopy: true })) pending = true;
    }
    for (const [field, value] of Object.entries(node)) {
      if (["dataRequestRedaction", "dataRequestRedactions", "dataRequestLocalCleanup", "targets", "processedTargets", "pendingTargets", "pcHubReceipt"].includes(field)) continue;
      if (["requestFingerprint", "operationFingerprint", "original", "currentPayloadCanonical", "comparisonSignature"].includes(field) && typeof value === "string" && /^[\[{]/.test(value)) {
        try { visit(JSON.parse(value), store, id); } catch { found = true; pending = true; }
      } else visit(value, field === "customer" || (field === "candidates" && row.kind === "customer-basic-request")
        ? S.customers : Object.values(S).includes(field) ? field : store, id);
    }
  }
  if (String(row.id ?? "").startsWith("customer-phone:") && row.customerId === request.customerId
    && request.targets.some(target => target.storeName === S.customers && target.field === "phone")) {
    found = true; pending = true;
  }
  visit(row, row.storeName, row.recordId);
  return { found, pending };
}

/** The report is written in the same transaction as this fresh inspection of
 * already committed cleanup receipts and current records/copies. */
export async function collectCustomerDeviceResults(db, context, { bindingHash, requestId = null } = {}) {
  if (!/^sha256:[A-Za-z0-9_-]{43}$/.test(bindingHash ?? "")) return [];
  const tables = [S.customerDataRequests, S.syncMeta, S.syncState, S.syncOutbox, S.syncOperations, S.syncConflicts,
    S.customers, S.visits, S.intakes, S.careRecords, S.chartSessions, S.careEpisodes, S.returnCheckIns, S.sharedNotes,
    S.salesProposals, S.salesLedgerEntries, S.benefitLedgerEntries, S.bundlePurchases].filter(name => db.objectStoreNames.contains(name));
  const tx = db.transaction([...new Set(tables)], "readwrite"), done = transactionDone(tx); done.catch(() => undefined);
  try {
    context.assertCurrent?.();
    if (context.expectedSyncProfile && tables.includes(S.syncState)) {
      const profiles = await req(tx.objectStore(S.syncState).getAll());
      if (!profiles.some(profile => ["realmId", "deviceId", "transport", "recoveryRegistrationId", "profileChangedAt"].every(k =>
        context.expectedSyncProfile[k] == null || profile[k] === context.expectedSyncProfile[k]))) fail();
    }
    const meta = tx.objectStore(S.syncMeta), allMeta = await req(meta.getAll());
    const requests = await req(tx.objectStore(S.customerDataRequests).getAll());
    const copies = (await Promise.all([S.syncOutbox, S.syncOperations, S.syncConflicts].filter(name => tables.includes(name))
      .map(name => req(tx.objectStore(name).getAll())))).flat();
    copies.push(...allMeta.filter(row => !String(row.kind ?? "").startsWith("customer-data-request-") && !String(row.id).startsWith(META)));
    const reports = [];
    for (const request of requests) {
      if (request.deletedAt || request.storeId !== context.storeId || (requestId && request.requestId !== requestId)) continue;
      const local = allMeta.find(row => row.kind === "customer-data-request-local-cleanup" && bound(row, request, context));
      const receipt = local?.summary?.pcHubReceipt;
      if (!local || !receipt || receipt.requestId !== request.requestId || receipt.targetHash !== request.targetHash) continue;
      const sales = allMeta.find(row => row.kind === "customer-data-request-sales-cleanup" && bound(row, request, context));
      const checkedBenefit = allMeta.find(row => row.kind === "customer-data-request-benefit-cleanup" && bound(row, request, context))?.summary;
      const coverage = summarizeCustomerDataRequestPcAreas(request, local.summary, checkedBenefit, sales?.summary);
      const processed = new Set(coverage.processedTargets.map(key));
      const guards = await loadCustomerDataRequestWriteGuards(tx, { customerId: request.customerId, storeId: request.storeId, comparisonRealmId: context.realmId });
      let completed = 0;
      for (const target of request.targets) {
        if (!processed.has(key(target)) || !tables.includes(target.storeName)) continue;
        const current = await req(tx.objectStore(target.storeName).get(target.recordId));
        if (cleanedRecord(current, target, guards, request)) completed += 1;
      }
      let copyDone = 0, copyPending = 0;
      for (const copy of copies) {
        const result = inspectCopy(copy, request, guards);
        if (result.found) { if (result.pending) copyPending += 1; else copyDone += 1; }
      }
      const areas = [customerDeviceArea("records", completed, request.targets.length - completed, "local_changed"),
        customerDeviceArea("appCopies", copyDone, copyPending, "original_not_confirmed")];
      const id = `${META}${context.realmId}:${context.deviceId}:${request.requestId}`, previous = await req(meta.get(id));
      const body = { scope: { realmId: context.realmId, storeId: request.storeId, deviceId: context.deviceId },
        requestId: request.requestId, customerId: request.customerId, targetHash: request.targetHash, requestHash: request.requestHash,
        receipt: { recordRevision: receipt.recordRevision, serverSeq: receipt.serverSeq, payloadHash: receipt.payloadHash },
        bindingHash, source: "indexeddb", areas };
      const prior = previous?.report;
      const equivalent = prior && Object.keys(body).every(k => same(prior[k], body[k]));
      const report = equivalent ? prior : makeCustomerDeviceResult({ ...body, revision: Math.max(Date.now(), (prior?.revision ?? 0) + 1), observedAt: Date.now() });
      if (!equivalent) meta.put({ id, kind: "customer-device-result", report, acknowledgement: null });
      if (!equivalent || previous.acknowledgement?.reportId !== report.reportId) reports.push(report);
    }
    context.assertCurrent?.(); await done; return reports.slice(0, 50);
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => undefined); throw error; }
}

export async function acknowledgeCustomerDeviceResults(db, sent, acknowledgements, context) {
  if (!Array.isArray(acknowledgements)) fail();
  const tx = db.transaction(S.syncMeta, "readwrite"), done = transactionDone(tx); done.catch(() => undefined);
  try {
    for (const ack of acknowledgements.filter(a => a?.source === "indexeddb")) {
      const report = sent.find(item => item.reportId === ack.reportId);
      if (!report || !validCustomerDeviceResult(report, "indexeddb") || ack.schema !== "customer-managed-device-ack-v1"
        || ack.deviceId !== context.deviceId || ack.deviceId !== report.scope.deviceId || ack.bindingHash !== report.bindingHash
        || ack.requestId !== report.requestId || ack.revision !== report.revision || !Number.isFinite(Date.parse(ack.receivedAt))) fail();
      const id = `${META}${context.realmId}:${context.deviceId}:${report.requestId}`, store = tx.objectStore(S.syncMeta);
      const current = await req(store.get(id));
      // A delayed ACK may confirm only its exact report, never a newer one.
      if (current?.report?.reportId === report.reportId) store.put({ ...current, acknowledgement: structuredClone(ack) });
    }
    context.assertCurrent?.(); await done;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => undefined); throw error; }
}
