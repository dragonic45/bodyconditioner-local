import { canonicalizeJson } from "./deviceSync.js";
import { dailyCloseTextHash } from "./dailyCloseSourceBasis.js";

// Synchronous canonical SHA-256 for exact comparisons inside an already open
// IDB transaction. It has the same bytes as the asynchronous admission hash.
export function customerDataRequestValueHash(value) {
  const hex = dailyCloseTextHash(canonicalizeJson(value));
  return `sha256:${btoa(String.fromCharCode(...hex.match(/../g).map(part => parseInt(part, 16))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}

const digest = value => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);

// The old replay identity may contain the full original JSON, including health
// text. Keep its comparison identity without retaining that original text.
// This digest is never used as authority to delete data or authorize a writer.
export function customerDataRequestReplayFingerprint(value) {
  if (typeof value !== "string") throw new TypeError("CUSTOMER_DATA_REQUEST_REPLAY_FINGERPRINT_INVALID");
  return digest(value) ? value : `sha256:${dailyCloseTextHash(value)}`;
}

export function matchesCustomerDataRequestReplayFingerprint(saved, original) {
  if (typeof saved !== "string" || typeof original !== "string") return false;
  if (saved === original) return true;
  if (digest(saved) && !digest(original)) return saved === customerDataRequestReplayFingerprint(original);
  if (!digest(saved) && digest(original)) return customerDataRequestReplayFingerprint(saved) === original;
  return false;
}
