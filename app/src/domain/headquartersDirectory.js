// Server/browser shared contract. No PIN, password, customer or device secret
// fields. Credential activation remains the responsibility of its own adapter.
import { PC_FIELDS, validatePcRequest } from "./headquartersPc.js";
import { validateOperatingSettingsInput } from "./headquartersOperatingSettings.js";
import { validateStoreSubscriptionPricePolicyInput } from "./storeSubscriptionPricePolicy.js";
import { validateHeadquartersCustomerAccessInput } from "./headquartersCustomerAccess.js";
import { validateProgramCopyRequest } from './programCopyUsage.js';
import { validateProgramCopyInput } from '../program-design/programCopyContract.js';
import { validateAdviceSummaryInput } from '../ai-advice/approvedSummaryContract.js';
import { normalizeAdviceReference } from '../ai-advice/adviceMemoryContract.js';
export const DIRECTORY_SCHEMA = "BC-HQ-DIRECTORY-1";
export const directoryId = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
export const directoryName = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value);
export const directoryLogin = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(value);
export const normalizedDirectoryLogin = value => value.toLowerCase();
export const directoryError = code => { throw Object.assign(new Error(code), { code }); };
const record = value => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => record(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const subset = (value, keys) => record(value) && Object.keys(value).length > 0 && Object.keys(value).every(key => keys.includes(key));
const revision = value => Number.isSafeInteger(value) && value >= 1;
const employment = value => ["active", "leave", "departed"].includes(value);
const scopeValid = scope => exact(scope, ["allStores", "storeIds"]) && typeof scope.allStores === "boolean"
  && Array.isArray(scope.storeIds) && scope.storeIds.length <= 100 && scope.storeIds.every(directoryId)
  && new Set(scope.storeIds).size === scope.storeIds.length && (scope.allStores ? scope.storeIds.length === 0 : scope.storeIds.length > 0);
const accountInputValid = input => exact(input, ["loginName", "displayName", "role", "storeId", "scope"])
  && directoryLogin(input.loginName) && directoryName(input.displayName)
  && (input.role === "hq" ? input.storeId === null && scopeValid(input.scope)
    : ["director", "therapist"].includes(input.role) && directoryId(input.storeId) && input.scope === null);
const patchValid = patch => subset(patch, ["displayName", "role", "employmentState", "scope"])
  && (!Object.hasOwn(patch, "displayName") || directoryName(patch.displayName))
  && (!Object.hasOwn(patch, "role") || ["hq", "director", "therapist"].includes(patch.role))
  && (!Object.hasOwn(patch, "employmentState") || employment(patch.employmentState))
  && (!Object.hasOwn(patch, "scope") || scopeValid(patch.scope));
const fields = {
  ...PC_FIELDS,
  "directory.self": [],
  "directory.overview": [],
  "directory.stores": ["afterId", "directoryRevision"],
  "directory.store.create": ["operationId", "confirmed", "input"],
  "directory.store.update": ["operationId", "confirmed", "storeId", "expectedRevision", "input"],
  "directory.settings.get": ["revision"],
  "directory.settings.update": ["operationId", "confirmed", "expectedRevision", "input"],
  "directory.subscription.price.get": ["revision"],
  "directory.aiCredits.status": ["storeId"],
  "directory.aiCredits.report": ["storeId", "accountId"],
  "directory.aiCredits.execute": ["storeId", "requestId", "feature", "priceVersion"],
  "directory.aiCredits.reconcile": ["storeId", "requestId"],
  "directory.aiCredits.cancel": ["storeId", "requestId"],
  "directory.programCopy.list": [],
  "directory.programCopy.get": ["requestId"],
  "directory.programCopy.execute": ["requestId", "snapshotId", "input"],
  "directory.adviceSummaries.list": ["storeId"],
  "directory.adviceSummaries.publish": ["storeId", "input", "expectedRevision", "confirmed"],
  "directory.subscription.price.update": ["operationId", "confirmed", "expectedRevision", "input"],
  "directory.customerAccess.get": ["accountId"],
  "directory.customerAccess.update": ["operationId", "confirmed", "accountId", "expectedRevision", "expectedAccountRevision", "input"],
  "directory.accounts": ["storeId", "afterId", "directoryRevision"],
  "directory.account.create": ["operationId", "confirmed", "input"],
  "directory.account.update": ["operationId", "confirmed", "accountId", "expectedRevision", "patch"],
  "directory.account.relocate": ["operationId", "confirmed", "accountId", "expectedRevision", "fromStoreId", "toStoreId", "displayName"],
  "directory.audit": ["storeId", "beforeRevision"],
  "directory.operation.cancel": ["request", "confirmed"],
  "directory.link.challenge": ["storeId"],
  "directory.link.preview": ["storeId", "source", "pairs", "expectedLinkRevision"],
  "directory.link.commit": ["operationId", "confirmed", "storeId", "source", "pairs", "expectedLinkRevision", "previewHash"],
  "directory.link.get": ["storeId", "revision"],
  "directory.authority.get": ["storeId"],
  "directory.authority.renewal.get": ["storeId", "deviceId"],
  "directory.staff.enroll": ["operationId", "confirmed", "storeId", "accountId", "expectedAccountRevision", "deviceId", "actorStaffId"],
  "directory.recovery.list": ["storeId", "afterId", "directoryRevision"],
  "directory.recovery.decide": ["storeId", "requestId", "expectedRevision", "decision", "confirmed"],
  "directory.password.list": ["storeId", "afterId", "directoryRevision"],
  "directory.password.decide": ["storeId", "requestId", "expectedRevision", "decision", "comparisonCode", "confirmed"],
};

export const LOCAL_DIRECTORY_SCHEMA = "BC-LOCAL-DIRECTORY-1";
export const IDENTITY_LINK_SCHEMA = "BC-IDENTITY-LINK-1";
// Existing IDs are opaque, not necessarily new ASCII directory IDs. Never
// normalize/rename a legacy ID to make it fit a new account naming rule.
const localId = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
export function validateLocalDirectorySource(source) {
  if (!exact(source, ["schema", "realmId", "authorityInstanceId", "localStoreId", "deviceId", "capturedBy", "staff"])
    || source.schema !== LOCAL_DIRECTORY_SCHEMA || ![source.realmId, source.authorityInstanceId, source.localStoreId, source.deviceId, source.capturedBy].every(localId)
    || !Array.isArray(source.staff) || source.staff.length === 0 || source.staff.length > 1000
    || source.staff.some(staff => !exact(staff, ["staffId", "displayName", "role", "employmentState", "authVersion"])
      || !localId(staff.staffId) || !directoryName(staff.displayName) || !["hq", "director", "therapist"].includes(staff.role)
      || !employment(staff.employmentState) || !revision(staff.authVersion))
    || new Set(source.staff.map(staff => staff.staffId)).size !== source.staff.length) directoryError("HQ_LOCAL_DIRECTORY_INVALID");
  const actor = source.staff.find(staff => staff.staffId === source.capturedBy);
  if (!actor || actor.employmentState !== "active" || !["hq", "director"].includes(actor.role)) directoryError("HQ_LOCAL_DIRECTORY_MANAGER_REQUIRED");
  return source;
}

function validateLinkInput(request) {
  validateLocalDirectorySource(request.source);
  if (!directoryId(request.storeId) || !Number.isSafeInteger(request.expectedLinkRevision) || request.expectedLinkRevision < 0
    || !Array.isArray(request.pairs) || request.pairs.length > request.source.staff.length
    || request.pairs.some(pair => !exact(pair, ["staffId", "accountId", "expectedAccountRevision"])
      || !localId(pair.staffId) || !directoryId(pair.accountId) || !revision(pair.expectedAccountRevision)
      || !request.source.staff.some(staff => staff.staffId === pair.staffId))
    || new Set(request.pairs.map(pair => pair.staffId)).size !== request.pairs.length
    || new Set(request.pairs.map(pair => pair.accountId)).size !== request.pairs.length) directoryError("HQ_IDENTITY_LINK_INVALID");
}

export function validateDirectoryRequest(request) {
  const extra = Object.hasOwn(fields, request?.action) ? fields[request.action] : null;
  const trialFields = ["directory.aiCredits.status", "directory.aiCredits.execute", "directory.aiCredits.reconcile", "directory.aiCredits.cancel"].includes(request?.action)
    && Object.hasOwn(request, "trialId") ? ["trialId"] : [];
  const copyFields = request?.action === 'directory.aiCredits.execute' && request.feature === 'program_copy' ? ['input', 'snapshotId'] : [];
  const referenceFields = request?.action === 'directory.aiCredits.execute' && ['basic', 'comparison'].includes(request.feature) && Object.hasOwn(request, 'adviceReference') ? ['adviceReference'] : [];
  const memoryFields = request?.action === 'directory.programCopy.list' && Object.hasOwn(request, 'adviceMemoryVersion') ? ['adviceMemoryVersion'] : [];
  if (!extra || !exact(request, ["schema", "action", "organizationId", ...extra, ...trialFields, ...copyFields, ...referenceFields, ...memoryFields]) || request.schema !== DIRECTORY_SCHEMA
    || memoryFields.length && request.adviceMemoryVersion !== 1
    || trialFields.length && request.trialId !== null && !directoryId(request.trialId)
    || !directoryId(request.organizationId)) directoryError("HQ_DIRECTORY_REQUEST_INVALID");
  if (Object.hasOwn(request, "operationId") && (!directoryId(request.operationId) || request.confirmed !== true)) directoryError("HQ_DIRECTORY_CONFIRMATION_REQUIRED");
  if (Object.hasOwn(request, "afterId") && ((request.afterId !== null && !directoryId(request.afterId))
    || (request.directoryRevision !== null && !revision(request.directoryRevision))
    || (request.afterId !== null && request.directoryRevision === null))) directoryError("HQ_DIRECTORY_REQUEST_INVALID");
  switch (request.action) {
    case 'directory.adviceSummaries.list':
    case 'directory.adviceSummaries.publish':
      if (!directoryId(request.storeId)) directoryError('HQ_DIRECTORY_REQUEST_INVALID');
      if (request.action === 'directory.adviceSummaries.publish') {
        if (request.confirmed !== true || !Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0)
          directoryError('HQ_DIRECTORY_REQUEST_INVALID');
        return { ...request, input: validateAdviceSummaryInput(request.input) };
      }
      break;
    case "directory.programCopy.list":
    case "directory.programCopy.get":
    case "directory.programCopy.execute":
      validateProgramCopyRequest(request); break;
    case "directory.aiCredits.status":
    case "directory.aiCredits.report":
    case "directory.aiCredits.execute":
    case "directory.aiCredits.reconcile":
    case "directory.aiCredits.cancel":
      if (!directoryId(request.storeId)
        || ("accountId" in request && request.accountId !== null && !directoryId(request.accountId))
        || ("requestId" in request && !directoryId(request.requestId))
        || (request.action === "directory.aiCredits.execute" && (!["basic", "comparison", "program_copy"].includes(request.feature)
          || !directoryId(request.priceVersion)))) directoryError("HQ_DIRECTORY_REQUEST_INVALID");
      if (copyFields.length) {
        if (typeof request.snapshotId !== 'string' || !/^[a-f0-9]{64}$/u.test(request.snapshotId)) directoryError('HQ_DIRECTORY_REQUEST_INVALID');
        try { validateProgramCopyInput(request.input); } catch { directoryError('HQ_DIRECTORY_REQUEST_INVALID'); }
      }
      if (referenceFields.length) return { ...request, adviceReference: normalizeAdviceReference(request.adviceReference) };
      break;
    case "directory.operation.cancel":
      if (request.confirmed !== true || !["directory.store.create", "directory.store.update", "directory.settings.update", "directory.subscription.price.update", "directory.customerAccess.update", "directory.account.create", "directory.account.update", "directory.pc.approve", "directory.pc.revoke", "directory.pc.renewal.approve", "directory.link.commit"].includes(request.request?.action)
        || request.request.organizationId !== request.organizationId) directoryError("HQ_DIRECTORY_REQUEST_INVALID");
      return { ...request, request: validateDirectoryRequest(request.request) };
    case "directory.store.create":
      if (!exact(request.input, ["displayName"]) || !directoryName(request.input.displayName)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.settings.get":
      if (request.revision !== null && !revision(request.revision)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.settings.update":
      if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0) directoryError("HQ_DIRECTORY_REQUEST_INVALID");
      validateOperatingSettingsInput(request.input); break;
    case "directory.subscription.price.get":
      if (request.revision !== null && !revision(request.revision)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.subscription.price.update":
      if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0) directoryError("HQ_DIRECTORY_REQUEST_INVALID");
      validateStoreSubscriptionPricePolicyInput(request.input); break;
    case "directory.customerAccess.get":
      if (!directoryId(request.accountId)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.customerAccess.update":
      if (!directoryId(request.accountId) || !Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0
        || !revision(request.expectedAccountRevision)) directoryError("HQ_DIRECTORY_REQUEST_INVALID");
      return { ...request, input: validateHeadquartersCustomerAccessInput(request.input) };
    case "directory.store.update":
      if (!directoryId(request.storeId) || !revision(request.expectedRevision) || !exact(request.input, ["displayName", "state"])
        || !directoryName(request.input.displayName) || !["active", "inactive"].includes(request.input.state)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.account.create":
      if (!accountInputValid(request.input)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.account.update":
      if (!directoryId(request.accountId) || !revision(request.expectedRevision) || !patchValid(request.patch)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.account.relocate":
      if (!directoryId(request.accountId) || !revision(request.expectedRevision) || !directoryId(request.fromStoreId)
        || !directoryId(request.toStoreId) || request.fromStoreId === request.toStoreId || !directoryName(request.displayName)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.accounts":
      if (request.storeId !== null && !directoryId(request.storeId)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.audit":
      if ((request.storeId !== null && !directoryId(request.storeId)) || (request.beforeRevision !== null && !revision(request.beforeRevision))) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.link.preview": case "directory.link.commit":
      validateLinkInput(request);
      if (request.action === "directory.link.commit" && !/^[a-f0-9]{64}$/.test(request.previewHash)) directoryError("HQ_IDENTITY_LINK_INVALID"); break;
    case "directory.link.get":
      if (!directoryId(request.storeId) || request.revision !== null && !revision(request.revision)) directoryError("HQ_IDENTITY_LINK_INVALID"); break;
    case "directory.link.challenge": case "directory.authority.get":
      if (!directoryId(request.storeId)) directoryError("HQ_IDENTITY_LINK_INVALID"); break;
    case "directory.authority.renewal.get":
      if (!directoryId(request.storeId) || !localId(request.deviceId)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.staff.enroll":
      if (!directoryId(request.storeId) || !directoryId(request.accountId) || !revision(request.expectedAccountRevision)
        || !localId(request.deviceId) || !localId(request.actorStaffId)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.recovery.list":
      if (!directoryId(request.storeId)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.password.list":
      if (request.storeId !== null && !directoryId(request.storeId)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.password.decide":
      if (!(request.storeId === null || directoryId(request.storeId)) || !directoryId(request.requestId) || !revision(request.expectedRevision)
        || !["approve", "reject"].includes(request.decision) || request.confirmed !== true
        || (request.decision === "approve" ? !/^[0-9]{8}$/.test(request.comparisonCode) : request.comparisonCode !== null)) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
    case "directory.recovery.decide":
      if (!directoryId(request.storeId) || !directoryId(request.requestId) || !revision(request.expectedRevision)
        || !["approve", "reject"].includes(request.decision) || request.confirmed !== true) directoryError("HQ_DIRECTORY_REQUEST_INVALID"); break;
  }
  if (Object.hasOwn(PC_FIELDS, request.action)) validatePcRequest(request);
  return request;
}

export function validateDirectoryBootstrap(request) {
  if (!exact(request, ["schema", "organizationId", "organizationName", "loginName", "displayName"])
    || request.schema !== DIRECTORY_SCHEMA || !directoryId(request.organizationId) || !directoryName(request.organizationName)
    || !directoryName(request.displayName) || !directoryLogin(request.loginName)) directoryError("HQ_DIRECTORY_REQUEST_INVALID");
  return request;
}
