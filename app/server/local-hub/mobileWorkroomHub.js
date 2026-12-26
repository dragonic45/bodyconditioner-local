import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  MOBILE_WORKROOM_ERROR_CODES,
  MobileWorkroomError,
  assertValidMobileWorkroomOperation,
} from "../../src/domain/mobileWorkroom.js";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";

export const MOBILE_WORKROOM_HUB_SCHEMA_VERSION = 4;
export const MOBILE_WORKROOM_HUB_SAFETY_BOUNDARY = Object.freeze({
  productionReady: false,
  encryptedAtRest: false,
  syntheticDataOnly: true,
  realCustomerDataAllowed: false,
  notice: "WP45 업무실 journal·authority 연결 검증 전용입니다. 암호화·설치형 authority IPC 전에는 실고객 자료를 넣지 않습니다.",
});

function workroomRetired() {
  const error = new MobileWorkroomError(
    MOBILE_WORKROOM_ERROR_CODES.FEATURE_RETIRED,
    "별도 업무 add-on은 종료되어 새 자료를 받지 않습니다.",
  );
  error.retryable = false;
  throw error;
}

function normalizePath(databasePath) {
  if (databasePath === ":memory:") return databasePath;
  const absolute = resolve(databasePath);
  mkdirSync(dirname(absolute), { recursive: true });
  return absolute;
}

function parse(value) {
  return value == null ? null : JSON.parse(value);
}

function nowIso(now) {
  const value = typeof now === "function" ? now() : now;
  const text = value instanceof Date ? value.toISOString() : String(value ?? "");
  if (!Number.isFinite(Date.parse(text))) throw new TypeError("workroom hub clock must return a valid date");
  return new Date(Date.parse(text)).toISOString();
}

function fingerprint(operation) {
  return createHash("sha256").update(canonicalizeJson(operation)).digest("hex");
}

function entityHeadId(kind, entityId) {
  return `${kind}\u001f${entityId}`;
}

const CANONICAL_PROJECTION_KINDS = Object.freeze({
  reservation: new Set(["reservation_projection"]),
  marketing: new Set(["marketing_payment_projection", "marketing_refund_projection", "marketing_policy_projection"]),
});

function projectionInvalid(message = "PC 업무 projection 형식이 올바르지 않습니다.") {
  throw new MobileWorkroomError(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, message);
}

function projectionRecord(value, label, allowedKeys, requiredKeys = allowedKeys) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    projectionInvalid(`${label} 형식이 올바르지 않습니다.`);
  }
  const keys = Object.keys(value);
  if (keys.some((key) => !allowedKeys.includes(key)) || requiredKeys.some((key) => !keys.includes(key))) {
    projectionInvalid(`${label} 항목이 올바르지 않습니다.`);
  }
  return value;
}

function projectionText(value, label, maximum = 300, { nullable = false } = {}) {
  if (nullable && value == null) return null;
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized || normalized.length > maximum || /[\u0000-\u001f\u007f]/u.test(normalized)) {
    projectionInvalid(`${label}을(를) 확인해 주세요.`);
  }
  return normalized;
}

function projectionInteger(value, label, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) projectionInvalid(`${label}을(를) 확인해 주세요.`);
  return value;
}

function projectionTime(value, label) {
  if (!Number.isFinite(Date.parse(String(value ?? "")))) projectionInvalid(`${label}을(를) 확인해 주세요.`);
  return new Date(Date.parse(String(value))).toISOString();
}

function sanitizeReservationProjection(entity, storeId) {
  const source = projectionRecord(entity, "예약 projection", [
    "schemaVersion", "reservationId", "storeId", "customer", "program", "staff", "startLocal",
    "startEpochMs", "endEpochMs", "busyUntilEpochMs", "memo", "channel", "status", "cancellation",
    "naverState", "version", "createdAt", "updatedAt",
  ]);
  if (source.schemaVersion !== 1 || projectionText(source.storeId, "예약 매장", 150) !== storeId) projectionInvalid();
  const customer = projectionRecord(source.customer, "예약 고객", ["customerId", "displayName"]);
  const program = projectionRecord(source.program, "예약 프로그램", ["programId", "displayName", "minutes", "preparationMinutes", "color"]);
  const staff = projectionRecord(source.staff, "예약 담당자", ["staffId", "displayName"]);
  if (!Number.isSafeInteger(source.startEpochMs) || !Number.isSafeInteger(source.endEpochMs)
    || !Number.isSafeInteger(source.busyUntilEpochMs) || source.endEpochMs <= source.startEpochMs
    || source.busyUntilEpochMs < source.endEpochMs) projectionInvalid("예약 시간 projection을 확인해 주세요.");
  const status = projectionText(source.status, "예약 상태", 40);
  if (!["scheduled", "cancelled"].includes(status)) projectionInvalid("예약 상태 projection을 확인해 주세요.");
  let cancellation = null;
  if (source.cancellation != null) {
    const value = projectionRecord(source.cancellation, "예약 취소", ["reason", "refundDisposition", "actor", "cancelledAt"]);
    cancellation = {
      reason: projectionText(value.reason, "예약 취소 사유", 500),
      refundDisposition: projectionText(value.refundDisposition, "환불 확인 상태", 40),
      cancelledAt: projectionTime(value.cancelledAt, "예약 취소 시각"),
    };
  }
  return {
    schemaVersion: 1,
    reservationId: projectionText(source.reservationId, "예약 식별자", 180),
    storeId,
    customer: {
      customerId: projectionText(customer.customerId, "고객 식별자", 180),
      displayName: projectionText(customer.displayName, "고객 표시명", 120),
    },
    program: {
      programId: projectionText(program.programId, "프로그램 식별자", 180),
      displayName: projectionText(program.displayName, "프로그램 표시명", 160),
      minutes: projectionInteger(program.minutes, "관리시간", 1),
      preparationMinutes: projectionInteger(program.preparationMinutes, "준비시간"),
      color: projectionText(program.color, "프로그램 색상", 40),
    },
    staff: {
      staffId: projectionText(staff.staffId, "담당자 식별자", 180),
      displayName: projectionText(staff.displayName, "담당자 표시명", 120),
    },
    startLocal: projectionText(source.startLocal, "예약 시작", 40),
    startEpochMs: source.startEpochMs,
    endEpochMs: source.endEpochMs,
    busyUntilEpochMs: source.busyUntilEpochMs,
    memo: source.memo == null || source.memo === "" ? "" : projectionText(source.memo, "예약 메모", 2000),
    channel: projectionText(source.channel, "예약 경로", 40),
    status,
    cancellation,
    naverState: projectionText(source.naverState, "외부 예약 상태", 40),
    version: projectionInteger(source.version, "예약 버전", 1),
    createdAt: projectionTime(source.createdAt, "예약 생성 시각"),
    updatedAt: projectionTime(source.updatedAt, "예약 변경 시각"),
  };
}

function sanitizePaymentProjection(entity, storeId) {
  const source = projectionRecord(entity, "결제 projection", [
    "paymentId", "storeId", "amountKRW", "paidAt", "customerId", "visitId", "status",
  ]);
  if (projectionText(source.storeId, "결제 매장", 150) !== storeId || source.status !== "confirmed") projectionInvalid();
  return {
    paymentId: projectionText(source.paymentId, "결제 식별자", 220),
    storeId,
    customerId: projectionText(source.customerId, "결제 고객", 180, { nullable: true }),
    visitId: projectionText(source.visitId, "결제 방문", 180, { nullable: true }),
    amountKRW: projectionInteger(source.amountKRW, "결제 금액", 1),
    paidAt: projectionTime(source.paidAt, "결제 시각"),
    status: "confirmed",
  };
}

function sanitizeRefundProjection(entity) {
  const source = projectionRecord(entity, "환불 projection", [
    "requestId", "paymentId", "customerId", "amountKRW", "requestedAt", "status",
  ]);
  const status = projectionText(source.status, "환불 상태", 40);
  if (!["pending", "submitted", "unknown", "refunded", "rejected"].includes(status)) projectionInvalid();
  return {
    requestId: projectionText(source.requestId, "환불 요청 식별자", 220),
    paymentId: projectionText(source.paymentId, "원결제 식별자", 220),
    customerId: projectionText(source.customerId, "환불 고객", 180, { nullable: true }),
    amountKRW: projectionInteger(source.amountKRW, "환불 금액", 1),
    requestedAt: projectionTime(source.requestedAt, "환불 요청 시각"),
    status,
  };
}

function sanitizePolicyProjection(entity) {
  const source = projectionRecord(entity, "가격 정책 projection", [
    "policyId", "revision", "name", "programIds", "startDate", "endDate", "audience",
    "discountType", "value", "status", "stacking", "recordedAt",
  ]);
  if (!Array.isArray(source.programIds) || source.programIds.length > 200) projectionInvalid();
  const status = projectionText(source.status, "가격 정책 상태", 40);
  if (!["draft", "active", "archived"].includes(status)) projectionInvalid();
  const discountType = projectionText(source.discountType, "할인 종류", 40);
  if (!["percent", "fixed"].includes(discountType)) projectionInvalid();
  return {
    policyId: projectionText(source.policyId, "가격 정책 식별자", 220),
    revision: projectionInteger(source.revision, "가격 정책 버전", 1),
    name: projectionText(source.name, "가격 정책명", 160),
    programIds: source.programIds.map((value) => projectionText(value, "정책 프로그램", 180)),
    startDate: projectionText(source.startDate, "정책 시작일", 10),
    endDate: projectionText(source.endDate, "정책 종료일", 10),
    audience: projectionText(source.audience, "정책 대상", 40),
    discountType,
    value: projectionInteger(source.value, "할인 값"),
    status,
    stacking: projectionText(source.stacking, "중복 할인 규칙", 40),
    recordedAt: projectionTime(source.recordedAt, "가격 정책 기록 시각"),
  };
}

function normalizeCanonicalProjection(appId, storeId, change) {
  const source = projectionRecord(change, "PC 업무 projection", [
    "changeId", "kind", "entityId", "revision", "state", "sourceOperationId", "occurredAt", "entity",
  ]);
  if (!CANONICAL_PROJECTION_KINDS[appId]?.has(source.kind)) projectionInvalid();
  const state = projectionText(source.state, "projection 상태", 40);
  if (!["confirmed", "unknown", "cancelled", "restored"].includes(state)) projectionInvalid();
  const normalized = {
    changeId: projectionText(source.changeId, "projection 변경 식별자", 300),
    kind: source.kind,
    entityId: projectionText(source.entityId, "projection 업무 식별자", 220),
    revision: projectionInteger(source.revision, "projection 버전", 1),
    state,
    sourceOperationId: projectionText(source.sourceOperationId, "원 모바일 작업 식별자", 220, { nullable: true }),
    occurredAt: projectionTime(source.occurredAt, "projection 발생 시각"),
    entity: null,
  };
  if (source.kind === "reservation_projection") normalized.entity = sanitizeReservationProjection(source.entity, storeId);
  if (source.kind === "marketing_payment_projection") normalized.entity = sanitizePaymentProjection(source.entity, storeId);
  if (source.kind === "marketing_refund_projection") normalized.entity = sanitizeRefundProjection(source.entity);
  if (source.kind === "marketing_policy_projection") normalized.entity = sanitizePolicyProjection(source.entity);
  if (normalized.kind === "marketing_payment_projection"
    && (normalized.state !== "confirmed" || normalized.entity.status !== "confirmed" || normalized.revision !== 1)) {
    projectionInvalid("확정되지 않은 결제는 원결제 projection으로 사용할 수 없습니다.");
  }
  if (normalized.kind === "reservation_projection") {
    const scheduledState = normalized.state === "confirmed" || normalized.state === "restored";
    if (normalized.revision !== normalized.entity.version
      || (normalized.entity.status === "scheduled" && (!scheduledState || normalized.entity.cancellation !== null))
      || (normalized.entity.status === "cancelled" && (normalized.state !== "cancelled" || normalized.entity.cancellation === null))) {
      projectionInvalid("예약 상태 또는 버전이 projection과 일치하지 않습니다.");
    }
  }
  if (normalized.kind === "marketing_refund_projection") {
    const expectedState = normalized.entity.status === "rejected" ? "cancelled" : "confirmed";
    if (normalized.state !== expectedState) projectionInvalid("환불 상태와 projection 상태가 일치하지 않습니다.");
  }
  if (normalized.kind === "marketing_policy_projection") {
    const expectedState = normalized.entity.status === "archived" ? "cancelled" : "confirmed";
    if (normalized.state !== expectedState || normalized.revision !== normalized.entity.revision) {
      projectionInvalid("가격 정책 상태 또는 버전이 projection과 일치하지 않습니다.");
    }
  }
  const entityId = normalized.kind === "reservation_projection" ? normalized.entity.reservationId
    : normalized.kind === "marketing_payment_projection" ? normalized.entity.paymentId
      : normalized.kind === "marketing_refund_projection" ? normalized.entity.requestId
        : normalized.entity.policyId;
  if (normalized.entityId !== entityId) projectionInvalid("projection 업무 식별자가 본문과 일치하지 않습니다.");
  return normalized;
}

function initialize(db, realmId) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS operations (
      operation_id TEXT PRIMARY KEY,
      realm_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      envelope_json TEXT NOT NULL,
      ack_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS entity_heads (
      store_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      revision INTEGER NOT NULL,
      operation_id TEXT NOT NULL,
      change_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (store_id, entity_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS changes (
      server_seq INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      change_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (operation_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS changes_store_seq ON changes(store_id, server_seq);
    CREATE TABLE IF NOT EXISTS projection_changes (
      app_id TEXT NOT NULL,
      change_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      server_seq INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (app_id, store_id, change_id),
      FOREIGN KEY (server_seq) REFERENCES changes(server_seq)
    ) STRICT;
  `);
  const currentRealm = db.prepare("SELECT value FROM meta WHERE key='realm_id'").get()?.value ?? null;
  if (currentRealm && currentRealm !== realmId) throw new Error(`workroom hub realm mismatch: ${currentRealm}`);
  const currentVersion = Number(db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value ?? 0);
  if (currentVersion > MOBILE_WORKROOM_HUB_SCHEMA_VERSION) throw new Error("workroom hub schema is newer than this runtime");
  if (currentVersion < 3) {
    db.prepare("UPDATE entity_heads SET entity_id = kind || char(31) || entity_id WHERE instr(entity_id,char(31))=0").run();
  }
  if (currentVersion > 0 && currentVersion < 4) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE projection_changes RENAME TO projection_changes_v3;
      CREATE TABLE projection_changes (
        app_id TEXT NOT NULL,
        change_id TEXT NOT NULL,
        store_id TEXT NOT NULL,
        server_seq INTEGER NOT NULL,
        fingerprint TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (app_id, store_id, change_id),
        FOREIGN KEY (server_seq) REFERENCES changes(server_seq)
      ) STRICT;
      INSERT INTO projection_changes(app_id,change_id,store_id,server_seq,fingerprint,created_at)
        SELECT app_id,change_id,store_id,server_seq,fingerprint,created_at FROM projection_changes_v3;
      DROP TABLE projection_changes_v3;
      COMMIT;
    `);
  }
  db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('realm_id',?)").run(realmId);
  db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version',?)").run(String(MOBILE_WORKROOM_HUB_SCHEMA_VERSION));
}

function authenticatedActor(actor, expectedStoreId, operation, verifiedAt) {
  const staffId = String(actor?.id ?? actor?.staffId ?? "").trim();
  const role = String(actor?.role ?? "").trim();
  const storeId = String(actor?.storeId ?? "").trim();
  if (actor?.authenticated !== true || !staffId || !["therapist", "director", "hq"].includes(role)) {
    throw new MobileWorkroomError(MOBILE_WORKROOM_ERROR_CODES.AUTH_REQUIRED, "PC authority 직원 인증이 필요합니다.");
  }
  if (!storeId || storeId !== expectedStoreId) {
    throw new MobileWorkroomError(MOBILE_WORKROOM_ERROR_CODES.STORE_MISMATCH, "다른 매장의 업무 봉투를 처리할 수 없습니다.");
  }
  const authorizationId = String(actor?.authorizationId ?? operation?.author?.authorizationId ?? "").trim();
  const deviceId = String(actor?.deviceId ?? operation?.deviceId ?? "").trim();
  const authorizationMode = actor?.authorizationMode === "offline" ? "offline" : "online";
  if (!authorizationId || !deviceId || operation?.author?.authorizationId !== authorizationId
    || operation?.deviceId !== deviceId
    || (operation?.author?.authMode === "local") !== (authorizationMode === "offline")) {
    throw new MobileWorkroomError(MOBILE_WORKROOM_ERROR_CODES.AUTH_REQUIRED, "모바일 업무 원작성자 권한을 확인할 수 없습니다.");
  }
  return {
    staffId,
    displayName: String(actor?.displayName ?? staffId).trim() || staffId,
    role,
    storeId,
    employmentState: "active",
    trusted: true,
    deviceId,
    authorizationId,
    authorizationMode,
    verifiedAt: String(actor?.verifiedAt ?? verifiedAt),
  };
}

export function createMobileWorkroomHub({
  databasePath,
  realmId,
  now = () => new Date(),
} = {}) {
  const normalizedRealm = String(realmId ?? "").trim();
  if (!normalizedRealm) throw new TypeError("realmId is required");
  const db = new DatabaseSync(normalizePath(databasePath));
  initialize(db, normalizedRealm);
  function sourceOperationFor(change, expectedKind, storeId) {
    if (!change.sourceOperationId) return null;
    const operation = db.prepare("SELECT operation_id,store_id,entity_id,kind FROM operations WHERE operation_id=?")
      .get(change.sourceOperationId);
    if (!operation || operation.store_id !== storeId || operation.kind !== expectedKind) {
      projectionInvalid("원 모바일 작업과 projection을 연결할 수 없습니다.");
    }
    return operation;
  }

  function latestPaymentProjection(storeId, paymentId) {
    const rows = db.prepare("SELECT change_json FROM changes WHERE store_id=? ORDER BY server_seq DESC")
      .all(storeId);
    for (const row of rows) {
      const change = parse(row.change_json);
      if (change?.kind === "payment_projection" && change?.entity?.paymentId === paymentId) return change.entity;
      if (change?.kind === "refund_request" && change?.paymentProjection?.paymentId === paymentId) return change.paymentProjection;
    }
    return null;
  }

  function latestCanonicalProjection(storeId, projectionKind, projectionEntityId) {
    const rows = db.prepare("SELECT change_json FROM changes WHERE store_id=? ORDER BY server_seq DESC").all(storeId);
    for (const row of rows) {
      const change = parse(row.change_json);
      if (change?.projectionKind === projectionKind && change?.projectionEntityId === projectionEntityId) return change;
    }
    return null;
  }

  function assertProjectionRevision(storeId, change) {
    const latest = latestCanonicalProjection(storeId, change.kind, change.entityId);
    if (latest && change.revision <= latest.revision) projectionInvalid("이미 적용된 projection보다 새 버전이 필요합니다.");
    if (change.kind === "marketing_refund_projection") {
      const expected = latest ? latest.revision + 1 : 1;
      if (change.revision !== expected) projectionInvalid("환불 projection 버전이 연속되지 않습니다.");
    }
  }

  function refundProjectionHistory(storeId, paymentId, currentChange) {
    const rows = db.prepare("SELECT change_json FROM changes WHERE store_id=? AND kind='refund_request' ORDER BY server_seq")
      .all(storeId);
    const latest = new Map();
    for (const row of rows) {
      const value = parse(row.change_json);
      if (value?.projectionKind !== "marketing_refund_projection" || value?.entity?.paymentId !== paymentId) continue;
      const current = latest.get(value.entity.requestId);
      if (!current || value.revision > current.revision) latest.set(value.entity.requestId, value);
    }
    const prior = latest.get(currentChange.entity.requestId);
    if (!prior || currentChange.revision > prior.revision) latest.set(currentChange.entity.requestId, currentChange);
    return [...latest.values()];
  }

  function paymentBalanceAfterRefund(storeId, change) {
    const payment = latestPaymentProjection(storeId, change.entity.paymentId);
    if (!payment || payment.state !== "confirmed") projectionInvalid("환불 projection의 원결제 정보를 찾을 수 없습니다.");
    let confirmedRefundKRW = 0;
    let unresolvedRefundReservationKRW = 0;
    for (const refund of refundProjectionHistory(storeId, payment.paymentId, change)) {
      if (refund.entity.status === "refunded") confirmedRefundKRW += refund.entity.amountKRW;
      if (["pending", "submitted", "unknown"].includes(refund.entity.status)) {
        unresolvedRefundReservationKRW += refund.entity.amountKRW;
      }
    }
    if (!Number.isSafeInteger(confirmedRefundKRW) || !Number.isSafeInteger(unresolvedRefundReservationKRW)
      || confirmedRefundKRW + unresolvedRefundReservationKRW > payment.amountKRW) {
      projectionInvalid("환불 projection 합계가 원결제 금액을 넘습니다.");
    }
    return {
      ...payment,
      refundableKRW: payment.amountKRW - confirmedRefundKRW - unresolvedRefundReservationKRW,
      unresolvedRefundReservationKRW,
      revision: projectionInteger(payment.revision, "원결제 projection 버전", 1) + 1,
      state: "confirmed",
    };
  }

  function toMobileProjection(appId, storeId, change) {
    if (change.kind === "reservation_projection") {
      const source = sourceOperationFor(change, "reservation", storeId);
      const previous = latestCanonicalProjection(storeId, change.kind, change.entityId);
      return {
        entityId: source?.entity_id ?? previous?.entityId ?? change.entity.reservationId,
        kind: "reservation",
        entity: change.entity,
        state: change.entity.status === "cancelled" ? "cancelled" : "confirmed",
        visibility: "staff",
        paymentProjection: null,
      };
    }
    if (change.kind === "marketing_payment_projection") {
      sourceOperationFor(change, "payment_record", storeId);
      return {
        entityId: change.entity.paymentId,
        kind: "payment_projection",
        entity: {
          ...change.entity,
          refundableKRW: change.entity.amountKRW,
          unresolvedRefundReservationKRW: 0,
          revision: 1,
          state: "confirmed",
        },
        state: "confirmed",
        visibility: "staff",
        paymentProjection: null,
      };
    }
    if (change.kind === "marketing_refund_projection") {
      const source = sourceOperationFor(change, "refund_request", storeId);
      const previous = latestCanonicalProjection(storeId, change.kind, change.entityId);
      return {
        entityId: source?.entity_id ?? previous?.entityId ?? change.entity.requestId,
        kind: "refund_request",
        entity: change.entity,
        state: change.state,
        visibility: "staff",
        paymentProjection: paymentBalanceAfterRefund(storeId, change),
      };
    }
    return {
      entityId: change.entity.policyId,
      kind: "manager_policy_projection",
      entity: change.entity,
      state: change.state,
      visibility: "manager",
      paymentProjection: null,
    };
  }

  function appendProjection({ appId, realmId: requestRealmId, storeId, change } = {}) {
    const normalizedAppId = String(appId ?? "").trim();
    if (CANONICAL_PROJECTION_KINDS[normalizedAppId]) workroomRetired();
    const normalizedStoreId = String(storeId ?? "").trim();
    if (!CANONICAL_PROJECTION_KINDS[normalizedAppId] || requestRealmId !== normalizedRealm || !normalizedStoreId) projectionInvalid();
    const canonical = normalizeCanonicalProjection(normalizedAppId, normalizedStoreId, change);
    const changeId = canonical.changeId;
    const changeFingerprint = fingerprint({
      appId: normalizedAppId,
      realmId: normalizedRealm,
      storeId: normalizedStoreId,
      change: canonical,
    });
    const existing = db.prepare("SELECT server_seq,fingerprint FROM projection_changes WHERE app_id=? AND store_id=? AND change_id=?")
      .get(normalizedAppId, normalizedStoreId, changeId);
    if (existing) {
      if (existing.fingerprint !== changeFingerprint) {
        throw new MobileWorkroomError(MOBILE_WORKROOM_ERROR_CODES.OPERATION_IMMUTABLE_MISMATCH, "같은 changeId의 projection을 변경할 수 없습니다.");
      }
      return { accepted: true, duplicate: true, changeId, serverSeq: Number(existing.server_seq) };
    }
    assertProjectionRevision(normalizedStoreId, canonical);
    const mobile = toMobileProjection(normalizedAppId, normalizedStoreId, canonical);
    const operationId = `pc:${normalizedAppId}:${normalizedStoreId}:${changeId}`;
    const projected = {
      serverSeq: null,
      operationId,
      entityId: mobile.entityId,
      kind: mobile.kind,
      storeId: normalizedStoreId,
      actorId: `PC-${normalizedAppId.toUpperCase()}`,
      state: mobile.state,
      revision: canonical.revision,
      entity: mobile.entity,
      confirmation: null,
      errorCode: null,
      message: null,
      sourceOperationId: canonical.sourceOperationId,
      occurredAt: canonical.occurredAt,
      projectionKind: canonical.kind,
      projectionEntityId: canonical.entityId,
      visibility: mobile.visibility,
      paymentProjection: mobile.paymentProjection,
    };
    db.exec("BEGIN IMMEDIATE");
    try {
      const inserted = db.prepare("INSERT INTO changes(store_id,entity_id,kind,operation_id,change_json,created_at) VALUES(?,?,?,?,?,?)")
        .run(normalizedStoreId, projected.entityId, projected.kind, operationId, canonicalizeJson(projected), nowIso(now));
      projected.serverSeq = Number(inserted.lastInsertRowid);
      db.prepare("UPDATE changes SET change_json=? WHERE server_seq=?").run(canonicalizeJson(projected), projected.serverSeq);
      if (["reservation", "refund_request"].includes(projected.kind)) {
        db.prepare(`INSERT INTO entity_heads(store_id,entity_id,kind,revision,operation_id,change_json,updated_at)
          VALUES(?,?,?,?,?,?,?) ON CONFLICT(store_id,entity_id) DO UPDATE SET
          kind=excluded.kind,revision=excluded.revision,operation_id=excluded.operation_id,
          change_json=excluded.change_json,updated_at=excluded.updated_at
          WHERE excluded.revision >= entity_heads.revision`)
          .run(normalizedStoreId, entityHeadId(projected.kind, projected.entityId), projected.kind, projected.revision,
            operationId, canonicalizeJson(projected), nowIso(now));
      }
      db.prepare("INSERT INTO projection_changes(app_id,change_id,store_id,server_seq,fingerprint,created_at) VALUES(?,?,?,?,?,?)")
        .run(normalizedAppId, changeId, normalizedStoreId, projected.serverSeq, changeFingerprint, nowIso(now));
      db.exec("COMMIT");
      return { accepted: true, duplicate: false, changeId, serverSeq: projected.serverSeq };
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* original failure is authoritative */ }
      throw error;
    }
  }

  async function push({ operations = [], authenticatedActor: actor, deviceId } = {}) {
    if (!Array.isArray(operations) || operations.length > 100) {
      throw new MobileWorkroomError(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "업무 push는 100건 이하여야 합니다.");
    }
    const validatedOperations = [];
    for (const candidate of operations) {
      const operation = await assertValidMobileWorkroomOperation(candidate);
      validatedOperations.push(operation);
    }
    if (validatedOperations.length > 0) workroomRetired();
    return { acknowledgements: [] };
  }

  function pull({ afterServerSeq = 0, highWatermarkServerSeq = null, limit = 100, authenticatedActor: actor } = {}) {
    const storeId = String(actor?.storeId ?? "").trim();
    const actorRole = String(actor?.role ?? "");
    if (!actor?.authenticated || !String(actor?.staffId ?? actor?.id ?? "").trim()
      || !["therapist", "director", "hq"].includes(actorRole) || !storeId) {
      throw new MobileWorkroomError(MOBILE_WORKROOM_ERROR_CODES.AUTH_REQUIRED, "PC authority 직원 인증이 필요합니다.");
    }
    workroomRetired();
  }

  return Object.freeze({
    safetyBoundary: MOBILE_WORKROOM_HUB_SAFETY_BOUNDARY,
    readSchemaVersion() {
      const version = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value;
      if (version !== String(MOBILE_WORKROOM_HUB_SCHEMA_VERSION)) throw Object.assign(new Error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"), { code: "HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE" });
      return Number(version);
    },
    push,
    pull,
    appendProjection,
    installAuthorities(authorities = {}) {
      if (authorities && Object.values(authorities).some((authority) => authority != null)) workroomRetired();
      return Object.freeze({});
    },
    close() { db.close(); },
  });
}
