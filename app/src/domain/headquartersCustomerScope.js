import { canonicalizeJson } from "./deviceSync.js";
import { customerDataRequestValueHash } from "./customerDataRequestFingerprint.js";

export const HQ_CUSTOMER_SCOPE_SCHEMA = "hq-customer-scope-v1";
export const HQ_CUSTOMER_PURPOSES = Object.freeze(["quality_review", "direct_counseling"]);
export const HQ_CUSTOMER_FIELD_POLICY_VERSION = 1;
export const HQ_CUSTOMER_STORES = Object.freeze(["customers", "visits", "careEpisodes", "intakes", "returnCheckIns", "careRecords", "chartSessions", "sharedNotes"]);
export const headquartersCustomerFail = (code = "HQ_CUSTOMER_CONTRACT_INVALID") => { throw Object.assign(new Error(code), { code }); };
export const customerCopyExact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
export const customerCopyId = value => typeof value === "string" && value.length > 0 && value.length <= 256
  && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value) && !["__proto__", "constructor", "prototype", "*"].includes(value);
export const customerCopyHash = value => typeof value === "string" && /^sha256:[A-Za-z0-9_-]{43}$/u.test(value);
export const customerCopyPositive = value => Number.isSafeInteger(value) && value > 0;
export const customerCopyStamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const customerCopyDay = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value)
  && value >= "1900-01-01" && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export const customerCopySame = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export const hashHeadquartersCustomerValue = customerDataRequestValueHash;
const fail = headquartersCustomerFail, exact = customerCopyExact, id = customerCopyId, positive = customerCopyPositive;
const version = value => id(value) || positive(value);
const strings = values => {
  if (!Array.isArray(values) || values.some(value => !id(value))) fail();
  return [...new Set(values)].sort();
};
const commonFields = Object.freeze({
  customers: ["concern"], visits: ["date", "status", "goals", "concerns", "memo", "responsibleStaffId"],
  careEpisodes: ["status", "goals", "bodyAreas", "startedAt", "completedAt"],
  intakes: ["form.concerns", "form.goals", "form.allergy", "form.pressure", "form.heat", "form.aroma", "form.preferredCare", "form.dislikedCare", "form.specialNote"],
  returnCheckIns: ["priorityCare.bodyAreaIds", "priorityCare.goalIds", "priorityCare.otherNote", "precautions.state", "precautions.tags", "precautions.note",
    "selectedAction", "recommendation.recommendation", "recommendation.reasons", "recommendation.thresholdDays", "recommendation.elapsedDays", "overrideReasonCode", "overrideReasonNote"],
  careRecords: ["status", "specialNote", "beforeNote", "performedCareItems", "responseLevel", "responseTags", "responseNote", "nextVisitNote", "beforeAfterNote", "assessmentType", "recommendedProgramIds"],
  chartSessions: ["activeDomain", "activeViewId", "assessment", "payload.memo", "payload.document.blocks"],
  sharedNotes: ["category", "text", "sourceVisitId"],
});
export function headquartersCustomerAllowedFields(purpose, storeName) {
  if (!HQ_CUSTOMER_PURPOSES.includes(purpose) || !HQ_CUSTOMER_STORES.includes(storeName)) fail();
  return [...commonFields[storeName], ...(purpose !== "direct_counseling" ? [] : storeName === "customers"
    ? ["name", "phone", "age", "under14", "job"] : storeName === "intakes" ? ["form.job"] : [])];
}

// Same six-field identity and opaque-ID bounds as customerPaperPolicy. A valid
// shape or hash is NOT authentication; the adapter must match its live binding.
export function validateHeadquartersCustomerSource(source) {
  if (!exact(source, ["realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"])
    || ![source.realmId, source.authorityInstanceId, source.localStoreId, source.deviceId].every(id)
    || !positive(source.grantEpoch) || !customerCopyHash(source.keyFingerprint)) fail("HQ_CUSTOMER_SOURCE_INVALID");
  return structuredClone(source);
}
export function validateHeadquartersCustomerSourceRef(ref) {
  if (!exact(ref, ["storeName", "recordId", "field", "revision", "sourceHash", "historyRevision"])
    || !HQ_CUSTOMER_STORES.includes(ref.storeName) || !id(ref.recordId) || !positive(ref.revision)
    || ref.field !== null && !id(ref.field) || !customerCopyHash(ref.sourceHash)
    || ref.historyRevision !== null && (!positive(ref.historyRevision) || ref.storeName !== "chartSessions" || ref.historyRevision !== ref.revision)) fail();
  return structuredClone(ref);
}
function normalizeRule(rule, purpose) {
  const keys = ["storeName", "fields", "questionIds", "recordKeys", "customFieldIds", "viewIds"];
  if (!rule || Object.keys(rule).some(key => !keys.includes(key)) || !HQ_CUSTOMER_STORES.includes(rule.storeName)) fail();
  const result = { storeName: rule.storeName, ...Object.fromEntries(keys.slice(1).map(key => [key, strings(rule[key] ?? [])])) };
  if (result.fields.some(field => !headquartersCustomerAllowedFields(purpose, result.storeName).includes(field))
    || result.questionIds.length && result.storeName !== "intakes"
    || [result.recordKeys, result.customFieldIds, result.viewIds].some(list => list.length) && result.storeName !== "chartSessions"
    || !keys.slice(1).some(key => result[key].length)) fail("HQ_CUSTOMER_FIELD_POLICY_INVALID");
  return result;
}
function normalizeBasis(ref, purposes) {
  if (!exact(ref, ["purpose", "dataClass", "policyId", "policyVersion", "noticeVersion", "basisType", "appliesFrom", "paperReference"])
    || !purposes.includes(ref.purpose) || !["general_information", "health_information"].includes(ref.dataClass)
    || !id(ref.policyId) || !version(ref.policyVersion) || !version(ref.noticeVersion) || !id(ref.basisType)
    || !customerCopyDay(ref.appliesFrom) || ref.paperReference !== null && !id(ref.paperReference)) fail("HQ_CUSTOMER_BASIS_INVALID");
  return structuredClone(ref);
}
const uniqueObjects = values => [...new Map(values.map(value => [canonicalizeJson(value), value])).entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, value]) => value);
const scopeKeys = ["schema", "id", "revision", "organizationId", "storeId", "customerId", "source", "purposes", "selection", "basisRefs", "retentionPolicyRefs", "confirmedByActorId", "confirmedAt", "status"];
export function normalizeHeadquartersCustomerScope(input) {
  if (!exact(input, scopeKeys) || input.schema !== HQ_CUSTOMER_SCOPE_SCHEMA || !positive(input.revision)
    || ![input.id, input.organizationId, input.storeId, input.customerId, input.confirmedByActorId].every(id)
    || !customerCopyStamp(input.confirmedAt) || !["active", "suspended", "closed"].includes(input.status)) fail();
  const purposes = strings(input.purposes);
  if (!purposes.length || purposes.some(purpose => !HQ_CUSTOMER_PURPOSES.includes(purpose))) fail();
  const selected = input.selection;
  if (!exact(selected, ["episodeIds", "visitIds", "explicitRecords", "fieldPolicyVersion", "fieldSelection", "historyMode"])
    || selected.fieldPolicyVersion !== HQ_CUSTOMER_FIELD_POLICY_VERSION || selected.historyMode !== "selected_only"
    || !exact(selected.fieldSelection, purposes) || !Array.isArray(selected.explicitRecords)) fail();
  const explicitRecords = uniqueObjects(selected.explicitRecords.map(ref => {
    if (!exact(ref, ["storeName", "recordId", "historyRevision"]) || !HQ_CUSTOMER_STORES.includes(ref.storeName) || !id(ref.recordId)
      || ref.historyRevision !== null && (!positive(ref.historyRevision) || ref.storeName !== "chartSessions")) fail();
    return structuredClone(ref);
  }));
  const fieldSelection = Object.fromEntries(purposes.map(purpose => {
    if (!Array.isArray(selected.fieldSelection[purpose]) || !selected.fieldSelection[purpose].length) fail();
    const rules = selected.fieldSelection[purpose].map(rule => normalizeRule(rule, purpose)).sort((a, b) => a.storeName.localeCompare(b.storeName));
    if (new Set(rules.map(rule => rule.storeName)).size !== rules.length) fail();
    return [purpose, rules];
  }));
  if (!Array.isArray(input.basisRefs) || !Array.isArray(input.retentionPolicyRefs)) fail();
  const basisRefs = uniqueObjects(input.basisRefs.map(ref => normalizeBasis(ref, purposes)));
  const retentionPolicyRefs = uniqueObjects(input.retentionPolicyRefs.map(ref => {
    if (!exact(ref, ["purpose", "policyId", "policyVersion"]) || !purposes.includes(ref.purpose) || !id(ref.policyId) || !version(ref.policyVersion)) fail();
    return structuredClone(ref);
  }));
  const selection = { episodeIds: strings(selected.episodeIds), visitIds: strings(selected.visitIds), explicitRecords,
    fieldPolicyVersion: selected.fieldPolicyVersion, fieldSelection, historyMode: selected.historyMode };
  if (!selection.episodeIds.length && !selection.visitIds.length && !explicitRecords.length) fail("HQ_CUSTOMER_SELECTION_EMPTY");
  return { ...structuredClone(input), source: validateHeadquartersCustomerSource(input.source), purposes, selection, basisRefs, retentionPolicyRefs };
}
export function createHeadquartersCustomerScope(input) {
  const value = normalizeHeadquartersCustomerScope(input);
  return { ...value, scopeHash: hashHeadquartersCustomerValue(value) };
}
export function validateHeadquartersCustomerScope(input) {
  if (!exact(input, [...scopeKeys, "scopeHash"])) fail();
  const { scopeHash, ...body } = input, value = normalizeHeadquartersCustomerScope(body);
  if (!customerCopySame(value, body) || scopeHash !== hashHeadquartersCustomerValue(value)) fail("HQ_CUSTOMER_SCOPE_CHANGED");
  return structuredClone(input);
}

// Call at each queue/send/apply/read boundary with newly checked adapter facts.
// This pure function neither authenticates a renderer nor refreshes permissions.
export function assertHeadquartersCustomerAuthority(scope, purpose, authority) {
  validateHeadquartersCustomerScope(scope);
  if (!authority || authority.state !== "current" || authority.accountActive !== true || authority.pcRegistered !== true
    || authority.role !== "hq" || !id(authority.actorId) || authority.purpose !== purpose
    || !scope.purposes.includes(purpose) || scope.status !== "active"
    || authority.organizationId !== scope.organizationId || authority.storeId !== scope.storeId || authority.customerId !== scope.customerId
    || !customerCopySame(authority.source, scope.source) || authority.scopeId !== scope.id
    || authority.scopeRevision !== scope.revision || authority.scopeHash !== scope.scopeHash
    || !Array.isArray(authority.capabilities) || !authority.capabilities.includes(purpose === "quality_review" ? "hq.customer.quality.read" : "hq.customer.counsel.read")) fail("HQ_CUSTOMER_AUTHORITY_REQUIRED");
  if (purpose === "direct_counseling") {
    // The shared HQ inbox has no per-customer assignee prerequisite. The
    // authenticated operator above still needs the exact current store,
    // customer, purpose and scope capability; a shared PC is not an identity.
    const trigger = authority.trigger;
    if (!exact(trigger, ["type", "occurredAt", "sourceReference"]) || !["customer_request", "store_handoff", "arranged_followup"].includes(trigger.type)
      || !customerCopyStamp(trigger.occurredAt) || !id(trigger.sourceReference)) fail("HQ_CUSTOMER_CONTACT_TRIGGER_REQUIRED");
  }
  return authority;
}
