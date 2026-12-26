import { directoryId } from "./headquartersDirectory.js";
import { releaseRegistrationExact as exact, releaseRegistrationHashValid as hash } from "./headquartersReleaseRegistration.js";
import { releaseTransferFileValid, releaseTransferSame as same } from "./headquartersReleaseTransfer.js";

export const RECEIVED_FILE_VERIFICATION_SEMANTICS = Object.freeze({ purpose: "received_windows_file_check", signaturePolicy: "not_checked", installation: "not_started" });
export const ANDROID_RECEIVED_FILE_VERIFICATION_SEMANTICS = Object.freeze({ purpose: "received_android_file_check", signaturePolicy: "not_checked", installation: "not_started" });
export const RECEIVED_FILE_VERIFICATION_TERMINAL_STATES = Object.freeze(["passed", "failed"]);
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const fail = () => { throw Object.assign(new Error("HQ_RECEIVED_FILE_VERIFICATION_RESPONSE_INVALID"), { code: "HQ_RECEIVED_FILE_VERIFICATION_RESPONSE_INVALID" }); };
const safeCode = value => typeof value === "string" && (/^HQ_RELEASE_TRANSFER_[A-Z_]{1,80}$/u.test(value)
  || ["HQ_FORBIDDEN", "HQ_DIRECTORY_SESSION_CHANGED", "BENEFIT_SESSION_CHANGED"].includes(value));

// Safe observation only; this is neither a file handle nor installation authority.
export function validateReceivedFileVerification(value, { jobId, operationId } = {}) {
  if (!exact(value, ["jobId", "operationId", "checkId", "state", "startedAt", "checkedAt", "code", "file", "semantics"])
    || !hash(value.jobId) || !hash(value.checkId) || !directoryId(value.operationId)
    || jobId !== undefined && value.jobId !== jobId || operationId !== undefined && value.operationId !== operationId
    || !["prepared", "running", "passed", "failed", "unknown"].includes(value.state) || !stamp(value.startedAt)
    || !releaseTransferFileValid(value.file) || !same(value.semantics, value.file.kind === "android_apk"
      ? ANDROID_RECEIVED_FILE_VERIFICATION_SEMANTICS : RECEIVED_FILE_VERIFICATION_SEMANTICS)) fail();
  if (RECEIVED_FILE_VERIFICATION_TERMINAL_STATES.includes(value.state)) {
    if (!stamp(value.checkedAt) || value.checkedAt < value.startedAt || (value.state === "passed" ? value.code !== null : !safeCode(value.code))) fail();
  } else if (value.checkedAt !== null || (value.state === "unknown" ? value.code !== "HQ_RELEASE_TRANSFER_STATE_UNKNOWN" : value.code !== null)) fail();
  return value;
}
