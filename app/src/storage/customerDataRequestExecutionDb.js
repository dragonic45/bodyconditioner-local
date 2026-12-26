import { STORE_NAMES } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import {
  requireCustomerDataRequestDirector,
  summarizeCustomerDataRequestRow,
  validateCustomerDataRequestPreview,
} from "../domain/customerDataRequestLedger.js";
import { normalizeCleanupRequest } from "../domain/customerDataRequestCleanup.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { applyCustomerDataRequestLocalReceipt } from "./customerDataRequestLocalCleanupDb.js";
import { prepareBenefitMemoCleanupReceipt, isBenefitCustomerMemoTarget } from "../domain/benefitCustomerMemoCleanup.js";
import { summarizeCustomerDataRequestBenefitArea, mergeCustomerDataRequestBenefitArea,
  summarizeCustomerDataRequestPcAreas } from "../domain/customerDataRequestAreaSummary.js";
import { applyBenefitMemoCleanupReceipt } from "./benefitCustomerMemoCleanupDb.js";
import { applyCustomerDataRequestSalesCleanup } from "./customerDataRequestSalesCleanupDb.js";
import { collectCustomerDeviceResults, acknowledgeCustomerDeviceResults } from "./customerDataRequestDeviceResultsDb.js";
import { checkedCustomerManagedDevices } from "../domain/customerDataRequestDeviceResults.js";

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const hash = value => typeof value === "string" && /^sha256:[A-Za-z0-9_-]{43}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const key = target => JSON.stringify([target.storeName, target.recordId, target.field ?? null, target.hash]);

function identity(context) {
  const actor = requireCustomerDataRequestDirector(context.actor);
  if (!context.realmId || !context.deviceId || typeof context.assertCurrent !== "function") {
    fail("CUSTOMER_DATA_REQUEST_CURRENT_PC_REQUIRED", "현재 PC의 매장 연결을 확인해주세요.");
  }
  context.assertCurrent();
  return { ...actor, realmId: context.realmId, deviceId: context.deviceId };
}

function assertRow(row, input, current) {
  if (!row || row.deletedAt || row.requestId !== input.requestId || row.id !== input.requestId
    || row.customerId !== input.customerId || row.storeId !== current.storeId) {
    fail("CUSTOMER_DATA_REQUEST_NOT_FOUND", "현재 고객의 접수 내역을 다시 확인해주세요.");
  }
  if (row.executionRealmId && row.executionRealmId !== current.realmId) {
    fail("CUSTOMER_DATA_REQUEST_REALM_CHANGED", "이 요청을 실행한 매장 연결과 현재 연결이 다릅니다.");
  }
}

async function readRequest(db, input, context) {
  const current = identity(context);
  const tx = db.transaction(STORE_NAMES.customerDataRequests, "readonly");
  const done = transactionDone(tx);
  const row = await requestToPromise(tx.objectStore(STORE_NAMES.customerDataRequests).get(input.requestId));
  await done;
  context.assertCurrent(); assertRow(row, input, current);
  // The admitting manager may have changed; the current director's authority is
  // checked separately. This validates the frozen customer/target contract.
  const { requestedBy: _admittingActor, deviceId: _admittingDevice, ...preview } = row;
  await validateCustomerDataRequestPreview(preview, { actor: context.actor });
  context.assertCurrent();
  return { row, current };
}

/** Reading a saved admission never starts cleanup, including old admissions. */
export async function reviewCustomerDataRequestExecution(db, input, context) {
  const { row } = await readRequest(db, input, context);
  return { ...summarizeCustomerDataRequestRow(row), targets: structuredClone(row.targets) };
}

/** Refresh only the body's-free device summary. Never execute cleanup or inspect
 * native originals when the user asks to read deletion history. */
export async function refreshCustomerDataRequestDeviceStatus(db, input, context, exchange) {
  const { row, current } = await readRequest(db, input, context);
  if (!row.result?.pcHubReceipt) return summarizeCustomerDataRequestRow(row);
  const data = await exchange({ action: 'status', requestId: row.requestId, storeId: row.storeId, customerId: row.customerId });
  context.assertCurrent();
  checkedReceipt(data, row, current);
  const managed = checkedCustomerManagedDevices(data.managedDevices, row, current.realmId);
  if (!managed) fail('CUSTOMER_DEVICE_RESULT_INVALID', '기기별 결과의 요청 범위를 확인하지 못했습니다.');
  const tx = db.transaction(STORE_NAMES.customerDataRequests, 'readwrite'), done = transactionDone(tx);
  done.catch(() => undefined);
  try {
    const store = tx.objectStore(STORE_NAMES.customerDataRequests), latest = await requestToPromise(store.get(row.requestId));
    context.assertCurrent(); assertRow(latest, input, current);
    if (latest.requestHash !== row.requestHash || latest.targetHash !== row.targetHash) fail('CUSTOMER_DEVICE_RESULT_INVALID', '조회 중 요청 대상이 바뀌었습니다.');
    const updated = { ...latest, result: { ...latest.result, managedDevices: managed } };
    store.put(updated); await done;
    return summarizeCustomerDataRequestRow(updated);
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => undefined); throw error; }
}

function checkedReceipt(data, row, current) {
  if (!data || data.realmId !== current.realmId || data.storeId !== row.storeId
    || data.customerId !== row.customerId || data.requestId !== row.requestId
    || data.contractVersion !== 1 || data.syntheticDataOnly !== true || data.realCustomerDataAllowed !== false) {
    fail("CUSTOMER_DATA_REQUEST_RECEIPT_INVALID", "현재 고객의 처리 근거를 확인하지 못했습니다.");
  }
  if (!data.receipt) {
    if (data.status !== "pending") fail("CUSTOMER_DATA_REQUEST_RECEIPT_INVALID", "자료 정리 근거가 없습니다.");
    return null;
  }
  const receipt = data.receipt, summary = receipt.summary;
  const targets = new Set(row.targets.map(key));
  const processed = summary?.processedTargets, pending = summary?.pendingTargets;
  if (receipt.requestId !== row.requestId || receipt.customerId !== row.customerId || receipt.storeId !== row.storeId
    || receipt.targetHash !== row.targetHash || !["processed", "partial"].includes(receipt.status)
    || !receipt.operationId || !positive(receipt.recordRevision) || !positive(receipt.serverSeq)
    || !hash(receipt.payloadHash) || !stamp(receipt.processedAtHub)
    || summary?.requestId !== row.requestId || summary?.storeId !== row.storeId || summary?.customerId !== row.customerId
    || summary?.targetHash !== row.targetHash || summary?.state !== receipt.status
    || !Array.isArray(processed) || !Array.isArray(pending)
    || summary.processedCount !== processed.length || summary.pendingCount !== pending.length
    || processed.length + pending.length !== targets.size
    || (receipt.status === "processed") !== (pending.length === 0)) {
    fail("CUSTOMER_DATA_REQUEST_RECEIPT_INVALID", "정리 대상과 처리 결과의 연결을 확인하지 못했습니다.");
  }
  const seen = new Set();
  for (const target of [...processed, ...pending]) {
    const id = key(target);
    if (!targets.has(id) || seen.has(id)) fail("CUSTOMER_DATA_REQUEST_RECEIPT_INVALID", "처리 대상이 요청 내용과 다릅니다.");
    seen.add(id);
  }
  // Persist evidence, not the raw workspace/head or arbitrary provider fields.
  const minimalTarget = target => ({ storeName: target.storeName, recordId: target.recordId,
    field: target.field ?? null, hash: target.hash,
    ...(target.reason ? { reason: target.reason === "not_in_workspace" ? "not_in_workspace" : "pending" } : {}) });
  return {
    requestId: row.requestId, storeId: row.storeId, customerId: row.customerId, targetHash: row.targetHash,
    status: receipt.status, operationId: receipt.operationId, recordRevision: receipt.recordRevision,
    serverSeq: receipt.serverSeq, payloadHash: receipt.payloadHash, processedAtHub: receipt.processedAtHub,
    processedTargets: processed.map(minimalTarget), pendingTargets: pending.map(minimalTarget),
  };
}

async function recordReceipt(db, input, row, current, receipt, benefitArea, context) {
  const tx = db.transaction(STORE_NAMES.customerDataRequests, "readwrite");
  const done = transactionDone(tx);
  let finished = false;
  done.then(() => { finished = true; }, () => { finished = true; });
  try {
    const store = tx.objectStore(STORE_NAMES.customerDataRequests);
    const latest = await requestToPromise(store.get(input.requestId));
    assertRow(latest, input, current);
    if (latest.requestHash !== row.requestHash || latest.targetHash !== row.targetHash) {
      fail("CUSTOMER_DATA_REQUEST_TARGET_STALE", "처리 중 요청 대상이 바뀌었습니다. 다시 확인해주세요.");
    }
    const saved = latest.result?.pcHubReceipt;
    if (saved && canonicalizeJson(saved) !== canonicalizeJson(receipt)) {
      fail("CUSTOMER_DATA_REQUEST_RECEIPT_CHANGED", "기존 처리 근거와 다른 결과가 도착했습니다. 확인이 필요합니다.");
    }
    context.assertCurrent();
    if (!receipt) { await done; return summarizeCustomerDataRequestRow(latest); }
    const savedBenefit = latest.result?.pcAreaReceipts?.benefitLedger;
    const benefitReceipt = mergeCustomerDataRequestBenefitArea(savedBenefit, benefitArea);
    const pcAreaSummary = summarizeCustomerDataRequestPcAreas(row, receipt, benefitReceipt);
    const updated = { ...latest, executionRealmId: current.realmId,
      state: "pending", completedAt: null, updatedAt: new Date().toISOString(),
      result: { ...latest.result, state: "pending", pcHubReceipt: receipt, pcAreaSummary,
        ...(benefitReceipt ? { pcAreaReceipts: { ...latest.result?.pcAreaReceipts, benefitLedger: benefitReceipt } } : {}),
        localStoreState: latest.result?.localStoreState ?? "pending",
        connectedDeviceState: latest.result?.connectedDeviceState ?? "unverified",
        note: "PC 연결 서비스의 처리 근거입니다. 앱 저장본과 연결 기기의 정리 완료는 별도 확인이 필요합니다." } };
    store.put(updated); await done;
    return summarizeCustomerDataRequestRow(updated);
  } catch (error) {
    if (!finished) { tx.abort(); await done.catch(() => {}); }
    throw error;
  }
}

async function recordCopyInventory(db, input, row, current, receipt, inventory, context) {
  let checked;
  if (inventory?.state === "not_applicable" && inventory.allCopiesCleaned === false) {
    checked = { state: "not_applicable", allCopiesCleaned: false };
  } else {
    if (inventory?.state !== "pending" || inventory.allCopiesCleaned !== false
      || inventory.requestId !== row.requestId || inventory.customerId !== row.customerId
      || inventory.storeId !== row.storeId || inventory.realmId !== current.realmId
      || inventory.targetHash !== row.targetHash || inventory.database !== db.name
      || !/^[a-f\d]{32}$/.test(inventory.workspaceId ?? "")
      || typeof inventory.inspectionComplete !== "boolean"
      || !Number.isSafeInteger(inventory.unresolvedCount) || inventory.unresolvedCount < 0
      || !Array.isArray(inventory.items) || inventory.items.length > 2000) {
      fail("CUSTOMER_DATA_REQUEST_COPY_SCOPE_INVALID", "저장 대기자료와 현재 정리 요청의 연결을 확인하지 못했습니다.");
    }
    const candidateCounts = { pending: 0, recovered: 0, retained: 0 };
    const cleanedCounts = { pending: 0, recovered: 0, retained: 0 };
    let hasCleanup = false;
    const seen = new Set();
    for (const item of inventory.items) {
      const key = `${item?.area}:${item?.id}`;
      if (!Object.hasOwn(candidateCounts, item?.area) || !/^[a-f\d-]{36}$/i.test(item.id ?? "")
        || !/^[a-f\d]{64}$/.test(item.digest ?? "") || item.state !== "target_review_required" || seen.has(key)
        || (item.cleanupState != null && !["applied", "pending"].includes(item.cleanupState))) {
        fail("CUSTOMER_DATA_REQUEST_COPY_SCOPE_INVALID", "저장 사본의 확인 결과를 다시 확인해주세요.");
      }
      seen.add(key); candidateCounts[item.area]++;
      if (item.cleanupState != null) hasCleanup = true;
      if (item.cleanupState === "applied") cleanedCounts[item.area]++;
    }
    // Inventory only finds candidates. Even a complete scan with zero matches
    // is not a deletion receipt for native files or independent device copies.
    checked = { state: "pending", workspaceId: inventory.workspaceId, database: db.name,
      inspectionComplete: inventory.inspectionComplete, unresolvedCount: inventory.unresolvedCount,
      candidateCounts, ...(hasCleanup ? { cleanedCounts } : {}), allCopiesCleaned: false };
  }
  const tx = db.transaction(STORE_NAMES.customerDataRequests, "readwrite");
  const done = transactionDone(tx);
  let finished = false;
  done.then(() => { finished = true; }, () => { finished = true; });
  try {
    const store = tx.objectStore(STORE_NAMES.customerDataRequests);
    const latest = await requestToPromise(store.get(input.requestId));
    assertRow(latest, input, current);
    if (latest.requestHash !== row.requestHash || latest.targetHash !== row.targetHash
      || canonicalizeJson(latest.result?.pcHubReceipt) !== canonicalizeJson(receipt)) {
      fail("CUSTOMER_DATA_REQUEST_TARGET_STALE", "저장 사본 확인 중 정리 요청이나 처리 근거가 바뀌었습니다.");
    }
    context.assertCurrent();
    store.put({ ...latest, state: "pending", completedAt: null,
      result: { ...latest.result, state: "pending", localStoreState: "pending",
        managedEditCopies: { ...checked, requestId: row.requestId, targetHash: row.targetHash,
          checkedAt: new Date().toISOString(), pcRecordRevision: receipt.recordRevision,
          pcServerSeq: receipt.serverSeq } } });
    await done;
  } catch (error) {
    if (!finished) { tx.abort(); await done.catch(() => {}); }
    throw error;
  }
}

async function recordBenefitLocalResult(db, input, row, current, benefitArea, workspaceLocal, local, context) {
  const targets = new Set(row.targets.filter(isBenefitCustomerMemoTarget).map(key));
  const seen = new Set();
  if (!local || ["requestId", "requestHash", "targetHash", "storeId", "customerId"].some(field => local[field] !== row[field])
    || !["applied", "partial"].includes(local.state) || !Array.isArray(local.processedTargets) || !Array.isArray(local.pendingTargets)
    || (local.state === "applied") !== (local.pendingTargets.length === 0)) {
    fail("CUSTOMER_DATA_REQUEST_AREA_RECEIPT_INVALID", "앱에 반영한 혜택 자료의 정리 근거를 확인해주세요.");
  }
  for (const target of [...local.processedTargets, ...local.pendingTargets]) {
    const targetKey = key(target);
    if (!targets.has(targetKey) || seen.has(targetKey)) fail("CUSTOMER_DATA_REQUEST_AREA_RECEIPT_INVALID", "앱의 정리 대상이 요청과 다릅니다.");
    seen.add(targetKey);
  }
  if (seen.size !== targets.size) fail("CUSTOMER_DATA_REQUEST_AREA_RECEIPT_INVALID", "앱의 혜택 정리 대상 확인이 누락됐습니다.");
  const tx = db.transaction(STORE_NAMES.customerDataRequests, "readwrite"), done = transactionDone(tx);
  done.catch(() => undefined);
  try {
    const store = tx.objectStore(STORE_NAMES.customerDataRequests), latest = await requestToPromise(store.get(input.requestId));
    assertRow(latest, input, current);
    if (latest.requestHash !== row.requestHash || latest.targetHash !== row.targetHash) fail("CUSTOMER_DATA_REQUEST_TARGET_STALE", "처리 중 정리 대상이 바뀌었습니다.");
    context.assertCurrent();
    // A delayed response may apply an already known pass, but cannot replace
    // the visible result of a newer financial cleanup pass.
    if (canonicalizeJson(latest.result?.pcAreaReceipts?.benefitLedger) !== canonicalizeJson(benefitArea)) { await done; return; }
    const summary = summarizeCustomerDataRequestPcAreas(row, workspaceLocal, local, latest.result?.localSalesCleanup);
    const minimalTargets = values => values.map(target => ({ storeName: target.storeName, recordId: target.recordId,
      field: target.field ?? null, hash: target.hash, ...(target.reason ? { reason: "pending" } : {}) }));
    store.put({ ...latest, state: "pending", completedAt: null,
      result: { ...latest.result, state: "pending", localStoreState: "pending", indexedDbState: summary.pendingCount ? "partial" : "applied",
        indexedDbAreaSummary: summary, localBenefitCleanup: { state: local.state, requestId: row.requestId,
          targetHash: row.targetHash, requestHash: row.requestHash, processedCount: local.processedTargets.length,
          pendingCount: local.pendingTargets.length, processedTargets: minimalTargets(local.processedTargets),
          pendingTargets: minimalTargets(local.pendingTargets) } } });
    await done;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => undefined); throw error; }
}

/** Only an explicit target-bound execution calls process. Status is read-only
 * on the authority and neither mode claims that app/device copies are gone. */
export async function exchangeCustomerDataRequestExecution(db, input, context, exchange) {
  const { row, current } = await readRequest(db, input, context);
  if (!["process", "status"].includes(input.action) || typeof exchange !== "function") {
    fail("CUSTOMER_DATA_REQUEST_INVALID_ACTION", "요청 처리 방법을 확인해주세요.");
  }
  if (input.action === "process" && input.confirmedTargetHash !== row.targetHash) {
    fail("CUSTOMER_DATA_REQUEST_CONFIRMATION_REQUIRED", "정리할 대상과 영향을 확인한 뒤 선택 자료 정리를 눌러주세요.");
  }
  const request = input.action === "process" ? { action: "process", ...normalizeCleanupRequest(row) }
    : { action: "status", requestId: row.requestId, storeId: row.storeId, customerId: row.customerId };
  const data = JSON.parse(canonicalizeJson(await exchange(request)));
  context.assertCurrent();
  const receipt = checkedReceipt(data, row, current);
  let benefitArea = null;
  if (data.areaReceipts != null && (typeof data.areaReceipts !== "object" || Array.isArray(data.areaReceipts)
    || Object.keys(data.areaReceipts).some(area => area !== "benefitLedger"))) {
    fail("CUSTOMER_DATA_REQUEST_AREA_RECEIPT_INVALID", "지원하는 영역의 처리 근거를 확인해주세요.");
  }
  const benefit = data.areaReceipts?.benefitLedger;
  if (benefit != null) {
    if (!receipt || !row.targets.some(isBenefitCustomerMemoTarget)) {
      fail("CUSTOMER_DATA_REQUEST_AREA_RECEIPT_INVALID", "접수되지 않은 혜택 자료의 처리 근거입니다.");
    }
    const checked = await prepareBenefitMemoCleanupReceipt({ request: row, receipt: benefit,
      realmId: current.realmId, storeId: row.storeId, customerId: row.customerId });
    if (!checked) fail("CUSTOMER_DATA_REQUEST_AREA_RECEIPT_INVALID", "혜택 자료 처리 근거를 확인하지 못했습니다.");
    benefitArea = await summarizeCustomerDataRequestBenefitArea(row, benefit);
    context.assertCurrent();
  }
  if (input.action === "process" && !receipt) fail("CUSTOMER_DATA_REQUEST_RECEIPT_MISSING", "정리 결과를 확인하지 못했습니다. 같은 요청의 현황을 확인해주세요.");
  const saved = await recordReceipt(db, input, row, current, receipt, benefitArea, context);
  context.assertCurrent();
  if (!receipt) return saved;
  const workspaceLocal = await applyCustomerDataRequestLocalReceipt(db, { request: row, receipt: data.receipt }, context);
  context.assertCurrent();
  if (benefit != null) {
    const local = await applyBenefitMemoCleanupReceipt(db, { request: row, receipt: benefit }, context);
    context.assertCurrent();
    await recordBenefitLocalResult(db, input, row, current, benefitArea, workspaceLocal, local, context);
    context.assertCurrent();
  }
  await applyCustomerDataRequestSalesCleanup(db, { request: row, receipt, workspaceLocal }, context);
  context.assertCurrent();
  const managedCopies = context.cleanNativeCopies ?? context.inspectNativeCopies;
  let nativeFailure = null;
  if (typeof managedCopies === "function") {
    try {
      const inventory = await managedCopies({ database: db.name, requestId: row.requestId,
        customerId: row.customerId, targetHash: row.targetHash });
      context.assertCurrent();
      await recordCopyInventory(db, input, row, current, receipt, inventory, context);
      context.assertCurrent();
    } catch (error) { nativeFailure = error; }
  }
  const reportContext = { ...context, storeId: row.storeId };
  const reports = await collectCustomerDeviceResults(db, reportContext, { bindingHash: data.customerDeviceResultBinding, requestId: row.requestId });
  let latestData = data;
  for (const report of reports) {
    latestData = await exchange({ action: "report", requestId: row.requestId, storeId: row.storeId, customerId: row.customerId, report });
    context.assertCurrent(); checkedReceipt(latestData, row, current);
    await acknowledgeCustomerDeviceResults(db, [report], latestData.customerDeviceResultAcknowledgements, reportContext);
  }
  // Native reports may have arrived even when the app report was already ACKed.
  if (!reports.length && data.customerDeviceResultBinding) {
    latestData = await exchange({ action: "status", requestId: row.requestId, storeId: row.storeId, customerId: row.customerId });
    context.assertCurrent(); checkedReceipt(latestData, row, current);
  }
  const managed = latestData.managedDevices == null ? null : checkedCustomerManagedDevices(latestData.managedDevices, row, current.realmId);
  if (latestData.managedDevices != null && !managed) fail("CUSTOMER_DEVICE_RESULT_INVALID", "기기별 결과의 요청 범위가 일치하지 않습니다.");
  if (managed) {
    const tx = db.transaction(STORE_NAMES.customerDataRequests, "readwrite"), done = transactionDone(tx);
    const store = tx.objectStore(STORE_NAMES.customerDataRequests), latest = await requestToPromise(store.get(row.requestId));
    context.assertCurrent(); assertRow(latest, input, current);
    if (latest.targetHash !== row.targetHash || latest.requestHash !== row.requestHash) { tx.abort(); await done.catch(() => undefined); fail("CUSTOMER_DEVICE_RESULT_INVALID", "요청 대상이 바뀌었습니다."); }
    store.put({ ...latest, result: { ...latest.result, managedDevices: managed } }); await done;
  }
  const updated = await readRequest(db, input, context);
  if (nativeFailure) throw nativeFailure;
  return summarizeCustomerDataRequestRow(updated.row);
}
