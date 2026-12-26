import { directoryError as fail, directoryId } from "./headquartersDirectory.js";

const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...fields].sort().join();

// No renderer-selected staff, PC, central account, destination or session.
export function validateDirectorRecoveryEmailInput(value) {
  const fields = { status: [], enroll: ["email", "currentPassword"], confirm: ["challengeId", "code"] }[value?.action];
  if (!fields || !exact(value, ["action", ...fields])) fail("HQ_PIN_RECOVERY_INVALID");
  if (value.action === "enroll") {
    if (typeof value.email !== "string" || !value.email || value.email !== value.email.trim() || value.email.length > 254
      || /[\s\u0000-\u001f\u007f]/.test(value.email)) fail("HQ_RECOVERY_EMAIL_INVALID");
    if (typeof value.currentPassword !== "string" || !value.currentPassword || value.currentPassword.length > 256) fail("HQ_PIN_RECOVERY_INVALID");
  }
  if (value.action === "confirm" && (!directoryId(value.challengeId) || typeof value.code !== "string" || !/^\d{6}$/.test(value.code)))
    fail("HQ_PIN_RECOVERY_INVALID");
  return value;
}

export function validateDirectorRecoveryEmailResult(action, value) {
  if (action === "status" && Object.hasOwn(value ?? {}, "enrollmentChallenge")) {
    const { enrollmentChallenge, ...status } = value;
    validateDirectorRecoveryEmailResult("enroll", enrollmentChallenge);
    validateDirectorRecoveryEmailResult("status", status);
    return value;
  }
  const masked = address => typeof address === "string" && address.length <= 254 && /^[^\s@]\*{3}@[^\s@]+\.[^\s@]+$/.test(address);
  const timestamp = number => Number.isSafeInteger(number) && number > 0;
  if (action === "enroll") {
    if (!exact(value, ["challengeId", "maskedEmail", "sent", "expiresAt", "retryAt", "attemptsLeft"])
      || !directoryId(value.challengeId) || !masked(value.maskedEmail) || value.sent !== true
      || !timestamp(value.expiresAt) || !timestamp(value.retryAt) || value.retryAt >= value.expiresAt
      || !Number.isInteger(value.attemptsLeft) || value.attemptsLeft < 0 || value.attemptsLeft > 5) fail("HQ_RECOVERY_EMAIL_RESPONSE_INVALID");
  } else if (!["status", "confirm"].includes(action)
    || !(exact(value, ["verified"]) && value.verified === false && action === "status"
      || (exact(value, ["verified", "maskedEmail", "verifiedAt"])
        || exact(value, ["verified", "maskedEmail", "verifiedAt", "source"]) && value.source === "central-email") && value.verified === true
        && masked(value.maskedEmail) && timestamp(value.verifiedAt))) fail("HQ_RECOVERY_EMAIL_RESPONSE_INVALID");
  return value;
}
