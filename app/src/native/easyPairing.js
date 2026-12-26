export const EASY_PAIRING_PREFIX = "bc-pair-v1.";
export const EASY_PAIRING_TYPE = "body-conditioner.synthetic-paired-tls-bootstrap";

function base64UrlDecodeUtf8(value) {
  const normalized = String(value ?? "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = globalThis.atob
    ? globalThis.atob(padded)
    : Buffer.from(padded, "base64").toString("binary");
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function parseBase64UrlJson(value, code) {
  try {
    return JSON.parse(base64UrlDecodeUtf8(value));
  } catch {
    throw Object.assign(new Error("PC 허브 연결값을 읽을 수 없습니다. 새 연결값을 다시 발급하세요."), { code });
  }
}

function normalizeFingerprint(value) {
  const compact = String(value ?? "").trim().replace(/\s+/g, "");
  if (!compact) return "";
  return compact.toLowerCase().startsWith("sha256:") ? `sha256:${compact.slice(7)}` : `sha256:${compact}`;
}

function stripKnownPrefix(value, prefix) {
  const trimmed = String(value ?? "").trim();
  return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
}

function assertPairingPayload(condition, code, message) {
  if (!condition) {
    throw Object.assign(new Error(message), { code });
  }
}

export function isEasyPairingPayload(value) {
  return String(value ?? "").trim().startsWith(EASY_PAIRING_PREFIX);
}

export function decodeEasyPairingPayload(raw, { now = Date.now() } = {}) {
  const encoded = stripKnownPrefix(raw, EASY_PAIRING_PREFIX);
  assertPairingPayload(encoded !== String(raw ?? "").trim(), "PAIRING_VALUE_PREFIX_REQUIRED", "PC 허브의 쉬운 연결값 전체를 입력하세요.");
  const wrapper = parseBase64UrlJson(encoded, "PAIRING_VALUE_INVALID");
  assertPairingPayload(wrapper?.version === 1, "PAIRING_VALUE_UNSUPPORTED", "지원하지 않는 PC 허브 연결값입니다.");
  assertPairingPayload(wrapper?.type === EASY_PAIRING_TYPE, "PAIRING_VALUE_UNSUPPORTED", "바디컨디셔너 PC 허브 연결값이 아닙니다.");
  assertPairingPayload(typeof wrapper.offer === "string" && wrapper.offer.trim(), "PAIRING_VALUE_INCOMPLETE", "연결값에 허브 offer가 없습니다.");
  assertPairingPayload(/^\d{8}$/.test(String(wrapper.pairingCode ?? "")), "PAIRING_VALUE_INCOMPLETE", "연결값에 8자리 1회용 코드가 없습니다.");

  const displayedFingerprint = normalizeFingerprint(wrapper.hubSpkiSha256);
  assertPairingPayload(displayedFingerprint, "PAIRING_VALUE_INCOMPLETE", "연결값에 허브 확인 지문이 없습니다.");

  const expiresAt = String(wrapper.expiresAt ?? "");
  const expiresAtMs = Date.parse(expiresAt);
  assertPairingPayload(Number.isFinite(expiresAtMs), "PAIRING_VALUE_INCOMPLETE", "연결값 만료시각이 올바르지 않습니다.");
  assertPairingPayload(expiresAtMs > now, "PAIRING_VALUE_EXPIRED", "PC 허브 연결값이 만료되었습니다. 새 연결값을 다시 발급하세요.");
  assertPairingPayload(wrapper.syntheticDataOnly === true && wrapper.realCustomerDataAllowed === false, "PAIRING_VALUE_BOUNDARY", "현재 앱은 합성 데이터 연결값만 허용합니다.");

  const offerText = stripKnownPrefix(wrapper.offer, "bc-hub-v1.");
  const offer = parseBase64UrlJson(offerText, "PAIRING_OFFER_INVALID");
  assertPairingPayload(offer?.version === 1, "PAIRING_OFFER_UNSUPPORTED", "지원하지 않는 PC 허브 offer입니다.");
  assertPairingPayload(offer?.type === "body-conditioner.synthetic-paired-tls-offer", "PAIRING_OFFER_UNSUPPORTED", "바디컨디셔너 합성 TLS 허브 offer가 아닙니다.");
  assertPairingPayload(offer.syntheticDataOnly === true && offer.realCustomerDataAllowed === false, "PAIRING_OFFER_BOUNDARY", "현재 앱은 합성 데이터 허브만 연결합니다.");
  assertPairingPayload(normalizeFingerprint(offer.spkiSha256) === displayedFingerprint, "PAIRING_VALUE_MISMATCH", "연결값의 허브 지문과 offer 지문이 다릅니다.");
  assertPairingPayload(String(offer.expiresAt ?? "") === expiresAt, "PAIRING_VALUE_MISMATCH", "연결값과 offer의 만료시각이 다릅니다.");
  assertPairingPayload(Date.parse(offer.expiresAt) > now, "PAIRING_OFFER_EXPIRED", "PC 허브 offer가 만료되었습니다. 새 연결값을 다시 발급하세요.");

  return {
    pairingOffer: offerText,
    pairingCode: String(wrapper.pairingCode),
    displayedFingerprint,
    expiresAt,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
}
