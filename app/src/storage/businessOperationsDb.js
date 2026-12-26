import { isHeadquartersActor } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertBusinessActor, buildStoreBusinessReport, normalizeBusinessDraft } from "../domain/businessOperations.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { shopDateKey } from "../shopDate.js";
import { validateResearchPeriod } from "../domain/consultingResearch.js";
import { programCareActivity } from "../domain/consultingPortfolio.js";
import { validateStaffComparison, newerStaffComparison } from "../domain/staffComparison.js";
import { syncDailyCloses } from "./dailyCloseDb.js";
import { receiveProtectedDailyCloses, receiveProtectedDailyClosesForStores } from "./protectedDailyCloseRead.js";
import { syncStoreCatalogShares, receiveStoreCatalog } from "./storeCatalogShareDb.js";
import { businessBinding, businessOwnership, businessRowVisible, businessCacheId, businessOwnStore,
  requireBusinessBinding, requireBusinessRow, validateBusinessOrigin, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { monthlyReportData, monthlyReportCleanupRevision, validateRetainedMonthlyReportHash } from "../domain/employeeMonthlyReportCleanup.js";
import { validateMonthlyReport } from "../domain/monthlyReport.js";
import { financialCopyReadable, protectFinancialIncoming, receiveFinancialCleanupProof, validateFinancialCopyFences, reflectFinancialCopiesOnConnection, financialCopyBackgroundPairs, financialCopyFailedWithoutStoredTarget } from "./financialCopiesCleanupDb.js";
import { localMonthlyReadable, protectLocalMonthlyReport, validateLocalMonthlyFences } from "./employeeMonthlyCopiesCleanupDb.js";
import { assertStoreBusinessHardEntitlement, storeHardFeaturesForBusinessDraftKind, storeHardFeaturesForResearchPlan } from "../domain/storeBusinessHardEntitlement.js";
import { validateHeadquartersServiceStatusResponse } from "../domain/headquartersServiceStatus.js";
import { assertBusinessVerificationWriteAllowed } from "./businessVerificationWriteGuard.js";

const connectionKey = context => businessBinding(context) ? businessCacheId("hq-connection", context) : `hq-connection:${context.actor.storeId}`;
const reportHash = async value => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalizeJson(value))))].map(n => n.toString(16).padStart(2, "0")).join("");
const emptyTotal = Object.freeze({ records: null, customers: null, amount: null, discount: null });
const serviceCheckSchema = "BC-HQ-SERVICE-CHECK-1";
const serviceCheckCodes = new Set(["HQ_ACTION_UNSUPPORTED", "HQ_SIGNED_PC_ROUTE_UNAVAILABLE", "HQ_SERVICE_STATUS_INVALID"]);
const serviceCheckFailureCode = error => serviceCheckCodes.has(error?.code) ? error.code : "HQ_SERVICE_CHECK_UNAVAILABLE";
function previousServiceCheck(row, context) {
  if (!row || !businessRowVisible(row, context)) return null;
  const check = row.serviceCheck?.state === "received" ? row.serviceCheck : row.lastServiceCheck;
  if (check?.schema !== serviceCheckSchema || check.state !== "received" || check.code !== null
    || !Number.isFinite(Date.parse(check.checkedAt ?? ""))) return null;
  const storeId = check.storeId;
  if (!storeId || context.centralBusiness && !context.centralBusiness.storeIds.includes(storeId)) return null;
  try {
    return { schema: serviceCheckSchema, state: "received", storeId, checkedAt: check.checkedAt, code: null,
      result: validateHeadquartersServiceStatusResponse({ action: "system.status", storeId }, check.result, { allowLegacy: true }) };
  } catch { return null; }
}
function visibleServiceConnection(connection, context) {
  if (!context.centralBusiness) return connection;
  const allowed = context.centralBusiness.storeIds;
  const visible = check => check?.storeId === null && ["not_checked", "not_configured"].includes(check.state)
    || typeof check?.storeId === "string" && allowed.includes(check.storeId);
  const currentVisible = connection.serviceCheck ? visible(connection.serviceCheck) : allowed.includes(connection.researchStoreId);
  // A store can become inactive without changing this account's cache key.
  // Apply current scope to reads as well as subsequent synchronization writes.
  return { ...connection, service: currentVisible ? connection.service : null,
    serviceCheck: currentVisible ? connection.serviceCheck : null,
    lastServiceCheck: visible(connection.lastServiceCheck) ? connection.lastServiceCheck : null };
}
function projectBusinessReport(report, projection = "detailed") {
  if (projection === "detailed") return report;
  if (projection === "basic") return { ...report, programs: [], staff: [],
    reservations: { ...report.reservations, hours: [] } };
  if (projection === "none") return { ...report, total: emptyTotal, programs: [], staff: [],
    reservations: { count: null, booked: null, cancelled: null, hours: [] } };
  return report;
}

async function run(db, mode, names, context, work) {
  const actor = assertBusinessActor(context);
  if (!db) throw new Error("로컬 저장소를 준비 중입니다.");
  const tx = db.transaction([...new Set([S.businessOperations, ...names])], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx, actor); context.assertCurrent?.(); await done; return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
export function loadBusinessWorkspace(db, month, context) {
  const includeActivity = context.businessSection !== "records";
  const names = [S.businessOperations, S.salesLedgerEntries, S.staffMembers, S.programs, S.localAppointments,
    ...(includeActivity ? [S.visits, S.careRecords] : [])];
  return run(db, "readonly", names, context, async (tx, actor) => {
    const [entries, sales, staff, programs, appointments, visits, careRecords] = await Promise.all(names.map(s => requestToPromise(tx.objectStore(s).getAll())));
    const mine = entries.filter(r => r.storeId === actor.storeId);
    await validateFinancialCopyFences(mine.filter(r => r.organizationId === businessBinding(context)?.organizationId && context.centralBusiness?.storeIds.includes(r.sourceStoreId))); await validateLocalMonthlyFences(mine);
    const remote = mine.filter(r => businessRowVisible(r, context) && (!["remote-report", "remote-daily-close"].includes(r.kind) || financialCopyReadable(r, mine)));
    const connection = visibleServiceConnection(remote.find(r => r.kind === "connection" && r.id === connectionKey(context)) ?? {
      status: context.centralBusiness ? "waiting" : "not_configured", central: !!context.centralBusiness }, context);
    const fullReport = buildStoreBusinessReport({ storeId: actor.storeId, month, sales, staff: staff.filter(s => s.storeId === actor.storeId), programs, appointments });
    const reportProjection = context.businessReportProjection ?? "detailed";
    return { report: projectBusinessReport(fullReport, reportProjection),
      businessReportAccess: { level: reportProjection },
      programActivity: includeActivity && reportProjection === "detailed" ? programCareActivity({ storeId: actor.storeId, month, visits, careRecords, appointments, today: shopDateKey() }) : null,
      policies: remote.filter(r => r.kind === "policy"), plans: mine.filter(r => r.kind === "plan"), prices: mine.filter(r => r.kind === "price"),
      reports: mine.filter(r => r.kind === "report" && localMonthlyReadable(r, mine)), remoteReports: remote.filter(r => r.kind === "remote-report"),
      financialCopyResults: mine.filter(r => r.kind === "financial-copy-result" && r.organizationId === businessBinding(context)?.organizationId && context.centralBusiness?.storeIds.includes(r.sourceStoreId)),
      catalogShares: mine.filter(r => r.kind === "catalog-share").map(r => ({ ...r, connectionMatches: businessRowVisible(r, context) })), remoteCatalogs: remote.filter(r => r.kind === "remote-catalog"),
      catalogRestores: mine.filter(r => r.kind === "catalog-restore" && r.state === "applied").map(r => ({ id: r.id, receipt: r.receipt })),
      dailyCloses: mine.filter(r => r.kind === "daily-close"), remoteDailyCloses: remote.filter(r => r.kind === "remote-daily-close"),
      automation: mine.filter(r => r.kind === "automation").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? { kind: "automation", enabled: false, intervalMinutes: 15 },
      research: remote.filter(r => r.kind === "research"), connection,
      businessBinding: businessBinding(context), centralRole: context.centralBusiness?.role ?? null,
      authorizedStores: context.centralBusiness?.stores ?? null,
      ownStoreId: businessOwnStore(context), unmatchedBusinessRequests: mine.filter(r => !businessRowVisible(r, context)
        && (r.kind === "policy" && (r.syncState === "pending" || r.decisionSyncState === "pending") || r.kind === "catalog-share" && r.state === "pending")).length };
  });
}
export function saveBusinessDraft(db, input, context) {
  const draft = normalizeBusinessDraft(input, context);
  const hardFeatures = storeHardFeaturesForBusinessDraftKind(draft.kind);
  if (hardFeatures.length) assertStoreBusinessHardEntitlement(context, hardFeatures);
  return run(db, "readwrite", [S.programs], context, async (tx, actor) => {
    const referencedPrograms = draft.kind === "plan" ? draft.programTargets.map(row => row.programId) : draft.kind === "price" && draft.programId ? [draft.programId] : [];
    for (const programId of referencedPrograms) {
      const program = await requestToPromise(tx.objectStore(S.programs).get(programId));
      if (!program || program.storeId !== actor.storeId) throw new Error("현재 매장에 등록된 프로그램을 선택해주세요.");
    }
    if (draft.kind === "policy") {
      requireBusinessBinding(input.businessBinding, context);
      if (context.centralBusiness && context.centralBusiness.role !== "hq") throw new Error("본사 계정으로 제안해주세요.");
      const rows = await requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId));
      const visible = rows.filter(row => businessRowVisible(row, context));
      const connection = visible.find(r => r.kind === "connection" && r.id === connectionKey(context));
      const report = visible.filter(r => r.kind === "remote-report" && r.sourceStoreId === draft.targetStoreId).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0];
      const catalog = visible.find(r => r.kind === "remote-catalog" && r.sourceStoreId === draft.targetStoreId);
      if (context.centralBusiness && !context.centralBusiness.storeIds.includes(draft.targetStoreId)) throw new Error("현재 본사 계정에 연결된 매장을 선택해주세요.");
      if (catalog || draft.catalogReference) {
        if (!connection?.storeIds?.includes(draft.targetStoreId) || !catalog || draft.catalogReference?.shareId !== catalog.share.id || draft.catalogReference?.hash !== catalog.hash
          || !catalog.share.snapshot.programs.some(p => p.id === draft.programId && p.active && p.revision === draft.programRevision)) throw new Error("해당 매장의 최신 공유 설정을 받은 뒤 제안해주세요.");
      } else if (draft.targetStoreId !== actor.storeId && (!connection?.storeIds?.includes(draft.targetStoreId) || !monthlyReportData(report)?.catalog.some(p => p.id === draft.programId && p.revision === draft.programRevision))) throw new Error("해당 매장의 최신 프로그램 집계를 받은 뒤 제안해주세요.");
    }
    const old = input.id ? await requestToPromise(tx.objectStore(S.businessOperations).get(input.id)) : null;
    if (input.id && (!old || old.storeId !== actor.storeId || old.kind !== input.kind || old.revision !== input.revision)) throw new Error("운영 내용이 바뀌었습니다. 최신 내용을 확인해주세요.");
    if (old?.kind === "policy") throw new Error("보낸 제안은 덮어쓰지 않습니다. 새 제안으로 등록해주세요.");
    const now = new Date().toISOString(), row = { ...draft, id: old?.id ?? createUuidV4(), revision: (old?.revision ?? 0) + 1, createdAt: old?.createdAt ?? now, updatedAt: now, actorId: actor.id,
      ...(draft.kind === "policy" ? { syncState: "pending", origin: "local", ...businessOwnership(context) } : {}) };
    context.assertCurrent?.(); tx.objectStore(S.businessOperations).put(row);
    tx.objectStore(S.businessOperations).add({ id: createUuidV4(), kind: "audit", storeId: actor.storeId, actorId: actor.id, occurredAt: now, before: old, after: row });
    return row;
  });
}
export async function queueBusinessReport(db, month, context) {
  assertBusinessVerificationWriteAllowed(context, "monthly-report");
  const workspace = await loadBusinessWorkspace(db, month, context);
  const entries = await run(db, "readonly", [], context, tx => requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(context.actor.storeId)));
  const candidate = { id: createUuidV4(), storeId: context.actor.storeId, kind: "report", report: workspace.report, state: "pending", createdAt: new Date().toISOString() };
  const prepared = await protectLocalMonthlyReport(candidate, entries, context);
  return run(db, "readwrite", [], context, async (tx, actor) => {
    const entries = await requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId));
    if (canonicalizeJson(entries.find(r => r.id === prepared.fence?.id) ?? null) !== canonicalizeJson(prepared.fence)) throw new Error("보고 정리 상태가 바뀌었습니다. 다시 확인해주세요.");
    const content = ({ generatedAt: _time, ...report }) => canonicalizeJson(report);
    const latest = entries.filter(r => r.kind === "report" && monthlyReportData(r).month === month && localMonthlyReadable(r, entries)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (latest && content(monthlyReportData(latest)) === content(monthlyReportData(prepared.row))) return latest;
    const row = prepared.row;
    tx.objectStore(S.businessOperations).add(row); return row;
  });
}

// The daily review screen receives only manager-confirmed closes. Unrelated
// catalogs, proposals and external service checks must not delay this read.
export async function syncHeadquartersDailyCloses(db, context, exchange) {
  const actor = assertBusinessActor(context, { hq: true });
  if (context.centralBusiness && context.centralBusiness.role !== "hq") throw new Error("본사 계정으로 확인해주세요.");
  const status = await exchange({ action: "status", storeId: actor.storeId }); context.assertCurrent?.();
  if (!status.configured) throw Object.assign(new Error("본사 연결을 먼저 확인해주세요."), { code: status.code ?? "HQ_CONNECTION_FAILED" });
  const storeIds = [...new Set(status.storeIds ?? [actor.storeId])];
  if (context.centralBusiness && storeIds.some(id => !context.centralBusiness.storeIds.includes(id))) {
    throw Object.assign(new Error("본사 계정의 매장 범위가 바뀌었습니다. 다시 확인해주세요."), { code: "HQ_BUSINESS_SCOPE_CHANGED" });
  }
  const received = await receiveProtectedDailyClosesForStores(db, storeIds, context, exchange);
  context.assertCurrent?.();
  // Do not overwrite the full connection/service-check state for a partial read.
  return { storeCount: storeIds.length, received };
}

// A close check must not wait for catalogs, proposals, research or maintenance.
// Keep their last observations intact; this timestamp covers closes only.
export async function syncStoreDailyCloses(db, context, exchange) {
  const actor = assertBusinessActor(context), storeId = actor.storeId;
  const status = await exchange({ action: "status", storeId }); context.assertCurrent?.();
  if (!status.configured) throw Object.assign(new Error("본사 연결을 먼저 확인해주세요."), { code: status.code ?? "HQ_CONNECTION_FAILED" });
  if (status.dailyCloseCustodyCode) throw Object.assign(new Error("PC 마감 전달 대기함을 확인해주세요. 기존 마감은 보관되어 있습니다."), { code: status.dailyCloseCustodyCode });
  const dailyDelivery = status.dailyCloseCustody || !status.central
    ? await syncDailyCloses(db, context, exchange, { custody: !!status.dailyCloseCustody,
      central: !!status.central, target: status.dailyCloseTarget ?? null }) : null;
  context.assertCurrent?.();
  return run(db, "readwrite", [], context, async tx => {
    const id = connectionKey(context), old = await requestToPromise(tx.objectStore(S.businessOperations).get(id));
    const row = { ...old, id, kind: "connection", storeId, ...businessOwnership(context), central: !!context.centralBusiness,
      status: "connected", code: null, storeIds: status.storeIds ?? [], stores: status.stores ?? [],
      dailyDelivery, closeCheckedAt: new Date().toISOString() };
    context.assertCurrent?.(); tx.objectStore(S.businessOperations).put(row); return row;
  });
}

export async function syncBusinessWorkspace(db, context, exchange) {
  const actor = assertBusinessActor(context), storeId = actor.storeId;
  const update = (id, transform) => run(db, "readwrite", [], context, async tx => {
    const old = await requestToPromise(tx.objectStore(S.businessOperations).get(id));
    const next = transform(old); context.assertCurrent?.(); tx.objectStore(S.businessOperations).put(next); return next;
  });
  const connectionId = connectionKey(context), ownStoreId = businessOwnStore(context);
  const connection = value => update(connectionId, old => {
    const checkedAt = new Date().toISOString();
    // A failed aggregate exchange is not evidence of a new maintenance check.
    // Retain only the last validated observation, separately from this attempt.
    const serviceCheck = value.serviceCheck ?? { schema: serviceCheckSchema,
      state: value.status === "not_configured" ? "not_configured" : "not_checked", storeId: null, checkedAt,
      code: value.status === "not_configured" ? "HQ_SERVICE_CHECK_NOT_CONFIGURED" : "HQ_SERVICE_CHECK_NOT_RUN", result: null };
    return { id: connectionId, kind: "connection", storeId, ...businessOwnership(context), central: !!context.centralBusiness,
      checkedAt, ...value, service: serviceCheck.state === "received" ? serviceCheck.result.service : null, serviceCheck,
      lastServiceCheck: serviceCheck.state === "received" ? structuredClone(serviceCheck) : previousServiceCheck(old, context) };
  });
  try {
    const status = await exchange({ action: "status", storeId }); context.assertCurrent?.();
    if (status.dailyCloseCustodyCode) throw Object.assign(new Error("PC 마감 전달 대기함을 확인해주세요. 기존 마감은 보관되어 있습니다."), { code: status.dailyCloseCustodyCode });
    const dailyDelivery = status.dailyCloseCustody || !status.central && status.configured
      ? await syncDailyCloses(db, context, exchange, { custody: !!status.dailyCloseCustody,
        central: !!status.central, target: status.dailyCloseTarget ?? null }) : null;
    if (!status.configured) return connection({ status: "not_configured", code: status.code ?? null, dailyDelivery });
    await syncStoreCatalogShares(db, context, exchange, status);
    const rows = await run(db, "readonly", [], context, tx => requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(storeId)));
    for (const row of rows) {
      // Retain legacy monthly snapshots locally, including old pending ones.
      // They were not manager-confirmed day closes and must not auto-upload.
      if (!businessRowVisible(row, context)) continue;
      if (row.kind === "policy" && row.syncState === "pending" && row.origin === "local" && isHeadquartersActor(actor)) {
        const targetStoreId = row.targetStoreId ?? storeId;
        const request = { action: "policy.offer", storeId: targetStoreId, id: row.id, ...Object.fromEntries(["programId", "programRevision", "price", "duration", "reason"].map(k => [k, row[k]])),
          ...(row.catalogReference ? { catalogReference: row.catalogReference } : {}) };
        let receipt;
        try { receipt = await exchange(request); context.assertCurrent?.(); }
        catch (error) {
          if (error.code !== "HQ_CATALOG_STALE") throw error;
          await update(row.id, old => ({ ...old, syncState: "held", code: error.code }));
          continue;
        }
        if (receipt?.proposalId !== row.id || receipt.storeId !== targetStoreId) throw new Error("본사 제안 수신 확인이 다릅니다.");
        await update(row.id, old => ({ ...old, syncState: "acknowledged", remotePolicyId: receipt.proposalId, remoteRevision: receipt.revision }));
      }
      if (row.kind === "policy" && (!row.targetStoreId || row.targetStoreId === ownStoreId) && row.decisionSyncState === "pending" && row.remotePolicyId) {
        const receipt = await exchange({ action: "policy.decision", storeId, id: row.remotePolicyId, revision: row.remoteRevision,
          decision: row.status, reason: row.decisionReason }); context.assertCurrent?.();
        if (receipt?.status !== row.status || receipt.proposalId !== row.remotePolicyId || receipt.storeId !== ownStoreId) throw new Error("매장 결정의 수신 확인이 다릅니다.");
        await update(row.id, old => ({ ...old, decisionSyncState: "acknowledged", remoteRevision: receipt.revision }));
      }
    }
    const sourceStores = context.centralBusiness ? status.storeIds : isHeadquartersActor(actor) && status.storeIds?.length ? [...new Set(status.storeIds)] : [storeId];
    for (const sourceStoreId of sourceStores) {
    if (status.catalogSharing) await receiveStoreCatalog(db, sourceStoreId, context, exchange);
    const policyResult = await exchange({ action: "policies.list", storeId: sourceStoreId }); context.assertCurrent?.();
    if (!Array.isArray(policyResult.policies)) throw new Error("받은 본사 제안을 확인하지 못했습니다.");
    for (const policy of policyResult.policies) {
      if (policy.storeId !== sourceStoreId || !policy.proposalId || !Number.isSafeInteger(policy.revision)) throw new Error("본사 제안의 매장이 다릅니다.");
      const existing = rows.find(r => r.kind === "policy" && businessRowVisible(r, context)
        && (r.targetStoreId ?? storeId) === sourceStoreId && (r.remotePolicyId === policy.proposalId || r.id === policy.proposalId));
      const id = existing?.id ?? (businessBinding(context) ? businessCacheId("hq-policy", context, sourceStoreId, policy.proposalId) : `hq-policy:${policy.proposalId}`);
      await update(id, old => {
        if (old?.decisionSyncState === "pending" || (old?.remoteRevision ?? 0) > policy.revision) return old;
        return { ...policy, ...businessOwnership(context), storeId, targetStoreId: sourceStoreId, id, remotePolicyId: policy.proposalId, remoteRevision: policy.revision,
          programName: old?.programName ?? policy.programName ?? policy.programId, origin: old?.origin ?? "headquarters", syncState: "acknowledged", decisionSyncState: old?.decisionSyncState };
      });
    }
    }
    if (isHeadquartersActor(actor) && (!context.centralBusiness || context.centralBusiness.role === "hq")) for (const sourceStoreId of sourceStores) {
      await receiveProtectedDailyCloses(db, sourceStoreId, context, exchange);
      if (context.centralBusiness) await receiveFinancialCleanupProof(db, sourceStoreId, context, exchange, "monthly");
      await receiveMonthlyReports(db, sourceStoreId, context, exchange);
    }
    const researchStoreId = sourceStores[0];
    if (!researchStoreId) return connection({ status: "connected", plans: [], storeIds: [], stores: [], dailyDelivery });
    const plans = await exchange({ action: "consulting.plans", storeId: researchStoreId }); context.assertCurrent?.();
    let serviceCheck;
    const statusRequest = { action: "system.status", storeId: researchStoreId };
    try {
      const result = await exchange(statusRequest); context.assertCurrent?.();
      let payload = result;
      if (context.centralBusiness) {
        validateBusinessScope(result?.scope, context, researchStoreId);
        const { scope: _scope, ...body } = result; payload = body;
      }
      const validated = validateHeadquartersServiceStatusResponse(statusRequest, payload, { allowLegacy: true });
      serviceCheck = { schema: serviceCheckSchema, state: "received", storeId: researchStoreId, checkedAt: new Date().toISOString(), code: null, result: validated };
    } catch (error) {
      context.assertCurrent?.();
      // Status failure does not revoke already received reports or fabricate a
      // backup failure. Arbitrary error messages are never persisted here.
      serviceCheck = { schema: serviceCheckSchema, state: "failed", storeId: researchStoreId, checkedAt: new Date().toISOString(),
        code: serviceCheckFailureCode(error), result: null };
    }
    return connection({ status: "connected", plans: plans.plans ?? [], storeIds: status.storeIds ?? [], stores: status.stores ?? [], researchStoreId, serviceCheck, dailyDelivery });
  } catch (error) {
    if (error.code === "HQ_BACKGROUND_DEFERRED") {
      // Earlier catalog/policy/close acknowledgements may already be durable.
      // Keep the last complete connection and refresh those partial receipts,
      // without describing a deliberate scheduling yield as a server failure.
      error.businessWorkChanged = true;
      throw error;
    }
    await connection({ status: "waiting", code: error.code ?? "HQ_CONNECTION_FAILED" }); throw error;
  }
}

export async function receiveMonthlyReports(db, sourceStoreId, context, exchange) {
  const actor = assertBusinessActor(context, { hq: true }), result = await exchange({ action: "reports.list", storeId: sourceStoreId }); context.assertCurrent?.();
  if (!Array.isArray(result?.reports)) throw new Error("매장 집계를 확인하지 못했습니다.");
  const rows = await run(db, "readonly", [], context, tx => requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId)));
  const prepared = [], seen = new Set();
  for (const report of result.reports) {
    if (seen.has(report.id) || report.retainedView && Object.hasOwn(report, "report")) throw new Error("수신한 월별 보고의 원문·정리본 구분이 다릅니다."); seen.add(report.id);
    const retained = !!report.retainedView, data = retained ? (await validateRetainedMonthlyReportHash(report.retainedView)).report : validateMonthlyReport(report.report);
    if (report.hash !== (retained ? report.retainedView.hash : await reportHash(data)) || !Number.isFinite(Date.parse(report.receivedAt))
      || retained && (report.id !== report.retainedView.originalRef.id || report.receivedAt !== report.retainedView.originalRef.receivedAt)) throw new Error("받은 집계의 원문 참조가 다릅니다.");
    let origin;
    if (context.centralBusiness) {
      origin = validateBusinessOrigin(report.origin, context, sourceStoreId, data.storeId, report.hash);
      if (report.staffComparison) validateStaffComparison(report.staffComparison, { organizationId: businessBinding(context).organizationId,
        storeId: sourceStoreId, sourceStoreId: data.storeId, hash: report.hash, staff: data.staff });
    } else if (data.storeId !== sourceStoreId) throw new Error("집계의 매장이 다릅니다.");
    const id = businessBinding(context) ? businessCacheId("hq-report", context, sourceStoreId, report.id) : `hq-report:${report.id}`;
    const row = { id, originalId: report.id, kind: "remote-report", storeId: actor.storeId, sourceStoreId, ...businessOwnership(context), ...(origin ? { origin, staffComparison: report.staffComparison ?? null } : {}),
      ...(retained ? { retainedView: report.retainedView, variant: "retained" } : { report: data, variant: "original" }), receivedAt: report.receivedAt, hash: report.hash };
    prepared.push(await protectFinancialIncoming(row, rows)); context.assertCurrent?.();
  }
  return run(db, "readwrite", [], context, async tx => {
    const store = tx.objectStore(S.businessOperations);
    for (const { row, fence, fenceId } of prepared) {
      if (fenceId && canonicalizeJson((await requestToPromise(store.get(fenceId))) ?? null) !== canonicalizeJson(fence)) throw new Error("사본 정리 증명이 바뀌었습니다. 다시 수신해주세요.");
      if (!row) continue; const old = await requestToPromise(store.get(row.id));
      if (old) {
        if (monthlyReportData(old)?.storeId !== monthlyReportData(row).storeId) throw new Error("월별 보고의 원래 매장 연결이 다릅니다.");
        if (monthlyReportCleanupRevision(old) > monthlyReportCleanupRevision(row)) continue;
        if ((old.retainedView?.originalRef.hash ?? old.hash) !== (row.retainedView?.originalRef.hash ?? row.hash)
          || monthlyReportCleanupRevision(old) === monthlyReportCleanupRevision(row) && old.hash !== row.hash) throw new Error("같은 집계의 원문이 다릅니다.");
      }
      store.put({ ...row, ...(context.centralBusiness ? { staffComparison: newerStaffComparison(old?.staffComparison, row.staffComparison) } : {}) });
    }
    return result.reports.length;
  });
}

export async function fetchBusinessResearch(db, planId, context, exchange, { period } = {}) {
  const actor = assertBusinessActor(context);
  if (period !== undefined) validateResearchPeriod(period);
  const connection = await run(db, "readonly", [], context, tx => requestToPromise(tx.objectStore(S.businessOperations).get(connectionKey(context))));
  if (context.centralBusiness) requireBusinessRow(connection, context);
  const plan = (connection?.plans ?? []).find(row => row.id === planId) ?? { id: planId };
  assertStoreBusinessHardEntitlement(context, storeHardFeaturesForResearchPlan(plan));
  const result = await exchange({ action: "consulting.fetch", storeId: connection?.researchStoreId ?? actor.storeId, planId, ...(period !== undefined ? { period } : {}) }); context.assertCurrent?.();
  if (result?.planId !== planId || result.source !== "NAVER API HUB") throw new Error("검색 자료의 출처를 확인하지 못했습니다.");
  if (period && Object.keys(period).some(key => result.conditions?.[key] !== period[key])) throw Object.assign(new Error("선택한 기간과 조회 결과가 다릅니다."), { code: "NAVER_PERIOD_RESPONSE_MISMATCH" });
  // Preserve older observations, including those made with different approved
  // conditions. A cache hit is the same observation, not another saved copy.
  const { cached: _cached, scope: _scope, ...observation } = result;
  const observationKey = await reportHash(observation); context.assertCurrent?.();
  return run(db, "readwrite", [], context, tx => {
    const row = { id: businessBinding(context) ? businessCacheId("hq-research", context, planId, observationKey) : `hq-research:${actor.storeId}:${planId}:${observationKey}`,
      kind: "research", storeId: actor.storeId, ...businessOwnership(context), result };
    tx.objectStore(S.businessOperations).put(row); return row;
  });
}

// This is a local no-work check, never a cached grant of central permissions.
// Unknown rows and failed reads keep the normal authenticated/proof path.
export async function needsBusinessAutomationConnection(db, context, { force = false } = {}) {
  assertBusinessActor(context);
  if (force) return true;
  const passiveKinds = new Set(["connection", "plan", "price", "research"]);
  const passiveDraft = row => row == null || ["automation", "plan", "price"].includes(row.kind);
  const idle = (row, pairs) => {
    if (row.state === "pending" || row.syncState === "pending") return false;
    if (row.kind === "automation") return row.enabled === false;
    if (row.kind === "audit") return passiveDraft(row.before) && passiveDraft(row.after);
    if (financialCopyFailedWithoutStoredTarget(row, pairs)) return true;
    if (row.kind === "financial-copy-result") return row.status === "applied"
      && row.updatedCopies === 0 && row.verifiedUnits === 0 && row.unverified === 0 && row.code == null
      && ["daily", "monthly"].includes(row.financialKind) && Number.isFinite(Date.parse(row.checkedAt ?? ""))
      && Array.isArray(row.proofHashes) && row.proofHashes.length > 0 && row.proofHashes.every(hash => /^[a-f0-9]{64}$/.test(hash));
    return passiveKinds.has(row.kind);
  };
  try {
    const needed = await run(db, "readonly", [], context, async (tx, actor) => {
      const rows = await requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId));
      const pairs = financialCopyBackgroundPairs(rows);
      return rows.some(row => !idle(row, pairs));
    });
    context.assertCurrent?.(); return needed;
  } catch {
    context.assertCurrent?.(); return true;
  }
}

export async function runBusinessAutomation(db, context, exchange, { now = new Date(), force = false, shouldDefer } = {}) {
  const actor = assertBusinessActor(context);
  const month = shopDateKey(now).slice(0, 7);
  const current = await loadBusinessWorkspace(db, month, context);
  const notDue = !force && now.getTime() - Date.parse(current.connection.checkedAt ?? "") < current.automation.intervalMinutes * 60000;
  if (!current.automation.enabled || notDue) {
    const financialCopies = await reflectFinancialCopiesOnConnection(db, context, exchange, { storedCopiesOnly: true, shouldDefer });
    return { status: current.automation.enabled ? "not_due" : "disabled", financialCopies };
  }
  // A login does not provision a new external service or approve a new key.
  const status = await exchange({ action: "status", storeId: actor.storeId }); context.assertCurrent?.();
  if (!status.configured) return syncBusinessWorkspace(db, context, exchange);
  // Only deliver explicitly confirmed snapshots; a timer must never close a
  // day, silently re-close corrected source data or generate monthly reports.
  return syncBusinessWorkspace(db, context, exchange);
}
