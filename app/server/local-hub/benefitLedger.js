import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { validateBenefitConsumption } from "../../src/domain/returnCyclesBenefits.js";
import { calculateBenefitUsage } from "../../src/domain/benefitUsage.js";
import { validateBenefitBaselineAdoption } from "./benefitBaselineAdoption.js";
import { validateBenefitBaselineSources } from "../../src/domain/benefitBaselineReview.js";
import { BENEFIT_SYNC_PAGE_BYTES } from "../../src/domain/benefitSyncProtocol.js";
import { materializeBenefitWriteBasis } from "../../src/domain/benefitWriteBasis.js";
import { validateBenefitResolution } from "../../src/domain/benefitResolution.js";
import { usesBenefitWarningPolicy, canReviewBenefitUsageWarning } from "../../src/domain/benefitUsagePolicy.js";
import {
  BenefitLedgerError, benefitAccountTerms, benefitHash, benefitJson, finiteBenefitValue, sameBenefitValue,
  validateReceivedBenefitTransaction,
} from "./benefitLedgerValidation.js";
import { createBenefitCustomerMemoCleanup, benefitValueMatchesCleanupProof,
  projectBenefitValueForCleanup, benefitCleanupRepresentation, validateBenefitCleanupReplay } from "./benefitCustomerMemoCleanup.js";
import { BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION } from "../../src/domain/benefitCustomerMemoCleanup.js";

export const BENEFIT_LEDGER_SCHEMA_VERSION = 5;
export const BENEFIT_LEDGER_BOUNDARY = Object.freeze({
  syntheticDataOnly: true, encryptedAtRest: false, networkEndpointEnabled: false,
  automaticTransmissionAllowed: false, nativeIntegrationReady: false,
});

const decode = row => row ? JSON.parse(row.json) : null;
const issue = (code, accountId = null, originalEntryId = null) => ({ code, accountId, originalEntryId });
const result = (status, issues = [], projections = [], comparedAccounts = []) => ({ status, code: issues[0]?.code ?? "NONE", issues, projections, comparedAccounts });

function atomic(db, action) {
  db.exec("BEGIN IMMEDIATE");
  try { const value = action(); db.exec("COMMIT"); return value; }
  catch (error) { try { db.exec("ROLLBACK"); } catch { /* Preserve the original error. */ } throw error; }
}

const GUARDED_WRITE_SIGNATURES = Object.freeze({
  benefit_received: ["received_seq", "transaction_id", "fingerprint", "customer_id", "device_id", "json", "received_at"],
  benefit_decisions: ["decision_seq", "transaction_id", "status", "json"],
  benefit_entries: ["entry_id", "account_id", "transaction_id", "json"],
  benefit_baselines: ["review_id", "fingerprint", "customer_id", "device_id", "json", "receipt_json", "adopted_at"],
  benefit_baseline_entries: ["entry_id", "account_id", "review_id", "json"],
  benefit_baseline_covered: ["transaction_id", "fingerprint", "review_id", "json"],
  benefit_sources: ["source_seq", "source_id", "device_id", "customer_id", "fingerprint", "binding_json", "json", "received_at"],
  benefit_changes: ["sequence", "customer_id", "kind", "record_id", "json"],
  benefit_customer_memo_cleanups: ["request_id", "customer_id", "target_hash", "request_hash", "state", "json", "created_at"],
});

export function benefitImmutableWriteSignature(table, row = {}) {
  const columns = GUARDED_WRITE_SIGNATURES[table];
  if (!columns) return null;
  if (row === null) return "";
  if (!columns.every(column => Object.hasOwn(row, column))) return null;
  return benefitJson(columns.map(column => row[column]));
}

export function recreateBenefitImmutableUpdateTrigger(db, table) {
  db.exec(`DROP TRIGGER IF EXISTS ${table}_no_UPDATE`);
  const columns = GUARDED_WRITE_SIGNATURES[table];
  if (!columns || table === "benefit_customer_memo_cleanups") {
    db.exec(`CREATE TRIGGER ${table}_no_UPDATE
      BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_BENEFIT_RECORD'); END;`);
    return;
  }
  const oldExpr = `json_array(${columns.map(column => `OLD.${column}`).join(", ")})`;
  const newExpr = `json_array(${columns.map(column => `NEW.${column}`).join(", ")})`;
  db.exec(`CREATE TRIGGER ${table}_no_UPDATE BEFORE UPDATE ON ${table}
    WHEN benefit_cleanup_write_allowed('${table}', CAST(${oldExpr} AS TEXT), CAST(${newExpr} AS TEXT)) != 1
    BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_BENEFIT_RECORD'); END;`);
}

function recreateBenefitCleanupJournalTriggers(db) {
  const table = "benefit_customer_memo_cleanups";
  const columns = GUARDED_WRITE_SIGNATURES[table];
  const oldExpr = `json_array(${columns.map(column => `OLD.${column}`).join(", ")})`;
  const newExpr = `json_array(${columns.map(column => `NEW.${column}`).join(", ")})`;
  db.exec(`DROP TRIGGER IF EXISTS ${table}_guard_insert`);
  db.exec(`DROP TRIGGER IF EXISTS ${table}_guard_update`);
  db.exec(`DROP TRIGGER IF EXISTS ${table}_no_DELETE`);
  db.exec(`DROP TRIGGER IF EXISTS ${table}_no_replace`);
  db.exec(`CREATE TRIGGER ${table}_guard_insert BEFORE INSERT ON ${table}
    WHEN benefit_cleanup_write_allowed('${table}', '', CAST(${newExpr} AS TEXT)) != 1
    BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_BENEFIT_RECORD'); END;`);
  db.exec(`CREATE TRIGGER ${table}_guard_update BEFORE UPDATE ON ${table}
    WHEN benefit_cleanup_write_allowed('${table}', CAST(${oldExpr} AS TEXT), CAST(${newExpr} AS TEXT)) != 1
    BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_BENEFIT_RECORD'); END;`);
  db.exec(`CREATE TRIGGER ${table}_no_DELETE BEFORE DELETE ON ${table}
    BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_BENEFIT_RECORD'); END;`);
}

function createImmutableUpdateAuthorizer() {
  let active = null;
  const key = (table, before, after) => benefitJson([table, before ? JSON.parse(before) : null, JSON.parse(after)]);
  const allow = (table, before, after) => {
    try { return active?.has(key(table, before, after)) ? 1 : 0; } catch { return 0; }
  };
  const authorize = (updates, action) => {
    if (!Array.isArray(updates) || typeof action !== "function") throw new BenefitLedgerError("BENEFIT_CLEANUP_UPDATE_AUTH_REQUIRED");
    if (active) throw new BenefitLedgerError("BENEFIT_CLEANUP_UPDATE_AUTH_REQUIRED");
    active = new Set(updates.map((update) => {
      const table = String(update?.table ?? "");
      const oldSignature = benefitImmutableWriteSignature(table, update?.oldRow ?? null);
      const newSignature = benefitImmutableWriteSignature(table, update?.newRow);
      if (!GUARDED_WRITE_SIGNATURES[table] || typeof oldSignature !== "string" || typeof newSignature !== "string") {
        throw new BenefitLedgerError("BENEFIT_CLEANUP_UPDATE_AUTH_REQUIRED");
      }
      return key(table, oldSignature, newSignature);
    }));
    try {
      const value = action();
      if (value && typeof value.then === "function") throw new BenefitLedgerError("BENEFIT_CLEANUP_UPDATE_AUTH_REQUIRED");
      return value;
    } finally {
      active = null;
    }
  };
  return { allow, authorize };
}

function initialize(db, realmId, storeId) {
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
  atomic(db, () => {
    db.exec("CREATE TABLE IF NOT EXISTS benefit_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    for (const [key, value] of Object.entries({ realm: realmId, store: storeId })) {
      const existing = db.prepare("SELECT value FROM benefit_meta WHERE key = ?").get(key);
      if (existing && existing.value !== value) throw new BenefitLedgerError("BENEFIT_DATABASE_SCOPE_MISMATCH");
      db.prepare("INSERT OR IGNORE INTO benefit_meta VALUES (?, ?)").run(key, value);
    }
    const oldVersion = db.prepare("SELECT value FROM benefit_meta WHERE key = 'version'").get()?.value;
    if (oldVersion && !["1", "2", "3", "4", String(BENEFIT_LEDGER_SCHEMA_VERSION)].includes(oldVersion)) throw new BenefitLedgerError("BENEFIT_DATABASE_SCOPE_MISMATCH");
    db.exec(`
      CREATE TABLE IF NOT EXISTS benefit_received (
        received_seq INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
        customer_id TEXT NOT NULL, device_id TEXT NOT NULL, json TEXT NOT NULL, received_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS benefit_decisions (
        decision_seq INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_id TEXT NOT NULL REFERENCES benefit_received(transaction_id),
        status TEXT NOT NULL CHECK(status IN ('applied', 'waiting', 'review')), json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS benefit_decisions_transaction ON benefit_decisions(transaction_id, decision_seq DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS benefit_decisions_resolution ON benefit_decisions(json_extract(json, '$.resolution.id')) WHERE json_extract(json, '$.resolution.id') IS NOT NULL;
      CREATE TABLE IF NOT EXISTS benefit_heads (
        account_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS benefit_entries (
        entry_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES benefit_heads(account_id),
        transaction_id TEXT NOT NULL REFERENCES benefit_received(transaction_id), json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS benefit_entries_account ON benefit_entries(account_id);
      CREATE TABLE IF NOT EXISTS benefit_bases (
        account_id TEXT NOT NULL REFERENCES benefit_heads(account_id), fingerprint TEXT NOT NULL,
        transaction_id TEXT NOT NULL REFERENCES benefit_received(transaction_id), PRIMARY KEY(account_id, fingerprint)
      );
      CREATE TABLE IF NOT EXISTS benefit_reversals (
        original_entry_id TEXT PRIMARY KEY REFERENCES benefit_entries(entry_id),
        transaction_id TEXT NOT NULL REFERENCES benefit_received(transaction_id)
      );
      CREATE TABLE IF NOT EXISTS benefit_baselines (
        review_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, customer_id TEXT NOT NULL,
        device_id TEXT NOT NULL, json TEXT NOT NULL, receipt_json TEXT NOT NULL, adopted_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS benefit_baseline_entries (
        entry_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES benefit_heads(account_id),
        review_id TEXT NOT NULL REFERENCES benefit_baselines(review_id), json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS benefit_baseline_entries_account ON benefit_baseline_entries(account_id);
      CREATE TABLE IF NOT EXISTS benefit_baseline_bases (
        account_id TEXT NOT NULL REFERENCES benefit_heads(account_id), fingerprint TEXT NOT NULL,
        review_id TEXT NOT NULL REFERENCES benefit_baselines(review_id), PRIMARY KEY(account_id, fingerprint)
      );
      CREATE TABLE IF NOT EXISTS benefit_baseline_covered (
        transaction_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
        review_id TEXT NOT NULL REFERENCES benefit_baselines(review_id), json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS benefit_baseline_reversals (
        original_entry_id TEXT PRIMARY KEY REFERENCES benefit_baseline_entries(entry_id),
        review_id TEXT REFERENCES benefit_baselines(review_id), transaction_id TEXT REFERENCES benefit_received(transaction_id),
        CHECK ((review_id IS NULL) != (transaction_id IS NULL))
      );
      CREATE TABLE IF NOT EXISTS benefit_sources (
        source_seq INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, device_id TEXT NOT NULL,
        customer_id TEXT NOT NULL, fingerprint TEXT NOT NULL, binding_json TEXT NOT NULL, json TEXT NOT NULL, received_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS benefit_sources_device ON benefit_sources(customer_id, device_id, source_seq DESC);
      CREATE TABLE IF NOT EXISTS benefit_changes (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, customer_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('baseline', 'transaction')), record_id TEXT NOT NULL,
        json TEXT NOT NULL, UNIQUE(kind, record_id)
      );
      CREATE INDEX IF NOT EXISTS benefit_changes_customer ON benefit_changes(customer_id, sequence);
      CREATE TABLE IF NOT EXISTS benefit_customer_memo_cleanups (
        request_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, target_hash TEXT NOT NULL,
        request_hash TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('processed', 'partial')),
        json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS benefit_customer_memo_cleanups_customer ON benefit_customer_memo_cleanups(customer_id, request_id);
    `);
    // Immutable originals and decisions must never be updated, even by a
    // future caller that accidentally uses an UPSERT or a cleanup statement.
    const immutableKeys = {
      benefit_received: ["transaction_id"], benefit_decisions: ["decision_seq"], benefit_entries: ["entry_id"],
      benefit_bases: ["account_id", "fingerprint"], benefit_reversals: ["original_entry_id"],
      benefit_baselines: ["review_id"], benefit_baseline_entries: ["entry_id"], benefit_baseline_bases: ["account_id", "fingerprint"],
      benefit_baseline_covered: ["transaction_id"], benefit_baseline_reversals: ["original_entry_id"],
      benefit_sources: ["source_seq"], benefit_changes: ["kind", "record_id"],
    };
    for (const [table, keys] of Object.entries(immutableKeys)) {
      recreateBenefitImmutableUpdateTrigger(db, table);
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_DELETE
        BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_BENEFIT_RECORD'); END;`);
      // REPLACE may skip DELETE triggers with SQLite's default recursive
      // trigger setting. Protect the insert side as well.
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_replace BEFORE INSERT ON ${table}
        WHEN EXISTS (SELECT 1 FROM ${table} WHERE ${keys.map(key => `${key} = NEW.${key}`).join(" AND ")})
        BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_BENEFIT_RECORD'); END;`);
    }
    recreateBenefitCleanupJournalTriggers(db);
    // One immutable event identity across normal reception and explicit legacy
    // adoption. Neither storage route may create a second copy under that ID.
    for (const [table, other] of [["benefit_entries", "benefit_baseline_entries"], ["benefit_baseline_entries", "benefit_entries"]]) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_cross_origin_id BEFORE INSERT ON ${table}
        WHEN EXISTS (SELECT 1 FROM ${other} WHERE entry_id = NEW.entry_id)
        BEGIN SELECT RAISE(ABORT, 'BENEFIT_ENTRY_ID_REUSED'); END;`);
    }
    if (oldVersion && Number(oldVersion) < 3) {
      // Add an index of already committed originals/decisions, not new money
      // movements. Old receipts and account revisions remain byte-for-byte.
      for (const row of db.prepare("SELECT * FROM benefit_baselines ORDER BY rowid").all()) {
        db.prepare("INSERT INTO benefit_changes(customer_id, kind, record_id, json) VALUES (?, 'baseline', ?, ?)")
          .run(row.customer_id, row.review_id, benefitJson({ kind: "baseline", original: JSON.parse(row.json), receipt: JSON.parse(row.receipt_json) }));
      }
      for (const row of db.prepare(`SELECT d.decision_seq, d.json AS receipt, r.customer_id, r.json AS original
        FROM benefit_decisions d JOIN benefit_received r USING(transaction_id) ORDER BY decision_seq`).all()) {
        db.prepare("INSERT INTO benefit_changes(customer_id, kind, record_id, json) VALUES (?, 'transaction', ?, ?)")
          .run(row.customer_id, `decision:${row.decision_seq}`, benefitJson({ kind: "transaction", original: JSON.parse(row.original), receipt: JSON.parse(row.receipt) }));
      }
    }
    db.prepare("INSERT INTO benefit_meta VALUES ('version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(String(BENEFIT_LEDGER_SCHEMA_VERSION));
  });
}

/**
 * Internal, synthetic PC receiving core. Read methods are INTERNAL; the
 * signed service is the only network-facing authority. Native queue wiring
 * is separate. authorize() is mandatory and
 * synchronous: its trusted caller must verify the signed payload, current
 * transport session, original author/approval grants and customer/store scope.
 * A journal's authenticated=true is never a substitute for that verification.
 * Read methods are internal storage methods, not unauthenticated API routes.
 */
export function createBenefitLedger({ databasePath = ":memory:", realmId, storeId, authorize, authorizeBaseline, authorizeSource, authorizeResolution, authorizeCleanup, now = () => new Date() } = {}) {
  if (![realmId, storeId].every(value => typeof value === "string" && value.trim() === value && value.length > 0)
    || typeof authorize !== "function") throw new BenefitLedgerError("BENEFIT_AUTHORIZER_REQUIRED");
  const path = databasePath === ":memory:" ? databasePath : resolve(databasePath);
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  const immutableUpdates = createImmutableUpdateAuthorizer();
  db.function("benefit_cleanup_write_allowed", { deterministic: false }, immutableUpdates.allow);
  try { initialize(db, realmId, storeId); } catch (error) { db.close(); throw error; }
  let closed = false;
  const clean = (value, customerId = value?.customerId) => projectBenefitValueForCleanup(db, value, customerId);
  const cleanJson = (value, customerId) => benefitJson(clean(value, customerId));
  const wireOriginal = (value, kind, recordId, fingerprint, customerId = value?.customerId) =>
    benefitCleanupRepresentation(db, value, { kind, recordId, fingerprint, customerId });
  const getHead = id => decode(db.prepare("SELECT json FROM benefit_heads WHERE account_id = ?").get(id));
  const getEntry = id => decode(db.prepare("SELECT json FROM benefit_entries WHERE entry_id = ? UNION ALL SELECT json FROM benefit_baseline_entries WHERE entry_id = ?").get(id, id));
  const getLatest = id => decode(db.prepare("SELECT json FROM benefit_decisions WHERE transaction_id = ? ORDER BY decision_seq DESC LIMIT 1").get(id));
  const getEntries = accountId => db.prepare(`SELECT json FROM benefit_baseline_entries WHERE account_id = ?
    UNION ALL SELECT json FROM benefit_entries WHERE account_id = ?`).all(accountId, accountId).map(decode);
  const getBaseline = id => db.prepare("SELECT * FROM benefit_baselines WHERE review_id = ?").get(id);
  const sourceRow = row => row ? { sequence: row.source_seq, fingerprint: row.fingerprint, deviceBinding: JSON.parse(row.binding_json),
    source: wireOriginal(JSON.parse(row.json), "source", row.source_id, row.fingerprint, row.customer_id), receivedAt: row.received_at } : null;
  const getLatestSource = (deviceId, customerId) => sourceRow(db.prepare(`SELECT * FROM benefit_sources
    WHERE device_id = ? AND customer_id = ? ORDER BY source_seq DESC LIMIT 1`).get(deviceId, customerId));
  const isReversed = id => Boolean(db.prepare(`SELECT 1 FROM benefit_reversals WHERE original_entry_id = ?
    UNION ALL SELECT 1 FROM benefit_baseline_reversals WHERE original_entry_id = ?`).get(id, id));
  const isKnownBase = (accountId, fingerprint) => Boolean(db.prepare(`SELECT 1 FROM benefit_bases WHERE account_id = ? AND fingerprint = ?
    UNION ALL SELECT 1 FROM benefit_baseline_bases WHERE account_id = ? AND fingerprint = ?`).get(accountId, fingerprint, accountId, fingerprint));

  function knownAccountBase(accountId, before, customerId) {
    if (isKnownBase(accountId, benefitHash(before))) return true;
    // Erasure changes only metadata in an already observed basis. Resolve that
    // basis through its owning accepted journal/review, not a caller's hash.
    const equal = value => value?.id === accountId && value.customerId === customerId
      && benefitValueMatchesCleanupProof(db, value, before, customerId);
    const transactions = db.prepare(`SELECT r.json FROM benefit_bases b
      JOIN benefit_received r USING(transaction_id) WHERE b.account_id = ? AND r.customer_id = ?`).all(accountId, customerId);
    if (transactions.some(row => JSON.parse(row.json).mutations.some(m => m.accountId === accountId && equal(m.after)))) return true;
    const reviews = db.prepare(`SELECT DISTINCT r.json FROM benefit_baseline_bases b
      JOIN benefit_baselines r USING(review_id) WHERE b.account_id = ? AND r.customer_id = ?`).all(accountId, customerId);
    return reviews.some(row => JSON.parse(row.json).originals.sources.some(source => source.accounts.some(equal)
      || source.transactions.some(tx => tx.mutations.some(m => m.accountId === accountId && (equal(m.before) || equal(m.after))))));
  }

  function receivedTransaction(input) {
    if (input?.representation !== BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION) return validateReceivedBenefitTransaction(input);
    const id = input.proof?.recordId;
    const known = typeof id === "string" ? db.prepare(`SELECT fingerprint, json FROM benefit_received WHERE transaction_id = ?
      UNION ALL SELECT fingerprint, json FROM benefit_baseline_covered WHERE transaction_id = ?`).get(id, id) : null;
    const checked = validateBenefitCleanupReplay(db, input, { realmId, storeId, kind: "transaction",
      stored: known ? JSON.parse(known.json) : null, fingerprint: known?.fingerprint });
    return { transaction: checked.value, json: checked.json, fingerprint: checked.fingerprint };
  }

  function recordChange(customerId, kind, recordId, original, receipt) {
    const json = cleanJson({ kind, original, receipt }, customerId);
    if (Buffer.byteLength(json) > BENEFIT_SYNC_PAGE_BYTES - 1024) throw new BenefitLedgerError("BENEFIT_CHANGE_TOO_LARGE");
    db.prepare("INSERT INTO benefit_changes(customer_id, kind, record_id, json) VALUES (?, ?, ?, ?)")
      .run(customerId, kind, recordId, json);
  }

  function publishSource(input, evidence) {
    if (typeof authorizeSource !== "function") throw new BenefitLedgerError("BENEFIT_SOURCE_AUTHORIZER_REQUIRED");
    const source = validateBenefitBaselineSources({ realmId, storeId, customerId: input?.customerId, sources: [input] }).sources[0];
    const fingerprint = benefitHash(source);
    const expected = { realmId, storeId, customerId: source.customerId, deviceId: source.deviceId, sourceId: source.sourceId, fingerprint };
    const check = () => {
      const proof = authorizeSource({ ...structuredClone(expected), source: structuredClone(source) }, evidence);
      if (!proof || typeof proof.then === "function" || !proof.deviceBinding
        || !sameBenefitValue(Object.fromEntries(Object.entries(proof).filter(([key]) => key !== "deviceBinding")), expected)
        || proof.deviceBinding.deviceId !== source.deviceId || proof.deviceBinding.storeId !== storeId) {
        throw new BenefitLedgerError("BENEFIT_SOURCE_AUTHORIZATION_REQUIRED");
      }
      return structuredClone(proof.deviceBinding);
    };
    const binding = check();
    return atomic(db, () => {
      const previous = getLatestSource(source.deviceId, source.customerId);
      if (previous?.fingerprint === fingerprint && sameBenefitValue(previous.deviceBinding, binding)) return previous;
      const checkedNow = now(), at = checkedNow instanceof Date ? checkedNow.toISOString() : new Date(checkedNow).toISOString();
      const sequence = Number(db.prepare(`INSERT INTO benefit_sources(source_id, device_id, customer_id, fingerprint, binding_json, json, received_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(source.sourceId, source.deviceId, source.customerId, fingerprint, benefitJson(binding), cleanJson(source), at).lastInsertRowid);
      if (!sameBenefitValue(check(), binding)) throw new BenefitLedgerError("BENEFIT_SOURCE_AUTHORIZATION_REQUIRED");
      return { sequence, fingerprint, source: wireOriginal(clean(source), "source", source.sourceId, fingerprint), receivedAt: at, deviceBinding: binding };
    });
  }

  function readPage(kind, customerId, { after = 0, limit = 20 } = {}) {
    if (typeof customerId !== "string" || !customerId.trim() || !Number.isSafeInteger(after) || after < 0
      || !Number.isInteger(limit) || limit < 1 || limit > 50) throw new BenefitLedgerError("INVALID_BENEFIT_CURSOR");
    const table = kind === "sources" ? "benefit_sources" : "benefit_changes", column = kind === "sources" ? "source_seq" : "sequence";
    const highWater = Number(db.prepare(`SELECT COALESCE(MAX(${column}), 0) AS n FROM ${table} WHERE customer_id = ?`).get(customerId).n);
    if (after > highWater) throw new BenefitLedgerError("BENEFIT_CURSOR_RESET_REQUIRED");
    // Freeze a high-water mark so concurrently published sources are not skipped.
    const latestOnly = kind === "sources" ? `AND t.source_seq = (SELECT MAX(s.source_seq) FROM benefit_sources s
      WHERE s.customer_id = t.customer_id AND s.device_id = t.device_id AND s.source_seq <= ?)` : "";
    const rows = db.prepare(`SELECT t.* FROM ${table} t WHERE customer_id = ? AND ${column} > ? AND ${column} <= ?
      ${latestOnly} ORDER BY ${column} LIMIT ?`).all(...[customerId, after, highWater, ...(kind === "sources" ? [highWater] : []), limit + 1]);
    const items = []; let bytes = 1024;
    for (const row of rows.slice(0, limit)) {
      const item = kind === "sources" ? sourceRow(row) : { sequence: row.sequence, ...JSON.parse(row.json) };
      if (kind !== "sources") item.original = wireOriginal(item.original, item.kind,
        item.original.id, item.receipt.fingerprint, customerId);
      const size = Buffer.byteLength(benefitJson(item));
      if (bytes + size > BENEFIT_SYNC_PAGE_BYTES) {
        if (!items.length) throw new BenefitLedgerError("BENEFIT_CHANGE_TOO_LARGE");
        break;
      }
      items.push(item); bytes += size;
    }
    const hasMore = rows.length > items.length;
    return { realmId, storeId, customerId, after, highWater, nextCursor: hasMore ? items.at(-1).sequence : highWater, hasMore, items };
  }

  function authorizeExact(tx, fingerprint, evidence) {
    const expected = {
      realmId, storeId, customerId: tx.customerId, deviceId: tx.deviceId, transactionId: tx.id, fingerprint,
      author: tx.author, negativeApprovalAuthor: tx.negativeApprovalAuthor,
    };
    // Pass detached values: an adapter cannot accidentally mutate stored data
    // or turn its normalization into a different author/payload.
    const verified = authorize({ ...structuredClone(expected), transaction: structuredClone(tx) }, evidence);
    if (!verified || typeof verified.then === "function" || !sameBenefitValue(verified, expected)) {
      throw new BenefitLedgerError("BENEFIT_AUTHORIZATION_REQUIRED");
    }
  }

  function verifyWriteBasis(tx, mutation, basis) {
    const invalid = { known: false, code: "BENEFIT_WRITE_BASIS_MISMATCH", waiting: false };
    const wait = { known: false, code: "BENEFIT_WRITE_BASIS_NOT_READY", waiting: true };
    const anchor = basis.anchor;
    const receipt = anchor.kind === "baseline" ? decodeReceipt(getBaseline(anchor.id))
      : decode(db.prepare("SELECT json FROM benefit_decisions WHERE transaction_id = ? AND decision_seq = ?")
        .get(anchor.id, anchor.decisionSeq));
    if (!receipt) return wait;
    if (receipt.fingerprint !== anchor.fingerprint || !["applied", "adopted"].includes(receipt.status)) return invalid;
    const projection = receipt.projections.find(p => p.accountId === mutation.accountId);
    if (!projection || projection.customerId !== tx.customerId) return invalid;
    const dependencies = [];
    for (const ref of basis.pending) {
      if (ref.transactionId === tx.id) return invalid;
      const stored = db.prepare("SELECT fingerprint, json FROM benefit_received WHERE transaction_id = ?").get(ref.transactionId);
      if (!stored) return wait;
      const original = JSON.parse(stored.json), decision = getLatest(ref.transactionId);
      if (stored.fingerprint !== ref.fingerprint || original.customerId !== tx.customerId || original.deviceId !== tx.deviceId
        || !original.mutations.some(m => m.accountId === mutation.accountId && m.before)) return invalid;
      if (!decision || decision.status === "waiting") return wait;
      if (decision.status !== "applied") return { ...invalid, code: "BENEFIT_WRITE_DEPENDENCY_REVIEW" };
      const applied = decision.projections.find(p => p.accountId === mutation.accountId);
      // A dependency already inside the anchor cannot be deducted a second
      // time in a fabricated writing snapshot. Baseline-covered is likewise not
      // a new delta, even when its ACK happened later.
      if (!applied || decision.code === "BASELINE_COVERED" || applied.serverRevision <= projection.serverRevision) return invalid;
      dependencies.push(original);
    }
    try {
      return benefitValueMatchesCleanupProof(db, materializeBenefitWriteBasis(projection, dependencies), mutation.before, tx.customerId)
        ? { known: true } : invalid;
    } catch { return invalid; }
  }
  function decodeReceipt(row) { return row ? JSON.parse(row.receipt_json) : null; }

  function project(tx, reviewedNegative = false, reviewedUsage = false) {
    const problems = [], missing = [], projections = [], comparedAccounts = [];
    for (const original of tx.references) {
      const known = getEntry(original.id);
      if (!known) missing.push(issue("ORIGINAL_ENTRY_NOT_READY", original.accountId, original.id));
      else if (!sameBenefitValue(known, original) && !benefitValueMatchesCleanupProof(db, known, original, tx.customerId)) problems.push(issue("ORIGINAL_ENTRY_MISMATCH", original.accountId, original.id));
      else if (isReversed(original.id)) {
        problems.push(issue("ALREADY_REVERSED", original.accountId, original.id));
      }
    }
    for (const entry of tx.entries) {
      if (getEntry(entry.id)) problems.push(issue("ENTRY_ID_REUSED", entry.accountId));
    }
    for (const mutation of tx.mutations) {
      const { accountId, before, after } = mutation;
      const head = getHead(accountId);
      const basis = tx.writeBases?.find(b => b.accountId === accountId);
      const basisResult = basis ? verifyWriteBasis(tx, mutation, basis) : null;
      const knownBase = basisResult ? basisResult.known : before
        ? Boolean(head && knownAccountBase(accountId, before, tx.customerId))
        : head === null;
      // Preserve the actual comparison for later explicit review. Do not
      // disclose another customer's account in a forged/colliding request.
      comparedAccounts.push({ accountId, head: head?.customerId === tx.customerId ? head : null, knownBase });
      if (!before) {
        if (head) problems.push(issue("ACCOUNT_ALREADY_REGISTERED", accountId));
        else projections.push({ accountId, customerId: tx.customerId, registrationAccount: after,
          currentValue: after.initialValue, serverRevision: 1, beforeValue: null });
        continue;
      }
      if (!head) { missing.push(issue("ACCOUNT_BASELINE_NOT_READY", accountId)); continue; }
      if (head.customerId !== tx.customerId || !sameBenefitValue(benefitAccountTerms(head.registrationAccount), benefitAccountTerms(clean(before, tx.customerId)))) {
        problems.push(issue("ACCOUNT_TERMS_MISMATCH", accountId)); continue;
      }
      if (!knownBase) {
        (basisResult && !basisResult.waiting ? problems : missing)
          .push(issue(basisResult?.code ?? "ACCOUNT_BASELINE_NOT_READY", accountId)); continue;
      }
      let value = head.currentValue;
      const history = getEntries(accountId), projectedHistory = [...history];
      for (const entry of tx.entries.filter(e => e.accountId === accountId)) {
        // Cancellation usage belongs to the ORIGINAL service month, not the
        // date the reversal arrived. Otherwise undoing September use in October
        // could incorrectly free another October use.
        if (["consume", "correct"].includes(entry.action) && entry.usageDelta > 0) {
          try {
            const usage = calculateBenefitUsage(projectedHistory, accountId, entry.occurredAt);
            validateBenefitConsumption(head.registrationAccount, { quantity: entry.usageDelta, occurredAt: entry.occurredAt,
              programId: entry.programId, monthlyUsed: usage.monthly, periodUsed: usage.period, usageWarning: usesBenefitWarningPolicy(tx) || reviewedUsage });
          } catch (error) { problems.push(issue(error.code ?? "INVALID_BENEFIT_TRANSACTION", accountId)); }
        }
        value += entry.delta;
        projectedHistory.push(entry);
      }
      if (!finiteBenefitValue(value) || !Number.isSafeInteger(head.serverRevision + 1)) problems.push(issue("BENEFIT_VALUE_OUT_OF_RANGE", accountId));
      if (value < 0) {
        const approved = tx.entries.filter(e => e.accountId === accountId).some(e => e.approval);
        // A manager's original negative approval is bounded by the exact
        // originally approved closing amount. It cannot cover extra offline use.
        if (!reviewedNegative && !usesBenefitWarningPolicy(tx) && (!approved || value < after.currentValue)) problems.push(issue("INSUFFICIENT_BENEFIT", accountId));
      }
      projections.push({ ...head, currentValue: value, serverRevision: head.serverRevision + 1, beforeValue: head.currentValue });
    }
    if (problems.length) return result("review", problems, [], comparedAccounts);
    if (missing.length) return result("waiting", missing, [], comparedAccounts);
    return result("applied", [], projections);
  }

  function applyEntries(tx, projections) {
    for (const projection of projections) {
      const { beforeValue: _beforeValue, ...head } = projection;
      db.prepare(`INSERT INTO benefit_heads VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET json = excluded.json`)
        .run(head.accountId, head.customerId, cleanJson(head));
    }
    for (const entry of tx.entries) db.prepare("INSERT INTO benefit_entries VALUES (?, ?, ?, ?)").run(entry.id, entry.accountId, tx.id, cleanJson(entry));
    for (const mutation of tx.mutations) db.prepare("INSERT OR IGNORE INTO benefit_bases VALUES (?, ?, ?)").run(mutation.accountId, benefitHash(mutation.after), tx.id);
    for (const original of tx.references) {
      if (db.prepare("SELECT 1 FROM benefit_baseline_entries WHERE entry_id = ?").get(original.id)) db.prepare("INSERT INTO benefit_baseline_reversals VALUES (?, NULL, ?)").run(original.id, tx.id);
      else db.prepare("INSERT INTO benefit_reversals VALUES (?, ?)").run(original.id, tx.id);
    }
  }
  function resolveReview(input, resolutionInput, evidence) {
    const { transaction, fingerprint } = receivedTransaction(input);
    const resolution = validateBenefitResolution(resolutionInput, transaction);
    const proof = { realmId, storeId, customerId: transaction.customerId, resolutionId: resolution.id, fingerprint: benefitHash(resolution), deviceId: resolution.deviceId };
    const check = () => {
      if (typeof authorizeResolution !== "function" || !sameBenefitValue(authorizeResolution({ ...proof, resolution }, evidence), proof)) throw new BenefitLedgerError("BENEFIT_RESOLUTION_AUTH_REQUIRED");
    };
    check();
    return atomic(db, () => {
      const stored = db.prepare("SELECT * FROM benefit_received WHERE transaction_id = ?").get(transaction.id);
      if (!stored || stored.fingerprint !== fingerprint || transaction.storeId !== storeId || resolution.transactionFingerprint !== fingerprint) throw new BenefitLedgerError("BENEFIT_ORIGINAL_MISMATCH");
      const previousResolution = decode(db.prepare("SELECT json FROM benefit_decisions WHERE json_extract(json, '$.resolution.id') = ?").get(resolution.id));
      if (previousResolution) {
        if (!benefitValueMatchesCleanupProof(db, previousResolution.resolution, resolution, transaction.customerId)
          || previousResolution.transactionId !== transaction.id) throw new BenefitLedgerError("BENEFIT_RESOLUTION_ID_REUSED");
        return previousResolution;
      }
      const previous = getLatest(transaction.id), heads = transaction.mutations.map(m => ({ accountId: m.accountId, head: getHead(m.accountId) }));
      if (previous?.status !== "review" || previous.resolution || previous.decisionSeq !== resolution.previousDecisionSeq
        || !benefitValueMatchesCleanupProof(db, heads, resolution.heads, transaction.customerId)) throw new BenefitLedgerError("BENEFIT_REVIEW_CHANGED");
      const usageReview = resolution.version === 2;
      if (usageReview && !canReviewBenefitUsageWarning({ transaction, receipt: previous })) throw new BenefitLedgerError("INVALID_BENEFIT_RESOLUTION");
      let decision;
      if (resolution.choice === "keep-pc") decision = result("review", [issue(usageReview ? "USAGE_KEPT_PC" : "MANAGER_KEPT_PC")]);
      else {
        decision = project(transaction, resolution.allowNegative, usageReview);
        if (decision.status !== "applied") throw new BenefitLedgerError(decision.code);
        decision.code = usageReview ? "USAGE_ACCEPTED" : "MANAGER_ACCEPTED";
        applyEntries(transaction, decision.projections);
      }
      const decisionSeq = Number(db.prepare("SELECT COALESCE(MAX(decision_seq), 0) + 1 AS next FROM benefit_decisions").get().next);
      const receipt = { version: 1, realmId, storeId, transactionId: transaction.id, fingerprint, receivedSeq: previous.receivedSeq, decisionSeq,
        decidedAt: new Date(now()).toISOString(), ...decision, resolution };
      db.prepare("INSERT INTO benefit_decisions VALUES (?, ?, ?, ?)").run(decisionSeq, transaction.id, receipt.status, cleanJson(receipt, transaction.customerId));
      recordChange(transaction.customerId, "transaction", `decision:${decisionSeq}`, transaction, receipt); check(); return clean(receipt, transaction.customerId);
    });
  }
  function receive(input, evidence) {
    const { transaction: tx, json, fingerprint } = receivedTransaction(input);
    if (tx.storeId !== storeId) throw new BenefitLedgerError("BENEFIT_STORE_MISMATCH");
    authorizeExact(tx, fingerprint, evidence);
    return atomic(db, () => {
      const existing = db.prepare("SELECT * FROM benefit_received WHERE transaction_id = ?").get(tx.id);
      if (existing && (existing.fingerprint !== fingerprint || (existing.json !== json
        && !benefitValueMatchesCleanupProof(db, JSON.parse(existing.json), tx, tx.customerId)))) throw new BenefitLedgerError("BENEFIT_TRANSACTION_ID_REUSED");
      const previous = existing ? getLatest(tx.id) : null;
      if (previous && previous.status !== "waiting") return previous;
      let covered = db.prepare("SELECT * FROM benefit_baseline_covered WHERE transaction_id = ?").get(tx.id);
      if (covered && (covered.fingerprint !== fingerprint || !benefitValueMatchesCleanupProof(db, JSON.parse(covered.json), tx, tx.customerId))) throw new BenefitLedgerError("BENEFIT_TRANSACTION_ID_REUSED");
      let newlyCovered = false;
      if (!covered) {
        const adoptedEntries = tx.entries.map(e => db.prepare("SELECT review_id, json FROM benefit_baseline_entries WHERE entry_id = ?").get(e.id));
        if (adoptedEntries.every((row, index) => row && (sameBenefitValue(JSON.parse(row.json), tx.entries[index])
          || benefitValueMatchesCleanupProof(db, JSON.parse(row.json), tx.entries[index], tx.customerId)))
          && new Set(adoptedEntries.map(row => row.review_id)).size === 1
          && tx.references.every(e => benefitValueMatchesCleanupProof(db, getEntry(e.id), e, tx.customerId))
          && tx.mutations.every(m => getHead(m.accountId)?.customerId === tx.customerId
            && sameBenefitValue(benefitAccountTerms(getHead(m.accountId).registrationAccount), benefitAccountTerms(clean(m.after, tx.customerId))))) {
          // A genuine signed journal may arrive after a legacy snapshot that
          // contained its exact events but no journal. Acknowledge those events
          // without synthesizing the missing historical transaction or granting
          // any new, unobserved account baseline from it.
          const origin = getBaseline(adoptedEntries[0].review_id), originals = JSON.parse(origin.json).originals;
          if (!tx.purchase || originals.sources.some(s => s.purchases.some(p => benefitValueMatchesCleanupProof(db, p, tx.purchase, tx.customerId)))) {
            covered = { review_id: origin.review_id }; newlyCovered = true;
          }
        }
      }
      const decision = covered
        ? { ...result("applied", [], tx.mutations.map(m => { const head = getHead(m.accountId); return { ...head, beforeValue: head.currentValue }; })),
          code: "BASELINE_COVERED", baselineReviewId: covered.review_id }
        : project(tx);
      if (previous && previous.status === decision.status && sameBenefitValue(previous.issues, decision.issues)
        && sameBenefitValue(previous.comparedAccounts, decision.comparedAccounts)) return previous;
      const checkedNow = now();
      const at = checkedNow instanceof Date ? checkedNow.toISOString() : new Date(checkedNow).toISOString();
      let receivedSeq = existing?.received_seq;
      if (!existing) receivedSeq = Number(db.prepare(`INSERT INTO benefit_received
        (transaction_id, fingerprint, customer_id, device_id, json, received_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(tx.id, fingerprint, tx.customerId, tx.deviceId, cleanJson(tx), at).lastInsertRowid);
      if (newlyCovered) db.prepare("INSERT INTO benefit_baseline_covered VALUES (?, ?, ?, ?)").run(tx.id, fingerprint, covered.review_id, cleanJson(tx));
      // Sequence is dedicated to this ledger, not the chart/program pull cursor.
      const decisionSeq = Number(db.prepare("SELECT COALESCE(MAX(decision_seq), 0) + 1 AS next FROM benefit_decisions").get().next);
      const receipt = { version: 1, realmId, storeId, transactionId: tx.id, fingerprint, receivedSeq, decisionSeq, decidedAt: at, ...decision };
      if (decision.status === "applied" && !covered) {
        for (const projection of decision.projections) {
          const { beforeValue: _beforeValue, ...head } = projection;
          db.prepare(`INSERT INTO benefit_heads VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET json = excluded.json`)
            .run(head.accountId, head.customerId, cleanJson(head));
        }
        for (const entry of tx.entries) db.prepare("INSERT INTO benefit_entries VALUES (?, ?, ?, ?)").run(entry.id, entry.accountId, tx.id, cleanJson(entry));
        for (const mutation of tx.mutations) db.prepare("INSERT OR IGNORE INTO benefit_bases VALUES (?, ?, ?)").run(mutation.accountId, benefitHash(mutation.after), tx.id);
        for (const original of tx.references) {
          if (db.prepare("SELECT 1 FROM benefit_baseline_entries WHERE entry_id = ?").get(original.id)) {
            db.prepare("INSERT INTO benefit_baseline_reversals VALUES (?, NULL, ?)").run(original.id, tx.id);
          } else db.prepare("INSERT INTO benefit_reversals VALUES (?, ?)").run(original.id, tx.id);
        }
      }
      db.prepare("INSERT INTO benefit_decisions VALUES (?, ?, ?, ?)").run(decisionSeq, tx.id, decision.status, cleanJson(receipt, tx.customerId));
      recordChange(tx.customerId, "transaction", `decision:${decisionSeq}`, tx, receipt);
      // Recheck the current registration/session at the commit boundary; losing
      // authority rolls back the original, every account, every event and ACK.
      authorizeExact(tx, fingerprint, evidence);
      return clean(receipt, tx.customerId);
    });
  }

  function authorizeBaselineExact(validated, evidence) {
    if (typeof authorizeBaseline !== "function") throw new BenefitLedgerError("BENEFIT_BASELINE_AUTHORIZER_REQUIRED");
    const { review, fingerprint } = validated;
    const expected = { realmId, storeId, customerId: review.customerId, deviceId: review.deviceId,
      reviewId: review.id, fingerprint, reviewer: review.reviewer,
      sourceFingerprints: review.originals.sources.map(source => ({ sourceId: source.sourceId, deviceId: source.deviceId,
        kind: source.kind, fingerprint: benefitHash(source) })) };
    const verified = authorizeBaseline({ ...structuredClone(expected), review: structuredClone(review) }, evidence);
    if (!verified || typeof verified.then === "function" || !sameBenefitValue(verified, expected)) {
      throw new BenefitLedgerError("BENEFIT_BASELINE_AUTHORIZATION_REQUIRED");
    }
  }

  function adoptBaseline(input, evidence) {
    if (input?.representation === BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION) {
      return atomic(db, () => {
        const previous = typeof input.proof?.recordId === "string" ? getBaseline(input.proof.recordId) : null;
        const checked = validateBenefitCleanupReplay(db, input, { realmId, storeId, kind: "baseline",
          stored: previous ? JSON.parse(previous.json) : null, fingerprint: previous?.fingerprint });
        const validated = { review: checked.value, fingerprint: checked.fingerprint };
        authorizeBaselineExact(validated, evidence);
        const receipt = JSON.parse(previous.receipt_json);
        authorizeBaselineExact(validated, evidence);
        return receipt;
      });
    }
    const validated = validateBenefitBaselineAdoption(input), { review, fingerprint, accounts, entries, bases, covered, reversals } = validated;
    if (review.realmId !== realmId || review.storeId !== storeId) throw new BenefitLedgerError("BENEFIT_BASELINE_SCOPE_MISMATCH");
    authorizeBaselineExact(validated, evidence);
    return atomic(db, () => {
      const previous = getBaseline(review.id);
      if (previous) {
        if (previous.fingerprint !== fingerprint || !benefitValueMatchesCleanupProof(db, JSON.parse(previous.json), review, review.customerId)) throw new BenefitLedgerError("BENEFIT_BASELINE_ID_REUSED");
        return JSON.parse(previous.receipt_json);
      }
      // Explicit adoption initializes missing accounts only. No existing PC
      // account can be reset by a newly prepared or reordered legacy review.
      if (accounts.some(account => getHead(account.id))) throw new BenefitLedgerError("BENEFIT_BASELINE_ACCOUNT_EXISTS");
      if (entries.some(entry => getEntry(entry.id))) throw new BenefitLedgerError("BENEFIT_BASELINE_ENTRY_ID_REUSED");
      for (const tx of covered) {
        const known = db.prepare(`SELECT fingerprint, json FROM benefit_received WHERE transaction_id = ?
          UNION ALL SELECT fingerprint, json FROM benefit_baseline_covered WHERE transaction_id = ?`).all(tx.transaction.id, tx.transaction.id);
        if (known.some(row => row.fingerprint !== tx.fingerprint || (row.json !== tx.json
          && !benefitValueMatchesCleanupProof(db, JSON.parse(row.json), tx.transaction, tx.transaction.customerId)))) throw new BenefitLedgerError("BENEFIT_TRANSACTION_ID_REUSED");
        if (known.length && getLatest(tx.transaction.id)?.status !== "waiting") throw new BenefitLedgerError("BENEFIT_BASELINE_TRANSACTION_ALREADY_DECIDED");
      }
      const checkedNow = now(), at = checkedNow instanceof Date ? checkedNow.toISOString() : new Date(checkedNow).toISOString();
      const projections = accounts.map(account => ({ accountId: account.id, customerId: review.customerId,
        registrationAccount: account, currentValue: account.currentValue, serverRevision: 1, baselineReviewId: review.id }));
      const receipt = { version: 1, realmId, storeId, reviewId: review.id, fingerprint, adoptedAt: at,
        status: "adopted", projections, coveredTransactions: covered.map(tx => ({ transactionId: tx.transaction.id, fingerprint: tx.fingerprint })),
        deferredAccountIds: review.selections.filter(s => s.status === "deferred").map(s => s.accountId) };
      db.prepare("INSERT INTO benefit_baselines VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(review.id, fingerprint, review.customerId, review.deviceId, cleanJson(review), cleanJson(receipt, review.customerId), at);
      for (const head of projections) db.prepare("INSERT INTO benefit_heads VALUES (?, ?, ?)").run(head.accountId, head.customerId, cleanJson(head));
      for (const entry of entries) db.prepare("INSERT INTO benefit_baseline_entries VALUES (?, ?, ?, ?)").run(entry.id, entry.accountId, review.id, cleanJson(entry));
      for (const base of bases) db.prepare("INSERT INTO benefit_baseline_bases VALUES (?, ?, ?)").run(base.accountId, base.fingerprint, review.id);
      for (const tx of covered) db.prepare("INSERT INTO benefit_baseline_covered VALUES (?, ?, ?, ?)").run(tx.transaction.id, tx.fingerprint, review.id, cleanJson(tx.transaction));
      for (const entryId of reversals) db.prepare("INSERT INTO benefit_baseline_reversals VALUES (?, ?, NULL)").run(entryId, review.id);
      recordChange(review.customerId, "baseline", review.id, review, receipt);
      authorizeBaselineExact(validated, evidence);
      return clean(receipt, review.customerId);
    });
  }

  const cleanupService = createBenefitCustomerMemoCleanup({ db, realmId, storeId, authorizeCleanup, now, authorizeUpdates: immutableUpdates.authorize, runAtomic: atomic });

  return Object.freeze({
    resolveReview,
    readSchemaVersion() {
      const version = db.prepare("SELECT value FROM benefit_meta WHERE key='version'").get()?.value;
      if (version !== String(BENEFIT_LEDGER_SCHEMA_VERSION)) throw Object.assign(new Error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"), { code: "HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE" });
      return Number(version);
    },
    realmId, storeId, databasePath: path, safetyBoundary: BENEFIT_LEDGER_BOUNDARY, receive, adoptBaseline, publishSource, getLatestSource,
    processCustomerDataRequest: cleanupService.process, customerDataRequestStatus: cleanupService.status,
    customerDataRequestReceipts: cleanupService.list,
    listSources: (customerId, options) => readPage("sources", customerId, options),
    getSourceManifest: customerId => db.prepare(`SELECT source_id, device_id, fingerprint FROM benefit_sources t
      WHERE customer_id = ? AND source_seq = (SELECT MAX(s.source_seq) FROM benefit_sources s
      WHERE s.customer_id = t.customer_id AND s.device_id = t.device_id) ORDER BY device_id`).all(customerId)
      .map(row => ({ sourceId: row.source_id, deviceId: row.device_id, fingerprint: row.fingerprint })),
    pull: (customerId, options) => readPage("changes", customerId, options),
    getAccount: getHead, getEntry, getEntries, getReceipt: getLatest,
    getOriginal: id => { const row = db.prepare("SELECT * FROM benefit_received WHERE transaction_id = ?").get(id);
      return row ? wireOriginal(decode(row), "transaction", id, row.fingerprint, row.customer_id) : null; },
    getBaselineOriginal: id => { const row = getBaseline(id);
      return row ? wireOriginal(decode(row), "baseline", id, row.fingerprint, row.customer_id) : null; },
    getBaselineReceipt: id => { const row = getBaseline(id); return row ? JSON.parse(row.receipt_json) : null; },
    getDecisions: id => db.prepare("SELECT json FROM benefit_decisions WHERE transaction_id = ? ORDER BY decision_seq").all(id).map(decode),
    listAttention: () => db.prepare(`SELECT d.json FROM benefit_decisions d
      WHERE d.decision_seq = (SELECT MAX(latest.decision_seq) FROM benefit_decisions latest WHERE latest.transaction_id = d.transaction_id)
      AND d.status != 'applied' AND json_extract(d.json, '$.resolution') IS NULL ORDER BY d.decision_seq`).all().map(decode),
    close() { if (!closed) { db.close(); closed = true; } },
  });
}
