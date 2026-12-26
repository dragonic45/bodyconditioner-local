import { createHash } from "node:crypto";
import { canonicalizeJson } from "./deviceSync.js";
import { centralPasswordValid, centralTokenValid } from "./headquartersAuthentication.js";
import { directoryId, directoryError as fail } from "./headquartersDirectory.js";
import { masterPinValid } from "./headquartersMasterSession.js";

export const ADMINISTRATOR_IDENTITY_RECOVERY_SCHEMA = "BC-HQ-ADMINISTRATOR-IDENTITY-RECOVERY-1";
export const ADMINISTRATOR_IDENTITY_RECOVERY_RESULT_SCHEMA = "BC-HQ-ADMINISTRATOR-IDENTITY-RECOVERY-RESULT-1";
export const ADMINISTRATOR_IDENTITY_PURPOSES = Object.freeze(["link_identity", "find_login", "reset_local_pin", "reset_central_password", "reset_master_pin"]);

const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...fields].sort().join();
const safeId = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(value);
const hex = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const int = value => Number.isSafeInteger(value) && value >= 0;
const maybeStore = value => value === null || directoryId(value);
const hash = value => createHash("sha256").update(canonicalizeJson(value)).digest("hex");

export const administratorIdentityRecoveryHash = hash;

function validateTarget(purpose, target) {
  if (!target || typeof target !== "object" || Array.isArray(target)) fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
  if (purpose === "find_login") {
    if (!exact(target, ["storeId"]) || !maybeStore(target.storeId)) fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    return target;
  }
  if (purpose === "link_identity") {
    if (![["accountId", "storeId", "role"], ["accountId", "storeId", "role", "authorizationVersion", "credentialVersion"]].some(fields => exact(target, fields))
      || !directoryId(target.accountId) || !maybeStore(target.storeId) || !["hq", "director"].includes(target.role)
      || target.authorizationVersion !== undefined && !int(target.authorizationVersion)
      || target.credentialVersion !== undefined && !int(target.credentialVersion)) fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    return target;
  }
  if (purpose === "reset_local_pin") {
    if (![["accountId", "storeId", "role", "staffId", "realmId", "deviceId", "localAuthVersion"],
      ["accountId", "storeId", "role", "authorizationVersion", "staffId", "realmId", "deviceId", "localAuthVersion"]].some(fields => exact(target, fields))
      || !directoryId(target.accountId) || !maybeStore(target.storeId) || !["hq", "director"].includes(target.role)
      || target.authorizationVersion !== undefined && !int(target.authorizationVersion)
      || !safeId(target.staffId) || !safeId(target.realmId) || !safeId(target.deviceId)
      || !int(target.localAuthVersion))
      fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    return target;
  }
  if (purpose === "reset_central_password") {
    if (![["accountId", "storeId", "role", "credentialHash"],
      ["accountId", "storeId", "role", "authorizationVersion", "credentialVersion", "credentialHash"]].some(fields => exact(target, fields))
      || !directoryId(target.accountId) || !maybeStore(target.storeId) || !["hq", "director"].includes(target.role)
      || target.authorizationVersion !== undefined && !int(target.authorizationVersion)
      || target.credentialVersion !== undefined && !int(target.credentialVersion) || !hex(target.credentialHash))
      fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    return target;
  }
  if (purpose === "reset_master_pin") {
    if (![["accountId"], ["accountId", "authorizationVersion", "pinVersion", "designationRevision"]].some(fields => exact(target, fields))
      || !(target.accountId === null || directoryId(target.accountId))
      || target.authorizationVersion !== undefined && !int(target.authorizationVersion)
      || target.pinVersion !== undefined && !int(target.pinVersion)
      || target.designationRevision !== undefined && !int(target.designationRevision))
      fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    return target;
  }
  fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
}

export function administratorIdentityRecoveryRequestHash(value) {
  return hash({ schema: value.schema, organizationId: value.organizationId, audienceId: value.audienceId,
    purpose: value.purpose, requestId: value.requestId, target: value.target });
}

export function validateAdministratorIdentityRecoveryRequest(value) {
  const actionFields = {
    "identity.context": ["purpose", "target"],
    "identity.prepare": ["purpose", "target"],
    "identity.verify": ["purpose", "requestHash", "identityVerificationId", "confirmed"],
    "identity.status": ["purpose", "requestHash"],
    "identity.cancel": ["purpose", "requestHash", "confirmed"],
    "identity.complete": ["purpose", "requestHash", "confirmed"],
    "identity.ack": ["purpose", "requestHash", "confirmed", "result"],
  }[value?.action];
  if (!actionFields || value?.schema !== ADMINISTRATOR_IDENTITY_RECOVERY_SCHEMA || !directoryId(value.organizationId)
    || !directoryId(value.audienceId) || !directoryId(value.requestId) || !ADMINISTRATOR_IDENTITY_PURPOSES.includes(value.purpose))
    fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
  let fields = ["schema", "organizationId", "audienceId", "action", "requestId", ...actionFields];
  if (value.action === "identity.complete" && value.purpose === "link_identity") {
    const hasPassword = Object.hasOwn(value, "currentPassword"), hasSession = Object.hasOwn(value, "sessionToken");
    if (hasPassword === hasSession) fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    fields = [...fields, hasPassword ? "currentPassword" : "sessionToken"];
  }
  if (value.action === "identity.complete" && value.purpose === "reset_central_password") fields = [...fields, "centralPassword", "credentialHash"];
  if (value.action === "identity.complete" && value.purpose === "reset_master_pin") fields = [...fields, "pin"];
  if (!exact(value, fields)) fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
  if (["identity.context", "identity.prepare"].includes(value.action)) validateTarget(value.purpose, value.target);
  else if (!hex(value.requestHash)) fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
  if (["identity.verify", "identity.cancel", "identity.complete", "identity.ack"].includes(value.action) && value.confirmed !== true)
    fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
  if (value.action === "identity.verify" && (typeof value.identityVerificationId !== "string" || !/^[A-Za-z0-9]{1,40}$/u.test(value.identityVerificationId)))
    fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
  if (value.action === "identity.complete") {
    if (value.purpose === "link_identity") {
      if (Object.hasOwn(value, "currentPassword") && !centralPasswordValid(value.currentPassword)) fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
      if (Object.hasOwn(value, "sessionToken") && !centralTokenValid(value.sessionToken)) fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    }
    if (value.purpose === "reset_central_password" && (!centralPasswordValid(value.centralPassword) || !hex(value.credentialHash)))
      fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    if (value.purpose === "reset_master_pin" && !masterPinValid(value.pin)) fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
  }
  if (value.action === "identity.ack") {
    if (value.purpose === "reset_local_pin" && (!exact(value.result, ["approvalHash", "resultAuthVersion"])
      || !hex(value.result.approvalHash) || !Number.isSafeInteger(value.result.resultAuthVersion) || value.result.resultAuthVersion < 1))
      fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    if (value.purpose === "reset_central_password" && (!exact(value.result, ["credentialHash", "credentialVersion", "protectedCredentialVersion"])
      || !hex(value.result.credentialHash) || !Number.isSafeInteger(value.result.credentialVersion) || value.result.credentialVersion < 1
      || !Number.isSafeInteger(value.result.protectedCredentialVersion) || value.result.protectedCredentialVersion < 1))
      fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
    if (!["reset_local_pin", "reset_central_password"].includes(value.purpose))
      fail("HQ_ADMIN_IDENTITY_RECOVERY_INVALID");
  }
  return value;
}
