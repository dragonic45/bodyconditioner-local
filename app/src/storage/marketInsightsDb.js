import {
  STORE_NAMES,
  createDeviceId,
} from "../domain/clinic.js";
import {
  MARKET_INSIGHT_AUTH_BOUNDARY,
  MARKET_INSIGHT_DECISION_STATES,
  MARKET_INSIGHT_ERROR_CODES,
  MARKET_INSIGHT_MAX_IMPORT_CHARS,
  MARKET_INSIGHT_RUNTIME_ID,
  MarketInsightError,
  calculateMarketInsightSchedule,
  classifyMarketInsightPackage,
  fingerprintMarketInsightContent,
  getMarketInsightCodexReference as buildMarketInsightCodexReference,
  isAllowedMarketEvidenceUrl,
  makeMarketInsightAlertRecord,
  makeMarketInsightAlertState,
  makeMarketInsightAlertVersion,
  makeMarketInsightAudit,
  makeMarketInsightPackageRecord,
  makeMarketInsightReportLink,
  makeMarketInsightRuntime,
  normalizeMarketInsightActor,
  normalizeMarketIntentId,
  sanitizeMarketImportFileName,
  validateMarketInsightJson,
} from "../domain/marketInsights.js";
import {
  abortTransaction,
  getAll,
  getOne,
  requestToPromise,
  transactionDone,
} from "./clinicDb.js";

const MARKET_IMPORT_STORES = Object.freeze([
  STORE_NAMES.marketInsightPackages,
  STORE_NAMES.marketInsightAlerts,
  STORE_NAMES.marketInsightAlertStates,
  STORE_NAMES.marketInsightAlertVersions,
  STORE_NAMES.marketInsightReportLinks,
  STORE_NAMES.marketInsightAudits,
  STORE_NAMES.marketInsightRuntime,
]);

const LINK_STATUSES = Object.freeze(["unlinked", "linked", "missing", "read_error"]);
const LINK_KINDS = Object.freeze(["explicit_file", "approved_local_folder"]);
const SAFE_FINGERPRINT_PATTERN = /^[a-z0-9][a-z0-9._:-]{7,159}$/;

function isoNow(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT, "현재 시각이 올바르지 않습니다.");
  }
  return date.toISOString();
}

function makeGeneratedIntentId(prefix, now = new Date()) {
  const random = globalThis.crypto?.randomUUID?.()
    ?? `${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
  return `${prefix}:${isoNow(now)}:${random}`.slice(0, 160);
}

function requiredFingerprint(value) {
  const fingerprint = String(value ?? "").trim();
  if (!SAFE_FINGERPRINT_PATTERN.test(fingerprint)) {
    throw new MarketInsightError(
      MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT,
      "안전한 알림 fingerprint가 필요합니다.",
      { field: "fingerprint" },
    );
  }
  return fingerprint;
}

function requireExpectedRevision(value) {
  const revision = Number(value);
  if (!Number.isInteger(revision) || revision < 1) {
    throw new MarketInsightError(
      MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT,
      "최신 버전 확인값이 필요합니다.",
      { field: "expectedRevision" },
    );
  }
  return revision;
}

function auditId(intentId) {
  return `market-audit:${intentId}`;
}

function digestUntrustedImport(rawText) {
  if (typeof rawText === "string" && rawText.length <= MARKET_INSIGHT_MAX_IMPORT_CHARS) {
    return fingerprintMarketInsightContent(rawText);
  }
  return fingerprintMarketInsightContent({
    inputType: typeof rawText,
    inputLength: typeof rawText === "string" ? rawText.length : null,
    exceedsImportLimit: typeof rawText === "string" && rawText.length > MARKET_INSIGHT_MAX_IMPORT_CHARS,
  });
}

function safeIssuePaths(error) {
  return [...new Set(
    (error?.details?.issues ?? [])
      .map((issue) => String(issue?.path ?? "").slice(0, 200))
      .filter(Boolean),
  )].slice(0, 10);
}

function importFailureMessage(code) {
  const messages = {
    [MARKET_INSIGHT_ERROR_CODES.DUPLICATE_PACKAGE]: "이미 가져온 시장조사 패키지입니다.",
    [MARKET_INSIGHT_ERROR_CODES.STALE_PACKAGE]: "과거 패키지는 명시적으로 보관을 선택해야 합니다.",
    [MARKET_INSIGHT_ERROR_CODES.PACKAGE_CONFLICT]: "같은 시각의 패키지는 활성화 또는 보관을 명시적으로 선택해야 합니다.",
    [MARKET_INSIGHT_ERROR_CODES.IDEMPOTENCY_CONFLICT]: "같은 저장 의도가 다른 내용으로 재사용되었습니다.",
  };
  return messages[code] ?? "시장 인사이트 가져오기를 완료하지 못했습니다.";
}

async function runWriteTransaction(db, storeNames, work) {
  const transaction = db.transaction(storeNames, "readwrite");
  try {
    const result = await work(transaction);
    await transactionDone(transaction);
    return result;
  } catch (error) {
    try {
      await abortTransaction(transaction);
    } catch {
      // IndexedDB may already have aborted after a failed request.
    }
    throw error;
  }
}

function assertCurrentContext(assertCurrent) {
  if (typeof assertCurrent === "function") assertCurrent();
}

function assertAuditIdempotency(existingAudit, requestDigest, action) {
  if (!existingAudit) return;
  if (existingAudit.action !== action || existingAudit.requestDigest !== requestDigest) {
    throw new MarketInsightError(
      MARKET_INSIGHT_ERROR_CODES.IDEMPOTENCY_CONFLICT,
      importFailureMessage(MARKET_INSIGHT_ERROR_CODES.IDEMPOTENCY_CONFLICT),
      { intentId: existingAudit.intentId },
    );
  }
}

async function persistPermissionDenied(db, action, {
  intentId = null,
  deviceId = null,
  now = new Date(),
} = {}) {
  try {
    const permissionSeed = intentId || makeGeneratedIntentId(action, now);
    const permissionIntent = normalizeMarketIntentId(
      `permission-denied:${fingerprintMarketInsightContent({ action, permissionSeed })}`,
    );
    await runWriteTransaction(db, [STORE_NAMES.marketInsightAudits], async (transaction) => {
      const store = transaction.objectStore(STORE_NAMES.marketInsightAudits);
      const existing = await requestToPromise(store.get(auditId(permissionIntent)));
      if (!existing) {
        store.put(makeMarketInsightAudit({
          intentId: permissionIntent,
          action: "permission_denied",
          result: "forbidden",
          errorCode: MARKET_INSIGHT_ERROR_CODES.FORBIDDEN,
        }, { now, deviceId }));
      }
    });
  } catch {
    // The permission response must not depend on whether a local audit write succeeds.
  }
}

async function requireMarketActor(db, actor, action, options = {}) {
  try {
    return normalizeMarketInsightActor(actor);
  } catch (error) {
    if (error?.code === MARKET_INSIGHT_ERROR_CODES.FORBIDDEN) {
      await persistPermissionDenied(db, action, options);
      throw new MarketInsightError(
        MARKET_INSIGHT_ERROR_CODES.FORBIDDEN,
        "시장 인사이트는 원장·실장 또는 본사 관리자 권한이 필요합니다.",
      );
    }
    throw error;
  }
}

function packageSummary(packageRecord) {
  if (!packageRecord) return null;
  return {
    packageId: packageRecord.packageId,
    runType: packageRecord.runType,
    reportId: packageRecord.report.id,
    reportTitle: packageRecord.report.title,
    periodStart: packageRecord.report.periodStart,
    periodEnd: packageRecord.report.periodEnd,
    reportGeneratedAt: packageRecord.status.reportGeneratedAt,
    lastSuccessfulCheckAt: packageRecord.status.lastSuccessfulCheckAt,
    nextScheduledCheckAt: packageRecord.status.nextScheduledCheckAt,
    alertCount: packageRecord.alertFingerprints?.length ?? packageRecord.alerts?.length ?? 0,
    importantChangeCount: packageRecord.status.importantChangeCount,
    checkedScope: packageRecord.checkedScope.map((scope) => ({ ...scope, areas: [...scope.areas] })),
    disposition: packageRecord.disposition ?? null,
  };
}

function makeRuntimeImportFailure(current, {
  code,
  fileName,
  issuePaths = [],
  outcome = "failed",
  now,
  deviceId,
}) {
  const iso = isoNow(now);
  return makeMarketInsightRuntime(current, {
    lastImportAttemptAt: iso,
    lastImportOutcome: outcome,
    lastImportFailure: {
      fileName: sanitizeMarketImportFileName(fileName),
      occurredAt: iso,
      errorCode: code,
      issuePaths: [...issuePaths],
    },
  }, { now, deviceId });
}

async function persistValidationFailure(db, {
  actor,
  intentId,
  requestDigest,
  fileName,
  error,
  deviceId,
  now,
}) {
  const issuePaths = safeIssuePaths(error);
  return runWriteTransaction(db, [
    STORE_NAMES.marketInsightAudits,
    STORE_NAMES.marketInsightRuntime,
  ], async (transaction) => {
    const auditStore = transaction.objectStore(STORE_NAMES.marketInsightAudits);
    const runtimeStore = transaction.objectStore(STORE_NAMES.marketInsightRuntime);
    const existingAudit = await requestToPromise(auditStore.get(auditId(intentId)));
    assertAuditIdempotency(existingAudit, requestDigest, "import_package");
    if (existingAudit) return { idempotent: true, audit: existingAudit };

    const runtime = await requestToPromise(runtimeStore.get(MARKET_INSIGHT_RUNTIME_ID));
    const audit = makeMarketInsightAudit({
      intentId,
      action: "import_package",
      result: "failed",
      actor,
      fileName,
      errorCode: error.code,
      issuePaths,
      requestDigest,
    }, { now, deviceId });
    auditStore.put(audit);
    runtimeStore.put(makeRuntimeImportFailure(runtime, {
      code: error.code,
      fileName,
      issuePaths,
      now,
      deviceId,
    }));
    return { idempotent: false, audit };
  });
}

function makeScheduleIntent(action, schedule, runtime) {
  const identity = fingerprintMarketInsightContent({
    action,
    overdueAt: schedule.overdueAt,
    activePackageId: runtime?.activePackageId,
    lastSuccessfulCheckAt: runtime?.lastSuccessfulCheckAt,
  });
  return `schedule:${action}:${identity}`;
}

async function putScheduleTransitionAudit(transaction, {
  actor,
  previousRuntime,
  nextRuntime,
  schedule,
  deviceId,
  now,
}) {
  const wasOverdue = previousRuntime?.localIsOverdue === true;
  const isOverdue = nextRuntime.localIsOverdue === true;
  if (wasOverdue === isOverdue) return null;
  const action = isOverdue ? "schedule_overdue" : "schedule_resolved";
  const intentId = makeScheduleIntent(action, schedule, nextRuntime);
  const auditStore = transaction.objectStore(STORE_NAMES.marketInsightAudits);
  const existing = await requestToPromise(auditStore.get(auditId(intentId)));
  if (existing) return existing;
  const audit = makeMarketInsightAudit({
    intentId,
    action,
    result: "recorded",
    actor,
    packageId: nextRuntime.activePackageId,
    requestDigest: fingerprintMarketInsightContent({ action, schedule }),
  }, { now, deviceId });
  auditStore.put(audit);
  return audit;
}

function runtimeFromActivePackage(current, packageData, schedule, {
  outcome,
  warnings,
  now,
  deviceId,
}) {
  const iso = isoNow(now);
  return makeMarketInsightRuntime(current, {
    activePackageId: packageData.packageId,
    activeReportId: packageData.report.id,
    activeReportLinkId: `market-report-link:${packageData.packageId}`,
    lastSuccessfulCheckAt: packageData.status.lastSuccessfulCheckAt,
    nextScheduledCheckAt: packageData.status.nextScheduledCheckAt,
    reportGeneratedAt: packageData.status.reportGeneratedAt,
    lastSuccessfulImportAt: iso,
    lastImportAttemptAt: iso,
    lastImportOutcome: outcome,
    lastImportFailure: null,
    importantChangeCount: packageData.status.importantChangeCount,
    noImportantChanges: packageData.status.noImportantChanges,
    importedIsOverdue: packageData.status.isOverdue,
    localIsOverdue: schedule.isOverdue,
    scheduleState: schedule.state,
    overdueAt: schedule.overdueAt,
    overdueByMinutes: schedule.overdueByMinutes,
    lastScheduleEvaluatedAt: schedule.evaluatedAt,
    validationWarnings: warnings.map((warning) => ({ ...warning })),
  }, { now, deviceId });
}

function importRejectionResult({
  code,
  actor,
  intentId,
  requestDigest,
  fileName,
  packageData,
  classification,
  currentRuntime,
  warnings,
  now,
  deviceId,
  auditStore,
  runtimeStore,
}) {
  const issuePaths = [];
  const outcome = code === MARKET_INSIGHT_ERROR_CODES.DUPLICATE_PACKAGE
    ? "duplicate"
    : code === MARKET_INSIGHT_ERROR_CODES.STALE_PACKAGE
      ? "stale_rejected"
      : "conflict_rejected";
  const audit = makeMarketInsightAudit({
    intentId,
    action: "import_package",
    result: outcome,
    actor,
    packageId: packageData.packageId,
    fileName,
    errorCode: code,
    issuePaths,
    warnings,
    requestDigest,
    classificationReasons: classification.reasons,
  }, { now, deviceId });
  auditStore.put(audit);
  runtimeStore.put(makeRuntimeImportFailure(currentRuntime, {
    code,
    fileName,
    issuePaths,
    outcome,
    now,
    deviceId,
  }));
  return {
    rejected: true,
    code,
    classification,
    audit,
  };
}

export async function previewMarketInsightImport(db, rawText, {
  actor,
  fileName,
  now = new Date(),
  deviceId = null,
  assertCurrent = null,
} = {}) {
  assertCurrentContext(assertCurrent);
  await requireMarketActor(db, actor, "preview_import", { deviceId, now });
  const validation = validateMarketInsightJson(rawText, { now });
  const [duplicatePackage, runtime] = await Promise.all([
    getOne(db, STORE_NAMES.marketInsightPackages, validation.package.packageId),
    getOne(db, STORE_NAMES.marketInsightRuntime, MARKET_INSIGHT_RUNTIME_ID),
  ]);
  const activePackage = runtime?.activePackageId
    ? await getOne(db, STORE_NAMES.marketInsightPackages, runtime.activePackageId)
    : null;
  const classification = duplicatePackage
    ? { disposition: "duplicate", reasons: ["PACKAGE_ID_ALREADY_IMPORTED"] }
    : classifyMarketInsightPackage(validation.package, activePackage);

  const result = {
    fileName: sanitizeMarketImportFileName(fileName),
    candidate: packageSummary(validation.package),
    currentActive: packageSummary(activePackage),
    classification,
    requiresExplicitChoice: ["stale", "conflict"].includes(classification.disposition),
    dataBoundaryVerified: true,
    calculatedImportantChangeCount: validation.calculatedImportantChangeCount,
    calculatedSchedule: validation.schedule,
    warnings: validation.warnings,
    authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
    persisted: false,
  };
  assertCurrentContext(assertCurrent);
  return result;
}

export async function importMarketInsightPackage(db, rawText, {
  actor,
  fileName,
  intentId,
  selection = null,
  deviceId = createDeviceId(),
  now = new Date(),
  assertCurrent = null,
} = {}) {
  assertCurrentContext(assertCurrent);
  const normalizedActor = await requireMarketActor(db, actor, "import_package", {
    intentId,
    deviceId,
    now,
  });
  const normalizedIntentId = normalizeMarketIntentId(intentId);
  const requestDigest = digestUntrustedImport(rawText);
  const previousAudit = await getOne(db, STORE_NAMES.marketInsightAudits, auditId(normalizedIntentId));
  assertAuditIdempotency(previousAudit, requestDigest, "import_package");
  if (previousAudit) {
    if (["activated", "archived"].includes(previousAudit.result)) {
      return {
        package: await getOne(db, STORE_NAMES.marketInsightPackages, previousAudit.packageId),
        outcome: previousAudit.result,
        summary: previousAudit.summary,
        warnings: previousAudit.warnings,
        audit: previousAudit,
        idempotent: true,
        authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
      };
    }
    throw new MarketInsightError(
      previousAudit.errorCode ?? MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT,
      importFailureMessage(previousAudit.errorCode),
      { idempotent: true },
    );
  }

  let validation;
  try {
    validation = validateMarketInsightJson(rawText, { now });
  } catch (error) {
    if (error instanceof MarketInsightError) {
      try {
        await persistValidationFailure(db, {
          actor: normalizedActor,
          intentId: normalizedIntentId,
          requestDigest,
          fileName,
          error,
          deviceId,
          now,
        });
      } catch (auditError) {
        if (auditError?.code === MARKET_INSIGHT_ERROR_CODES.IDEMPOTENCY_CONFLICT) throw auditError;
        error.details = { ...error.details, auditPersisted: false };
      }
    }
    throw error;
  }

  const result = await runWriteTransaction(db, MARKET_IMPORT_STORES, async (transaction) => {
    assertCurrentContext(assertCurrent);
    const packageStore = transaction.objectStore(STORE_NAMES.marketInsightPackages);
    const alertStore = transaction.objectStore(STORE_NAMES.marketInsightAlerts);
    const stateStore = transaction.objectStore(STORE_NAMES.marketInsightAlertStates);
    const versionStore = transaction.objectStore(STORE_NAMES.marketInsightAlertVersions);
    const reportLinkStore = transaction.objectStore(STORE_NAMES.marketInsightReportLinks);
    const auditStore = transaction.objectStore(STORE_NAMES.marketInsightAudits);
    const runtimeStore = transaction.objectStore(STORE_NAMES.marketInsightRuntime);

    const racedAudit = await requestToPromise(auditStore.get(auditId(normalizedIntentId)));
    assertAuditIdempotency(racedAudit, requestDigest, "import_package");
    if (racedAudit) {
      return { idempotentAudit: racedAudit };
    }

    const currentRuntime = await requestToPromise(runtimeStore.get(MARKET_INSIGHT_RUNTIME_ID));
    const existingPackage = await requestToPromise(packageStore.get(validation.package.packageId));
    const activePackage = currentRuntime?.activePackageId
      ? await requestToPromise(packageStore.get(currentRuntime.activePackageId))
      : null;
    const classification = existingPackage
      ? { disposition: "duplicate", reasons: ["PACKAGE_ID_ALREADY_IMPORTED"] }
      : classifyMarketInsightPackage(validation.package, activePackage);

    if (classification.disposition === "duplicate") {
      return importRejectionResult({
        code: MARKET_INSIGHT_ERROR_CODES.DUPLICATE_PACKAGE,
        actor: normalizedActor,
        intentId: normalizedIntentId,
        requestDigest,
        fileName,
        packageData: validation.package,
        classification,
        currentRuntime,
        warnings: validation.warnings,
        now,
        deviceId,
        auditStore,
        runtimeStore,
      });
    }
    if (classification.disposition === "stale" && selection !== "archive") {
      return importRejectionResult({
        code: MARKET_INSIGHT_ERROR_CODES.STALE_PACKAGE,
        actor: normalizedActor,
        intentId: normalizedIntentId,
        requestDigest,
        fileName,
        packageData: validation.package,
        classification,
        currentRuntime,
        warnings: validation.warnings,
        now,
        deviceId,
        auditStore,
        runtimeStore,
      });
    }
    if (classification.disposition === "conflict" && !["activate", "archive"].includes(selection)) {
      return importRejectionResult({
        code: MARKET_INSIGHT_ERROR_CODES.PACKAGE_CONFLICT,
        actor: normalizedActor,
        intentId: normalizedIntentId,
        requestDigest,
        fileName,
        packageData: validation.package,
        classification,
        currentRuntime,
        warnings: validation.warnings,
        now,
        deviceId,
        auditStore,
        runtimeStore,
      });
    }
    if (classification.disposition === "activate" && selection === "archive") {
      throw new MarketInsightError(
        MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT,
        "새 패키지는 과거 보고서 보관 선택을 사용할 수 없습니다.",
        { field: "selection" },
      );
    }

    const archiveOnly = classification.disposition === "stale"
      || (classification.disposition === "conflict" && selection === "archive");
    const packageDisposition = archiveOnly ? "archived" : "active";
    const packageRecord = makeMarketInsightPackageRecord(validation.package, {
      actor: normalizedActor,
      fileName,
      disposition: packageDisposition,
      warnings: validation.warnings,
      now,
      deviceId,
    });
    packageStore.put(packageRecord);

    const summary = {
      newAlertCount: 0,
      updatedAlertCount: 0,
      duplicateAlertCount: 0,
      preservedDecisionCount: 0,
    };
    for (const alert of validation.package.alerts) {
      const alertId = `market-alert:${alert.fingerprint}`;
      const existingAlert = await requestToPromise(alertStore.get(alertId));
      const candidateAlert = makeMarketInsightAlertRecord(alert, validation.package.packageId, {
        existing: existingAlert,
        now,
        deviceId,
      });
      const contentChanged = !existingAlert || existingAlert.contentDigest !== candidateAlert.contentDigest;
      if (!existingAlert) summary.newAlertCount += 1;
      else if (contentChanged) summary.updatedAlertCount += 1;
      else summary.duplicateAlertCount += 1;

      const existingState = await requestToPromise(stateStore.get(`market-alert-state:${alert.fingerprint}`));
      if (existingState) summary.preservedDecisionCount += 1;
      versionStore.put(makeMarketInsightAlertVersion(alert, validation.package.packageId, {
        contentChanged,
        now,
        deviceId,
      }));

      if (!archiveOnly) {
        alertStore.put(candidateAlert);
        if (!existingState) {
          stateStore.put(makeMarketInsightAlertState(alert, {
            actor: normalizedActor,
            intentId: normalizedIntentId,
            now,
            deviceId,
            source: "import_initial",
          }));
        }
      }
    }

    const reportLinkId = `market-report-link:${validation.package.packageId}`;
    const existingReportLink = await requestToPromise(reportLinkStore.get(reportLinkId));
    const reportLink = makeMarketInsightReportLink(validation.package, {
      existing: existingReportLink,
      now,
      deviceId,
    });
    reportLinkStore.put(reportLink);

    let nextRuntime;
    if (archiveOnly) {
      const iso = isoNow(now);
      nextRuntime = makeMarketInsightRuntime(currentRuntime, {
        lastSuccessfulImportAt: iso,
        lastImportAttemptAt: iso,
        lastImportOutcome: "archived",
        lastImportFailure: null,
      }, { now, deviceId });
    } else {
      if (activePackage && activePackage.packageId !== validation.package.packageId) {
        packageStore.put({
          ...activePackage,
          disposition: "superseded",
          supersededAt: isoNow(now),
          supersededByPackageId: validation.package.packageId,
          updatedAt: isoNow(now),
          revision: (Number(activePackage.revision) || 0) + 1,
          deviceId,
        });
      }
      nextRuntime = runtimeFromActivePackage(
        currentRuntime,
        validation.package,
        validation.schedule,
        {
          outcome: "activated",
          warnings: validation.warnings,
          now,
          deviceId,
        },
      );
    }
    runtimeStore.put(nextRuntime);

    const audit = makeMarketInsightAudit({
      intentId: normalizedIntentId,
      action: "import_package",
      result: archiveOnly ? "archived" : "activated",
      actor: normalizedActor,
      packageId: validation.package.packageId,
      reportId: validation.package.report.id,
      fileName,
      warnings: validation.warnings,
      summary,
      requestDigest,
      classificationReasons: classification.reasons,
    }, { now, deviceId });
    auditStore.put(audit);
    if (!archiveOnly) {
      await putScheduleTransitionAudit(transaction, {
        actor: normalizedActor,
        previousRuntime: currentRuntime,
        nextRuntime,
        schedule: validation.schedule,
        deviceId,
        now,
      });
    }
    assertCurrentContext(assertCurrent);

    return {
      package: packageRecord,
      reportLink,
      outcome: archiveOnly ? "archived" : "activated",
      classification,
      summary,
      warnings: validation.warnings,
      runtime: nextRuntime,
      audit,
      idempotent: false,
    };
  });

  if (result.idempotentAudit) {
    const prior = result.idempotentAudit;
    if (["activated", "archived"].includes(prior.result)) {
      return {
        package: await getOne(db, STORE_NAMES.marketInsightPackages, prior.packageId),
        outcome: prior.result,
        summary: prior.summary,
        warnings: prior.warnings,
        audit: prior,
        idempotent: true,
        authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
      };
    }
    throw new MarketInsightError(prior.errorCode, importFailureMessage(prior.errorCode), { idempotent: true });
  }
  if (result.rejected) {
    throw new MarketInsightError(
      result.code,
      importFailureMessage(result.code),
      { classification: result.classification },
    );
  }
  return { ...result, authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY };
}

async function refreshScheduleAuthorized(db, actor, {
  deviceId = null,
  now = new Date(),
} = {}) {
  return runWriteTransaction(db, [
    STORE_NAMES.marketInsightRuntime,
    STORE_NAMES.marketInsightAudits,
  ], async (transaction) => {
    const runtimeStore = transaction.objectStore(STORE_NAMES.marketInsightRuntime);
    const current = await requestToPromise(runtimeStore.get(MARKET_INSIGHT_RUNTIME_ID));
    const schedule = calculateMarketInsightSchedule({
      lastSuccessfulCheckAt: current?.lastSuccessfulCheckAt,
      nextScheduledCheckAt: current?.nextScheduledCheckAt,
    }, now);
    const next = makeMarketInsightRuntime(current, {
      localIsOverdue: schedule.isOverdue,
      scheduleState: schedule.state,
      overdueAt: schedule.overdueAt,
      overdueByMinutes: schedule.overdueByMinutes,
      lastScheduleEvaluatedAt: schedule.evaluatedAt,
    }, { now, deviceId });
    runtimeStore.put(next);
    const transitionAudit = await putScheduleTransitionAudit(transaction, {
      actor,
      previousRuntime: current,
      nextRuntime: next,
      schedule,
      deviceId,
      now,
    });
    return { runtime: next, schedule, transitionAudit };
  });
}

export async function refreshMarketInsightSchedule(db, {
  actor,
  deviceId = null,
  now = new Date(),
} = {}) {
  const normalizedActor = await requireMarketActor(db, actor, "refresh_schedule", { deviceId, now });
  const result = await refreshScheduleAuthorized(db, normalizedActor, { deviceId, now });
  return { ...result, authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY };
}

export async function loadMarketInsightCenter(db, {
  actor,
  deviceId = null,
  now = new Date(),
} = {}) {
  const normalizedActor = await requireMarketActor(db, actor, "read_center", { deviceId, now });
  const { runtime } = await refreshScheduleAuthorized(db, normalizedActor, { deviceId, now });
  const [packages, alerts, states, reportLinks, audits] = await Promise.all([
    getAll(db, STORE_NAMES.marketInsightPackages),
    getAll(db, STORE_NAMES.marketInsightAlerts),
    getAll(db, STORE_NAMES.marketInsightAlertStates),
    getAll(db, STORE_NAMES.marketInsightReportLinks),
    getAll(db, STORE_NAMES.marketInsightAudits),
  ]);
  const packageById = new Map(packages.map((item) => [item.packageId, item]));
  const alertByFingerprint = new Map(alerts.map((item) => [item.fingerprint, item]));
  const stateByFingerprint = new Map(states.map((item) => [item.fingerprint, item]));
  const activePackage = packageById.get(runtime.activePackageId) ?? null;
  const evaluatedAt = Date.parse(runtime.lastScheduleEvaluatedAt ?? isoNow(now));
  const activeAlerts = (activePackage?.alertFingerprints ?? []).map((fingerprint) => {
    const alert = alertByFingerprint.get(fingerprint);
    if (!alert) return null;
    const localState = stateByFingerprint.get(fingerprint) ?? null;
    const decisionState = localState?.decisionState ?? "unreviewed";
    const deferredUntil = localState?.deferredUntil ?? null;
    return {
      ...alert,
      decisionState,
      deferredUntil,
      decisionRevision: localState?.revision ?? null,
      decisionUpdatedAt: localState?.updatedAt ?? null,
      decisionActorId: localState?.lastActorId ?? null,
      decisionActorRole: localState?.lastActorRole ?? null,
      deferralExpired: decisionState === "deferred"
        && Number.isFinite(Date.parse(deferredUntil))
        && Date.parse(deferredUntil) <= evaluatedAt,
    };
  }).filter(Boolean);

  return {
    runtime,
    activePackage,
    activeAlerts,
    packages: packages.sort((left, right) => (
      String(right.status.reportGeneratedAt).localeCompare(String(left.status.reportGeneratedAt))
    )),
    activeReportLink: reportLinks.find((item) => item.id === runtime.activeReportLinkId) ?? null,
    reportLinks,
    audits: audits.sort((left, right) => String(right.occurredAt).localeCompare(String(left.occurredAt))),
    codexReference: buildMarketInsightCodexReference(normalizedActor),
    authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
    persistence: {
      scope: "local_only",
      syncOutboxUsed: false,
      customerDomainJoined: false,
    },
  };
}

export async function setMarketInsightAlertDecision(db, {
  fingerprint,
  decisionState,
  deferredUntil = null,
  expectedRevision,
  intentId,
} = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
} = {}) {
  const normalizedActor = await requireMarketActor(db, actor, "change_alert_decision", {
    intentId,
    deviceId,
    now,
  });
  const normalizedFingerprint = requiredFingerprint(fingerprint);
  const normalizedIntentId = normalizeMarketIntentId(intentId);
  const revision = requireExpectedRevision(expectedRevision);
  if (!MARKET_INSIGHT_DECISION_STATES.includes(decisionState)) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT, "지원하지 않는 알림 판단 상태입니다.");
  }
  const requestDigest = fingerprintMarketInsightContent({
    fingerprint: normalizedFingerprint,
    decisionState,
    deferredUntil,
    expectedRevision: revision,
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
  });

  const result = await runWriteTransaction(db, [
    STORE_NAMES.marketInsightRuntime,
    STORE_NAMES.marketInsightPackages,
    STORE_NAMES.marketInsightAlerts,
    STORE_NAMES.marketInsightAlertStates,
    STORE_NAMES.marketInsightAudits,
  ], async (transaction) => {
    const auditStore = transaction.objectStore(STORE_NAMES.marketInsightAudits);
    const stateStore = transaction.objectStore(STORE_NAMES.marketInsightAlertStates);
    const existingAudit = await requestToPromise(auditStore.get(auditId(normalizedIntentId)));
    assertAuditIdempotency(existingAudit, requestDigest, "change_alert_decision");
    if (existingAudit) {
      const state = await requestToPromise(stateStore.get(`market-alert-state:${normalizedFingerprint}`));
      return { state, audit: existingAudit, idempotent: true };
    }

    const runtime = await requestToPromise(
      transaction.objectStore(STORE_NAMES.marketInsightRuntime).get(MARKET_INSIGHT_RUNTIME_ID),
    );
    const activePackage = runtime?.activePackageId
      ? await requestToPromise(transaction.objectStore(STORE_NAMES.marketInsightPackages).get(runtime.activePackageId))
      : null;
    if (!activePackage?.alertFingerprints?.includes(normalizedFingerprint)) {
      throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.NOT_FOUND, "현재 알림을 찾을 수 없습니다.");
    }
    const alert = await requestToPromise(
      transaction.objectStore(STORE_NAMES.marketInsightAlerts).get(`market-alert:${normalizedFingerprint}`),
    );
    const current = await requestToPromise(stateStore.get(`market-alert-state:${normalizedFingerprint}`));
    if (!alert || !current) {
      throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.NOT_FOUND, "현재 알림 상태를 찾을 수 없습니다.");
    }
    if (Number(current.revision) !== revision) {
      throw new MarketInsightError(
        MARKET_INSIGHT_ERROR_CODES.STALE_REVISION,
        "알림 판단 상태가 다른 기기에서 변경되었습니다.",
        { expectedRevision: revision, actualRevision: current.revision },
      );
    }
    const next = makeMarketInsightAlertState({ fingerprint: normalizedFingerprint }, {
      actor: normalizedActor,
      existing: current,
      intentId: normalizedIntentId,
      decisionState,
      deferredUntil,
      now,
      deviceId,
      source: "local_decision",
    });
    const audit = makeMarketInsightAudit({
      intentId: normalizedIntentId,
      action: "change_alert_decision",
      result: "saved",
      actor: normalizedActor,
      packageId: activePackage.packageId,
      fingerprint: normalizedFingerprint,
      requestDigest,
      previousDecisionState: current.decisionState,
      nextDecisionState: next.decisionState,
      previousDeferredUntil: current.deferredUntil,
      nextDeferredUntil: next.deferredUntil,
      previousRevision: current.revision,
      nextRevision: next.revision,
    }, { now, deviceId });
    stateStore.put(next);
    auditStore.put(audit);
    return { state: next, audit, idempotent: false };
  });
  return {
    ...result,
    persistenceState: "local_saved",
    synchronization: "not_configured",
    authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
  };
}

export async function updateMarketInsightReportLink(db, {
  packageId,
  connectionStatus,
  connectionKind = null,
  selectedFileName = null,
  errorCode = null,
  expectedRevision,
  intentId,
} = {}, {
  actor,
  deviceId = createDeviceId(),
  now = new Date(),
} = {}) {
  const normalizedActor = await requireMarketActor(db, actor, "change_report_link", {
    intentId,
    deviceId,
    now,
  });
  const normalizedPackageId = String(packageId ?? "").trim();
  if (!normalizedPackageId || normalizedPackageId.length > 120) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT, "패키지 ID가 필요합니다.");
  }
  if (!LINK_STATUSES.includes(connectionStatus)) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT, "지원하지 않는 보고서 연결 상태입니다.");
  }
  if (connectionStatus === "linked" && !LINK_KINDS.includes(connectionKind)) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT, "보고서 연결 방식을 선택해야 합니다.");
  }
  const normalizedIntentId = normalizeMarketIntentId(intentId);
  const revision = requireExpectedRevision(expectedRevision);
  const safeSelectedFileName = selectedFileName ? sanitizeMarketImportFileName(selectedFileName) : null;
  const safeErrorCode = errorCode ? String(errorCode).replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 80) : null;
  const requestDigest = fingerprintMarketInsightContent({
    packageId: normalizedPackageId,
    connectionStatus,
    connectionKind,
    selectedFileName: safeSelectedFileName,
    errorCode: safeErrorCode,
    expectedRevision: revision,
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
  });

  const result = await runWriteTransaction(db, [
    STORE_NAMES.marketInsightPackages,
    STORE_NAMES.marketInsightReportLinks,
    STORE_NAMES.marketInsightAudits,
  ], async (transaction) => {
    const auditStore = transaction.objectStore(STORE_NAMES.marketInsightAudits);
    const linkStore = transaction.objectStore(STORE_NAMES.marketInsightReportLinks);
    const existingAudit = await requestToPromise(auditStore.get(auditId(normalizedIntentId)));
    assertAuditIdempotency(existingAudit, requestDigest, "change_report_link");
    if (existingAudit) {
      const link = await requestToPromise(linkStore.get(`market-report-link:${normalizedPackageId}`));
      return { reportLink: link, audit: existingAudit, idempotent: true };
    }

    const packageRecord = await requestToPromise(
      transaction.objectStore(STORE_NAMES.marketInsightPackages).get(normalizedPackageId),
    );
    const current = await requestToPromise(linkStore.get(`market-report-link:${normalizedPackageId}`));
    if (!packageRecord || !current) {
      throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.NOT_FOUND, "보고서 연결 메타데이터를 찾을 수 없습니다.");
    }
    if (Number(current.revision) !== revision) {
      throw new MarketInsightError(
        MARKET_INSIGHT_ERROR_CODES.STALE_REVISION,
        "보고서 연결 상태가 다른 기기에서 변경되었습니다.",
        { expectedRevision: revision, actualRevision: current.revision },
      );
    }
    const expectedFileName = current.expectedMarkdownPath.split("/").pop();
    if (connectionStatus === "linked" && safeSelectedFileName !== expectedFileName) {
      throw new MarketInsightError(
        MARKET_INSIGHT_ERROR_CODES.INVALID_LOCAL_PATH,
        "선택한 보고서 파일명이 JSON의 기대 파일명과 일치하지 않습니다.",
        { field: "selectedFileName" },
      );
    }

    const iso = isoNow(now);
    const keepPriorConnection = ["missing", "read_error"].includes(connectionStatus);
    const next = {
      ...current,
      connectionStatus,
      connectionKind: connectionStatus === "linked"
        ? connectionKind
        : keepPriorConnection ? current.connectionKind : null,
      linkedFileName: connectionStatus === "linked"
        ? expectedFileName
        : keepPriorConnection ? current.linkedFileName : null,
      linkedAt: connectionStatus === "linked"
        ? iso
        : keepPriorConnection ? current.linkedAt : null,
      lastLinkErrorCode: connectionStatus === "read_error"
        ? (safeErrorCode || "FILE_READ_ERROR")
        : connectionStatus === "missing" ? "FILE_MISSING" : null,
      lastIntentId: normalizedIntentId,
      lastActorId: normalizedActor.id,
      lastActorRole: normalizedActor.role,
      actorAuthenticated: false,
      authorizationSource: normalizedActor.authorizationSource,
      updatedAt: iso,
      revision: revision + 1,
      deviceId,
    };
    const audit = makeMarketInsightAudit({
      intentId: normalizedIntentId,
      action: "change_report_link",
      result: "saved",
      actor: normalizedActor,
      packageId: packageRecord.packageId,
      reportId: packageRecord.report.id,
      errorCode: next.lastLinkErrorCode,
      requestDigest,
      previousRevision: current.revision,
      nextRevision: next.revision,
    }, { now, deviceId });
    linkStore.put(next);
    auditStore.put(audit);
    return { reportLink: next, audit, idempotent: false };
  });
  return {
    ...result,
    persistenceState: "local_saved",
    synchronization: "not_configured",
    authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
  };
}

export async function getMarketInsightEvidenceLink(db, {
  fingerprint,
  evidenceIndex,
} = {}, {
  actor,
  deviceId = null,
  now = new Date(),
} = {}) {
  await requireMarketActor(db, actor, "read_evidence_link", { deviceId, now });
  const normalizedFingerprint = requiredFingerprint(fingerprint);
  const index = Number(evidenceIndex);
  if (!Number.isInteger(index) || index < 0) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT, "근거 링크 순번이 올바르지 않습니다.");
  }
  const [runtime, alert] = await Promise.all([
    getOne(db, STORE_NAMES.marketInsightRuntime, MARKET_INSIGHT_RUNTIME_ID),
    getOne(db, STORE_NAMES.marketInsightAlerts, `market-alert:${normalizedFingerprint}`),
  ]);
  const activePackage = runtime?.activePackageId
    ? await getOne(db, STORE_NAMES.marketInsightPackages, runtime.activePackageId)
    : null;
  if (!activePackage?.alertFingerprints?.includes(normalizedFingerprint) || !alert) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.NOT_FOUND, "현재 알림을 찾을 수 없습니다.");
  }
  const evidence = alert.evidenceLinks?.[index];
  if (!evidence || !isAllowedMarketEvidenceUrl(evidence.url)) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.NOT_FOUND, "근거 링크를 찾을 수 없습니다.");
  }
  return {
    ...evidence,
    destinationDomain: new URL(evidence.url).hostname,
    opensExternally: true,
    networkRequestPerformed: false,
    authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
  };
}

export async function getMarketInsightAlertHistory(db, {
  fingerprint,
} = {}, {
  actor,
  deviceId = null,
  now = new Date(),
} = {}) {
  await requireMarketActor(db, actor, "read_alert_history", { deviceId, now });
  const normalizedFingerprint = requiredFingerprint(fingerprint);
  const transaction = db.transaction([
    STORE_NAMES.marketInsightAlertVersions,
    STORE_NAMES.marketInsightAlertStates,
  ], "readonly");
  const versions = await requestToPromise(
    transaction.objectStore(STORE_NAMES.marketInsightAlertVersions)
      .index("fingerprint")
      .getAll(normalizedFingerprint),
  );
  const state = await requestToPromise(
    transaction.objectStore(STORE_NAMES.marketInsightAlertStates)
      .get(`market-alert-state:${normalizedFingerprint}`),
  );
  await transactionDone(transaction);
  return {
    fingerprint: normalizedFingerprint,
    versions: versions.sort((left, right) => String(right.occurredAt).localeCompare(String(left.occurredAt))),
    localDecisionState: state ?? null,
    authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
  };
}

export async function getMarketInsightCodexReference(db, {
  actor,
  deviceId = null,
  now = new Date(),
} = {}) {
  const normalizedActor = await requireMarketActor(db, actor, "read_codex_reference", { deviceId, now });
  return buildMarketInsightCodexReference(normalizedActor);
}
