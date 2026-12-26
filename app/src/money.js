const MAX_SAFE_INTEGER_TEXT = String(Number.MAX_SAFE_INTEGER);
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export const WON_INPUT_PATTERN = "[0-9,\\s]*";

export class WonInputError extends TypeError {
  constructor(message, code = "invalid_won_input") {
    super(message);
    this.name = "WonInputError";
    this.code = code;
  }
}

function isValidWonNumber(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function stripAllowedSeparators(input) {
  return input.replace(/[,\s]/g, "");
}

export function normalizeWonDigits(input) {
  if (input == null) return "";

  if (typeof input === "number") {
    if (!isValidWonNumber(input)) {
      throw new WonInputError("원 금액은 0 이상의 안전한 정수여야 합니다.", "unsafe_won_integer");
    }
    return String(input);
  }

  const text = String(input);
  if (text === "") return "";

  if (!/^[0-9,\s]*$/.test(text)) {
    throw new WonInputError("숫자, 쉼표, 공백만 입력할 수 있습니다.", "invalid_won_character");
  }

  const digits = stripAllowedSeparators(text);
  if (digits === "") return "";

  const normalized = digits.replace(/^0+(?=\d)/, "");
  if (
    normalized.length > MAX_SAFE_INTEGER_TEXT.length
    || BigInt(normalized) > MAX_SAFE_INTEGER_BIGINT
  ) {
    throw new WonInputError("원 금액이 안전하게 저장할 수 있는 범위를 넘었습니다.", "unsafe_won_integer");
  }

  return normalized;
}

export function parseWonInput(input) {
  const digits = normalizeWonDigits(input);
  if (digits === "") return null;
  return Number(digits);
}

export function formatWonDraft(input) {
  const digits = normalizeWonDigits(input);
  if (digits === "") return "";
  return Number(digits).toLocaleString("ko-KR");
}

export function formatWon(value, fallback = "") {
  if (!isValidWonNumber(value)) return fallback;
  return `${value.toLocaleString("ko-KR")}원`;
}

export function formatKoreanWonHint(value, fallback = "") {
  if (!isValidWonNumber(value)) return fallback;
  if (value === 0) return "0원";

  const eok = Math.floor(value / 100000000);
  const man = Math.floor((value % 100000000) / 10000);
  const rest = value % 10000;
  const parts = [];

  if (eok > 0) parts.push(`${eok.toLocaleString("ko-KR")}억`);
  if (man > 0) parts.push(`${man.toLocaleString("ko-KR")}만`);
  if (rest > 0) parts.push(`${rest.toLocaleString("ko-KR")}원`);

  if (rest === 0 && parts.length > 0) {
    parts[parts.length - 1] = `${parts[parts.length - 1]}원`;
  }

  return parts.join(" ");
}

export function formatWonWithHint(value, fallback = "") {
  const won = formatWon(value, fallback);
  if (won === fallback) return fallback;

  const hint = formatKoreanWonHint(value, fallback);
  if (hint === fallback) return fallback;

  return `${won} · ${hint}`;
}
