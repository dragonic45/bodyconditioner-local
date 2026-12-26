import { Buffer } from "node:buffer";
import {
  createHash,
  createPublicKey,
  sign as signPayload,
  verify as verifyPayload,
} from "node:crypto";

export const EMERGENCY_DOMAIN = "bc.emergency.v1";
export const EMERGENCY_SCOPE = Object.freeze(["prepare-existing-staff-local"]);
export const EMERGENCY_TYPES = Object.freeze({
  delegation: "bc.emergency-delegation",
  request: "bc.emergency-request",
  grant: "bc.emergency-grant",
  proof: "bc.emergency-proof",
});
export const EMERGENCY_ERROR_CODES = Object.freeze({
  INVALID: "EMERGENCY_PROOF_INVALID",
  REVIEW_REQUIRED: "EMERGENCY_PROOF_REVIEW_REQUIRED",
  UNAVAILABLE: "EMERGENCY_PROVISIONING_UNAVAILABLE",
});

export function emergencyCanonicalJson(value) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("canonical JSON requires finite numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(emergencyCanonicalJson).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => {
    const item = value[key];
    if (item === undefined || typeof item === "function" || typeof item === "symbol") {
      throw new TypeError("canonical JSON requires JSON values");
    }
    return `${JSON.stringify(key)}:${emergencyCanonicalJson(item)}`;
  }).join(",")}}`;
}

export function emergencySigningInput(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !String(payload.type ?? "").trim()) {
    throw new TypeError("emergency payload.type is required");
  }
  return Buffer.from(`${EMERGENCY_DOMAIN}\n${payload.type}\n${emergencyCanonicalJson(payload)}`, "utf8");
}

export function emergencySha256Hex(value, { decodeBase64url = false } = {}) {
  const bytes = decodeBase64url ? Buffer.from(String(value), "base64url")
    : Buffer.isBuffer(value) ? value
      : typeof value === "string" ? Buffer.from(value, "utf8")
        : Buffer.from(emergencyCanonicalJson(value), "utf8");
  return createHash("sha256").update(bytes).digest("hex");
}

export function signEmergencyPayload(payload, privateKeyPem) {
  return {
    payload,
    signature: signPayload("SHA256", emergencySigningInput(payload), privateKeyPem).toString("base64url"),
  };
}

export function verifyEmergencySignedObject(signed, publicKeyPem, expectedType = null) {
  try {
    if (!signed || typeof signed !== "object" || Array.isArray(signed)) return false;
    if (Object.keys(signed).some((key) => !["payload", "signature"].includes(key))) return false;
    if (expectedType !== null && signed.payload?.type !== expectedType) return false;
    const signature = String(signed.signature ?? "");
    if (!signature || signature.includes("=")) return false;
    return verifyPayload("SHA256", emergencySigningInput(signed.payload), publicKeyPem, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

export function spkiPem(publicKey) {
  return createPublicKey(publicKey).export({ type: "spki", format: "pem" }).toString();
}
