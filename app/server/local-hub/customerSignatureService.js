import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { inflateSync } from "node:zlib";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { shopDateKey } from "../../src/shopDate.js";
import {
  CustomerSignatureError, CUSTOMER_SIGNATURE_REQUEST_MAX_BYTES, calculateCustomerSignatureRetention,
  customerSignatureId, normalizeCustomerConsentDocument, signatureFail, validateCustomerSignaturePng,
  validateCustomerSignatureRequest,
} from "../../src/domain/customerSignatures.js";

const hash = value => createHash("sha256").update(canonicalizeJson(value)).digest("hex");
const clone = value => JSON.parse(canonicalizeJson(value));
// An overview's read clock is informational. Re-reading the same revision after
// a lost reply must recover the first immutable document, not reject its ID.
// Every customer, financial, history and revision field still participates.
const requestHash = (action, input) => hash({ action, input: action === 'prepare' && input.customerStatement
  ? { ...input, customerStatement: { ...input.customerStatement, capturedAt: null } } : input });
const PC_ACTIONS = new Set(["prepare", "list", "read", "end"]);
const PHONE_ACTIONS = new Set(["status", "submit", "phone-end"]);
const decode = value => value ? JSON.parse(value) : null;
const fail = signatureFail;
const safeString = (value, maximum = 512) => typeof value === "string" && value.trim() && value.length <= maximum;
const CONSENT_CONTENT_FIELDS = ["kind", "wordingVersion", "title", "customer", "storeName", "operator", "sections", "choices", "requiresGuardian", "retention", "notice"];

function requiresGuardian(customer, at) {
  if (customer.birth !== undefined && customer.birth !== null && customer.birth !== "") {
    const raw = String(customer.birth), birth = /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}` : raw;
    const parsed = new Date(`${birth}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birth) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== birth) fail("CUSTOMER_SIGNATURE_CUSTOMER_UNAVAILABLE");
    const today = new Date(new Date(at).getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (birth > today) fail("CUSTOMER_SIGNATURE_CUSTOMER_UNAVAILABLE");
    const years = Number(today.slice(0, 4)) - Number(birth.slice(0, 4)) - (today.slice(5) < birth.slice(5) ? 1 : 0);
    return years < 14;
  }
  return typeof customer.age === "number" && Number.isFinite(customer.age) && customer.age >= 0 && customer.age < 14;
}

function checkPngData(value) {
  const image = validateCustomerSignaturePng(value), png = Buffer.from(value.split(",")[1], "base64"), chunks = [];
  let colorType, offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset), type = png.toString("ascii", offset + 4, offset + 8);
    if (type === "IHDR") colorType = png[offset + 17];
    if (type === "IDAT") chunks.push(png.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  const stride = image.width * (colorType === 6 ? 4 : 3) + 1, expected = stride * image.height;
  try {
    const pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: expected });
    if (pixels.length !== expected) throw new Error("size");
    for (let row = 0; row < image.height; row++) if (pixels[row * stride] > 4) throw new Error("filter");
  } catch { fail("CUSTOMER_SIGNATURE_PNG_INVALID", "서명 그림을 다시 그려주세요."); }
}

function benefitItems(basis, customerId, storeId, entryIds) {
  if (basis?.storeId !== storeId || basis.customerId !== customerId || !Array.isArray(basis.entryIds)
    || canonicalizeJson([...basis.entryIds].sort()) !== canonicalizeJson([...entryIds].sort())
    || !Array.isArray(basis.items) || basis.items.length !== entryIds.length || !basis.proof) fail("CUSTOMER_SIGNATURE_BASIS_INVALID");
  const allowed = ["entryId", "accountId", "accountName", "benefitType", "unit", "programName", "occurredAt", "delta", "usageDelta", "balanceBefore", "balanceAfter"];
  const items = basis.items.map(item => {
    if (!item || Object.keys(item).some(key => !allowed.includes(key))
      || !entryIds.includes(item.entryId) || !safeString(item.accountId) || !safeString(item.accountName, 200)
      || !safeString(item.benefitType, 50) || !safeString(item.unit, 30)
      || !(item.programName === null || (typeof item.programName === "string" && item.programName.length <= 500))
      || !Number.isFinite(Date.parse(item.occurredAt))
      || [item.delta, item.balanceBefore, item.balanceAfter].some(n => typeof n !== "number" || !Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER)
      || (item.usageDelta !== undefined && (typeof item.usageDelta !== "number" || !Number.isFinite(item.usageDelta) || item.usageDelta < 0))
      || !(item.delta < 0 || item.usageDelta > 0)) fail("CUSTOMER_SIGNATURE_BASIS_INVALID");
    return clone(item);
  });
  if (new Set(items.map(item => item.entryId)).size !== items.length) fail("CUSTOMER_SIGNATURE_BASIS_INVALID");
  return items;
}

// Keep the same private table and all cleanup/backup readers. Only widen its
// document-kind constraint, atomically, preserving rows, indexes and triggers.
function ensureLedgerSignatureKind(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='customer_signature_documents'").get();
  if (!row || row.sql.includes("'ledger_ack'")) return;
  const pattern = /CHECK\s*\(kind\s+IN\s*\('privacy_consent'\s*,\s*'benefit_ack'\)\)/i;
  if (!pattern.test(row.sql)) fail('CUSTOMER_SIGNATURE_CONFIGURATION_INVALID');
  const objects = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='customer_signature_documents' AND type IN ('index','trigger') AND sql IS NOT NULL").all();
  const before = hash(db.prepare('SELECT * FROM customer_signature_documents ORDER BY id').all());
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('ALTER TABLE customer_signature_documents RENAME TO customer_signature_documents_kind_v1');
    db.exec(row.sql.replace(pattern,"CHECK(kind IN ('privacy_consent','benefit_ack','ledger_ack'))"));
    db.exec('INSERT INTO customer_signature_documents SELECT * FROM customer_signature_documents_kind_v1');
    if (before !== hash(db.prepare('SELECT * FROM customer_signature_documents ORDER BY id').all())) fail('CUSTOMER_SIGNATURE_STORAGE_FAILED');
    db.exec('DROP TABLE customer_signature_documents_kind_v1');
    for (const object of objects) db.exec(object.sql);
    db.exec('COMMIT');
  } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
}

/** Local store-PC authority only. These tables never enter record_heads,
 * change_log, sync operations or HQ outboxes. The existing encrypted PC archive
 * snapshots this SQLite file, so documents and signatures restore together.
 * Transport callers verify grants/device bindings and supply assertCurrent.
 */
export function createCustomerSignatureService({ databasePath = ":memory:", storeId, realmId,
  readCustomer, readBenefitBasis, readConsentDocument = null, beforeTabletHandoff, now = () => new Date() } = {}) {
  if (!safeString(storeId) || !safeString(realmId) || typeof readCustomer !== "function"
    || typeof readBenefitBasis !== "function") fail("CUSTOMER_SIGNATURE_CONFIGURATION_INVALID");
  const db = new DatabaseSync(databasePath, { timeout: 5000 });
  let closed = false;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS customer_signature_documents (
        id TEXT PRIMARY KEY, realm_id TEXT NOT NULL, store_id TEXT NOT NULL, customer_id TEXT NOT NULL,
        target_device_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('privacy_consent','benefit_ack','ledger_ack')),
        basis_hash TEXT NOT NULL, document_json TEXT NOT NULL, preparation_json TEXT NOT NULL,
        created_at TEXT NOT NULL, actor_id TEXT NOT NULL, pc_device_id TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS customer_signature_customer ON customer_signature_documents(realm_id,store_id,customer_id,created_at);
      CREATE TABLE IF NOT EXISTS customer_signature_submissions (
        document_id TEXT PRIMARY KEY, realm_id TEXT NOT NULL, store_id TEXT NOT NULL, request_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('signed','declined')), submission_json TEXT NOT NULL,
        receipt_json TEXT NOT NULL, submitted_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS customer_signature_handoffs (
        document_id TEXT PRIMARY KEY, realm_id TEXT NOT NULL, store_id TEXT NOT NULL,
        target_device_id TEXT NOT NULL, ended_at TEXT, ended_by TEXT, ended_on_device TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS customer_signature_active_device
        ON customer_signature_handoffs(realm_id,store_id,target_device_id) WHERE ended_at IS NULL;
      CREATE TABLE IF NOT EXISTS customer_signature_requests (
        realm_id TEXT NOT NULL, store_id TEXT NOT NULL, request_id TEXT NOT NULL, action TEXT NOT NULL,
        device_id TEXT NOT NULL, fingerprint TEXT NOT NULL, response_json TEXT NOT NULL,
        PRIMARY KEY(realm_id,store_id,request_id)
      );
      CREATE TRIGGER IF NOT EXISTS customer_signature_document_no_update BEFORE UPDATE ON customer_signature_documents
        BEGIN SELECT RAISE(ABORT,'CUSTOMER_SIGNATURE_IMMUTABLE'); END;
      CREATE TRIGGER IF NOT EXISTS customer_signature_submission_no_update BEFORE UPDATE ON customer_signature_submissions
        BEGIN SELECT RAISE(ABORT,'CUSTOMER_SIGNATURE_IMMUTABLE'); END;
    `);
    ensureLedgerSignatureKind(db);
  } catch (error) { db.close(); throw error; }

  const stamp = () => { const value = now(); return (value instanceof Date ? value : new Date(value)).toISOString(); };
  function authorize(action, context) {
    if (closed) fail("CUSTOMER_SIGNATURE_CLOSED");
    if (!context || context.storeId !== storeId || !safeString(context.deviceId)) fail("CUSTOMER_SIGNATURE_FORBIDDEN");
    const pc = ["pc", "windows"].includes(context.platform);
    if (PC_ACTIONS.has(action)) {
      if (!pc || !["director", "therapist"].includes(context.role) || !safeString(context.actorId)) fail("CUSTOMER_SIGNATURE_PC_REQUIRED");
    } else if (PHONE_ACTIONS.has(action)) {
      if (context.platform !== "android") fail("CUSTOMER_SIGNATURE_PHONE_REQUIRED");
    } else fail("CUSTOMER_SIGNATURE_INVALID");
    context.assertCurrent?.();
  }
  function documentRow(id) {
    return db.prepare(`SELECT d.*,h.ended_at,s.status,s.submission_json,s.receipt_json,s.submitted_at
      FROM customer_signature_documents d JOIN customer_signature_handoffs h ON h.document_id=d.id
      LEFT JOIN customer_signature_submissions s ON s.document_id=d.id
      WHERE d.realm_id=? AND d.store_id=? AND d.id=?`).get(realmId, storeId, id);
  }
  const state = row => row.status ?? "prepared";
  function requireRow(id, context, phone = false) {
    const row = documentRow(id);
    if (!row || (phone && row.target_device_id !== context.deviceId)) fail("CUSTOMER_SIGNATURE_NOT_FOUND");
    return row;
  }
  function replay(action, input, context) {
    if (!input.requestId) return null;
    const row = db.prepare("SELECT * FROM customer_signature_requests WHERE realm_id=? AND store_id=? AND request_id=?")
      .get(realmId, storeId, input.requestId);
    if (!row) return null;
    if (row.action !== action || row.device_id !== context.deviceId || row.fingerprint !== requestHash(action, input)) fail("CUSTOMER_SIGNATURE_REQUEST_REUSED");
    return decode(row.response_json);
  }
  function remember(action, input, context, response) {
    db.prepare("INSERT INTO customer_signature_requests VALUES(?,?,?,?,?,?,?)")
      .run(realmId, storeId, input.requestId, action, context.deviceId, requestHash(action, input), canonicalizeJson(response));
    return response;
  }
  function atomic(action, input, context, work) {
    db.exec("BEGIN IMMEDIATE");
    try {
      authorize(action, context);
      const prior = replay(action, input, context);
      const result = prior ?? work();
      authorize(action, context); db.exec("COMMIT"); return result;
    } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }
  async function sources(input, context, preparedDocument = null) {
    if(input.customerStatement&&(input.customerStatement.customer.id!==input.customerId||input.customerStatement.storeId!==storeId))fail('CUSTOMER_SIGNATURE_BASIS_CHANGED');
    if (input.kind === 'ledger_ack') {
      const ledger = clone(input.ledgerSnapshot);
      if (ledger.storeId !== storeId || ledger.customer.id !== input.customerId
        || (!preparedDocument && context.role !== 'director')) fail('CUSTOMER_SIGNATURE_PC_REQUIRED');
      const customer = { id: ledger.customer.id, name: ledger.customer.name };
      const current = await readCustomer({ customerId: input.customerId, storeId });
      authorize(context.platform === 'android' ? 'submit' : 'prepare', context);
      if (current && (current.id !== customer.id || current.storeId !== storeId || current.deletedAt || current.name !== customer.name)) fail('CUSTOMER_SIGNATURE_BASIS_CHANGED');
      const retention = preparedDocument?.retention ?? calculateCustomerSignatureRetention(ledger.retentionBasis);
      const content = { kind: 'ledger_ack', wordingVersion: '1', title: '관리금·잔금 확인', customer, ledger, retention,
        ...(input.customerStatement?{customerStatement:clone(input.customerStatement)}:{}),
        requiresGuardian: preparedDocument?.requiresGuardian === true || ledger.requiresGuardian || (current ? requiresGuardian(current, stamp()) : false), sections: [{ id: 'confirmed_ledger', title: '확정 장부 확인', paragraphs: [
          '매장 담당자가 확정한 아래 장부 내역을 확인합니다. 서명으로 돈이 추가 차감되거나 카드 결제되지 않습니다.',
          '이 문서는 준비 시점의 기록입니다. 이후 변경·정정은 별도 내역으로 보관합니다.'
        ] }], choices: [{ id: 'acknowledgement', label: '관리금·사용 금액·잔금·미수금을 확인했습니다.', required: true }] };
      return { content, basisHash: hash({ customer, retention, content, ledger }) };
    }
    const raw = await readCustomer({ customerId: input.customerId, storeId });
    authorize(context.platform === "android" ? "submit" : "prepare", context);
    if (!raw || raw.id !== input.customerId || raw.storeId !== storeId || raw.deletedAt || !safeString(raw.name, 200)) fail("CUSTOMER_SIGNATURE_CUSTOMER_UNAVAILABLE");
    const customer = { id: raw.id, name: raw.name };
    let basis = null, items = [];
    if (input.kind === "benefit_ack") {
      basis = clone(await readBenefitBasis({ storeId, customerId: input.customerId, entryIds: [...input.entryIds] }));
      authorize(context.platform === "android" ? "submit" : "prepare", context);
      items = benefitItems(basis, input.customerId, storeId, input.entryIds);
    }
    // A new unrelated visit must not extend an older document or invalidate the
    // customer's in-progress review. Consent policy/date is fixed at preparation.
    const retention = input.kind === "privacy_consent" && preparedDocument ? preparedDocument.retention
      : calculateCustomerSignatureRetention(input.kind === "benefit_ack"
        ? { lastManagementDate: basis?.lastManagementDate ?? items.map(item => shopDateKey(item.occurredAt)).filter(Boolean).sort().at(-1) ?? null,
          benefitEndDate: basis?.benefitEndDate ?? null }
        : { lastManagementDate: raw.lastManagementDate ?? null, benefitEndDate: raw.benefitEndDate ?? null });
    let content;
    if (input.kind === "privacy_consent") {
      const guardian = requiresGuardian(raw, stamp()) || input.consentFields.requiresGuardian;
      if (preparedDocument) {
        if (preparedDocument.customer?.id !== customer.id || preparedDocument.customer?.name !== customer.name) fail("CUSTOMER_SIGNATURE_BASIS_CHANGED");
        const saved = Object.fromEntries(CONSENT_CONTENT_FIELDS.filter(key => Object.hasOwn(preparedDocument, key)).map(key => [key, preparedDocument[key]]));
        if (guardian && !saved.requiresGuardian) fail("CUSTOMER_SIGNATURE_BASIS_CHANGED");
        content = normalizeCustomerConsentDocument(saved, customer, retention);
      } else {
        if (typeof readConsentDocument !== "function") fail("CUSTOMER_SIGNATURE_DOCUMENT_UNAVAILABLE");
        content = normalizeCustomerConsentDocument(await readConsentDocument({ customerId: input.customerId,
          consentFields: { ...clone(input.consentFields), requiresGuardian: guardian }, context, customer: clone(customer), retention: clone(retention) }), customer, retention);
        if (guardian && !content.requiresGuardian) fail("CUSTOMER_SIGNATURE_GUARDIAN_REQUIRED");
      }
      authorize(context.platform === "android" ? "submit" : "prepare", context);
    } else {
      content = { kind: input.kind, wordingVersion: "1", title: "확정된 이용 내역 확인", customer, sections: [
        { id: "confirmed_usage", title: "확정된 이용 내역", paragraphs: ["아래 내역은 매장에서 이미 확정한 이용 내역입니다. 이 확인을 저장해도 이용권이 다시 차감되지 않습니다."] },
      ], choices: [{ id: "acknowledgement", label: "위 이용 내역을 확인했습니다.", required: true }], requiresGuardian: requiresGuardian(raw, stamp()), items, retention,
        ...(input.customerStatement?{customerStatement:clone(input.customerStatement)}:{}) };
    }
    return { content, basisHash: hash({ customer, retention, content, benefitBasis: basis }) };
  }
  function handoff(row) {
    if (!row || row.ended_at) return null;
    return { id: row.id, state: state(row), document: row.status ? null : decode(row.document_json),
      ...(row.receipt_json ? { receipt: decode(row.receipt_json) } : {}) };
  }
  function summary(row) {
    const document = decode(row.document_json);
    return { id: row.id, kind: row.kind, state: state(row), createdAt: row.created_at,
      ...(document.kind === 'ledger_ack' ? { ledgerChargeId: document.ledger.chargeId } : {}),
      ...(document.kind === 'benefit_ack' ? {entryIds:(document.items??[]).map(item=>item.entryId)} : {}),
      signedAt: row.submitted_at ?? null, endedAt: row.ended_at ?? null, targetDeviceId: row.target_device_id,
      retention: document.retention, attachmentReason: document.attachmentReason };
  }

  return {
    realmId, storeId,
    async handle(action, value, context) {
      try {
        authorize(action, context);
        const input = clone(validateCustomerSignatureRequest(action, value));
        if (Buffer.byteLength(canonicalizeJson(input)) > CUSTOMER_SIGNATURE_REQUEST_MAX_BYTES) fail("CUSTOMER_SIGNATURE_TOO_LARGE");
        const prior = replay(action, input, context); if (prior) return prior;
        if (action === "prepare") {
          const source = await sources(input, context), createdAt = stamp(), id = randomUUID();
          const document = { ...source.content, id, schema: "customer-signature-document-v1", storeId,
            createdAt, basisHash: source.basisHash, attachmentReason: input.attachmentReason };
          return atomic(action, input, context, () => {
            if (db.prepare("SELECT 1 FROM customer_signature_handoffs WHERE realm_id=? AND store_id=? AND target_device_id=? AND ended_at IS NULL")
              .get(realmId, storeId, input.targetDeviceId)) fail("CUSTOMER_SIGNATURE_DEVICE_BUSY", "이 휴대기기의 고객 화면을 PC에서 먼저 닫아주세요.");
            beforeTabletHandoff?.({storeId, deviceId:input.targetDeviceId});
            db.prepare("INSERT INTO customer_signature_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
              .run(id, realmId, storeId, input.customerId, input.targetDeviceId, input.kind, source.basisHash,
                canonicalizeJson(document), canonicalizeJson(input), createdAt, context.actorId, context.deviceId);
            db.prepare("INSERT INTO customer_signature_handoffs VALUES(?,?,?,?,NULL,NULL,NULL)").run(id, realmId, storeId, input.targetDeviceId);
            return remember(action, input, context, { id, state: "prepared", document });
          });
        }
        if (action === "list") {
          const rows = db.prepare(`SELECT d.*,h.ended_at,s.status,s.submitted_at FROM customer_signature_documents d
            JOIN customer_signature_handoffs h ON h.document_id=d.id LEFT JOIN customer_signature_submissions s ON s.document_id=d.id
            WHERE d.realm_id=? AND d.store_id=? AND d.customer_id=? ORDER BY d.created_at DESC,d.id DESC`)
            .all(realmId, storeId, input.customerId);
          return { documents: rows.map(summary) };
        }
        if (action === "read") {
          const row = requireRow(input.id, context);
          return { id: row.id, state: state(row), document: decode(row.document_json), submission: decode(row.submission_json), endedAt: row.ended_at ?? null };
        }
        if (action === "status") {
          let row = input.id ? requireRow(input.id, context, true) : db.prepare(`SELECT d.*,h.ended_at,s.status,s.receipt_json
            FROM customer_signature_handoffs h JOIN customer_signature_documents d ON d.id=h.document_id
            LEFT JOIN customer_signature_submissions s ON s.document_id=d.id
            WHERE h.realm_id=? AND h.store_id=? AND h.target_device_id=? AND h.ended_at IS NULL`).get(realmId, storeId, context.deviceId);
          if (row && !row.status && !row.ended_at && row.kind !== 'ledger_ack') {
            const currentCustomer = await readCustomer({ customerId: row.customer_id, storeId });
            authorize(action, context);
            if (!currentCustomer || currentCustomer.id !== row.customer_id || currentCustomer.storeId !== storeId || currentCustomer.deletedAt) fail("CUSTOMER_SIGNATURE_CUSTOMER_UNAVAILABLE");
            row = requireRow(row.id, context, true);
          }
          return { handoff: handoff(row) };
        }
        if (action === "submit") {
          let row = requireRow(input.id, context, true);
          if (row.ended_at) fail("CUSTOMER_SIGNATURE_ENDED");
          if (row.status) fail("CUSTOMER_SIGNATURE_ALREADY_SUBMITTED");
          const preparation = decode(row.preparation_json), document = decode(row.document_json), source = await sources(preparation, context, document);
          if (source.basisHash !== row.basis_hash) fail("CUSTOMER_SIGNATURE_BASIS_CHANGED", "확인할 고객 또는 이용 내역이 바뀌었습니다. PC에서 문서를 다시 준비해주세요.");
          const choiceIds = document.choices.map(choice => choice.id).sort();
          if (canonicalizeJson(Object.keys(input.choices).sort()) !== canonicalizeJson(choiceIds)) fail("CUSTOMER_SIGNATURE_CHOICES_REQUIRED");
          if (input.signaturePng && document.requiresGuardian && input.signer?.role !== "guardian") fail("CUSTOMER_SIGNATURE_GUARDIAN_REQUIRED");
          if (input.signaturePng) checkPngData(input.signaturePng);
          const submittedAt = stamp(), status = input.signaturePng ? "signed" : "declined";
          return atomic(action, input, context, () => {
            row = requireRow(input.id, context, true);
            if (row.ended_at) fail("CUSTOMER_SIGNATURE_ENDED");
            if (row.status) fail("CUSTOMER_SIGNATURE_ALREADY_SUBMITTED");
            const receipt = { id: row.id, requestId: input.requestId, status, savedAt: submittedAt,
              documentHash: hash(document), signatureHash: input.signaturePng ? hash(input.signaturePng) : null,
              storeId, retainedOn: "store_pc", retention: document.retention };
            const submission = { ...input, status, submittedAt, deviceId: context.deviceId };
            db.prepare("INSERT INTO customer_signature_submissions VALUES(?,?,?,?,?,?,?,?)")
              .run(row.id, realmId, storeId, input.requestId, status, canonicalizeJson(submission), canonicalizeJson(receipt), submittedAt);
            return remember(action, input, context, { id: row.id, status, requestId: input.requestId, receipt });
          });
        }
        if (action === "end" || action === 'phone-end') return atomic(action, input, context, () => {
          const row = requireRow(input.id, context, action === 'phone-end');
          if (!row.ended_at) db.prepare("UPDATE customer_signature_handoffs SET ended_at=?,ended_by=?,ended_on_device=? WHERE document_id=? AND realm_id=? AND store_id=?")
            .run(stamp(), context.actorId ?? `device-confirmed:${context.deviceId}`, context.deviceId, row.id, realmId, storeId);
          return remember(action, input, context, { id: row.id, state: "ended", requestId: input.requestId, ...(action === 'phone-end' ? { handoff: null } : {}) });
        });
        fail("CUSTOMER_SIGNATURE_INVALID");
      } catch (error) {
        if (error instanceof CustomerSignatureError || error?.code?.startsWith("CUSTOMER_SIGNATURE_")
          || error?.code?.startsWith("BENEFIT_") || error?.code?.startsWith("HQ_") || error?.code?.startsWith("AUTH_")) throw error;
        fail("CUSTOMER_SIGNATURE_STORAGE_FAILED", "서명 저장을 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.");
      }
    },
    close() { if (!closed) { closed = true; db.close(); } },
  };
}
