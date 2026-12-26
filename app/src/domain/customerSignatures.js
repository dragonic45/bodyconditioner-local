// This contract describes a single document handed to a registered store device.
// It is deliberately separate from the customer workspace and benefit write queues.
import { validateLedgerAcknowledgmentSnapshot } from './customerLedger.js';
import { validateCustomerAccountPage } from './customerAccountOverview.js';
export const CUSTOMER_SIGNATURE_PATH = "/customer-signatures/v1/exchange";
export const CUSTOMER_SIGNATURE_VERSION = 1;
export const CUSTOMER_SIGNATURE_REQUEST_MAX_BYTES = 1024 * 1024;
export const CUSTOMER_SIGNATURE_PNG_MAX_BYTES = 512 * 1024;
export const CUSTOMER_SIGNATURE_KINDS = Object.freeze(["privacy_consent", "benefit_ack", "ledger_ack"]);

export class CustomerSignatureError extends Error {
  constructor(code, message = "서명할 문서와 현재 매장 연결을 다시 확인해주세요.") {
    super(message); this.name = "CustomerSignatureError"; this.code = code;
  }
}
export const signatureFail = (code, message) => { throw new CustomerSignatureError(code, message); };
const invalid = () => signatureFail("CUSTOMER_SIGNATURE_INVALID");
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function shape(value, allowed, required = []) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) invalid();
  return value;
}
function text(value, maximum = 500, optional = false) {
  if (optional && (value === undefined || value === null || value === "")) return "";
  if (typeof value !== "string" || !value.trim() || value.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) invalid();
  return value.trim();
}
export function customerSignatureId(value) { return text(value, 512); }
function ids(value, maximum = 30) {
  if (!Array.isArray(value) || value.length > maximum) invalid();
  const result = value.map(customerSignatureId);
  if (new Set(result).size !== result.length) invalid();
  return result;
}
function dateKey(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid();
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) invalid();
  return value;
}

export function calculateCustomerSignatureRetention({ lastManagementDate = null, benefitEndDate = null } = {}) {
  const dates = [dateKey(lastManagementDate), dateKey(benefitEndDate)].filter(Boolean).sort();
  const basisDate = dates.at(-1) ?? null;
  let scheduledDeletionDate = null;
  if (basisDate) {
    const [year, month, day] = basisDate.split("-").map(Number), targetYear = year + 3;
    if (targetYear > 9999) invalid();
    const lastDay = new Date(Date.UTC(targetYear, month, 0)).getUTCDate();
    scheduledDeletionDate = `${String(targetYear).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
  }
  return { months: 36, lastManagementDate: dateKey(lastManagementDate), benefitEndDate: dateKey(benefitEndDate),
    basisDate, scheduledDeletionDate, automaticDeletion: false };
}

export function normalizeCustomerConsentFields(value) {
  shape(value, ["operator", "care", "requiresGuardian"], ["operator", "care", "requiresGuardian"]);
  shape(value.operator, ["businessName", "representative", "contactName", "contact"], ["businessName", "representative", "contactName", "contact"]);
  shape(value.care, ["name", "content", "area", "day"], ["name", "content"]);
  if (typeof value.requiresGuardian !== "boolean") invalid();
  return { operator: Object.fromEntries(Object.entries(value.operator).map(([key, v]) => [key, text(v, 200)])),
    care: { name: text(value.care.name, 200), content: text(value.care.content, 4000),
      area: text(value.care.area, 500, true), day: text(value.care.day, 200, true) }, requiresGuardian: value.requiresGuardian };
}

export function validateCustomerSignatureRequest(action, value) {
  if (action === "prepare") {
    shape(value, ["requestId", "customerId", "targetDeviceId", "kind", "entryIds", "consentFields", "attachmentReason", "ledgerSnapshot", "customerStatement"],
      ["requestId", "customerId", "targetDeviceId", "kind"]);
    if (!CUSTOMER_SIGNATURE_KINDS.includes(value.kind)) invalid();
    const entryIds = ids(value.entryIds ?? []);
    if ((value.kind === "benefit_ack" && (!entryIds.length || value.consentFields !== undefined))
      || (value.kind === "privacy_consent" && entryIds.length)
      || (value.kind === "ledger_ack" && (entryIds.length || value.consentFields !== undefined))
      || (value.kind !== "ledger_ack" && value.ledgerSnapshot !== undefined)) invalid();
    let ledgerSnapshot;
    if (value.kind === 'ledger_ack') {
      try { ledgerSnapshot = validateLedgerAcknowledgmentSnapshot(value.ledgerSnapshot); }
      catch { invalid(); }
      if (ledgerSnapshot.customer.id !== value.customerId) invalid();
    }
    let customerStatement;
    if(value.customerStatement!==undefined){
      if(!['benefit_ack','ledger_ack'].includes(value.kind))invalid();
      try{customerStatement=validateCustomerAccountPage(value.customerStatement,value.customerId,value.customerStatement.storeId);}catch{invalid();}
    }
    return { requestId: customerSignatureId(value.requestId), customerId: customerSignatureId(value.customerId),
      targetDeviceId: customerSignatureId(value.targetDeviceId), kind: value.kind, entryIds,
      ...(value.kind === "privacy_consent" ? { consentFields: normalizeCustomerConsentFields(value.consentFields) } : {}),
      ...(ledgerSnapshot ? { ledgerSnapshot } : {}),
      ...(customerStatement ? { customerStatement } : {}),
      attachmentReason: text(value.attachmentReason, 500, true) };
  }
  if (action === "list") {
    shape(value, ["customerId"], ["customerId"]);
    return { customerId: customerSignatureId(value.customerId) };
  }
  if (action === "read") { shape(value, ["id"], ["id"]); return { id: customerSignatureId(value.id) }; }
  if (action === "status") { shape(value, ["id"]); return value.id === undefined ? {} : { id: customerSignatureId(value.id) }; }
  if (action === "end" || action === 'phone-end') {
    shape(value, ["id", "requestId"], ["id", "requestId"]);
    return { id: customerSignatureId(value.id), requestId: customerSignatureId(value.requestId) };
  }
  if (action === "submit") {
    shape(value, ["id", "requestId", "signaturePng", "choices", "signer", "decision"], ["id", "requestId", "signaturePng", "choices", "signer"]);
    if (value.decision !== undefined && value.decision !== "declined") invalid();
    if (!plain(value.choices) || Object.keys(value.choices).length > 30
      || Object.entries(value.choices).some(([key, v]) => !key || key.length > 100 || !["agree", "decline"].includes(v))) invalid();
    const signed = value.signaturePng !== null;
    if ((!signed && value.decision !== "declined") || (signed && value.decision !== undefined)) invalid();
    if (signed) validateCustomerSignaturePng(value.signaturePng);
    let signer = null;
    if (signed || value.signer !== null) {
      shape(value.signer, ["role", "name", "relationship", "contact"], ["role", "name"]);
      if (!["customer", "guardian"].includes(value.signer.role)) invalid();
      if (value.signer.role === "customer" && (value.signer.relationship !== undefined || value.signer.contact !== undefined)) invalid();
      signer = { role: value.signer.role, name: text(value.signer.name, 100),
        ...(value.signer.role === "guardian" ? { relationship: text(value.signer.relationship, 100), contact: text(value.signer.contact, 200) } : {}) };
    }
    return { id: customerSignatureId(value.id), requestId: customerSignatureId(value.requestId), signaturePng: value.signaturePng,
      choices: { ...value.choices }, signer, ...(signed ? {} : { decision: "declined" }) };
  }
  invalid();
}

export function normalizeCustomerConsentDocument(value, customer, retention) {
  shape(value, ["kind", "wordingVersion", "title", "customer", "storeName", "operator", "sections", "choices", "requiresGuardian", "retention", "notice"],
    ["kind", "wordingVersion", "title", "customer", "storeName", "operator", "sections", "choices", "requiresGuardian"]);
  if (value.kind !== "privacy_consent" || value.customer?.id !== customer.id || value.customer?.name !== customer.name
    || typeof value.requiresGuardian !== "boolean") invalid();
  shape(value.operator, ["businessName", "representative", "contactName", "contact"], ["businessName", "representative", "contactName", "contact"]);
  if (!Array.isArray(value.sections) || !value.sections.length || value.sections.length > 30
    || !Array.isArray(value.choices) || !value.choices.length || value.choices.length > 30) invalid();
  const choices = value.choices.map(choice => {
    shape(choice, ["id", "label", "required"], ["id", "label", "required"]);
    if (typeof choice.required !== "boolean") invalid();
    return { id: text(choice.id, 100), label: text(choice.label, 1000), required: choice.required };
  });
  if (new Set(choices.map(choice => choice.id)).size !== choices.length) invalid();
  const sections = value.sections.map(section => {
    shape(section, ["id", "title", "paragraphs", "choice"], ["id", "title", "paragraphs"]);
    if (!Array.isArray(section.paragraphs) || !section.paragraphs.length || section.paragraphs.length > 30) invalid();
    let choice;
    if (section.choice !== undefined) {
      shape(section.choice, ["id", "label"], ["id", "label"]);
      choice = choices.find(row => row.id === section.choice.id && row.label === section.choice.label);
      if (!choice) invalid();
    }
    return { id: text(section.id, 100), title: text(section.title, 500), paragraphs: section.paragraphs.map(p => text(p, 8000)),
      ...(choice ? { choice: { id: choice.id, label: choice.label } } : {}) };
  });
  if (new Set(sections.map(section => section.id)).size !== sections.length) invalid();
  const result = { kind: value.kind, wordingVersion: text(value.wordingVersion, 100), title: text(value.title, 500),
    customer: { id: customer.id, name: customer.name }, storeName: text(value.storeName, 200),
    operator: Object.fromEntries(Object.entries(value.operator).map(([key, v]) => [key, text(v, 200)])), sections, choices,
    requiresGuardian: value.requiresGuardian, retention, notice: text(value.notice, 2000, true) };
  if (new TextEncoder().encode(JSON.stringify(result)).length > 128 * 1024) invalid();
  return result;
}

function crc32(bytes, start, end) {
  let crc = 0xffffffff;
  for (let offset = start; offset < end; offset++) {
    crc ^= bytes[offset];
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function validateCustomerSignaturePng(value) {
  const fail = () => signatureFail("CUSTOMER_SIGNATURE_PNG_INVALID", "서명 그림을 다시 그려주세요.");
  const prefix = "data:image/png;base64,";
  if (typeof value !== "string" || !value.startsWith(prefix) || value.length > Math.ceil(CUSTOMER_SIGNATURE_PNG_MAX_BYTES / 3) * 4 + prefix.length) fail();
  const encoded = value.slice(prefix.length);
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) fail();
  let raw; try { raw = atob(encoded); } catch { fail(); }
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  if (bytes.length < 57 || bytes.length > CUSTOMER_SIGNATURE_PNG_MAX_BYTES
    || [137, 80, 78, 71, 13, 10, 26, 10].some((v, i) => bytes[i] !== v)) fail();
  const view = new DataView(bytes.buffer); let offset = 8, width, height, dataSeen = false, ended = false, chunks = 0;
  while (offset < bytes.length) {
    if (++chunks > 4096 || offset + 12 > bytes.length) fail();
    const length = view.getUint32(offset), end = offset + 12 + length;
    if (end > bytes.length) fail();
    const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
    if (!/^[A-Za-z]{4}$/.test(type) || crc32(bytes, offset + 4, offset + 8 + length) !== view.getUint32(offset + 8 + length)) fail();
    if (offset === 8) {
      if (type !== "IHDR" || length !== 13) fail();
      width = view.getUint32(offset + 8); height = view.getUint32(offset + 12);
      if (width < 16 || height < 16 || width > 4096 || height > 2048 || width * height > 4 * 1024 * 1024
        || bytes[offset + 16] !== 8 || ![2, 6].includes(bytes[offset + 17])
        || bytes[offset + 18] !== 0 || bytes[offset + 19] !== 0 || bytes[offset + 20] !== 0) fail();
    } else if (type === "IHDR") fail();
    if (type === "IDAT") { if (!length) fail(); dataSeen = true; }
    if (type === "IEND") { if (length !== 0 || !dataSeen || end !== bytes.length) fail(); ended = true; }
    // Canvas PNGs need no executable content, animation, embedded text or metadata.
    if (!["IHDR", "IDAT", "IEND", "sRGB", "gAMA", "cHRM", "pHYs"].includes(type)) fail();
    offset = end;
  }
  if (!ended) fail();
  return { width, height, bytes: bytes.length };
}
